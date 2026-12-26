import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { MIGRATION_SQL } from "../../src/server/db/migrations.js";
import { DEMO_MATCH_ID, seedDemoMatch } from "../../src/server/db/seed.js";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";
import { PgMatchStore } from "../../src/server/modules/matches/pg-store.js";
import {
  PredictionConflictError,
  type PredictionBucket,
} from "../../src/server/modules/matches/types.js";

const simpleScore = (predicted: PredictionBucket, actual: PredictionBucket): number => {
  const order: PredictionBucket[] = ["0-5", "6-10", "11+"];
  const diff = Math.abs(order.indexOf(predicted) - order.indexOf(actual));
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
};

describe("M4-M1: predictions migration & store methods", () => {
  it("MIGRATION_SQL defines predictions table with uniqueness constraint", () => {
    expect(MIGRATION_SQL).toContain("CREATE TABLE IF NOT EXISTS predictions");
    expect(MIGRATION_SQL).toContain("UNIQUE (match_id, cycle, user_id, innings, over_num)");
    expect(MIGRATION_SQL).toContain("CHECK (status IN ('pending', 'scored', 'void'))");
  });

  it("MemoryMatchStore enforces uniqueness, supports update, scoring idempotency, voiding, and leaderboard ranking", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);

    await store.withTransaction(async (tx) => {
      const p1 = await tx.insertPrediction({
        id: "p1",
        matchId: DEMO_MATCH_ID,
        cycle: 1,
        userId: "u1",
        userName: "Zara",
        innings: 1,
        overNum: 0,
        bucket: "0-5",
      });
      expect(p1.status).toBe("pending");

      await expect(
        tx.insertPrediction({
          id: "p1-dup",
          matchId: DEMO_MATCH_ID,
          cycle: 1,
          userId: "u1",
          userName: "Zara",
          innings: 1,
          overNum: 0,
          bucket: "6-10",
        }),
      ).rejects.toThrow(PredictionConflictError);

      const updated = await tx.updatePredictionBucket(
        DEMO_MATCH_ID,
        1,
        "u1",
        1,
        0,
        "6-10",
      );
      expect(updated?.bucket).toBe("6-10");

      await tx.insertPrediction({
        id: "p2",
        matchId: DEMO_MATCH_ID,
        cycle: 1,
        userId: "u2",
        userName: "Aarav",
        innings: 1,
        overNum: 0,
        bucket: "6-10",
      });
      await tx.insertPrediction({
        id: "p3",
        matchId: DEMO_MATCH_ID,
        cycle: 1,
        userId: "u3",
        userName: "Maya",
        innings: 1,
        overNum: 0,
        bucket: "0-5",
      });
      await tx.insertPrediction({
        id: "p4",
        matchId: DEMO_MATCH_ID,
        cycle: 1,
        userId: "u3",
        userName: "Maya",
        innings: 1,
        overNum: 4,
        bucket: "11+",
      });

      const scoredCount = await tx.scorePendingOverPredictions(
        DEMO_MATCH_ID,
        1,
        1,
        0,
        8,
        "6-10",
        simpleScore,
      );
      expect(scoredCount).toBe(3);

      // Re-scoring the same over is a no-op (idempotent)
      const rescored = await tx.scorePendingOverPredictions(
        DEMO_MATCH_ID,
        1,
        1,
        0,
        14,
        "11+",
        simpleScore,
      );
      expect(rescored).toBe(0);

      // Updating after scored returns null
      expect(
        await tx.updatePredictionBucket(DEMO_MATCH_ID, 1, "u1", 1, 0, "11+"),
      ).toBeNull();

      // Void unbowled over 4
      expect(await tx.voidPendingOverPredictions(DEMO_MATCH_ID, 1, 1, 4)).toBe(1);
    });

    const board = await store.getLeaderboard(DEMO_MATCH_ID, 1);
    // Aarav and Zara tied at 10 pts, 1 exactHit -> alphabetical tie-break: Aarav before Zara
    expect(board.map((e) => ({ rank: e.rank, name: e.name, points: e.points, exactHits: e.exactHits }))).toEqual([
      { rank: 1, name: "Aarav", points: 10, exactHits: 1 },
      { rank: 2, name: "Zara", points: 10, exactHits: 1 },
      { rank: 3, name: "Maya", points: 3, exactHits: 0 },
    ]);
    expect(board.find((e) => e.userId === "u3")).toMatchObject({
      predictionsCount: 2,
      scoredCount: 1,
    });

    const mayaPreds = await store.getUserPredictions(DEMO_MATCH_ID, 1, "u3");
    expect(mayaPreds).toHaveLength(2);
    expect(mayaPreds[0]).toMatchObject({ overNum: 0, status: "scored", points: 3, actualRuns: 8 });
    expect(mayaPreds[1]).toMatchObject({ overNum: 4, status: "void", points: null, actualRuns: null });

    // Cycle isolation
    expect(await store.getLeaderboard(DEMO_MATCH_ID, 2)).toEqual([]);
  });

  it("MemoryMatchStore rolls back predictions if transaction throws", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);

    await expect(
      store.withTransaction(async (tx) => {
        await tx.insertPrediction({
          id: "rollback-p1",
          matchId: DEMO_MATCH_ID,
          cycle: 1,
          userId: "u1",
          userName: "Aarav",
          innings: 1,
          overNum: 0,
          bucket: "0-5",
        });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    expect(await store.getUserPredictions(DEMO_MATCH_ID, 1, "u1")).toEqual([]);
  });

  it("MemoryMatchStore.hasBallInOver detects any ball (including illegal) in the over", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);

    await store.withTransaction(async (tx) => {
      expect(await tx.hasBallInOver(DEMO_MATCH_ID, 1, 1, 0)).toBe(false);
      await tx.insertBall(DEMO_MATCH_ID, {
        cycle: 1,
        innings: 1,
        overNum: 0,
        ballInOver: 0,
        isLegal: false,
        runsOffBat: 0,
        extrasType: "wide",
        extrasRuns: 1,
        totalRuns: 1,
        isWicket: false,
        dismissalType: null,
        batterId: "b1",
        batterName: "Batter",
        nonStrikerId: "b2",
        bowlerId: "bw1",
        bowlerName: "Bowler",
        dismissedId: null,
      });
      expect(await tx.hasBallInOver(DEMO_MATCH_ID, 1, 1, 0)).toBe(true);
      expect(await tx.hasBallInOver(DEMO_MATCH_ID, 1, 1, 1)).toBe(false);
    });
  });

  it("PgMatchStore maps 23505 unique violation to PredictionConflictError", async () => {
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("INSERT INTO predictions")) {
          const err = new Error("duplicate key") as Error & { code: string };
          err.code = "23505";
          throw err;
        }
        return { rows: [], rowCount: 0 };
      }),
      release: vi.fn(),
    } as unknown as PoolClient;
    const pool = {
      connect: vi.fn(async () => client),
    } as unknown as Pool;

    const pgStore = new PgMatchStore(pool);
    await expect(
      pgStore.withTransaction((tx) =>
        tx.insertPrediction({
          id: "pg-p1",
          matchId: "demo",
          cycle: 1,
          userId: "u1",
          userName: "Aarav",
          innings: 1,
          overNum: 0,
          bucket: "0-5",
        }),
      ),
    ).rejects.toThrow(PredictionConflictError);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("getSeasonLeaderboard aggregates across cycles in the same tournament and isolates other tournaments", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const match = await store.getMatch(DEMO_MATCH_ID);
    const tournamentId = match!.tournamentId!;

    await store.withTransaction(async (tx) => {
      await tx.applyTournamentMutation({
        updatedFixtures: [
          {
            id: "s1-f2",
            tournamentId,
            round: "SF",
            slot: 2,
            teamAId: "csk",
            teamBId: "mi",
            status: "completed",
            toss: null,
            winnerTeamId: "csk",
            resultSummary: "CSK won",
            innings1: null,
            innings2: null,
            simulatedFast: false,
            cycle: 2,
            completedAt: "2026-12-25T01:00:00.000Z",
          },
        ],
      });
    });
    await store.upsertTournament(
      {
        id: "ipl-2027-s2",
        seasonNumber: 2,
        seasonLabel: "Season 2",
        status: "live",
        championTeamId: null,
        championTeamName: null,
        createdAt: "2026-12-25T02:00:00.000Z",
        completedAt: null,
      },
      [
        {
          id: "s2-qf1",
          tournamentId: "ipl-2027-s2",
          round: "QF",
          slot: 1,
          teamAId: "rcb",
          teamBId: "kkr",
          status: "live",
          toss: null,
          winnerTeamId: null,
          resultSummary: null,
          innings1: null,
          innings2: null,
          simulatedFast: false,
          cycle: 3,
          completedAt: null,
        },
      ],
    );

    await store.withTransaction(async (tx) => {
      await tx.insertPrediction({
        id: "s-p1",
        matchId: DEMO_MATCH_ID,
        cycle: 1,
        userId: "u1",
        userName: "Aarav",
        innings: 1,
        overNum: 0,
        bucket: "0-5",
      });
      await tx.insertPrediction({
        id: "s-p2",
        matchId: DEMO_MATCH_ID,
        cycle: 2,
        userId: "u1",
        userName: "Aarav",
        innings: 1,
        overNum: 0,
        bucket: "6-10",
      });
      await tx.insertPrediction({
        id: "s-p3",
        matchId: DEMO_MATCH_ID,
        cycle: 3,
        userId: "u1",
        userName: "Aarav",
        innings: 1,
        overNum: 0,
        bucket: "11+",
      });
      await tx.scorePendingOverPredictions(DEMO_MATCH_ID, 1, 1, 0, 2, "0-5", simpleScore);
      await tx.scorePendingOverPredictions(DEMO_MATCH_ID, 2, 1, 0, 8, "6-10", simpleScore);
      await tx.scorePendingOverPredictions(DEMO_MATCH_ID, 3, 1, 0, 14, "11+", simpleScore);
    });

    const season1Board = await store.getSeasonLeaderboard(DEMO_MATCH_ID, tournamentId);
    expect(season1Board).toEqual([
      {
        rank: 1,
        userId: "u1",
        name: "Aarav",
        points: 20,
        exactHits: 2,
        predictionsCount: 2,
        scoredCount: 2,
      },
    ]);
    const season2Board = await store.getSeasonLeaderboard(DEMO_MATCH_ID, "ipl-2027-s2");
    expect(season2Board[0]?.points).toBe(10);
  });

  it("PgMatchStore.getSeasonLeaderboard queries predictions across tournament_fixtures cycles", async () => {
    const query = vi.fn<(sql: string, params?: unknown[]) => Promise<unknown>>(
      async () => ({
      rows: [
        {
          user_id: "u1",
          name: "Aarav",
          points: 20,
          exact_hits: 2,
          predictions_count: 2,
          scored_count: 2,
        },
      ],
      rowCount: 1,
    }));
    const pool = { query } as unknown as Pool;
    const pgStore = new PgMatchStore(pool);

    const res = await pgStore.getSeasonLeaderboard("demo", "ipl-2027-s1");
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ rank: 1, userId: "u1", points: 20 });
    expect(query.mock.calls[0]?.[0]).toContain("FROM tournament_fixtures tf");
    expect(query.mock.calls[0]?.[1]).toEqual(["demo", "ipl-2027-s1"]);
  });
});
