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
import type { TeamSummary } from "../simulator/teams.js";
import type { TossResult } from "../simulator/toss.js";
import type { TournamentRound } from "../simulator/tournament.js";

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
  leaderboard: LeaderboardEntry[];
}

export type WsMatchEvent =
  | WsBallMessage
  | WsCommentaryMessage
  | WsInningsEndMessage
  | WsNewInningsMessage
  | WsMatchEndMessage
  | WsMatchResetMessage
  | WsLeaderboardUpdateMessage;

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

interface ReplayEntry {
  socket: WebSocket;
  buffer: WsMatchEvent[];
}

export interface MatchWsHubOptions {
  store?: Pick<MatchStore, "getBallsSince">;
  onActivity?: (matchId: string) => void;
}

export class MatchWsHub {
  private wss: WebSocketServer | null = null;
  private liveClients = new Map<string, Set<WebSocket>>();
  private replayingClients = new Map<string, Set<ReplayEntry>>();
  private store?: Pick<MatchStore, "getBallsSince">;
  private onActivity?: (matchId: string) => void;

  constructor(options?: MatchWsHubOptions) {
    this.store = options?.store;
    this.onActivity = options?.onActivity;
  }

  setStore(store: Pick<MatchStore, "getBallsSince">): void {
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

    wss.on("connection", (socket, req) => {
      const url = new URL(req.url ?? "/ws", "http://localhost");
      const matchId = url.searchParams.get("matchId")?.trim() || "demo";
      const sinceParam = url.searchParams.get("since");
      const parsedSince =
        sinceParam !== null && /^\d+$/.test(sinceParam.trim())
          ? Number(sinceParam.trim())
          : 0;

      this.handleConnection(socket, matchId, parsedSince);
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
    sinceSeq: number,
  ): Promise<void> {
    this.onActivity?.(matchId);
    this.safeSend(socket, { type: "connected", matchId, status: "ok" });

    // If no store attached yet, subscribe directly to live updates
    if (!this.store) {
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
      // 2. Replay all missed persisted balls in ascending seq order
      const missed = await this.store.getBallsSince(matchId, sinceSeq);
      let lastSentSeq = sinceSeq;

      for (const ball of missed) {
        if (socket.readyState !== WebSocket.OPEN) return;
        this.safeSend(socket, toWsBallMessage(ball));
        if (ball.seq > lastSentSeq) {
          lastSentSeq = ball.seq;
        }
      }

      // 3. Drain buffered live events, dropping any ball already replayed (seq <= lastSentSeq)
      while (entry.buffer.length > 0) {
        if (socket.readyState !== WebSocket.OPEN) return;
        const evt = entry.buffer.shift()!;
        if (evt.type === "ball" && evt.seq <= lastSentSeq) {
          continue;
        }
        this.safeSend(socket, evt);
        if (evt.type === "ball" && evt.seq > lastSentSeq) {
          lastSentSeq = evt.seq;
        }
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

  async close(): Promise<void> {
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
