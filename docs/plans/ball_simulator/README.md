# Ball Simulator — Plan, Milestones & Test Suite

> **Project:** Krikbuzz Live (Modular Monolith)  
> **Scope:** Shared Delivery Engine · T5 Cricket State Machine · Instant Toss · IPL 2027 Tournament (`[8, 4, 2, 1]`) · PostgreSQL + In-Memory Store · WS Replay-Before-Live · Decoupled AI Commentary · Admin Step Guard  
> **Status:** Draft (Approved Design — Ready for Milestone Execution)

## Documents

| File | Purpose |
| :--- | :--- |
| [PLAN.md](./PLAN.md) | Complete technical architecture, data model, API & WebSocket contracts, instant toss, tournament boot/loop, concurrency model, AI commentary, and non-negotiables mapping |
| [MILESTONES.md](./MILESTONES.md) | 8 sequential milestones (`BS-M1` → `BS-M8`), exact file scopes, exit criteria, test gates, and commit workflow |
| [TEST_MATRIX.md](./TEST_MATRIX.md) | Full test matrix covering unit, integration, contract, concurrency, WebSocket replay/50-client fan-out, AI timeout/fallback, and final system E2E tests |

## Execution Policy (Strict Gates)

1. Execute **one milestone at a time** in order (`BS-M1` → `BS-M8`).
2. **Never advance to the next milestone** until every test (and typecheck/lint check) for the current milestone passes.
3. **Commit after each passing milestone** on the working branch with a clear milestone commit message.
4. Before pushing the completed milestones to `origin`, run the **Final Complete System Test Gate** (unit + integration + contract + 50-client WS test + `npm run typecheck` + `npm run lint` + `npm run build` + secret scan), then commit (if any final fixes) and push.

## Quick Reference — Contract & Env Additions

- **Existing contracts preserved verbatim:** `GET /api/health`, `GET /api/matches`, `GET /api/matches/:id/balls?since=<seq>`, `WS /ws?matchId=<id>&since=<seq>`, `POST /api/matches/:id/simulate` (admin-only).
- **New endpoint:** `GET /api/tournament` (active season bracket, live fixture status, champion history).
- **New npm dependencies:** **None** (uses built-in `node:crypto` for HS256 JWT + native `fetch` for Gemini/OpenRouter + existing `pg`, `express`, `ws`, `vitest`).
- **New `.env.example` keys:** `SIM_AUTO_START`, `SIM_INTERVAL_MS`, `AI_TIMEOUT_MS`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`.
