"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type PredictionBucket = "0-5" | "6-10" | "11+";
type PredictionStatus = "pending" | "scored" | "void";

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

interface PredictionsPanelProps {
  matchId?: string;
  oversPerInnings?: number;
  authToken?: string | null;
}

const BUCKETS: PredictionBucket[] = ["0-5", "6-10", "11+"];

function overKey(innings: 1 | 2, over: number): string {
  return `${innings}:${over}`;
}

export function PredictionsPanel({
  matchId = "demo",
  oversPerInnings = 5,
  authToken,
}: PredictionsPanelProps) {
  const [token] = useState<string | null>(() => {
    if (authToken !== undefined) return authToken;
    if (typeof window !== "undefined") {
      return window.localStorage.getItem("krikbuzz_token");
    }
    return null;
  });

  const [innings, setInnings] = useState<1 | 2>(1);
  const [startedOvers, setStartedOvers] = useState<Record<string, boolean>>({});
  const [predictions, setPredictions] = useState<Record<string, PredictionItem>>({});
  const [persistedKeys, setPersistedKeys] = useState<Record<string, boolean>>({});
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Per-over serialized request queue so rapid taps execute strictly POST -> PUT
  const queueRef = useRef<Map<string, Promise<void>>>(new Map());
  const persistedRef = useRef<Record<string, boolean>>({});
  persistedRef.current = persistedKeys;

  const refreshData = useCallback(async () => {
    try {
      const [matchRes, lbRes] = await Promise.all([
        fetch("/api/matches"),
        fetch(`/api/matches/${matchId}/leaderboard`),
      ]);

      if (matchRes.ok) {
        const matchData = await matchRes.json();
        const current = (matchData.matches ?? []).find(
          (m: { id: string; currentInnings?: 1 | 2; status?: string }) => m.id === matchId,
        );
        if (current) {
          setInnings(
            current.status === "innings_break" ? 2 : (current.currentInnings ?? 1),
          );
        }
      }

      if (lbRes.ok) {
        const lbData = await lbRes.json();
        setLeaderboard(lbData.leaderboard ?? []);
      }

      if (token) {
        const predRes = await fetch(`/api/matches/${matchId}/predictions`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (predRes.ok) {
          const predData = await predRes.json();
          const map: Record<string, PredictionItem> = {};
          const keys: Record<string, boolean> = {};
          for (const p of (predData.predictions ?? []) as PredictionItem[]) {
            const k = overKey(p.innings, p.over);
            map[k] = p;
            keys[k] = true;
          }
          setPredictions(map);
          setPersistedKeys(keys);
        }
      }
    } catch {
      setNotice("Could not load prediction data. Retrying on next live event.");
    } finally {
      setLoading(false);
    }
  }, [matchId, token]);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(
      `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=0`,
    );

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.type === "ball") {
          const key = overKey(msg.innings, msg.overNum + 1);
          setStartedOvers((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
        } else if (msg.type === "new_innings") {
          setInnings(2);
        } else if (msg.type === "match_reset") {
          setInnings(1);
          setStartedOvers({});
          setPredictions({});
          setPersistedKeys({});
          setLeaderboard([]);
        } else if (msg.type === "leaderboard_update") {
          setLeaderboard(msg.leaderboard ?? []);
          if (token) {
            void fetch(`/api/matches/${matchId}/predictions`, {
              headers: { Authorization: `Bearer ${token}` },
            })
              .then((r) => (r.ok ? r.json() : null))
              .then((data) => {
                if (!data) return;
                const map: Record<string, PredictionItem> = {};
                const keys: Record<string, boolean> = {};
                for (const p of (data.predictions ?? []) as PredictionItem[]) {
                  const k = overKey(p.innings, p.over);
                  map[k] = p;
                  keys[k] = true;
                }
                setPredictions(map);
                setPersistedKeys(keys);
              })
              .catch(() => undefined);
          }
        }
      } catch {
        // Ignore malformed WS payloads
      }
    };

    return () => {
      ws.close();
    };
  }, [matchId, token]);

  const handleTapBucket = (over: number, bucket: PredictionBucket) => {
    if (!token) {
      setNotice("Sign in to place predictions.");
      return;
    }

    const key = overKey(innings, over);
    const previousPred = predictions[key];
    if (startedOvers[key] || previousPred?.status === "scored" || previousPred?.status === "void") {
      return;
    }

    setNotice(null);
    // Optimistic UI update
    setPredictions((prev) => ({
      ...prev,
      [key]: prev[key]
        ? { ...prev[key], bucket }
        : {
            id: `temp-${key}`,
            matchId,
            cycle: 0,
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

    const prevChain = queueRef.current.get(key) ?? Promise.resolve();
    const nextChain = prevChain
      .then(async () => {
        const method = persistedRef.current[key] ? "PUT" : "POST";
        const res = await fetch(`/api/matches/${matchId}/predictions`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ innings, over, bucket }),
        });

        if (!res.ok) {
          const errBody = await res.json().catch(() => ({ error: "Request failed" }));
          setNotice(errBody.error ?? `Over ${over} is locked.`);
          if (res.status === 409) {
            setStartedOvers((prev) => ({ ...prev, [key]: true }));
          }
          // Revert optimistic change if rejected
          setPredictions((prev) => {
            if (previousPred) return { ...prev, [key]: previousPred };
            const copy = { ...prev };
            delete copy[key];
            return copy;
          });
          return;
        }

        const data = await res.json();
        persistedRef.current = { ...persistedRef.current, [key]: true };
        setPersistedKeys((prev) => ({ ...prev, [key]: true }));
        setPredictions((prev) => ({ ...prev, [key]: data.prediction }));
      })
      .catch(() => {
        setNotice("Network error while saving prediction.");
      });

    queueRef.current.set(key, nextChain);
  };

  if (loading) {
    return <p className="muted">Loading predictions…</p>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h2 style={{ fontSize: "1rem" }}>Innings {innings} Predictions</h2>
        <span className="muted" style={{ fontSize: "0.78rem" }}>
          Tap to save · auto-locks on ball 1
        </span>
      </div>

      {!token && (
        <p className="muted" role="status">
          Sign in to lock your picks. Live leaderboard is visible below.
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
        <h3 style={{ fontSize: "0.95rem", marginBottom: "0.4rem" }}>Live Leaderboard</h3>
        {leaderboard.length === 0 ? (
          <p className="muted" style={{ fontSize: "0.82rem" }}>
            No predictions yet in this match cycle.
          </p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
            {leaderboard.map((entry) => (
              <div
                key={entry.userId}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "0.45rem 0.7rem",
                  background: "var(--surface-elevated)",
                  borderRadius: "0.45rem",
                  fontSize: "0.85rem",
                }}
              >
                <span>
                  <strong>#{entry.rank}</strong> {entry.name}
                </span>
                <span style={{ fontVariantNumeric: "tabular-nums" }}>
                  <strong>{entry.points}</strong> pts · {entry.exactHits} exact
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
