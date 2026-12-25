"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface BannerScorecard {
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  target: number | null;
}

interface LiveBannerState {
  title: string;
  status: string;
  currentInnings: number;
  seasonLabel: string | null;
  roundLabel: string | null;
  scorecard: BannerScorecard;
}

interface ApiMatchItem {
  id: string;
  title: string;
  status: string;
  currentInnings: number;
  scorecard: BannerScorecard;
  tournament: {
    seasonLabel: string;
    round: "QF" | "SF" | "FINAL" | null;
    slot: number | null;
  } | null;
}

function formatRound(round: string | null | undefined, slot: number | null | undefined): string | null {
  if (!round) return null;
  if (round === "FINAL") return "Final";
  return slot ? `${round}${slot}` : round;
}

export function LiveNowBanner({ matchId = "demo" }: { matchId?: string }) {
  const [banner, setBanner] = useState<LiveBannerState | null>(null);
  const [error, setError] = useState(false);
  const mountedRef = useRef(true);

  const fetchLiveMatch = useCallback(async () => {
    try {
      const res = await fetch("/api/matches");
      if (!res.ok) throw new Error("Failed to fetch live match");
      const data = (await res.json()) as { matches: ApiMatchItem[] };
      const match =
        data.matches.find((m) => m.id === matchId) ?? data.matches[0] ?? null;
      if (!match || !mountedRef.current) return;
      setError(false);
      setBanner({
        title: match.title,
        status: match.status,
        currentInnings: match.currentInnings,
        seasonLabel: match.tournament?.seasonLabel ?? null,
        roundLabel: formatRound(match.tournament?.round, match.tournament?.slot),
        scorecard: match.scorecard,
      });
    } catch {
      if (mountedRef.current) setError(true);
    }
  }, [matchId]);

  useEffect(() => {
    mountedRef.current = true;
    void fetchLiveMatch();

    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (!mountedRef.current) return;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      // Omit `since` to subscribe live-only without replaying history
      const socket = new WebSocket(
        `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}`,
      );
      ws = socket;

      socket.onmessage = (event) => {
        if (!mountedRef.current) return;
        try {
          const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
          if (msg.type === "ball" && msg.scorecard) {
            const sc = msg.scorecard as BannerScorecard;
            setBanner((prev) =>
              prev
                ? {
                    ...prev,
                    status: "live",
                    currentInnings: Number(msg.innings ?? prev.currentInnings),
                    scorecard: sc,
                  }
                : prev,
            );
            return;
          }
          if (msg.type === "new_innings") {
            setBanner((prev) =>
              prev
                ? {
                    ...prev,
                    status: "live",
                    currentInnings: 2,
                    scorecard: {
                      runs: 0,
                      wickets: 0,
                      overs: "0.0",
                      runRate: 0,
                      target: typeof msg.target === "number" ? msg.target : null,
                    },
                  }
                : prev,
            );
            return;
          }
          if (msg.type === "innings_end") {
            setBanner((prev) =>
              prev ? { ...prev, status: "innings_break" } : prev,
            );
            return;
          }
          if (msg.type === "match_end") {
            setBanner((prev) =>
              prev ? { ...prev, status: "completed" } : prev,
            );
            return;
          }
          if (msg.type === "match_reset") {
            void fetchLiveMatch();
          }
        } catch {
          // Ignore malformed WS frames
        }
      };

      socket.onclose = () => {
        if (!mountedRef.current) return;
        reconnectTimer = setTimeout(() => {
          void fetchLiveMatch();
          connect();
        }, 3000);
      };
    };

    connect();

    return () => {
      mountedRef.current = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
      }
    };
  }, [fetchLiveMatch, matchId]);

  if (error && !banner) {
    return (
      <section className="live-now-banner" aria-label="Currently live match">
        <span className="status-pill">LIVE FEED</span>
        <span className="muted" style={{ fontSize: "0.78rem" }}>
          Reconnecting to live match...
        </span>
      </section>
    );
  }

  if (!banner) {
    return (
      <section className="live-now-banner" aria-label="Currently live match">
        <span className="status-pill">LIVE NOW</span>
        <span className="muted" style={{ fontSize: "0.78rem" }}>
          Loading currently live match...
        </span>
      </section>
    );
  }

  const contextParts = [banner.seasonLabel, banner.roundLabel].filter(Boolean);
  const statusTag =
    banner.status === "innings_break"
      ? "BREAK"
      : banner.status === "completed"
        ? "RESULT"
        : "LIVE NOW";

  return (
    <section
      className="live-now-banner"
      aria-label="Currently live match"
      aria-live="polite"
    >
      <div className="live-now-left">
        <span className={banner.status === "live" ? "live-pill" : "status-pill"}>
          {statusTag}
        </span>
        <div className="live-now-meta">
          <span className="live-now-title">{banner.title}</span>
          {contextParts.length > 0 && (
            <span className="live-now-sub">{contextParts.join(" · ")}</span>
          )}
        </div>
      </div>
      <div className="live-now-score">
        <strong>
          {banner.scorecard.runs}/{banner.scorecard.wickets}
        </strong>{" "}
        <span className="muted">
          ({banner.scorecard.overs} ov · CRR {banner.scorecard.runRate.toFixed(2)})
        </span>
      </div>
    </section>
  );
}
