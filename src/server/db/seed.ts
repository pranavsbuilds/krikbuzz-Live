import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { hashPassword, verifyPassword } from "../modules/auth/jwt.js";
import {
  ROOT_ADMIN_SEED_ID,
  type UserRecord,
  type UserStore,
} from "../modules/auth/types.js";
import type { MatchRecord, MatchStore } from "../modules/matches/types.js";
import { createInitialMatchState } from "../modules/simulator/engine.js";
import { getTeamById, loadTeamSheet } from "../modules/simulator/teams.js";
import {
  UPCOMING_SEASONS_BUFFER,
  createBootTournament,
  createNextSeasonTournament,
  makeTournamentId,
} from "../modules/simulator/tournament.js";

export const DEMO_MATCH_ID = "demo";

function isRootAdminRow(row: {
  id: string;
  role: string;
  isRootAdmin: boolean;
}): boolean {
  return (
    row.isRootAdmin || (row.id === ROOT_ADMIN_SEED_ID && row.role === "admin")
  );
}

/**
 * Ensures `count` (default 4) pre-shuffled upcoming seasons exist after `liveSeasonNumber`.
 * Idempotent: skips any upcoming season that is already persisted.
 */
export async function ensureUpcomingSeasons(
  store: MatchStore,
  liveSeasonNumber: number,
  count: number = UPCOMING_SEASONS_BUFFER,
): Promise<void> {
  for (let offset = 1; offset <= count; offset++) {
    const seasonNumber = liveSeasonNumber + offset;
    const id = makeTournamentId(seasonNumber);
    const existing = await store.getTournamentById(id);
    if (existing) continue;
    const upcoming = createNextSeasonTournament(seasonNumber, undefined, {
      status: "upcoming",
    });
    await store.upsertTournament(upcoming.tournament, upcoming.fixtures);
  }
}

/**
 * Idempotently seeds the demo match starting LIVE in the IPL 2027 FINAL
 * (with QF1-QF4 and SF1-SF2 fast-simulated via the shared delivery engine),
 * and ensures the next 4 upcoming seasons have pre-shuffled QF1-QF4 fixtures.
 * Never overwrites an already-existing demo match.
 */
export async function seedDemoMatch(store: MatchStore): Promise<MatchRecord> {
  const existing = await store.getMatch(DEMO_MATCH_ID);
  if (existing) {
    const snap = await store.getTournamentSnapshot();
    if (snap.activeSeason) {
      await ensureUpcomingSeasons(store, snap.activeSeason.tournament.seasonNumber);
    }
    return existing;
  }

  const sheet = loadTeamSheet();
  const { tournament, fixtures, liveFixture } = createBootTournament({
    seasonNumber: 1,
    oversPerInnings: sheet.format.oversPerInnings,
  });

  const teamA = getTeamById(liveFixture.teamAId);
  const teamB = getTeamById(liveFixture.teamBId);
  const toss = liveFixture.toss!;
  const engineState = createInitialMatchState(
    teamA.id,
    teamB.id,
    toss,
    sheet.format.oversPerInnings,
  );
  const now = new Date().toISOString();

  const match: MatchRecord = {
    id: DEMO_MATCH_ID,
    title: `${teamA.shortName} vs ${teamB.shortName} — ${tournament.seasonLabel} Final`,
    teamAId: teamA.id,
    teamAName: teamA.name,
    teamBId: teamB.id,
    teamBName: teamB.name,
    oversPerInnings: sheet.format.oversPerInnings,
    status: "live",
    cycle: 1,
    currentInnings: 1,
    lastSeq: 0,
    toss,
    tournamentId: tournament.id,
    fixtureId: liveFixture.id,
    engineState,
    nextFixturePreview: null,
    createdAt: now,
    updatedAt: now,
  };

  await store.upsertTournament(tournament, fixtures);
  await store.upsertMatch(match);
  await ensureUpcomingSeasons(store, tournament.seasonNumber);
  return match;
}

/**
 * Env-driven root admin sync (ADMIN_EMAIL / ADMIN_PASSWORD).
 * - Root admin email and password are immutable via the app and managed only via server env.
 * - Never promotes an existing fan or non-root user: if ADMIN_EMAIL collides with one,
 *   logs a clear error and skips sync without crashing server boot.
 * - Upgrades a legacy pre-M1 seed-admin row (id='seed-admin', role='admin') to is_root_admin=true.
 */
export async function seedAdminUserFromEnv(
  pool: Pool,
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  const email = env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = env.ADMIN_PASSWORD;
  if (!email || !password) return;
  if (email.length > 254 || password.length > 128) {
    console.error(
      "[seed] Skipping root admin sync: ADMIN_EMAIL (>254) or ADMIN_PASSWORD (>128) exceeds login length limits.",
    );
    return;
  }

  const emailRes = await pool.query(
    `SELECT id, email, password_hash, role, is_root_admin
     FROM users
     WHERE email = $1
     LIMIT 1`,
    [email],
  );
  const emailOwner = emailRes.rows[0] as
    | {
        id: string;
        email: string;
        password_hash: string;
        role: string;
        is_root_admin: boolean;
      }
    | undefined;

  if (
    emailOwner &&
    !isRootAdminRow({
      id: String(emailOwner.id),
      role: String(emailOwner.role),
      isRootAdmin: Boolean(emailOwner.is_root_admin),
    })
  ) {
    console.error(
      `[seed] Skipping root admin sync: ADMIN_EMAIL (${email}) collides with existing non-root user (role=${String(emailOwner.role)}). Existing users are never promoted to admin.`,
    );
    return;
  }

  const rootRes = await pool.query(
    `SELECT id, email, password_hash, role, is_root_admin
     FROM users
     WHERE is_root_admin = true OR (id = $1 AND role = 'admin')
     ORDER BY is_root_admin DESC, created_at ASC
     LIMIT 1`,
    [ROOT_ADMIN_SEED_ID],
  );
  const existingRoot = rootRes.rows[0] as
    | {
        id: string;
        email: string;
        password_hash: string;
        role: string;
        is_root_admin: boolean;
      }
    | undefined;

  if (existingRoot) {
    const passwordMatches = verifyPassword(
      password,
      String(existingRoot.password_hash),
    );
    const needsUpdate =
      String(existingRoot.email) !== email ||
      String(existingRoot.role) !== "admin" ||
      !existingRoot.is_root_admin ||
      !passwordMatches;
    if (!needsUpdate) return;

    const nextHash = passwordMatches
      ? String(existingRoot.password_hash)
      : hashPassword(password);
    await pool.query(
      `UPDATE users
       SET email = $2, password_hash = $3, role = 'admin', is_root_admin = true
       WHERE id = $1`,
      [String(existingRoot.id), email, nextHash],
    );
    return;
  }

  const seedIdRes = await pool.query(
    `SELECT 1 FROM users WHERE id = $1 LIMIT 1`,
    [ROOT_ADMIN_SEED_ID],
  );
  const id = (seedIdRes.rowCount ?? 0) > 0 ? randomUUID() : ROOT_ADMIN_SEED_ID;
  const passwordHash = hashPassword(password);
  await pool.query(
    `INSERT INTO users (id, email, password_hash, name, role, is_root_admin)
     VALUES ($1, $2, $3, $4, 'admin', true)`,
    [id, email, passwordHash, "Admin"],
  );
}

/**
 * Same env-only root admin sync and no-fan-promotion rules for zero-DB dev mode
 * using MemoryUserStore (or any UserStore implementation).
 */
export async function seedAdminUserInStore(
  store: UserStore,
  env: Record<string, string | undefined> = process.env,
): Promise<UserRecord | null> {
  const email = env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = env.ADMIN_PASSWORD;
  if (!email || !password) return null;
  if (email.length > 254 || password.length > 128) {
    console.error(
      "[seed] Skipping root admin sync: ADMIN_EMAIL (>254) or ADMIN_PASSWORD (>128) exceeds login length limits.",
    );
    return null;
  }

  const emailOwner = await store.findByEmail(email);
  if (emailOwner && !isRootAdminRow(emailOwner)) {
    console.error(
      `[seed] Skipping root admin sync: ADMIN_EMAIL (${email}) collides with existing non-root user (role=${emailOwner.role}). Existing users are never promoted to admin.`,
    );
    return null;
  }

  const existingRoot = await store.findRootAdmin();
  if (existingRoot) {
    const passwordMatches = verifyPassword(password, existingRoot.passwordHash);
    const needsUpdate =
      existingRoot.email !== email ||
      existingRoot.role !== "admin" ||
      !existingRoot.isRootAdmin ||
      !passwordMatches;
    if (!needsUpdate) return existingRoot;

    return store.updateRootAdmin(existingRoot.id, {
      email,
      passwordHash: passwordMatches ? undefined : hashPassword(password),
    });
  }

  const idOwner = await store.findById(ROOT_ADMIN_SEED_ID);
  const id = idOwner ? randomUUID() : ROOT_ADMIN_SEED_ID;
  return store.createUser({
    id,
    email,
    passwordHash: hashPassword(password),
    name: "Admin",
    role: "admin",
    isRootAdmin: true,
  });
}
