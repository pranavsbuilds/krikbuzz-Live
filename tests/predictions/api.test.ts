import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEMO_MATCH_ID, seedDemoMatch } from "../../src/server/db/seed.js";
import { createApp } from "../../src/server/index.js";
import { signJwt } from "../../src/server/modules/auth/index.js";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";
import { SimulatorService } from "../../src/server/modules/simulator/index.js";

const TEST_SECRET = "predictions-api-test-secret";

async function withApi(
  fn: (ctx: {
    baseUrl: string;
    store: MemoryMatchStore;
    simulatorService: SimulatorService;
    fanToken: string;
    fan2Token: string;
  }) => Promise<void>,
) {
  const store = new MemoryMatchStore();
  await seedDemoMatch(store);
  const simulatorService = new SimulatorService({
    store,
    broadcast: () => undefined,
    commentaryGenerator: async () => ({ commentary: "Test", source: "fallback" }),
  });
  const app = createApp({ store, simulatorService });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });

  const fanToken = signJwt(
    { sub: "u-fan-1", email: "fan1@test.com", name: "Aarav", role: "fan" },
    TEST_SECRET,
  );
  const fan2Token = signJwt(
    { sub: "u-fan-2", email: "fan2@test.com", name: "Diya", role: "fan" },
    TEST_SECRET,
  );

  try {
    const { port } = server.address() as AddressInfo;
    await fn({
      baseUrl: `http://127.0.0.1:${port}`,
      store,
      simulatorService,
      fanToken,
      fan2Token,
    });
  } finally {
    await simulatorService.flushCommentary();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

describe("M4-M2: Predictions API & Locking", () => {
  const origSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    if (origSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = origSecret;
  });

  it("enforces auth, validation, POST 201, duplicate POST 409, PUT 200/404, and GET endpoints", async () => {
    await withApi(async ({ baseUrl, fanToken }) => {
      const url = `${baseUrl}/api/matches/${DEMO_MATCH_ID}/predictions`;

      // 401 without Bearer token
      expect((await fetch(url, { method: "POST" })).status).toBe(401);
      expect((await fetch(url, { method: "PUT" })).status).toBe(401);
      expect((await fetch(url)).status).toBe(401);

      // 400 validation checks
      for (const badBody of [
        { innings: 3, over: 1, bucket: "0-5" },
        { innings: 1, over: 0, bucket: "0-5" },
        { innings: 1, over: 6, bucket: "0-5" },
        { innings: 1, over: 1.5, bucket: "0-5" },
        { innings: 1, over: 1, bucket: "12+" },
      ]) {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${fanToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(badBody),
        });
        expect(res.status).toBe(400);
      }

      // 404 on unknown match
      expect(
        (
          await fetch(`${baseUrl}/api/matches/missing/predictions`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${fanToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ innings: 1, over: 1, bucket: "0-5" }),
          })
        ).status,
      ).toBe(404);

      // 404 PUT when no prediction exists yet
      expect(
        (
          await fetch(url, {
            method: "PUT",
            headers: {
              Authorization: `Bearer ${fanToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ innings: 1, over: 1, bucket: "6-10" }),
          })
        ).status,
      ).toBe(404);

      // 201 POST first tap (1-indexed over 1 -> internal overNum 0)
      const createRes = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${fanToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ innings: 1, over: 1, bucket: "0-5" }),
      });
      expect(createRes.status).toBe(201);
      const created = await createRes.json();
      expect(created.prediction).toMatchObject({
        innings: 1,
        over: 1,
        overNum: 0,
        bucket: "0-5",
        status: "pending",
      });

      // 409 duplicate POST
      const dupRes = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${fanToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ innings: 1, over: 1, bucket: "11+" }),
      });
      expect(dupRes.status).toBe(409);

      // 200 PUT updates bucket before lock
      const putRes = await fetch(url, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${fanToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ innings: 1, over: 1, bucket: "11+" }),
      });
      expect(putRes.status).toBe(200);
      expect((await putRes.json()).prediction.bucket).toBe("11+");

      // GET /predictions returns fan's own prediction
      const mineRes = await fetch(url, {
        headers: { Authorization: `Bearer ${fanToken}` },
      });
      expect(mineRes.status).toBe(200);
      const mine = await mineRes.json();
      expect(mine.predictions).toHaveLength(1);
      expect(mine.predictions[0].bucket).toBe("11+");

      // GET /leaderboard is public and includes fan with 0 pts while pending
      const boardRes = await fetch(`${baseUrl}/api/matches/${DEMO_MATCH_ID}/leaderboard`);
      expect(boardRes.status).toBe(200);
      const board = await boardRes.json();
      expect(board.leaderboard).toEqual([
        {
          rank: 1,
          userId: "u-fan-1",
          name: "Aarav",
          points: 0,
          exactHits: 0,
          predictionsCount: 1,
          scoredCount: 0,
        },
      ]);
    });
  });

  it("locks over immediately on ball 1 even when ball 1 is a wide, while keeping future overs open", async () => {
    await withApi(async ({ baseUrl, simulatorService, fanToken, fan2Token }) => {
      const url = `${baseUrl}/api/matches/${DEMO_MATCH_ID}/predictions`;

      // Pre-place prediction for over 1 before ball 1
      expect(
        (
          await fetch(url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${fanToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ innings: 1, over: 1, bucket: "6-10" }),
          })
        ).status,
      ).toBe(201);

      // Bowl a wide (isLegal=false, legalBalls still 0)
      await simulatorService.stepMatch(DEMO_MATCH_ID, "wide");

      // PUT for over 1 is now locked (409)
      expect(
        (
          await fetch(url, {
            method: "PUT",
            headers: {
              Authorization: `Bearer ${fanToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ innings: 1, over: 1, bucket: "11+" }),
          })
        ).status,
      ).toBe(409);

      // POST for over 1 by another fan is also locked (409)
      expect(
        (
          await fetch(url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${fan2Token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ innings: 1, over: 1, bucket: "0-5" }),
          })
        ).status,
      ).toBe(409);

      // Over 2 is still open
      expect(
        (
          await fetch(url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${fan2Token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ innings: 1, over: 2, bucket: "6-10" }),
          })
        ).status,
      ).toBe(201);

      // Innings 2 is not open yet while Innings 1 is live
      expect(
        (
          await fetch(url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${fan2Token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ innings: 2, over: 1, bucket: "0-5" }),
          })
        ).status,
      ).toBe(409);
    });
  });

  it("closes Innings 1 and opens Innings 2 during innings_break, and closes all during completed", async () => {
    await withApi(async ({ baseUrl, store, fanToken }) => {
      const url = `${baseUrl}/api/matches/${DEMO_MATCH_ID}/predictions`;

      // Force innings_break while leaving currentInnings = 1 to verify phase rule directly
      await store.withTransaction(async (tx) => {
        const m = await tx.getMatchForUpdate(DEMO_MATCH_ID);
        m!.status = "innings_break";
        m!.currentInnings = 1;
        await tx.saveMatch(m!);
      });

      // Innings 1 closed
      expect(
        (
          await fetch(url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${fanToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ innings: 1, over: 5, bucket: "0-5" }),
          })
        ).status,
      ).toBe(409);

      // Innings 2 open (all 5 overs)
      expect(
        (
          await fetch(url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${fanToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ innings: 2, over: 1, bucket: "6-10" }),
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await fetch(url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${fanToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ innings: 2, over: 5, bucket: "11+" }),
          })
        ).status,
      ).toBe(201);

      // Completed closes everything
      await store.withTransaction(async (tx) => {
        const m = await tx.getMatchForUpdate(DEMO_MATCH_ID);
        m!.status = "completed";
        await tx.saveMatch(m!);
      });

      expect(
        (
          await fetch(url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${fanToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ innings: 2, over: 2, bucket: "0-5" }),
          })
        ).status,
      ).toBe(409);
    });
  });

  it("serializes concurrent POST and stepMatch via the shared per-match mutex", async () => {
    await withApi(async ({ baseUrl, simulatorService, fanToken }) => {
      const url = `${baseUrl}/api/matches/${DEMO_MATCH_ID}/predictions`;

      const [postRes] = await Promise.all([
        fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${fanToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ innings: 1, over: 1, bucket: "0-5" }),
        }),
        simulatorService.stepMatch(DEMO_MATCH_ID, "dot"),
      ]);

      // Either POST won the lock before ball 1 (201) or lost after ball 1 (409) — never 500
      expect([201, 409]).toContain(postRes.status);
    });
  });
});
