# Features Inventory — Krikbuzz Live

Complete list of implemented features across **M1–M7** and supporting work, tagged by priority/origin:

- **`required`** — Mandatory specification requirement (M1–M7)
- **`bonus`** — Extra feature implemented beyond M1–M7
- **`felt necessary`** — Operational, security, free-tier, or UX safeguard added to keep the app reliable and production-ready

---

## M1 — Auth, Roles & Admin Hierarchy

| Feature | Tag | Notes |
| :--- | :--- | :--- |
| Signup, login, Bearer JWT auth | `required` | Uniform `401` login errors, validation bounds, duplicate `409` |
| Server-enforced `fan` and `admin` roles | `required` | Middleware guards on simulator, predictions, chat, and moderation routes |
| Env-only immutable root admin (`ADMIN_EMAIL` / `ADMIN_PASSWORD`) | `felt necessary` | Prevents role spoofing or accidental promotion from signup |
| Root-admin one-time hashed 24h invites (`MAX_ADMINS = 4`) | `bonus` | `/accept-invite` and `/admin` invite management |
| Live DB revocation & immediate `403 ACCOUNT_BLOCKED` enforcement | `felt necessary` | Blocks active JWTs and logins immediately when suspended or revoked |
| Safe `deleteFanUser` with `confirm: true` guard | `felt necessary` | Protects root admin and admin accounts from accidental deletion |
| Auth-change event sync across browser tabs (`krikbuzz-auth-change`) | `felt necessary` | Keeps `AuthBar`, `FanChatPanel`, and `AskMatchPanel` in sync |

## M2 — Live Feed & Scorecard

| Feature | Tag | Notes |
| :--- | :--- | :--- |
| Sequenced ball feed (`seq`) with `UNIQUE(match_id, seq)` | `required` | Monotonic sequence per match |
| Legal-ball overs, runs, wickets, run rate, target | `required` | Pure scorecard math in `src/server/modules/stats/scorecard.ts` |
| Always-live 8-team knockout tournament simulator (`QF` / `SF` / `FINAL`) | `bonus` | Continuous seasons with fixture transitions and champions |
| Pre-shuffled upcoming seasons & cross-season Watch Queue bar | `bonus` | Let fans follow upcoming fixtures and switch between live/queued matches |
| Tournament-at-a-time DB retention (`TOURNAMENT_RETENTION_COUNT=1150`) | `felt necessary` | Protects free-tier Postgres storage while preserving `matches.last_seq` |
| Idle-gated simulator loop (`SIM_IDLE_TIMEOUT_MS`) | `felt necessary` | Pauses background DB writes when 0 clients are connected (Neon Free safe) |

## M3 — Realtime WebSocket Hub & Replay

| Feature | Tag | Notes |
| :--- | :--- | :--- |
| `/ws?matchId=<id>&since=<seq>` fan-out (`< 1 s`) | `required` | Typed 10-event contract in `src/server/modules/ws/hub.ts` |
| Ordered catch-up replay before live stream | `required` | `seq > since` ascending |
| `MAX_REPLAY_BALLS=500` cap + `replay_truncated` notice | `felt necessary` | Prevents unbounded memory/bandwidth spikes on reconnect |
| 4-case `cycle`-scoped reconnect & `watch_state` events | `bonus` | Avoids cross-match spam; emits `match_ended_same_tournament`, `tournament_ended`, `expired` |
| Shared `MatchLiveProvider` with reconnect backoff | `felt necessary` | Single socket per tab shared across Feed, Predictions, Banner, and Fan Chat |
| 3s HTTP fallback polling when WS is offline | `felt necessary` | Keeps live state updating behind HTTP-only preview proxies |
| 1 ball/s paced replay player for past fixtures | `bonus` | Smooth catch-up experience without flooding the UI |

## M4 — Over Predictions & Leaderboard

| Feature | Tag | Notes |
| :--- | :--- | :--- |
| Over prediction buckets (`0-5`, `6-10`, `11+`) | `required` | Unique constraint per `(match_id, cycle, user_id, innings, over_num)` |
| Server-enforced over-lock check | `required` | Rejects late predictions after over starts |
| `10` / `3` / `0` scoring engine & settlement | `required` | Pure scoring/settlement modules with unit tests |
| Live season & match leaderboard (`leaderboard_update` WS event) | `required` | Updates immediately on over completion |

## M5 — Fan Chat & Moderation

| Feature | Tag | Notes |
| :--- | :--- | :--- |
| Realtime fan chat with WS `chat_message` broadcast | `required` | Authenticated `POST`, public `GET` |
| Per-user rate limit (`5 msgs / 10s` + `Retry-After`) | `required` | Returns HTTP `429` with countdown in composer |
| Duplicate flood detection | `felt necessary` | Prevents copy-paste spam bypassing simple message counts |
| 3-stage hybrid moderation (`rules` → OpenRouter Decisions → fallback) | `required` | Returns HTTP `422` with category, reason, source, and strike count |
| Dual chat scopes (`Tournament` with match divider pills + `This Match`) | `bonus` | Continuous tournament banter plus focused match view |
| Cross-surface strike logging (`fan_chat` + `ask_ai`) | `bonus` | Repeat offenders flagged after `> 5` strikes across both surfaces |
| `/admin` Moderation queue (`Repeat >5`, `All Flagged`, `Blocked`) | `bonus` | Per-user event logs, block/unblock, and safe fan deletion |
| Community Rules modal (composer footer & rejection card) | `felt necessary` | Explains banter rules, rate limits, moderation stages, and 5-strike threshold |
| Long display name truncation with hover `title` | `felt necessary` | Prevents institutional/long names from breaking chat bubble layout |

## M6 — AI Commentary & Ask the Match

| Feature | Tag | Notes |
| :--- | :--- | :--- |
| Async non-blocking 1-line ball commentary (`commentary` WS patch) | `required` | Never delays live ball delivery; template fallback when LLM unavailable |
| DB-grounded `POST /api/matches/:id/ask` with explicit refusal | `required` | Queries Postgres facts first; refuses unanswerable questions |
| Split LLM routing (`COMMENTARY_PROVIDER=groq`, `ASK_PROVIDER=gemini`) | `felt necessary` | Prevents commentary volume from exhausting Ask Q&A quota |
| Optional-auth moderation strike logging on Ask AI | `bonus` | Keeps abusive Q&A prompts tracked alongside Fan Chat strikes |
| Past-match thread selector & persisted Ask chats | `bonus` | Switch between current match and prior tournament fixtures |

## M7 — Product Quality & UI

| Feature | Tag | Notes |
| :--- | :--- | :--- |
| Mobile-first responsive layout (360–430px and desktop) | `required` | Works cleanly across tabs and modals |
| Loading, empty, and error states | `required` | Consistent UX across Feed, Predictions, Ask, Chat, and Admin |
| Keyboard & ARIA accessibility | `required` | Dialog focus/Escape handling, `aria-live`, `aria-pressed`, `role="alert"` |
| Indigo Ledger UI redesign & official SVG team logos | `bonus` | CSS modules theme with fallback crest SVGs and `/profile` page |
| Error sanitization & removal of internal debug tags | `felt necessary` | Hides raw HTTP status codes/`5xx` bodies and removes `llm`/`fallback`/`patch` badges |
| `404` vs `501` chat availability handling | `felt necessary` | Shows clear unavailable message on `404` instead of preview-mode banner |
