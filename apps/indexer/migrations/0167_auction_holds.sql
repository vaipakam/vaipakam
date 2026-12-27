-- #4987 — which vault holds what for a rate auction.
--
-- A rate auction's collateral and each bid's money stay in their owner's own
-- vault, under a hold. One row per hold, written only from the Diamond's own
-- `AuctionFundsHeld` event (src/auctionHolds.ts), which the contracts emit at
-- every place a hold opens or grows:
--
--   auction_id     the auction.
--   bid_id         the bid; 0 for the auction's collateral, as the contract
--                  writes it. Never NULL: SQLite treats each NULL in a key as
--                  different, so a repeated event would add a second row.
--   account        the event's `owner`: whose vault holds it, lower-case.
--   asset          the ERC-20 held, lower-case.
--   block_number,
--   log_index      the first `AuctionFundsHeld` of this hold.
--
-- The row says WHERE TO LOOK, never how much is held. An owner and an asset
-- never change for one hold, so the first event is the record; a later top-up
-- changes nothing, and the row stays after the hold is released. The amount
-- held now is always read from the chain.
--
-- Replay-derived: a rebuild or a new deployment clears it with the other
-- chain-scoped rows and the replay writes it again. No seed from
-- `activity_events`: a Diamond whose blocks were scanned before this table
-- existed has no rate auctions.
--
-- Additive: a new table and its index.
CREATE TABLE IF NOT EXISTS auction_holds (
  chain_id      INTEGER NOT NULL,
  auction_id    INTEGER NOT NULL,
  bid_id        INTEGER NOT NULL,
  account       TEXT    NOT NULL,
  asset         TEXT    NOT NULL,
  block_number  INTEGER NOT NULL,
  log_index     INTEGER NOT NULL,
  PRIMARY KEY (chain_id, auction_id, bid_id)
);

-- One account's held assets, answered from the index alone.
CREATE INDEX IF NOT EXISTS idx_auction_holds_account
  ON auction_holds (chain_id, account, asset);
