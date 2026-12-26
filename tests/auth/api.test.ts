import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedAdminUserInStore } from "../../src/server/db/seed.js";
import { createApp } from "../../src/server/index.js";
import {
  IpRateLimiter,
  MAX_ADMINS,
  MemoryUserStore,
  hashInviteToken,
} from "../../src/server/modules/auth/index.js";

const TEST_SECRET = "unit-test-jwt-secret-key-for-m1-3-api";

async function startTestApp(options?: {
  rateLimiter?: IpRateLimiter;
  trustProxy?: number | boolean;
  onActivity?: (matchId?: string) => void;
}) {
  const userStore = new MemoryUserStore();
  await seedAdminUserInStore(userStore, {
    ADMIN_EMAIL: "root@krikbuzz.test",
    ADMIN_PASSWORD: "root-password-123",
  });
  const app = createApp({
    userStore,
    rateLimiter: options?.rateLimiter,
    trustProxy: options?.trustProxy,
    onActivity: options?.onActivity,
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    userStore,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe("M1.3: bounded IpRateLimiter", () => {
  it("caps tracked keys at maxKeys and evicts expired buckets first", () => {
    const limiter = new IpRateLimiter({
      windowMs: 1000,
      maxRequests: 2,
      maxKeys: 3,
    });

    expect(limiter.consume("1.1.1.1", 100).allowed).toBe(true);
    expect(limiter.consume("2.2.2.2", 500).allowed).toBe(true);
    expect(limiter.consume("3.3.3.3", 900).allowed).toBe(true);
    expect(limiter.size).toBe(3);

    // At t=1200, 1.1.1.1 (100) is expired while 2.2.2.2 (500) and 3.3.3.3 (900) are active
    expect(limiter.consume("4.4.4.4", 1200).allowed).toBe(true);
    expect(limiter.size).toBe(3);
    // 2.2.2.2 still has 1 request in its bucket -> next is 2nd (allowed), then blocked
    expect(limiter.consume("2.2.2.2", 1250).allowed).toBe(true);
    expect(limiter.consume("2.2.2.2", 1300).allowed).toBe(false);
  });
});

describe("M1.3: Auth & Admin-Invite REST API", () => {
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

  it("handles signup (ignoring role spoofing), validation bounds, duplicate 409, and uniform login 401", async () => {
    const srv = await startTestApp();
    try {
      // Invalid bounds -> 400
      const badSignup = await fetch(`${srv.baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "A",
          email: "bad-email",
          password: "short",
        }),
      });
      expect(badSignup.status).toBe(400);

      // Valid signup ignores client-supplied role/isRootAdmin
      const signupRes = await fetch(`${srv.baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Virat Fan",
          email: "Fan@Krikbuzz.Test",
          password: "fan-password-123",
          role: "admin",
          isRootAdmin: true,
        }),
      });
      expect(signupRes.status).toBe(201);
      const signupBody = await signupRes.json();
      expect(signupBody.token).toBeTypeOf("string");
      expect(signupBody.user).toMatchObject({
        email: "fan@krikbuzz.test",
        name: "Virat Fan",
        role: "fan",
        isRootAdmin: false,
      });

      // Duplicate signup -> 409
      const dupRes = await fetch(`${srv.baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Another Fan",
          email: "FAN@krikbuzz.test",
          password: "fan-password-123",
        }),
      });
      expect(dupRes.status).toBe(409);

      // Uniform 401 on unknown email vs wrong password
      const unknownLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "nobody@krikbuzz.test",
          password: "fan-password-123",
        }),
      });
      const wrongPassLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "fan@krikbuzz.test",
          password: "wrong-password-123",
        }),
      });
      expect(unknownLogin.status).toBe(401);
      expect(wrongPassLogin.status).toBe(401);
      expect(await unknownLogin.json()).toEqual(await wrongPassLogin.json());

      // /me returns current user
      const meRes = await fetch(`${srv.baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${signupBody.token}` },
      });
      expect(meRes.status).toBe(200);
      expect((await meRes.json()).user.email).toBe("fan@krikbuzz.test");
    } finally {
      await srv.close();
    }
  });

  it("supports full root-admin invite lifecycle, inline pruning, cap=4, revocation, and delete guards", async () => {
    const onActivity = vi.fn();
    const srv = await startTestApp({ onActivity });
    try {
      // Seed a stale expired invite (> 7 days old) to verify inline pruning on createInvite
      await srv.userStore.createInvite({
        tokenHash: hashInviteToken("stale-invite-token"),
        createdBy: "seed-admin",
        expiresAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
        createdAt: new Date(Date.now() - 12 * 86_400_000).toISOString(),
      });

      // Sign up a fan (cannot access /api/admin/* or be promoted via invite)
      const fanSignup = await fetch(`${srv.baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Fan One",
          email: "fan1@krikbuzz.test",
          password: "password-123",
        }),
      });
      const fanToken = (await fanSignup.json()).token as string;
      expect(
        (
          await fetch(`${srv.baseUrl}/api/admin/admins`, {
            headers: { Authorization: `Bearer ${fanToken}` },
          })
        ).status,
      ).toBe(403);

      // Login as root admin
      const rootLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "root@krikbuzz.test",
          password: "root-password-123",
        }),
      });
      expect(rootLogin.status).toBe(200);
      const rootBody = await rootLogin.json();
      expect(rootBody.user.isRootAdmin).toBe(true);
      const rootToken = rootBody.token as string;

      // Create invite #1 (also prunes stale invite)
      const inv1Res = await fetch(`${srv.baseUrl}/api/admin/invites`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rootToken}`,
        },
        body: JSON.stringify({ email: "admin2@krikbuzz.test" }),
      });
      expect(inv1Res.status).toBe(201);
      const inv1 = await inv1Res.json();
      expect(inv1.inviteToken).toBeTypeOf("string");
      expect(inv1.inviteUrl).toContain("/accept-invite?token=");
      expect(inv1.invite.tokenHash).toBeUndefined();

      // Fan cannot accept invite using their existing fan email (no fan promotion)
      const invOpenRes = await fetch(`${srv.baseUrl}/api/admin/invites`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rootToken}`,
        },
        body: JSON.stringify({}),
      });
      const invOpen = await invOpenRes.json();
      const fanPromoAttempt = await fetch(`${srv.baseUrl}/api/auth/accept-invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: invOpen.inviteToken,
          email: "fan1@krikbuzz.test",
          name: "Fan One",
          password: "password-123",
        }),
      });
      expect(fanPromoAttempt.status).toBe(409);

      // Accept invite #1 -> creates invited admin #2
      const acc1Res = await fetch(`${srv.baseUrl}/api/auth/accept-invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: inv1.inviteToken,
          email: "admin2@krikbuzz.test",
          name: "Admin Two",
          password: "admin2-password-123",
        }),
      });
      expect(acc1Res.status).toBe(201);
      const acc1 = await acc1Res.json();
      expect(acc1.user.role).toBe("admin");
      expect(acc1.user.isRootAdmin).toBe(false);

      // Invited admin gets 403 on /api/admin/*
      expect(
        (
          await fetch(`${srv.baseUrl}/api/admin/admins`, {
            headers: { Authorization: `Bearer ${acc1.token}` },
          })
        ).status,
      ).toBe(403);

      // Reusing invite #1 fails (400)
      expect(
        (
          await fetch(`${srv.baseUrl}/api/auth/accept-invite`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              token: inv1.inviteToken,
              email: "admin2b@krikbuzz.test",
              name: "Admin Two B",
              password: "admin2-password-123",
            }),
          })
        ).status,
      ).toBe(400);

      // Fill remaining slots (invOpen is slot 3; create invite for slot 4 -> cap reached for 5th)
      const inv3Res = await fetch(`${srv.baseUrl}/api/admin/invites`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rootToken}`,
        },
        body: JSON.stringify({}),
      });
      expect(inv3Res.status).toBe(201);

      const overCapRes = await fetch(`${srv.baseUrl}/api/admin/invites`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rootToken}`,
        },
        body: JSON.stringify({}),
      });
      expect(overCapRes.status).toBe(409);

      // Revoking pending invite frees a slot
      const inv3 = await inv3Res.json();
      expect(
        (
          await fetch(`${srv.baseUrl}/api/admin/invites/${inv3.invite.id}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${rootToken}` },
          })
        ).status,
      ).toBe(200);

      const listRes = await fetch(`${srv.baseUrl}/api/admin/admins`, {
        headers: { Authorization: `Bearer ${rootToken}` },
      });
      const listBody = await listRes.json();
      expect(listBody.maxAdmins).toBe(MAX_ADMINS);
      expect(listBody.admins).toHaveLength(2);
      expect(listBody.pendingInvites).toHaveLength(1);

      // Delete without { confirm: true } -> 400
      expect(
        (
          await fetch(`${srv.baseUrl}/api/admin/admins/${acc1.user.id}`, {
            method: "DELETE",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${rootToken}`,
            },
            body: JSON.stringify({}),
          })
        ).status,
      ).toBe(400);

      // Delete root admin -> 403
      expect(
        (
          await fetch(`${srv.baseUrl}/api/admin/admins/${rootBody.user.id}`, {
            method: "DELETE",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${rootToken}`,
            },
            body: JSON.stringify({ confirm: true }),
          })
        ).status,
      ).toBe(403);

      // Delete invited admin -> 200 & immediate /me revocation (401)
      expect(
        (
          await fetch(`${srv.baseUrl}/api/admin/admins/${acc1.user.id}`, {
            method: "DELETE",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${rootToken}`,
            },
            body: JSON.stringify({ confirm: true }),
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await fetch(`${srv.baseUrl}/api/auth/me`, {
            headers: { Authorization: `Bearer ${acc1.token}` },
          })
        ).status,
      ).toBe(401);

      // /api/health & all auth/admin calls never invoked onActivity
      expect((await fetch(`${srv.baseUrl}/api/health`)).status).toBe(200);
      expect(onActivity).not.toHaveBeenCalled();
    } finally {
      await srv.close();
    }
  });

  it("enforces per-IP rate limiting (429 + Retry-After) and respects trustProxy behind reverse proxies", async () => {
    const rateLimiter = new IpRateLimiter({
      windowMs: 60_000,
      maxRequests: 2,
      maxKeys: 100,
    });
    const srv = await startTestApp({ rateLimiter, trustProxy: 1 });
    try {
      const attempt = (ip: string) =>
        fetch(`${srv.baseUrl}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": ip,
          },
          body: JSON.stringify({
            email: "root@krikbuzz.test",
            password: "wrong-password",
          }),
        });

      expect((await attempt("203.0.113.10")).status).toBe(401);
      expect((await attempt("203.0.113.10")).status).toBe(401);
      const blocked = await attempt("203.0.113.10");
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);

      // Separate proxy-forwarded client IP is not blocked
      expect((await attempt("203.0.113.11")).status).toBe(401);
    } finally {
      await srv.close();
    }
  });
});
