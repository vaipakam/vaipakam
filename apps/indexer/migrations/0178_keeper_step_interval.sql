-- #4537 — how often the keeper scans a step on this network, in seconds. A
-- step that is looked at once an hour (a basket default) is not late after
-- fifteen minutes, so the reader needs the interval to tell a slow step from a
-- stopped one. Null reads as the reader's own floor. Additive: the deployed
-- keeper and indexer ignore the column until they read it.
ALTER TABLE keeper_step_status ADD COLUMN interval_sec INTEGER;
