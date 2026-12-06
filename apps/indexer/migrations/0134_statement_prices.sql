-- #4103 — the activity statement's price at the event (LenderKitDesign §10).
--
-- One row per network, block and asset where the block holds a money event
-- the statement maps (`src/statement/rowTable.ts`): the price guard's answer
-- for that asset AT that block, in the platform's unit of account, read once
-- by the scan close to the head (`src/statement/prices.ts`):
--   status        pending    the block was ingested; the read has not run yet
--                 priced     `price` scaled by `price_decimals`, per whole unit
--                            of the asset, in `unit`
--                 refused    the price guard gave no price; `reason` is the
--                            refusal's name (NoPriceFeed, StalePriceData, ...)
--                 unreadable the node did not answer for that block after
--                            the read's attempts; `reason` says what failed
--   unit          the unit of account's symbol as the Diamond named it at
--                 that block, stored per row so a later change of the unit
--                 leaves old rows stated in the unit they were valued in
--   asset_decimals the asset's own decimals as read in the same call, or
--                 NULL when the asset did not answer (a token, not an amount)
--
-- Events ingested before this build have no row: the statement reads their
-- value as "not recorded", never as a later price. Chain-scoped, so a new
-- Diamond or a reorg rebuild clears it with the chain's other rows.
-- Additive: a new table.
CREATE TABLE IF NOT EXISTS statement_prices (
  chain_id        INTEGER NOT NULL,
  block_number    INTEGER NOT NULL,
  asset           TEXT    NOT NULL,
  status          TEXT    NOT NULL DEFAULT 'pending',
  price           TEXT,
  price_decimals  INTEGER,
  asset_decimals  INTEGER,
  unit            TEXT,
  reason          TEXT,
  read_attempts   INTEGER NOT NULL DEFAULT 0,
  block_at        INTEGER NOT NULL,
  PRIMARY KEY (chain_id, block_number, asset)
);
-- The fill pass finds the oldest pending blocks.
CREATE INDEX IF NOT EXISTS idx_statement_prices_pending
  ON statement_prices (chain_id, status, block_number);
