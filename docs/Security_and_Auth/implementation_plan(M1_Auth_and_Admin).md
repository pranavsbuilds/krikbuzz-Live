# Implementation Plan — M1 Auth, Roles & Admin Hierarchy

> **Baseline:** Synced to `origin/main` (`7af7042`) — Supabase Free (`500 MB`, `PG_POOL_MAX=10`, `buildPoolConfig`), `TOURNAMENT_RETENTION_COUNT=1150`, `MAX_REPLAY_BALLS=500`, `SIM_IDLE_TIMEOUT_MS=0`, and Render Free (`512 MB` Docker runtime with `next.config.mjs`).

## 1. Background

In Krikbuzz Live, the cryptographic primitives (`hashPassword`, `verifyPassword`, `signJwt`, `verifyJwt`), stateless `requireAuth`/`requireAdmin` middleware, `users` DDL, and `seedAdminUserFromEnv` are already built. However, `authRouter` is currently an empty stub, there is no `UserStore` abstraction (memory vs Postgres), no login/signup/me API or UI pages, no root-admin invite hierarchy, and no `/admin` control surface. As a result, fans cannot sign in to use `PredictionsPanel` (which reads `localStorage.krikbuzz_token`), and admins cannot authenticate to access `POST /api/matches/:id/simulate` or manage other admins.

---

## 2. Core Model

```text
  [.env / .env.local / Render env: ADMIN_EMAIL / ADMIN_PASSWORD]
                 |
                 v  (on server boot; env is single source of truth;
                     root email/password immutable via app;
                     never promotes an existing fan — logs error & skips on collision)
        +------------------+
        |   Root Admin     |  role='admin', is_root_admin=true (1 slot)
        +------------------+
           |             |
   POST /api/admin/      DELETE /api/admin/admins/:id
      invites            { confirm: true } (blocks root self-delete)
           |             (also clears/nulls admin_invites.used_by/created_by)
           v  (random 32B token shown ONCE; SHA-256 token_hash stored)
  +-------------------+
  |   admin_invites   |  expires_at (24h), used_at (single-use)
  +-------------------+  stale rows pruned inline on invite creation & boot
           |
   POST /api/auth/accept-invite  (hashPassword BEFORE BEGIN;
           |                      short tx w/ pg_advisory_xact_lock + FOR UPDATE:
           |                      unexpired, unused, email match, totalAdmins < 4)
           v
  +-------------------+
  |  Invited Admin    |  role='admin', is_root_admin=false (max 3 slots)
  +-------------------+  -> can call POST /api/matches/:id/simulate (live DB check)
                         -> 403 on /api/admin/*

  [Public Fan]
     POST /api/auth/signup  -> always role='fan', is_root_admin=false
     POST /api/auth/login   -> uniform 401 on bad email/password -> JWT
     localStorage['krikbuzz_token'] -> Authorization: Bearer <jwt>
```

---

## 3. Alignment With Current DB, Retention & Runtime Rules

| Concern | Current Repo Rule (`7af7042`) | How M1 Auth Aligns |
| :--- | :--- | :--- |
| **DB URL & env loading** | `src/server/env.ts` loads `.env` then `.env.local` (`override: true`). `resolveDatabaseUrl()` prefers `SUPABASE_DATABASE_URL`, then `DATABASE_URL`. | `initUserStore()` in `src/server/server.ts` uses `resolveDatabaseUrl()` and reuses the single shared `getPool()` (never opens a second pool or reads raw `process.env.DATABASE_URL`). |
| **Supabase SSL & pool cap** | `buildPoolConfig()` strips `sslmode`, enables Supabase SSL, sets `PG_POOL_MAX=10`, `idleTimeoutMillis=30000`, `connectionTimeoutMillis=10000`, and handles pool errors. | `PgUserStore` runs CPU-bound `hashPassword()` (`scryptSync`) **before** `BEGIN`, keeping pooled connections held for minimal milliseconds. `acceptInviteAtomic` uses transaction-scoped `pg_advisory_xact_lock(hashtext('krikbuzz_admin_cap'))` (safe with Supabase transaction pooler / PgBouncer) + row lock on `admin_invites` — no table-wide locks. |
| **Tournament & ball pruning** | `pruneOldestCompletedTournaments` deletes overflow completed `tournaments`, cascaded `tournament_fixtures`, and their `balls` + `predictions` by `cycle` (`TOURNAMENT_RETENTION_COUNT=1150`). `matches.last_seq` never resets. | `users` and `admin_invites` are **outside** tournament/cycle pruning and are never deleted by match rollover. `predictions.user_id` has no FK to `users(id)` (it stores a denormalized `user_name`), so deleting an invited admin never violates FKs or corrupts historical leaderboard pruning. |
| **Invite table hygiene** | Supabase Free `500 MB` storage budget; zero wasteful idle polling or extra background timers. | `admin_invites` adds `ON DELETE SET NULL` on `created_by` and `used_by` (preventing `23503` when deleting an invited admin). `pruneStaleInvites(retentionDays = 7)` deletes rows where `(used_at IS NOT NULL AND used_at < cutoff) OR expires_at < cutoff`. Invoked inline on server boot and inside `POST /api/admin/invites` — zero `setInterval` timers. |
| **Idle-gate (`onActivity`) isolation** | `GET /api/health` intentionally skips `onActivity` so uptime pings do not wake Neon Free when `SIM_IDLE_TIMEOUT_MS > 0`. | `/api/auth/*` and `/api/admin/*` also do **not** call `onActivity`. Only match/ball/tournament reads, WS connections, and `POST /api/matches/:id/simulate` wake the simulator loop. |
| **Bounded replay compliance** | Unscoped `?since=<seq>` is capped at `MAX_REPLAY_BALLS=500`; UI must not call `?since=0`. | `src/app/admin/page.tsx` loads match status from `GET /api/matches` only (never `?since=0`). `AuthBar` opens zero WebSocket connections. |
| **Render Free `512 MB` & Docker** | `Dockerfile` runs `npm prune --omit=dev`; `next.config.mjs` avoids runtime TypeScript (`problem_faced/007`); `render.yaml` already defines `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `JWT_SECRET`. | Auth uses only Node built-ins (`node:crypto`) and existing runtime deps. `src/server/index.ts` configures `app.set("trust proxy", 1)` (configurable) so `req.ip` works behind Render's proxy. The in-memory IP rate limiter sweeps expired entries and caps tracked IP keys (`maxKeys = 10_000`) to prevent OOM under IP spoofing. |
| **Zero-conflict VM split** | VM 2 owns `src/server/modules/simulator/*` and `src/components/{LiveNowBanner,MatchFeedPanel,PredictionsPanel,TournamentQueueBar}.tsx`. | `MemoryUserStore` imports `KeyedMutex` read-only from `src/server/modules/simulator/mutex.ts`. Live revocation for `POST /api/matches/:id/simulate` is enforced by mounting `guards.requireAdmin` in `src/server/index.ts` directly ahead of `createSimulatorRouter` — zero edits required to `src/server/modules/simulator/*`. |

---

## 4. What Is Being Removed / Fixed

| Category | Item | Location | Action |
| :--- | :--- | :--- | :--- |
| **Removal** | Empty stub behavior of `authRouter` (no real auth routes) | `src/server/modules/auth/index.ts` | Replaced by `createAuthRouter(deps)` and `createAdminRouter(deps)` while preserving `authRouter` export for backwards compatibility |
| **Fix** | Missing `is_root_admin` flag in DB schema & JWT | `src/server/db/migrations.ts`, `src/server/modules/auth/jwt.ts` | Add `is_root_admin BOOLEAN NOT NULL DEFAULT false` and `isRootAdmin: boolean` claim |
| **Fix** | Stateless `requireAdmin` allows deleted admins to keep calling routes until JWT expiry | `src/server/modules/auth/middleware.ts`, `src/server/index.ts` | Add `createAuthGuards(userStore)` verifying live row existence and role/root flags on `/api/auth/me`, `/api/admin/*`, and `POST /api/matches/:id/simulate` (mounted in `createApp`) |
| **Fix** | `seedAdminUserFromEnv` uses `ON CONFLICT (email) DO NOTHING`, ignores `is_root_admin`, and does not guard against fan promotion or env-managed root updates | `src/server/db/seed.ts` | Sync the existing root admin row (`is_root_admin = true`, or legacy `id = 'seed-admin'` when `role = 'admin'`) to `ADMIN_EMAIL` / `ADMIN_PASSWORD` (root email/password are immutable via app). Never promote an existing fan or non-root user: if `ADMIN_EMAIL` collides with one, log a clear error and skip sync without crashing boot |
| **New Feature** | `UserStore` adapters (`MemoryUserStore` + `PgUserStore`) with stale-invite pruning | `src/server/modules/auth/{types,memory-store,pg-store}.ts` | Full CRUD + transactional invite redemption + atomic `MAX_ADMINS = 4` cap + `pruneStaleInvites()` |
| **New Feature** | Auth & Admin-Invite REST API with bounded IP throttling | `src/server/modules/auth/{service,index}.ts`, `src/server/index.ts`, `src/server/server.ts` | `/signup`, `/login`, `/me`, `/accept-invite`, `/api/admin/admins`, `/api/admin/invites` |
| **New Feature** | Auth UI pages & minimal `/admin` page | `src/components/AuthBar.tsx`, `src/app/{login,signup,accept-invite,admin}/page.tsx`, `src/app/page.tsx` | Mobile-first forms storing `krikbuzz_token`, root-admin invite copy + inline 1-step delete confirm, zero WS connections, zero `?since=0` |

---

## 5. Proposed Changes

### `src/server/db/migrations.ts`
- Append idempotent statements (preserving existing `DROP INDEX IF EXISTS idx_balls_match_seq;` and `idx_tournament_fixtures_cycle`):
  - `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_root_admin BOOLEAN NOT NULL DEFAULT false;`
  - `CREATE TABLE IF NOT EXISTS admin_invites (...)` with `id TEXT PRIMARY KEY`, `token_hash TEXT UNIQUE NOT NULL`, `email TEXT`, `created_by TEXT REFERENCES users(id) ON DELETE SET NULL`, `expires_at TIMESTAMPTZ NOT NULL`, `used_at TIMESTAMPTZ`, `used_by TEXT REFERENCES users(id) ON DELETE SET NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
  - Partial index `idx_admin_invites_expires ON admin_invites (expires_at) WHERE used_at IS NULL`.
  - Keep `users` and `admin_invites` untouched by `pruneOldestCompletedTournaments` and `pruneBallsBefore`.

### `src/server/modules/auth/types.ts`
- Export `MAX_ADMINS = 4`, `INVITE_RETENTION_DAYS = 7`, `UserRecord`, `PublicUser`, `AdminInviteRecord`, `PublicAdminInvite`, typed errors (`EmailAlreadyExistsError`, `InvalidCredentialsError`, `InviteInvalidError`, `AdminLimitReachedError`, `RootAdminProtectedError`), and `UserStore` interface (including `pruneStaleInvites(cutoffIso: string): Promise<number>`).

### `src/server/modules/auth/memory-store.ts` & `src/server/modules/auth/pg-store.ts`
- Implement `UserStore` mirroring the `MatchStore` adapter pattern.
- `acceptInviteAtomic`: expects pre-hashed `passwordHash` so CPU-bound `scryptSync` never runs inside the transaction/mutex.
  - `PgUserStore`: `BEGIN` → `SELECT pg_advisory_xact_lock(hashtext('krikbuzz_admin_cap'))` → `SELECT * FROM admin_invites WHERE token_hash = $1 FOR UPDATE` → verify `used_at IS NULL`, `expires_at > now()`, optional email match (case-insensitive) → `SELECT COUNT(*)::int FROM users WHERE role = 'admin'` `< MAX_ADMINS` → `INSERT INTO users` (`role = 'admin'`, `is_root_admin = false`) → `UPDATE admin_invites SET used_at = now(), used_by = $2` → `COMMIT`.
  - `MemoryUserStore`: serializes mutations via `KeyedMutex` (read-only import from `src/server/modules/simulator/mutex.ts` using key `"auth"`).
- `deleteInvitedAdmin(id)`: rejects deleting any user where `is_root_admin = true` (`RootAdminProtectedError`). In Postgres, `admin_invites.created_by` and `admin_invites.used_by` use `ON DELETE SET NULL`; in memory, clear matching references on delete so both stores match identically.
- `pruneStaleInvites(cutoffIso)`: deletes invites where `(used_at IS NOT NULL AND used_at < cutoff) OR (used_at IS NULL AND expires_at < cutoff)`. Active pending unexpired invites are never deleted.

### `src/server/db/seed.ts`
- Update `seedAdminUserFromEnv(pool)`:
  - Normalize `ADMIN_EMAIL` lowercase; skip if either `ADMIN_EMAIL` or `ADMIN_PASSWORD` is empty.
  - Root admin `email` and `password_hash` are **immutable via the app** and managed solely by server env (`ADMIN_EMAIL` / `ADMIN_PASSWORD`).
  - **No fan promotion rule:** look up any row matching `ADMIN_EMAIL`. If a row exists with `is_root_admin = false` (a `fan` or invited admin), **log a clear error and skip root-admin sync without crashing boot** — never promote it.
  - Otherwise locate the existing root admin row (`WHERE is_root_admin = true`, or legacy `id = 'seed-admin' AND role = 'admin'`):
    - If found, update `email = $email`, `role = 'admin'`, `is_root_admin = true`, and update `password_hash` when `verifyPassword(ADMIN_PASSWORD, existing.password_hash)` is `false` (so env rotations take effect on restart without redundant `scryptSync` writes).
    - If not found, insert a new root admin row using `id = 'seed-admin'` (falling back to `randomUUID()` only if `'seed-admin'` is unexpectedly occupied by a non-root row).
- Add `seedAdminUserInStore(store)` applying the exact same env-only sync and no-fan-promotion rules for local zero-secret dev (when `resolveDatabaseUrl()` returns `undefined`).

### `src/server/modules/auth/jwt.ts` & `src/server/modules/auth/middleware.ts`
- Add `isRootAdmin?: boolean` to `SignTokenInput` and `isRootAdmin: boolean` to `JwtPayload`. Default to `false` when omitted in `signJwt` or missing in verified legacy tokens so existing tests stay green.
- Add `createAuthGuards(userStore)` returning `requireAuth`, `requireAdmin`, and `requireRootAdmin` (verifies JWT signature/expiry, then checks live `userStore.findById(sub)` to confirm the user still exists and matches required role/root flag, syncing `req.user` with fresh DB role & name).
- Keep existing stateless `requireAuth` and `requireAdmin` exports intact for backwards compatibility (e.g., unit tests in `tests/predictions/*`, `tests/simulator/*`, and `tests/auth/jwt.test.ts`).

### `src/server/modules/auth/service.ts`
- Input validation with explicit length bounds (`name` 2–80, `email` ≤ 254, `password` 8–128).
- `signup`: normalizes email lowercase, always assigns `role: "fan"`, `isRootAdmin: false`, hashes password, returns `{ token, user }`.
- `login`: uniform `InvalidCredentialsError` (`401 Invalid email or password`) for unknown email or wrong password.
- `getMe`: returns fresh `PublicUser` or throws `401` if deleted.
- `createInvite`: calls `store.pruneStaleInvites(cutoffIso)` first (inline retention hygiene, non-fatal if already empty), checks `activeAdmins + activePendingInvites < MAX_ADMINS` (`409` if full), generates `randomBytes(32).toString("base64url")`, stores SHA-256 `token_hash`, returns `{ invite, inviteToken, inviteUrl }`.
- `acceptInvite`: validates input, hashes password **before** entering `store.acceptInviteAtomic`, returns `{ token, user }`.
- `deleteAdmin`: requires `confirm === true` (`400` otherwise), blocks deleting root admin (`403`), deletes invited admin.
- **Bounded IP sliding-window rate limiter:** prunes expired timestamps/buckets on write and caps tracked keys (`maxKeys = 10_000`, evicting oldest/expired first) to protect the `512 MB` Render Free container.

### `src/server/modules/auth/index.ts`, `src/server/index.ts`, `src/server/server.ts`
- Export `createAuthRouter({ userStore, rateLimiter? })` and `createAdminRouter({ userStore })`:
  - `POST /api/auth/signup`
  - `POST /api/auth/login`
  - `GET /api/auth/me`
  - `POST /api/auth/accept-invite`
  - `GET /api/admin/admins`
  - `POST /api/admin/invites`
  - `DELETE /api/admin/invites/:id`
  - `DELETE /api/admin/admins/:id`
- In `src/server/index.ts`:
  - Extend `AppDependencies` with optional `userStore?: UserStore` and `trustProxy?: number | boolean` (default `1` when `NODE_ENV === "production"`).
  - Keep existing `store`, `simulatorService`, `onActivity`, and `maxReplayBalls` wiring intact.
  - Mount `/api/auth` and `/api/admin` using `userStore` (falling back to stub `authRouter` when omitted).
  - When `deps?.userStore && deps?.simulatorService`, mount `guards.requireAdmin` on `POST /api/matches/:id/simulate` ahead of `createSimulatorRouter` so deleted invited admins are rejected immediately without editing `src/server/modules/simulator/*`.
  - Keep `GET /api/health`, `/api/auth/*`, and `/api/admin/*` free of `onActivity` calls.
- In `src/server/server.ts`:
  - Follow `resolveDatabaseUrl()` (same as `initStore()`): reuse `getPool()` for `PgUserStore`, run `seedAdminUserFromEnv(pool)`, and invoke `pruneStaleInvites` once at boot; in dev without DB URL, instantiate `MemoryUserStore` + `seedAdminUserInStore`.
  - Keep `DemoSimulatorLoop` (`parseIdleTimeoutMs`), `MatchWsHub` (`maxReplayBalls`), and `SimulatorService` (`tournamentRetentionCount`, `ballRetentionCount`) unchanged.
  - Pass `userStore` into `createApp({ store, userStore, simulatorService, onActivity, maxReplayBalls })`.

### UI Components & Pages (Mobile-First, matching `src/app/globals.css`)
- `src/components/AuthBar.tsx` — compact top-bar auth control showing user name + role badge, link to `/admin` for admins, Sign In / Sign Out buttons; clears invalid token on `401`. Opens **zero** WebSocket connections.
- `src/app/login/page.tsx` — email/password form (`maxLength`), stores `krikbuzz_token`, redirects cleanly.
- `src/app/signup/page.tsx` — name/email/password fan signup form (`maxLength`), stores `krikbuzz_token`, redirects to `/`.
- `src/app/accept-invite/page.tsx` — reads `?token=` query param, collects name/password (+ optional email), calls `POST /api/auth/accept-invite`, stores `krikbuzz_token`, redirects to `/admin`.
- `src/app/admin/page.tsx` — minimal admin control page:
  - **Admin Controls (all admins):** fetches live match status from `GET /api/matches` (never `?since=0`) + manual ball stepper (`SIMULATE_SCENARIOS`) calling `POST /api/matches/:id/simulate`.
  - **Admin Management (root admin only):** `Admins (X / 4)` list, **Create Invite** form returning copyable one-time invite URL, pending invites list with revoke button, and **Delete Admin** with one-step inline confirmation (`Confirm Delete` / `Cancel` sending `{ confirm: true }`).
- `src/app/page.tsx` — minimal mount of `<AuthBar />` inside `.top-bar`.

---

## 6. New Database Structures & Retention

- Column added to `users`: `is_root_admin BOOLEAN NOT NULL DEFAULT false`
- New table: `admin_invites (id, token_hash UNIQUE, email, created_by REFERENCES users(id) ON DELETE SET NULL, expires_at, used_at, used_by REFERENCES users(id) ON DELETE SET NULL, created_at)`
- Partial index: `idx_admin_invites_expires ON admin_invites (expires_at) WHERE used_at IS NULL`
- Retention policy:
  - `pruneStaleInvites(cutoffIso)` runs inline on boot and `POST /api/admin/invites` (removes used/expired rows older than 7 days).
  - `users` and `admin_invites` are never pruned by `pruneOldestCompletedTournaments` or `pruneBallsBefore`.
  - Existing `DROP INDEX IF EXISTS idx_balls_match_seq;` and `idx_tournament_fixtures_cycle` remain untouched.

---

## 7. File Change Summary

| File | Action | What Changes |
| :--- | :--- | :--- |
| `src/server/db/migrations.ts` | MODIFY | Add `is_root_admin` column and `admin_invites` table (`ON DELETE SET NULL` FKs) + partial index |
| `src/server/db/seed.ts` | MODIFY | Sync root admin `email`/`password_hash` from env only (immutable via app); never promote existing fan (log error & skip on collision); add `seedAdminUserInStore` |
| `src/server/modules/auth/types.ts` | CREATE | `UserStore` interface (incl. `pruneStaleInvites`), types, `MAX_ADMINS = 4`, domain errors |
| `src/server/modules/auth/memory-store.ts` | CREATE | Mutex-serialized in-memory `UserStore` + stale-invite pruning + ref clearing on delete |
| `src/server/modules/auth/pg-store.ts` | CREATE | Pooler-safe transactional PostgreSQL `UserStore` (`pg_advisory_xact_lock`, pre-hashed password) |
| `src/server/modules/auth/jwt.ts` | MODIFY | Add `isRootAdmin` claim (default `false` for backward compat) |
| `src/server/modules/auth/middleware.ts` | MODIFY | Add `requireRootAdmin` and `createAuthGuards(userStore)` |
| `src/server/modules/auth/service.ts` | CREATE | Auth, invite, validation, inline stale-invite pruning, and bounded IP rate limiter |
| `src/server/modules/auth/index.ts` | MODIFY | Export `createAuthRouter`, `createAdminRouter`, types, stores |
| `src/server/index.ts` | MODIFY | Accept `userStore` + `trustProxy`; mount `/api/auth`, `/api/admin`, and DB-backed `requireAdmin` on `POST /api/matches/:id/simulate` |
| `src/server/server.ts` | MODIFY | Reuse `resolveDatabaseUrl()` + `getPool()`, seed root admin, prune stale invites at boot, pass `userStore` to `createApp` |
| `src/components/AuthBar.tsx` | CREATE | Header auth status, Admin link, Sign In / Sign Out (no WS) |
| `src/app/login/page.tsx` | CREATE | Login form storing `krikbuzz_token` |
| `src/app/signup/page.tsx` | CREATE | Fan signup form storing `krikbuzz_token` |
| `src/app/accept-invite/page.tsx` | CREATE | One-time invite acceptance page |
| `src/app/admin/page.tsx` | CREATE | Scenario stepper (`GET /api/matches`, no `?since=0`) + root-admin invite/delete management |
| `src/app/page.tsx` | MODIFY | Render `AuthBar` in header |
| `tests/auth/store.test.ts` | CREATE | `MemoryUserStore`, `pruneStaleInvites`, delete ref cleanup, & SQL DDL assertions (incl. `ON DELETE SET NULL`, `pg_advisory_xact_lock`, `is_root_admin`) |
| `tests/auth/jwt.test.ts` | MODIFY | Add `isRootAdmin` & `requireRootAdmin` assertions |
| `tests/auth/api.test.ts` | CREATE | Full HTTP auth, invite, cap, revocation, bounded rate-limit, & `onActivity` isolation tests |
| `tests/auth/integration.test.ts` | CREATE | End-to-end auth + simulator revocation + predictions + tournament retention compatibility tests |
| `README.md` | MODIFY | Mark M1 checklist item complete |

---

## 8. Verification Checklist

1. `POST /api/auth/signup` with `{ role: "admin" }` creates `role: "fan"`, `isRootAdmin: false`.
2. Duplicate signup email returns `409`.
3. `POST /api/auth/login` returns identical `401` message for unknown email and wrong password.
4. Root admin seeded from `ADMIN_EMAIL` / `ADMIN_PASSWORD` logs in with `role: "admin"`, `isRootAdmin: true` (both Postgres via `resolveDatabaseUrl()` and `MemoryUserStore` dev mode). Rotating `ADMIN_EMAIL` or `ADMIN_PASSWORD` updates the root admin row on restart; no app endpoint can modify root admin email or password.
5. `seedAdminUserFromEnv` / `seedAdminUserInStore` never promotes an existing `role = 'fan'` (or non-root) user if its email matches `ADMIN_EMAIL` — it logs a clear error and skips sync without crashing boot. `acceptInvite` rejects any email already belonging to an existing fan or admin with `409`.
6. Root admin calls `POST /api/admin/invites` → receives copyable one-time link; DB row stores only `token_hash`; stale used/expired rows older than 7 days are pruned inline while active pending invites stay intact.
7. Redeeming invite creates an admin (`isRootAdmin: false`); `hashPassword()` runs outside the transaction; reusing same token fails; expired token fails.
8. Concurrent invite acceptance cannot exceed `MAX_ADMINS = 4` (`409`).
9. Invited admin can call `POST /api/matches/demo/simulate` (`200`) but receives `403` on `/api/admin/*`.
10. `DELETE /api/admin/admins/:id` without `{ confirm: true }` returns `400`; deleting root admin returns `403`.
11. Deleting an invited admin succeeds (`200`) even when referenced by `admin_invites.used_by` / `created_by` (`ON DELETE SET NULL`), immediately invalidates their `/api/auth/me` (`401`) AND `POST /api/matches/:id/simulate` (`401`), and leaves historical `predictions` untouched.
12. `POST /api/auth/login` / `/signup` token works seamlessly with `GET /api/matches/demo/predictions` and `POST /api/matches/demo/predictions`.
13. `/api/auth/*`, `/api/admin/*`, and `/api/health` never invoke `onActivity`.
14. Bounded IP rate limiter returns `429` after threshold and enforces `maxKeys` cap.
15. `pruneOldestCompletedTournaments` never deletes `users` or `admin_invites`.
16. `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build` all pass with zero failures (no `next.config.ts` recreated; Render Docker runtime stays devDependency-free).
