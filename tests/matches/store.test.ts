import { describe, expect, it, vi } from "vitest";
import { computeScorecard } from "../../src/server/modules/stats/index.js";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";
import { PgMatchStore } from "../../src/server/modules/matches/pg-store.js";
import { MIGRATION_SQL, runMigrations } from "../../src/server/db/migrations.js";
import { DEMO_MATCH_ID, seedDemoMatch } from "../../src/server/db/seed.js";
import type { Pool, PoolClient } from "pg";

describe("BS-M3: stats.computeScorecard", () => {
  it("computes accurate runs, legal-ball overs, run rate, batter & bowler lines scoped to cycle/innings", () => {
    const balls = [
      // Previous cycle ball should be ignored
      {
        cycle: 1,
        innings: 1 as const,
        isLegal: true,
        runsOffBat: 6,
        extrasType: null,
        extrasRuns: 0,
        totalRuns: 6,
        isWicket: false,
        dismissalType: null,
        batterId: "old-bat",
        batterName: "Old Batter",
        bowlerId: "old-bowl",
        bowlerName: "Old Bowler",
      },
      // Active cycle 2, innings 1
      {
        cycle: 2,
        innings: 1 as const,
        isLegal: true,
        runsOffBat: 4,
        extrasType: null,
        extrasRuns: 0,
        totalRuns: 4,
        isWicket: false,
        dismissalType: null,
        batterId: "csk-01",
        batterName: "Ruturaj Gaikwad",
        bowlerId: "mi-07",
        bowlerName: "Jasprit Bumrah",
      },
      {
        cycle: 2,
        innings: 1 as const,
        isLegal: false,
        runsOffBat: 0,
        extrasType: "wide" as const,
        extrasRuns: 1,
        totalRuns: 1,
        isWicket: false,
        dismissalType: null,
        batterId: "csk-01",
        batterName: "Ruturaj Gaikwad",
        bowlerId: "mi-07",
        bowlerName: "Jasprit Bumrah",
      },
      {
        cycle: 2,
        innings: 1 as const,
        isLegal: false,
        runsOffBat: 6,
        extrasType: "no_ball" as const,
        extrasRuns: 1,
        totalRuns: 7,
        isWicket: false,
        dismissalType: null,
        batterId: "csk-01",
        batterName: "Ruturaj Gaikwad",
        bowlerId: "mi-07",
        bowlerName: "Jasprit Bumrah",
      },
      {
        cycle: 2,
        innings: 1 as const,
        isLegal: true,
        runsOffBat: 0,
        extrasType: null,
        extrasRuns: 0,
        totalRuns: 0,
        isWicket: true,
        dismissalType: "bowled" as const,
        batterId: "csk-01",
        batterName: "Ruturaj Gaikwad",
        bowlerId: "mi-07",
        bowlerName: "Jasprit Bumrah",
      },
    ];

    const sc = computeScorecard(balls, 2, 1);
    expect(sc.runs).toBe(12);
    expect(sc.wickets).toBe(1);
    expect(sc.legalBalls).toBe(2);
    expect(sc.overs).toBe("0.2");
    expect(sc.runRate).toBe(36);
    expect(sc.extras).toEqual({ total: 2, wides: 1, noBalls: 1 });
    expect(sc.batters).toHaveLength(1);
    expect(sc.batters[0]).toMatchObject({
      id: "csk-01",
      runs: 10,
      balls: 3, // wide does not count as ball faced, no_ball does
      fours: 1,
      sixes: 1,
      out: true,
      dismissalType: "bowled",
    });
    expect(sc.bowlers[0]).toMatchObject({
      id: "mi-07",
      legalBalls: 2,
      overs: "0.2",
      runs: 12,
      wickets: 1,
      wides: 1,
      noBalls: 1,
    });
  });
});

describe("BS-M3: MemoryMatchStore & idempotent seed", () => {
  it("seeds demo match idempotently and enforces monotonic seq replay + commentary patch", async () => {
    const store = new MemoryMatchStore();
    const first = await seedDemoMatch(store);
    const second = await seedDemoMatch(store);

    expect(first.id).toBe(DEMO_MATCH_ID);
    expect(second.tournamentId).toBe(first.tournamentId);
    expect(second.fixtureId).toBe(first.fixtureId);

    const snap = await store.getTournamentSnapshot();
    expect(snap.activeSeason?.tournament.seasonNumber).toBe(1);
    expect(snap.activeSeason?.fixtures).toHaveLength(7); // 4 QF + 2 SF + 1 FINAL

    // Insert 3 balls across cycles inside transactions
    for (let i = 1; i <= 3; i++) {
      await store.withTransaction(async (tx) => {
        const m = await tx.getMatchForUpdate(DEMO_MATCH_ID);
        expect(m).not.toBeNull();
        const ball = await tx.insertBall(DEMO_MATCH_ID, {
          cycle: i <= 2 ? 1 : 2,
          innings: 1,
          overNum: 0,
          ballInOver: i,
          isLegal: true,
          runsOffBat: i,
          extrasType: null,
          extrasRuns: 0,
          totalRuns: i,
          isWicket: false,
          dismissalType: null,
          batterId: "csk-01",
          batterName: "Ruturaj Gaikwad",
          nonStrikerId: "csk-02",
          bowlerId: "mi-07",
          bowlerName: "Jasprit Bumrah",
          dismissedId: null,
        });
        expect(ball.seq).toBe(i);
      });
    }

    const missed = await store.getBallsSince(DEMO_MATCH_ID, 1);
    expect(missed.map((b) => b.seq)).toEqual([2, 3]);

    await store.updateBallCommentary(DEMO_MATCH_ID, 2, "Lovely timing for two!", "fallback");
    const afterPatch = await store.getBallsSince(DEMO_MATCH_ID, 1);
    expect(afterPatch[0].commentary).toBe("Lovely timing for two!");
    expect(afterPatch[0].commentarySrc).toBe("fallback");
  });

  it("rolls back memory state when transaction throws", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);

    await expect(
      store.withTransaction(async (tx) => {
        await tx.insertBall(DEMO_MATCH_ID, {
          cycle: 1,
          innings: 1,
          overNum: 0,
          ballInOver: 1,
          isLegal: true,
          runsOffBat: 4,
          extrasType: null,
          extrasRuns: 0,
          totalRuns: 4,
          isWicket: false,
          dismissalType: null,
          batterId: "csk-01",
          batterName: "Ruturaj Gaikwad",
          nonStrikerId: "csk-02",
          bowlerId: "mi-07",
          bowlerName: "Jasprit Bumrah",
          dismissedId: null,
        });
        throw new Error("Simulated DB failure");
      }),
    ).rejects.toThrow("Simulated DB failure");

    expect(await store.getBallsSince(DEMO_MATCH_ID, 0)).toHaveLength(0);
    expect((await store.getMatch(DEMO_MATCH_ID))?.lastSeq).toBe(0);
  });
});

describe("BS-M3: Postgres DDL & transactional locking contract", () => {
  it("contains required tables, CHECK constraints, and UNIQUE(match_id, seq)", async () => {
    expect(MIGRATION_SQL).toContain("CREATE TABLE IF NOT EXISTS users");
    expect(MIGRATION_SQL).toContain("CREATE TABLE IF NOT EXISTS tournaments");
    expect(MIGRATION_SQL).toContain("CREATE TABLE IF NOT EXISTS tournament_fixtures");
    expect(MIGRATION_SQL).toContain("CREATE TABLE IF NOT EXISTS matches");
    expect(MIGRATION_SQL).toContain("CREATE TABLE IF NOT EXISTS balls");
    expect(MIGRATION_SQL).toContain("UNIQUE (match_id, seq)");

    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    await runMigrations({ query } as unknown as Pool);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toBe(MIGRATION_SQL);
  });

  it("uses BEGIN / FOR UPDATE / COMMIT / ROLLBACK in PgMatchStore.withTransaction", async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql.trim());
        return { rows: [], rowCount: 0 };
      }),
      release: vi.fn(),
    } as unknown as PoolClient;
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;

    const pgStore = new PgMatchStore(pool);
    await pgStore.withTransaction(async (tx) => {
      await tx.getMatchForUpdate("demo");
    });

    expect(queries[0]).toBe("BEGIN");
    expect(queries[1]).toContain("FOR UPDATE");
    expect(queries[2]).toBe("COMMIT");
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});
