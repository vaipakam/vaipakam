/**
 * #4537 part F — a basket offer's collateral legs as the indexer serves
 * them (`apps/indexer/src/collateralLegs.ts`, migration 0152).
 *
 * A basket offer's single-collateral columns are empty (the zero address
 * and zero), and its legs are the whole collateral. The indexer states:
 * - `null`: single collateral, stated by the offer's own columns;
 * - `{ state: 'not-read' }`: the legs are UNKNOWN until it reads them,
 *   never "no collateral";
 * - `{ state: 'read', found }`: what its last read found.
 *
 * The routes the app takes from this are display and routing only. The
 * basket accept screen and its signer read the legs from the chain
 * (`getOfferCollateral`), never from here.
 */
import type { IndexedOffer } from './indexer';

/** A leg as the indexer serves it. `amount` is a decimal string. */
export interface IndexedBasketLeg {
  asset: string;
  amount: string;
  openingCapBps: number;
  lenderCapBps: number;
  /** The borrower's line bound in basis points (0 = no bound); `null` when
   *  not recorded yet, which is unknown, never 0. */
  minLineBps: number | null;
  tierAtOpen: number | null;
  lineBpsAtOpen: number | null;
  readBlock: number;
}

export type CollateralLegsJson =
  | null
  | { state: 'not-read' }
  | {
      state: 'read';
      found: 'basket' | 'single' | 'refused';
      readBlock: number;
      legs: IndexedBasketLeg[];
    };

/** What the app knows about an offer's collateral shape. */
export type OfferBasketShape =
  /** Single collateral, or a row that carries no leg answer at all (an
   *  older indexer build or a chain-read row). */
  | { kind: 'single' }
  /** A basket, or a row whose legs are not read yet: either way its
   *  collateral is not the single columns. */
  | { kind: 'basket'; legs: IndexedBasketLeg[] | null };

/** The offer's collateral shape from its indexed legs answer. A read that
 *  found single collateral, or that the chain refused (a deleted offer),
 *  is not a basket. */
export function offerBasketShape(
  offer: Pick<IndexedOffer, 'collateralLegs'>,
): OfferBasketShape {
  const legs = offer.collateralLegs;
  if (legs === null || legs === undefined) return { kind: 'single' };
  if (legs.state === 'not-read') return { kind: 'basket', legs: null };
  if (legs.found === 'basket') return { kind: 'basket', legs: legs.legs };
  return { kind: 'single' };
}

/** A leg asset's details as the row has them: `undefined` while loading
 *  or after a failed read, which the text states as unknown ("…"). */
export type LegMeta = { symbol: string; decimals: number } | undefined;

/**
 * The Offer Book's collateral words for a basket row.
 *
 * - Legs not read yet: says so, never "no collateral".
 * - A lender's offer names the assets it accepts; the borrower picks two or
 *   three of them (with only two named, both are taken).
 * - A borrower's offer pledges fixed amounts of each asset.
 *
 * An asset whose details are not in yet is shown as "…", never as a bare
 * address or a guessed figure.
 */
export function basketCollateralText(args: {
  legs: IndexedBasketLeg[] | null;
  isLending: boolean;
  metaOf: (asset: string) => LegMeta;
  formatAmount: (amount: bigint, decimals: number) => string;
  labels: {
    notRead: string;
    accepts: (assets: string) => string;
    pledges: (legs: string) => string;
  };
}): string {
  const { legs, isLending, metaOf, formatAmount, labels } = args;
  if (legs === null || legs.length === 0) return labels.notRead;
  if (isLending) {
    const names = legs.map((l) => metaOf(l.asset)?.symbol ?? '…').join(', ');
    return legs.length > 2 ? labels.accepts(names) : labels.pledges(names);
  }
  const parts = legs.map((l) => {
    const meta = metaOf(l.asset);
    if (meta === undefined) return '…';
    let amount: bigint;
    try {
      amount = BigInt(l.amount);
    } catch {
      return `… ${meta.symbol}`;
    }
    return `${formatAmount(amount, meta.decimals)} ${meta.symbol}`;
  });
  return labels.pledges(parts.join(', '));
}
