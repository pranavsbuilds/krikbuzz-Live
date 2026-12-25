# 006 — Supabase SSL Override Bug & Idle-Timeout Default Mismatch

**Status:** Solved  
**Area:** Database (`pg` on Supabase Free) / Ball Simulator (`SIM_IDLE_TIMEOUT_MS`)  

## Problem Faced

After shifting the target database from **Neon Free** to **Supabase Free** (where storage is bounded by `TOURNAMENT_RETENTION_COUNT=1150` and the simulator runs 24/7):

1. **Idle-timeout fallback mismatch (`180000` ms):**
   - `.env.example` documented `SIM_IDLE_TIMEOUT_MS=0`, but both `src/server/server.ts` and `DemoSimulatorLoop` still fell back to `180000` (3 minutes — the old Neon Free default) if `SIM_IDLE_TIMEOUT_MS` was omitted or unset in production. That could silently pause the `demo` simulator with zero connected clients.
2. **Supabase SSL & Pool configuration:**
   - `src/server/db/index.ts` initialized `new Pool({ connectionString })` with default `pg` settings (no explicit pool size/timeouts and no idle client error handler).
   - With `pg@8.23.1`, omitting `?sslmode=require` from a Supabase URI connects without SSL, while keeping `?sslmode=require` in the URI causes `pg-connection-string` to **override** any explicit `ssl: { rejectUnauthorized: false }` option with `{}`, triggering `SELF_SIGNED_CERT_IN_CHAIN` against Supabase's pooler CA and emitting deprecation warnings.

## Root Cause

- The legacy Neon idle-gate default (`180000`) remained hardcoded in runtime fallbacks after updating `.env.example`.
- `pg-connection-string` parses `sslmode` directly from `connectionString` and overwrites `PoolConfig.ssl`, so setting `ssl` alongside a URL that still contains `sslmode=` has no effect.

## Solution

1. **Default simulator to 24/7 continuous ticking (`SIM_IDLE_TIMEOUT_MS=0`):**
   - Added exported `parseIdleTimeoutMs` in `src/server/modules/simulator/loop.ts` (returns `0` for missing, empty, invalid, or `<= 0` values).
   - Reused `parseIdleTimeoutMs` in both `DemoSimulatorLoop` and `src/server/server.ts`. Opt-in idle gating (`SIM_IDLE_TIMEOUT_MS=180000` or explicit `options.idleTimeoutMs`) remains supported only when explicitly configured.
2. **Hardened PostgreSQL pool & SSL config (`buildPoolConfig` in `src/server/db/index.ts`):**
   - Auto-enables SSL with `rejectUnauthorized: false` for Supabase hosts (`*.supabase.co`, `*.pooler.supabase.com`) unless strict verification is requested via `sslmode=verify-full`, `DATABASE_SSL_REJECT_UNAUTHORIZED=true`, or `DATABASE_SSL_CA`.
   - Strips `sslmode` (and `uselibpqcompat`) whenever `config.ssl` is set explicitly so `pg-connection-string` cannot override it.
   - Keeps strict TLS (`rejectUnauthorized: true`) for Neon and other hosts with `sslmode=require`, preserves unencrypted localhost defaults, and honors `DATABASE_SSL=disable` / `sslmode=disable`.
   - Sets safe pool defaults (`PG_POOL_MAX=10`, `idleTimeoutMillis=30000`, `connectionTimeoutMillis=10000`) and attaches `pool.on("error", ...)` so idle Supabase pooler disconnects do not crash the process.

## Trade-Offs

- **Accepted:**
  - Auto-defaulting `*.supabase.co` / `*.pooler.supabase.com` to `rejectUnauthorized: false` avoids `SELF_SIGNED_CERT_IN_CHAIN` out of the box on Supabase Free without bundling a CA file. Deployments that require strict certificate pinning can set `DATABASE_SSL_CA` (Supabase root CA PEM) or `?sslmode=verify-full`.
  - Keeping opt-in `options.idleTimeoutMs` / positive `SIM_IDLE_TIMEOUT_MS` preserves compatibility with existing Neon Free protection tests while guaranteeing continuous 24/7 ticking by default.

## References

- `src/server/db/index.ts`
- `src/server/modules/simulator/loop.ts` & `src/server/modules/simulator/index.ts`
- `src/server/server.ts`
- `tests/db/pool.test.ts` & `tests/simulator/neon-protection.test.ts`
- Env vars: `SIM_IDLE_TIMEOUT_MS=0`, `PG_POOL_MAX`, `DATABASE_SSL`, `DATABASE_SSL_REJECT_UNAUTHORIZED`, `DATABASE_SSL_CA`
