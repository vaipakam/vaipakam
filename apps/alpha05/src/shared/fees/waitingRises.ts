/**
 * Fee rises the protocol has announced and not applied yet
 * (`FeeLevelsFacet.getFeeLevels`). A rise waits before it counts, and a loan
 * keeps the fees it opened with, so what a maker leaves standing (a request,
 * an offer, an Auto-lend setup) may open at a later figure than today's. The
 * review names that figure and its date before anything is signed.
 */
import type { Abi, PublicClient } from 'viem';
import { FeeLevelsFacetABI } from '@vaipakam/contracts/abis';
import type { CopyAccess } from '../copy/useCopy';
import { formatUtc } from '../ui/format';
import { lifRateText, lifTermsOf, type LifTerms } from '../offers/initiationFee';

type Hex = `0x${string}`;

/** The protocol's fee numbers (`LibFeeLevels.Fee`) this module reads. */
export const FEE = { openingFee: 0, interestShare: 1, notificationFee: 6 } as const;

interface FeeLevelRow {
  fee: number;
  waiting: readonly bigint[];
  effectiveAt: bigint;
}

export interface Rise<T> {
  to: T;
  /** Chain time it applies from, unix seconds. */
  from: bigint;
}

export interface WaitingRises {
  openingFee: Rise<LifTerms> | null;
  /** The protocol's share of interest, in basis points. */
  interestShare: Rise<bigint> | null;
  /** The paid notification fee, in VPFI base units. */
  notificationFee: Rise<bigint> | null;
}

export const NO_RISES: WaitingRises = { openingFee: null, interestShare: null, notificationFee: null };

export function risesFrom(rows: readonly FeeLevelRow[]): WaitingRises {
  const rise = <T>(fee: number, value: (parts: readonly bigint[]) => T): Rise<T> | null => {
    const row = rows.find((r) => r.fee === fee);
    return row === undefined || row.effectiveAt === 0n || row.waiting.length === 0 ? null : { to: value(row.waiting), from: row.effectiveAt };
  };
  return {
    openingFee: rise(FEE.openingFee, lifTermsOf),
    interestShare: rise(FEE.interestShare, (p) => p[0]!),
    notificationFee: rise(FEE.notificationFee, (p) => p[0]!),
  };
}

export async function readWaitingRises(client: PublicClient, diamond: Hex, blockNumber?: bigint): Promise<WaitingRises> {
  const rows = (await client.readContract({
    address: diamond,
    abi: FeeLevelsFacetABI as Abi,
    functionName: 'getFeeLevels',
    ...(blockNumber === undefined ? {} : { blockNumber }),
  })) as readonly FeeLevelRow[];
  return risesFrom(rows);
}

/** One key for every announced figure: a review whose key moved is shown
 *  again. */
export function risesKey(w: WaitingRises | null): string {
  if (w === null) return 'x';
  const o = w.openingFee;
  const one = (r: Rise<bigint> | null) => (r === null ? '' : `${r.to}@${r.from}`);
  return [o === null ? '' : `${o.to.firstPeriodBps},${o.to.firstPeriodDays},${o.to.yearlyBps},${o.to.yearlyLimitBps}@${o.from}`, one(w.interestShare), one(w.notificationFee)].join('|');
}

/** Whether something left standing until `endsAt` (0: no end) can still open
 *  a loan once the rise applies. */
const reaches = (endsAt: bigint, from: bigint): boolean => endsAt === 0n || endsAt > from;

/** The line for a borrower's standing request: the opening fee is theirs. */
export function openingRiseLines(w: WaitingRises | null, termDays: number, endsAt: bigint, copy: Pick<CopyAccess, 'text' | 'format'>): string[] {
  if (w === null) return [copy.text('feeRise.unread')];
  const r = w.openingFee;
  if (r === null || !reaches(endsAt, r.from)) return [];
  return [copy.format('feeRise.opening', { date: formatUtc(r.from), rate: lifRateText(r.to, termDays) })];
}

/** The line for a lender's standing offer or setup: the protocol's share
 *  comes out of the lender's interest. */
export function shareRiseLines(w: WaitingRises | null, endsAt: bigint, copy: Pick<CopyAccess, 'text' | 'format'>): string[] {
  if (w === null) return [copy.text('feeRise.unread')];
  const r = w.interestShare;
  if (r === null || !reaches(endsAt, r.from)) return [];
  return [copy.format('feeRise.share', { date: formatUtc(r.from), pct: String(Number(r.to) / 100) })];
}
