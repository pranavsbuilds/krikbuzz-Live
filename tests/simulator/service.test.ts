import { describe, expect, it, vi } from "vitest";
import { DEMO_MATCH_ID, seedDemoMatch } from "../../src/server/db/seed.js";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";
import { DemoSimulatorLoop, SimulatorService } from "../../src/server/modules/simulator/index.js";
import type { WsMatchEvent } from "../../src/server/modules/ws/index.js";

describe("BS-M7: SimulatorService", () => {
  it("serializes concurrent stepMatch calls via mutex with gapless seq", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const events: WsMatchEvent[] = [];

    const service = new SimulatorService({
      store,
      broadcast: (_matchId, evt) => events.push(evt),
      commentaryGenerator: async () => ({ commentary: "Nice shot!", source: "fallback" }),
    });

    await Promise.all([
      service.stepMatch(DEMO_MATCH_ID, "dot"),
      service.stepMatch(DEMO_MATCH_ID, "1"),
      service.stepMatch(DEMO_MATCH_ID, "4"),
      service.stepMatch(DEMO_MATCH_ID, "6"),
      service.stepMatch(DEMO_MATCH_ID, "wide"),
    ]);
    await service.flushCommentary();

    const ballSeqs = events.filter((e) => e.type === "ball").map((e) => e.seq);
    expect(ballSeqs).toEqual([1, 2, 3, 4, 5]);
  });

  it("broadcasts ball immediately before slow async commentary resolves and persists commentary", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const events: WsMatchEvent[] = [];

    let releaseAi!: () => void;
    const aiGate = new Promise<void>((r) => {
      releaseAi = r;
    });

    const service = new SimulatorService({
      store,
      broadcast: (_matchId, evt) => events.push(evt),
      commentaryGenerator: async () => {
        await aiGate;
        return { commentary: "Smacked over cover for FOUR!", source: "llm" };
      },
    });

    await service.stepMatch(DEMO_MATCH_ID, "4");

    // Ball event is already broadcast with commentary: null before AI finishes
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "ball", seq: 1, commentary: null });

    releaseAi();
    await service.flushCommentary();

    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({
      type: "commentary",
      seq: 1,
      commentary: "Smacked over cover for FOUR!",
      source: "llm",
    });

    const stored = await store.getBallsSince(DEMO_MATCH_ID, 0);
    expect(stored[0].commentary).toBe("Smacked over cover for FOUR!");
    expect(stored[0].commentarySrc).toBe("llm");
  });

  it("emits innings_end -> new_innings and match_end (with nextMatchPreview.toss) -> match_reset while keeping seq monotonic", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const events: WsMatchEvent[] = [];
    const onOverComplete = vi.fn();
    const onInningsEnd = vi.fn();

    const service = new SimulatorService({
      store,
      broadcast: (_matchId, evt) => events.push(evt),
      commentaryGenerator: async () => ({ commentary: "Line", source: "fallback" }),
      hooks: { onOverComplete, onInningsEnd },
      defaultPreOverPauseTicks: 0,
    });

    // All out innings 1 in 10 wickets
    for (let i = 0; i < 10; i++) {
      await service.stepMatch(DEMO_MATCH_ID, "wicket");
    }
    expect(events.some((e) => e.type === "innings_end")).toBe(true);
    expect(onInningsEnd).toHaveBeenCalledTimes(1);

    // Transition step emits new_innings WITHOUT bowling ball 1
    const transition1 = await service.stepMatch(DEMO_MATCH_ID, "dot");
    expect(transition1.balls).toHaveLength(0);
    expect(transition1.events.map((e) => e.type)).toEqual(["new_innings"]);

    // Next step bowls Ball #11 (innings 2, over 1)
    await service.stepMatch(DEMO_MATCH_ID, "dot");
    const newInnIdx = events.findIndex((e) => e.type === "new_innings");
    expect(newInnIdx).toBeGreaterThan(-1);
    const ballAfterNewInn = events[newInnIdx + 1];
    expect(ballAfterNewInn).toMatchObject({ type: "ball", seq: 11, innings: 2 });

    // Score 4 runs in innings 2 to win immediately (target is 1)
    await service.stepMatch(DEMO_MATCH_ID, "4");
    const matchEndEvt = events.find((e) => e.type === "match_end");
    expect(matchEndEvt).toBeDefined();
    if (matchEndEvt?.type === "match_end") {
      expect(matchEndEvt.isFinal).toBe(true);
      expect(matchEndEvt.champion).not.toBeNull();
      expect(matchEndEvt.nextMatchPreview.seasonNumber).toBe(2);
      expect(matchEndEvt.nextMatchPreview.round).toBe("QF");
      expect(matchEndEvt.nextMatchPreview.toss).toBeDefined();
    }

    // Transition step emits match_reset WITHOUT bowling ball 1
    const transition2 = await service.stepMatch(DEMO_MATCH_ID, "dot");
    expect(transition2.balls).toHaveLength(0);
    expect(transition2.events.map((e) => e.type)).toEqual(["match_reset"]);

    // Next tick bowls Season 2 QF1 ball 1 with seq = 13 (never resets to 0!)
    await service.stepMatch(DEMO_MATCH_ID, "dot");
    const resetIdx = events.findIndex((e) => e.type === "match_reset");
    expect(resetIdx).toBeGreaterThan(-1);
    expect(events[resetIdx]).toMatchObject({
      type: "match_reset",
      cycle: 2,
      tournamentId: "ipl-2027-s2",
      seasonNumber: 2,
      round: "QF",
      slot: 1,
    });
    expect(events[resetIdx + 1]).toMatchObject({
      type: "ball",
      seq: 13,
      cycle: 2,
      innings: 1,
    });

    await service.flushCommentary();
  });

  it("emits tournamentId: null on standalone match_reset fallback", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const match = (await store.getMatch(DEMO_MATCH_ID))!;
    match.status = "completed";
    match.engineState = { ...match.engineState, phase: "completed" };
    match.tournamentId = null;
    match.fixtureId = null;
    match.nextFixturePreview = null;
    await store.upsertMatch(match);

    const events: WsMatchEvent[] = [];
    const service = new SimulatorService({
      store,
      broadcast: (_matchId, evt) => events.push(evt),
      commentaryGenerator: async () => ({ commentary: "Tick", source: "fallback" }),
      defaultPreOverPauseTicks: 0,
    });

    const result = await service.stepMatch(DEMO_MATCH_ID, "dot");
    expect(result.balls).toHaveLength(0);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      type: "match_reset",
      cycle: match.cycle + 1,
      tournamentId: null,
      fixtureId: null,
      seasonNumber: null,
    });
    await service.flushCommentary();
  });

  it("never broadcasts when DB persistence fails", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const events: WsMatchEvent[] = [];

    const failingStore = Object.assign(Object.create(Object.getPrototypeOf(store)), store, {
      withTransaction: async () => {
        throw new Error("DB down");
      },
    });

    const service = new SimulatorService({
      store: failingStore,
      broadcast: (_matchId, evt) => events.push(evt),
    });

    await expect(service.stepMatch(DEMO_MATCH_ID, "4")).rejects.toThrow("DB down");
    expect(events).toHaveLength(0);
  });

  it("runs DemoSimulatorLoop continuously and stops cleanly", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const events: WsMatchEvent[] = [];

    const service = new SimulatorService({
      store,
      broadcast: (_matchId, evt) => events.push(evt),
      commentaryGenerator: async () => ({ commentary: "Tick", source: "fallback" }),
    });
    const loop = new DemoSimulatorLoop(service, { matchId: DEMO_MATCH_ID, intervalMs: 30 });

    loop.start();
    await new Promise((r) => setTimeout(r, 120));
    loop.stop();
    await service.flushCommentary();

    expect(events.filter((e) => e.type === "ball").length).toBeGreaterThanOrEqual(2);
    expect(loop.isRunning()).toBe(false);
  });

  it("maintains 4 pre-shuffled upcoming seasons and shuffles only 1 new season on FINAL rollover", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);

    const initialSnap = await store.getTournamentSnapshot();
    const initialUpcoming = initialSnap.upcomingSeasons ?? [];
    expect(initialUpcoming.map((u) => u.tournament.seasonNumber)).toEqual([2, 3, 4, 5]);
    const preShuffledS2Pairs = initialUpcoming[0].fixtures.map((f) => [f.id, f.teamAId, f.teamBId]);

    const service = new SimulatorService({
      store,
      broadcast: () => {},
      commentaryGenerator: async () => ({ commentary: "Tick", source: "fallback" }),
      defaultPreOverPauseTicks: 0,
    });

    // End Season 1 FINAL quickly (10 wickets inn 1, then 4 runs inn 2)
    for (let i = 0; i < 10; i++) {
      await service.stepMatch(DEMO_MATCH_ID, "wicket");
    }
    await service.stepMatch(DEMO_MATCH_ID, "dot"); // new_innings transition
    await service.stepMatch(DEMO_MATCH_ID, "4"); // Season 1 FINAL ends
    await service.flushCommentary();

    const afterSnap = await store.getTournamentSnapshot();
    expect(afterSnap.activeSeason?.tournament.seasonNumber).toBe(2);
    expect(afterSnap.activeSeason?.tournament.status).toBe("live");
    // Promoted Season 2 preserves its exact pre-shuffled QF1-QF4 matchups and rolls QF1 toss
    const promotedS2Pairs = (afterSnap.activeSeason?.fixtures ?? []).map((f) => [f.id, f.teamAId, f.teamBId]);
    expect(promotedS2Pairs).toEqual(preShuffledS2Pairs);
    expect(afterSnap.activeSeason?.fixtures[0].toss).not.toBeNull();
    // Rolling buffer shifted by exactly 1: [3, 4, 5, 6]
    expect((afterSnap.upcomingSeasons ?? []).map((u) => u.tournament.seasonNumber)).toEqual([3, 4, 5, 6]);
  });
});
