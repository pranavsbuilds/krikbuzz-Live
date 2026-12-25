import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { DEMO_MATCH_ID, seedDemoMatch } from "../../src/server/db/seed.js";
import { createApp } from "../../src/server/index.js";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";
import { PgMatchStore } from "../../src/server/modules/matches/pg-store.js";
import { MatchWsHub, toWsBallMessage } from "../../src/server/modules/ws/index.js";

async function seedBall(store: MemoryMatchStore, cycle: number, overNum = 0) {
  return store.withTransaction((tx) =>
    tx.insertBall(DEMO_MATCH_ID, {
      cycle,
      innings: 1,
      overNum,
      ballInOver: 1,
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

function connectWs(url: string): Promise<{
  ws: WebSocket;
  messages: Array<Record<string, unknown>>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (raw) => {
      messages.push(JSON.parse(raw.toString()) as Record<string, unknown>);
    });
    ws.once("open", () => resolve({ ws, messages }));
    ws.once("error", reject);
  });
}

async function waitForCount(
  messages: Array<Record<string, unknown>>,
  count: number,
  timeoutMs = 2000,
): Promise<void> {
  const start = Date.now();
  while (messages.length < count) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for ${count} WS messages (got ${messages.length})`);
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("Replay & Retention Edge Cases", () => {
  it("replays cycle balls in ascending seq order without duplicates when live balls arrive concurrently", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    await seedBall(store, 1); // seq 1
    await seedBall(store, 1); // seq 2

    const server = http.createServer();
    const hub = new MatchWsHub({ store, maxReplayBalls: 50 });
    hub.attach(server);
    await new Promise<void>((r) => server.listen(0, r));
    const { port } = server.address() as AddressInfo;

    try {
      const { ws, messages } = await connectWs(
        `ws://127.0.0.1:${port}/ws?matchId=demo&cycle=1&since=0`,
      );
      await waitForCount(messages, 3); // connected + seq 1 + seq 2

      // Broadcast live ball seq 3
      const b3 = await seedBall(store, 1);
      hub.broadcast(DEMO_MATCH_ID, toWsBallMessage(b3));
      await waitForCount(messages, 4);

      const ballSeqs = messages
        .filter((m) => m.type === "ball")
        .map((m) => Number(m.seq));
      expect(ballSeqs).toEqual([1, 2, 3]);
      ws.close();
    } finally {
      await hub.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("ignores invalid cycle query param on WS without crashing and validates REST params", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    for (let i = 1; i <= 4; i++) {
      await seedBall(store, 1);
    }

    const app = createApp({ store, maxReplayBalls: 2 });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Negative or non-numeric since -> 400
      const badSince = await fetch(`${baseUrl}/api/matches/demo/balls?since=-1`);
      expect(badSince.status).toBe(400);

      // Unknown match -> 404
      const missingMatch = await fetch(`${baseUrl}/api/matches/unknown-id/balls?since=0`);
      expect(missingMatch.status).toBe(404);

      // Scoped ?cycle=1&since=0 returns all cycle balls untruncated even when count > maxReplayBalls
      const cycleAll = await fetch(`${baseUrl}/api/matches/demo/balls?cycle=1&since=0`);
      expect(cycleAll.status).toBe(200);
      const cycleJson = (await cycleAll.json()) as {
        balls: Array<{ seq: number }>;
        truncated: boolean;
        skippedToSeq: number | null;
      };
      expect(cycleJson.truncated).toBe(false);
      expect(cycleJson.skippedToSeq).toBeNull();
      expect(cycleJson.balls.map((b) => b.seq)).toEqual([1, 2, 3, 4]);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("rolls back and releases PG client if pruneOldestCompletedTournaments fails mid-transaction", async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql.trim());
        if (sql.includes("SELECT id FROM tournaments")) {
          return { rows: [{ id: "ipl-2027-s1" }, { id: "ipl-2027-s2" }], rowCount: 2 };
        }
        if (sql.includes("SELECT DISTINCT cycle")) {
          throw new Error("Simulated DB failure");
        }
        return { rows: [], rowCount: 0 };
      }),
      release: vi.fn(),
    } as unknown as PoolClient;
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;

    const pgStore = new PgMatchStore(pool);
    await expect(
      pgStore.pruneOldestCompletedTournaments("demo", 1, "ipl-2027-s3"),
    ).rejects.toThrow("Simulated DB failure");

    expect(queries[0]).toBe("BEGIN");
    expect(queries[queries.length - 1]).toBe("ROLLBACK");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("skips DELETE FROM balls/predictions when overflow tournament has only fast-simulated (null cycle) fixtures", async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql.trim());
        if (sql.includes("SELECT id FROM tournaments")) {
          return { rows: [{ id: "ipl-2027-s1" }], rowCount: 1 };
        }
        if (sql.includes("SELECT DISTINCT cycle")) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 1 };
      }),
      release: vi.fn(),
    } as unknown as PoolClient;
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;

    const pgStore = new PgMatchStore(pool);
    const pruned = await pgStore.pruneOldestCompletedTournaments("demo", 0);

    expect(pruned).toBe(1);
    expect(queries.some((q) => q.includes("DELETE FROM balls"))).toBe(false);
    expect(queries.some((q) => q.includes("DELETE FROM predictions"))).toBe(false);
    expect(queries.some((q) => q.includes("DELETE FROM tournaments"))).toBe(true);
    expect(queries[queries.length - 1]).toBe("COMMIT");
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});
