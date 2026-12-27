# Implementation Plan — Wicket Push Notifications

> **Design Reference Sheets** (Indigo Ledger UI System):
>
> ![Phone Lock-Screen & Expanded Wicket Notification Banner](/C:/Users/Admin/.gemini/antigravity/brain/3e78a2db-064c-416e-9631-abdcfc799b8d/krikbuzz_live_notification_mockup_1798350121914.jpg)
>
> ![Custom Pre-Permission Sheet & Guest Sign-In Gate](/C:/Users/Admin/.gemini/antigravity/brain/3e78a2db-064c-416e-9631-abdcfc799b8d/krikbuzz_notification_permission_flow_1798350123988.jpg)
>
> Repository copies: `docs/plans/push_notifications/designs/phone-notification-banner.jpg`, `docs/plans/push_notifications/designs/permission-flow-sheets.jpg`, and `docs/plans/push_notifications/designs/notification-components.html`.

---

## 1. Background & Scope Split

Krikbuzz Live already delivers sub-second ball-by-ball updates over WebSocket (`/ws`), tracks each fan's watching match and queued fixtures in `src/lib/watch-prefs.ts`, and generates async AI wicket commentary in `SimulatorService.dispatchCommentary` (`src/server/modules/simulator/service.ts`). What it lacks is true background wicket alerting when a fan's browser tab is closed or phone screen is locked, plus a non-intrusive permission UX that respects guest restrictions.

- **Removals:** None.
- **Fixes:** None. (Team logo styling and local assets in `public/team-logos/` are already integrated separately and are intentionally untouched by this plan.)
- **New Features:**
  1. True background **Web Push** (`web-push` + VAPID + `public/sw.js` + Postgres `push_subscriptions` table + `MemoryPushStore` fallback for local dev without `DATABASE_URL`).
  2. Strict **watching + queued matches only** targeting (no "All live matches" mode) synced from `MatchLiveProvider` for signed-in fans only.
  3. **Instant 0 ms template push** using existing `buildFallbackCommentary`, followed by a **silent tag-replacement push** (`renotify: false`, `silent: true`) when LLM commentary resolves with `source === "llm"`.
  4. Expanded banner action buttons: **`Watch Live`** (focuses/opens the exact match via `?fixture=<id>` or client `postMessage`) and **`Mute Match`** (calls `POST /api/push/mute` using a per-subscription HMAC-signed mute token — zero JWT stored in the Service Worker).
  5. **Foreground suppression**: when any Krikbuzz Live tab is visible and focused, OS notifications are suppressed and an Indigo Ledger **slide-down in-app wicket toast** renders instead.
  6. **Custom pre-permission UX** triggered from a **top-bar bell icon** + subtle non-blocking **hero nudge chip** after signing in or queueing a match:
     - **Signed-in fan:** opens the custom **"Instant Wicket Alerts"** bottom sheet; `Notification.requestPermission()` runs *only* when tapping **"Turn On Wicket Alerts"**. Never auto-prompts.
     - **Guest:** opens the **"Sign in for Wicket Alerts"** bottom sheet (`Sign In` / `Create Account`); never calls `Notification.requestPermission()` or any `/api/push/*` endpoint.
     - **Blocked / iOS Safari states:** shows inline recovery instructions (address bar tune/lock steps) or "Add to Home Screen" guidance when PushManager is unavailable on iOS Safari outside standalone mode.

---

## 2. Core Model (End-to-End Architecture)

```text
  [Guest]                                [Signed-In Fan]
     |                                          |
     | Tap Bell / Hero Nudge                    | Tap Bell / Hero Nudge
     v                                          v
  "Sign in for Wicket Alerts"          "Instant Wicket Alerts" Sheet
  (Sign In / Create Account)           ("Turn On Wicket Alerts" click)
  * Never calls requestPermission()             |
  * Never calls /api/push/*                     v
                                       Notification.requestPermission()
                                       -> sw.pushManager.subscribe(VAPID)
                                                |
                                                v
                                       POST /api/push/subscribe (Bearer JWT)
                                       (stores endpoint, p256dh, auth,
                                        watchedFixtureId, queuedFixtureIds)
                                                |
                                       [Queue / Watch Prefs Change]
                                       PATCH /api/push/preferences (Bearer JWT)

  ================== LIVE WICKET FLOW (SERVER -> PHONE) ==================

  SimulatorService (after DB commit of ball where isWicket === true)
     |
     +--> [0 ms] buildFallbackCommentary(ball)
     |       -> PushDispatcher.notifyWicket({ phase: "initial" })
     |            - selects enabled subs where fixtureId == watched_fixture_id
     |              OR fixtureId IN queued_fixture_ids
     |            - signs per-sub HMAC muteToken (no user JWT in payload)
     |            - webpush.sendNotification(...) in bounded batches
     |            - deletes 404 / 410 expired subscriptions automatically
     |
     +--> [async <= 1.5s] dispatchCommentary() resolves
             if (result.source === "llm")
               -> PushDispatcher.notifyWicket({ phase: "update", commentary })
                    - same tag: "wicket-<matchId>-<cycle>-<seq>"
                    - renotify: false, silent: true (no double buzz)

  ================== SERVICE WORKER (public/sw.js) ==================

  push event
     |
     +--> MatchMedia / Clients API: is any same-origin window visible & focused?
     |      |-- YES --> suppress OS banner (postMessage optional sync;
     |      |           UI already shows in-app wicket toast from WS)
     |      '-- NO  --> registration.showNotification(title, {
     |                    body, icon, badge, tag, renotify, silent,
     |                    data: { matchUrl, fixtureId, muteToken },
     |                    actions: [
     |                      { action: "watch", title: "Watch Live" },
     |                      { action: "mute",  title: "Mute Match" }
     |                    ]
     |                  })

  notificationclick event
     |-- action === "mute"  --> fetch("/api/push/mute", { POST, { muteToken } })
     |                          -> notification.close()
     |                          -> broadcasts "push:muted" to open tabs
     '-- "watch" / body tap --> focus existing tab & postMessage("push:watch")
                                OR clients.openWindow("/?fixture=<fixtureId>")
```

### Notification Copy & Payload Contract

- **Tag:** `wicket-${matchId}-${cycle}-${seq}` (guarantees silent replacement of the exact same wicket).
- **Collapsed Title:** `WICKET! ${battingShort} ${runs}/${wickets} (${overLabel} ov)`
- **Collapsed / Expanded Body:**
  - Initial (`0 ms`): `${batterLast} ${dismissalPhrase} b ${bowlerLast} · ${fixtureLabel}\n${fallbackLine}`
  - Update (`source === "llm"`): `${batterLast} ${dismissalPhrase} b ${bowlerLast} · ${fixtureLabel}\n${llmCommentary}`
- **Icons:** `icon: "/icon.svg"` (plus `public/push-icon-192.png` / `public/push-badge-96.png` generated from `icon.svg` for Android Chromium notification trays, which require PNG for monochrome badges and crisp small icons).
- **Payload size budget:** strictly ≤ 2 KB JSON (well under RFC 8291's 4 KB ceiling).
- **Note on iOS Safari:** iOS 16.4+ Web Push requires the site to be installed to the Home Screen and ignores `silent: true` / `renotify: false` inconsistently across OS builds. The `update` push therefore fires *only* when `result.source === "llm"` and keeps `data.phase = "update"` so `public/sw.js` can skip replacing if the OS lacks silent replacement or if a user already dismissed it.

---

## 3. What Is Being Removed

| Item | Reason |
| :--- | :--- |
| *(None)* | Purely additive feature; no existing routes, components, or team-logo assets are removed. |

---

## 4. Proposed Changes

### 4.1 Dependencies & Environment Config

- **`package.json`**
  - Add runtime dependency `web-push` and dev dependency `@types/web-push`.
  - Keep build script unchanged (`next build && tsc -p tsconfig.server.json`).
- **`.env.example`**
  - Document optional Web Push vars (app boots cleanly without them; push routes return `503 Push notifications not configured` when unset):
    - `VAPID_PUBLIC_KEY=`
    - `VAPID_PRIVATE_KEY=`
    - `VAPID_SUBJECT=mailto:admin@krikbuzz.demo`
    - `PUSH_MUTE_SECRET=` *(falls back to HMAC-derived key from `VAPID_PRIVATE_KEY` or `JWT_SECRET` using domain separation `"krikbuzz:push-mute:v1"`)*
    - `PUSH_ENABLED=true`

### 4.2 Database Schema & Migrations

- **`src/server/db/migrations.ts`**
  - Append `push_subscriptions` table creation, partial/GIN indexes, and default-deny RLS enablement (Section 5).

### 4.3 Push Backend Module (`src/server/modules/push/`)

- **`src/server/modules/push/types.ts`**
  - Types: `PushSubscriptionRecord`, `PushSubscriptionKeys`, `PushPreferencesInput`, `WicketPushPayload`, `PushStore` interface (`upsert`, `updatePreferences`, `muteFixtureBySubscriptionId`, `findMatchingSubscriptions`, `deleteByIdAndUser`, `deleteByEndpoint`, `listByUser`, `countByUser`).
- **`src/server/modules/push/validation.ts`**
  - Strict validation helpers:
    - `validatePushEndpoint(url)`: requires `https:`, valid URL, no credentials/ports other than `443`, rejects loopback/private/RFC1918/link-local hosts, and validates against an explicit allowlist of standard Web Push service host suffixes (`fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.notify.windows.com`, `*.push.apple.com`, `android.googleapis.com`) — prevents SSRF.
    - `validateSubscriptionKeys({ p256dh, auth })`: base64url format & decoded length bounds (`p256dh` 65 bytes uncompressed P-256 point, `auth` 16 bytes).
    - `sanitizeFixtureIds(ids)`: array of strings, max length `64`, each `<= 80` chars, regex `/^[a-zA-Z0-9_-]+$/`, deduplicated.
    - `sanitizeFixtureId(id)`: nullable string with the same format check.
- **`src/server/modules/push/mute-token.ts`**
  - Stateless HMAC-SHA256 token signer/verifier (`signMuteToken({ subId, fixtureId, exp })` and `verifyMuteToken(token)` using `crypto.timingSafeEqual`).
  - Domain-separated secret derived from `PUSH_MUTE_SECRET`, or `HKDF/HMAC(VAPID_PRIVATE_KEY, "krikbuzz:push-mute:v1")`, never exposing raw `JWT_SECRET` tokens to the Service Worker.
  - Default TTL: 24 hours.
- **`src/server/modules/push/memory-store.ts`**
  - `MemoryPushStore` mirroring `PgPushStore` semantics for unit/E2E tests and `DATABASE_URL`-free local dev.
- **`src/server/modules/push/pg-store.ts`**
  - `PgPushStore` using parameterized SQL queries against `push_subscriptions`.
  - Uses `UPSERT` on `endpoint` with ownership check: if an endpoint already belongs to a *different* `user_id`, re-binding requires matching proof or updates `user_id` atomically on authenticated sign-in on that shared device (preventing the previous user from receiving pushes on someone else's browser).
  - Enforces a max of `5` active subscriptions per user (`MAX_SUBSCRIPTIONS_PER_USER = 5`), evicting the oldest `updated_at` row when exceeded.
- **`src/server/modules/push/dispatcher.ts`**
  - `PushDispatcher` class wrapping `web-push`:
    - Lazy-configured from `{ publicKey, privateKey, subject }`; exposes `isEnabled()` and `getPublicKey()`.
    - `notifyWicket({ match, ball, scorecard, phase, commentary })`:
      - Resolves `fixtureId = match.fixtureId ?? match.id`.
      - Queries matching enabled subscriptions (`watched_fixture_id = $1 OR $1 = ANY(queued_fixture_ids)`).
      - Sends notifications with bounded concurrency (`BATCH_SIZE = 10`, timeout `4000 ms`, `TTL = 300` seconds for initial / `120` for silent update, `urgency = "high"` for initial / `"normal"` for update).
      - Signs a unique `muteToken` per `(subscription.id, fixtureId)`.
      - Auto-deletes subscriptions when push service returns HTTP `404` or `410`.
      - Never throws into the simulator loop (logs errors cleanly).
    - Also supports an injectable `sender` function for deterministic unit & E2E testing without hitting live FCM/APNS servers.
- **`src/server/modules/push/router.ts`**
  - Express router mounted at `/api/push` (does **NOT** call `onActivity` so background housekeeping doesn't keep Neon awake):
    - `GET /api/push/config` (public): `{ enabled: boolean, publicKey: string | null }` (public VAPID key only — never private key).
    - `POST /api/push/subscribe` (`guards.requireAuth` + per-user/IP rate limit `10 / min`): validates endpoint + keys + `watchedFixtureId` + `queuedFixtureIds`, upserts row for `req.user.sub`, returns `{ id, enabled, watchedFixtureId, queuedFixtureIds }`.
    - `PATCH /api/push/preferences` (`guards.requireAuth` + rate limit `30 / min`): updates `endpoint`'s (or all user's) `watchedFixtureId` / `queuedFixtureIds` / `enabled`.
    - `DELETE /api/push/subscribe` (`guards.requireAuth` + rate limit `10 / min`): deletes subscription scoped to `req.user.sub` + `endpoint` (or all for user on sign-out).
    - `GET /api/push/status` (`guards.requireAuth`): returns `{ subscribed: boolean, count: number, watchedFixtureId, queuedFixtureIds }` without returning raw `p256dh`/`auth` secrets.
    - `POST /api/push/mute` (no Bearer JWT; verified strictly via HMAC `muteToken` + IP rate limit `20 / min`): removes `fixtureId` from `queued_fixture_ids` and clears `watched_fixture_id` if it matches; returns uniform `{ muted: true }` on valid token, `401` on invalid/expired token.
- **`src/server/modules/push/index.ts`**
  - Barrel export matching sibling modules (`auth`, `matches`, `ws`, `simulator`).

### 4.4 Simulator & Server Wiring

- **`src/server/modules/simulator/service.ts`**
  - Accept optional `pushDispatcher?: Pick<PushDispatcher, "notifyWicket">` in `SimulatorServiceOptions`.
  - In `tick()` (post-commit, right alongside `dispatchCommentary` when `item.record.isWicket === true`):
    - Build instant deterministic commentary with `buildFallbackCommentary(...)`.
    - Fire `pushDispatcher.notifyWicket({ ..., phase: "initial", commentary: fallbackText })` asynchronously (tracked in a `pendingPush` set with a `flushPush()` helper for tests & graceful shutdown — never blocks WS broadcast).
  - In `dispatchCommentary()`:
    - When `ball.isWicket && result.source === "llm" && this.pushDispatcher`:
      - Fire `pushDispatcher.notifyWicket({ ..., phase: "update", commentary: result.commentary })` using the identical tag `wicket-${ball.matchId}-${ball.cycle}-${ball.seq}`.
- **`src/server/index.ts`**
  - Accept optional `pushStore?: PushStore` and `pushDispatcher?: PushDispatcher` in `AppDependencies`.
  - Mount `/api/push` when `pushStore` & `userStore` are provided.
- **`src/server/server.ts`**
  - Initialize `PgPushStore(pool)` alongside `PgMatchStore` / `PgUserStore` (or `MemoryPushStore` when `DATABASE_URL` is absent in dev).
  - Create `PushDispatcher` from `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`.
  - Pass `pushDispatcher` into `SimulatorService` and both into `createApp`.

### 4.5 Service Worker & Static Notification Icons

- **`public/sw.js`**
  - Clean, minimal, **zero-caching** service worker dedicated strictly to Web Push (avoids stale-JS hazards during dev/deploys):
    - `install`: `self.skipWaiting()`.
    - `activate`: `event.waitUntil(self.clients.claim())`.
    - `push`:
      - Parses JSON safely; validates required fields.
      - Checks `self.clients.matchAll({ type: "window", includeUncontrolled: true })`.
      - If **any** same-origin client has `client.visibilityState === "visible"` and `client.focused === true`: **suppresses OS banner** (foreground in-app toast handles it via WS).
      - If `data.phase === "update"`: checks `registration.getNotifications({ tag: data.tag })`; if already dismissed (length `0`), skips showing so dismissed alerts never resurrect.
      - Calls `registration.showNotification(title, options)` with `actions: [{ action: "watch", title: "Watch Live" }, { action: "mute", title: "Mute Match" }]`, `icon: "/push-icon-192.png"`, `badge: "/push-badge-96.png"`.
    - `notificationclick`:
      - Closes notification.
      - If `event.action === "mute"`: `fetch("/api/push/mute", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ muteToken }) })` and posts `{ type: "push:muted", fixtureId }` to any open window clients.
      - Otherwise (`"watch"` or body tap): focuses an existing Krikbuzz Live window and posts `{ type: "push:watch", fixtureId, cycle }`, or calls `self.clients.openWindow(targetUrl)`.
- **`public/push-icon-192.png`** & **`public/push-badge-96.png`**
  - Rendered cleanly from existing `src/app/icon.svg` (192×192 color icon + 96×96 white monochrome silhouette badge for Android notification status bars).

### 4.6 Client Push Helpers & Auth Sync

- **`src/lib/push-client.ts`**
  - Pure, testable browser helper utilities:
    - `getPushEnvironment()`: detects `isSupported`, `isIosSafariNotStandalone`, `permission` (`"default" | "granted" | "denied" | "unsupported"`).
    - `urlBase64ToUint8Array(vapidPublicKey)`.
    - `registerPushServiceWorker()` (registers `/sw.js`).
    - `subscribeToWicketPush({ token, watchedFixtureId, queuedFixtureIds })` (fetches `/api/push/config`, subscribes `PushManager`, posts to `/api/push/subscribe`).
    - `syncPushPreferences({ token, endpoint, watchedFixtureId, queuedFixtureIds })` (debounced `PATCH /api/push/preferences`).
    - `unsubscribeWicketPush({ token })` (unsubscribes browser + calls `DELETE /api/push/subscribe`).
    - `buildWicketToastCopy(ball, ctx)`: shared formatter used for the foreground in-app toast so OS & in-app banners match.
    - Guest guard helper: `canRequestPush(user)` returns `Boolean(user)`.
- **`src/components/AuthBar.tsx`**
  - Dispatch `window.dispatchEvent(new Event("krikbuzz-auth-change"))` consistently on login/signup/session-check expiry (it already dispatches on Sign Out).
  - On **Sign Out**, call best-effort `unsubscribeWicketPush` before clearing `krikbuzz_token` so a signed-out/shared device stops receiving pushes for the previous user.
- **`src/components/MatchLiveProvider.tsx`**
  - Expose lightweight auth-aware state or listen to `krikbuzz-auth-change` so push preference syncing (`watchedFixtureId` + `queuedFixtureIds`) runs automatically **only** when a user is signed in and has an active push subscription.
  - Listen for Service Worker `navigator.serviceWorker.addEventListener("message", ...)`:
    - `push:muted` → updates local `watchPrefs` to remove that fixture from queue so UI stays in sync.
    - `push:watch` → calls existing `watchFixture` / `switchToLive` logic to jump to that match and switch to the Live Feed tab.
  - Handle initial URL query `?fixture=<fixtureId>` gracefully when opened from a notification tap on a closed tab.
  - Expose `latestWicketToast` / `dismissWicketToast` state (derived from live WS `ball` events where `isWicket === true`, updated when matching `commentary` arrives!).

### 4.7 UI Components (Indigo Ledger Design System)

- **`src/components/WicketAlertsProvider.tsx`** *(client context wrapping `MatchCentreShell` inside `MatchLiveProvider`)*
  - Owns: current auth user check (`GET /api/auth/me` via `krikbuzz_token`), push environment state, subscription active flag, modal open state (`"pre-permission" | "guest-gate" | "blocked" | "ios-install" | "settings" | null`), nudge chip dismissal (`localStorage`), and SW message sync.
  - Enforces **zero auto-prompts**: `Notification.requestPermission()` is **only** invoked inside `confirmEnableAlerts()`, which itself guards `if (!user) { setModal("guest-gate"); return; }`.
- **`src/components/NotificationBellButton.tsx` + `.module.css`**
  - Compact 36×36 Indigo Ledger bell icon button in `.top-bar-actions` (next to `AuthBar` / status pill).
  - Active state shows subtle blue dot badge (`#2563EB`); muted/off shows clean outline bell; clicking always opens the right custom sheet (`guest-gate` for guests, `pre-permission` / `blocked` / `ios-install` / `settings` for signed-in fans).
- **`src/components/WicketAlertSheet.tsx` + `.module.css`**
  - Accessible modal/bottom sheet (`role="dialog"`, `aria-modal="true"`, Escape closes, focus trap, 360px–430px bottom-sheet layout, centered dialog on desktop):
    1. **Signed-in Pre-Permission Sheet** (matches mockup #2 top): indigo bell+spark icon, **"Instant Wicket Alerts"**, copy *"Get a banner the moment a wicket falls in matches you're watching or have queued. No spam — wickets only."*, mini sample preview banner, read-only status chip *"Watching & Queued matches"*, primary `#2563EB` **"Turn On Wicket Alerts"**, secondary **"Not now"**.
    2. **Guest Sign-In Gate Sheet** (matches mockup #2 bottom): lock+bell icon, **"Sign in for Wicket Alerts"**, copy *"Create a free fan account or sign in to save your match queue and receive wicket alerts on your phone."*, primary **"Sign In"** (`<Link href="/login">`), outlined **"Create Account"** (`<Link href="/signup">`), muted footer *"Alerts require an account"*.
    3. **Blocked Permission Recovery Sheet**: amber chip `"Blocked"`, concise 2-step browser reset instructions, **"Got it"**.
    4. **iOS Safari Install Guidance Sheet**: explains *"On iPhone/iPad, tap Share → Add to Home Screen, then open Krikbuzz Live from your Home Screen to turn on wicket alerts."*, **"Got it"**.
    5. **Alerts Active Settings Sheet**: shows active status, current watched + queued match count, **"Send Test Alert"** (optional client-side local preview via SW `showNotification` for signed-in active fan), **"Turn Off Alerts"**.
- **`src/components/WicketNudgeChip.tsx` + `.module.css`**
  - Subtle, dismissible, non-blocking pill chip rendered inside/below the hero card **only** when alerts aren't active and the user either (a) just signed in or (b) queued a match. Tapping opens `WicketAlertSheet` — never calls the native browser dialog directly.
- **`src/components/WicketToastBanner.tsx` + `.module.css`**
  - Sleek floating slide-down Indigo Ledger banner with red left accent bar (`#DC2626`), red `WICKET` pill, score + dismissal headline, 1-line commentary (updates live when AI commentary arrives for the same `seq`), compact **`Watch`** link button (if for a queued match not currently displayed) and **`×`** close button. Auto-dismisses after `7000 ms` (pauses on hover/focus).
- **`src/app/page.tsx`**
  - Mount `WicketAlertsProvider`, render `NotificationBellButton` in `.top-bar-actions`, `WicketNudgeChip` on the hero card area, `WicketAlertSheet`, and `WicketToastBanner`.

---

## 5. New Database Schema & Migration

Added to `MIGRATION_SQL` in `src/server/db/migrations.ts`:

```sql
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint            TEXT UNIQUE NOT NULL,
  p256dh              TEXT NOT NULL,
  auth                TEXT NOT NULL,
  watched_fixture_id  TEXT,
  queued_fixture_ids  TEXT[] NOT NULL DEFAULT '{}',
  enabled             BOOLEAN NOT NULL DEFAULT true,
  user_agent          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_push_subs_user
  ON push_subscriptions (user_id);

CREATE INDEX IF NOT EXISTS idx_push_subs_watched_fixture
  ON push_subscriptions (watched_fixture_id)
  WHERE enabled = true AND watched_fixture_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_push_subs_queued_gin
  ON push_subscriptions USING GIN (queued_fixture_ids)
  WHERE enabled = true;

-- Default-deny RLS for Supabase Postgres (API server connects via service Postgres role)
ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
```

**Why these choices:**
- `ON DELETE CASCADE` on `user_id` immediately removes subscriptions when an admin/user account is deleted or revoked.
- Partial indexes keep wicket lookup fast even with thousands of rows.
- `ENABLE ROW LEVEL SECURITY` with zero PostgREST policies protects `endpoint`/`p256dh`/`auth` if hosted on Supabase Postgres.

---

## 6. File Change Summary

| File | Action | What Changes |
| :--- | :--- | :--- |
| `package.json` | MODIFY | Add `web-push` and `@types/web-push` |
| `.env.example` | MODIFY | Document `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_MUTE_SECRET`, `PUSH_ENABLED` |
| `src/server/db/migrations.ts` | MODIFY | Add `push_subscriptions` table, indexes, and default-deny RLS |
| `src/server/modules/push/types.ts` | CREATE | Store interface, payload, and preference types |
| `src/server/modules/push/validation.ts` | CREATE | HTTPS endpoint allowlist (SSRF guard), key length checks, fixture ID sanitization |
| `src/server/modules/push/mute-token.ts` | CREATE | Stateless HMAC-SHA256 mute token sign/verify with `timingSafeEqual` |
| `src/server/modules/push/memory-store.ts` | CREATE | In-memory `PushStore` for tests & DB-less local dev |
| `src/server/modules/push/pg-store.ts` | CREATE | Postgres `PushStore` with max-5/user cap & safe endpoint upsert |
| `src/server/modules/push/dispatcher.ts` | CREATE | `PushDispatcher` with 0 ms initial + silent LLM update + 404/410 pruning |
| `src/server/modules/push/router.ts` | CREATE | `/api/push/*` routes with live auth guard, rate limits, and HMAC mute endpoint |
| `src/server/modules/push/index.ts` | CREATE | Barrel exports |
| `src/server/modules/simulator/service.ts` | MODIFY | Emit initial wicket push (0 ms) + silent LLM commentary update push |
| `src/server/index.ts` | MODIFY | Wire optional `pushStore` & `pushDispatcher` and mount `/api/push` |
| `src/server/server.ts` | MODIFY | Instantiate `PgPushStore`/`MemoryPushStore` and `PushDispatcher` |
| `public/sw.js` | CREATE | Zero-cache push-only SW with foreground suppression, tag update, Watch Live & Mute Match |
| `public/push-icon-192.png` | CREATE | 192×192 PNG notification icon derived from `src/app/icon.svg` |
| `public/push-badge-96.png` | CREATE | 96×96 monochrome PNG badge derived from `src/app/icon.svg` |
| `src/lib/push-client.ts` | CREATE | Capability detection, SW registration, subscribe/sync/unsubscribe helpers, toast formatter |
| `src/components/AuthBar.tsx` | MODIFY | Best-effort unsubscribe on Sign Out + consistent `krikbuzz-auth-change` dispatch |
| `src/components/MatchLiveProvider.tsx` | MODIFY | Sync prefs to push hook, handle SW `push:muted` / `push:watch` + `?fixture=`, expose wicket toast events |
| `src/components/WicketAlertsProvider.tsx` | CREATE | Auth-aware alert state, modal controller, strict guest guard, never auto-prompts |
| `src/components/NotificationBellButton.tsx` | CREATE | Top-bar bell trigger with active dot badge |
| `src/components/NotificationBellButton.module.css` | CREATE | Indigo Ledger styling for bell trigger |
| `src/components/WicketAlertSheet.tsx` | CREATE | Custom sheets (pre-permission, guest gate, blocked, iOS install, active settings) |
| `src/components/WicketAlertSheet.module.css` | CREATE | Mobile bottom-sheet & desktop modal styling |
| `src/components/WicketNudgeChip.tsx` | CREATE | Non-blocking dismissible nudge chip after sign-in / queue |
| `src/components/WicketNudgeChip.module.css` | CREATE | Indigo Ledger nudge chip styling |
| `src/components/WicketToastBanner.tsx` | CREATE | Foreground slide-down wicket banner with live commentary patch |
| `src/components/WicketToastBanner.module.css` | CREATE | Toast animation & responsive layout (360px–430px+) |
| `src/app/page.tsx` | MODIFY | Mount provider, bell button, nudge chip, alert sheet, and toast banner |
| `tests/push/validation.test.ts` | CREATE | Endpoint SSRF allowlist, key bounds, fixture ID sanitization tests |
| `tests/push/mute-token.test.ts` | CREATE | HMAC sign/verify/expiry/tamper tests |
| `tests/push/store.test.ts` | CREATE | `MemoryPushStore` upsert, max-5 cap, ownership reassignment, match filtering |
| `tests/push/dispatcher.test.ts` | CREATE | Initial 0 ms + silent LLM update + 404/410 pruning + non-matching exclusion |
| `tests/push/api.test.ts` | CREATE | Guest `401`, auth CRUD, rate limiting, public config omits private key, `/mute` HMAC flow |
| `tests/push/integration.e2e.test.ts` | CREATE | Simulator wicket → immediate push → async LLM silent update → mute stops next wicket |
| `tests/ui/push-client.test.ts` | CREATE | Guest guard, permission detection, iOS standalone check, toast copy formatter |

---

## 7. Verification Checklist

1. **Guest isolation:** Visiting `/` signed out, tapping the top-bar bell or hero nudge chip opens **"Sign in for Wicket Alerts"** (`Sign In` / `Create Account`). Neither `Notification.requestPermission()` nor any `/api/push/*` write endpoint is called; direct `POST /api/push/subscribe` without a token returns `401`.
2. **No auto-prompt:** Signed-in fan loads `/`, signs in, and queues matches — the native browser permission dialog *never* appears until the fan taps the bell/nudge chip and explicitly presses **"Turn On Wicket Alerts"**.
3. **Strict match filtering:** With Fan A watching/queueing `QF1` and Fan B watching/queueing `QF2`, a wicket in `QF1` pushes **only** to Fan A's subscription(s); Fan B receives zero push calls.
4. **Instant 0 ms + silent AI commentary update:** When a wicket falls, `PushDispatcher.notifyWicket` fires immediately with deterministic template text (`phase: "initial"`, `renotify: true`). When Groq/LLM returns `source === "llm"`, a second push fires with the exact same `tag`, `renotify: false`, `silent: true`. When LLM falls back (`source === "fallback"`), no redundant second push is sent.
5. **Action buttons:**
   - Tapping **`Mute Match`** calls `POST /api/push/mute` with `muteToken` (zero JWT stored in SW), removes that fixture from the subscription, posts `push:muted` to open tabs, and suppresses the next wicket in that match.
   - Tapping **`Watch Live`** focuses an existing Krikbuzz Live window and switches to that fixture's Live Feed (or opens `/?fixture=<id>` when no tab is open).
6. **Foreground suppression:** When a tab is visible and focused, `public/sw.js` suppresses the OS notification and `WicketToastBanner` displays the wicket headline and live-patches the AI commentary line when the WS `commentary` event arrives.
7. **Expired subscription cleanup:** Push service returning HTTP `404` or `410` automatically removes the stale row from `push_subscriptions`.
8. **Sign-out safety:** Signing out unsubscribes the device's endpoint and removes it from the server so a subsequent guest/user on the same browser never receives the previous fan's alerts.
9. **Blocked & iOS guidance:** Denied browser permission shows the 2-step reset recovery sheet; iOS Safari outside standalone mode shows the "Add to Home Screen" sheet.
10. **Quality gates:** `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build` all pass with zero errors.
