-- The block a loan's figures were last taken at: its principal, collateral
-- (asset, token and amount), rate, start and days (src/loanFigures.ts). A write
-- that knows the loan as of an earlier block leaves them as they are. Null:
-- not recorded, so any write applies and records its own block. Additive: a
-- Worker that doesn't know the column ignores it.
ALTER TABLE loans ADD COLUMN figures_block INTEGER;
