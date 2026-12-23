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

export interface MatchStoreTransaction {
  getMatchForUpdate(matchId: string): Promise<MatchRecord | null>;
  saveMatch(match: MatchRecord): Promise<void>;
  insertBall(matchId: string, ball: NewBallInput): Promise<BallRecord>;
  getTournament(tournamentId: string): Promise<TournamentRecord | null>;
  getFixturesByTournament(tournamentId: string): Promise<FixtureRecord[]>;
  applyTournamentMutation(mutation: TournamentMutation): Promise<void>;
}

export interface MatchStore {
  getMatch(matchId: string): Promise<MatchRecord | null>;
  listMatches(): Promise<MatchRecord[]>;
  getBallsSince(matchId: string, sinceSeq: number): Promise<BallRecord[]>;
  getCycleBalls(matchId: string, cycle: number, innings?: 1 | 2): Promise<BallRecord[]>;
  updateBallCommentary(
    matchId: string,
    seq: number,
    commentary: string,
    source: CommentarySource,
  ): Promise<void>;
  pruneBallsBefore(matchId: string, minSeqToKeep: number): Promise<number>;
  getTournamentSnapshot(): Promise<{
    activeSeason: {
      tournament: TournamentRecord;
      fixtures: FixtureRecord[];
    } | null;
    history: TournamentRecord[];
  }>;
  withTransaction<T>(fn: (tx: MatchStoreTransaction) => Promise<T>): Promise<T>;
  upsertMatch(match: MatchRecord): Promise<void>;
  upsertTournament(tournament: TournamentRecord, fixtures: FixtureRecord[]): Promise<void>;
}
