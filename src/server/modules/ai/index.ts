import { Router } from "express";

// M6 & G2: Non-blocking ball commentary, DB-grounded Ask the match, moderation, innings summary
export const aiRouter = Router();

export {
  buildFallbackCommentary,
  outcomeKey,
  type BallCommentaryInput,
  type CommentaryOutcomeKey,
} from "./templates.js";

export {
  DEFAULT_AI_OUTCOMES,
  DEFAULT_COMMENTARY_TIMEOUT_MS,
  DEFAULT_CONTEXT_SIZE,
  DEFAULT_GROQ_MODEL,
  DEFAULT_MAX_CONCURRENT,
  DEFAULT_MAX_QUEUE,
  ballFacts,
  cleanLine,
  createCommentaryGenerator,
  generateBallCommentary,
  lineIsGrounded,
  parseAiOutcomes,
  type CommentaryGenerator,
  type CommentaryGeneratorConfig,
  type CommentaryResult,
} from "./commentary.js";

export {
  DEFAULT_ASK_MAX_ANSWER_LENGTH,
  DEFAULT_ASK_MAX_QUESTION_LENGTH,
  DEFAULT_ASK_RATE_LIMIT_PER_MIN,
  DEFAULT_ASK_TIMEOUT_MS,
  DEFAULT_RATE_LIMIT_MAX_KEYS,
  REFUSAL,
  answerIsGrounded,
  askMatch,
  collectNumbers,
  createAiRouter,
  createAskProvidersFromEnv,
  createAskRateLimiter,
  matchIntent,
  numbersInText,
  type AiRouterConfig,
  type AskMatchOptions,
  type AskProviderAdapter,
  type AskProviderName,
  type AskResponse,
  type ToolPick,
  type ToolSchema,
} from "./ask.js";
