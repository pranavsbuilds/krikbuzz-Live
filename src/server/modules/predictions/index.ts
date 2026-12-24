import { Router, type Response } from "express";
import { requireAuth, type AuthenticatedRequest } from "../auth/middleware.js";
import {
  PredictionConflictError,
  type MatchStore,
} from "../matches/types.js";
import type { KeyedMutex } from "../simulator/mutex.js";
import {
  PredictionLockedError,
  PredictionNotFoundError,
  PredictionValidationError,
  PredictionsService,
} from "./service.js";

function handlePredictionError(err: unknown, res: Response): void {
  if (err instanceof PredictionValidationError) {
    res.status(400).json({ error: err.message });
    return;
  }
  if (err instanceof PredictionNotFoundError) {
    res.status(404).json({ error: err.message });
    return;
  }
  if (err instanceof PredictionLockedError || err instanceof PredictionConflictError) {
    res.status(409).json({ error: err.message });
    return;
  }
  console.error("Predictions route error:", err);
  res.status(500).json({ error: "Internal server error" });
}

export interface PredictionsRouterDeps {
  store: MatchStore;
  mutex?: KeyedMutex;
  onActivity?: (matchId?: string) => void;
}

export function createPredictionsRouter(deps: PredictionsRouterDeps): Router {
  const router = Router();
  const service = new PredictionsService({
    store: deps.store,
    mutex: deps.mutex,
  });

  // Contract: POST /api/matches/:id/predictions { innings, over, bucket }
  router.post(
    "/:id/predictions",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const matchId = String(req.params.id);
        deps.onActivity?.(matchId);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const prediction = await service.placePrediction({
          matchId,
          userId: req.user!.sub,
          userName: req.user!.name,
          innings: body.innings,
          over: body.over,
          bucket: body.bucket,
        });
        res.status(201).json({ prediction });
      } catch (err) {
        handlePredictionError(err, res);
      }
    },
  );

  // Edit prediction bucket before the over locks (duplicate POST still returns 409)
  router.put(
    "/:id/predictions",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const matchId = String(req.params.id);
        deps.onActivity?.(matchId);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const prediction = await service.updatePrediction({
          matchId,
          userId: req.user!.sub,
          userName: req.user!.name,
          innings: body.innings,
          over: body.over,
          bucket: body.bucket,
        });
        res.status(200).json({ prediction });
      } catch (err) {
        handlePredictionError(err, res);
      }
    },
  );

  // Authenticated fan's own predictions for the current cycle
  router.get(
    "/:id/predictions",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const matchId = String(req.params.id);
        deps.onActivity?.(matchId);
        const data = await service.getUserPredictions(matchId, req.user!.sub);
        res.status(200).json(data);
      } catch (err) {
        handlePredictionError(err, res);
      }
    },
  );

  // Contract: GET /api/matches/:id/leaderboard
  router.get("/:id/leaderboard", async (req, res: Response) => {
    try {
      const matchId = String(req.params.id);
      deps.onActivity?.(matchId);
      const data = await service.getLeaderboard(matchId);
      res.status(200).json(data);
    } catch (err) {
      handlePredictionError(err, res);
    }
  });

  return router;
}

// Fallback stub router when app is constructed without store dependencies
export const predictionsRouter = Router();

export {
  PREDICTION_BUCKETS,
  bucketForRuns,
  isValidBucket,
  resolveInningsSettlement,
  scorePrediction,
  type InningsSettlementPlan,
  type OverSettlement,
} from "./scoring.js";

export {
  PredictionLockedError,
  PredictionNotFoundError,
  PredictionValidationError,
  PredictionsService,
  VALID_BUCKETS,
  toPublicPrediction,
  type PredictionMutationInput,
  type PublicPrediction,
} from "./service.js";
