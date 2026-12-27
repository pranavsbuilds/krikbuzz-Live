import type { Pool } from "pg";

export const MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  email          TEXT UNIQUE NOT NULL,
  password_hash  TEXT NOT NULL,
  name           TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('fan', 'admin')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS is_root_admin BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS admin_invites (
  id          TEXT PRIMARY KEY,
  token_hash  TEXT UNIQUE NOT NULL,
  email       TEXT,
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  used_by     TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_invites_expires
  ON admin_invites (expires_at)
  WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS tournaments (
  id                  TEXT PRIMARY KEY,
  season_number       INTEGER NOT NULL,
  season_label        TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('live', 'completed', 'upcoming')),
  champion_team_id    TEXT,
  champion_team_name  TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at        TIMESTAMPTZ
);

ALTER TABLE tournaments DROP CONSTRAINT IF EXISTS tournaments_status_check;
ALTER TABLE tournaments ADD CONSTRAINT tournaments_status_check
  CHECK (status IN ('live', 'completed', 'upcoming'));

CREATE TABLE IF NOT EXISTS tournament_fixtures (
  id               TEXT PRIMARY KEY,
  tournament_id    TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  round            TEXT NOT NULL CHECK (round IN ('QF', 'SF', 'FINAL')),
  slot             INTEGER NOT NULL,
  team_a_id        TEXT NOT NULL,
  team_b_id        TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('scheduled', 'live', 'completed')),
  toss_winner_id   TEXT,
  toss_decision    TEXT CHECK (toss_decision IN ('bat', 'bowl')),
  batting_first_id TEXT,
  winner_team_id   TEXT,
  result_summary   TEXT,
  innings_1_json   JSONB,
  innings_2_json   JSONB,
  simulated_fast   BOOLEAN NOT NULL DEFAULT false,
  cycle            INTEGER,
  completed_at     TIMESTAMPTZ,
  UNIQUE (tournament_id, round, slot)
);

CREATE INDEX IF NOT EXISTS idx_tournament_fixtures_cycle
  ON tournament_fixtures (cycle)
  WHERE cycle IS NOT NULL;

CREATE TABLE IF NOT EXISTS matches (
  id                 TEXT PRIMARY KEY,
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
  engine_state_json  JSONB NOT NULL,
  next_fixture_json  JSONB,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS balls (
  id              BIGSERIAL PRIMARY KEY,
  match_id        TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq             INTEGER NOT NULL,
  cycle           INTEGER NOT NULL,
  innings         INTEGER NOT NULL CHECK (innings IN (1, 2)),
  over_num        INTEGER NOT NULL,
  ball_in_over    INTEGER NOT NULL,
  is_legal        BOOLEAN NOT NULL,
  runs_off_bat    INTEGER NOT NULL DEFAULT 0,
  extras_type     TEXT CHECK (extras_type IN ('wide', 'no_ball')),
  extras_runs     INTEGER NOT NULL DEFAULT 0,
  total_runs      INTEGER NOT NULL,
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

DROP INDEX IF EXISTS idx_balls_match_seq;
CREATE INDEX IF NOT EXISTS idx_balls_match_cycle_innings ON balls (match_id, cycle, innings, seq);

CREATE TABLE IF NOT EXISTS predictions (
  id             TEXT PRIMARY KEY,
  match_id       TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle          INTEGER NOT NULL,
  user_id        TEXT NOT NULL,
  user_name      TEXT NOT NULL,
  innings        INTEGER NOT NULL CHECK (innings IN (1, 2)),
  over_num       INTEGER NOT NULL,
  bucket         TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scored', 'void')),
  actual_runs    INTEGER,
  actual_bucket  TEXT CHECK (actual_bucket IN ('0-5', '6-10', '11+')),
  points         INTEGER,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  scored_at      TIMESTAMPTZ,
  UNIQUE (match_id, cycle, user_id, innings, over_num)
);

CREATE INDEX IF NOT EXISTS idx_predictions_match_cycle_over
  ON predictions (match_id, cycle, innings, over_num);
CREATE INDEX IF NOT EXISTS idx_predictions_match_cycle_user
  ON predictions (match_id, cycle, user_id);
`;

export async function runMigrations(pool: Pool): Promise<void> {
  await pool.query(MIGRATION_SQL);
}
