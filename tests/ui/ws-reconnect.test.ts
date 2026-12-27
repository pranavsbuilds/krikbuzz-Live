import { describe, expect, it, vi } from "vitest";
import {
  advanceOnMatchReset,
  createDefaultWatchPrefs,
  toggleFollowTournament,
  watchSingleMatch,
} from "../../src/lib/watch-prefs.js";
import {
  BACKOFF_STEPS_MS,
  EMPTY_SCORECARD,
  MAX_RECONNECT_DELAY_MS,
  buildWsQueryParams,
  computeReconnectDelayMs,
  computeReplayScorecard,
  deriveHeaderStatus,
  formatMatchResetBanner,
  formatMatchResultBanner,
  groupBallsByOver,
  isStaleMatchSnapshot,
  matchPhaseRank,
} from "../../src/lib/ws-reconnect.js";

describe("M2: ws-reconnect helpers", () => {
  it("computes exponential backoff (1s -> 2s -> 4s -> 8s -> 15s) with single rng jitter call and strict cap", () => {
    const midRng = vi.fn(() => 0.5); // jitter factor 1.0
    expect(BACKOFF_STEPS_MS).toEqual([1000, 2000, 4000, 8000, 15000]);
    expect(computeReconnectDelayMs(0, midRng)).toBe(1000);
    expect(computeReconnectDelayMs(1, midRng)).toBe(2000);
    expect(computeReconnectDelayMs(2, midRng)).toBe(4000);
    expect(computeReconnectDelayMs(3, midRng)).toBe(8000);
    expect(computeReconnectDelayMs(4, midRng)).toBe(15000);
    expect(computeReconnectDelayMs(10, midRng)).toBe(15000);
    expect(midRng).toHaveBeenCalledTimes(6);

    // Lower jitter bound (-20%)
    expect(computeReconnectDelayMs(0, () => 0)).toBe(800);
    expect(computeReconnectDelayMs(4, () => 0)).toBe(12000);

    // Upper jitter bound (+20%) capped strictly at 15,000 ms
    expect(computeReconnectDelayMs(0, () => 1)).toBe(1200);
    expect(computeReconnectDelayMs(3, () => 1)).toBe(9600);
    expect(computeReconnectDelayMs(4, () => 1)).toBe(MAX_RECONNECT_DELAY_MS);

    // Handles negative / non-finite values safely
    expect(computeReconnectDelayMs(-3, () => Number.NaN)).toBe(1000);
  });

  it("derives header status labels and live badge accurately", () => {
    expect(deriveHeaderStatus("live", false)).toEqual({
      statusLabel: "Live",
      isLiveBadge: true,
    });
    expect(deriveHeaderStatus("innings_break", false)).toEqual({
      statusLabel: "Innings Break",
      isLiveBadge: false,
    });
    expect(deriveHeaderStatus("completed", false)).toEqual({
      statusLabel: "Finished",
      isLiveBadge: false,
    });
    expect(deriveHeaderStatus(undefined, false)).toEqual({
      statusLabel: "Connecting",
      isLiveBadge: false,
    });
    expect(deriveHeaderStatus("live", true)).toEqual({
      statusLabel: "Replay 1/s",
      isLiveBadge: false,
    });
  });

  it("omits cycle/since for brand-new visitors and scopes returning fans (never sends unscoped since=0)", () => {
    const fresh = buildWsQueryParams("demo", { watchedCycle: null, lastSeq: 0 });
    expect(fresh.toString()).toBe("matchId=demo");
    expect(fresh.has("since")).toBe(false);
    expect(fresh.has("cycle")).toBe(false);

    const returning = buildWsQueryParams("demo", { watchedCycle: 4, lastSeq: 128 });
    expect(returning.get("matchId")).toBe("demo");
    expect(returning.get("cycle")).toBe("4");
    expect(returning.get("since")).toBe("128");

    const clamped = buildWsQueryParams("demo", { watchedCycle: 2, lastSeq: -5 });
    expect(clamped.get("cycle")).toBe("2");
    expect(clamped.get("since")).toBe("0");
  });

  it("computes replay running scorecard for innings 1, innings 2 with target, and partial mid-chase replay", () => {
    const fullQueue = [
      { innings: 1 as const, totalRuns: 4, isWicket: false, isLegal: true },
      { innings: 1 as const, totalRuns: 1, isWicket: false, isLegal: false }, // wide
      { innings: 1 as const, totalRuns: 0, isWicket: true, isLegal: true },
      { innings: 1 as const, totalRuns: 6, isWicket: false, isLegal: true },
      { innings: 2 as const, totalRuns: 2, isWicket: false, isLegal: true },
      { innings: 2 as const, totalRuns: 4, isWicket: false, isLegal: true },
    ];

    expect(computeReplayScorecard([], 0)).toEqual(EMPTY_SCORECARD);
    expect(computeReplayScorecard(fullQueue, 0)).toEqual(EMPTY_SCORECARD);

    // After 4 balls of innings 1: 11/1 in 0.3 overs (CRR 22.00)
    expect(computeReplayScorecard(fullQueue, 4)).toEqual({
      runs: 11,
      wickets: 1,
      legalBalls: 3,
      overs: "0.3",
      runRate: 22,
      target: null,
    });

    // After 2 balls of innings 2: 6/0 in 0.2 overs (target = 11 + 1 = 12)
    expect(computeReplayScorecard(fullQueue, 6)).toEqual({
      runs: 6,
      wickets: 0,
      legalBalls: 2,
      overs: "0.2",
      runRate: 18,
      target: 12,
    });

    // Partial replay starting mid-innings 2 has no innings 1 total -> target stays null
    const partialInn2 = [
      { innings: 2 as const, totalRuns: 4, isWicket: false, isLegal: true },
      { innings: 2 as const, totalRuns: 0, isWicket: true, isLegal: true },
    ];
    expect(computeReplayScorecard(partialInn2, 99)).toEqual({
      runs: 4,
      wickets: 1,
      legalBalls: 2,
      overs: "0.2",
      runRate: 12,
      target: null,
    });
  });

  it("handles advanceOnMatchReset cleanly with explicit non-standard tournamentId values", () => {
    const prefs = toggleFollowTournament(
      watchSingleMatch(createDefaultWatchPrefs(), {
        tournamentId: "custom-cup-a",
        cycle: 1,
        fixtureId: "fix-1",
        lastSeq: 50,
      }),
      "custom-cup-a",
      [
        { id: "fix-1", tournamentId: "custom-cup-a", status: "live", cycle: 1 },
        { id: "fix-2", tournamentId: "custom-cup-a", status: "scheduled", cycle: null },
      ],
    );

    const sameTour = advanceOnMatchReset(prefs, {
      tournamentId: "custom-cup-a",
      fixtureId: "fix-2",
      cycle: 2,
      lastSeq: 60,
    });
    expect(sameTour.switched).toBe(true);
    expect(sameTour.seasonEnded).toBe(false);

    const newTour = advanceOnMatchReset(sameTour.prefs, {
      tournamentId: "custom-cup-b",
      fixtureId: "fix-b1",
      cycle: 3,
      lastSeq: 90,
    });
    expect(newTour.switched).toBe(false);
    expect(newTour.seasonEnded).toBe(true);
    expect(newTour.prefs.mode).toBe("watch");
  });

  it("prevents stale snapshot regressions across cycle, lastSeq, and match phase", () => {
    expect(matchPhaseRank("live", 1)).toBe(0);
    expect(matchPhaseRank("innings_break", 1)).toBe(1);
    expect(matchPhaseRank("live", 2)).toBe(2);
    expect(matchPhaseRank("completed", 2)).toBe(3);

    const innBreak = {
      cycle: 2,
      lastSeq: 30,
      status: "innings_break",
      currentInnings: 1 as const,
    };
    const liveInn1SameSeq = {
      cycle: 2,
      lastSeq: 30,
      status: "live",
      currentInnings: 1 as const,
    };
    const liveInn2SameSeq = {
      cycle: 2,
      lastSeq: 30,
      status: "live",
      currentInnings: 2 as const,
    };
    const completedSameSeq = {
      cycle: 2,
      lastSeq: 30,
      status: "completed",
      currentInnings: 2 as const,
    };

    expect(isStaleMatchSnapshot(null, liveInn1SameSeq)).toBe(false);
    expect(isStaleMatchSnapshot(innBreak, liveInn1SameSeq)).toBe(true);
    expect(isStaleMatchSnapshot(innBreak, liveInn2SameSeq)).toBe(false);
    expect(isStaleMatchSnapshot(completedSameSeq, liveInn2SameSeq)).toBe(true);
    expect(
      isStaleMatchSnapshot(completedSameSeq, {
        cycle: 3,
        lastSeq: 30,
        status: "live",
        currentInnings: 1,
      }),
    ).toBe(false);
    expect(
      isStaleMatchSnapshot(completedSameSeq, {
        cycle: 1,
        lastSeq: 99,
        status: "completed",
        currentInnings: 2,
      }),
    ).toBe(true);
  });

  it("groups deliveries by (innings, overNum) with run, wicket, and legal ball totals", () => {
    const mkBall = (
      seq: number,
      innings: 1 | 2,
      overNum: number,
      ballInOver: number,
      totalRuns: number,
      opts?: { isWicket?: boolean; isLegal?: boolean },
    ) => ({
      seq,
      cycle: 1,
      innings,
      overNum,
      ballInOver,
      isLegal: opts?.isLegal ?? true,
      runsOffBat: totalRuns,
      extrasType: null,
      extrasRuns: 0,
      totalRuns,
      isWicket: opts?.isWicket ?? false,
      dismissalType: null,
      batter: { id: "b1", name: "Batter" },
      bowler: { id: "w1", name: "Bowler" },
      commentary: "Nice",
      commentarySrc: "fallback" as const,
    });

    expect(groupBallsByOver([])).toEqual([]);

    // Newest-first feed: Inn 2 Over 1, then Inn 1 Over 1 (with wide + wicket)
    const grouped = groupBallsByOver([
      mkBall(4, 2, 0, 1, 6),
      mkBall(3, 1, 0, 2, 0, { isWicket: true }),
      mkBall(2, 1, 0, 1, 1, { isLegal: false }),
      mkBall(1, 1, 0, 1, 4),
    ]);

    expect(grouped).toHaveLength(2);
    expect(grouped[0]).toMatchObject({
      key: "2:0",
      innings: 2,
      overNum: 0,
      overLabel: "Inn 2 · Over 1",
      runs: 6,
      wickets: 0,
      legalBalls: 1,
    });
    expect(grouped[0].balls.map((b) => b.seq)).toEqual([4]);

    expect(grouped[1]).toMatchObject({
      key: "1:0",
      innings: 1,
      overNum: 0,
      overLabel: "Inn 1 · Over 1",
      runs: 5,
      wickets: 1,
      legalBalls: 2,
    });
    expect(grouped[1].balls.map((b) => b.seq)).toEqual([3, 2, 1]);
  });

  it("preserves match result summary across match_reset and season rollover banners", () => {
    const matchResult = formatMatchResultBanner("RR won by 1 run", false);
    expect(matchResult).toBe("Match finished · RR won by 1 run");

    expect(
      formatMatchResetBanner({
        resultBanner: matchResult,
        seasonEnded: false,
        hasQueued: false,
        nextTeams: { teamA: "PBKS", teamB: "DC" },
      }),
    ).toBe(
      "Match finished · RR won by 1 run · Live now: PBKS vs DC — staying on your current match.",
    );

    expect(
      formatMatchResetBanner({
        resultBanner: formatMatchResultBanner("CSK won by 4 wickets", true),
        seasonEnded: true,
        hasQueued: true,
      }),
    ).toBe(
      "Tournament complete · CSK won by 4 wickets · Your followed tournament has ended. Feed paused until your queued match goes live.",
    );

    expect(
      formatMatchResetBanner({
        resultBanner: null,
        seasonEnded: false,
        hasQueued: true,
        nextTeams: { teamA: "MI", teamB: "RCB" },
      }),
    ).toBe("Live now: MI vs RCB — waiting for your queued match.");
  });
});
