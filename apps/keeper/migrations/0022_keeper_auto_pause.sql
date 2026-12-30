-- #4190: the auto-pause watcher's state, PRIVATE to the keeper machine.
--
-- The watcher (`keeper-host.mjs --auto-pause`, its own unit and key) keeps
-- three tables here, beside the keeper's, under its own lease.
--
-- keeper_auto_pause_signal: one row per signal that is holding now, per
-- chain, signal and subject (an asset, `holder:asset`, or the Diamond):
--   since        unix s the condition was first read in this unbroken run
--   last_seen    unix s of the last read that found it
--   reads        how many reads found it since `since`
--   first_block  the block of the first of those reads (decimal text)
-- A read that finds it gone deletes the row; a gap between reads longer
-- than ten minutes starts the count again.
--
-- keeper_auto_pause_mark: named values per chain the watcher carries from
-- run to run (where the code last matched its record and how far the change
-- scan has read, where the vault reads go on from, the last finished runs,
-- and the notices not yet posted).
-- Chain 0 holds the service's own (the settings last posted).
--
-- Both carry `chain_id` and no `diamond` column, so the keeper's epoch reset
-- (keeperEpoch.ts) clears them when a chain gets a new Diamond: every row
-- describes that Diamond. An empty table restarts each count and the sweep.
--
-- keeper_auto_pause_send: one row per pause the watcher sent or the chain
-- refused in simulation, with the reason it carried. It names the Diamond,
-- so it survives a new Diamond as history.
CREATE TABLE IF NOT EXISTS keeper_auto_pause_signal (
  chain_id    INTEGER NOT NULL,
  signal      TEXT    NOT NULL,
  subject     TEXT    NOT NULL,
  since       INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  reads       INTEGER NOT NULL,
  first_block TEXT    NOT NULL,
  PRIMARY KEY (chain_id, signal, subject)
);

CREATE TABLE IF NOT EXISTS keeper_auto_pause_mark (
  chain_id   INTEGER NOT NULL,
  name       TEXT    NOT NULL,
  value      TEXT    NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chain_id, name)
);

CREATE TABLE IF NOT EXISTS keeper_auto_pause_send (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  diamond  TEXT    NOT NULL,
  at       INTEGER NOT NULL,
  signal   TEXT    NOT NULL,
  subject  TEXT    NOT NULL,
  reason   TEXT    NOT NULL,
  tx_hash  TEXT,
  outcome  TEXT    NOT NULL
);
