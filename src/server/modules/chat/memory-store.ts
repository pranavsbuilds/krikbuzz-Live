import { randomUUID } from "node:crypto";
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
  type NewChatMessageInput,
  type NewModerationEventInput,
  type RepeatOffenderRaw,
} from "./types.js";

const MAX_MEMORY_MESSAGES = 1_000;

export class MemoryChatStore implements ChatStore {
  private readonly messages: ChatMessageRecord[] = [];
  private readonly events: ModerationEventRecord[] = [];

  async insertMessage(input: NewChatMessageInput): Promise<ChatMessageRecord> {
    const record: ChatMessageRecord = {
      id: input.id ?? randomUUID(),
      matchId: input.matchId,
      tournamentId: input.tournamentId,
      cycle: input.cycle,
      round: input.round,
      slot: input.slot,
      matchLabel: input.matchLabel,
      userId: input.userId,
      userName: input.userName,
      userRole: input.userRole,
      text: input.text,
      createdAt: input.createdAt ?? new Date().toISOString(),
    };
    this.messages.push(record);
    if (this.messages.length > MAX_MEMORY_MESSAGES) {
      this.messages.splice(0, this.messages.length - MAX_MEMORY_MESSAGES);
    }
    return { ...record };
  }

  async listMessages(query: ListChatMessagesQuery): Promise<ChatMessageRecord[]> {
    const limit = Math.min(
      MAX_CHAT_LIST_LIMIT,
      Math.max(1, Math.floor(query.limit ?? DEFAULT_CHAT_LIST_LIMIT)),
    );

    const filtered = this.messages.filter((m) => {
      if (m.matchId !== query.matchId) return false;
      if (query.scope === "match") {
        return query.cycle !== undefined ? m.cycle === query.cycle : true;
      }
      if (query.tournamentId) {
        return m.tournamentId === query.tournamentId;
      }
      return query.cycle !== undefined ? m.cycle === query.cycle : true;
    });

    // Return newest `limit` messages in chronological ascending order
    return filtered.slice(-limit).map((m) => ({ ...m }));
  }

  async recordModerationEvent(
    input: NewModerationEventInput,
  ): Promise<ModerationEventRecord> {
    const record: ModerationEventRecord = {
      id: input.id ?? randomUUID(),
      matchId: input.matchId,
      tournamentId: input.tournamentId,
      cycle: input.cycle,
      userId: input.userId,
      userName: input.userName,
      surface: input.surface,
      messageText: input.messageText.slice(0, MAX_MODERATION_LOG_TEXT_LENGTH),
      decision: "block",
      category: input.category,
      reason: input.reason,
      source: input.source,
      model: input.model ?? null,
      confidence: input.confidence ?? null,
      createdAt: input.createdAt ?? new Date().toISOString(),
    };
    this.events.push(record);
    return { ...record };
  }

  async countUserStrikes(userId: string): Promise<number> {
    let count = 0;
    for (const evt of this.events) {
      if (evt.userId === userId) count += 1;
    }
    return count;
  }

  async listRepeatOffenders(minStrikes: number = 1): Promise<RepeatOffenderRaw[]> {
    const safeMin = Math.max(1, Math.floor(minStrikes));
    const grouped = new Map<string, RepeatOffenderRaw>();

    for (const evt of this.events) {
      if (!evt.userId) continue;
      const existing = grouped.get(evt.userId);
      if (!existing) {
        grouped.set(evt.userId, {
          userId: evt.userId,
          userName: evt.userName,
          fanChatStrikes: evt.surface === "fan_chat" ? 1 : 0,
          askAiStrikes: evt.surface === "ask_ai" ? 1 : 0,
          totalStrikes: 1,
          flaggedForAction: false,
          lastOffenseAt: evt.createdAt,
          lastCategory: evt.category,
          lastReason: evt.reason,
          lastSurface: evt.surface,
        });
      } else {
        existing.totalStrikes += 1;
        if (evt.surface === "fan_chat") existing.fanChatStrikes += 1;
        if (evt.surface === "ask_ai") existing.askAiStrikes += 1;
        if (evt.userName) existing.userName = evt.userName;
        if (evt.createdAt >= existing.lastOffenseAt) {
          existing.lastOffenseAt = evt.createdAt;
          existing.lastCategory = evt.category;
          existing.lastReason = evt.reason;
          existing.lastSurface = evt.surface;
        }
      }
    }

    return [...grouped.values()]
      .filter((row) => row.totalStrikes >= safeMin)
      .map((row) => ({
        ...row,
        flaggedForAction: row.totalStrikes > REPEAT_OFFENDER_THRESHOLD,
      }))
      .sort((a, b) => {
        if (b.totalStrikes !== a.totalStrikes) return b.totalStrikes - a.totalStrikes;
        return b.lastOffenseAt.localeCompare(a.lastOffenseAt);
      });
  }

  async listUserModerationEvents(
    userId: string | null,
    limit: number = 30,
  ): Promise<ModerationEventRecord[]> {
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    return this.events
      .filter((evt) => (userId ? evt.userId === userId : true))
      .slice(-safeLimit)
      .reverse()
      .map((evt) => ({ ...evt }));
  }

  async pruneOldModerationEvents(
    retentionDays: number = DEFAULT_MODERATION_RETENTION_DAYS,
    maxRows: number = DEFAULT_MODERATION_MAX_ROWS,
  ): Promise<number> {
    const cutoffMs = Date.now() - Math.max(1, retentionDays) * 86_400_000;
    const before = this.events.length;
    const kept = this.events.filter((e) => Date.parse(e.createdAt) >= cutoffMs);
    kept.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const finalRows = kept.length > maxRows ? kept.slice(-maxRows) : kept;
    this.events.length = 0;
    this.events.push(...finalRows);
    return before - this.events.length;
  }

  /** Helper used by tests to mirror Postgres ON DELETE CASCADE on user deletion. */
  deleteUserData(userId: string): void {
    for (let i = this.messages.length - 1; i >= 0; i -= 1) {
      if (this.messages[i].userId === userId) this.messages.splice(i, 1);
    }
    for (let i = this.events.length - 1; i >= 0; i -= 1) {
      if (this.events[i].userId === userId) this.events.splice(i, 1);
    }
  }
}
