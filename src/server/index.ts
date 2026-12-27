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
import {
  chatRouter,
  createChatRouter,
  createModerationAdminRouter,
  type ChatRateLimiter,
  type ChatStore,
  type ModerationService,
} from "./modules/chat/index.js";
import { aiRouter, createAiRouter } from "./modules/ai/index.js";
import {
  createSimulatorRouter,
  simulatorRouter,
  type SimulatorService,
} from "./modules/simulator/index.js";
import type { WsMatchEvent } from "./modules/ws/hub.js";

export interface AppDependencies {
  store?: MatchStore;
  userStore?: UserStore;
  chatStore?: ChatStore;
  moderationService?: ModerationService;
  chatRateLimiter?: ChatRateLimiter;
  broadcast?: (matchId: string, event: WsMatchEvent) => void;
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

  const guards = deps?.userStore ? createAuthGuards(deps.userStore) : null;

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
    if (deps.chatStore) {
      app.use(
        "/api/admin",
        createModerationAdminRouter({
          chatStore: deps.chatStore,
          userStore: deps.userStore,
        }),
      );
    }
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
  app.use(
    "/api/matches",
    deps?.store && deps?.chatStore
      ? createChatRouter({
          store: deps.store,
          chatStore: deps.chatStore,
          userStore: deps.userStore,
          moderationService: deps.moderationService,
          rateLimiter: deps.chatRateLimiter,
          broadcast: deps.broadcast,
          onActivity: deps.onActivity,
        })
      : chatRouter,
  );
  app.use(
    "/api/matches",
    deps?.store
      ? createAiRouter({
          store: deps.store,
          onActivity: deps.onActivity,
          optionalAuth: guards?.optionalAuth,
          moderationService: deps.moderationService,
          chatStore: deps.chatStore,
        })
      : aiRouter,
  );
  if (guards && deps?.simulatorService) {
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
