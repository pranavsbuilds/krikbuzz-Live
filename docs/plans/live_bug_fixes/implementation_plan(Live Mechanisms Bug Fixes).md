# Implementation Plan — Live Mechanisms Bug Fixes (Phase 1, VM 2)

> **Base branch:** `origin/docs/handoffs-and-auth-m1` (`189b77d`, includes merged `feat/auth-m1` at `f30cbfc`)  
> **Working branch:** `feat/live-and-ui`  
> **Scope:** Functional live-mechanism and state-sync bug fixes only. Theme/CSS visual redesign (`M7`) is intentionally deferred to Phase 2 after this plan's checkpoint push and HTML theme selection.

---

## 1. Background

An audit of VM 2's live delivery, WebSocket, replay, and prediction paths against `189b77d` confirmed **4 handoff bugs** and **10 additional bugs** (including 1 cycle-guard edge case inside the newly merged `PredictionsPanel.tsx`):

1. **No WebSocket reconnect in `MatchFeedPanel.tsx`:** `ws.onclose` only calls `setWsStatus("offline")`, leaving the feed permanently dead until a manual page refresh.
2. **3 duplicate `/ws?matchId=demo` sockets per browser tab:** `LiveNowBanner`, `MatchFeedPanel`, and `PredictionsPanel` each open independent sockets; switching tabs unmounts/remounts sockets and drops feed state.
3. **Missing `tournamentId` on `WsMatchResetMessage`:** `src/server/modules/ws/hub.ts` and `src/server/modules/simulator/service.ts` omit `tournamentId`, forcing `MatchFeedPanel.tsx` to hardcode `` `ipl-2027-s${seasonNumber}` ``.
4. **Hardcoded `oversPerInnings={5}` in `src/app/page.tsx`:** Ignores `oversPerInnings` already returned by `GET /api/matches`.
5. **Stale `season` closure in `handleFollowNewSeason` (`MatchFeedPanel.tsx`):** Reads the pre-fetch `season` state after `await fetchSnapshot()`, causing "Follow New Season" to fall back to `mode: "watch"` with an empty queue.
6. **Stale `currentLive` closure on `connected` anchoring & wrong initial status label (`MatchFeedPanel.tsx`):** Fresh visitors are never anchored to `watchedCycle` if the initial snapshot failed or changed before reconnect, and initial header always showed `"Live"` even during `innings_break` or `completed`.
7. **Intentional socket close races with reconnect:** Closing an old socket inside `connectSocket` without detaching handlers / checking socket identity risks spurious reconnect loops and `"offline"` flashes.
8. **Missing `innings_end` / `new_innings` transitions:** `MatchFeedPanel.tsx` handles neither event (leaving header `"Live"` during break and failing to reset scoreboard on Innings 2); `PredictionsPanel.tsx` does not switch to Innings 2 immediately on `innings_end`.
9. **Ignored `replay_truncated` frames:** Client ignores `replay_truncated`, risking silent sequence gaps if an unscoped fallback replay ever truncates.
10. **Side effects inside React state updaters (`MatchFeedPanel.tsx`):** Paced 1 ball/s replay and Skip-to-End call `setBalls(...)` inside `setReplay(...)`, double-executing under React 19 Strict Mode.
11. **Duplicate `/api/matches` fetch & missing cycle guard in `PredictionsPanel.tsx`:** `PredictionsPanel` fetches `/api/matches` separately from the feed, marks `startedOvers` on `ball` events without verifying `msg.cycle === currentCycle`, has no status note for `innings_break` / pre-over pause, and has a plain-text sign-in note with no link to `/login`.
12. **Replay scoreboard mismatch:** During 1 ball/s paced replay of an ended match, the main scoreboard keeps showing the *live* match's score instead of the replayed match's running score.
13. **No server-side WS dead-socket cleanup (`MatchWsHub`):** Idle sockets dropped silently by Render Free proxies stay open in `liveClients` until write failure.
14. **No `online` / `visibilitychange` recovery or manual Retry control:** Returning mobile users wait out timers or stay offline without an immediate reconnect path.

### External Dependencies & Tier Check
- **Database / Supabase Free:** Zero schema changes, zero migrations, zero RLS changes. Keeps continuous `SIM_IDLE_TIMEOUT_MS=0` and `TOURNAMENT_RETENTION_COUNT=1150`.
- **Hosting / Render Free (`512 MB` RAM):** Zero new runtime dependencies, zero `next.config.mjs` changes, and **66% fewer WS connections per browser tab** (3 → 1).
- **Network / Egress (`5 GB/mo`):** Brand-new visitors remain **live-only** (no `?since=0`, no extra REST ball fetch on first load). Returning fans use cycle-scoped `/ws?matchId=demo&cycle=<C>&since=<X>`.
- **Local environment prerequisite:** `node_modules` must be installed (`npm ci` with `registry.npmjs.org` access) so `vitest`, `tsc`, `eslint`, and `next build` gates execute cleanly.

### Removals vs. Fixes vs. New Features
- **Removals:** Duplicate WebSocket connections inside `LiveNowBanner`, `MatchFeedPanel`, and `PredictionsPanel`; hardcoded `ipl-2027-s${seasonNumber}` synthesis; hardcoded `oversPerInnings={5}` prop; duplicate `/api/matches` fetches across banner/feed/predictions; `setBalls` side effects inside `setReplay` state updaters.
- **Fixes:** All 14 bugs listed above while strictly preserving every merged `feat/auth-m1` behavior (VM 2 handoff Section 3a).
- **New Features (Minimal Functional Plumbing):** Shared `MatchLiveProvider`, pure `ws-reconnect.ts` helpers, optional 30s `.unref()` WS heartbeat in `MatchWsHub`, dismissible `replay_truncated` notice, manual **Retry** button while offline, replayed-match running scorecard derivation, and `/login` link on signed-out predictions prompt.

---

## 2. Core Model

```text
                        ┌───────────────────────────────────────┐
                        │  Single Server (Express + ws + Sim)   │
                        │  - SimulatorService:                  │
                        │    • emits match_reset.tournamentId   │
                        │    • keeps dual leaderboard_update    │
                        │  - MatchWsHub:                        │
                        │    • 30s .unref() ping/pong cleanup   │
                        │    • 4-case cycle-scoped watch_state  │
                        │    • keeps Auth M1 leaderboard fields │
                        └───────────────────┬───────────────────┘
                                            │ 1 WS / browser tab
                                            │ /ws?matchId=demo[&cycle=C&since=X]
                                            ▼
                  ┌──────────────────────────────────────────────────┐
                  │         MatchLiveProvider (src/app/page.tsx)     │
                  │  - Owns single socket across ALL 4 tab switches  │
                  │  - Exp backoff 1s→2s→4s→8s→15s (+jitter)         │
                  │  - online / visibilitychange + manual Retry      │
                  │  - Generation guard on intentional close         │
                  │  - Snapshot loader returning fresh {match,season}│
                  │  - StrictMode-safe 1 ball/s replay ticker        │
                  │  - Pub/sub event bus: subscribeEvents(fn)        │
                  │  - Warm state: liveMatch, season, upcoming,      │
                  │    balls, prefs, watchState, replay, wsStatus,   │
                  │    replayTruncatedNotice, displayScorecard       │
                  └──┬──────────────────┬─────────────────────────┬──┘
                     │                  │                         │
                     ▼                  ▼                         ▼
         ┌─────────────────┐ ┌────────────────────┐ ┌───────────────────────────┐
         │  LiveNowBanner  │ │   MatchFeedPanel   │ │     PredictionsPanel      │
         │ Slim ticker     │ │ QueueBar + feed +  │ │ Dynamic oversPerInnings   │
         │ always pinned   │ │ watch_state cards +│ │ Cycle-guarded ball locks  │
         │ to LIVE match   │ │ replay controls +  │ │ Inn 2 on innings_end      │
         │ score           │ │ Retry/trunc notice │ │ Preserves ALL Auth M1     │
         └─────────────────┘ └────────────────────┘ │ Season/Match Top 10 logic │
                                                    └───────────────────────────┘
         Header preserves <AuthBar /> | "ask" tab preserves slot for <AskMatchPanel />
```

---

## 3. What Is Being Removed

| Location | Removed Item | Replacement |
| :--- | :--- | :--- |
| `src/components/LiveNowBanner.tsx` | Independent `WebSocket` connection & `/api/matches` polling loop | Reads `liveMatch` & `wsStatus` from `MatchLiveProvider` |
| `src/components/MatchFeedPanel.tsx` | Component-local `WebSocket`, `fetchSnapshot`, replay interval, and `` `ipl-2027-s${seasonNumber}` `` fallback | Reads from `MatchLiveProvider` and reads `msg.tournamentId` directly |
| `src/components/MatchFeedPanel.tsx` | `setBalls(...)` calls inside `setReplay((prev) => ...)` state updaters | Pure replay advancement outside updater via `MatchLiveProvider` ref + interval |
| `src/components/PredictionsPanel.tsx` | Independent `WebSocket` connection & separate `GET /api/matches` fetch | Subscribes to `MatchLiveProvider.subscribeEvents` and reads match metadata from context |
| `src/app/page.tsx` | Hardcoded `oversPerInnings={5}` prop and local `header` state callback wiring | Wraps shell in `MatchLiveProvider`; reads `liveMatch.oversPerInnings` and `headerState` |

---

## 4. Proposed Changes

### 4.1 `src/server/modules/ws/hub.ts` *(MODIFY)*
- Add `tournamentId: string | null;` to `WsMatchResetMessage`.
- **Preserve** `WsLeaderboardUpdateMessage` optional fields added by `feat/auth-m1`: `scope?: "season" | "match"`, `tournamentId?: string | null`, and `matchLeaderboard?: LeaderboardEntry[]`.
- Add `heartbeatIntervalMs?: number` to `MatchWsHubOptions` (default `30_000`; `0` disables).
- Track liveness with `WeakMap<WebSocket, boolean>` initialized `true` on connection and refreshed on `socket.on("pong")`.
- Start an `.unref()` `setInterval` in `attach(server)` that terminates any socket with `alive === false`, otherwise marks `false` and calls `client.ping()`.
- Clear the interval in `stopHeartbeat()` called from both `wss.on("close")` and `hub.close()`.

### 4.2 `src/server/modules/simulator/service.ts` *(MODIFY)*
- In tournament rollover `match_reset` event (`preEvents.push(...)`), add `tournamentId: preview.tournamentId`.
- In standalone fallback `match_reset` event, add `tournamentId: null`.
- **Preserve** the entire `lastSettledOver` post-commit block fetching both `getSeasonLeaderboard` (excluding `"standalone"`) and `getLeaderboard` and broadcasting both inside `leaderboard_update`.

### 4.3 `src/lib/ws-reconnect.ts` *(CREATE)*
Pure, zero-dependency, unit-testable helpers:
- `BACKOFF_STEPS_MS = [1000, 2000, 4000, 8000, 15000]`.
- `computeReconnectDelayMs(attempt: number, rng?: () => number): number` — exponential backoff capped at `15_000 ms` with deterministic-injectable `±20%` jitter.
- `deriveHeaderStatus(status: string | undefined, isReplaying: boolean): { statusLabel: string; isLiveBadge: boolean }` — maps `"live"` → `Live` (`true`), `"innings_break"` → `Innings Break` (`false`), `"completed"` → `Finished` (`false`), replay → `Replay 1/s` (`false`).
- `buildWsQueryParams(matchId: string, prefs: WatchPrefs): URLSearchParams` — omits `since` & `cycle` for fresh visitors (`watchedCycle === null`), sends `cycle` + `since` for returning fans (never sends unscoped `since=0`).
- `computeReplayScorecard(queue: FeedBall[], uptoIndex: number): ScorecardSnapshot` — computes running runs/wickets/legalBalls/overs/CRR for the replayed match's current innings up to the currently revealed ball index.

### 4.4 `src/components/MatchLiveProvider.tsx` *(CREATE)*
Single client context provider owning the tab's sole WebSocket and live match state:
- **Socket lifecycle:**
  - Uses a `socketGenRef` generation counter; closing an old socket detaches `onopen`/`onmessage`/`onclose`/`onerror` before calling `ws.close()` so intentional closes never trigger backoff or flash `"offline"`.
  - On unexpected close: transitions `wsStatus` to `"reconnecting"` (or `"offline"` after attempt 1+), schedules reconnect via `computeReconnectDelayMs(attempt)`.
  - On reconnect open: resets attempt counter to `0`, sets `wsStatus = "open"`, and refetches `/api/matches` + `/api/tournament` to heal missed state changes during `innings_break` / `completed` / rollover.
  - Listeners for `window` `"online"` and `document` `"visibilitychange"` (when `visibilityState === "visible"`) immediately cancel pending backoff timers and reconnect if socket is not `OPEN`/`CONNECTING`.
  - Exposes `retryConnection()` for the manual **Retry** button.
- **Snapshot loading:**
  - `fetchSnapshot()` returns `{ match, season, upcoming }` directly from the resolved response (also updating React state and refs), fixing the stale `season` closure in `handleFollowNewSeason`.
- **Event handling (`ws.onmessage`):**
  - `connected`: anchors fresh visitors (`prefsRef.current.watchedCycle === null`) using `liveMatchRef.current` (or triggers `fetchSnapshot()` if still null) and sets status via `deriveHeaderStatus`.
  - `ball`: enforces cycle match (`p.watchedCycle === null || ball.cycle === p.watchedCycle`), deduplicates by `seq`, advances `prefs.lastSeq`, caps live feed at `80` balls, updates live match scorecard & header.
  - `commentary`: updates matching `seq` (checking `cycle` when present).
  - `innings_end`: sets `liveMatch.status = "innings_break"` and updates header status to `"Innings Break"`.
  - `new_innings`: sets `liveMatch.status = "live"`, `currentInnings = 2`, resets live scorecard to `0/0 (0.0)` with `target`.
  - `match_end`: updates `frozenBanner` (when `mode === "watch"` or `isFinal`), sets status `"Finished"` / `"Season Ended"`, and calls `fetchSnapshot()`.
  - `match_reset`: reads `msg.tournamentId` directly (falling back to `liveMatchRef.current?.tournament?.id ?? null` only if missing), runs `advanceOnMatchReset`, clears replay cleanly if `decision.switched`, updates `frozenBanner` otherwise, and refetches snapshot.
  - `replay_truncated`: advances `prefs.lastSeq` to `Math.max(prefs.lastSeq, msg.skippedToSeq)` and sets a dismissible `replayTruncatedNotice` message without stalling the feed.
  - Dispatches every parsed `WsMatchEvent` to registered `subscribeEvents` listeners so `PredictionsPanel` stays synced on the exact same socket.
- **StrictMode-safe 1 ball/s paced replay:**
  - Keeps `replayRef` synchronized alongside React state; the `setInterval(..., 1000)` callback reads `replayRef.current` and calls `setBalls(...)` and `setReplay(...)` as sibling updates (never nested inside a state updater). Same for `handleSkipReplayToEnd`.
  - Cleanly clears interval on pause, completion, `handleWatchLive`, `handleFollowNewSeason`, queued `match_reset` switch, and unmount.
  - Exposes `displayScorecard` and `headerState`: shows the replayed match's running scorecard (via `computeReplayScorecard`) on the main Scoreboard card while replay is active; switches back cleanly on `"Watch Live"`.

### 4.5 `src/components/LiveNowBanner.tsx` *(MODIFY)*
- Remove its own `fetch` and `WebSocket` logic completely.
- Consume `liveMatch` and `wsStatus` from `useMatchLive()`.
- Stay **always visible** as a slim ticker strip pinned to the **currently live match** (even while the main scoreboard displays a paced replay or ended watched match).

### 4.6 `src/components/MatchFeedPanel.tsx` *(MODIFY)*
- Remove its own `WebSocket`, `fetchSnapshot`, and replay timer logic.
- Consume state and actions from `useMatchLive()`.
- Add dismissible **`replay_truncated`** notice banner (with close button).
- Add clear offline/reconnecting status label and manual **Retry** button (`retryConnection()`).
- Keep all existing `TournamentQueueBar`, `watch_state` cards (`match_ended_same_tournament`, `tournament_ended`, `expired`), `frozenBanner`, replay controls, and ball-by-ball feed markup functionally intact (visual redesign deferred to Phase 2).

### 4.7 `src/components/PredictionsPanel.tsx` *(MODIFY)*
- Remove its own `WebSocket` connection and redundant `fetch("/api/matches")` call.
- Consume `liveMatch` (`cycle`, `status`, `currentInnings`, `oversPerInnings`, `tournament`), `wsStatus`, and `subscribeEvents` from `useMatchLive()` (falling back safely to optional `oversPerInnings` prop if not yet loaded).
- **Preserve ALL `feat/auth-m1` Section 3a features unchanged:**
  - **Season (default)** / **This Match** scope toggle
  - Top 10 cap + highlighted `"You"` row (in-place or pinned below `···` if rank > 10)
  - Season-aware `match_reset` (preserves `seasonState` within same season, resets on new season, refreshes if previous season unknown — prefers `msg.tournamentId` with `msg.seasonNumber` fallback)
  - Standalone match fallback routing
  - `krikbuzz-auth-change` + `storage` listeners clearing cached token/picks on sign-out
  - `GET /api/matches/:id/leaderboard?scope=season|match` with optional `Authorization: Bearer <token>`
  - `GET/POST/PUT /api/matches/:id/predictions` request serialization queue
- **Bug fixes inside `PredictionsPanel.tsx`:**
  - Guard `ball` event over-locking with `msg.cycle === activeCycleRef.current`.
  - Handle `innings_end` immediately by setting `innings = 2` and displaying break status note (`"Innings break — Over 1 open now"`).
  - Show clean `"Next over starting shortly"` / `"Match finished — waiting for next match"` status text based on `liveMatch.status` (no extra WS pause event).
  - Update signed-out prompt to include a `<Link href="/login">Sign in</Link>` link (no inline auth form).
  - Refetch predictions/leaderboards when `wsStatus` transitions back to `"open"` after a reconnect.

### 4.8 `src/app/page.tsx` *(MODIFY)*
- Wrap shell inside `<MatchLiveProvider matchId="demo">`.
- Keep `<AuthBar />` inside `.top-bar` exactly as merged by `feat/auth-m1`.
- Keep the slim `<LiveNowBanner />` directly below `.top-bar` and above the main Scoreboard card.
- Render main Scoreboard from `headerState` & `displayScorecard` (live normally; replayed running score during paced replay).
- Pass dynamic `oversPerInnings` from `liveMatch?.oversPerInnings` (remove hardcoded `5`).
- Keep the `"ask"` tab placeholder cleanly isolated in its own branch so VM 1's `<AskMatchPanel matchId="demo" />` drops straight in on merge.

### 4.9 Tests *(CREATE / MODIFY)*
- `tests/simulator/service.test.ts` *(MODIFY)* — assert `tournamentId: "ipl-2027-s2"` on tournament rollover `match_reset` and `tournamentId: null` on standalone fallback.
- `tests/ws/hub.test.ts` *(MODIFY)* — add heartbeat test verifying unresponsive sockets (`autoPong: false`) are terminated while healthy sockets stay open, plus verify `match_reset` / `leaderboard_update` contract fields stay intact.
- `tests/ui/ws-reconnect.test.ts` *(CREATE)* — unit tests covering `computeReconnectDelayMs` backoff/cap/jitter, `deriveHeaderStatus`, `buildWsQueryParams` (never sends unscoped `since=0`), `computeReplayScorecard`, and `advanceOnMatchReset` with `tournamentId`.

### 4.10 Documentation *(CREATE / MODIFY)*
- `docs/problem_faced/008-duplicate-ws-and-reconnect-bugs.md` *(CREATE)* — log the duplicate-WS, missing-reconnect, stale-closure, and StrictMode updater problems, root causes, solutions, and trade-offs.
- `docs/problem_faced/README.md` *(MODIFY)* — add row `008` to the index table.

---

## 5. New Database Schema, Migrations, RLS Policies & Storage Buckets

None. All fixes operate on existing REST/WebSocket contracts, in-memory client state, and existing `MatchStore` queries (`getSeasonLeaderboard`, `getLeaderboard`, `getCycleBalls`, `getFixtureByCycle`, `getTournamentById`).

---

## 6. File Change Summary

| File | Action | What Changes |
| :--- | :--- | :--- |
| `src/server/modules/ws/hub.ts` | MODIFY | Add `tournamentId: string \| null` to `WsMatchResetMessage`; add 30s `.unref()` ping/pong heartbeat cleanup; preserve `WsLeaderboardUpdateMessage` Auth M1 fields |
| `src/server/modules/simulator/service.ts` | MODIFY | Emit `tournamentId` on tournament and standalone `match_reset`; preserve dual `leaderboard_update` broadcast |
| `src/lib/ws-reconnect.ts` | CREATE | Pure helpers for backoff/jitter, header status derivation, WS query params (no `?since=0`), and replay running scorecard |
| `src/components/MatchLiveProvider.tsx` | CREATE | Single shared WS provider across all tabs with reconnect, `online`/`visibilitychange`, `subscribeEvents`, fresh snapshot return, `innings_end`/`new_innings`, `replay_truncated`, StrictMode-safe replay ticker |
| `src/components/LiveNowBanner.tsx` | MODIFY | Consume `MatchLiveProvider`; remove duplicate WS and fetch loop; stay pinned to live match |
| `src/components/MatchFeedPanel.tsx` | MODIFY | Consume `MatchLiveProvider`; read `msg.tournamentId`; add dismissible `replay_truncated` notice + manual Retry button; remove nested `setBalls` updater |
| `src/components/PredictionsPanel.tsx` | MODIFY | Consume `MatchLiveProvider`; remove duplicate WS and `/api/matches` fetch; cycle-guard `ball` lock; switch to Inn 2 on `innings_end`; `/login` link; preserve all Auth M1 leaderboard & auth-sync behaviors |
| `src/app/page.tsx` | MODIFY | Wrap in `MatchLiveProvider`; remove hardcoded `oversPerInnings={5}`; keep `<AuthBar />` and isolated `"ask"` tab slot for `<AskMatchPanel />` |
| `tests/simulator/service.test.ts` | MODIFY | Assert `tournamentId` on tournament and standalone `match_reset` |
| `tests/ws/hub.test.ts` | MODIFY | Add heartbeat cleanup test; verify Auth M1 leaderboard fields remain intact |
| `tests/ui/ws-reconnect.test.ts` | CREATE | Unit tests for reconnect backoff, status mapping, query builder, replay scorecard |
| `docs/problem_faced/008-duplicate-ws-and-reconnect-bugs.md` | CREATE | Problem log entry #008 |
| `docs/problem_faced/README.md` | MODIFY | Index row for #008 |

---

## 7. Verification Checklist

1. **Single socket per tab:** Open browser DevTools Network → WS on `/` — confirm exactly **1** `/ws?matchId=demo` connection opens and stays open when switching across `Live Feed`, `Predict`, `Fan Chat`, and `Ask AI`.
2. **Fresh visitor safety:** Confirm initial WS URL omits `since` and `cycle` (never `?since=0`). Reloading as a returning fan sends `cycle=<C>&since=<X>`.
3. **Drop & reconnect recovery:** Stop/restart server or toggle DevTools Offline → Online — confirm `MatchLiveProvider` transitions to `reconnecting`/`offline`, shows manual **Retry**, reconnects automatically with backoff on recovery (and immediately on `online` / tab visibility), refetches `/api/matches` + `/api/tournament`, and resumes gapless deliveries.
4. **Heartbeat cleanup:** Verify `tests/ws/hub.test.ts` heartbeat test terminates an unresponsive client (`autoPong: false`) while keeping a healthy client connected, and `hub.close()` clears the timer cleanly.
5. **`match_reset` `tournamentId` & season-aware predictions:** Simulate rollover across fixtures in the same season vs. new season — confirm `match_reset` carries exact `tournamentId`, `MatchFeedPanel` never synthesizes `ipl-2027-s*`, and `PredictionsPanel` preserves `seasonState` within the same season and resets on a new season.
6. **`innings_break` & `new_innings`:** Verify header flips to `Innings Break`, `PredictionsPanel` immediately switches to Innings 2 with break status note, and `new_innings` resets live scoreboard to `0/0 (0.0)` with target.
7. **Paced 1 ball/s replay & live ticker:** Start replay on a completed match — confirm main Scoreboard tracks the replayed match's running score while slim `LiveNowBanner` stays pinned to the live match, `Pause`/`Resume`/`Skip to End` work cleanly with zero React Strict Mode double-entries, and `"Watch Live"` cancels the interval immediately.
8. **`handleFollowNewSeason` stale-closure fix:** Trigger `watch_state` (`tournament_ended`) and click **Follow New Season** — confirm `prefs.mode === "tournament"` with the new season's remaining fixtures queued.
9. **`replay_truncated` handling:** Confirm receiving `replay_truncated` displays a dismissible notice, advances `lastSeq` to `skippedToSeq`, and continues live updates without freezing.
10. **Auth M1 preservation:** Confirm `<AuthBar />` stays in `.top-bar`, signing out dispatches `krikbuzz-auth-change` and clears `PredictionsPanel` picks immediately, **Season (default) / This Match** toggle and Top 10 + pinned `"You"` row work, and signed-out fans see the `/login` link.
11. **Full system gate before checkpoint push:** `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build` all pass with zero failures.
