"use client";

import { useMatchLive } from "@/components/MatchLiveProvider";

function formatRound(round: string | null | undefined, slot: number | null | undefined): string | null {
  if (!round) return null;
  if (round === "FINAL") return "Final";
  return slot ? `${round}${slot}` : round;
}

export function LiveNowBanner() {
  const { liveMatch, error, wsStatus } = useMatchLive();

  if (error && !liveMatch) {
    return (
      <section className="live-now-banner" aria-label="Currently live match">
        <span className="status-pill">LIVE FEED</span>
        <span className="muted" style={{ fontSize: "0.78rem" }}>
          Reconnecting to live match...
        </span>
      </section>
    );
  }

  if (!liveMatch) {
    return (
      <section className="live-now-banner" aria-label="Currently live match">
        <span className="status-pill">LIVE NOW</span>
        <span className="muted" style={{ fontSize: "0.78rem" }}>
          Loading currently live match...
        </span>
      </section>
    );
  }

  const contextParts = [
    liveMatch.tournament?.seasonLabel ?? null,
    formatRound(liveMatch.tournament?.round, liveMatch.tournament?.slot),
  ].filter(Boolean);
  const statusTag =
    wsStatus === "offline"
      ? "OFFLINE"
      : liveMatch.status === "innings_break"
        ? "BREAK"
        : liveMatch.status === "completed"
          ? "RESULT"
          : "LIVE NOW";

  return (
    <section
      className="live-now-banner"
      aria-label="Currently live match"
      aria-live="polite"
    >
      <div className="live-now-left">
        <span
          className={
            liveMatch.status === "live" && wsStatus !== "offline"
              ? "live-pill"
              : "status-pill"
          }
        >
          {statusTag}
        </span>
        <div className="live-now-meta">
          <span className="live-now-title">{liveMatch.title}</span>
          {contextParts.length > 0 && (
            <span className="live-now-sub">{contextParts.join(" · ")}</span>
          )}
        </div>
      </div>
      <div className="live-now-score">
        <strong>
          {liveMatch.scorecard.runs}/{liveMatch.scorecard.wickets}
        </strong>{" "}
        <span className="muted">
          ({liveMatch.scorecard.overs} ov · CRR {liveMatch.scorecard.runRate.toFixed(2)})
        </span>
      </div>
    </section>
  );
}
