import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/index.js";
import { DEMO_MATCH_ID, seedDemoMatch } from "../../src/server/db/seed.js";
import { signJwt } from "../../src/server/modules/auth/index.js";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";
import { SimulatorService } from "../../src/server/modules/simulator/index.js";

const TEST_SECRET = "api-test-jwt-secret-bs-m7";

async function withApi(fn: (baseUrl: string, store: MemoryMatchStore) => Promise<void>) {
  const store = new MemoryMatchStore();
  await seedDemoMatch(store);
  const simulatorService = new SimulatorService({
    store,
    broadcast: () => undefined,
    commentaryGenerator: async () => ({ commentary: "Grounded test line.", source: "fallback" }),
  });
  const app = createApp({ store, simulatorService });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });

  try {
    const { port } = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${port}`, store);
  } finally {
    await simulatorService.flushCommentary();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

describe("BS-M7: REST API contracts", () => {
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

  it("GET /api/matches returns demo with scorecard, toss, and tournament stage", async () => {
    await withApi(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/matches`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.matches).toHaveLength(1);
      expect(data.matches[0]).toMatchObject({
        id: DEMO_MATCH_ID,
        status: "live",
        cycle: 1,
        currentInnings: 1,
        tournament: { seasonNumber: 1, round: "FINAL", slot: 1 },
      });
      expect(data.matches[0].toss).toBeDefined();
      expect(data.matches[0].scorecard.overs).toBe("0.0");
    });
  });

  it("GET /api/tournament returns active season bracket with completed QF/SF and live FINAL", async () => {
    await withApi(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/tournament`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.season.seasonNumber).toBe(1);
      expect(data.season.fixtures).toHaveLength(7);
      expect(data.season.fixtures.filter((f: { round: string; status: string }) => f.round === "QF" && f.status === "completed")).toHaveLength(4);
      expect(data.season.fixtures.filter((f: { round: string; status: string }) => f.round === "SF" && f.status === "completed")).toHaveLength(2);
      expect(data.season.fixtures.filter((f: { round: string; status: string }) => f.round === "FINAL" && f.status === "live")).toHaveLength(1);
      expect(data.history).toEqual([]);
    });
  });

  it("POST /api/matches/:id/simulate enforces auth/roles/validation and GET /balls?since=<seq> replays accurately", async () => {
    const fanToken = signJwt(
      { sub: "u-fan", email: "fan@krikbuzz.test", name: "Fan", role: "fan" },
      TEST_SECRET,
    );
    const adminToken = signJwt(
      { sub: "u-adm", email: "admin@krikbuzz.test", name: "Admin", role: "admin" },
      TEST_SECRET,
    );

    await withApi(async (baseUrl) => {
      // 401 without token
      expect((await fetch(`${baseUrl}/api/matches/demo/simulate`, { method: "POST" })).status).toBe(401);

      // 403 for fan
      expect(
        (
          await fetch(`${baseUrl}/api/matches/demo/simulate`, {
            method: "POST",
            headers: { Authorization: `Bearer ${fanToken}` },
          })
        ).status,
      ).toBe(403);

      // 400 for invalid scenario
      expect(
        (
          await fetch(`${baseUrl}/api/matches/demo/simulate`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${adminToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ scenario: "super_six" }),
          })
        ).status,
      ).toBe(400);

      // 404 for unknown match
      expect(
        (
          await fetch(`${baseUrl}/api/matches/unknown/simulate`, {
            method: "POST",
            headers: { Authorization: `Bearer ${adminToken}` },
          })
        ).status,
      ).toBe(404);

      // 200 default random (empty body)
      const r1 = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(r1.status).toBe(200);
      expect((await r1.json()).balls).toHaveLength(1);

      // 200 scripted wide
      const rWide = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ scenario: "wide" }),
      });
      expect(rWide.status).toBe(200);
      const wideJson = await rWide.json();
      expect(wideJson.balls[0]).toMatchObject({ extrasType: "wide", isLegal: false });

      // 200 scripted end_of_over
      const rEoo = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ scenario: "end_of_over" }),
      });
      expect(rEoo.status).toBe(200);
      const eooJson = await rEoo.json();
      expect(eooJson.balls.length).toBeGreaterThanOrEqual(1);

      // Invalid since -> 400
      expect((await fetch(`${baseUrl}/api/matches/demo/balls?since=abc`)).status).toBe(400);

      // Unknown match -> 404
      expect((await fetch(`${baseUrl}/api/matches/missing/balls?since=0`)).status).toBe(404);

      // Replay since=1 returns ascending seq > 1
      const replayRes = await fetch(`${baseUrl}/api/matches/demo/balls?since=1`);
      expect(replayRes.status).toBe(200);
      const replay = await replayRes.json();
      expect(replay.balls.length).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < replay.balls.length; i++) {
        expect(replay.balls[i].seq).toBe(i + 2);
      }
    });
  });
});
