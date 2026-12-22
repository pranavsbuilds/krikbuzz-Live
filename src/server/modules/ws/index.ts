import type { Server } from "node:http";
import { WebSocketServer } from "ws";

// M3 & G1: WebSocket hub keyed by matchId, replay-before-live on ?matchId=<id>&since=<seq>
export function attachWebSocketHub(server: Server): WebSocketServer {
  const wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (socket) => {
    socket.send(JSON.stringify({ type: "connected", status: "ok" }));
  });

  return wss;
}
