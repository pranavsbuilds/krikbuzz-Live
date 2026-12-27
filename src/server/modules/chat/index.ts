import { Router, type Response } from "express";
import {
  createAuthGuards,
  requireAuth as defaultRequireAuth,
  type AuthenticatedRequest,
  type UserStore,
} from "../auth/index.js";
import type { MatchRecord, MatchStore } from "../matches/types.js";
import { getTeamById } from "../simulator/teams.js";
import type { TournamentRound } from "../simulator/tournament.js";
import type { WsMatchEvent } from "../ws/hub.js";
import {
  createModerationService,
  sanitizeUserText,
  type ModerationService,
} from "./moderation.js";
import { ChatRateLimiter } from "./rate-limit.js";
import {
  DEFAULT_CHAT_LIST_LIMIT,
  MAX_CHAT_LIST_LIMIT,
  MAX_CHAT_TEXT_LENGTH,
  REPEAT_OFFENDER_THRESHOLD,
  type ChatScope,
  type ChatStore,
} from "./types.js";

function formatMatchContext(
  match: MatchRecord,
  fixtureRound: TournamentRound | null,
  fixtureSlot: number | null,
): {
  round: TournamentRound | null;
  slot: number | null;
  matchLabel: string;
} {
  const teamA = getTeamById(match.teamAId).shortName;
  const teamB = getTeamById(match.teamBId).shortName;
  const roundLabel =
    fixtureRound === "FINAL"
      ? "FINAL"
      : fixtureRound && fixtureSlot
        ? `${fixtureRound}${fixtureSlot}`
        : null;
  return {
    round: fixtureRound,
    slot: fixtureSlot,
    matchLabel: roundLabel ? `${roundLabel} · ${teamA} vs ${teamB}` : `${teamA} vs ${teamB}`,
  };
}

export interface ChatRouterDeps {
  store: MatchStore;
  chatStore: ChatStore;
  userStore?: UserStore;
  moderationService?: ModerationService;
  rateLimiter?: ChatRateLimiter;
  broadcast?: (matchId: string, event: WsMatchEvent) => void;
  onActivity?: (matchId?: string) => void;
}

export function createChatRouter(deps: ChatRouterDeps): Router {
  const router = Router();
  const moderation = deps.moderationService ?? createModerationService();
  const rateLimiter = deps.rateLimiter ?? new ChatRateLimiter();
  const authMiddleware = deps.userStore
    ? createAuthGuards(deps.userStore).requireAuth
    : defaultRequireAuth;

  // Public read: GET /api/matches/:id/chat?scope=tournament|match&limit=100
  router.get("/:id/chat", async (req, res: Response) => {
    try {
      const matchId = String(req.params.id).trim();
      deps.onActivity?.(matchId);
      const match = await deps.store.getMatch(matchId);
      if (!match) {
        res.status(404).json({ error: `Match not found: ${matchId}` });
        return;
      }

      const rawScope = typeof req.query.scope === "string" ? req.query.scope.trim().toLowerCase() : "tournament";
      const scope: ChatScope = rawScope === "match" ? "match" : "tournament";
      const rawLimit = Number(req.query.limit);
      const limit =
        Number.isFinite(rawLimit) && rawLimit >= 1
          ? Math.min(MAX_CHAT_LIST_LIMIT, Math.floor(rawLimit))
          : DEFAULT_CHAT_LIST_LIMIT;

      const messages = await deps.chatStore.listMessages({
        matchId,
        scope,
        tournamentId: match.tournamentId,
        cycle: match.cycle,
        limit,
      });

      res.status(200).json({
        matchId,
        scope,
        tournamentId: match.tournamentId,
        cycle: match.cycle,
        messages,
      });
    } catch (err) {
      console.error("GET /api/matches/:id/chat error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  });

  // Contract: POST /api/matches/:id/chat { text }
  router.post(
    "/:id/chat",
    authMiddleware,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const matchId = String(req.params.id).trim();
        deps.onActivity?.(matchId);

        const body = (req.body ?? {}) as { text?: unknown };
        if (typeof body.text !== "string") {
          res.status(400).json({ error: "text must be a non-empty string." });
          return;
        }
        const text = sanitizeUserText(body.text);
        if (!text || text.length > MAX_CHAT_TEXT_LENGTH) {
          res.status(400).json({
            error: `text must be between 1 and ${MAX_CHAT_TEXT_LENGTH} characters.`,
          });
          return;
        }

        const match = await deps.store.getMatch(matchId);
        if (!match) {
          res.status(404).json({ error: `Match not found: ${matchId}` });
          return;
        }

        const user = req.user!;
        const limitResult = rateLimiter.consume(user.sub, matchId);
        if (!limitResult.allowed) {
          res.setHeader("Retry-After", String(limitResult.retryAfterSeconds));
          res.status(429).json({
            error: "Rate limit exceeded (5 messages per 10 seconds).",
            retryAfterSeconds: limitResult.retryAfterSeconds,
          });
          return;
        }

        const isDuplicateFlood = rateLimiter.isDuplicateFlood(user.sub, matchId, text);
        const modResult = await moderation.moderateText(text, { isDuplicateFlood });

        if (modResult.decision === "block") {
          await deps.chatStore.recordModerationEvent({
            matchId,
            tournamentId: match.tournamentId,
            cycle: match.cycle,
            userId: user.sub,
            userName: user.name,
            surface: "fan_chat",
            messageText: text,
            category: modResult.category,
            reason: modResult.reason,
            source: modResult.source,
            model: modResult.model ?? null,
            confidence: modResult.confidence ?? null,
          });
          const strikeCount = await deps.chatStore.countUserStrikes(user.sub);
          res.status(422).json({
            error: "Message blocked by moderation",
            category: modResult.category,
            reason: modResult.reason,
            source: modResult.source,
            ...(modResult.model ? { model: modResult.model } : {}),
            strikeCount,
            warning: `Repeated violations (over ${REPEAT_OFFENDER_THRESHOLD}) may result in account suspension.`,
          });
          return;
        }

        const fixture = await deps.store.getFixtureByCycle(match.cycle);
        const ctx = formatMatchContext(
          match,
          fixture?.round ?? null,
          fixture?.slot ?? null,
        );

        const message = await deps.chatStore.insertMessage({
          matchId,
          tournamentId: match.tournamentId,
          cycle: match.cycle,
          round: ctx.round,
          slot: ctx.slot,
          matchLabel: ctx.matchLabel,
          userId: user.sub,
          userName: user.name,
          userRole: user.role,
          text,
        });

        deps.broadcast?.(matchId, {
          type: "chat_message",
          matchId,
          message,
        });

        res.status(201).json({ message });
      } catch (err) {
        console.error("POST /api/matches/:id/chat error:", err);
        res.status(500).json({ error: "Internal server error" });
      }
    },
  );

  return router;
}

// Fallback stub router when app is constructed without chat dependencies
export const chatRouter = Router();

export { createModerationAdminRouter, type ModerationAdminRouterDeps } from "./admin.js";
export { MemoryChatStore } from "./memory-store.js";
export { PgChatStore } from "./pg-store.js";
export {
  ChatRateLimiter,
  DEFAULT_CHAT_MAX_KEYS,
  DEFAULT_CHAT_RATE_LIMIT,
  DEFAULT_CHAT_WINDOW_MS,
  DEFAULT_DUPLICATE_LIMIT,
  normalizeChatTextForMatch,
} from "./rate-limit.js";
export {
  DEFAULT_MODERATION_FALLBACK_MODEL,
  DEFAULT_MODERATION_FALLBACK_PROVIDER,
  DEFAULT_MODERATION_MODEL,
  DEFAULT_MODERATION_PROVIDER,
  DEFAULT_MODERATION_TIMEOUT_MS,
  DEFAULT_OPENAI_MODERATION_MODEL,
  createModerationService,
  runDeterministicRules,
  sanitizeUserText,
  type ModerateTextOptions,
  type ModerationConfig,
  type ModerationProviderName,
  type ModerationResult,
  type ModerationService,
  type ModerationSource,
} from "./moderation.js";
export {
  DEFAULT_CHAT_LIST_LIMIT,
  DEFAULT_MODERATION_MAX_ROWS,
  DEFAULT_MODERATION_RETENTION_DAYS,
  MAX_CHAT_LIST_LIMIT,
  MAX_CHAT_TEXT_LENGTH,
  MAX_MODERATION_LOG_TEXT_LENGTH,
  REPEAT_OFFENDER_THRESHOLD,
  type ChatMessageRecord,
  type ChatScope,
  type ChatStore,
  type ListChatMessagesQuery,
  type ModerationEventRecord,
  type ModerationSurface,
  type NewChatMessageInput,
  type NewModerationEventInput,
  type RepeatOffenderRaw,
  type RepeatOffenderSummary,
} from "./types.js";
