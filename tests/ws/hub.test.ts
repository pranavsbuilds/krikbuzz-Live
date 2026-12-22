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
