-- #4537 part E — the collateral legs of a basket loan or basket offer.
--
-- A basket loan or offer pledges two or three ERC-20 collateral legs. Its
-- single-collateral columns (loans.collateral_asset / collateral_amount and
-- the offer's) are empty for a basket: the legs are the whole collateral, and
-- every surface that shows a loan's or an offer's collateral reads them here.
--
-- One row per leg:
--
--   holder_kind      'loan' | 'offer'.
--   holder_id        the loan id or the offer id.
--   leg_index        the leg's position in the Diamond's own list (0-based).
--   asset            the leg's ERC-20, lower-case hex.
--   amount           the leg's amount in the asset's own units, as a decimal
--                    string (uint256 does not fit an INTEGER).
--   opening_cap_bps  the cap the leg opened under (min of the tier cap and
--                    the lender's cap); 0 on an offer that has not opened.
--   lender_cap_bps   the lender's stated cap for the leg; 0 = the tier cap
--                    alone (only a borrower offer accepted directly).
--   read_block       the block the legs were read at: they come from the
--                    Diamond's getLoanCollateral / getOfferCollateral view,
--                    pinned to that block, until the leg events land.
--   updated_at       unix seconds of the write.
--
-- A holder's legs are replaced as a set: a read writes every leg it returns
-- and removes any leg index it no longer returns.
--
-- collateral_leg_reads records each read, one row per holder: the block it
-- was taken at and what it found ('basket', 'single', or 'refused' for a
-- revert such as a deleted offer). A holder is read again only when an event
-- touched it after that block, so the record, not the legs table, says
-- whether a read is due.
--
-- Additive: new tables only.
CREATE TABLE IF NOT EXISTS collateral_legs (
  chain_id        INTEGER NOT NULL,
  holder_kind     TEXT    NOT NULL CHECK (holder_kind IN ('loan', 'offer')),
  holder_id       INTEGER NOT NULL,
  leg_index       INTEGER NOT NULL,
  asset           TEXT    NOT NULL,
  amount          TEXT    NOT NULL,
  opening_cap_bps INTEGER NOT NULL,
  lender_cap_bps  INTEGER NOT NULL,
  read_block      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  PRIMARY KEY (chain_id, holder_kind, holder_id, leg_index)
);

CREATE INDEX IF NOT EXISTS idx_collateral_legs_asset
  ON collateral_legs (chain_id, asset);

CREATE TABLE IF NOT EXISTS collateral_leg_reads (
  chain_id    INTEGER NOT NULL,
  holder_kind TEXT    NOT NULL CHECK (holder_kind IN ('loan', 'offer')),
  holder_id   INTEGER NOT NULL,
  read_block  INTEGER NOT NULL,
  found       TEXT    NOT NULL CHECK (found IN ('basket', 'single', 'refused')),
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (chain_id, holder_kind, holder_id)
);
