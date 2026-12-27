# Architecture — Krikbuzz Live

## 1. System Architecture Diagram

```mermaid
flowchart LR
  Client["Mobile-First Next.js Client (PWA)"]
  Server["Unified Node Server (Next.js + Express + ws)"]
  PG[("PostgreSQL")]
  Redis[("Redis Pub/Sub (G1 Optional)")]
  LLM["LLM Provider (Gemini / OpenRouter)"]

  Client -- "HTTP /api/*" --> Server
  Client -- "WS /ws?matchId=demo&since=seq" --> Server
  Server --> PG
  Server -. "G1 fan-out" .-> Redis
  Server -. "Async M6/G2 + M5 moderation" .-> LLM
```

---

## 2. Modular Monolith Folder Structure

All backend domains live as isolated modules inside `src/server/modules/` in a single deployable process:

- `auth/` — Signup, login, password hashing, Bearer token verification, `fan` / `admin` middleware, immutable env-only root admin, hashed 24h one-time invites (`MAX_ADMINS = 4`), live DB revocation & `ACCOUNT_BLOCKED` suspension guards
- `matches/` — Match metadata, ball persistence with monotonic `seq`, catch-up query (`?since=<seq>`), tournament-at-a-time rolling retention
- `stats/` — Pure functions for scorecard math (runs, wickets, legal-ball overs, run rate)
- `predictions/` — Over predictions (`0-5`, `6-10`, `11+`), over-lock check, `10`/`3`/`0` scoring, season & match leaderboards
- `chat/` — Dual-scope (`tournament` / `match`) chat, per-user rate limiter (`5` msgs / `10s` + duplicate flood detection), 3-stage hybrid moderation (`rules` → OpenRouter Decisions → fallback), strike tracking & `/api/admin/moderation/*` routes
- `ai/` — Non-blocking ball commentary (Groq + template fallback), DB-grounded Q&A (`ask`, Gemini + optional auth strike logging)
- `simulator/` — Always-live `demo` match loop (`>= 1` ball every 3s), 8-team knockout tournaments (`QF`/`SF`/`FINAL`), idle-gated loop, admin-only step
- `ws/` — WebSocket hub keyed by `matchId`, replay-before-live on connect, 10-event typed contract (`ball`, `commentary`, `innings_end`, `new_innings`, `match_end`, `match_reset`, `leaderboard_update`, `replay_truncated`, `watch_state`, `chat_message`)

---

## 3. Data Model Outline (PostgreSQL)

- `users`: `id`, `email` (unique), `password_hash`, `name`, `role` (`fan` | `admin`), `created_at`
- `matches`: `id` (e.g. `demo`), `title`, `team_a`, `team_b`, `status`, `cycle`, `current_innings`, `last_seq`, `tournament_id`, `fixture_id`, `created_at`
- `tournaments` & `tournament_fixtures`: 8-team knockout seasons (`QF`, `SF`, `FINAL`) with `cycle` (partially indexed via `idx_tournament_fixtures_cycle`), winner, and innings summaries
- `balls`: `id`, `match_id`, `seq` (monotonic integer per match, `UNIQUE(match_id, seq)`), `cycle`, `innings`, `over_num`, `ball_in_over`, `runs`, `extras_type`, `extras_runs`, `is_wicket`, `batter`, `bowler`, `commentary`, `created_at`
- `predictions`: `id`, `match_id`, `cycle`, `user_id`, `innings`, `over_num`, `bucket` (`0-5` | `6-10` | `11+`), `points`, `created_at` (unique `(match_id, cycle, user_id, innings, over_num)`)
- `chat_messages`: `id`, `match_id`, `tournament_id`, `cycle`, `round`, `slot`, `match_label`, `user_id`, `user_name`, `user_role`, `text`, `created_at`
- `moderation_events`: `id`, `match_id`, `tournament_id`, `cycle`, `user_id`, `user_name`, `surface` (`fan_chat` | `ask_ai`), `message_text`, `decision`, `category`, `reason`, `source`, `model`, `confidence`, `created_at`
- `admin_invites`: hashed 24h one-time invite tokens for root-admin hierarchy (`MAX_ADMINS = 4`)

---

## 3.1 Milestone Status (M1–M7)

- [x] **M1** Auth, roles, root-admin invite hierarchy & suspension guards
- [x] **M2** Live feed, monotonic `seq`, legal-ball scorecard
- [x] **M3** Realtime WebSocket hub (10-event contract) & ordered replay
- [x] **M4** Over predictions (`0-5` / `6-10` / `11+`), over-lock, `10`/`3`/`0` scoring & leaderboards
- [x] **M5** Fan chat (`tournament` / `match`), rate limit, 3-stage hybrid AI moderation & `/admin` repeat-offender queue
- [x] **M6a** Async non-blocking AI commentary (Groq + template fallback)
- [x] **M6b** DB-grounded Ask the Match Q&A with refusal & moderation strikes
- [x] **M7** Mobile-first Indigo Ledger UI, error sanitization, ARIA & keyboard support

---

## 4. Key Trade-Offs (Modular Monolith vs. Microservices)

- **Why Modular Monolith:** Built by 1 developer in a 5-day sprint. Single process, single port, shared TypeScript types, zero network hops between `simulator`, `matches`, `stats`, and `ws`, and one-command deployment.
- **Sub-second Realtime Guarantee:** `simulator` persists the ball with `seq` to Postgres and immediately fans out via in-process `ws` hub (`< 1 s`). AI commentary (`M6a`) runs asynchronously after broadcast so LLM latency never blocks live delivery.
- **Tournament-Based Retention (`TOURNAMENT_RETENTION_COUNT=1150`):** Keeps ~17 days of complete seasons unpruned (e.g., Dec 26 → Jan 12) under Supabase Free's `500 MB` quota, then atomically prunes the oldest completed tournament (`balls` + `predictions` + `tournaments` + cascaded `tournament_fixtures`) on new-season rollover while `matches.last_seq` never resets.
- **Scaling Path (G1):** When scaling beyond 1 instance, `ws/` publishes ball/chat events to Redis pub/sub so any instance can fan out to its connected sockets.

---

## 5. Walkthrough Prep Notes

1. **How a reconnecting fan gets missed balls (without cross-match spam):**
   - Brand-new visitors omit `since` on `/ws?matchId=demo` and connect **live-only** (loading the current scorecard from `GET /api/matches`).
   - Automated contract clients sending `?matchId=demo&since=<seq>` receive ascending balls with `seq > since`, capped at `MAX_REPLAY_BALLS=500` (with a `replay_truncated` notice if older rows were skipped).
   - Returning fans send `?matchId=demo&cycle=<C>&since=<X>` (persisted in `localStorage` with their **Watch / Follow Tournament / Queue** selection). Same-match reconnects replay only `cycle = C`; mid-tournament or post-tournament returns emit `watch_state` (`match_ended_same_tournament`, `tournament_ended`, or `expired`) with zero skipped-match spam and an optional **1 ball/s** paced replay player.
2. **How we stop the AI from inventing stats:** `POST /api/matches/:id/ask` queries structured aggregates and ball rows from Postgres first, passes only those verified facts in the prompt, and explicitly refuses questions not covered by stored data.
3. **What breaks first at 100,000 fans:** Single-node WebSocket connection limits / memory and Postgres read contention on reconnect storms; mitigated by Redis pub/sub horizontal WS fan-out (`G1`), `MAX_REPLAY_BALLS` bounded replay, in-memory/Redis ring buffer for recent `seq` replay, and connection pooling.
