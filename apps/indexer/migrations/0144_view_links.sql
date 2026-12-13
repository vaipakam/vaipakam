-- #4207 — read-only access links. An owner gives someone a link that shows
-- the owner's address on one network, read-only; the agent keeps one row
-- per link and answers who and where when the link is opened.
--
-- The link's secret never reaches the service at creation: the owner's
-- browser draws it and sends only its keccak-256 hash, which is the key
-- here (`link_id`). Opening a link presents the secret; the agent hashes it
-- and looks the row up. A withdrawn link's row is deleted, so it stops
-- opening at once; an expired row stops opening at `expires_at` and is
-- deleted thirty days later, when the owner creates another link. The
-- wallet's erasure request deletes its rows too.
--
-- `chain_id` is the link's scope: the one network it shows. A link never
-- widens; covering another network takes a new link. `label` is the
-- owner's own note (who the link is for), shown only in the owner's list.
--
-- Written by the agent only. Not chain-scoped replay data: a new
-- deployment epoch keeps these rows (listed in diamondEpochKeep.json).
-- Additive: one new table and its index.
CREATE TABLE IF NOT EXISTS view_links (
  link_id         TEXT    PRIMARY KEY,
  wallet          TEXT    NOT NULL,
  chain_id        INTEGER NOT NULL,
  label           TEXT    NOT NULL DEFAULT '',
  created_at      INTEGER NOT NULL,
  expires_at      INTEGER NOT NULL,
  last_opened_at  INTEGER
);

CREATE INDEX IF NOT EXISTS idx_view_links_wallet ON view_links (wallet, chain_id);
