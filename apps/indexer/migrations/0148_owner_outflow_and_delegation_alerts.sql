-- #3434 — owner alerts: every movement out of the owner's vault, and a
-- warning when a linked wallet takes an EIP-7702 delegation. The agent owns
-- both passes; the indexer owns the schema, as for every shared table.
--
-- 1. `user_thresholds.notify_vault_outflow`: the owner's vault outflow alert
--    choice on that network. NULL = the default (on while the account's
--    protected mode is on, off otherwise), 1 = always, 0 = never. Written
--    only by the agent's signed settings save (`PUT /thresholds`).
--
-- 2. `vault_outflow_alert_cursor`: how far the agent's outflow pass has read
--    the `VaultOutflow` rows of `activity_events` on each network (the last
--    row it handled). Chain-scoped and not kept across a Diamond change: a
--    fresh Diamond's rows start again, and the pass starts its cursor at the
--    newest row it finds rather than alerting on a replay.
--
-- 3. `wallet_delegation_watch`: the EIP-7702 delegation the agent last saw on
--    each linked wallet, per network. `delegate` is the delegated contract,
--    lower-case, or NULL for none. The agent alerts when it changes. A
--    wallet's delegation is the wallet's, not a Diamond's, so it is kept
--    across a Diamond change (src/diamondEpochKeep.json).
--
-- Additive: one nullable column and two new tables.
ALTER TABLE user_thresholds ADD COLUMN notify_vault_outflow INTEGER;

CREATE TABLE IF NOT EXISTS vault_outflow_alert_cursor (
  chain_id      INTEGER PRIMARY KEY,
  block_number  INTEGER NOT NULL,
  log_index     INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS wallet_delegation_watch (
  chain_id    INTEGER NOT NULL,
  wallet      TEXT    NOT NULL,
  delegate    TEXT,
  checked_at  INTEGER NOT NULL,
  changed_at  INTEGER NOT NULL,
  PRIMARY KEY (chain_id, wallet)
);

CREATE INDEX IF NOT EXISTS idx_wallet_delegation_checked
  ON wallet_delegation_watch (chain_id, checked_at);
