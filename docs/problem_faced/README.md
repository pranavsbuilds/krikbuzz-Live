# Problems Faced Log

A running log of real engineering, infrastructure, and trade-off problems encountered while building **Krikbuzz Live**, how each was solved, and what trade-offs were accepted.

## Index

| ID | Problem | Status | Solution Summary |
| :--- | :--- | :--- | :--- |
| [001](./001-neon-free-tier-24x7-compute-and-storage.md) | Neon Free-tier 100 CU-hr & 1 GB storage exhaustion from 24/7 demo simulator | Solved | Idle-gated `DemoSimulatorLoop` (`SIM_IDLE_TIMEOUT_MS`) + rolling ball retention (`BALL_RETENTION_COUNT`) while keeping `matches.last_seq` strictly monotonic |
| [002](./002-llm-api-key-rate-limit-exhaustion.md) | LLM API key rate-limit exhaustion across commentary, chat moderation, and Ask the match | Mitigated (Option B planned for M5/M6) | Split API keys/providers (e.g., Groq for high-frequency commentary, Gemini for Ask + moderation) + existing deterministic template fallback on timeout/429 |
| [003](./003-tsc-commonjs-json-import-attribute.md) | `tsc -p tsconfig.server.json` failed on `with { type: "json" }` import attribute | Solved | Removed the ESM import attribute so `teams.json` compiles cleanly under NodeNext/CommonJS and is emitted to `dist/` |
| [004](./004-windows-node-env-start-script.md) | `npm run start` failed on Windows (`'NODE_ENV' is not recognized`) | Solved | Added `cross-env` to `dependencies` and prefixed `npm run start` with `cross-env` |
| [005](./005-dotenv-not-loaded-by-custom-server.md) | Custom server ignored `.env` (`DATABASE_URL is required in production`) | Solved | Added `dotenv` and imported `dotenv/config` at the top of `src/server/server.ts` |

## Entry Template

When logging a new problem, create `docs/problem_faced/<NNN>-<short-slug>.md` with:
1. **Problem Faced** (exact symptoms, numbers, or error)
2. **Root Cause**
3. **Solution**
4. **Trade-Offs**
5. **References** (files, commits, or env vars)
