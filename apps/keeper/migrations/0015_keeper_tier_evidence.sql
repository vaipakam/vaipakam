-- 0013_keeper_tier_evidence.sql — the confidence tier's evidence, and the
-- outside sources' answer record (approved confidence-tier rule, 2026-11-29).
--
-- Both are keeper-only state and live here, not in the shared database: a row
-- in `keeper_tier_evidence` decides when the keeper raises an asset's tier, so
-- no other Worker may be able to write one. It replaces the shared
-- `liquidity_confidence` table (apps/indexer/migrations/0011), which the
-- keeper no longer reads or writes; that table is dropped later by a new
-- indexer migration, never by editing 0011.

-- One row per (chain, collateral asset): what the last run with evidence
-- measured, and the count of confirmed time toward the next step up.
-- `chain_id` and no `diamond` column, so the keeper's epoch reset
-- (keeperEpoch.ts) clears it when a chain gets a new Diamond.
CREATE TABLE IF NOT EXISTS keeper_tier_evidence (
  chain_id          INTEGER NOT NULL,
  asset             TEXT    NOT NULL,            -- lowercased 0x address
  measured_tier     INTEGER NOT NULL,            -- 0-3: the step the last run with evidence measured
  keeper_tier       INTEGER NOT NULL,            -- 1-3: the chain's keeperTier as this row last saw it
  toward_tier       INTEGER,                     -- the step the count is for, or null (no count)
  depth_seconds     INTEGER NOT NULL DEFAULT 0,  -- confirmed time toward `toward_tier`
  confirming_runs   INTEGER NOT NULL DEFAULT 0,  -- runs that confirmed it
  count_started_ts  INTEGER,                     -- unix s of the first of them
  last_evidence_ts  INTEGER NOT NULL,            -- unix s of the last run with evidence
  PRIMARY KEY (chain_id, asset)
);

-- One row per outside market-data source: when it last gave a clear answer,
-- and since when every ask has gone unanswered. A source silent for the
-- published time counts as off (the run says so and the operator is alerted).
CREATE TABLE IF NOT EXISTS keeper_market_source_answer (
  source            TEXT    PRIMARY KEY,         -- 'coingecko' | 'defillama'
  last_answer_ts    INTEGER,                     -- unix s, or null if never answered
  silent_since_ts   INTEGER                      -- unix s of the first unanswered ask since then, or null
);
