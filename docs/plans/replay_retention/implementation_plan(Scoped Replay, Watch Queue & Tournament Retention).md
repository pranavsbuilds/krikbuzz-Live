# Implementation Plan — Scoped Replay, Watch/Queue & Tournament Retention

## 1. Background

Running the always-live `demo` match simulator continuously at `1` ball every `2.5s` (`SIM_INTERVAL_MS=2500`, `<= 3s` per `deliverables.md`) from **Dec 26, 2026 00:00** through **Jan 31, 2027** creates three engineering problems:

1. **Database cap & idle pause conflict:** The current `DemoSimulatorLoop` pauses after 3 minutes of inactivity (`SIM_IDLE_TIMEOUT_MS=180000`) to protect Neon Free's `100 CU-hour/month` cap, which creates gaps when zero fans are connected. On **Supabase Free** (no compute-hour cap, `500 MB` database size quota, `2 GB` fixed disk), running 24/7 unpruned hits ~`600–820 MB` by Jan 31 (crossing `500 MB` around mid-to-late January during internship-company reviews). However, keeping everything from **Dec 26 → Jan 12** (17 days ≈ `~522K` balls) uses only **`~275–345 MB`**, leaving comfortable headroom under `500 MB`.
2. **Duplicate index & unbounded non-ball tables:** `src/server/db/migrations.ts` defines `idx_balls_match_seq` on `(match_id, seq)`, duplicating the implicit index created by `UNIQUE (match_id, seq)` (~25–30 MB wasted at 525K rows). Meanwhile, `pruneBallsBefore` deletes only `balls` rows and leaves `tournaments`, `tournament_fixtures` (with JSONB innings summaries), and `predictions` growing indefinitely.
3. **Cross-match replay spam & hardcoded `since=0`:** `PgMatchStore.getBallsSince` has no `LIMIT` and no `cycle` filter. `MatchWsHub` defaults missing `since` to `0`, and `src/components/PredictionsPanel.tsx` hardcodes `&since=0`. Any brand-new visitor or returning fan on a 17-day-old DB would trigger a ~525,000-row query and ~200+ MB WebSocket dump.

### External Dependencies & Subscription Check
- **Database tier:** **Supabase Free** (`$0/mo`, no credit card required) — no CU-hour cap (only pauses after 7 days of zero activity, prevented by continuous 24/7 ticking at `SIM_IDLE_TIMEOUT_MS=0`). Storage budget managed by `TOURNAMENT_RETENTION_COUNT=1150` (~17 days retained) to stay below the `500 MB` quota and `2 GB` disk ceiling.
- **No new npm packages or Postgres extensions required.** Uses existing `pg`, `ws`, `express`, `next`, and browser `localStorage`.
- **Security audit note:** `security_audit.md` is intentionally skipped for this plan because no authentication, JWT, role enforcement, OTP, RLS, or secret-handling flows are modified. All changes remain scoped to retention, read-only replay queries, WebSocket framing, and client-side viewing preferences.

---

## 2. Split: Removals, Fixes & New Features

- **Removals**
  - Duplicate index `idx_balls_match_seq` from `src/server/db/migrations.ts` (redundant with `UNIQUE (match_id, seq)`).
  - Hardcoded `&since=0` WebSocket query param in `src/components/PredictionsPanel.tsx`.
  - Defaulting omitted `since` param on `/ws` to `0` in `src/server/modules/ws/hub.ts`.
- **Fixes**
  - Replace raw ball-only pruning on season rollover with atomic one-tournament-at-a-time pruning (`balls` + `predictions` + `tournaments` + cascaded `tournament_fixtures`) while keeping `matches.last_seq` strictly monotonic.
  - Bound unscoped `GET /api/matches/:id/balls?since=<seq>` and `/ws?matchId=<id>&since=<seq>` replays with `MAX_REPLAY_BALLS=500` so stray `since=0` calls never OOM or blow Supabase's `5 GB/mo` egress quota.
  - Configure `SIM_IDLE_TIMEOUT_MS=0` for continuous 24/7 operation on uncapped Postgres (keeping `SIM_INTERVAL_MS=2500`).
- **New Features**
  - Match-scoped WebSocket replay via optional `cycle=<C>` query param covering all 4 real-world fan return cases (`same_match`, `match_ended_same_tournament`, `tournament_ended`, `expired`).
  - Optional `cycle=<C>` query param on `GET /api/matches/:id/balls` for fetching a single match's remaining deliveries.
  - Lookup methods & optional query support on `GET /api/tournament` to fetch a completed season's champion and fixture final scorecard.
  - Client-side `Watch`, **Follow this tournament** toggle, and per-fixture **Queue** selection (persisted in `localStorage`).
  - Paced **1 ball/s** replay player for finished matches with Play/Pause, Skip to End, and Stop controls.

---

## 3. Core Model

```text
Fan opens / reconnects to Krikbuzz Live
  │
  ├─ No saved localStorage prefs (brand-new visitor)
  │    ├─ REST: GET /api/matches + GET /api/tournament (current live snapshot)
  │    └─ WS:   /ws?matchId=demo   (NO `since` → live-only, 0 replay spam)
  │
  ├─ Automated grading / contract test (`?matchId=demo&since=X`, no `cycle`)
  │    └─ WS/REST: ascending balls with seq > X, capped at MAX_REPLAY_BALLS (500)
  │                emits { type: "replay_truncated", skippedToSeq } if capped
  │
  └─ Returning fan (`?matchId=demo&cycle=C&since=X`)
       ├─ Case 1: C === currentCycle
       │    └─ Replay missed balls in cycle C (seq > X) → live stream
       ├─ Case 2a: C < currentCycle, SAME tournament
       │    └─ 0 skipped-match balls → emit watch_state("match_ended_same_tournament")
       │       UI: Final scorecard + result + [Replay remaining (1 ball/s)] + [Watch Live]
       ├─ Case 2b: C < currentCycle, DIFFERENT tournament
       │    └─ 0 old-season balls → emit watch_state("tournament_ended")
       │       UI: Season Champion wrap + last match result + [Follow Season S+N] + [Watch Live]
       └─ Case 4: C pruned (> TOURNAMENT_RETENTION_COUNT ago)
            └─ 0 balls → emit watch_state("expired")
               UI: Archived-match notice + [Watch Live]

Client Watch / Queue Mode (localStorage):
  • Watch (single match): Locked to cycle C; freezes on final scorecard when C ends.
  • Follow this tournament: Auto-selects all remaining fixtures in season S
    (QF1-4, SF1-2, FINAL). Unchecking any fixture creates a custom season queue.
    Stops on Champion wrap card when season S ends.
```

---

## 4. What Is Being Removed

| Item | Location | Reason |
| :--- | :--- | :--- |
| `CREATE INDEX IF NOT EXISTS idx_balls_match_seq` | `src/server/db/migrations.ts` | Exact duplicate of implicit index from `UNIQUE (match_id, seq)`; wastes ~25–30 MB at 525K rows |
| Hardcoded `&since=0` on WS connect | `src/components/PredictionsPanel.tsx` | Caused every client mount to request the entire `balls` table |
| Default `since = 0` when query param omitted | `src/server/modules/ws/hub.ts` | Fresh visitors should connect live-only rather than dumping full history |

---

## 5. Proposed Changes

### `src/server/db/migrations.ts`
- Remove `CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls (match_id, seq);`.
- Add `DROP INDEX IF EXISTS idx_balls_match_seq;` so existing databases drop the redundant index on next startup.

### `src/server/modules/matches/types.ts`
- Add `BallsSinceResult` helper type: `{ balls: BallRecord[]; truncated: boolean; earliestSeq: number | null }`.
- Extend `MatchStore` with:
  - `getBallsForCycle(matchId: string, cycle: number, sinceSeq?: number): Promise<BallRecord[]>`
  - `getFixtureByCycle(cycle: number): Promise<FixtureRecord | null>`
  - `getTournamentById(tournamentId: string): Promise<TournamentRecord | null>`
  - `pruneOldestCompletedTournaments(matchId: string, keepCompletedCount: number, excludeTournamentId?: string | null): Promise<number>`
- Keep existing `getBallsSince(matchId, sinceSeq, limit?)` and `pruneBallsBefore` signatures backwards compatible.

### `src/server/modules/matches/pg-store.ts` & `src/server/modules/matches/memory-store.ts`
- Update `getBallsSince(matchId, sinceSeq, limit?)`: when `limit` is provided, fetch the **latest** `limit` rows with `seq > sinceSeq` (`ORDER BY seq DESC LIMIT $3`) and reverse them back to ascending `seq` order so the client always gets contiguous recent history without OOM.
- Implement `getBallsForCycle(matchId, cycle, sinceSeq = 0)` ordered by `seq ASC`.
- Implement `getFixtureByCycle(cycle)` and `getTournamentById(tournamentId)`.
- Implement `pruneOldestCompletedTournaments(matchId, keepCompletedCount, excludeTournamentId)`:
  1. Select completed tournaments ordered by `completed_at ASC NULLS FIRST, season_number ASC`, excluding `excludeTournamentId` and active (`status = 'live'`).
  2. When count exceeds `keepCompletedCount`, pick the oldest overflow tournament IDs.
  3. Inside a transaction, gather all non-null `cycle` values from their `tournament_fixtures`.
  4. Delete `balls` and `predictions` where `match_id = $1 AND cycle = ANY($cycles)`.
  5. Delete the `tournaments` rows (`tournament_fixtures` cascades via `ON DELETE CASCADE`).
  6. Never touch `matches.last_seq`.

### `src/server/modules/simulator/service.ts` & `src/server/server.ts`
- Add `tournamentRetentionCount` option (env `TOURNAMENT_RETENTION_COUNT`, default `1150`).
- On `match_reset` when transitioning to a new tournament (`preview.tournamentId !== match.tournamentId`), call `pruneOldestCompletedTournaments(matchId, this.tournamentRetentionCount, preview.tournamentId)` asynchronously post-commit (non-blocking).
- Keep `BALL_RETENTION_COUNT` fallback supported only if `tournamentRetentionCount <= 0` and `retentionCount > 0`.
- Pass `tournamentRetentionCount` from `src/server/server.ts`.

### `.env.example`
- Update simulator section with:
  - `SIM_IDLE_TIMEOUT_MS=0` (comment noting `0` for 24/7 uncapped Postgres / Supabase Free; `180000` if using Neon Free).
  - `TOURNAMENT_RETENTION_COUNT=1150` (comment explaining ~17 days at `SIM_INTERVAL_MS=2500`, keeping Dec 26 → Jan 12 unpruned under Supabase Free's `500 MB` quota).
  - `MAX_REPLAY_BALLS=500`.

### `src/server/modules/matches/index.ts`
- `GET /api/matches/:id/balls`:
  - Accept optional `cycle` (positive integer). When provided, call `getBallsForCycle(matchId, cycle, sinceSeq)` and return `{ balls }`.
  - When `cycle` is omitted, cap via `MAX_REPLAY_BALLS` (default `500`), returning `{ balls, truncated, skippedToSeq }` (additive fields preserve `{ "balls": [...] }` contract verbatim).
- `GET /api/tournament`:
  - Accept optional `?id=<tournamentId>` to return a completed season's summary + fixtures for Case 2a/2b UI lookup without changing default response shape.

### `src/server/modules/ws/hub.ts`
- Add WS event types to `WsMatchEvent`:
  - `WsReplayTruncatedMessage`: `{ type: "replay_truncated"; matchId; requestedSince; skippedToSeq; returnedCount }`
  - `WsWatchStateMessage`: `{ type: "watch_state"; matchId; reason: "match_ended_same_tournament" | "tournament_ended" | "expired"; watchedCycle; currentCycle; fixture?; tournament?; currentMatch? }`
- Update `attach` parsing:
  - `since` omitted → live-only (`sinceParam === null` skips replay).
  - `since` present + `cycle` omitted → bounded replay via `getBallsSince(matchId, since, maxReplayBalls)` + emit `replay_truncated` if truncated.
  - `since` present + `cycle` present → 4-case match-scoped replay (`same_match`, `match_ended_same_tournament`, `tournament_ended`, `expired`) using `getMatch`, `getFixtureByCycle`, `getTournamentById`, and `getBallsForCycle`.
- Keep replay-before-live buffer and `seq` deduplication identical for live clients.

### `src/lib/watch-prefs.ts` *(new)*
- Pure TypeScript helpers + `localStorage` persistence (key: `krikbuzz.watchPrefs.v1`):
  - State: `{ mode: "watch" | "tournament"; tournamentId: string | null; watchedCycle: number | null; watchedFixtureId: string | null; lastSeq: number; queuedFixtureIds: string[] }`.
  - Helpers: `toggleFollowTournament`, `toggleFixtureInQueue`, `shouldFollowFixture`, `advanceOnMatchReset`, `recordBallProgress`.
  - Enabling **Follow this tournament** populates `queuedFixtureIds` with all remaining non-completed fixtures in the current season. Unchecking any fixture removes it from `queuedFixtureIds` while staying in the season's custom queue. Ending the season clears auto-follow so the UI stops on the Champion wrap card.

### `src/components/TournamentQueueBar.tsx` *(new)*
- Mobile-first control bar displaying current season fixtures (`QF1–QF4`, `SF1–SF2`, `FINAL`) as compact toggleable chips.
- Includes the **Follow this tournament** switch and per-fixture **Watch / Queue** buttons with clear ARIA labels, keyboard support, loading/empty/error states.

### `src/components/MatchFeedPanel.tsx` *(new)*
- Connects to `/ws?matchId=demo` (live-only on first load) or `/ws?matchId=demo&cycle=<C>&since=<lastSeq>` when resuming.
- Displays live scoreboard + ball-by-ball feed.
- Handles `watch_state` cards:
  - **Case 2a (`match_ended_same_tournament`):** Final scorecard + result, **Replay remaining balls (1 ball/s)** button, and **Watch Live** button.
  - **Case 2b (`tournament_ended`):** Champion wrap card + last match result (if retained), **Follow Season S+N**, and **Watch Live** button.
  - **Case 4 (`expired`):** Archived notice + **Watch Live** button.
- Implements paced **1 ball/s** replay player (`1000ms` interval) fetching `GET /api/matches/demo/balls?cycle=<C>&since=<X>` with Play/Pause, Skip to End, and Stop controls.

### `src/components/PredictionsPanel.tsx` & `src/app/page.tsx`
- Remove hardcoded `&since=0` from `PredictionsPanel.tsx` (connect live-only via `/ws?matchId=...`).
- Mount `TournamentQueueBar` and `MatchFeedPanel` inside the `Live Feed` tab of `src/app/page.tsx`, passing live match updates to the top scoreboard header.

### Documentation & Problem Log
- Add `docs/problem_faced/005-unbounded-replay-and-tournament-retention.md` and update `docs/problem_faced/README.md`.
- Update `docs/problem_faced/001-neon-free-tier-24x7-compute-and-storage.md` with pointer to `SIM_IDLE_TIMEOUT_MS=0` for Supabase Free and entry `005`.
- Update `ARCHITECTURE.md` walkthrough notes on single-match `cycle` replay, Watch/Queue, and `TOURNAMENT_RETENTION_COUNT`.

---

## 6. New Database Schema, Migrations, RLS Policies & Storage Buckets

- No new tables, columns, RLS policies, or storage buckets are required.
- Schema migration delta in `src/server/db/migrations.ts`:
  ```sql
  DROP INDEX IF EXISTS idx_balls_match_seq;
  ```

---

## 7. File Change Summary

| File | Action | What changes |
| :--- | :--- | :--- |
| `src/server/db/migrations.ts` | MODIFY | Remove duplicate `idx_balls_match_seq` and add `DROP INDEX IF EXISTS` |
| `src/server/modules/matches/types.ts` | MODIFY | Add `getBallsForCycle`, `getFixtureByCycle`, `getTournamentById`, `pruneOldestCompletedTournaments`, bounded `getBallsSince` |
| `src/server/modules/matches/pg-store.ts` | MODIFY | Implement tournament-level pruning, cycle lookup, and bounded `getBallsSince` |
| `src/server/modules/matches/memory-store.ts` | MODIFY | Mirror new store methods for unit/E2E tests |
| `src/server/modules/simulator/service.ts` | MODIFY | Wire `TOURNAMENT_RETENTION_COUNT` pruning on new-season rollover |
| `src/server/server.ts` | MODIFY | Pass `TOURNAMENT_RETENTION_COUNT` and `MAX_REPLAY_BALLS` from env |
| `.env.example` | MODIFY | Document `SIM_IDLE_TIMEOUT_MS=0`, `TOURNAMENT_RETENTION_COUNT=1150`, `MAX_REPLAY_BALLS=500` |
| `src/server/modules/matches/index.ts` | MODIFY | Add optional `cycle` filter + `MAX_REPLAY_BALLS` cap on `/balls`; optional `?id=` on `/tournament` |
| `src/server/modules/ws/hub.ts` | MODIFY | Live-only default without `since`, 4-case `cycle` scoping, `MAX_REPLAY_BALLS` cap, `watch_state` / `replay_truncated` events |
| `src/lib/watch-prefs.ts` | CREATE | Pure Watch/Queue preference helpers and `localStorage` persistence |
| `src/components/TournamentQueueBar.tsx` | CREATE | Follow-tournament toggle and per-fixture Watch/Queue chips |
| `src/components/MatchFeedPanel.tsx` | CREATE | Live/scoped feed, Case 2a/2b/4 return cards, 1 ball/s replay player |
| `src/components/PredictionsPanel.tsx` | MODIFY | Remove hardcoded `&since=0` WS query param |
| `src/app/page.tsx` | MODIFY | Wire `TournamentQueueBar`, `MatchFeedPanel`, and live scoreboard header |
| `tests/matches/retention.test.ts` | CREATE | Store tests for tournament pruning, cycle queries, and bounded `getBallsSince` |
| `tests/ws/hub.test.ts` | MODIFY | Add tests for live-only default, `MAX_REPLAY_BALLS`, and 4-case `cycle` scoping |
| `tests/ui/watch-prefs.test.ts` | CREATE | Unit tests for Follow-tournament toggle, custom fixture queue, and season end stop |
| `docs/problem_faced/005-unbounded-replay-and-tournament-retention.md` | CREATE | Log replay spam, duplicate index, and Dec 26 → Jan 12 → Jan 31 retention sizing |
| `docs/problem_faced/001-neon-free-tier-24x7-compute-and-storage.md` | MODIFY | Add pointer to `SIM_IDLE_TIMEOUT_MS=0` for Supabase Free and entry 005 |
| `docs/problem_faced/README.md` | MODIFY | Index entry `005` |
| `ARCHITECTURE.md` | MODIFY | Document scoped replay, Watch/Queue, and tournament retention |

---

## 8. Verification Checklist

1. **Zero pruning Dec 26 → Jan 12:** With `SIM_INTERVAL_MS=2500`, `SIM_IDLE_TIMEOUT_MS=0`, and `TOURNAMENT_RETENTION_COUNT=1150`, completed seasons below 1,150 are retained intact with zero rows deleted.
2. **One-tournament-at-a-time pruning:** When completed season count exceeds `TOURNAMENT_RETENTION_COUNT`, only the oldest completed season's `balls`, `predictions`, `tournament_fixtures`, and `tournaments` row are deleted; active tournament is untouched; `matches.last_seq` never decreases.
3. **Duplicate index removed:** `migrations.ts` no longer creates `idx_balls_match_seq` and drops it if present; `UNIQUE (match_id, seq)` continues enforcing monotonic uniqueness.
4. **Live-only default:** Connecting to `/ws?matchId=demo` with no `since` param sends `connected` followed only by new live balls (zero replay spam).
5. **Automated contract compatibility:** `GET /api/matches/:id/balls?since=<seq>` and `/ws?matchId=demo&since=<seq>` return ascending balls after `seq` without gaps/duplicates; when > `MAX_REPLAY_BALLS` are missed, returns the latest `500` in ascending order with `truncated: true` / `replay_truncated`.
6. **Case 1 (same match):** Reconnecting with `?matchId=demo&cycle=C&since=X` during cycle `C` replays only missed balls from cycle `C`, then streams live.
7. **Case 2a (mid-tournament):** Returning after match `C` ended while Season `S` is still live sends zero skipped-match balls, emits `watch_state("match_ended_same_tournament")`, shows final scorecard + result, and plays remaining balls at **1 ball/s** only when **Replay remaining balls** is clicked.
8. **Case 2b (post-tournament):** Returning after Season `S` ended sends zero old-season balls, emits `watch_state("tournament_ended")`, displays the Champion wrap card, and waits for **Follow Season S+N** / **Watch Live**.
9. **Case 4 (expired):** Returning for a pruned cycle sends zero balls, emits `watch_state("expired")`, and offers **Watch Live**.
10. **Watch / Follow Tournament / Custom Queue:** Toggling **Follow this tournament** selects all remaining fixtures in the season; unchecking specific fixtures builds a custom queue; season end stops on the Champion wrap card.
11. **50-client `< 1s` & build gates:** `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build` all pass with zero failures.
