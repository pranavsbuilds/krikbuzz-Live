# Security Audit — Wicket Push Notifications

Ratings: 🔴 Critical · 🟡 Medium · 🟢 Low · ✅ Clean

---

## Summary Table

| Area | Rating | Control / Mitigation in Plan |
| :--- | :---: | :--- |
| Guest restriction (cannot request/subscribe) | ✅ Clean | UI gates guests behind `WicketAlertSheet` (`guest-gate`) without calling `Notification.requestPermission()` or `/api/push/*`; server enforces `createAuthGuards(userStore).requireAuth` on all subscribe/preferences/status/delete routes. |
| VAPID private key exposure | ✅ Clean | `VAPID_PRIVATE_KEY` and `PUSH_MUTE_SECRET` remain server-only (never `NEXT_PUBLIC_`). `GET /api/push/config` returns only `{ enabled, publicKey }`. |
| Push endpoint SSRF risk | 🟡 Medium | User-supplied `endpoint` URLs are outbound HTTP targets from the backend. Mitigated by strict `validatePushEndpoint()` requiring `https:`, port `443`, no embedded credentials, private/loopback IP rejection, and explicit Web Push host allowlist (`fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.notify.windows.com`, `*.push.apple.com`, `android.googleapis.com`). |
| Service Worker JWT storage | ✅ Clean | Zero user JWTs are stored in `public/sw.js` or IndexedDB. The `Mute Match` action uses a stateless HMAC-SHA256 `muteToken` scoped strictly to `(subscriptionId, fixtureId)` with 24h expiry. |
| HMAC mute token forgery / timing attacks | 🟡 Medium | Mitigated by domain-separated secret (`PUSH_MUTE_SECRET` or HMAC-derived from `VAPID_PRIVATE_KEY` + `"krikbuzz:push-mute:v1"`), `crypto.timingSafeEqual` verification, strict payload schema, and uniform `401` on invalid/expired tokens. |
| Shared-device account bleed (Sign Out) | 🟡 Medium | If User A signs out on a shared browser and User B signs in, User A must not keep receiving pushes. Mitigated by (a) best-effort `DELETE /api/push/subscribe` + `pushSubscription.unsubscribe()` on Sign Out, (b) `ON DELETE CASCADE` on `user_id`, and (c) atomic ownership re-bind when an authenticated user explicitly re-subscribes the same endpoint. |
| Supabase Postgres RLS / Data API exposure | 🟡 Medium | `push_subscriptions` contains sensitive `endpoint`, `p256dh`, and `auth` columns. Mitigated by `ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;` with zero anon/authenticated PostgREST policies (default deny). |
| Abuse / storage exhaustion | 🟢 Low | Per-user cap `MAX_SUBSCRIPTIONS_PER_USER = 5` (evicts oldest `updated_at`), strict fixture ID array cap (`max 64`, `<= 80` chars, regex `/^[a-zA-Z0-9_-]+$/`), and automatic deletion on push service `404`/`410`. |
| Endpoint rate limiting | 🟢 Low | Apply bounded in-memory rate limiters matching `auth`: `subscribe`/`delete` `10/min`, `preferences` `30/min`, `mute` `20/min`. |
| Sensitive push payload leakage | 🟢 Low | Wicket notifications contain only public match telemetry (team short names, score, overs, batter/bowler surname, public commentary) plus opaque `muteToken` — zero email, name, JWT, or account data. |
| Raw `p256dh`/`auth` return leakage | ✅ Clean | `GET /api/push/status` returns only `{ subscribed, count, watchedFixtureId, queuedFixtureIds }`; encryption keys are write-only from client → server. |
| Neon free-tier wake loops | ✅ Clean | All `/api/push/*` routes intentionally omit `onActivity`, matching `/api/health` and `/api/auth`. |
| Service Worker cache poisoning / stale JS | ✅ Clean | `public/sw.js` registers zero `fetch` interception or CacheStorage writes — strictly push display & click handling. |

---

## Detailed Notes on Medium Findings

### 1. Push Endpoint SSRF (`validatePushEndpoint`)
Because `web-push` performs an outbound server-side POST to the `endpoint` provided by the client, accepting arbitrary URLs would allow Server-Side Request Forgery against internal/metadata endpoints (e.g., `http://169.254.169.254`).
- **Required check:** Parse with `new URL(endpoint)`, assert `protocol === "https:"`, `username === ""`, `password === ""`, `port === "" || port === "443"`, reject literal IP addresses, and match hostname against the explicit Web Push provider suffix allowlist. Unit tests in `tests/push/validation.test.ts` must explicitly assert rejection of `http://`, `localhost`, `127.0.0.1`, `169.254.169.254`, `10.0.0.1`, and `evil.example.com`.

### 2. Stateless HMAC `muteToken` Security
Embedding a per-subscription mute token inside the push payload lets the Service Worker execute `Mute Match` directly from the lock screen without storing the user's Bearer JWT in a background worker context.
- **Blast radius:** A leaked `muteToken` can only mute one specific `fixtureId` for one specific `subscriptionId` within 24 hours — it cannot read user data, subscribe new endpoints, unmute, or act on any other endpoint.
- **Rotation:** Rotating `PUSH_MUTE_SECRET` invalidates all outstanding mute tokens cleanly without logging users out.

### 3. Shared-Device Reassignment & Sign-Out Cleanup
- On `DELETE /api/push/subscribe`, always scope the delete query by `WHERE user_id = $1 AND endpoint = $2` so User B can never delete User A's subscription by guessing an endpoint.
- On `POST /api/push/subscribe`, an authenticated user providing a freshly generated browser `PushSubscription` proves physical control of that browser's push endpoint, so `ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, ...` safely transfers ownership without leaking prior preferences (resetting `watched_fixture_id` / `queued_fixture_ids` to the new payload).

### 4. Supabase Postgres RLS
Even though Express accesses Postgres directly using the server's `DATABASE_URL`, enabling RLS with no public policies guarantees that if the Supabase Data API (PostgREST) is enabled on the same project, anonymous or client-side keys cannot read or mutate `push_subscriptions`.

### 5. Pre-Push Check Before Deploying
- Verify `.env` and `.env.local` remain gitignored and contain no committed VAPID private keys.
- Run `npm test` (specifically `tests/push/*`) and confirm no test snapshots or fixture logs print real keys or tokens.
