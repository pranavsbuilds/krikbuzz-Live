# Krikbuzz Live — Live Cricket Match Centre with AI

> **Event:** India AI Open — Round 2 (Full Stack Developer · Build)  
> **Architecture:** Single-service Modular Monolith (Next.js + Express + TypeScript + PostgreSQL + `ws`)

---

## 1. Setup Instructions

### Prerequisites
- Node.js 22+
- PostgreSQL 15+ (local or hosted)
- Optional: Redis (for G1 2-instance WebSocket pub/sub scaling)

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
| `REDIS_URL` | Optional Redis URL for G1 WebSocket pub/sub |
| `SIM_IDLE_TIMEOUT_MS` | Idle pause timeout in ms (`0` for 24/7 on Supabase Free; `180000` on Neon Free) |
| `TOURNAMENT_RETENTION_COUNT` | Completed tournaments kept before rolling prune (default `1150`) |
| `MAX_REPLAY_BALLS` | Max balls returned by unscoped `?since=<seq>` replay (default `500`) |
| `AI_PROVIDER` | LLM provider (`gemini`, `openrouter`, etc.) |
| `GEMINI_API_KEY` | Gemini API key (optional until M6) |
| `OPENROUTER_API_KEY` | OpenRouter API key (used for free Decisions API moderation & optional AI fallback) |
| `MODERATION_PROVIDER` | Primary moderation provider (`openrouter-decisions` or `openai`) |
| `MODERATION_MODEL` | Primary decision model (default `perplexity/pplx-decider-v1.3:free`) |
| `MODERATION_FALLBACK_PROVIDER` | Fallback moderation provider (`openrouter-decisions` or `openai`) |
| `MODERATION_FALLBACK_MODEL` | Fallback decision model (default `antdigital/lingdt-decision-fast-1.0:free`) |
| `MODERATION_TIMEOUT_MS` | Timeout per remote moderation API call (default `1500`) |
| `OPENAI_API_KEY` | Optional OpenAI key enabling `omni-moderation-latest` fallback |

---

## 3. Test Logins (Placeholder — M1)

> To be seeded in Day 2 when M1 Auth & Roles is implemented.

| Role | Email | Password |
| :--- | :--- | :--- |
| `fan` | `fan@krikbuzz.demo` | *(set via seed script)* |
| `admin` | `admin@krikbuzz.demo` | *(set via seed script)* |

---

## 4. Feature Status Checklist

### Mandatory (M1–M7)
- [x] **M1 Auth & roles** — Signup, login, Bearer token, server-enforced `fan` & `admin` roles, root-admin one-time invites (`MAX_ADMINS = 4`), immediate revocation & account suspension (`ACCOUNT_BLOCKED`)
- [x] **M2 Live feed & scorecard** — Sequenced balls (`seq`), legal-ball overs, runs, wickets, run rate
- [x] **M3 Realtime** — `/ws?matchId=<id>&since=<seq>` fan-out `< 1 s`, ordered catch-up replay, shared `MatchLiveProvider`
- [x] **M4 Predictions** — `0-5` / `6-10` / `11+` per over, over-lock, `10`/`3`/`0` scoring, live leaderboard
- [x] **M5 Fan chat** — Tournament-scoped realtime chat with match divider pills, `5` msgs / `10s` rate limit, 3-stage hybrid AI moderation (`HTTP 422`), cross-surface strike log & `/admin` repeat-offender queue
- [x] **M6a AI commentary** — Async 1-line ball commentary from ball data only (non-blocking, Groq/template fallback)
- [x] **M6b Ask the match** — DB-grounded Q&A, refuses unanswerable questions, optional auth moderation strike logging
- [x] **M7 Product quality** — Mobile-first (360–430px), loading/empty/error states, keyboard & ARIA

### Good to Have (G1–G2)
- [ ] **G1** — Scale WebSocket hub across 2 instances with Redis pub/sub
- [ ] **G2** — AI innings summary with 3 highlights when an innings ends

### Bonus
- [ ] Push notifications for wickets
- [ ] Offline-resilient PWA for the scorecard
- [ ] Voice "Ask the match"

---

## 5. AI Usage Log

| Date | Feature / Task | Tool / Model | Notes |
| :--- | :--- | :--- | :--- |
| Day 1 (22 Dec 2026) | Modular monolith scaffold, `/api/health`, mobile-first shell, docs, lint/test setup | Antigravity | Verified `GET /api/health` contract, lint, typecheck, and secret hygiene |
| Day 3 (24 Dec 2026) | Tournament-at-a-time DB retention, schema index cleanup, 4-case `cycle`-scoped WS replay, `MAX_REPLAY_BALLS` cap, Watch/Queue UI, & 1 ball/s paced replay | Antigravity (`prompt-to-plan`) | Designed & implemented M1–M5 with 93/93 unit/E2E tests, `typecheck`, `lint`, and `build` passing |
| Day 4 (25 Dec 2026) | M1 Auth, Roles & Admin Hierarchy (`UserStore`, env-only immutable root admin, hashed 24h one-time invites, live DB revocation, login/signup/accept-invite/admin UI) | Antigravity | Completed M1.1–M1.6 on `feat/auth-m1` with bounded rate limiting and zero-conflict simulator guard |
| Day 5 (27 Dec 2026) | M5 Fan Chat, 3-stage Hybrid AI Moderation, Ask AI strike logging & `/admin` repeat-offender moderation panel | Antigravity | Merged Auth M1 + AI Ask + Live/UI branches, implemented M1–M6 with 176 passing tests, `typecheck`, `lint`, and `build` green |
