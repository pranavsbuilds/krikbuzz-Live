import { describe, expect, it } from "vitest";
import { DEMO_MATCH_ID, seedDemoMatch } from "../../src/server/db/seed.js";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";
import { PredictionsService } from "../../src/server/modules/predictions/service.js";
import { SimulatorService } from "../../src/server/modules/simulator/index.js";
import type { WsMatchEvent } from "../../src/server/modules/ws/index.js";

describe("M4-M4: Atomic scoring, transition split & pre-over pause", () => {
  it("splits transition from ball 1 and persists the 3-tick pre-over pause countdown", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const events: WsMatchEvent[] = [];

    const service = new SimulatorService({
      store,
      broadcast: (_matchId, evt) => events.push(evt),
      commentaryGenerator: async () => ({ commentary: "Line", source: "fallback" }),
      defaultPreOverPauseTicks: 3,
    });

    // End innings 1 via 10 wickets
    for (let i = 0; i < 10; i++) {
      await service.stepMatch(DEMO_MATCH_ID, "wicket");
    }

    // Transition step emits new_innings with 0 balls and sets preOverPauseTicks = 3
    const transition = await service.stepMatch(DEMO_MATCH_ID, "dot");
    expect(transition.balls).toHaveLength(0);
    expect(transition.events.map((e) => e.type)).toEqual(["new_innings"]);
    expect((await store.getMatch(DEMO_MATCH_ID))?.engineState.preOverPauseTicks).toBe(3);

    // Next 3 ticks decrement pause countdown without bowling
    for (const expectedRemaining of [2, 1, 0]) {
      const pauseStep = await service.stepMatch(DEMO_MATCH_ID, "dot");
      expect(pauseStep.balls).toHaveLength(0);
      expect(
        (await store.getMatch(DEMO_MATCH_ID))?.engineState.preOverPauseTicks,
      ).toBe(expectedRemaining);
    }

    // 4th tick after transition bowls ball 1 of innings 2
    const firstBall = await service.stepMatch(DEMO_MATCH_ID, "1");
    expect(firstBall.balls).toHaveLength(1);
    expect(firstBall.balls[0]).toMatchObject({ innings: 2, overNum: 0, ballInOver: 1 });
    await service.flushCommentary();
  });

  it("scores completed overs atomically and broadcasts leaderboard_update post-commit", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const events: WsMatchEvent[] = [];

    const simulatorService = new SimulatorService({
      store,
      broadcast: (_matchId, evt) => events.push(evt),
      commentaryGenerator: async () => ({ commentary: "Line", source: "fallback" }),
      defaultPreOverPauseTicks: 0,
    });
    const predictionsService = new PredictionsService({
      store,
      mutex: simulatorService.getMutex(),
    });

    // Place predictions for Over 1 (actual will be 6x1 = 6 runs -> "6-10")
    await predictionsService.placePrediction({
      matchId: DEMO_MATCH_ID,
      userId: "u1",
      userName: "Aarav",
      innings: 1,
      over: 1,
      bucket: "6-10", // exact -> 10
    });
    await predictionsService.placePrediction({
      matchId: DEMO_MATCH_ID,
      userId: "u2",
      userName: "Diya",
      innings: 1,
      over: 1,
      bucket: "0-5", // adjacent -> 3
    });
    await predictionsService.placePrediction({
      matchId: DEMO_MATCH_ID,
      userId: "u3",
      userName: "Kabir",
      innings: 1,
      over: 1,
      bucket: "11+", // adjacent -> 3
    });

    // Bowl 6 singles to finish Over 1
    for (let i = 0; i < 6; i++) {
      await simulatorService.stepMatch(DEMO_MATCH_ID, "1");
    }

    const lbEvents = events.filter((e) => e.type === "leaderboard_update");
    expect(lbEvents).toHaveLength(1);
    if (lbEvents[0]?.type === "leaderboard_update") {
      expect(lbEvents[0].innings).toBe(1);
      expect(lbEvents[0].overNum).toBe(0);
      expect(lbEvents[0].leaderboard.map((e) => ({ name: e.name, points: e.points }))).toEqual([
        { name: "Aarav", points: 10 },
        { name: "Diya", points: 3 },
        { name: "Kabir", points: 3 },
      ]);
    }
    await simulatorService.flushCommentary();
  });

  it("scores partial over and voids unbowled overs on early innings end (all-out mid-over)", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const events: WsMatchEvent[] = [];

    const simulatorService = new SimulatorService({
      store,
      broadcast: (_matchId, evt) => events.push(evt),
      commentaryGenerator: async () => ({ commentary: "Line", source: "fallback" }),
      defaultPreOverPauseTicks: 0,
    });
    const predictionsService = new PredictionsService({
      store,
      mutex: simulatorService.getMutex(),
    });

    // Pre-predict Over 2 (will be partial with 4 runs -> "0-5") and Over 5 (will be voided)
    await predictionsService.placePrediction({
      matchId: DEMO_MATCH_ID,
      userId: "u1",
      userName: "Aarav",
      innings: 1,
      over: 2,
      bucket: "0-5",
    });
    await predictionsService.placePrediction({
      matchId: DEMO_MATCH_ID,
      userId: "u1",
      userName: "Aarav",
      innings: 1,
      over: 5,
      bucket: "11+",
    });

    // Over 1: 6 dots
    for (let i = 0; i < 6; i++) await simulatorService.stepMatch(DEMO_MATCH_ID, "dot");
    // Over 2: hit a 4, then lose 10 wickets -> innings ends mid-over (or early)
    await simulatorService.stepMatch(DEMO_MATCH_ID, "4");
    for (let i = 0; i < 10; i++) {
      const m = await store.getMatch(DEMO_MATCH_ID);
      if (m?.status === "innings_break") break;
      await simulatorService.stepMatch(DEMO_MATCH_ID, "wicket");
    }

    const mine = await predictionsService.getUserPredictions(DEMO_MATCH_ID, "u1");
    const over2 = mine.predictions.find((p) => p.over === 2);
    const over5 = mine.predictions.find((p) => p.over === 5);

    expect(over2).toMatchObject({
      status: "scored",
      actualRuns: 4,
      actualBucket: "0-5",
      points: 10,
    });
    expect(over5).toMatchObject({
      status: "void",
      actualRuns: null,
      actualBucket: null,
      points: null,
    });

    await simulatorService.flushCommentary();
  });

  it("rolls back the ball and does not broadcast when in-transaction scoring throws", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const events: WsMatchEvent[] = [];

    const origWithTx = store.withTransaction.bind(store);
    store.withTransaction = async (fn) =>
      origWithTx((tx) =>
        fn({
          ...tx,
          scorePendingOverPredictions: async () => {
            throw new Error("Scoring failure");
          },
        }),
      );

    const service = new SimulatorService({
      store,
      broadcast: (_matchId, evt) => events.push(evt),
      commentaryGenerator: async () => ({ commentary: "Line", source: "fallback" }),
      defaultPreOverPauseTicks: 0,
    });

    // First 5 dots succeed
    for (let i = 0; i < 5; i++) await service.stepMatch(DEMO_MATCH_ID, "dot");
    expect(events.filter((e) => e.type === "ball")).toHaveLength(5);

    // 6th dot triggers scoring error -> rolls back ball 6 and does not broadcast ball 6 or leaderboard_update
    await expect(service.stepMatch(DEMO_MATCH_ID, "dot")).rejects.toThrow(
      "Scoring failure",
    );
    expect(events.filter((e) => e.type === "ball")).toHaveLength(5);
    expect(events.filter((e) => e.type === "leaderboard_update")).toHaveLength(0);
    expect((await store.getMatch(DEMO_MATCH_ID))?.lastSeq).toBe(5);
    await service.flushCommentary();
  });
});
