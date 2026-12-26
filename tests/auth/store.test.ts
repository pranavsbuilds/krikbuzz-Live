import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MIGRATION_SQL } from "../../src/server/db/migrations.js";
import {
  seedAdminUserFromEnv,
  seedAdminUserInStore,
} from "../../src/server/db/seed.js";
import { hashPassword, verifyPassword } from "../../src/server/modules/auth/jwt.js";
import { MemoryUserStore } from "../../src/server/modules/auth/memory-store.js";
import { PgUserStore } from "../../src/server/modules/auth/pg-store.js";
import {
  AdminLimitReachedError,
  EmailAlreadyExistsError,
  InviteInvalidError,
  MAX_ADMINS,
  ROOT_ADMIN_SEED_ID,
  RootAdminProtectedError,
} from "../../src/server/modules/auth/types.js";

function sha256(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function makeMockPool(
  handler: (sql: string, params?: unknown[]) => {
    rows: Record<string, unknown>[];
    rowCount?: number;
  },
) {
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    queries.push({ sql, params });
    const res = handler(sql, params);
    return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
  });
  const release = vi.fn();
  const client = { query, release } as unknown as PoolClient;
  const connect = vi.fn(async () => client);
  const pool = { query, connect } as unknown as Pool;
  return { pool, queries, release, connect };
}

describe("M1.1: auth migrations DDL", () => {
  it("adds is_root_admin, admin_invites with ON DELETE SET NULL, and partial expiry index without touching existing indexes", () => {
    const normalized = MIGRATION_SQL.replace(/\s+/g, " ");
    expect(normalized).toContain(
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_root_admin BOOLEAN NOT NULL DEFAULT false;",
    );
    expect(normalized).toContain("CREATE TABLE IF NOT EXISTS admin_invites");
    expect(normalized).toContain("token_hash TEXT UNIQUE NOT NULL");
    expect(normalized).toContain(
      "created_by TEXT REFERENCES users(id) ON DELETE SET NULL",
    );
    expect(normalized).toContain(
      "used_by TEXT REFERENCES users(id) ON DELETE SET NULL",
    );
    expect(normalized).toContain(
      "CREATE INDEX IF NOT EXISTS idx_admin_invites_expires ON admin_invites (expires_at) WHERE used_at IS NULL;",
    );
    // Preserve existing retention/replay indexes unchanged
    expect(MIGRATION_SQL).toContain("DROP INDEX IF EXISTS idx_balls_match_seq;");
    expect(MIGRATION_SQL).toContain("idx_tournament_fixtures_cycle");
  });
});

describe("M1.1: MemoryUserStore", () => {
  it("normalizes emails, blocks duplicate signups, and finds root admin", async () => {
    const store = new MemoryUserStore();
    const created = await store.createUser({
      email: "  Fan@Example.COM ",
      passwordHash: "hash-1",
      name: "Fan One",
      role: "fan",
    });
    expect(created.email).toBe("fan@example.com");
    expect(created.isRootAdmin).toBe(false);
    expect(await store.findByEmail("FAN@example.com")).toMatchObject({
      id: created.id,
      role: "fan",
    });
    await expect(
      store.createUser({
        email: "fan@example.com",
        passwordHash: "hash-2",
        name: "Dup Fan",
        role: "fan",
      }),
    ).rejects.toBeInstanceOf(EmailAlreadyExistsError);
    expect(await store.findRootAdmin()).toBeNull();
  });

  it("enforces invite validity, expiry, single-use, email binding, and no fan promotion", async () => {
    const store = new MemoryUserStore();
    const root = await store.createUser({
      id: ROOT_ADMIN_SEED_ID,
      email: "root@krikbuzz.test",
      passwordHash: "root-hash",
      name: "Root",
      role: "admin",
      isRootAdmin: true,
    });
    await store.createUser({
      email: "existing-fan@krikbuzz.test",
      passwordHash: "fan-hash",
      name: "Existing Fan",
      role: "fan",
    });

    const now = "2026-12-25T12:00:00.000Z";
    const future = "2026-12-26T12:00:00.000Z";
    const past = "2026-12-24T12:00:00.000Z";

    // Invalid token
    await expect(
      store.acceptInviteAtomic({
        tokenHash: sha256("missing"),
        email: "a@krikbuzz.test",
        name: "A",
        passwordHash: "p",
        nowIso: now,
      }),
    ).rejects.toBeInstanceOf(InviteInvalidError);

    // Expired token
    await store.createInvite({
      tokenHash: sha256("expired-tok"),
      createdBy: root.id,
      expiresAt: past,
      createdAt: "2026-12-23T12:00:00.000Z",
    });
    await expect(
      store.acceptInviteAtomic({
        tokenHash: sha256("expired-tok"),
        email: "exp@krikbuzz.test",
        name: "Exp",
        passwordHash: "p",
        nowIso: now,
      }),
    ).rejects.toBeInstanceOf(InviteInvalidError);

    // Email-bound mismatch
    await store.createInvite({
      tokenHash: sha256("bound-tok"),
      email: "Locked@Krikbuzz.Test",
      createdBy: root.id,
      expiresAt: future,
      createdAt: now,
    });
    await expect(
      store.acceptInviteAtomic({
        tokenHash: sha256("bound-tok"),
        email: "other@krikbuzz.test",
        name: "Other",
        passwordHash: "p",
        nowIso: now,
      }),
    ).rejects.toBeInstanceOf(InviteInvalidError);

    // No fan promotion even with valid open invite
    await store.createInvite({
      tokenHash: sha256("open-tok"),
      createdBy: root.id,
      expiresAt: future,
      createdAt: now,
    });
    await expect(
      store.acceptInviteAtomic({
        tokenHash: sha256("open-tok"),
        email: "existing-fan@krikbuzz.test",
        name: "Existing Fan",
        passwordHash: "p",
        nowIso: now,
      }),
    ).rejects.toBeInstanceOf(EmailAlreadyExistsError);
    // Invite remains unused after rejected fan email
    expect(await store.countActivePendingInvites(now)).toBe(2);

    // Happy path accept + single-use check
    const accepted = await store.acceptInviteAtomic({
      tokenHash: sha256("bound-tok"),
      email: "locked@krikbuzz.test",
      name: "Invited Admin",
      passwordHash: "pre-hashed",
      nowIso: now,
    });
    expect(accepted.user.role).toBe("admin");
    expect(accepted.user.isRootAdmin).toBe(false);
    expect(accepted.invite.usedBy).toBe(accepted.user.id);
    expect(accepted.invite.usedAt).toBe(now);

    await expect(
      store.acceptInviteAtomic({
        tokenHash: sha256("bound-tok"),
        email: "locked@krikbuzz.test",
        name: "Invited Admin",
        passwordHash: "pre-hashed",
        nowIso: now,
      }),
    ).rejects.toBeInstanceOf(InviteInvalidError);
  });

  it("atomically enforces MAX_ADMINS = 4 under concurrent invite acceptances", async () => {
    const store = new MemoryUserStore();
    const root = await store.createUser({
      id: ROOT_ADMIN_SEED_ID,
      email: "root@krikbuzz.test",
      passwordHash: "root-hash",
      name: "Root",
      role: "admin",
      isRootAdmin: true,
    });
    const now = "2026-12-25T12:00:00.000Z";
    const future = "2026-12-26T12:00:00.000Z";

    const tokens = ["t1", "t2", "t3", "t4", "t5"];
    for (const t of tokens) {
      await store.createInvite({
        tokenHash: sha256(t),
        createdBy: root.id,
        expiresAt: future,
        createdAt: now,
      });
    }

    const results = await Promise.allSettled(
      tokens.map((t, idx) =>
        store.acceptInviteAtomic({
          tokenHash: sha256(t),
          email: `admin${idx + 1}@krikbuzz.test`,
          name: `Admin ${idx + 1}`,
          passwordHash: "pre-hashed",
          nowIso: now,
        }),
      ),
    );

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(MAX_ADMINS - 1);
    expect(rejected).toHaveLength(2);
    for (const r of rejected) {
      expect(r.reason).toBeInstanceOf(AdminLimitReachedError);
    }
    expect(await store.countAdmins()).toBe(MAX_ADMINS);
  });

  it("protects root admin, refuses deleting fans, and clears invite references when deleting an invited admin", async () => {
    const store = new MemoryUserStore();
    const root = await store.createUser({
      id: ROOT_ADMIN_SEED_ID,
      email: "root@krikbuzz.test",
      passwordHash: "root-hash",
      name: "Root",
      role: "admin",
      isRootAdmin: true,
    });
    const fan = await store.createUser({
      email: "fan@krikbuzz.test",
      passwordHash: "fan-hash",
      name: "Fan",
      role: "fan",
    });

    const invite = await store.createInvite({
      tokenHash: sha256("inv-del"),
      createdBy: root.id,
      expiresAt: "2026-12-26T12:00:00.000Z",
      createdAt: "2026-12-25T12:00:00.000Z",
    });
    const { user: invited } = await store.acceptInviteAtomic({
      tokenHash: sha256("inv-del"),
      email: "invited@krikbuzz.test",
      name: "Invited",
      passwordHash: "inv-hash",
      nowIso: "2026-12-25T12:00:00.000Z",
    });
    const downstreamInvite = await store.createInvite({
      tokenHash: sha256("inv-created-by-invited"),
      createdBy: invited.id,
      expiresAt: "2026-12-26T12:00:00.000Z",
      createdAt: "2026-12-25T12:00:00.000Z",
    });

    await expect(store.deleteInvitedAdmin(root.id)).rejects.toBeInstanceOf(
      RootAdminProtectedError,
    );
    expect(await store.deleteInvitedAdmin(fan.id)).toBe(false);
    expect(await store.deleteInvitedAdmin("non-existent")).toBe(false);

    expect(await store.deleteInvitedAdmin(invited.id)).toBe(true);
    expect(await store.findById(invited.id)).toBeNull();
    expect(await store.findById(fan.id)).not.toBeNull();

    // Pending invite whose createdBy matched deleted admin has createdBy cleared
    const pending = await store.listPendingInvites("2026-12-25T12:00:00.000Z");
    expect(pending.find((p) => p.id === downstreamInvite.id)?.createdBy).toBeNull();
    expect(invite.usedBy).toBeNull(); // Returned copy stays decoupled from internal state
  });

  it("prunes stale used/expired invites while preserving active pending and recent rows", async () => {
    const store = new MemoryUserStore();
    const root = await store.createUser({
      id: ROOT_ADMIN_SEED_ID,
      email: "root@krikbuzz.test",
      passwordHash: "root-hash",
      name: "Root",
      role: "admin",
      isRootAdmin: true,
    });
    const cutoff = "2026-12-18T12:00:00.000Z";

    // Stale expired (should be pruned)
    await store.createInvite({
      tokenHash: sha256("stale-exp"),
      createdBy: root.id,
      expiresAt: "2026-12-10T12:00:00.000Z",
      createdAt: "2026-12-09T12:00:00.000Z",
    });
    // Recent expired (should stay)
    await store.createInvite({
      tokenHash: sha256("recent-exp"),
      createdBy: root.id,
      expiresAt: "2026-12-20T12:00:00.000Z",
      createdAt: "2026-12-19T12:00:00.000Z",
    });
    // Active pending (should stay)
    const active = await store.createInvite({
      tokenHash: sha256("active"),
      createdBy: root.id,
      expiresAt: "2026-12-26T12:00:00.000Z",
      createdAt: "2026-12-25T12:00:00.000Z",
    });
    // Stale used (should be pruned)
    await store.createInvite({
      tokenHash: sha256("stale-used"),
      createdBy: root.id,
      expiresAt: "2026-12-12T12:00:00.000Z",
      createdAt: "2026-12-10T12:00:00.000Z",
    });
    await store.acceptInviteAtomic({
      tokenHash: sha256("stale-used"),
      email: "old-admin@krikbuzz.test",
      name: "Old Admin",
      passwordHash: "hash",
      nowIso: "2026-12-11T12:00:00.000Z",
    });

    const deleted = await store.pruneStaleInvites(cutoff);
    expect(deleted).toBe(2);

    const remainingPending = await store.listPendingInvites("2026-12-25T12:00:00.000Z");
    expect(remainingPending.map((p) => p.id)).toEqual([active.id]);
    // Recent expired wasn't pruned either (accept returns expired, not invalid-missing)
    await expect(
      store.acceptInviteAtomic({
        tokenHash: sha256("recent-exp"),
        email: "x@krikbuzz.test",
        name: "X",
        passwordHash: "hash",
        nowIso: "2026-12-25T12:00:00.000Z",
      }),
    ).rejects.toThrow(/expired/i);
  });
});

describe("M1.1: PgUserStore SQL contract", () => {
  it("uses pg_advisory_xact_lock, FOR UPDATE, no-fan-promotion check, and MAX_ADMINS inside acceptInviteAtomic", async () => {
    const now = "2026-12-25T12:00:00.000Z";
    const { pool, queries, release } = makeMockPool((sql) => {
      if (sql.includes("FROM admin_invites")) {
        return {
          rows: [
            {
              id: "inv-1",
              token_hash: "tok-hash",
              email: null,
              created_by: ROOT_ADMIN_SEED_ID,
              expires_at: "2026-12-26T12:00:00.000Z",
              used_at: null,
              used_by: null,
              created_at: now,
            },
          ],
        };
      }
      if (sql.includes("SELECT 1 FROM users WHERE email")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("COUNT(*)::int AS count FROM users")) {
        return { rows: [{ count: 1 }] };
      }
      if (sql.includes("INSERT INTO users")) {
        return {
          rows: [
            {
              id: "u-new",
              email: "new@krikbuzz.test",
              password_hash: "pre-hashed",
              name: "New Admin",
              role: "admin",
              is_root_admin: false,
              created_at: now,
            },
          ],
        };
      }
      if (sql.includes("UPDATE admin_invites")) {
        return {
          rows: [
            {
              id: "inv-1",
              token_hash: "tok-hash",
              email: null,
              created_by: ROOT_ADMIN_SEED_ID,
              expires_at: "2026-12-26T12:00:00.000Z",
              used_at: now,
              used_by: "u-new",
              created_at: now,
            },
          ],
        };
      }
      return { rows: [] };
    });

    const store = new PgUserStore(pool);
    const res = await store.acceptInviteAtomic({
      tokenHash: "tok-hash",
      email: "New@Krikbuzz.Test",
      name: "New Admin",
      passwordHash: "pre-hashed",
      userId: "u-new",
      nowIso: now,
    });

    expect(res.user.email).toBe("new@krikbuzz.test");
    expect(res.user.isRootAdmin).toBe(false);
    expect(queries[0]?.sql).toBe("BEGIN");
    expect(queries[1]?.sql).toContain("pg_advisory_xact_lock(hashtext($1))");
    expect(queries[2]?.sql).toContain("FOR UPDATE");
    expect(queries[3]?.sql).toContain("SELECT 1 FROM users WHERE email = $1");
    expect(queries[4]?.sql).toContain("COUNT(*)::int");
    expect(queries[queries.length - 1]?.sql).toBe("COMMIT");
    expect(release).toHaveBeenCalledOnce();
  });

  it("blocks deleting root admin and prunes stale invites with cutoff parameter", async () => {
    const { pool, queries } = makeMockPool((sql) => {
      if (sql.includes("SELECT role, is_root_admin FROM users")) {
        return { rows: [{ role: "admin", is_root_admin: true }] };
      }
      if (sql.includes("DELETE FROM admin_invites")) {
        return { rows: [], rowCount: 3 };
      }
      return { rows: [] };
    });

    const store = new PgUserStore(pool);
    await expect(store.deleteInvitedAdmin(ROOT_ADMIN_SEED_ID)).rejects.toBeInstanceOf(
      RootAdminProtectedError,
    );
    expect(queries.some((q) => q.sql === "ROLLBACK")).toBe(true);

    const pruned = await store.pruneStaleInvites("2026-12-18T00:00:00.000Z");
    expect(pruned).toBe(3);
    const pruneQuery = queries.find((q) => q.sql.includes("DELETE FROM admin_invites"));
    expect(pruneQuery?.params).toEqual(["2026-12-18T00:00:00.000Z"]);
  });
});

describe("M1.1: env-only root admin seed & no-fan-promotion rule", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("seedAdminUserInStore creates root admin, syncs rotated email/password, and skips when unchanged", async () => {
    const store = new MemoryUserStore();
    expect(await seedAdminUserInStore(store, {})).toBeNull();

    const first = await seedAdminUserInStore(store, {
      ADMIN_EMAIL: "Root@Krikbuzz.Test",
      ADMIN_PASSWORD: "initial-password-123",
    });
    expect(first).not.toBeNull();
    expect(first!.id).toBe(ROOT_ADMIN_SEED_ID);
    expect(first!.email).toBe("root@krikbuzz.test");
    expect(first!.isRootAdmin).toBe(true);
    expect(verifyPassword("initial-password-123", first!.passwordHash)).toBe(true);

    // Same credentials keep existing passwordHash untouched (no redundant scrypt rehash)
    const unchanged = await seedAdminUserInStore(store, {
      ADMIN_EMAIL: "root@krikbuzz.test",
      ADMIN_PASSWORD: "initial-password-123",
    });
    expect(unchanged!.passwordHash).toBe(first!.passwordHash);

    // Rotating email and password updates the root admin row
    const rotated = await seedAdminUserInStore(store, {
      ADMIN_EMAIL: "new-root@krikbuzz.test",
      ADMIN_PASSWORD: "rotated-password-456",
    });
    expect(rotated!.id).toBe(first!.id);
    expect(rotated!.email).toBe("new-root@krikbuzz.test");
    expect(verifyPassword("rotated-password-456", rotated!.passwordHash)).toBe(true);
    expect(await store.findByEmail("root@krikbuzz.test")).toBeNull();
  });

  it("seedAdminUserInStore logs error and skips without promoting an existing fan or invited admin", async () => {
    const store = new MemoryUserStore();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const fan = await store.createUser({
      email: "fan@krikbuzz.test",
      passwordHash: hashPassword("fan-password"),
      name: "Fan",
      role: "fan",
    });
    const result = await seedAdminUserInStore(store, {
      ADMIN_EMAIL: "fan@krikbuzz.test",
      ADMIN_PASSWORD: "override-password",
    });

    expect(result).toBeNull();
    expect(errorSpy).toHaveBeenCalledOnce();
    const after = await store.findById(fan.id);
    expect(after!.role).toBe("fan");
    expect(after!.isRootAdmin).toBe(false);
    expect(verifyPassword("fan-password", after!.passwordHash)).toBe(true);
  });

  it("seedAdminUserFromEnv upgrades legacy seed-admin row and refuses to promote colliding fan", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const legacyHash = hashPassword("legacy-pass-123");

    // Case 1: legacy pre-M1 seed-admin row upgraded to is_root_admin=true
    const legacyPool = makeMockPool((sql) => {
      if (sql.includes("WHERE email = $1")) {
        return {
          rows: [
            {
              id: ROOT_ADMIN_SEED_ID,
              email: "root@krikbuzz.test",
              password_hash: legacyHash,
              role: "admin",
              is_root_admin: false,
            },
          ],
        };
      }
      if (sql.includes("WHERE is_root_admin = true")) {
        return {
          rows: [
            {
              id: ROOT_ADMIN_SEED_ID,
              email: "root@krikbuzz.test",
              password_hash: legacyHash,
              role: "admin",
              is_root_admin: false,
            },
          ],
        };
      }
      return { rows: [] };
    });

    await seedAdminUserFromEnv(legacyPool.pool, {
      ADMIN_EMAIL: "root@krikbuzz.test",
      ADMIN_PASSWORD: "legacy-pass-123",
    });
    const updateQuery = legacyPool.queries.find((q) =>
      q.sql.includes("UPDATE users"),
    );
    expect(updateQuery).toBeDefined();
    expect(updateQuery?.params?.[1]).toBe("root@krikbuzz.test");
    expect(updateQuery?.params?.[2]).toBe(legacyHash);

    // Case 2: colliding fan row logs error, skips update/insert, does not throw
    const collisionPool = makeMockPool((sql) => {
      if (sql.includes("WHERE email = $1")) {
        return {
          rows: [
            {
              id: "fan-99",
              email: "fan@krikbuzz.test",
              password_hash: "fan-hash",
              role: "fan",
              is_root_admin: false,
            },
          ],
        };
      }
      return { rows: [] };
    });

    await expect(
      seedAdminUserFromEnv(collisionPool.pool, {
        ADMIN_EMAIL: "fan@krikbuzz.test",
        ADMIN_PASSWORD: "root-pass-123",
      }),
    ).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalledOnce();
    expect(
      collisionPool.queries.some(
        (q) => q.sql.includes("UPDATE users") || q.sql.includes("INSERT INTO users"),
      ),
    ).toBe(false);
  });

  it("seedAdminUserFromEnv falls back to UUID if seed-admin id is occupied by a non-root row", async () => {
    const insertPool = makeMockPool((sql) => {
      if (sql.includes("SELECT 1 FROM users WHERE id = $1")) {
        return { rows: [{ "?column?": 1 }], rowCount: 1 };
      }
      return { rows: [] };
    });

    await seedAdminUserFromEnv(insertPool.pool, {
      ADMIN_EMAIL: "newroot@krikbuzz.test",
      ADMIN_PASSWORD: "root-pass-123",
    });
    const insertQuery = insertPool.queries.find((q) =>
      q.sql.includes("INSERT INTO users"),
    );
    expect(insertQuery).toBeDefined();
    expect(insertQuery?.params?.[0]).not.toBe(ROOT_ADMIN_SEED_ID);
    expect(insertQuery?.params?.[1]).toBe("newroot@krikbuzz.test");
  });

  it("createInviteAtomic enforces MAX_ADMINS under concurrent invite creation", async () => {
    const store = new MemoryUserStore();
    const root = await store.createUser({
      id: ROOT_ADMIN_SEED_ID,
      email: "root@krikbuzz.test",
      passwordHash: "root-hash",
      name: "Root",
      role: "admin",
      isRootAdmin: true,
    });
    const future = "2026-12-26T12:00:00.000Z";
    const now = "2026-12-25T12:00:00.000Z";

    // 1 root + 4 concurrent createInviteAtomic calls -> only 3 succeed (total 4), 4th hits AdminLimitReachedError
    const results = await Promise.allSettled(
      ["a", "b", "c", "d"].map((k) =>
        store.createInviteAtomic({
          tokenHash: sha256(`atomic-${k}`),
          createdBy: root.id,
          expiresAt: future,
          nowIso: now,
        }),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(
      MAX_ADMINS - 1,
    );
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(AdminLimitReachedError);
  });

  it("seedAdminUserInStore skips env credentials exceeding login length limits", async () => {
    const store = new MemoryUserStore();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await seedAdminUserInStore(store, {
      ADMIN_EMAIL: "root@krikbuzz.test",
      ADMIN_PASSWORD: `${"A".repeat(128)}1`,
    });
    expect(res).toBeNull();
    expect(errorSpy).toHaveBeenCalledOnce();
    expect(await store.findRootAdmin()).toBeNull();
  });
});
