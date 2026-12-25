"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  advanceOnMatchReset,
  createDefaultWatchPrefs,
  loadWatchPrefs,
  recordBallProgress,
  saveWatchPrefs,
  toggleFixtureInQueue,
  toggleFollowTournament,
  watchSingleMatch,
  type WatchPrefs,
} from "@/lib/watch-prefs";
import {
  TournamentQueueBar,
  type QueueFixture,
  type QueueSeason,
  type QueueTeamSummary,
  type UpcomingTournament,
} from "@/components/TournamentQueueBar";

export interface ScorecardSnapshot {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
}

export interface LiveHeaderState {
  title: string;
  statusLabel: string;
  isLiveBadge: boolean;
  scorecard: ScorecardSnapshot;
}

interface FeedBall {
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

interface InningsSummary {
  innings: 1 | 2;
  battingTeamId: string;
  bowlingTeamId: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
}

interface WatchStateCard {
  reason: "match_ended_same_tournament" | "tournament_ended" | "expired";
  watchedCycle: number;
  currentCycle: number;
  fixture?: {
    id: string;
    tournamentId: string;
    round: "QF" | "SF" | "FINAL";
    slot: number;
    teamA: QueueTeamSummary;
    teamB: QueueTeamSummary;
    winnerTeamId: string | null;
    resultSummary: string | null;
    innings1: InningsSummary | null;
    innings2: InningsSummary | null;
    cycle: number | null;
  };
  tournament?: {
    id: string;
    seasonNumber: number;
    seasonLabel: string;
    status: "live" | "completed";
    championTeamId: string | null;
    championTeamName: string | null;
  };
  currentMatch?: {
    cycle: number;
    tournamentId: string | null;
    fixtureId: string | null;
    teamA: QueueTeamSummary;
    teamB: QueueTeamSummary;
    status: string;
    lastSeq: number;
  };
}

interface MatchSummary {
  id: string;
  title: string;
  status: string;
  cycle: number;
  currentInnings: 1 | 2;
  lastSeq: number;
  teamA: QueueTeamSummary;
  teamB: QueueTeamSummary;
  scorecard: ScorecardSnapshot;
  tournament: {
    id: string;
    seasonNumber: number;
    seasonLabel: string;
    round: "QF" | "SF" | "FINAL" | null;
    slot: number | null;
    fixtureId: string | null;
  } | null;
}

interface ReplayPlayerState {
  active: boolean;
  playing: boolean;
  cycle: number;
  queue: FeedBall[];
  index: number;
  loading: boolean;
  error: string | null;
}

interface MatchFeedPanelProps {
  matchId?: string;
  onHeaderUpdate?: (state: LiveHeaderState) => void;
}

const EMPTY_SCORECARD: ScorecardSnapshot = {
  runs: 0,
  wickets: 0,
  legalBalls: 0,
  overs: "0.0",
  runRate: 0,
  target: null,
};

function ballBadge(ball: FeedBall): { text: string; tone: string } {
  if (ball.isWicket) return { text: "W", tone: "badge-wicket" };
  if (ball.extrasType === "wide") return { text: `${ball.totalRuns}WD`, tone: "badge-extra" };
  if (ball.extrasType === "no_ball") return { text: `${ball.totalRuns}NB`, tone: "badge-extra" };
  if (ball.runsOffBat === 6) return { text: "6", tone: "badge-six" };
  if (ball.runsOffBat === 4) return { text: "4", tone: "badge-four" };
  return { text: String(ball.totalRuns), tone: "badge-dot" };
}

function normalizeRestBall(raw: Record<string, unknown>): FeedBall {
  const batter = raw.batter as { id: string; name: string } | undefined;
  const bowler = raw.bowler as { id: string; name: string } | undefined;
  return {
    seq: Number(raw.seq),
    cycle: Number(raw.cycle),
    innings: Number(raw.innings) as 1 | 2,
    overNum: Number(raw.overNum),
    ballInOver: Number(raw.ballInOver),
    isLegal: Boolean(raw.isLegal),
    runsOffBat: Number(raw.runsOffBat ?? 0),
    extrasType: (raw.extrasType as "wide" | "no_ball" | null) ?? null,
    extrasRuns: Number(raw.extrasRuns ?? 0),
    totalRuns: Number(raw.totalRuns ?? 0),
    isWicket: Boolean(raw.isWicket),
    dismissalType: raw.dismissalType ? String(raw.dismissalType) : null,
    batter: batter ?? {
      id: String(raw.batterId ?? ""),
      name: String(raw.batterName ?? "Batter"),
    },
    bowler: bowler ?? {
      id: String(raw.bowlerId ?? ""),
      name: String(raw.bowlerName ?? "Bowler"),
    },
    commentary: raw.commentary ? String(raw.commentary) : null,
    commentarySrc: (raw.commentarySrc as "llm" | "fallback" | null) ?? null,
  };
}

export function MatchFeedPanel({
  matchId = "demo",
  onHeaderUpdate,
}: MatchFeedPanelProps) {
  const [prefs, setPrefs] = useState<WatchPrefs>(() => createDefaultWatchPrefs());
  const prefsRef = useRef<WatchPrefs>(prefs);
  prefsRef.current = prefs;

  const [season, setSeason] = useState<QueueSeason | null>(null);
  const [upcoming, setUpcoming] = useState<UpcomingTournament[]>([]);
  const [liveMatch, setLiveMatch] = useState<MatchSummary | null>(null);
  const liveMatchRef = useRef<MatchSummary | null>(null);
  liveMatchRef.current = liveMatch;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [wsStatus, setWsStatus] = useState<"connecting" | "open" | "offline">("connecting");

  const [balls, setBalls] = useState<FeedBall[]>([]);
  const [watchState, setWatchState] = useState<WatchStateCard | null>(null);
  const [frozenBanner, setFrozenBanner] = useState<string | null>(null);
  const [replay, setReplay] = useState<ReplayPlayerState>({
    active: false,
    playing: false,
    cycle: 0,
    queue: [],
    index: 0,
    loading: false,
    error: null,
  });

  const wsRef = useRef<WebSocket | null>(null);
  const replayTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mountedRef = useRef(true);

  const commitPrefs = useCallback((next: WatchPrefs) => {
    prefsRef.current = next;
    setPrefs(next);
    saveWatchPrefs(next);
  }, []);

  const stopReplayTimer = useCallback(() => {
    if (replayTimerRef.current) {
      clearInterval(replayTimerRef.current);
      replayTimerRef.current = null;
    }
  }, []);

  const fetchSnapshot = useCallback(async () => {
    try {
      const [mRes, tRes] = await Promise.all([
        fetch("/api/matches"),
        fetch("/api/tournament"),
      ]);
      if (!mRes.ok) throw new Error("Failed to load live match snapshot");
      const mData = (await mRes.json()) as { matches: MatchSummary[] };
      const match =
        mData.matches.find((m) => m.id === matchId) ?? mData.matches[0] ?? null;
      if (match && mountedRef.current) {
        setLiveMatch(match);
        liveMatchRef.current = match;
      }

      if (tRes.ok) {
        const tData = (await tRes.json()) as {
          season: QueueSeason | null;
          upcoming?: UpcomingTournament[];
        };
        if (mountedRef.current) {
          setSeason(tData.season);
          setUpcoming(tData.upcoming ?? []);
        }
      }
      if (mountedRef.current) {
        setError(null);
      }
      return match;
    } catch {
      if (mountedRef.current) {
        setError("Could not load match feed. Please try again.");
      }
      return null;
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [matchId]);

  const connectSocket = useCallback(
    (connectPrefs: WatchPrefs, currentLive: MatchSummary | null) => {
      if (typeof window === "undefined") return;
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }

      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const params = new URLSearchParams({ matchId });
      // Brand-new visitors omit `since` -> live-only (no replay spam).
      if (connectPrefs.watchedCycle !== null) {
        params.set("cycle", String(connectPrefs.watchedCycle));
        params.set("since", String(connectPrefs.lastSeq));
      }

      setWsStatus("connecting");
      const ws = new WebSocket(`${proto}//${window.location.host}/ws?${params.toString()}`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!mountedRef.current) return;
        setWsStatus("open");
      };

      ws.onmessage = (event) => {
        if (!mountedRef.current) return;
        try {
          const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
          const type = String(msg.type);

          if (type === "connected") {
            // Anchor fresh visitors to the current live match without replaying old history
            if (prefsRef.current.watchedCycle === null && currentLive) {
              const anchored = watchSingleMatch(prefsRef.current, {
                tournamentId: currentLive.tournament?.id ?? null,
                cycle: currentLive.cycle,
                fixtureId: currentLive.tournament?.fixtureId ?? null,
                lastSeq: currentLive.lastSeq,
              });
              commitPrefs(anchored);
              onHeaderUpdate?.({
                title: currentLive.title,
                statusLabel: "Live",
                isLiveBadge: true,
                scorecard: currentLive.scorecard,
              });
            }
          } else if (type === "ball") {
            const ball = msg as unknown as FeedBall;
            const p = prefsRef.current;
            if (p.watchedCycle !== null && ball.cycle !== p.watchedCycle) {
              return;
            }
            const nextPrefs = recordBallProgress(p, {
              cycle: ball.cycle,
              seq: ball.seq,
            });
            if (nextPrefs !== p) {
              commitPrefs(nextPrefs);
            }
            setBalls((prev) => {
              if (prev.some((b) => b.seq === ball.seq)) return prev;
              return [ball, ...prev].slice(0, 80);
            });
            if (ball.scorecard) {
              onHeaderUpdate?.({
                title: liveMatchRef.current?.title ?? `Match: ${matchId}`,
                statusLabel: "Live",
                isLiveBadge: true,
                scorecard: ball.scorecard,
              });
            }
          } else if (type === "commentary") {
            const seq = Number(msg.seq);
            const commentary = String(msg.commentary);
            const source = String(msg.source) as "llm" | "fallback";
            setBalls((prev) =>
              prev.map((b) =>
                b.seq === seq ? { ...b, commentary, commentarySrc: source } : b,
              ),
            );
          } else if (type === "watch_state") {
            const state = msg as unknown as WatchStateCard;
            setWatchState(state);
            setFrozenBanner(null);
            if (state.reason === "match_ended_same_tournament") {
              onHeaderUpdate?.({
                title: state.fixture
                  ? `${state.fixture.teamA.shortName} vs ${state.fixture.teamB.shortName} — Match Ended`
                  : "Watched Match Ended",
                statusLabel: "Finished",
                isLiveBadge: false,
                scorecard: EMPTY_SCORECARD,
              });
            } else if (state.reason === "tournament_ended") {
              onHeaderUpdate?.({
                title: state.tournament
                  ? `${state.tournament.seasonLabel} Complete`
                  : "Tournament Complete",
                statusLabel: "Season Ended",
                isLiveBadge: false,
                scorecard: EMPTY_SCORECARD,
              });
            }
          } else if (type === "match_end") {
            const isFinal = Boolean(msg.isFinal);
            const resultSummary = String(msg.resultSummary ?? "Match complete");
            const p = prefsRef.current;
            if (Number(msg.cycle) === p.watchedCycle) {
              if (p.mode === "watch" || isFinal) {
                setFrozenBanner(
                  isFinal
                    ? `Tournament complete · ${resultSummary}`
                    : `Match finished · ${resultSummary}`,
                );
                onHeaderUpdate?.({
                  title: liveMatchRef.current?.title ?? `Match: ${matchId}`,
                  statusLabel: isFinal ? "Season Ended" : "Finished",
                  isLiveBadge: false,
                  scorecard: liveMatchRef.current?.scorecard ?? EMPTY_SCORECARD,
                });
              }
            }
            void fetchSnapshot();
          } else if (type === "match_reset") {
            const nextCycle = Number(msg.cycle);
            const nextFixtureId = msg.fixtureId ? String(msg.fixtureId) : null;
            const nextTournamentId = msg.seasonNumber
              ? `ipl-2027-s${String(msg.seasonNumber)}`
              : (liveMatchRef.current?.tournament?.id ?? null);

            const decision = advanceOnMatchReset(prefsRef.current, {
              tournamentId: nextTournamentId,
              fixtureId: nextFixtureId,
              cycle: nextCycle,
              lastSeq: prefsRef.current.lastSeq,
            });
            commitPrefs(decision.prefs);

            const teamA = msg.teamA as QueueTeamSummary | undefined;
            const teamB = msg.teamB as QueueTeamSummary | undefined;

            if (decision.switched) {
              setBalls([]);
              setWatchState(null);
              setFrozenBanner(null);
              stopReplayTimer();
              setReplay({
                active: false,
                playing: false,
                cycle: 0,
                queue: [],
                index: 0,
                loading: false,
                error: null,
              });
              onHeaderUpdate?.({
                title:
                  teamA && teamB
                    ? `${teamA.shortName} vs ${teamB.shortName}`
                    : (liveMatchRef.current?.title ?? `Match: ${matchId}`),
                statusLabel: "Live",
                isLiveBadge: true,
                scorecard: EMPTY_SCORECARD,
              });
            } else if (decision.seasonEnded) {
              setFrozenBanner("Your followed tournament has ended. Tap Watch Live to join the new season.");
            } else if (teamA && teamB) {
              setFrozenBanner(
                `Live now: ${teamA.shortName} vs ${teamB.shortName} — staying on your current match.`,
              );
            }
            void fetchSnapshot();
          }
        } catch {
          // Ignore malformed WS payloads
        }
      };

      ws.onclose = () => {
        if (!mountedRef.current) return;
        setWsStatus("offline");
      };
    },
    [commitPrefs, fetchSnapshot, matchId, onHeaderUpdate, stopReplayTimer],
  );

  useEffect(() => {
    mountedRef.current = true;
    const saved = loadWatchPrefs();
    prefsRef.current = saved;
    setPrefs(saved);

    void fetchSnapshot().then((match) => {
      if (!mountedRef.current) return;
      if (match && saved.watchedCycle === null) {
        onHeaderUpdate?.({
          title: match.title,
          statusLabel: "Live",
          isLiveBadge: true,
          scorecard: match.scorecard,
        });
      }
      connectSocket(saved, match);
    });

    return () => {
      mountedRef.current = false;
      stopReplayTimer();
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [connectSocket, fetchSnapshot, onHeaderUpdate, stopReplayTimer]);

  // 1 ball/s paced replay interval
  useEffect(() => {
    stopReplayTimer();
    if (!replay.active || !replay.playing) return;

    replayTimerRef.current = setInterval(() => {
      setReplay((prev) => {
        if (!prev.active || !prev.playing) return prev;
        if (prev.index >= prev.queue.length) {
          return { ...prev, playing: false };
        }
        const nextBall = prev.queue[prev.index];
        setBalls((existing) => {
          if (existing.some((b) => b.seq === nextBall.seq)) return existing;
          return [nextBall, ...existing].slice(0, 120);
        });
        const nextIdx = prev.index + 1;
        return {
          ...prev,
          index: nextIdx,
          playing: nextIdx < prev.queue.length,
        };
      });
    }, 1000);

    return () => stopReplayTimer();
  }, [replay.active, replay.playing, stopReplayTimer]);

  const handleWatchLive = useCallback(async () => {
    stopReplayTimer();
    setReplay({
      active: false,
      playing: false,
      cycle: 0,
      queue: [],
      index: 0,
      loading: false,
      error: null,
    });
    setWatchState(null);
    setFrozenBanner(null);
    setBalls([]);

    const latest = await fetchSnapshot();
    if (!latest) return;

    const next = watchSingleMatch(prefsRef.current, {
      tournamentId: latest.tournament?.id ?? null,
      cycle: latest.cycle,
      fixtureId: latest.tournament?.fixtureId ?? null,
      lastSeq: latest.lastSeq,
    });
    commitPrefs(next);
    onHeaderUpdate?.({
      title: latest.title,
      statusLabel: "Live",
      isLiveBadge: true,
      scorecard: latest.scorecard,
    });
    connectSocket(next, latest);
  }, [commitPrefs, connectSocket, fetchSnapshot, onHeaderUpdate, stopReplayTimer]);

  const handleFollowNewSeason = useCallback(async () => {
    stopReplayTimer();
    setReplay({
      active: false,
      playing: false,
      cycle: 0,
      queue: [],
      index: 0,
      loading: false,
      error: null,
    });
    setWatchState(null);
    setFrozenBanner(null);
    setBalls([]);

    const latest = await fetchSnapshot();
    if (!latest) return;

    const base = watchSingleMatch(prefsRef.current, {
      tournamentId: latest.tournament?.id ?? null,
      cycle: latest.cycle,
      fixtureId: latest.tournament?.fixtureId ?? null,
      lastSeq: latest.lastSeq,
    });
    const next =
      latest.tournament && season
        ? toggleFollowTournament(base, latest.tournament.id, season.fixtures)
        : base;
    commitPrefs(next);
    connectSocket(next, latest);
  }, [commitPrefs, connectSocket, fetchSnapshot, season, stopReplayTimer]);

  const handleToggleFollowTournament = useCallback(() => {
    if (!season) return;
    const next = toggleFollowTournament(prefsRef.current, season.id, season.fixtures);
    commitPrefs(next);
  }, [commitPrefs, season]);

  const handleToggleFixtureQueue = useCallback(
    (fixtureId: string) => {
      if (!season) return;
      const next = toggleFixtureInQueue(prefsRef.current, season.id, fixtureId);
      const isNowQueued = next.queuedFixtureIds.includes(fixtureId);
      const live = liveMatchRef.current;
      const fixture = season.fixtures.find((f) => f.id === fixtureId);

      if (
        isNowQueued &&
        fixture?.status === "live" &&
        live &&
        live.tournament?.fixtureId === fixtureId &&
        next.watchedCycle !== live.cycle
      ) {
        const switchedPrefs: WatchPrefs = {
          ...next,
          watchedCycle: live.cycle,
          watchedFixtureId: fixtureId,
          lastSeq: live.lastSeq,
        };
        stopReplayTimer();
        setReplay({
          active: false,
          playing: false,
          cycle: 0,
          queue: [],
          index: 0,
          loading: false,
          error: null,
        });
        setWatchState(null);
        setFrozenBanner(null);
        setBalls([]);
        commitPrefs(switchedPrefs);
        onHeaderUpdate?.({
          title: live.title,
          statusLabel: "Live",
          isLiveBadge: true,
          scorecard: live.scorecard,
        });
        connectSocket(switchedPrefs, live);
        return;
      }

      commitPrefs(next);
    },
    [commitPrefs, connectSocket, onHeaderUpdate, season, stopReplayTimer],
  );

  const handleStartReplay = useCallback(
    async (cycle: number, sinceSeq: number) => {
      stopReplayTimer();
      setReplay({
        active: true,
        playing: false,
        cycle,
        queue: [],
        index: 0,
        loading: true,
        error: null,
      });

      try {
        const res = await fetch(
          `/api/matches/${encodeURIComponent(matchId)}/balls?cycle=${cycle}&since=${sinceSeq}`,
        );
        if (!res.ok) throw new Error("Failed to load match balls");
        const data = (await res.json()) as { balls: Record<string, unknown>[] };
        const loaded = (data.balls ?? []).map(normalizeRestBall);

        if (loaded.length === 0) {
          setReplay({
            active: true,
            playing: false,
            cycle,
            queue: [],
            index: 0,
            loading: false,
            error: "No remaining deliveries found for this match.",
          });
          return;
        }

        // Play immediately starting at 1 ball/s
        setBalls([]);
        setReplay({
          active: true,
          playing: true,
          cycle,
          queue: loaded,
          index: 0,
          loading: false,
          error: null,
        });
        onHeaderUpdate?.({
          title: `Replaying Match (Cycle ${cycle})`,
          statusLabel: "Replay 1/s",
          isLiveBadge: false,
          scorecard: liveMatchRef.current?.scorecard ?? EMPTY_SCORECARD,
        });
      } catch {
        setReplay({
          active: true,
          playing: false,
          cycle,
          queue: [],
          index: 0,
          loading: false,
          error: "Could not fetch remaining balls for replay.",
        });
      }
    },
    [matchId, onHeaderUpdate, stopReplayTimer],
  );

  const handleWatchFixture = useCallback(
    (fixture: QueueFixture) => {
      if (fixture.status === "live" && fixture.cycle !== null) {
        void handleWatchLive();
      } else if (fixture.status === "completed" && fixture.cycle !== null) {
        void handleStartReplay(fixture.cycle, 0);
      }
    },
    [handleStartReplay, handleWatchLive],
  );

  const handleSkipReplayToEnd = useCallback(() => {
    stopReplayTimer();
    setReplay((prev) => {
      if (!prev.active) return prev;
      const remaining = prev.queue.slice(prev.index).reverse();
      setBalls((existing) => {
        const seen = new Set(existing.map((b) => b.seq));
        const add = remaining.filter((b) => !seen.has(b.seq));
        return [...add, ...existing].slice(0, 120);
      });
      return { ...prev, playing: false, index: prev.queue.length };
    });
  }, [stopReplayTimer]);

  const isFollowingSeason = Boolean(
    season && prefs.mode === "tournament" && prefs.tournamentId === season.id,
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
      <TournamentQueueBar
        season={season}
        upcoming={upcoming}
        loading={loading}
        error={error}
        isFollowingTournament={isFollowingSeason}
        watchedFixtureId={prefs.watchedFixtureId}
        queuedFixtureIds={prefs.queuedFixtureIds}
        onToggleFollowTournament={handleToggleFollowTournament}
        onToggleFixtureQueue={handleToggleFixtureQueue}
        onWatchFixture={handleWatchFixture}
      />

      {watchState && (
        <section className="card state-card" aria-live="polite" aria-label="Match return update">
          {watchState.reason === "match_ended_same_tournament" && (
            <>
              <h2 className="state-title">Your watched match has ended</h2>
              {watchState.fixture && (
                <div className="final-summary">
                  <p style={{ fontWeight: 700 }}>
                    {watchState.fixture.teamA.shortName} vs{" "}
                    {watchState.fixture.teamB.shortName} ·{" "}
                    {watchState.fixture.round === "FINAL"
                      ? "Final"
                      : `${watchState.fixture.round}${watchState.fixture.slot}`}
                  </p>
                  {watchState.fixture.resultSummary && (
                    <p className="accent-text">{watchState.fixture.resultSummary}</p>
                  )}
                  <div className="innings-grid">
                    {watchState.fixture.innings1 && (
                      <p className="muted">
                        Inn 1: {watchState.fixture.innings1.runs}/
                        {watchState.fixture.innings1.wickets} (
                        {watchState.fixture.innings1.overs})
                      </p>
                    )}
                    {watchState.fixture.innings2 && (
                      <p className="muted">
                        Inn 2: {watchState.fixture.innings2.runs}/
                        {watchState.fixture.innings2.wickets} (
                        {watchState.fixture.innings2.overs})
                      </p>
                    )}
                  </div>
                </div>
              )}
              <div className="state-actions">
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() =>
                    void handleStartReplay(watchState.watchedCycle, prefs.lastSeq)
                  }
                >
                  Replay remaining balls (1 ball/s)
                </button>
                <button
                  type="button"
                  className="pill-btn pill-btn-active"
                  onClick={() => void handleWatchLive()}
                >
                  Watch Live
                </button>
              </div>
            </>
          )}

          {watchState.reason === "tournament_ended" && (
            <>
              <h2 className="state-title">
                {watchState.tournament?.seasonLabel ?? "Tournament"} Complete
              </h2>
              {watchState.tournament?.championTeamName && (
                <p className="accent-text" style={{ fontWeight: 700 }}>
                  Champion: {watchState.tournament.championTeamName}
                </p>
              )}
              {watchState.fixture?.resultSummary && (
                <p className="muted">
                  Last watched ({watchState.fixture.teamA.shortName} vs{" "}
                  {watchState.fixture.teamB.shortName}):{" "}
                  {watchState.fixture.resultSummary}
                </p>
              )}
              <div className="state-actions">
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => void handleFollowNewSeason()}
                >
                  Follow {season?.seasonLabel ?? "New Season"}
                </button>
                <button
                  type="button"
                  className="pill-btn pill-btn-active"
                  onClick={() => void handleWatchLive()}
                >
                  Watch Live
                </button>
              </div>
            </>
          )}

          {watchState.reason === "expired" && (
            <>
              <h2 className="state-title">Previous match archived</h2>
              <p className="muted">
                The match you were watching is no longer retained. Jump back into the
                live game anytime.
              </p>
              <div className="state-actions">
                <button
                  type="button"
                  className="pill-btn pill-btn-active"
                  onClick={() => void handleWatchLive()}
                >
                  Watch Live
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {frozenBanner && !watchState && (
        <section className="card state-card" aria-live="polite">
          <p className="muted">{frozenBanner}</p>
          <div className="state-actions">
            <button
              type="button"
              className="pill-btn pill-btn-active"
              onClick={() => void handleWatchLive()}
            >
              Watch Live
            </button>
          </div>
        </section>
      )}

      {replay.active && (
        <section className="card replay-bar" aria-label="Paced replay controls">
          <div className="replay-row">
            <span className="muted">
              {replay.loading
                ? "Loading match deliveries..."
                : replay.error
                  ? replay.error
                  : `Replay ${replay.index}/${replay.queue.length} · 1 ball/s`}
            </span>
            <div className="state-actions" style={{ marginTop: 0 }}>
              {!replay.loading && !replay.error && replay.index < replay.queue.length && (
                <>
                  <button
                    type="button"
                    className="mini-btn mini-btn-active"
                    onClick={() =>
                      setReplay((prev) => ({ ...prev, playing: !prev.playing }))
                    }
                  >
                    {replay.playing ? "Pause" : "Resume"}
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={handleSkipReplayToEnd}
                  >
                    Skip to End
                  </button>
                </>
              )}
              <button
                type="button"
                className="mini-btn"
                onClick={() => void handleWatchLive()}
              >
                Watch Live
              </button>
            </div>
          </div>
        </section>
      )}

      <section aria-label="Ball-by-ball commentary feed">
        <div className="feed-header">
          <h2 style={{ fontSize: "1rem" }}>Ball-by-Ball Feed</h2>
          <span className="muted" style={{ fontSize: "0.75rem" }}>
            {wsStatus === "open"
              ? "Connected"
              : wsStatus === "connecting"
                ? "Connecting..."
                : "Offline"}
          </span>
        </div>

        {loading ? (
          <p className="muted">Loading live deliveries...</p>
        ) : error ? (
          <div className="state-actions">
            <p className="muted" role="alert">
              {error}
            </p>
            <button
              type="button"
              className="mini-btn mini-btn-active"
              onClick={() => void fetchSnapshot()}
            >
              Retry
            </button>
          </div>
        ) : balls.length === 0 ? (
          <p className="muted">
            Waiting for the next delivery on this match. Live balls appear automatically.
          </p>
        ) : (
          <ul className="ball-list">
            {balls.map((ball) => {
              const badge = ballBadge(ball);
              return (
                <li key={ball.seq} className="ball-item">
                  <span className={`ball-badge ${badge.tone}`} aria-label={badge.text}>
                    {badge.text}
                  </span>
                  <div className="ball-body">
                    <div className="ball-meta">
                      <span className="ball-over">
                        {ball.overNum}.{ball.ballInOver}
                      </span>
                      <span className="muted" style={{ fontSize: "0.78rem" }}>
                        {ball.bowler.name} to {ball.batter.name}
                      </span>
                    </div>
                    <p className="ball-commentary">
                      {ball.commentary ??
                        (ball.isWicket
                          ? `Wicket! ${ball.batter.name} departs.`
                          : `${ball.totalRuns} run${ball.totalRuns === 1 ? "" : "s"}.`)}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
