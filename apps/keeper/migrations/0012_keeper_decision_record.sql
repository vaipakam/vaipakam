-- #3920 — the keeper decision record (TroubleshootingPictureDesign §4.4).
--
-- Four records answer "why did the keeper not act on this loan at that time":
-- the pass runs, the decisions by change, the sends, and the switch history.
-- All keeper-private; nothing outside the keeper reads them except the
-- operator's case file. No wallet is stored: subjects are loan, offer, slot
-- or day ids, and an address inside a reason is written as "withheld" unless
-- it is one of the network's own contracts in the deployment record.
--
-- Retention: runs, decisions and sends are pruned after 180 days
-- (`decisionRecord.ts` prunes them); the switch history is kept for the life
-- of the deployment. The per-chain tables carry a `diamond` column, so the
-- keeper's own epoch reset (`keeperEpoch.ts`, which clears chain-keyed tables
-- with no `diamond` column) leaves a retired deployment's rows in place until
-- the retention prune removes them.

-- One row per run of a pass. A pass whose switch was off writes one at most
-- once an hour. `chains` is the networks the tick served (comma-separated
-- ids, empty when none); `reads` is a JSON array of what the run read (which
-- feed, on which network, how many subjects, from where to where), so a
-- subject missing from it is a finding about the feed, not a silence.
CREATE TABLE IF NOT EXISTS keeper_pass_run (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  pass          TEXT    NOT NULL,
  chains        TEXT    NOT NULL,
  switch        TEXT    NOT NULL CHECK (switch IN ('on', 'off', 'none')),
  held_by       TEXT,             -- what kept the switch off, by name only
  started_at    INTEGER NOT NULL, -- unix ms
  ended_at      INTEGER NOT NULL, -- unix ms
  ended         TEXT    NOT NULL CHECK (ended IN ('done', 'failed', 'switched-off')),
  failure       TEXT,             -- why it failed, addresses withheld
  reads         TEXT    NOT NULL DEFAULT '[]',
  build         TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS keeper_pass_run_by_pass ON keeper_pass_run (pass, started_at);
CREATE INDEX IF NOT EXISTS keeper_pass_run_by_time ON keeper_pass_run (started_at);

-- Decisions by change. One history row per (pass, step, subject) for each
-- stretch over which the outcome and reason stayed the same: `seen` counts
-- the sightings, `since` and `last_seen` bound the stretch. A new row is
-- written only when the outcome or the reason changes.
CREATE TABLE IF NOT EXISTS keeper_decision_history (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id   INTEGER NOT NULL,
  diamond    TEXT    NOT NULL, -- lowercase
  pass       TEXT    NOT NULL,
  step       TEXT    NOT NULL DEFAULT '',
  subject    TEXT    NOT NULL,
  outcome    TEXT    NOT NULL CHECK (outcome IN ('acted', 'skipped', 'refused', 'unread', 'failed')),
  reason     TEXT    NOT NULL,
  tx         TEXT,             -- the latest transaction of the stretch, for acted and failed
  since      INTEGER NOT NULL, -- unix ms
  last_seen  INTEGER NOT NULL, -- unix ms
  seen       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS keeper_decision_history_by_subject
  ON keeper_decision_history (chain_id, diamond, pass, step, subject, since);
CREATE INDEX IF NOT EXISTS keeper_decision_history_by_last_seen ON keeper_decision_history (last_seen);

-- The current decision per (pass, step, subject): which history row is open.
-- Its outcome, reason, since, count and last sighting are that row's.
CREATE TABLE IF NOT EXISTS keeper_decision (
  chain_id   INTEGER NOT NULL,
  diamond    TEXT    NOT NULL,
  pass       TEXT    NOT NULL,
  step       TEXT    NOT NULL DEFAULT '',
  subject    TEXT    NOT NULL,
  history_id INTEGER NOT NULL,
  PRIMARY KEY (chain_id, diamond, pass, step, subject)
);
CREATE INDEX IF NOT EXISTS keeper_decision_by_history ON keeper_decision (history_id);

-- Every transaction the keeper broadcast, with the pass and the subject that
-- caused it. `subject` is empty when the sending pass does not yet name one
-- (said by `attributed = 0`), never guessed from the call.
CREATE TABLE IF NOT EXISTS keeper_send (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id   INTEGER NOT NULL,
  diamond    TEXT    NOT NULL, -- the network's Diamond when the tick named it, else ''
  pass       TEXT    NOT NULL,
  step       TEXT    NOT NULL DEFAULT '',
  subject    TEXT    NOT NULL DEFAULT '',
  attributed INTEGER NOT NULL DEFAULT 0,
  selector   TEXT    NOT NULL, -- the called function's 4-byte selector, or '' for a plain transfer
  tx         TEXT    NOT NULL,
  answered   INTEGER NOT NULL, -- 1 the RPC accepted it; 0 no answer came back, so it may or may not be out
  sent_at    INTEGER NOT NULL  -- unix ms
);
CREATE INDEX IF NOT EXISTS keeper_send_by_time ON keeper_send (sent_at);
CREATE INDEX IF NOT EXISTS keeper_send_by_subject ON keeper_send (chain_id, diamond, pass, subject);

-- The switch history: each arming switch's name and whether it was on, when
-- the process started and whenever it changed. Never a secret's value.
CREATE TABLE IF NOT EXISTS keeper_switch_history (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  name   TEXT    NOT NULL,
  is_on  INTEGER NOT NULL CHECK (is_on IN (0, 1)),
  kind   TEXT    NOT NULL CHECK (kind IN ('start', 'change')),
  at     INTEGER NOT NULL  -- unix ms
);
CREATE INDEX IF NOT EXISTS keeper_switch_history_by_name ON keeper_switch_history (name, at);
