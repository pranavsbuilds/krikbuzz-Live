import express, { type Express } from "express";
import { authRouter } from "./modules/auth/index.js";
import {
  createMatchesRouter,
  createTournamentRouter,
  matchesRouter,
  type MatchStore,
} from "./modules/matches/index.js";
import { predictionsRouter } from "./modules/predictions/index.js";
import { chatRouter } from "./modules/chat/index.js";
import { aiRouter } from "./modules/ai/index.js";
import {
  createSimulatorRouter,
  simulatorRouter,
  type SimulatorService,
} from "./modules/simulator/index.js";

export interface AppDependencies {
  store?: MatchStore;
  simulatorService?: SimulatorService;
}

export function createApp(deps?: AppDependencies): Express {
  const app = express();

  app.use(express.json());

  // Required contract: GET /api/health -> { "status": "ok" }
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // Modular monolith route mounts
  app.use("/api/auth", authRouter);
  app.use(
    "/api/matches",
    deps?.store ? createMatchesRouter(deps.store) : matchesRouter,
  );
  app.use("/api/matches", predictionsRouter);
  app.use("/api/matches", chatRouter);
  app.use("/api/matches", aiRouter);
  app.use(
    "/api/matches",
    deps?.simulatorService
      ? createSimulatorRouter(deps.simulatorService)
      : simulatorRouter,
  );

  if (deps?.store) {
    app.use("/api/tournament", createTournamentRouter(deps.store));
  }

  return app;
}
