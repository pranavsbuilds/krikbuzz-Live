import { Router } from "express";
import { getTeamById, toTeamSummary } from "../simulator/teams.js";
import type { MatchStore } from "./types.js";

export function createMatchesRouter(
  store: MatchStore,
  onActivity?: (matchId?: string) => void,
): Router {
  const router = Router();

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

  // Required contract: GET /api/matches/:id/balls?since=<seq>
  router.get("/:id/balls", async (req, res) => {
    const matchId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    onActivity?.(matchId);
    const sinceParam = req.query.since;
    let sinceSeq = 0;

    if (sinceParam !== undefined) {
      if (typeof sinceParam !== "string" || !/^\d+$/.test(sinceParam.trim())) {
        res.status(400).json({ error: "Query param 'since' must be a non-negative integer" });
        return;
      }
      sinceSeq = Number(sinceParam.trim());
    }

    try {
      const match = await store.getMatch(matchId);
      if (!match) {
        res.status(404).json({ error: `Match not found: ${matchId}` });
        return;
      }

      const balls = await store.getBallsSince(matchId, sinceSeq);
      res.json({ balls });
    } catch (err) {
      console.error(`GET /api/matches/${matchId}/balls error:`, err);
      res.status(500).json({ error: "Failed to load balls" });
    }
  });

  return router;
}

export function createTournamentRouter(
  store: MatchStore,
  onActivity?: (matchId?: string) => void,
): Router {
  const router = Router();

  // New endpoint: GET /api/tournament
  router.get("/", async (_req, res) => {
    onActivity?.();
    try {
      const snapshot = await store.getTournamentSnapshot();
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
