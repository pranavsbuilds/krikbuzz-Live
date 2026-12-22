import express, { type Express } from "express";
import { authRouter } from "./modules/auth/index.js";
import { matchesRouter } from "./modules/matches/index.js";
import { predictionsRouter } from "./modules/predictions/index.js";
import { chatRouter } from "./modules/chat/index.js";
import { aiRouter } from "./modules/ai/index.js";
import { simulatorRouter } from "./modules/simulator/index.js";

export function createApp(): Express {
  const app = express();

  app.use(express.json());

  // Required contract: GET /api/health -> { "status": "ok" }
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // Modular monolith route mounts
  app.use("/api/auth", authRouter);
  app.use("/api/matches", matchesRouter);
  app.use("/api/matches", predictionsRouter);
  app.use("/api/matches", chatRouter);
  app.use("/api/matches", aiRouter);
  app.use("/api/matches", simulatorRouter);

  return app;
}
