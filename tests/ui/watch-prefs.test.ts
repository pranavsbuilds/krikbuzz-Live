import { describe, expect, it } from "vitest";
import {
  advanceOnMatchReset,
  createDefaultWatchPrefs,
  loadWatchPrefs,
  recordBallProgress,
  saveWatchPrefs,
  toggleFixtureInQueue,
  toggleFollowTournament,
  watchSingleMatch,
  type FixtureLite,
} from "../../src/lib/watch-prefs.js";

const SEASON_1_FIXTURES: FixtureLite[] = [
  { id: "s1-qf-1", tournamentId: "ipl-2027-s1", status: "completed", cycle: 1 },
  { id: "s1-qf-2", tournamentId: "ipl-2027-s1", status: "live", cycle: 2 },
  { id: "s1-sf-1", tournamentId: "ipl-2027-s1", status: "scheduled", cycle: null },
  { id: "s1-final-1", tournamentId: "ipl-2027-s1", status: "scheduled", cycle: null },
];

describe("M3: watch-prefs helpers", () => {
  it("toggles Follow this tournament on (remaining fixtures only) and off", () => {
    const initial = createDefaultWatchPrefs();
    const following = toggleFollowTournament(initial, "ipl-2027-s1", SEASON_1_FIXTURES);
    expect(following.mode).toBe("tournament");
    expect(following.tournamentId).toBe("ipl-2027-s1");
    expect(following.queuedFixtureIds).toEqual(["s1-qf-2", "s1-sf-1", "s1-final-1"]);

    const stopped = toggleFollowTournament(following, "ipl-2027-s1", SEASON_1_FIXTURES);
    expect(stopped.mode).toBe("watch");
    expect(stopped.queuedFixtureIds).toEqual([]);
  });

  it("lets fan customize queue by unchecking individual fixtures and drops to watch when empty", () => {
    let prefs = toggleFollowTournament(
      createDefaultWatchPrefs(),
      "ipl-2027-s1",
      SEASON_1_FIXTURES,
    );
    // Skip SF1
    prefs = toggleFixtureInQueue(prefs, "ipl-2027-s1", "s1-sf-1");
    expect(prefs.mode).toBe("tournament");
    expect(prefs.queuedFixtureIds).toEqual(["s1-qf-2", "s1-final-1"]);

    // Unchecking SF1 leaves QF2 and FINAL; skipping SF1 on rollover does not switch
    const skipResult = advanceOnMatchReset(prefs, {
      tournamentId: "ipl-2027-s1",
      fixtureId: "s1-sf-1",
      cycle: 3,
    });
    expect(skipResult.switched).toBe(false);
    expect(skipResult.seasonEnded).toBe(false);

    // Unchecking remaining fixtures returns to watch mode
    prefs = toggleFixtureInQueue(prefs, "ipl-2027-s1", "s1-qf-2");
    prefs = toggleFixtureInQueue(prefs, "ipl-2027-s1", "s1-final-1");
    expect(prefs.mode).toBe("watch");
    expect(prefs.queuedFixtureIds).toEqual([]);
  });

  it("switches to queued fixture in same season and stops cleanly at season end", () => {
    const prefs = toggleFollowTournament(
      watchSingleMatch(createDefaultWatchPrefs(), {
        tournamentId: "ipl-2027-s1",
        cycle: 2,
        fixtureId: "s1-qf-2",
        lastSeq: 120,
      }),
      "ipl-2027-s1",
      SEASON_1_FIXTURES,
    );

    const sameSeason = advanceOnMatchReset(prefs, {
      tournamentId: "ipl-2027-s1",
      fixtureId: "s1-sf-1",
      cycle: 3,
      lastSeq: 121,
    });
    expect(sameSeason.switched).toBe(true);
    expect(sameSeason.seasonEnded).toBe(false);
    expect(sameSeason.prefs.watchedCycle).toBe(3);
    expect(sameSeason.prefs.watchedFixtureId).toBe("s1-sf-1");

    const nextSeason = advanceOnMatchReset(sameSeason.prefs, {
      tournamentId: "ipl-2027-s2",
      fixtureId: "s2-qf-1",
      cycle: 5,
      lastSeq: 300,
    });
    expect(nextSeason.switched).toBe(false);
    expect(nextSeason.seasonEnded).toBe(true);
    expect(nextSeason.prefs.mode).toBe("watch");
    expect(nextSeason.prefs.queuedFixtureIds).toEqual([]);
  });

  it("records ball progress only for watched cycle and safely round-trips storage", () => {
    const base = watchSingleMatch(createDefaultWatchPrefs(), {
      tournamentId: "ipl-2027-s1",
      cycle: 2,
      fixtureId: "s1-qf-2",
      lastSeq: 10,
    });

    // Ignores ball from a different cycle
    expect(recordBallProgress(base, { cycle: 3, seq: 99 }).lastSeq).toBe(10);
    // Ignores older/duplicate seq
    expect(recordBallProgress(base, { cycle: 2, seq: 9 }).lastSeq).toBe(10);
    // Advances on newer ball in watched cycle
    const updated = recordBallProgress(base, { cycle: 2, seq: 11 });
    expect(updated.lastSeq).toBe(11);

    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    saveWatchPrefs(updated, storage);
    expect(loadWatchPrefs(storage)).toEqual(updated);

    // Corrupted JSON falls back cleanly
    mem.set("krikbuzz.watchPrefs.v1", "{bad-json");
    expect(loadWatchPrefs(storage)).toEqual(createDefaultWatchPrefs());
  });

  it("preserves queued Season 11 match through Season 9 end and Season 10, then wakes up on Season 11 QF2", () => {
    const s9Fixtures: FixtureLite[] = [
      { id: "s9-qf-4", tournamentId: "ipl-2027-s9", status: "live", cycle: 20 },
      { id: "s9-final-1", tournamentId: "ipl-2027-s9", status: "scheduled", cycle: null },
    ];
    // Following Season 9 AND manually queueing Season 11 QF2
    let prefs = toggleFollowTournament(
      watchSingleMatch(createDefaultWatchPrefs(), {
        tournamentId: "ipl-2027-s9",
        cycle: 20,
        fixtureId: "s9-qf-4",
        lastSeq: 500,
      }),
      "ipl-2027-s9",
      s9Fixtures,
    );
    prefs = toggleFixtureInQueue(prefs, "ipl-2027-s11", "s11-qf-2");
    expect(prefs.tournamentId).toBe("ipl-2027-s9");
    expect(prefs.queuedFixtureIds).toEqual(["s9-qf-4", "s9-final-1", "s11-qf-2"]);

    // Clicking Watch Live on Season 9 drops Season 9 picks but keeps future Season 11 pick
    const singleLive = watchSingleMatch(prefs, {
      tournamentId: "ipl-2027-s9",
      cycle: 20,
      fixtureId: "s9-qf-4",
      lastSeq: 500,
    });
    expect(singleLive.queuedFixtureIds).toEqual(["s11-qf-2"]);

    // Season 9 ends -> Season 10 QF1 starts: Season 9 picks dropped, s11-qf-2 kept, feed paused
    const s10Start = advanceOnMatchReset(prefs, {
      tournamentId: "ipl-2027-s10",
      fixtureId: "s10-qf-1",
      cycle: 25,
      lastSeq: 700,
    });
    expect(s10Start.switched).toBe(false);
    expect(s10Start.seasonEnded).toBe(true);
    expect(s10Start.prefs.tournamentId).toBeNull();
    expect(s10Start.prefs.queuedFixtureIds).toEqual(["s11-qf-2"]);

    // Season 11 QF1 starts: still paused waiting for QF2
    const s11Qf1 = advanceOnMatchReset(s10Start.prefs, {
      tournamentId: "ipl-2027-s11",
      fixtureId: "s11-qf-1",
      cycle: 32,
      lastSeq: 900,
    });
    expect(s11Qf1.switched).toBe(false);
    expect(s11Qf1.seasonEnded).toBe(false);
    expect(s11Qf1.prefs.queuedFixtureIds).toEqual(["s11-qf-2"]);

    // Season 11 QF2 starts: wakes up and switches automatically without falsely following Season 11
    const s11Qf2 = advanceOnMatchReset(s11Qf1.prefs, {
      tournamentId: "ipl-2027-s11",
      fixtureId: "s11-qf-2",
      cycle: 33,
      lastSeq: 950,
    });
    expect(s11Qf2.switched).toBe(true);
    expect(s11Qf2.seasonEnded).toBe(false);
    expect(s11Qf2.prefs.watchedCycle).toBe(33);
    expect(s11Qf2.prefs.watchedFixtureId).toBe("s11-qf-2");
    expect(s11Qf2.prefs.tournamentId).toBeNull();
  });

  it("keeps upcoming-season picks when turning off Follow This Tournament", () => {
    let prefs = toggleFollowTournament(createDefaultWatchPrefs(), "ipl-2027-s1", SEASON_1_FIXTURES);
    prefs = toggleFixtureInQueue(prefs, "ipl-2027-s3", "s3-qf-1");
    prefs = toggleFollowTournament(prefs, "ipl-2027-s1", SEASON_1_FIXTURES);
    expect(prefs.queuedFixtureIds).toEqual(["s3-qf-1"]);
    expect(prefs.tournamentId).toBeNull();
  });
});
