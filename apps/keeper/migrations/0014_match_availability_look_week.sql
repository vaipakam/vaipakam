-- #4144 — what the internal match availability record's look limit left
-- unread, per network and week, for the weekly report.
--
-- One look reads at most 100 loans: open episodes, and liquidatable loans with
-- no open episode, which keep half the limit while open episodes would fill
-- it. Within each, the loans least recently looked at go first. Whatever the
-- limit leaves unread on a run is counted here, so the report states how many
-- sightings it missed instead of leaving them unseen. `week_start` is the Monday 00:00 UTC of the look; the
-- module prunes rows older than 180 days with the episode rows.
CREATE TABLE IF NOT EXISTS match_availability_look_week (
  chain_id      INTEGER NOT NULL,
  diamond       TEXT    NOT NULL,  -- lower-cased
  week_start    INTEGER NOT NULL,
  -- Looks run in the week.
  looks         INTEGER NOT NULL DEFAULT 0,
  -- Sightings of liquidatable loans with no open episode the limit left unread.
  skipped_new   INTEGER NOT NULL DEFAULT 0,
  -- Sightings of open episodes the limit left unread.
  skipped_open  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (chain_id, diamond, week_start)
);

-- When each loan was last looked at, per network: every attempted look stamps
-- it, whether or not its reads succeed and whatever they found, and the look
-- limit takes the least recently looked-at loans first, so a loan whose reads
-- keep failing (or that keeps reading outside the window) cannot hold its
-- place and starve the rest. Not the window's own record: `last_seen_at` on
-- the episode is still the last look that found the loan in the window. Rows
-- of loans not looked at for seven days are pruned.
CREATE TABLE IF NOT EXISTS match_availability_loan_look (
  chain_id        INTEGER NOT NULL,
  diamond         TEXT    NOT NULL,  -- lower-cased
  loan_id         TEXT    NOT NULL,  -- decimal
  last_looked_at  INTEGER NOT NULL,
  PRIMARY KEY (chain_id, diamond, loan_id)
);
CREATE INDEX IF NOT EXISTS match_availability_loan_look_by_age
  ON match_availability_loan_look (chain_id, last_looked_at);
