# Handoff — VM 1 (Pro Account #1): Groq Commentary (`M6a`) + Ask the Match (`M6b`)

You are already familiar with **Krikbuzz Live** (modular monolith, single deployable Node process, `main` at **`7af7042`**).

## Branch & Setup
```bash
git fetch --all --prune
git checkout -b feat/ai-groq-ask origin/docs/handoffs-and-auth-m1
```
- Base branch is **`origin/docs/handoffs-and-auth-m1`** (contains the latest `origin/main` at `7af7042` plus updated `docs/Security_and_Auth/` and `docs/handoffs/`).
- Secrets live in your local `.env` / `.env.local` (`src/server/env.ts` loads `.env` first, then `.env.local` with `override: true`). Never commit real keys.
- Run tests/lint/typecheck/build locally before pushing; follow `AGENTS.md` (one milestone at a time, green gate + focused commit per milestone, log notable problems in `docs/problem_faced/<NNN>-<slug>.md`).

---

## Scope & File Ownership

**You OWN:**
- `src/server/modules/ai/*` (`commentary.ts`, `templates.ts`, `index.ts`, new `ask.ts`, etc.)
- `src/components/AskMatchPanel.tsx` (new)
- `.env.example` (add Groq env var placeholders only)
- `render.yaml` (add `GROQ_API_KEY` with `sync: false`, `GROQ_MODEL`, and comment/config update)
- `tests/ai/*` (`commentary.test.ts`, new `ask.test.ts`)
- `docs/problem_faced/002-llm-api-key-rate-limit-exhaustion.md` (update status once split-key routing lands)

**Shared integration points (keep diffs minimal — 3–5 lines max):**
- `src/server/index.ts` — accept optional `store` when constructing `createAiRouter({ store, onActivity })` (currently mounts stub `aiRouter`).
- `src/app/page.tsx` — replace the `"ask"` tab placeholder div with `<AskMatchPanel matchId="demo" />`.

**Do NOT touch (owned by Local & VM 2):**
- `src/server/modules/auth/*`, `src/server/db/*`, `src/app/{login,signup,accept-invite,admin}/page.tsx`, `src/components/AuthBar.tsx` (Local — `feat/auth-m1`)
- `src/server/modules/ws/*`, `src/server/modules/simulator/*`, `src/lib/watch-prefs.ts`, `src/app/globals.css`, `src/app/layout.tsx`, `src/components/{LiveNowBanner,MatchFeedPanel,PredictionsPanel,TournamentQueueBar}.tsx` (VM 2 — `feat/live-and-ui`)
- Do **not** recreate `next.config.ts` — keep `next.config.mjs` (`problem_faced/007`: Render Free `512 MB` OOM).
- Do **not** add `devDependencies` imports into runtime server/Next code (`Dockerfile` runs `npm prune --omit=dev`).

---

## Task A — Wire Groq API for `M6a` Ball Commentary

Current state in `src/server/modules/ai/commentary.ts`:
- Only implements `callGemini` and `callOpenRouter` — **no Groq provider yet**.
- Default `COMMENTARY_AI_OUTCOMES` is `["wicket", "no_ball"]`, so dots/singles/twos/threes/fours/sixes/wides all hit `templates.ts`.
- `.env.example` and `render.yaml` default `AI_PROVIDER=gemini` with no `GROQ_API_KEY` / `GROQ_MODEL`.

What to implement:
1. Add `callGroq(...)` using Groq's OpenAI-compatible Chat Completions endpoint (`https://api.groq.com/openai/v1/chat/completions`, `Authorization: Bearer ${apiKey}`, `AbortSignal.timeout(remainingMs)`).
2. Add config/env support:
   - `groqApiKey` / `GROQ_API_KEY`
   - `groqModel` / `GROQ_MODEL` (pick a current fast low-latency Groq model; make it env-overridable, do not hardcode assumptions if model name rotates)
   - Support split-provider routing matching `docs/problem_faced/002-llm-api-key-rate-limit-exhaustion.md`:
     - **Commentary (`M6a`):** prefers `COMMENTARY_PROVIDER` (if set) or `AI_PROVIDER` (`groq` when `GROQ_API_KEY` is present, falling back to `openrouter` / `gemini` / deterministic templates).
     - **Ask the Match (`M6b`):** prefers `ASK_PROVIDER` (if set) or `gemini` (`GEMINI_API_KEY`), with clean fallback to `groq` / `openrouter` so background commentary never exhausts interactive Q&A quota.
3. Preserve all existing invariants in `commentary.ts`:
   - Async fire-and-forget from `SimulatorService.dispatchCommentary` (never blocks WS delivery).
   - Hard timeout (`COMMENTARY_TIMEOUT_MS` / `AI_TIMEOUT_MS`, default `1500 ms`).
   - Bounded concurrency queue (`maxConcurrent=2`, `maxQueue=20`).
   - `cleanLine()` + `lineIsGrounded()` number grounding against `ballFacts` + `previousBalls` (rejects ungrounded/invented numbers and falls back cleanly to `templates.ts`).
   - Never throw on `429`, `5xx`, missing key, timeout, or malformed JSON.
4. Expose commentary outcome config cleanly via `COMMENTARY_AI_OUTCOMES` (keep unit test defaults working — update `.env.example` / `render.yaml` carefully and check `tests/ai/commentary.test.ts` expectations).
5. Update `tests/ai/commentary.test.ts` with Groq mock-fetch tests (success, 429 fallback, timeout fallback, ungrounded-number rejection, split-key precedence). Also test with a live smoke check locally if `GROQ_API_KEY` is set (never log or commit the key).

---

## Task B — Implement Ask the Match (`M6b`)

Current state:
- `src/server/modules/ai/index.ts` exports an empty `aiRouter = Router()`.
- `src/app/page.tsx` renders static placeholder text on the `"ask"` tab.
- Existing helpers you should **reuse**:
  - `store.getMatch(matchId)`
  - `store.getCycleBalls(matchId, cycle, innings?)` — **always cycle-scoped!** Never call unbounded `getBallsSince(matchId, 0)`.
  - `store.getFixtureByCycle(cycle)`, `store.getTournamentById(tournamentId)`, `store.getTournamentSnapshot()`
  - `computeScorecard(balls, cycle, innings)` from `src/server/modules/stats/scorecard.ts` (already computes runs, wickets, legalBalls, overs, runRate, extras, per-batter runs/balls/4s/6s/SR/dismissal, and per-bowler overs/runs/wickets/wides/noBalls/economy!)

Contract & design:
1. Route: `POST /api/matches/:id/ask` accepting `{ question: string, cycle?: number }`.
   - Validate `question`: non-empty string, trimmed, bounded length (e.g., max 250–300 chars → `400` otherwise).
   - Optional `cycle`: positive integer; defaults to current `match.cycle`. Call `onActivity?.(matchId)` so Neon Free wakes if `SIM_IDLE_TIMEOUT_MS > 0`.
   - If `match` not found → `404`.
   - If requested `cycle` has no stored balls (e.g., pruned past `TOURNAMENT_RETENTION_COUNT=1150` or invalid cycle) → return a grounded refusal (`refused: true`), not an error or hallucinated stats.
2. **DB-grounded context builder (`buildMatchFactSheet`)**:
   - Pull cycle-scoped balls for innings 1 & 2, run `computeScorecard`, and assemble compact structured JSON:
     - match metadata (title, status, cycle, teams, toss, target, result if finished, tournament season/round)
     - innings 1 & 2 summaries, batter lines, bowler lines, extras
     - key events (wickets, boundaries, last ~10–12 deliveries for "what just happened?" questions)
   - Keep prompt payload small and strictly bounded so tokens & latency stay low.
3. **Strict refusal & grounding policy**:
   - System prompt instructs the LLM to answer concisely using ONLY the provided `facts` JSON, and if the question asks for data NOT in `facts` (weather, future match outcome, career/IPL-history stats outside this match, player ages, pitch reports, unrelated trivia), respond with the explicit refusal signal.
   - Return structured JSON: `{ matchId, cycle, answer, refused: boolean, source: "llm" | "fallback", provider?: string }`.
   - Verify no ungrounded numbers or handle missing-key / `429` / timeout gracefully (never hang past timeout, e.g., `ASK_TIMEOUT_MS` default `4000–6000 ms`, never throw unhandled 500s on LLM outage).
   - Add lightweight bounded in-memory per-IP rate limiting (sweep expired entries, cap map size `<= 5_000` keys so Render Free `512 MB` cannot OOM).
4. **Frontend UI (`src/components/AskMatchPanel.tsx`)**:
   - Mobile-first component reusing existing `globals.css` classes (`.card`, `.muted`, buttons) — avoid editing `globals.css` directly (VM 2 owns styling polish).
   - Include: quick-tap sample questions (e.g., *"Top scorer?"*, *"Best bowler so far?"*, *"Last wicket?"*, *"What is the required rate?"*), text input with `maxLength`, submit button with loading state, answer card showing grounded/refused badge + cycle label, error/retry state, and zero `dangerouslySetInnerHTML`.
5. **Tests (`tests/ai/ask.test.ts`)**:
   - Validation errors (`400`, `404`), grounded answers with mocked fetch, unanswerable/off-topic refusal (`refused: true`), pruned/missing cycle refusal, `429`/timeout/no-key graceful fallback, number/fact grounding, and rate-limit (`429`).

---

## Merge & Final Gate Checklist
- [ ] `npm run typecheck`
- [ ] `npm run lint`
- [ ] `npm test` (including `tests/ai/commentary.test.ts` and `tests/ai/ask.test.ts`)
- [ ] `npm run build`
- [ ] Secret scan clean (no keys in diff, `.env`, or docs)
- [ ] Push `feat/ai-groq-ask` and share exact diff summary for the 2 shared files (`src/server/index.ts`, `src/app/page.tsx`) with Local before merge.
