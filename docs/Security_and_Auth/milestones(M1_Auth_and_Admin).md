# Milestones — M1 Auth, Roles & Admin Hierarchy

> **Baseline:** `origin/main` (`7af7042`) — Supabase Free (`500 MB`, `PG_POOL_MAX=10`), `TOURNAMENT_RETENTION_COUNT=1150`, `MAX_REPLAY_BALLS=500`, `SIM_IDLE_TIMEOUT_MS=0`, Render Free (`512 MB` Docker runtime, `next.config.mjs`).  
> **Branch:** `feat/auth-m1` (Local machine).  
> **Workflow Rule:** Complete milestones strictly in order. Do not start the next milestone until all exit gates pass with zero failures. Commit after each passing milestone. Run the full system test gate before `git push`.

---

## M1.1 — Schema, `UserStore` Adapters, Invite Pruning & Root Admin Seed
- **Recommended Model:** **Gemini Helium (Extra High)** — Supabase-pooler-safe transactional locking (`pg_advisory_xact_lock`), `admin_invites` schema (`ON DELETE SET NULL`), stale-invite pruning, atomic `MAX_ADMINS = 4` enforcement, and collision-safe root-admin seed.
- **Files:**

| File | Action |
| :--- | :--- |
| `src/server/db/migrations.ts` | MODIFY |
| `src/server/db/seed.ts` | MODIFY |
| `src/server/modules/auth/types.ts` | CREATE |
| `src/server/modules/auth/memory-store.ts` | CREATE |
| `src/server/modules/auth/pg-store.ts` | CREATE |
| `tests/auth/store.test.ts` | CREATE |

- **Key implementation details:**
  - Preserve existing `DROP INDEX IF EXISTS idx_balls_match_seq;` and `idx_tournament_fixtures_cycle` unchanged.
  - `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_root_admin BOOLEAN NOT NULL DEFAULT false;`
  - `admin_invites` stores only SHA-256 `token_hash`, never raw tokens, with `ON DELETE SET NULL` on `created_by` and `used_by` so deleting an invited admin never hits FK violation `23503`.
  - `acceptInviteAtomic` receives a pre-hashed `passwordHash` so `scryptSync` never executes inside a Postgres transaction (`PG_POOL_MAX=10`), and rejects any email that already exists (no existing fan can ever be promoted to admin).
  - `PgUserStore` acquires `pg_advisory_xact_lock(hashtext('krikbuzz_admin_cap'))` (transaction-pooler safe) + `FOR UPDATE` on the invite row; `MemoryUserStore` imports `KeyedMutex` read-only from `src/server/modules/simulator/mutex.ts` using key `"auth"`.
  - `pruneStaleInvites(cutoffIso)` deletes used/expired rows older than `INVITE_RETENTION_DAYS = 7` without touching active pending invites, `users`, or tournament retention tables.
  - `deleteInvitedAdmin` throws `RootAdminProtectedError` if `is_root_admin === true`, and clears memory invite references on delete.
  - `seedAdminUserFromEnv(pool)` treats `ADMIN_EMAIL` / `ADMIN_PASSWORD` as the immutable env-only source of truth for the root admin row (`is_root_admin = true` or legacy `id = 'seed-admin' AND role = 'admin'`), syncing `email` and `password_hash` on restart (skipping hash rewrite if password already matches). If `ADMIN_EMAIL` collides with an existing non-root user (`role = 'fan'` or invited admin), log a clear error and skip sync without crashing boot — never promote a fan. Mirror the exact same rules in `seedAdminUserInStore(store)` for zero-DB dev mode.
- **Gate ✅:**
  - [x] `npx vitest run tests/auth/store.test.ts` passes
  - [x] `npm run typecheck` passes
  - [x] Commit: `feat(auth): add UserStore adapters, admin_invites schema with pruning, and root admin seed (M1.1)`

---

## M1.2 — JWT Claim Update & `requireRootAdmin` Guard
- **Recommended Model:** **Gemini Helium (High)** — focused security middleware update keeping existing JWT test suite compatible.
- **Files:**

| File | Action |
| :--- | :--- |
| `src/server/modules/auth/jwt.ts` | MODIFY |
| `src/server/modules/auth/middleware.ts` | MODIFY |
| `tests/auth/jwt.test.ts` | MODIFY |

- **Key implementation details:**
  - `SignTokenInput.isRootAdmin?: boolean` defaults to `false`.
  - `verifyJwt` normalizes legacy tokens without `isRootAdmin` to `false`.
  - `createAuthGuards(userStore)` verifies live user existence and current role/root status for `/api/auth/me`, `/api/admin/*`, and `POST /api/matches/:id/simulate`, syncing fresh DB role/name onto `req.user`.
  - Keep stateless `requireAuth` and `requireAdmin` exports intact for existing tests/callers.
- **Gate ✅:**
  - [x] `npx vitest run tests/auth/jwt.test.ts` passes
  - [x] `npm run typecheck` passes
  - [x] Commit: `feat(auth): add isRootAdmin JWT claim and requireRootAdmin guard (M1.2)`

---

## M1.3 — Auth & Admin-Invite REST API (Pooler-Safe & Render-Safe)
- **Recommended Model:** **Gemini Helium (High)** — multi-file Express API wiring, validation, bounded IP rate limiting, inline invite pruning, `onActivity` isolation, and zero-conflict simulator guard mount.
- **Files:**

| File | Action |
| :--- | :--- |
| `src/server/modules/auth/service.ts` | CREATE |
| `src/server/modules/auth/index.ts` | MODIFY |
| `src/server/index.ts` | MODIFY |
| `src/server/server.ts` | MODIFY |
| `tests/auth/api.test.ts` | CREATE |

- **Key implementation details:**
  - Routes: `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/accept-invite`, `GET /api/admin/admins`, `POST /api/admin/invites`, `DELETE /api/admin/invites/:id`, `DELETE /api/admin/admins/:id`.
  - Signup ignores any client-supplied `role` / `isRootAdmin`.
  - Login returns uniform `401 Invalid email or password`.
  - `createInvite` runs `pruneStaleInvites(cutoffIso)` inline (zero background timers).
  - `acceptInvite` runs `hashPassword()` **before** `store.acceptInviteAtomic`.
  - Delete admin requires `{ confirm: true }` (`400` otherwise) and blocks root admin (`403`).
  - Bounded in-memory IP sliding-window rate limiter (`maxKeys = 10_000`, sweeps expired buckets) for `512 MB` Render Free safety.
  - `createApp` sets `trust proxy` (`1` in production) so `req.ip` works behind Render's proxy, mounts DB-backed `guards.requireAdmin` ahead of `createSimulatorRouter` on `POST /api/matches/:id/simulate` (zero edits to `src/server/modules/simulator/*`), and preserves `maxReplayBalls` + `onActivity` wiring.
  - `src/server/server.ts` uses `resolveDatabaseUrl()` (prefers `SUPABASE_DATABASE_URL`, falls back to `DATABASE_URL`), reuses `getPool()`, seeds root admin, and runs `pruneStaleInvites` once at boot.
  - `/api/auth/*`, `/api/admin/*`, and `/api/health` do **not** call `onActivity`.
- **Gate ✅:**
  - [x] `npx vitest run tests/auth/api.test.ts tests/auth/store.test.ts tests/auth/jwt.test.ts` passes
  - [x] `npm run typecheck` passes
  - [x] Commit: `feat(auth): add signup, login, me, and root-admin invite APIs (M1.3)`

---

## M1.4 — Integration Testing & Connectivity Gate
- **Recommended Model:** **Gemini Helium (High)** — cross-module integration verification ensuring auth connects cleanly to simulator revocation, predictions, `onActivity` isolation, and tournament retention.
- **Files:**

| File | Action |
| :--- | :--- |
| `tests/auth/integration.test.ts` | CREATE |

- **Key implementation details:**
  - Boots full `createApp({ store, userStore, simulatorService, onActivity, maxReplayBalls })` over HTTP.
  - Verifies fan signup → JWT → `POST /api/matches/demo/predictions` succeeds (`201`), while `POST /api/matches/demo/simulate` fails (`403`).
  - Verifies root admin login → creates invite → invited admin redeems → invited admin steps simulator (`200`) → invited admin denied `/api/admin/admins` (`403`) → root admin deletes invited admin with `confirm: true` → deleted admin immediately gets `401` on **both** `/api/auth/me` and `POST /api/matches/demo/simulate`.
  - Verifies 4-admin cap blocks the 5th admin invite acceptance (`409`).
  - Verifies `/api/auth/*`, `/api/admin/*`, and `/api/health` do **not** invoke `onActivity`.
  - Verifies `store.pruneOldestCompletedTournaments(...)` never removes `users` or `admin_invites`, and deleting an invited admin does not affect existing `predictions` or leaderboard reads.
- **Gate ✅:**
  - [x] `npx vitest run tests/auth/integration.test.ts` passes
  - [x] `npm run typecheck` passes
  - [x] Commit: `test(auth): add cross-module auth, simulator, predictions, and retention tests (M1.4)`

---

## M1.5 — Auth UI Pages & Minimal `/admin` Page
- **Recommended Model:** **Gemini Helium (Medium)** — mobile-first Next.js App Router pages, forms with `maxLength` bounds, and inline one-step delete confirmation aligned with `globals.css`.
- **Files:**

| File | Action |
| :--- | :--- |
| `src/components/AuthBar.tsx` | CREATE |
| `src/app/login/page.tsx` | CREATE |
| `src/app/signup/page.tsx` | CREATE |
| `src/app/accept-invite/page.tsx` | CREATE |
| `src/app/admin/page.tsx` | CREATE |
| `src/app/page.tsx` | MODIFY |

- **Key implementation details:**
  - All forms persist token in `localStorage` under `krikbuzz_token` so `PredictionsPanel` works automatically.
  - `AuthBar` opens zero WebSocket connections (avoids duplicating VM 2's consolidated WS hook).
  - `/admin` reads match status from `GET /api/matches` (never `?since=0`), shows manual scenario stepper to all admins, and shows `Admins (X / 4)` invite/revoke/delete controls only to the root admin.
  - Delete admin uses a single inline confirmation step (`Confirm Delete` / `Cancel`).
- **Gate ✅:**
  - [x] `npm run typecheck && npm run lint && npm run build` passes
  - [x] Commit: `feat(ui): add login, signup, accept-invite, and minimal admin pages (M1.5)`

---

## M1.6 — Final Complete System Test Gate & Docs Sync
- **Recommended Model:** **Gemini Helium (Low)** — verification run, README status update, secret scan, and push.
- **Files:**

| File | Action |
| :--- | :--- |
| `README.md` | MODIFY |

- **Gate ✅:**
  - [ ] `npm test` passes (all unit, API, WS, retention, DB pool, and E2E tests)
  - [ ] `npm run typecheck` passes
  - [ ] `npm run lint` passes
  - [ ] `npm run build` passes (confirm `next.config.mjs` intact, no `next.config.ts`)
  - [ ] Secret scan clean (no `.env` / `.env.local` values, JWT secrets, or plaintext tokens in git diff/working tree)
  - [ ] `README.md` M1 checkbox updated to `[x]`
  - [ ] Final commit (if needed) and `git push`

---

## External Tasks Guide (User Setup)

1. **Configure `.env` / `.env.local` (local) and Render env vars (`render.yaml`):**
   - `JWT_SECRET` — long random value (Render blueprint already sets `generateValue: true`).
   - `ADMIN_EMAIL` and `ADMIN_PASSWORD` — single root/demo admin account (already listed as `sync: false` in `render.yaml`).
   - `SUPABASE_DATABASE_URL` (preferred) or `DATABASE_URL` — `buildPoolConfig()` handles Supabase pooler SSL automatically (`PG_POOL_MAX=10`). In local dev without either var set, `MemoryUserStore` and `MemoryMatchStore` are used automatically.
   - Do **not** recreate `next.config.ts` (`problem_faced/007`).
2. **Invite additional admins (up to 3):**
   - Log in as the root admin at `/login`, open `/admin`, generate a one-time invite link, copy it, and share it securely with the invitee.
   - No SMTP provider or email credentials are required for M1.

---

## Summary Table

| # | Milestone | Status | Model | New Files | Modified Files |
| :--- | :--- | :---: | :--- | :---: | :---: |
| M1.1 | Schema, `UserStore` Adapters, Invite Pruning & Root Admin Seed | ✅ Done | Gemini Helium (Extra High) | 4 | 2 |
| M1.2 | JWT Claim Update & `requireRootAdmin` Guard | ✅ Done | Gemini Helium (High) | 0 | 3 |
| M1.3 | Auth & Admin-Invite REST API (Pooler-Safe & Render-Safe) | ✅ Done | Gemini Helium (High) | 2 | 3 |
| M1.4 | Integration Testing & Connectivity Gate | ✅ Done | Gemini Helium (High) | 1 | 0 |
| M1.5 | Auth UI Pages & Minimal `/admin` Page | ✅ Done | Gemini Helium (Medium) | 5 | 1 |
| M1.6 | Final Complete System Test Gate & Docs Sync | ⏳ Next | Gemini Helium (Low) | 0 | 1 |
