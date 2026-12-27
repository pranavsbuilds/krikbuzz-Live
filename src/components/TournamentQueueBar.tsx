"use client";

import { useState } from "react";
import { TeamLogo } from "@/components/TeamLogo";
import styles from "./TournamentQueueBar.module.css";

export interface QueueTeamSummary {
  id: string;
  name: string;
  shortName: string;
}

export interface QueueFixture {
  id: string;
  tournamentId: string;
  round: "QF" | "SF" | "FINAL";
  slot: number;
  status: "scheduled" | "live" | "completed";
  cycle: number | null;
  resultSummary: string | null;
  teamA: QueueTeamSummary;
  teamB: QueueTeamSummary;
}

export interface QueueSeason {
  id: string;
  seasonNumber: number;
  seasonLabel: string;
  status: "live" | "completed";
  championTeamId: string | null;
  championTeamName: string | null;
  fixtures: QueueFixture[];
}

export interface UpcomingTournament {
  id: string;
  seasonNumber: number;
  seasonLabel: string;
  status: "upcoming";
  format: string;
  teamsCount: number;
  fixturesCount: number;
  fixtures?: QueueFixture[];
}

interface TournamentQueueBarProps {
  season: QueueSeason | null;
  upcoming?: UpcomingTournament[];
  loading: boolean;
  error: string | null;
  isFollowingTournament: boolean;
  watchedFixtureId: string | null;
  queuedFixtureIds: string[];
  onToggleFollowTournament: () => void;
  onToggleFixtureQueue: (fixtureId: string, tournamentId?: string) => void;
  onWatchFixture: (fixture: QueueFixture) => void;
}

function fixtureLabel(f: QueueFixture): string {
  return f.round === "FINAL" ? "Final" : `${f.round}${f.slot}`;
}

export function TournamentQueueBar({
  season,
  upcoming,
  loading,
  error,
  isFollowingTournament,
  watchedFixtureId,
  queuedFixtureIds,
  onToggleFollowTournament,
  onToggleFixtureQueue,
  onWatchFixture,
}: TournamentQueueBarProps) {
  const [upcomingExpanded, setUpcomingExpanded] = useState(false);

  if (loading) {
    return (
      <section className={styles.queueCard} aria-label="Tournament queue loading">
        <p className={styles.statusMessage}>Loading season bracket...</p>
      </section>
    );
  }

  if (error) {
    return (
      <section className={styles.queueCard} aria-label="Tournament queue error">
        <p className={styles.errorMessage} role="alert">
          {error}
        </p>
      </section>
    );
  }

  if (!season || season.fixtures.length === 0) {
    return (
      <section className={styles.queueCard} aria-label="Tournament queue">
        <p className={styles.statusMessage}>No tournament fixtures scheduled yet.</p>
      </section>
    );
  }

  const upcomingList: UpcomingTournament[] =
    upcoming && upcoming.length > 0
      ? upcoming
      : Array.from({ length: 4 }, (_, idx) => {
          const seasonNumber = season.seasonNumber + idx + 1;
          return {
            id: `ipl-2027-s${seasonNumber}`,
            seasonNumber,
            seasonLabel: `Season ${seasonNumber}`,
            status: "upcoming",
            format: "T5 Knockout",
            teamsCount: 8,
            fixturesCount: 7,
          };
        });

  const seasonQueuedCount = season.fixtures.filter((f) =>
    queuedFixtureIds.includes(f.id),
  ).length;
  const upcomingQueuedCount = Math.max(0, queuedFixtureIds.length - seasonQueuedCount);

  return (
    <section className={styles.queueCard} aria-label="Tournament watch and queue controls">
      <div className={styles.queueHeader}>
        <div className={styles.queueHeadingWrap}>
          <h2 className={styles.queueTitle}>{season.seasonLabel}</h2>
          <p className={styles.queueSubtitle}>
            {isFollowingTournament
              ? `Following ${seasonQueuedCount} match${seasonQueuedCount === 1 ? "" : "es"} in this season${
                  upcomingQueuedCount > 0 ? ` · ${upcomingQueuedCount} upcoming queued` : ""
                }`
              : upcomingQueuedCount > 0
                ? `${upcomingQueuedCount} upcoming match${upcomingQueuedCount === 1 ? "" : "es"} queued · feed pauses between seasons`
                : "Watch a single match or follow the season"}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={isFollowingTournament}
          className={`${styles.followSwitch} ${
            isFollowingTournament ? styles.followSwitchActive : ""
          }`}
          onClick={onToggleFollowTournament}
        >
          <span
            className={`${styles.switchDot} ${
              isFollowingTournament ? styles.switchDotActive : ""
            }`}
            aria-hidden="true"
          />
          {isFollowingTournament ? "Following season" : "Follow this tournament"}
        </button>
      </div>

      <div className={styles.fixtureStrip} role="list" aria-label="Season fixtures">
        {season.fixtures.map((fixture) => {
          const isQueued = queuedFixtureIds.includes(fixture.id);
          const isWatched = watchedFixtureId === fixture.id;
          const canWatch =
            fixture.status === "live" ||
            (fixture.status === "completed" && fixture.cycle !== null);
          const canQueue = fixture.status !== "completed";

          return (
            <div
              key={fixture.id}
              role="listitem"
              className={`${styles.fixtureChip} ${
                isWatched ? styles.fixtureChipWatched : ""
              } ${isQueued ? styles.fixtureChipQueued : ""}`}
            >
              <div className={styles.fixtureChipTop}>
                <span className={styles.fixtureRound}>{fixtureLabel(fixture)}</span>
                <span
                  className={`${styles.fixtureStatus} ${
                    fixture.status === "live" ? styles.fixtureStatusLive : ""
                  }`}
                >
                  {fixture.status === "live" && (
                    <span className={styles.livePulseDot} aria-hidden="true" />
                  )}
                  {fixture.status === "live"
                    ? "LIVE"
                    : fixture.status === "completed"
                      ? "DONE"
                      : "NEXT"}
                </span>
              </div>

              <div className={styles.fixtureTeams}>
                <TeamLogo team={fixture.teamA.shortName} size="sm" />
                <span>{fixture.teamA.shortName}</span>
                <span className={styles.vsText}>vs</span>
                <span>{fixture.teamB.shortName}</span>
                <TeamLogo team={fixture.teamB.shortName} size="sm" />
              </div>

              <div className={styles.fixtureActions}>
                {canWatch && (
                  <button
                    type="button"
                    className={`${styles.chipBtn} ${
                      isWatched ? styles.chipBtnWatched : ""
                    }`}
                    aria-pressed={isWatched}
                    aria-label={`Watch ${fixtureLabel(fixture)} ${fixture.teamA.shortName} versus ${fixture.teamB.shortName}`}
                    onClick={() => onWatchFixture(fixture)}
                  >
                    {isWatched ? "Watching" : "Watch"}
                  </button>
                )}
                {canQueue && (
                  <button
                    type="button"
                    className={`${styles.chipBtn} ${
                      isQueued ? styles.chipBtnQueued : ""
                    }`}
                    aria-pressed={isQueued}
                    aria-label={`${isQueued ? "Remove" : "Queue"} ${fixtureLabel(fixture)} ${fixture.teamA.shortName} versus ${fixture.teamB.shortName}`}
                    onClick={() => onToggleFixtureQueue(fixture.id, season.id)}
                  >
                    {isQueued ? "Queued" : "Queue"}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className={styles.upcomingSection} aria-label="Upcoming tournaments">
        <button
          type="button"
          className={styles.upcomingToggle}
          aria-expanded={upcomingExpanded}
          aria-controls="upcoming-seasons-list"
          onClick={() => setUpcomingExpanded((prev) => !prev)}
        >
          <span className={styles.upcomingToggleLeft}>
            <span className={styles.upcomingHeading}>
              Upcoming Tournaments (Next {upcomingList.length})
            </span>
            {upcomingQueuedCount > 0 && (
              <span className={styles.upcomingQueuedBadge}>
                {upcomingQueuedCount} queued
              </span>
            )}
          </span>
          <span className={styles.upcomingTogglePill}>
            {upcomingExpanded ? "Hide" : "Show"}
          </span>
        </button>

        {upcomingExpanded && (
          <div
            id="upcoming-seasons-list"
            className={styles.upcomingList}
            role="list"
            aria-label="Upcoming tournament seasons"
          >
            {upcomingList.map((nextSeason, idx) => {
              const fixtures = nextSeason.fixtures ?? [];
              const queuedInNext = fixtures.filter((f) => queuedFixtureIds.includes(f.id)).length;
              return (
                <div key={nextSeason.id} role="listitem" className={styles.upcomingSeasonCard}>
                  <div className={styles.upcomingSeasonHead}>
                    <span className={styles.fixtureRound}>
                      {nextSeason.seasonLabel}
                      {queuedInNext > 0 ? ` · ${queuedInNext} queued` : ""}
                    </span>
                    <span className={`${styles.fixtureStatus} ${styles.fixtureStatusUpcoming}`}>
                      {idx === 0 ? "UP NEXT" : "UPCOMING"}
                    </span>
                  </div>
                  {fixtures.length > 0 ? (
                    <div
                      className={styles.upcomingQfGrid}
                      aria-label={`${nextSeason.seasonLabel} matchups`}
                    >
                      {fixtures.map((fixture) => {
                        const isQueued = queuedFixtureIds.includes(fixture.id);
                        const label = fixtureLabel(fixture);
                        return (
                          <div
                            key={fixture.id}
                            className={`${styles.upcomingQfRow} ${
                              isQueued ? styles.upcomingQfRowQueued : ""
                            }`}
                          >
                            <div
                              className={styles.upcomingQfMatchup}
                              title={`${label}: ${fixture.teamA.name} vs ${fixture.teamB.name}`}
                            >
                              <TeamLogo team={fixture.teamA.shortName} size="sm" />
                              <span className={styles.upcomingQfLabel}>
                                {fixture.teamA.shortName}
                                <span className={styles.vsText}> vs </span>
                                {fixture.teamB.shortName}
                              </span>
                              <TeamLogo team={fixture.teamB.shortName} size="sm" />
                            </div>
                            <button
                              type="button"
                              className={`${styles.chipBtn} ${styles.qfQueueBtn} ${
                                isQueued ? styles.chipBtnQueued : ""
                              }`}
                              aria-pressed={isQueued}
                              aria-label={`${isQueued ? "Remove" : "Queue"} ${nextSeason.seasonLabel} ${label} ${fixture.teamA.shortName} versus ${fixture.teamB.shortName}`}
                              onClick={() => onToggleFixtureQueue(fixture.id, nextSeason.id)}
                            >
                              {isQueued ? "Queued" : "Queue"}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className={styles.upcomingMeta}>
                      {nextSeason.format} · {nextSeason.teamsCount} teams · {nextSeason.fixturesCount} matches
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
