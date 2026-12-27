# 011 — 4-Layer Moderation Pipeline & Cloudflare Workers AI (`@cf/cloudflare/clef-flash`)

## 1. Problem Faced
OpenRouter free-tier decision models (`perplexity/pplx-decider-v1.3:free` and `antdigital/lingdt-decision-fast-1.0:free`) exhibited `3.3–3.6s` latency and `429` rate limits during live testing, forcing `MODERATION_TIMEOUT_MS` up to `5000ms` to avoid fail-open misses. Additionally, Stage 1 rules needed stronger normalization against spaced-token (`b e t t i n g`, `k y s`), repeated-character (`fuuuuck`), combining-mark, and zero-width obfuscation.

## 2. Root Cause
- Relying on free-tier OpenRouter decision endpoints as the primary Stage 2 scorer adds multi-second tail latency to `POST /api/matches/:id/chat`.
- Basic leetspeak folding alone did not normalize spaced-out characters, combining diacritics, or repeated-character padding.

## 3. Solution
Implemented the 4-layer moderation upgrade in `src/server/modules/chat/moderation.ts`:
- **L0 Normalize:** NFKC normalization, zero-width stripping (`\u200B-\u200D\uFEFF\u2060`), combining mark stripping (`\p{Mn}`), spaced-token collapse (`b e t t i n g` -> `betting`), repeat collapse (`fuuuuck` -> `fuck`), and expanded leetspeak folding (`0/1/3/4/5/7/@/$`) for matching only.
- **L1 Deterministic Gate:** Matches spam, betting, slur, and threat patterns against raw, collapsed, and leet-folded forms in `<4ms`.
- **L2 Cloudflare Workers AI (`@cf/cloudflare/clef-flash`):** Added `cloudflare-clef` provider (`callCloudflareClef`) using typed `noul` questions + `choice` (`action: allow | review | block`), `rejectIfBusy: true`, user text isolated in `state.message`, and a `700ms` default deadline (`DEFAULT_CLOUDFLARE_CLEF_TIMEOUT_MS`). Automatically selected as primary when `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` are set.
- **L3/L4 Policy & Fallback:** Flags gray-zone / `action === "review"` messages without false-positive blocking, and falls back to OpenRouter Decisions -> OpenAI Moderation -> `fallback_rules` on timeout or `429`/`5xx`. Updated `moderation_events.source` `CHECK` constraint in `src/server/db/migrations.ts` to allow `'cloudflare_clef'`.

## 4. Trade-Offs
- Requires `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in `.env.local` / production env to activate L2 Clef-Flash; when unset, the pipeline seamlessly falls back to OpenRouter Decisions.
- `700ms` deadline prioritizes chat responsiveness over waiting on slow remote calls, relying on OpenRouter/fail-open fallback if Cloudflare is busy.

## 5. References
- `src/server/modules/chat/moderation.ts`
- `src/server/db/migrations.ts`
- `src/components/FanChatPanel.tsx`
- `tests/chat/moderation.test.ts`
- `.env.example`
