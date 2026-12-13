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
import type { AssetClass } from '../offers/assets';
import type { ReceiptRow } from '../receipt/types';
import { formatBps } from '../ui/format';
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

/** The stamp a loan on `collateral` would take if it opened now. */
export async function readOpeningStamp(client: PublicClient, diamond: Hex, collateral: Hex): Promise<OpeningStamp> {
  const [line, discount] = (await client.readContract({
    address: diamond,
    abi: CONCENTRATION,
    functionName: 'getOpeningStamp',
    args: [collateral],
  })) as readonly [number, number];
  return { lineBps: Number(line), discountBps: Number(discount) };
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
 *  applies. */
export function stampRows(collateralClass: AssetClass, stamp: OpeningStamp | null, copy: Pick<CopyAccess, 'text' | 'format'>): ReceiptRow[] {
  const { text, format } = copy;
  if (!stampApplies(collateralClass) || stamp === null) {
    return [{ label: text('openingStamp.rowLine'), value: { kind: 'text', text: text('openingStamp.notLiquid') }, binding: true }];
  }
  return [
    {
      label: text('openingStamp.rowLine'),
      value: { kind: 'text', text: format('openingStamp.line', { pct: formatBps(BigInt(stamp.lineBps)) }) },
      binding: true,
    },
    {
      label: text('openingStamp.rowDiscount'),
      value: {
        kind: 'text',
        text: stamp.discountBps === 0 ? text('openingStamp.discountNone') : format('openingStamp.discount', { pct: formatBps(BigInt(stamp.discountBps)) }),
      },
      binding: true,
    },
  ];
}
