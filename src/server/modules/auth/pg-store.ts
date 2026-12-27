import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { UserRole } from "./jwt.js";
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

const ADMIN_CAP_LOCK_KEY = "krikbuzz_admin_cap";
const USER_COLUMNS =
  "id, email, password_hash, name, role, is_root_admin, is_blocked, blocked_at, blocked_reason, blocked_by, created_at";

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "23505"
  );
}

function mapUserRow(row: Record<string, unknown>): UserRecord {
  return {
    id: String(row.id),
    email: String(row.email),
    passwordHash: String(row.password_hash),
    name: String(row.name),
    role: String(row.role) as UserRole,
    isRootAdmin: Boolean(row.is_root_admin),
    isBlocked: Boolean(row.is_blocked),
    blockedAt: row.blocked_at
      ? new Date(row.blocked_at as string | Date).toISOString()
      : null,
    blockedReason:
      row.blocked_reason === null || row.blocked_reason === undefined
        ? null
        : String(row.blocked_reason),
    blockedBy:
      row.blocked_by === null || row.blocked_by === undefined
        ? null
        : String(row.blocked_by),
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

function mapInviteRow(row: Record<string, unknown>): AdminInviteRecord {
  return {
    id: String(row.id),
    tokenHash: String(row.token_hash),
    email: row.email === null || row.email === undefined ? null : String(row.email),
    createdBy:
      row.created_by === null || row.created_by === undefined
        ? null
        : String(row.created_by),
    expiresAt: new Date(row.expires_at as string | Date).toISOString(),
    usedAt: row.used_at
      ? new Date(row.used_at as string | Date).toISOString()
      : null,
    usedBy:
      row.used_by === null || row.used_by === undefined
        ? null
        : String(row.used_by),
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * PostgreSQL UserStore safe for Supabase Free transaction pooler (PgBouncer)
 * and capped pool sizes (PG_POOL_MAX=10). Callers must hash passwords BEFORE
 * calling acceptInviteAtomic so CPU-bound scryptSync never holds a DB client.
 */
export class PgUserStore implements UserStore {
  constructor(private readonly pool: Pool) {}

  async findById(id: string): Promise<UserRecord | null> {
    const res = await this.pool.query(
      `SELECT ${USER_COLUMNS}
       FROM users
       WHERE id = $1`,
      [id],
    );
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const res = await this.pool.query(
      `SELECT ${USER_COLUMNS}
       FROM users
       WHERE email = $1`,
      [normalizeEmail(email)],
    );
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  async findRootAdmin(): Promise<UserRecord | null> {
    const res = await this.pool.query(
      `SELECT ${USER_COLUMNS}
       FROM users
       WHERE is_root_admin = true OR (id = $1 AND role = 'admin')
       ORDER BY is_root_admin DESC, created_at ASC
       LIMIT 1`,
      [ROOT_ADMIN_SEED_ID],
    );
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  async createUser(input: CreateUserInput): Promise<UserRecord> {
    const id = input.id ?? randomUUID();
    const email = normalizeEmail(input.email);
    const createdAt = input.createdAt ?? new Date().toISOString();
    try {
      const res = await this.pool.query(
        `INSERT INTO users (id, email, password_hash, name, role, is_root_admin, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING ${USER_COLUMNS}`,
        [
          id,
          email,
          input.passwordHash,
          input.name,
          input.role,
          Boolean(input.isRootAdmin),
          createdAt,
        ],
      );
      return mapUserRow(res.rows[0]);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new EmailAlreadyExistsError();
      }
      throw err;
    }
  }

  async updateRootAdmin(
    id: string,
    input: UpdateRootAdminInput,
  ): Promise<UserRecord> {
    const email = normalizeEmail(input.email);
    try {
      const res = await this.pool.query(
        `UPDATE users
         SET email = $2,
             password_hash = COALESCE($3, password_hash),
             name = COALESCE($4, name),
             role = 'admin',
             is_root_admin = true
         WHERE id = $1 AND (is_root_admin = true OR (id = $5 AND role = 'admin'))
         RETURNING ${USER_COLUMNS}`,
        [id, email, input.passwordHash ?? null, input.name ?? null, ROOT_ADMIN_SEED_ID],
      );
      if (!res.rows[0]) {
        throw new Error("Root admin record not found");
      }
      return mapUserRow(res.rows[0]);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new EmailAlreadyExistsError();
      }
      throw err;
    }
  }

  async listAdmins(): Promise<PublicUser[]> {
    const res = await this.pool.query(
      `SELECT ${USER_COLUMNS}
       FROM users
       WHERE role = 'admin'
       ORDER BY is_root_admin DESC, created_at ASC`,
    );
    return res.rows.map((row) => toPublicUser(mapUserRow(row)));
  }

  async countAdmins(): Promise<number> {
    const res = await this.pool.query(
      `SELECT COUNT(*)::int AS count FROM users WHERE role = 'admin'`,
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  async deleteInvitedAdmin(id: string): Promise<boolean> {
    return withTransaction(this.pool, async (client) => {
      const found = await client.query(
        `SELECT role, is_root_admin FROM users WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const row = found.rows[0];
      if (!row) return false;
      if (row.is_root_admin) {
        throw new RootAdminProtectedError();
      }
      if (String(row.role) !== "admin") {
        return false;
      }
      // admin_invites.{created_by, used_by} use ON DELETE SET NULL
      const del = await client.query(
        `DELETE FROM users WHERE id = $1 AND role = 'admin' AND is_root_admin = false`,
        [id],
      );
      return (del.rowCount ?? 0) > 0;
    });
  }

  async setUserBlocked(
    id: string,
    input: SetUserBlockedInput,
  ): Promise<UserRecord | null> {
    return withTransaction(this.pool, async (client) => {
      const found = await client.query(
        `SELECT role, is_root_admin FROM users WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const row = found.rows[0];
      if (!row) return null;
      const isRoot =
        Boolean(row.is_root_admin) ||
        (id === ROOT_ADMIN_SEED_ID && String(row.role) === "admin");
      if (isRoot && input.blocked) {
        throw new RootAdminProtectedError("Root admin cannot be blocked");
      }
      const res = input.blocked
        ? await client.query(
            `UPDATE users
             SET is_blocked = true,
                 blocked_at = now(),
                 blocked_reason = $2,
                 blocked_by = $3
             WHERE id = $1
             RETURNING ${USER_COLUMNS}`,
            [id, input.reason?.trim() || null, input.blockedBy ?? null],
          )
        : await client.query(
            `UPDATE users
             SET is_blocked = false,
                 blocked_at = NULL,
                 blocked_reason = NULL,
                 blocked_by = NULL
             WHERE id = $1
             RETURNING ${USER_COLUMNS}`,
            [id],
          );
      return res.rows[0] ? mapUserRow(res.rows[0]) : null;
    });
  }

  async deleteFanUser(id: string): Promise<boolean> {
    return withTransaction(this.pool, async (client) => {
      const found = await client.query(
        `SELECT role, is_root_admin FROM users WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const row = found.rows[0];
      if (!row) return false;
      const isRoot =
        Boolean(row.is_root_admin) ||
        (id === ROOT_ADMIN_SEED_ID && String(row.role) === "admin");
      if (isRoot) {
        throw new RootAdminProtectedError();
      }
      if (String(row.role) !== "fan") {
        return false;
      }
      const del = await client.query(
        `DELETE FROM users WHERE id = $1 AND role = 'fan' AND is_root_admin = false`,
        [id],
      );
      return (del.rowCount ?? 0) > 0;
    });
  }

  async createInvite(input: CreateInviteInput): Promise<AdminInviteRecord> {
    const id = input.id ?? randomUUID();
    const email = input.email ? normalizeEmail(input.email) : null;
    const createdAt = input.createdAt ?? new Date().toISOString();
    const res = await this.pool.query(
      `INSERT INTO admin_invites (id, token_hash, email, created_by, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, token_hash, email, created_by, expires_at, used_at, used_by, created_at`,
      [id, input.tokenHash, email, input.createdBy, input.expiresAt, createdAt],
    );
    return mapInviteRow(res.rows[0]);
  }

  async createInviteAtomic(
    input: CreateInviteInput & { maxAdmins?: number; nowIso?: string },
  ): Promise<AdminInviteRecord> {
    const id = input.id ?? randomUUID();
    const email = input.email ? normalizeEmail(input.email) : null;
    const maxAdmins = input.maxAdmins ?? MAX_ADMINS;

    return withTransaction(this.pool, async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        ADMIN_CAP_LOCK_KEY,
      ]);

      const nowIso = input.nowIso ?? new Date().toISOString();
      const createdAt = input.createdAt ?? nowIso;

      const adminRes = await client.query(
        `SELECT COUNT(*)::int AS count FROM users WHERE role = 'admin'`,
      );
      const pendingRes = await client.query(
        `SELECT COUNT(*)::int AS count
         FROM admin_invites
         WHERE used_at IS NULL AND expires_at > $1`,
        [nowIso],
      );
      const total =
        Number(adminRes.rows[0]?.count ?? 0) +
        Number(pendingRes.rows[0]?.count ?? 0);
      if (total >= maxAdmins) {
        throw new AdminLimitReachedError();
      }

      const res = await client.query(
        `INSERT INTO admin_invites (id, token_hash, email, created_by, expires_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, token_hash, email, created_by, expires_at, used_at, used_by, created_at`,
        [id, input.tokenHash, email, input.createdBy, input.expiresAt, createdAt],
      );
      return mapInviteRow(res.rows[0]);
    });
  }

  async listPendingInvites(
    nowIso: string = new Date().toISOString(),
  ): Promise<PublicAdminInvite[]> {
    const res = await this.pool.query(
      `SELECT id, token_hash, email, created_by, expires_at, used_at, used_by, created_at
       FROM admin_invites
       WHERE used_at IS NULL AND expires_at > $1
       ORDER BY created_at ASC`,
      [nowIso],
    );
    return res.rows.map((row) => toPublicInvite(mapInviteRow(row)));
  }

  async countActivePendingInvites(
    nowIso: string = new Date().toISOString(),
  ): Promise<number> {
    const res = await this.pool.query(
      `SELECT COUNT(*)::int AS count
       FROM admin_invites
       WHERE used_at IS NULL AND expires_at > $1`,
      [nowIso],
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  async revokeInvite(id: string): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM admin_invites WHERE id = $1 AND used_at IS NULL`,
      [id],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async acceptInviteAtomic(
    input: AcceptInviteAtomicInput,
  ): Promise<AcceptInviteAtomicResult> {
    const email = normalizeEmail(input.email);
    const userId = input.userId ?? randomUUID();

    try {
      return await withTransaction(this.pool, async (client) => {
        // Transaction-scoped advisory lock (safe under PgBouncer transaction pooling)
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
          ADMIN_CAP_LOCK_KEY,
        ]);

        const inviteRes = await client.query(
          `SELECT id, token_hash, email, created_by, expires_at, used_at, used_by, created_at
           FROM admin_invites
           WHERE token_hash = $1
           FOR UPDATE`,
          [input.tokenHash],
        );
        const inviteRow = inviteRes.rows[0];
        if (!inviteRow) {
          throw new InviteInvalidError("Invite token is invalid");
        }
        // Capture current timestamp after acquiring locks so lock wait cannot bypass expiry
        const nowIso = input.nowIso ?? new Date().toISOString();
        const invite = mapInviteRow(inviteRow);
        if (invite.usedAt !== null) {
          throw new InviteInvalidError("Invite token has already been used");
        }
        if (Date.parse(invite.expiresAt) <= Date.parse(nowIso)) {
          throw new InviteInvalidError("Invite token has expired");
        }
        if (invite.email !== null && invite.email !== email) {
          throw new InviteInvalidError("Email does not match this invite");
        }

        // Strict no-fan-promotion rule: email must not match any existing user
        const existingUser = await client.query(
          `SELECT 1 FROM users WHERE email = $1 LIMIT 1`,
          [email],
        );
        if ((existingUser.rowCount ?? 0) > 0) {
          throw new EmailAlreadyExistsError();
        }

        const countRes = await client.query(
          `SELECT COUNT(*)::int AS count FROM users WHERE role = 'admin'`,
        );
        if (Number(countRes.rows[0]?.count ?? 0) >= MAX_ADMINS) {
          throw new AdminLimitReachedError();
        }

        const userRes = await client.query(
          `INSERT INTO users (id, email, password_hash, name, role, is_root_admin, created_at)
           VALUES ($1, $2, $3, $4, 'admin', false, $5)
           RETURNING ${USER_COLUMNS}`,
          [userId, email, input.passwordHash, input.name, nowIso],
        );

        const updatedInviteRes = await client.query(
          `UPDATE admin_invites
           SET used_at = $2, used_by = $3
           WHERE id = $1
           RETURNING id, token_hash, email, created_by, expires_at, used_at, used_by, created_at`,
          [invite.id, nowIso, userId],
        );

        return {
          user: mapUserRow(userRes.rows[0]),
          invite: mapInviteRow(updatedInviteRes.rows[0]),
        };
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new EmailAlreadyExistsError();
      }
      throw err;
    }
  }

  async pruneStaleInvites(cutoffIso: string): Promise<number> {
    const res = await this.pool.query(
      `DELETE FROM admin_invites
       WHERE (used_at IS NOT NULL AND used_at < $1)
          OR (used_at IS NULL AND expires_at < $1)`,
      [cutoffIso],
    );
    return res.rowCount ?? 0;
  }
}
