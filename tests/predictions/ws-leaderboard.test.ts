import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { DEMO_MATCH_ID, seedDemoMatch } from "../../src/server/db/seed.js";
import { createApp } from "../../src/server/index.js";
import { signJwt } from "../../src/server/modules/auth/index.js";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";
import { SimulatorService } from "../../src/server/modules/simulator/index.js";
import { MatchWsHub, type WsMatchEvent } from "../../src/server/modules/ws/index.js";

const TEST_SECRET = "ws-leaderboard-test-secret";

describe("M4-M5: WebSocket leaderboard_update broadcast", () => {
  const origSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    if (origSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = origSecret;
  });

  it("broadcasts leaderboard_update over /ws after an over is scored", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const hub = new MatchWsHub({ store });
    const simulatorService = new SimulatorService({
      store,
      broadcast: (matchId, evt) => hub.broadcast(matchId, evt),
      commentaryGenerator: async () => ({ commentary: "Line", source: "fallback" }),
      defaultPreOverPauseTicks: 0,
    });

    const app = createApp({ store, simulatorService });
    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((resolve) => server.listen(0, () => resolve()));

    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsUrl = `ws://127.0.0.1:${port}/ws?matchId=${DEMO_MATCH_ID}&since=0`;

    const received: WsMatchEvent[] = [];
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.on("message", (raw) => {
      received.push(JSON.parse(String(raw)) as WsMatchEvent);
    });

    try {
      const fanToken = signJwt(
        { sub: "u-ws-1", email: "ws1@test.com", name: "Rohan", role: "fan" },
        TEST_SECRET,
      );

      // Predict 0-5 for Over 1
      const postRes = await fetch(`${baseUrl}/api/matches/${DEMO_MATCH_ID}/predictions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${fanToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ innings: 1, over: 1, bucket: "0-5" }),
      });
      expect(postRes.status).toBe(201);

      // Bowl 6 dots (0 runs -> exact match -> 10 pts)
      for (let i = 0; i < 6; i++) {
        await simulatorService.stepMatch(DEMO_MATCH_ID, "dot");
      }

      // Wait briefly for WS frame delivery
      await new Promise<void>((resolve) => setTimeout(resolve, 60));

      const lbUpdate = received.find((e) => e.type === "leaderboard_update");
      expect(lbUpdate).toBeDefined();
      if (lbUpdate?.type === "leaderboard_update") {
        expect(lbUpdate.innings).toBe(1);
        expect(lbUpdate.overNum).toBe(0);
        expect(lbUpdate.scope).toBe("season");
        expect(lbUpdate.leaderboard).toEqual([
          {
            rank: 1,
            userId: "u-ws-1",
            name: "Rohan",
            points: 10,
            exactHits: 1,
            predictionsCount: 1,
            scoredCount: 1,
          },
        ]);
        expect(lbUpdate.matchLeaderboard).toEqual(lbUpdate.leaderboard);
      }
    } finally {
      ws.close();
      await simulatorService.flushCommentary();
      await hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
