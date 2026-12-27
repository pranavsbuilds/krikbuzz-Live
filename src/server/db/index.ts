import { Pool, type PoolConfig } from "pg";

let pool: Pool | null = null;

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function isSupabaseHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h.endsWith(".supabase.co") || h.endsWith(".pooler.supabase.com");
}

function normalizePem(raw: string): string {
  return raw.includes("\\n") ? raw.replace(/\\n/g, "\n") : raw;
}

/**
 * Builds a pg PoolConfig that handles Supabase Pooler/Direct SSL, Neon SSL,
 * and local Postgres cleanly. Strips `sslmode` from the URL whenever we set
 * `ssl` explicitly because `pg-connection-string` ignores the `ssl` option
 * when `sslmode` remains in the connection string.
 */
export function buildPoolConfig(
  connectionString: string,
  env: Record<string, string | undefined> = process.env,
): PoolConfig {
  let url: URL | null = null;
  try {
    url = new URL(connectionString);
  } catch {
    url = null;
  }

  const isSupabaseSessionPooler =
    url !== null &&
    url.hostname.toLowerCase().endsWith(".pooler.supabase.com") &&
    (url.port === "5432" || url.port === "");

  const config: PoolConfig = {
    connectionString,
    max: parsePositiveInt(env.PG_POOL_MAX, isSupabaseSessionPooler ? 5 : 10),
    idleTimeoutMillis: parsePositiveInt(env.PG_POOL_IDLE_TIMEOUT_MS, 30_000),
    connectionTimeoutMillis: parsePositiveInt(
      env.PG_POOL_CONNECTION_TIMEOUT_MS,
      isSupabaseSessionPooler ? 25_000 : 10_000,
    ),
  };

  if (!url) {
    return config;
  }

  const sslModeParam = url.searchParams.get("sslmode")?.trim().toLowerCase() ?? null;
  const sslEnv = env.DATABASE_SSL?.trim().toLowerCase() ?? null;
  const rejectUnauthEnv =
    env.DATABASE_SSL_REJECT_UNAUTHORIZED?.trim().toLowerCase() ?? null;
  const caCertRaw = env.DATABASE_SSL_CA?.trim() || null;

  const isSupabase = isSupabaseHostname(url.hostname);

  const stripSslMode = () => {
    url!.searchParams.delete("sslmode");
    url!.searchParams.delete("uselibpqcompat");
    config.connectionString = url!.toString();
  };

  if (sslEnv === "false" || sslEnv === "disable" || sslModeParam === "disable") {
    stripSslMode();
    config.ssl = false;
    return config;
  }

  if (caCertRaw) {
    stripSslMode();
    config.ssl = {
      rejectUnauthorized: true,
      ca: normalizePem(caCertRaw),
    };
    return config;
  }

  if (rejectUnauthEnv === "true" || sslEnv === "verify-full" || sslModeParam === "verify-full") {
    stripSslMode();
    config.ssl = { rejectUnauthorized: true };
    return config;
  }

  if (rejectUnauthEnv === "false" || sslEnv === "no-verify") {
    stripSslMode();
    config.ssl = { rejectUnauthorized: false };
    return config;
  }

  if (isSupabase) {
    stripSslMode();
    config.ssl = { rejectUnauthorized: false };
    return config;
  }

  if (
    sslEnv === "true" ||
    sslEnv === "require" ||
    sslModeParam === "require" ||
    sslModeParam === "prefer" ||
    sslModeParam === "verify-ca"
  ) {
    stripSslMode();
    config.ssl = { rejectUnauthorized: true };
    return config;
  }

  return config;
}

export function resolveDatabaseUrl(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const supabaseUrl = env.SUPABASE_DATABASE_URL?.trim();
  if (supabaseUrl) return supabaseUrl;
  const dbUrl = env.DATABASE_URL?.trim();
  return dbUrl || undefined;
}

export function getPool(): Pool {
  if (!pool) {
    const connectionString = resolveDatabaseUrl();
    if (!connectionString) {
      throw new Error("DATABASE_URL is not configured");
    }
    pool = new Pool(buildPoolConfig(connectionString));
    pool.on("error", (err) => {
      console.error("[db] Unexpected idle PostgreSQL client error:", err);
    });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
