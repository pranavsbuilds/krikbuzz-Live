import { Router, type Response } from "express";
import {
  RootAdminProtectedError,
  createAuthGuards,
  toPublicUser,
  type AuthenticatedRequest,
  type UserStore,
} from "../auth/index.js";
import { MemoryChatStore } from "./memory-store.js";
import { REPEAT_OFFENDER_THRESHOLD, type ChatStore, type RepeatOffenderSummary } from "./types.js";

export interface ModerationAdminRouterDeps {
  chatStore: ChatStore;
  userStore: UserStore;
}

export function createModerationAdminRouter(
  deps: ModerationAdminRouterDeps,
): Router {
  const router = Router();
  const guards = createAuthGuards(deps.userStore);

  router.use("/moderation", guards.requireAdmin);

  router.get("/moderation/offenders", async (req, res: Response) => {
    try {
      const rawMin = Number(req.query.minStrikes);
      const minStrikes =
        Number.isFinite(rawMin) && rawMin >= 1 ? Math.floor(rawMin) : 1;

      const rawOffenders = await deps.chatStore.listRepeatOffenders(minStrikes);
      const enriched: RepeatOffenderSummary[] = await Promise.all(
        rawOffenders.map(async (off) => {
          const user = await deps.userStore.findById(off.userId);
          return {
            ...off,
            userName: user?.name ?? off.userName,
            email: user?.email ?? null,
            role: user?.role ?? null,
            isRootAdmin: user?.isRootAdmin ?? false,
            isBlocked: user?.isBlocked ?? false,
            blockedReason: user?.blockedReason ?? null,
            blockedAt: user?.blockedAt ?? null,
          };
        }),
      );

      res.status(200).json({
        threshold: REPEAT_OFFENDER_THRESHOLD,
        offenders: enriched,
        summary: {
          totalFlagged: enriched.length,
          overThreshold: enriched.filter((o) => o.flaggedForAction).length,
          blockedCount: enriched.filter((o) => o.isBlocked).length,
          totalEvents: enriched.reduce((sum, o) => sum + o.totalStrikes, 0),
        },
      });
    } catch (err) {
      console.error("GET /api/admin/moderation/offenders error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  });

  router.get("/moderation/events", async (req, res: Response) => {
    try {
      const userId =
        typeof req.query.userId === "string" && req.query.userId.trim()
          ? req.query.userId.trim()
          : null;
      const rawLimit = Number(req.query.limit);
      const limit =
        Number.isFinite(rawLimit) && rawLimit >= 1
          ? Math.min(100, Math.floor(rawLimit))
          : 30;
      const events = await deps.chatStore.listUserModerationEvents(userId, limit);
      res.status(200).json({ events });
    } catch (err) {
      console.error("GET /api/admin/moderation/events error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  });

  router.post(
    "/moderation/users/:id/block",
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const targetId = String(req.params.id);
        if (targetId === req.user!.sub) {
          res.status(403).json({ error: "You cannot block your own account" });
          return;
        }
        const target = await deps.userStore.findById(targetId);
        if (!target) {
          res.status(404).json({ error: "User not found" });
          return;
        }
        if (target.isRootAdmin) {
          res.status(403).json({ error: "Root admin cannot be blocked" });
          return;
        }
        if (target.role === "admin" && !req.user!.isRootAdmin) {
          res.status(403).json({ error: "Only root admin can block another admin" });
          return;
        }

        const body = (req.body ?? {}) as { reason?: unknown };
        const reason =
          typeof body.reason === "string" && body.reason.trim()
            ? body.reason.trim().slice(0, 200)
            : "Suspended by moderator for repeated abuse";

        const updated = await deps.userStore.setUserBlocked(targetId, {
          blocked: true,
          reason,
          blockedBy: req.user!.sub,
        });
        if (!updated) {
          res.status(404).json({ error: "User not found" });
          return;
        }
        res.status(200).json({ user: toPublicUser(updated) });
      } catch (err) {
        if (err instanceof RootAdminProtectedError) {
          res.status(403).json({ error: err.message });
          return;
        }
        console.error("POST /api/admin/moderation/users/:id/block error:", err);
        res.status(500).json({ error: "Internal server error" });
      }
    },
  );

  router.post(
    "/moderation/users/:id/unblock",
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const targetId = String(req.params.id);
        const target = await deps.userStore.findById(targetId);
        if (!target) {
          res.status(404).json({ error: "User not found" });
          return;
        }
        if (target.role === "admin" && !req.user!.isRootAdmin) {
          res.status(403).json({ error: "Only root admin can unblock another admin" });
          return;
        }

        const updated = await deps.userStore.setUserBlocked(targetId, {
          blocked: false,
        });
        if (!updated) {
          res.status(404).json({ error: "User not found" });
          return;
        }
        res.status(200).json({ user: toPublicUser(updated) });
      } catch (err) {
        console.error("POST /api/admin/moderation/users/:id/unblock error:", err);
        res.status(500).json({ error: "Internal server error" });
      }
    },
  );

  router.delete(
    "/moderation/users/:id",
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const targetId = String(req.params.id);
        const body = (req.body ?? {}) as { confirm?: unknown };
        if (body.confirm !== true) {
          res.status(400).json({
            error: "Delete confirmation required: send { confirm: true }",
          });
          return;
        }
        if (targetId === req.user!.sub) {
          res.status(403).json({ error: "You cannot delete your own account" });
          return;
        }
        const target = await deps.userStore.findById(targetId);
        if (!target) {
          res.status(404).json({ error: "User not found" });
          return;
        }
        if (target.isRootAdmin || target.role !== "fan") {
          res.status(403).json({
            error: "Only fan accounts can be deleted from moderation",
          });
          return;
        }

        const deleted = await deps.userStore.deleteFanUser(targetId);
        if (!deleted) {
          res.status(403).json({
            error: "Only fan accounts can be deleted from moderation",
          });
          return;
        }
        if (deps.chatStore instanceof MemoryChatStore) {
          deps.chatStore.deleteUserData(targetId);
        }
        res.status(200).json({ deleted: true });
      } catch (err) {
        if (err instanceof RootAdminProtectedError) {
          res.status(403).json({ error: err.message });
          return;
        }
        console.error("DELETE /api/admin/moderation/users/:id error:", err);
        res.status(500).json({ error: "Internal server error" });
      }
    },
  );

  return router;
}
