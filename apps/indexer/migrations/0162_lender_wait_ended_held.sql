-- #4810 — the lender waiting-time figure's own line for reserved signed
-- orders: a signed order reserved for one wallet or a list joins the market
-- only when it opens to everyone, and one that filled, was cancelled or
-- expired before then never waited in the market. `ended_held` counts those
-- in the window, left out of the figure.
--
-- NULL on a row written before this column: the pass rewrites each day's rows
-- whole, so a NULL means "not stated", never zero. Additive.
ALTER TABLE lender_pair_wait_daily ADD COLUMN ended_held INTEGER;
