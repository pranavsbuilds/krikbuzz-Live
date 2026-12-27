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
  formatMatchResetBanner,
  formatMatchResultBanner,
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
import type { WsWatchStateMessage } from "@/server/modules/ws/hub";

export type { FeedBall, ScorecardSnapshot, WsConnectionStatus };
export type WatchStateCard = WsWatchStateMessage;

export interface LiveHeaderState {
  title: string;
  statusLabel: string;
  isLiveBadge: boolean;
  scorecard: ScorecardSnapshot;
}

export interface MatchSummary {
  id: string;
  title: string;
  status: string;
  cycle: number;
  currentInnings: 1 | 2;
  lastSeq: number;
  oversPerInnings?: number;
  toss?: { winnerTeamId?: string; winnerTeamName?: string; decision?: string } | null;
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

export type MatchLiveEvent = { type: string; [key: string]: unknown };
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
    batter: batter ?? { id: String(raw.batterId ?? ""), name: String(raw.batterName ?? "Batter") },
    bowler: bowler ?? { id: String(raw.bowlerId ?? ""), name: String(raw.bowlerName ?? "Bowler") },
    commentary: raw.commentary ? String(raw.commentary) : null,
    commentarySrc: (raw.commentarySrc as "llm" | "fallback" | null) ?? null,
  };
}

function buildResetMatch(
  prev: MatchSummary | null,
  msg: MatchLiveEvent,
  matchId: string,
  cycle: number,
  tournamentId: string | null,
  fixtureId: string | null,
  lastSeq: number,
): MatchSummary | null {
  const teamA = msg.teamA as QueueTeamSummary | undefined;
  const teamB = msg.teamB as QueueTeamSummary | undefined;
  if (!teamA || !teamB) return null;
  const round = (msg.round as "QF" | "SF" | "FINAL" | null) ?? null;
  const slot = typeof msg.slot === "number" ? msg.slot : null;
  const seasonNum =
    typeof msg.seasonNumber === "number"
      ? msg.seasonNumber
      : (prev?.tournament?.seasonNumber ?? 0);
  const label = round === "FINAL" ? "Final" : round && slot ? `${round}${slot}` : null;
  return {
    id: matchId,
    title: label ? `${teamA.shortName} vs ${teamB.shortName} — ${label}` : `${teamA.shortName} vs ${teamB.shortName}`,
    status: "live",
    cycle,
    currentInnings: 1,
    lastSeq,
    oversPerInnings: prev?.oversPerInnings,
    toss: (msg.toss as MatchSummary["toss"]) ?? null,
    teamA,
    teamB,
    scorecard: EMPTY_SCORECARD,
    tournament: tournamentId
      ? {
          id: tournamentId,
          seasonNumber: seasonNum,
          seasonLabel:
            typeof msg.seasonNumber === "number"
              ? `Season ${msg.seasonNumber}`
              : (prev?.tournament?.seasonLabel ?? ""),
          round,
          slot,
          fixtureId,
        }
      : null,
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
  toggleFixtureQueue: (fixtureId: string, tournamentId?: string) => void;
  startReplay: (cycle: number, sinceSeq: number) => Promise<void>;
  watchFixture: (fixture: QueueFixture) => void;
  toggleReplayPlaying: () => void;
  skipReplayToEnd: () => void;
  subscribeEvents: (listener: MatchLiveEventListener) => () => void;
}

const MatchLiveContext = createContext<MatchLiveContextValue | null>(null);

export function MatchLiveProvider({ matchId = "demo", children }: { matchId?: string; children: ReactNode }) {
  const [prefs, setPrefs] = useState<WatchPrefs>(() => createDefaultWatchPrefs());
  const prefsRef = useRef(prefs);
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
  const [replayTruncatedNotice, setReplayTruncatedNotice] = useState<string | null>(null);
  const [replay, setReplay] = useState<ReplayPlayerState>(INITIAL_REPLAY);
  const replayRef = useRef<ReplayPlayerState>(INITIAL_REPLAY);
  const frozenResultRef = useRef<string | null>(null);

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

  const setLiveMatchSync = useCallback((next: MatchSummary) => {
    liveMatchRef.current = next;
    setLiveMatch(next);
  }, []);

  const commitPrefs = useCallback((next: WatchPrefs) => {
    prefsRef.current = next;
    setPrefs(next);
    saveWatchPrefs(next);
  }, []);

  const anchorToLive = useCallback((match: MatchSummary) => {
    commitPrefs(
      watchSingleMatch(prefsRef.current, {
        tournamentId: match.tournament?.id ?? null,
        cycle: match.cycle,
        fixtureId: match.tournament?.fixtureId ?? null,
        lastSeq: match.lastSeq,
      }),
    );
  }, [commitPrefs]);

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

  const clearViewState = useCallback(() => {
    replayReqGenRef.current += 1;
    stopReplayTimer();
    frozenResultRef.current = null;
    setReplayState(INITIAL_REPLAY);
    setWatchState(null);
    setFrozenBanner(null);
    setFrozenHeader(null);
    setReplayTruncatedNotice(null);
    setBalls([]);
  }, [setReplayState, stopReplayTimer]);

  const finishReplayBanner = useCallback((cycle: number) => {
    const f = seasonRef.current?.fixtures.find((item) => item.cycle === cycle);
    if (!f?.resultSummary) return;
    const text = formatMatchResultBanner(f.resultSummary, f.round === "FINAL");
    frozenResultRef.current = text;
    setFrozenBanner(text);
  }, []);

  const closeCurrentSocket = useCallback(() => {
    socketGenRef.current += 1;
    const ws = wsRef.current;
    wsRef.current = null;
    if (!ws) return;
    // Detach handlers before closing so intentional swaps never trigger reconnect backoff
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  }, []);

  const fetchSnapshot = useCallback(async (): Promise<SnapshotResult> => {
    try {
      const [mRes, tRes] = await Promise.allSettled([fetch("/api/matches"), fetch("/api/tournament")]);
      if (mRes.status !== "fulfilled" || !mRes.value.ok) {
        throw new Error("Failed to load live match snapshot");
      }

      const mData = (await mRes.value.json()) as { matches: MatchSummary[] };
      const fetched = mData.matches.find((m) => m.id === matchId) ?? mData.matches[0] ?? null;
      let resolvedMatch: MatchSummary | null = null;
      if (fetched) {
        const isStale = isStaleMatchSnapshot(liveMatchRef.current, fetched);
        resolvedMatch = isStale ? liveMatchRef.current : fetched;
        if (!isStale && mountedRef.current) setLiveMatchSync(fetched);
      }

      let nextSeason = seasonRef.current;
      let nextUpcoming = upcomingRef.current;
      if (tRes.status === "fulfilled" && tRes.value.ok) {
        try {
          const tData = (await tRes.value.json()) as { season: QueueSeason | null; upcoming?: UpcomingTournament[] };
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

      if (mountedRef.current) setError(null);
      return { match: resolvedMatch, season: nextSeason, upcoming: nextUpcoming };
    } catch {
      if (mountedRef.current) setError("Could not load match feed. Please try again.");
      return { match: null, season: seasonRef.current, upcoming: upcomingRef.current };
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [matchId, setLiveMatchSync]);

  const subscribeEvents = useCallback((listener: MatchLiveEventListener) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const connectSocket = useCallback(
    (connectPrefs: WatchPrefs, opts?: { isReconnect?: boolean; preserveOffline?: boolean }) => {
      if (typeof window === "undefined") return;
      clearReconnectTimer();
      closeCurrentSocket();

      const gen = socketGenRef.current;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const params = buildWsQueryParams(matchId, connectPrefs);

      if (opts?.isReconnect) {
        isReconnectRef.current = true;
        if (!opts.preserveOffline) setWsStatus("reconnecting");
      } else {
        setWsStatus("connecting");
      }

      const ws = new WebSocket(`${proto}//${window.location.host}/ws?${params.toString()}`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!mountedRef.current || gen !== socketGenRef.current) return;
        const wasReconnect = isReconnectRef.current;
        reconnectAttemptRef.current = 0;
        isReconnectRef.current = false;
        setWsStatus("open");
        if (wasReconnect) void fetchSnapshot();
      };

      ws.onmessage = (event) => {
        if (!mountedRef.current || gen !== socketGenRef.current) return;
        let msg: MatchLiveEvent;
        try {
          msg = JSON.parse(String(event.data)) as MatchLiveEvent;
        } catch {
          return;
        }

        const live = liveMatchRef.current;
        const p = prefsRef.current;
        const type = String(msg.type);

        if (type === "connected" && p.watchedCycle === null) {
          if (live) {
            anchorToLive(live);
          } else {
            void fetchSnapshot().then(({ match }) => {
              if (!mountedRef.current || gen !== socketGenRef.current || !match) return;
              if (prefsRef.current.watchedCycle === null) anchorToLive(match);
            });
          }
        } else if (type === "ball") {
          const ball = msg as unknown as FeedBall;
          if (ball.scorecard && live && ball.cycle === live.cycle) {
            setLiveMatchSync({
              ...live,
              status: "live",
              currentInnings: ball.innings,
              lastSeq: Math.max(live.lastSeq, ball.seq),
              scorecard: ball.scorecard,
            });
          }
          if ((p.watchedCycle === null || ball.cycle === p.watchedCycle) && !replayRef.current.active) {
            const nextPrefs = recordBallProgress(p, { cycle: ball.cycle, seq: ball.seq });
            if (nextPrefs !== p) commitPrefs(nextPrefs);
            setBalls((prev) => (prev.some((b) => b.seq === ball.seq) ? prev : [ball, ...prev].slice(0, 80)));
          }
        } else if (type === "commentary") {
          const seq = Number(msg.seq);
          const cycle = typeof msg.cycle === "number" ? Number(msg.cycle) : null;
          setBalls((prev) =>
            prev.map((b) =>
              b.seq === seq && (cycle === null || b.cycle === cycle)
                ? { ...b, commentary: String(msg.commentary), commentarySrc: String(msg.source) as "llm" | "fallback" }
                : b,
            ),
          );
        } else if (type === "innings_end" && live && Number(msg.cycle) === live.cycle) {
          setLiveMatchSync({ ...live, status: "innings_break" });
        } else if (type === "new_innings" && live && Number(msg.cycle) === live.cycle) {
          setLiveMatchSync({
            ...live,
            status: "live",
            currentInnings: 2,
            scorecard: { ...EMPTY_SCORECARD, target: typeof msg.target === "number" ? msg.target : null },
          });
        } else if (type === "watch_state") {
          frozenResultRef.current = null;
          setWatchState(msg as unknown as WatchStateCard);
          setFrozenBanner(null);
          setFrozenHeader(null);
        } else if (type === "match_end") {
          const evtCycle = Number(msg.cycle);
          const isFinal = Boolean(msg.isFinal);
          const summary = String(msg.resultSummary ?? "Match complete");
          const nextFixtureId =
            (msg.nextMatchPreview as { fixtureId?: string } | undefined)?.fixtureId ?? null;
          const willAutoSwitch = Boolean(
            nextFixtureId && p.queuedFixtureIds.includes(nextFixtureId),
          );
          if (live && evtCycle === live.cycle) setLiveMatchSync({ ...live, status: "completed" });
          if (evtCycle === p.watchedCycle && (!willAutoSwitch || isFinal)) {
            const resultText = formatMatchResultBanner(summary, isFinal);
            frozenResultRef.current = resultText;
            setFrozenBanner(resultText);
            setFrozenHeader({
              title: live?.title ?? `Match: ${matchId}`,
              statusLabel: isFinal ? "Season Ended" : "Finished",
              isLiveBadge: false,
              scorecard: live?.scorecard ?? EMPTY_SCORECARD,
            });
          }
          void fetchSnapshot();
        } else if (type === "match_reset") {
          const nextCycle = Number(msg.cycle);
          const nextFixtureId = msg.fixtureId ? String(msg.fixtureId) : null;
          // Read tournamentId directly from server; only fall back if field is absent
          const nextTournamentId =
            typeof msg.tournamentId === "string" && msg.tournamentId.length > 0
              ? msg.tournamentId
              : msg.tournamentId === null
                ? null
                : (live?.tournament?.id ?? null);
          const decision = advanceOnMatchReset(p, {
            tournamentId: nextTournamentId,
            fixtureId: nextFixtureId,
            cycle: nextCycle,
            lastSeq: p.lastSeq,
          });
          commitPrefs(decision.prefs);

          const nextLive = buildResetMatch(
            live,
            msg,
            matchId,
            nextCycle,
            nextTournamentId,
            nextFixtureId,
            Math.max(live?.lastSeq ?? 0, decision.prefs.lastSeq),
          );
          if (decision.switched) {
            clearViewState();
          } else if (decision.prefs.watchedCycle !== null) {
            const teamA = msg.teamA as QueueTeamSummary | undefined;
            const teamB = msg.teamB as QueueTeamSummary | undefined;
            const banner = formatMatchResetBanner({
              resultBanner: frozenResultRef.current,
              seasonEnded: decision.seasonEnded,
              hasQueued: decision.prefs.queuedFixtureIds.length > 0,
              nextTeams: teamA && teamB ? { teamA: teamA.shortName, teamB: teamB.shortName } : null,
            });
            if (banner) setFrozenBanner(banner);
            if (live) {
              setFrozenHeader((prev) => prev ?? {
                title: live.title,
                statusLabel: decision.seasonEnded ? "Season Ended" : "Finished",
                isLiveBadge: false,
                scorecard: live.scorecard,
              });
            }
          }
          if (nextLive) setLiveMatchSync(nextLive);
          void fetchSnapshot();
        } else if (type === "replay_truncated") {
          const skippedToSeq = Number(msg.skippedToSeq);
          if (Number.isFinite(skippedToSeq) && skippedToSeq >= 0) {
            if (skippedToSeq > p.lastSeq) commitPrefs({ ...p, lastSeq: skippedToSeq });
            setReplayTruncatedNotice(`Older deliveries were skipped (resumed from #${skippedToSeq}) to keep the feed responsive.`);
          }
        }

        for (const listener of listenersRef.current) {
          try {
            listener(msg);
          } catch (err) {
            console.error("MatchLive subscriber error:", err);
          }
        }
      };

      ws.onclose = () => {
        if (!mountedRef.current || gen !== socketGenRef.current) return;
        wsRef.current = null;
        isReconnectRef.current = true;
        const attempt = reconnectAttemptRef.current;
        reconnectAttemptRef.current = attempt + 1;
        setWsStatus(attempt === 0 ? "reconnecting" : "offline");
        reconnectTimerRef.current = setTimeout(() => {
          if (!mountedRef.current || gen !== socketGenRef.current) return;
          connectSocket(prefsRef.current, { isReconnect: true, preserveOffline: attempt >= 1 });
        }, computeReconnectDelayMs(attempt));
      };
    },
    [anchorToLive, clearReconnectTimer, clearViewState, closeCurrentSocket, commitPrefs, fetchSnapshot, matchId, setLiveMatchSync],
  );

  const retryConnection = useCallback(() => {
    const state = wsRef.current?.readyState;
    if (state === WebSocket.CONNECTING || state === WebSocket.OPEN) return;
    clearReconnectTimer();
    reconnectAttemptRef.current = 0;
    connectSocket(prefsRef.current, { isReconnect: true });
  }, [clearReconnectTimer, connectSocket]);

  const dismissReplayTruncated = useCallback(() => setReplayTruncatedNotice(null), []);

  useEffect(() => {
    let cancelled = false;
    mountedRef.current = true;
    const saved = loadWatchPrefs();
    prefsRef.current = saved;
    setPrefs(saved);

    void fetchSnapshot().then(() => {
      if (!cancelled && mountedRef.current) connectSocket(saved);
    });

    const recoverIfClosed = () => {
      if (cancelled || !mountedRef.current) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        clearReconnectTimer();
        reconnectAttemptRef.current = 0;
        connectSocket(prefsRef.current, { isReconnect: true });
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") recoverIfClosed();
    };
    window.addEventListener("online", recoverIfClosed);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      mountedRef.current = false;
      window.removeEventListener("online", recoverIfClosed);
      document.removeEventListener("visibilitychange", onVisibility);
      clearReconnectTimer();
      stopReplayTimer();
      closeCurrentSocket();
    };
  }, [clearReconnectTimer, closeCurrentSocket, connectSocket, fetchSnapshot, stopReplayTimer]);

  // HTTP fallback poll (3s) ONLY while WebSocket is offline (e.g., HTTP-only Preview proxies)
  useEffect(() => {
    if (wsStatus !== "offline") return;
    let cancelled = false;
    let inFlight = false;

    const pollHttp = async () => {
      if (cancelled || !mountedRef.current || inFlight) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      inFlight = true;
      try {
        const prevLive = liveMatchRef.current;
        const snap = await fetchSnapshot();
        const match = snap.match;
        if (cancelled || !mountedRef.current || !match) return;

        const p = prefsRef.current;
        if (p.watchedCycle === null) {
          anchorToLive(match);
          return;
        }

        if (match.cycle !== p.watchedCycle) {
          const decision = advanceOnMatchReset(p, {
            tournamentId: match.tournament?.id ?? null,
            fixtureId: match.tournament?.fixtureId ?? null,
            cycle: match.cycle,
            lastSeq: match.lastSeq,
          });
          commitPrefs(decision.prefs);
          if (decision.switched) {
            clearViewState();
          } else {
            if (!frozenResultRef.current) {
              const ended = snap.season?.fixtures.find(
                (f) => f.cycle === p.watchedCycle || (p.watchedFixtureId !== null && f.id === p.watchedFixtureId),
              );
              if (ended?.resultSummary) {
                frozenResultRef.current = formatMatchResultBanner(ended.resultSummary, ended.round === "FINAL");
              }
            }
            const banner = formatMatchResetBanner({
              resultBanner: frozenResultRef.current,
              seasonEnded: decision.seasonEnded,
              hasQueued: decision.prefs.queuedFixtureIds.length > 0,
              nextTeams: { teamA: match.teamA.shortName, teamB: match.teamB.shortName },
            });
            if (banner) setFrozenBanner(banner);
            if (prevLive && prevLive.cycle === p.watchedCycle) {
              setFrozenHeader((prev) => prev ?? {
                title: prevLive.title,
                statusLabel: decision.seasonEnded ? "Season Ended" : "Finished",
                isLiveBadge: false,
                scorecard: prevLive.scorecard,
              });
            }
          }
          for (const listener of listenersRef.current) {
            try {
              listener({
                type: "match_reset",
                cycle: match.cycle,
                tournamentId: match.tournament?.id ?? null,
                seasonNumber: match.tournament?.seasonNumber ?? null,
              });
            } catch {
              // Ignore subscriber errors during fallback sync
            }
          }
          return;
        }

        if (!replayRef.current.active && match.lastSeq > p.lastSeq) {
          const res = await fetch(
            `/api/matches/${encodeURIComponent(matchId)}/balls?cycle=${p.watchedCycle}&since=${p.lastSeq}`,
          );
          if (cancelled || !mountedRef.current || !res.ok) return;
          const data = (await res.json()) as { balls?: Record<string, unknown>[] };
          const incoming = (data.balls ?? []).map(normalizeRestBall);
          if (incoming.length > 0) {
            let nextPrefs = prefsRef.current;
            for (const b of incoming) {
              nextPrefs = recordBallProgress(nextPrefs, { cycle: b.cycle, seq: b.seq });
            }
            if (nextPrefs !== prefsRef.current) commitPrefs(nextPrefs);
            setBalls((prev) => {
              const seen = new Set(prev.map((b) => b.seq));
              const fresh = incoming.filter((b) => !seen.has(b.seq)).reverse();
              return [...fresh, ...prev].slice(0, 80);
            });
            for (const b of incoming) {
              for (const listener of listenersRef.current) {
                try {
                  listener({ type: "ball", ...b });
                } catch {
                  // Ignore subscriber errors during fallback sync
                }
              }
            }
          }
        }
      } finally {
        inFlight = false;
      }
    };

    void pollHttp();
    const timer = setInterval(() => void pollHttp(), 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [anchorToLive, clearViewState, commitPrefs, fetchSnapshot, matchId, wsStatus]);

  // StrictMode-safe 1 ball/s paced replay ticker (reads replayRef; sibling state updates)
  useEffect(() => {
    stopReplayTimer();
    if (!replay.active || !replay.playing) return;
    replayTimerRef.current = setInterval(() => {
      if (!mountedRef.current) return;
      const current = replayRef.current;
      if (!current.active || !current.playing || current.index >= current.queue.length) {
        stopReplayTimer();
        if (current.active && current.playing) setReplayState({ ...current, playing: false });
        return;
      }
      const nextBall = current.queue[current.index];
      const nextIdx = current.index + 1;
      const stillPlaying = nextIdx < current.queue.length;
      setBalls((existing) => (existing.some((b) => b.seq === nextBall.seq) ? existing : [nextBall, ...existing].slice(0, 120)));
      setReplayState({ ...current, index: nextIdx, playing: stillPlaying });
      if (!stillPlaying) {
        stopReplayTimer();
        finishReplayBanner(current.cycle);
      }
    }, 1000);
    return () => stopReplayTimer();
  }, [finishReplayBanner, replay.active, replay.playing, setReplayState, stopReplayTimer]);

  const switchToLive = useCallback(
    async (followSeason: boolean) => {
      const snap = await fetchSnapshot();
      const latest = snap.match;
      if (!latest || !mountedRef.current) return;
      if (followSeason && latest.tournament && (!snap.season || snap.season.id !== latest.tournament.id)) {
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
      const next =
        followSeason && latest.tournament && snap.season
          ? toggleFollowTournament(base, latest.tournament.id, snap.season.fixtures)
          : base;
      commitPrefs(next);
      connectSocket(next);
    },
    [clearViewState, commitPrefs, connectSocket, fetchSnapshot],
  );

  const watchLive = useCallback(() => switchToLive(false), [switchToLive]);
  const followNewSeason = useCallback(() => switchToLive(true), [switchToLive]);

  const toggleFollowSeason = useCallback(() => {
    const active = seasonRef.current;
    if (active) commitPrefs(toggleFollowTournament(prefsRef.current, active.id, active.fixtures));
  }, [commitPrefs]);

  const toggleFixtureQueue = useCallback(
    (fixtureId: string, tournamentId?: string) => {
      const active = seasonRef.current;
      const targetTournamentId = tournamentId ?? active?.id;
      if (!targetTournamentId) return;
      const next = toggleFixtureInQueue(prefsRef.current, targetTournamentId, fixtureId);
      const live = liveMatchRef.current;
      const isCurrentSeason = active && targetTournamentId === active.id;
      const fixture = isCurrentSeason ? active.fixtures.find((f) => f.id === fixtureId) : undefined;
      if (
        isCurrentSeason &&
        next.queuedFixtureIds.includes(fixtureId) &&
        fixture?.status === "live" &&
        live &&
        live.tournament?.fixtureId === fixtureId &&
        next.watchedCycle !== live.cycle
      ) {
        const switched: WatchPrefs = { ...next, watchedCycle: live.cycle, watchedFixtureId: fixtureId, lastSeq: live.lastSeq };
        clearViewState();
        commitPrefs(switched);
        connectSocket(switched);
        return;
      }
      commitPrefs(next);
    },
    [clearViewState, commitPrefs, connectSocket],
  );

  const startReplay = useCallback(
    async (cycle: number, sinceSeq: number) => {
      stopReplayTimer();
      const reqGen = ++replayReqGenRef.current;
      setReplayState({ ...INITIAL_REPLAY, active: true, cycle, loading: true });
      try {
        const res = await fetch(`/api/matches/${encodeURIComponent(matchId)}/balls?cycle=${cycle}&since=${sinceSeq}`);
        if (!mountedRef.current || reqGen !== replayReqGenRef.current) return;
        if (!res.ok) throw new Error("Failed to load match balls");
        const data = (await res.json()) as { balls: Record<string, unknown>[] };
        if (!mountedRef.current || reqGen !== replayReqGenRef.current) return;

        const loaded = (data.balls ?? []).map(normalizeRestBall);
        if (loaded.length === 0) {
          setReplayState({ ...INITIAL_REPLAY, active: true, cycle, error: "No remaining deliveries found for this match." });
          return;
        }
        setReplayTruncatedNotice(null);
        frozenResultRef.current = null;
        setFrozenBanner(null);
        setFrozenHeader(null);
        setBalls([]);
        setReplayState({ ...INITIAL_REPLAY, active: true, playing: true, cycle, queue: loaded });
      } catch {
        if (!mountedRef.current || reqGen !== replayReqGenRef.current) return;
        setReplayState({ ...INITIAL_REPLAY, active: true, cycle, error: "Could not fetch remaining balls for replay." });
      }
    },
    [matchId, setReplayState, stopReplayTimer],
  );

  const watchFixture = useCallback(
    (fixture: QueueFixture) => {
      if (fixture.status === "live" && fixture.cycle !== null) {
        const alreadyLive =
          prefsRef.current.watchedCycle === fixture.cycle &&
          !replayRef.current.active &&
          !watchState &&
          !frozenBanner;
        if (alreadyLive) return;
        void watchLive();
      } else if (fixture.status === "completed" && fixture.cycle !== null) {
        void startReplay(fixture.cycle, 0);
      }
    },
    [frozenBanner, startReplay, watchLive, watchState],
  );

  const toggleReplayPlaying = useCallback(() => {
    const current = replayRef.current;
    if (!current.active || current.loading || current.error || current.index >= current.queue.length) return;
    setReplayState({ ...current, playing: !current.playing });
  }, [setReplayState]);

  const skipReplayToEnd = useCallback(() => {
    stopReplayTimer();
    const current = replayRef.current;
    if (!current.active) return;
    const remaining = current.queue.slice(current.index).reverse();
    setBalls((existing) => {
      const seen = new Set(existing.map((b) => b.seq));
      return [...remaining.filter((b) => !seen.has(b.seq)), ...existing].slice(0, 120);
    });
    setReplayState({ ...current, playing: false, index: current.queue.length });
    finishReplayBanner(current.cycle);
  }, [finishReplayBanner, setReplayState, stopReplayTimer]);

  const { displayScorecard, headerState } = useMemo<{ displayScorecard: ScorecardSnapshot; headerState: LiveHeaderState }>(() => {
    if (replay.active) {
      const sc = replay.queue.length > 0 ? computeReplayScorecard(replay.queue, replay.index) : EMPTY_SCORECARD;
      return { displayScorecard: sc, headerState: { title: `Replaying Match (Cycle ${replay.cycle})`, ...deriveHeaderStatus(undefined, true), scorecard: sc } };
    }
    if (watchState) {
      const title =
        watchState.reason === "match_ended_same_tournament"
          ? watchState.fixture ? `${watchState.fixture.teamA.shortName} vs ${watchState.fixture.teamB.shortName} — Match Ended` : "Watched Match Ended"
          : watchState.reason === "tournament_ended"
            ? watchState.tournament ? `${watchState.tournament.seasonLabel} Complete` : "Tournament Complete"
            : "Previous match archived";
      const statusLabel = watchState.reason === "match_ended_same_tournament" ? "Finished" : watchState.reason === "tournament_ended" ? "Season Ended" : "Archived";
      return { displayScorecard: EMPTY_SCORECARD, headerState: { title, statusLabel, isLiveBadge: false, scorecard: EMPTY_SCORECARD } };
    }
    if (frozenHeader && frozenBanner) {
      return { displayScorecard: frozenHeader.scorecard, headerState: frozenHeader };
    }
    if (liveMatch) {
      return { displayScorecard: liveMatch.scorecard, headerState: { title: liveMatch.title, ...deriveHeaderStatus(liveMatch.status, false), scorecard: liveMatch.scorecard } };
    }
    return { displayScorecard: EMPTY_SCORECARD, headerState: { title: `Match: ${matchId}`, statusLabel: wsStatus === "offline" ? "Offline" : "Connecting", isLiveBadge: false, scorecard: EMPTY_SCORECARD } };
  }, [frozenBanner, frozenHeader, liveMatch, matchId, replay, watchState, wsStatus]);

  const value = useMemo<MatchLiveContextValue>(
    () => ({
      matchId, prefs, season, upcoming, liveMatch, loading, error, wsStatus, balls, watchState, frozenBanner, replayTruncatedNotice, replay,
      displayScorecard, headerState, fetchSnapshot, retryConnection, dismissReplayTruncated, watchLive, followNewSeason, toggleFollowSeason,
      toggleFixtureQueue, startReplay, watchFixture, toggleReplayPlaying, skipReplayToEnd, subscribeEvents,
    }),
    [
      matchId, prefs, season, upcoming, liveMatch, loading, error, wsStatus, balls, watchState, frozenBanner, replayTruncatedNotice, replay,
      displayScorecard, headerState, fetchSnapshot, retryConnection, dismissReplayTruncated, watchLive, followNewSeason, toggleFollowSeason,
      toggleFixtureQueue, startReplay, watchFixture, toggleReplayPlaying, skipReplayToEnd, subscribeEvents,
    ],
  );

  return <MatchLiveContext.Provider value={value}>{children}</MatchLiveContext.Provider>;
}

export function useMatchLive(): MatchLiveContextValue {
  const ctx = useContext(MatchLiveContext);
  if (!ctx) throw new Error("useMatchLive must be used within a MatchLiveProvider");
  return ctx;
}
