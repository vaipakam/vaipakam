-- #4147 — the Auto-lend book: every slot's terms and live principal, and
-- every lender's lending balance and open room, as the market ledger last
-- stated them. The Rate Desk ladder reads it to show what slots could lend
-- now, by rate and term range, without naming a lender.
--
-- Each fact comes from one event, which states it whole when it is written:
--   LenderIntentSet / LenderIntentCancelled  a slot's terms, or its end
--   LenderIntentRateTermsSet                 the slot's market link on its floor
--   SlotLedgerSet                            the slot's live principal
--   InstantSlotSet                           the slot's instant-market consent
--   LendingBalanceSet                        the lender's balance and open room
-- so each group of columns keeps the position (block, log index) of the
-- event that last wrote it, and an update lands only when it is later. A
-- re-scan or an out-of-order batch never puts an older state back.
--
-- Replay-derived: nothing but those events writes either table, and a new
-- deployment epoch clears them with the chain's other rows. Public by
-- nature: every row restates public events. Additive: new tables, and one
-- new nullable column on offers (below).
CREATE TABLE IF NOT EXISTS auto_lend_slot (
  chain_id           INTEGER NOT NULL,
  owner              TEXT    NOT NULL,
  lending_asset      TEXT    NOT NULL,
  collateral_asset   TEXT    NOT NULL,
  slot               INTEGER NOT NULL,
  -- terms (LenderIntentSet / LenderIntentCancelled)
  active             INTEGER NOT NULL DEFAULT 0,
  max_exposure       TEXT,
  min_rate_bps       INTEGER,
  max_duration_days  INTEGER,
  min_fill           TEXT,
  lend_until         INTEGER,
  terms_block        INTEGER,
  terms_log          INTEGER,
  -- market link (LenderIntentRateTermsSet)
  link_kind          INTEGER,
  link_margin_bps    INTEGER,
  link_block         INTEGER,
  link_log           INTEGER,
  -- live principal (SlotLedgerSet)
  live               TEXT,
  live_block         INTEGER,
  live_log           INTEGER,
  -- instant-market consent to fill (InstantSlotSet)
  instant_fills      INTEGER,
  instant_block      INTEGER,
  instant_log        INTEGER,
  updated_at         INTEGER NOT NULL,
  last_event_block   INTEGER,
  last_event_tx_index INTEGER,
  last_event_log_index INTEGER,
  PRIMARY KEY (chain_id, owner, lending_asset, collateral_asset, slot)
);

-- The ladder's read: one pair's slots.
CREATE INDEX IF NOT EXISTS idx_auto_lend_slot_pair
  ON auto_lend_slot (chain_id, lending_asset, collateral_asset);

CREATE TABLE IF NOT EXISTS lending_balance (
  chain_id           INTEGER NOT NULL,
  owner              TEXT    NOT NULL,
  lending_asset      TEXT    NOT NULL,
  balance            TEXT    NOT NULL,
  open_room          TEXT    NOT NULL,
  block_number       INTEGER NOT NULL,
  log_index          INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  last_event_block   INTEGER,
  last_event_tx_index INTEGER,
  last_event_log_index INTEGER,
  PRIMARY KEY (chain_id, owner, lending_asset)
);

-- A lender offer's market link on its rate (OfferCreatedDetails.fields /
-- OfferModified; 0 = a fixed rate). A linked offer lends at the higher of its
-- stated floor and the linked rate, so the ladder shows it as "at least" its
-- floor and keeps it out of the fixed-rate running totals. NULL = not
-- recorded (a row written before this column existed): read as "at least",
-- never as a fixed rate.
ALTER TABLE offers ADD COLUMN link_kind INTEGER;
