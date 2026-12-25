import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEMO_MATCH_ID,
  seedAdminUserInStore,
  seedDemoMatch,
} from "../../src/server/db/seed.js";
import { createApp } from "../../src/server/index.js";
import { MAX_ADMINS, MemoryUserStore } from "../../src/server/modules/auth/index.js";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";
import { SimulatorService } from "../../src/server/modules/simulator/index.js";

const TEST_SECRET = "unit-test-jwt-secret-for-m1-4-integration";

describe("M1.4: cross-module auth, simulator revocation, predictions & retention integration", () => {
  const origSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    if (origSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = origSecret;
    }
  });

  it("wires fan predictions, invited-admin simulator access + immediate revocation, cap=4, onActivity isolation, and retention safety", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    const userStore = new MemoryUserStore();
    await seedAdminUserInStore(userStore, {
      ADMIN_EMAIL: "root@krikbuzz.test",
      ADMIN_PASSWORD: "root-password-123",
    });

    const onActivity = vi.fn();
    const simulatorService = new SimulatorService({
      store,
      broadcast: () => {},
      commentaryGenerator: async () => ({
        commentary: "Test commentary",
        source: "fallback",
      }),
    });

    const app = createApp({
      store,
      userStore,
      simulatorService,
      onActivity,
      maxReplayBalls: 500,
    });

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Fan signup -> predictions succeed (201/200), simulate denied (403)
      const fanSignup = await fetch(`${baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Fan Predictor",
          email: "fan@krikbuzz.test",
          password: "fan-password-123",
        }),
      });
      expect(fanSignup.status).toBe(201);
      const { token: fanToken } = await fanSignup.json();

      const fanSimulate = await fetch(
        `${baseUrl}/api/matches/${DEMO_MATCH_ID}/simulate`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${fanToken}`,
          },
          body: JSON.stringify({ scenario: "dot" }),
        },
      );
      expect(fanSimulate.status).toBe(403);

      const fanPredict = await fetch(
        `${baseUrl}/api/matches/${DEMO_MATCH_ID}/predictions`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${fanToken}`,
          },
          body: JSON.stringify({ innings: 1, over: 1, bucket: "6-10" }),
        },
      );
      expect(fanPredict.status).toBe(201);

      const fanPredList = await fetch(
        `${baseUrl}/api/matches/${DEMO_MATCH_ID}/predictions`,
        {
          headers: { Authorization: `Bearer ${fanToken}` },
        },
      );
      expect(fanPredList.status).toBe(200);
      expect((await fanPredList.json()).predictions).toHaveLength(1);

      // 2. Auth, admin, and health routes never call onActivity
      onActivity.mockClear();
      const rootLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "root@krikbuzz.test",
          password: "root-password-123",
        }),
      });
      expect(rootLogin.status).toBe(200);
      const { token: rootToken } = await rootLogin.json();

      const inviteRes = await fetch(`${baseUrl}/api/admin/invites`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rootToken}`,
        },
        body: JSON.stringify({}),
      });
      expect(inviteRes.status).toBe(201);
      const { inviteToken } = await inviteRes.json();

      expect((await fetch(`${baseUrl}/api/health`)).status).toBe(200);
      expect(onActivity).not.toHaveBeenCalled();

      // 3. Invited admin accepts invite, places a prediction, steps simulator (200), denied /api/admin/admins (403)
      const acceptRes = await fetch(`${baseUrl}/api/auth/accept-invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: inviteToken,
          email: "invited1@krikbuzz.test",
          name: "Invited One",
          password: "invited-password-123",
        }),
      });
      expect(acceptRes.status).toBe(201);
      const { token: invitedToken, user: invitedUser } = await acceptRes.json();
      expect(onActivity).not.toHaveBeenCalled();

      const invitedPredict = await fetch(
        `${baseUrl}/api/matches/${DEMO_MATCH_ID}/predictions`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${invitedToken}`,
          },
          body: JSON.stringify({ innings: 1, over: 1, bucket: "0-5" }),
        },
      );
      expect(invitedPredict.status).toBe(201);

      onActivity.mockClear();
      const invitedSimulate = await fetch(
        `${baseUrl}/api/matches/${DEMO_MATCH_ID}/simulate`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${invitedToken}`,
          },
          body: JSON.stringify({ scenario: "4" }),
        },
      );
      expect(invitedSimulate.status).toBe(200);
      expect(onActivity).toHaveBeenCalledWith(DEMO_MATCH_ID);

      expect(
        (
          await fetch(`${baseUrl}/api/admin/admins`, {
            headers: { Authorization: `Bearer ${invitedToken}` },
          })
        ).status,
      ).toBe(403);

      // 4. Deleting invited admin immediately revokes BOTH /api/auth/me and POST /api/matches/:id/simulate (401)
      onActivity.mockClear();
      const delRes = await fetch(
        `${baseUrl}/api/admin/admins/${invitedUser.id}`,
        {
          method: "DELETE",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${rootToken}`,
          },
          body: JSON.stringify({ confirm: true }),
        },
      );
      expect(delRes.status).toBe(200);

      expect(
        (
          await fetch(`${baseUrl}/api/auth/me`, {
            headers: { Authorization: `Bearer ${invitedToken}` },
          })
        ).status,
      ).toBe(401);

      const revokedSimulate = await fetch(
        `${baseUrl}/api/matches/${DEMO_MATCH_ID}/simulate`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${invitedToken}`,
          },
          body: JSON.stringify({ scenario: "6" }),
        },
      );
      expect(revokedSimulate.status).toBe(401);
      // Rejected simulate never reaches simulator router / onActivity
      expect(onActivity).not.toHaveBeenCalled();

      // Historical leaderboard / predictions remain intact after invited admin deletion
      const lbRes = await fetch(
        `${baseUrl}/api/matches/${DEMO_MATCH_ID}/leaderboard`,
      );
      expect(lbRes.status).toBe(200);
      const lbBody = await lbRes.json();
      expect(lbBody.leaderboard).toBeInstanceOf(Array);

      // 5. 4-admin cap blocks 5th admin invite acceptance (409)
      for (let i = 2; i <= MAX_ADMINS; i++) {
        const iRes = await fetch(`${baseUrl}/api/admin/invites`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${rootToken}`,
          },
          body: JSON.stringify({}),
        });
        expect(iRes.status).toBe(201);
        const { inviteToken: tok } = await iRes.json();
        const aRes = await fetch(`${baseUrl}/api/auth/accept-invite`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: tok,
            email: `cap-admin-${i}@krikbuzz.test`,
            name: `Cap Admin ${i}`,
            password: "cap-password-123",
          }),
        });
        expect(aRes.status).toBe(201);
      }

      // Force-seed a direct invite in store to verify acceptInviteAtomic enforces 409 even if a token existed
      await userStore.createInvite({
        tokenHash: (
          await import("../../src/server/modules/auth/index.js")
        ).hashInviteToken("overflow-token"),
        createdBy: "seed-admin",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      });
      const overflowAccept = await fetch(`${baseUrl}/api/auth/accept-invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: "overflow-token",
          email: "fifth-admin@krikbuzz.test",
          name: "Fifth Admin",
          password: "fifth-password-123",
        }),
      });
      expect(overflowAccept.status).toBe(409);

      // 6. Tournament retention pruning never deletes users or admin_invites
      await store.pruneOldestCompletedTournaments(DEMO_MATCH_ID, 0);
      expect(await userStore.findRootAdmin()).not.toBeNull();
      expect(await userStore.countAdmins()).toBe(MAX_ADMINS);
      expect(await userStore.countActivePendingInvites()).toBe(1);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
