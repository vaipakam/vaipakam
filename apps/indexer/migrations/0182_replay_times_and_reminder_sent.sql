-- When a replay began and ended, who was told of it, and which interest
-- reminder was already sent.
--
-- 1. The deployment record of a network says whether its rows are being
--    replayed (0170). It now says since when, too:
--      replay_started_at: unix seconds when the replay under way, or the
--        latest one, was claimed. A second claim during a replay keeps the
--        first time: to a reader it is one replay.
--      replay_waits_since: since when the vault alerts have been waiting: the
--        start of this replay, or of the one before it when that ended so
--        shortly ago that its waiting alerts may not all have gone out.
--      replay_ended_at: when the scan caught up; NULL while under way.
--      replay_notice: what operations were told of this replay. 0 nothing
--        yet, 1 that it began, 2 that it has run for more than an hour, 3
--        that it ended.
--    The vault outflow alerts wait while a replay runs. They need the last two
--    times to leave that wait out of a movement's age, so a long replay does not
--    make them drop what happened during it.
--
-- 2. `period_reminder_sent`: the period end an interest reminder was last
--    sent for, per loan. It was a column of `loans`
--    (`period_pre_notified_at`, 0007), and a replay clears that table, so
--    after one every reminder went out again. The table is kept through a
--    replay. The stamps already there are copied; the column is no longer read
--    or written and stays until a later migration drops it.
--
-- Additive: nullable columns, one with a default, and a new table.
ALTER TABLE indexer_deployment ADD COLUMN replay_started_at INTEGER;
ALTER TABLE indexer_deployment ADD COLUMN replay_waits_since INTEGER;
ALTER TABLE indexer_deployment ADD COLUMN replay_ended_at INTEGER;
ALTER TABLE indexer_deployment ADD COLUMN replay_notice INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS period_reminder_sent (
  chain_id   INTEGER NOT NULL,
  loan_id    INTEGER NOT NULL,
  -- The unmoved end of the period the reminder was for (unix seconds).
  checkpoint INTEGER NOT NULL,
  sent_at    INTEGER NOT NULL,
  PRIMARY KEY (chain_id, loan_id)
);

INSERT OR IGNORE INTO period_reminder_sent (chain_id, loan_id, checkpoint, sent_at)
SELECT chain_id, loan_id, period_pre_notified_at, updated_at
  FROM loans WHERE period_pre_notified_at > 0;
