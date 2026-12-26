# Milestones — Live Mechanisms Bug Fixes (Phase 1, VM 2)

> Follows `AGENTS.md` strict milestone-gated workflow: complete one milestone at a time, pass every gate with zero failures, commit after each passing milestone, and push a checkpoint after M4 passes the full system test gate.

---

## M1 — Server WS Contract (`tournamentId` on `match_reset`) & Dead-Socket Heartbeat

- **Recommended Model:** **Gemini Helium (High)** — concise backend contract update with concurrency/timer hygiene (`unref` + clean shutdown) while preserving merged `feat/auth-m1` `leaderboard_update` fields.
- **Files:**

| File | Action |
| :--- | :--- |
| `src/server/modules/ws/hub.ts` | MODIFY |
| `src/server/modules/simulator/service.ts` | MODIFY |
| `tests/simulator/service.test.ts` | MODIFY |
| `tests/ws/hub.test.ts` | MODIFY |

- **Key implementation details:**
  - Add `tournamentId: string | null` to `WsMatchResetMessage`; keep `scope?`, `tournamentId?`, `matchLeaderboard?` on `WsLeaderboardUpdateMessage`.
  - Emit `tournamentId: preview.tournamentId` (tournament rollover) and `tournamentId: null` (standalone fallback) in `SimulatorService.stepMatch`; keep dual `getSeasonLeaderboard` + `getLeaderboard` broadcast untouched.
  - Add `heartbeatIntervalMs` option (default `30_000`, `0` disables) with `WeakMap` liveness + `.unref()` interval cleared on `wss.close` / `hub.close()`.
  - Add standalone fallback `tournamentId: null` test and heartbeat unresponsive-client cleanup test (`autoPong: false`).

- **Gate ✅:**
  - [x] `npm ci` installed cleanly (`vitest`, `tsc`, `eslint`, `next` available).
  - [x] `npm test -- tests/ws/hub.test.ts tests/simulator/service.test.ts tests/predictions/ws-leaderboard.test.ts` passes (3 files, 15 tests passed).
  - [x] `npm run typecheck` passes with zero errors.
  - [x] `npm run lint` passes with zero errors.
  - [x] Focused commit referencing M1 created.

---

## M2 — Pure Reconnect Helpers & Shared `MatchLiveProvider`

- **Recommended Model:** **Gemini Helium (Extra High)** — reactive state orchestration across WS reconnect/backoff, generation-guarded close, cycle-scoped catch-up, pub/sub event fan-out, and StrictMode-safe replay ticker.
- **Files:**

| File | Action |
| :--- | :--- |
| `src/lib/ws-reconnect.ts` | CREATE |
| `src/components/MatchLiveProvider.tsx` | CREATE |
| `tests/ui/ws-reconnect.test.ts` | CREATE |

- **Key implementation details:**
  - Implement `computeReconnectDelayMs` (`1s → 2s → 4s → 8s → 15s` + injectable `±20%` jitter), `deriveHeaderStatus`, `buildWsQueryParams` (never sends unscoped `since=0`), and `computeReplayScorecard`.
  - Build `MatchLiveProvider` with a single socket per tab, `socketGenRef` close guard, `online`/`visibilitychange` instant retry, manual `retryConnection()`, snapshot return `{ match, season, upcoming }`, `innings_end`/`new_innings`/`match_end`/`match_reset`/`replay_truncated` handlers, `subscribeEvents`, and StrictMode-safe replay ticker using `replayRef`.
  - Write unit tests covering backoff cap/jitter, status mapping, fresh vs. returning WS params, and replay running scorecard calculation.

- **Gate ✅:**
  - [x] `npm test -- tests/ui/ws-reconnect.test.ts tests/ui/watch-prefs.test.ts` passes (2 files, 9 tests passed).
  - [x] `npm run typecheck` passes with zero errors.
  - [x] `npm run lint` passes with zero errors.
  - [x] Focused commit referencing M2 created.

---

## M3 — Rewire `LiveNowBanner`, `MatchFeedPanel`, `PredictionsPanel` & `page.tsx`

- **Recommended Model:** **Gemini Helium (High)** — careful multi-component integration preserving every `feat/auth-m1` behavior (VM 2 handoff Section 3a) and VM 1's `<AskMatchPanel />` slot.
- **Files:**

| File | Action |
| :--- | :--- |
| `src/components/LiveNowBanner.tsx` | MODIFY |
| `src/components/MatchFeedPanel.tsx` | MODIFY |
| `src/components/PredictionsPanel.tsx` | MODIFY |
| `src/app/page.tsx` | MODIFY |

- **Key implementation details:**
  - Remove duplicate `WebSocket` connections and redundant `/api/matches` fetches from all three components; consume `useMatchLive()`.
  - Keep `LiveNowBanner` always visible as a slim ticker pinned to the live match; main Scoreboard switches to `displayScorecard` during paced replay.
  - `MatchFeedPanel`: use `msg.tournamentId` directly, fix `handleFollowNewSeason` using fresh snapshot return value, add dismissible `replay_truncated` notice, add manual **Retry** button while offline/reconnecting.
  - `PredictionsPanel`: keep Season (default) / This Match toggle, Top 10 + pinned `"You"` row, season-aware `match_reset`, standalone fallback, `krikbuzz-auth-change` + `storage` listeners, and exact prediction/leaderboard API contracts. Add cycle guard on `ball` locking, immediate Innings 2 switch on `innings_end` with break/next-over status note, and `/login` link when signed out.
  - `src/app/page.tsx`: wrap in `MatchLiveProvider`, preserve `<AuthBar />` inside `.top-bar`, remove hardcoded `oversPerInnings={5}`, keep `"ask"` tab placeholder cleanly isolated for `<AskMatchPanel />`.

- **Gate ✅:**
  - [x] Zero duplicate `new WebSocket(` calls in `LiveNowBanner.tsx`, `MatchFeedPanel.tsx`, or `PredictionsPanel.tsx`.
  - [x] Zero hardcoded `ipl-2027-s` synthesis in `MatchFeedPanel.tsx` and zero hardcoded `oversPerInnings={5}` in `src/app/page.tsx`.
  - [x] `npm test`, `npm run typecheck`, `npm run lint` all pass with zero failures (25 files, 140 tests passed).
  - [x] Focused commit referencing M3 created.

---

## M4 — Integration Verification, Problem Log & Phase 1 Checkpoint Push

- **Recommended Model:** **Gemini Hydrogen (High)** — thorough end-to-end verification pass, contract check, documentation update, and clean checkpoint push before starting Phase 2 UI/theme work.
- **Files:**

| File | Action |
| :--- | :--- |
| `docs/problem_faced/008-duplicate-ws-and-reconnect-bugs.md` | CREATE |
| `docs/problem_faced/README.md` | MODIFY |

- **Key implementation details:**
  - Log entry `008` documenting the duplicate WS connections, missing reconnect, stale closures, `WsMatchResetMessage.tournamentId`, StrictMode updater bug, solutions, and trade-offs.
  - Run full system gate (`npm test`, `npm run typecheck`, `npm run lint`, `npm run build`).
  - Confirm `next.config.mjs` is untouched and no secrets/env files are staged.
  - Run smoke check against `npm run dev` (confirm `GET /api/health` returns `{ "status": "ok" }`, single WS per tab, tab switches keep feed warm, reconnect heals cleanly, `<AuthBar />` & Season Leaderboard still work).
  - Push checkpoint branch: `git push -u origin feat/live-and-ui`.

- **Gate ✅:**
  - [x] `npm test` passes (all suites green — 25 files, 140 tests passed).
  - [x] `npm run typecheck` passes.
  - [x] `npm run lint` passes.
  - [x] `npm run build` succeeds (both `next build` and `tsc -p tsconfig.server.json`).
  - [x] `docs/problem_faced/008-*.md` and index updated.
  - [x] Checkpoint pushed to `origin/feat/live-and-ui`.

---

## Summary Table

| # | Milestone | Status | Model | New Files | Modified Files |
| :- | :--- | :--- | :--- | :--- | :--- |
| M1 | Server WS Contract & Heartbeat | ✅ Done | Gemini Helium (High) | — | `hub.ts`, `service.ts`, `service.test.ts`, `hub.test.ts` |
| M2 | Reconnect Helpers & `MatchLiveProvider` | ✅ Done | Gemini Helium (Extra High) | `ws-reconnect.ts`, `MatchLiveProvider.tsx`, `ws-reconnect.test.ts` | — |
| M3 | Rewire Components & Preserve Auth M1 | ✅ Done | Gemini Helium (High) | — | `LiveNowBanner.tsx`, `MatchFeedPanel.tsx`, `PredictionsPanel.tsx`, `page.tsx` |
| M4 | Integration Gate, Log #008 & Checkpoint Push | ✅ Done | Gemini Hydrogen (High) | `008-duplicate-ws-and-reconnect-bugs.md` | `docs/problem_faced/README.md` |

---

## External Tasks & Post-Checkpoint Guide

1. **Before M1 starts:** Approve `npm ci` outside the sandbox (or enable `registry.npmjs.org` in environment allowlist) so `vitest`, `tsc`, `eslint`, and `next` are installed locally.
2. **No new env vars / DB migrations required:** Runs locally with zero `.env` via `MemoryMatchStore` and respects Render Free (`512 MB`) + Supabase Free (`500 MB` / `5 GB/mo`).
3. **After M4 checkpoint push:**
   - Proceed to **Phase 2 (HTML theme demo → M7 UI/UX redesign)**: compare **Stadium Night**, **Classic Broadcast Light**, and **Midnight Teal** across mobile (`360–430px`) and desktop (`≥ 1024px`) 2-column layouts.
   - During merge with VM 1 (`feat/ai-groq-ask`), resolve the single overlapping file `src/app/page.tsx` by importing `AskMatchPanel` and dropping `<AskMatchPanel matchId="demo" />` into the isolated `"ask"` tab slot.
