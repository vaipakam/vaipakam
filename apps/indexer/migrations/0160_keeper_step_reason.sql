-- #4855 — a public named reason a keeper step is not running (for example
-- GAS_PRICE_UNAVAILABLE). Null when the step runs or no reason applies. The
-- keeper writes only fixed codes here, never infrastructure detail. Additive:
-- the deployed keeper and indexer ignore the column until they read it.
ALTER TABLE keeper_step_status ADD COLUMN reason TEXT;
