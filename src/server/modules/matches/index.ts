import { Router } from "express";
import { getTeamById, toTeamSummary } from "../simulator/teams.js";
import type { MatchStore } from "./types.js";

export interface MatchesRouterOptions {
  maxReplayBalls?: number;
}

function resolveMaxReplayBalls(explicit?: number): number {
  if (explicit !== undefined && Number.isFinite(explicit) && explicit > 0) {
    return Math.floor(explicit);
  }
  const envVal = Number(process.env.MAX_REPLAY_BALLS);
  return Number.isFinite(envVal) && envVal > 0 ? Math.floor(envVal) : 500;
}

export function createMatchesRouter(
  store: MatchStore,
  onActivity?: (matchId?: string) => void,
  options?: MatchesRouterOptions,
): Router {
  const router = Router();
  const maxReplayBalls = resolveMaxReplayBalls(options?.maxReplayBalls);

  // Required contract: GET /api/matches
  router.get("/", async (_req, res) => {
    onActivity?.();
    try {
      const matches = await store.listMatches();
      const snapshot = await store.getTournamentSnapshot();
      const activeTournament = snapshot.activeSeason?.tournament ?? null;
      const activeFixtures = snapshot.activeSeason?.fixtures ?? [];

      const payload = matches.map((m) => {
        const fixture = activeFixtures.find((f) => f.id === m.fixtureId) ?? null;
        const inn = m.engineState.inningsState;
        const runRate =
          inn.legalBalls === 0
            ? 0
            : Number(((inn.runs * 6) / inn.legalBalls).toFixed(2));
        const overs = `${Math.floor(inn.legalBalls / 6)}.${inn.legalBalls % 6}`;

        return {
          id: m.id,
          title: m.title,
          status: m.status,
          cycle: m.cycle,
          currentInnings: m.currentInnings,
          lastSeq: m.lastSeq,
          oversPerInnings: m.oversPerInnings,
          teamA: toTeamSummary(getTeamById(m.teamAId)),
          teamB: toTeamSummary(getTeamById(m.teamBId)),
          toss: m.toss,
          scorecard: {
            runs: inn.runs,
            wickets: inn.wickets,
            legalBalls: inn.legalBalls,
            overs,
            runRate,
            target: m.currentInnings === 2 ? m.engineState.target : null,
          },
          tournament: activeTournament
            ? {
                id: activeTournament.id,
                seasonNumber: activeTournament.seasonNumber,
                seasonLabel: activeTournament.seasonLabel,
                round: fixture?.round ?? null,
                slot: fixture?.slot ?? null,
                fixtureId: m.fixtureId,
              }
            : null,
          nextFixturePreview: m.nextFixturePreview,
        };
      });

      res.json({ matches: payload });
    } catch (err) {
      console.error("GET /api/matches error:", err);
      res.status(500).json({ error: "Failed to load matches" });
    }
  });

  // Required contract: GET /api/matches/:id/balls?since=<seq> (optional &cycle=<C>)
  router.get("/:id/balls", async (req, res) => {
    const matchId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    onActivity?.(matchId);
    const sinceParam = req.query.since;
    const cycleParam = req.query.cycle;
    let sinceSeq = 0;
    let cycleNum: number | null = null;

    if (sinceParam !== undefined) {
      if (typeof sinceParam !== "string" || !/^\d+$/.test(sinceParam.trim())) {
        res.status(400).json({ error: "Query param 'since' must be a non-negative integer" });
        return;
      }
      sinceSeq = Number(sinceParam.trim());
    }

    if (cycleParam !== undefined) {
      if (
        typeof cycleParam !== "string" ||
        !/^\d+$/.test(cycleParam.trim()) ||
        Number(cycleParam.trim()) < 1
      ) {
        res.status(400).json({ error: "Query param 'cycle' must be a positive integer" });
        return;
      }
      cycleNum = Number(cycleParam.trim());
    }

    try {
      const match = await store.getMatch(matchId);
      if (!match) {
        res.status(404).json({ error: `Match not found: ${matchId}` });
        return;
      }

      if (cycleNum !== null) {
        const balls = await store.getCycleBalls(matchId, cycleNum, undefined, sinceSeq);
        res.json({ balls, cycle: cycleNum, truncated: false, skippedToSeq: null });
        return;
      }

      if (store.getBallsSinceBounded) {
        const result = await store.getBallsSinceBounded(matchId, sinceSeq, maxReplayBalls);
        res.json({
          balls: result.balls,
          truncated: result.truncated,
          skippedToSeq: result.skippedToSeq,
        });
        return;
      }

      const balls = await store.getBallsSince(matchId, sinceSeq, maxReplayBalls);
      res.json({ balls, truncated: false, skippedToSeq: null });
    } catch (err) {
      console.error(`GET /api/matches/${matchId}/balls error:`, err);
      res.status(500).json({ error: "Failed to load balls" });
    }
  });

  return router;
}

export interface UpcomingTournamentPreview {
  id: string;
  seasonNumber: number;
  seasonLabel: string;
  status: "upcoming";
  format: string;
  teamsCount: number;
  fixturesCount: number;
  fixtures?: Array<{
    id: string;
    tournamentId: string;
    round: "QF" | "SF" | "FINAL";
    slot: number;
    status: "scheduled" | "live" | "completed";
    cycle: number | null;
    resultSummary: string | null;
    teamA: ReturnType<typeof toTeamSummary>;
    teamB: ReturnType<typeof toTeamSummary>;
  }>;
}

export function buildUpcomingTournaments(
  currentSeasonNumber: number,
  count = 4,
): UpcomingTournamentPreview[] {
  const safeCount = Math.max(1, Math.floor(count));
  const list: UpcomingTournamentPreview[] = [];
  for (let i = 1; i <= safeCount; i++) {
    const seasonNumber = currentSeasonNumber + i;
    list.push({
      id: `ipl-2027-s${seasonNumber}`,
      seasonNumber,
      seasonLabel: `Season ${seasonNumber}`,
      status: "upcoming",
      format: "T5 Knockout",
      teamsCount: 8,
      fixturesCount: 7,
    });
  }
  return list;
}

function mapUpcomingFromSnapshot(
  snapshot: Awaited<ReturnType<MatchStore["getTournamentSnapshot"]>>,
  fallbackBaseSeasonNum: number,
): UpcomingTournamentPreview[] {
  if (snapshot.upcomingSeasons && snapshot.upcomingSeasons.length > 0) {
    return snapshot.upcomingSeasons.map((u) => ({
      id: u.tournament.id,
      seasonNumber: u.tournament.seasonNumber,
      seasonLabel: u.tournament.seasonLabel,
      status: "upcoming",
      format: "T5 Knockout",
      teamsCount: 8,
      fixturesCount: 7,
      fixtures: u.fixtures.map((f) => ({
        ...f,
        teamA: toTeamSummary(getTeamById(f.teamAId)),
        teamB: toTeamSummary(getTeamById(f.teamBId)),
      })),
    }));
  }
  return buildUpcomingTournaments(fallbackBaseSeasonNum, 4);
}

export function createTournamentRouter(
  store: MatchStore,
  onActivity?: (matchId?: string) => void,
): Router {
  const router = Router();

  // Endpoint: GET /api/tournament (optional ?id=<tournamentId> lookup)
  router.get("/", async (req, res) => {
    onActivity?.();
    const idParam = req.query.id;
    const requestedId =
      typeof idParam === "string" && idParam.trim().length > 0 ? idParam.trim() : null;

    try {
      if (requestedId) {
        const tournament = await store.getTournamentById(requestedId);
        if (!tournament) {
          res.status(404).json({ error: `Tournament not found: ${requestedId}` });
          return;
        }
        const fixtures = await store.withTransaction((tx) =>
          tx.getFixturesByTournament(requestedId),
        );
        const snapshot = await store.getTournamentSnapshot();
        const baseSeasonNum =
          snapshot.activeSeason?.tournament.seasonNumber ?? tournament.seasonNumber;
        res.json({
          season: {
            ...tournament,
            fixtures: fixtures.map((f) => ({
              ...f,
              teamA: toTeamSummary(getTeamById(f.teamAId)),
              teamB: toTeamSummary(getTeamById(f.teamBId)),
            })),
          },
          history: snapshot.history,
          upcoming: mapUpcomingFromSnapshot(snapshot, baseSeasonNum),
        });
        return;
      }

      const snapshot = await store.getTournamentSnapshot();
      const baseSeasonNum = snapshot.activeSeason?.tournament.seasonNumber ?? 0;
      res.json({
        season: snapshot.activeSeason
          ? {
              ...snapshot.activeSeason.tournament,
              fixtures: snapshot.activeSeason.fixtures.map((f) => ({
                ...f,
                teamA: toTeamSummary(getTeamById(f.teamAId)),
                teamB: toTeamSummary(getTeamById(f.teamBId)),
              })),
            }
          : null,
        history: snapshot.history,
        upcoming: mapUpcomingFromSnapshot(snapshot, baseSeasonNum),
      });
    } catch (err) {
      console.error("GET /api/tournament error:", err);
      res.status(500).json({ error: "Failed to load tournament" });
    }
  });

  return router;
}

// M2: Matches metadata, ball persistence with monotonic seq, and catch-up query (?since=<seq>)
export const matchesRouter = Router();
export type {
  BallRecord,
  CommentarySource,
  MatchRecord,
  MatchStore,
  MatchStoreTransaction,
  NewBallInput,
  NextMatchPreview,
} from "./types.js";
export { MemoryMatchStore } from "./memory-store.js";
export { PgMatchStore } from "./pg-store.js";
