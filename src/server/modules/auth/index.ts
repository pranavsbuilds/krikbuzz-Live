import { Router, type NextFunction, type Request, type Response } from "express";
import { createAuthGuards, type AuthenticatedRequest } from "./middleware.js";
import { AuthService, AuthValidationError, IpRateLimiter } from "./service.js";
import {
  AccountBlockedError,
  AdminLimitReachedError,
  EmailAlreadyExistsError,
  InvalidCredentialsError,
  InviteInvalidError,
  RootAdminProtectedError,
  type UserStore,
} from "./types.js";

function handleAuthError(err: unknown, res: Response): void {
  if (err instanceof AuthValidationError) {
    res.status(400).json({ error: err.message });
    return;
  }
  if (err instanceof InvalidCredentialsError) {
    res.status(401).json({ error: err.message });
    return;
  }
  if (err instanceof AccountBlockedError) {
    res.status(403).json({ error: err.message, code: err.code });
    return;
  }
  if (err instanceof RootAdminProtectedError) {
    res.status(403).json({ error: err.message });
    return;
  }
  if (err instanceof InviteInvalidError) {
    res.status(400).json({ error: err.message });
    return;
  }
  if (
    err instanceof EmailAlreadyExistsError ||
    err instanceof AdminLimitReachedError
  ) {
    res.status(409).json({ error: err.message });
    return;
  }
  console.error("Auth route error:", err);
  res.status(500).json({ error: "Internal server error" });
}

function makeRateLimitMiddleware(limiter: IpRateLimiter) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const result = limiter.consume(ip);
    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      res.status(429).json({
        error: "Too many auth requests. Please try again later.",
      });
      return;
    }
    next();
  };
}

export interface AuthRouterDeps {
  userStore: UserStore;
  rateLimiter?: IpRateLimiter;
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const service = new AuthService(deps.userStore);
  const guards = createAuthGuards(deps.userStore);
  const rateLimit = makeRateLimitMiddleware(
    deps.rateLimiter ?? new IpRateLimiter(),
  );

  router.post("/signup", rateLimit, async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      // Explicitly ignore any client-supplied role or isRootAdmin
      const result = await service.signup({
        name: body.name,
        email: body.email,
        password: body.password,
      });
      res.status(201).json(result);
    } catch (err) {
      handleAuthError(err, res);
    }
  });

  router.post("/login", rateLimit, async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const result = await service.login({
        email: body.email,
        password: body.password,
      });
      res.status(200).json(result);
    } catch (err) {
      handleAuthError(err, res);
    }
  });

  router.get(
    "/me",
    guards.requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const user = await service.getMe(req.user!.sub);
        res.status(200).json({ user });
      } catch (err) {
        handleAuthError(err, res);
      }
    },
  );

  router.post(
    "/accept-invite",
    rateLimit,
    async (req: Request, res: Response) => {
      try {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const result = await service.acceptInvite({
          token: body.token,
          email: body.email,
          name: body.name,
          password: body.password,
        });
        res.status(201).json(result);
      } catch (err) {
        handleAuthError(err, res);
      }
    },
  );

  return router;
}

export interface AdminRouterDeps {
  userStore: UserStore;
}

export function createAdminRouter(deps: AdminRouterDeps): Router {
  const router = Router();
  const service = new AuthService(deps.userStore);
  const guards = createAuthGuards(deps.userStore);

  router.use(guards.requireRootAdmin);

  router.get("/admins", async (_req: Request, res: Response) => {
    try {
      const data = await service.listAdminsAndInvites();
      res.status(200).json(data);
    } catch (err) {
      handleAuthError(err, res);
    }
  });

  router.post("/invites", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const host = req.get("host");
      const origin = host ? `${req.protocol}://${host}` : undefined;
      const result = await service.createInvite({
        createdBy: req.user!.sub,
        email: body.email,
        origin,
      });
      res.status(201).json(result);
    } catch (err) {
      handleAuthError(err, res);
    }
  });

  router.delete("/invites/:id", async (req: Request, res: Response) => {
    try {
      const inviteId = Array.isArray(req.params.id)
        ? req.params.id[0]
        : req.params.id;
      const revoked = await service.revokeInvite(inviteId);
      if (!revoked) {
        res.status(404).json({ error: "Pending invite not found" });
        return;
      }
      res.status(200).json({ revoked: true });
    } catch (err) {
      handleAuthError(err, res);
    }
  });

  router.delete("/admins/:id", async (req: Request, res: Response) => {
    try {
      const targetUserId = Array.isArray(req.params.id)
        ? req.params.id[0]
        : req.params.id;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const deleted = await service.deleteAdmin({
        targetUserId,
        confirm: body.confirm,
      });
      if (!deleted) {
        res.status(404).json({ error: "Invited admin not found" });
        return;
      }
      res.status(200).json({ deleted: true });
    } catch (err) {
      handleAuthError(err, res);
    }
  });

  return router;
}

// Fallback stub router when app is constructed without userStore dependencies
export const authRouter = Router();

export {
  getJwtSecret,
  hashPassword,
  signJwt,
  verifyJwt,
  verifyPassword,
  type JwtPayload,
  type SignTokenInput,
  type UserRole,
} from "./jwt.js";

export {
  createAuthGuards,
  requireAdmin,
  requireAuth,
  requireRootAdmin,
  type AuthGuards,
  type AuthenticatedRequest,
} from "./middleware.js";

export { MemoryUserStore } from "./memory-store.js";
export { PgUserStore } from "./pg-store.js";
export {
  AuthService,
  AuthValidationError,
  IpRateLimiter,
  hashInviteToken,
  type AuthResult,
  type CreatedInviteResult,
  type IpRateLimiterOptions,
  type RateLimitResult,
} from "./service.js";
export {
  AccountBlockedError,
  AdminLimitReachedError,
  EmailAlreadyExistsError,
  INVITE_RETENTION_DAYS,
  InvalidCredentialsError,
  InviteInvalidError,
  MAX_ADMINS,
  ROOT_ADMIN_SEED_ID,
  RootAdminProtectedError,
  toPublicInvite,
  toPublicUser,
  type AcceptInviteAtomicInput,
  type AcceptInviteAtomicResult,
  type AdminInviteRecord,
  type CreateInviteInput,
  type CreateUserInput,
  type PublicAdminInvite,
  type PublicUser,
  type SetUserBlockedInput,
  type UpdateRootAdminInput,
  type UserRecord,
  type UserStore,
} from "./types.js";
