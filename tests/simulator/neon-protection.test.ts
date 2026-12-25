import type { AddressInfo } from "node:net";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_MATCH_ID, seedDemoMatch } from "../../src/server/db/seed.js";
import { createApp } from "../../src/server/index.js";
import { signJwt } from "../../src/server/modules/auth/index.js";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";
import { PgMatchStore } from "../../src/server/modules/matches/pg-store.js";
import {
  DemoSimulatorLoop,
  SimulatorService,
  parseIdleTimeoutMs,
} from "../../src/server/modules/simulator/index.js";

const TEST_SECRET = "neon-protection-test-secret";

describe("Neon Free protection: idle-gated loop & rolling ball retention", () => {
  const origSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    if (origSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = origSecret;
    }
  });

  it("pauses DemoSimulatorLoop when idle with 0 clients and wakes immediately on touchActivity()", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    let activeClients = 0;

    const service = new SimulatorService({
      store,
      broadcast: () => undefined,
      commentaryGenerator: async () => ({ commentary: "Line", source: "fallback" }),
    });
    const loop = new DemoSimulatorLoop(service, {
      matchId: DEMO_MATCH_ID,
      intervalMs: 25,
      idleTimeoutMs: 70,
      getActiveClients: () => activeClients,
    });

    try {
      loop.start();
      await new Promise((r) => setTimeout(r, 140));
      expect(loop.isPausedForIdle()).toBe(true);

      const seqWhenPaused = (await store.getMatch(DEMO_MATCH_ID))!.lastSeq;
      await new Promise((r) => setTimeout(r, 80));
      expect((await store.getMatch(DEMO_MATCH_ID))!.lastSeq).toBe(seqWhenPaused);

      // Wake up with activity
      loop.touchActivity();
      await new Promise((r) => setTimeout(r, 50));
      expect(loop.isPausedForIdle()).toBe(false);
      expect((await store.getMatch(DEMO_MATCH_ID))!.lastSeq).toBeGreaterThan(seqWhenPaused);

      // Keeping a WS client connected prevents idle pause
      activeClients = 1;
      await new Promise((r) => setTimeout(r, 120));
      expect(loop.isPausedForIdle()).toBe(false);
    } finally {
      loop.stop();
      await service.flushCommentary();
    }
  });

  it("excludes GET /api/health from onActivity while waking on match/balls/tournament/simulate", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const onActivity = vi.fn();
    const simulatorService = new SimulatorService({
      store,
      broadcast: () => undefined,
      commentaryGenerator: async () => ({ commentary: "Line", source: "fallback" }),
    });
    const app = createApp({ store, simulatorService, onActivity });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const adminToken = signJwt(
      { sub: "u-adm", email: "admin@krikbuzz.test", name: "Admin", role: "admin" },
      TEST_SECRET,
    );

    try {
      const { port } = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${port}`;

      // /api/health MUST NOT wake Neon
      expect((await fetch(`${baseUrl}/api/health`)).status).toBe(200);
      expect(onActivity).toHaveBeenCalledTimes(0);

      // Read/admin endpoints DO wake the simulator
      await fetch(`${baseUrl}/api/matches`);
      expect(onActivity).toHaveBeenCalledTimes(1);

      await fetch(`${baseUrl}/api/matches/demo/balls?since=0`);
      expect(onActivity).toHaveBeenCalledTimes(2);

      await fetch(`${baseUrl}/api/tournament`);
      expect(onActivity).toHaveBeenCalledTimes(3);

      await fetch(`${baseUrl}/api/matches/demo/simulate`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(onActivity).toHaveBeenCalledTimes(4);
    } finally {
      await simulatorService.flushCommentary();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("prunes old balls in MemoryMatchStore & SimulatorService rollover while keeping lastSeq monotonic", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);

    const service = new SimulatorService({
      store,
      broadcast: () => undefined,
      commentaryGenerator: async () => ({ commentary: "Line", source: "fallback" }),
      retentionCount: 5,
      defaultPreOverPauseTicks: 0,
    });

    // Complete Season 1 FINAL: 10 wickets in inn1, transition to inn2, 4 to win inn2, transition to cycle 2, then 1 dot
    for (let i = 0; i < 10; i++) await service.stepMatch(DEMO_MATCH_ID, "wicket");
    await service.stepMatch(DEMO_MATCH_ID, "dot"); // transition -> innings 2
    await service.stepMatch(DEMO_MATCH_ID, "4"); // wins match
    await service.stepMatch(DEMO_MATCH_ID, "dot"); // transition -> cycle 2 (triggers prune)
    await service.stepMatch(DEMO_MATCH_ID, "dot"); // ball #12 in cycle 2
    await service.flushCommentary();
    await new Promise((r) => setTimeout(r, 20));

    const match = await store.getMatch(DEMO_MATCH_ID);
    expect(match?.cycle).toBe(2);
    expect(match?.lastSeq).toBe(12);

    // Pruning runs at match_reset when lastSeq=11 (minSeqToKeep=7), keeping 7..11, then ball 12 is bowled
    const retained = await store.getBallsSince(DEMO_MATCH_ID, 0);
    expect(retained.map((b) => b.seq)).toEqual([7, 8, 9, 10, 11, 12]);
  });

  it("issues DELETE query with seq threshold in PgMatchStore.pruneBallsBefore", async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 42 });
    const pgStore = new PgMatchStore({ query } as unknown as Pool);

    const deleted = await pgStore.pruneBallsBefore("demo", 5001);
    expect(deleted).toBe(42);
    expect(query).toHaveBeenCalledWith(
      "DELETE FROM balls WHERE match_id = $1 AND seq < $2",
      ["demo", 5001],
    );
  });

  it("defaults SIM_IDLE_TIMEOUT_MS to 0 so DemoSimulatorLoop never pauses when unset or invalid", async () => {
    expect(parseIdleTimeoutMs(undefined)).toBe(0);
    expect(parseIdleTimeoutMs("")).toBe(0);
    expect(parseIdleTimeoutMs("0")).toBe(0);
    expect(parseIdleTimeoutMs("-100")).toBe(0);
    expect(parseIdleTimeoutMs("not-a-number")).toBe(0);
    expect(parseIdleTimeoutMs("180000")).toBe(180000);

    const origEnv = process.env.SIM_IDLE_TIMEOUT_MS;
    delete process.env.SIM_IDLE_TIMEOUT_MS;

    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const service = new SimulatorService({
      store,
      broadcast: () => undefined,
      commentaryGenerator: async () => ({ commentary: "Line", source: "fallback" }),
    });
    const loop = new DemoSimulatorLoop(service, {
      matchId: DEMO_MATCH_ID,
      intervalMs: 25,
      getActiveClients: () => 0,
    });

    try {
      loop.start();
      await new Promise((r) => setTimeout(r, 110));
      expect(loop.isPausedForIdle()).toBe(false);
      expect((await store.getMatch(DEMO_MATCH_ID))!.lastSeq).toBeGreaterThanOrEqual(2);
    } finally {
      loop.stop();
      await service.flushCommentary();
      if (origEnv !== undefined) {
        process.env.SIM_IDLE_TIMEOUT_MS = origEnv;
      }
    }
  });
});
