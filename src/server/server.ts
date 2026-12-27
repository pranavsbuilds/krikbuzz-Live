import "./env.js";
import http from "node:http";
import next from "next";
import { closePool, getPool, resolveDatabaseUrl } from "./db/index.js";
import { runMigrations } from "./db/migrations.js";
import {
  DEMO_MATCH_ID,
  seedAdminUserFromEnv,
  seedAdminUserInStore,
  seedDemoMatch,
} from "./db/seed.js";
import { createApp } from "./index.js";
import {
  INVITE_RETENTION_DAYS,
  MemoryUserStore,
  PgUserStore,
  type UserStore,
} from "./modules/auth/index.js";
import {
  MemoryChatStore,
  PgChatStore,
  createModerationService,
  type ChatStore,
} from "./modules/chat/index.js";
import { MemoryMatchStore, PgMatchStore, type MatchStore } from "./modules/matches/index.js";
import {
  DemoSimulatorLoop,
  SimulatorService,
  parseIdleTimeoutMs,
} from "./modules/simulator/index.js";
import { MatchWsHub } from "./modules/ws/index.js";

const dev = process.env.NODE_ENV !== "production";
const port = Number(process.env.PORT ?? 3000);
const simAutoStart = (process.env.SIM_AUTO_START ?? "true").toLowerCase() !== "false";
const simIntervalMs = Number(process.env.SIM_INTERVAL_MS ?? 2500);
const simIdleTimeoutMs = parseIdleTimeoutMs(process.env.SIM_IDLE_TIMEOUT_MS);
const ballRetentionCount = Number(process.env.BALL_RETENTION_COUNT ?? 5000);
const tournamentRetentionCount = Number(process.env.TOURNAMENT_RETENTION_COUNT ?? 1150);
const maxReplayBalls = Number(process.env.MAX_REPLAY_BALLS ?? 500);

async function initStores(): Promise<{
  store: MatchStore;
  userStore: UserStore;
  chatStore: ChatStore;
}> {
  if (resolveDatabaseUrl()) {
    const pool = getPool();
    await runMigrations(pool);
    await seedAdminUserFromEnv(pool);
    const pgUserStore = new PgUserStore(pool);
    const cutoffIso = new Date(
      Date.now() - INVITE_RETENTION_DAYS * 86_400_000,
    ).toISOString();
    await pgUserStore.pruneStaleInvites(cutoffIso);
    const pgStore = new PgMatchStore(pool);
    await seedDemoMatch(pgStore);
    const pgChatStore = new PgChatStore(pool);
    await pgChatStore.pruneOldModerationEvents();
    return { store: pgStore, userStore: pgUserStore, chatStore: pgChatStore };
  }

  if (!dev) {
    throw new Error("DATABASE_URL is required in production");
  }

  console.warn(
    "[Krikbuzz Live] DATABASE_URL not set — using in-memory MatchStore, UserStore & ChatStore for local dev.",
  );
  const memStore = new MemoryMatchStore();
  await seedDemoMatch(memStore);
  const memUserStore = new MemoryUserStore();
  await seedAdminUserInStore(memUserStore);
  const memChatStore = new MemoryChatStore();
  return { store: memStore, userStore: memUserStore, chatStore: memChatStore };
}

async function main() {
  const { store, userStore, chatStore } = await initStores();
  const moderationService = createModerationService();
  let demoLoop: DemoSimulatorLoop | null = null;
  const onActivity = () => demoLoop?.touchActivity();

  const hub = new MatchWsHub({ store, onActivity, maxReplayBalls });
  const simulatorService = new SimulatorService({
    store,
    broadcast: (matchId, event) => hub.broadcast(matchId, event),
    retentionCount: ballRetentionCount,
    tournamentRetentionCount,
  });
  demoLoop = new DemoSimulatorLoop(simulatorService, {
    matchId: DEMO_MATCH_ID,
    intervalMs: simIntervalMs,
    idleTimeoutMs: simIdleTimeoutMs,
    getActiveClients: () => hub.getClientCount(DEMO_MATCH_ID),
  });

  const nextApp = next({ dev });
  const handle = nextApp.getRequestHandler();
  await nextApp.prepare();

  const app = createApp({
    store,
    userStore,
    chatStore,
    moderationService,
    broadcast: (matchId, event) => hub.broadcast(matchId, event),
    simulatorService,
    onActivity,
    maxReplayBalls,
  });

  // Delegate non-API, non-WS HTTP requests to Next.js
  app.all("*splat", (req, res) => {
    return handle(req, res);
  });

  const server = http.createServer(app);
  hub.attach(server);

  server.listen(port, () => {
    console.log(`Krikbuzz Live listening on http://localhost:${port}`);
    if (simAutoStart) {
      demoLoop.start();
      console.log(
        `[Simulator] Auto-loop started for match "${DEMO_MATCH_ID}" every ${simIntervalMs}ms`,
      );
    }
  });

  const shutdown = async () => {
    demoLoop.stop();
    await simulatorService.flushCommentary();
    await hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closePool();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
