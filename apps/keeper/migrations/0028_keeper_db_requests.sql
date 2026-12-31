-- How many requests each program on the keeper machine sends its databases,
-- keeper-private. Additive, like every keeper migration.
--
-- One row per program, machine and about five minutes: `requests` sent over
-- the `seconds` before `at`. Written by `host/dbRequests.ts` while
-- `DB_REQUEST_COUNT_ENABLED` is on, and kept for 30 days.
CREATE TABLE IF NOT EXISTS keeper_db_requests (
  program  TEXT    NOT NULL,
  runner   TEXT    NOT NULL,
  at       INTEGER NOT NULL,  -- unix s
  requests INTEGER NOT NULL,
  seconds  INTEGER NOT NULL,
  PRIMARY KEY (program, runner, at)
);
CREATE INDEX IF NOT EXISTS keeper_db_requests_at ON keeper_db_requests (at);
