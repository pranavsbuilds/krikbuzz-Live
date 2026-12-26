import express, { type Express } from "express";
import {
  authRouter,
  createAdminRouter,
  createAuthGuards,
  createAuthRouter,
  type IpRateLimiter,
  type UserStore,
} from "./modules/auth/index.js";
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
  userStore?: UserStore;
  simulatorService?: SimulatorService;
  onActivity?: (matchId?: string) => void;
  maxReplayBalls?: number;
  trustProxy?: number | boolean;
  rateLimiter?: IpRateLimiter;
}

export function createApp(deps?: AppDependencies): Express {
  const app = express();

  app.set(
    "trust proxy",
    deps?.trustProxy ?? (process.env.NODE_ENV === "production" ? 1 : false),
  );
  app.use(express.json());

  // Required contract: GET /api/health -> { "status": "ok" }
  // Intentionally does NOT call onActivity so uptime monitors do not keep Neon awake.
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // Modular monolith route mounts (/api/auth & /api/admin intentionally skip onActivity)
  app.use(
    "/api/auth",
    deps?.userStore
      ? createAuthRouter({
          userStore: deps.userStore,
          rateLimiter: deps.rateLimiter,
        })
      : authRouter,
  );
  if (deps?.userStore) {
    app.use("/api/admin", createAdminRouter({ userStore: deps.userStore }));
  }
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
  if (deps?.userStore && deps?.simulatorService) {
    const guards = createAuthGuards(deps.userStore);
    app.post("/api/matches/:id/simulate", guards.requireAdmin);
  }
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
