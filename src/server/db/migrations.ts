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

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_blocked BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS blocked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS blocked_reason TEXT,
  ADD COLUMN IF NOT EXISTS blocked_by TEXT;

CREATE TABLE IF NOT EXISTS chat_messages (
  id             TEXT PRIMARY KEY,
  match_id       TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  tournament_id  TEXT REFERENCES tournaments(id) ON DELETE CASCADE,
  cycle          INTEGER NOT NULL,
  round          TEXT CHECK (round IN ('QF', 'SF', 'FINAL')),
  slot           INTEGER,
  match_label    TEXT,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_name      TEXT NOT NULL,
  user_role      TEXT NOT NULL CHECK (user_role IN ('fan', 'admin')),
  text           TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 280),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_tournament_created
  ON chat_messages (match_id, tournament_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_messages_match_cycle_created
  ON chat_messages (match_id, cycle, created_at DESC);

CREATE TABLE IF NOT EXISTS moderation_events (
  id             TEXT PRIMARY KEY,
  match_id       TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  tournament_id  TEXT REFERENCES tournaments(id) ON DELETE SET NULL,
  cycle          INTEGER,
  user_id        TEXT REFERENCES users(id) ON DELETE CASCADE,
  user_name      TEXT,
  surface        TEXT NOT NULL CHECK (surface IN ('fan_chat', 'ask_ai')),
  message_text   TEXT NOT NULL CHECK (char_length(message_text) <= 500),
  decision       TEXT NOT NULL CHECK (decision IN ('block')),
  category       TEXT NOT NULL,
  reason         TEXT NOT NULL,
  source         TEXT NOT NULL CHECK (source IN ('rules', 'cloudflare_clef', 'openrouter_decisions', 'openai_moderation', 'fallback_rules')),
  model          TEXT,
  confidence     DOUBLE PRECISION,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_moderation_events_user_created
  ON moderation_events (user_id, created_at DESC)
  WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_moderation_events_created
  ON moderation_events (created_at DESC);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'moderation_events_source_check'
  ) THEN
    ALTER TABLE moderation_events DROP CONSTRAINT moderation_events_source_check;
  END IF;
  ALTER TABLE moderation_events
    ADD CONSTRAINT moderation_events_source_check
    CHECK (source IN ('rules', 'cloudflare_clef', 'openrouter_decisions', 'openai_moderation', 'fallback_rules'));
END $$;
`;

export async function runMigrations(pool: Pool): Promise<void> {
  await pool.query(MIGRATION_SQL);
}
