# Krikbuzz Live — Live Cricket Match Centre with AI

> **Event:** India AI Open — Round 2 (Full Stack Developer · Build)  
> **Architecture:** Single-service Modular Monolith (Next.js + Express + TypeScript + PostgreSQL + `ws`)

---

## 1. Setup Instructions

### Prerequisites
- Node.js 22+
- PostgreSQL 15+ (local or hosted)
- Optional: Redis (not required for single-instance deployment)

### Local Development
```bash
cp .env.example .env
# Fill in DATABASE_URL, JWT_SECRET, and your AI provider key in .env

npm install
npm run dev
```
The unified server starts on `http://localhost:3000` (Next.js UI + `/api/*` + `/ws`).

### Production Build & Start
```bash
npm run build
npm start
```

### Lint, Typecheck & Tests
```bash
npm run lint
npm run typecheck
npm test
```

---

## 2. Environment Variables (`.env.example`)

Copy `.env.example` to `.env` (never commit `.env` or real keys):

| Variable | Description |
| :--- | :--- |
| `PORT` | HTTP/WS port (default `3000`) |
| `NODE_ENV` | `development` or `production` |
| `DATABASE_URL` | PostgreSQL connection string |
| `JWT_SECRET` | Secret used to sign Bearer tokens |
| `MAX_REPLAY_BALLS` | Max balls returned by unscoped `?since=<seq>` replay (default `500`) |
| `AI_PROVIDER` | Fallback LLM provider (`groq`, `gemini`, `openrouter`) |
| `GEMINI_API_KEY` | Gemini API key (optional until M6) |
| `OPENROUTER_API_KEY` | OpenRouter API key (used for free Decisions API moderation & optional AI fallback) |
| `CLOUDFLARE_ACCOUNT_ID` | Optional Cloudflare account ID for Workers AI Clef-Flash moderation |
| `CLOUDFLARE_API_TOKEN` | Optional Cloudflare API token for Workers AI Clef-Flash moderation |
| `CLOUDFLARE_CLEF_MODEL` | Optional Cloudflare moderation model (default `@cf/cloudflare/clef-flash`) |
| `CLOUDFLARE_MODERATION_TIMEOUT_MS` | Timeout for Cloudflare moderation call (default `700`) |
| `MODERATION_PROVIDER` | Primary moderation provider (`openrouter-decisions` or `openai`) |
| `MODERATION_MODEL` | Primary decision model (`antdigital/lingdt-decision-fast-1.0:free` in `.env.example`) |
| `MODERATION_FALLBACK_PROVIDER` | Fallback moderation provider (`openrouter-decisions` or `openai`) |
| `MODERATION_FALLBACK_MODEL` | Fallback decision model (`perplexity/pplx-decider-v1.3:free` in `.env.example`) |
| `MODERATION_TIMEOUT_MS` | Timeout per remote moderation API call (`5000` in `.env.example`, `1500` on Render blueprint) |
| `OPENAI_API_KEY` | Optional OpenAI key enabling `omni-moderation-latest` fallback |

---

## 3. Test Logins

| Role | Email | Password |
| :--- | :--- | :--- |
| `admin` (root) | `admin@krikbuzz.demo` | *(set via `ADMIN_PASSWORD` in `.env` — never commit real passwords)* |
| `admin` (demo, non-root) | `admin1@krikbuzz.demo` | `DemoAdmin@1234` |
| `fan` (demo 1) | `fan1@krikbuzz.demo` | `DemoFan@1234` |
| `fan` (demo 2) | `fan2@krikbuzz.demo` | `DemoFan@1234` |

> **Note:** `admin1@krikbuzz.demo` is a **non-root** invited admin (`isRootAdmin: false`). It can access `/admin`, call `POST /api/matches/:id/simulate`, and moderate **fan** accounts, but cannot add/remove admins or modify the root admin.

---

## 4. Feature Status Checklist

### Mandatory (M1–M7) — All Achieved
- [x] **M1 Auth & roles** — Signup, login, Bearer token, server-enforced `fan` & `admin` roles, root-admin one-time invites (`MAX_ADMINS = 4`), immediate revocation & account suspension (`ACCOUNT_BLOCKED`)
- [x] **M2 Live feed & scorecard** — Sequenced balls (`seq`), legal-ball overs, runs, wickets, run rate
- [x] **M3 Realtime** — `/ws?matchId=<id>&since=<seq>` fan-out `< 1 s`, ordered catch-up replay, shared `MatchLiveProvider`
- [x] **M4 Predictions** — `0-5` / `6-10` / `11+` per over, over-lock, `10`/`3`/`0` scoring, live leaderboard
- [x] **M5 Fan chat** — Tournament-scoped & match-scoped realtime chat with match divider pills, `5` msgs / `10s` rate limit, 3-stage hybrid AI moderation (`HTTP 422`), cross-surface strike log, Community Rules modal & `/admin` repeat-offender queue
- [x] **M6a AI commentary** — Async 1-line ball commentary from ball data only (non-blocking, Groq/template fallback)
- [x] **M6b Ask the match** — DB-grounded Q&A, refuses unanswerable questions, optional auth moderation strike logging
- [x] **M7 Product quality** — Mobile-first (360–430px), loading/empty/error states, sanitized user-facing errors, keyboard & ARIA

### Bonus Features Implemented (Outside M1–M7)
- [x] **Tournament-at-a-time DB retention & rolling prune** (`TOURNAMENT_RETENTION_COUNT=1150`)
- [x] **4-case cycle-scoped WS replay & Watch/Queue UI** with `watch_state` notices and 1 ball/s paced replay
- [x] **Admin invite hierarchy** — Env-only immutable root admin, hashed 24h one-time invites, live DB revocation, `MAX_ADMINS = 4`
- [x] **Cross-surface Ask AI moderation strike logging** feeding the unified `/admin` repeat-offender queue
- [x] **Dual chat room scopes** (`Tournament` room with match divider pills + `This Match` room) and **Community Rules modal**
- [x] **Split LLM routing** (`COMMENTARY_PROVIDER=groq`, `ASK_PROVIDER=gemini`) to avoid quota exhaustion

See [FEATURES.md](./FEATURES.md) for the complete tagged feature breakdown (`required`, `bonus`, `felt necessary`).

---

## 5. WebSocket Contract (`/ws?matchId=<id>&since=<seq>`)

All 10 event types are implemented in `src/server/modules/ws/hub.ts`:

| Event `type` | Purpose |
| :--- | :--- |
| `ball` | Live delivery event with monotonic `seq`, `cycle`, and scorecard snapshot |
| `commentary` | Async commentary patch attached to a delivered `seq` |
| `innings_end` | Innings summary and target |
| `new_innings` | Start of innings 2 with batting/bowling teams and target |
| `match_end` | Winner, result summary, champion (if final), and next-match preview |
| `match_reset` | Next fixture kickoff with tournament round, slot, and toss |
| `leaderboard_update` | Live season & match prediction leaderboard update |
| `replay_truncated` | Notice when `?since=<seq>` exceeds `MAX_REPLAY_BALLS` |
| `watch_state` | Cycle-scoped reconnect status (`match_ended_same_tournament`, `tournament_ended`, `expired`) |
| `chat_message` | Realtime fan chat broadcast |

---

## 5. AI Usage Log

| Date | Feature / Task | Tool / Model | Notes |
| :--- | :--- | :--- | :--- |
| Day 1 (22 Dec 2026) | Modular monolith scaffold, `/api/health`, mobile-first shell, docs, lint/test setup | Antigravity | Verified `GET /api/health` contract, lint, typecheck, and secret hygiene |
| Day 3 (24 Dec 2026) | Tournament-at-a-time DB retention, schema index cleanup, 4-case `cycle`-scoped WS replay, `MAX_REPLAY_BALLS` cap, Watch/Queue UI, & 1 ball/s paced replay | Antigravity (`prompt-to-plan`) | Designed & implemented M1–M5 with 93/93 unit/E2E tests, `typecheck`, `lint`, and `build` passing |
| Day 4 (25 Dec 2026) | M1 Auth, Roles & Admin Hierarchy (`UserStore`, env-only immutable root admin, hashed 24h one-time invites, live DB revocation, login/signup/accept-invite/admin UI) | Antigravity | Completed M1.1–M1.6 on `feat/auth-m1` with bounded rate limiting and zero-conflict simulator guard |
| Day 5 (27 Dec 2026) | M5 Fan Chat, 3-stage Hybrid AI Moderation, Ask AI strike logging & `/admin` repeat-offender moderation panel | Antigravity | Merged Auth M1 + AI Ask + Live/UI branches, implemented M1–M6 with 176 passing tests, `typecheck`, `lint`, and `build` green |
