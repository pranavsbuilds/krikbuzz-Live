import { describe, expect, it } from "vitest";
import { loadTeamSheet, getTeamById } from "../../src/server/modules/simulator/teams.js";
import { resolveToss } from "../../src/server/modules/simulator/toss.js";
import {
  applyDelivery,
  createInitialMatchState,
  fastSimulateMatch,
  resolveMatchResult,
  startSecondInnings,
  stepDelivery,
  stepEndOfOver,
  type InningsSummary,
} from "../../src/server/modules/simulator/engine.js";

describe("BS-M1: teams.json loader & validator", () => {
  it("loads 8 valid IPL 2027 teams with 11 players each (6 batsmen, 5 bowlers)", () => {
    const sheet = loadTeamSheet();
    expect(sheet.format.oversPerInnings).toBe(5);
    expect(sheet.format.bracket).toEqual([8, 4, 2, 1]);
    expect(sheet.teams).toHaveLength(8);

    const teamIds = new Set<string>();
    for (const team of sheet.teams) {
      expect(teamIds.has(team.id)).toBe(false);
      teamIds.add(team.id);
      expect(team.players).toHaveLength(11);
      expect(team.players.filter((p) => p.role === "batsman")).toHaveLength(6);
      expect(team.players.filter((p) => p.role === "bowler")).toHaveLength(5);
    }
  });
});

describe("BS-M1: instant 2-bit toss resolver", () => {
  const teamA = getTeamById("csk");
  const teamB = getTeamById("mi");

  it("handles all 4 bit combinations deterministically", () => {
    expect(resolveToss(teamA, teamB, [0, 0])).toMatchObject({
      winnerId: "csk",
      decision: "bat",
      battingFirstId: "csk",
      bowlingFirstId: "mi",
      bits: [0, 0],
    });
    expect(resolveToss(teamA, teamB, [0, 1])).toMatchObject({
      winnerId: "csk",
      decision: "bowl",
      battingFirstId: "mi",
      bowlingFirstId: "csk",
      bits: [0, 1],
    });
    expect(resolveToss(teamA, teamB, [1, 0])).toMatchObject({
      winnerId: "mi",
      decision: "bat",
      battingFirstId: "mi",
      bowlingFirstId: "csk",
      bits: [1, 0],
    });
    expect(resolveToss(teamA, teamB, [1, 1])).toMatchObject({
      winnerId: "mi",
      decision: "bowl",
      battingFirstId: "csk",
      bowlingFirstId: "mi",
      bits: [1, 1],
    });
  });
});

describe("BS-M1: T5 cricket delivery engine", () => {
  const makeState = () => {
    const teamA = getTeamById("csk");
    const teamB = getTeamById("mi");
    const toss = resolveToss(teamA, teamB, [0, 0]);
    return createInitialMatchState("csk", "mi", toss, 5);
  };

  it("advances legalBalls and rolls over_num every 6 legal balls", () => {
    let state = makeState();
    for (let i = 0; i < 6; i++) {
      const res = stepDelivery(state, "dot");
      expect(res.ball.isLegal).toBe(true);
      expect(res.ball.overNum).toBe(0);
      expect(res.ball.ballInOver).toBe(i + 1);
      state = res.nextState;
      if (i === 5) {
        expect(res.overCompleted).toBe(true);
        expect(res.completedOverNum).toBe(0);
        expect(res.ball.scorecard.overs).toBe("1.0");
      }
    }
    const next = stepDelivery(state, "dot");
    expect(next.ball.overNum).toBe(1);
    expect(next.ball.ballInOver).toBe(1);
    expect(next.ball.scorecard.overs).toBe("1.1");
  });

  it("handles wide without incrementing legalBalls or rotating strike", () => {
    const state = makeState();
    const initialStriker = state.inningsState.strikerIdx;
    const res = stepDelivery(state, "wide");
    expect(res.ball.isLegal).toBe(false);
    expect(res.ball.extrasType).toBe("wide");
    expect(res.ball.extrasRuns).toBe(1);
    expect(res.ball.totalRuns).toBe(1);
    expect(res.ball.scorecard.runs).toBe(1);
    expect(res.ball.scorecard.legalBalls).toBe(0);
    expect(res.ball.scorecard.overs).toBe("0.0");
    expect(res.nextState.inningsState.strikerIdx).toBe(initialStriker);
  });

  it("handles no_ball without incrementing legalBalls and rotates strike on odd bat runs", () => {
    const state = makeState();
    const initialStriker = state.inningsState.strikerIdx;
    const initialNonStriker = state.inningsState.nonStrikerIdx;

    const odd = applyDelivery(state, {
      runsOffBat: 1,
      extrasType: "no_ball",
      extrasRuns: 1,
      isLegal: false,
      isWicket: false,
      dismissalType: null,
    });
    expect(odd.ball.isLegal).toBe(false);
    expect(odd.ball.totalRuns).toBe(2);
    expect(odd.ball.scorecard.legalBalls).toBe(0);
    expect(odd.nextState.inningsState.strikerIdx).toBe(initialNonStriker);
    expect(odd.nextState.inningsState.nonStrikerIdx).toBe(initialStriker);
  });

  it("handles strike rotation on odd runs and double-swap at end of over", () => {
    let state = makeState();
    // Play 5 dots
    for (let i = 0; i < 5; i++) {
      state = stepDelivery(state, "dot").nextState;
    }
    const strikerBeforeBall6 = state.inningsState.strikerIdx;
    // Odd run on ball 6 swaps twice -> same striker faces ball 1 of next over
    const res = stepDelivery(state, "1");
    expect(res.overCompleted).toBe(true);
    expect(res.nextState.inningsState.strikerIdx).toBe(strikerBeforeBall6);
  });

  it("rotates bowlers without consecutive overs by the same bowler", () => {
    let state = makeState();
    const bowlersByOver: string[] = [];
    for (let over = 0; over < 5; over++) {
      let overBowler = "";
      for (let b = 0; b < 6; b++) {
        const res = stepDelivery(state, "dot");
        overBowler = res.ball.bowlerId;
        state = res.nextState;
      }
      bowlersByOver.push(overBowler);
    }
    for (let i = 1; i < bowlersByOver.length; i++) {
      expect(bowlersByOver[i]).not.toBe(bowlersByOver[i - 1]);
    }
    expect(new Set(bowlersByOver).size).toBe(5);
    expect(state.phase).toBe("innings_break");
    expect(state.target).toBe(1);
  });

  it("ends innings immediately on 10th wicket (all out)", () => {
    let state = makeState();
    let lastRes;
    for (let i = 0; i < 10; i++) {
      lastRes = stepDelivery(state, "wicket");
      expect(lastRes.ball.isWicket).toBe(true);
      expect(lastRes.ball.dismissalType).not.toBeNull();
      state = lastRes.nextState;
    }
    expect(lastRes?.inningsEnded).toBe(true);
    expect(state.phase).toBe("innings_break");
    expect(state.innings1Summary?.wickets).toBe(10);
  });

  it("ends innings 2 immediately on chase win", () => {
    let state = makeState();
    // Score 6 runs in innings 1 across 5 overs
    state = stepDelivery(state, "6").nextState;
    for (let i = 0; i < 29; i++) {
      state = stepDelivery(state, "dot").nextState;
    }
    expect(state.phase).toBe("innings_break");
    expect(state.target).toBe(7);

    state = startSecondInnings(state);
    state = stepDelivery(state, "4").nextState;
    const winRes = stepDelivery(state, "4");
    expect(winRes.matchEnded).toBe(true);
    expect(winRes.nextState.phase).toBe("completed");
    expect(winRes.winnerTeamId).toBe("mi");
    expect(winRes.resultSummary).toContain("MI won by 10 wickets");
  });

  it("resolves tie-breakers by fewer wickets -> more boundaries -> coin flip", () => {
    const baseInn = (
      innings: 1 | 2,
      teamId: string,
      wickets: number,
      boundaries: number,
    ): InningsSummary => ({
      innings,
      battingTeamId: teamId,
      battingTeamName: getTeamById(teamId).name,
      bowlingTeamId: teamId === "csk" ? "mi" : "csk",
      bowlingTeamName: getTeamById(teamId === "csk" ? "mi" : "csk").name,
      runs: 50,
      wickets,
      legalBalls: 30,
      overs: "5.0",
      boundaries,
      fours: boundaries,
      sixes: 0,
      wides: 0,
      noBalls: 0,
      runRate: 10,
    });

    expect(resolveMatchResult(baseInn(1, "csk", 2, 5), baseInn(2, "mi", 4, 8)).resultSummary).toContain(
      "CSK won via tie-breaker (fewer wickets lost)",
    );
    expect(resolveMatchResult(baseInn(1, "csk", 3, 5), baseInn(2, "mi", 3, 7)).resultSummary).toContain(
      "MI won via tie-breaker (more boundaries)",
    );
    expect(
      resolveMatchResult(baseInn(1, "csk", 3, 5), baseInn(2, "mi", 3, 5), () => 0.2).resultSummary,
    ).toContain("CSK won via tie-breaker (coin flip)");
    expect(
      resolveMatchResult(baseInn(1, "csk", 3, 5), baseInn(2, "mi", 3, 5), () => 0.8).resultSummary,
    ).toContain("MI won via tie-breaker (coin flip)");
  });

  it("supports end_of_over scripted scenario completing the current over with legal balls", () => {
    let state = makeState();
    state = stepDelivery(state, "dot").nextState;
    state = stepDelivery(state, "1").nextState;

    const results = stepEndOfOver(state);
    expect(results.length).toBe(4);
    expect(results.every((r) => r.ball.isLegal)).toBe(true);
    expect(results[results.length - 1].overCompleted).toBe(true);
    expect(results[results.length - 1].ball.scorecard.overs).toBe("1.0");
  });

  it("fastSimulateMatch always produces a completed match with a winner", () => {
    const teamA = getTeamById("rcb");
    const teamB = getTeamById("kkr");
    const state = fastSimulateMatch("rcb", "kkr", resolveToss(teamA, teamB), 5);
    expect(state.phase).toBe("completed");
    expect(state.winnerTeamId).toMatch(/^(rcb|kkr)$/);
    expect(state.innings1Summary).not.toBeNull();
    expect(state.innings2Summary).not.toBeNull();
    expect(state.resultSummary).toBeTruthy();
  });
});
