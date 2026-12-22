import { randomBytes, scryptSync } from "node:crypto";
import type { Pool } from "pg";
import type { MatchRecord, MatchStore } from "../modules/matches/types.js";
import { createInitialMatchState } from "../modules/simulator/engine.js";
import { getTeamById, loadTeamSheet } from "../modules/simulator/teams.js";
import { createBootTournament } from "../modules/simulator/tournament.js";

export const DEMO_MATCH_ID = "demo";

function hashSeedPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

/**
 * Idempotently seeds the demo match starting LIVE in the IPL 2027 FINAL
 * (with QF1-QF4 and SF1-SF2 fast-simulated via the shared delivery engine).
 * Never overwrites an already-existing demo match.
 */
export async function seedDemoMatch(store: MatchStore): Promise<MatchRecord> {
  const existing = await store.getMatch(DEMO_MATCH_ID);
  if (existing) {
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
  return match;
}

/**
 * Optional env-driven admin user seed (ADMIN_EMAIL / ADMIN_PASSWORD).
 * Never uses hardcoded credentials.
 */
export async function seedAdminUserFromEnv(pool: Pool): Promise<void> {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) return;

  const passwordHash = hashSeedPassword(password);
  await pool.query(
    `INSERT INTO users (id, email, password_hash, name, role)
     VALUES ($1, $2, $3, $4, 'admin')
     ON CONFLICT (email) DO NOTHING`,
    ["seed-admin", email, passwordHash, "Admin"],
  );
}
