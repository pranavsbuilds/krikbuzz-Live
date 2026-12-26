"use client";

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
  if (loading) {
    return (
      <section className="card" aria-label="Tournament queue loading">
        <p className="muted">Loading season bracket...</p>
      </section>
    );
  }

  if (error) {
    return (
      <section className="card" aria-label="Tournament queue error">
        <p className="muted" role="alert">
          {error}
        </p>
      </section>
    );
  }

  if (!season || season.fixtures.length === 0) {
    return (
      <section className="card" aria-label="Tournament queue">
        <p className="muted">No tournament fixtures scheduled yet.</p>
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
    <section className="card queue-card" aria-label="Tournament watch and queue controls">
      <div className="queue-header">
        <div>
          <h2 className="queue-title">{season.seasonLabel}</h2>
          <p className="muted" style={{ fontSize: "0.78rem" }}>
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
          className={isFollowingTournament ? "pill-btn pill-btn-active" : "pill-btn"}
          onClick={onToggleFollowTournament}
        >
          {isFollowingTournament ? "Following season" : "Follow this tournament"}
        </button>
      </div>

      <div className="fixture-strip" role="list" aria-label="Season fixtures">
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
              className={`fixture-chip ${isWatched ? "fixture-chip-watched" : ""} ${
                isQueued ? "fixture-chip-queued" : ""
              }`}
            >
              <div className="fixture-chip-top">
                <span className="fixture-round">{fixtureLabel(fixture)}</span>
                <span
                  className={
                    fixture.status === "live"
                      ? "fixture-status fixture-status-live"
                      : "fixture-status"
                  }
                >
                  {fixture.status === "live"
                    ? "LIVE"
                    : fixture.status === "completed"
                      ? "DONE"
                      : "NEXT"}
                </span>
              </div>
              <div className="fixture-teams">
                {fixture.teamA.shortName} vs {fixture.teamB.shortName}
              </div>
              <div className="fixture-actions">
                {canWatch && (
                  <button
                    type="button"
                    className={isWatched ? "mini-btn mini-btn-accent" : "mini-btn"}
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
                    className={isQueued ? "mini-btn mini-btn-active" : "mini-btn"}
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

      <div className="upcoming-section" aria-label="Upcoming tournaments">
        <h3 className="upcoming-heading">Upcoming Tournaments (Next {upcomingList.length})</h3>
        <div className="upcoming-list" role="list" aria-label="Upcoming tournament seasons">
          {upcomingList.map((nextSeason, idx) => {
            const fixtures = nextSeason.fixtures ?? [];
            const queuedInNext = fixtures.filter((f) => queuedFixtureIds.includes(f.id)).length;
            return (
              <div key={nextSeason.id} role="listitem" className="upcoming-season-card">
                <div className="upcoming-season-head">
                  <span className="fixture-round">
                    {nextSeason.seasonLabel}
                    {queuedInNext > 0 ? ` · ${queuedInNext} queued` : ""}
                  </span>
                  <span className="fixture-status fixture-status-upcoming">
                    {idx === 0 ? "UP NEXT" : "UPCOMING"}
                  </span>
                </div>
                {fixtures.length > 0 ? (
                  <div className="upcoming-qf-grid" aria-label={`${nextSeason.seasonLabel} matchups`}>
                    {fixtures.map((fixture) => {
                      const isQueued = queuedFixtureIds.includes(fixture.id);
                      const label = fixtureLabel(fixture);
                      return (
                        <div
                          key={fixture.id}
                          className={`upcoming-qf-row ${isQueued ? "upcoming-qf-row-queued" : ""}`}
                        >
                          <span className="upcoming-qf-label" title={`${label}: ${fixture.teamA.name} vs ${fixture.teamB.name}`}>
                            {label} · {fixture.teamA.shortName} vs {fixture.teamB.shortName}
                          </span>
                          <button
                            type="button"
                            className={isQueued ? "mini-btn mini-btn-active" : "mini-btn"}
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
                  <p className="muted" style={{ fontSize: "0.72rem", margin: 0 }}>
                    {nextSeason.format} · {nextSeason.teamsCount} teams · {nextSeason.fixturesCount} matches
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
