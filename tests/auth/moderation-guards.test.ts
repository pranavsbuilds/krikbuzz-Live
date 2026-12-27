import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AccountBlockedError,
  AuthService,
  MemoryUserStore,
  RootAdminProtectedError,
  createAuthGuards,
  createAuthRouter,
  hashPassword,
  type AuthenticatedRequest,
} from "../../src/server/modules/auth/index.js";

const TEST_SECRET = "moderation-guards-test-secret";

async function createTestServer(userStore: MemoryUserStore) {
  const app = express();
  app.use(express.json());
  const guards = createAuthGuards(userStore);
  app.use("/api/auth", createAuthRouter({ userStore }));
  app.get("/protected", guards.requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ userId: req.user!.sub });
  });
  app.get("/optional", guards.optionalAuth, (req: AuthenticatedRequest, res) => {
    res.json({ userId: req.user?.sub ?? null });
  });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

describe("M1: Auth suspension guards, optionalAuth & deleteFanUser", () => {
  const origSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    if (origSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = origSecret;
  });

  it("blocks active JWT and login immediately with 403 ACCOUNT_BLOCKED, and restores on unblock", async () => {
    const userStore = new MemoryUserStore();
    const authService = new AuthService(userStore);
    const { token, user } = await authService.signup({
      name: "Ravi Fan",
      email: "ravi@test.com",
      password: "StrongPassword123!",
    });

    const srv = await createTestServer(userStore);
    try {
      // Allowed before block
      const okRes = await fetch(`${srv.baseUrl}/protected`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(okRes.status).toBe(200);

      // Block user
      await userStore.setUserBlocked(user.id, {
        blocked: true,
        reason: "Repeated harassment",
        blockedBy: "admin-1",
      });

      // Active JWT immediately rejected on requireAuth & optionalAuth
      const blockedRes = await fetch(`${srv.baseUrl}/protected`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(blockedRes.status).toBe(403);
      const blockedBody = (await blockedRes.json()) as { code: string; error: string };
      expect(blockedBody.code).toBe("ACCOUNT_BLOCKED");
      expect(blockedBody.error).toContain("Repeated harassment");

      const optBlocked = await fetch(`${srv.baseUrl}/optional`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(optBlocked.status).toBe(403);

      // Login rejected with 403 ACCOUNT_BLOCKED
      const loginBlocked = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "ravi@test.com",
          password: "StrongPassword123!",
        }),
      });
      expect(loginBlocked.status).toBe(403);
      await expect(
        authService.login({
          email: "ravi@test.com",
          password: "StrongPassword123!",
        }),
      ).rejects.toBeInstanceOf(AccountBlockedError);

      // Guest still allowed on optionalAuth
      const guestRes = await fetch(`${srv.baseUrl}/optional`);
      expect(guestRes.status).toBe(200);
      expect(await guestRes.json()).toEqual({ userId: null });

      // Unblock restores access immediately
      await userStore.setUserBlocked(user.id, { blocked: false });
      const restoredRes = await fetch(`${srv.baseUrl}/protected`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(restoredRes.status).toBe(200);
    } finally {
      await srv.close();
    }
  });

  it("deleteFanUser deletes fans (401 on old JWT) and protects admin/root-admin accounts", async () => {
    const userStore = new MemoryUserStore();
    const root = await userStore.createUser({
      id: "seed-admin",
      email: "root@test.com",
      passwordHash: hashPassword("RootPass12345!"),
      name: "Root",
      role: "admin",
      isRootAdmin: true,
    });
    const invitedAdmin = await userStore.createUser({
      email: "mod@test.com",
      passwordHash: hashPassword("ModPass12345!"),
      name: "Mod",
      role: "admin",
      isRootAdmin: false,
    });
    const authService = new AuthService(userStore);
    const { token: fanToken, user: fan } = await authService.signup({
      name: "Spam Fan",
      email: "spam@test.com",
      password: "StrongPassword123!",
    });

    await expect(
      userStore.setUserBlocked(root.id, { blocked: true, blockedBy: invitedAdmin.id }),
    ).rejects.toBeInstanceOf(RootAdminProtectedError);
    await expect(userStore.deleteFanUser(root.id)).rejects.toBeInstanceOf(
      RootAdminProtectedError,
    );
    expect(await userStore.deleteFanUser(invitedAdmin.id)).toBe(false);
    expect(await userStore.findById(invitedAdmin.id)).not.toBeNull();

    expect(await userStore.deleteFanUser(fan.id)).toBe(true);
    expect(await userStore.findById(fan.id)).toBeNull();

    const srv = await createTestServer(userStore);
    try {
      const res = await fetch(`${srv.baseUrl}/protected`, {
        headers: { Authorization: `Bearer ${fanToken}` },
      });
      expect(res.status).toBe(401);
    } finally {
      await srv.close();
    }
  });
});
