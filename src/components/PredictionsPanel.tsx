"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useMatchLive } from "@/components/MatchLiveProvider";
import { TeamLogo } from "@/components/TeamLogo";
import styles from "./PredictionsPanel.module.css";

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

function getRankBadgeClass(rank: number): string {
  if (rank === 1) return `${styles.rankBadge} ${styles.rankGold}`;
  if (rank === 2) return `${styles.rankBadge} ${styles.rankSilver}`;
  if (rank === 3) return `${styles.rankBadge} ${styles.rankBronze}`;
  return styles.rankBadge;
}

function getPickStatusMeta(pred: PredictionItem): { label: string; className: string } {
  if (pred.status === "void") {
    return { label: "Void", className: `${styles.statusPill} ${styles.statusVoid}` };
  }
  if (pred.status === "scored") {
    if (pred.points === 10) {
      return { label: "Exact", className: `${styles.statusPill} ${styles.statusCorrect}` };
    }
    if (pred.points === 3) {
      return { label: "Close", className: `${styles.statusPill} ${styles.statusClose}` };
    }
    return { label: "Miss", className: `${styles.statusPill} ${styles.statusIncorrect}` };
  }
  return { label: "Pending", className: `${styles.statusPill} ${styles.statusOpen}` };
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
    return (
      <div className={styles.loadingWrap} aria-busy="true">
        <p className={styles.loadingText}>Loading predictions…</p>
        <div className={styles.skeletonBar} aria-hidden="true" />
        <div className={styles.skeletonBar} aria-hidden="true" />
        <div className={styles.skeletonBar} aria-hidden="true" />
      </div>
    );
  }

  const phaseNote =
    liveMatch?.status === "innings_break"
      ? "Innings break — Over 1 open now"
      : liveMatch?.status === "completed"
        ? "Match finished — waiting for next match"
        : liveMatch?.status === "live" && liveMatch.scorecard.legalBalls === 0
          ? "Next over starting shortly"
          : "Tap to save · auto-locks on ball 1";

  const isLivePhase = liveMatch?.status === "live";
  const allPicks = Object.values(predictions).sort((a, b) =>
    a.innings !== b.innings ? a.innings - b.innings : a.over - b.over,
  );
  const inningsPicks = allPicks.filter((p) => p.innings === innings);
  const totalMatchPoints = allPicks.reduce((sum, p) => sum + (p.points ?? 0), 0);

  const activeView = scope === "season" ? seasonState : matchState;
  const showPinnedCurrentUser = activeView.currentUserEntry !== null && activeView.currentUserEntry.rank > 10;

  const renderLeaderboardRow = (entry: LeaderboardEntry) => {
    const isYou = Boolean(currentUserId && entry.userId === currentUserId);
    return (
      <tr
        key={`${scope}-${entry.userId}`}
        className={`${styles.lbRow} ${isYou ? styles.lbRowYou : ""}`}
      >
        <td>
          <span className={getRankBadgeClass(entry.rank)}>#{entry.rank}</span>
        </td>
        <td>
          <span className={styles.playerCell}>
            <span className={styles.playerName}>{entry.name}</span>
            {isYou && <span className={styles.youPill}>You</span>}
          </span>
        </td>
        <td className={`${styles.colNum} ${styles.exactCell}`}>{entry.exactHits}</td>
        <td className={`${styles.colNum} ${styles.ptsCell}`}>{entry.points}</td>
      </tr>
    );
  };

  return (
    <div className={styles.panel}>
      {/* Header Card */}
      <div className={styles.headerCard}>
        <div className={styles.headerTop}>
          <div className={styles.titleGroup}>
            <div className={styles.titleRow}>
              <h2 className={styles.title}>Innings {innings} Predictions</h2>
              {liveMatch?.teamA && liveMatch?.teamB && (
                <span className={styles.matchupChip}>
                  <TeamLogo team={liveMatch.teamA.shortName || liveMatch.teamA.name} size="sm" />
                  <span>{liveMatch.teamA.shortName}</span>
                  <span className={styles.matchupVs}>vs</span>
                  <TeamLogo team={liveMatch.teamB.shortName || liveMatch.teamB.name} size="sm" />
                  <span>{liveMatch.teamB.shortName}</span>
                </span>
              )}
            </div>
            <span className={styles.scoringHint}>Exact bucket +10 pts · Adjacent +3 pts</span>
          </div>

          <span className={styles.phasePill}>
            <span
              className={`${styles.phaseDot} ${isLivePhase ? styles.phaseDotLive : ""}`}
              aria-hidden="true"
            />
            {phaseNote}
          </span>
        </div>

        {token && (
          <div className={styles.headerMeta}>
            <span className={styles.statPill}>
              Picks: <strong className={styles.statPillStrong}>{inningsPicks.length}/{oversPerInnings}</strong>
            </span>
            <span className={styles.statPill}>
              Match Pts: <strong className={styles.statPillStrong}>{totalMatchPoints}</strong>
            </span>
          </div>
        )}
      </div>

      {!token && (
        <p className={styles.authBanner} role="status">
          <span>Sign in to lock your over predictions. Live leaderboard is visible below.</span>
          <Link href="/login" className={styles.authLink}>
            Sign in
          </Link>
        </p>
      )}

      {notice && (
        <p role="alert" className={styles.alertBanner}>
          {notice}
        </p>
      )}

      {/* Prediction Cards Grid */}
      <div className={styles.oversGrid}>
        {Array.from({ length: oversPerInnings }, (_, i) => i + 1).map((over) => {
          const key = overKey(innings, over);
          const pred = predictions[key];
          const locked = Boolean(startedOvers[key]) || pred?.status === "scored" || pred?.status === "void";

          let badge = "Open";
          let badgeClass = `${styles.statusPill} ${styles.statusOpen}`;
          if (pred?.status === "scored") {
            badge = `${pred.points && pred.points > 0 ? `+${pred.points}` : "0"} pts`;
            badgeClass =
              pred.points === 10
                ? `${styles.statusPill} ${styles.statusCorrect}`
                : pred.points === 3
                  ? `${styles.statusPill} ${styles.statusClose}`
                  : `${styles.statusPill} ${styles.statusIncorrect}`;
          } else if (pred?.status === "void") {
            badge = "Void";
            badgeClass = `${styles.statusPill} ${styles.statusVoid}`;
          } else if (locked) {
            badge = "Locked";
            badgeClass = `${styles.statusPill} ${styles.statusLocked}`;
          }

          return (
            <div
              key={key}
              className={`${styles.overCard} ${pred ? styles.overCardSelected : ""} ${locked ? styles.overCardLocked : ""}`}
            >
              <div className={styles.overHeader}>
                <span className={styles.overTitle}>Over {over}</span>
                <span className={badgeClass}>{badge}</span>
              </div>
              <div className={styles.bucketGroup} role="group" aria-label={`Over ${over} runs bucket`}>
                {BUCKETS.map((b) => {
                  const selected = pred?.bucket === b;
                  return (
                    <button
                      key={b}
                      type="button"
                      disabled={locked || !token}
                      aria-pressed={selected}
                      onClick={() => handleTapBucket(over, b)}
                      className={`${styles.bucketBtn} ${selected ? styles.bucketBtnSelected : ""} ${locked && !selected ? styles.bucketBtnDimmed : ""}`}
                    >
                      <span>{b}</span>
                      <span className={styles.bucketUnit}>runs</span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Your Picks History Ledger */}
      {token && (
        <section className={styles.sectionCard} aria-label="Your picks history">
          <div className={styles.sectionHeader}>
            <div className={styles.sectionTitleGroup}>
              <h3 className={styles.sectionTitle}>Your Picks</h3>
              <span className={styles.countPill}>{allPicks.length}</span>
            </div>
          </div>

          {allPicks.length === 0 ? (
            <p className={styles.emptyState}>
              No picks locked yet for this match. Tap a run bucket above to enter.
            </p>
          ) : (
            <div className={styles.picksList}>
              {allPicks.map((p) => {
                const statusMeta = getPickStatusMeta(p);
                return (
                  <div key={`${p.innings}:${p.over}`} className={styles.pickRow}>
                    <span className={styles.pickOver}>
                      Inn {p.innings} · Ov {p.over}
                    </span>
                    <div className={styles.pickDetails}>
                      <span className={styles.pickBucket}>{p.bucket} runs</span>
                      {p.status === "scored" && p.actualRuns !== null && (
                        <span className={styles.pickActual}>
                          Actual: {p.actualRuns}
                          {p.actualBucket ? ` (${p.actualBucket})` : ""}
                        </span>
                      )}
                    </div>
                    <div className={styles.pickOutcome}>
                      {p.status === "scored" && (
                        <span className={styles.pickPoints}>
                          {p.points && p.points > 0 ? `+${p.points}` : "0"} pts
                        </span>
                      )}
                      <span className={statusMeta.className}>{statusMeta.label}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Live Leaderboard */}
      <section className={styles.sectionCard} aria-label="Live leaderboard">
        <div className={styles.sectionHeader}>
          <div className={styles.sectionTitleGroup}>
            <h3 className={styles.sectionTitle}>Live Leaderboard</h3>
            {activeView.totalPlayers > 0 && (
              <span className={styles.countPill}>Top 10 of {activeView.totalPlayers}</span>
            )}
          </div>
          <div className={styles.scopeToggle} role="group" aria-label="Leaderboard scope">
            <button
              type="button"
              className={`${styles.scopeBtn} ${scope === "season" ? styles.scopeBtnActive : ""}`}
              aria-pressed={scope === "season"}
              onClick={() => setScope("season")}
            >
              Season
            </button>
            <button
              type="button"
              className={`${styles.scopeBtn} ${scope === "match" ? styles.scopeBtnActive : ""}`}
              aria-pressed={scope === "match"}
              onClick={() => setScope("match")}
            >
              This Match
            </button>
          </div>
        </div>

        {activeView.top10.length === 0 ? (
          <p className={styles.emptyState}>
            {scope === "season"
              ? "No predictions yet in this season."
              : "No predictions yet in this match cycle."}
          </p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.leaderboardTable}>
              <thead>
                <tr>
                  <th scope="col">Rank</th>
                  <th scope="col">Player</th>
                  <th scope="col" className={styles.colNum}>Exact</th>
                  <th scope="col" className={styles.colNum}>Pts</th>
                </tr>
              </thead>
              <tbody>
                {activeView.top10.map(renderLeaderboardRow)}
                {showPinnedCurrentUser && activeView.currentUserEntry && (
                  <>
                    <tr aria-hidden="true">
                      <td colSpan={4} className={styles.pinnedSepCell}>
                        ···
                      </td>
                    </tr>
                    {renderLeaderboardRow(activeView.currentUserEntry)}
                  </>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
