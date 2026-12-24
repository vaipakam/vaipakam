-- #4734 / #4810 (Codex #4884 r4) — remove signed offers stored in the shape
-- before this release, so every stored order is one the book can read.
--
-- This release adds six signed fields (the two liquidation bounds, the
-- request's due date, and the taker stages: takerRoot, listOpenAt,
-- openToAllAt), which changes the typehash: a row stored before it carries
-- the older order, whose signature the Diamond can no longer accept, and
-- `parseStoredOrderJson` refuses it by name ("order_json lacks dueBy"), so it
-- would stay 'active' in the table while every read that parses it fails.
-- The signed-offer route accepts only the new order, so no new such row can
-- appear. The same treatment migrations 0078 and 0093 gave the earlier
-- shapes: the table keeps only the shape the route writes
-- (`packages/lib/src/signedOfferWire.mjs`).
--
-- The rows are counted in `market_summary`, so their summaries go too. Each
-- statement names the old orders with the same predicate, so the first two
-- run while they are still in the table:
--   1. the server-time sweep watermark of each chain that holds one is
--      deleted, so the next sweep runs from 0 and recomputes every pair that
--      still has a row (the missing-watermark backstop in
--      `chainIndexer.sweepMarketSummaries`, one atomic batch);
--   2. every summary row of a pair such an order is in is deleted (a pair
--      whose only orders were old ones has no row left to name it);
--   3. the old orders are deleted.
--
-- `json_valid` first: `json_extract` raises on text that is not JSON, and
-- such a row is not a readable order either. Additive for the code still
-- serving while it lands: it deletes rows only, that code reads the new
-- shape too (the old rows already fail its parse), and a missing sweep
-- watermark is a state it already recovers from.
DELETE FROM indexer_cursor
 WHERE kind = 'market_summary_sweep'
   AND chain_id IN (
     SELECT chain_id FROM signed_offers
      WHERE CASE
         WHEN json_valid(order_json) THEN
           json_extract(order_json, '$.dueBy') IS NULL
           OR json_extract(order_json, '$.takerRoot') IS NULL
           OR json_extract(order_json, '$.listOpenAt') IS NULL
           OR json_extract(order_json, '$.openToAllAt') IS NULL
           OR json_extract(order_json, '$.minLiquidationLtvBps') IS NULL
           OR json_extract(order_json, '$.maxLiqDiscountBps') IS NULL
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
             WHEN json_valid(s.order_json) THEN
               json_extract(s.order_json, '$.dueBy') IS NULL
               OR json_extract(s.order_json, '$.takerRoot') IS NULL
               OR json_extract(s.order_json, '$.listOpenAt') IS NULL
               OR json_extract(s.order_json, '$.openToAllAt') IS NULL
               OR json_extract(s.order_json, '$.minLiquidationLtvBps') IS NULL
               OR json_extract(s.order_json, '$.maxLiqDiscountBps') IS NULL
             ELSE 1
           END
 );

DELETE FROM signed_offers
 WHERE CASE
         WHEN json_valid(order_json) THEN
           json_extract(order_json, '$.dueBy') IS NULL
           OR json_extract(order_json, '$.takerRoot') IS NULL
           OR json_extract(order_json, '$.listOpenAt') IS NULL
           OR json_extract(order_json, '$.openToAllAt') IS NULL
           OR json_extract(order_json, '$.minLiquidationLtvBps') IS NULL
           OR json_extract(order_json, '$.maxLiqDiscountBps') IS NULL
         ELSE 1
       END;
