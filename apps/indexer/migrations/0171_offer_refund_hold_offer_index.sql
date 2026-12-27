-- The clean-up of old cancelled offers asks, for each one, whether an amount
-- kept from it is still to be collected. Additive.
CREATE INDEX IF NOT EXISTS idx_offer_refund_holds_offer
  ON offer_refund_holds (chain_id, offer_id);
