-- #4145 part 2b — each offer's position token, kept for as long as the
-- offer's events are.
--
-- An offer's money goes with its position token: the token's holder takes
-- the refund on cancellation. The statement's lender share counts an open
-- lender offer for whoever held its token at each daily sample, from the
-- token's transfers, so it needs the offer's token id for every offer in a
-- statement's period. `offers.position_token_id` holds it, but a cancelled
-- offer's row is pruned after its retention (cancelledOfferRetention.ts),
-- while a statement may cover any earlier period. This table keeps the one
-- fact the share needs and is never pruned.
--
-- An offer's token id is fixed when the offer is created and never changes,
-- so each row is written once (by the offer insert or the stub heal, when
-- the id is known) and is replay-derived. The backfill copies every id the
-- offers table still holds; an offer pruned before this migration has no
-- row, and the share leaves its days out rather than guess its holder.
-- Additive: a new table.
CREATE TABLE IF NOT EXISTS offer_position_token (
  chain_id   INTEGER NOT NULL,
  offer_id   INTEGER NOT NULL,
  token_id   TEXT    NOT NULL,   -- decimal, never '0'
  PRIMARY KEY (chain_id, offer_id)
);

CREATE INDEX IF NOT EXISTS idx_offer_position_token_token
  ON offer_position_token (chain_id, token_id);

INSERT OR IGNORE INTO offer_position_token (chain_id, offer_id, token_id)
  SELECT chain_id, offer_id, position_token_id FROM offers
   WHERE position_token_id <> '0' AND position_token_id <> '';
