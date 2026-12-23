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
import type {
  BallRecord,
  CommentarySource,
  MatchRecord,
  MatchStore,
  MatchStoreTransaction,
  NewBallInput,
  NextMatchPreview,
  TournamentMutation,
} from "./types.js";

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

  async getBallsSince(matchId: string, sinceSeq: number): Promise<BallRecord[]> {
    const res = await this.pool.query(
      "SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC",
      [matchId, sinceSeq],
    );
    return res.rows.map(mapBallRow);
  }

  async getCycleBalls(
    matchId: string,
    cycle: number,
    innings?: 1 | 2,
  ): Promise<BallRecord[]> {
    if (innings !== undefined) {
      const res = await this.pool.query(
        "SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 AND innings = $3 ORDER BY seq ASC",
        [matchId, cycle, innings],
      );
      return res.rows.map(mapBallRow);
    }
    const res = await this.pool.query(
      "SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC",
      [matchId, cycle],
    );
    return res.rows.map(mapBallRow);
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

  async getTournamentSnapshot(): Promise<{
    activeSeason: { tournament: TournamentRecord; fixtures: FixtureRecord[] } | null;
    history: TournamentRecord[];
  }> {
    const tRes = await this.pool.query(
      "SELECT * FROM tournaments ORDER BY season_number DESC",
    );
    const all = tRes.rows.map(mapTournamentRow);
    const active = all.find((t) => t.status === "live") ?? all[0] ?? null;
    const history = all.filter((t) => t.status === "completed");

    if (!active) {
      return { activeSeason: null, history };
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
