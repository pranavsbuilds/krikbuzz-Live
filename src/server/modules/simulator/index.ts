import { Router } from "express";
import { requireAdmin } from "../auth/index.js";
import { isValidScenario, SIMULATE_SCENARIOS } from "./engine.js";
import { MatchNotFoundError, type SimulatorService } from "./service.js";

export function createSimulatorRouter(
  service: SimulatorService,
  onActivity?: (matchId?: string) => void,
): Router {
  const router = Router();

  // Required contract: POST /api/matches/:id/simulate (admin only)
  router.post("/:id/simulate", requireAdmin, async (req, res) => {
    const matchId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const rawScenario = req.body?.scenario;
    const scenario = rawScenario === undefined ? "random" : rawScenario;

    if (!isValidScenario(scenario)) {
      res.status(400).json({
        error: "Invalid scenario",
        allowed: SIMULATE_SCENARIOS,
      });
      return;
    }

    onActivity?.(matchId);
    try {
      const result = await service.stepMatch(matchId, scenario);
      res.json(result);
    } catch (err) {
      if (err instanceof MatchNotFoundError) {
        res.status(404).json({ error: err.message });
        return;
      }
      console.error("Simulate step error:", err);
      res.status(500).json({ error: "Failed to simulate delivery" });
    }
  });

  return router;
}

// Always-live demo match simulator (>= 1 ball / 3s) + admin-only step endpoint
export const simulatorRouter = Router();

export {
  DemoSimulatorLoop,
  parseIdleTimeoutMs,
  type DemoSimulatorLoopOptions,
} from "./loop.js";
export {
  MatchNotFoundError,
  SimulatorService,
  type SimulatorHooks,
  type SimulatorServiceOptions,
  type StepMatchResult,
} from "./service.js";
export {
  SIMULATE_SCENARIOS,
  isValidScenario,
  type SimulateScenario,
} from "./engine.js";
