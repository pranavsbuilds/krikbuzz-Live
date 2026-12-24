import type {
  FixtureRecord,
  TournamentRecord,
} from "../simulator/tournament.js";
import {
  PredictionConflictError,
  type BallRecord,
  type CommentarySource,
  type LeaderboardEntry,
  type MatchRecord,
  type MatchStore,
  type MatchStoreTransaction,
  type NewBallInput,
  type NewPredictionInput,
  type PredictionBucket,
  type PredictionRecord,
  type TournamentMutation,
} from "./types.js";

function clone<T>(value: T): T {
  return structuredClone(value);
}

/**
 * In-memory MatchStore adapter strictly for fast unit/integration tests.
 * Preserves identical monotonic seq, replay ordering, and transaction semantics.
 */
export class MemoryMatchStore implements MatchStore {
  private matches = new Map<string, MatchRecord>();
  private ballsByMatch = new Map<string, BallRecord[]>();
  private predictionsByMatch = new Map<string, PredictionRecord[]>();
  private tournaments = new Map<string, TournamentRecord>();
  private fixturesByTournament = new Map<string, FixtureRecord[]>();

  async getMatch(matchId: string): Promise<MatchRecord | null> {
    const m = this.matches.get(matchId);
    return m ? clone(m) : null;
  }

  async listMatches(): Promise<MatchRecord[]> {
    return Array.from(this.matches.values()).map(clone);
  }

  async getBallsSince(matchId: string, sinceSeq: number): Promise<BallRecord[]> {
    const balls = this.ballsByMatch.get(matchId) ?? [];
    return balls.filter((b) => b.seq > sinceSeq).sort((a, b) => a.seq - b.seq).map(clone);
  }

  async getCycleBalls(
    matchId: string,
    cycle: number,
    innings?: 1 | 2,
  ): Promise<BallRecord[]> {
    const balls = this.ballsByMatch.get(matchId) ?? [];
    return balls
      .filter((b) => b.cycle === cycle && (innings === undefined || b.innings === innings))
      .sort((a, b) => a.seq - b.seq)
      .map(clone);
  }

  async getUserPredictions(
    matchId: string,
    cycle: number,
    userId: string,
  ): Promise<PredictionRecord[]> {
    const preds = this.predictionsByMatch.get(matchId) ?? [];
    return preds
      .filter((p) => p.cycle === cycle && p.userId === userId)
      .sort((a, b) => a.innings - b.innings || a.overNum - b.overNum)
      .map(clone);
  }

  async getLeaderboard(matchId: string, cycle: number): Promise<LeaderboardEntry[]> {
    const preds = (this.predictionsByMatch.get(matchId) ?? []).filter(
      (p) => p.cycle === cycle,
    );
    const byUser = new Map<
      string,
      {
        userId: string;
        name: string;
        points: number;
        exactHits: number;
        predictionsCount: number;
        scoredCount: number;
      }
    >();

    for (const p of preds) {
      let entry = byUser.get(p.userId);
      if (!entry) {
        entry = {
          userId: p.userId,
          name: p.userName,
          points: 0,
          exactHits: 0,
          predictionsCount: 0,
          scoredCount: 0,
        };
        byUser.set(p.userId, entry);
      }
      entry.name = p.userName;
      entry.predictionsCount += 1;
      if (p.status === "scored") {
        entry.scoredCount += 1;
        entry.points += p.points ?? 0;
        if (p.points === 10) {
          entry.exactHits += 1;
        }
      }
    }

    return Array.from(byUser.values())
      .sort(
        (a, b) =>
          b.points - a.points ||
          b.exactHits - a.exactHits ||
          a.name.localeCompare(b.name),
      )
      .map((entry, idx) => ({
        rank: idx + 1,
        ...entry,
      }));
  }

  async updateBallCommentary(
    matchId: string,
    seq: number,
    commentary: string,
    source: CommentarySource,
  ): Promise<void> {
    const balls = this.ballsByMatch.get(matchId);
    if (!balls) return;
    const ball = balls.find((b) => b.seq === seq);
    if (ball) {
      ball.commentary = commentary;
      ball.commentarySrc = source;
    }
  }

  async pruneBallsBefore(matchId: string, minSeqToKeep: number): Promise<number> {
    const balls = this.ballsByMatch.get(matchId);
    if (!balls) return 0;
    const kept = balls.filter((b) => b.seq >= minSeqToKeep);
    const removed = balls.length - kept.length;
    this.ballsByMatch.set(matchId, kept);
    return removed;
  }

  async getTournamentSnapshot(): Promise<{
    activeSeason: { tournament: TournamentRecord; fixtures: FixtureRecord[] } | null;
    history: TournamentRecord[];
  }> {
    const all = Array.from(this.tournaments.values()).sort(
      (a, b) => b.seasonNumber - a.seasonNumber,
    );
    const active = all.find((t) => t.status === "live") ?? all[0] ?? null;
    const history = all.filter((t) => t.status === "completed").map(clone);

    if (!active) {
      return { activeSeason: null, history };
    }
    const fixtures = (this.fixturesByTournament.get(active.id) ?? [])
      .slice()
      .sort((a, b) => {
        const order = { QF: 0, SF: 1, FINAL: 2 };
        if (order[a.round] !== order[b.round]) return order[a.round] - order[b.round];
        return a.slot - b.slot;
      })
      .map(clone);

    return {
      activeSeason: {
        tournament: clone(active),
        fixtures,
      },
      history,
    };
  }

  async upsertMatch(match: MatchRecord): Promise<void> {
    this.matches.set(match.id, clone(match));
    if (!this.ballsByMatch.has(match.id)) {
      this.ballsByMatch.set(match.id, []);
    }
  }

  async upsertTournament(
    tournament: TournamentRecord,
    fixtures: FixtureRecord[],
  ): Promise<void> {
    this.tournaments.set(tournament.id, clone(tournament));
    this.fixturesByTournament.set(tournament.id, fixtures.map(clone));
  }

  async withTransaction<T>(fn: (tx: MatchStoreTransaction) => Promise<T>): Promise<T> {
    // Snapshot for rollback safety if fn throws
    const matchesSnap = clone(this.matches);
    const ballsSnap = clone(this.ballsByMatch);
    const predictionsSnap = clone(this.predictionsByMatch);
    const tournamentsSnap = clone(this.tournaments);
    const fixturesSnap = clone(this.fixturesByTournament);

    const tx: MatchStoreTransaction = {
      getMatchForUpdate: async (matchId: string) => {
        const m = this.matches.get(matchId);
        return m ? clone(m) : null;
      },
      saveMatch: async (match: MatchRecord) => {
        this.matches.set(match.id, clone(match));
        if (!this.ballsByMatch.has(match.id)) {
          this.ballsByMatch.set(match.id, []);
        }
      },
      insertBall: async (matchId: string, input: NewBallInput) => {
        const match = this.matches.get(matchId);
        if (!match) {
          throw new Error(`Match not found: ${matchId}`);
        }
        const list = this.ballsByMatch.get(matchId) ?? [];
        const seq = match.lastSeq + 1;
        const record: BallRecord = {
          matchId,
          seq,
          cycle: input.cycle,
          innings: input.innings,
          overNum: input.overNum,
          ballInOver: input.ballInOver,
          isLegal: input.isLegal,
          runsOffBat: input.runsOffBat,
          extrasType: input.extrasType,
          extrasRuns: input.extrasRuns,
          totalRuns: input.totalRuns,
          isWicket: input.isWicket,
          dismissalType: input.dismissalType,
          batterId: input.batterId,
          batterName: input.batterName,
          nonStrikerId: input.nonStrikerId,
          bowlerId: input.bowlerId,
          bowlerName: input.bowlerName,
          dismissedId: input.dismissedId,
          commentary: null,
          commentarySrc: null,
          createdAt: new Date().toISOString(),
        };
        list.push(record);
        this.ballsByMatch.set(matchId, list);
        match.lastSeq = seq;
        match.updatedAt = record.createdAt;
        return clone(record);
      },
      hasBallInOver: async (
        matchId: string,
        cycle: number,
        innings: 1 | 2,
        overNum: number,
      ) => {
        const list = this.ballsByMatch.get(matchId) ?? [];
        return list.some(
          (b) => b.cycle === cycle && b.innings === innings && b.overNum === overNum,
        );
      },
      getPrediction: async (
        matchId: string,
        cycle: number,
        userId: string,
        innings: 1 | 2,
        overNum: number,
      ) => {
        const list = this.predictionsByMatch.get(matchId) ?? [];
        const found = list.find(
          (p) =>
            p.cycle === cycle &&
            p.userId === userId &&
            p.innings === innings &&
            p.overNum === overNum,
        );
        return found ? clone(found) : null;
      },
      insertPrediction: async (input: NewPredictionInput) => {
        const list = this.predictionsByMatch.get(input.matchId) ?? [];
        const exists = list.some(
          (p) =>
            p.cycle === input.cycle &&
            p.userId === input.userId &&
            p.innings === input.innings &&
            p.overNum === input.overNum,
        );
        if (exists) {
          throw new PredictionConflictError(
            "Prediction already submitted for this over",
          );
        }
        const now = new Date().toISOString();
        const record: PredictionRecord = {
          id: input.id,
          matchId: input.matchId,
          cycle: input.cycle,
          userId: input.userId,
          userName: input.userName,
          innings: input.innings,
          overNum: input.overNum,
          bucket: input.bucket,
          status: "pending",
          actualRuns: null,
          actualBucket: null,
          points: null,
          createdAt: now,
          updatedAt: now,
          scoredAt: null,
        };
        list.push(record);
        this.predictionsByMatch.set(input.matchId, list);
        return clone(record);
      },
      updatePredictionBucket: async (
        matchId: string,
        cycle: number,
        userId: string,
        innings: 1 | 2,
        overNum: number,
        bucket: PredictionBucket,
      ) => {
        const list = this.predictionsByMatch.get(matchId) ?? [];
        const found = list.find(
          (p) =>
            p.cycle === cycle &&
            p.userId === userId &&
            p.innings === innings &&
            p.overNum === overNum &&
            p.status === "pending",
        );
        if (!found) return null;
        found.bucket = bucket;
        found.updatedAt = new Date().toISOString();
        return clone(found);
      },
      scorePendingOverPredictions: async (
        matchId: string,
        cycle: number,
        innings: 1 | 2,
        overNum: number,
        actualRuns: number,
        actualBucket: PredictionBucket,
        scoreFn: (predicted: PredictionBucket, actual: PredictionBucket) => number,
      ) => {
        const list = this.predictionsByMatch.get(matchId) ?? [];
        const now = new Date().toISOString();
        let updated = 0;
        for (const p of list) {
          if (
            p.cycle === cycle &&
            p.innings === innings &&
            p.overNum === overNum &&
            p.status === "pending"
          ) {
            p.status = "scored";
            p.actualRuns = actualRuns;
            p.actualBucket = actualBucket;
            p.points = scoreFn(p.bucket, actualBucket);
            p.scoredAt = now;
            p.updatedAt = now;
            updated += 1;
          }
        }
        return updated;
      },
      voidPendingOverPredictions: async (
        matchId: string,
        cycle: number,
        innings: 1 | 2,
        overNum: number,
      ) => {
        const list = this.predictionsByMatch.get(matchId) ?? [];
        const now = new Date().toISOString();
        let updated = 0;
        for (const p of list) {
          if (
            p.cycle === cycle &&
            p.innings === innings &&
            p.overNum === overNum &&
            p.status === "pending"
          ) {
            p.status = "void";
            p.actualRuns = null;
            p.actualBucket = null;
            p.points = null;
            p.scoredAt = now;
            p.updatedAt = now;
            updated += 1;
          }
        }
        return updated;
      },
      getTournament: async (tournamentId: string) => {
        const t = this.tournaments.get(tournamentId);
        return t ? clone(t) : null;
      },
      getFixturesByTournament: async (tournamentId: string) => {
        return (this.fixturesByTournament.get(tournamentId) ?? []).map(clone);
      },
      applyTournamentMutation: async (mutation: TournamentMutation) => {
        for (const t of mutation.createdTournaments ?? []) {
          this.tournaments.set(t.id, clone(t));
        }
        for (const t of mutation.updatedTournaments ?? []) {
          this.tournaments.set(t.id, clone(t));
        }
        for (const f of mutation.updatedFixtures ?? []) {
          const list = this.fixturesByTournament.get(f.tournamentId) ?? [];
          const idx = list.findIndex((item) => item.id === f.id);
          if (idx >= 0) {
            list[idx] = clone(f);
          } else {
            list.push(clone(f));
          }
          this.fixturesByTournament.set(f.tournamentId, list);
        }
        for (const f of mutation.createdFixtures ?? []) {
          const list = this.fixturesByTournament.get(f.tournamentId) ?? [];
          const idx = list.findIndex((item) => item.id === f.id);
          if (idx >= 0) {
            list[idx] = clone(f);
          } else {
            list.push(clone(f));
          }
          this.fixturesByTournament.set(f.tournamentId, list);
        }
      },
    };

    try {
      return await fn(tx);
    } catch (err) {
      this.matches = matchesSnap;
      this.ballsByMatch = ballsSnap;
      this.predictionsByMatch = predictionsSnap;
      this.tournaments = tournamentsSnap;
      this.fixturesByTournament = fixturesSnap;
      throw err;
    }
  }
}
