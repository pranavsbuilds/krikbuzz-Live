"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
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
  EMPTY_SCORECARD,
  buildWsQueryParams,
  computeReconnectDelayMs,
  computeReplayScorecard,
  deriveHeaderStatus,
  isStaleMatchSnapshot,
  type FeedBall,
  type ScorecardSnapshot,
  type WsConnectionStatus,
} from "@/lib/ws-reconnect";
import type {
  QueueFixture,
  QueueSeason,
  QueueTeamSummary,
  UpcomingTournament,
} from "@/components/TournamentQueueBar";

export type { FeedBall, ScorecardSnapshot, WsConnectionStatus };

export interface LiveHeaderState {
  title: string;
  statusLabel: string;
  isLiveBadge: boolean;
  scorecard: ScorecardSnapshot;
}

export interface InningsSummary {
  innings: 1 | 2;
  battingTeamId: string;
  bowlingTeamId: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
}

export interface WatchStateCard {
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

export interface MatchSummary {
  id: string;
  title: string;
  status: string;
  cycle: number;
  currentInnings: 1 | 2;
  lastSeq: number;
  oversPerInnings?: number;
  toss?: {
    winnerTeamId?: string;
    winnerTeamName?: string;
    decision?: string;
  } | null;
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

export interface ReplayPlayerState {
  active: boolean;
  playing: boolean;
  cycle: number;
  queue: FeedBall[];
  index: number;
  loading: boolean;
  error: string | null;
}

export interface SnapshotResult {
  match: MatchSummary | null;
  season: QueueSeason | null;
  upcoming: UpcomingTournament[];
}

export interface MatchLiveEvent {
  type: string;
  [key: string]: unknown;
}

export type MatchLiveEventListener = (event: MatchLiveEvent) => void;

const INITIAL_REPLAY: ReplayPlayerState = {
  active: false,
  playing: false,
  cycle: 0,
  queue: [],
  index: 0,
  loading: false,
  error: null,
};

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

export interface MatchLiveContextValue {
  matchId: string;
  prefs: WatchPrefs;
  season: QueueSeason | null;
  upcoming: UpcomingTournament[];
  liveMatch: MatchSummary | null;
  loading: boolean;
  error: string | null;
  wsStatus: WsConnectionStatus;
  balls: FeedBall[];
  watchState: WatchStateCard | null;
  frozenBanner: string | null;
  replayTruncatedNotice: string | null;
  replay: ReplayPlayerState;
  displayScorecard: ScorecardSnapshot;
  headerState: LiveHeaderState;
  fetchSnapshot: () => Promise<SnapshotResult>;
  retryConnection: () => void;
  dismissReplayTruncated: () => void;
  watchLive: () => Promise<void>;
  followNewSeason: () => Promise<void>;
  toggleFollowSeason: () => void;
  toggleFixtureQueue: (fixtureId: string) => void;
  startReplay: (cycle: number, sinceSeq: number) => Promise<void>;
  watchFixture: (fixture: QueueFixture) => void;
  toggleReplayPlaying: () => void;
  skipReplayToEnd: () => void;
  subscribeEvents: (listener: MatchLiveEventListener) => () => void;
}

const MatchLiveContext = createContext<MatchLiveContextValue | null>(null);

export function MatchLiveProvider({
  matchId = "demo",
  children,
}: {
  matchId?: string;
  children: ReactNode;
}) {
  const [prefs, setPrefs] = useState<WatchPrefs>(() => createDefaultWatchPrefs());
  const prefsRef = useRef<WatchPrefs>(prefs);
  prefsRef.current = prefs;

  const [season, setSeason] = useState<QueueSeason | null>(null);
  const seasonRef = useRef<QueueSeason | null>(null);
  seasonRef.current = season;

  const [upcoming, setUpcoming] = useState<UpcomingTournament[]>([]);
  const upcomingRef = useRef<UpcomingTournament[]>([]);
  upcomingRef.current = upcoming;

  const [liveMatch, setLiveMatch] = useState<MatchSummary | null>(null);
  const liveMatchRef = useRef<MatchSummary | null>(null);
  liveMatchRef.current = liveMatch;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>("connecting");

  const [balls, setBalls] = useState<FeedBall[]>([]);
  const [watchState, setWatchState] = useState<WatchStateCard | null>(null);
  const [frozenBanner, setFrozenBanner] = useState<string | null>(null);
  const [frozenHeader, setFrozenHeader] = useState<LiveHeaderState | null>(null);
  const [replayTruncatedNotice, setReplayTruncatedNotice] = useState<string | null>(
    null,
  );
  const [replay, setReplay] = useState<ReplayPlayerState>(INITIAL_REPLAY);
  const replayRef = useRef<ReplayPlayerState>(INITIAL_REPLAY);

  const wsRef = useRef<WebSocket | null>(null);
  const socketGenRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = useRef(0);
  const isReconnectRef = useRef(false);
  const replayTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const replayReqGenRef = useRef(0);
  const mountedRef = useRef(true);
  const listenersRef = useRef<Set<MatchLiveEventListener>>(new Set());

  const setReplayState = useCallback((next: ReplayPlayerState) => {
    replayRef.current = next;
    setReplay(next);
  }, []);

  const commitPrefs = useCallback((next: WatchPrefs) => {
    prefsRef.current = next;
    setPrefs(next);
    saveWatchPrefs(next);
  }, []);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const stopReplayTimer = useCallback(() => {
    if (replayTimerRef.current) {
      clearInterval(replayTimerRef.current);
      replayTimerRef.current = null;
    }
  }, []);

  const resetReplayState = useCallback(() => {
    replayReqGenRef.current += 1;
    stopReplayTimer();
    setReplayState(INITIAL_REPLAY);
  }, [setReplayState, stopReplayTimer]);

  const clearViewState = useCallback(() => {
    resetReplayState();
    setWatchState(null);
    setFrozenBanner(null);
    setFrozenHeader(null);
    setReplayTruncatedNotice(null);
    setBalls([]);
  }, [resetReplayState]);

  const closeCurrentSocket = useCallback(() => {
    socketGenRef.current += 1;
    const ws = wsRef.current;
    wsRef.current = null;
    if (!ws) return;
    // Detach handlers before closing so intentional swaps never trigger reconnect backoff
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    if (
      ws.readyState === WebSocket.OPEN ||
      ws.readyState === WebSocket.CONNECTING
    ) {
      ws.close();
    }
  }, []);

  const fetchSnapshot = useCallback(async (): Promise<SnapshotResult> => {
    try {
      const [mResult, tResult] = await Promise.allSettled([
        fetch("/api/matches"),
        fetch("/api/tournament"),
      ]);

      let resolvedMatch: MatchSummary | null = null;
      if (mResult.status !== "fulfilled" || !mResult.value.ok) {
        throw new Error("Failed to load live match snapshot");
      }

      const mData = (await mResult.value.json()) as { matches: MatchSummary[] };
      const fetchedMatch =
        mData.matches.find((m) => m.id === matchId) ?? mData.matches[0] ?? null;
      if (fetchedMatch) {
        const prev = liveMatchRef.current;
        const isStale = isStaleMatchSnapshot(prev, fetchedMatch);
        resolvedMatch = isStale ? prev : fetchedMatch;
        if (!isStale && mountedRef.current) {
          liveMatchRef.current = fetchedMatch;
          setLiveMatch(fetchedMatch);
        }
      }

      let nextSeason = seasonRef.current;
      let nextUpcoming = upcomingRef.current;
      if (tResult.status === "fulfilled" && tResult.value.ok) {
        try {
          const tData = (await tResult.value.json()) as {
            season: QueueSeason | null;
            upcoming?: UpcomingTournament[];
          };
          nextSeason = tData.season;
          nextUpcoming = tData.upcoming ?? [];
          if (mountedRef.current) {
            seasonRef.current = nextSeason;
            upcomingRef.current = nextUpcoming;
            setSeason(nextSeason);
            setUpcoming(nextUpcoming);
          }
        } catch {
          // Keep previous season/upcoming on malformed /api/tournament body
        }
      }

      if (mountedRef.current) {
        setError(null);
      }
      return { match: resolvedMatch, season: nextSeason, upcoming: nextUpcoming };
    } catch {
      if (mountedRef.current) {
        setError("Could not load match feed. Please try again.");
      }
      return {
        match: null,
        season: seasonRef.current,
        upcoming: upcomingRef.current,
      };
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [matchId]);

  const subscribeEvents = useCallback((listener: MatchLiveEventListener) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const notifyListeners = useCallback((event: MatchLiveEvent) => {
    for (const listener of listenersRef.current) {
      try {
        listener(event);
      } catch (err) {
        console.error("MatchLive subscriber error:", err);
      }
    }
  }, []);

  const connectSocket = useCallback(
    (
      connectPrefs: WatchPrefs,
      opts?: { isReconnect?: boolean; preserveOffline?: boolean },
    ) => {
      if (typeof window === "undefined") return;
      clearReconnectTimer();
      closeCurrentSocket();

      const gen = socketGenRef.current;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const params = buildWsQueryParams(matchId, connectPrefs);

      if (opts?.isReconnect) {
        isReconnectRef.current = true;
        if (!opts.preserveOffline) {
          setWsStatus("reconnecting");
        }
      } else {
        setWsStatus("connecting");
      }

      const ws = new WebSocket(
        `${proto}//${window.location.host}/ws?${params.toString()}`,
      );
      wsRef.current = ws;

      ws.onopen = () => {
        if (!mountedRef.current || gen !== socketGenRef.current) return;
        const wasReconnect = isReconnectRef.current;
        reconnectAttemptRef.current = 0;
        isReconnectRef.current = false;
        setWsStatus("open");
        if (wasReconnect) {
          void fetchSnapshot();
        }
      };

      ws.onmessage = (event) => {
        if (!mountedRef.current || gen !== socketGenRef.current) return;
        try {
          const msg = JSON.parse(String(event.data)) as MatchLiveEvent;
          const type = String(msg.type);

          if (type === "connected") {
            if (prefsRef.current.watchedCycle === null) {
              const current = liveMatchRef.current;
              if (current) {
                const anchored = watchSingleMatch(prefsRef.current, {
                  tournamentId: current.tournament?.id ?? null,
                  cycle: current.cycle,
                  fixtureId: current.tournament?.fixtureId ?? null,
                  lastSeq: current.lastSeq,
                });
                commitPrefs(anchored);
              } else {
                void fetchSnapshot().then(({ match }) => {
                  if (
                    !mountedRef.current ||
                    gen !== socketGenRef.current ||
                    !match ||
                    prefsRef.current.watchedCycle !== null
                  ) {
                    return;
                  }
                  const anchored = watchSingleMatch(prefsRef.current, {
                    tournamentId: match.tournament?.id ?? null,
                    cycle: match.cycle,
                    fixtureId: match.tournament?.fixtureId ?? null,
                    lastSeq: match.lastSeq,
                  });
                  commitPrefs(anchored);
                });
              }
            }
          } else if (type === "ball") {
            const ball = msg as unknown as FeedBall;

            // Keep LiveNowBanner pinned to live match even while replaying an ended match
            if (
              ball.scorecard &&
              liveMatchRef.current &&
              ball.cycle === liveMatchRef.current.cycle
            ) {
              const updatedLive: MatchSummary = {
                ...liveMatchRef.current,
                status: "live",
                currentInnings: ball.innings,
                lastSeq: Math.max(liveMatchRef.current.lastSeq, ball.seq),
                scorecard: ball.scorecard,
              };
              liveMatchRef.current = updatedLive;
              setLiveMatch(updatedLive);
            }

            const p = prefsRef.current;
            const matchesWatched =
              p.watchedCycle === null || ball.cycle === p.watchedCycle;
            if (matchesWatched && !replayRef.current.active) {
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
            }
          } else if (type === "commentary") {
            const seq = Number(msg.seq);
            const cycle =
              typeof msg.cycle === "number" ? Number(msg.cycle) : null;
            const commentary = String(msg.commentary);
            const source = String(msg.source) as "llm" | "fallback";
            setBalls((prev) =>
              prev.map((b) =>
                b.seq === seq && (cycle === null || b.cycle === cycle)
                  ? { ...b, commentary, commentarySrc: source }
                  : b,
              ),
            );
          } else if (type === "innings_end") {
            const evtCycle = Number(msg.cycle);
            if (
              liveMatchRef.current &&
              evtCycle === liveMatchRef.current.cycle
            ) {
              const updatedLive: MatchSummary = {
                ...liveMatchRef.current,
                status: "innings_break",
              };
              liveMatchRef.current = updatedLive;
              setLiveMatch(updatedLive);
            }
          } else if (type === "new_innings") {
            const evtCycle = Number(msg.cycle);
            if (
              liveMatchRef.current &&
              evtCycle === liveMatchRef.current.cycle
            ) {
              const updatedLive: MatchSummary = {
                ...liveMatchRef.current,
                status: "live",
                currentInnings: 2,
                scorecard: {
                  ...EMPTY_SCORECARD,
                  target: typeof msg.target === "number" ? msg.target : null,
                },
              };
              liveMatchRef.current = updatedLive;
              setLiveMatch(updatedLive);
            }
          } else if (type === "watch_state") {
            const state = msg as unknown as WatchStateCard;
            setWatchState(state);
            setFrozenBanner(null);
            setFrozenHeader(null);
          } else if (type === "match_end") {
            const evtCycle = Number(msg.cycle);
            const isFinal = Boolean(msg.isFinal);
            const resultSummary = String(msg.resultSummary ?? "Match complete");
            const currentLive = liveMatchRef.current;

            if (currentLive && evtCycle === currentLive.cycle) {
              const updatedLive: MatchSummary = {
                ...currentLive,
                status: "completed",
              };
              liveMatchRef.current = updatedLive;
              setLiveMatch(updatedLive);
            }

            const p = prefsRef.current;
            if (evtCycle === p.watchedCycle && (p.mode === "watch" || isFinal)) {
              setFrozenBanner(
                isFinal
                  ? `Tournament complete · ${resultSummary}`
                  : `Match finished · ${resultSummary}`,
              );
              setFrozenHeader({
                title: currentLive?.title ?? `Match: ${matchId}`,
                statusLabel: isFinal ? "Season Ended" : "Finished",
                isLiveBadge: false,
                scorecard: currentLive?.scorecard ?? EMPTY_SCORECARD,
              });
            }
            void fetchSnapshot();
          } else if (type === "match_reset") {
            const nextCycle = Number(msg.cycle);
            const nextFixtureId = msg.fixtureId ? String(msg.fixtureId) : null;
            // Read tournamentId directly from server; only fall back if field is absent (never synthesize)
            const nextTournamentId =
              typeof msg.tournamentId === "string" && msg.tournamentId.length > 0
                ? msg.tournamentId
                : msg.tournamentId === null
                  ? null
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
              clearViewState();
              if (teamA && teamB) {
                const label =
                  msg.round === "FINAL"
                    ? "Final"
                    : msg.round && msg.slot
                      ? `${String(msg.round)}${String(msg.slot)}`
                      : null;
                const title = label
                  ? `${teamA.shortName} vs ${teamB.shortName} — ${label}`
                  : `${teamA.shortName} vs ${teamB.shortName}`;
                const nextLive: MatchSummary = {
                  id: matchId,
                  title,
                  status: "live",
                  cycle: nextCycle,
                  currentInnings: 1,
                  lastSeq: prefsRef.current.lastSeq,
                  oversPerInnings: liveMatchRef.current?.oversPerInnings,
                  toss: (msg.toss as MatchSummary["toss"]) ?? null,
                  teamA,
                  teamB,
                  scorecard: EMPTY_SCORECARD,
                  tournament: nextTournamentId
                    ? {
                        id: nextTournamentId,
                        seasonNumber:
                          typeof msg.seasonNumber === "number"
                            ? msg.seasonNumber
                            : (liveMatchRef.current?.tournament?.seasonNumber ?? 0),
                        seasonLabel:
                          typeof msg.seasonNumber === "number"
                            ? `Season ${msg.seasonNumber}`
                            : (liveMatchRef.current?.tournament?.seasonLabel ?? ""),
                        round:
                          (msg.round as "QF" | "SF" | "FINAL" | null) ?? null,
                        slot: typeof msg.slot === "number" ? msg.slot : null,
                        fixtureId: nextFixtureId,
                      }
                    : null,
                };
                liveMatchRef.current = nextLive;
                setLiveMatch(nextLive);
              }
            } else if (prefsRef.current.watchedCycle !== null) {
              if (decision.seasonEnded) {
                setFrozenBanner(
                  "Your followed tournament has ended. Tap Watch Live to join the new season.",
                );
              } else if (teamA && teamB) {
                setFrozenBanner(
                  `Live now: ${teamA.shortName} vs ${teamB.shortName} — staying on your current match.`,
                );
              }
              setFrozenHeader((prev) =>
                prev ??
                (liveMatchRef.current
                  ? {
                      title: liveMatchRef.current.title,
                      statusLabel: decision.seasonEnded
                        ? "Season Ended"
                        : "Finished",
                      isLiveBadge: false,
                      scorecard: liveMatchRef.current.scorecard,
                    }
                  : null),
              );
            }
            void fetchSnapshot();
          } else if (type === "replay_truncated") {
            const skippedToSeq = Number(msg.skippedToSeq);
            if (Number.isFinite(skippedToSeq) && skippedToSeq >= 0) {
              const p = prefsRef.current;
              if (skippedToSeq > p.lastSeq) {
                commitPrefs({ ...p, lastSeq: skippedToSeq });
              }
              setReplayTruncatedNotice(
                `Older deliveries were skipped (resumed from #${skippedToSeq}) to keep the feed responsive.`,
              );
            }
          }

          notifyListeners(msg);
        } catch {
          // Ignore malformed WS payloads
        }
      };

      ws.onclose = () => {
        if (!mountedRef.current || gen !== socketGenRef.current) return;
        wsRef.current = null;
        isReconnectRef.current = true;
        const attempt = reconnectAttemptRef.current;
        reconnectAttemptRef.current = attempt + 1;
        setWsStatus(attempt === 0 ? "reconnecting" : "offline");

        const delayMs = computeReconnectDelayMs(attempt);
        reconnectTimerRef.current = setTimeout(() => {
          if (!mountedRef.current || gen !== socketGenRef.current) return;
          connectSocket(prefsRef.current, {
            isReconnect: true,
            preserveOffline: attempt >= 1,
          });
        }, delayMs);
      };
    },
    [
      clearReconnectTimer,
      clearViewState,
      closeCurrentSocket,
      commitPrefs,
      fetchSnapshot,
      matchId,
      notifyListeners,
    ],
  );

  const retryConnection = useCallback(() => {
    const state = wsRef.current?.readyState;
    if (state === WebSocket.CONNECTING || state === WebSocket.OPEN) {
      return;
    }
    clearReconnectTimer();
    reconnectAttemptRef.current = 0;
    connectSocket(prefsRef.current, { isReconnect: true });
  }, [clearReconnectTimer, connectSocket]);

  const dismissReplayTruncated = useCallback(() => {
    setReplayTruncatedNotice(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    mountedRef.current = true;
    const saved = loadWatchPrefs();
    prefsRef.current = saved;
    setPrefs(saved);

    void fetchSnapshot().then(() => {
      if (cancelled || !mountedRef.current) return;
      connectSocket(saved);
    });

    const recoverIfClosed = () => {
      if (cancelled || !mountedRef.current) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return;
      }
      const ws = wsRef.current;
      if (
        !ws ||
        ws.readyState === WebSocket.CLOSED ||
        ws.readyState === WebSocket.CLOSING
      ) {
        clearReconnectTimer();
        reconnectAttemptRef.current = 0;
        connectSocket(prefsRef.current, { isReconnect: true });
      }
    };

    const handleOnline = () => recoverIfClosed();
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        recoverIfClosed();
      }
    };

    window.addEventListener("online", handleOnline);
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      cancelled = true;
      mountedRef.current = false;
      window.removeEventListener("online", handleOnline);
      document.removeEventListener("visibilitychange", handleVisibility);
      clearReconnectTimer();
      stopReplayTimer();
      closeCurrentSocket();
    };
  }, [
    clearReconnectTimer,
    closeCurrentSocket,
    connectSocket,
    fetchSnapshot,
    stopReplayTimer,
  ]);

  // StrictMode-safe 1 ball/s paced replay ticker (reads replayRef; sibling state updates)
  useEffect(() => {
    stopReplayTimer();
    if (!replay.active || !replay.playing) return;

    replayTimerRef.current = setInterval(() => {
      if (!mountedRef.current) return;
      const current = replayRef.current;
      if (!current.active || !current.playing) {
        stopReplayTimer();
        return;
      }
      if (current.index >= current.queue.length) {
        stopReplayTimer();
        setReplayState({ ...current, playing: false });
        return;
      }
      const nextBall = current.queue[current.index];
      const nextIdx = current.index + 1;
      const stillPlaying = nextIdx < current.queue.length;
      setBalls((existing) =>
        existing.some((b) => b.seq === nextBall.seq)
          ? existing
          : [nextBall, ...existing].slice(0, 120),
      );
      setReplayState({
        ...current,
        index: nextIdx,
        playing: stillPlaying,
      });
      if (!stillPlaying) {
        stopReplayTimer();
      }
    }, 1000);

    return () => stopReplayTimer();
  }, [replay.active, replay.playing, setReplayState, stopReplayTimer]);

  const watchLive = useCallback(async () => {
    const snap = await fetchSnapshot();
    const latest = snap.match;
    if (!latest || !mountedRef.current) return;

    clearViewState();

    const next = watchSingleMatch(prefsRef.current, {
      tournamentId: latest.tournament?.id ?? null,
      cycle: latest.cycle,
      fixtureId: latest.tournament?.fixtureId ?? null,
      lastSeq: latest.lastSeq,
    });
    commitPrefs(next);
    connectSocket(next);
  }, [clearViewState, commitPrefs, connectSocket, fetchSnapshot]);

  const followNewSeason = useCallback(async () => {
    const snap = await fetchSnapshot();
    const latest = snap.match;
    const latestSeason = snap.season;
    if (!latest || !mountedRef.current) return;

    if (
      latest.tournament &&
      (!latestSeason || latestSeason.id !== latest.tournament.id)
    ) {
      setError("Could not load the new season bracket yet. Please try again.");
      return;
    }

    clearViewState();

    const base = watchSingleMatch(prefsRef.current, {
      tournamentId: latest.tournament?.id ?? null,
      cycle: latest.cycle,
      fixtureId: latest.tournament?.fixtureId ?? null,
      lastSeq: latest.lastSeq,
    });
    // Use freshly fetched season fixtures (avoids stale closure over previous season state)
    const next =
      latest.tournament && latestSeason
        ? toggleFollowTournament(base, latest.tournament.id, latestSeason.fixtures)
        : base;
    commitPrefs(next);
    connectSocket(next);
  }, [clearViewState, commitPrefs, connectSocket, fetchSnapshot]);

  const toggleFollowSeason = useCallback(() => {
    const activeSeason = seasonRef.current;
    if (!activeSeason) return;
    const next = toggleFollowTournament(
      prefsRef.current,
      activeSeason.id,
      activeSeason.fixtures,
    );
    commitPrefs(next);
  }, [commitPrefs]);

  const toggleFixtureQueue = useCallback(
    (fixtureId: string) => {
      const activeSeason = seasonRef.current;
      if (!activeSeason) return;
      const next = toggleFixtureInQueue(
        prefsRef.current,
        activeSeason.id,
        fixtureId,
      );
      const isNowQueued = next.queuedFixtureIds.includes(fixtureId);
      const live = liveMatchRef.current;
      const fixture = activeSeason.fixtures.find((f) => f.id === fixtureId);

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
        clearViewState();
        commitPrefs(switchedPrefs);
        connectSocket(switchedPrefs);
        return;
      }

      commitPrefs(next);
    },
    [clearViewState, commitPrefs, connectSocket],
  );

  const startReplay = useCallback(
    async (cycle: number, sinceSeq: number) => {
      stopReplayTimer();
      const reqGen = replayReqGenRef.current + 1;
      replayReqGenRef.current = reqGen;

      setReplayState({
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
        if (!mountedRef.current || reqGen !== replayReqGenRef.current) return;
        if (!res.ok) throw new Error("Failed to load match balls");
        const data = (await res.json()) as { balls: Record<string, unknown>[] };
        if (!mountedRef.current || reqGen !== replayReqGenRef.current) return;

        const loaded = (data.balls ?? []).map(normalizeRestBall);
        if (loaded.length === 0) {
          setReplayState({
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

        setReplayTruncatedNotice(null);
        setFrozenBanner(null);
        setFrozenHeader(null);
        setBalls([]);
        setReplayState({
          active: true,
          playing: true,
          cycle,
          queue: loaded,
          index: 0,
          loading: false,
          error: null,
        });
      } catch {
        if (!mountedRef.current || reqGen !== replayReqGenRef.current) return;
        setReplayState({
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
    [matchId, setReplayState, stopReplayTimer],
  );

  const watchFixture = useCallback(
    (fixture: QueueFixture) => {
      if (fixture.status === "live" && fixture.cycle !== null) {
        void watchLive();
      } else if (fixture.status === "completed" && fixture.cycle !== null) {
        void startReplay(fixture.cycle, 0);
      }
    },
    [startReplay, watchLive],
  );

  const toggleReplayPlaying = useCallback(() => {
    const current = replayRef.current;
    if (!current.active || current.loading || current.error) return;
    if (current.index >= current.queue.length) return;
    setReplayState({ ...current, playing: !current.playing });
  }, [setReplayState]);

  const skipReplayToEnd = useCallback(() => {
    stopReplayTimer();
    const current = replayRef.current;
    if (!current.active) return;
    const remaining = current.queue.slice(current.index).reverse();
    setBalls((existing) => {
      const seen = new Set(existing.map((b) => b.seq));
      const add = remaining.filter((b) => !seen.has(b.seq));
      return [...add, ...existing].slice(0, 120);
    });
    setReplayState({ ...current, playing: false, index: current.queue.length });
  }, [setReplayState, stopReplayTimer]);

  const displayScorecard = useMemo<ScorecardSnapshot>(() => {
    if (replay.active && replay.queue.length > 0) {
      return computeReplayScorecard(replay.queue, replay.index);
    }
    if (watchState) {
      return EMPTY_SCORECARD;
    }
    if (frozenHeader && frozenBanner) {
      return frozenHeader.scorecard;
    }
    return liveMatch?.scorecard ?? EMPTY_SCORECARD;
  }, [frozenBanner, frozenHeader, liveMatch, replay, watchState]);

  const headerState = useMemo<LiveHeaderState>(() => {
    if (replay.active) {
      const { statusLabel, isLiveBadge } = deriveHeaderStatus(undefined, true);
      return {
        title: `Replaying Match (Cycle ${replay.cycle})`,
        statusLabel,
        isLiveBadge,
        scorecard: displayScorecard,
      };
    }
    if (watchState) {
      if (watchState.reason === "match_ended_same_tournament") {
        return {
          title: watchState.fixture
            ? `${watchState.fixture.teamA.shortName} vs ${watchState.fixture.teamB.shortName} — Match Ended`
            : "Watched Match Ended",
          statusLabel: "Finished",
          isLiveBadge: false,
          scorecard: EMPTY_SCORECARD,
        };
      }
      if (watchState.reason === "tournament_ended") {
        return {
          title: watchState.tournament
            ? `${watchState.tournament.seasonLabel} Complete`
            : "Tournament Complete",
          statusLabel: "Season Ended",
          isLiveBadge: false,
          scorecard: EMPTY_SCORECARD,
        };
      }
      return {
        title: "Previous match archived",
        statusLabel: "Archived",
        isLiveBadge: false,
        scorecard: EMPTY_SCORECARD,
      };
    }
    if (frozenHeader && frozenBanner) {
      return frozenHeader;
    }
    if (liveMatch) {
      const { statusLabel, isLiveBadge } = deriveHeaderStatus(
        liveMatch.status,
        false,
      );
      return {
        title: liveMatch.title,
        statusLabel,
        isLiveBadge,
        scorecard: liveMatch.scorecard,
      };
    }
    return {
      title: `Match: ${matchId}`,
      statusLabel: wsStatus === "offline" ? "Offline" : "Connecting",
      isLiveBadge: false,
      scorecard: EMPTY_SCORECARD,
    };
  }, [
    displayScorecard,
    frozenBanner,
    frozenHeader,
    liveMatch,
    matchId,
    replay.active,
    replay.cycle,
    watchState,
    wsStatus,
  ]);

  const value = useMemo<MatchLiveContextValue>(
    () => ({
      matchId,
      prefs,
      season,
      upcoming,
      liveMatch,
      loading,
      error,
      wsStatus,
      balls,
      watchState,
      frozenBanner,
      replayTruncatedNotice,
      replay,
      displayScorecard,
      headerState,
      fetchSnapshot,
      retryConnection,
      dismissReplayTruncated,
      watchLive,
      followNewSeason,
      toggleFollowSeason,
      toggleFixtureQueue,
      startReplay,
      watchFixture,
      toggleReplayPlaying,
      skipReplayToEnd,
      subscribeEvents,
    }),
    [
      matchId,
      prefs,
      season,
      upcoming,
      liveMatch,
      loading,
      error,
      wsStatus,
      balls,
      watchState,
      frozenBanner,
      replayTruncatedNotice,
      replay,
      displayScorecard,
      headerState,
      fetchSnapshot,
      retryConnection,
      dismissReplayTruncated,
      watchLive,
      followNewSeason,
      toggleFollowSeason,
      toggleFixtureQueue,
      startReplay,
      watchFixture,
      toggleReplayPlaying,
      skipReplayToEnd,
      subscribeEvents,
    ],
  );

  return (
    <MatchLiveContext.Provider value={value}>
      {children}
    </MatchLiveContext.Provider>
  );
}

export function useMatchLive(): MatchLiveContextValue {
  const ctx = useContext(MatchLiveContext);
  if (!ctx) {
    throw new Error("useMatchLive must be used within a MatchLiveProvider");
  }
  return ctx;
}
