import type { Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type {
  BallRecord,
  CommentarySource,
  LeaderboardEntry,
  MatchStore,
  NextMatchPreview,
} from "../matches/types.js";
import type { InningsSummary } from "../simulator/engine.js";
import { getTeamById, toTeamSummary, type TeamSummary } from "../simulator/teams.js";
import type { TossResult } from "../simulator/toss.js";
import type {
  FixtureRecord,
  TournamentRecord,
  TournamentRound,
  TournamentStatus,
} from "../simulator/tournament.js";

export interface WsBallMessage {
  type: "ball";
  matchId: string;
  seq: number;
  cycle: number;
  innings: 1 | 2;
  overNum: number;
  ballInOver: number;
  isLegal: boolean;
  runsOffBat: number;
  extrasType: BallRecord["extrasType"];
  extrasRuns: number;
  totalRuns: number;
  isWicket: boolean;
  dismissalType: BallRecord["dismissalType"];
  batter: { id: string; name: string };
  nonStrikerId: string;
  bowler: { id: string; name: string };
  commentary: string | null;
  commentarySrc: CommentarySource | null;
  createdAt: string;
  scorecard?: {
    runs: number;
    wickets: number;
    legalBalls: number;
    overs: string;
    runRate: number;
    target: number | null;
  };
}

export interface WsCommentaryMessage {
  type: "commentary";
  matchId: string;
  seq: number;
  cycle: number;
  commentary: string;
  source: CommentarySource;
}

export interface WsInningsEndMessage {
  type: "innings_end";
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  summary: InningsSummary;
  target: number | null;
}

export interface WsNewInningsMessage {
  type: "new_innings";
  matchId: string;
  cycle: number;
  innings: 2;
  battingTeam: TeamSummary;
  bowlingTeam: TeamSummary;
  target: number;
}

export interface WsMatchEndMessage {
  type: "match_end";
  matchId: string;
  cycle: number;
  winner: TeamSummary;
  resultSummary: string;
  isFinal: boolean;
  champion: TeamSummary | null;
  nextMatchPreview: NextMatchPreview;
}

export interface WsMatchResetMessage {
  type: "match_reset";
  matchId: string;
  cycle: number;
  tournamentId: string | null;
  fixtureId: string | null;
  round: TournamentRound | null;
  slot: number | null;
  seasonNumber: number | null;
  teamA: TeamSummary;
  teamB: TeamSummary;
  toss: TossResult;
}

export interface WsLeaderboardUpdateMessage {
  type: "leaderboard_update";
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  overNum: number;
  scope?: "season" | "match";
  tournamentId?: string | null;
  leaderboard: LeaderboardEntry[];
  matchLeaderboard?: LeaderboardEntry[];
}

export interface WsReplayTruncatedMessage {
  type: "replay_truncated";
  matchId: string;
  requestedSince: number;
  skippedToSeq: number;
  returnedCount: number;
}

export type WatchStateReason =
  | "match_ended_same_tournament"
  | "tournament_ended"
  | "expired";

export interface WsWatchStateFixtureSummary {
  id: string;
  tournamentId: string;
  round: TournamentRound;
  slot: number;
  teamA: TeamSummary;
  teamB: TeamSummary;
  winnerTeamId: string | null;
  resultSummary: string | null;
  innings1: InningsSummary | null;
  innings2: InningsSummary | null;
  cycle: number | null;
}

export interface WsWatchStateTournamentSummary {
  id: string;
  seasonNumber: number;
  seasonLabel: string;
  status: TournamentStatus;
  championTeamId: string | null;
  championTeamName: string | null;
}

export interface WsWatchStateCurrentMatchSummary {
  cycle: number;
  tournamentId: string | null;
  fixtureId: string | null;
  teamA: TeamSummary;
  teamB: TeamSummary;
  status: string;
  lastSeq: number;
}

export interface WsWatchStateMessage {
  type: "watch_state";
  matchId: string;
  reason: WatchStateReason;
  watchedCycle: number;
  currentCycle: number;
  fixture?: WsWatchStateFixtureSummary;
  tournament?: WsWatchStateTournamentSummary;
  currentMatch?: WsWatchStateCurrentMatchSummary;
}

export interface WsChatMessageEvent {
  type: "chat_message";
  matchId: string;
  message: {
    id: string;
    matchId: string;
    tournamentId: string | null;
    cycle: number;
    round: TournamentRound | null;
    slot: number | null;
    matchLabel: string | null;
    userId: string;
    userName: string;
    userRole: "fan" | "admin";
    text: string;
    createdAt: string;
  };
}

export type WsMatchEvent =
  | WsBallMessage
  | WsCommentaryMessage
  | WsInningsEndMessage
  | WsNewInningsMessage
  | WsMatchEndMessage
  | WsMatchResetMessage
  | WsLeaderboardUpdateMessage
  | WsReplayTruncatedMessage
  | WsWatchStateMessage
  | WsChatMessageEvent;

export function toWsBallMessage(
  ball: BallRecord,
  scorecard?: WsBallMessage["scorecard"],
): WsBallMessage {
  return {
    type: "ball",
    matchId: ball.matchId,
    seq: ball.seq,
    cycle: ball.cycle,
    innings: ball.innings,
    overNum: ball.overNum,
    ballInOver: ball.ballInOver,
    isLegal: ball.isLegal,
    runsOffBat: ball.runsOffBat,
    extrasType: ball.extrasType,
    extrasRuns: ball.extrasRuns,
    totalRuns: ball.totalRuns,
    isWicket: ball.isWicket,
    dismissalType: ball.dismissalType,
    batter: { id: ball.batterId, name: ball.batterName },
    nonStrikerId: ball.nonStrikerId,
    bowler: { id: ball.bowlerId, name: ball.bowlerName },
    commentary: ball.commentary,
    commentarySrc: ball.commentarySrc,
    createdAt: ball.createdAt,
    ...(scorecard ? { scorecard } : {}),
  };
}

function mapFixtureSummary(f: FixtureRecord): WsWatchStateFixtureSummary {
  return {
    id: f.id,
    tournamentId: f.tournamentId,
    round: f.round,
    slot: f.slot,
    teamA: toTeamSummary(getTeamById(f.teamAId)),
    teamB: toTeamSummary(getTeamById(f.teamBId)),
    winnerTeamId: f.winnerTeamId,
    resultSummary: f.resultSummary,
    innings1: f.innings1,
    innings2: f.innings2,
    cycle: f.cycle,
  };
}

function mapTournamentSummary(t: TournamentRecord): WsWatchStateTournamentSummary {
  return {
    id: t.id,
    seasonNumber: t.seasonNumber,
    seasonLabel: t.seasonLabel,
    status: t.status,
    championTeamId: t.championTeamId,
    championTeamName: t.championTeamName,
  };
}

function resolveMaxReplayBalls(explicit?: number): number {
  if (explicit !== undefined && Number.isFinite(explicit) && explicit > 0) {
    return Math.floor(explicit);
  }
  const envVal = Number(process.env.MAX_REPLAY_BALLS);
  return Number.isFinite(envVal) && envVal > 0 ? Math.floor(envVal) : 500;
}

export type WsHubStore = Pick<MatchStore, "getBallsSince"> &
  Partial<
    Pick<
      MatchStore,
      | "getMatch"
      | "getBallsSinceBounded"
      | "getCycleBalls"
      | "getFixtureByCycle"
      | "getTournamentById"
    >
  >;

interface ReplayEntry {
  socket: WebSocket;
  buffer: WsMatchEvent[];
}

export interface MatchWsHubOptions {
  store?: WsHubStore;
  onActivity?: (matchId: string) => void;
  maxReplayBalls?: number;
  /** Interval in ms for WS ping/pong dead-socket cleanup (0 disables). Defaults to 30000. */
  heartbeatIntervalMs?: number;
}

export class MatchWsHub {
  private wss: WebSocketServer | null = null;
  private liveClients = new Map<string, Set<WebSocket>>();
  private replayingClients = new Map<string, Set<ReplayEntry>>();
  private aliveMap = new WeakMap<WebSocket, boolean>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private store?: WsHubStore;
  private onActivity?: (matchId: string) => void;
  private readonly maxReplayBalls: number;
  private readonly heartbeatIntervalMs: number;

  constructor(options?: MatchWsHubOptions) {
    this.store = options?.store;
    this.onActivity = options?.onActivity;
    this.maxReplayBalls = resolveMaxReplayBalls(options?.maxReplayBalls);
    this.heartbeatIntervalMs =
      options?.heartbeatIntervalMs !== undefined &&
      Number.isFinite(options.heartbeatIntervalMs) &&
      options.heartbeatIntervalMs >= 0
        ? Math.floor(options.heartbeatIntervalMs)
        : 30_000;
  }

  setStore(store: WsHubStore): void {
    this.store = store;
  }

  getClientCount(matchId: string): number {
    return (
      (this.liveClients.get(matchId)?.size ?? 0) +
      (this.replayingClients.get(matchId)?.size ?? 0)
    );
  }

  attach(server: Server): WebSocketServer {
    const wss = new WebSocketServer({ server, path: "/ws" });
    this.wss = wss;

    if (this.heartbeatIntervalMs > 0) {
      this.stopHeartbeat();
      this.heartbeatTimer = setInterval(() => {
        for (const client of wss.clients) {
          if (client.readyState !== WebSocket.OPEN) {
            continue;
          }
          if (this.aliveMap.get(client) === false) {
            client.terminate();
            continue;
          }
          this.aliveMap.set(client, false);
          client.ping();
        }
      }, this.heartbeatIntervalMs);
      this.heartbeatTimer.unref?.();
    }

    wss.on("close", () => this.stopHeartbeat());

    wss.on("connection", (socket, req) => {
      this.aliveMap.set(socket, true);
      socket.on("pong", () => {
        this.aliveMap.set(socket, true);
      });

      const url = new URL(req.url ?? "/ws", "http://localhost");
      const matchId = url.searchParams.get("matchId")?.trim() || "demo";
      const sinceParam = url.searchParams.get("since");
      const cycleParam = url.searchParams.get("cycle");

      const parsedSince =
        sinceParam !== null && /^\d+$/.test(sinceParam.trim())
          ? Number(sinceParam.trim())
          : null;
      const parsedCycle =
        cycleParam !== null &&
        /^\d+$/.test(cycleParam.trim()) &&
        Number(cycleParam.trim()) >= 1
          ? Number(cycleParam.trim())
          : null;

      void this.handleConnection(socket, matchId, parsedSince, parsedCycle);
    });

    return wss;
  }

  private safeSend(socket: WebSocket, payload: unknown): void {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
    }
  }

  private async handleConnection(
    socket: WebSocket,
    matchId: string,
    sinceSeq: number | null,
    watchedCycle: number | null,
  ): Promise<void> {
    this.onActivity?.(matchId);
    this.safeSend(socket, { type: "connected", matchId, status: "ok" });

    // Missing `since` defaults to live-only (no full-history replay dump).
    if (!this.store || sinceSeq === null) {
      this.addLiveClient(matchId, socket);
      socket.on("close", () => this.removeClient(matchId, socket));
      return;
    }

    // 1. Register in replaying buffer before async DB query to prevent race conditions
    const entry: ReplayEntry = { socket, buffer: [] };
    let replaySet = this.replayingClients.get(matchId);
    if (!replaySet) {
      replaySet = new Set();
      this.replayingClients.set(matchId, replaySet);
    }
    replaySet.add(entry);

    const onClose = () => {
      this.removeReplayEntry(matchId, entry);
      this.removeClient(matchId, socket);
    };
    socket.on("close", onClose);

    try {
      let lastSentSeq = sinceSeq;
      let dropBufferedCycleBalls = false;

      if (watchedCycle !== null && this.store.getMatch) {
        const match = await this.store.getMatch(matchId);

        if (!match || watchedCycle === match.cycle) {
          // Case 1: Same match — replay missed deliveries for this cycle only
          const missed = this.store.getCycleBalls
            ? await this.store.getCycleBalls(matchId, watchedCycle, undefined, sinceSeq)
            : await this.store.getBallsSince(matchId, sinceSeq, this.maxReplayBalls);

          for (const ball of missed) {
            if (socket.readyState !== WebSocket.OPEN) return;
            this.safeSend(socket, toWsBallMessage(ball));
            if (ball.seq > lastSentSeq) {
              lastSentSeq = ball.seq;
            }
          }
        } else {
          // Fan's watched match already finished or was pruned — never spam skipped balls
          dropBufferedCycleBalls = true;
          lastSentSeq = Math.max(lastSentSeq, match.lastSeq);

          const currentMatch: WsWatchStateCurrentMatchSummary = {
            cycle: match.cycle,
            tournamentId: match.tournamentId,
            fixtureId: match.fixtureId,
            teamA: toTeamSummary(getTeamById(match.teamAId)),
            teamB: toTeamSummary(getTeamById(match.teamBId)),
            status: match.status,
            lastSeq: match.lastSeq,
          };

          const watchedFixture =
            watchedCycle < match.cycle && this.store.getFixtureByCycle
              ? await this.store.getFixtureByCycle(watchedCycle)
              : null;

          if (!watchedFixture) {
            // Case 4: Watched match no longer retained (or invalid future cycle)
            this.safeSend(socket, {
              type: "watch_state",
              matchId,
              reason: "expired",
              watchedCycle,
              currentCycle: match.cycle,
              currentMatch,
            } satisfies WsWatchStateMessage);
          } else if (
            match.tournamentId &&
            watchedFixture.tournamentId === match.tournamentId
          ) {
            // Case 2a: Returned during the same tournament
            this.safeSend(socket, {
              type: "watch_state",
              matchId,
              reason: "match_ended_same_tournament",
              watchedCycle,
              currentCycle: match.cycle,
              fixture: mapFixtureSummary(watchedFixture),
              currentMatch,
            } satisfies WsWatchStateMessage);
          } else {
            // Case 2b: Returned after the watched tournament ended
            const watchedTournament = this.store.getTournamentById
              ? await this.store.getTournamentById(watchedFixture.tournamentId)
              : null;
            this.safeSend(socket, {
              type: "watch_state",
              matchId,
              reason: "tournament_ended",
              watchedCycle,
              currentCycle: match.cycle,
              fixture: mapFixtureSummary(watchedFixture),
              ...(watchedTournament
                ? { tournament: mapTournamentSummary(watchedTournament) }
                : {}),
              currentMatch,
            } satisfies WsWatchStateMessage);
          }
        }
      } else if (this.store.getBallsSinceBounded) {
        // Unscoped ?since=<seq> (automated contract tests) — bounded ascending replay
        const bounded = await this.store.getBallsSinceBounded(
          matchId,
          sinceSeq,
          this.maxReplayBalls,
        );
        if (bounded.truncated && bounded.skippedToSeq !== null) {
          this.safeSend(socket, {
            type: "replay_truncated",
            matchId,
            requestedSince: sinceSeq,
            skippedToSeq: bounded.skippedToSeq,
            returnedCount: bounded.balls.length,
          } satisfies WsReplayTruncatedMessage);
        }
        for (const ball of bounded.balls) {
          if (socket.readyState !== WebSocket.OPEN) return;
          this.safeSend(socket, toWsBallMessage(ball));
          if (ball.seq > lastSentSeq) {
            lastSentSeq = ball.seq;
          }
        }
      } else {
        // Legacy fallback store adapter without bounded query helper
        const missed = await this.store.getBallsSince(
          matchId,
          sinceSeq,
          this.maxReplayBalls,
        );
        for (const ball of missed) {
          if (socket.readyState !== WebSocket.OPEN) return;
          this.safeSend(socket, toWsBallMessage(ball));
          if (ball.seq > lastSentSeq) {
            lastSentSeq = ball.seq;
          }
        }
      }

      // 3. Drain buffered live events, dropping already-replayed balls (or skipped-match balls)
      while (entry.buffer.length > 0) {
        if (socket.readyState !== WebSocket.OPEN) return;
        const evt = entry.buffer.shift()!;
        if (evt.type === "ball") {
          if (dropBufferedCycleBalls && evt.cycle !== watchedCycle) {
            continue;
          }
          if (evt.seq <= lastSentSeq) {
            continue;
          }
          lastSentSeq = evt.seq;
        }
        this.safeSend(socket, evt);
      }

      // 4. Promote socket to live subscriber set
      this.removeReplayEntry(matchId, entry);
      if (socket.readyState === WebSocket.OPEN) {
        this.addLiveClient(matchId, socket);
      }
    } catch {
      this.removeReplayEntry(matchId, entry);
      this.safeSend(socket, {
        type: "error",
        matchId,
        error: "Failed to replay missed balls",
      });
      if (socket.readyState === WebSocket.OPEN) {
        this.addLiveClient(matchId, socket);
      }
    }
  }

  private addLiveClient(matchId: string, socket: WebSocket): void {
    let set = this.liveClients.get(matchId);
    if (!set) {
      set = new Set();
      this.liveClients.set(matchId, set);
    }
    set.add(socket);
  }

  private removeReplayEntry(matchId: string, entry: ReplayEntry): void {
    const set = this.replayingClients.get(matchId);
    if (set) {
      set.delete(entry);
      if (set.size === 0) this.replayingClients.delete(matchId);
    }
  }

  private removeClient(matchId: string, socket: WebSocket): void {
    const set = this.liveClients.get(matchId);
    if (set) {
      set.delete(socket);
      if (set.size === 0) this.liveClients.delete(matchId);
    }
  }

  broadcast(matchId: string, event: WsMatchEvent): void {
    const serialized = JSON.stringify(event);

    const live = this.liveClients.get(matchId);
    if (live) {
      for (const socket of live) {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(serialized);
        }
      }
    }

    const replaying = this.replayingClients.get(matchId);
    if (replaying) {
      for (const entry of replaying) {
        entry.buffer.push(event);
      }
    }
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  async close(): Promise<void> {
    this.stopHeartbeat();
    if (!this.wss) return;
    for (const client of this.wss.clients) {
      client.close();
    }
    await new Promise<void>((resolve, reject) => {
      this.wss!.close((err) => (err ? reject(err) : resolve()));
    });
    this.wss = null;
    this.liveClients.clear();
    this.replayingClients.clear();
  }
}
