import { createHash, randomBytes } from "node:crypto";
import { validatePasswordStrength } from "../../../lib/auth-validation.js";
import { hashPassword, signJwt, verifyPassword } from "./jwt.js";
import {
  AdminLimitReachedError,
  EmailAlreadyExistsError,
  INVITE_RETENTION_DAYS,
  InvalidCredentialsError,
  MAX_ADMINS,
  toPublicInvite,
  toPublicUser,
  type PublicAdminInvite,
  type PublicUser,
  type UserStore,
} from "./types.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_INVITE_TTL_HOURS = 24;

export class AuthValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthValidationError";
  }
}

export function hashInviteToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

function validateName(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AuthValidationError("Name is required");
  }
  const trimmed = raw.trim();
  if (trimmed.length < 2 || trimmed.length > 80) {
    throw new AuthValidationError("Name must be between 2 and 80 characters");
  }
  return trimmed;
}

function validateEmail(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AuthValidationError("Email is required");
  }
  const normalized = raw.trim().toLowerCase();
  if (
    normalized.length === 0 ||
    normalized.length > 254 ||
    !EMAIL_RE.test(normalized)
  ) {
    throw new AuthValidationError("A valid email address (<= 254 chars) is required");
  }
  return normalized;
}

function validateOptionalEmail(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw new AuthValidationError("Email must be a string");
  }
  if (raw.trim().length === 0) return null;
  return validateEmail(raw);
}

function validatePassword(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AuthValidationError("Password is required");
  }
  const check = validatePasswordStrength(raw);
  if (!check.valid) {
    throw new AuthValidationError(check.message);
  }
  return raw;
}

function validateInviteToken(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AuthValidationError("Invite token is required");
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 256) {
    throw new AuthValidationError("Invite token is invalid");
  }
  return trimmed;
}

export interface IpRateLimiterOptions {
  windowMs?: number;
  maxRequests?: number;
  maxKeys?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
}

/**
 * Bounded per-IP sliding-window rate limiter designed for 512 MB Render Free
 * containers: sweeps expired entries and caps tracked IP keys (default 10,000).
 */
export class IpRateLimiter {
  readonly windowMs: number;
  readonly maxRequests: number;
  readonly maxKeys: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options?: IpRateLimiterOptions) {
    this.windowMs = options?.windowMs ?? 60_000;
    this.maxRequests = options?.maxRequests ?? 20;
    this.maxKeys = options?.maxKeys ?? 10_000;
  }

  get size(): number {
    return this.buckets.size;
  }

  consume(key: string, nowMs: number = Date.now()): RateLimitResult {
    const windowStart = nowMs - this.windowMs;
    const existing = this.buckets.get(key);
    const active = existing
      ? existing.filter((ts) => ts > windowStart)
      : [];

    if (!existing && this.buckets.size >= this.maxKeys) {
      this.evictStaleOrOldest(windowStart);
    }

    if (active.length >= this.maxRequests) {
      // Refresh LRU position and preserve pruned active timestamps
      this.buckets.delete(key);
      this.buckets.set(key, active);
      const oldestActive = active[0] ?? nowMs;
      const retryMs = Math.max(1, oldestActive + this.windowMs - nowMs);
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil(retryMs / 1000),
        remaining: 0,
      };
    }

    active.push(nowMs);
    // Re-insert so Map iteration order tracks most recently seen keys
    this.buckets.delete(key);
    this.buckets.set(key, active);

    return {
      allowed: true,
      retryAfterSeconds: 0,
      remaining: Math.max(0, this.maxRequests - active.length),
    };
  }

  private evictStaleOrOldest(windowStart: number): void {
    for (const [k, timestamps] of this.buckets.entries()) {
      const latest = timestamps[timestamps.length - 1];
      if (latest === undefined || latest <= windowStart) {
        this.buckets.delete(k);
      }
      if (this.buckets.size < this.maxKeys) return;
    }

    while (this.buckets.size >= this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }
  }
}

export interface AuthResult {
  token: string;
  user: PublicUser;
}

export interface CreatedInviteResult {
  invite: PublicAdminInvite;
  inviteToken: string;
  inviteUrl: string;
}

export class AuthService {
  constructor(private readonly userStore: UserStore) {}

  async signup(input: {
    name: unknown;
    email: unknown;
    password: unknown;
  }): Promise<AuthResult> {
    const name = validateName(input.name);
    const email = validateEmail(input.email);
    const password = validatePassword(input.password);

    // Avoid scrypt CPU work if email is already registered
    const existing = await this.userStore.findByEmail(email);
    if (existing) {
      throw new EmailAlreadyExistsError();
    }

    const passwordHash = hashPassword(password);
    const user = await this.userStore.createUser({
      email,
      passwordHash,
      name,
      role: "fan",
      isRootAdmin: false,
    });

    const token = signJwt({
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      isRootAdmin: user.isRootAdmin,
    });
    return { token, user: toPublicUser(user) };
  }

  async login(input: { email: unknown; password: unknown }): Promise<AuthResult> {
    if (typeof input.email !== "string" || typeof input.password !== "string") {
      throw new AuthValidationError("Email and password are required");
    }
    const email = input.email.trim().toLowerCase();
    const password = input.password;
    if (!email || !password) {
      throw new AuthValidationError("Email and password are required");
    }
    if (email.length > 254 || password.length > 128) {
      throw new InvalidCredentialsError();
    }

    const user = await this.userStore.findByEmail(email);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      throw new InvalidCredentialsError();
    }

    const token = signJwt({
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      isRootAdmin: user.isRootAdmin,
    });
    return { token, user: toPublicUser(user) };
  }

  async getMe(userId: string): Promise<PublicUser> {
    const user = await this.userStore.findById(userId);
    if (!user) {
      throw new InvalidCredentialsError("Invalid or expired token");
    }
    return toPublicUser(user);
  }

  async listAdminsAndInvites(): Promise<{
    admins: PublicUser[];
    pendingInvites: PublicAdminInvite[];
    maxAdmins: number;
  }> {
    const [admins, pendingInvites] = await Promise.all([
      this.userStore.listAdmins(),
      this.userStore.listPendingInvites(),
    ]);
    return { admins, pendingInvites, maxAdmins: MAX_ADMINS };
  }

  async createInvite(input: {
    createdBy: string;
    email?: unknown;
    origin?: string;
    ttlHours?: number;
  }): Promise<CreatedInviteResult> {
    const email = validateOptionalEmail(input.email);

    const cutoffIso = new Date(
      Date.now() - INVITE_RETENTION_DAYS * 86_400_000,
    ).toISOString();
    await this.userStore.pruneStaleInvites(cutoffIso);

    const [adminCount, pendingCount] = await Promise.all([
      this.userStore.countAdmins(),
      this.userStore.countActivePendingInvites(),
    ]);
    if (adminCount + pendingCount >= MAX_ADMINS) {
      throw new AdminLimitReachedError();
    }

    const inviteToken = randomBytes(32).toString("base64url");
    const tokenHash = hashInviteToken(inviteToken);
    const ttlMs = (input.ttlHours ?? DEFAULT_INVITE_TTL_HOURS) * 3_600_000;
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();

    const invite = await this.userStore.createInvite({
      tokenHash,
      email,
      createdBy: input.createdBy,
      expiresAt,
    });

    const path = `/accept-invite?token=${encodeURIComponent(inviteToken)}`;
    const inviteUrl = input.origin ? `${input.origin}${path}` : path;

    return {
      invite: toPublicInvite(invite),
      inviteToken,
      inviteUrl,
    };
  }

  async acceptInvite(input: {
    token: unknown;
    email: unknown;
    name: unknown;
    password: unknown;
  }): Promise<AuthResult> {
    const token = validateInviteToken(input.token);
    const email = validateEmail(input.email);
    const name = validateName(input.name);
    const password = validatePassword(input.password);

    // Hash BEFORE entering PgUserStore transaction or MemoryUserStore mutex
    const passwordHash = hashPassword(password);
    const { user } = await this.userStore.acceptInviteAtomic({
      tokenHash: hashInviteToken(token),
      email,
      name,
      passwordHash,
    });

    const jwtToken = signJwt({
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      isRootAdmin: user.isRootAdmin,
    });
    return { token: jwtToken, user: toPublicUser(user) };
  }

  async revokeInvite(id: string): Promise<boolean> {
    return this.userStore.revokeInvite(id);
  }

  async deleteAdmin(input: {
    targetUserId: string;
    confirm: unknown;
  }): Promise<boolean> {
    if (input.confirm !== true) {
      throw new AuthValidationError(
        "Delete confirmation required: send { confirm: true }",
      );
    }
    return this.userStore.deleteInvitedAdmin(input.targetUserId);
  }
}
