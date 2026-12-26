# Handoff — VM 2 (Pro Account #2): Live Mechanisms Fix/Plan + UI/UX Design

Welcome to **Krikbuzz Live** — a real-time cricket match centre built for India AI Open (Round 2). This handoff is fully self-contained and requires **zero secrets, zero database setup, and zero API keys**.

---

## 1. Zero-Secrets Local Setup (Start Here)

```bash
git clone https://github.com/pranavsbuilds/krikbuzz-Live.git
cd krikbuzz-Live
git fetch --all --prune
git checkout -b feat/live-and-ui origin/docs/handoffs-and-auth-m1
npm ci
npm run dev
```

*(Base branch is **`origin/docs/handoffs-and-auth-m1`**, which includes `origin/main` at `7af7042` plus the team handoffs and refactored Auth M1 docs. If the repo is already cloned, just run `git fetch --all --prune` and `git checkout -b feat/live-and-ui origin/docs/handoffs-and-auth-m1`.)*

**Why no `.env` or secrets are required:**
- When `SUPABASE_DATABASE_URL` and `DATABASE_URL` are unset in development (`NODE_ENV !== "production"`), `src/server/server.ts` automatically boots **`MemoryMatchStore`**, seeds a live 8-team IPL 2027 knockout tournament (`demo` match starting live in the Final with QF/SF pre-simulated), and starts ticking **1 ball every 2.5 seconds** on `http://localhost:3000`.
- Without `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY`, commentary automatically uses crisp deterministic grounded templates (`src/server/modules/ai/templates.ts`).
- Do **not** create or commit any `.env` files, secrets, or hardcoded keys.
- Quick health check: `GET http://localhost:3000/api/health` → `{ "status": "ok" }`.
- Baseline check before editing:
  ```bash
  npm run typecheck
  npm run lint
  npm test
  npm run build
  ```

---

## 2. Architecture & Project Constraints

**Stack:** Single-service modular monolith — **Next.js 15 (App Router, React 19)** + **Express 5** + **TypeScript** + **`ws`** + **PostgreSQL** (`MemoryMatchStore` locally when DB env is unset).  
**Production target (read so you don't break it):**
- **Render Free (`512 MB` RAM)** via multi-stage `Dockerfile` (`npm prune --omit=dev`).
  - **NEVER** recreate `next.config.ts` — keep `next.config.mjs` (`docs/problem_faced/007-render-next-config-ts-oom-runtime.md`).
  - **NEVER** import `devDependencies` at runtime.
- **Supabase Free (`500 MB` DB storage, `5 GB/month` egress)** with continuous 24/7 ticking (`SIM_IDLE_TIMEOUT_MS=0`) and tournament-based retention (`TOURNAMENT_RETENTION_COUNT=1150` — keeps ~17 days of completed seasons, then prunes oldest completed season atomically on new-season rollover; `matches.last_seq` never resets).
- **Replay safety (`MAX_REPLAY_BALLS=500`):**
  - **NEVER** send `&since=0` from browser UI code.
  - Brand-new clients connect live-only to `/ws?matchId=demo` (omitting `since`) and load initial scorecard via `GET /api/matches`.
  - Returning fans send `/ws?matchId=demo&cycle=<C>&since=<X>` and handle `watch_state` (`match_ended_same_tournament`, `tournament_ended`, `expired`).
- **`GET /api/health`:** Must stay unauthenticated, return `{ "status": "ok" }`, and **never** call `onActivity`.

### Key Files to Read First
| File | What It Does |
| :--- | :--- |
| `AGENTS.md` | Mandatory milestone-gated test/commit workflow & `docs/problem_faced/` logging rule |
| `ARCHITECTURE.md` | Overall system diagram, data model, replay & retention trade-offs |
| `docs/problem_faced/005-unbounded-replay-and-tournament-retention.md` | Why replay is cycle-scoped and capped at 500 |
| `docs/problem_faced/007-render-next-config-ts-oom-runtime.md` | Why `next.config.mjs` must stay plain JS |
| `src/server/server.ts` | Unified HTTP + WS + Next.js + `DemoSimulatorLoop` entrypoint |
| `src/server/modules/ws/hub.ts` | WebSocket hub (`replay-before-live` buffer, 4-case `cycle`-scoped `watch_state`) |
| `src/server/modules/simulator/loop.ts` & `service.ts` | 2.5s tick loop, `preOverPauseTicks`, tournament rollover, WS broadcasts |
| `src/lib/watch-prefs.ts` | Client `localStorage` state for Watch / Follow Tournament / Queue |
| `src/app/page.tsx` & `src/app/globals.css` | Main 4-tab mobile-first UI shell & styles |
| `src/components/LiveNowBanner.tsx` | Persistent live-match banner (currently opens its own WS) |
| `src/components/MatchFeedPanel.tsx` | Feed, Watch/Queue controls, `watch_state` cards, 1 ball/s paced replay |
| `src/components/TournamentQueueBar.tsx` | Active season bracket + Follow/Queue toggles + next 5 upcoming seasons |
| `src/components/PredictionsPanel.tsx` | Over predictions (`0-5` / `6-10` / `11+`), lock handling, leaderboard |

---

## 3. Parallel Team Boundaries (Do NOT Edit Other VMs' Files)

Three branches are running in parallel:
- **Local (`feat/auth-m1`):** Auth API, Postgres user store, `/login`, `/signup`, `/accept-invite`, `/admin`, `AuthBar.tsx`.
- **VM 1 (`feat/ai-groq-ask`):** Groq commentary (`M6a`), Ask the Match API (`M6b`), `AskMatchPanel.tsx`, `.env.example`, `render.yaml`.
- **VM 2 (`feat/live-and-ui` — YOU):** Live mechanisms audit/fixes + UI/UX polish (`M7`).

**You OWN:**
- `src/server/modules/ws/hub.ts` (and `src/server/modules/ws/index.ts`)
- `src/server/modules/simulator/*` (do NOT break `KeyedMutex` export or `SimulatorService` public API used by Auth/Tests)
- `src/lib/watch-prefs.ts` + new shared WS client hook/provider (e.g., `src/lib/use-match-ws.ts` or `src/components/MatchLiveProvider.tsx`)
- `src/app/globals.css`, `src/app/layout.tsx`
- `src/components/{LiveNowBanner,MatchFeedPanel,PredictionsPanel,TournamentQueueBar}.tsx`
- `src/app/page.tsx` (keep clean placeholder slots in header for `<AuthBar />` and in `"ask"` tab for `<AskMatchPanel />`)
- `tests/ws/*`, `tests/simulator/*`, `tests/ui/*` (plus any new live/UI unit tests)
- `docs/plans/live_and_ui/` (optional — save your live-fix audit/plan here if helpful)

**Do NOT touch:**
- `src/server/modules/auth/*` (Local)
- `src/server/modules/ai/*` (VM 1)
- `src/server/db/*` (Local)
- `src/server/index.ts` (Local & VM 1 mount routers here)
- `src/app/{login,signup,accept-invite,admin}/page.tsx`, `src/components/AuthBar.tsx` (Local)
- `src/components/AskMatchPanel.tsx` (VM 1)
- `.env.example`, `render.yaml`, `Dockerfile`, `next.config.mjs`

**Important contract to preserve in `PredictionsPanel.tsx`:**
- Keep reading `window.localStorage.getItem("krikbuzz_token")` and calling `GET/POST/PUT /api/matches/:id/predictions` + `GET /api/matches/:id/leaderboard` unchanged — it will connect automatically when Local's Auth branch merges.

---

## 3a. Already Merged on Base Branch (`feat/auth-m1` -> `docs/handoffs-and-auth-m1`)

Before you start `feat/live-and-ui`, **`feat/auth-m1` (`M1` Auth + Season-Wide Leaderboard)** has already been merged into `docs/handoffs-and-auth-m1`. Several files in or adjacent to your scope were updated — **do not overwrite or revert these changes**:

| File | Why It Changed | What VM 2 Must Preserve |
| :--- | :--- | :--- |
| `src/app/page.tsx` | Mounted `<AuthBar />` inside `.top-bar` | Keep `<AuthBar />` in the header when polishing layout/UI |
| `src/server/modules/ws/hub.ts` | Extended `WsLeaderboardUpdateMessage` with optional `scope`, `tournamentId`, and `matchLeaderboard` so season and single-match leaderboards update live on over settlement | Preserve these optional fields on `WsLeaderboardUpdateMessage` when adding `tournamentId` to `WsMatchResetMessage` |
| `src/server/modules/simulator/service.ts` | Updated `lastSettledOver` post-commit block to fetch both `getSeasonLeaderboard` (excluding `"standalone"`) and `getLeaderboard`, broadcasting both in `leaderboard_update` | Keep this `leaderboard_update` broadcast intact when updating `match_reset` |
| `src/components/PredictionsPanel.tsx` | Added **Season (default)** / **This Match** toggle; Top 10 cap + highlighted `"You"` row (in-place or pinned below `···` if rank > 10); season-aware `match_reset` handling (preserves `seasonState` within same `seasonNumber`, resets on new season, refreshes if previous `seasonNumber` was unknown); standalone fallback routing; and `krikbuzz-auth-change` + `storage` listeners so signing out via `AuthBar` clears cached token & picks immediately | Preserve all of these behaviors when moving `PredictionsPanel.tsx` onto your shared WS provider/hook (do not clear `seasonState` on same-season `match_reset`, and keep the `krikbuzz-auth-change` / `storage` listeners) |
| `src/server/modules/matches/{types,memory-store,pg-store}.ts` & `src/server/modules/predictions/{service,index}.ts` | Added `getSeasonLeaderboard(matchId, tournamentId)` and updated `GET /api/matches/:id/leaderboard?scope=season\|match` (default `"season"`, Top 10 + `currentUserEntry` via optional Bearer token + `totalPlayers`) | Keep calling `?scope=season` and `?scope=match` with optional `Authorization: Bearer <token>` |

*(Note: `src/server/modules/auth/*`, `src/components/AuthBar.tsx`, `src/lib/auth-validation.ts`, and `src/app/{login,signup,accept-invite,admin}/page.tsx` are also already live on this branch.)*

---

## 4. Known Live-Mechanism Bugs to Fix (Already Found)

1. **`MatchFeedPanel.tsx` (`ws.onclose`) has NO reconnect logic** (around lines 456–460):
   - Currently `ws.onclose` only calls `setWsStatus("offline")`. Unlike `LiveNowBanner`, a dropped socket stays dead until page refresh.
   - Fix with exponential backoff reconnect + catch-up using the fan's persisted `(watchedCycle, lastSeq)` (never `?since=0`).
2. **3 duplicate `/ws?matchId=demo` sockets per browser tab:**
   - `LiveNowBanner`, `MatchFeedPanel`, and `PredictionsPanel` each open their own independent WebSocket connection, and switching tabs unmounts/remounts sockets and drops feed state.
   - Consolidate into a **single shared client WS provider/hook per tab** that stays mounted across tab switches (keeping feed balls, live scorecard, connection state, and cycle metadata warm without extra WS load on Render Free `512 MB`).
3. **Hardcoded tournament ID on `match_reset`:**
   - `src/components/MatchFeedPanel.tsx` (around lines 406–408) constructs `` `ipl-2027-s${String(msg.seasonNumber)}` `` because `WsMatchResetMessage` in `src/server/modules/ws/hub.ts` (around lines 88–99) and `src/server/modules/simulator/service.ts` omit `tournamentId`.
   - Add `tournamentId: string | null` to `WsMatchResetMessage`, emit it from `service.ts`, and read it directly in `MatchFeedPanel.tsx`.
4. **Hardcoded `oversPerInnings={5}` & cycle alignment in `PredictionsPanel.tsx`:**
   - `src/app/page.tsx` passes `oversPerInnings={5}` statically instead of reading it from `GET /api/matches`.
   - Ensure `PredictionsPanel` tracks the live match `cycle` cleanly, resets cleanly on `match_reset`, shows a clear read-only/sign-in-required prompt when logged out (no auth form — link to `/login` or plain text note until Auth merges), and handles `innings_break` / pre-over pause countdown clearly.
5. **Audit remaining live mechanisms & document a short plan before big changes:**
   - Verify reconnect during `innings_break`, `completed`, and season rollover.
   - Verify `replay_truncated` handling in the UI (clear notice, no frozen spinner).
   - Verify 1 ball/s paced replay clean teardown when switching back to live or switching tabs.
   - Verify `Watch` / `Follow this tournament` / `Queue` transitions when multiple queued matches pass while offline.

---

## 5. UI/UX Scope (`M7` Product Quality)

- **Mobile-first (360–430px)** with clean responsive desktop layout (no horizontal overflow, comfortable tap targets ≥ 44px).
- **Complete visual polish** across:
  - Header bar (brand, match status pill, **clean slot on the right for `<AuthBar />`**)
  - Persistent `LiveNowBanner` (make sure it doesn't visually duplicate the main scoreboard card unnecessarily — unify hierarchy!)
  - Scoreboard card (runs/wickets, overs, CRR, target, toss summary, required rate / balls remaining in chase, subtle live pulse & reconnect indicator)
  - Live Feed + commentary cards (clear distinction for wickets, 4s, 6s, wides/no-balls, over summaries, and AI vs template indicator)
  - Tournament Queue Bar (scannable horizontal chips, Watch/Queued/Live states, upcoming 5 seasons clearly labeled)
  - Predictions tab (clear open vs locked vs scored/void states, points badge `10`/`3`/`0`, live leaderboard)
  - Fan Chat & Ask AI tabs (clean styled containers; keep placeholder slot for `<AskMatchPanel />`)
- **Required states & accessibility:** loading skeletons/spinners, empty states, offline/error retry banners, keyboard-navigable tabs (`role="tablist"` / arrow-key focus optional), clear `aria-label`s, sufficient color contrast.
- **No external runtime surprises:** keep bundle lean, avoid heavy animation libraries or `dangerouslySetInnerHTML`, preserve `next.config.mjs`.

---

## 6. Workflow & Verification Gates (`AGENTS.md`)

1. Work **one milestone at a time** (suggested order):
   - **M1:** Live mechanism audit doc + shared `WsMatchResetMessage.tournamentId` fix + existing WS/simulator tests green.
   - **M2:** Single shared client WS provider with reconnect/backoff + cycle-scoped catch-up + `PredictionsPanel` `oversPerInnings`/cycle sync.
   - **M3:** UI/UX redesign (`globals.css`, header/banner/scoreboard/feed/queue/predictions polish, mobile 360–430px + accessibility states).
   - **M4:** Tests (unit tests for reconnect/watch-state/WS hook + any updated simulator/WS tests) + final full gate.
2. Commit after each passing milestone.
3. Log any non-trivial bugs/trade-offs under `docs/problem_faced/<NNN>-<slug>.md` (following `docs/problem_faced/README.md`).
4. Before pushing `feat/live-and-ui`:
   ```bash
   npm test
   npm run typecheck
   npm run lint
   npm run build
   ```
   Also run `npm run dev` and visually verify at `360px`, `430px`, and desktop widths (including live updates, tab switches, offline/reconnect simulation, Watch/Queue, and `innings_break` / `match_reset`).
5. Push branch:
   ```bash
   git push -u origin feat/live-and-ui
   ```
   Share a brief summary of changed files and any notes for plugging `<AuthBar />` and `<AskMatchPanel />` back into `src/app/page.tsx` during merge.
