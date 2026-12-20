-- #4810 — a signed order may say who can take it, in stages: one named
-- wallet, a list of wallets (only its root is signed; the book never stores
-- the list), then anyone from a stated time. The book keeps such an order
-- out of every public read until anyone may take it.
--
--   signed_offers.public_from  when the order joins the public book (unix
--                              seconds): 0 = from the start (no taker rule),
--                              the order's openToAllAt when it names one,
--                              NULL = never (the rule holds for the order's
--                              whole life). The maker's own signer-scoped
--                              read lists the order whatever this says.
ALTER TABLE signed_offers ADD COLUMN public_from INTEGER DEFAULT 0;

-- A row written before this column existed names no list and no opening
-- time; one naming a wallet is held for that wallet for its whole life.
UPDATE signed_offers SET public_from = NULL
 WHERE json_extract(order_json, '$.allowedTaker') IS NOT NULL
   AND json_extract(order_json, '$.allowedTaker') <> '0x0000000000000000000000000000000000000000';
