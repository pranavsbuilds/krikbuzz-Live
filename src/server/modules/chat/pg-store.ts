import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { UserRole } from "../auth/jwt.js";
import type { TournamentRound } from "../simulator/tournament.js";
import type { ModerationSource } from "./moderation.js";
import {
  DEFAULT_CHAT_LIST_LIMIT,
  DEFAULT_MODERATION_MAX_ROWS,
  DEFAULT_MODERATION_RETENTION_DAYS,
  MAX_CHAT_LIST_LIMIT,
  MAX_MODERATION_LOG_TEXT_LENGTH,
  REPEAT_OFFENDER_THRESHOLD,
  type ChatMessageRecord,
  type ChatStore,
  type ListChatMessagesQuery,
  type ModerationEventRecord,
  type ModerationSurface,
  type NewChatMessageInput,
  type NewModerationEventInput,
  type RepeatOffenderRaw,
} from "./types.js";

function mapChatRow(row: Record<string, unknown>): ChatMessageRecord {
  return {
    id: String(row.id),
    matchId: String(row.match_id),
    tournamentId:
      row.tournament_id === null || row.tournament_id === undefined
        ? null
        : String(row.tournament_id),
    cycle: Number(row.cycle),
    round:
      row.round === null || row.round === undefined
        ? null
        : (String(row.round) as TournamentRound),
    slot: row.slot === null || row.slot === undefined ? null : Number(row.slot),
    matchLabel:
      row.match_label === null || row.match_label === undefined
        ? null
        : String(row.match_label),
    userId: String(row.user_id),
    userName: String(row.user_name),
    userRole: String(row.user_role) as UserRole,
    text: String(row.text),
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

function mapEventRow(row: Record<string, unknown>): ModerationEventRecord {
  return {
    id: String(row.id),
    matchId: String(row.match_id),
    tournamentId:
      row.tournament_id === null || row.tournament_id === undefined
        ? null
        : String(row.tournament_id),
    cycle: row.cycle === null || row.cycle === undefined ? null : Number(row.cycle),
    userId:
      row.user_id === null || row.user_id === undefined ? null : String(row.user_id),
    userName:
      row.user_name === null || row.user_name === undefined
        ? null
        : String(row.user_name),
    surface: String(row.surface) as ModerationSurface,
    messageText: String(row.message_text),
    decision: "block",
    category: String(row.category),
    reason: String(row.reason),
    source: String(row.source) as ModerationSource,
    model: row.model === null || row.model === undefined ? null : String(row.model),
    confidence:
      row.confidence === null || row.confidence === undefined
        ? null
        : Number(row.confidence),
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

export class PgChatStore implements ChatStore {
  constructor(private readonly pool: Pool) {}

  async insertMessage(input: NewChatMessageInput): Promise<ChatMessageRecord> {
    const id = input.id ?? randomUUID();
    const createdAt = input.createdAt ?? new Date().toISOString();
    const res = await this.pool.query(
      `INSERT INTO chat_messages
         (id, match_id, tournament_id, cycle, round, slot, match_label, user_id, user_name, user_role, text, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [
        id,
        input.matchId,
        input.tournamentId,
        input.cycle,
        input.round,
        input.slot,
        input.matchLabel,
        input.userId,
        input.userName,
        input.userRole,
        input.text,
        createdAt,
      ],
    );
    return mapChatRow(res.rows[0]);
  }

  async listMessages(query: ListChatMessagesQuery): Promise<ChatMessageRecord[]> {
    const limit = Math.min(
      MAX_CHAT_LIST_LIMIT,
      Math.max(1, Math.floor(query.limit ?? DEFAULT_CHAT_LIST_LIMIT)),
    );

    const useMatchScope = query.scope === "match" || !query.tournamentId;
    const res = useMatchScope
      ? await this.pool.query(
          `SELECT * FROM (
             SELECT * FROM chat_messages
             WHERE match_id = $1 AND ($2::int IS NULL OR cycle = $2)
             ORDER BY created_at DESC, id DESC
             LIMIT $3
           ) sub
           ORDER BY created_at ASC, id ASC`,
          [query.matchId, query.cycle ?? null, limit],
        )
      : await this.pool.query(
          `SELECT * FROM (
             SELECT * FROM chat_messages
             WHERE match_id = $1 AND tournament_id = $2
             ORDER BY created_at DESC, id DESC
             LIMIT $3
           ) sub
           ORDER BY created_at ASC, id ASC`,
          [query.matchId, query.tournamentId, limit],
        );

    return res.rows.map(mapChatRow);
  }

  async recordModerationEvent(
    input: NewModerationEventInput,
  ): Promise<ModerationEventRecord> {
    const id = input.id ?? randomUUID();
    const createdAt = input.createdAt ?? new Date().toISOString();
    const res = await this.pool.query(
      `INSERT INTO moderation_events
         (id, match_id, tournament_id, cycle, user_id, user_name, surface, message_text, decision, category, reason, source, model, confidence, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'block', $9, $10, $11, $12, $13, $14)
       RETURNING *`,
      [
        id,
        input.matchId,
        input.tournamentId,
        input.cycle,
        input.userId,
        input.userName,
        input.surface,
        input.messageText.slice(0, MAX_MODERATION_LOG_TEXT_LENGTH),
        input.category,
        input.reason,
        input.source,
        input.model ?? null,
        input.confidence ?? null,
        createdAt,
      ],
    );
    return mapEventRow(res.rows[0]);
  }

  async countUserStrikes(userId: string): Promise<number> {
    const res = await this.pool.query(
      `SELECT COUNT(*)::int AS count FROM moderation_events WHERE user_id = $1`,
      [userId],
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  async listRepeatOffenders(minStrikes: number = 1): Promise<RepeatOffenderRaw[]> {
    const safeMin = Math.max(1, Math.floor(minStrikes));
    const res = await this.pool.query(
      `WITH ranked AS (
         SELECT
           user_id,
           user_name,
           surface,
           category,
           reason,
           created_at,
           ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at DESC, id DESC) AS rn
         FROM moderation_events
         WHERE user_id IS NOT NULL
       ),
       agg AS (
         SELECT
           user_id,
           COUNT(*) FILTER (WHERE surface = 'fan_chat')::int AS fan_chat_strikes,
           COUNT(*) FILTER (WHERE surface = 'ask_ai')::int AS ask_ai_strikes,
           COUNT(*)::int AS total_strikes,
           MAX(created_at) AS last_offense_at
         FROM moderation_events
         WHERE user_id IS NOT NULL
         GROUP BY user_id
         HAVING COUNT(*) >= $1
       )
       SELECT
         a.user_id,
         r.user_name,
         a.fan_chat_strikes,
         a.ask_ai_strikes,
         a.total_strikes,
         a.last_offense_at,
         r.category AS last_category,
         r.reason AS last_reason,
         r.surface AS last_surface
       FROM agg a
       JOIN ranked r ON r.user_id = a.user_id AND r.rn = 1
       ORDER BY a.total_strikes DESC, a.last_offense_at DESC`,
      [safeMin],
    );

    return res.rows.map((row) => {
      const total = Number(row.total_strikes);
      return {
        userId: String(row.user_id),
        userName:
          row.user_name === null || row.user_name === undefined
            ? null
            : String(row.user_name),
        fanChatStrikes: Number(row.fan_chat_strikes),
        askAiStrikes: Number(row.ask_ai_strikes),
        totalStrikes: total,
        flaggedForAction: total > REPEAT_OFFENDER_THRESHOLD,
        lastOffenseAt: new Date(row.last_offense_at as string | Date).toISOString(),
        lastCategory: String(row.last_category),
        lastReason: String(row.last_reason),
        lastSurface: String(row.last_surface) as ModerationSurface,
      };
    });
  }

  async listUserModerationEvents(
    userId: string | null,
    limit: number = 30,
  ): Promise<ModerationEventRecord[]> {
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    const res = userId
      ? await this.pool.query(
          `SELECT * FROM moderation_events
           WHERE user_id = $1
           ORDER BY created_at DESC, id DESC
           LIMIT $2`,
          [userId, safeLimit],
        )
      : await this.pool.query(
          `SELECT * FROM moderation_events
           ORDER BY created_at DESC, id DESC
           LIMIT $1`,
          [safeLimit],
        );
    return res.rows.map(mapEventRow);
  }

  async pruneOldModerationEvents(
    retentionDays: number = DEFAULT_MODERATION_RETENTION_DAYS,
    maxRows: number = DEFAULT_MODERATION_MAX_ROWS,
  ): Promise<number> {
    const cutoffIso = new Date(
      Date.now() - Math.max(1, retentionDays) * 86_400_000,
    ).toISOString();
    const safeMax = Math.max(100, Math.floor(maxRows));
    const ageRes = await this.pool.query(
      `DELETE FROM moderation_events WHERE created_at < $1`,
      [cutoffIso],
    );
    const capRes = await this.pool.query(
      `DELETE FROM moderation_events
       WHERE id IN (
         SELECT id FROM moderation_events
         ORDER BY created_at DESC, id DESC
         OFFSET $1
       )`,
      [safeMax],
    );
    return (ageRes.rowCount ?? 0) + (capRes.rowCount ?? 0);
  }
}
