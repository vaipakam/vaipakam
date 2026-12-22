/**
 * #4810 — the one rule for whether a stored signed order is in the book. An
 * order may say who can take it: one named wallet, a list of wallets, then
 * anyone from a stated time. Until anyone may take it, it is left out of
 * EVERY read: the shared book, a read for one signer's orders (anyone can ask
 * for any signer, so that read is public too), the matchers' feed and the
 * depth and market figures. The maker's own app lists its held offers from
 * the device.
 *
 * The hold ends on CHAIN time, never the server's clock: when the latest
 * block the indexer has read (the caught-up stamp, `ingested-before-time`)
 * is at or after the order's open time, the same "at and after" the
 * contract's fill rule reads, so no matcher meets "not yet open" at the
 * edge. A chain the indexer has not caught up on releases nothing.
 *
 * `public_from` is written once, from the signed order, by
 * `signedOfferColumns` (`@vaipakam/lib/signedOfferWire`): 0 = in the book from
 * the start, a time = from then, NULL = never (a row stored before intake
 * refused such orders).
 *
 * The same rule keeps out an order stored in an earlier release's shape, which
 * nobody can take ({@link signedOfferCurrentSql}).
 */
import { INGESTED_BEFORE_TIME_KIND } from './rewardLoopLedger';

/** The SQL predicate: the row is in the book now, by its own chain's
 *  indexed time. `alias` is the `signed_offers` table alias ('' for none), a
 *  literal from the calling module, never input. Binds nothing. */
export function signedOfferPublicSql(alias: string): string {
  const table = alias === '' ? 'signed_offers' : alias;
  return `(${signedOfferCurrentSql(table)} AND (${table}.public_from = 0 OR ${table}.public_from <= (${chainTimeSql(`${table}.chain_id`)})))`;
}

/** The row is an order in the shape this release signs. `min_term_days` is
 *  written only by the current route (migration 0165), so NULL marks an order
 *  stored by an earlier release: its signature is over the older order, the
 *  contract can never accept it, and `parseStoredOrderJson` refuses it. The
 *  release being replaced can still write one between the migrations and the
 *  publish, after 0164 has cleared the rest. Part of the publication rule, so
 *  every read that applies that rule leaves such a row out. `table` is a
 *  literal from the calling module. */
export function signedOfferCurrentSql(table: string): string {
  return `${table}.min_term_days IS NOT NULL`;
}

/** The latest indexed block time of a chain (NULL before the indexer has
 *  caught up on it): the one clock the hold is read against. `chainSql` is a
 *  column or bind placeholder, a literal from the calling module. */
export function chainTimeSql(chainSql: string): string {
  return `SELECT pub_c.last_block FROM indexer_cursor pub_c
            WHERE pub_c.chain_id = ${chainSql} AND pub_c.kind = '${INGESTED_BEFORE_TIME_KIND}'`;
}
