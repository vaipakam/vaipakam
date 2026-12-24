-- #4537 part E — each collateral leg's line bound, and each basket loan
-- leg's stamp at opening.
--
-- 1. collateral_legs.min_line_bps. A3b gives every basket leg a fifth term,
--    the borrower's line bound: the lowest liquidation line (in basis
--    points) the borrower accepts for that leg. The opening refuses a leg
--    whose tier line is below it. A lender's leg on an offer always carries
--    0 (the bound is the borrower's to state).
--
--      min_line_bps  the leg's line bound in basis points; 0 = no bound.
--                    NULL means the bound is not recorded for this row yet:
--                    a row written before this column existed, or a loan
--                    leg written from BasketLegsOpened, which does not carry
--                    the bound. The legs lane reads such a holder again from
--                    the Diamond's own view, and the routes serve NULL as
--                    unknown, never as 0.
--
-- 2. basket_leg_stamps. When a basket loan opens, each leg is stamped with
--    the tier it opened at and that tier's liquidation line
--    (BasketLegsStamped, one event per loan, legs in the loan's own order).
--    The stamp is written once, at opening, and never changes after.
--
--      loan_id, leg_index  the leg, in the Diamond's own leg order.
--      tier                the liquidity tier the leg opened at.
--      line_bps            that tier's liquidation line, in basis points.
--      last_event_*        the BasketLegsStamped event that wrote the row.
--
-- Additive: one nullable column and one new table.
ALTER TABLE collateral_legs ADD COLUMN min_line_bps INTEGER;

CREATE TABLE IF NOT EXISTS basket_leg_stamps (
  chain_id             INTEGER NOT NULL,
  loan_id              INTEGER NOT NULL,
  leg_index            INTEGER NOT NULL,
  tier                 INTEGER NOT NULL,
  line_bps             INTEGER NOT NULL,
  last_event_block     INTEGER,
  last_event_tx_index  INTEGER,
  last_event_log_index INTEGER,
  PRIMARY KEY (chain_id, loan_id, leg_index)
);
