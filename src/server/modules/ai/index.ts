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
