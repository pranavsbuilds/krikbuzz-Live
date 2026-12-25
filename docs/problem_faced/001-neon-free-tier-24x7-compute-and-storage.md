# 001 — Neon Free-Tier 24/7 Compute & Storage Exhaustion

**Status:** Solved  
**Area:** Infrastructure / Database (`PostgreSQL` on Neon Free) / Ball Simulator  

## Problem Faced

Running the always-live `demo` ball simulator unconditionally 24/7 (1 ball every `2.5s`) causes two hard-cap failures on **Neon Free** before the **31 Jan** judging window ends:

1. **Compute exhaustion (100 CU-hours/month hard cap):**
   - Neon Free scales to zero only after 5 minutes of inactivity (cannot be disabled).
   - Writing a ball every `2.5s` keeps the DB awake 100% of the time.
   - At the minimum `0.25 CU` compute size: `0.25 × 730 hrs/month = 182.5 CU-hours` → **hard suspension** until the next billing cycle.
2. **Storage growth (1 GB cap):**
   - `24 balls/min × 60 × 24 × 35 days ≈ 1.2 million rows` (plus commentary text and indexes), steadily eating toward the 1 GB limit.
3. **Downstream LLM waste:**
   - Unconditional background ticks also trigger async commentary calls when zero fans are watching.

## Root Cause

`DemoSimulatorLoop` ticked on a blind timer regardless of whether any WebSocket client or REST consumer was active, and `balls` rows accumulated indefinitely with no retention cap.

## Solution

Stay on **Neon Free** with two lightweight protections:

1. **Idle-Gated Simulator (`SIM_IDLE_TIMEOUT_MS`, default `180000` ms / 3 min):**
   - Track `lastActivityAt` across:
     - Connected WebSocket clients on `/ws` (`activeConnections > 0` keeps the loop awake continuously)
     - REST match/tournament reads: `GET /api/matches`, `GET /api/matches/:id/balls`, `GET /api/tournament`
     - Admin triggers: `POST /api/matches/:id/simulate`
   - **Explicitly exclude `GET /api/health`** so uptime monitors do not keep Neon awake 24/7.
   - When idle (`activeConnections === 0` and idle duration ≥ `SIM_IDLE_TIMEOUT_MS`), pause ticks → zero DB queries → Neon scales cleanly to zero after 5 minutes.
   - The instant a fan, judge, or automated test hits `/ws`, `/api/matches`, `/api/balls`, `/api/tournament`, or `/simulate`, `touchActivity()` wakes the loop immediately.
   - *Projected usage:* Even at 2 hrs/day of active traffic, `0.25 CU × 60 hrs/month = 15 CU-hrs/month` (~85% headroom).

2. **Rolling Ball Retention (`BALL_RETENTION_COUNT`, default `5000`):**
   - On match rollover (`match_reset`), prune old ball rows where `seq <= current_last_seq - BALL_RETENTION_COUNT`.
   - **`matches.last_seq` never resets**, so `seq` remains strictly increasing and gapless forever for connected and reconnecting clients.

## Trade-Offs

- **Accepted:**
  - **Cold wake latency (~300–800 ms)** on the very first request after Neon scales to zero. Subsequent live WS balls still fan out in `< 1 s`.
  - **Bounded replay history** (latest `5,000` balls, ~3.5 hours of continuous T5 action). Clients offline longer than that won't see very old cycles, which is acceptable for a live demo match.
- **Rejected alternatives:**
  - *Supabase Free:* No CU-hr cap, but pauses inactive projects after 7 days and caps storage at 500 MB.
  - *Render Free Postgres:* Expires after 30 days (risky before 31 Jan).

## References

- `src/server/modules/simulator/loop.ts`
- `src/server/modules/simulator/service.ts`
- `src/server/modules/matches/pg-store.ts` & `memory-store.ts`
- Env vars: `SIM_IDLE_TIMEOUT_MS`, `BALL_RETENTION_COUNT`
- See also: [005 — Unbounded Replay Spam, Duplicate Index & 38-Day Free-Tier Retention](./005-unbounded-replay-and-tournament-retention.md) (for running 24/7 with `SIM_IDLE_TIMEOUT_MS=0` + `TOURNAMENT_RETENTION_COUNT=1150` on Supabase Free).
