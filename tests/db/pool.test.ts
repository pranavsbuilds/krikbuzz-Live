import { describe, expect, it } from "vitest";
import { buildPoolConfig, resolveDatabaseUrl } from "../../src/server/db/index.js";

describe("DB pool & SSL configuration", () => {
  it("strips sslmode and sets rejectUnauthorized: false for Supabase pooler with ?sslmode=require", () => {
    const cfg = buildPoolConfig(
      "postgresql://postgres.ref:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require&pgbouncer=true",
      {},
    );
    expect(cfg.ssl).toEqual({ rejectUnauthorized: false });
    expect(cfg.connectionString).not.toContain("sslmode=");
    expect(cfg.connectionString).toContain("pgbouncer=true");
    expect(cfg.max).toBe(10);
    expect(cfg.idleTimeoutMillis).toBe(30_000);
    expect(cfg.connectionTimeoutMillis).toBe(10_000);
  });

  it("uses conservative pool defaults (max=5, timeout=25s) for Supabase session pooler (:5432)", () => {
    const cfg = buildPoolConfig(
      "postgresql://postgres.ref:secret@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require",
      {},
    );
    expect(cfg.max).toBe(5);
    expect(cfg.connectionTimeoutMillis).toBe(25_000);
    expect(cfg.ssl).toEqual({ rejectUnauthorized: false });
  });

  it("auto-enables SSL with rejectUnauthorized: false for Supabase direct host without sslmode", () => {
    const cfg = buildPoolConfig(
      "postgresql://postgres:secret@db.abcdef.supabase.co:5432/postgres",
      {},
    );
    expect(cfg.ssl).toEqual({ rejectUnauthorized: false });
  });

  it("preserves strict TLS when sslmode=verify-full or DATABASE_SSL_CA is provided on Supabase", () => {
    const verifyFull = buildPoolConfig(
      "postgresql://postgres:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=verify-full",
      {},
    );
    expect(verifyFull.ssl).toEqual({ rejectUnauthorized: true });
    expect(verifyFull.connectionString).not.toContain("sslmode=");

    const withCa = buildPoolConfig(
      "postgresql://postgres:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require",
      { DATABASE_SSL_CA: "-----BEGIN CERTIFICATE-----\\nABC\\n-----END CERTIFICATE-----" },
    );
    expect(withCa.ssl).toEqual({
      rejectUnauthorized: true,
      ca: "-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----",
    });
  });

  it("keeps strict TLS for Neon host with ?sslmode=require and strips sslmode to avoid pg override warnings", () => {
    const cfg = buildPoolConfig(
      "postgresql://user:pass@ep-patient-breeze-bizwcgy0-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require",
      {},
    );
    expect(cfg.ssl).toEqual({ rejectUnauthorized: true });
    expect(cfg.connectionString).not.toContain("sslmode=");
    expect(cfg.connectionString).toContain("channel_binding=require");
  });

  it("does not force SSL for localhost and honors sslmode=disable", () => {
    const local = buildPoolConfig(
      "postgres://postgres:postgres@localhost:5432/krikbuzz_live",
      {},
    );
    expect(local.ssl).toBeUndefined();

    const disabled = buildPoolConfig(
      "postgres://postgres:postgres@db.abcdef.supabase.co:5432/postgres?sslmode=disable",
      {},
    );
    expect(disabled.ssl).toBe(false);
    expect(disabled.connectionString).not.toContain("sslmode=");
  });

  it("honors PG_POOL_MAX and timeout env overrides and ignores invalid values", () => {
    const custom = buildPoolConfig(
      "postgres://postgres:postgres@localhost:5432/krikbuzz_live",
      {
        PG_POOL_MAX: "15",
        PG_POOL_IDLE_TIMEOUT_MS: "45000",
        PG_POOL_CONNECTION_TIMEOUT_MS: "5000",
      },
    );
    expect(custom.max).toBe(15);
    expect(custom.idleTimeoutMillis).toBe(45_000);
    expect(custom.connectionTimeoutMillis).toBe(5_000);

    const invalid = buildPoolConfig(
      "postgres://postgres:postgres@localhost:5432/krikbuzz_live",
      {
        PG_POOL_MAX: "abc",
        PG_POOL_IDLE_TIMEOUT_MS: "0",
        PG_POOL_CONNECTION_TIMEOUT_MS: "-5",
      },
    );
    expect(invalid.max).toBe(10);
    expect(invalid.idleTimeoutMillis).toBe(30_000);
    expect(invalid.connectionTimeoutMillis).toBe(10_000);
  });

  it("prefers SUPABASE_DATABASE_URL over DATABASE_URL when both are set", () => {
    expect(
      resolveDatabaseUrl({
        SUPABASE_DATABASE_URL: "postgresql://sb@aws-0-ap-south-1.pooler.supabase.com:5432/postgres",
        DATABASE_URL: "postgresql://neon@ep-test.aws.neon.tech/neondb",
      }),
    ).toBe("postgresql://sb@aws-0-ap-south-1.pooler.supabase.com:5432/postgres");

    expect(
      resolveDatabaseUrl({
        SUPABASE_DATABASE_URL: "  ",
        DATABASE_URL: "postgresql://neon@ep-test.aws.neon.tech/neondb",
      }),
    ).toBe("postgresql://neon@ep-test.aws.neon.tech/neondb");

    expect(resolveDatabaseUrl({})).toBeUndefined();
  });
});
