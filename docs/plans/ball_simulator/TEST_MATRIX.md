# Ball Simulator — Test Matrix

Maps every test case to its milestone, test file, contract/non-negotiable in `deliverables.md` & `AGNT.md`, and assertion target.

| Test ID | Milestone | Layer | Test Case | Expected Result | Spec Ref |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **T-01** | BS-M1 | Unit | Team sheet integrity | 8 unique teams, 11 players each (6 batsmen, 5 bowlers), `oversPerInnings = 5`, `bracket = [8,4,2,1]` | Tournament |
| **T-02** | BS-M1 | Unit | Instant toss combinations | `[0,0]`, `[0,1]`, `[1,0]`, `[1,1]` map deterministically to `winnerId`, `decision`, `battingFirstId`, `bowlingFirstId` | Toss |
| **T-03** | BS-M1 | Unit | Legal ball & over roll | 6 legal balls advance `overNum` `0 → 1` and format overs `0.5 → 1.0` | M2 |
| **T-04** | BS-M1 | Unit | Wide delivery math | Adds `+1` extra, `isLegal = false`, does not advance overs/legalBalls, no strike swap | M2 |
| **T-05** | BS-M1 | Unit | No-ball math | Adds `+1` extra + `runsOffBat`, `isLegal = false`, does not advance overs, strike swaps on odd bat runs | M2 |
| **T-06** | BS-M1 | Unit | Strike & bowler rotation | Odd runs swap strike; end-of-over swaps strike (incl. odd run on ball 6); 5 bowlers rotate without back-to-back overs | M2 |
| **T-07** | BS-M1 | Unit | Wickets & all-out | Dismissals (`bowled`/`caught`/`lbw`/`run_out`) advance batter; 10th wicket ends innings immediately | M2 |
| **T-08** | BS-M1 | Unit | Chase win & tie-breaker | Innings 2 stops when `runs >= target`; ties break by wickets lost → boundaries → coin flip | M2 |
| **T-09** | BS-M1 | Unit | Scripted scenarios | `dot`, `1`, `2`, `3`, `4`, `6`, `wicket`, `wide`, `no_ball`, `end_of_over` produce exact expected outcomes | Simulate |
| **T-10** | BS-M2 | Unit | Season 1 boot bracket | 8 teams shuffled uniquely into `QF1–QF4`; `QF1–QF4` & `SF1–SF2` fast-simmed `< 200 ms`; `FINAL` live with toss | Tournament |
| **T-11** | BS-M2 | Unit | Full season rollover | Completing `FINAL` records champion, creates Season `N+1`, and steps `QF1→QF4→SF1→SF2→FINAL` cleanly | Tournament |
| **T-12** | BS-M3 | Unit | Scorecard math | Runs, wickets, legal-ball overs, run rate, batter/bowler lines computed strictly for active `(cycle, innings)` | M2 |
| **T-13** | BS-M3 | Unit | `MemoryMatchStore` replay | Strict monotonic `seq` across cycles; `getBallsSince(id, since)` returns ordered `seq > since`; commentary patch updates row | M2/M3 |
| **T-14** | BS-M3 | Integration | Postgres schema & idempotency | Migrations + seed run twice safely without duplicating `demo` or resetting live state; transactional `FOR UPDATE` locking | M2 |
| **T-15** | BS-M4 | Unit | HS256 JWT verification | Valid token passes; missing/malformed/bad-sig/expired returns `401` | M1 |
| **T-16** | BS-M4 | Unit | Role enforcement | `fan` token returns `403` on `requireAdmin`; `admin` token passes; unset `JWT_SECRET` fails closed | M1 |
| **T-17** | BS-M5 | Unit | Grounded template fallback | All outcomes & dismissals render 1 crisp line containing only supplied ball fields | M6a |
| **T-18** | BS-M5 | Unit | LLM provider integration | Mocked Gemini & OpenRouter return `source: "llm"` | M6a |
| **T-19** | BS-M5 | Unit | LLM error & timeout resilience | Missing key, HTTP `500`, malformed JSON, timeout degrade cleanly to `source: "fallback"` without blocking | M6a |
| **T-20** | BS-M6 | Integration | WS ordered replay | `?matchId=demo&since=<seq>` replays missed balls ascending before live deliveries | M3 |
| **T-21** | BS-M6 | Integration | WS replay-race buffering | Live ball broadcast during slow DB replay is buffered, deduped by `seq`, and delivered in order with zero gaps | M3 |
| **T-22** | BS-M6 | Integration | WS match isolation | Broadcasts for match A never leak to match B subscribers | M3 |
| **T-23** | BS-M6 | Load | 50-client fan-out latency | 50 concurrent WS clients receive each ball in `< 1000 ms` | M3 |
| **T-24** | BS-M7 | Integration | Per-match mutex safety | Simultaneous `stepMatch` calls produce strictly gapless sequential `seq` values | M2/M3 |
| **T-25** | BS-M7 | Integration | Decoupled broadcast order | `ball` (`commentary: null`) broadcasts before slow LLM finishes; `commentary` patch broadcasts & persists afterwards | M6a |
| **T-26** | BS-M7 | Integration | Rollover lifecycle & hooks | `innings_end`→`new_innings`, `match_end` (with `nextMatchPreview.toss`)→`match_reset`; `onOverComplete` & `onInningsEnd` fire | M4/G2 |
| **T-27** | BS-M7 | Integration | Failure safety | DB persist error prevents WS broadcast and does not advance `seq` | M2/M3 |
| **T-28** | BS-M7 | Contract | REST endpoints verbatim | `GET /api/matches`, `GET /api/matches/:id/balls?since=<seq>`, `GET /api/tournament`, `POST /api/matches/:id/simulate` (`401`/`403`/`400`/`404`/`200`) | Contract |
| **T-29** | BS-M8 | E2E | Full server boot + live Final | Server boots in `IPL 2027` Final, `QF`/`SF` completed, auto-loop emits balls continuously | All |
| **T-30** | BS-M8 | E2E | Disconnect + admin step + catch-up | 50 clients `< 1 s`, disconnect client, run `wide`/`no_ball`/`wicket`/`end_of_over`, reconnect with `since`, verify zero gaps/dupes | M2/M3/M6a |
| **T-31** | BS-M8 | E2E | Full match → next season rollover | Match ends, `champion` + `nextMatchPreview.toss` emitted, `match_reset` into Season 2 `QF1`, `seq` stays monotonic | Tournament |
| **T-32** | BS-M8 | Gate | Build, lint, typecheck, health, secrets | `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`, `GET /api/health`, zero secrets | Hard Gate |

## Commands Reference

```bash
# Run a single milestone's tests
npx vitest run <test-file>

# Run full test suite
npm test

# Typecheck, lint, production build
npm run typecheck
npm run lint
npm run build
```
