# Milestones — Wicket Push Notifications

Follows `AGENTS.md`: **one milestone at a time**, pass every gate before moving on, commit cleanly after each passing milestone, and log notable engineering/infra findings under `docs/problem_faced/`.

---

## Milestone 1 — Backend Foundation, Schema & Push Security Primitives

- **Name:** Push Schema, Store, Validation & HMAC Mute Tokens
- **Recommended Model:** **Gemini Helium (High)** — clean multi-file backend scaffolding with strict SSRF endpoint validation, HMAC timing-safe token signing, and Postgres/in-memory store parity.
- **Files:**

| File | Action |
| :--- | :--- |
| `package.json` | MODIFY |
| `.env.example` | MODIFY |
| `src/server/db/migrations.ts` | MODIFY |
| `src/server/modules/push/types.ts` | CREATE |
| `src/server/modules/push/validation.ts` | CREATE |
| `src/server/modules/push/mute-token.ts` | CREATE |
| `src/server/modules/push/memory-store.ts` | CREATE |
| `src/server/modules/push/pg-store.ts` | CREATE |
| `src/server/modules/push/index.ts` | CREATE |
| `tests/push/validation.test.ts` | CREATE |
| `tests/push/mute-token.test.ts` | CREATE |
| `tests/push/store.test.ts` | CREATE |

- **Key implementation details:**
  - Install `web-push` and `@types/web-push`.
  - Add `push_subscriptions` table with partial indexes, GIN index on `queued_fixture_ids`, `ON DELETE CASCADE` on `user_id`, and `ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;`.
  - Enforce `MAX_SUBSCRIPTIONS_PER_USER = 5` (evict oldest `updated_at` row).
  - Domain-separate HMAC mute token secret (`"krikbuzz:push-mute:v1"`) and verify with `crypto.timingSafeEqual`.
  - Restrict push endpoints to `https:` port `443` and standard Web Push service host suffixes (reject loopback/private IPs).
- **Gate ✅:**
  - [ ] `npm install` cleanly installs `web-push` & `@types/web-push` with no peer errors.
  - [ ] `npx vitest run tests/push/validation.test.ts tests/push/mute-token.test.ts tests/push/store.test.ts` passes 100%.
  - [ ] `npm run typecheck` passes with zero errors.
  - [ ] Commit milestone 1.

---

## Milestone 2 — Push Dispatcher, `/api/push/*` Router & Simulator Integration

- **Name:** `PushDispatcher`, Auth-Gated REST API & Instant/Silent-Update Simulator Hook
- **Recommended Model:** **Gemini Helium (Extra High)** — concurrency-safe async dispatch inside `SimulatorService`, zero-delay initial push + silent LLM update lifecycle, rate limiting, and 404/410 auto-cleanup.
- **Files:**

| File | Action |
| :--- | :--- |
| `src/server/modules/push/dispatcher.ts` | CREATE |
| `src/server/modules/push/router.ts` | CREATE |
| `src/server/modules/push/index.ts` | MODIFY |
| `src/server/modules/simulator/service.ts` | MODIFY |
| `src/server/index.ts` | MODIFY |
| `src/server/server.ts` | MODIFY |
| `tests/push/dispatcher.test.ts` | CREATE |
| `tests/push/api.test.ts` | CREATE |

- **Key implementation details:**
  - `GET /api/push/config` exposes only `{ enabled, publicKey }`.
  - All write/status endpoints use `createAuthGuards(userStore).requireAuth` + bounded IP/user rate limits.
  - `POST /api/push/mute` authenticates solely via HMAC `muteToken` (no user JWT required or accepted).
  - Skip `onActivity` on `/api/push/*` routes.
  - In `SimulatorService`: fire `notifyWicket({ phase: "initial", commentary: buildFallbackCommentary(...) })` immediately post-commit; fire `notifyWicket({ phase: "update", commentary: result.commentary })` inside `dispatchCommentary()` **only** when `result.source === "llm"`. Track in `pendingPush` with `flushPush()`.
  - Keep payload strictly ≤ 2 KB JSON and auto-delete subscriptions returning `404` or `410`.
- **Gate ✅:**
  - [ ] `npx vitest run tests/push/dispatcher.test.ts tests/push/api.test.ts` passes 100%.
  - [ ] Existing simulator, auth, and WS tests remain green (`npm test`).
  - [ ] `npm run typecheck` and `npm run lint` pass.
  - [ ] Commit milestone 2.

---

## Milestone 3 — Service Worker, Notification Assets & Client Push Helpers

- **Name:** `public/sw.js`, PNG Notification Icons & `src/lib/push-client.ts`
- **Recommended Model:** **Gemini Helium (High)** — browser APIs (Service Worker, PushManager, Clients visibility suppression, message bridging) and cross-platform iOS/Android behavior.
- **Files:**

| File | Action |
| :--- | :--- |
| `public/sw.js` | CREATE |
| `public/push-icon-192.png` | CREATE |
| `public/push-badge-96.png` | CREATE |
| `src/lib/push-client.ts` | CREATE |
| `tests/ui/push-client.test.ts` | CREATE |

- **Key implementation details:**
  - Zero-cache SW dedicated strictly to Web Push (never caches HTML/JS/API responses).
  - Foreground suppression checks `client.visibilityState === "visible" && client.focused === true`.
  - On `data.phase === "update"`, checks `registration.getNotifications({ tag })` so dismissed notifications are not resurrected.
  - `notificationclick` supports both `watch` (focus tab + `postMessage` or `openWindow("/?fixture=...")`) and `mute` (`POST /api/push/mute` with `muteToken` + `postMessage("push:muted")`).
  - `push-client.ts` handles capability detection (including iOS Safari non-standalone), VAPID key decoding, safe subscribe/sync/unsubscribe, and `buildWicketToastCopy()`.
- **Gate ✅:**
  - [ ] `public/push-icon-192.png` and `public/push-badge-96.png` exist with correct dimensions (192×192, 96×96).
  - [ ] `npx vitest run tests/ui/push-client.test.ts` passes 100%.
  - [ ] `npm run lint` and `npm run typecheck` pass (`sw.js` excluded cleanly or lint-clean).
  - [ ] Commit milestone 3.

---

## Milestone 4 — Integration Testing & Connectivity Gate

- **Name:** End-to-End Wicket Push Integration Tests (Server → Dispatch → Mute)
- **Recommended Model:** **Gemini Helium (High)** — full pipeline verification tying `SimulatorService`, `MatchWsHub`, `AuthGuards`, `PushStore`, `PushDispatcher`, and commentary fallback/LLM paths together.
- **Files:**

| File | Action |
| :--- | :--- |
| `tests/push/integration.e2e.test.ts` | CREATE |

- **Key implementation details:**
  - Spin up Express app + `MemoryMatchStore` + `MemoryUserStore` + `MemoryPushStore` + `MatchWsHub` + `SimulatorService` + `PushDispatcher` (with fake sender spy capturing exact payloads & headers).
  - Verify full flow:
    1. Guest `POST /api/push/subscribe` rejected with `401`.
    2. Signed-in Fan A subscribes to `QF1`; Fan B subscribes to `QF2`.
    3. Trigger wicket on `QF1` with LLM commentary mocked: Fan A receives `initial` (0 ms template) then `update` (same `tag`, `silent: true`, `renotify: false`, LLM line); Fan B receives **zero** pushes.
    4. Trigger wicket on `QF1` with LLM fallback (`source: "fallback"`): Fan A receives **only** the `initial` push (no redundant update).
    5. Call `POST /api/push/mute` with Fan A's captured `muteToken` (no Bearer token): returns `200`, removes `QF1`, and next wicket on `QF1` delivers **zero** pushes to Fan A.
    6. Tampered/expired `muteToken` returns `401` and leaves subscription intact.
    7. Push sender returning `410` deletes the dead subscription automatically.
- **Gate ✅:**
  - [ ] `npx vitest run tests/push/` passes 100%.
  - [ ] `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build` pass.
  - [ ] Commit milestone 4.

---

## Milestone 5 — Indigo Ledger UI: Custom Sheets, Guest Gate, Bell, Nudge & Toast

- **Name:** Custom Pre-Permission Flow, Guest Sign-In Gate & Foreground Wicket Toast
- **Recommended Model:** **Gemini Helium (Medium)** — focused UI components matching the approved mockups and Indigo Ledger tokens (`src/app/indigo-ledger-theme.css`).
- **Design References:**
  - `docs/plans/push_notifications/designs/phone-notification-banner.jpg`
  - `docs/plans/push_notifications/designs/permission-flow-sheets.jpg`
  - `docs/plans/push_notifications/designs/notification-components.html`
- **Files:**

| File | Action |
| :--- | :--- |
| `src/components/AuthBar.tsx` | MODIFY |
| `src/components/MatchLiveProvider.tsx` | MODIFY |
| `src/components/WicketAlertsProvider.tsx` | CREATE |
| `src/components/NotificationBellButton.tsx` | CREATE |
| `src/components/NotificationBellButton.module.css` | CREATE |
| `src/components/WicketAlertSheet.tsx` | CREATE |
| `src/components/WicketAlertSheet.module.css` | CREATE |
| `src/components/WicketNudgeChip.tsx` | CREATE |
| `src/components/WicketNudgeChip.module.css` | CREATE |
| `src/components/WicketToastBanner.tsx` | CREATE |
| `src/components/WicketToastBanner.module.css` | CREATE |
| `src/app/page.tsx` | MODIFY |

- **Key implementation details:**
  - Strict zero auto-prompt invariant: `Notification.requestPermission()` only fires inside `confirmEnableAlerts()` after verifying a signed-in user.
  - Mobile-first (360px–430px) bottom sheets matching the Indigo Ledger design mockups; centered dialog on desktop.
  - Full keyboard & ARIA support (`role="dialog"`, `aria-modal="true"`, Escape to close, focus return to trigger).
  - Sign-out in `AuthBar.tsx` calls best-effort `unsubscribeWicketPush()` before clearing `krikbuzz_token`.
  - `WicketToastBanner` renders on live WS `isWicket` events and live-patches the commentary text when the matching `commentary` event arrives; auto-dismisses after `7000 ms` (pauses on hover/focus).
  - Handle `?fixture=<id>` on initial page load and SW `push:watch` / `push:muted` messages.
- **Gate ✅:**
  - [ ] Full system test pass: `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build` all pass with zero errors.
  - [ ] Manual check (or Playwright if explicitly requested) confirms mobile 360px layout, guest gate, custom pre-permission sheet, blocked recovery card, nudge chip dismissal, and foreground wicket toast.
  - [ ] Commit milestone 5 and push only after complete green system test pass.

---

## External Tasks Guide (User Setup)

1. **Generate VAPID keys once** (free, no external service or paid tier required):
   ```bash
   npx web-push generate-vapid-keys
   ```
2. **Add environment variables** to `.env.local` (dev) and your hosting provider (Render / Railway / Fly.io):
   - `VAPID_PUBLIC_KEY=<generated public key>`
   - `VAPID_PRIVATE_KEY=<generated private key>`
   - `VAPID_SUBJECT=mailto:<your-contact-email>`
   - `PUSH_MUTE_SECRET=<long random hex string, e.g. openssl rand -hex 32>`
   - `PUSH_ENABLED=true`
3. **HTTPS requirement:** Web Push requires HTTPS in production (browsers allow `http://localhost` for local testing automatically).
4. **iPhone / iPad testing:** Safari supports Web Push only on **iOS/iPadOS 16.4+** and only after adding the site via **Share → Add to Home Screen** and opening it from the Home Screen icon.
5. **Supabase Postgres (if used):** Confirm the migration runs cleanly so `ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;` takes effect; no extra Supabase dashboard settings or SMTP changes are needed.

---

## Milestone Summary

| # | Milestone | Status | Model | New Files | Modified Files |
| :---: | :--- | :---: | :--- | :---: | :---: |
| 1 | Push Schema, Store, Validation & HMAC Mute Tokens | ⏳ Next | Gemini Helium (High) | 9 | 3 |
| 2 | `PushDispatcher`, `/api/push/*` Router & Simulator Hook | — | Gemini Helium (Extra High) | 4 | 4 |
| 3 | Service Worker, PNG Icons & `src/lib/push-client.ts` | — | Gemini Helium (High) | 5 | 0 |
| 4 | Integration Testing & Connectivity Gate | — | Gemini Helium (High) | 1 | 0 |
| 5 | Indigo Ledger UI: Sheets, Guest Gate, Bell, Nudge & Toast | — | Gemini Helium (Medium) | 9 | 3 |
