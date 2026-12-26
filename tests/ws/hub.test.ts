import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";
import { DEMO_MATCH_ID, seedDemoMatch } from "../../src/server/db/seed.js";
import { MatchWsHub, toWsBallMessage } from "../../src/server/modules/ws/hub.js";
import type { BallRecord } from "../../src/server/modules/matches/types.js";

async function insertBall(store: MemoryMatchStore, matchId: string, seqLabel: number): Promise<BallRecord> {
  return store.withTransaction(async (tx) =>
    tx.insertBall(matchId, {
      cycle: 1,
      innings: 1,
      overNum: 0,
      ballInOver: seqLabel,
      isLegal: true,
      runsOffBat: 1,
      extrasType: null,
      extrasRuns: 0,
      totalRuns: 1,
      isWicket: false,
      dismissalType: null,
      batterId: "csk-01",
      batterName: "Ruturaj Gaikwad",
      nonStrikerId: "csk-02",
      bowlerId: "mi-07",
      bowlerName: "Jasprit Bumrah",
      dismissedId: null,
    }),
  );
}

function connectWs(url: string): Promise<{ ws: WebSocket; messages: Array<Record<string, unknown>> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => {
      messages.push(JSON.parse(data.toString()));
    });
    ws.once("open", () => resolve({ ws, messages }));
    ws.once("error", reject);
  });
}

async function waitForCount(
  messages: Array<Record<string, unknown>>,
  expected: number,
  timeoutMs = 2000,
): Promise<void> {
  const start = Date.now();
  while (messages.length < expected) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for ${expected} messages, got ${messages.length}`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("BS-M6: MatchWsHub replay-before-live", () => {
  it("replays missed balls in ascending seq order before live events", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    await insertBall(store, DEMO_MATCH_ID, 1);
    await insertBall(store, DEMO_MATCH_ID, 2);
    await insertBall(store, DEMO_MATCH_ID, 3);

    const server = http.createServer();
    const hub = new MatchWsHub({ store });
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const { port } = server.address() as AddressInfo;

    try {
      const { ws, messages } = await connectWs(`ws://127.0.0.1:${port}/ws?matchId=demo&since=1`);
      await waitForCount(messages, 3); // connected + ball 2 + ball 3

      const b4 = await insertBall(store, DEMO_MATCH_ID, 4);
      hub.broadcast(DEMO_MATCH_ID, toWsBallMessage(b4));
      await waitForCount(messages, 4);

      const ballSeqs = messages.filter((m) => m.type === "ball").map((m) => m.seq);
      expect(ballSeqs).toEqual([2, 3, 4]);
      ws.close();
    } finally {
      await hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("buffers live balls arriving during slow DB replay and deduplicates by seq", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const b1 = await insertBall(store, DEMO_MATCH_ID, 1);
    const b2 = await insertBall(store, DEMO_MATCH_ID, 2);
    const b3 = await insertBall(store, DEMO_MATCH_ID, 3);

    let releaseReplay!: () => void;
    const replayGate = new Promise<void>((r) => {
      releaseReplay = r;
    });

    const slowStore = {
      getBallsSince: async (_matchId: string, since: number) => {
        await replayGate;
        return [b1, b2, b3].filter((b) => b.seq > since);
      },
    };

    const server = http.createServer();
    const hub = new MatchWsHub({ store: slowStore });
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const { port } = server.address() as AddressInfo;

    try {
      const { ws, messages } = await connectWs(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      await waitForCount(messages, 1); // connected

      // Broadcast duplicate b2 & b3 plus new b4 while replay query is paused
      const b4 = await insertBall(store, DEMO_MATCH_ID, 4);
      hub.broadcast(DEMO_MATCH_ID, toWsBallMessage(b2));
      hub.broadcast(DEMO_MATCH_ID, toWsBallMessage(b3));
      hub.broadcast(DEMO_MATCH_ID, toWsBallMessage(b4));

      releaseReplay();
      await waitForCount(messages, 5); // connected + 1,2,3,4 (no dupes!)

      const ballSeqs = messages.filter((m) => m.type === "ball").map((m) => m.seq);
      expect(ballSeqs).toEqual([1, 2, 3, 4]);
      ws.close();
    } finally {
      await hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("isolates subscribers by matchId and delivers live balls to 50 clients in < 1000 ms", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);

    const server = http.createServer();
    const hub = new MatchWsHub({ store });
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const { port } = server.address() as AddressInfo;

    try {
      const demoClients = await Promise.all(
        Array.from({ length: 50 }, () => connectWs(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`)),
      );
      const otherClient = await connectWs(`ws://127.0.0.1:${port}/ws?matchId=other&since=0`);

      await Promise.all([
        ...demoClients.map((c) => waitForCount(c.messages, 1)),
        waitForCount(otherClient.messages, 1),
      ]);
      // Yield a tick so all replay promotions finish
      await new Promise((r) => setTimeout(r, 30));

      const b1 = await insertBall(store, DEMO_MATCH_ID, 1);
      const start = performance.now();
      hub.broadcast(DEMO_MATCH_ID, toWsBallMessage(b1));

      await Promise.all(demoClients.map((c) => waitForCount(c.messages, 2, 1000)));
      const elapsedMs = performance.now() - start;
      expect(elapsedMs).toBeLessThan(1000);

      for (const c of demoClients) {
        expect(c.messages[1]).toMatchObject({ type: "ball", matchId: "demo", seq: 1 });
        c.ws.close();
      }
      // Verify isolation
      await new Promise((r) => setTimeout(r, 30));
      expect(otherClient.messages.filter((m) => m.type === "ball")).toHaveLength(0);
      otherClient.ws.close();
    } finally {
      await hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

async function insertBallForCycle(
  store: MemoryMatchStore,
  matchId: string,
  cycle: number,
  ballInOver: number,
): Promise<BallRecord> {
  return store.withTransaction(async (tx) =>
    tx.insertBall(matchId, {
      cycle,
      innings: 1,
      overNum: 0,
      ballInOver,
      isLegal: true,
      runsOffBat: 1,
      extrasType: null,
      extrasRuns: 0,
      totalRuns: 1,
      isWicket: false,
      dismissalType: null,
      batterId: "csk-01",
      batterName: "Ruturaj Gaikwad",
      nonStrikerId: "csk-02",
      bowlerId: "mi-07",
      bowlerName: "Jasprit Bumrah",
      dismissedId: null,
    }),
  );
}

describe("M2: Live-only default, MAX_REPLAY_BALLS cap, and 4-case cycle-scoped replay", () => {
  it("subscribes live-only when `since` is omitted on /ws", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    await insertBallForCycle(store, DEMO_MATCH_ID, 1, 1);
    await insertBallForCycle(store, DEMO_MATCH_ID, 1, 2);

    const server = http.createServer();
    const hub = new MatchWsHub({ store });
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const { port } = server.address() as AddressInfo;

    try {
      const { ws, messages } = await connectWs(`ws://127.0.0.1:${port}/ws?matchId=demo`);
      await waitForCount(messages, 1); // connected
      await new Promise((r) => setTimeout(r, 40));

      // No historic balls dumped
      expect(messages.filter((m) => m.type === "ball")).toHaveLength(0);

      // Still receives live ball
      const b3 = await insertBallForCycle(store, DEMO_MATCH_ID, 1, 3);
      hub.broadcast(DEMO_MATCH_ID, toWsBallMessage(b3));
      await waitForCount(messages, 2);
      expect(messages[1]).toMatchObject({ type: "ball", seq: 3 });
      ws.close();
    } finally {
      await hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("caps unscoped ?since=0 replay at maxReplayBalls and emits replay_truncated", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    for (let i = 1; i <= 6; i++) {
      await insertBallForCycle(store, DEMO_MATCH_ID, 1, i);
    }

    const server = http.createServer();
    const hub = new MatchWsHub({ store, maxReplayBalls: 3 });
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const { port } = server.address() as AddressInfo;

    try {
      const { ws, messages } = await connectWs(
        `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`,
      );
      await waitForCount(messages, 5); // connected + replay_truncated + balls 4,5,6

      expect(messages[1]).toMatchObject({
        type: "replay_truncated",
        requestedSince: 0,
        skippedToSeq: 3,
        returnedCount: 3,
      });
      expect(messages.filter((m) => m.type === "ball").map((m) => m.seq)).toEqual([4, 5, 6]);
      ws.close();
    } finally {
      await hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("handles Case 1 (same_match), Case 2a (same tournament), Case 2b (tournament_ended), and Case 4 (expired)", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);

    // Build Season 1 (completed, cycles 1 & 2) and Season 2 (live, cycles 3 & 4)
    const match = (await store.getMatch(DEMO_MATCH_ID))!;
    match.tournamentId = "ipl-2027-s2";
    match.fixtureId = "s2-sf-1";
    match.cycle = 4;
    await store.upsertMatch(match);

    await store.upsertTournament(
      {
        id: "ipl-2027-s1",
        seasonNumber: 1,
        seasonLabel: "Season 1",
        status: "completed",
        championTeamId: "csk",
        championTeamName: "Chennai Super Kings",
        createdAt: "2026-12-20T00:00:00.000Z",
        completedAt: "2026-12-21T00:00:00.000Z",
      },
      [
        {
          id: "s1-final-1",
          tournamentId: "ipl-2027-s1",
          round: "FINAL",
          slot: 1,
          teamAId: "csk",
          teamBId: "mi",
          status: "completed",
          toss: null,
          winnerTeamId: "csk",
          resultSummary: "CSK won by 12 runs",
          innings1: null,
          innings2: null,
          simulatedFast: false,
          cycle: 2,
          completedAt: "2026-12-21T00:00:00.000Z",
        },
      ],
    );
    await store.upsertTournament(
      {
        id: "ipl-2027-s2",
        seasonNumber: 2,
        seasonLabel: "Season 2",
        status: "live",
        championTeamId: null,
        championTeamName: null,
        createdAt: "2026-12-21T00:00:00.000Z",
        completedAt: null,
      },
      [
        {
          id: "s2-qf-1",
          tournamentId: "ipl-2027-s2",
          round: "QF",
          slot: 1,
          teamAId: "rcb",
          teamBId: "kkr",
          status: "completed",
          toss: null,
          winnerTeamId: "rcb",
          resultSummary: "RCB won by 5 wickets",
          innings1: null,
          innings2: null,
          simulatedFast: false,
          cycle: 3,
          completedAt: "2026-12-22T00:00:00.000Z",
        },
        {
          id: "s2-sf-1",
          tournamentId: "ipl-2027-s2",
          round: "SF",
          slot: 1,
          teamAId: "rcb",
          teamBId: "csk",
          status: "live",
          toss: null,
          winnerTeamId: null,
          resultSummary: null,
          innings1: null,
          innings2: null,
          simulatedFast: false,
          cycle: 4,
          completedAt: null,
        },
      ],
    );

    await insertBallForCycle(store, DEMO_MATCH_ID, 2, 1); // seq 1
    await insertBallForCycle(store, DEMO_MATCH_ID, 3, 1); // seq 2
    await insertBallForCycle(store, DEMO_MATCH_ID, 4, 1); // seq 3
    await insertBallForCycle(store, DEMO_MATCH_ID, 4, 2); // seq 4

    const server = http.createServer();
    const hub = new MatchWsHub({ store });
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const { port } = server.address() as AddressInfo;

    try {
      // Case 1: Same match (cycle 4, since 3 -> only seq 4)
      const c1 = await connectWs(`ws://127.0.0.1:${port}/ws?matchId=demo&cycle=4&since=3`);
      await waitForCount(c1.messages, 2);
      expect(c1.messages.filter((m) => m.type === "ball").map((m) => m.seq)).toEqual([4]);
      c1.ws.close();

      // Case 2a: Returned mid-tournament (watched cycle 3, now cycle 4 in Season 2)
      const c2a = await connectWs(`ws://127.0.0.1:${port}/ws?matchId=demo&cycle=3&since=0`);
      await waitForCount(c2a.messages, 2);
      expect(c2a.messages.filter((m) => m.type === "ball")).toHaveLength(0);
      expect(c2a.messages[1]).toMatchObject({
        type: "watch_state",
        reason: "match_ended_same_tournament",
        watchedCycle: 3,
        currentCycle: 4,
        fixture: { id: "s2-qf-1", resultSummary: "RCB won by 5 wickets" },
      });
      c2a.ws.close();

      // Case 2b: Returned after tournament ended (watched cycle 2 in Season 1, now Season 2)
      const c2b = await connectWs(`ws://127.0.0.1:${port}/ws?matchId=demo&cycle=2&since=0`);
      await waitForCount(c2b.messages, 2);
      expect(c2b.messages.filter((m) => m.type === "ball")).toHaveLength(0);
      expect(c2b.messages[1]).toMatchObject({
        type: "watch_state",
        reason: "tournament_ended",
        watchedCycle: 2,
        currentCycle: 4,
        tournament: { id: "ipl-2027-s1", championTeamName: "Chennai Super Kings" },
        fixture: { id: "s1-final-1", resultSummary: "CSK won by 12 runs" },
      });
      c2b.ws.close();

      // Case 4: Expired / pruned cycle (cycle 1 has no fixture record)
      const c4 = await connectWs(`ws://127.0.0.1:${port}/ws?matchId=demo&cycle=1&since=0`);
      await waitForCount(c4.messages, 2);
      expect(c4.messages.filter((m) => m.type === "ball")).toHaveLength(0);
      expect(c4.messages[1]).toMatchObject({
        type: "watch_state",
        reason: "expired",
        watchedCycle: 1,
        currentCycle: 4,
      });
      c4.ws.close();
    } finally {
      await hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("supports REST ?cycle=<C>, MAX_REPLAY_BALLS truncation, and GET /api/tournament?id=", async () => {
    const { createApp } = await import("../../src/server/index.js");
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    for (let i = 1; i <= 4; i++) {
      await insertBallForCycle(store, DEMO_MATCH_ID, i <= 2 ? 1 : 2, i);
    }

    const app = createApp({ store, maxReplayBalls: 2 });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const boundedRes = await fetch(`${baseUrl}/api/matches/demo/balls?since=0`);
      expect(boundedRes.status).toBe(200);
      const boundedJson = (await boundedRes.json()) as {
        balls: Array<{ seq: number }>;
        truncated: boolean;
        skippedToSeq: number;
      };
      expect(boundedJson.truncated).toBe(true);
      expect(boundedJson.skippedToSeq).toBe(2);
      expect(boundedJson.balls.map((b) => b.seq)).toEqual([3, 4]);

      const cycleRes = await fetch(`${baseUrl}/api/matches/demo/balls?cycle=1&since=0`);
      expect(cycleRes.status).toBe(200);
      const cycleJson = (await cycleRes.json()) as { balls: Array<{ seq: number }> };
      expect(cycleJson.balls.map((b) => b.seq)).toEqual([1, 2]);

      const badCycleRes = await fetch(`${baseUrl}/api/matches/demo/balls?cycle=0`);
      expect(badCycleRes.status).toBe(400);

      const tourRes = await fetch(`${baseUrl}/api/tournament?id=ipl-2027-s1`);
      expect(tourRes.status).toBe(200);
      const tourJson = (await tourRes.json()) as {
        season: { id: string };
        upcoming: Array<{
          seasonNumber: number;
          status: string;
          fixtures: Array<{ round: string; teamA: { shortName: string }; teamB: { shortName: string } }>;
        }>;
      };
      expect(tourJson.season.id).toBe("ipl-2027-s1");
      expect(tourJson.upcoming).toHaveLength(4);
      expect(tourJson.upcoming.map((u) => u.seasonNumber)).toEqual([2, 3, 4, 5]);
      expect(tourJson.upcoming.every((u) => u.status === "upcoming")).toBe(true);
      for (const up of tourJson.upcoming) {
        expect(up.fixtures).toHaveLength(4);
        expect(up.fixtures.every((f) => f.round === "QF" && f.teamA.shortName && f.teamB.shortName)).toBe(true);
      }

      const missingTourRes = await fetch(`${baseUrl}/api/tournament?id=does-not-exist`);
      expect(missingTourRes.status).toBe(404);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("cleans up unresponsive sockets via heartbeat ping/pong", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);

    const server = http.createServer();
    const hub = new MatchWsHub({ store, heartbeatIntervalMs: 40 });
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const { port } = server.address() as AddressInfo;

    try {
      // Healthy client responds to ping automatically (ws default autoPong=true)
      const healthy = await connectWs(`ws://127.0.0.1:${port}/ws?matchId=demo`);
      await waitForCount(healthy.messages, 1);

      // Unresponsive client disables autoPong so server terminates it on missed heartbeat
      const staleClosed = new Promise<void>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo`, {
          autoPong: false,
        });
        ws.once("close", () => resolve());
      });

      await staleClosed;
      const cleanupStart = Date.now();
      while (hub.getClientCount("demo") !== 1 && Date.now() - cleanupStart < 500) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(hub.getClientCount("demo")).toBe(1);
      expect(healthy.ws.readyState).toBe(WebSocket.OPEN);
      healthy.ws.close();
    } finally {
      await hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
