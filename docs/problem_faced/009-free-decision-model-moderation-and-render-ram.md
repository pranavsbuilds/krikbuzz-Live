# 009 — Free Decision-Model Moderation & Render Free RAM Constraints

**Status:** Solved  
**Area:** Fan Chat & Ask AI Moderation (`M5`, `M6b`, `/admin`)  

## Problem Faced

For Krikbuzz Live's live cricket fan chat and Ask AI surface, moderation needed to:
1. Run safely inside **Render Free (`512 MB` RAM)** with zero self-hosted PyTorch/transformer models.
2. Catch both English abuse and Roman-Hindi (Hinglish) slurs + betting/Telegram/WhatsApp spam that English-centric APIs miss.
3. Avoid over-blocking passionate cricket banter (*"MI is getting destroyed, awful bowling!"*).
4. Stay resilient when free-tier decision models rotate, rate-limit (`HTTP 429`), or drop providers (for example, `inception/mercury-decide:free` had no active provider on OpenRouter after November 2026).

## Root Cause

- Self-hosting a multilingual toxicity model exceeds Render Free's `512 MB` container limit alongside Next.js + Express + WebSocket state.
- Relying on a single free external API creates a single point of failure under live judging traffic and misses Hinglish profanity and cricket spam links.
- Decision models take untrusted text in `state`, so without input isolation and numeric validation, prompt injection or malformed responses could bypass checks.

## Solution

Implemented a zero-dependency **3-stage hybrid moderation engine** (`src/server/modules/chat/moderation.ts`):
1. **Stage 1 (`0 ms`, local deterministic rules):** Catches betting/phishing/Telegram/WhatsApp links, duplicate-message floods (`3x / 10s`), caps/char floods, and English + Hinglish slurs/threats with leetspeak normalization and word boundaries.
2. **Stage 2 (Primary free Decision API, `1500 ms` timeout):** Uses OpenRouter Decisions API (`perplexity/pplx-decider-v1.3:free`) with `state: { message, context }` isolation and banter-calibrated `noul` thresholds (`threat >= 0.45`, `hate >= 0.50`, `sexual >= 0.60`, `harassment >= 0.72`, `spam >= 0.70`).
3. **Stage 3 (Fallback):** Falls over to `antdigital/lingdt-decision-fast-1.0:free` (or OpenAI `omni-moderation-latest` when `OPENAI_API_KEY` is configured), and finally fails open to Stage 1 rules (`source: "fallback_rules"`) so live chat never crashes with `HTTP 503`.
4. **Repeat-offender admin safety:** Logs blocked events across both `fan_chat` and authenticated `ask_ai` surfaces into `moderation_events` (retained 30 days / `5,000` rows), surfaces `> 5` strike repeat offenders in `/admin`, and enforces immediate `403 ACCOUNT_BLOCKED` revocation on active JWTs via `createAuthGuards`.

## Trade-Offs

- **Accepted:**
  - When all external API keys are absent or rate-limited, subtle semantic harassment outside Stage 1 rules fails open rather than blocking legitimate fans with `HTTP 503`.
  - Curated regex/blocklist rules require occasional tuning for creative obfuscation.
- **Rejected alternatives:**
  - *Self-hosting `Horizon-Labs/multilingual-toxicity-small`:* Too heavy for Render Free `512 MB` RAM.
  - *Hard-failing with `HTTP 503` on moderation API outage:* Too fragile for a live hackathon demo.

## References

- `src/server/modules/chat/moderation.ts`
- `src/server/modules/chat/rate-limit.ts`
- `src/server/modules/chat/admin.ts`
- Env vars: `MODERATION_PROVIDER`, `MODERATION_MODEL`, `MODERATION_FALLBACK_PROVIDER`, `MODERATION_FALLBACK_MODEL`, `MODERATION_TIMEOUT_MS`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY`
