-- #3744 — an offer amount kept for the holder of the offer's position token.
--
-- When a step someone else triggered returns an offer's amount and the
-- token's holder cannot be paid right then, the contract keeps it for the
-- token (`OfferRefundHeld`) until the holder collects it
-- (`OfferRefundCollected`). One row per kept amount, keyed by the event that
-- kept it, so recording a block again changes nothing.
--
-- `holder` is the token's holder of record: the one the event named, then the
-- receiver of each later transfer of the token, a retired token's included
-- (the contract lets that holder collect). `asset_kind` is 0 ERC-20,
-- 1 ERC-721, 2 ERC-1155; NULL when the offer's row was not known.
CREATE TABLE IF NOT EXISTS offer_refund_holds (
  chain_id          INTEGER NOT NULL,
  block_number      INTEGER NOT NULL,
  log_index         INTEGER NOT NULL,
  offer_id          INTEGER NOT NULL,
  position_token_id TEXT NOT NULL,
  asset             TEXT NOT NULL,
  asset_kind        INTEGER,
  token_id          TEXT NOT NULL,
  amount            TEXT NOT NULL,
  held_at           INTEGER NOT NULL,
  holder            TEXT NOT NULL,
  -- The event the holder was last read from.
  holder_block      INTEGER NOT NULL,
  holder_log_index  INTEGER NOT NULL,
  -- When the holder collected it. NULL while it is still kept.
  collected_block   INTEGER,
  collected_at      INTEGER,
  PRIMARY KEY (chain_id, block_number, log_index)
);

CREATE INDEX IF NOT EXISTS idx_offer_refund_holds_holder
  ON offer_refund_holds (chain_id, holder, collected_block);
CREATE INDEX IF NOT EXISTS idx_offer_refund_holds_token
  ON offer_refund_holds (chain_id, position_token_id, collected_block);
