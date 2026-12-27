import type { UserRole } from "../auth/jwt.js";
import type { TournamentRound } from "../simulator/tournament.js";
import type { ModerationSource } from "./moderation.js";

export type ModerationSurface = "fan_chat" | "ask_ai";
export type ChatScope = "tournament" | "match";

export const REPEAT_OFFENDER_THRESHOLD = 5;
export const DEFAULT_CHAT_LIST_LIMIT = 100;
export const MAX_CHAT_LIST_LIMIT = 200;
export const MAX_CHAT_TEXT_LENGTH = 280;
export const MAX_MODERATION_LOG_TEXT_LENGTH = 500;
export const DEFAULT_MODERATION_RETENTION_DAYS = 30;
export const DEFAULT_MODERATION_MAX_ROWS = 5_000;

export interface ChatMessageRecord {
  id: string;
  matchId: string;
  tournamentId: string | null;
  cycle: number;
  round: TournamentRound | null;
  slot: number | null;
  matchLabel: string | null;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
  createdAt: string;
}

export interface NewChatMessageInput {
  id?: string;
  matchId: string;
  tournamentId: string | null;
  cycle: number;
  round: TournamentRound | null;
  slot: number | null;
  matchLabel: string | null;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
  createdAt?: string;
}

export interface ModerationEventRecord {
  id: string;
  matchId: string;
  tournamentId: string | null;
  cycle: number | null;
  userId: string | null;
  userName: string | null;
  surface: ModerationSurface;
  messageText: string;
  decision: "block";
  category: string;
  reason: string;
  source: ModerationSource;
  model: string | null;
  confidence: number | null;
  createdAt: string;
}

export interface NewModerationEventInput {
  id?: string;
  matchId: string;
  tournamentId: string | null;
  cycle: number | null;
  userId: string | null;
  userName: string | null;
  surface: ModerationSurface;
  messageText: string;
  decision?: "block";
  category: string;
  reason: string;
  source: ModerationSource;
  model?: string | null;
  confidence?: number | null;
  createdAt?: string;
}

export interface RepeatOffenderRaw {
  userId: string;
  userName: string | null;
  fanChatStrikes: number;
  askAiStrikes: number;
  totalStrikes: number;
  flaggedForAction: boolean;
  lastOffenseAt: string;
  lastCategory: string;
  lastReason: string;
  lastSurface: ModerationSurface;
}

export interface RepeatOffenderSummary extends RepeatOffenderRaw {
  email: string | null;
  role: UserRole | null;
  isRootAdmin: boolean;
  isBlocked: boolean;
  blockedReason: string | null;
  blockedAt: string | null;
}

export interface ListChatMessagesQuery {
  matchId: string;
  scope: ChatScope;
  tournamentId?: string | null;
  cycle?: number;
  limit?: number;
}

export interface ChatStore {
  insertMessage(input: NewChatMessageInput): Promise<ChatMessageRecord>;
  listMessages(query: ListChatMessagesQuery): Promise<ChatMessageRecord[]>;
  recordModerationEvent(
    input: NewModerationEventInput,
  ): Promise<ModerationEventRecord>;
  countUserStrikes(userId: string): Promise<number>;
  listRepeatOffenders(minStrikes?: number): Promise<RepeatOffenderRaw[]>;
  listUserModerationEvents(
    userId: string | null,
    limit?: number,
  ): Promise<ModerationEventRecord[]>;
  pruneOldModerationEvents(
    retentionDays?: number,
    maxRows?: number,
  ): Promise<number>;
}
