-- apps/keeper/migrations/0018_keeper_nonce_takeover.sql
--
-- #4320 — a new holder of the one-runner lease reconciles the nonce record
-- with each network before its first send there (`src/nonceTakeover.ts`).
-- One row per acquisition and network: written pending (reconciled_at NULL)
-- when a tick acquires the lease, closed once that network is reconciled.
-- Until then the lease fence refuses every signature on that network. Kept in
-- the database, not in memory, so a restart in the middle of a takeover still
-- finds it pending.
--
-- Keyed by `network_id`, deliberately NOT `chain_id`, like
-- keeper_private_nonce: it is about the account on the network, and must
-- survive a fresh Diamond's epoch reset (`keeperEpoch.ts` clears every table
-- with a `chain_id` column). Additive: a new table the running build never
-- reads. Number 0017 is held for #4010.
CREATE TABLE IF NOT EXISTS keeper_nonce_takeover (
  lease TEXT NOT NULL,
  acquired_at INTEGER NOT NULL,
  network_id INTEGER NOT NULL,
  reconciled_at INTEGER,
  PRIMARY KEY (lease, acquired_at, network_id)
);
