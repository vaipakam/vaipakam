/**
 * #4475 — the opening stamp and the borrower's bound on it.
 *
 * A loan on liquid collateral fixes two figures at opening for its whole
 * life: the liquidation line (the loan-to-value past which anyone may
 * liquidate) and the discount a liquidator may buy the collateral at. Both
 * come from market depth, which can move inside the opening transaction, so
 * the borrower signs a bound on them, like a slippage bound: the lowest line
 * and the largest discount they accept. The protocol refuses an opening
 * whose stamp falls outside it (`OpeningStampBelowBound`).
 *
 * This module reads the stamp the protocol would take now
 * (`CollateralConcentrationFacet.getOpeningStamp`, the stamp's own rule),
 * states it in plain words for the review, and turns the stamp the
 * borrower saw into the bound they sign. The bound is exactly the stamp
 * read at review: a stamp that moves against the borrower before the step
 * lands makes it fail, never open on worse figures.
 */
import type { Abi, PublicClient } from 'viem';
import { CollateralConcentrationFacetABI } from '@vaipakam/contracts/abis';
import type { CopyAccess } from '../copy/useCopy';
import { readOpeningClass, type AssetClass } from '../offers/assets';
import type { ReceiptRow } from '../receipt/types';
import { formatBps } from '../ui/format';
import { settlementOf } from './keyRisks';
import { NO_STAMP_BOUND, type StampBound } from './stampBound';

export { NO_STAMP_BOUND, type StampBound };

type Hex = `0x${string}`;

const CONCENTRATION = CollateralConcentrationFacetABI as Abi;

/** What a loan on this collateral would stamp at opening now. */
export interface OpeningStamp {
  /** The liquidation line, in basis points of loan-to-value. */
  lineBps: number;
  /** The liquidation discount, in basis points; 0 when the discounted
   *  sale would be closed for this collateral. */
  discountBps: number;
}


/** Whether a stamp applies to collateral of this class: only collateral
 *  the protocol may price can carry one. */
export function stampApplies(collateralClass: AssetClass): boolean {
  return collateralClass !== 'illiquid';
}

/** The stamp a loan on this pair would take if it opened now. Both assets
 *  count: the protocol takes the lower of the two. */
export async function readOpeningStamp(client: PublicClient, diamond: Hex, lending: Hex, collateral: Hex): Promise<OpeningStamp> {
  const [line, discount] = (await client.readContract({
    address: diamond,
    abi: CONCENTRATION,
    functionName: 'getOpeningStamp',
    args: [collateral, lending],
  })) as readonly [number, number];
  return { lineBps: Number(line), discountBps: Number(discount) };
}

/**
 * Everything the stamp rows and the signed bound rest on, read by one rule
 * for every route (Codex #4490 r3 to r6 each found a route reading part of
 * it differently): both assets' classes as loan creation reads them
 * ({@link readOpeningClass}, the admission probe the loan records) and the
 * stamp, read only for collateral that records one.
 */
export interface StampBasis {
  lendingClass: AssetClass;
  collateralClass: AssetClass;
  /** null for collateral with no market price, which records no stamp and
   *  signs no bound. */
  stamp: OpeningStamp | null;
}

/** Reads the basis for a loan lending `lending` against `collateral` opened
 *  now. A review that already read the two classes passes them, so its rows
 *  and its stamp rest on one reading. A failed read rejects: the borrow signs
 *  the stamp as its bound, so a review never proceeds on a guess. */
export async function readStampBasis(client: PublicClient, diamond: Hex, lending: Hex, collateral: Hex, classes?: readonly [AssetClass, AssetClass]): Promise<StampBasis> {
  const [lendingClass, collateralClass] = classes ?? (await Promise.all([readOpeningClass(client, diamond, lending), readOpeningClass(client, diamond, collateral)]));
  const stamp = stampApplies(collateralClass) ? await readOpeningStamp(client, diamond, lending, collateral) : null;
  return { lendingClass, collateralClass, stamp };
}

/** Whether two bases differ in anything the rows or the bound state; a
 *  change asks the borrower to confirm again (null is its own value). */
export function sameStampBasis(a: StampBasis | null, b: StampBasis | null): boolean {
  if (a === null || b === null) return a === b;
  return a.lendingClass === b.lendingClass && a.collateralClass === b.collateralClass && sameStamp(a.stamp, b.stamp);
}

/** A key for the basis, for reviews that compare by key. */
export function stampBasisKey(b: StampBasis | null): string {
  if (b === null) return 'basis:none';
  return `basis:${b.lendingClass}:${b.collateralClass}:${b.stamp ? `${b.stamp.lineBps}:${b.stamp.discountBps}` : 'none'}`;
}

/** The bound to sign for the stamp the borrower reviewed; null (no stamp
 *  read) signs no bound. */
export function boundFromStamp(stamp: OpeningStamp | null): StampBound {
  if (stamp === null) return NO_STAMP_BOUND;
  return { minLiquidationLtvBps: stamp.lineBps, maxLiqDiscountBps: stamp.discountBps };
}

/** Whether two reads of the stamp differ (null is its own value). */
export function sameStamp(a: OpeningStamp | null, b: OpeningStamp | null): boolean {
  if (a === null || b === null) return a === b;
  return a.lineBps === b.lineBps && a.discountBps === b.discountBps;
}

/** The review rows: the line and the discount, each binding, in plain
 *  words. Collateral with no market price gets one row saying neither
 *  applies.
 *
 *  The stamp is recorded whenever the collateral is priced, but what it
 *  does depends on the lent asset too: the health-factor liquidation and
 *  the discounted sale both price the debt, so a loan whose lent asset has
 *  no market price records the figures yet can never be liquidated on
 *  them (it settles in kind at default), and one whose lent asset's price
 *  is distrusted now cannot be until the price is trusted again. The rows
 *  say which, and the discount row always says that the discounted sale
 *  is a network setting the app does not read (there is no getter for it),
 *  which can be switched off while the loan is open.
 *
 *  `opening: 'later'` is for what a lender fills after the borrower signs
 *  (a posted request, a signed order). The loan then takes both assets'
 *  classes, and the stamp, at the fill (`LoanFacet` reads them again), so
 *  the classes read now do not settle what the figures will do: those rows
 *  state the bound and say that the rest is decided at the fill. */
export function stampRows(basis: StampBasis, copy: Pick<CopyAccess, 'text' | 'format'>, opening: 'now' | 'later' = 'now'): ReceiptRow[] {
  const { lendingClass, collateralClass, stamp } = basis;
  const { text, format } = copy;
  if (!stampApplies(collateralClass) || stamp === null) {
    const key = opening === 'later' ? 'openingStamp.notLiquidLater' : 'openingStamp.notLiquid';
    return [{ label: text('openingStamp.rowLine'), value: { kind: 'text', text: text(key) }, binding: true }];
  }
  if (opening === 'later') {
    const discountLater =
      stamp.discountBps === 0
        ? text('openingStamp.discountNoneLater')
        : format('openingStamp.discountLater', { pct: formatBps(BigInt(stamp.discountBps)) });
    return [
      { label: text('openingStamp.rowLine'), value: { kind: 'text', text: format('openingStamp.lineLater', { pct: formatBps(BigInt(stamp.lineBps)) }) }, binding: true },
      { label: text('openingStamp.rowDiscount'), value: { kind: 'text', text: discountLater }, binding: true },
    ];
  }
  const settlement = settlementOf(lendingClass, collateralClass);
  const line = formatBps(BigInt(stamp.lineBps));
  const discount = formatBps(BigInt(stamp.discountBps));
  const lineText =
    settlement === 'in-kind'
      ? format('openingStamp.lineInKind', { pct: line })
      : settlement === 'unknown'
        ? format('openingStamp.lineUnknown', { pct: line })
        : format('openingStamp.line', { pct: line });
  const discountText =
    stamp.discountBps === 0
      ? text('openingStamp.discountNone')
      : settlement === 'in-kind'
        ? format('openingStamp.discountInKind', { pct: discount })
        : settlement === 'unknown'
          ? format('openingStamp.discountUnknown', { pct: discount })
          : format('openingStamp.discount', { pct: discount });
  return [
    { label: text('openingStamp.rowLine'), value: { kind: 'text', text: lineText }, binding: true },
    { label: text('openingStamp.rowDiscount'), value: { kind: 'text', text: discountText }, binding: true },
  ];
}
