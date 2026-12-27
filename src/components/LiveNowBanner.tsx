"use client";

import { useMatchLive } from "@/components/MatchLiveProvider";
import { TeamLogo } from "@/components/TeamLogo";

function formatRound(round: string | null | undefined, slot: number | null | undefined): string | null {
  if (!round) return null;
  if (round === "FINAL") return "Final";
  return slot ? `${round}${slot}` : round;
}

export function LiveNowBanner({ onSelectFeed }: { onSelectFeed?: () => void }) {
  const {
    liveMatch,
    prefs,
    replay,
    watchState,
    frozenBanner,
    error,
    wsStatus,
    watchLive,
  } = useMatchLive();

  const handleClick = () => {
    onSelectFeed?.();
    const alreadyWatchingLive =
      liveMatch !== null &&
      prefs.watchedCycle === liveMatch.cycle &&
      !replay.active &&
      !watchState &&
      !frozenBanner;
    if (!alreadyWatchingLive) {
      void watchLive();
    }
  };

  if (error && !liveMatch) {
    return (
      <button
        type="button"
        className="live-now-banner"
        aria-label="Watch live match"
        onClick={handleClick}
      >
        <div className="live-now-left">
          <span className="status-pill">LIVE FEED</span>
          <span className="muted" style={{ fontSize: "0.78rem" }}>
            Reconnecting to live match...
          </span>
        </div>
      </button>
    );
  }

  if (!liveMatch) {
    return (
      <section className="live-now-banner" aria-label="Currently live match">
        <div className="live-now-left">
          <span className="status-pill">LIVE NOW</span>
          <span className="muted" style={{ fontSize: "0.78rem" }}>
            Loading currently live match...
          </span>
        </div>
      </section>
    );
  }

  const contextParts = [
    liveMatch.tournament?.seasonLabel ?? null,
    formatRound(liveMatch.tournament?.round, liveMatch.tournament?.slot),
  ].filter(Boolean);
  const isHttpFallback = wsStatus === "offline" && !error;
  const isActivelyLive = liveMatch.status === "live" && (!error || wsStatus !== "offline");
  const statusTag =
    wsStatus === "offline" && error
      ? "OFFLINE"
      : liveMatch.status === "innings_break"
        ? "BREAK"
        : liveMatch.status === "completed"
          ? "RESULT"
          : isHttpFallback
            ? "LIVE (HTTP)"
            : "LIVE NOW";

  return (
    <button
      type="button"
      className="live-now-banner"
      aria-label={`Watch live match: ${liveMatch.title}`}
      aria-live="polite"
      onClick={handleClick}
    >
      <div className="live-now-left">
        <span className={isActivelyLive ? "live-pill" : "status-pill"}>
          {isActivelyLive && <span className="live-dot" aria-hidden="true" />}
          {statusTag}
        </span>
        <div className="live-now-teams" aria-hidden="true">
          <TeamLogo team={liveMatch.teamA.shortName} size="sm" />
          <span className="live-now-vs">vs</span>
          <TeamLogo team={liveMatch.teamB.shortName} size="sm" />
        </div>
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
    </button>
  );
}
