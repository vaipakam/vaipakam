-- #4145 part 2a — the share of Auto-lend money lent, per lending asset.
--
-- One row per (chain, lending asset, UTC day): one reading of the market
-- ledger's `getMarketLedger(lendingAsset)` at a settled block, taken by the
-- indexer's daily capture (src/autoLendShare.ts). The ledger keeps one
-- Available per lending asset, because one lending balance serves every pair
-- with a slot, so the figure is per lending asset ("all pairs"), never per
-- pair. Amounts are the token's base units as decimal strings.
--
-- A reading of LIVE contract state, written only by the capture: the replay
-- does not rebuild it, a restore clears it, and the history starts again
-- from the next capture (the figure then reads "not enough activity" until
-- it has enough days). A day with no reading stays absent; nothing fills it.
-- Additive: a new table.
CREATE TABLE IF NOT EXISTS auto_lend_share_daily (
  chain_id          INTEGER NOT NULL,
  lending_asset     TEXT    NOT NULL,   -- lower-case 0x address
  day               INTEGER NOT NULL,   -- UTC day number of the block's time
  block_number      INTEGER NOT NULL,   -- the block the reading is pinned to
  block_at          INTEGER NOT NULL,   -- that block's time, unix seconds
  block_settled     INTEGER NOT NULL,   -- 1 when the chain called the block settled, 0 when it was a step back from the tip
  lent_from_slots   TEXT    NOT NULL,   -- principal lent from Auto-lend slots
  available         TEXT    NOT NULL,   -- Auto-lend money available, not lent
  captured_at       INTEGER NOT NULL,   -- when the capture ran, unix seconds
  PRIMARY KEY (chain_id, lending_asset, day)
);
