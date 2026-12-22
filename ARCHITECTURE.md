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

- `auth/` — Signup, login, password hashing, Bearer token verification, `fan` / `admin` middleware
- `matches/` — Match metadata, ball persistence with monotonic `seq`, catch-up query (`?since=<seq>`)
- `stats/` — Pure functions for scorecard math (runs, wickets, legal-ball overs, run rate)
- `predictions/` — Over predictions (`0-5`, `6-10`, `11+`), over-lock check, `10`/`3`/`0` scoring, leaderboard
- `chat/` — Per-match rate limiter (`5` msgs / `10s`), AI moderation gate (`HTTP 422`), persistence & broadcast
- `ai/` — Non-blocking ball commentary, DB-grounded Q&A (`ask`), moderation classifier, innings summary (`G2`)
- `simulator/` — Always-live `demo` match loop (`>= 1` ball every 3s) + admin-only step
- `ws/` — WebSocket hub keyed by `matchId`, replay-before-live on connect, optional Redis pub/sub (`G1`)

---

## 3. Data Model Outline (PostgreSQL)

- `users`: `id`, `email` (unique), `password_hash`, `name`, `role` (`fan` | `admin`), `created_at`
- `matches`: `id` (e.g. `demo`), `title`, `team_a`, `team_b`, `status`, `current_innings`, `created_at`
- `balls`: `id`, `match_id`, `seq` (monotonic integer per match), `innings`, `over_num`, `ball_in_over`, `runs`, `extras_type`, `extras_runs`, `is_wicket`, `batter`, `bowler`, `commentary`, `created_at`
- `predictions`: `id`, `match_id`, `user_id`, `innings`, `over_num`, `bucket` (`0-5` | `6-10` | `11+`), `points`, `created_at` (unique `(match_id, user_id, innings, over_num)`)
- `chat_messages`: `id`, `match_id`, `user_id`, `text`, `created_at`

---

## 4. Key Trade-Offs (Modular Monolith vs. Microservices)

- **Why Modular Monolith:** Built by 1 developer in a 5-day sprint. Single process, single port, shared TypeScript types, zero network hops between `simulator`, `matches`, `stats`, and `ws`, and one-command deployment.
- **Sub-second Realtime Guarantee:** `simulator` persists the ball with `seq` to Postgres and immediately fans out via in-process `ws` hub (`< 1 s`). AI commentary (`M6a`) runs asynchronously after broadcast so LLM latency never blocks live delivery.
- **Scaling Path (G1):** When scaling beyond 1 instance, `ws/` publishes ball/chat events to Redis pub/sub so any instance can fan out to its connected sockets.

---

## 5. Walkthrough Prep Notes

1. **How a reconnecting fan gets missed balls:** Client persists last received `seq` locally and reconnects to `/ws?matchId=<id>&since=<seq>` (or `GET /api/matches/:id/balls?since=<seq>`). Server replays all persisted balls with `seq > since` in ascending order before streaming live balls.
2. **How we stop the AI from inventing stats:** `POST /api/matches/:id/ask` queries structured aggregates and ball rows from Postgres first, passes only those verified facts in the prompt, and explicitly refuses questions not covered by stored data.
3. **What breaks first at 100,000 fans:** Single-node WebSocket connection limits / memory and Postgres read contention on reconnect storms; mitigated by Redis pub/sub horizontal WS fan-out (`G1`), in-memory/Redis ring buffer for recent `seq` replay, and connection pooling.
