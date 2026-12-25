import express, { type Express } from "express";
import { authRouter } from "./modules/auth/index.js";
import {
  createMatchesRouter,
  createTournamentRouter,
  matchesRouter,
  type MatchStore,
} from "./modules/matches/index.js";
import {
  createPredictionsRouter,
  predictionsRouter,
} from "./modules/predictions/index.js";
import { chatRouter } from "./modules/chat/index.js";
import { aiRouter, createAiRouter } from "./modules/ai/index.js";
import {
  createSimulatorRouter,
  simulatorRouter,
  type SimulatorService,
} from "./modules/simulator/index.js";

export interface AppDependencies {
  store?: MatchStore;
  simulatorService?: SimulatorService;
  onActivity?: (matchId?: string) => void;
  maxReplayBalls?: number;
}

export function createApp(deps?: AppDependencies): Express {
  const app = express();

  app.use(express.json());

  // Required contract: GET /api/health -> { "status": "ok" }
  // Intentionally does NOT call onActivity so uptime monitors do not keep Neon awake.
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // Modular monolith route mounts
  app.use("/api/auth", authRouter);
  app.use(
    "/api/matches",
    deps?.store
      ? createMatchesRouter(deps.store, deps.onActivity, {
          maxReplayBalls: deps.maxReplayBalls,
        })
      : matchesRouter,
  );
  app.use(
    "/api/matches",
    deps?.store
      ? createPredictionsRouter({
          store: deps.store,
          mutex: deps.simulatorService?.getMutex(),
          onActivity: deps.onActivity,
        })
      : predictionsRouter,
  );
  app.use("/api/matches", chatRouter);
  app.use(
    "/api/matches",
    deps?.store
      ? createAiRouter({ store: deps.store, onActivity: deps.onActivity })
      : aiRouter,
  );
  app.use(
    "/api/matches",
    deps?.simulatorService
      ? createSimulatorRouter(deps.simulatorService, deps.onActivity)
      : simulatorRouter,
  );

  if (deps?.store) {
    app.use("/api/tournament", createTournamentRouter(deps.store, deps.onActivity));
  }

  return app;
}
