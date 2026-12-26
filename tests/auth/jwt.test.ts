import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import {
  hashPassword,
  requireAdmin,
  requireAuth,
  signJwt,
  verifyJwt,
  verifyPassword,
  type AuthenticatedRequest,
} from "../../src/server/modules/auth/index.js";
import { MemoryUserStore } from "../../src/server/modules/auth/memory-store.js";
import {
  createAuthGuards,
  requireRootAdmin,
} from "../../src/server/modules/auth/middleware.js";

const TEST_SECRET = "unit-test-jwt-secret-key-for-bs-m4";

async function withServer(fn: (baseUrl: string) => Promise<void>) {
  const app = express();
  app.get("/protected", requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });
  app.post("/admin-only", requireAdmin, (req: AuthenticatedRequest, res) => {
    res.json({ ok: true, user: req.user });
  });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  try {
    const { port } = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

describe("BS-M4: HS256 JWT verifier & admin role guard", () => {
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

  it("signs and verifies valid HS256 JWT tokens", () => {
    const token = signJwt(
      { sub: "u-1", email: "admin@krikbuzz.test", name: "Admin", role: "admin" },
      TEST_SECRET,
    );
    const payload = verifyJwt(token, TEST_SECRET);
    expect(payload.sub).toBe("u-1");
    expect(payload.role).toBe("admin");
    expect(payload.isRootAdmin).toBe(false);
    expect(payload.email).toBe("admin@krikbuzz.test");

    const rootToken = signJwt(
      {
        sub: "u-root",
        email: "root@krikbuzz.test",
        name: "Root",
        role: "admin",
        isRootAdmin: true,
      },
      TEST_SECRET,
    );
    expect(verifyJwt(rootToken, TEST_SECRET).isRootAdmin).toBe(true);
  });

  it("normalizes legacy tokens without isRootAdmin claim to false and rejects non-boolean isRootAdmin", () => {
    const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const exp = Math.floor(Date.now() / 1000) + 300;
    const legacyPayload = Buffer.from(
      JSON.stringify({
        sub: "legacy-1",
        email: "legacy@krikbuzz.test",
        name: "Legacy",
        role: "admin",
        iat: exp - 300,
        exp,
      }),
    ).toString("base64url");
    const sig = createHmac("sha256", TEST_SECRET)
      .update(`${header}.${legacyPayload}`)
      .digest("base64url");
    const decoded = verifyJwt(`${header}.${legacyPayload}.${sig}`, TEST_SECRET);
    expect(decoded.isRootAdmin).toBe(false);

    const badPayload = Buffer.from(
      JSON.stringify({
        sub: "bad-1",
        email: "bad@krikbuzz.test",
        name: "Bad",
        role: "admin",
        isRootAdmin: "true",
        iat: exp - 300,
        exp,
      }),
    ).toString("base64url");
    const badSig = createHmac("sha256", TEST_SECRET)
      .update(`${header}.${badPayload}`)
      .digest("base64url");
    expect(() =>
      verifyJwt(`${header}.${badPayload}.${badSig}`, TEST_SECRET),
    ).toThrow(/claims/i);
  });

  it("rejects wrong secret, tampered payload, and expired tokens", () => {
    const token = signJwt(
      { sub: "u-1", email: "a@b.com", name: "A", role: "fan" },
      TEST_SECRET,
    );
    expect(() => verifyJwt(token, "wrong-secret")).toThrow(/signature/i);

    const [h, p, s] = token.split(".");
    const tampered = `${h}.${p.slice(0, -1)}${p.endsWith("A") ? "B" : "A"}.${s}`;
    expect(() => verifyJwt(tampered, TEST_SECRET)).toThrow();

    const expired = signJwt(
      {
        sub: "u-1",
        email: "a@b.com",
        name: "A",
        role: "fan",
        expiresInSeconds: -10,
      },
      TEST_SECRET,
    );
    expect(() => verifyJwt(expired, TEST_SECRET)).toThrow(/expired/i);
  });

  it("enforces 401/403 correctly via Express middleware and fails closed when JWT_SECRET is missing", async () => {
    const fanToken = signJwt(
      { sub: "u-fan", email: "fan@krikbuzz.test", name: "Fan", role: "fan" },
      TEST_SECRET,
    );
    const adminToken = signJwt(
      { sub: "u-adm", email: "admin@krikbuzz.test", name: "Admin", role: "admin" },
      TEST_SECRET,
    );

    await withServer(async (baseUrl) => {
      // Missing header -> 401
      expect((await fetch(`${baseUrl}/admin-only`, { method: "POST" })).status).toBe(401);

      // Malformed header -> 401
      expect(
        (
          await fetch(`${baseUrl}/admin-only`, {
            method: "POST",
            headers: { Authorization: `Token ${adminToken}` },
          })
        ).status,
      ).toBe(401);

      // Fan token -> 403 on admin endpoint, 200 on protected
      expect(
        (
          await fetch(`${baseUrl}/protected`, {
            headers: { Authorization: `Bearer ${fanToken}` },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await fetch(`${baseUrl}/admin-only`, {
            method: "POST",
            headers: { Authorization: `Bearer ${fanToken}` },
          })
        ).status,
      ).toBe(403);

      // Admin token -> 200
      const okRes = await fetch(`${baseUrl}/admin-only`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(okRes.status).toBe(200);
      expect((await okRes.json()).user.role).toBe("admin");

      // Missing JWT_SECRET -> fails closed (500)
      delete process.env.JWT_SECRET;
      expect(
        (
          await fetch(`${baseUrl}/admin-only`, {
            method: "POST",
            headers: { Authorization: `Bearer ${adminToken}` },
          })
        ).status,
      ).toBe(500);
    });
  });

  it("hashes and verifies passwords with salted scryptSync", () => {
    const hash = hashPassword("super-secret-pass");
    expect(hash.startsWith("scrypt:")).toBe(true);
    expect(hash).not.toContain("super-secret-pass");
    expect(verifyPassword("super-secret-pass", hash)).toBe(true);
    expect(verifyPassword("wrong-pass", hash)).toBe(false);
  });

  it("enforces stateless requireRootAdmin and live DB-backed createAuthGuards revocation", async () => {
    const store = new MemoryUserStore();
    const root = await store.createUser({
      email: "root@krikbuzz.test",
      passwordHash: "h1",
      name: "Root",
      role: "admin",
      isRootAdmin: true,
    });
    const invited = await store.createUser({
      email: "invited@krikbuzz.test",
      passwordHash: "h2",
      name: "Invited",
      role: "admin",
      isRootAdmin: false,
    });
    const fan = await store.createUser({
      email: "fan@krikbuzz.test",
      passwordHash: "h3",
      name: "Fan",
      role: "fan",
      isRootAdmin: false,
    });

    const rootTok = signJwt(
      { sub: root.id, email: root.email, name: root.name, role: "admin", isRootAdmin: true },
      TEST_SECRET,
    );
    const invitedTok = signJwt(
      { sub: invited.id, email: invited.email, name: invited.name, role: "admin", isRootAdmin: false },
      TEST_SECRET,
    );
    const fanTok = signJwt(
      { sub: fan.id, email: fan.email, name: fan.name, role: "fan" },
      TEST_SECRET,
    );

    const guards = createAuthGuards(store);
    const app = express();
    app.get("/stateless-root", requireRootAdmin, (req: AuthenticatedRequest, res) => {
      res.json({ user: req.user });
    });
    app.get("/live-me", guards.requireAuth, (req: AuthenticatedRequest, res) => {
      res.json({ user: req.user });
    });
    app.post("/live-admin", guards.requireAdmin, (req: AuthenticatedRequest, res) => {
      res.json({ user: req.user });
    });
    app.post("/live-root", guards.requireRootAdmin, (req: AuthenticatedRequest, res) => {
      res.json({ user: req.user });
    });

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;

      // Stateless requireRootAdmin
      expect(
        (await fetch(`${base}/stateless-root`, { headers: { Authorization: `Bearer ${invitedTok}` } })).status,
      ).toBe(403);
      expect(
        (await fetch(`${base}/stateless-root`, { headers: { Authorization: `Bearer ${rootTok}` } })).status,
      ).toBe(200);

      // Live guards before deletion
      expect(
        (await fetch(`${base}/live-admin`, { method: "POST", headers: { Authorization: `Bearer ${fanTok}` } })).status,
      ).toBe(403);
      expect(
        (await fetch(`${base}/live-admin`, { method: "POST", headers: { Authorization: `Bearer ${invitedTok}` } })).status,
      ).toBe(200);
      expect(
        (await fetch(`${base}/live-root`, { method: "POST", headers: { Authorization: `Bearer ${invitedTok}` } })).status,
      ).toBe(403);
      expect(
        (await fetch(`${base}/live-root`, { method: "POST", headers: { Authorization: `Bearer ${rootTok}` } })).status,
      ).toBe(200);

      // Deleting invited admin immediately revokes all live-guarded routes -> 401
      await store.deleteInvitedAdmin(invited.id);
      expect(
        (await fetch(`${base}/live-me`, { headers: { Authorization: `Bearer ${invitedTok}` } })).status,
      ).toBe(401);
      expect(
        (await fetch(`${base}/live-admin`, { method: "POST", headers: { Authorization: `Bearer ${invitedTok}` } })).status,
      ).toBe(401);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
