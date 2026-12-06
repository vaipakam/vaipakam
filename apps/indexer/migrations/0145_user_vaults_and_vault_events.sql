-- Vault protection events in the activity ledger (VLT-600, VLT-602, VLT-641,
-- VLT-420; keeper #3797 / #4028 root fix).
--
-- 1. `user_vaults`: the vault the Diamond's factory created for each account,
--    one row per (network, account), written only from the Diamond's own
--    `UserVaultCreated(user, proxy)` event (src/userVaults.ts). A vault's
--    account never changes once created, so the first record is the record.
--    The indexer checks a vault-emitted event's emitter against this table:
--    anyone can emit the same event topic from a contract of their own, so a
--    log is kept only when its emitter is the vault recorded here for the
--    log's account, at an earlier position in the chain. Replay-derived: a
--    rebuild or a new deployment clears it with the other chain-scoped rows,
--    and the replay (or the seed from `activity_events`) writes it again.
--
--      account        the event's `user`, lower-case
--      vault          the event's `proxy`, lower-case
--      block_number,
--      log_index      the `UserVaultCreated` event
--
-- 2. `activity_events.vault_emitter`: NULL for a row a platform contract
--    emitted (every row before this migration); the emitting vault's address,
--    lower-case, for a row the account's vault emitted. Such a row is a HINT:
--    a reader that acts on it still reads the vault's state first.
--
-- Additive: a new table, its index, and a nullable column.
CREATE TABLE IF NOT EXISTS user_vaults (
  chain_id      INTEGER NOT NULL,
  account       TEXT    NOT NULL,
  vault         TEXT    NOT NULL,
  block_number  INTEGER NOT NULL,
  log_index     INTEGER NOT NULL,
  PRIMARY KEY (chain_id, account)
);

CREATE INDEX IF NOT EXISTS idx_user_vaults_vault ON user_vaults (chain_id, vault);

ALTER TABLE activity_events ADD COLUMN vault_emitter TEXT;
