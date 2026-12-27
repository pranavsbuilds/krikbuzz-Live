import type { WatchPrefs } from "./watch-prefs.js";

export interface ScorecardSnapshot {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
}

export interface FeedBall {
  seq: number;
  cycle: number;
  innings: 1 | 2;
  overNum: number;
  ballInOver: number;
  isLegal: boolean;
  runsOffBat: number;
  extrasType: "wide" | "no_ball" | null;
  extrasRuns: number;
  totalRuns: number;
  isWicket: boolean;
  dismissalType: string | null;
  batter: { id: string; name: string };
  bowler: { id: string; name: string };
  commentary: string | null;
  commentarySrc: "llm" | "fallback" | null;
  scorecard?: ScorecardSnapshot;
}

export type WsConnectionStatus =
  | "connecting"
  | "open"
  | "reconnecting"
  | "offline";

export const EMPTY_SCORECARD: ScorecardSnapshot = {
  runs: 0,
  wickets: 0,
  legalBalls: 0,
  overs: "0.0",
  runRate: 0,
  target: null,
};

export const BACKOFF_STEPS_MS = [1000, 2000, 4000, 8000, 15000] as const;
export const MAX_RECONNECT_DELAY_MS = 15000;

/**
 * Exponential backoff (1s -> 2s -> 4s -> 8s -> 15s) with +/-20% jitter,
 * strictly capped at 15,000 ms to avoid reconnect bursts on Render Free.
 */
export function computeReconnectDelayMs(
  attempt: number,
  rng: () => number = Math.random,
): number {
  const safeAttempt = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  const stepIdx = Math.min(safeAttempt, BACKOFF_STEPS_MS.length - 1);
  const base = BACKOFF_STEPS_MS[stepIdx];
  const rawSample = rng();
  const sample = Number.isFinite(rawSample) ? Math.min(1, Math.max(0, rawSample)) : 0.5;
  const jitterFactor = 0.8 + sample * 0.4;
  return Math.min(MAX_RECONNECT_DELAY_MS, Math.round(base * jitterFactor));
}

export function deriveHeaderStatus(
  status: string | undefined,
  isReplaying: boolean,
): { statusLabel: string; isLiveBadge: boolean } {
  if (isReplaying) {
    return { statusLabel: "Replay 1/s", isLiveBadge: false };
  }
  switch (status) {
    case "live":
      return { statusLabel: "Live", isLiveBadge: true };
    case "innings_break":
      return { statusLabel: "Innings Break", isLiveBadge: false };
    case "completed":
      return { statusLabel: "Finished", isLiveBadge: false };
    default:
      return { statusLabel: "Connecting", isLiveBadge: false };
  }
}

/**
 * Builds query parameters for `/ws`.
 * Brand-new visitors omit both `cycle` and `since` so the server subscribes live-only
 * (never sends unscoped `?since=0`). Returning fans resume within their watched cycle.
 */
export function buildWsQueryParams(
  matchId: string,
  prefs: Pick<WatchPrefs, "watchedCycle" | "lastSeq">,
): URLSearchParams {
  const params = new URLSearchParams({ matchId });
  if (prefs.watchedCycle !== null) {
    params.set("cycle", String(prefs.watchedCycle));
    params.set("since", String(Math.max(0, prefs.lastSeq)));
  }
  return params;
}

/**
 * Derives the running scoreboard for the replayed match's current innings
 * across the first `uptoIndex` deliveries in `queue`.
 */
export function computeReplayScorecard(
  queue: ReadonlyArray<
    Pick<FeedBall, "innings" | "totalRuns" | "isWicket" | "isLegal">
  >,
  uptoIndex: number,
): ScorecardSnapshot {
  if (queue.length === 0 || !Number.isFinite(uptoIndex) || uptoIndex <= 0) {
    return EMPTY_SCORECARD;
  }

  const end = Math.min(queue.length, Math.floor(uptoIndex));
  const activeInnings = queue[end - 1].innings;

  let hasInnings1 = false;
  let innings1Runs = 0;
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (let i = 0; i < end; i += 1) {
    const ball = queue[i];
    if (ball.innings === 1) {
      hasInnings1 = true;
      innings1Runs += ball.totalRuns;
    }
    if (ball.innings === activeInnings) {
      runs += ball.totalRuns;
      if (ball.isWicket) wickets += 1;
      if (ball.isLegal) legalBalls += 1;
    }
  }

  const overs = `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
  const runRate =
    legalBalls === 0 ? 0 : Number(((runs * 6) / legalBalls).toFixed(2));
  const target = activeInnings === 2 && hasInnings1 ? innings1Runs + 1 : null;

  return {
    runs,
    wickets,
    legalBalls,
    overs,
    runRate,
    target,
  };
}

export interface SnapshotFreshness {
  cycle: number;
  lastSeq: number;
  status: string;
  currentInnings: 1 | 2;
}

export function matchPhaseRank(
  status: string | undefined,
  currentInnings: 1 | 2,
): number {
  if (status === "completed") return 3;
  if (status === "innings_break") return 1;
  return currentInnings === 2 ? 2 : 0;
}

/**
 * Returns true if `incoming` is strictly older than `current` — lower cycle,
 * lower lastSeq within the same cycle, or earlier match phase at equal cycle & lastSeq.
 */
export function isStaleMatchSnapshot(
  current: SnapshotFreshness | null,
  incoming: SnapshotFreshness,
): boolean {
  if (!current) return false;
  if (incoming.cycle !== current.cycle) {
    return incoming.cycle < current.cycle;
  }
  if (incoming.lastSeq !== current.lastSeq) {
    return incoming.lastSeq < current.lastSeq;
  }
  return (
    matchPhaseRank(incoming.status, incoming.currentInnings) <
    matchPhaseRank(current.status, current.currentInnings)
  );
}

export interface OverGroup {
  key: string;
  innings: 1 | 2;
  overNum: number;
  overLabel: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  balls: FeedBall[];
}

/**
 * Groups deliveries by `(innings, overNum)` preserving newest-first group order.
 * Within each group, `balls` keeps the input order (newest-first in live feed).
 */
export function groupBallsByOver(balls: ReadonlyArray<FeedBall>): OverGroup[] {
  const groups: OverGroup[] = [];
  const byKey = new Map<string, OverGroup>();

  for (const ball of balls) {
    const key = `${ball.innings}:${ball.overNum}`;
    let group = byKey.get(key);
    if (!group) {
      group = {
        key,
        innings: ball.innings,
        overNum: ball.overNum,
        overLabel: `Inn ${ball.innings} · Over ${ball.overNum + 1}`,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        balls: [],
      };
      byKey.set(key, group);
      groups.push(group);
    }
    group.runs += ball.totalRuns;
    if (ball.isWicket) group.wickets += 1;
    if (ball.isLegal) group.legalBalls += 1;
    group.balls.push(ball);
  }

  return groups;
}

export function formatMatchResultBanner(summary: string, isFinal: boolean): string {
  return isFinal ? `Tournament complete · ${summary}` : `Match finished · ${summary}`;
}

export function formatMatchResetBanner(opts: {
  resultBanner: string | null;
  seasonEnded: boolean;
  hasQueued: boolean;
  nextTeams?: { teamA: string; teamB: string } | null;
}): string | null {
  const suffix = opts.seasonEnded
    ? opts.hasQueued
      ? "Your followed tournament has ended. Feed paused until your queued match goes live."
      : "Your followed tournament has ended. Tap Watch Live to join the new season."
    : opts.nextTeams
      ? opts.hasQueued
        ? `Live now: ${opts.nextTeams.teamA} vs ${opts.nextTeams.teamB} — waiting for your queued match.`
        : `Live now: ${opts.nextTeams.teamA} vs ${opts.nextTeams.teamB} — staying on your current match.`
      : null;
  const combined = [opts.resultBanner, suffix].filter(Boolean).join(" · ");
  return combined || null;
}
