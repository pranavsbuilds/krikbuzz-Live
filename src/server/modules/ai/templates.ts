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
 * Extracts a short display name (surname when multi-word) so commentary reads
 * naturally underneath the feed card header ("Bowler to Batter").
 */
function shortName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1]! : (parts[0] ?? fullName);
}

/**
 * Multi-variant grounded template cache for common balls.
 * Zero AI cost/latency. Uses strictly supplied ball fields.
 *
 * Formatting rules:
 * - No leading `{over}` (the feed header already shows `over.ball`).
 * - No trailing `({score})` on routine balls (kept only for wickets).
 * - Mix short names and name-free phrasing to avoid repeating the card header.
 */
const VARIANTS: Record<CommentaryOutcomeKey, string[]> = {
  dot: [
    "Dot ball, keeps {batterLast} quiet.",
    "No run there, disciplined line from {bowlerLast}.",
    "Dot ball — {batterLast} can't get it away.",
    "No run, {bowlerLast} holds firm.",
    "Tight delivery, no run added.",
  ],
  single: [
    "{batterLast} takes a quick single.",
    "Single taken off {bowlerLast}.",
    "Quiet single to rotate strike.",
    "{batterLast} picks up an easy single.",
    "Just a single off {bowlerLast}.",
  ],
  two: [
    "Two runs taken by {batterLast}.",
    "Good running, {batterLast} picks up two runs.",
    "Two runs off {bowlerLast}.",
    "Pushed away nicely for two runs.",
    "{batterLast} hustles back for two runs.",
  ],
  three: [
    "Good running, {batterLast} takes three.",
    "Three runs off {bowlerLast}.",
    "{batterLast} runs hard for three.",
    "Three well-run runs here.",
  ],
  four: [
    "FOUR! {batterLast} finds the boundary!",
    "FOUR! Crisp boundary off {bowlerLast}!",
    "That is FOUR! Punished by {batterLast}.",
    "FOUR! {batterLast} puts {bowlerLast} away.",
    "FOUR! Cleanly put away to the fence!",
  ],
  six: [
    "SIX! {batterLast} clears the rope!",
    "SIX! Big hit off {bowlerLast}!",
    "Launched! SIX for {batterLast}!",
    "SIX! {batterLast} sends {bowlerLast} over the ropes!",
    "Huge strike — SIX!",
  ],
  wide: [
    "Wide ball from {bowlerLast}, {total} extra {runWord} added.",
    "Wide ball called, {total} extra {runWord} conceded.",
    "Wide ball — {bowlerLast} misses the mark, {total} extra {runWord} on the board.",
  ],
  no_ball: [
    "No ball by {bowlerLast}{batNote}, {total} {runWord} added.",
    "No ball! {bowlerLast} oversteps{batNote}, {total} {runWord} added.",
  ],
  wicket: [
    "WICKET! {batter} is {how} Off {bowler} {score}.",
    "WICKET! {bowler} strikes — {batter} is {how} {score}.",
    "WICKET! {batter} has to go, {how} Off {bowler} {score}.",
  ],
  other: [
    "{batterLast} scores {total} {runWord} off {bowlerLast}.",
    "{total} {runWord} added off {bowlerLast}.",
  ],
};

const RUN_OUT_VARIANTS: string[] = [
  "WICKET! {batter} is run out! Delivered by {bowler} {score}.",
  "WICKET! Run out! {batter} departs off {bowler}'s delivery {score}.",
];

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
  const batterLast = shortName(ball.batterName);
  const bowlerLast = shortName(ball.bowlerName);
  const scoreTag = `(${ball.scoreRuns}/${ball.scoreWickets})`;
  const how = ball.dismissalType ? DISMISSAL_PHRASE[ball.dismissalType] : "out!";

  if (key === "dot") {
    const dots = trailingStreak(previous, "dot") + 1;
    if (dots >= 4) {
      return Math.abs(ball.seq) % 2 === 0
        ? `Pressure building on ${batterLast} — another tight dot.`
        : `Pressure building! ${bowlerLast} strings together another dot.`;
    }
    if (dots === 3) {
      return `Three dots in a row. ${bowlerLast} is on top against ${batterLast}.`;
    }
    if (dots === 2) {
      return `Two dots in a row. ${bowlerLast} keeps ${batterLast} quiet.`;
    }
    return null;
  }
  if (key === "four" && prevKey === "four") {
    return `Back-to-back FOURs! ${batterLast} is punishing ${bowlerLast}!`;
  }
  if (key === "six" && (prevKey === "four" || prevKey === "six")) {
    return `Back-to-back boundaries! SIX from ${batterLast}!`;
  }
  if (key === "four" && prevKey === "dot") {
    return `After a dot, FOUR! ${batterLast} breaks the pressure!`;
  }
  if (key === "six" && prevKey === "dot") {
    return `After a dot, SIX! ${batterLast} goes big!`;
  }
  if (key === "wicket" && (prevKey === "four" || prevKey === "six")) {
    if (ball.dismissalType === "run_out") {
      return `WICKET! ${ball.batterName} is run out! Delivered by ${ball.bowlerName}, right after the boundary ${scoreTag}.`;
    }
    return `WICKET! ${bowlerStrikePhrase(ball.bowlerName, ball.batterName, how)} right after the boundary ${scoreTag}.`;
  }
  if (key === "single" && prevKey === "wicket") {
    return `${batterLast} gets off strike with a single after the wicket.`;
  }
  if (key === "two" && prevKey === "wicket") {
    return `${batterLast} keeps the scoreboard moving with two runs after the wicket.`;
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

  const variants =
    key === "wicket" && ball.dismissalType === "run_out"
      ? RUN_OUT_VARIANTS
      : (VARIANTS[key] ?? VARIANTS.other);
  const template = variants[Math.abs(ball.seq) % variants.length]!;
  const batterLast = shortName(ball.batterName);
  const bowlerLast = shortName(ball.bowlerName);
  const scoreTag = `(${ball.scoreRuns}/${ball.scoreWickets})`;
  const runWord = ball.totalRuns === 1 ? "run" : "runs";
  const how = ball.dismissalType ? DISMISSAL_PHRASE[ball.dismissalType] : "out!";
  const batNote =
    ball.runsOffBat > 0
      ? `, plus ${ball.runsOffBat} off the bat from ${batterLast}`
      : "";

  return template
    .replaceAll("{over}", ball.overLabel)
    .replaceAll("{batter}", ball.batterName)
    .replaceAll("{bowler}", ball.bowlerName)
    .replaceAll("{batterLast}", batterLast)
    .replaceAll("{bowlerLast}", bowlerLast)
    .replaceAll("{score}", scoreTag)
    .replaceAll("{total}", String(ball.totalRuns))
    .replaceAll("{runWord}", runWord)
    .replaceAll("{how}", how)
    .replaceAll("{batNote}", batNote);
}
