# Security Audit — M1 Auth, Roles & Admin Hierarchy

> **Baseline:** `origin/main` (`7af7042`) — Supabase Free (`500 MB`, `PG_POOL_MAX=10`), `TOURNAMENT_RETENTION_COUNT=1150`, `MAX_REPLAY_BALLS=500`, `SIM_IDLE_TIMEOUT_MS=0`, Render Free (`512 MB` Docker runtime, `next.config.mjs`).  
> **Scope:** `src/server/modules/auth/`, `src/server/db/{index,migrations,seed}.ts`, `src/server/index.ts`, `src/server/server.ts`, and upcoming `/login`, `/signup`, `/accept-invite`, `/admin` pages.  
> **Rating Scale:** Critical · Medium · Low · Clean

---

## 1. Executive Summary

The repository already has strong cryptographic primitives in place (zero-dep HS256 JWT with `timingSafeEqual`, salted `crypto.scryptSync`, fail-closed `JWT_SECRET`, and env-driven admin seeding), plus hardened Postgres SSL/pool config (`buildPoolConfig`) and tournament-based pruning (`TOURNAMENT_RETENTION_COUNT=1150`). This audit covers the auth gaps still open in M1 along with DB/pooler, retention, and `512 MB` Render Free runtime risks discovered after syncing to `7af7042`.

---

## 2. Findings

| ID | Area | Finding | Severity | Remediation in M1 |
| :--- | :--- | :--- | :---: | :--- |
| **SA-01** | Auth Routes | `authRouter` in `src/server/modules/auth/index.ts` is an empty stub; no `/signup`, `/login`, or `/me` routes exist, so users cannot obtain legitimate tokens via API. | Critical | Implement `createAuthRouter` with `/signup`, `/login`, `/me`, and `/accept-invite`, mounted in `src/server/index.ts`. |
| **SA-02** | Admin Hierarchy & Revocation | Existing `users` table and `JwtPayload` have no `is_root_admin` flag, and `requireAdmin` trusts the stateless JWT claim without checking whether a deleted admin still exists in the DB. | Critical | Add `is_root_admin BOOLEAN NOT NULL DEFAULT false` to `users`, `isRootAdmin: boolean` to `JwtPayload`, `requireRootAdmin` middleware, and DB existence check on `/api/auth/me`, `/api/admin/*`, and `POST /api/matches/:id/simulate` so deleted admins lose access immediately. |
| **SA-03** | Invite Token Storage | Upcoming one-time admin invite flow would expose account takeover risk if raw invite tokens were stored in Postgres or allowed multiple uses / no expiry. | Critical | Generate 256-bit `randomBytes(32).toString("base64url")` tokens, persist only SHA-256 `token_hash` in `admin_invites`, enforce expiry (default 24h) and single-use inside a transaction/mutex. |
| **SA-04** | Race Condition on Admin Cap | Checking `countAdmins() < 4` outside a transaction allows concurrent invite acceptances to exceed the 4-admin cap. | Medium | Enforce `MAX_ADMINS = 4` atomically via transaction-scoped `pg_advisory_xact_lock(hashtext('krikbuzz_admin_cap'))` + invite row `FOR UPDATE` (safe with Supabase transaction pooler) and `KeyedMutex` in `MemoryUserStore`. |
| **SA-05** | Role Spoofing on Signup | Public signup endpoints are vulnerable to mass-assignment if `req.body.role` or `req.body.isRootAdmin` is forwarded to the store. | Medium | Hardcode `role: "fan"` and `isRootAdmin: false` in `AuthService.signup`; ignore client-supplied role fields. |
| **SA-06** | Email Enumeration | Distinct error messages like `"Email not found"` vs `"Wrong password"` on `/api/auth/login` reveal registered accounts. | Medium | Return a uniform `401 { error: "Invalid email or password" }` for both unknown email and bad password. |
| **SA-07** | Login / Signup Brute Force | No rate limiting exists on `/api/auth/login`, `/api/auth/signup`, or `/api/auth/accept-invite`. | Medium | Add lightweight in-memory per-IP sliding-window throttling (configurable) on auth mutation routes returning `429`. |
| **SA-08** | Token Storage in `localStorage` | Storing Bearer JWT in `localStorage` (`krikbuzz_token`) is readable by any XSS payload, though it matches the existing `PredictionsPanel` contract. | Medium | Keep `localStorage.krikbuzz_token` per aligned contract; strictly avoid `dangerouslySetInnerHTML`, keep CSP/headers clean, validate all rendered inputs as plain React text, and keep JWT TTL bounded (24h). |
| **SA-09** | Missing Delete Confirmation Guard | Destructive admin deletion without an explicit confirmation flag risks accidental removal via mistaken API call or UI click. | Low | Require `{ confirm: true }` on `DELETE /api/admin/admins/:id` (`400` otherwise) and render a one-step inline confirmation in `/admin`. |
| **SA-10** | Password Input Limits | Unbounded email/name/password payloads increase `scryptSync` CPU load or DB row bloat. | Low | Enforce explicit server-side validation and UI `maxLength` bounds (name 2–80, email ≤ 254, password 8–128 chars). |
| **SA-11** | Password Hashing | `src/server/modules/auth/jwt.ts` uses per-user random 16-byte salt with `crypto.scryptSync` (64-byte key) and `timingSafeEqual`. | Clean | Reuse existing `hashPassword` / `verifyPassword` unchanged. |
| **SA-12** | JWT Verification & Secret | `verifyJwt` strictly enforces `alg: "HS256"`, validates signature with `timingSafeEqual`, checks `exp`, and fails closed when `JWT_SECRET` is unset (no hardcoded secret). | Clean | Keep fail-closed behavior; add `isRootAdmin` claim defaulting to `false` when absent. |
| **SA-13** | Seeded Admin Credentials | `seedAdminUserFromEnv` reads `ADMIN_EMAIL` / `ADMIN_PASSWORD` from env and skips when unset; no hardcoded passwords exist in source. | Clean | Root admin `email` and `password_hash` are immutable via the app and synced solely from server env on boot. Never promote an existing `role = 'fan'` or non-root user: if `ADMIN_EMAIL` collides with one, log a clear error and skip sync without crashing boot. Mirror env-only rules in `MemoryUserStore` dev mode. |
| **SA-14** | Public Assets & `.env.example` | `.env.example` contains only placeholder values; no real keys or secrets are tracked. | Clean | Keep final secret scan in M1.6 gate before push. |
| **SA-15** | `admin_invites` FK Delete Lockout | Adding `REFERENCES users(id)` on `admin_invites.used_by` or `created_by` without `ON DELETE SET NULL` causes Postgres error `23503` when deleting an invited admin. | Medium | Declare both FKs as `REFERENCES users(id) ON DELETE SET NULL` in `migrations.ts` and mirror reference clearing in `MemoryUserStore.deleteInvitedAdmin`. |
| **SA-16** | Rate-Limiter OOM & Proxy IP Spoofing | On Render Free (`512 MB` RAM), an unbounded in-memory IP map can OOM under spoofed requests; without `trust proxy`, all users behind Render's proxy share one IP bucket. | Medium | Sweep expired IP buckets, cap `maxKeys = 10_000` (evicting expired/oldest first), and configure `app.set("trust proxy", 1)` in production inside `createApp`. |
| **SA-17** | Pool Starvation via `scryptSync` in Tx | Running CPU-bound `scryptSync` inside a Postgres `BEGIN ... COMMIT` transaction ties up `PG_POOL_MAX=10` connections and prolongs locks on Supabase Free. | Medium | Always compute `hashPassword(password)` **before** entering `PgUserStore.acceptInviteAtomic` / `MemoryUserStore` mutex. |
| **SA-18** | Stale Invite Retention & Idle Isolation | Unpruned expired/used `admin_invites` accumulate unnecessarily on Supabase Free (`500 MB`), while calling `onActivity` from auth routes would prevent Neon Free scale-to-zero if `SIM_IDLE_TIMEOUT_MS > 0`. | Low | Call `pruneStaleInvites(7 days)` inline on boot and `POST /api/admin/invites` (zero background timers). Never call `onActivity` from `/api/auth/*`, `/api/admin/*`, or `/api/health`. |
| **SA-19** | `POST /api/matches/:id/simulate` Revocation Gap | `createSimulatorRouter` currently uses stateless `requireAdmin`; without overriding it via `createApp`, a deleted invited admin could keep stepping the simulator until JWT expiry. | Critical | Mount `createAuthGuards(userStore).requireAdmin` directly ahead of `createSimulatorRouter` on `POST /api/matches/:id/simulate` inside `src/server/index.ts` (zero edits to `src/server/modules/simulator/*`). |

---

## 3. Core Security Patterns Explained

- **Email enumeration prevention:** `POST /api/auth/login` always returns `401 Invalid email or password` regardless of whether the email exists.
- **Hashed one-time invites:** Invite tokens are shown once to the root admin at creation time. Postgres stores only `sha256(token)`. Even a read-only DB dump cannot forge or redeem pending invites.
- **Server-enforced admin cap & hierarchy:** Both `requireRootAdmin` and `acceptInvite` enforce rules server-side using transaction-scoped advisory locking (`pg_advisory_xact_lock`, compatible with Supabase transaction pooler). Client UI hiding buttons is strictly UX, never the security boundary.
- **Immediate revocation on delete:** Checking the live user row on `/api/auth/me`, `/api/admin/*`, and `POST /api/matches/:id/simulate` guarantees that a deleted invited admin loses access immediately rather than waiting up to 24h for JWT expiry.
- **Retention & DB isolation:** `users` and `admin_invites` are never affected by `pruneOldestCompletedTournaments`, `predictions.user_id` carries no FK so admin removal never breaks leaderboard history, and `admin_invites` prunes stale rows inline with zero idle polling.
