# 002 — LLM API Key Rate-Limit Exhaustion

**Status:** Mitigated (fallback live; Option B split-key planned for M5/M6)  
**Area:** AI (`M5` chat moderation, `M6a` ball commentary, `M6b` Ask the match)  

## Problem Faced

If a single free-tier LLM API key (e.g., Gemini free tier) is shared across all AI features in Krikbuzz Live, background ball commentary can quickly exhaust the requests-per-minute (RPM) or requests-per-day (RPD) quota:

- **Ball commentary (`M6a`):** 1 ball every `2.5s` = **24 RPM** continuously while active.
- **Fan chat moderation (`M5`):** Up to `5` messages / `10s` per active user.
- **Ask the match (`M6b`):** On-demand user questions.

On a typical ~15 RPM free tier, continuous commentary alone triggers `HTTP 429` errors, starving user-facing **Ask the match** and **chat moderation** requests.

*(Clarification: The LLM never decides the ball outcome — `engine.ts` runs locally with weighted RNG in ~0 ms.)*

## Root Cause

A single shared quota pool was serving both high-frequency background generation (commentary) and latency-sensitive interactive user features (Ask the match & chat moderation).

## Solution

1. **Split Providers / Keys (Option B — chosen direction):**
   - **High-frequency `M6a` ball commentary:** Use **Groq** (`GROQ_API_KEY`, generous fast free-tier RPM) or OpenRouter.
   - **User-facing `M6b` Ask the match + `M5` chat moderation:** Dedicate **Gemini** (`GEMINI_API_KEY`) so background commentary can never exhaust interactive quota.
2. **Already built resilience in `M6a` (`commentary.ts`):**
   - Async/fire-and-forget after WS broadcast — never blocks live ball delivery.
   - `AbortSignal.timeout(AI_TIMEOUT_MS)` (`4000 ms` default) + automatic fallback to deterministic grounded 1-line templates on missing key, `HTTP 429`, `5xx`, malformed JSON, or timeout.
3. **Combined with Idle-Gated Simulator (`001`):**
   - Pausing the `demo` loop when nobody is connected stops unnecessary background LLM commentary calls, protecting daily RPD limits too.

## Trade-Offs

- **Accepted:**
  - Managing **two free API keys** (`GEMINI_API_KEY` + `GROQ_API_KEY`) instead of one in `.env` and deployment config.
  - Slightly lower prose variety when falling back to deterministic templates during a provider outage or `429`.
- **Rejected alternatives:**
  - *Option A (Single key + key-ball-only LLM throttling):* Lower ops overhead (1 key), but drops commentary variety on routine dots/singles. Can still be layered on later if needed.
  - *Unbounded single-key calls:* Too fragile under live judging traffic.

## References

- `src/server/modules/ai/commentary.ts`
- `src/server/modules/ai/templates.ts`
- Env vars: `AI_PROVIDER`, `AI_TIMEOUT_MS`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY` (and `GROQ_API_KEY` planned for M5/M6)
