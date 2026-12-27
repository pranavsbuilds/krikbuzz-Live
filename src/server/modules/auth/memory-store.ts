import { randomUUID } from "node:crypto";
import { KeyedMutex } from "../simulator/mutex.js";
import {
  AdminLimitReachedError,
  EmailAlreadyExistsError,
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

const AUTH_MUTEX_KEY = "auth";

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isLegacyOrCurrentRootAdmin(user: UserRecord): boolean {
  return (
    user.isRootAdmin ||
    (user.id === ROOT_ADMIN_SEED_ID && user.role === "admin")
  );
}

/**
 * In-memory UserStore mirroring PgUserStore semantics for unit tests and
 * zero-DB local development. Serializes mutations with KeyedMutex.
 */
export class MemoryUserStore implements UserStore {
  private readonly usersById = new Map<string, UserRecord>();
  private readonly userIdByEmail = new Map<string, string>();
  private readonly invitesById = new Map<string, AdminInviteRecord>();
  private readonly inviteIdByTokenHash = new Map<string, string>();
  private readonly mutex = new KeyedMutex();

  async findById(id: string): Promise<UserRecord | null> {
    const user = this.usersById.get(id);
    return user ? { ...user } : null;
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const id = this.userIdByEmail.get(normalizeEmail(email));
    if (!id) return null;
    const user = this.usersById.get(id);
    return user ? { ...user } : null;
  }

  async findRootAdmin(): Promise<UserRecord | null> {
    for (const user of this.usersById.values()) {
      if (user.isRootAdmin) return { ...user };
    }
    const legacy = this.usersById.get(ROOT_ADMIN_SEED_ID);
    if (legacy && legacy.role === "admin") {
      return { ...legacy };
    }
    return null;
  }

  async createUser(input: CreateUserInput): Promise<UserRecord> {
    return this.mutex.run(AUTH_MUTEX_KEY, async () => {
      const email = normalizeEmail(input.email);
      if (this.userIdByEmail.has(email)) {
        throw new EmailAlreadyExistsError();
      }
      const id = input.id ?? randomUUID();
      if (this.usersById.has(id)) {
        throw new Error(`User ID already exists: ${id}`);
      }
      const record: UserRecord = {
        id,
        email,
        passwordHash: input.passwordHash,
        name: input.name,
        role: input.role,
        isRootAdmin: Boolean(input.isRootAdmin),
        isBlocked: false,
        blockedAt: null,
        blockedReason: null,
        blockedBy: null,
        createdAt: input.createdAt ?? new Date().toISOString(),
      };
      this.usersById.set(id, record);
      this.userIdByEmail.set(email, id);
      return { ...record };
    });
  }

  async updateRootAdmin(
    id: string,
    input: UpdateRootAdminInput,
  ): Promise<UserRecord> {
    return this.mutex.run(AUTH_MUTEX_KEY, async () => {
      const existing = this.usersById.get(id);
      if (!existing || !isLegacyOrCurrentRootAdmin(existing)) {
        throw new Error("Root admin record not found");
      }
      const nextEmail = normalizeEmail(input.email);
      const ownerId = this.userIdByEmail.get(nextEmail);
      if (ownerId && ownerId !== id) {
        throw new EmailAlreadyExistsError();
      }
      if (existing.email !== nextEmail) {
        this.userIdByEmail.delete(existing.email);
        this.userIdByEmail.set(nextEmail, id);
      }
      const updated: UserRecord = {
        ...existing,
        email: nextEmail,
        passwordHash: input.passwordHash ?? existing.passwordHash,
        name: input.name ?? existing.name,
        role: "admin",
        isRootAdmin: true,
      };
      this.usersById.set(id, updated);
      return { ...updated };
    });
  }

  async listAdmins(): Promise<PublicUser[]> {
    const admins: UserRecord[] = [];
    for (const user of this.usersById.values()) {
      if (user.role === "admin") admins.push(user);
    }
    admins.sort((a, b) => {
      if (a.isRootAdmin !== b.isRootAdmin) {
        return a.isRootAdmin ? -1 : 1;
      }
      return a.createdAt.localeCompare(b.createdAt);
    });
    return admins.map(toPublicUser);
  }

  async countAdmins(): Promise<number> {
    let count = 0;
    for (const user of this.usersById.values()) {
      if (user.role === "admin") count += 1;
    }
    return count;
  }

  async deleteInvitedAdmin(id: string): Promise<boolean> {
    return this.mutex.run(AUTH_MUTEX_KEY, async () => {
      const existing = this.usersById.get(id);
      if (!existing) return false;
      if (existing.isRootAdmin) {
        throw new RootAdminProtectedError();
      }
      if (existing.role !== "admin") {
        return false;
      }
      this.usersById.delete(id);
      this.userIdByEmail.delete(existing.email);

      // Mirror Postgres ON DELETE SET NULL on admin_invites.{created_by, used_by}
      for (const [inviteId, invite] of this.invitesById.entries()) {
        if (invite.createdBy === id || invite.usedBy === id) {
          this.invitesById.set(inviteId, {
            ...invite,
            createdBy: invite.createdBy === id ? null : invite.createdBy,
            usedBy: invite.usedBy === id ? null : invite.usedBy,
          });
        }
      }
      return true;
    });
  }

  async setUserBlocked(
    id: string,
    input: SetUserBlockedInput,
  ): Promise<UserRecord | null> {
    return this.mutex.run(AUTH_MUTEX_KEY, async () => {
      const existing = this.usersById.get(id);
      if (!existing) return null;
      if (isLegacyOrCurrentRootAdmin(existing) && input.blocked) {
        throw new RootAdminProtectedError("Root admin cannot be blocked");
      }
      const updated: UserRecord = {
        ...existing,
        isBlocked: input.blocked,
        blockedAt: input.blocked ? new Date().toISOString() : null,
        blockedReason: input.blocked ? (input.reason?.trim() || null) : null,
        blockedBy: input.blocked ? (input.blockedBy ?? null) : null,
      };
      this.usersById.set(id, updated);
      return { ...updated };
    });
  }

  async deleteFanUser(id: string): Promise<boolean> {
    return this.mutex.run(AUTH_MUTEX_KEY, async () => {
      const existing = this.usersById.get(id);
      if (!existing) return false;
      if (isLegacyOrCurrentRootAdmin(existing)) {
        throw new RootAdminProtectedError();
      }
      if (existing.role !== "fan") {
        return false;
      }
      this.usersById.delete(id);
      this.userIdByEmail.delete(existing.email);
      return true;
    });
  }

  async createInvite(input: CreateInviteInput): Promise<AdminInviteRecord> {
    return this.mutex.run(AUTH_MUTEX_KEY, async () => {
      return this.insertInviteUnlocked(input);
    });
  }

  async createInviteAtomic(
    input: CreateInviteInput & { maxAdmins?: number; nowIso?: string },
  ): Promise<AdminInviteRecord> {
    return this.mutex.run(AUTH_MUTEX_KEY, async () => {
      const nowMs = Date.parse(input.nowIso ?? new Date().toISOString());
      const maxAdmins = input.maxAdmins ?? MAX_ADMINS;

      let adminCount = 0;
      for (const user of this.usersById.values()) {
        if (user.role === "admin") adminCount += 1;
      }
      let pendingCount = 0;
      for (const invite of this.invitesById.values()) {
        if (invite.usedAt === null && Date.parse(invite.expiresAt) > nowMs) {
          pendingCount += 1;
        }
      }
      if (adminCount + pendingCount >= maxAdmins) {
        throw new AdminLimitReachedError();
      }
      return this.insertInviteUnlocked(input);
    });
  }

  private insertInviteUnlocked(input: CreateInviteInput): AdminInviteRecord {
    if (this.inviteIdByTokenHash.has(input.tokenHash)) {
      throw new Error("Invite token hash already exists");
    }
    const id = input.id ?? randomUUID();
    const record: AdminInviteRecord = {
      id,
      tokenHash: input.tokenHash,
      email: input.email ? normalizeEmail(input.email) : null,
      createdBy: input.createdBy,
      expiresAt: input.expiresAt,
      usedAt: null,
      usedBy: null,
      createdAt: input.createdAt ?? new Date().toISOString(),
    };
    this.invitesById.set(id, record);
    this.inviteIdByTokenHash.set(record.tokenHash, id);
    return { ...record };
  }

  async listPendingInvites(
    nowIso: string = new Date().toISOString(),
  ): Promise<PublicAdminInvite[]> {
    const nowMs = Date.parse(nowIso);
    const pending: AdminInviteRecord[] = [];
    for (const invite of this.invitesById.values()) {
      if (invite.usedAt === null && Date.parse(invite.expiresAt) > nowMs) {
        pending.push(invite);
      }
    }
    pending.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return pending.map(toPublicInvite);
  }

  async countActivePendingInvites(
    nowIso: string = new Date().toISOString(),
  ): Promise<number> {
    const nowMs = Date.parse(nowIso);
    let count = 0;
    for (const invite of this.invitesById.values()) {
      if (invite.usedAt === null && Date.parse(invite.expiresAt) > nowMs) {
        count += 1;
      }
    }
    return count;
  }

  async revokeInvite(id: string): Promise<boolean> {
    return this.mutex.run(AUTH_MUTEX_KEY, async () => {
      const invite = this.invitesById.get(id);
      if (!invite || invite.usedAt !== null) return false;
      this.invitesById.delete(id);
      this.inviteIdByTokenHash.delete(invite.tokenHash);
      return true;
    });
  }

  async acceptInviteAtomic(
    input: AcceptInviteAtomicInput,
  ): Promise<AcceptInviteAtomicResult> {
    return this.mutex.run(AUTH_MUTEX_KEY, async () => {
      const nowIso = input.nowIso ?? new Date().toISOString();
      const nowMs = Date.parse(nowIso);
      const email = normalizeEmail(input.email);

      const inviteId = this.inviteIdByTokenHash.get(input.tokenHash);
      const invite = inviteId ? this.invitesById.get(inviteId) : undefined;
      if (!invite) {
        throw new InviteInvalidError("Invite token is invalid");
      }
      if (invite.usedAt !== null) {
        throw new InviteInvalidError("Invite token has already been used");
      }
      if (Date.parse(invite.expiresAt) <= nowMs) {
        throw new InviteInvalidError("Invite token has expired");
      }
      if (invite.email !== null && invite.email !== email) {
        throw new InviteInvalidError("Email does not match this invite");
      }
      // Strict no-fan-promotion rule: email must be brand new
      if (this.userIdByEmail.has(email)) {
        throw new EmailAlreadyExistsError();
      }

      let adminCount = 0;
      for (const user of this.usersById.values()) {
        if (user.role === "admin") adminCount += 1;
      }
      if (adminCount >= MAX_ADMINS) {
        throw new AdminLimitReachedError();
      }

      const userId = input.userId ?? randomUUID();
      const user: UserRecord = {
        id: userId,
        email,
        passwordHash: input.passwordHash,
        name: input.name,
        role: "admin",
        isRootAdmin: false,
        isBlocked: false,
        blockedAt: null,
        blockedReason: null,
        blockedBy: null,
        createdAt: nowIso,
      };
      const updatedInvite: AdminInviteRecord = {
        ...invite,
        usedAt: nowIso,
        usedBy: userId,
      };

      this.usersById.set(userId, user);
      this.userIdByEmail.set(email, userId);
      this.invitesById.set(invite.id, updatedInvite);

      return { user: { ...user }, invite: { ...updatedInvite } };
    });
  }

  async pruneStaleInvites(cutoffIso: string): Promise<number> {
    return this.mutex.run(AUTH_MUTEX_KEY, async () => {
      const cutoffMs = Date.parse(cutoffIso);
      let deleted = 0;
      for (const [id, invite] of this.invitesById.entries()) {
        const isStaleUsed =
          invite.usedAt !== null && Date.parse(invite.usedAt) < cutoffMs;
        const isStaleExpired =
          invite.usedAt === null && Date.parse(invite.expiresAt) < cutoffMs;
        if (isStaleUsed || isStaleExpired) {
          this.invitesById.delete(id);
          this.inviteIdByTokenHash.delete(invite.tokenHash);
          deleted += 1;
        }
      }
      return deleted;
    });
  }
}
