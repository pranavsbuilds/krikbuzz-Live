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

/**
 * Toggles "Follow this tournament":
 * - When turned ON, selects all remaining (non-completed) fixtures in that season.
 * - When turned OFF, returns to single-match watch mode and clears the queue.
 */
export function toggleFollowTournament(
  prefs: WatchPrefs,
  tournamentId: string,
  fixtures: FixtureLite[],
): WatchPrefs {
  const isCurrentlyFollowing =
    prefs.mode === "tournament" && prefs.tournamentId === tournamentId;

  if (isCurrentlyFollowing) {
    return {
      ...prefs,
      mode: "watch",
      queuedFixtureIds: [],
    };
  }

  const remaining = fixtures
    .filter((f) => f.tournamentId === tournamentId && f.status !== "completed")
    .map((f) => f.id);

  return {
    ...prefs,
    mode: remaining.length > 0 ? "tournament" : "watch",
    tournamentId,
    queuedFixtureIds: remaining,
  };
}

/**
 * Toggles a single fixture in the fan's season queue.
 * Unchecking the last remaining fixture drops cleanly back to single-match watch mode.
 */
export function toggleFixtureInQueue(
  prefs: WatchPrefs,
  tournamentId: string,
  fixtureId: string,
): WatchPrefs {
  const baseQueue =
    prefs.tournamentId === tournamentId ? prefs.queuedFixtureIds : [];
  const exists = baseQueue.includes(fixtureId);
  const nextQueue = exists
    ? baseQueue.filter((id) => id !== fixtureId)
    : [...baseQueue, fixtureId];

  return {
    ...prefs,
    mode: nextQueue.length > 0 ? "tournament" : "watch",
    tournamentId,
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
  return {
    ...prefs,
    mode: "watch",
    tournamentId: ctx.tournamentId,
    watchedCycle: ctx.cycle,
    watchedFixtureId: ctx.fixtureId,
    lastSeq: Math.max(0, ctx.lastSeq),
    queuedFixtureIds: [],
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
  if (prefs.mode !== "tournament") return false;
  if (!prefs.tournamentId || next.tournamentId !== prefs.tournamentId) return false;
  if (!next.fixtureId) return false;
  return prefs.queuedFixtureIds.includes(next.fixtureId);
}

/**
 * Resolves what should happen when the live `demo` stream rolls over to a new match cycle.
 * Never auto-jumps into a new season when following only the current tournament.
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
  if (
    prefs.tournamentId &&
    next.tournamentId &&
    next.tournamentId !== prefs.tournamentId
  ) {
    return {
      prefs: {
        ...prefs,
        mode: "watch",
        queuedFixtureIds: [],
      },
      switched: false,
      seasonEnded: true,
    };
  }

  if (shouldFollowFixture(prefs, next)) {
    return {
      prefs: {
        ...prefs,
        watchedCycle: next.cycle,
        watchedFixtureId: next.fixtureId,
        lastSeq: next.lastSeq ?? prefs.lastSeq,
      },
      switched: true,
      seasonEnded: false,
    };
  }

  return {
    prefs,
    switched: false,
    seasonEnded: false,
  };
}
