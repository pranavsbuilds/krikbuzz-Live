import { getTeamById, type Team } from "./teams.js";
import type { TossResult } from "./toss.js";

export type ExtrasType = "wide" | "no_ball";
export type DismissalType = "bowled" | "caught" | "lbw" | "run_out";

export const SIMULATE_SCENARIOS = [
  "random",
  "dot",
  "1",
  "2",
  "3",
  "4",
  "6",
  "wicket",
  "wide",
  "no_ball",
  "end_of_over",
] as const;

export type SimulateScenario = (typeof SIMULATE_SCENARIOS)[number];

export interface InningsSummary {
  innings: 1 | 2;
  battingTeamId: string;
  battingTeamName: string;
  bowlingTeamId: string;
  bowlingTeamName: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  boundaries: number;
  fours: number;
  sixes: number;
  wides: number;
  noBalls: number;
  runRate: number;
}

export interface InningsState {
  innings: 1 | 2;
  battingTeamId: string;
  bowlingTeamId: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  boundaries: number;
  fours: number;
  sixes: number;
  wides: number;
  noBalls: number;
  strikerIdx: number;
  nonStrikerIdx: number;
  nextBatterIdx: number;
  bowlerSlot: number; // 0..4 into bowling team's 5 bowlers
  lastOverBowlerSlot: number | null;
  overRuns: number;
}

export type MatchPhase = "live" | "innings_break" | "completed";

export interface MatchEngineState {
  oversPerInnings: number;
  teamAId: string;
  teamBId: string;
  toss: TossResult;
  phase: MatchPhase;
  currentInnings: 1 | 2;
  target: number | null;
  innings1Summary: InningsSummary | null;
  innings2Summary: InningsSummary | null;
  inningsState: InningsState;
  winnerTeamId: string | null;
  resultSummary: string | null;
  preOverPauseTicks?: number;
}

export interface DeliveryOutcome {
  runsOffBat: number;
  extrasType: ExtrasType | null;
  extrasRuns: number;
  isLegal: boolean;
  isWicket: boolean;
  dismissalType: DismissalType | null;
}

export interface DeliveredBall {
  innings: 1 | 2;
  overNum: number;
  ballInOver: number;
  isLegal: boolean;
  runsOffBat: number;
  extrasType: ExtrasType | null;
  extrasRuns: number;
  totalRuns: number;
  isWicket: boolean;
  dismissalType: DismissalType | null;
  batterId: string;
  batterName: string;
  nonStrikerId: string;
  bowlerId: string;
  bowlerName: string;
  dismissedId: string | null;
  scorecard: {
    runs: number;
    wickets: number;
    legalBalls: number;
    overs: string;
    runRate: number;
    target: number | null;
  };
}

export interface DeliveryStepResult {
  nextState: MatchEngineState;
  ball: DeliveredBall;
  overCompleted: boolean;
  completedOverNum: number | null;
  completedOverRuns: number | null;
  inningsEnded: boolean;
  endedInningsSummary: InningsSummary | null;
  matchEnded: boolean;
  winnerTeamId: string | null;
  resultSummary: string | null;
}

export type RngFn = () => number;

function formatOversLocal(legalBalls: number): string {
  const completedOvers = Math.floor(legalBalls / 6);
  const ballsInOver = legalBalls % 6;
  return `${completedOvers}.${ballsInOver}`;
}

function calcRunRate(runs: number, legalBalls: number): number {
  if (legalBalls === 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

function getBowlers(team: Team) {
  return team.players.filter((p) => p.role === "bowler");
}

function createFreshInningsState(
  innings: 1 | 2,
  battingTeamId: string,
  bowlingTeamId: string,
): InningsState {
  return {
    innings,
    battingTeamId,
    bowlingTeamId,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    boundaries: 0,
    fours: 0,
    sixes: 0,
    wides: 0,
    noBalls: 0,
    strikerIdx: 0,
    nonStrikerIdx: 1,
    nextBatterIdx: 2,
    bowlerSlot: 0,
    lastOverBowlerSlot: null,
    overRuns: 0,
  };
}

export function createInitialMatchState(
  teamAId: string,
  teamBId: string,
  toss: TossResult,
  oversPerInnings = 5,
): MatchEngineState {
  return {
    oversPerInnings,
    teamAId,
    teamBId,
    toss,
    phase: "live",
    currentInnings: 1,
    target: null,
    innings1Summary: null,
    innings2Summary: null,
    inningsState: createFreshInningsState(1, toss.battingFirstId, toss.bowlingFirstId),
    winnerTeamId: null,
    resultSummary: null,
  };
}

export function startSecondInnings(state: MatchEngineState): MatchEngineState {
  if (state.phase !== "innings_break" || !state.innings1Summary || state.target === null) {
    throw new Error(`Cannot start second innings from phase "${state.phase}"`);
  }
  return {
    ...state,
    phase: "live",
    currentInnings: 2,
    inningsState: createFreshInningsState(
      2,
      state.toss.bowlingFirstId,
      state.toss.battingFirstId,
    ),
  };
}

export function isValidScenario(value: unknown): value is SimulateScenario {
  return (
    typeof value === "string" &&
    (SIMULATE_SCENARIOS as readonly string[]).includes(value)
  );
}

function pickDismissalType(rng: RngFn): DismissalType {
  const r = rng();
  if (r < 0.5) return "caught";
  if (r < 0.75) return "bowled";
  if (r < 0.9) return "lbw";
  return "run_out";
}

function pickNoBallBatRuns(rng: RngFn): number {
  const r = rng();
  if (r < 0.45) return 0;
  if (r < 0.75) return 1;
  if (r < 0.85) return 2;
  if (r < 0.95) return 4;
  return 6;
}

export function rollOutcome(
  scenario: Exclude<SimulateScenario, "end_of_over"> = "random",
  rng: RngFn = Math.random,
  forceLegal = false,
): DeliveryOutcome {
  switch (scenario) {
    case "dot":
      return { runsOffBat: 0, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false, dismissalType: null };
    case "1":
      return { runsOffBat: 1, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false, dismissalType: null };
    case "2":
      return { runsOffBat: 2, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false, dismissalType: null };
    case "3":
      return { runsOffBat: 3, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false, dismissalType: null };
    case "4":
      return { runsOffBat: 4, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false, dismissalType: null };
    case "6":
      return { runsOffBat: 6, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false, dismissalType: null };
    case "wicket":
      return {
        runsOffBat: 0,
        extrasType: null,
        extrasRuns: 0,
        isLegal: true,
        isWicket: true,
        dismissalType: pickDismissalType(rng),
      };
    case "wide":
      return { runsOffBat: 0, extrasType: "wide", extrasRuns: 1, isLegal: false, isWicket: false, dismissalType: null };
    case "no_ball":
      return {
        runsOffBat: pickNoBallBatRuns(rng),
        extrasType: "no_ball",
        extrasRuns: 1,
        isLegal: false,
        isWicket: false,
        dismissalType: null,
      };
    case "random": {
      const r = forceLegal ? rng() * 0.93 : rng();
      if (r < 0.22) return { runsOffBat: 0, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false, dismissalType: null };
      if (r < 0.50) return { runsOffBat: 1, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false, dismissalType: null };
      if (r < 0.60) return { runsOffBat: 2, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false, dismissalType: null };
      if (r < 0.62) return { runsOffBat: 3, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false, dismissalType: null };
      if (r < 0.78) return { runsOffBat: 4, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false, dismissalType: null };
      if (r < 0.87) return { runsOffBat: 6, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false, dismissalType: null };
      if (r < 0.93) {
        return {
          runsOffBat: 0,
          extrasType: null,
          extrasRuns: 0,
          isLegal: true,
          isWicket: true,
          dismissalType: pickDismissalType(rng),
        };
      }
      if (r < 0.97) {
        return { runsOffBat: 0, extrasType: "wide", extrasRuns: 1, isLegal: false, isWicket: false, dismissalType: null };
      }
      return {
        runsOffBat: pickNoBallBatRuns(rng),
        extrasType: "no_ball",
        extrasRuns: 1,
        isLegal: false,
        isWicket: false,
        dismissalType: null,
      };
    }
  }
}

export function buildInningsSummary(inn: InningsState): InningsSummary {
  const battingTeam = getTeamById(inn.battingTeamId);
  const bowlingTeam = getTeamById(inn.bowlingTeamId);
  return {
    innings: inn.innings,
    battingTeamId: inn.battingTeamId,
    battingTeamName: battingTeam.name,
    bowlingTeamId: inn.bowlingTeamId,
    bowlingTeamName: bowlingTeam.name,
    runs: inn.runs,
    wickets: inn.wickets,
    legalBalls: inn.legalBalls,
    overs: formatOversLocal(inn.legalBalls),
    boundaries: inn.boundaries,
    fours: inn.fours,
    sixes: inn.sixes,
    wides: inn.wides,
    noBalls: inn.noBalls,
    runRate: calcRunRate(inn.runs, inn.legalBalls),
  };
}

export function resolveMatchResult(
  inn1: InningsSummary,
  inn2: InningsSummary,
  rng: RngFn = Math.random,
): { winnerTeamId: string; resultSummary: string } {
  const team1Short = getTeamById(inn1.battingTeamId).shortName;
  const team2Short = getTeamById(inn2.battingTeamId).shortName;

  if (inn2.runs > inn1.runs) {
    const wicketsLeft = 10 - inn2.wickets;
    return {
      winnerTeamId: inn2.battingTeamId,
      resultSummary: `${team2Short} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? "" : "s"}`,
    };
  }

  if (inn1.runs > inn2.runs) {
    const runMargin = inn1.runs - inn2.runs;
    return {
      winnerTeamId: inn1.battingTeamId,
      resultSummary: `${team1Short} won by ${runMargin} run${runMargin === 1 ? "" : "s"}`,
    };
  }

  // Knockout tie-breaker (zero extra delay): fewer wickets -> more boundaries -> coin flip
  if (inn1.wickets !== inn2.wickets) {
    const winner = inn1.wickets < inn2.wickets ? inn1 : inn2;
    const winnerShort = getTeamById(winner.battingTeamId).shortName;
    return {
      winnerTeamId: winner.battingTeamId,
      resultSummary: `${winnerShort} won via tie-breaker (fewer wickets lost)`,
    };
  }

  if (inn1.boundaries !== inn2.boundaries) {
    const winner = inn1.boundaries > inn2.boundaries ? inn1 : inn2;
    const winnerShort = getTeamById(winner.battingTeamId).shortName;
    return {
      winnerTeamId: winner.battingTeamId,
      resultSummary: `${winnerShort} won via tie-breaker (more boundaries)`,
    };
  }

  const winner = rng() < 0.5 ? inn1 : inn2;
  const winnerShort = getTeamById(winner.battingTeamId).shortName;
  return {
    winnerTeamId: winner.battingTeamId,
    resultSummary: `${winnerShort} won via tie-breaker (coin flip)`,
  };
}

export function applyDelivery(
  state: MatchEngineState,
  outcome: DeliveryOutcome,
  rng: RngFn = Math.random,
): DeliveryStepResult {
  if (state.phase !== "live") {
    throw new Error(`Cannot apply delivery when match phase is "${state.phase}"`);
  }

  const inn: InningsState = { ...state.inningsState };
  const battingTeam = getTeamById(inn.battingTeamId);
  const bowlingTeam = getTeamById(inn.bowlingTeamId);
  const bowlers = getBowlers(bowlingTeam);

  const batter = battingTeam.players[inn.strikerIdx];
  const nonStriker = battingTeam.players[inn.nonStrikerIdx];
  const bowler = bowlers[inn.bowlerSlot % bowlers.length];

  const overNum = Math.floor(inn.legalBalls / 6);
  const ballInOver = outcome.isLegal ? (inn.legalBalls % 6) + 1 : 0;
  const totalRuns = outcome.runsOffBat + outcome.extrasRuns;

  inn.runs += totalRuns;
  inn.overRuns += totalRuns;

  if (outcome.extrasType === "wide") inn.wides += 1;
  if (outcome.extrasType === "no_ball") inn.noBalls += 1;

  if (outcome.runsOffBat === 4) {
    inn.fours += 1;
    inn.boundaries += 1;
  } else if (outcome.runsOffBat === 6) {
    inn.sixes += 1;
    inn.boundaries += 1;
  }

  if (outcome.isLegal) {
    inn.legalBalls += 1;
  }

  let dismissedId: string | null = null;
  if (outcome.isWicket) {
    inn.wickets += 1;
    dismissedId = batter.id;
    if (inn.wickets < 10 && inn.nextBatterIdx < battingTeam.players.length) {
      inn.strikerIdx = inn.nextBatterIdx;
      inn.nextBatterIdx += 1;
    }
  } else if (outcome.extrasType !== "wide" && outcome.runsOffBat % 2 === 1) {
    // Rotate strike on odd bat runs (never on wides)
    const tmp = inn.strikerIdx;
    inn.strikerIdx = inn.nonStrikerIdx;
    inn.nonStrikerIdx = tmp;
  }

  const maxLegalBalls = state.oversPerInnings * 6;
  const reachedAllOut = inn.wickets >= 10;
  const reachedOvers = inn.legalBalls >= maxLegalBalls;
  const reachedTarget =
    state.currentInnings === 2 && state.target !== null && inn.runs >= state.target;

  const overCompleted = outcome.isLegal && inn.legalBalls % 6 === 0;
  const completedOverNum = overCompleted ? overNum : null;
  const completedOverRuns = overCompleted ? inn.overRuns : null;

  if (overCompleted && !reachedAllOut && !reachedOvers && !reachedTarget) {
    // End of over: swap strike and rotate to next bowler (never consecutive)
    const tmp = inn.strikerIdx;
    inn.strikerIdx = inn.nonStrikerIdx;
    inn.nonStrikerIdx = tmp;
    inn.lastOverBowlerSlot = inn.bowlerSlot;
    inn.bowlerSlot = (inn.bowlerSlot + 1) % bowlers.length;
    inn.overRuns = 0;
  }

  const ball: DeliveredBall = {
    innings: state.currentInnings,
    overNum,
    ballInOver,
    isLegal: outcome.isLegal,
    runsOffBat: outcome.runsOffBat,
    extrasType: outcome.extrasType,
    extrasRuns: outcome.extrasRuns,
    totalRuns,
    isWicket: outcome.isWicket,
    dismissalType: outcome.dismissalType,
    batterId: batter.id,
    batterName: batter.name,
    nonStrikerId: nonStriker.id,
    bowlerId: bowler.id,
    bowlerName: bowler.name,
    dismissedId,
    scorecard: {
      runs: inn.runs,
      wickets: inn.wickets,
      legalBalls: inn.legalBalls,
      overs: formatOversLocal(inn.legalBalls),
      runRate: calcRunRate(inn.runs, inn.legalBalls),
      target: state.currentInnings === 2 ? state.target : null,
    },
  };

  let nextState: MatchEngineState = {
    ...state,
    inningsState: inn,
  };

  let inningsEnded = false;
  let endedInningsSummary: InningsSummary | null = null;
  let matchEnded = false;
  let winnerTeamId: string | null = null;
  let resultSummary: string | null = null;

  if (reachedAllOut || reachedOvers || reachedTarget) {
    inningsEnded = true;
    endedInningsSummary = buildInningsSummary(inn);

    if (state.currentInnings === 1) {
      nextState = {
        ...nextState,
        phase: "innings_break",
        innings1Summary: endedInningsSummary,
        target: endedInningsSummary.runs + 1,
      };
    } else {
      matchEnded = true;
      const inn1 = state.innings1Summary!;
      const resolved = resolveMatchResult(inn1, endedInningsSummary, rng);
      winnerTeamId = resolved.winnerTeamId;
      resultSummary = resolved.resultSummary;
      nextState = {
        ...nextState,
        phase: "completed",
        innings2Summary: endedInningsSummary,
        winnerTeamId,
        resultSummary,
      };
    }
  }

  return {
    nextState,
    ball,
    overCompleted,
    completedOverNum,
    completedOverRuns,
    inningsEnded,
    endedInningsSummary,
    matchEnded,
    winnerTeamId,
    resultSummary,
  };
}

export function stepDelivery(
  state: MatchEngineState,
  scenario: Exclude<SimulateScenario, "end_of_over"> = "random",
  rng: RngFn = Math.random,
  forceLegal = false,
): DeliveryStepResult {
  const outcome = rollOutcome(scenario, rng, forceLegal);
  return applyDelivery(state, outcome, rng);
}

export function stepEndOfOver(
  state: MatchEngineState,
  rng: RngFn = Math.random,
): DeliveryStepResult[] {
  if (state.phase !== "live") {
    throw new Error(`Cannot step end_of_over when match phase is "${state.phase}"`);
  }
  const results: DeliveryStepResult[] = [];
  let current = state;
  const remainingLegalBalls = 6 - (current.inningsState.legalBalls % 6);

  for (let i = 0; i < remainingLegalBalls; i++) {
    if (current.phase !== "live") break;
    const res = stepDelivery(current, "random", rng, true);
    results.push(res);
    current = res.nextState;
    if (res.inningsEnded || res.overCompleted) break;
  }

  return results;
}

/**
 * Fast-simulate a complete T5 match using the exact same delivery engine.
 */
export function fastSimulateMatch(
  teamAId: string,
  teamBId: string,
  toss: TossResult,
  oversPerInnings = 5,
  rng: RngFn = Math.random,
): MatchEngineState {
  let state = createInitialMatchState(teamAId, teamBId, toss, oversPerInnings);

  while (state.phase !== "completed") {
    if (state.phase === "innings_break") {
      state = startSecondInnings(state);
    }
    state = stepDelivery(state, "random", rng).nextState;
  }

  return state;
}
