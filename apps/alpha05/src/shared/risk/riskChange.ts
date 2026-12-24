/**
 * #4531 — a loan's loan-to-value and health factor before and after a step,
 * on one scale with the loan's opening limit and its liquidation line.
 *
 * Every figure comes from the protocol's own reads at today's prices. A
 * collateral step changes neither the debt nor a price, so the figure after
 * it is the protocol's health factor now, scaled by the collateral. A part
 * repayment settles the interest and leaves the principal less the part, so
 * the protocol is asked for the loan-to-value of exactly that debt. An
 * opening has no "now". Whatever cannot be read is null and said to be
 * unknown; the finish card still shows the protocol's own figures after.
 */
import type { Abi, PublicClient } from 'viem';
import { CollateralConcentrationFacetABI, OracleFacetABI } from '@vaipakam/contracts/abis';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import type { ReceiptRisk, ReceiptRow } from '../receipt/types';
import { answerOrNull } from '../reads/answer';
import { formatBps, formatScaled } from '../ui/format';

type Hex = `0x${string}`;

const ORACLE = OracleFacetABI as Abi;
const CONCENTRATION = CollateralConcentrationFacetABI as Abi;
const HF_ONE = 10n ** 18n;
/** The pair is asked at a million times the debt, so a health factor worked
 *  out from the answer keeps its digits (the answer is whole basis points). */
const SCALE = 1_000_000n;

export interface RiskPoint {
  ltvBps: bigint;
  /** 1e18-scaled, as the protocol states it. */
  healthFactor: bigint;
}

export interface RiskChange {
  /** null for an opening. */
  now: RiskPoint | null;
  after: RiskPoint;
  /** The highest loan-to-value the loan may open at (or was opened under);
   *  null when unread. */
  openLimitBps: bigint | null;
  lineBps: bigint;
}

/** The health factor at a loan-to-value held in {@link SCALE}ths. */
function healthAt(lineBps: bigint, scaledLtv: bigint): bigint {
  return (lineBps * HF_ONE * SCALE) / scaledLtv;
}

const lower = (a: bigint, b: bigint) => (a < b ? a : b);

/** The limits a running loan carries, as `getLoanDetails` returns them. */
export interface LoanLimits {
  liquidationLtvBpsAtInit: number;
  initLtvCapBpsAtInit?: number;
  minHealthFactorAtInit?: bigint;
}

/** The health-factor floor of a loan whose record holds none
 *  (`effectiveLoanMinHealthFactor`). */
const DEFAULT_FLOOR = (HF_ONE * 3n) / 2n;

/** The highest loan-to-value a running loan was held to at its opening, and
 *  is held to when it gives collateral back: the lower of its recorded cap
 *  and what its recorded health-factor floor allows. */
function limitOf(loan: LoanLimits): bigint | null {
  if (!loan.initLtvCapBpsAtInit || loan.minHealthFactorAtInit === undefined) return null;
  const byHealth = (BigInt(loan.liquidationLtvBpsAtInit) * HF_ONE) / (loan.minHealthFactorAtInit || DEFAULT_FLOOR);
  return lower(BigInt(loan.initLtvCapBpsAtInit), byHealth);
}

/** A collateral step: `after` units in place of `before`, debt unchanged. */
export function collateralChange(
  loan: LoanLimits & { collateralAmount: bigint },
  healthFactor: bigint | null,
  ltvBps: bigint | null,
  after: bigint,
): RiskChange | null {
  const lineBps = BigInt(loan.liquidationLtvBpsAtInit ?? 0);
  if (healthFactor === null || ltvBps === null || lineBps === 0n || healthFactor === 0n || loan.collateralAmount === 0n || after <= 0n) return null;
  const hf = (healthFactor * after) / loan.collateralAmount;
  if (hf === 0n) return null;
  return { now: { ltvBps, healthFactor }, after: { ltvBps: (lineBps * HF_ONE) / hf, healthFactor: hf }, openLimitBps: limitOf(loan), lineBps };
}

/** What a part repayment leaves: the protocol's figure for the remaining
 *  principal against the same collateral. Null for a loan the protocol
 *  gives no figure, and when any figure is unread. */
export async function readRepaidChange(
  c: PublicClient,
  diamond: Hex,
  loan: LoanLimits & { principalAsset: Hex; collateralAsset: Hex; collateralAmount: bigint },
  now: { healthFactor: bigint | null; ltvBps: bigint | null },
  principalAfter: bigint,
): Promise<RiskChange | null> {
  const lineBps = BigInt(loan.liquidationLtvBpsAtInit);
  if (now.healthFactor === null || now.ltvBps === null || lineBps === 0n || principalAfter <= 0n) return null;
  const scaled = await answerOrNull(
    c.readContract({
      address: diamond,
      abi: ORACLE,
      functionName: 'calculateLTV',
      args: [loan.principalAsset, principalAfter * SCALE, loan.collateralAsset, loan.collateralAmount],
    }) as Promise<bigint>,
  );
  if (scaled === null || scaled === 0n) return null;
  return {
    now: { ltvBps: now.ltvBps, healthFactor: now.healthFactor },
    after: { ltvBps: scaled / SCALE, healthFactor: healthAt(lineBps, scaled) },
    openLimitBps: limitOf(loan),
    lineBps,
  };
}

/** Where a loan with a price-based risk stands when it opens. A loan without
 *  one (an unpriced side) has no opening at all: callers pass null. */
export interface OpeningRisk {
  /** The figures and the bar; null when one they need is unread. */
  change: RiskChange | null;
  /** The loan-to-value it opens at; null when unread. */
  ltvBps: bigint | null;
  openLimitBps: bigint | null;
}

/** An opening at a loan-to-value the review already reads. */
export function openingRisk(ltvBps: bigint | null, lineBps: bigint, openLimitBps: bigint | null): OpeningRisk {
  const change = ltvBps === null || ltvBps === 0n || lineBps === 0n ? null : { now: null, after: { ltvBps, healthFactor: healthAt(lineBps, ltvBps * SCALE) }, openLimitBps, lineBps };
  return { change, ltvBps, openLimitBps };
}

/** The highest loan-to-value a new loan on `collateral` may open at now;
 *  null when unread. Opening is held to a cap and to a health-factor floor:
 *  `regimeCapBps` holds both, `capBps` adds the cut for a concentrated
 *  collateral, so the lower of the two is the limit. Without a price the cut
 *  is not known, so neither is the limit. */
export async function readOpenLimit(c: PublicClient, diamond: Hex, collateral: Hex, blockNumber?: bigint): Promise<bigint | null> {
  try {
    const r = (await c.readContract({ address: diamond, abi: CONCENTRATION, functionName: 'getConcentration', args: [collateral], blockNumber })) as { priced: boolean; regimeCapBps: bigint; capBps: bigint };
    return r.priced ? lower(r.regimeCapBps, r.capBps) : null;
  } catch {
    return null;
  }
}

const pct = (bps: bigint, copy: Pick<CopyAccess, 'format'>) => copy.format('position.ltv', { rate: formatBps(bps) });

/** A figure's row, or an unknown with its reason. */
const figureRow =
  (copy: Pick<CopyAccess, 'text'>) =>
  (label: CopyKey, value: string | null): ReceiptRow => ({
    label: copy.text(label),
    value: value === null ? { kind: 'unknown', why: copy.text('receipt.unknown') } : { kind: 'text', text: value },
    binding: false,
  });

const limitRow = (openLimitBps: bigint | null, copy: Pick<CopyAccess, 'text' | 'format'>) => figureRow(copy)('riskBar.limit', openLimitBps === null ? null : pct(openLimitBps, copy));

/** The rows a step on a running loan states: health factor and
 *  loan-to-value, now and after, then the two limits. An unread figure is
 *  an unknown with its reason, never left out. */
export function changeRows(
  change: RiskChange | null,
  now: { healthFactor: bigint | null; ltvBps: bigint | null },
  loan: LoanLimits,
  copy: Pick<CopyAccess, 'text' | 'format'>,
): ReceiptRow[] {
  const row = figureRow(copy);
  const lineBps = BigInt(loan.liquidationLtvBpsAtInit ?? 0);
  return [
    row('addColl.rowHfNow', now.healthFactor === null ? null : formatScaled(now.healthFactor)),
    row('riskBar.rowHfAfter', change && formatScaled(change.after.healthFactor)),
    row('addColl.rowLtvNow', now.ltvBps === null ? null : pct(now.ltvBps, copy)),
    row('riskBar.rowLtvAfter', change && pct(change.after.ltvBps, copy)),
    // A loan with no line has no price-based limits to state.
    ...(lineBps === 0n ? [] : [limitRow(limitOf(loan), copy), row('riskBar.line', pct(lineBps, copy))]),
  ];
}

/** The rows an opening states. The liquidation line has its own row on
 *  every opening review (`stampRows`). A request states its loan-to-value in
 *  rows of its own (`'stated'`); one that can open at several sizes says
 *  which size this is (`'highest'`). An unread figure is an unknown, never
 *  left out; only a loan with no price-based risk states none. */
export function openingRows(opening: OpeningRisk | null, copy: Pick<CopyAccess, 'text' | 'format'>, ltv: 'row' | 'stated' | 'highest' = 'row'): ReceiptRow[] {
  if (opening === null) return [];
  const row = figureRow(copy);
  const { change, ltvBps, openLimitBps } = opening;
  return [
    { ...row('riskBar.rowHfOpen', change && formatScaled(change.after.healthFactor)), ...(ltv === 'highest' ? { note: copy.text('riskBar.highest') } : {}) },
    ...(ltv === 'row' ? [row('riskBar.rowLtvOpen', ltvBps === null ? null : pct(ltvBps, copy))] : []),
    limitRow(openLimitBps, copy),
  ];
}

/** The bar's figures for the receipt. */
export function riskBar(change: RiskChange | null): ReceiptRisk | undefined {
  if (change === null) return undefined;
  return { nowBps: change.now?.ltvBps ?? null, afterBps: change.after.ltvBps, limitBps: change.openLimitBps, lineBps: change.lineBps };
}
