import { randomInt } from "node:crypto";
import { fastSimulateMatch, type InningsSummary, type RngFn } from "./engine.js";
import { getTeamById, loadTeamSheet, type Team } from "./teams.js";
import { resolveToss, type TossResult } from "./toss.js";

export type TournamentRound = "QF" | "SF" | "FINAL";
export type TournamentStatus = "live" | "completed" | "upcoming";
export type FixtureStatus = "scheduled" | "live" | "completed";

export const UPCOMING_SEASONS_BUFFER = 4;

export interface TournamentRecord {
  id: string;
  seasonNumber: number;
  seasonLabel: string;
  status: TournamentStatus;
  championTeamId: string | null;
  championTeamName: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface FixtureRecord {
  id: string;
  tournamentId: string;
  round: TournamentRound;
  slot: number; // QF: 1..4, SF: 1..2, FINAL: 1
  teamAId: string;
  teamBId: string;
  status: FixtureStatus;
  toss: TossResult | null;
  winnerTeamId: string | null;
  resultSummary: string | null;
  innings1: InningsSummary | null;
  innings2: InningsSummary | null;
  simulatedFast: boolean;
  cycle: number | null;
  completedAt: string | null;
}

export interface CompletedFixtureInput {
  winnerTeamId: string;
  resultSummary: string;
  innings1: InningsSummary;
  innings2: InningsSummary;
  toss: TossResult;
  cycle: number;
  completedAt?: string;
}

export function shuffleTeams(teams: Team[], rng?: RngFn): Team[] {
  const copy = [...teams];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = rng ? Math.floor(rng() * (i + 1)) : randomInt(0, i + 1);
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function makeSeasonLabel(baseSeason: string, seasonNumber: number): string {
  return seasonNumber === 1 ? baseSeason : `${baseSeason} · Season ${seasonNumber}`;
}

export function makeTournamentId(seasonNumber: number): string {
  return `ipl-2027-s${seasonNumber}`;
}

export function makeFixtureId(seasonNumber: number, round: TournamentRound, slot: number): string {
  return `s${seasonNumber}-${round.toLowerCase()}-${slot}`;
}

/**
 * Bootstraps Season 1 starting LIVE at the FINAL:
 * - Shuffles 8 teams into QF1–QF4
 * - Fast-simulates QF1–QF4 and SF1–SF2 using the shared delivery engine
 * - Leaves FINAL in status "live" with instant toss already resolved
 */
export function createBootTournament(options?: {
  seasonNumber?: number;
  oversPerInnings?: number;
  rng?: RngFn;
}): {
  tournament: TournamentRecord;
  fixtures: FixtureRecord[];
  liveFixture: FixtureRecord;
} {
  const sheet = loadTeamSheet();
  const seasonNumber = options?.seasonNumber ?? 1;
  const oversPerInnings = options?.oversPerInnings ?? sheet.format.oversPerInnings;
  const rng = options?.rng ?? Math.random;
  const now = new Date().toISOString();

  const tournamentId = makeTournamentId(seasonNumber);
  const tournament: TournamentRecord = {
    id: tournamentId,
    seasonNumber,
    seasonLabel: makeSeasonLabel(sheet.season, seasonNumber),
    status: "live",
    championTeamId: null,
    championTeamName: null,
    createdAt: now,
    completedAt: null,
  };

  const shuffled = shuffleTeams(sheet.teams, options?.rng);
  const fixtures: FixtureRecord[] = [];
  const qfWinners: string[] = [];

  for (let i = 0; i < 4; i++) {
    const teamA = shuffled[i * 2];
    const teamB = shuffled[i * 2 + 1];
    const toss = resolveToss(teamA, teamB);
    const sim = fastSimulateMatch(teamA.id, teamB.id, toss, oversPerInnings, rng);
    qfWinners.push(sim.winnerTeamId!);

    fixtures.push({
      id: makeFixtureId(seasonNumber, "QF", i + 1),
      tournamentId,
      round: "QF",
      slot: i + 1,
      teamAId: teamA.id,
      teamBId: teamB.id,
      status: "completed",
      toss,
      winnerTeamId: sim.winnerTeamId!,
      resultSummary: sim.resultSummary!,
      innings1: sim.innings1Summary!,
      innings2: sim.innings2Summary!,
      simulatedFast: true,
      cycle: null,
      completedAt: now,
    });
  }

  const sfWinners: string[] = [];
  for (let i = 0; i < 2; i++) {
    const teamA = getTeamById(qfWinners[i * 2]);
    const teamB = getTeamById(qfWinners[i * 2 + 1]);
    const toss = resolveToss(teamA, teamB);
    const sim = fastSimulateMatch(teamA.id, teamB.id, toss, oversPerInnings, rng);
    sfWinners.push(sim.winnerTeamId!);

    fixtures.push({
      id: makeFixtureId(seasonNumber, "SF", i + 1),
      tournamentId,
      round: "SF",
      slot: i + 1,
      teamAId: teamA.id,
      teamBId: teamB.id,
      status: "completed",
      toss,
      winnerTeamId: sim.winnerTeamId!,
      resultSummary: sim.resultSummary!,
      innings1: sim.innings1Summary!,
      innings2: sim.innings2Summary!,
      simulatedFast: true,
      cycle: null,
      completedAt: now,
    });
  }

  const finalTeamA = getTeamById(sfWinners[0]);
  const finalTeamB = getTeamById(sfWinners[1]);
  const finalToss = resolveToss(finalTeamA, finalTeamB);

  const liveFixture: FixtureRecord = {
    id: makeFixtureId(seasonNumber, "FINAL", 1),
    tournamentId,
    round: "FINAL",
    slot: 1,
    teamAId: finalTeamA.id,
    teamBId: finalTeamB.id,
    status: "live",
    toss: finalToss,
    winnerTeamId: null,
    resultSummary: null,
    innings1: null,
    innings2: null,
    simulatedFast: false,
    cycle: 1,
    completedAt: null,
  };
  fixtures.push(liveFixture);

  return { tournament, fixtures, liveFixture };
}

/**
 * Creates a fresh season (N+1) starting from QF1..QF4 scheduled.
 * QF1 comes with a pre-rolled instant toss so match_end.nextMatchPreview can show it immediately.
 */
export function createNextSeasonTournament(
  seasonNumber: number,
  rng?: RngFn,
  options?: { status?: TournamentStatus },
): {
  tournament: TournamentRecord;
  fixtures: FixtureRecord[];
  firstFixture: FixtureRecord;
} {
  const sheet = loadTeamSheet();
  const now = new Date().toISOString();
  const status = options?.status ?? "live";
  const tournamentId = makeTournamentId(seasonNumber);

  const tournament: TournamentRecord = {
    id: tournamentId,
    seasonNumber,
    seasonLabel: makeSeasonLabel(sheet.season, seasonNumber),
    status,
    championTeamId: null,
    championTeamName: null,
    createdAt: now,
    completedAt: null,
  };

  const shuffled = shuffleTeams(sheet.teams, rng);
  const fixtures: FixtureRecord[] = [];

  for (let i = 0; i < 4; i++) {
    const teamA = shuffled[i * 2];
    const teamB = shuffled[i * 2 + 1];
    fixtures.push({
      id: makeFixtureId(seasonNumber, "QF", i + 1),
      tournamentId,
      round: "QF",
      slot: i + 1,
      teamAId: teamA.id,
      teamBId: teamB.id,
      status: "scheduled",
      toss: status === "live" && i === 0 ? resolveToss(teamA, teamB) : null,
      winnerTeamId: null,
      resultSummary: null,
      innings1: null,
      innings2: null,
      simulatedFast: false,
      cycle: null,
      completedAt: null,
    });
  }

  return { tournament, fixtures, firstFixture: fixtures[0] };
}

/**
 * Marks a fixture completed and determines the next fixture to play (creating SF/FINAL or promoting/creating next season as needed).
 */
export function advanceTournamentAfterFixture(
  tournament: TournamentRecord,
  existingFixtures: FixtureRecord[],
  completedFixtureId: string,
  result: CompletedFixtureInput,
  rng?: RngFn,
  preShuffledNext?: {
    tournament: TournamentRecord;
    fixtures: FixtureRecord[];
  } | null,
): {
  tournament: TournamentRecord;
  updatedFixtures: FixtureRecord[];
  createdFixtures: FixtureRecord[];
  nextTournament: TournamentRecord;
  nextFixture: FixtureRecord;
  seasonCompleted: boolean;
  promotedTournament?: TournamentRecord;
} {
  const completedAt = result.completedAt ?? new Date().toISOString();
  const fixtureMap = new Map<string, FixtureRecord>(
    existingFixtures.map((f) => [f.id, { ...f }]),
  );
  const completed = fixtureMap.get(completedFixtureId);
  if (!completed) {
    throw new Error(`Fixture not found in tournament ${tournament.id}: ${completedFixtureId}`);
  }

  completed.status = "completed";
  completed.winnerTeamId = result.winnerTeamId;
  completed.resultSummary = result.resultSummary;
  completed.innings1 = result.innings1;
  completed.innings2 = result.innings2;
  completed.toss = result.toss;
  completed.cycle = result.cycle;
  completed.completedAt = completedAt;

  const updatedFixtures: FixtureRecord[] = [completed];
  const createdFixtures: FixtureRecord[] = [];
  let updatedTournament: TournamentRecord = { ...tournament };

  const all = Array.from(fixtureMap.values());
  const byRoundSlot = (round: TournamentRound, slot: number) =>
    all.find((f) => f.round === round && f.slot === slot);

  if (completed.round === "QF") {
    const nextQf = all
      .filter((f) => f.round === "QF" && f.status === "scheduled")
      .sort((a, b) => a.slot - b.slot)[0];

    if (nextQf) {
      if (!nextQf.toss) {
        nextQf.toss = resolveToss(getTeamById(nextQf.teamAId), getTeamById(nextQf.teamBId));
        updatedFixtures.push(nextQf);
      }
      return {
        tournament: updatedTournament,
        updatedFixtures,
        createdFixtures,
        nextTournament: updatedTournament,
        nextFixture: nextQf,
        seasonCompleted: false,
      };
    }

    // All 4 QFs finished -> generate SF1 and SF2
    const qf1 = byRoundSlot("QF", 1)!;
    const qf2 = byRoundSlot("QF", 2)!;
    const qf3 = byRoundSlot("QF", 3)!;
    const qf4 = byRoundSlot("QF", 4)!;

    const sf1TeamA = getTeamById(qf1.winnerTeamId!);
    const sf1TeamB = getTeamById(qf2.winnerTeamId!);
    const sf1: FixtureRecord = {
      id: makeFixtureId(tournament.seasonNumber, "SF", 1),
      tournamentId: tournament.id,
      round: "SF",
      slot: 1,
      teamAId: sf1TeamA.id,
      teamBId: sf1TeamB.id,
      status: "scheduled",
      toss: resolveToss(sf1TeamA, sf1TeamB),
      winnerTeamId: null,
      resultSummary: null,
      innings1: null,
      innings2: null,
      simulatedFast: false,
      cycle: null,
      completedAt: null,
    };

    const sf2: FixtureRecord = {
      id: makeFixtureId(tournament.seasonNumber, "SF", 2),
      tournamentId: tournament.id,
      round: "SF",
      slot: 2,
      teamAId: qf3.winnerTeamId!,
      teamBId: qf4.winnerTeamId!,
      status: "scheduled",
      toss: null,
      winnerTeamId: null,
      resultSummary: null,
      innings1: null,
      innings2: null,
      simulatedFast: false,
      cycle: null,
      completedAt: null,
    };

    createdFixtures.push(sf1, sf2);
    return {
      tournament: updatedTournament,
      updatedFixtures,
      createdFixtures,
      nextTournament: updatedTournament,
      nextFixture: sf1,
      seasonCompleted: false,
    };
  }

  if (completed.round === "SF") {
    const nextSf = all
      .filter((f) => f.round === "SF" && f.status === "scheduled")
      .sort((a, b) => a.slot - b.slot)[0];

    if (nextSf) {
      if (!nextSf.toss) {
        nextSf.toss = resolveToss(getTeamById(nextSf.teamAId), getTeamById(nextSf.teamBId));
        updatedFixtures.push(nextSf);
      }
      return {
        tournament: updatedTournament,
        updatedFixtures,
        createdFixtures,
        nextTournament: updatedTournament,
        nextFixture: nextSf,
        seasonCompleted: false,
      };
    }

    // Both SFs finished -> generate FINAL
    const sf1 = byRoundSlot("SF", 1)!;
    const sf2 = byRoundSlot("SF", 2)!;
    const finalTeamA = getTeamById(sf1.winnerTeamId!);
    const finalTeamB = getTeamById(sf2.winnerTeamId!);
    const finalFixture: FixtureRecord = {
      id: makeFixtureId(tournament.seasonNumber, "FINAL", 1),
      tournamentId: tournament.id,
      round: "FINAL",
      slot: 1,
      teamAId: finalTeamA.id,
      teamBId: finalTeamB.id,
      status: "scheduled",
      toss: resolveToss(finalTeamA, finalTeamB),
      winnerTeamId: null,
      resultSummary: null,
      innings1: null,
      innings2: null,
      simulatedFast: false,
      cycle: null,
      completedAt: null,
    };
    createdFixtures.push(finalFixture);

    return {
      tournament: updatedTournament,
      updatedFixtures,
      createdFixtures,
      nextTournament: updatedTournament,
      nextFixture: finalFixture,
      seasonCompleted: false,
    };
  }

  // FINAL completed -> crown champion & promote pre-shuffled Season N+1 (or create if absent)
  const champion = getTeamById(result.winnerTeamId);
  updatedTournament = {
    ...updatedTournament,
    status: "completed",
    championTeamId: champion.id,
    championTeamName: champion.name,
    completedAt,
  };

  const nextSeasonNumber = tournament.seasonNumber + 1;
  if (
    preShuffledNext &&
    preShuffledNext.tournament.seasonNumber === nextSeasonNumber &&
    preShuffledNext.fixtures.length > 0
  ) {
    const promotedTournament: TournamentRecord = {
      ...preShuffledNext.tournament,
      status: "live",
    };
    const nextFixtures = preShuffledNext.fixtures
      .slice()
      .sort((a, b) => a.slot - b.slot)
      .map((f) => ({ ...f }));
    const firstFixture = nextFixtures.find((f) => f.round === "QF" && f.slot === 1) ?? nextFixtures[0];
    if (!firstFixture.toss) {
      firstFixture.toss = resolveToss(
        getTeamById(firstFixture.teamAId),
        getTeamById(firstFixture.teamBId),
      );
      updatedFixtures.push(firstFixture);
    }
    return {
      tournament: updatedTournament,
      updatedFixtures,
      createdFixtures: [],
      nextTournament: promotedTournament,
      nextFixture: firstFixture,
      seasonCompleted: true,
      promotedTournament,
    };
  }

  const nextSeason = createNextSeasonTournament(nextSeasonNumber, rng);
  return {
    tournament: updatedTournament,
    updatedFixtures,
    createdFixtures: nextSeason.fixtures,
    nextTournament: nextSeason.tournament,
    nextFixture: nextSeason.firstFixture,
    seasonCompleted: true,
  };
}
