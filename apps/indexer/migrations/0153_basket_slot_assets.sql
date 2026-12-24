-- #4537 part E — the assets a basket Auto-lend slot accepts.
--
-- A basket slot (BasketSlotSet / BasketSlotCancelled) is keyed on chain
-- (owner, lending asset, address(0), slot): its terms, link and live
-- principal sit in auto_lend_slot under collateral_asset = the zero address,
-- which is the owner's BASKET slot on that lending asset, never a pair with
-- an asset at address zero. In place of one collateral asset it names two or
-- three accepted assets, each with the owner's own cap; those are here.
--
-- One row per accepted asset:
--
--   leg_index       the asset's position in the event's list (0-based).
--   asset           the ERC-20, lower-case hex.
--   lender_cap_bps  the owner's cap for that asset (1 to 10,000).
--   terms_block / terms_log
--                   the BasketSlotSet the row came from. A row stands only
--                   while auto_lend_slot's terms position for the same slot
--                   is that same event: a later set replaces the list whole,
--                   and a cancel removes it.
--
-- Replay-derived: nothing but those two events writes it, and a new
-- deployment epoch clears it with the chain's other rows. Public by nature:
-- every row restates a public event. Additive: a new table only.
CREATE TABLE IF NOT EXISTS basket_slot_assets (
  chain_id             INTEGER NOT NULL,
  owner                TEXT    NOT NULL,
  lending_asset        TEXT    NOT NULL,
  slot                 INTEGER NOT NULL,
  leg_index            INTEGER NOT NULL,
  asset                TEXT    NOT NULL,
  lender_cap_bps       INTEGER NOT NULL,
  terms_block          INTEGER NOT NULL,
  terms_log            INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  last_event_block     INTEGER,
  last_event_tx_index  INTEGER,
  last_event_log_index INTEGER,
  PRIMARY KEY (chain_id, owner, lending_asset, slot, leg_index)
);

-- A read of the basket slots that accept one asset.
CREATE INDEX IF NOT EXISTS idx_basket_slot_assets_asset
  ON basket_slot_assets (chain_id, asset);
