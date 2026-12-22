-- #4810 — a signed order may say who can take it, in stages: one named
-- wallet, a list of wallets (only its root is signed; the book never stores
-- the list), then anyone from a stated time. The book keeps such an order
-- out of every public read until anyone may take it.
--
--   signed_offers.public_from  when the order joins the public book (unix
--                              seconds): 0 = from the start (no taker rule),
--                              the order's openToAllAt when it names one,
--                              NULL = never (the rule holds for the order's
--                              whole life). Every read, a signer-scoped
--                              one included, leaves the order out until
--                              then, by the chain's indexed time.
ALTER TABLE signed_offers ADD COLUMN public_from INTEGER DEFAULT 0;

-- A row written before this column existed names no list and no opening
-- time; one naming a wallet is held for that wallet for its whole life.
-- `json_valid` first: `json_extract` raises on text that is not JSON, and one
-- such row would stop every later migration, 0164 (which deletes it) included.
UPDATE signed_offers SET public_from = NULL
 WHERE CASE
         WHEN json_valid(order_json) THEN
           json_extract(order_json, '$.allowedTaker') IS NOT NULL
           AND json_extract(order_json, '$.allowedTaker') <> '0x0000000000000000000000000000000000000000'
         ELSE 0
       END;

-- #4810 — the maker's consent to list a reserved order (typed data
-- `PublishSignedOffer(bytes32 orderHash)` under the deployment's signing
-- domain), as checked at intake: an order that names who may take it first
-- is stored only with it. NULL for an order open to everyone.
ALTER TABLE signed_offers ADD COLUMN publication_signature TEXT;

-- #4810 — orders the maker withdrew from the book
-- (`WithdrawSignedOfferPublication`). Final: the order itself is dropped,
-- only its hash and the time stay, and the book refuses the order and its
-- consent from then on. Chain-scoped, so a fresh Diamond (a new signing
-- domain, where no old signature verifies) starts without them.
CREATE TABLE IF NOT EXISTS signed_offer_withdrawals (
  chain_id     INTEGER NOT NULL,
  order_hash   TEXT    NOT NULL,
  withdrawn_at INTEGER NOT NULL,
  PRIMARY KEY (chain_id, order_hash)
);
