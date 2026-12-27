-- The ranges whose vault events are still to be read, and when each was.
--
-- A protected account's own vault emits its protection events, read by their
-- topics alone, in a second log read beside the platform's. A provider may
-- refuse that second read while it answers the first. The scan then records
-- the platform's events, moves its cursor on, and writes the range here in the
-- same batch, so the range is read again later (`src/vaultEventGaps.ts`).
--
--   * healed_at NULL: the range is OPEN, still to be read. `since` is when the
--     read was first refused, `attempts` how many tries failed since the last
--     one that worked, `last_try` when the last refusal was (NULL after a try
--     that worked), `piece` how many blocks the next try asks for.
--   * healed_at set: the range has been read. Each piece read is its own row,
--     written in the same batch as the piece's events, so `id` grows in the
--     order the ranges became readable and a reader that follows `id` misses
--     none. `rows_added` is how many events the piece held. Removed by the
--     first read 30 days on.
--
-- Additive: one new table.
CREATE TABLE IF NOT EXISTS vault_event_gap (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id   INTEGER NOT NULL,
  from_block INTEGER NOT NULL,
  to_block   INTEGER NOT NULL,
  since      INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  last_try   INTEGER,
  piece      INTEGER NOT NULL DEFAULT 5000,
  healed_at  INTEGER,
  rows_added INTEGER NOT NULL DEFAULT 0
);

-- The open ranges of a chain, oldest first.
CREATE INDEX IF NOT EXISTS idx_vault_event_gap_open
  ON vault_event_gap (chain_id, from_block) WHERE healed_at IS NULL;

-- The read ranges of a chain, in the order they became readable.
CREATE INDEX IF NOT EXISTS idx_vault_event_gap_healed
  ON vault_event_gap (chain_id, id) WHERE healed_at IS NOT NULL;
