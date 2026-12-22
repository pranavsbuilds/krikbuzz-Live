import type { Server } from "node:http";
import type { WebSocketServer } from "ws";
import type { MatchStore } from "../matches/types.js";
import { MatchWsHub, type WsMatchEvent } from "./hub.js";

export {
  MatchWsHub,
  toWsBallMessage,
  type MatchWsHubOptions,
  type WsBallMessage,
  type WsCommentaryMessage,
  type WsInningsEndMessage,
  type WsMatchEndMessage,
  type WsMatchEvent,
  type WsMatchResetMessage,
  type WsNewInningsMessage,
} from "./hub.js";

// M3 & G1: WebSocket hub keyed by matchId, replay-before-live on ?matchId=<id>&since=<seq>
export function attachWebSocketHub(
  server: Server,
  store?: Pick<MatchStore, "getBallsSince">,
): { wss: WebSocketServer; hub: MatchWsHub } {
  const hub = new MatchWsHub({ store });
  const wss = hub.attach(server);
  return { wss, hub };
}

export type BroadcastFn = (matchId: string, event: WsMatchEvent) => void;
