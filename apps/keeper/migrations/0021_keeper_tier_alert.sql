-- #4075: the confidence-tier alert's state, PRIVATE to the keeper.
--
-- One row per (chain, collateral asset) the confidence-tier pass reads while
-- the alert is armed:
--   seen_tier  the chain's keeperTier the operators were last told of (or the
--              first one this keeper saw: a first sighting is a baseline, not
--              a change). A change alert updates it only once delivered, so a
--              failed post is retried on the next run.
--   out_dir    'down' while the routes measure less than keeperTier (a step
--              down the rule takes at once has not landed), 'up' while the
--              routes and the chain's own measurement both clear the next
--              step and keeperTier has not moved, null otherwise.
--   out_since  unix s when that condition was first seen.
--   out_tier   the keeperTier when it was first seen; a different keeperTier
--              starts the wait again.
--   out_last   unix s of the last run that saw the condition with evidence.
--   out_held   seconds the condition has held: for 'up', the rule's own
--              confirmed time toward the next step (keeper_tier_evidence);
--              for 'down', counted the same way, so a gap between runs longer
--              than the rule's interval does not count (#4075 r3, r4).
--
-- `chain_id` and no `diamond` column, so the keeper's epoch reset
-- (keeperEpoch.ts) clears it when a chain gets a new Diamond: tiers are the
-- Diamond's. An empty table only takes a new baseline and restarts each
-- wait; the chain's keeperTier is the record of every tier held.
CREATE TABLE IF NOT EXISTS keeper_tier_alert (
  chain_id   INTEGER NOT NULL,
  asset      TEXT    NOT NULL,   -- lowercased 0x address
  seen_tier  INTEGER NOT NULL,
  out_dir    TEXT,
  out_since  INTEGER,
  out_tier   INTEGER,
  out_last   INTEGER,
  out_held   INTEGER,
  PRIMARY KEY (chain_id, asset)
);
