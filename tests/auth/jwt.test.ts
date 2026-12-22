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
    expect(payload.email).toBe("admin@krikbuzz.test");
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
});
