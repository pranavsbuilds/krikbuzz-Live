import { randomUUID } from "node:crypto";
import {
  PredictionConflictError,
  type LeaderboardEntry,
  type MatchRecord,
  type MatchStore,
  type MatchStoreTransaction,
  type PredictionBucket,
  type PredictionRecord,
} from "../matches/types.js";
import { KeyedMutex } from "../simulator/mutex.js";
import { PREDICTION_BUCKETS, isValidBucket } from "./scoring.js";

export const VALID_BUCKETS = PREDICTION_BUCKETS;
export const LEADERBOARD_TOP_LIMIT = 10;
export type LeaderboardScope = "season" | "match";

export interface LeaderboardResult {
  matchId: string;
  cycle: number;
  tournamentId: string | null;
  scope: LeaderboardScope;
  leaderboard: LeaderboardEntry[];
  currentUserEntry: LeaderboardEntry | null;
  totalPlayers: number;
}
export { isValidBucket };

export class PredictionValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PredictionValidationError";
  }
}

export class PredictionNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PredictionNotFoundError";
  }
}

export class PredictionLockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PredictionLockedError";
  }
}

export interface PredictionMutationInput {
  matchId: string;
  userId: string;
  userName: string;
  innings: unknown;
  over: unknown;
  bucket: unknown;
}

export interface PublicPrediction {
  id: string;
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  over: number; // 1-indexed for API contract
  overNum: number; // 0-indexed internal
  bucket: PredictionBucket;
  status: PredictionRecord["status"];
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  points: number | null;
  createdAt: string;
  updatedAt: string;
  scoredAt: string | null;
}

export function toPublicPrediction(record: PredictionRecord): PublicPrediction {
  return {
    id: record.id,
    matchId: record.matchId,
    cycle: record.cycle,
    innings: record.innings,
    over: record.overNum + 1,
    overNum: record.overNum,
    bucket: record.bucket,
    status: record.status,
    actualRuns: record.actualRuns,
    actualBucket: record.actualBucket,
    points: record.points,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    scoredAt: record.scoredAt,
  };
}

function validateInput(
  innings: unknown,
  over: unknown,
  bucket: unknown,
  oversPerInnings: number,
): { innings: 1 | 2; overNum: number; bucket: PredictionBucket } {
  if (innings !== 1 && innings !== 2) {
    throw new PredictionValidationError("innings must be 1 or 2");
  }
  if (
    typeof over !== "number" ||
    !Number.isInteger(over) ||
    over < 1 ||
    over > oversPerInnings
  ) {
    throw new PredictionValidationError(
      `over must be an integer between 1 and ${oversPerInnings}`,
    );
  }
  if (!isValidBucket(bucket)) {
    throw new PredictionValidationError("bucket must be one of '0-5', '6-10', '11+'");
  }
  return {
    innings,
    overNum: over - 1,
    bucket,
  };
}

async function assertOverIsOpen(
  tx: MatchStoreTransaction,
  match: MatchRecord,
  innings: 1 | 2,
  overNum: number,
): Promise<void> {
  if (match.status === "completed") {
    throw new PredictionLockedError("Match has completed");
  }

  if (match.status === "innings_break") {
    // During innings_break, Innings 1 is closed and Innings 2 is open regardless of currentInnings
    if (innings === 1) {
      throw new PredictionLockedError("Innings 1 is closed");
    }
    return;
  }

  // match.status === "live"
  if (innings < match.currentInnings) {
    throw new PredictionLockedError(`Innings ${innings} is closed`);
  }
  if (innings > match.currentInnings) {
    throw new PredictionLockedError(`Innings ${innings} has not started yet`);
  }

  const currentOverNum = Math.floor(match.engineState.inningsState.legalBalls / 6);
  if (overNum < currentOverNum) {
    throw new PredictionLockedError(`Over ${overNum + 1} has already started`);
  }

  // Catches ball 1 of an over even if it is an illegal delivery (wide / no_ball)
  const hasBall = await tx.hasBallInOver(match.id, match.cycle, innings, overNum);
  if (hasBall) {
    throw new PredictionLockedError(`Over ${overNum + 1} has already started`);
  }
}

export class PredictionsService {
  private readonly store: MatchStore;
  private readonly mutex: KeyedMutex;

  constructor(options: { store: MatchStore; mutex?: KeyedMutex }) {
    this.store = options.store;
    this.mutex = options.mutex ?? new KeyedMutex();
  }

  async placePrediction(input: PredictionMutationInput): Promise<PublicPrediction> {
    return this.mutex.run(input.matchId, () =>
      this.store.withTransaction(async (tx) => {
        const match = await tx.getMatchForUpdate(input.matchId);
        if (!match) {
          throw new PredictionNotFoundError(`Match not found: ${input.matchId}`);
        }

        const { innings, overNum, bucket } = validateInput(
          input.innings,
          input.over,
          input.bucket,
          match.oversPerInnings,
        );

        await assertOverIsOpen(tx, match, innings, overNum);

        const existing = await tx.getPrediction(
          match.id,
          match.cycle,
          input.userId,
          innings,
          overNum,
        );
        if (existing) {
          throw new PredictionConflictError(
            "Prediction already submitted for this over",
          );
        }

        const record = await tx.insertPrediction({
          id: randomUUID(),
          matchId: match.id,
          cycle: match.cycle,
          userId: input.userId,
          userName: input.userName,
          innings,
          overNum,
          bucket,
        });
        return toPublicPrediction(record);
      }),
    );
  }

  async updatePrediction(input: PredictionMutationInput): Promise<PublicPrediction> {
    return this.mutex.run(input.matchId, () =>
      this.store.withTransaction(async (tx) => {
        const match = await tx.getMatchForUpdate(input.matchId);
        if (!match) {
          throw new PredictionNotFoundError(`Match not found: ${input.matchId}`);
        }

        const { innings, overNum, bucket } = validateInput(
          input.innings,
          input.over,
          input.bucket,
          match.oversPerInnings,
        );

        await assertOverIsOpen(tx, match, innings, overNum);

        const existing = await tx.getPrediction(
          match.id,
          match.cycle,
          input.userId,
          innings,
          overNum,
        );
        if (!existing) {
          throw new PredictionNotFoundError(
            `No prediction found for innings ${innings}, over ${overNum + 1}`,
          );
        }
        if (existing.status !== "pending") {
          throw new PredictionLockedError(
            `Prediction for over ${overNum + 1} is already ${existing.status}`,
          );
        }

        const updated = await tx.updatePredictionBucket(
          match.id,
          match.cycle,
          input.userId,
          innings,
          overNum,
          bucket,
        );
        if (!updated) {
          throw new PredictionLockedError(
            `Prediction for over ${overNum + 1} is already locked`,
          );
        }
        return toPublicPrediction(updated);
      }),
    );
  }

  async getUserPredictions(
    matchId: string,
    userId: string,
  ): Promise<{ matchId: string; cycle: number; predictions: PublicPrediction[] }> {
    const match = await this.store.getMatch(matchId);
    if (!match) {
      throw new PredictionNotFoundError(`Match not found: ${matchId}`);
    }
    const records = await this.store.getUserPredictions(match.id, match.cycle, userId);
    return {
      matchId: match.id,
      cycle: match.cycle,
      predictions: records.map(toPublicPrediction),
    };
  }

  async getLeaderboard(
    matchId: string,
    scope: LeaderboardScope = "season",
    currentUserId?: string,
  ): Promise<LeaderboardResult> {
    const match = await this.store.getMatch(matchId);
    if (!match) {
      throw new PredictionNotFoundError(`Match not found: ${matchId}`);
    }
    const useSeason =
      scope === "season" &&
      Boolean(match.tournamentId) &&
      match.tournamentId !== "standalone";
    const entries = useSeason
      ? await this.store.getSeasonLeaderboard(match.id, match.tournamentId!)
      : await this.store.getLeaderboard(match.id, match.cycle);

    return {
      matchId: match.id,
      cycle: match.cycle,
      tournamentId: match.tournamentId,
      scope: useSeason ? "season" : "match",
      leaderboard: entries.slice(0, LEADERBOARD_TOP_LIMIT),
      currentUserEntry: currentUserId
        ? (entries.find((entry) => entry.userId === currentUserId) ?? null)
        : null,
      totalPlayers: entries.length,
    };
  }
}
