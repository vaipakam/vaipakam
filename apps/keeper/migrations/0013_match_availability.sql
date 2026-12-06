-- #4142 — the internal match availability record.
--
-- Read-only measurement: it sends nothing. While a loan can be liquidated and
-- sits inside the internal-match priority window (LTV at or above its
-- liquidation threshold and below the threshold plus the window), only an
-- internal match may close it. This record answers how often a match was
-- there to be had, how often one happened, who made it, and how long a match
-- stayed available before it happened or the loan left the window.
--
-- One row per window EPISODE: a loan's continuous stretch inside the window,
-- from the first look that found it there to the look that found it gone.
-- A loan that leaves and comes back opens a new episode. Times are unix
-- seconds of the keeper's looks (about one a minute), so every duration is
-- known to within the look interval, and the weekly report says so.
--
-- Rows carry `diamond`, so the keeper's epoch reset (keeperEpoch.ts) leaves
-- a retired deployment's rows in place; the weekly report reads only the
-- configured Diamond's, and the module prunes rows older than 180 days.
CREATE TABLE IF NOT EXISTS match_availability_episode (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id            INTEGER NOT NULL,
  diamond             TEXT    NOT NULL,  -- lower-cased
  loan_id             TEXT    NOT NULL,  -- decimal
  opened_at           INTEGER NOT NULL,  -- first look that found it in the window
  opened_block        INTEGER NOT NULL,
  open_ltv_bps        INTEGER NOT NULL,
  ceiling_bps         INTEGER NOT NULL,  -- threshold + window at that look
  ended_block         INTEGER,           -- the block of the look that found it gone
  -- Looks whose match preview answered (a match, or none).
  looks               INTEGER NOT NULL DEFAULT 0,
  -- Of those, the looks that found a match.
  available_looks     INTEGER NOT NULL DEFAULT 0,
  -- Looks that found the loan in the window but could not tell whether a
  -- match was there (the preview could not run, or the run's preview budget
  -- or deadline was spent). Counted so a thin record is visible as thin.
  unread_looks        INTEGER NOT NULL DEFAULT 0,
  first_available_at  INTEGER,
  last_available_at   INTEGER,
  last_seen_at        INTEGER NOT NULL,
  -- The last look that spent the run's preview budget on this loan, answered
  -- or not. A run with more loans in the window than its budget previews the
  -- longest-unpreviewed first, so every episode is read in turn.
  last_previewed_at   INTEGER,
  -- NULL while the loan is in the window.
  ended_at            INTEGER,
  -- matched: closed by an internal match. cured: still open, no longer
  -- liquidatable. left_upward: still liquidatable, LTV at or past the
  -- window's ceiling, so the outside routes are open. closed: closed by
  -- another route (named in `route`). switch_off: the internal match switch
  -- went off while the loan was in the window.
  outcome             TEXT CHECK (outcome IS NULL OR outcome IN ('matched', 'cured', 'left_upward', 'closed', 'switch_off')),
  -- For `matched`: the platform's keeper, or anyone else.
  matcher             TEXT CHECK (matcher IS NULL OR matcher IN ('platform', 'outside')),
  -- The route that closed the loan, from the event log: the transaction of
  -- the status edge that took the loan out of Active (a partial match or
  -- partial liquidation leaves it Active and is not the close), named by its
  -- route event: internal-match, hf-liquidation, partial-liquidation,
  -- discounted-liquidation, fallback, repaid, default, else settled from the
  -- status; 'unresolved' when nothing closed it within seven days of the
  -- episode's end.
  route               TEXT,
  -- 1 while the route is still being looked for in the event log.
  route_pending       INTEGER NOT NULL DEFAULT 0,
  -- The last run that looked this episode's route up, found or not. A run
  -- looks up the least recently looked-up first, so episodes whose route is
  -- never found cannot hold the lookups from newer ones.
  route_looked_at     INTEGER
);
-- At most one open episode per loan.
CREATE UNIQUE INDEX IF NOT EXISTS match_availability_episode_open
  ON match_availability_episode (chain_id, diamond, loan_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS match_availability_episode_by_week
  ON match_availability_episode (chain_id, diamond, opened_at);
CREATE INDEX IF NOT EXISTS match_availability_episode_route_pending
  ON match_availability_episode (chain_id, diamond, route_pending);

-- One row per network and week the weekly report was delivered for, so it is
-- posted once. `week_start` is the Monday 00:00 UTC that opens the week.
CREATE TABLE IF NOT EXISTS match_availability_report (
  chain_id    INTEGER NOT NULL,
  diamond     TEXT    NOT NULL,
  week_start  INTEGER NOT NULL,
  sent_at     INTEGER NOT NULL,
  PRIMARY KEY (chain_id, diamond, week_start)
);
