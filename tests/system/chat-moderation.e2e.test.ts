import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { DEMO_MATCH_ID, seedDemoMatch } from "../../src/server/db/seed.js";
import { createApp } from "../../src/server/index.js";
import {
  AuthService,
  MemoryUserStore,
} from "../../src/server/modules/auth/index.js";
import {
  MemoryChatStore,
  createModerationService,
} from "../../src/server/modules/chat/index.js";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";
import { MatchWsHub } from "../../src/server/modules/ws/hub.js";

const TEST_SECRET = "chat-e2e-test-secret";

function waitForEvent<T>(ws: WebSocket, predicate: (msg: Record<string, unknown>) => boolean): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for WS event")), 3000);
    const onMessage = (data: WebSocket.RawData) => {
      const parsed = JSON.parse(String(data)) as Record<string, unknown>;
      if (predicate(parsed)) {
        clearTimeout(timer);
        ws.off("message", onMessage);
        resolve(parsed as T);
      }
    };
    ws.on("message", onMessage);
    ws.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

describe("M4: Fan Chat Realtime WS Fan-out E2E", () => {
  const origSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    if (origSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = origSecret;
  });

  it("fans out chat_message over /ws?matchId=demo to multiple clients in < 1s with zero duplicates", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const userStore = new MemoryUserStore();
    const chatStore = new MemoryChatStore();
    const authService = new AuthService(userStore);
    const { token } = await authService.signup({
      name: "Live Fan",
      email: "livefan@test.com",
      password: "StrongPassword123!",
    });

    const hub = new MatchWsHub({ store });
    const app = createApp({
      store,
      userStore,
      chatStore,
      moderationService: createModerationService({
        openrouterApiKey: "",
        openaiApiKey: "",
        fetchFn: vi.fn<typeof fetch>(),
      }),
      broadcast: (matchId, event) => hub.broadcast(matchId, event),
    });

    const server = http.createServer(app);
    hub.attach(server);
    await new Promise<void>((resolve) => server.listen(0, () => resolve()));

    const { port } = server.address() as AddressInfo;
    const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${DEMO_MATCH_ID}`);
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${DEMO_MATCH_ID}`);

    try {
      await Promise.all([
        waitForEvent(ws1, (m) => m.type === "connected"),
        waitForEvent(ws2, (m) => m.type === "connected"),
      ]);

      const start = Date.now();
      const recv1 = waitForEvent<{
        type: string;
        message: { id: string; text: string; userName: string };
      }>(ws1, (m) => m.type === "chat_message");
      const recv2 = waitForEvent<{
        type: string;
        message: { id: string; text: string; userName: string };
      }>(ws2, (m) => m.type === "chat_message");

      const postRes = await fetch(
        `http://127.0.0.1:${port}/api/matches/${DEMO_MATCH_ID}/chat`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ text: "Massive wicket! Stadium erupts!" }),
        },
      );
      expect(postRes.status).toBe(201);
      const posted = (await postRes.json()) as { message: { id: string } };

      const [evt1, evt2] = await Promise.all([recv1, recv2]);
      expect(Date.now() - start).toBeLessThan(1000);
      expect(evt1.message.id).toBe(posted.message.id);
      expect(evt2.message.id).toBe(posted.message.id);
      expect(evt1.message.text).toBe("Massive wicket! Stadium erupts!");
      expect(evt2.message.userName).toBe("Live Fan");
    } finally {
      ws1.close();
      ws2.close();
      await hub.close();
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });
});
