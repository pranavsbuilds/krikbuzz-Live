"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useMatchLive } from "@/components/MatchLiveProvider";

type PredictionBucket = "0-5" | "6-10" | "11+";
type PredictionStatus = "pending" | "scored" | "void";
type LeaderboardScope = "season" | "match";

interface PredictionItem {
  id: string;
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  over: number;
  overNum: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  points: number | null;
}

interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  exactHits: number;
  predictionsCount: number;
  scoredCount: number;
}

interface LeaderboardViewState {
  top10: LeaderboardEntry[];
  currentUserEntry: LeaderboardEntry | null;
  totalPlayers: number;
}

const EMPTY_LEADERBOARD: LeaderboardViewState = {
  top10: [],
  currentUserEntry: null,
  totalPlayers: 0,
};

const BUCKETS: PredictionBucket[] = ["0-5", "6-10", "11+"];

function overKey(innings: 1 | 2, over: number): string {
  return `${innings}:${over}`;
}

function parseJwtSub(token: string | null): string | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const json = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: unknown };
    return typeof json.sub === "string" ? json.sub : null;
  } catch {
    return null;
  }
}

function buildLeaderboardView(entries: LeaderboardEntry[], userId: string | null): LeaderboardViewState {
  return {
    top10: entries.slice(0, 10),
    currentUserEntry: userId ? (entries.find((e) => e.userId === userId) ?? null) : null,
    totalPlayers: entries.length,
  };
}

function toPredictionMaps(list: PredictionItem[]) {
  const map: Record<string, PredictionItem> = {};
  const keys: Record<string, boolean> = {};
  for (const p of list) {
    const k = overKey(p.innings, p.over);
    map[k] = p;
    keys[k] = true;
  }
  return { map, keys };
}

interface PredictionsPanelProps {
  matchId?: string;
  oversPerInnings?: number;
  authToken?: string | null;
}

export function PredictionsPanel({
  matchId = "demo",
  oversPerInnings: oversProp,
  authToken,
}: PredictionsPanelProps) {
  const { liveMatch, wsStatus, subscribeEvents } = useMatchLive();
  const oversPerInnings = liveMatch?.oversPerInnings ?? oversProp ?? 5;

  const [token, setToken] = useState<string | null>(() => {
    if (authToken !== undefined) return authToken;
    return typeof window !== "undefined" ? window.localStorage.getItem("krikbuzz_token") : null;
  });

  useEffect(() => {
    if (authToken !== undefined) {
      setToken(authToken);
      if (!authToken) {
        setPredictions({});
        setPersistedKeys({});
      }
      return;
    }
    if (typeof window === "undefined") return;

    const syncToken = () => {
      const next = window.localStorage.getItem("krikbuzz_token");
      setToken(next);
      if (!next) {
        setPredictions({});
        setPersistedKeys({});
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === "krikbuzz_token") syncToken();
    };
    window.addEventListener("krikbuzz-auth-change", syncToken);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("krikbuzz-auth-change", syncToken);
      window.removeEventListener("storage", onStorage);
    };
  }, [authToken]);

  const [innings, setInnings] = useState<1 | 2>(1);
  const [startedOvers, setStartedOvers] = useState<Record<string, boolean>>({});
  const [predictions, setPredictions] = useState<Record<string, PredictionItem>>({});
  const [persistedKeys, setPersistedKeys] = useState<Record<string, boolean>>({});
  const [scope, setScope] = useState<LeaderboardScope>("season");
  const [seasonState, setSeasonState] = useState<LeaderboardViewState>(EMPTY_LEADERBOARD);
  const [matchState, setMatchState] = useState<LeaderboardViewState>(EMPTY_LEADERBOARD);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const currentUserId = parseJwtSub(token);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const queueRef = useRef<Map<string, Promise<void>>>(new Map());
  const persistedRef = useRef<Record<string, boolean>>({});
  persistedRef.current = persistedKeys;
  const activeCycleRef = useRef<number | null>(liveMatch?.cycle ?? null);
  const seasonKeyRef = useRef<string | null>(null);
  const hasTournamentRef = useRef<boolean>(true);
  const prevWsStatusRef = useRef(wsStatus);

  // Keep innings, activeCycle, and season key synced with shared MatchLiveProvider snapshot
  useEffect(() => {
    if (!liveMatch) return;
    activeCycleRef.current = liveMatch.cycle;
    setInnings(liveMatch.status === "innings_break" ? 2 : liveMatch.currentInnings);
    if (liveMatch.tournament?.id) {
      seasonKeyRef.current = liveMatch.tournament.id;
    } else if (typeof liveMatch.tournament?.seasonNumber === "number") {
      seasonKeyRef.current = String(liveMatch.tournament.seasonNumber);
    }
  }, [liveMatch]);

  const fetchUserPredictions = useCallback(async () => {
    if (!token) return;
    const requestedToken = token;
    const res = await fetch(`/api/matches/${matchId}/predictions`, {
      headers: { Authorization: `Bearer ${requestedToken}` },
    });
    if (!res.ok || tokenRef.current !== requestedToken) return;
    const data = await res.json();
    if (tokenRef.current !== requestedToken) return;
    const { map, keys } = toPredictionMaps((data.predictions ?? []) as PredictionItem[]);
    setPredictions(map);
    setPersistedKeys(keys);
  }, [matchId, token]);

  const refreshData = useCallback(async () => {
    const requestedToken = token;
    try {
      const authHeaders: HeadersInit | undefined = requestedToken ? { Authorization: `Bearer ${requestedToken}` } : undefined;
      const [seasonLbRes, matchLbRes] = await Promise.all([
        fetch(`/api/matches/${matchId}/leaderboard?scope=season`, { headers: authHeaders }),
        fetch(`/api/matches/${matchId}/leaderboard?scope=match`, { headers: authHeaders }),
      ]);
      if (tokenRef.current !== requestedToken) return;

      if (seasonLbRes.ok) {
        const lbData = await seasonLbRes.json();
        if (tokenRef.current !== requestedToken) return;
        hasTournamentRef.current = lbData.scope === "season";
        const top10 = (lbData.leaderboard ?? []) as LeaderboardEntry[];
        setSeasonState({
          top10,
          currentUserEntry: lbData.currentUserEntry ?? null,
          totalPlayers: lbData.totalPlayers ?? top10.length,
        });
      }
      if (matchLbRes.ok) {
        const lbData = await matchLbRes.json();
        if (tokenRef.current !== requestedToken) return;
        const top10 = (lbData.leaderboard ?? []) as LeaderboardEntry[];
        setMatchState({
          top10,
          currentUserEntry: lbData.currentUserEntry ?? null,
          totalPlayers: lbData.totalPlayers ?? top10.length,
        });
      }
      await fetchUserPredictions();
    } catch {
      if (tokenRef.current === requestedToken) {
        setNotice("Could not load prediction data. Retrying on next live event.");
      }
    } finally {
      setLoading(false);
    }
  }, [fetchUserPredictions, matchId, token]);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  // Refetch predictions & leaderboards when shared WS reconnects after a drop
  useEffect(() => {
    const prev = prevWsStatusRef.current;
    prevWsStatusRef.current = wsStatus;
    if (wsStatus === "open" && (prev === "reconnecting" || prev === "offline")) {
      void refreshData();
    }
  }, [refreshData, wsStatus]);

  useEffect(() => {
    return subscribeEvents((msg) => {
      if (msg.type === "ball") {
        const ballCycle = Number(msg.cycle);
        if (activeCycleRef.current !== null && ballCycle !== activeCycleRef.current) return;
        const key = overKey(Number(msg.innings) as 1 | 2, Number(msg.overNum) + 1);
        setStartedOvers((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
      } else if (msg.type === "innings_end" || msg.type === "new_innings") {
        setInnings(2);
      } else if (msg.type === "match_reset") {
        const nextCycle = Number(msg.cycle);
        if (Number.isFinite(nextCycle)) activeCycleRef.current = nextCycle;
        setInnings(1);
        setStartedOvers({});
        setPredictions({});
        setPersistedKeys({});
        setMatchState(EMPTY_LEADERBOARD);
        const nextSeasonKey =
          typeof msg.tournamentId === "string" && msg.tournamentId.length > 0
            ? msg.tournamentId
            : typeof msg.seasonNumber === "number"
              ? String(msg.seasonNumber)
              : null;
        if (nextSeasonKey !== null) {
          if (seasonKeyRef.current === null) {
            void refreshData();
          } else if (nextSeasonKey !== seasonKeyRef.current) {
            setSeasonState(EMPTY_LEADERBOARD);
          }
          seasonKeyRef.current = nextSeasonKey;
        }
      } else if (msg.type === "leaderboard_update") {
        const list = (msg.leaderboard ?? []) as LeaderboardEntry[];
        if (msg.scope !== "match") {
          hasTournamentRef.current = true;
          setSeasonState(buildLeaderboardView(list, currentUserId));
        } else if (!hasTournamentRef.current) {
          setSeasonState(buildLeaderboardView(list, currentUserId));
        }
        if (Array.isArray(msg.matchLeaderboard)) {
          setMatchState(buildLeaderboardView(msg.matchLeaderboard as LeaderboardEntry[], currentUserId));
        } else if (msg.scope === "match") {
          setMatchState(buildLeaderboardView(list, currentUserId));
        }
        void fetchUserPredictions().catch(() => undefined);
      }
    });
  }, [currentUserId, fetchUserPredictions, refreshData, subscribeEvents]);

  const handleTapBucket = (over: number, bucket: PredictionBucket) => {
    if (!token) {
      setNotice("Sign in to place predictions.");
      return;
    }
    const key = overKey(innings, over);
    const previousPred = predictions[key];
    if (startedOvers[key] || previousPred?.status === "scored" || previousPred?.status === "void") return;

    setNotice(null);
    setPredictions((prev) => ({
      ...prev,
      [key]: prev[key]
        ? { ...prev[key], bucket }
        : {
            id: `temp-${key}`,
            matchId,
            cycle: activeCycleRef.current ?? 0,
            innings,
            over,
            overNum: over - 1,
            bucket,
            status: "pending",
            actualRuns: null,
            actualBucket: null,
            points: null,
          },
    }));

    const requestedToken = token;
    const requestedCycle = activeCycleRef.current;
    const requestedInnings = innings;
    const isStale = () =>
      tokenRef.current !== requestedToken ||
      (requestedCycle !== null && activeCycleRef.current !== requestedCycle);

    const prevChain = queueRef.current.get(key) ?? Promise.resolve();
    const nextChain = prevChain
      .then(async () => {
        if (isStale()) return;
        const method = persistedRef.current[key] ? "PUT" : "POST";
        const res = await fetch(`/api/matches/${matchId}/predictions`, {
          method,
          headers: { Authorization: `Bearer ${requestedToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ innings: requestedInnings, over, bucket }),
        });
        if (isStale()) return;
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({ error: "Request failed" }));
          if (isStale()) return;
          setNotice(errBody.error ?? `Over ${over} is locked.`);
          if (res.status === 409) setStartedOvers((prev) => ({ ...prev, [key]: true }));
          setPredictions((prev) => {
            if (previousPred) return { ...prev, [key]: previousPred };
            const copy = { ...prev };
            delete copy[key];
            return copy;
          });
          return;
        }
        const data = await res.json();
        if (isStale()) return;
        persistedRef.current = { ...persistedRef.current, [key]: true };
        setPersistedKeys((prev) => ({ ...prev, [key]: true }));
        setPredictions((prev) => ({ ...prev, [key]: data.prediction }));
      })
      .catch(() => {
        if (!isStale()) setNotice("Network error while saving prediction.");
      });

    queueRef.current.set(key, nextChain);
  };

  if (loading) {
    return <p className="muted">Loading predictions…</p>;
  }

  const phaseNote =
    liveMatch?.status === "innings_break"
      ? "Innings break — Over 1 open now"
      : liveMatch?.status === "completed"
        ? "Match finished — waiting for next match"
        : liveMatch?.status === "live" && liveMatch.scorecard.legalBalls === 0
          ? "Next over starting shortly"
          : "Tap to save · auto-locks on ball 1";

  const activeView = scope === "season" ? seasonState : matchState;
  const showPinnedCurrentUser = activeView.currentUserEntry !== null && activeView.currentUserEntry.rank > 10;

  const renderRow = (entry: LeaderboardEntry) => {
    const isYou = Boolean(currentUserId && entry.userId === currentUserId);
    return (
      <div
        key={`${scope}-${entry.userId}`}
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "0.45rem 0.7rem",
          background: isYou ? "rgba(34, 197, 94, 0.14)" : "var(--surface-elevated)",
          border: isYou ? "1px solid var(--accent)" : "1px solid transparent",
          borderRadius: "0.45rem",
          fontSize: "0.85rem",
        }}
      >
        <span>
          <strong>#{entry.rank}</strong> {entry.name}
          {isYou && (
            <span
              className="status-pill"
              style={{ marginLeft: "0.4rem", color: "#86efac", borderColor: "rgba(34, 197, 94, 0.5)" }}
            >
              You
            </span>
          )}
        </span>
        <span style={{ fontVariantNumeric: "tabular-nums" }}>
          <strong>{entry.points}</strong> pts · {entry.exactHits} exact
        </span>
      </div>
    );
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
        <h2 style={{ fontSize: "1rem" }}>Innings {innings} Predictions</h2>
        <span className="muted" style={{ fontSize: "0.78rem" }}>{phaseNote}</span>
      </div>

      {!token && (
        <p className="muted" role="status">
          <Link href="/login" style={{ color: "#86efac", textDecoration: "underline" }}>
            Sign in
          </Link>{" "}
          to lock your picks. Live leaderboard is visible below.
        </p>
      )}
      {notice && (
        <p role="alert" style={{ color: "#fca5a5", fontSize: "0.82rem" }}>
          {notice}
        </p>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}>
        {Array.from({ length: oversPerInnings }, (_, i) => i + 1).map((over) => {
          const key = overKey(innings, over);
          const pred = predictions[key];
          const locked = Boolean(startedOvers[key]) || pred?.status === "scored" || pred?.status === "void";

          let badge = "Open";
          let badgeColor = "#86efac";
          if (pred?.status === "scored") {
            badge = `${pred.points && pred.points > 0 ? `+${pred.points}` : "0"} pts`;
            badgeColor = pred.points === 10 ? "#22c55e" : pred.points === 3 ? "#facc15" : "#94a3b8";
          } else if (pred?.status === "void") {
            badge = "Void";
            badgeColor = "#94a3b8";
          } else if (locked) {
            badge = "Locked";
            badgeColor = "#fca5a5";
          }

          return (
            <div
              key={key}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "0.5rem",
                padding: "0.6rem 0.75rem",
                background: "var(--surface-elevated)",
                border: "1px solid var(--border)",
                borderRadius: "0.6rem",
              }}
            >
              <div>
                <div style={{ fontWeight: 600, fontSize: "0.9rem" }}>Over {over}</div>
                <div style={{ fontSize: "0.75rem", color: badgeColor }}>{badge}</div>
              </div>
              <div style={{ display: "flex", gap: "0.35rem" }} role="group" aria-label={`Over ${over} runs bucket`}>
                {BUCKETS.map((b) => {
                  const selected = pred?.bucket === b;
                  return (
                    <button
                      key={b}
                      type="button"
                      disabled={locked || !token}
                      aria-pressed={selected}
                      onClick={() => handleTapBucket(over, b)}
                      style={{
                        padding: "0.35rem 0.65rem",
                        borderRadius: "999px",
                        border: selected ? "1px solid var(--accent)" : "1px solid var(--border)",
                        background: selected ? "rgba(34, 197, 94, 0.2)" : "var(--surface)",
                        color: selected ? "#86efac" : "var(--text)",
                        fontSize: "0.78rem",
                        fontWeight: 600,
                        cursor: locked || !token ? "not-allowed" : "pointer",
                        opacity: locked && !selected ? 0.55 : 1,
                      }}
                    >
                      {b}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", marginBottom: "0.5rem", flexWrap: "wrap" }}>
          <h3 style={{ fontSize: "0.95rem" }}>
            Live Leaderboard
            {activeView.totalPlayers > 0 && (
              <span className="muted" style={{ fontSize: "0.75rem", marginLeft: "0.4rem" }}>
                Top 10 of {activeView.totalPlayers}
              </span>
            )}
          </h3>
          <div style={{ display: "flex", gap: "0.35rem" }} role="group" aria-label="Leaderboard scope">
            <button
              type="button"
              className={`mini-btn ${scope === "season" ? "mini-btn-active" : ""}`}
              aria-pressed={scope === "season"}
              onClick={() => setScope("season")}
            >
              Season
            </button>
            <button
              type="button"
              className={`mini-btn ${scope === "match" ? "mini-btn-active" : ""}`}
              aria-pressed={scope === "match"}
              onClick={() => setScope("match")}
            >
              This Match
            </button>
          </div>
        </div>

        {activeView.top10.length === 0 ? (
          <p className="muted" style={{ fontSize: "0.82rem" }}>
            {scope === "season"
              ? "No predictions yet in this season."
              : "No predictions yet in this match cycle."}
          </p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
            {activeView.top10.map(renderRow)}
            {showPinnedCurrentUser && activeView.currentUserEntry && (
              <>
                <div className="muted" aria-hidden="true" style={{ textAlign: "center", fontSize: "0.75rem", lineHeight: 1 }}>
                  ···
                </div>
                {renderRow(activeView.currentUserEntry)}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
