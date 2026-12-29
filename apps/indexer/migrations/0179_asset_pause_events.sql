-- #3978 / #4498 — the per-asset pause record: every pause, attached notice
-- and lift the Diamond announces, with the pause's ground and the keccak-256
-- of its public notice (the block of text committed to
-- docs/ops/AssetPauseLog.md), and every timed window the watcher opens, with
-- its signal, its end and its reason.
--
-- One row per event, keyed by its position in the chain, written once
-- (INSERT OR IGNORE) from AssetPauseEnabled, AssetPauseNoticeAttached,
-- AssetPauseDisabled and AssetAutoPaused alone, so it is replay-derived: a rebuild or a new
-- Diamond clears it with the chain's other rows and the replay writes it
-- again. The pause in force on an asset is folded from it at read time
-- (assetPauses.ts). Additive: a new table.
CREATE TABLE IF NOT EXISTS asset_pause_events (
  chain_id      INTEGER NOT NULL,
  block_number  INTEGER NOT NULL,
  log_index     INTEGER NOT NULL,
  tx_hash       TEXT    NOT NULL,
  block_time    INTEGER NOT NULL,   -- chain time of the block
  kind          TEXT    NOT NULL CHECK (kind IN ('pause', 'notice', 'lift', 'window')),
  asset         TEXT    NOT NULL,   -- lower-case address
  ground        INTEGER,            -- 1 hostile token code, 2 wrong reading, 3 posing as another; null for a window, and for the lift of a window alone
  notice        TEXT,               -- 0x-hash; null when a pause's notice is to follow
  paused_at     INTEGER,            -- a lift's: when the asset was first paused; null for the lift of a window alone
  signal        INTEGER,            -- a window's: 1 prices disagree, 2 withdrawals too fast
  until_at      INTEGER,            -- a window's: when it ends by itself
  reason        TEXT,               -- a window's: the watcher's figures
  pause_count   INTEGER,            -- the asset's pause count after the event; null for an attached notice
  PRIMARY KEY (chain_id, block_number, log_index)
);

CREATE INDEX IF NOT EXISTS idx_asset_pause_events_asset
  ON asset_pause_events (chain_id, asset, block_number, log_index);
