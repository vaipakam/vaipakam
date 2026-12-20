/**
 * #4810 — the one rule for whether a stored signed order is in the public
 * book. An order may say who can take it: one named wallet, a list of
 * wallets, then anyone from a stated time. Until anyone may take it, it is
 * left out of every public read (the shared book, the matcher's feed, the
 * depth and market figures); the maker's own signer-scoped read still lists
 * it so they can see and cancel it.
 *
 * `public_from` is written once, from the signed order, by
 * `signedOfferColumns` (`@vaipakam/lib/signedOfferWire`): 0 = public from the
 * start, a time = public from then, NULL = never public.
 */

/** The SQL predicate: the row is in the public book at `nowSql`. `alias` is
 *  the table alias ('' for none) and `nowSql` a bind placeholder such as `?`
 *  or `?4`; both are literals from the calling module, never input. */
export function signedOfferPublicSql(alias: string, nowSql: string): string {
  const column = alias === '' ? 'public_from' : `${alias}.public_from`;
  return `(${column} IS NOT NULL AND ${column} <= ${nowSql})`;
}
