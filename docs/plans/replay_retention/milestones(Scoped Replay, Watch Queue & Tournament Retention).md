# Milestones — Scoped Replay, Watch/Queue & Tournament Retention

Model recommendations follow `.agents/skills/prompt-to-plan/references/models.md` (**Gemini Helium** / **Gemini Hydrogen** tiers).

> **Execution rule:** Complete milestones strictly in order. Do not start the next milestone until the current milestone's gate passes with zero failures and its commit is created.

---

## M1 — Database Index Cleanup & Tournament-Based Pruning

- **Recommended Model:** **Gemini Helium (Extra High)** — Atomic Postgres transaction logic, `ON DELETE CASCADE` ordering across `balls`/`predictions`/`tournaments`/`tournament_fixtures`, and `matches.last_seq` monotonicity.
- **Files:**

| File | Action |
| :--- | :--- |
| `src/server/db/migrations.ts` | MODIFY |
| `src/server/modules/matches/types.ts` | MODIFY |
| `src/server/modules/matches/pg-store.ts` | MODIFY |
| `src/server/modules/matches/memory-store.ts` | MODIFY |
| `src/server/modules/simulator/service.ts` | MODIFY |
| `src/server/server.ts` | MODIFY |
| `.env.example` | MODIFY |
| `tests/matches/retention.test.ts` | CREATE |

- **Key implementation details:**
  - Replace `idx_balls_match_seq` with `DROP INDEX IF EXISTS idx_balls_match_seq;`.
  - In `pruneOldestCompletedTournaments(matchId, keepCompletedCount, excludeTournamentId)`:
    - Select only `status = 'completed' AND id <> $excludeId`, ordered oldest first.
    - Collect non-null `cycle` values from `tournament_fixtures` (fast-simulated Season 1 QF/SF fixtures have `cycle = NULL` and must be skipped safely).
    - Delete `balls` and `predictions` matching `(match_id, cycle)`, then delete the `tournaments` row so `tournament_fixtures` cascades.
    - Never reset or alter `matches.last_seq`.
  - Invoke pruning post-commit in `SimulatorService` on `match_reset` when transitioning to a new `tournamentId`.
  - Document `SIM_IDLE_TIMEOUT_MS=0` (uncapped Postgres / Supabase Free), `TOURNAMENT_RETENTION_COUNT=1150`, and `MAX_REPLAY_BALLS=500` in `.env.example`.

- **Gate ✅**
  - [x] `idx_balls_match_seq` removed and `DROP INDEX IF EXISTS` present in `migrations.ts`
  - [x] Pruning deletes oldest completed tournament(s) atomically while never touching the active tournament or `matches.last_seq`
  - [x] Null cycles from fast-simulated fixtures do not error or wipe live rows
  - [x] `tests/matches/retention.test.ts` and existing `tests/simulator/neon-protection.test.ts` pass
  - [x] `npm run typecheck` passes

---

## M2 — Bounded Replay API & Match-Scoped WebSocket Hub

- **Recommended Model:** **Gemini Helium (High)** — Multi-file Express + WebSocket protocol orchestration, replay-before-live buffer deduplication, and 4-case `cycle` scoping while preserving automated grading contracts.
- **Files:**

| File | Action |
| :--- | :--- |
| `src/server/modules/matches/index.ts` | MODIFY |
| `src/server/modules/ws/hub.ts` | MODIFY |
| `tests/ws/hub.test.ts` | MODIFY |

- **Key implementation details:**
  - Missing `since` on `/ws?matchId=demo` skips DB replay and subscribes live-only.
  - Unscoped `?since=<seq>` (without `cycle`) returns ascending balls capped at `MAX_REPLAY_BALLS` (default `500`), emitting `replay_truncated` (WS) / `truncated: true` (REST) if older rows were skipped.
  - Scoped `?matchId=demo&cycle=<C>&since=<X>` implements all 4 return cases:
    - `C === currentCycle`: replay `getBallsForCycle(matchId, C, X)` then live.
    - `C < currentCycle` & same tournament: emit `watch_state("match_ended_same_tournament")` with finished fixture + final scorecard (0 skipped balls).
    - `C < currentCycle` & different tournament: emit `watch_state("tournament_ended")` with champion + last match summary (0 old-season balls).
    - `C` not found / pruned: emit `watch_state("expired")` (0 balls).
  - Add optional `?id=<tournamentId>` lookup on `GET /api/tournament` without changing default response shape.

- **Gate ✅**
  - [x] `/ws?matchId=demo` (no `since`) emits `connected` and live balls only
  - [x] `GET /api/matches/:id/balls?since=0` respects `MAX_REPLAY_BALLS` and preserves `{ balls: [...] }`
  - [x] All 4 `cycle`-scoped return cases verified in `tests/ws/hub.test.ts`
  - [x] 50-concurrent-client fan-out test passes in `< 1000 ms` with zero duplicates
  - [x] `npm run typecheck` passes

---

## M3 — Watch, Follow-Tournament & Per-Fixture Queue UI + 1 ball/s Replay

- **Recommended Model:** **Gemini Helium (High)** — Client state machine, `localStorage` persistence, paced `1000ms` replay timer lifecycle, and clean integration with `PredictionsPanel` and `page.tsx`.
- **Files:**

| File | Action |
| :--- | :--- |
| `src/lib/watch-prefs.ts` | CREATE |
| `src/components/TournamentQueueBar.tsx` | CREATE |
| `src/components/MatchFeedPanel.tsx` | CREATE |
| `src/components/PredictionsPanel.tsx` | MODIFY |
| `src/app/page.tsx` | MODIFY |
| `tests/ui/watch-prefs.test.ts` | CREATE |

- **Key implementation details:**
  - `PredictionsPanel.tsx` removes hardcoded `&since=0` and connects live-only.
  - **Follow this tournament** toggle selects all remaining non-completed fixtures in the active season; unchecking any fixture creates a custom season queue; season end stops on the Champion wrap card.
  - Case 2a card renders final scorecard + result with optional **Replay remaining balls (1 ball/s)** button (Play/Pause, Skip to End, Stop) and **Watch Live** button.
  - Case 2b card renders Champion wrap + last match result (if retained) and **Follow Season S+N** / **Watch Live** button.
  - Case 4 card renders archived-match notice and **Watch Live** button.
  - Mobile-first layout (`360–430px`), loading/empty/error states, keyboard navigation, and ARIA labels.

- **Gate ✅**
  - [x] Zero `&since=0` references remain in `src/components/` or `src/app/`
  - [x] `tests/ui/watch-prefs.test.ts` passes (follow toggle, custom uncheck, queue advance, stop at season end)
  - [x] `npm run typecheck` and `npm run lint` pass

---

## M4 — Integration Testing & End-to-End Connectivity Verification

- **Recommended Model:** **Gemini Helium (High)** — Verifies REST APIs, `MatchWsHub`, `SimulatorService`, tournament pruning, replay cap, and Watch/Queue client helpers working together end-to-end.
- **Files:**

| File | Action |
| :--- | :--- |
| `tests/system/ball-simulator.e2e.test.ts` | MODIFY |

- **Key implementation details:**
  - Add an E2E scenario verifying:
    - Brand-new client connects live-only with 0 replay spam.
    - Client disconnected mid-tournament across match rollover gets `watch_state("match_ended_same_tournament")` with zero skipped-match balls, then fetches remaining balls of its watched cycle via `GET /api/matches/demo/balls?cycle=<C>&since=<X>`.
    - Client disconnected across season rollover gets `watch_state("tournament_ended")` with zero old-season balls.
    - Season rollover prunes the oldest completed tournament while `last_seq` continues monotonically and the 50-client `< 1s` test stays green.

- **Gate ✅**
  - [x] `npm test` passes with zero failures (including `tests/system/ball-simulator.e2e.test.ts`)
  - [x] `npm run typecheck`, `npm run lint`, and `npm run build` all pass

---

## M5 — Documentation, Problem Log & Final Polish

- **Recommended Model:** **Gemini Hydrogen (Medium)** — Documentation updates, problem log entry, and final verification before push.
- **Files:**

| File | Action |
| :--- | :--- |
| `docs/problem_faced/005-unbounded-replay-and-tournament-retention.md` | CREATE |
| `docs/problem_faced/001-neon-free-tier-24x7-compute-and-storage.md` | MODIFY |
| `docs/problem_faced/README.md` | MODIFY |
| `ARCHITECTURE.md` | MODIFY |

- **Key implementation details:**
  - Log entry `005` covering `since=0` spam, redundant `idx_balls_match_seq`, Dec 26 → Jan 12 → Jan 31 sizing on Supabase Free, and trade-offs.
  - Cross-reference entry `005` and `SIM_IDLE_TIMEOUT_MS=0` from entry `001`.
  - Update `ARCHITECTURE.md` walkthrough prep notes (single-match `cycle` replay, Watch/Queue, `MAX_REPLAY_BALLS`, and tournament retention).

- **Gate ✅**
  - [x] `docs/problem_faced/README.md` indexes entry `005`
  - [x] `ARCHITECTURE.md` accurately reflects new replay & retention behavior
  - [x] Final full check passes: `npm test && npm run typecheck && npm run lint && npm run build`

---

## External Tasks Guide (User Configuration)

Complete these steps when deploying to **Supabase Free** for the Dec 26 → Jan 31 run:

1. **Create Supabase Free project** (choose Mumbai / Singapore region for lowest latency to India; no card needed).
2. **Copy Postgres connection string** (use the transaction/session pooler URI suitable for persistent Node servers) into your host's `DATABASE_URL` env var.
3. **Set hosting environment variables:**
   - `SIM_AUTO_START=true`
   - `SIM_INTERVAL_MS=2500`
   - `SIM_IDLE_TIMEOUT_MS=0` *(keeps demo simulator running 24/7 with zero pauses)*
   - `TOURNAMENT_RETENTION_COUNT=1150` *(~17 days unpruned: Dec 26 → Jan 12, then rolls off 1 completed tournament per new season)*
   - `MAX_REPLAY_BALLS=500`
4. **Verify after first deploy:**
   - Confirm `idx_balls_match_seq` is absent in Supabase Table/Index view (dropped automatically on startup by `runMigrations`).
   - Confirm `/api/health` returns `{"status":"ok"}`.
   - Spot-check Supabase **Database Size** once around **Jan 12** (expected `~275–345 MB`, well below the `500 MB` quota) and **Egress** (under `5 GB/month`).

---

## Summary Table

| # | Milestone | Status | Model | New Files | Modified Files |
| :--- | :--- | :--- | :--- | :--- | :--- |
| M1 | Database Index Cleanup & Tournament-Based Pruning | ✅ Done | Gemini Helium (Extra High) | 1 | 7 |
| M2 | Bounded Replay API & Match-Scoped WebSocket Hub | ✅ Done | Gemini Helium (High) | 0 | 3 |
| M3 | Watch, Follow-Tournament & Per-Fixture Queue UI + 1 ball/s Replay | ✅ Done | Gemini Helium (High) | 4 | 2 |
| M4 | Integration Testing & End-to-End Connectivity Verification | ✅ Done | Gemini Helium (High) | 0 | 1 |
| M5 | Documentation, Problem Log & Final Polish | ✅ Done | Gemini Hydrogen (Medium) | 1 | 3 |
