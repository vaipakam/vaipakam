-- #4160 — lender turn-taking: how long each lender's money has waited, and
-- each fill from an Auto-lend slot with the wait it counted.
--
-- A slot's turn among the slots at its rate comes from the later of two
-- times (`LibLendingBalance.fillWaitingSince`, #4163 step 1):
--   lending_waiting_since.waiting_since  the owner's lending balance's time,
--                                         stated whole by each
--                                         LendingBalanceWaitingSince event;
--   auto_lend_slot.terms_set_at          the block time of the slot's latest
--                                         LenderIntentSet, which is when the
--                                         contract stamped its terms.
-- slot_fill keeps every SlotFillWaitingSince event: the loan, the lender's
-- slot and the time the fill counted as waited. The fairness report reads it.
--
-- Replay-derived: nothing but those events writes these columns and tables,
-- and a new deployment epoch clears them with the chain's other rows. Public
-- by nature: every row restates public events. Additive: one nullable column
-- and two new tables. A slot written before this column existed reads NULL,
-- which every read treats as not known.
ALTER TABLE auto_lend_slot ADD COLUMN terms_set_at INTEGER;

CREATE TABLE IF NOT EXISTS lending_waiting_since (
  chain_id             INTEGER NOT NULL,
  owner                TEXT    NOT NULL,
  lending_asset        TEXT    NOT NULL,
  waiting_since        INTEGER NOT NULL,
  block_number         INTEGER NOT NULL,
  log_index            INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  last_event_block     INTEGER,
  last_event_tx_index  INTEGER,
  last_event_log_index INTEGER,
  PRIMARY KEY (chain_id, owner, lending_asset)
);

CREATE TABLE IF NOT EXISTS slot_fill (
  chain_id             INTEGER NOT NULL,
  block_number         INTEGER NOT NULL,
  log_index            INTEGER NOT NULL,
  loan_id              INTEGER NOT NULL,
  lender               TEXT    NOT NULL,
  lending_asset        TEXT    NOT NULL,
  collateral_asset     TEXT    NOT NULL,
  slot                 INTEGER NOT NULL,
  waiting_since        INTEGER NOT NULL,
  -- the block's time and the transaction; NULL when not known
  block_at             INTEGER,
  tx_hash              TEXT,
  updated_at           INTEGER NOT NULL,
  last_event_block     INTEGER,
  last_event_tx_index  INTEGER,
  last_event_log_index INTEGER,
  PRIMARY KEY (chain_id, block_number, log_index)
);

-- The report's read: one pair's fills in block order.
CREATE INDEX IF NOT EXISTS idx_slot_fill_pair
  ON slot_fill (chain_id, lending_asset, collateral_asset, block_number);
