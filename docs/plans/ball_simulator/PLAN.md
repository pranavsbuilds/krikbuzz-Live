# Ball Simulator — Detailed Technical Plan

> **References:** `AGNT.md`, `deliverables.md` (M1, M2, M3, M6a, G2 hooks), `ARCHITECTURE.md`, and team sheet `teams-529ski.json` (`IPL 2027`).

---

## 1. Goals & Non-Negotiables

| Requirement | Design Guarantee |
| :--- | :--- |
| **Two modes, one shared engine** | Fast-sim (QF/SF pre-seed), continuous `demo` auto-loop (`2500 ms`), and admin step (`POST /api/matches/:id/simulate`) all call the same pure delivery engine & transition logic. |
| **Always-live `demo` match** | Emits 1 ball every `2500 ms` (`SIM_INTERVAL_MS` override) continuously on server boot with **no multi-second pause** on innings/match rollover (guarantees `≥ 1` ball every 3 seconds). |
| **Sub-second live delivery (`< 1 s`)** | Persist ball with monotonic `seq` → broadcast `{ "type": "ball", ... }` immediately. AI commentary runs asynchronously after broadcast and never blocks delivery or fails writes. |
| **Ordered, gapless replay** | `balls.seq` is strictly increasing and gapless per match (`1, 2, 3, ...`) across all innings, fixtures, and tournament seasons. Lifecycle events never consume a `seq`. |
| **Correct cricket math (M2)** | Legal balls only advance overs/balls-in-over; wides and no-balls add runs without advancing legal ball count. |
| **Zero-latency toss** | Two synchronous `0/1` flips resolve winner & decision in ~1 µs inside the match creation/rollover transaction. Zero extra tick delay. |
| **IPL 2027 knockout tournament** | Server boots **live during the Final** (`QF1–QF4` and `SF1–SF2` fast-simulated via the shared engine). After the Final ends, loops subsequent seasons through `QF1–QF4 → SF1–SF2 → Final` live on `demo`. |
| **Server-enforced admin auth (M1)** | `POST /api/matches/:id/simulate` requires a valid HS256 Bearer JWT with `role: "admin"` (`401` missing/invalid, `403` non-admin). Zero hardcoded secrets. |
| **Zero new dependencies** | Built strictly with existing `express`, `pg`, `ws`, `vitest`, plus Node built-in `node:crypto` and native `fetch`. |

---

## 2. Module Boundaries & Target File Layout

All code remains inside the single modular monolith under `src/server/`:

```text
src/server/
  db/
    index.ts                     # Existing Pool manager + helper for transactions
    migrations.ts                # Idempotent SQL DDL executed on startup
    seed.ts                      # Idempotent demo match + IPL 2027 tournament + optional env-driven admin seed
  modules/
    auth/
      jwt.ts                     # HS256 sign/verify using node:crypto (timingSafeEqual)
      middleware.ts              # requireAuth / requireAdmin (401 / 403)
      index.ts                   # Exports authRouter + auth helpers/middleware
    stats/
      scorecard.ts               # Pure scorecard, batter, bowler, and run-rate aggregators
      index.ts                   # Re-exports formatOvers + scorecard functions
    matches/
      types.ts                   # Match, Ball, Toss, Scorecard, Tournament types
      store.ts                   # MatchStore interface (persistence contract)
      pg-store.ts                # PostgreSQL implementation (FOR UPDATE transactions)
      memory-store.ts            # In-memory adapter strictly for unit/fast tests
      index.ts                   # GET /api/matches, GET /api/matches/:id/balls?since=<seq>, GET /api/tournament
    ai/
      templates.ts               # Deterministic 1-line cricket commentary fallback (grounded strictly in ball data)
      commentary.ts              # Async CommentaryGenerator (Gemini / OpenRouter via native fetch + timeout + fallback)
      index.ts                   # Exports aiRouter + generateBallCommentary
    ws/
      hub.ts                     # Match-keyed WS hub, replay-before-live buffer + seq deduplication
      index.ts                   # attachWebSocketHub + broadcast helper interface
    simulator/
      data/
        teams.json               # Vendored copy of teams-529ski.json (IPL 2027, 8 teams × 11 players)
      teams.ts                   # Loader/validator + Team/Player types
      toss.ts                    # Instant 2-bit synchronous toss resolver
      engine.ts                  # Pure T5 cricket state machine + weighted RNG + scripted scenarios + tie-breaker
      tournament.ts              # 8-team knockout bracket generator [8,4,2,1], fast-sim QF/SF, season advancement
      mutex.ts                   # Per-match in-process async mutex
      service.ts                 # Orchestrates lock → rollover → persist → broadcast → async commentary → hooks
      loop.ts                    # Auto-loop scheduler (SIM_AUTO_START, SIM_INTERVAL_MS)
      index.ts                   # POST /api/matches/:id/simulate + simulator exports
  server.ts                      # Runs migrations/seed, starts WS hub, boots demo auto-loop
  index.ts                       # Mounts routers (adds /api/tournament cleanly without altering required routes)
```

---

## 3. Database Schema (PostgreSQL — Idempotent Migrations)

Additive to the outline in `ARCHITECTURE.md`:

```sql
CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  email          TEXT UNIQUE NOT NULL,
  password_hash  TEXT NOT NULL,
  name           TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('fan', 'admin')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tournaments (
  id                  TEXT PRIMARY KEY,
  season_number       INTEGER NOT NULL,
  season_label        TEXT NOT NULL,            -- e.g. 'IPL 2027' / 'IPL 2027 · Season 2'
  status              TEXT NOT NULL CHECK (status IN ('live', 'completed')),
  champion_team_id    TEXT,
  champion_team_name  TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at        TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS tournament_fixtures (
  id               TEXT PRIMARY KEY,
  tournament_id    TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  round            TEXT NOT NULL CHECK (round IN ('QF', 'SF', 'FINAL')),
  slot             INTEGER NOT NULL,            -- QF: 1..4, SF: 1..2, FINAL: 1
  team_a_id        TEXT NOT NULL,
  team_b_id        TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('scheduled', 'live', 'completed')),
  toss_winner_id   TEXT,
  toss_decision    TEXT CHECK (toss_decision IN ('bat', 'bowl')),
  batting_first_id TEXT,
  winner_team_id   TEXT,
  result_summary   TEXT,
  innings_1_json   JSONB,                       -- Compact scorecard summary for M6b/UI
  innings_2_json   JSONB,
  simulated_fast   BOOLEAN NOT NULL DEFAULT false,
  cycle            INTEGER,                     -- Assigned when played live on demo
  completed_at     TIMESTAMPTZ,
  UNIQUE (tournament_id, round, slot)
);

CREATE TABLE IF NOT EXISTS matches (
  id                 TEXT PRIMARY KEY,          -- 'demo'
  title              TEXT NOT NULL,
  team_a_id          TEXT NOT NULL,
  team_a_name        TEXT NOT NULL,
  team_b_id          TEXT NOT NULL,
  team_b_name        TEXT NOT NULL,
  overs_per_innings  INTEGER NOT NULL DEFAULT 5,
  status             TEXT NOT NULL CHECK (status IN ('live', 'innings_break', 'completed')),
  cycle              INTEGER NOT NULL DEFAULT 1,
  current_innings    INTEGER NOT NULL CHECK (current_innings IN (1, 2)),
  last_seq           INTEGER NOT NULL DEFAULT 0,
  toss_winner_id     TEXT NOT NULL,
  toss_winner_name   TEXT NOT NULL,
  toss_decision      TEXT NOT NULL CHECK (toss_decision IN ('bat', 'bowl')),
  batting_first_id   TEXT NOT NULL,
  tournament_id      TEXT REFERENCES tournaments(id),
  fixture_id         TEXT REFERENCES tournament_fixtures(id),
  engine_state_json  JSONB NOT NULL,            -- Serializable MatchEngineState for crash/restart resume
  next_fixture_json  JSONB,                     -- Pre-rolled nextMatchPreview (incl. instant toss) during match_end window
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS balls (
  id              BIGSERIAL PRIMARY KEY,
  match_id        TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq             INTEGER NOT NULL,
  cycle           INTEGER NOT NULL,
  innings         INTEGER NOT NULL CHECK (innings IN (1, 2)),
  over_num        INTEGER NOT NULL,             -- 0-indexed over (0..4)
  ball_in_over    INTEGER NOT NULL,             -- 1..6 for legal balls; current legal slot+1 or 0 for extras
  is_legal        BOOLEAN NOT NULL,
  runs_off_bat    INTEGER NOT NULL DEFAULT 0,
  extras_type     TEXT CHECK (extras_type IN ('wide', 'no_ball')),
  extras_runs     INTEGER NOT NULL DEFAULT 0,
  total_runs      INTEGER NOT NULL,             -- runs_off_bat + extras_runs
  is_wicket       BOOLEAN NOT NULL DEFAULT false,
  dismissal_type  TEXT CHECK (dismissal_type IN ('bowled', 'caught', 'lbw', 'run_out')),
  batter_id       TEXT NOT NULL,
  batter_name     TEXT NOT NULL,
  non_striker_id  TEXT NOT NULL,
  bowler_id       TEXT NOT NULL,
  bowler_name     TEXT NOT NULL,
  dismissed_id    TEXT,
  commentary      TEXT,
  commentary_src  TEXT CHECK (commentary_src IN ('llm', 'fallback')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (match_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls (match_id, seq);
CREATE INDEX IF NOT EXISTS idx_balls_match_cycle_innings ON balls (match_id, cycle, innings, seq);
```

**Why `engine_state_json` + `next_fixture_json` on `matches`?**
- Server restarts resume mid-over, mid-innings, and mid-tournament with **zero lost state**.
- Every delivery transaction takes `SELECT ... FROM matches WHERE id = $1 FOR UPDATE`, computes next state, inserts into `balls` with `seq = last_seq + 1`, updates `matches`, and commits atomically.

---

## 4. Instant Toss Design (`toss.ts`)

Two synchronous random bits (`0` / `1`) resolve the toss in ~1 µs with zero wait time:

```ts
export type TossDecision = "bat" | "bowl";

export interface TossResult {
  winnerId: string;
  winnerName: string;
  decision: TossDecision;
  battingFirstId: string;
  bowlingFirstId: string;
  bits: [0 | 1, 0 | 1]; // [winnerBit, decisionBit]
}
```

- `winnerBit === 0` → `teamA`, `winnerBit === 1` → `teamB`
- `decisionBit === 0` → `"bat"`, `decisionBit === 1` → `"bowl"`
- Derived immediately:
  - If `decision === "bat"`, `battingFirst = winner`, `bowlingFirst = other`.
  - If `decision === "bowl"`, `battingFirst = other`, `bowlingFirst = winner`.
- **Optional deterministic override:** `resolveToss(teamA, teamB, bits?: [0 | 1, 0 | 1])` lets unit tests cover all 4 combinations (`[0,0]`, `[0,1]`, `[1,0]`, `[1,1]`) without mocking globals.
- **Pre-rolled preview:** When a match ends, the simulator immediately prepares the next fixture (advancing the bracket or generating the next season's QF1) and resolves its toss inside `next_fixture_json`, emitted in `match_end.nextMatchPreview.toss`. Fans see the next fixture's toss during the `2500 ms` gap before Ball #1 hits!

---

## 5. IPL 2027 Tournament Lifecycle (`tournament.ts`)

Team sheet: `teams-529ski.json` vendored to `src/server/modules/simulator/data/teams.json`:
- **8 teams:** `CSK`, `MI`, `RCB`, `KKR`, `SRH`, `RR`, `DC`, `PBKS` (each with `id`, `name`, `shortName`, `color`, 6 batsmen, 5 bowlers).
- **Format:** `oversPerInnings: 5`, knockout bracket `[8, 4, 2, 1]`.

### On Server Boot (Empty DB)
1. Randomly shuffle the 8 teams (Fisher-Yates with `crypto.randomInt`) into `QF1`, `QF2`, `QF3`, `QF4`.
2. Fast-simulate `QF1–QF4` synchronously using the **shared delivery engine** → save completed summaries & winners in `tournament_fixtures` (`simulated_fast = true`, zero `demo` balls created).
3. Pair winners (`QF1 vs QF2 → SF1`, `QF3 vs QF4 → SF2`) and fast-simulate `SF1–SF2` synchronously → save summaries & winners.
4. Create `FINAL` (`SF1 winner vs SF2 winner`, `status = 'live'`, `cycle = 1`), run instant `resolveToss()`, initialize `matches` row for `demo`, and begin emitting live balls!

### After the Final Ends (Season Rollover)
1. Mark `FINAL` completed, set `tournaments.status = 'completed'`, record `champion_team_id` / `champion_team_name`.
2. Pre-create Season `N+1`: shuffle 8 teams into `QF1–QF4`, pre-roll `QF1` toss into `match_end.nextMatchPreview`.
3. On the next tick, emit `match_reset` (Season `N+1`, `QF1`, `toss`, `cycle + 1`) immediately before Ball #1 of `QF1`.
4. Subsequent live fixtures advance naturally: `QF1 → QF2 → QF3 → QF4 → SF1 → SF2 → FINAL → Season N+2 QF1 → ...` forever, while `demo` `seq` remains strictly increasing and gapless!

### Knockout Tie-Breaker (Zero Extra Delay)
If Innings 2 ends with scores tied:
1. Fewer wickets lost wins.
2. Else, more boundaries (`4`s + `6`s) wins.
3. Else, instant coin flip (`crypto.randomInt(0, 2)`).
Always recorded clearly in `resultSummary` (e.g., `"CSK won via tie-breaker (fewer wickets lost)"`).

---

## 6. Shared T5 Cricket State Machine (`engine.ts`)

### Outcome Weights (Realistic T5 — Action-Packed Yet Credible)
For `"random"` deliveries (configurable/injectable RNG for deterministic tests):
- `0` (dot): `22%`
- `1`: `28%`
- `2`: `10%`
- `3`: `2%`
- `4`: `16%`
- `6`: `9%`
- `wicket`: `6%` (dismissal types: `caught` 50%, `bowled` 25%, `lbw` 15%, `run_out` 10%)
- `wide`: `4%` (`+1` extra, `isLegal = false`, no strike rotation)
- `no_ball`: `3%` (`+1` extra + optional bat runs weighted mostly `0`/`1`/`4`, `isLegal = false`, strike rotates if bat runs odd)

### Cricket Rules Enforced
- Legal balls increment `legalBalls` (0..30 for T5); `formatOvers(legalBalls)` renders `0.0` .. `5.0`.
- `wide` and `no_ball` add runs to the team total and bowler conceded runs, **never** increment `legalBalls` or `over_num`.
- Odd `runsOffBat` swaps striker and non-striker.
- End of every 6th legal ball:
  - Swaps striker and non-striker.
  - Advances bowler to next bowler in the 5-bowler rotation (`(bowlerIndex + 1) % 5`), guaranteeing 1 over per bowler in T5 and never consecutive overs by the same bowler.
  - Fires `onOverComplete` hook (ready for M4 prediction scoring).
- On wicket:
  - Legal delivery (for `bowled`, `caught`, `lbw`, and `run_out` on normal ball).
  - Increments `wickets`. If `wickets < 10`, brings next unused batter in order to replace the dismissed batter (for `run_out`, dismissed batter is striker for simplicity unless documented).
  - If `wickets === 10`, innings ends immediately (**all out**).
- Innings 1 ends when `legalBalls === oversPerInnings * 6` (30) OR `wickets === 10`. Target set to `innings1Runs + 1`.
- Innings 2 ends when `runs >= target` (**chase win**), OR `legalBalls === 30`, OR `wickets === 10`.

### Scripted Scenarios (`POST /api/matches/:id/simulate`)
Optional JSON body `{ "scenario"?: SimulateScenario }`:
- Allowed values: `"random"` (default if body empty), `"dot"`, `"1"`, `"2"`, `"3"`, `"4"`, `"6"`, `"wicket"`, `"wide"`, `"no_ball"`, `"end_of_over"`.
- Invalid `scenario` returns `HTTP 400`.
- `"end_of_over"` steps **realistic random legal balls** one by one until the current over finishes (6 legal balls reached), persisting and broadcasting each ball with its own `seq`. Stops early if the innings ends (all-out or target chased). Note: if an extra occurs during `"end_of_over"`, force legal deliveries inside the loop so the over reliably closes in `<= 6` balls and stays deterministic in step count.

---

## 7. Rollover Timing & WebSocket Event Contracts

### Lifecycle Timing (Gapless `seq`)
- **Final ball of Innings 1:** emit `ball` (`seq: k`), then immediately emit `innings_end` (no `seq` consumed). Match status becomes `innings_break` for the 2.5 s gap.
  - **Next tick:** emit `new_innings`, then emit Ball #1 of Innings 2 (`seq: k + 1`).
- **Final ball of Innings 2:** emit `ball` (`seq: k`), then immediately emit `match_end` (includes `winner`, `resultSummary`, `champion` if Final, and `nextMatchPreview` including pre-rolled `toss`). Match status becomes `completed` for the 2.5 s gap.
  - **Next tick:** emit `match_reset` (new `cycle`, `fixture`, `toss`, `tournament` stage), then emit Ball #1 of the new fixture (`seq: k + 1`).

### WebSocket Messages (`WS /ws?matchId=<id>&since=<seq>`)

1. **Initial connect ack:**
   `{ "type": "connected", "matchId": "demo", "status": "ok" }`
2. **Ball delivery (replayed & live):**
   ```json
   {
     "type": "ball",
     "matchId": "demo",
     "seq": 12,
     "cycle": 1,
     "innings": 1,
     "overNum": 1,
     "ballInOver": 6,
     "isLegal": true,
     "runsOffBat": 4,
     "extrasType": null,
     "extrasRuns": 0,
     "totalRuns": 4,
     "isWicket": false,
     "dismissalType": null,
     "batter": { "id": "csk-01", "name": "Ruturaj Gaikwad" },
     "nonStrikerId": "csk-02",
     "bowler": { "id": "mi-08", "name": "Arshdeep Singh" },
     "commentary": null,
     "scorecard": { "runs": 24, "wickets": 0, "legalBalls": 12, "overs": "2.0", "runRate": 12.0, "target": null },
     "createdAt": "2026-12-22T16:40:00.000Z"
   }
   ```
3. **Async commentary patch:**
   ```json
   {
     "type": "commentary",
     "matchId": "demo",
     "seq": 12,
     "cycle": 1,
     "commentary": "Crisp cover drive by Ruturaj Gaikwad off Arshdeep Singh for FOUR!",
     "source": "llm"
   }
   ```
4. **Lifecycle events (no `seq` consumed):**
   - `{ "type": "innings_end", "matchId": "demo", "cycle": 1, "innings": 1, "summary": { ... }, "target": 62 }`
   - `{ "type": "new_innings", "matchId": "demo", "cycle": 1, "innings": 2, "battingTeam": { ... }, "bowlingTeam": { ... }, "target": 62 }`
   - `{ "type": "match_end", "matchId": "demo", "cycle": 1, "winner": { ... }, "resultSummary": "...", "isFinal": true, "champion": { ... }, "nextMatchPreview": { "seasonNumber": 2, "round": "QF", "slot": 1, "teamA": { ... }, "teamB": { ... }, "toss": { ... } } }`
   - `{ "type": "match_reset", "matchId": "demo", "cycle": 2, "fixtureId": "...", "round": "QF", "slot": 1, "seasonNumber": 2, "teamA": { ... }, "teamB": { ... }, "toss": { ... } }`

### Replay-Before-Live Buffer (`ws/hub.ts`)
1. Register socket in a `replaying` buffer list keyed by `matchId`.
2. Query `store.getBallsSince(matchId, since)` asynchronously.
3. Send every replayed ball in ascending `seq` order, recording `lastSentSeq`.
4. Drain buffered live events in order, dropping any `ball` event with `seq <= lastSentSeq` (zero duplicates, zero gaps).
5. Promote socket to active live subscriber set.

---

## 8. Decoupled AI Commentary (`ai/commentary.ts`)

- Triggered **fire-and-forget** immediately after the `"ball"` WS broadcast (`void generateAndPatchCommentary(...)`).
- Provider resolution:
  1. If `AI_PROVIDER === "gemini"` and `GEMINI_API_KEY` is set → Gemini REST API via native `fetch` with `AbortSignal.timeout(AI_TIMEOUT_MS)` (`4000 ms` default).
  2. Else if `AI_PROVIDER === "openrouter"` (or `OPENROUTER_API_KEY` set) → OpenRouter Chat Completions API via native `fetch` with `4000 ms` timeout.
  3. On missing key, timeout, non-2xx, or empty output → deterministic grounded 1-line template (`templates.ts`) built strictly from the ball's structured fields (never invents stats or prior events).
- Prompt guardrail: instructs LLM to write **exactly 1 line (≤ 20 words)** strictly using the supplied ball fields (`batter`, `bowler`, `runsOffBat`, `extrasType`, `isWicket`, `dismissalType`, `over`, `score`).
- Persists `commentary` + `commentary_src` (`"llm"` | `"fallback"`) to DB and broadcasts `{ "type": "commentary", ... }`. Failures are caught and logged without crashing the loop or affecting delivery.

---

## 9. REST API Contract

| Method | Path | Auth | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | `{ "status": "ok" }` (unchanged) |
| `GET` | `/api/matches` | Public | `{ "matches": [{ id, title, status, cycle, currentInnings, lastSeq, teamA, teamB, toss, scorecard, tournament }] }` |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Public | `{ "balls": [...] }` strictly `seq > since`, ascending `seq` order (`404` if match unknown, `400` if `since` invalid) |
| `GET` | `/api/tournament` | Public | `{ "season": { id, seasonNumber, seasonLabel, status, champion, fixtures: [...] }, "history": [...] }` |
| `POST` | `/api/matches/:id/simulate` | **Admin Bearer JWT** | Body optional `{ scenario }`. Returns `{ "balls": [...], "events": [...], "match": { ... } }` (`401`/`403` if unauthenticated/non-admin, `400` if invalid scenario, `404` if match unknown) |

---

## 10. Environment Variables (`.env.example`)

Existing keys retained; new keys added (no secrets):
```env
SIM_AUTO_START=true
SIM_INTERVAL_MS=2500
AI_TIMEOUT_MS=4000
ADMIN_EMAIL=
ADMIN_PASSWORD=
```

---

## 11. Extension Hooks for Upcoming Milestones

`SimulatorHooks` passed to `SimulatorService`:
- `onOverComplete?: (ctx: { matchId, cycle, innings, overNum, overRuns }) => Promise<void>` → M4 Predictions scoring
- `onInningsEnd?: (ctx: { matchId, cycle, innings, summary }) => Promise<void>` → G2 AI innings summary
