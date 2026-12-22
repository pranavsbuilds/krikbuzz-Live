import type { DismissalType, ExtrasType } from "../simulator/engine.js";

export interface ScorecardBallInput {
  cycle: number;
  innings: 1 | 2;
  isLegal: boolean;
  runsOffBat: number;
  extrasType: ExtrasType | null;
  extrasRuns: number;
  totalRuns: number;
  isWicket: boolean;
  dismissalType: DismissalType | null;
  batterId: string;
  batterName: string;
  bowlerId: string;
  bowlerName: string;
}

export interface BatterLine {
  id: string;
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
  dismissalType: DismissalType | null;
  strikeRate: number;
}

export interface BowlerLine {
  id: string;
  name: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
  wides: number;
  noBalls: number;
  economy: number;
}

export interface ScorecardSummary {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
}

export interface DetailedScorecard extends ScorecardSummary {
  cycle: number;
  innings: 1 | 2;
  extras: {
    total: number;
    wides: number;
    noBalls: number;
  };
  batters: BatterLine[];
  bowlers: BowlerLine[];
}

export function formatOvers(legalBalls: number): string {
  const completedOvers = Math.floor(legalBalls / 6);
  const ballsInOver = legalBalls % 6;
  return `${completedOvers}.${ballsInOver}`;
}

export function computeRunRate(runs: number, legalBalls: number): number {
  if (legalBalls === 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

export function computeScorecard(
  balls: ScorecardBallInput[],
  cycle: number,
  innings: 1 | 2,
): DetailedScorecard {
  const filtered = balls.filter((b) => b.cycle === cycle && b.innings === innings);

  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let wides = 0;
  let noBalls = 0;
  let extrasTotal = 0;

  const battersMap = new Map<string, BatterLine>();
  const bowlersMap = new Map<string, BowlerLine>();

  for (const ball of filtered) {
    runs += ball.totalRuns;
    extrasTotal += ball.extrasRuns;
    if (ball.extrasType === "wide") wides += ball.extrasRuns;
    if (ball.extrasType === "no_ball") noBalls += ball.extrasRuns;
    if (ball.isLegal) legalBalls += 1;
    if (ball.isWicket) wickets += 1;

    // Batter stats: wides do not count as balls faced
    let batter = battersMap.get(ball.batterId);
    if (!batter) {
      batter = {
        id: ball.batterId,
        name: ball.batterName,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
        dismissalType: null,
        strikeRate: 0,
      };
      battersMap.set(ball.batterId, batter);
    }
    batter.runs += ball.runsOffBat;
    if (ball.extrasType !== "wide") {
      batter.balls += 1;
    }
    if (ball.runsOffBat === 4) batter.fours += 1;
    if (ball.runsOffBat === 6) batter.sixes += 1;
    if (ball.isWicket) {
      batter.out = true;
      batter.dismissalType = ball.dismissalType;
    }

    // Bowler stats: all runs off bat + wides + no_balls conceded
    let bowler = bowlersMap.get(ball.bowlerId);
    if (!bowler) {
      bowler = {
        id: ball.bowlerId,
        name: ball.bowlerName,
        legalBalls: 0,
        overs: "0.0",
        runs: 0,
        wickets: 0,
        wides: 0,
        noBalls: 0,
        economy: 0,
      };
      bowlersMap.set(ball.bowlerId, bowler);
    }
    bowler.runs += ball.totalRuns;
    if (ball.isLegal) bowler.legalBalls += 1;
    if (ball.extrasType === "wide") bowler.wides += 1;
    if (ball.extrasType === "no_ball") bowler.noBalls += 1;
    if (ball.isWicket && ball.dismissalType !== "run_out") {
      bowler.wickets += 1;
    }
  }

  const batters = Array.from(battersMap.values()).map((b) => ({
    ...b,
    strikeRate: b.balls === 0 ? 0 : Number(((b.runs * 100) / b.balls).toFixed(2)),
  }));

  const bowlers = Array.from(bowlersMap.values()).map((b) => ({
    ...b,
    overs: formatOvers(b.legalBalls),
    economy: computeRunRate(b.runs, b.legalBalls),
  }));

  return {
    cycle,
    innings,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: computeRunRate(runs, legalBalls),
    extras: {
      total: extrasTotal,
      wides,
      noBalls,
    },
    batters,
    bowlers,
  };
}
