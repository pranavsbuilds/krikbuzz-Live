"use client";

import { useEffect, useMemo, useState } from "react";
import { useMatchLive, type FeedBall } from "@/components/MatchLiveProvider";
import { TournamentQueueBar } from "@/components/TournamentQueueBar";
import { fixtureBelongsToTournament } from "@/lib/watch-prefs";
import { groupBallsByOver } from "@/lib/ws-reconnect";

function ballBadge(ball: FeedBall): { text: string; tone: string } {
  if (ball.isWicket) return { text: "W", tone: "badge-wicket" };
  if (ball.extrasType === "wide") return { text: `${ball.totalRuns}WD`, tone: "badge-extra" };
  if (ball.extrasType === "no_ball") return { text: `${ball.totalRuns}NB`, tone: "badge-extra" };
  if (ball.runsOffBat === 6) return { text: "6", tone: "badge-six" };
  if (ball.runsOffBat === 4) return { text: "4", tone: "badge-four" };
  return { text: String(ball.totalRuns), tone: "badge-dot" };
}

export function MatchFeedPanel() {
  const {
    prefs,
    season,
    upcoming,
    loading,
    error,
    wsStatus,
    balls,
    watchState,
    frozenBanner,
    replayTruncatedNotice,
    replay,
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
  } = useMatchLive();

  const [expandedOvers, setExpandedOvers] = useState<Record<string, boolean>>({});
  const activeFeedCycle = replay.active ? replay.cycle : prefs.watchedCycle;

  useEffect(() => {
    setExpandedOvers({});
  }, [activeFeedCycle]);

  const overGroups = useMemo(() => groupBallsByOver(balls), [balls]);

  const isFollowingSeason = Boolean(
    season &&
      prefs.mode === "tournament" &&
      prefs.tournamentId === season.id &&
      prefs.queuedFixtureIds.some((id) => fixtureBelongsToTournament(id, season.id)),
  );
  const wsLabel =
    wsStatus === "open"
      ? "Connected"
      : wsStatus === "reconnecting"
        ? "Reconnecting..."
        : wsStatus === "connecting"
          ? "Connecting..."
          : error
            ? "Offline"
            : "Live (HTTP)";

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
        onToggleFollowTournament={toggleFollowSeason}
        onToggleFixtureQueue={toggleFixtureQueue}
        onWatchFixture={watchFixture}
      />

      {replayTruncatedNotice && (
        <section
          className="card state-card"
          role="alert"
          aria-label="Replay truncated notice"
          style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" }}
        >
          <p className="muted" style={{ fontSize: "0.82rem" }}>
            {replayTruncatedNotice}
          </p>
          <button
            type="button"
            className="mini-btn"
            aria-label="Dismiss skipped deliveries notice"
            onClick={dismissReplayTruncated}
          >
            Dismiss
          </button>
        </section>
      )}

      {watchState && (
        <section className="card state-card" aria-live="polite" aria-label="Match return update">
          {watchState.reason === "match_ended_same_tournament" && (
            <>
              <h2 className="state-title">Your watched match has ended</h2>
              {watchState.fixture && (
                <div className="final-summary">
                  <p style={{ fontWeight: 700 }}>
                    {watchState.fixture.teamA.shortName} vs {watchState.fixture.teamB.shortName} ·{" "}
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
                        Inn 1: {watchState.fixture.innings1.runs}/{watchState.fixture.innings1.wickets} ({watchState.fixture.innings1.overs})
                      </p>
                    )}
                    {watchState.fixture.innings2 && (
                      <p className="muted">
                        Inn 2: {watchState.fixture.innings2.runs}/{watchState.fixture.innings2.wickets} ({watchState.fixture.innings2.overs})
                      </p>
                    )}
                  </div>
                </div>
              )}
              <div className="state-actions">
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => void startReplay(watchState.watchedCycle, prefs.lastSeq)}
                >
                  Replay remaining balls (1 ball/s)
                </button>
                <button type="button" className="pill-btn pill-btn-active" onClick={() => void watchLive()}>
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
                  Last watched ({watchState.fixture.teamA.shortName} vs {watchState.fixture.teamB.shortName}):{" "}
                  {watchState.fixture.resultSummary}
                </p>
              )}
              <div className="state-actions">
                <button type="button" className="pill-btn" onClick={() => void followNewSeason()}>
                  Follow {season?.seasonLabel ?? "New Season"}
                </button>
                <button type="button" className="pill-btn pill-btn-active" onClick={() => void watchLive()}>
                  Watch Live
                </button>
              </div>
            </>
          )}

          {watchState.reason === "expired" && (
            <>
              <h2 className="state-title">Previous match archived</h2>
              <p className="muted">
                The match you were watching is no longer retained. Jump back into the live game anytime.
              </p>
              <div className="state-actions">
                <button type="button" className="pill-btn pill-btn-active" onClick={() => void watchLive()}>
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
            <button type="button" className="pill-btn pill-btn-active" onClick={() => void watchLive()}>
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
                  <button type="button" className="mini-btn mini-btn-active" onClick={toggleReplayPlaying}>
                    {replay.playing ? "Pause" : "Resume"}
                  </button>
                  <button type="button" className="mini-btn" onClick={skipReplayToEnd}>
                    Skip to End
                  </button>
                </>
              )}
              <button type="button" className="mini-btn" onClick={() => void watchLive()}>
                Watch Live
              </button>
            </div>
          </div>
        </section>
      )}

      <section aria-label="Ball-by-ball commentary feed">
        <div className="feed-header">
          <h2 style={{ fontSize: "1rem" }}>Ball-by-Ball Feed</h2>
          <div style={{ display: "flex", alignItems: "center", gap: "0.45rem" }}>
            <span className="muted" style={{ fontSize: "0.75rem" }}>
              {wsLabel}
            </span>
            {(wsStatus === "offline" || wsStatus === "reconnecting") && (
              <button
                type="button"
                className="mini-btn mini-btn-active"
                onClick={retryConnection}
              >
                Retry
              </button>
            )}
          </div>
        </div>

        {loading ? (
          <p className="muted">Loading live deliveries...</p>
        ) : error ? (
          <div className="state-actions">
            <p className="muted" role="alert">
              {error}
            </p>
            <button type="button" className="mini-btn mini-btn-active" onClick={() => void fetchSnapshot()}>
              Retry
            </button>
          </div>
        ) : balls.length === 0 ? (
          <p className="muted">
            Waiting for the next delivery on this match. Live balls appear automatically.
          </p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.55rem" }}>
            {overGroups.map((group, idx) => {
              const isExpanded = expandedOvers[group.key] ?? idx === 0;
              const chronological = [...group.balls].reverse();
              const summaryText = `${group.runs} run${group.runs === 1 ? "" : "s"}${
                group.wickets > 0 ? ` · ${group.wickets}W` : ""
              }`;

              return (
                <div
                  key={group.key}
                  style={{
                    border: "1px solid var(--border)",
                    borderRadius: "0.6rem",
                    background: "var(--surface)",
                    overflow: "hidden",
                  }}
                >
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() =>
                      setExpandedOvers((prev) => ({
                        ...prev,
                        [group.key]: !isExpanded,
                      }))
                    }
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "0.5rem",
                      flexWrap: "wrap",
                      padding: "0.55rem 0.7rem",
                      background: "var(--surface-elevated)",
                      border: "none",
                      borderBottom: isExpanded ? "1px solid var(--border)" : "none",
                      color: "var(--text)",
                      font: "inherit",
                      cursor: "pointer",
                      textAlign: "left",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", flexWrap: "wrap" }}>
                      <strong style={{ fontSize: "0.82rem" }}>{group.overLabel}</strong>
                      <span className="muted" style={{ fontSize: "0.75rem", fontVariantNumeric: "tabular-nums" }}>
                        {summaryText}
                      </span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "0.3rem", flexWrap: "wrap" }}>
                      {chronological.map((b) => {
                        const chip = ballBadge(b);
                        return (
                          <span
                            key={`chip-${b.seq}`}
                            className={`ball-badge ${chip.tone}`}
                            style={{ minWidth: "1.55rem", fontSize: "0.68rem", padding: "0.1rem 0.28rem" }}
                          >
                            {chip.text}
                          </span>
                        );
                      })}
                      <span className="muted" style={{ fontSize: "0.72rem", marginLeft: "0.2rem" }}>
                        {isExpanded ? "Hide" : "Show"}
                      </span>
                    </div>
                  </button>

                  {isExpanded && (
                    <ul className="ball-list" style={{ padding: "0.5rem" }}>
                      {group.balls.map((ball) => {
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
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
