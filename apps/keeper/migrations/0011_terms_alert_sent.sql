-- apps/keeper/migrations/0011_terms_alert_sent.sql
--
-- #3734 — the Terms announcement alert's record, keeper-private. Additive,
-- like every keeper migration.
--
-- One row per wallet the pass has finished with for one announcement on one
-- Diamond. An announcement is its version AND its date (`effective_at`): a
-- version withdrawn and announced again with a new date is a new notice, so
-- every wallet hears the new date. Per wallet: an alert delivered
-- (`delivered` = 1), or one no channel could take (no linked chat, no Push
-- subscription; `delivered` = 0). A delivery that may succeed later writes no
-- row, so it is tried again. Namespaced by Diamond, version and date: a fresh
-- deploy, or a later announcement, starts with no rows. The daily budget counts the delivered rows of a UTC day.
CREATE TABLE IF NOT EXISTS terms_alert_sent (
  chain_id     INTEGER NOT NULL,
  diamond      TEXT    NOT NULL,
  version      INTEGER NOT NULL,
  effective_at INTEGER NOT NULL,
  wallet       TEXT    NOT NULL,
  sent_at      INTEGER NOT NULL,
  delivered    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (chain_id, diamond, version, effective_at, wallet)
);

CREATE INDEX IF NOT EXISTS terms_alert_sent_day
  ON terms_alert_sent (chain_id, diamond, sent_at);
