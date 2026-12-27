import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import type { WsMatchEvent } from "../../src/server/modules/ws/hub.js";

const TEST_SECRET = "chat-api-test-secret";

async function withChatApi(
  fn: (ctx: {
    baseUrl: string;
    store: MemoryMatchStore;
    userStore: MemoryUserStore;
    chatStore: MemoryChatStore;
    fan1Token: string;
    fan2Token: string;
    broadcasts: Array<{ matchId: string; event: WsMatchEvent }>;
  }) => Promise<void>,
) {
  const store = new MemoryMatchStore();
  await seedDemoMatch(store);
  const userStore = new MemoryUserStore();
  const chatStore = new MemoryChatStore();
  const authService = new AuthService(userStore);
  const { token: fan1Token } = await authService.signup({
    name: "Aarav",
    email: "aarav@test.com",
    password: "StrongPassword123!",
  });
  const { token: fan2Token } = await authService.signup({
    name: "Diya",
    email: "diya@test.com",
    password: "StrongPassword123!",
  });

  const broadcasts: Array<{ matchId: string; event: WsMatchEvent }> = [];
  const moderationService = createModerationService({
    openrouterApiKey: "",
    openaiApiKey: "",
    fetchFn: vi.fn<typeof fetch>(),
  });

  const app = createApp({
    store,
    userStore,
    chatStore,
    moderationService,
    broadcast: (matchId, event) => broadcasts.push({ matchId, event }),
  });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });

  try {
    const { port } = server.address() as AddressInfo;
    await fn({
      baseUrl: `http://127.0.0.1:${port}`,
      store,
      userStore,
      chatStore,
      fan1Token,
      fan2Token,
      broadcasts,
    });
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

describe("M4: Fan Chat REST API", () => {
  const origSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    if (origSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = origSecret;
  });

  it("enforces auth, validation, moderation 422, rate limit 429, and public GET scopes", async () => {
    await withChatApi(async ({ baseUrl, store, fan1Token, fan2Token, broadcasts }) => {
      const url = `${baseUrl}/api/matches/${DEMO_MATCH_ID}/chat`;

      // 401 when unauthenticated
      expect(
        (
          await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: "Hello!" }),
          })
        ).status,
      ).toBe(401);

      // 400 validation errors
      for (const badBody of [{}, { text: "   " }, { text: "x".repeat(281) }]) {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${fan1Token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(badBody),
        });
        expect(res.status).toBe(400);
      }

      // 422 on abusive / spam message (also counts toward rate limit? Checked before mod)
      const blockedRes = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${fan1Token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: "Free tips on https://t.me/fixmatch" }),
      });
      expect(blockedRes.status).toBe(422);
      const blockedBody = (await blockedRes.json()) as {
        category: string;
        source: string;
        strikeCount: number;
      };
      expect(blockedBody.category).toBe("spam_or_scam");
      expect(blockedBody.source).toBe("rules");
      expect(blockedBody.strikeCount).toBe(1);
      expect(broadcasts).toHaveLength(0);

      // Valid post succeeds (201) and broadcasts chat_message
      const okRes = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${fan1Token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: "What a cracking six!" }),
      });
      expect(okRes.status).toBe(201);
      expect(broadcasts).toHaveLength(1);
      expect(broadcasts[0].event.type).toBe("chat_message");

      // Advance match cycle within same tournament and post again
      const current = (await store.getMatch(DEMO_MATCH_ID))!;
      await store.upsertMatch({
        ...current,
        cycle: current.cycle + 1,
      });

      const cycle2Res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${fan2Token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: "New match hype!" }),
      });
      expect(cycle2Res.status).toBe(201);

      // scope=tournament includes both cycle 1 and cycle 2
      const tourRes = await fetch(`${url}?scope=tournament`);
      expect(tourRes.status).toBe(200);
      const tourData = (await tourRes.json()) as { messages: Array<{ cycle: number }> };
      expect(tourData.messages).toHaveLength(2);

      // scope=match includes only current cycle
      const matchRes = await fetch(`${url}?scope=match`);
      expect(matchRes.status).toBe(200);
      const matchData = (await matchRes.json()) as { messages: Array<{ cycle: number }> };
      expect(matchData.messages).toHaveLength(1);
      expect(matchData.messages[0].cycle).toBe(current.cycle + 1);
    });
  });

  it("enforces 5 msgs / 10s rate limit per user+match with HTTP 429 and Retry-After", async () => {
    await withChatApi(async ({ baseUrl, fan1Token, fan2Token }) => {
      const url = `${baseUrl}/api/matches/${DEMO_MATCH_ID}/chat`;
      for (let i = 0; i < 5; i += 1) {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${fan1Token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ text: `Cheer #${i + 1}!` }),
        });
        expect(res.status).toBe(201);
      }

      const sixth = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${fan1Token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: "Cheer #6!" }),
      });
      expect(sixth.status).toBe(429);
      expect(Number(sixth.headers.get("retry-after"))).toBeGreaterThan(0);

      // Second fan can still post freely
      const other = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${fan2Token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: "I can still chat!" }),
      });
      expect(other.status).toBe(201);
    });
  });
});
