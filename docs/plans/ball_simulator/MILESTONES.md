# Ball Simulator — Milestones & Execution Gates

> **Rule:** Move to the next milestone **only** when every test and verification command for the current milestone passes. Commit after each passing milestone. Run the **Final Complete System Test Gate** before pushing the completed milestones to `origin`.

---

## Milestone Overview

| ID | Milestone | Core Focus | Commit Message |
| :--- | :--- | :--- | :--- |
| **BS-M1** | Teams, Instant Toss & T5 Engine | Pure cricket domain logic, `teams.json`, `resolveToss`, state machine, tie-breaker | `feat(simulator): add teams, instant toss, and T5 delivery engine (BS-M1)` |
| **BS-M2** | IPL 2027 Tournament Engine | `[8,4,2,1]` bracket shuffle, fast-sim QF/SF, live Final boot, season rollover | `feat(simulator): add IPL 2027 knockout tournament engine (BS-M2)` |
| **BS-M3** | Stats, Store & Postgres Migrations | Scorecard math, `MatchStore` (memory + Postgres), idempotent migrations & seed | `feat(matches): add scorecard math, store adapters, and DB migrations (BS-M3)` |
| **BS-M4** | Admin Auth Guard (HS256 JWT) | Zero-dep `node:crypto` HS256 JWT + `requireAuth`/`requireAdmin` + env admin seed | `feat(auth): add HS256 Bearer JWT verifier and admin role guard (BS-M4)` |
| **BS-M5** | Decoupled AI Commentary | Grounded templates + Gemini/OpenRouter native `fetch` with 4s timeout & fallback | `feat(ai): add decoupled async ball commentary with template fallback (BS-M5)` |
| **BS-M6** | WS Replay-Before-Live Hub | Match-keyed hub, buffered replay `since=<seq>`, `seq` dedupe, broadcast helper | `feat(ws): implement replay-before-live WebSocket hub (BS-M6)` |
| **BS-M7** | Simulator Service, API & Auto-Loop | Mutex, rollover lifecycle, `GET /api/matches`, `/balls`, `/tournament`, `POST /simulate`, 2.5s loop | `feat(simulator): wire delivery service, REST routes, and demo auto-loop (BS-M7)` |
| **BS-M8** | Server Boot, `.env.example` & Final Gate | Wire `server.ts`, update `.env.example`, full E2E + 50-client WS + build/lint/secret scan | `feat(server): boot tournament simulator and verify full system tests (BS-M8)` |

---

## BS-M1: Teams, Instant Toss & T5 Delivery Engine

**Goal:** Pure, deterministic, zero-I/O cricket domain core.

**Files:**
- `src/server/modules/simulator/data/teams.json` (vendored from `teams-529ski.json`)
- `src/server/modules/simulator/teams.ts`
- `src/server/modules/simulator/toss.ts`
- `src/server/modules/simulator/engine.ts`
- `tests/simulator/engine.test.ts`

**Milestone Tests (`tests/simulator/engine.test.ts`):**
- `teams.json` loads 8 valid teams, unique IDs, 11 players each (6 batsmen, 5 bowlers), `oversPerInnings === 5`, `bracket === [8, 4, 2, 1]`.
- `resolveToss` handles all 4 bit combinations (`[0,0]`, `[0,1]`, `[1,0]`, `[1,1]`) and derives accurate `battingFirstId` / `bowlingFirstId` synchronously.
- Legal deliveries increment `legalBalls` and roll `over_num` every 6 legal balls.
- `wide` adds `1` extra run, does **not** increment `legalBalls`, does **not** rotate strike.
- `no_ball` adds `1` extra run + optional bat runs, does **not** increment `legalBalls`, rotates strike only when `runsOffBat` is odd.
- Wickets (`bowled`, `caught`, `lbw`, `run_out`) advance batting order and end innings at `10` wickets (all-out).
- Strike rotates on odd `runsOffBat` and on end of over (double-swap edge case verified when odd run occurs on 6th legal ball).
- Bowler rotates across all 5 bowlers without consecutive overs by the same bowler.
- Innings 1 ends cleanly at 30 legal balls or 10 wickets and sets `target = runs + 1`.
- Innings 2 ends immediately on chase win (`runs >= target`), 30 legal balls, or 10 wickets.
- Tie-breaker resolves in exact precedence: fewer wickets lost → more boundaries (`4`s+`6`s) → coin flip.
- Scripted scenarios (`dot`, `1`, `2`, `3`, `4`, `6`, `wicket`, `wide`, `no_ball`, `end_of_over`) behave deterministically.

**Exit Gate:** `npx vitest run tests/simulator/engine.test.ts && npm run typecheck`

---

## BS-M2: IPL 2027 Tournament Engine

**Goal:** Manage `[8, 4, 2, 1]` knockout bracket, fast-sim QF/SF, live Final boot, and continuous season rollover.

**Files:**
- `src/server/modules/simulator/tournament.ts`
- `tests/simulator/tournament.test.ts`

**Milestone Tests (`tests/simulator/tournament.test.ts`):**
- Bootstrapping Season 1 shuffles all 8 teams uniquely into `QF1–QF4`.
- Fast-sim runs `QF1–QF4` and `SF1–SF2` with the **shared delivery engine** in `< 200 ms`, producing valid completed summaries (non-null toss, scores, winner, `simulatedFast: true`).
- `FINAL` is created with the exact `SF1` winner vs `SF2` winner, status `live`, and instant toss resolved.
- Completing `FINAL` records the champion and prepares Season 2 `QF1` with pre-rolled toss.
- Advancing through an entire Season 2 (`QF1–QF4 → SF1–SF2 → FINAL`) correctly feeds winners into `SF1`, `SF2`, and `FINAL` with zero duplicate or missing teams.
- Tie-breaker guarantees every knockout fixture always produces a single winner.

**Exit Gate:** `npx vitest run tests/simulator/tournament.test.ts && npm run typecheck`

---

## BS-M3: Stats, Store Adapters & Postgres Migrations

**Goal:** Pure scorecard math, `MatchStore` persistence contract, in-memory test adapter, and idempotent PostgreSQL DDL + seed.

**Files:**
- `src/server/modules/stats/scorecard.ts`, `src/server/modules/stats/index.ts`
- `src/server/modules/matches/types.ts`, `store.ts`, `memory-store.ts`, `pg-store.ts`
- `src/server/db/index.ts`, `src/server/db/migrations.ts`, `src/server/db/seed.ts`
- `tests/matches/store.test.ts`

**Milestone Tests (`tests/matches/store.test.ts`):**
- `computeScorecard` accurately totals runs (incl. wides/no-balls), wickets, legal balls, overs string (`0.0`–`5.0`), run rate, batter stats, and bowler stats scoped strictly to active `(cycle, innings)`.
- `MemoryMatchStore` enforces strictly increasing `seq` across cycles, persists/queries `getBallsSince(matchId, since)` in ascending `seq` order with zero gaps/duplicates, updates commentary patches by `(matchId, seq)`, and stores/loads tournament brackets & champion history.
- Migrations SQL & seed logic execute cleanly (if `DATABASE_URL` is configured in environment, run live Postgres idempotency test: running migrations + seed twice preserves `demo` state and produces zero duplicate rows; otherwise explicitly test SQL DDL structure + mocked pool transaction sequence including `FOR UPDATE` and `UNIQUE (match_id, seq)`).
- Existing `tests/health.test.ts` continues to pass.

**Exit Gate:** `npx vitest run tests/matches/store.test.ts tests/health.test.ts && npm run typecheck`

---

## BS-M4: Admin Auth Guard (HS256 JWT)

**Goal:** Zero-dependency HS256 Bearer JWT helper and server-enforced `fan` / `admin` middleware.

**Files:**
- `src/server/modules/auth/jwt.ts`
- `src/server/modules/auth/middleware.ts`
- `src/server/modules/auth/index.ts`
- `tests/auth/jwt.test.ts`

**Milestone Tests (`tests/auth/jwt.test.ts`):**
- Valid HS256 token signed with `JWT_SECRET` passes `requireAuth` and attaches `req.user`.
- Missing header, malformed Bearer prefix, wrong secret, tampered payload, and expired `exp` all return `HTTP 401`.
- Valid `fan` token returns `HTTP 403` on `requireAdmin`.
- Valid `admin` token passes `requireAdmin`.
- Missing `JWT_SECRET` fails safely (returns error / throws without falling back to a hardcoded secret).
- Password hashing helper for optional env-driven admin seed uses salted `crypto.scryptSync` (no plaintext storage).

**Exit Gate:** `npx vitest run tests/auth/jwt.test.ts && npm run typecheck`

---

## BS-M5: Decoupled AI Commentary

**Goal:** Non-blocking single-line cricket commentary with native `fetch` Gemini/OpenRouter integration, `4 s` timeout, and grounded deterministic fallback.

**Files:**
- `src/server/modules/ai/templates.ts`
- `src/server/modules/ai/commentary.ts`
- `src/server/modules/ai/index.ts`
- `tests/ai/commentary.test.ts`

**Milestone Tests (`tests/ai/commentary.test.ts`):**
- Template fallback covers dots, `1`/`2`/`3`/`4`/`6`, each dismissal type (`bowled`, `caught`, `lbw`, `run_out`), `wide`, and `no_ball`, referencing only supplied ball facts (batter, bowler, outcome, score).
- When no API key is configured, returns `{ commentary, source: "fallback" }` immediately without throwing.
- Mocked Gemini response returns `{ commentary, source: "llm" }` (trimmed to 1 line).
- Mocked OpenRouter response returns `{ commentary, source: "llm" }`.
- Simulated LLM HTTP `500`, malformed JSON, and timeout (`> AI_TIMEOUT_MS`) all degrade cleanly to `{ commentary, source: "fallback" }` within the configured timeout.
- Verifies commentary never throws an unhandled rejection.

**Exit Gate:** `npx vitest run tests/ai/commentary.test.ts && npm run typecheck`

---

## BS-M6: WebSocket Replay-Before-Live Hub

**Goal:** Match-keyed WS hub guaranteeing ordered replay from `?since=<seq>` before live frames, with zero gaps and zero duplicates.

**Files:**
- `src/server/modules/ws/hub.ts`
- `src/server/modules/ws/index.ts`
- `tests/ws/hub.test.ts`

**Milestone Tests (`tests/ws/hub.test.ts`):**
- Client connecting to `/ws?matchId=demo&since=0` receives all persisted balls `1..N` in ascending `seq` order before any live ball `N+1`.
- Client connecting mid-stream (`since=5`) receives `6..N` in order, then live `N+1, N+2`.
- **Race condition test:** Live ball broadcast arriving *during* an artificially delayed DB replay query is buffered and delivered **after** replay with **zero duplicates** and **zero gaps**.
- Clients subscribed to different `matchId` values are strictly isolated.
- Commentary patch & lifecycle events fan out to all subscribed clients of that `matchId`.
- **50-client fan-out test:** 50 concurrent WebSocket clients receive a live ball event in `< 1000 ms` (target `< 100 ms` locally) with intact JSON and `seq`.

**Exit Gate:** `npx vitest run tests/ws/hub.test.ts && npm run typecheck`

---

## BS-M7: Simulator Service, REST Routes & Auto-Loop

**Goal:** Wire the shared delivery engine into `SimulatorService`, per-match mutex, decoupled commentary patching, lifecycle hooks, REST endpoints, and auto-loop scheduler.

**Files:**
- `src/server/modules/simulator/mutex.ts`
- `src/server/modules/simulator/service.ts`
- `src/server/modules/simulator/loop.ts`
- `src/server/modules/simulator/index.ts`
- `src/server/modules/matches/index.ts`
- `src/server/index.ts`
- `tests/simulator/service.test.ts`
- `tests/simulator/api.test.ts`

**Milestone Tests:**
- `service.test.ts`:
  - Concurrent `stepMatch` calls (simulating admin step colliding with auto-loop tick) serialize via mutex with strictly gapless `seq`.
  - Broadcast order check: `{ "type": "ball", "seq": k, "commentary": null }` is emitted **before** async commentary resolves, followed by `{ "type": "commentary", "seq": k, ... }` and DB commentary update.
  - Rollover sequence check: final ball of innings 1 emits `ball` then `innings_end`; next tick emits `new_innings` then `ball` (`seq + 1`); final ball of match emits `ball` then `match_end` (with `nextMatchPreview.toss`); next tick emits `match_reset` then `ball` (`seq + 1`).
  - Persist failure aborts broadcast (never broadcasts an unpersisted ball).
  - `onOverComplete` and `onInningsEnd` hooks fire at exact transitions.
  - Auto-loop emits at configured fast test interval (`SIM_INTERVAL_MS=50`), survives commentary errors, and stops cleanly on `stop()`.
- `api.test.ts`:
  - `GET /api/matches` includes `demo` with live `scorecard`, `toss`, and tournament metadata.
  - `GET /api/matches/demo/balls?since=<seq>` returns strictly ascending `{ balls }` after `seq` (`400` invalid `since`, `404` unknown match).
  - `GET /api/tournament` returns active season bracket (`QF`/`SF`/`FINAL`), live Final on boot, and champion history after rollover.
  - `POST /api/matches/demo/simulate`: `401` without token, `403` with `fan` token, `400` invalid scenario, `404` unknown match, `200` with `admin` token for empty body, specific scenarios, and `end_of_over`.

**Exit Gate:** `npx vitest run tests/simulator/service.test.ts tests/simulator/api.test.ts && npm run typecheck`

---

## BS-M8: Server Boot, `.env.example` & Final Complete System Test Gate

**Goal:** Wire startup sequence into `server.ts`, update `.env.example`, and execute the full system verification before pushing.

**Files:**
- `src/server/server.ts`
- `.env.example`
- `tests/system/ball-simulator.e2e.test.ts`

**Final Complete System Test Gate (must ALL pass before pushing):**
1. **End-to-end system test (`tests/system/ball-simulator.e2e.test.ts`):**
   - Boots HTTP server + WS hub + `demo` auto-loop (`SIM_INTERVAL_MS=40`, `ADMIN` token minted via test `JWT_SECRET`).
   - Verifies server starts live in `IPL 2027` **Final** with completed `QF1–QF4` and `SF1–SF2` visible at `GET /api/tournament`.
   - Connects 50 concurrent WS clients; verifies every ball reaches all 50 clients in `< 1 s` with strictly increasing `seq` and follow-up `commentary` patch.
   - Disconnects a client, triggers admin scripted scenarios (`wide`, `no_ball`, `wicket`, `end_of_over`), reconnects with `?matchId=demo&since=<lastSeq>`, verifies **exact ordered replay with zero gaps and zero duplicates** before resuming live balls.
   - Drives match to completion & rollover into next season `QF1`; verifies `match_end` (with `champion` + `nextMatchPreview.toss`) → `match_reset` → `seq` continues monotonically without resetting to 0.
   - Verifies `GET /api/health` → `{ "status": "ok" }`.
2. **Full test suite:** `npm test`
3. **Typecheck:** `npm run typecheck`
4. **Lint:** `npm run lint`
5. **Production build:** `npm run build` (confirms `next build` + `tsc -p tsconfig.server.json` including `teams.json` handling)
6. **Secret scan:** verify no API keys, JWT secrets, passwords, or tokens exist in working tree or git diff/history.
7. **Git push:** commit final changes and push all completed milestone commits to `origin`.
