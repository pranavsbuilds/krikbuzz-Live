# Problems Faced Log

A running log of real engineering, infrastructure, and trade-off problems encountered while building **Krikbuzz Live**, how each was solved, and what trade-offs were accepted.

## Index

| ID | Problem | Status | Solution Summary |
| :--- | :--- | :--- | :--- |
| [001](./001-neon-free-tier-24x7-compute-and-storage.md) | Neon Free-tier 100 CU-hr & 1 GB storage exhaustion from 24/7 demo simulator | Solved | Idle-gated `DemoSimulatorLoop` (`SIM_IDLE_TIMEOUT_MS`) + rolling ball retention (`BALL_RETENTION_COUNT`) while keeping `matches.last_seq` strictly monotonic |
| [002](./002-llm-api-key-rate-limit-exhaustion.md) | LLM API key rate-limit exhaustion across commentary, chat moderation, and Ask the match | Mitigated (Option B planned for M5/M6) | Split API keys/providers (e.g., Groq for high-frequency commentary, Gemini for Ask + moderation) + existing deterministic template fallback on timeout/429 |
| [003](./003-tsc-commonjs-json-import-attribute.md) | `tsc -p tsconfig.server.json` failed on `with { type: "json" }` import attribute | Solved | Removed the ESM import attribute so `teams.json` compiles cleanly under NodeNext/CommonJS and is emitted to `dist/` |
| [004](./004-windows-node-env-start-script.md) | `npm run start` failed on Windows (`'NODE_ENV' is not recognized`) | Solved | Added `cross-env` to `dependencies` and prefixed `npm run start` with `cross-env` |
| [005](./005-unbounded-replay-and-tournament-retention.md) | Unbounded `since=0` replay spam, duplicate index, & 38-day Supabase Free storage cap | Solved | Live-only WS default, `MAX_REPLAY_BALLS=500`, 4-case `cycle`-scoped `watch_state`, Watch/Queue UI, dropped duplicate index, & `TOURNAMENT_RETENTION_COUNT=1150` |
| [006](./006-supabase-ssl-and-idle-timeout-defaults.md) | Supabase `pg` SSL `sslmode` override & `SIM_IDLE_TIMEOUT_MS=180000` fallback mismatch | Solved | Defaulted `parseIdleTimeoutMs` to `0` (24/7 continuous ticking); added `buildPoolConfig` stripping `sslmode`, Supabase SSL, pool caps/timeouts, and `pool.on("error")` |
| [007](./007-render-next-config-ts-oom-runtime.md) | Render Free OOM crash at startup from `next.config.ts` triggering `yarn add typescript` | Solved | Replaced `next.config.ts` with `next.config.mjs` (JSDoc typed) and updated `Dockerfile` so the pruned prod image needs zero runtime `typescript` |
| [008](./008-duplicate-ws-and-reconnect-bugs.md) | 3 duplicate WS sockets/tab, missing reconnect, missing `match_reset.tournamentId`, & async races | Solved | Consolidated onto shared `MatchLiveProvider` (`1` WS/tab), backoff + `online`/`visibility` recovery, `WsMatchResetMessage.tournamentId`, `.unref()` heartbeat, `isStaleMatchSnapshot`, & `tokenRef` guard |
| [009](./009-free-decision-model-moderation-and-render-ram.md) | Free-tier moderation API outage/rotation, Hinglish gaps, & Render Free `512 MB` RAM cap | Solved | 3-stage hybrid pipeline (rules -> `pplx-decider-v1.3:free` -> `lingdt-decision-fast-1.0:free` / optional `omni-moderation-latest` -> fail-open rules) + cross-surface strike log & live JWT blocking |
| [010](./010-fan-chat-live-test-fixes.md) | Supabase `:5432` pooler timeouts, silent admin delete/block errors, `1500ms` moderation fail-open, `6/5` strike UX, & missing `matchLabel` | Solved | Auto `max=5`/`25s` timeout on `:5432` pooler, `catch` error notices in `ModerationAdminCard`, `5000ms` + `lingdt-decision-fast-1.0:free` default, review-threshold strike copy, & `matchLabel` badge |
| [011](./011-cloudflare-clef-flash-moderation.md) | OpenRouter `3.3–3.6s` moderation latency & obfuscation bypasses (spaced tokens, combining marks, repeats) | Solved | 4-layer pipeline: L0 normalization + L1 gate + Cloudflare Workers AI `@cf/cloudflare/clef-flash` (`700ms`, `noul`+`choice`, `rejectIfBusy`) + OpenRouter/fail-open fallback |

## Entry Template

When logging a new problem, create `docs/problem_faced/<NNN>-<short-slug>.md` with:
1. **Problem Faced** (exact symptoms, numbers, or error)
2. **Root Cause**
3. **Solution**
4. **Trade-Offs**
5. **References** (files, commits, or env vars)
