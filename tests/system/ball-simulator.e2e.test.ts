import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../../src/server/index.js";
import { DEMO_MATCH_ID, seedDemoMatch } from "../../src/server/db/seed.js";
import { signJwt } from "../../src/server/modules/auth/index.js";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";
import {
  DemoSimulatorLoop,
  SimulatorService,
} from "../../src/server/modules/simulator/index.js";
import { MatchWsHub, type WsMatchEvent } from "../../src/server/modules/ws/index.js";

const E2E_SECRET = "e2e-test-jwt-secret-bs-m8";

function connectClient(url: string): Promise<{
  ws: WebSocket;
  messages: Array<Record<string, unknown>>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (raw) => {
      messages.push(JSON.parse(raw.toString()));
    });
    ws.once("open", () => resolve({ ws, messages }));
    ws.once("error", reject);
  });
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3000,
  label = "condition",
): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("BS-M8: Full Ball Simulator System E2E", () => {
  const origSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    process.env.JWT_SECRET = E2E_SECRET;
  });

  afterEach(() => {
    if (origSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = origSecret;
    }
  });

  it("boots live in Final, fans out to 50 WS clients < 1s, replays after disconnect, and rolls over monotonically", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);

    const hub = new MatchWsHub({ store });
    const emitted: WsMatchEvent[] = [];
    const simulatorService = new SimulatorService({
      store,
      broadcast: (matchId, evt) => {
        emitted.push(evt);
        hub.broadcast(matchId, evt);
      },
      commentaryGenerator: async (ball) => ({
        commentary: `${ball.overLabel} Grounded E2E line for ${ball.batterName}.`,
        source: "fallback",
      }),
    });

    const app = createApp({ store, simulatorService });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    const loop = new DemoSimulatorLoop(simulatorService, {
      matchId: DEMO_MATCH_ID,
      intervalMs: 60,
    });

    const adminToken = signJwt(
      { sub: "e2e-admin", email: "admin@krikbuzz.test", name: "Admin", role: "admin" },
      E2E_SECRET,
    );

    try {
      // 1. Verify /api/health
      const healthRes = await fetch(`${baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({ status: "ok" });

      // 2. Verify boot tournament state: live Final with completed QF1-QF4 & SF1-SF2
      const tourRes = await fetch(`${baseUrl}/api/tournament`);
      expect(tourRes.status).toBe(200);
      const tour = await tourRes.json();
      expect(tour.season.seasonNumber).toBe(1);
      expect(tour.season.fixtures.filter((f: { round: string; status: string }) => f.round === "QF" && f.status === "completed")).toHaveLength(4);
      expect(tour.season.fixtures.filter((f: { round: string; status: string }) => f.round === "SF" && f.status === "completed")).toHaveLength(2);
      expect(tour.season.fixtures.filter((f: { round: string; status: string }) => f.round === "FINAL" && f.status === "live")).toHaveLength(1);

      // 3. Connect 50 concurrent WS clients
      const clients = await Promise.all(
        Array.from({ length: 50 }, () => connectClient(`${wsUrl}?matchId=demo&since=0`)),
      );
      await waitFor(
        () => clients.every((c) => c.messages.some((m) => m.type === "connected")),
        2000,
        "50 clients connected",
      );

      // 4. Start auto-loop and verify all 50 clients receive live balls + commentary patches < 1s
      const tStart = performance.now();
      loop.start();
      await waitFor(
        () =>
          clients.every(
            (c) =>
              c.messages.filter((m) => m.type === "ball").length >= 1 &&
              c.messages.filter((m) => m.type === "commentary").length >= 1,
          ),
        1000,
        "50 clients receive ball + commentary within 1s",
      );
      expect(performance.now() - tStart).toBeLessThan(1000);
      loop.stop();
      await simulatorService.flushCommentary();

      // 5. Disconnect client #0, trigger admin scripted scenarios, reconnect with since=<lastSeq>
      const reconnecting = clients[0];
      const lastSeqSeen = Math.max(
        ...reconnecting.messages
          .filter((m) => m.type === "ball")
          .map((m) => Number(m.seq)),
      );
      reconnecting.ws.close();

      for (const scenario of ["wide", "no_ball", "wicket", "end_of_over"] as const) {
        const res = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${adminToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ scenario }),
        });
        expect(res.status).toBe(200);
      }
      await simulatorService.flushCommentary();

      const expectedLatestSeq = (await store.getMatch(DEMO_MATCH_ID))!.lastSeq;
      expect(expectedLatestSeq).toBeGreaterThan(lastSeqSeen);

      const caughtUp = await connectClient(
        `${wsUrl}?matchId=demo&since=${lastSeqSeen}`,
      );
      const expectedMissedCount = expectedLatestSeq - lastSeqSeen;
      await waitFor(
        () => caughtUp.messages.filter((m) => m.type === "ball").length === expectedMissedCount,
        2000,
        "reconnected client catch-up",
      );
      const replayedSeqs = caughtUp.messages
        .filter((m) => m.type === "ball")
        .map((m) => Number(m.seq));
      expect(replayedSeqs).toEqual(
        Array.from({ length: expectedMissedCount }, (_, i) => lastSeqSeen + 1 + i),
      );

      // 6. Drive current match to completion & rollover into Season 2 QF1 with monotonic seq
      let safety = 0;
      while (safety < 120) {
        const matchNow = await store.getMatch(DEMO_MATCH_ID);
        if (matchNow?.cycle === 2) break;
        const scenario =
          matchNow?.currentInnings === 1 && matchNow.status === "live"
            ? "wicket"
            : matchNow?.currentInnings === 2 && matchNow.status === "live"
              ? "6"
              : "dot";
        await fetch(`${baseUrl}/api/matches/demo/simulate`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${adminToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ scenario }),
        });
        safety += 1;
      }
      await simulatorService.flushCommentary();

      const matchAfterRollover = await store.getMatch(DEMO_MATCH_ID);
      expect(matchAfterRollover?.cycle).toBe(2);
      expect(matchAfterRollover?.lastSeq).toBeGreaterThan(expectedLatestSeq);

      const matchEndEvt = emitted.find((e) => e.type === "match_end");
      expect(matchEndEvt).toBeDefined();
      const resetEvt = emitted.find((e) => e.type === "match_reset");
      expect(resetEvt).toBeDefined();

      // Verify tournament history recorded Season 1 champion
      const tourAfter = await (await fetch(`${baseUrl}/api/tournament`)).json();
      expect(tourAfter.season.seasonNumber).toBe(2);
      expect(tourAfter.history).toHaveLength(1);
      expect(tourAfter.history[0].championTeamId).toBeTruthy();

      // Cleanup sockets
      caughtUp.ws.close();
      for (const c of clients.slice(1)) c.ws.close();
    } finally {
      loop.stop();
      await simulatorService.flushCommentary();
      await hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("M4: verifies live-only default, mid-tournament/post-tournament watch_state, cycle replay API, and tournament pruning", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);

    const hub = new MatchWsHub({ store, maxReplayBalls: 50 });
    const simulatorService = new SimulatorService({
      store,
      broadcast: (matchId, evt) => hub.broadcast(matchId, evt),
      commentaryGenerator: async (ball) => ({
        commentary: `${ball.overLabel} E2E line for ${ball.batterName}.`,
        source: "fallback",
      }),
      tournamentRetentionCount: 1,
      defaultPreOverPauseTicks: 0,
    });

    const app = createApp({ store, simulatorService, maxReplayBalls: 50 });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    const adminToken = signJwt(
      { sub: "e2e-admin", email: "admin@krikbuzz.test", name: "Admin", role: "admin" },
      E2E_SECRET,
    );

    const simulate = async (scenario: string) => {
      const res = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ scenario }),
      });
      expect(res.status).toBe(200);
    };

    const advanceToCycle = async (targetCycle: number) => {
      let safety = 0;
      while (safety < 120) {
        const matchNow = await store.getMatch(DEMO_MATCH_ID);
        if (matchNow?.cycle === targetCycle) return;
        const scenario =
          matchNow?.currentInnings === 1 && matchNow.status === "live"
            ? "wicket"
            : matchNow?.currentInnings === 2 && matchNow.status === "live"
              ? "6"
              : "dot";
        await simulate(scenario);
        safety += 1;
      }
      throw new Error(`Did not reach cycle ${targetCycle}`);
    };

    try {
      // Seed 2 balls in Season 1 FINAL (cycle 1)
      await simulate("dot");
      await simulate("4");
      const seqAfterTwo = (await store.getMatch(DEMO_MATCH_ID))!.lastSeq;
      expect(seqAfterTwo).toBe(2);

      // 1. Brand-new client omitting `since` gets live-only (0 historic balls)
      const freshClient = await connectClient(`${wsUrl}?matchId=demo`);
      await waitFor(
        () => freshClient.messages.some((m) => m.type === "connected"),
        2000,
        "fresh client connected",
      );
      await new Promise((r) => setTimeout(r, 40));
      expect(freshClient.messages.filter((m) => m.type === "ball")).toHaveLength(0);
      freshClient.ws.close();

      // 2. Roll Season 1 FINAL -> Season 2 QF1 (cycle 2)
      await advanceToCycle(2);
      const seqAtSeason2Start = (await store.getMatch(DEMO_MATCH_ID))!.lastSeq;

      // Client returning from Season 1 (cycle 1, since=1) gets tournament_ended and 0 balls
      const postTourClient = await connectClient(
        `${wsUrl}?matchId=demo&cycle=1&since=1`,
      );
      await waitFor(
        () => postTourClient.messages.some((m) => m.type === "watch_state"),
        2000,
        "tournament_ended watch_state",
      );
      expect(postTourClient.messages.filter((m) => m.type === "ball")).toHaveLength(0);
      expect(postTourClient.messages.find((m) => m.type === "watch_state")).toMatchObject({
        type: "watch_state",
        reason: "tournament_ended",
        watchedCycle: 1,
        currentCycle: 2,
        tournament: { id: "ipl-2027-s1" },
      });
      postTourClient.ws.close();

      // 3. Play 2 balls in Season 2 QF1 (cycle 2), then roll into Season 2 QF2 (cycle 3)
      await simulate("dot");
      await simulate("4");
      const midCycle2Seq = (await store.getMatch(DEMO_MATCH_ID))!.lastSeq;
      await advanceToCycle(3);

      // Client returning from Season 2 QF1 gets match_ended_same_tournament and 0 skipped balls
      const midTourClient = await connectClient(
        `${wsUrl}?matchId=demo&cycle=2&since=${midCycle2Seq}`,
      );
      await waitFor(
        () => midTourClient.messages.some((m) => m.type === "watch_state"),
        2000,
        "match_ended_same_tournament watch_state",
      );
      expect(midTourClient.messages.filter((m) => m.type === "ball")).toHaveLength(0);
      expect(midTourClient.messages.find((m) => m.type === "watch_state")).toMatchObject({
        type: "watch_state",
        reason: "match_ended_same_tournament",
        watchedCycle: 2,
        currentCycle: 3,
      });
      midTourClient.ws.close();

      // Remaining balls of cycle 2 are still fetchable for paced 1 ball/s replay
      const replayRes = await fetch(
        `${baseUrl}/api/matches/demo/balls?cycle=2&since=${midCycle2Seq}`,
      );
      expect(replayRes.status).toBe(200);
      const replayJson = (await replayRes.json()) as {
        balls: Array<{ seq: number; cycle: number }>;
      };
      expect(replayJson.balls.length).toBeGreaterThan(0);
      expect(replayJson.balls.every((b) => b.cycle === 2 && b.seq > midCycle2Seq)).toBe(true);

      // 4. Advance rest of Season 2 (cycles 3 -> 9 -> Season 3) so Season 1 is pruned (> retentionCount=1)
      let safety = 0;
      while (safety < 12) {
        const matchNow = await store.getMatch(DEMO_MATCH_ID);
        if (matchNow?.tournamentId === "ipl-2027-s3") break;
        await advanceToCycle((matchNow?.cycle ?? 3) + 1);
        safety += 1;
      }
      await simulatorService.flushCommentary();
      await new Promise((r) => setTimeout(r, 40));

      const matchSeason3 = await store.getMatch(DEMO_MATCH_ID);
      expect(matchSeason3?.tournamentId).toBe("ipl-2027-s3");
      expect(matchSeason3!.lastSeq).toBeGreaterThan(seqAtSeason2Start);
      expect(await store.getTournamentById("ipl-2027-s1")).toBeNull();
      expect(await store.getTournamentById("ipl-2027-s2")).not.toBeNull();
      expect(await store.getCycleBalls(DEMO_MATCH_ID, 1, undefined, 0)).toHaveLength(0);

      // Returning client from pruned Season 1 gets expired watch_state
      const expiredClient = await connectClient(
        `${wsUrl}?matchId=demo&cycle=1&since=0`,
      );
      await waitFor(
        () => expiredClient.messages.some((m) => m.type === "watch_state"),
        2000,
        "expired watch_state",
      );
      expect(expiredClient.messages.find((m) => m.type === "watch_state")).toMatchObject({
        type: "watch_state",
        reason: "expired",
        watchedCycle: 1,
      });
      expiredClient.ws.close();
    } finally {
      await simulatorService.flushCommentary();
      await hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
