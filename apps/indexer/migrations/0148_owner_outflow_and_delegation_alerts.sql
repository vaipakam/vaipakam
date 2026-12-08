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
--    newest row it finds rather than alerting on a replay. `held_tx` /
--    `held_done`: while a Telegram send must be retried, the transaction the
--    pass is holding ("<block>:<hash>") and, as JSON, the owners already
--    sent to on each channel, so the retry sends only what did not go.
--
-- 3. `wallet_delegation_watch`: the EIP-7702 delegation the agent last saw on
--    each linked wallet, per network. `delegate` is the delegated contract,
--    lower-case, or NULL for none; `checked_at` the last read that was
--    recorded (NULL until one is), and `attempted_at` the last time the pass
--    picked the wallet, whether or not the read or the alert went through.
--    The pass picks the least recently attempted wallets, so a wallet whose
--    read keeps failing rotates out of the batch instead of holding it; its
--    unrecorded change is found again on its next turn. `pushed_for`: the
--    delegate (or 'none') of an unrecorded change whose Push already went, so
--    a Telegram retry does not repeat the Push. The agent alerts when
--    the recorded delegate changes. A wallet's delegation is the wallet's,
--    not a Diamond's, so it is kept across a Diamond change
--    (src/diamondEpochKeep.json).
--
-- Additive: one nullable column and two new tables.
ALTER TABLE user_thresholds ADD COLUMN notify_vault_outflow INTEGER;

CREATE TABLE IF NOT EXISTS vault_outflow_alert_cursor (
  chain_id      INTEGER PRIMARY KEY,
  block_number  INTEGER NOT NULL,
  log_index     INTEGER NOT NULL,
  held_tx       TEXT,
  held_done     TEXT,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS wallet_delegation_watch (
  chain_id      INTEGER NOT NULL,
  wallet        TEXT    NOT NULL,
  delegate      TEXT,
  checked_at    INTEGER,
  attempted_at  INTEGER NOT NULL,
  changed_at    INTEGER,
  pushed_for    TEXT,
  PRIMARY KEY (chain_id, wallet)
);

CREATE INDEX IF NOT EXISTS idx_wallet_delegation_attempted
  ON wallet_delegation_watch (chain_id, attempted_at);
