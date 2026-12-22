-- #4850 — what the keeper decided and sent in chain-only mode, uploaded from
-- the machine's local journal once the databases answer again.
--
-- Keeper-private (#2450): it names runners, passes and the keeper's own
-- transactions, which no other Worker, the app or a public route reads.
--
-- One row per journal entry, keyed by the entry's own id (a send by its
-- network and transaction hash, a pass run by its pass and start time, a mode
-- change by its kind and time), so an upload repeated after a failure inserts
-- nothing twice and never overwrites (Security condition 7). `body` is the
-- entry as the machine wrote it, JSON, with no key material.
CREATE TABLE IF NOT EXISTS keeper_chain_only_journal (
  entry_id     TEXT    PRIMARY KEY,
  kind         TEXT    NOT NULL CHECK (kind IN ('mode', 'run', 'send')),
  mode_case    TEXT    NOT NULL CHECK (mode_case IN ('A', 'B')),
  runner_id    TEXT    NOT NULL,
  build        TEXT    NOT NULL,
  at_ms        INTEGER NOT NULL,   -- unix ms the machine wrote the entry
  body         TEXT    NOT NULL,
  uploaded_at  INTEGER NOT NULL    -- unix ms of the upload
);
CREATE INDEX IF NOT EXISTS keeper_chain_only_journal_at ON keeper_chain_only_journal (at_ms);
