import { Router } from "express";

// M1: Auth & roles (signup, login, Bearer token verification, fan/admin middleware)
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
  requireAdmin,
  requireAuth,
  type AuthenticatedRequest,
} from "./middleware.js";
