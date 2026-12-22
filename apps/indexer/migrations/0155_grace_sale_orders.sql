-- #3334 — grace-period sale orders, and whether each was handed to the relay.
--
-- grace_sale_orders: one row per order the Diamond announced
-- (GraceSaleOrderPosted), written only by the indexer. An order is the
-- holder's own (by_anyone 0) or the one anyone may post inside the grace
-- period (by_anyone 1). The row keeps the posting's figures as the event
-- states them:
--   lot          the collateral on offer, in the collateral token's units
--   start_price  what the whole lot asks at start_time, in the lending
--                asset's units; for an order by anyone 0 means "at the live
--                floor" (no price was vouched)
--   min_price    the holder's least price at end_time; 0 for an order by
--                anyone (its price is the live floor, read on chain)
--   start_time / end_time   the order's window (unix seconds)
--   named_taker  the only buyer the order accepts; NULL = anyone
--   route        the default route read at posting (LibDefaultRoute.Route);
--                255 = not read (the holder's own order)
--   sizing       how the lot was sized (0 holder chosen, 1 sized to need,
--                2 whole lot falling, 3 whole lot at the floor)
-- It ends when an event says so, and the row records which one:
--   holder_cancelled   GraceSaleOrderEnded, the holder took it down
--   paid_or_cured      GraceSaleOrderEnded, a repayment or a cure did
--   filled             SwapToRepayIntentFilled for this order hash
--   cancelled          SwapToRepayIntentCancelled for this order hash
--   force_cancelled    SwapToRepayIntentForceCancelled for this order hash
--   loan_closed        the loan closed by another route with the row open
-- An order whose end_time passed with no such event is not live either; the
-- readers compare end_time with the time they read at.
--
-- grace_sale_relay: one row per order the agent has tried to hand to the
-- order relay (1inch's limit-order book), written only by the agent (its
-- relay route and its retry pass). status:
--   sent          handed over, no definite answer yet (retried)
--   acknowledged  the relay accepted the order
--   failed        the last attempt did not land; last_error says why
--                 (retried until the order ends)
--   ended         the order is no longer live, so nothing more is sent
-- No row means nothing is recorded: the app reads that as unknown, never as
-- shown to buyers.
--
-- Both tables carry chain_id, so a new Diamond's deployment epoch clears
-- them with the chain's other rows. Additive: two new tables.
CREATE TABLE IF NOT EXISTS grace_sale_orders (
  chain_id             INTEGER NOT NULL,
  order_hash           TEXT    NOT NULL,
  loan_id              INTEGER NOT NULL,
  poster               TEXT    NOT NULL,
  lot                  TEXT    NOT NULL,
  start_price          TEXT    NOT NULL,
  min_price            TEXT    NOT NULL,
  start_time           INTEGER NOT NULL,
  end_time             INTEGER NOT NULL,
  named_taker          TEXT,
  by_anyone            INTEGER NOT NULL,
  route                INTEGER NOT NULL,
  sizing               INTEGER NOT NULL,
  posted_tx_hash       TEXT    NOT NULL,
  posted_block         INTEGER NOT NULL,
  posted_log_index     INTEGER NOT NULL,
  ended_at             INTEGER,
  end_reason           TEXT,
  ended_by             TEXT,
  ended_tx_hash        TEXT,
  last_event_block     INTEGER,
  last_event_tx_index  INTEGER,
  last_event_log_index INTEGER,
  PRIMARY KEY (chain_id, order_hash)
);

CREATE INDEX IF NOT EXISTS idx_grace_sale_orders_loan
  ON grace_sale_orders (chain_id, loan_id, ended_at);

CREATE TABLE IF NOT EXISTS grace_sale_relay (
  chain_id          INTEGER NOT NULL,
  order_hash        TEXT    NOT NULL,
  loan_id           INTEGER NOT NULL,
  status            TEXT    NOT NULL,
  attempts          INTEGER NOT NULL DEFAULT 0,
  first_attempt_at  INTEGER,
  last_attempt_at   INTEGER,
  acknowledged_at   INTEGER,
  ended_at          INTEGER,
  last_error        TEXT,
  updated_at        INTEGER NOT NULL,
  PRIMARY KEY (chain_id, order_hash)
);
