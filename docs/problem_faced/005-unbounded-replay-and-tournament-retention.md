# 005 — Unbounded Replay Spam, Duplicate Index & 38-Day Free-Tier Retention

**Status:** Solved  
**Area:** Database (`PostgreSQL` on Supabase Free) / WebSocket Hub (`ws`) / Match Simulator  

## Problem Faced

Running the `demo` simulator continuously 24/7 (`SIM_INTERVAL_MS=2500`, `SIM_IDLE_TIMEOUT_MS=0`) from **26 Dec 2026** through **11 Jan 2027** (judging results) and **31 Jan 2027** (internship review window, 36–38 days total) exposed three compounding issues:

1. **Unbounded replay spam (`since=0`):**
   - `PgMatchStore.getBallsSince` had no `LIMIT` and no `cycle` filter.
   - `MatchWsHub` defaulted omitted `since` to `0`, and `PredictionsPanel.tsx` hardcoded `&since=0`.
   - On a 17-day-old database (~522,000 rows), every new visitor or returning fan would trigger a ~522K-row query and ~200+ MB WebSocket dump — risking Node OOM, browser freezes, and exhausting Supabase Free's `5 GB/month` egress quota in ~25 visitors.
2. **Duplicate index & partial pruning:**
   - `migrations.ts` created `idx_balls_match_seq` on `(match_id, seq)`, duplicating the implicit index from `UNIQUE (match_id, seq)` (~25–30 MB wasted at 525K rows).
   - `pruneBallsBefore` deleted only `balls` rows, leaving `tournaments`, `tournament_fixtures` (JSONB innings summaries), and `predictions` growing indefinitely, and risking half-deleted matches.
3. **38-day Supabase Free storage budget (`500 MB` quota):**
   - Keeping all deliveries from 26 Dec → 12 Jan (17 days) uses ~275–345 MB (safely under `500 MB`), whereas running unpruned through 31 Jan grows to ~600–820 MB.

## Root Cause

- Replay was keyed only on raw `seq` with no match-cycle boundary or `LIMIT`, and clients lacked `Watch` / `Queue` state to distinguish same-match reconnects from post-match or post-tournament returns.
- Retention operated on raw `seq` thresholds rather than complete tournament lifecycles.

## Solution

1. **One-tournament-at-a-time pruning (`TOURNAMENT_RETENTION_COUNT=1150`):**
   - On each new-season `match_reset`, `PgMatchStore.pruneOldestCompletedTournaments` atomically deletes the oldest overflow `completed` tournament's `balls`, `predictions`, `tournaments`, and cascaded `tournament_fixtures` (skipping `cycle IS NULL` fast-simulated fixtures, excluding active/live tournaments via `NOT IN (SELECT tournament_id FROM matches WHERE tournament_id IS NOT NULL)`), while keeping `matches.last_seq` strictly monotonic.
   - At `1150` completed tournaments (~17 days at `2.5s`/ball), **zero rows are pruned from Dec 26 → Jan 12**, then the oldest completed season rolls off cleanly as each new season starts through Jan 31.
2. **Schema index cleanup:**
   - Removed duplicate `idx_balls_match_seq` (`DROP INDEX IF EXISTS idx_balls_match_seq;`).
   - Added partial index `idx_tournament_fixtures_cycle ON tournament_fixtures (cycle) WHERE cycle IS NOT NULL` for fast `getFixtureByCycle(cycle)` lookups.
3. **Match-scoped & bounded replay (`MAX_REPLAY_BALLS=500`):**
   - `/ws?matchId=demo` with no `since` defaults to **live-only** (and `PredictionsPanel.tsx` no longer sends `&since=0`).
   - Unscoped `?since=<seq>` (used by automated grading tests) returns ascending `seq > since`, capped at `MAX_REPLAY_BALLS=500` with `replay_truncated` / `truncated: true` if older balls were skipped.
   - Scoped `?matchId=demo&cycle=<C>&since=<X>` handles all 4 real-world fan return cases (`same_match`, `match_ended_same_tournament`, `tournament_ended`, `expired`) via `watch_state` events, paired with client-side **Watch**, **Follow this tournament**, per-fixture **Queue** chips, and **1 ball/s** paced replay for finished matches.

## Trade-Offs

- **Accepted:**
  - Seasons older than ~17 days (`TOURNAMENT_RETENTION_COUNT=1150`) are archived off after Jan 12 so total DB size stays below Supabase Free's `500 MB` quota without paid billing.
  - Watch/Queue preferences live in `localStorage` rather than a new server table, trading cross-device sync for zero extra DB writes and faster delivery.
  - Automated `?since=0` clients beyond 500 missed balls receive the latest 500 deliveries plus a `replay_truncated` notice instead of an unbounded dump.
- **Rejected alternatives:**
  - *Paid Neon/Supabase plans:* Neither accepts UPI/NetBanking (international credit/debit card required).
  - *Splitting across two Neon Free accounts:* `0.25 CU × 24h` burns 100 CU-hrs in ~16.6 days, and swapping `DATABASE_URL` breaks existing user logins and `seq` continuity.

## References

- `src/server/db/migrations.ts`
- `src/server/modules/matches/pg-store.ts` & `memory-store.ts`
- `src/server/modules/ws/hub.ts`
- `src/lib/watch-prefs.ts`
- `src/components/MatchFeedPanel.tsx` & `TournamentQueueBar.tsx`
- Env vars: `SIM_IDLE_TIMEOUT_MS=0`, `TOURNAMENT_RETENTION_COUNT=1150`, `MAX_REPLAY_BALLS=500`
