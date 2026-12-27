"use client";

import { useEffect, useMemo, useState } from "react";
import { useMatchLive, type FeedBall } from "@/components/MatchLiveProvider";
import { TournamentQueueBar } from "@/components/TournamentQueueBar";
import { fixtureBelongsToTournament } from "@/lib/watch-prefs";
import { groupBallsByOver } from "@/lib/ws-reconnect";
import styles from "./MatchFeedPanel.module.css";

function ballBadge(ball: FeedBall): { text: string; toneClass: string } {
  if (ball.isWicket) return { text: "W", toneClass: styles.badgeWicket };
  if (ball.extrasType === "wide") return { text: `${ball.totalRuns}WD`, toneClass: styles.badgeExtra };
  if (ball.extrasType === "no_ball") return { text: `${ball.totalRuns}NB`, toneClass: styles.badgeExtra };
  if (ball.runsOffBat === 6) return { text: "6", toneClass: styles.badgeSix };
  if (ball.runsOffBat === 4) return { text: "4", toneClass: styles.badgeFour };
  return { text: String(ball.totalRuns), toneClass: styles.badgeDot };
}

type InningsFilter = "all" | 1 | 2;

export function MatchFeedPanel() {
  const {
    prefs,
    season,
    upcoming,
    activeFixtureId,
    loading,
    error,
    wsStatus,
    balls,
    replayTruncatedNotice,
    replay,
    fetchSnapshot,
    retryConnection,
    dismissReplayTruncated,
    watchLive,
    toggleFollowSeason,
    toggleFixtureQueue,
    watchFixture,
    toggleReplayPlaying,
    skipReplayToEnd,
  } = useMatchLive();

  const [expandedOvers, setExpandedOvers] = useState<Record<string, boolean>>({});
  const [inningsFilter, setInningsFilter] = useState<InningsFilter>("all");
  const activeFeedCycle = replay.active ? replay.cycle : prefs.watchedCycle;

  useEffect(() => {
    setExpandedOvers({});
    setInningsFilter("all");
  }, [activeFeedCycle]);

  const overGroups = useMemo(() => groupBallsByOver(balls), [balls]);
  const hasBothInnings = useMemo(() => {
    const seen = new Set<number>();
    for (const group of overGroups) seen.add(group.innings);
    return seen.has(1) && seen.has(2);
  }, [overGroups]);

  const visibleOverGroups = useMemo(() => {
    if (!hasBothInnings || inningsFilter === "all") return overGroups;
    return overGroups.filter((group) => group.innings === inningsFilter);
  }, [hasBothInnings, inningsFilter, overGroups]);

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

  const wsDotClass =
    wsStatus === "open"
      ? styles.wsDotOpen
      : wsStatus === "reconnecting" || wsStatus === "connecting"
        ? styles.wsDotWarn
        : error
          ? styles.wsDotOff
          : styles.wsDotOpen;

  const replayProgressPct =
    replay.queue.length > 0
      ? Math.min(100, Math.round((replay.index / replay.queue.length) * 100))
      : 0;

  return (
    <div className={styles.root}>
      <TournamentQueueBar
        season={season}
        upcoming={upcoming}
        loading={loading}
        error={error}
        isFollowingTournament={isFollowingSeason}
        watchedFixtureId={activeFixtureId}
        queuedFixtureIds={prefs.queuedFixtureIds}
        onToggleFollowTournament={toggleFollowSeason}
        onToggleFixtureQueue={toggleFixtureQueue}
        onWatchFixture={watchFixture}
      />

      {replayTruncatedNotice && (
        <section
          className={styles.noticeCard}
          role="alert"
          aria-label="Replay truncated notice"
        >
          <p className={styles.noticeText}>{replayTruncatedNotice}</p>
          <button
            type="button"
            className={styles.miniBtn}
            aria-label="Dismiss skipped deliveries notice"
            onClick={dismissReplayTruncated}
          >
            Dismiss
          </button>
        </section>
      )}

      {replay.active && (
        <section className={styles.replayBar} aria-label="Paced replay controls">
          <div className={styles.replayRow}>
            <span className={styles.replayMeta}>
              <span className={styles.replayDot} aria-hidden="true" />
              {replay.loading
                ? "Loading match deliveries..."
                : replay.error
                  ? replay.error
                  : `Replay ${replay.index}/${replay.queue.length} · 1 ball/s`}
            </span>
            <div className={styles.stateActions} style={{ marginTop: 0 }}>
              {!replay.loading && !replay.error && replay.index < replay.queue.length && (
                <>
                  <button
                    type="button"
                    className={`${styles.miniBtn} ${styles.miniBtnActive}`}
                    onClick={toggleReplayPlaying}
                  >
                    {replay.playing ? "Pause" : "Resume"}
                  </button>
                  <button type="button" className={styles.miniBtn} onClick={skipReplayToEnd}>
                    Skip to End
                  </button>
                </>
              )}
              <button type="button" className={styles.miniBtn} onClick={() => void watchLive()}>
                Watch Live
              </button>
            </div>
          </div>
          {!replay.loading && !replay.error && replay.queue.length > 0 && (
            <div className={styles.replayProgressTrack} aria-hidden="true">
              <div
                className={styles.replayProgressFill}
                style={{ width: `${replayProgressPct}%` }}
              />
            </div>
          )}
        </section>
      )}

      <section className={styles.feedSection} aria-label="Ball-by-ball commentary feed">
        <div className={styles.feedHeader}>
          <div className={styles.feedTitleGroup}>
            <h2 className={styles.feedTitle}>Ball-by-Ball Feed</h2>
            {hasBothInnings && (
              <div
                className={styles.inningsSwitcher}
                role="tablist"
                aria-label="Filter commentary by innings"
              >
                {(
                  [
                    { key: "all", label: "All" },
                    { key: 1, label: "Inn 1" },
                    { key: 2, label: "Inn 2" },
                  ] as const
                ).map((tab) => {
                  const active = inningsFilter === tab.key;
                  return (
                    <button
                      key={String(tab.key)}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className={`${styles.inningsTab} ${active ? styles.inningsTabActive : ""}`}
                      onClick={() => setInningsFilter(tab.key)}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className={styles.statusGroup}>
            <span className={styles.wsBadge}>
              <span className={`${styles.wsDot} ${wsDotClass}`} aria-hidden="true" />
              {wsLabel}
            </span>
            {(wsStatus === "offline" || wsStatus === "reconnecting") && (
              <button
                type="button"
                className={`${styles.miniBtn} ${styles.miniBtnActive}`}
                onClick={retryConnection}
              >
                Retry
              </button>
            )}
          </div>
        </div>

        {loading ? (
          <div className={styles.emptyBox}>Loading live deliveries...</div>
        ) : error ? (
          <div className={styles.errorBox}>
            <p role="alert" style={{ margin: 0 }}>
              {error}
            </p>
            <button
              type="button"
              className={`${styles.miniBtn} ${styles.miniBtnActive}`}
              onClick={() => void fetchSnapshot()}
            >
              Retry
            </button>
          </div>
        ) : balls.length === 0 ? (
          <div className={styles.emptyBox}>
            Waiting for the next delivery on this match. Live balls appear automatically.
          </div>
        ) : (
          <div className={styles.overList}>
            {visibleOverGroups.map((group, idx) => {
              const isExpanded = expandedOvers[group.key] ?? idx === 0;
              const chronological = [...group.balls].reverse();
              const summaryText = `${group.runs} run${group.runs === 1 ? "" : "s"}${
                group.wickets > 0 ? ` · ${group.wickets}W` : ""
              }`;

              return (
                <div key={group.key} className={styles.overCard}>
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    className={`${styles.overHeaderBtn} ${
                      isExpanded ? styles.overHeaderExpanded : ""
                    }`}
                    onClick={() =>
                      setExpandedOvers((prev) => ({
                        ...prev,
                        [group.key]: !isExpanded,
                      }))
                    }
                  >
                    <div className={styles.overInfo}>
                      <strong className={styles.overLabel}>{group.overLabel}</strong>
                      <span className={styles.overSummary}>{summaryText}</span>
                    </div>
                    <div className={styles.overChipsRow}>
                      {chronological.map((b) => {
                        const chip = ballBadge(b);
                        return (
                          <span
                            key={`chip-${b.seq}`}
                            className={`${styles.ballBadge} ${styles.chipBadge} ${chip.toneClass}`}
                          >
                            {chip.text}
                          </span>
                        );
                      })}
                      <span className={styles.overToggleText}>
                        {isExpanded ? "Hide" : "Show"}
                      </span>
                    </div>
                  </button>

                  {isExpanded && (
                    <ul className={styles.ballList}>
                      {group.balls.map((ball) => {
                        const badge = ballBadge(ball);
                        return (
                          <li key={ball.seq} className={styles.ballItem}>
                            <span
                              className={`${styles.ballBadge} ${badge.toneClass}`}
                              aria-label={badge.text}
                            >
                              {badge.text}
                            </span>
                            <div className={styles.ballBody}>
                              <div className={styles.ballMeta}>
                                <span className={styles.ballOver}>
                                  {ball.overNum}.{ball.ballInOver}
                                </span>
                                <span className={styles.ballMatchup}>
                                  {ball.bowler.name} to {ball.batter.name}
                                </span>
                              </div>
                              <p className={styles.ballCommentary}>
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
