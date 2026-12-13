-- #4201 — the fee relayer's limits and spend ledger, PRIVATE to the keeper
-- machine. The relayer is a separate unit beside the keeper with its own key
-- (`keeper-host.mjs --safety-relayer`); it pays the network fee for signed
-- safety steps (repay, add collateral, claim into the holder's vault).
--
-- These tables live here, not in the shared database, so no other Worker can
-- raise a limit or erase a spend: the indexer and the agent have no binding to
-- this database. The relayer copies what it chooses to show (its address,
-- balance, today's spend and its limits) to the shared
-- `safety_relayer_status` for the agent's status route.
--
-- safety_relayer_limits: one row per network and Diamond, set by the
-- operator, never by the relayer. With no row the relayer sends nothing on
-- that network and says so. Keyed by Diamond so limits approved for one
-- deployment never carry over to a fresh one: after a new Diamond the
-- operator sets them again (and the keeper's Diamond-change reset, which
-- clears private tables keyed by network alone, has nothing here to clear). Amounts are in the network's native unit, in wei, as decimal strings.
--   max_fee_per_send_wei   the most one send may cost (gas limit x max fee)
--   max_spend_per_day_wei  the most the sends of one UTC day may cost
--   max_sends_per_signer   the most sends for one signer in one UTC day
--   min_balance_wei        the balance the relayer keeps; a send that would
--                          take it below this is refused
--
-- safety_relayer_send: one row per send, written BEFORE the transaction is
-- signed with the worst-case fee reserved. The transaction is signed locally
-- and its hash and nonce recorded here (outcome 'sent') before it is
-- broadcast, so settlement reads them from this private row, never from the
-- shared queue. The lifecycle (one model, `src/safetyRelayer.ts`):
--   reserved  liable at reserved_fee_wei; nothing broadcast
--   sent      liable at reserved_fee_wei; tx_hash, tx_nonce recorded; stays
--             liable until a receipt or the account's nonce settles it,
--             past the step's deadline too
--   landed | reverted   paid fee_wei, from the receipt
--   not-sent  released (0): signing failed, or a reservation older than ten
--             minutes with no hash (moved only from 'reserved', so the run
--             that made it can no longer record a hash and send)
--   dropped   released (0): the account's finalized nonce passed tx_nonce
--             and the hash has no receipt, so it can never be mined
-- Today's spend is the sum of each row's fee under that model; the balance
-- floor is checked against the balance less every liable row. Both, and
-- settlement, run per network whatever the row's Diamond: the fee is the
-- one relayer account's, so a retired Diamond's sends still settle.
CREATE TABLE IF NOT EXISTS safety_relayer_limits (
  chain_id               INTEGER NOT NULL,
  diamond                TEXT    NOT NULL,   -- lower-cased
  max_fee_per_send_wei   TEXT    NOT NULL,
  max_spend_per_day_wei  TEXT    NOT NULL,
  max_sends_per_signer   INTEGER NOT NULL,
  min_balance_wei        TEXT    NOT NULL,
  set_at                 INTEGER NOT NULL,
  note                   TEXT,
  PRIMARY KEY (chain_id, diamond)
);

CREATE TABLE IF NOT EXISTS safety_relayer_send (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id          INTEGER NOT NULL,
  diamond           TEXT    NOT NULL,
  day               TEXT    NOT NULL,   -- UTC date, YYYY-MM-DD
  queue_id          INTEGER NOT NULL,   -- the shared queue row
  digest            TEXT    NOT NULL,
  signer            TEXT    NOT NULL,   -- lower-cased
  kind              TEXT    NOT NULL,
  reserved_fee_wei  TEXT    NOT NULL,
  fee_wei           TEXT,
  tx_hash           TEXT,
  tx_nonce          INTEGER,            -- the relayer account's nonce for tx_hash
  outcome           TEXT    NOT NULL DEFAULT 'reserved',
  created_at        INTEGER NOT NULL,
  settled_at        INTEGER,
  UNIQUE (chain_id, diamond, digest)
);

CREATE INDEX IF NOT EXISTS safety_relayer_send_day
  ON safety_relayer_send (chain_id, day);
