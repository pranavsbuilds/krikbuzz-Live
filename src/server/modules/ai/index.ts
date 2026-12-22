import { Router } from "express";

// M6 & G2: Non-blocking ball commentary, DB-grounded Ask the match, moderation, innings summary
export const aiRouter = Router();

export {
  buildFallbackCommentary,
  type BallCommentaryInput,
} from "./templates.js";

export {
  createCommentaryGenerator,
  generateBallCommentary,
  type CommentaryGenerator,
  type CommentaryGeneratorConfig,
  type CommentaryResult,
} from "./commentary.js";
