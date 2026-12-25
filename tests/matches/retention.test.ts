import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { MIGRATION_SQL } from "../../src/server/db/migrations.js";
import { DEMO_MATCH_ID, seedDemoMatch } from "../../src/server/db/seed.js";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";
import { PgMatchStore } from "../../src/server/modules/matches/pg-store.js";
import { SimulatorService } from "../../src/server/modules/simulator/index.js";
import type {
  FixtureRecord,
  TournamentRecord,
} from "../../src/server/modules/simulator/tournament.js";

function makeTournament(
  seasonNumber: number,
  status: "live" | "completed",
  completedAt: string | null,
): TournamentRecord {
  return {
    id: `ipl-2027-s${seasonNumber}`,
    seasonNumber,
    seasonLabel: `Season ${seasonNumber}`,
    status,
    championTeamId: status === "completed" ? "csk" : null,
    championTeamName: status === "completed" ? "CSK" : null,
    createdAt: `2026-12-${String(10 + seasonNumber).padStart(2, "0")}T00:00:00.000Z`,
    completedAt,
  };
}

function makeFixture(
  seasonNumber: number,
  cycle: number | null,
  slot = 1,
): FixtureRecord {
  return {
    id: `s${seasonNumber}-final-${slot}`,
    tournamentId: `ipl-2027-s${seasonNumber}`,
    round: "FINAL",
    slot,
    teamAId: "csk",
    teamBId: "mi",
    status: "completed",
    toss: null,
    winnerTeamId: "csk",
    resultSummary: "CSK won by 10 runs",
    innings1: null,
    innings2: null,
    simulatedFast: cycle === null,
    cycle,
    completedAt: "2026-12-20T00:00:00.000Z",
  };
}

async function seedBall(store: MemoryMatchStore, cycle: number, overNum = 0) {
  return store.withTransaction((tx) =>
    tx.insertBall(DEMO_MATCH_ID, {
      cycle,
      innings: 1,
      overNum,
      ballInOver: 1,
      isLegal: true,
      runsOffBat: 1,
      extrasType: null,
      extrasRuns: 0,
      totalRuns: 1,
      isWicket: false,
      dismissalType: null,
      batterId: "csk-01",
      batterName: "Ruturaj Gaikwad",
      nonStrikerId: "csk-02",
      bowlerId: "mi-07",
      bowlerName: "Jasprit Bumrah",
      dismissedId: null,
    }),
  );
}

describe("M1: Schema index cleanup", () => {
  it("removes duplicate idx_balls_match_seq, drops it if present, and indexes tournament_fixtures.cycle", () => {
    expect(MIGRATION_SQL).not.toContain("CREATE INDEX IF NOT EXISTS idx_balls_match_seq");
    expect(MIGRATION_SQL).toContain("DROP INDEX IF EXISTS idx_balls_match_seq;");
    expect(MIGRATION_SQL).toContain("UNIQUE (match_id, seq)");
    expect(MIGRATION_SQL).toContain("idx_balls_match_cycle_innings");
    const normalized = MIGRATION_SQL.replace(/\s+/g, " ");
    expect(normalized).toContain(
      "CREATE INDEX IF NOT EXISTS idx_tournament_fixtures_cycle ON tournament_fixtures (cycle) WHERE cycle IS NOT NULL",
    );
  });
});

describe("M1: MemoryMatchStore retention, bounded replay & cycle lookups", () => {
  it("prunes oldest completed tournaments atomically, handles null cycles, and preserves lastSeq", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);

    // Replace active match tournament reference with live Season 4
    const liveMatch = (await store.getMatch(DEMO_MATCH_ID))!;
    liveMatch.tournamentId = "ipl-2027-s4";
    liveMatch.cycle = 4;
    await store.upsertMatch(liveMatch);

    await store.upsertTournament(
      makeTournament(1, "completed", "2026-12-21T00:00:00.000Z"),
      [makeFixture(1, null, 1), makeFixture(1, 1, 2)],
    );
    await store.upsertTournament(
      makeTournament(2, "completed", "2026-12-22T00:00:00.000Z"),
      [makeFixture(2, 2)],
    );
    await store.upsertTournament(
      makeTournament(3, "completed", "2026-12-23T00:00:00.000Z"),
      [makeFixture(3, 3)],
    );
    await store.upsertTournament(makeTournament(4, "live", null), [makeFixture(4, 4)]);

    await seedBall(store, 1); // seq 1
    await seedBall(store, 2); // seq 2
    await seedBall(store, 3); // seq 3
    await seedBall(store, 4); // seq 4

    await store.withTransaction(async (tx) => {
      await tx.insertPrediction({
        id: "p1",
        matchId: DEMO_MATCH_ID,
        cycle: 1,
        userId: "u1",
        userName: "Fan",
        innings: 1,
        overNum: 1,
        bucket: "0-5",
      });
      await tx.insertPrediction({
        id: "p3",
        matchId: DEMO_MATCH_ID,
        cycle: 3,
        userId: "u1",
        userName: "Fan",
        innings: 1,
        overNum: 1,
        bucket: "6-10",
      });
    });

    // Keep latest 1 completed tournament (Season 3) + live Season 4 -> prunes Seasons 1 & 2
    const pruned = await store.pruneOldestCompletedTournaments(
      DEMO_MATCH_ID,
      1,
      "ipl-2027-s4",
    );
    expect(pruned).toBe(2);

    expect(await store.getTournamentById("ipl-2027-s1")).toBeNull();
    expect(await store.getTournamentById("ipl-2027-s2")).toBeNull();
    expect(await store.getTournamentById("ipl-2027-s3")).not.toBeNull();
    expect(await store.getTournamentById("ipl-2027-s4")).not.toBeNull();

    expect((await store.getBallsSince(DEMO_MATCH_ID, 0)).map((b) => b.seq)).toEqual([3, 4]);
    expect(await store.getUserPredictions(DEMO_MATCH_ID, 1, "u1")).toHaveLength(0);
    expect(await store.getUserPredictions(DEMO_MATCH_ID, 3, "u1")).toHaveLength(1);
    expect((await store.getMatch(DEMO_MATCH_ID))?.lastSeq).toBe(4);
  });

  it("supports bounded getBallsSince, getBallsSinceBounded, getCycleBalls, and getFixtureByCycle", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);

    for (let i = 1; i <= 5; i++) {
      await seedBall(store, i <= 3 ? 1 : 2);
    }

    const capped = await store.getBallsSince(DEMO_MATCH_ID, 0, 2);
    expect(capped.map((b) => b.seq)).toEqual([4, 5]);

    const bounded = await store.getBallsSinceBounded(DEMO_MATCH_ID, 0, 3);
    expect(bounded.truncated).toBe(true);
    expect(bounded.skippedToSeq).toBe(2);
    expect(bounded.balls.map((b) => b.seq)).toEqual([3, 4, 5]);

    const exact = await store.getBallsSinceBounded(DEMO_MATCH_ID, 2, 3);
    expect(exact.truncated).toBe(false);
    expect(exact.skippedToSeq).toBeNull();
    expect(exact.balls.map((b) => b.seq)).toEqual([3, 4, 5]);

    const cycle1 = await store.getCycleBalls(DEMO_MATCH_ID, 1, undefined, 1);
    expect(cycle1.map((b) => b.seq)).toEqual([2, 3]);

    const cycle1Inn1 = await store.getCycleBalls(DEMO_MATCH_ID, 1, 1, 1);
    expect(cycle1Inn1.map((b) => b.seq)).toEqual([2, 3]);

    const cycle1Inn2 = await store.getCycleBalls(DEMO_MATCH_ID, 1, 2, 0);
    expect(cycle1Inn2).toHaveLength(0);

    const fixture = await store.getFixtureByCycle(1);
    expect(fixture?.round).toBe("FINAL");
  });
});

describe("M1: PgMatchStore tournament pruning & bounded query SQL", () => {
  it("runs atomic DELETE queries across balls, predictions, and tournaments with FK exclusion guard", async () => {
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const client = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        queries.push({ sql: sql.trim(), params });
        if (sql.includes("SELECT id FROM tournaments")) {
          return { rows: [{ id: "ipl-2027-s1" }, { id: "ipl-2027-s2" }], rowCount: 2 };
        }
        if (sql.includes("SELECT DISTINCT cycle")) {
          return { rows: [{ cycle: 1 }], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      }),
      release: vi.fn(),
    } as unknown as PoolClient;
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;

    const pgStore = new PgMatchStore(pool);
    const pruned = await pgStore.pruneOldestCompletedTournaments("demo", 1, "ipl-2027-s3");

    expect(pruned).toBe(1);
    expect(queries[0].sql).toBe("BEGIN");
    const selectSql = queries[1].sql.replace(/\s+/g, " ");
    expect(selectSql).toContain(
      "AND id NOT IN ( SELECT tournament_id FROM matches WHERE tournament_id IS NOT NULL )",
    );
    expect(queries.some((q) => q.sql.includes("DELETE FROM balls") && q.params?.[1]?.toString() === "1")).toBe(true);
    expect(queries.some((q) => q.sql.includes("DELETE FROM predictions"))).toBe(true);
    expect(queries.some((q) => q.sql.includes("DELETE FROM tournaments"))).toBe(true);
    expect(queries[queries.length - 1].sql).toBe("COMMIT");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("parameterizes getCycleBalls cleanly with optional innings and sinceSeq", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const pgStore = new PgMatchStore({ query } as unknown as Pool);

    await pgStore.getCycleBalls("demo", 2, undefined, 15);
    expect(query).toHaveBeenLastCalledWith(
      "SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 AND seq > $3 ORDER BY seq ASC",
      ["demo", 2, 15],
    );

    await pgStore.getCycleBalls("demo", 2, 2, 20);
    expect(query).toHaveBeenLastCalledWith(
      "SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND seq > $4 ORDER BY seq ASC",
      ["demo", 2, 2, 20],
    );
  });

  it("queries latest limit+1 rows DESC and sorts ASC in getBallsSinceBounded", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const pgStore = new PgMatchStore({ query } as unknown as Pool);

    const res = await pgStore.getBallsSinceBounded("demo", 10, 500);
    expect(res).toEqual({ balls: [], truncated: false, skippedToSeq: null });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("ORDER BY seq DESC"), [
      "demo",
      10,
      501,
    ]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("ORDER BY seq ASC"), [
      "demo",
      10,
      501,
    ]);
  });
});

describe("M1: SimulatorService invokes tournament pruning on new-season rollover", () => {
  it("prunes oldest completed tournament when Season 1 rolls into Season 2", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const pruneSpy = vi.spyOn(store, "pruneOldestCompletedTournaments");

    const service = new SimulatorService({
      store,
      broadcast: () => undefined,
      commentaryGenerator: async () => ({ commentary: "Line", source: "fallback" }),
      tournamentRetentionCount: 1,
      defaultPreOverPauseTicks: 0,
    });

    // Complete Season 1 FINAL -> transition to inn2 -> win inn2 -> rollover into Season 2
    for (let i = 0; i < 10; i++) await service.stepMatch(DEMO_MATCH_ID, "wicket");
    await service.stepMatch(DEMO_MATCH_ID, "dot");
    await service.stepMatch(DEMO_MATCH_ID, "4");
    await service.stepMatch(DEMO_MATCH_ID, "dot");
    await service.flushCommentary();
    await new Promise((r) => setTimeout(r, 20));

    expect(pruneSpy).toHaveBeenCalledWith(DEMO_MATCH_ID, 1, "ipl-2027-s2");
    const match = await store.getMatch(DEMO_MATCH_ID);
    expect(match?.tournamentId).toBe("ipl-2027-s2");
    expect(match?.lastSeq).toBe(11);
  });
});
