# 008 — Duplicate WebSocket Connections, Missing Reconnect, and Async State Races

## 1. Problem Faced
While auditing VM 2's live match mechanisms on `feat/live-and-ui` (post `feat/auth-m1` merge at `189b77d`), four handoff bugs and ten additional live-state/race issues were found:
- Every browser tab opened **3 independent `/ws?matchId=demo` connections** (`LiveNowBanner`, `MatchFeedPanel`, and `PredictionsPanel`), tripling connection load on Render Free (`512 MB` RAM) and dropping feed state on tab switches.
- `MatchFeedPanel` had **no reconnect logic** in `ws.onclose` — a dropped socket stayed permanently `"offline"` until manual page refresh.
- `WsMatchResetMessage` omitted `tournamentId`, forcing `MatchFeedPanel` to hardcode `` `ipl-2027-s${seasonNumber}` ``; `src/app/page.tsx` also hardcoded `oversPerInnings={5}`.
- `MatchFeedPanel` had stale-closure bugs (`handleFollowNewSeason` read pre-fetch `season`, `connected` anchoring read initial `currentLive`), missed `innings_end`/`new_innings`/`replay_truncated`, and executed `setBalls` inside `setReplay` state updaters (double-invoking under React 19 Strict Mode).
- `PredictionsPanel` duplicated `/api/matches` fetches, lacked a `cycle` guard on `ball` over-locking, missed immediate `innings_end` switch, and could repopulate picks if an in-flight predictions fetch resolved after sign-out.
- Server-side `MatchWsHub` had no ping/pong heartbeat to reap half-open sockets dropped silently by Render proxies.

## 2. Root Cause
- Live socket ownership and snapshot fetching evolved independently inside each UI component instead of a single tab-scoped provider above the tabs.
- `MatchWsHub` lacked an explicit `tournamentId` field on `match_reset` and had no periodic liveness sweep.
- Asynchronous `fetch`, `WebSocket`, and `setInterval` lifecycles lived directly inside React components without generation guards, phase-rank freshness checks, or token-match guards on in-flight responses.

## 3. Solution
- **Server (`M1`, commit `8adb669`):**
  - Added `tournamentId: string | null` to `WsMatchResetMessage` and emitted it in `SimulatorService.stepMatch` (tournament rollover + standalone `null` fallback), preserving `feat/auth-m1` `WsLeaderboardUpdateMessage` optional fields and dual season/match `leaderboard_update` broadcast.
  - Added an optional `.unref()` ping/pong heartbeat interval (`heartbeatIntervalMs`, default `30_000`) to `MatchWsHub`, skipping non-`OPEN` sockets and clearing the timer on `wss`/`hub` close.
- **Pure Helpers & Shared Provider (`M2`, commits `7d0249a`, `37ed1b3`, `1c3d635`, `466d4ef`):**
  - Extracted `src/lib/ws-reconnect.ts` (`computeReconnectDelayMs` `1s→2s→4s→8s→15s` with single-call `±20%` jitter, `deriveHeaderStatus`, `buildWsQueryParams` never sending unscoped `?since=0`, `computeReplayScorecard`, `matchPhaseRank`, and `isStaleMatchSnapshot`).
  - Built `src/components/MatchLiveProvider.tsx` owning **1 WS connection per tab** across all 4 tabs, generation-guarded close, `preserveOffline` anti-flicker backoff, `online`/`visibilitychange` recovery, `Promise.allSettled` partial-failure isolation, `followSeason` ID check, `replay_truncated` dismissible notice, StrictMode-safe 1 ball/s replay ticker, and a `subscribeEvents` fan-out bus.
  - Pruned `MatchLiveProvider.tsx` from `1,197` down to `766` lines (`-36%`) by reusing server `import type` shapes and shared helpers.
- **Component Rewiring (`M3`, commit `a03eb9c`):**
  - Rewired `LiveNowBanner`, `MatchFeedPanel`, `PredictionsPanel`, and `page.tsx` onto `MatchLiveProvider` (**net `-924` lines** across those 4 files), preserving all `feat/auth-m1` behaviors (`<AuthBar />`, Season/This Match Top 10 leaderboard, `krikbuzz-auth-change`/`storage` listeners) and VM 1's isolated `"ask"` tab slot.
  - Added `tokenRef` guard in `PredictionsPanel.fetchUserPredictions` to drop responses resolving after sign-out.

## 4. Trade-Offs
- **No `jsdom` / React Testing Library added:** Kept `devDependencies` lean without installing a DOM test harness. Pure reconnect, query, replay-scorecard, and phase-freshness rules are unit-tested in Vitest; stateful React/WS lifecycles are verified via live smoke testing and code review (with follow-up visual checks in Phase 2).
- **Live-only initial feed:** Brand-new visitors still omit `since`/`cycle` and wait up to `2.5 s` for the next live delivery rather than firing an extra REST ball history call on load, preserving Supabase Free egress budgets.
- **Single-file `MatchLiveProvider.tsx` size (`766` lines):** Stopped pruning at `766` lines rather than forcing cramped one-liners or premature micro-modules; net diff across Phase 1 remains cleaner and drastically smaller in `MatchFeedPanel` (`987 → 284`) and `LiveNowBanner` (`218 → 82`).
- **Pre-over pause text without extra WS event:** Stayed strictly within VM 2 file ownership by displaying clean phase status text (`"Innings break — Over 1 open now"`, `"Next over starting shortly"`) rather than editing `src/server/modules/matches/index.ts` or emitting extra WS frames.

## 5. References
- Files: `src/server/modules/ws/hub.ts`, `src/server/modules/simulator/service.ts`, `src/lib/ws-reconnect.ts`, `src/components/MatchLiveProvider.tsx`, `src/components/{LiveNowBanner,MatchFeedPanel,PredictionsPanel}.tsx`, `src/app/page.tsx`
- Tests: `tests/ws/hub.test.ts`, `tests/simulator/service.test.ts`, `tests/ui/ws-reconnect.test.ts`
- Plan & Milestones: `docs/plans/live_bug_fixes/`
- Commits: `8adb669` (M1), `7d0249a` (M2), `37ed1b3` / `1c3d635` (review fixes), `466d4ef` (prune), `a03eb9c` (M3)
