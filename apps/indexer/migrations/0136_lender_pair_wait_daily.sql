-- #4145 part 1 — how long lender offers took to fill, per pair.
--
-- One row per (chain, lending asset, collateral asset, window, UTC day): the
-- figure the indexer's lender-wait pass computed for that day, over the
-- offers posted in the window before it (30 or 90 days). The rule is
-- src/lenderWait.ts: lender offers posted to the on-chain book or the
-- signed-offer book, each filled, cancelled, expired or still open; the
-- time to fill as median and quartiles (nearest rank); an offer made at the
-- moment it filled and an offer whose posting wallet took its first fill
-- are left out (the second counted on its own line). Below the minimum
-- count a row is 'withheld' and carries counts but no times.
--
-- Every row is a pure function of the offers, signed_offers, loans and
-- activity_events rows, recomputed by the pass, so the table is
-- replay-derived. Additive: a new table and an index on offers.
CREATE TABLE IF NOT EXISTS lender_pair_wait_daily (
  chain_id          INTEGER NOT NULL,
  lending_asset     TEXT    NOT NULL,   -- lower-case 0x address
  collateral_asset  TEXT    NOT NULL,   -- lower-case 0x address
  window_days       INTEGER NOT NULL,   -- 30 or 90
  day               INTEGER NOT NULL,   -- UTC day number (unix seconds / 86400)
  state             TEXT    NOT NULL,   -- 'shown' | 'withheld'
  reason            TEXT,               -- why withheld; NULL when shown
  posted            INTEGER NOT NULL,
  filled            INTEGER NOT NULL,
  cancelled         INTEGER NOT NULL,
  expired           INTEGER NOT NULL,
  open_count        INTEGER NOT NULL,
  one_address       INTEGER NOT NULL,   -- left out: the posting wallet took the first fill
  lenders           INTEGER NOT NULL,   -- distinct wallets among the counted offers
  p25_sec           INTEGER,
  median_sec        INTEGER,
  p75_sec           INTEGER,
  computed_at       INTEGER NOT NULL,   -- unix seconds of the pass that wrote it
  PRIMARY KEY (chain_id, lending_asset, collateral_asset, window_days, day)
);

-- The pass reads lender offers by posting time.
CREATE INDEX IF NOT EXISTS idx_offers_chain_type_created
  ON offers (chain_id, offer_type, created_at);
