-- #3422 — owner alerts for a change to the platform's vault code.
--
-- The vault code registry (the VaultBeacon) emits a proposal, its withdrawal,
-- its execution and a guardian's immediate withdrawal of a version. The
-- indexer already stores every one of them in `chain_event_log` (the beacon
-- is a watched platform contract), in the same pass as the block it comes
-- from. The agent reads those rows and tells each vault owner with alert
-- settings what is coming to their vault and when. The agent owns the pass;
-- the indexer owns the schema, as for every shared table.
--
-- 1. `vault_code_alert_cursor`: how far the agent has read the beacon's rows
--    of `chain_event_log` on each network (the last row it handled).
--
-- 2. `vault_code_proposal`: each change the agent read, one row per event
--    that opened it ("<block>:<log>" of that event):
--      kind          'current'  a version proposed to become the current one;
--                    'revoke'   a version proposed to be withdrawn;
--                    'guardian' a version the guardian withdrew at once.
--      version_id    the version the change is about.
--      successor_id  for a withdrawal, the version that replaces it as
--                    current when it is the current one (0 otherwise).
--      executable_at the earliest time a proposal can be applied (unix
--                    seconds); the event's block time for 'guardian'.
--      state         'pending' (waiting its delay), 'withdrawn' (cancelled),
--                    'applied' (executed, or a guardian withdrawal).
--      opened_at     the block time of the opening event;
--      closed_at     the block time of the event that withdrew or applied it.
--
-- 3. `vault_code_alert_sent`: which owner was told what, per change and per
--    notice ('proposed', 'reminder', 'withdrawn', 'revoked'), so nobody is
--    told twice and a withdrawal reaches exactly the owners told of the
--    proposal:
--      outcome       'sent' (at least one channel went or was not linked),
--                    'skipped' (the change does not reach this vault),
--                    'retry' (the Telegram send must be tried again);
--      telegram_done 1 once the Telegram step is finished (sent, or no chat);
--      push_done     1 once Push was tried (best effort, never repeated);
--      told          1 when a message actually went on some channel;
--      attempts, attempted_at: the retries so far and the last one.
--
-- All three are chain-scoped and cleared with a new Diamond: a fresh Diamond
-- comes with a fresh registry, whose history starts again.
--
-- Additive: three new tables and one index.
CREATE TABLE IF NOT EXISTS vault_code_alert_cursor (
  chain_id      INTEGER PRIMARY KEY,
  block_number  INTEGER NOT NULL,
  log_index     INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS vault_code_proposal (
  chain_id       INTEGER NOT NULL,
  proposal_key   TEXT    NOT NULL,
  kind           TEXT    NOT NULL,
  version_id     INTEGER NOT NULL,
  successor_id   INTEGER NOT NULL DEFAULT 0,
  executable_at  INTEGER NOT NULL,
  tx_hash        TEXT    NOT NULL,
  state          TEXT    NOT NULL,
  opened_at      INTEGER NOT NULL,
  closed_at      INTEGER,
  PRIMARY KEY (chain_id, proposal_key)
);

CREATE TABLE IF NOT EXISTS vault_code_alert_sent (
  chain_id       INTEGER NOT NULL,
  proposal_key   TEXT    NOT NULL,
  notice         TEXT    NOT NULL,
  wallet         TEXT    NOT NULL,
  outcome        TEXT    NOT NULL,
  telegram_done  INTEGER NOT NULL DEFAULT 0,
  push_done      INTEGER NOT NULL DEFAULT 0,
  told           INTEGER NOT NULL DEFAULT 0,
  attempts       INTEGER NOT NULL DEFAULT 0,
  attempted_at   INTEGER NOT NULL,
  PRIMARY KEY (chain_id, proposal_key, notice, wallet)
);

CREATE INDEX IF NOT EXISTS idx_vault_code_alert_sent_attempted
  ON vault_code_alert_sent (chain_id, proposal_key, notice, outcome, attempted_at);
