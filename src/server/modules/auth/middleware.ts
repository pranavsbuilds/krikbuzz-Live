import type { NextFunction, Request, Response } from "express";
import { getJwtSecret, verifyJwt, type JwtPayload } from "./jwt.js";
import type { UserStore } from "./types.js";

export interface AuthenticatedRequest extends Request {
  user?: JwtPayload;
}

export interface AuthGuards {
  requireAuth: (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ) => void;
  optionalAuth: (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ) => void;
  requireAdmin: (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ) => void;
  requireRootAdmin: (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ) => void;
}

function sendBlocked(res: Response, reason: string | null): void {
  res.status(403).json({
    error: reason?.trim()
      ? `Account suspended: ${reason.trim()}`
      : "Your account has been suspended",
    code: "ACCOUNT_BLOCKED",
  });
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || typeof authHeader !== "string") return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match ? match[1] : null;
}

function verifyRequestToken(
  req: Request,
  res: Response,
): JwtPayload | null {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: "Authentication required" });
    return null;
  }

  let secret: string;
  try {
    secret = getJwtSecret();
  } catch {
    res.status(500).json({ error: "Server auth is not configured" });
    return null;
  }

  try {
    return verifyJwt(token, secret);
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
    return null;
  }
}

export function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  const payload = verifyRequestToken(req, res);
  if (!payload) return;
  req.user = payload;
  next();
}

export function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  requireAuth(req, res, () => {
    if (!req.user || req.user.role !== "admin") {
      res.status(403).json({ error: "Admin role required" });
      return;
    }
    next();
  });
}

export function requireRootAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  requireAuth(req, res, () => {
    if (!req.user || req.user.role !== "admin" || !req.user.isRootAdmin) {
      res.status(403).json({ error: "Root admin role required" });
      return;
    }
    next();
  });
}

/**
 * DB-backed auth middleware that verifies live user existence, rejects
 * suspended accounts immediately (403 ACCOUNT_BLOCKED), and syncs fresh
 * role/isRootAdmin/name/email from UserStore on every guarded request.
 */
export function createAuthGuards(userStore: UserStore): AuthGuards {
  const requireLiveAuth = (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ): void => {
    const payload = verifyRequestToken(req, res);
    if (!payload) return;

    void userStore
      .findById(payload.sub)
      .then((user) => {
        if (!user) {
          res.status(401).json({ error: "Invalid or expired token" });
          return;
        }
        if (user.isBlocked) {
          sendBlocked(res, user.blockedReason);
          return;
        }
        req.user = {
          ...payload,
          email: user.email,
          name: user.name,
          role: user.role,
          isRootAdmin: user.isRootAdmin,
        };
        next();
      })
      .catch((err) => {
        console.error("Auth guard lookup error:", err);
        res.status(500).json({ error: "Internal server error" });
      });
  };

  const optionalLiveAuth = (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ): void => {
    const authHeader = req.headers.authorization;
    if (!authHeader || typeof authHeader !== "string" || !authHeader.trim()) {
      next();
      return;
    }
    requireLiveAuth(req, res, next);
  };

  const requireLiveAdmin = (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ): void => {
    requireLiveAuth(req, res, () => {
      if (!req.user || req.user.role !== "admin") {
        res.status(403).json({ error: "Admin role required" });
        return;
      }
      next();
    });
  };

  const requireLiveRootAdmin = (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ): void => {
    requireLiveAuth(req, res, () => {
      if (!req.user || req.user.role !== "admin" || !req.user.isRootAdmin) {
        res.status(403).json({ error: "Root admin role required" });
        return;
      }
      next();
    });
  };

  return {
    requireAuth: requireLiveAuth,
    optionalAuth: optionalLiveAuth,
    requireAdmin: requireLiveAdmin,
    requireRootAdmin: requireLiveRootAdmin,
  };
}
