# 010 — Fan Chat & Moderation Live-Test Fixes (Pooler Timeouts, Silent Errors, OpenRouter Latency, Strike UX)

## 1. Problem Faced
Local live & browser testing of `feat/fan-chat-moderation` surfaced five issues:
1. **Supabase Session Pooler (`:5432`) timeouts on `/admin`:** Bursty concurrent `/admin` requests alongside the 2.5s simulator loop and async commentary saturated `PG_POOL_MAX=10` / `PG_POOL_CONNECTION_TIMEOUT_MS=10000`, causing `timeout exceeded when trying to connect` and `500` errors on `/api/admin/moderation/offenders`.
2. **Silent network failures in `ModerationAdminCard`:** `handleBlock`, `handleUnblock`, and `handleDelete` in `src/components/ModerationAdminCard.tsx` used `try { ... } finally { setBusyId(null); }` with no `catch` block, swallowing network/timeout errors without updating `notice`.
3. **Stage 2 AI moderation failing open at `1500ms`:** Direct probes showed `perplexity/pplx-decider-v1.3:free` taking ~3.6s (`HTTP 429`) and `antdigital/lingdt-decision-fast-1.0:free` taking ~3.3s (`HTTP 200`), causing `MODERATION_TIMEOUT_MS=1500` to abort and fail open on toxic messages.
4. **5-strike UX mismatch (`Strike 6/5`):** Backend flags repeat offenders at `> 5` strikes for manual admin review without auto-suspending, while `FanChatPanel` and `AskMatchPanel` rendered `Strike ${strikeCount}/5` (displaying `Strike 6/5` on a 6th violation).
5. **Missing `matchLabel` badge in `FanChatPanel`:** Chat messages returned `matchLabel` (e.g., `FINAL · RR vs CSK`), but `FanChatPanel` only rendered `userName` and timestamp.

## 2. Root Cause
- Default `buildPoolConfig` values (`max: 10`, `connectionTimeoutMillis: 10000`) are too aggressive for Supabase's Session Mode pooler (`:5432`).
- Missing `catch` blocks in `ModerationAdminCard.tsx` action handlers.
- Free-tier OpenRouter decision models regularly exceed `1500ms` and `pplx-decider-v1.3:free` hits `429` more frequently.
- UI copy implied a hard `5/5` auto-suspension cap instead of the actual `> 5` admin review threshold.

## 3. Solution
1. **Pooler defaults (`src/server/db/index.ts`, `.env.example`):** Automatically default `PG_POOL_MAX=5` and `PG_POOL_CONNECTION_TIMEOUT_MS=25000` when `buildPoolConfig` detects a Supabase Session Mode pooler URL (`*.pooler.supabase.com:5432`), while keeping `10` / `10000` for `:6543` transaction pooler and other hosts.
2. **Admin error surfacing (`src/components/ModerationAdminCard.tsx`):** Added `catch` blocks to `handleBlock`, `handleUnblock`, and `handleDelete` to display clear network error messages via `setNotice(...)`.
3. **Moderation defaults (`src/server/modules/chat/moderation.ts`, `.env.example`):** Switched `DEFAULT_MODERATION_MODEL` to `antdigital/lingdt-decision-fast-1.0:free` (with `perplexity/pplx-decider-v1.3:free` as fallback) and raised `DEFAULT_MODERATION_TIMEOUT_MS` from `1500` to `5000`.
4. **Strike copy & `matchLabel` (`src/components/FanChatPanel.tsx`, `src/components/AskMatchPanel.tsx`):** Updated strike copy to `Strikes: N (flagged for review after 5)` and rendered `msg.matchLabel` as a subtle `.status-pill` badge next to the author name.

## 4. Trade-Offs
- Raising `DEFAULT_MODERATION_TIMEOUT_MS` to `5000ms` reduces fail-open misses on free-tier OpenRouter decision models, at the cost of slightly higher worst-case `POST /chat` latency when Stage 2 is invoked. (A future upgrade to Cloudflare Workers AI `@cf/cloudflare/clef-flash` is noted in the test report for `<700ms` p90 latency.)
- Keeping manual admin review after 5 strikes instead of auto-suspending avoids false-positive lockouts from AI moderation, while the updated copy removes the confusing `6/5` display.

## 5. References
- `src/server/db/index.ts`, `tests/db/pool.test.ts`
- `src/components/ModerationAdminCard.tsx`
- `src/server/modules/chat/moderation.ts`, `.env.example`
- `src/components/FanChatPanel.tsx`, `src/components/AskMatchPanel.tsx`
