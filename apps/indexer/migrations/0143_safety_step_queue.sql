-- #4201 — signed safety steps: the relayer's queue and its public status.
--
-- safety_step_queue: one row per signed safety step the agent admitted
-- (POST /safety-step). The agent writes a row only after it has checked the
-- shape, the digest, the signature (a contract wallet's through a read call),
-- the deadline and that the nonce was unused. The relayer, a separate unit on
-- the keeper machine with its own key, reads the queued rows, treats each one
-- as untrusted, checks it all again, applies its own limits, simulates the
-- call and sends it. It then writes the row's outcome and, for a refusal, the
-- reason in words, which the app reads back.
--
-- The row stores the signed message as its canonical wire form, the digest,
-- the signature and the time it arrived. It stores no address of origin and
-- nothing about the caller. One row per (network, Diamond, signer, nonce):
-- the entry spends a nonce once, so a second message on the same nonce could
-- never run as well.
--
-- status: queued -> sending -> landed | failed | unknown
--         queued -> refused | expired
--   queued   admitted, not yet taken by the relayer
--   sending  the relayer sent it; tx_hash is the transaction
--   landed   the transaction succeeded
--   refused  a check, a limit or the simulation stopped it; reason says which
--   expired  the deadline passed before it was sent
--   failed   the transaction was sent and reverted; reason says why
--   unknown  the relayer stopped between taking the row and recording its
--            transaction, and the nonce is spent: the step ran or was
--            cancelled, but whether by this relayer's send is not recorded
--
-- safety_relayer_status: the relayer's display copy, one row per network,
-- for the agent's GET /safety-step/status. The relayer's limits and its spend
-- ledger themselves live in the keeper's private database, where no other
-- Worker can raise a limit or erase a spend; this table is only what it
-- chooses to show (its address, balance, today's spend and its limits).
--
-- Both tables carry chain_id, so a new Diamond's deployment epoch clears them
-- with the chain's other rows: a message signed for a retired Diamond can
-- never run on the new one. Additive: two new tables.
CREATE TABLE IF NOT EXISTS safety_step_queue (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id      INTEGER NOT NULL,
  diamond       TEXT    NOT NULL,
  kind          TEXT    NOT NULL,
  signer        TEXT    NOT NULL,
  loan_id       TEXT    NOT NULL,
  nonce         TEXT    NOT NULL,
  deadline      INTEGER NOT NULL,
  digest        TEXT    NOT NULL,
  wire          TEXT    NOT NULL,
  received_at   INTEGER NOT NULL,
  status        TEXT    NOT NULL DEFAULT 'queued',
  reason        TEXT,
  tx_hash       TEXT,
  updated_at    INTEGER NOT NULL,
  UNIQUE (chain_id, diamond, signer, nonce)
);

CREATE INDEX IF NOT EXISTS safety_step_queue_status
  ON safety_step_queue (status, chain_id, id);

CREATE INDEX IF NOT EXISTS safety_step_queue_digest
  ON safety_step_queue (digest);

CREATE TABLE IF NOT EXISTS safety_relayer_status (
  chain_id         INTEGER PRIMARY KEY,
  relayer          TEXT    NOT NULL,
  armed            INTEGER NOT NULL DEFAULT 0,
  balance_wei      TEXT,
  spent_today_wei  TEXT    NOT NULL DEFAULT '0',
  spend_day        TEXT    NOT NULL,
  limits_json      TEXT    NOT NULL,
  -- Why the relayer sends nothing on this network now, in words, or NULL.
  note             TEXT,
  updated_at       INTEGER NOT NULL
);
