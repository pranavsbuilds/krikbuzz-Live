import type { UserRole } from "./jwt.js";

export const MAX_ADMINS = 4;
export const INVITE_RETENTION_DAYS = 7;
export const ROOT_ADMIN_SEED_ID = "seed-admin";

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  name: string;
  role: UserRole;
  isRootAdmin: boolean;
  isBlocked: boolean;
  blockedAt: string | null;
  blockedReason: string | null;
  blockedBy: string | null;
  createdAt: string;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  isRootAdmin: boolean;
  isBlocked: boolean;
  blockedAt: string | null;
  blockedReason: string | null;
  createdAt: string;
}

export interface AdminInviteRecord {
  id: string;
  tokenHash: string;
  email: string | null;
  createdBy: string | null;
  expiresAt: string;
  usedAt: string | null;
  usedBy: string | null;
  createdAt: string;
}

export interface PublicAdminInvite {
  id: string;
  email: string | null;
  createdBy: string | null;
  expiresAt: string;
  usedAt: string | null;
  usedBy: string | null;
  createdAt: string;
}

export interface CreateUserInput {
  id?: string;
  email: string;
  passwordHash: string;
  name: string;
  role: UserRole;
  isRootAdmin?: boolean;
  createdAt?: string;
}

export interface UpdateRootAdminInput {
  email: string;
  passwordHash?: string;
  name?: string;
}

export interface CreateInviteInput {
  id?: string;
  tokenHash: string;
  email?: string | null;
  createdBy: string;
  expiresAt: string;
  createdAt?: string;
}

export interface AcceptInviteAtomicInput {
  tokenHash: string;
  email: string;
  name: string;
  /** Must be pre-hashed outside any transaction or mutex. */
  passwordHash: string;
  userId?: string;
  nowIso?: string;
}

export interface AcceptInviteAtomicResult {
  user: UserRecord;
  invite: AdminInviteRecord;
}

export function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    isRootAdmin: user.isRootAdmin,
    isBlocked: Boolean(user.isBlocked),
    blockedAt: user.blockedAt ?? null,
    blockedReason: user.blockedReason ?? null,
    createdAt: user.createdAt,
  };
}

export function toPublicInvite(invite: AdminInviteRecord): PublicAdminInvite {
  return {
    id: invite.id,
    email: invite.email,
    createdBy: invite.createdBy,
    expiresAt: invite.expiresAt,
    usedAt: invite.usedAt,
    usedBy: invite.usedBy,
    createdAt: invite.createdAt,
  };
}

export class EmailAlreadyExistsError extends Error {
  constructor(message = "An account with this email already exists") {
    super(message);
    this.name = "EmailAlreadyExistsError";
  }
}

export class InvalidCredentialsError extends Error {
  constructor(message = "Invalid email or password") {
    super(message);
    this.name = "InvalidCredentialsError";
  }
}

export class InviteInvalidError extends Error {
  constructor(message = "Invite token is invalid or expired") {
    super(message);
    this.name = "InviteInvalidError";
  }
}

export class AdminLimitReachedError extends Error {
  constructor(message = `Maximum admin limit (${MAX_ADMINS}) reached`) {
    super(message);
    this.name = "AdminLimitReachedError";
  }
}

export class RootAdminProtectedError extends Error {
  constructor(message = "Root admin cannot be deleted or modified via app") {
    super(message);
    this.name = "RootAdminProtectedError";
  }
}

export class AccountBlockedError extends Error {
  readonly code = "ACCOUNT_BLOCKED";

  constructor(reason?: string | null) {
    super(
      reason?.trim()
        ? `Account suspended: ${reason.trim()}`
        : "Your account has been suspended",
    );
    this.name = "AccountBlockedError";
  }
}

export interface SetUserBlockedInput {
  blocked: boolean;
  reason?: string | null;
  blockedBy?: string | null;
}

export interface UserStore {
  findById(id: string): Promise<UserRecord | null>;
  findByEmail(email: string): Promise<UserRecord | null>;
  findRootAdmin(): Promise<UserRecord | null>;
  createUser(input: CreateUserInput): Promise<UserRecord>;
  updateRootAdmin(id: string, input: UpdateRootAdminInput): Promise<UserRecord>;
  setUserBlocked(id: string, input: SetUserBlockedInput): Promise<UserRecord | null>;
  deleteFanUser(id: string): Promise<boolean>;
  listAdmins(): Promise<PublicUser[]>;
  countAdmins(): Promise<number>;
  deleteInvitedAdmin(id: string): Promise<boolean>;
  createInvite(input: CreateInviteInput): Promise<AdminInviteRecord>;
  createInviteAtomic(
    input: CreateInviteInput & { maxAdmins?: number; nowIso?: string },
  ): Promise<AdminInviteRecord>;
  listPendingInvites(nowIso?: string): Promise<PublicAdminInvite[]>;
  countActivePendingInvites(nowIso?: string): Promise<number>;
  revokeInvite(id: string): Promise<boolean>;
  acceptInviteAtomic(
    input: AcceptInviteAtomicInput,
  ): Promise<AcceptInviteAtomicResult>;
  pruneStaleInvites(cutoffIso: string): Promise<number>;
}
