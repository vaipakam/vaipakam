-- Public operational signals only. The indexer resets chain-scoped rows on
-- redeployment. An old or missing observation never authorizes a default.
CREATE TABLE IF NOT EXISTS keeper_step_status (
  chain_id INTEGER NOT NULL,
  pass TEXT NOT NULL,
  step TEXT NOT NULL,
  diamond TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  armed INTEGER NOT NULL CHECK (armed IN (0, 1)),
  PRIMARY KEY (chain_id, pass, step)
);
