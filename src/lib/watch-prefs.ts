export const WATCH_PREFS_STORAGE_KEY = "krikbuzz.watchPrefs.v1";

export type WatchMode = "watch" | "tournament";

export interface WatchPrefs {
  mode: WatchMode;
  tournamentId: string | null;
  watchedCycle: number | null;
  watchedFixtureId: string | null;
  lastSeq: number;
  queuedFixtureIds: string[];
}

export interface FixtureLite {
  id: string;
  tournamentId: string;
  status: "scheduled" | "live" | "completed";
  cycle: number | null;
}

export function createDefaultWatchPrefs(): WatchPrefs {
  return {
    mode: "watch",
    tournamentId: null,
    watchedCycle: null,
    watchedFixtureId: null,
    lastSeq: 0,
    queuedFixtureIds: [],
  };
}

export function loadWatchPrefs(
  storage?: Pick<Storage, "getItem"> | null,
): WatchPrefs {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== "undefined"
        ? window.localStorage
        : null;

  if (!target) return createDefaultWatchPrefs();

  try {
    const raw = target.getItem(WATCH_PREFS_STORAGE_KEY);
    if (!raw) return createDefaultWatchPrefs();
    const parsed = JSON.parse(raw) as Partial<WatchPrefs>;
    return {
      mode: parsed.mode === "tournament" ? "tournament" : "watch",
      tournamentId:
        typeof parsed.tournamentId === "string" ? parsed.tournamentId : null,
      watchedCycle:
        typeof parsed.watchedCycle === "number" &&
        Number.isInteger(parsed.watchedCycle) &&
        parsed.watchedCycle >= 1
          ? parsed.watchedCycle
          : null,
      watchedFixtureId:
        typeof parsed.watchedFixtureId === "string" ? parsed.watchedFixtureId : null,
      lastSeq:
        typeof parsed.lastSeq === "number" &&
        Number.isInteger(parsed.lastSeq) &&
        parsed.lastSeq >= 0
          ? parsed.lastSeq
          : 0,
      queuedFixtureIds: Array.isArray(parsed.queuedFixtureIds)
        ? parsed.queuedFixtureIds.filter((id): id is string => typeof id === "string")
        : [],
    };
  } catch {
    return createDefaultWatchPrefs();
  }
}

export function saveWatchPrefs(
  prefs: WatchPrefs,
  storage?: Pick<Storage, "setItem"> | null,
): void {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== "undefined"
        ? window.localStorage
        : null;

  if (!target) return;
  try {
    target.setItem(WATCH_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota / private-mode write failures
  }
}

function seasonNumberFromTournamentId(tournamentId: string | null): number | null {
  if (!tournamentId) return null;
  const match = /s(\d+)$/.exec(tournamentId);
  return match ? Number(match[1]) : null;
}

function seasonNumberFromFixtureId(fixtureId: string): number | null {
  const match = /^s(\d+)-/.exec(fixtureId);
  return match ? Number(match[1]) : null;
}

export function fixtureBelongsToTournament(fixtureId: string, tournamentId: string): boolean {
  const tNum = seasonNumberFromTournamentId(tournamentId);
  const fNum = seasonNumberFromFixtureId(fixtureId);
  if (tNum !== null && fNum !== null) return fNum === tNum;
  return fNum === null;
}

function isFutureSeasonFixture(fixtureId: string, referenceTournamentId: string | null): boolean {
  const fNum = seasonNumberFromFixtureId(fixtureId);
  const tNum = seasonNumberFromTournamentId(referenceTournamentId);
  return fNum !== null && tNum !== null && fNum > tNum;
}

/**
 * Toggles "Follow this tournament":
 * - When turned ON, unions all remaining (non-completed) fixtures in that season into the queue.
 * - When turned OFF, removes only that season's fixtures while keeping upcoming-season picks.
 */
export function toggleFollowTournament(
  prefs: WatchPrefs,
  tournamentId: string,
  fixtures: FixtureLite[],
): WatchPrefs {
  const isCurrentlyFollowing =
    prefs.mode === "tournament" &&
    prefs.tournamentId === tournamentId &&
    prefs.queuedFixtureIds.some((id) => fixtureBelongsToTournament(id, tournamentId));

  if (isCurrentlyFollowing) {
    const remainingOther = prefs.queuedFixtureIds.filter(
      (id) => !fixtureBelongsToTournament(id, tournamentId),
    );
    return {
      ...prefs,
      mode: remainingOther.length > 0 ? "tournament" : "watch",
      tournamentId: remainingOther.length > 0 ? null : prefs.tournamentId,
      queuedFixtureIds: remainingOther,
    };
  }

  const remaining = fixtures
    .filter((f) => f.tournamentId === tournamentId && f.status !== "completed")
    .map((f) => f.id);
  const nextQueue = Array.from(
    new Set([
      ...prefs.queuedFixtureIds.filter((id) => !fixtureBelongsToTournament(id, tournamentId)),
      ...remaining,
    ]),
  );

  return {
    ...prefs,
    mode: nextQueue.length > 0 ? "tournament" : "watch",
    tournamentId: remaining.length > 0 ? tournamentId : prefs.tournamentId,
    queuedFixtureIds: nextQueue,
  };
}

/**
 * Toggles a single fixture in the fan's queue across current or upcoming seasons.
 * Never wipes queued fixtures belonging to other seasons.
 */
export function toggleFixtureInQueue(
  prefs: WatchPrefs,
  tournamentId: string,
  fixtureId: string,
): WatchPrefs {
  const exists = prefs.queuedFixtureIds.includes(fixtureId);
  const nextQueue = exists
    ? prefs.queuedFixtureIds.filter((id) => id !== fixtureId)
    : [...prefs.queuedFixtureIds, fixtureId];

  const hasCurrentSeasonPick =
    prefs.tournamentId !== null &&
    nextQueue.some((id) => fixtureBelongsToTournament(id, prefs.tournamentId!));
  const nextTournamentId =
    prefs.tournamentId === null
      ? tournamentId
      : hasCurrentSeasonPick || !exists
        ? prefs.tournamentId
        : nextQueue.length === 0
          ? prefs.tournamentId
          : null;

  return {
    ...prefs,
    mode: nextQueue.length > 0 ? "tournament" : "watch",
    tournamentId: nextTournamentId,
    queuedFixtureIds: nextQueue,
  };
}

export function watchSingleMatch(
  prefs: WatchPrefs,
  ctx: {
    tournamentId: string | null;
    cycle: number;
    fixtureId: string | null;
    lastSeq: number;
  },
): WatchPrefs {
  const keptFutureQueue = prefs.queuedFixtureIds.filter((id) =>
    ctx.tournamentId ? isFutureSeasonFixture(id, ctx.tournamentId) : false,
  );
  return {
    ...prefs,
    mode: "watch",
    tournamentId: ctx.tournamentId,
    watchedCycle: ctx.cycle,
    watchedFixtureId: ctx.fixtureId,
    lastSeq: Math.max(0, ctx.lastSeq),
    queuedFixtureIds: keptFutureQueue,
  };
}

export function recordBallProgress(
  prefs: WatchPrefs,
  ball: { cycle: number; seq: number },
): WatchPrefs {
  if (prefs.watchedCycle !== null && prefs.watchedCycle !== ball.cycle) {
    return prefs;
  }
  if (ball.seq <= prefs.lastSeq) {
    return prefs;
  }
  return {
    ...prefs,
    watchedCycle: ball.cycle,
    lastSeq: ball.seq,
  };
}

export function shouldFollowFixture(
  prefs: WatchPrefs,
  next: { tournamentId: string | null; fixtureId: string | null },
): boolean {
  if (!next.fixtureId) return false;
  return prefs.queuedFixtureIds.includes(next.fixtureId);
}

/**
 * Resolves what should happen when the live `demo` stream rolls over to a new match cycle.
 * Never auto-follows an entire new season, but keeps manually queued future-season fixtures
 * so the feed pauses across skipped seasons and wakes up when a queued match starts.
 */
export function advanceOnMatchReset(
  prefs: WatchPrefs,
  next: {
    tournamentId: string | null;
    fixtureId: string | null;
    cycle: number;
    lastSeq?: number;
  },
): { prefs: WatchPrefs; switched: boolean; seasonEnded: boolean } {
  const seasonChanged = Boolean(
    prefs.tournamentId && next.tournamentId && next.tournamentId !== prefs.tournamentId,
  );
  const prunedQueue = seasonChanged
    ? prefs.queuedFixtureIds.filter((id) => !fixtureBelongsToTournament(id, prefs.tournamentId!))
    : prefs.queuedFixtureIds;

  if (shouldFollowFixture(prefs, next)) {
    return {
      prefs: {
        ...prefs,
        mode: prunedQueue.length > 0 ? "tournament" : prefs.mode,
        tournamentId: seasonChanged ? null : prefs.tournamentId,
        queuedFixtureIds: prunedQueue,
        watchedCycle: next.cycle,
        watchedFixtureId: next.fixtureId,
        lastSeq: next.lastSeq ?? prefs.lastSeq,
      },
      switched: true,
      seasonEnded: false,
    };
  }

  if (seasonChanged) {
    return {
      prefs: {
        ...prefs,
        mode: prunedQueue.length > 0 ? "tournament" : "watch",
        tournamentId: null,
        queuedFixtureIds: prunedQueue,
      },
      switched: false,
      seasonEnded: true,
    };
  }

  return {
    prefs,
    switched: false,
    seasonEnded: false,
  };
}
