-- #4144 — what the internal match availability record's look limit left
-- unread, per network and week, for the weekly report.
--
-- One look reads at most 100 loans: open episodes, least recently seen first,
-- and liquidatable loans with no open episode, which keep half the limit while
-- open episodes would fill it. Whatever the limit leaves unread on a run is
-- counted here, so the report states how many sightings it missed instead of
-- leaving them unseen. `week_start` is the Monday 00:00 UTC of the look; the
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
