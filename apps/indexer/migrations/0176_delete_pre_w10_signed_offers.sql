-- Remove signed offers stored in the shape before this release, so every
-- stored order is one the book can read.
--
-- This release adds six signed fields (the price-move limit's three, the
-- version of the maker's vault settings, and whether each asset is agreed to
-- be one that is not liquid), which changes the typehash: a row stored before
-- it carries the older order, whose signature the contract can no longer
-- accept and `parseStoredOrderJson` refuses. The same treatment 0078, 0093
-- and 0164 gave the shapes before it, in the same order and for the same
-- reasons (see 0164): the sweep watermark of each chain that holds one, the
-- summary of every pair one is in, then the orders themselves.
--
-- Additive for the code still serving while it lands: it deletes rows only,
-- and a missing sweep watermark is a state that code already recovers from.
-- An order that code still stores after this has run is left out of every
-- read by the new code (`signedOfferCurrentSql`).
DELETE FROM indexer_cursor
 WHERE kind = 'market_summary_sweep'
   AND chain_id IN (
     SELECT chain_id FROM signed_offers
      WHERE CASE
         WHEN json_valid(order_json) THEN json_extract(order_json, '$.settingsVersion') IS NULL
         ELSE 1
       END
   );

DELETE FROM market_summary
 WHERE EXISTS (
   SELECT 1 FROM signed_offers s
    WHERE s.chain_id = market_summary.chain_id
      AND s.lending_asset = market_summary.lending_asset
      AND s.collateral_asset = market_summary.collateral_asset
      AND CASE
         WHEN json_valid(s.order_json) THEN json_extract(s.order_json, '$.settingsVersion') IS NULL
         ELSE 1
       END
 );

DELETE FROM signed_offers
 WHERE CASE
         WHEN json_valid(order_json) THEN json_extract(order_json, '$.settingsVersion') IS NULL
         ELSE 1
       END;
