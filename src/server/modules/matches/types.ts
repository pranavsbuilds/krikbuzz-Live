import type {
  DismissalType,
  ExtrasType,
  MatchEngineState,
  MatchPhase,
} from "../simulator/engine.js";
import type { TeamSummary } from "../simulator/teams.js";
import type { TossResult } from "../simulator/toss.js";
import type {
  FixtureRecord,
  TournamentRecord,
  TournamentRound,
} from "../simulator/tournament.js";

export type CommentarySource = "llm" | "fallback";

export interface BallRecord {
  matchId: string;
  seq: number;
  cycle: number;
  innings: 1 | 2;
  overNum: number;
  ballInOver: number;
  isLegal: boolean;
  runsOffBat: number;
  extrasType: ExtrasType | null;
  extrasRuns: number;
  totalRuns: number;
  isWicket: boolean;
  dismissalType: DismissalType | null;
  batterId: string;
  batterName: string;
  nonStrikerId: string;
  bowlerId: string;
  bowlerName: string;
  dismissedId: string | null;
  commentary: string | null;
  commentarySrc: CommentarySource | null;
  createdAt: string;
}

export interface NextMatchPreview {
  tournamentId: string;
  seasonNumber: number;
  fixtureId: string;
  round: TournamentRound;
  slot: number;
  teamA: TeamSummary;
  teamB: TeamSummary;
  toss: TossResult;
}

export interface MatchRecord {
  id: string;
  title: string;
  teamAId: string;
  teamAName: string;
  teamBId: string;
  teamBName: string;
  oversPerInnings: number;
  status: MatchPhase;
  cycle: number;
  currentInnings: 1 | 2;
  lastSeq: number;
  toss: TossResult;
  tournamentId: string | null;
  fixtureId: string | null;
  engineState: MatchEngineState;
  nextFixturePreview: NextMatchPreview | null;
  createdAt: string;
  updatedAt: string;
}

export interface NewBallInput {
  cycle: number;
  innings: 1 | 2;
  overNum: number;
  ballInOver: number;
  isLegal: boolean;
  runsOffBat: number;
  extrasType: ExtrasType | null;
  extrasRuns: number;
  totalRuns: number;
  isWicket: boolean;
  dismissalType: DismissalType | null;
  batterId: string;
  batterName: string;
  nonStrikerId: string;
  bowlerId: string;
  bowlerName: string;
  dismissedId: string | null;
}

export interface TournamentMutation {
  updatedTournaments?: TournamentRecord[];
  createdTournaments?: TournamentRecord[];
  updatedFixtures?: FixtureRecord[];
  createdFixtures?: FixtureRecord[];
}

export type PredictionBucket = "0-5" | "6-10" | "11+";
export type PredictionStatus = "pending" | "scored" | "void";

export interface PredictionRecord {
  id: string;
  matchId: string;
  cycle: number;
  userId: string;
  userName: string;
  innings: 1 | 2;
  overNum: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  points: number | null;
  createdAt: string;
  updatedAt: string;
  scoredAt: string | null;
}

export interface NewPredictionInput {
  id: string;
  matchId: string;
  cycle: number;
  userId: string;
  userName: string;
  innings: 1 | 2;
  overNum: number;
  bucket: PredictionBucket;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  exactHits: number;
  predictionsCount: number;
  scoredCount: number;
}

export class PredictionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PredictionConflictError";
  }
}

export interface MatchStoreTransaction {
  getMatchForUpdate(matchId: string): Promise<MatchRecord | null>;
  saveMatch(match: MatchRecord): Promise<void>;
  insertBall(matchId: string, ball: NewBallInput): Promise<BallRecord>;
  hasBallInOver(
    matchId: string,
    cycle: number,
    innings: 1 | 2,
    overNum: number,
  ): Promise<boolean>;
  getPrediction(
    matchId: string,
    cycle: number,
    userId: string,
    innings: 1 | 2,
    overNum: number,
  ): Promise<PredictionRecord | null>;
  insertPrediction(input: NewPredictionInput): Promise<PredictionRecord>;
  updatePredictionBucket(
    matchId: string,
    cycle: number,
    userId: string,
    innings: 1 | 2,
    overNum: number,
    bucket: PredictionBucket,
  ): Promise<PredictionRecord | null>;
  scorePendingOverPredictions(
    matchId: string,
    cycle: number,
    innings: 1 | 2,
    overNum: number,
    actualRuns: number,
    actualBucket: PredictionBucket,
    scoreFn: (predicted: PredictionBucket, actual: PredictionBucket) => number,
  ): Promise<number>;
  voidPendingOverPredictions(
    matchId: string,
    cycle: number,
    innings: 1 | 2,
    overNum: number,
  ): Promise<number>;
  getTournament(tournamentId: string): Promise<TournamentRecord | null>;
  getFixturesByTournament(tournamentId: string): Promise<FixtureRecord[]>;
  applyTournamentMutation(mutation: TournamentMutation): Promise<void>;
}

export interface BallsSinceResult {
  balls: BallRecord[];
  truncated: boolean;
  skippedToSeq: number | null;
}

export interface MatchStore {
  getMatch(matchId: string): Promise<MatchRecord | null>;
  listMatches(): Promise<MatchRecord[]>;
  getBallsSince(matchId: string, sinceSeq: number, limit?: number): Promise<BallRecord[]>;
  getBallsSinceBounded?(
    matchId: string,
    sinceSeq: number,
    limit: number,
  ): Promise<BallsSinceResult>;
  getCycleBalls(
    matchId: string,
    cycle: number,
    innings?: 1 | 2,
    sinceSeq?: number,
  ): Promise<BallRecord[]>;
  getFixtureByCycle(cycle: number): Promise<FixtureRecord | null>;
  getTournamentById(tournamentId: string): Promise<TournamentRecord | null>;
  getUserPredictions(
    matchId: string,
    cycle: number,
    userId: string,
  ): Promise<PredictionRecord[]>;
  getLeaderboard(matchId: string, cycle: number): Promise<LeaderboardEntry[]>;
  getSeasonLeaderboard(
    matchId: string,
    tournamentId: string,
  ): Promise<LeaderboardEntry[]>;
  updateBallCommentary(
    matchId: string,
    seq: number,
    commentary: string,
    source: CommentarySource,
  ): Promise<void>;
  pruneBallsBefore(matchId: string, minSeqToKeep: number): Promise<number>;
  pruneOldestCompletedTournaments(
    matchId: string,
    keepCompletedCount: number,
    excludeTournamentId?: string | null,
  ): Promise<number>;
  getTournamentSnapshot(): Promise<{
    activeSeason: {
      tournament: TournamentRecord;
      fixtures: FixtureRecord[];
    } | null;
    history: TournamentRecord[];
    upcomingSeasons?: Array<{
      tournament: TournamentRecord;
      fixtures: FixtureRecord[];
    }>;
  }>;
  withTransaction<T>(fn: (tx: MatchStoreTransaction) => Promise<T>): Promise<T>;
  upsertMatch(match: MatchRecord): Promise<void>;
  upsertTournament(tournament: TournamentRecord, fixtures: FixtureRecord[]): Promise<void>;
}
