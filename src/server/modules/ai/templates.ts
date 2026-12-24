import type { DismissalType, ExtrasType } from "../simulator/engine.js";

export interface BallCommentaryInput {
  seq: number;
  innings: 1 | 2;
  overLabel: string; // e.g. "1.3"
  batterName: string;
  bowlerName: string;
  runsOffBat: number;
  extrasType: ExtrasType | null;
  extrasRuns: number;
  totalRuns: number;
  isWicket: boolean;
  dismissalType: DismissalType | null;
  scoreRuns: number;
  scoreWickets: number;
  matchId?: string;
  cycle?: number;
}

export type CommentaryOutcomeKey =
  | "wide"
  | "no_ball"
  | "wicket"
  | "dot"
  | "single"
  | "two"
  | "three"
  | "four"
  | "six"
  | "other";

const DISMISSAL_PHRASE: Record<DismissalType, string> = {
  bowled: "bowled!",
  caught: "caught!",
  lbw: "trapped LBW!",
  run_out: "run out!",
};

/**
 * Multi-variant grounded template cache for common balls.
 * Zero AI cost/latency. Uses strictly supplied ball fields.
 */
const VARIANTS: Record<CommentaryOutcomeKey, string[]> = {
  dot: [
    "{over} Dot ball, {bowler} keeps {batter} quiet {score}.",
    "{over} {bowler} to {batter}, no run {score}.",
    "{over} Dot ball from {bowler} to {batter}, no runs scored {score}.",
  ],
  single: [
    "{over} {batter} taps a single off {bowler} {score}.",
    "{over} Single taken by {batter} off {bowler} {score}.",
    "{over} Quick single for {batter} off {bowler} {score}.",
  ],
  two: [
    "{over} {batter} works two runs off {bowler} {score}.",
    "{over} Two runs for {batter} off {bowler} {score}.",
    "{over} {batter} finds the gap and takes two runs off {bowler} {score}.",
  ],
  three: [
    "{over} Good running, {batter} takes three off {bowler} {score}.",
    "{over} Three runs for {batter} off {bowler} {score}.",
    "{over} {batter} runs hard and takes three off {bowler} {score}.",
  ],
  four: [
    "{over} FOUR! {batter} drives {bowler} to the boundary {score}.",
    "{over} FOUR! {batter} finds the boundary off {bowler} {score}.",
    "{over} That is FOUR! {batter} punishes {bowler} {score}.",
  ],
  six: [
    "{over} SIX! {batter} launches {bowler} over the ropes {score}.",
    "{over} SIX! {batter} clears the rope off {bowler} {score}.",
    "{over} Big hit! SIX for {batter} off {bowler} {score}.",
  ],
  wide: [
    "{over} Wide ball from {bowler}, {total} extra {runWord} {score}.",
    "{over} Wide ball called off {bowler}, {total} extra {runWord} {score}.",
    "{over} {bowler} strays wide, {total} extra {runWord} {score}.",
  ],
  no_ball: [
    "{over} No ball by {bowler}{batNote}, {total} {runWord} added {score}.",
    "{over} No ball! {bowler} oversteps{batNote}, {total} {runWord} added {score}.",
  ],
  wicket: [
    "{over} WICKET! {batter} is {how} Off {bowler} {score}.",
    "{over} WICKET! {bowler} strikes — {batter} is {how} {score}.",
    "{over} WICKET! {batter} has to go, {how} Off {bowler} {score}.",
  ],
  other: [
    "{over} {batter} scores {total} off {bowler} {score}.",
    "{over} {bowler} to {batter}, {total} {runWord} added {score}.",
  ],
};

export function outcomeKey(
  ball: Pick<BallCommentaryInput, "extrasType" | "isWicket" | "runsOffBat">,
): CommentaryOutcomeKey {
  if (ball.extrasType === "wide") return "wide";
  if (ball.extrasType === "no_ball") return "no_ball";
  if (ball.isWicket) return "wicket";
  if (ball.runsOffBat === 0) return "dot";
  if (ball.runsOffBat === 1) return "single";
  if (ball.runsOffBat === 2) return "two";
  if (ball.runsOffBat === 3) return "three";
  if (ball.runsOffBat === 4) return "four";
  if (ball.runsOffBat === 6) return "six";
  return "other";
}

function trailingStreak(previous: BallCommentaryInput[], key: CommentaryOutcomeKey): number {
  let count = 0;
  for (let i = previous.length - 1; i >= 0; i -= 1) {
    if (outcomeKey(previous[i]!) !== key) break;
    count += 1;
  }
  return count;
}

/**
 * Context-aware line for simple recent-ball streaks, or null to use the variant pool.
 * Expects `previous` in oldest-first order, scoped to the same innings.
 */
function streakLine(
  ball: BallCommentaryInput,
  key: CommentaryOutcomeKey,
  previous: BallCommentaryInput[],
): string | null {
  const last = previous[previous.length - 1];
  if (!last) return null;

  const prevKey = outcomeKey(last);
  const scoreTag = `(${ball.scoreRuns}/${ball.scoreWickets})`;
  const how = ball.dismissalType ? DISMISSAL_PHRASE[ball.dismissalType] : "out!";

  if (key === "dot") {
    const dots = trailingStreak(previous, "dot") + 1;
    if (dots >= 4) {
      return `${ball.overLabel} Pressure building on ${ball.batterName}. ${ball.bowlerName} keeps it tight ${scoreTag}.`;
    }
    if (dots === 3) {
      return `${ball.overLabel} Three dots in a row. ${ball.bowlerName} is on top against ${ball.batterName} ${scoreTag}.`;
    }
    if (dots === 2) {
      return `${ball.overLabel} Two dots in a row. ${ball.bowlerName} is on top against ${ball.batterName} ${scoreTag}.`;
    }
    return null;
  }
  if (key === "four" && prevKey === "four") {
    return `${ball.overLabel} Back-to-back FOURs! ${ball.batterName} is finding the gaps off ${ball.bowlerName} ${scoreTag}.`;
  }
  if (key === "six" && (prevKey === "four" || prevKey === "six")) {
    return `${ball.overLabel} Back-to-back boundaries! SIX from ${ball.batterName} off ${ball.bowlerName} ${scoreTag}.`;
  }
  if (key === "four" && prevKey === "dot") {
    return `${ball.overLabel} After a dot, FOUR! ${ball.batterName} finds the boundary off ${ball.bowlerName} ${scoreTag}.`;
  }
  if (key === "six" && prevKey === "dot") {
    return `${ball.overLabel} After a dot, SIX! ${ball.batterName} goes big off ${ball.bowlerName} ${scoreTag}.`;
  }
  if (key === "wicket" && (prevKey === "four" || prevKey === "six")) {
    return `${ball.overLabel} WICKET! ${bowlerStrikePhrase(ball.bowlerName, ball.batterName, how)} right after the boundary ${scoreTag}.`;
  }
  if (key === "single" && prevKey === "wicket") {
    return `${ball.overLabel} ${ball.batterName} gets off strike with a single after the wicket ${scoreTag}.`;
  }
  if (key === "two" && prevKey === "wicket") {
    return `${ball.overLabel} ${ball.batterName} keeps the scoreboard moving with two runs after the wicket ${scoreTag}.`;
  }
  return null;
}

function bowlerStrikePhrase(bowler: string, batter: string, how: string): string {
  return `${bowler} strikes, ${batter} is ${how}`;
}

/**
 * Grounded deterministic 1-line cricket commentary template.
 * Uses strictly the supplied structured ball fields (and optional recent same-innings balls).
 */
export function buildFallbackCommentary(
  ball: BallCommentaryInput,
  previous: BallCommentaryInput[] = [],
): string {
  const key = outcomeKey(ball);
  const special = streakLine(ball, key, previous);
  if (special) return special;

  const variants = VARIANTS[key] ?? VARIANTS.other;
  const template = variants[Math.abs(ball.seq) % variants.length]!;
  const scoreTag = `(${ball.scoreRuns}/${ball.scoreWickets})`;
  const runWord = ball.totalRuns === 1 ? "run" : "runs";
  const how = ball.dismissalType ? DISMISSAL_PHRASE[ball.dismissalType] : "out!";
  const batNote =
    ball.runsOffBat > 0
      ? ` plus ${ball.runsOffBat} off the bat from ${ball.batterName}`
      : "";

  return template
    .replaceAll("{over}", ball.overLabel)
    .replaceAll("{batter}", ball.batterName)
    .replaceAll("{bowler}", ball.bowlerName)
    .replaceAll("{score}", scoreTag)
    .replaceAll("{total}", String(ball.totalRuns))
    .replaceAll("{runWord}", runWord)
    .replaceAll("{how}", how)
    .replaceAll("{batNote}", batNote);
}
