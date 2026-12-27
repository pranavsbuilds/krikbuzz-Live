import type { Pool, PoolClient } from "pg";
import type { DismissalType, ExtrasType, MatchEngineState, MatchPhase } from "../simulator/engine.js";
import type { TossDecision, TossResult } from "../simulator/toss.js";
import type {
  FixtureRecord,
  FixtureStatus,
  TournamentRecord,
  TournamentRound,
  TournamentStatus,
} from "../simulator/tournament.js";
import {
  PredictionConflictError,
  type BallRecord,
  type BallsSinceResult,
  type CommentarySource,
  type LeaderboardEntry,
  type MatchRecord,
  type MatchStore,
  type MatchStoreTransaction,
  type NewBallInput,
  type NewPredictionInput,
  type NextMatchPreview,
  type PredictionBucket,
  type PredictionRecord,
  type PredictionStatus,
  type TournamentMutation,
} from "./types.js";

function mapPredictionRow(row: Record<string, unknown>): PredictionRecord {
  return {
    id: String(row.id),
    matchId: String(row.match_id),
    cycle: Number(row.cycle),
    userId: String(row.user_id),
    userName: String(row.user_name),
    innings: Number(row.innings) as 1 | 2,
    overNum: Number(row.over_num),
    bucket: String(row.bucket) as PredictionBucket,
    status: String(row.status) as PredictionStatus,
    actualRuns:
      row.actual_runs === null || row.actual_runs === undefined
        ? null
        : Number(row.actual_runs),
    actualBucket: row.actual_bucket
      ? (String(row.actual_bucket) as PredictionBucket)
      : null,
    points:
      row.points === null || row.points === undefined
        ? null
        : Number(row.points),
    createdAt: new Date(row.created_at as string | Date).toISOString(),
    updatedAt: new Date(row.updated_at as string | Date).toISOString(),
    scoredAt: row.scored_at
      ? new Date(row.scored_at as string | Date).toISOString()
      : null,
  };
}

function mapMatchRow(row: Record<string, unknown>): MatchRecord {
  const toss: TossResult = {
    winnerId: String(row.toss_winner_id),
    winnerName: String(row.toss_winner_name),
    decision: String(row.toss_decision) as TossDecision,
    battingFirstId: String(row.batting_first_id),
    bowlingFirstId:
      String(row.batting_first_id) === String(row.team_a_id)
        ? String(row.team_b_id)
        : String(row.team_a_id),
    bits: (row.engine_state_json as MatchEngineState).toss.bits,
  };

  return {
    id: String(row.id),
    title: String(row.title),
    teamAId: String(row.team_a_id),
    teamAName: String(row.team_a_name),
    teamBId: String(row.team_b_id),
    teamBName: String(row.team_b_name),
    oversPerInnings: Number(row.overs_per_innings),
    status: String(row.status) as MatchPhase,
    cycle: Number(row.cycle),
    currentInnings: Number(row.current_innings) as 1 | 2,
    lastSeq: Number(row.last_seq),
    toss,
    tournamentId: row.tournament_id ? String(row.tournament_id) : null,
    fixtureId: row.fixture_id ? String(row.fixture_id) : null,
    engineState: row.engine_state_json as MatchEngineState,
    nextFixturePreview: (row.next_fixture_json as NextMatchPreview | null) ?? null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
    updatedAt: new Date(row.updated_at as string | Date).toISOString(),
  };
}

function mapBallRow(row: Record<string, unknown>): BallRecord {
  return {
    matchId: String(row.match_id),
    seq: Number(row.seq),
    cycle: Number(row.cycle),
    innings: Number(row.innings) as 1 | 2,
    overNum: Number(row.over_num),
    ballInOver: Number(row.ball_in_over),
    isLegal: Boolean(row.is_legal),
    runsOffBat: Number(row.runs_off_bat),
    extrasType: (row.extras_type as ExtrasType | null) ?? null,
    extrasRuns: Number(row.extras_runs),
    totalRuns: Number(row.total_runs),
    isWicket: Boolean(row.is_wicket),
    dismissalType: (row.dismissal_type as DismissalType | null) ?? null,
    batterId: String(row.batter_id),
    batterName: String(row.batter_name),
    nonStrikerId: String(row.non_striker_id),
    bowlerId: String(row.bowler_id),
    bowlerName: String(row.bowler_name),
    dismissedId: row.dismissed_id ? String(row.dismissed_id) : null,
    commentary: row.commentary ? String(row.commentary) : null,
    commentarySrc: (row.commentary_src as CommentarySource | null) ?? null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

function mapTournamentRow(row: Record<string, unknown>): TournamentRecord {
  return {
    id: String(row.id),
    seasonNumber: Number(row.season_number),
    seasonLabel: String(row.season_label),
    status: String(row.status) as TournamentStatus,
    championTeamId: row.champion_team_id ? String(row.champion_team_id) : null,
    championTeamName: row.champion_team_name ? String(row.champion_team_name) : null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
    completedAt: row.completed_at
      ? new Date(row.completed_at as string | Date).toISOString()
      : null,
  };
}

function mapFixtureRow(row: Record<string, unknown>): FixtureRecord {
  const toss: TossResult | null =
    row.toss_winner_id && row.toss_decision && row.batting_first_id
      ? {
          winnerId: String(row.toss_winner_id),
          winnerName: String(row.toss_winner_id),
          decision: String(row.toss_decision) as TossDecision,
          battingFirstId: String(row.batting_first_id),
          bowlingFirstId:
            String(row.batting_first_id) === String(row.team_a_id)
              ? String(row.team_b_id)
              : String(row.team_a_id),
          bits: [
            String(row.toss_winner_id) === String(row.team_a_id) ? 0 : 1,
            String(row.toss_decision) === "bat" ? 0 : 1,
          ],
        }
      : null;

  return {
    id: String(row.id),
    tournamentId: String(row.tournament_id),
    round: String(row.round) as TournamentRound,
    slot: Number(row.slot),
    teamAId: String(row.team_a_id),
    teamBId: String(row.team_b_id),
    status: String(row.status) as FixtureStatus,
    toss,
    winnerTeamId: row.winner_team_id ? String(row.winner_team_id) : null,
    resultSummary: row.result_summary ? String(row.result_summary) : null,
    innings1: (row.innings_1_json as FixtureRecord["innings1"]) ?? null,
    innings2: (row.innings_2_json as FixtureRecord["innings2"]) ?? null,
    simulatedFast: Boolean(row.simulated_fast),
    cycle: row.cycle === null || row.cycle === undefined ? null : Number(row.cycle),
    completedAt: row.completed_at
      ? new Date(row.completed_at as string | Date).toISOString()
      : null,
  };
}

async function upsertTournamentRow(client: PoolClient, t: TournamentRecord): Promise<void> {
  await client.query(
    `INSERT INTO tournaments (
       id, season_number, season_label, status, champion_team_id, champion_team_name, created_at, completed_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (id) DO UPDATE SET
       status = EXCLUDED.status,
       champion_team_id = EXCLUDED.champion_team_id,
       champion_team_name = EXCLUDED.champion_team_name,
       completed_at = EXCLUDED.completed_at`,
    [
      t.id,
      t.seasonNumber,
      t.seasonLabel,
      t.status,
      t.championTeamId,
      t.championTeamName,
      t.createdAt,
      t.completedAt,
    ],
  );
}

async function upsertFixtureRow(client: PoolClient, f: FixtureRecord): Promise<void> {
  await client.query(
    `INSERT INTO tournament_fixtures (
       id, tournament_id, round, slot, team_a_id, team_b_id, status,
       toss_winner_id, toss_decision, batting_first_id,
       winner_team_id, result_summary, innings_1_json, innings_2_json,
       simulated_fast, cycle, completed_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     ON CONFLICT (id) DO UPDATE SET
       status = EXCLUDED.status,
       toss_winner_id = EXCLUDED.toss_winner_id,
       toss_decision = EXCLUDED.toss_decision,
       batting_first_id = EXCLUDED.batting_first_id,
       winner_team_id = EXCLUDED.winner_team_id,
       result_summary = EXCLUDED.result_summary,
       innings_1_json = EXCLUDED.innings_1_json,
       innings_2_json = EXCLUDED.innings_2_json,
       simulated_fast = EXCLUDED.simulated_fast,
       cycle = EXCLUDED.cycle,
       completed_at = EXCLUDED.completed_at`,
    [
      f.id,
      f.tournamentId,
      f.round,
      f.slot,
      f.teamAId,
      f.teamBId,
      f.status,
      f.toss?.winnerId ?? null,
      f.toss?.decision ?? null,
      f.toss?.battingFirstId ?? null,
      f.winnerTeamId,
      f.resultSummary,
      f.innings1 ? JSON.stringify(f.innings1) : null,
      f.innings2 ? JSON.stringify(f.innings2) : null,
      f.simulatedFast,
      f.cycle,
      f.completedAt,
    ],
  );
}

async function upsertMatchRow(client: PoolClient, m: MatchRecord): Promise<void> {
  await client.query(
    `INSERT INTO matches (
       id, title, team_a_id, team_a_name, team_b_id, team_b_name,
       overs_per_innings, status, cycle, current_innings, last_seq,
       toss_winner_id, toss_winner_name, toss_decision, batting_first_id,
       tournament_id, fixture_id, engine_state_json, next_fixture_json, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,now())
     ON CONFLICT (id) DO UPDATE SET
       title = EXCLUDED.title,
       team_a_id = EXCLUDED.team_a_id,
       team_a_name = EXCLUDED.team_a_name,
       team_b_id = EXCLUDED.team_b_id,
       team_b_name = EXCLUDED.team_b_name,
       overs_per_innings = EXCLUDED.overs_per_innings,
       status = EXCLUDED.status,
       cycle = EXCLUDED.cycle,
       current_innings = EXCLUDED.current_innings,
       last_seq = EXCLUDED.last_seq,
       toss_winner_id = EXCLUDED.toss_winner_id,
       toss_winner_name = EXCLUDED.toss_winner_name,
       toss_decision = EXCLUDED.toss_decision,
       batting_first_id = EXCLUDED.batting_first_id,
       tournament_id = EXCLUDED.tournament_id,
       fixture_id = EXCLUDED.fixture_id,
       engine_state_json = EXCLUDED.engine_state_json,
       next_fixture_json = EXCLUDED.next_fixture_json,
       updated_at = now()`,
    [
      m.id,
      m.title,
      m.teamAId,
      m.teamAName,
      m.teamBId,
      m.teamBName,
      m.oversPerInnings,
      m.status,
      m.cycle,
      m.currentInnings,
      m.lastSeq,
      m.toss.winnerId,
      m.toss.winnerName,
      m.toss.decision,
      m.toss.battingFirstId,
      m.tournamentId,
      m.fixtureId,
      JSON.stringify(m.engineState),
      m.nextFixturePreview ? JSON.stringify(m.nextFixturePreview) : null,
    ],
  );
}

export class PgMatchStore implements MatchStore {
  constructor(private readonly pool: Pool) {}

  async getMatch(matchId: string): Promise<MatchRecord | null> {
    const res = await this.pool.query("SELECT * FROM matches WHERE id = $1", [matchId]);
    return res.rows[0] ? mapMatchRow(res.rows[0]) : null;
  }

  async listMatches(): Promise<MatchRecord[]> {
    const res = await this.pool.query("SELECT * FROM matches ORDER BY id ASC");
    return res.rows.map(mapMatchRow);
  }

  async getBallsSince(
    matchId: string,
    sinceSeq: number,
    limit?: number,
  ): Promise<BallRecord[]> {
    if (limit !== undefined && limit > 0) {
      const res = await this.pool.query(
        `SELECT * FROM (
           SELECT * FROM balls
           WHERE match_id = $1 AND seq > $2
           ORDER BY seq DESC
           LIMIT $3
         ) sub
         ORDER BY seq ASC`,
        [matchId, sinceSeq, limit],
      );
      return res.rows.map(mapBallRow);
    }
    const res = await this.pool.query(
      "SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC",
      [matchId, sinceSeq],
    );
    return res.rows.map(mapBallRow);
  }

  async getBallsSinceBounded(
    matchId: string,
    sinceSeq: number,
    limit: number,
  ): Promise<BallsSinceResult> {
    const safeLimit = Math.max(1, Math.floor(limit));
    const res = await this.pool.query(
      `SELECT * FROM (
         SELECT * FROM balls
         WHERE match_id = $1 AND seq > $2
         ORDER BY seq DESC
         LIMIT $3
       ) sub
       ORDER BY seq ASC`,
      [matchId, sinceSeq, safeLimit + 1],
    );
    const truncated = res.rows.length > safeLimit;
    const rows = truncated ? res.rows.slice(res.rows.length - safeLimit) : res.rows;
    const balls = rows.map(mapBallRow);
    return {
      balls,
      truncated,
      skippedToSeq: truncated && balls.length > 0 ? balls[0].seq - 1 : null,
    };
  }

  async getCycleBalls(
    matchId: string,
    cycle: number,
    innings?: 1 | 2,
    sinceSeq?: number,
  ): Promise<BallRecord[]> {
    const conditions = ["match_id = $1", "cycle = $2"];
    const params: unknown[] = [matchId, cycle];

    if (innings !== undefined) {
      params.push(innings);
      conditions.push(`innings = $${params.length}`);
    }
    if (sinceSeq !== undefined) {
      params.push(sinceSeq);
      conditions.push(`seq > $${params.length}`);
    }

    const res = await this.pool.query(
      `SELECT * FROM balls WHERE ${conditions.join(" AND ")} ORDER BY seq ASC`,
      params,
    );
    return res.rows.map(mapBallRow);
  }

  async getFixtureByCycle(cycle: number): Promise<FixtureRecord | null> {
    const res = await this.pool.query(
      "SELECT * FROM tournament_fixtures WHERE cycle = $1 LIMIT 1",
      [cycle],
    );
    return res.rows[0] ? mapFixtureRow(res.rows[0]) : null;
  }

  async getTournamentById(tournamentId: string): Promise<TournamentRecord | null> {
    const res = await this.pool.query("SELECT * FROM tournaments WHERE id = $1", [
      tournamentId,
    ]);
    return res.rows[0] ? mapTournamentRow(res.rows[0]) : null;
  }

  async getUserPredictions(
    matchId: string,
    cycle: number,
    userId: string,
  ): Promise<PredictionRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM predictions
       WHERE match_id = $1 AND cycle = $2 AND user_id = $3
       ORDER BY innings ASC, over_num ASC`,
      [matchId, cycle, userId],
    );
    return res.rows.map(mapPredictionRow);
  }

  private mapLeaderboardRows(rows: Record<string, unknown>[]): LeaderboardEntry[] {
    return rows.map((row, idx) => ({
      rank: idx + 1,
      userId: String(row.user_id),
      name: String(row.name),
      points: Number(row.points),
      exactHits: Number(row.exact_hits),
      predictionsCount: Number(row.predictions_count),
      scoredCount: Number(row.scored_count),
    }));
  }

  async getLeaderboard(matchId: string, cycle: number): Promise<LeaderboardEntry[]> {
    const res = await this.pool.query(
      `SELECT
         user_id,
         MAX(user_name) AS name,
         COALESCE(SUM(CASE WHEN status = 'scored' THEN points ELSE 0 END), 0)::int AS points,
         COUNT(*) FILTER (WHERE status = 'scored' AND points = 10)::int AS exact_hits,
         COUNT(*)::int AS predictions_count,
         COUNT(*) FILTER (WHERE status = 'scored')::int AS scored_count
       FROM predictions
       WHERE match_id = $1 AND cycle = $2
       GROUP BY user_id
       ORDER BY points DESC, exact_hits DESC, name ASC`,
      [matchId, cycle],
    );
    return this.mapLeaderboardRows(res.rows);
  }

  async getSeasonLeaderboard(
    matchId: string,
    tournamentId: string,
  ): Promise<LeaderboardEntry[]> {
    const res = await this.pool.query(
      `SELECT
         p.user_id,
         MAX(p.user_name) AS name,
         COALESCE(SUM(CASE WHEN p.status = 'scored' THEN p.points ELSE 0 END), 0)::int AS points,
         COUNT(*) FILTER (WHERE p.status = 'scored' AND p.points = 10)::int AS exact_hits,
         COUNT(*)::int AS predictions_count,
         COUNT(*) FILTER (WHERE p.status = 'scored')::int AS scored_count
       FROM predictions p
       WHERE p.match_id = $1
         AND p.cycle IN (
           SELECT tf.cycle
           FROM tournament_fixtures tf
           WHERE tf.tournament_id = $2 AND tf.cycle IS NOT NULL
         )
       GROUP BY p.user_id
       ORDER BY points DESC, exact_hits DESC, name ASC`,
      [matchId, tournamentId],
    );
    return this.mapLeaderboardRows(res.rows);
  }

  async updateBallCommentary(
    matchId: string,
    seq: number,
    commentary: string,
    source: CommentarySource,
  ): Promise<void> {
    await this.pool.query(
      "UPDATE balls SET commentary = $1, commentary_src = $2 WHERE match_id = $3 AND seq = $4",
      [commentary, source, matchId, seq],
    );
  }

  async pruneBallsBefore(matchId: string, minSeqToKeep: number): Promise<number> {
    const res = await this.pool.query(
      "DELETE FROM balls WHERE match_id = $1 AND seq < $2",
      [matchId, minSeqToKeep],
    );
    return res.rowCount ?? 0;
  }

  async pruneOldestCompletedTournaments(
    matchId: string,
    keepCompletedCount: number,
    excludeTournamentId?: string | null,
  ): Promise<number> {
    const safeKeep = Math.max(0, Math.floor(keepCompletedCount));
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const tRes = await client.query(
        `SELECT id FROM tournaments
         WHERE status = 'completed'
           AND ($1::text IS NULL OR id <> $1)
           AND id NOT IN (
             SELECT tournament_id FROM matches WHERE tournament_id IS NOT NULL
           )
         ORDER BY completed_at ASC NULLS FIRST, season_number ASC`,
        [excludeTournamentId ?? null],
      );

      if (tRes.rows.length <= safeKeep) {
        await client.query("COMMIT");
        return 0;
      }

      const overflowIds = tRes.rows
        .slice(0, tRes.rows.length - safeKeep)
        .map((r) => String(r.id));

      const cRes = await client.query(
        `SELECT DISTINCT cycle FROM tournament_fixtures
         WHERE tournament_id = ANY($1::text[]) AND cycle IS NOT NULL`,
        [overflowIds],
      );
      const cycles = cRes.rows
        .map((r) => Number(r.cycle))
        .filter((c) => Number.isInteger(c));

      if (cycles.length > 0) {
        await client.query(
          "DELETE FROM balls WHERE match_id = $1 AND cycle = ANY($2::int[])",
          [matchId, cycles],
        );
        await client.query(
          "DELETE FROM predictions WHERE match_id = $1 AND cycle = ANY($2::int[])",
          [matchId, cycles],
        );
        await client.query(
          "DELETE FROM chat_messages WHERE match_id = $1 AND cycle = ANY($2::int[])",
          [matchId, cycles],
        );
      }

      // tournament_fixtures and tournament-linked chat_messages rows are removed via ON DELETE CASCADE
      await client.query("DELETE FROM tournaments WHERE id = ANY($1::text[])", [
        overflowIds,
      ]);

      await client.query("COMMIT");
      return overflowIds.length;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async getTournamentSnapshot(): Promise<{
    activeSeason: { tournament: TournamentRecord; fixtures: FixtureRecord[] } | null;
    history: TournamentRecord[];
    upcomingSeasons: Array<{ tournament: TournamentRecord; fixtures: FixtureRecord[] }>;
  }> {
    const tRes = await this.pool.query(
      "SELECT * FROM tournaments ORDER BY season_number DESC",
    );
    const all = tRes.rows.map(mapTournamentRow);
    const active =
      all.find((t) => t.status === "live") ??
      all.find((t) => t.status === "completed") ??
      all[0] ??
      null;
    const history = all.filter((t) => t.status === "completed");
    const upcomingTournaments = all
      .filter((t) => t.status === "upcoming")
      .sort((a, b) => a.seasonNumber - b.seasonNumber);

    const upcomingById = new Map<string, FixtureRecord[]>();
    if (upcomingTournaments.length > 0) {
      const ufRes = await this.pool.query(
        `SELECT * FROM tournament_fixtures
         WHERE tournament_id = ANY($1::text[])
         ORDER BY CASE round WHEN 'QF' THEN 0 WHEN 'SF' THEN 1 ELSE 2 END, slot ASC`,
        [upcomingTournaments.map((t) => t.id)],
      );
      for (const row of ufRes.rows) {
        const mapped = mapFixtureRow(row);
        const list = upcomingById.get(mapped.tournamentId) ?? [];
        list.push(mapped);
        upcomingById.set(mapped.tournamentId, list);
      }
    }

    const upcomingSeasons = upcomingTournaments.map((t) => ({
      tournament: t,
      fixtures: upcomingById.get(t.id) ?? [],
    }));

    if (!active) {
      return { activeSeason: null, history, upcomingSeasons };
    }

    const fRes = await this.pool.query(
      `SELECT * FROM tournament_fixtures
       WHERE tournament_id = $1
       ORDER BY CASE round WHEN 'QF' THEN 0 WHEN 'SF' THEN 1 ELSE 2 END, slot ASC`,
      [active.id],
    );

    return {
      activeSeason: {
        tournament: active,
        fixtures: fRes.rows.map(mapFixtureRow),
      },
      history,
      upcomingSeasons,
    };
  }

  async upsertMatch(match: MatchRecord): Promise<void> {
    const client = await this.pool.connect();
    try {
      await upsertMatchRow(client, match);
    } finally {
      client.release();
    }
  }

  async upsertTournament(
    tournament: TournamentRecord,
    fixtures: FixtureRecord[],
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await upsertTournamentRow(client, tournament);
      for (const f of fixtures) {
        await upsertFixtureRow(client, f);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async withTransaction<T>(fn: (tx: MatchStoreTransaction) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const tx: MatchStoreTransaction = {
        getMatchForUpdate: async (matchId: string) => {
          const res = await client.query(
            "SELECT * FROM matches WHERE id = $1 FOR UPDATE",
            [matchId],
          );
          return res.rows[0] ? mapMatchRow(res.rows[0]) : null;
        },
        saveMatch: async (match: MatchRecord) => {
          await upsertMatchRow(client, match);
        },
        insertBall: async (matchId: string, input: NewBallInput) => {
          const seqRes = await client.query(
            `UPDATE matches
             SET last_seq = last_seq + 1, updated_at = now()
             WHERE id = $1
             RETURNING last_seq`,
            [matchId],
          );
          if (seqRes.rowCount === 0) {
            throw new Error(`Match not found: ${matchId}`);
          }
          const seq = Number(seqRes.rows[0].last_seq);
          const ins = await client.query(
            `INSERT INTO balls (
               match_id, seq, cycle, innings, over_num, ball_in_over, is_legal,
               runs_off_bat, extras_type, extras_runs, total_runs,
               is_wicket, dismissal_type,
               batter_id, batter_name, non_striker_id, bowler_id, bowler_name, dismissed_id
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
             RETURNING *`,
            [
              matchId,
              seq,
              input.cycle,
              input.innings,
              input.overNum,
              input.ballInOver,
              input.isLegal,
              input.runsOffBat,
              input.extrasType,
              input.extrasRuns,
              input.totalRuns,
              input.isWicket,
              input.dismissalType,
              input.batterId,
              input.batterName,
              input.nonStrikerId,
              input.bowlerId,
              input.bowlerName,
              input.dismissedId,
            ],
          );
          return mapBallRow(ins.rows[0]);
        },
        hasBallInOver: async (
          matchId: string,
          cycle: number,
          innings: 1 | 2,
          overNum: number,
        ) => {
          const res = await client.query(
            `SELECT 1 FROM balls
             WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_num = $4
             LIMIT 1`,
            [matchId, cycle, innings, overNum],
          );
          return (res.rowCount ?? 0) > 0;
        },
        getPrediction: async (
          matchId: string,
          cycle: number,
          userId: string,
          innings: 1 | 2,
          overNum: number,
        ) => {
          const res = await client.query(
            `SELECT * FROM predictions
             WHERE match_id = $1 AND cycle = $2 AND user_id = $3 AND innings = $4 AND over_num = $5`,
            [matchId, cycle, userId, innings, overNum],
          );
          return res.rows[0] ? mapPredictionRow(res.rows[0]) : null;
        },
        insertPrediction: async (input: NewPredictionInput) => {
          try {
            const res = await client.query(
              `INSERT INTO predictions (
                 id, match_id, cycle, user_id, user_name, innings, over_num, bucket
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
               RETURNING *`,
              [
                input.id,
                input.matchId,
                input.cycle,
                input.userId,
                input.userName,
                input.innings,
                input.overNum,
                input.bucket,
              ],
            );
            return mapPredictionRow(res.rows[0]);
          } catch (err) {
            if ((err as { code?: string }).code === "23505") {
              throw new PredictionConflictError(
                "Prediction already submitted for this over",
              );
            }
            throw err;
          }
        },
        updatePredictionBucket: async (
          matchId: string,
          cycle: number,
          userId: string,
          innings: 1 | 2,
          overNum: number,
          bucket: PredictionBucket,
        ) => {
          const res = await client.query(
            `UPDATE predictions
             SET bucket = $6, updated_at = now()
             WHERE match_id = $1 AND cycle = $2 AND user_id = $3 AND innings = $4 AND over_num = $5
               AND status = 'pending'
             RETURNING *`,
            [matchId, cycle, userId, innings, overNum, bucket],
          );
          return res.rows[0] ? mapPredictionRow(res.rows[0]) : null;
        },
        scorePendingOverPredictions: async (
          matchId: string,
          cycle: number,
          innings: 1 | 2,
          overNum: number,
          actualRuns: number,
          actualBucket: PredictionBucket,
          scoreFn: (predicted: PredictionBucket, actual: PredictionBucket) => number,
        ) => {
          const p0 = scoreFn("0-5", actualBucket);
          const p1 = scoreFn("6-10", actualBucket);
          const p2 = scoreFn("11+", actualBucket);
          const res = await client.query(
            `UPDATE predictions
             SET
               status = 'scored',
               actual_runs = $5,
               actual_bucket = $6,
               points = CASE bucket
                 WHEN '0-5' THEN $7::int
                 WHEN '6-10' THEN $8::int
                 ELSE $9::int
               END,
               scored_at = now(),
               updated_at = now()
             WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_num = $4
               AND status = 'pending'`,
            [matchId, cycle, innings, overNum, actualRuns, actualBucket, p0, p1, p2],
          );
          return res.rowCount ?? 0;
        },
        voidPendingOverPredictions: async (
          matchId: string,
          cycle: number,
          innings: 1 | 2,
          overNum: number,
        ) => {
          const res = await client.query(
            `UPDATE predictions
             SET
               status = 'void',
               actual_runs = NULL,
               actual_bucket = NULL,
               points = NULL,
               scored_at = now(),
               updated_at = now()
             WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_num = $4
               AND status = 'pending'`,
            [matchId, cycle, innings, overNum],
          );
          return res.rowCount ?? 0;
        },
        getTournament: async (tournamentId: string) => {
          const res = await client.query("SELECT * FROM tournaments WHERE id = $1", [
            tournamentId,
          ]);
          return res.rows[0] ? mapTournamentRow(res.rows[0]) : null;
        },
        getFixturesByTournament: async (tournamentId: string) => {
          const res = await client.query(
            `SELECT * FROM tournament_fixtures
             WHERE tournament_id = $1
             ORDER BY CASE round WHEN 'QF' THEN 0 WHEN 'SF' THEN 1 ELSE 2 END, slot ASC`,
            [tournamentId],
          );
          return res.rows.map(mapFixtureRow);
        },
        applyTournamentMutation: async (mutation: TournamentMutation) => {
          for (const t of mutation.createdTournaments ?? []) {
            await upsertTournamentRow(client, t);
          }
          for (const t of mutation.updatedTournaments ?? []) {
            await upsertTournamentRow(client, t);
          }
          for (const f of mutation.updatedFixtures ?? []) {
            await upsertFixtureRow(client, f);
          }
          for (const f of mutation.createdFixtures ?? []) {
            await upsertFixtureRow(client, f);
          }
        },
      };

      const result = await fn(tx);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
}
