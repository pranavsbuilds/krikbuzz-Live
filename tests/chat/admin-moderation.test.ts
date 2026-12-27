import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_MATCH_ID, seedDemoMatch } from "../../src/server/db/seed.js";
import { createApp } from "../../src/server/index.js";
import {
  AuthService,
  MemoryUserStore,
  hashPassword,
  signJwt,
} from "../../src/server/modules/auth/index.js";
import {
  ChatRateLimiter,
  MemoryChatStore,
  createModerationService,
} from "../../src/server/modules/chat/index.js";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";

const TEST_SECRET = "admin-moderation-test-secret";

describe("M4: Admin Moderation & Repeat Offenders API", () => {
  const origSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    if (origSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = origSecret;
  });

  it("tracks cross-surface strikes >5, guards admin endpoints, blocks immediately, unblocks, and safely deletes fans", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const userStore = new MemoryUserStore();
    const chatStore = new MemoryChatStore();
    const authService = new AuthService(userStore);

    const rootAdmin = await userStore.createUser({
      id: "seed-admin",
      email: "root@test.com",
      passwordHash: hashPassword("RootPassword123!"),
      name: "Root",
      role: "admin",
      isRootAdmin: true,
    });
    const modAdmin = await userStore.createUser({
      email: "mod@test.com",
      passwordHash: hashPassword("ModPassword123!"),
      name: "Moderator",
      role: "admin",
      isRootAdmin: false,
    });
    const { token: fanToken, user: fan } = await authService.signup({
      name: "Repeat Offender",
      email: "offender@test.com",
      password: "StrongPassword123!",
    });

    const rootToken = signJwt(
      {
        sub: rootAdmin.id,
        email: rootAdmin.email,
        name: rootAdmin.name,
        role: "admin",
        isRootAdmin: true,
      },
      TEST_SECRET,
    );
    const modToken = signJwt(
      {
        sub: modAdmin.id,
        email: modAdmin.email,
        name: modAdmin.name,
        role: "admin",
        isRootAdmin: false,
      },
      TEST_SECRET,
    );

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
      chatRateLimiter: new ChatRateLimiter({ maxMessages: 20, windowMs: 10_000 }),
    });

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });

    try {
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;

      // 4 blocked Fan Chat messages + 2 blocked Ask AI prompts (total 6 > 5)
      for (let i = 0; i < 4; i += 1) {
        const res = await fetch(`${base}/api/matches/${DEMO_MATCH_ID}/chat`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${fanToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ text: `betting free tips ${i}` }),
        });
        expect(res.status).toBe(422);
      }

      for (let i = 0; i < 2; i += 1) {
        const res = await fetch(`${base}/api/matches/${DEMO_MATCH_ID}/ask`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${fanToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ question: `tu chutiya hai ${i}` }),
        });
        expect(res.status).toBe(422);
      }

      // Non-admin rejected from admin moderation endpoints
      expect(
        (
          await fetch(`${base}/api/admin/moderation/offenders`, {
            headers: { Authorization: `Bearer ${fanToken}` },
          })
        ).status,
      ).toBe(403);

      // Admin sees offender with totalStrikes=6, flaggedForAction=true
      const offRes = await fetch(`${base}/api/admin/moderation/offenders`, {
        headers: { Authorization: `Bearer ${modToken}` },
      });
      expect(offRes.status).toBe(200);
      const offBody = (await offRes.json()) as {
        offenders: Array<{
          userId: string;
          fanChatStrikes: number;
          askAiStrikes: number;
          totalStrikes: number;
          flaggedForAction: boolean;
        }>;
      };
      expect(offBody.offenders).toHaveLength(1);
      expect(offBody.offenders[0]).toMatchObject({
        userId: fan.id,
        fanChatStrikes: 4,
        askAiStrikes: 2,
        totalStrikes: 6,
        flaggedForAction: true,
      });

      // Events endpoint lists all 6 blocked logs
      const evRes = await fetch(
        `${base}/api/admin/moderation/events?userId=${encodeURIComponent(fan.id)}`,
        { headers: { Authorization: `Bearer ${modToken}` } },
      );
      expect(evRes.status).toBe(200);
      expect(((await evRes.json()) as { events: unknown[] }).events).toHaveLength(6);

      // Moderator cannot block root admin or self
      expect(
        (
          await fetch(`${base}/api/admin/moderation/users/${rootAdmin.id}/block`, {
            method: "POST",
            headers: { Authorization: `Bearer ${modToken}` },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${base}/api/admin/moderation/users/${modAdmin.id}/block`, {
            method: "POST",
            headers: { Authorization: `Bearer ${modToken}` },
          })
        ).status,
      ).toBe(403);

      // Block offender -> existing JWT immediately gets 403 ACCOUNT_BLOCKED
      const blockRes = await fetch(`${base}/api/admin/moderation/users/${fan.id}/block`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${modToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ reason: "6 abuse strikes" }),
      });
      expect(blockRes.status).toBe(200);

      const chatBlocked = await fetch(`${base}/api/matches/${DEMO_MATCH_ID}/chat`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${fanToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: "hello?" }),
      });
      expect(chatBlocked.status).toBe(403);
      expect(((await chatBlocked.json()) as { code: string }).code).toBe("ACCOUNT_BLOCKED");

      const askBlocked = await fetch(`${base}/api/matches/${DEMO_MATCH_ID}/ask`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${fanToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ question: "who is batting?" }),
      });
      expect(askBlocked.status).toBe(403);

      // Unblock restores access immediately
      expect(
        (
          await fetch(`${base}/api/admin/moderation/users/${fan.id}/unblock`, {
            method: "POST",
            headers: { Authorization: `Bearer ${modToken}` },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await fetch(`${base}/api/matches/${DEMO_MATCH_ID}/chat`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${fanToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ text: "I will behave now!" }),
          })
        ).status,
      ).toBe(201);

      // Delete requires confirm: true, protects root/admins, removes fan -> 401 on old JWT
      expect(
        (
          await fetch(`${base}/api/admin/moderation/users/${fan.id}`, {
            method: "DELETE",
            headers: {
              Authorization: `Bearer ${rootToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({}),
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await fetch(`${base}/api/admin/moderation/users/${rootAdmin.id}`, {
            method: "DELETE",
            headers: {
              Authorization: `Bearer ${rootToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ confirm: true }),
          })
        ).status,
      ).toBe(403);

      const delRes = await fetch(`${base}/api/admin/moderation/users/${fan.id}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${modToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ confirm: true }),
      });
      expect(delRes.status).toBe(200);

      expect(
        (
          await fetch(`${base}/api/matches/${DEMO_MATCH_ID}/chat`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${fanToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ text: "still here?" }),
          })
        ).status,
      ).toBe(401);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });
});
