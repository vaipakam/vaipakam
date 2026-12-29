-- #4960 — forced sales the keeper is holding because a trading venue gave no
-- usable answer, and for how long, keeper-private. Additive, like every keeper
-- migration.
--
-- One row per loan and kind of sale. It is written when such a sale is first
-- held and removed when every venue answers or the loan is no longer due, so
-- a row is one unbroken hold. `held_sec` is time the keeper could read the
-- network: each liquidator run that read it adds the seconds since the last
-- such run (`src/saleHold.ts`), and a longer gap adds nothing. It is in the
-- database, not in memory, so a restart or the standby goes on counting.
CREATE TABLE IF NOT EXISTS keeper_sale_hold (
  chain_id   INTEGER NOT NULL,
  diamond    TEXT    NOT NULL,  -- lowercase
  loan_id    INTEGER NOT NULL,
  kind       TEXT    NOT NULL CHECK (kind IN ('default', 'liquidation')),
  held_sec   INTEGER NOT NULL DEFAULT 0,
  read_at    INTEGER NOT NULL,  -- unix s the network was last read
  PRIMARY KEY (chain_id, diamond, loan_id, kind)
);
