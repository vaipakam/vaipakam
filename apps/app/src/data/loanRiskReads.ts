/**
 * A loan's risk reads as ONE aggregate — the plan that builds it and the
 * mapper that reads it back. Pure: no wagmi, no query, no chain, so both
 * halves are tested without either (the same shape as `forcedCloseReads`).
 *
 * ## Why an aggregate
 *
 * The liquidation price (#2531) is the collateral's current price divided by
 * the health factor, so the two have to come from the SAME block: a price
 * read a block after the health factor describes a line the loan never had.
 * Multicall3's `aggregate3` evaluates every call in one execution, and with
 * `allowFailure` each slot keeps its own status, so a revert in one read
 * stays that read's answer.
 *
 * That last property is also what lets the aggregate tell an on-chain
 * revert from a provider failure without inspecting error classes: a slot
 * that reports `failure` is the chain refusing that call, while a provider
 * failure rejects the whole aggregate and surfaces as a query error. Both
 * halves hold because the aggregate is read through `readAggregate` (one
 * `eth_call`), not viem's `multicall`, which may split the plan across
 * requests and fails every slot of a request that did not complete.
 *
 * ## Why the figures are asked as a close-out would read them
 *
 * The question these figures answer is "could this loan be liquidated now".
 * `previewAsCloseOut` answers with the prices the liquidation itself would
 * use, which can rest on one price source for a time when the ordinary
 * views refuse. Outside such a time each answer is the ordinary view's own.
 * One slot carries every ask, and each ask keeps its own refusal inside it;
 * a FAILED slot is the whole read refused, which says nothing of the loan.
 *
 * ## Why the liquidation price is derived, not asked
 *
 * The health factor is the collateral's numeraire value times
 * the loan's liquidation threshold, over the numeraire value of what is owed.
 * With the amount owed and the borrowed asset's price held where they are,
 * it is therefore proportional to the collateral's price, and reaches 1.00 at
 * the current price divided by the health factor. Deriving it from the
 * contract's own two answers keeps one rule — the contract's — rather than a
 * second copy of the threshold, the interest accrual and the valuation in the
 * app.
 */
import { closeOutAnswers, closeOutAskCall, loanHasNoRatio, type CloseOutAnswer, type CloseOutAsk } from '@vaipakam/lib/closeOutPreview';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { numeraireOf, type Numeraire } from './numeraire';

const WAD = 10n ** 18n;
const MAX_UINT256 = 2n ** 256n - 1n;

export type LoanRiskReadKey = 'closeOut' | 'unitValue' | 'numeraire';

/** One call in the aggregate, in the loose shape viem's `multicall` takes. */
export interface LoanRiskReadEntry {
  key: LoanRiskReadKey;
  contract: {
    address: `0x${string}`;
    abi: readonly unknown[];
    functionName: string;
    args?: readonly unknown[];
  };
}

/** What `readAggregate` hands back, per call. */
export interface MulticallSlot {
  status: 'success' | 'failure';
  result?: unknown;
  error?: unknown;
}

/** The ERC-20 collateral the liquidation price is asked about. */
export interface RiskCollateral {
  asset: `0x${string}`;
  /** The token's own `decimals()`, so one WHOLE unit can be valued. */
  decimals: number;
}

/** Where the health factor reaches 1.00, as far as the app can say.
 *
 *  - `priced`: the collateral price, in the numeraire per whole collateral
 *    token, 1e18-scaled, at which the health factor reaches 1.00 with the
 *    amount owed and the borrowed asset's price as they were at the read.
 *    Rounded UP, so the figure is never below the real line: a borrower
 *    reading it is never told they have more room than they do.
 *  - `none`: the health factor saturated (nothing owed, or a debt too small
 *    against the collateral to register), so no collateral price brings the
 *    loan to the line at today's amount owed.
 *  - `unknown`: the health factor answered but the collateral's price did
 *    not, or answered zero. A price the app cannot substantiate is not
 *    shown, and never as zero. */
export type LiquidationPrice =
  | { kind: 'priced'; perUnitWad: bigint; numeraire: Numeraire | null }
  | { kind: 'none' }
  | { kind: 'unknown' };

export interface LoanRisk {
  /** False when the protocol answers that this loan has no health factor:
   *  a leg opened without a price, so no automatic liquidation applies. */
  priced: boolean;
  /** 1e18-scaled. */
  healthFactor: bigint;
  /** In basis points (`LibRiskMath.ltvBps`); null when the protocol has no
   *  loan-to-value for this loan (a basket's assets each have their own
   *  limit) or it could not be read. */
  ltv: bigint | null;
  /** Until when a close-out of this loan may rest on one price source
   *  (seconds since the epoch). Absent when it rests on every source, or
   *  the caller did not ask. */
  onePriceSourceUntil?: bigint;
  /** Present only when the caller asked about a collateral and the loan is
   *  priced; see `LiquidationPrice`. */
  liquidationPrice?: LiquidationPrice;
}

/** The asks of the plan's `closeOut` slot, in order. */
function closeOutAsks(loanId: bigint, priceBasis: boolean): CloseOutAsk[] {
  return [
    { id: loanId, kind: 'HealthFactor' },
    { id: loanId, kind: 'Ltv' },
    ...(priceBasis ? [{ id: loanId, kind: 'PriceBasis' } as const] : []),
  ];
}

/**
 * The calls, in the order the mapper reads them back. The collateral pair
 * (`unitValue`, `numeraire`) is present only when the caller asked for the
 * liquidation price, and `priceBasis` only when the page states it: list
 * rows read the health factor and LTV alone, and pay for nothing they do
 * not render.
 *
 * `unitValue` asks `getNumeraireValue(asset, oneWholeUnit, false)` — the
 * collateral leg's own valuation rule (rounding down), the one the health
 * factor's collateral side is computed with.
 */
export function loanRiskReadPlan(input: {
  diamond: `0x${string}`;
  loanId: bigint;
  collateral?: RiskCollateral;
  priceBasis?: boolean;
}): LoanRiskReadEntry[] {
  const d = { address: input.diamond, abi: DIAMOND_ABI_VIEM } as const;
  const plan: LoanRiskReadEntry[] = [
    { key: 'closeOut', contract: closeOutAskCall(input.diamond, closeOutAsks(input.loanId, input.priceBasis === true)) },
  ];
  if (input.collateral !== undefined) {
    plan.push(
      {
        key: 'unitValue',
        contract: {
          ...d,
          functionName: 'getNumeraireValue',
          args: [input.collateral.asset, 10n ** BigInt(input.collateral.decimals), false],
        },
      },
      { key: 'numeraire', contract: { ...d, functionName: 'getNumeraireSymbol' } },
    );
  }
  return plan;
}

/**
 * Read the aggregate back. A slot count that does not match the plan is a
 * programming error and is thrown rather than zipped by position.
 *
 * `priced: false` is stated only from the protocol's own answer that this
 * loan has no ratio (`loanHasNoRatio`). A health factor refused for any other
 * reason, or a close-out slot that failed whole, THROWS: the figure is
 * unknown now, and the caller shows a failed read and keeps asking. The
 * collateral pair never affects that verdict; it only decides what the
 * liquidation price says.
 */
export function loanRiskFromSlots(
  plan: readonly LoanRiskReadEntry[],
  slots: readonly MulticallSlot[],
): LoanRisk {
  if (slots.length !== plan.length) {
    throw new Error(`loan-risk aggregate returned ${slots.length} slot(s) for a plan of ${plan.length}`);
  }
  const ok = new Map<LoanRiskReadKey, unknown>();
  plan.forEach((entry, i) => {
    if (slots[i].status === 'success') ok.set(entry.key, slots[i].result);
  });

  if (!ok.has('closeOut')) throw new Error('loan-risk aggregate: the close-out read failed');
  const asked = plan.find((e) => e.key === 'closeOut')!.contract.args![0] as readonly { id: bigint }[];
  const [health, ltv, basis] = closeOutAnswers(
    closeOutAsks(asked[0].id, asked.length > 2),
    ok.get('closeOut'),
  ) as [CloseOutAnswer, CloseOutAnswer, CloseOutAnswer | undefined];
  if (!health.ok) {
    if (loanHasNoRatio(health.reason)) {
      return { priced: false, healthFactor: 0n, ltv: null };
    }
    throw new Error(`loan-risk aggregate: the health factor was refused (${health.reason.slice(0, 10)})`);
  }
  const hf = health.value as bigint;
  const risk: LoanRisk = { priced: true, healthFactor: hf, ltv: ltv.ok ? (ltv.value as bigint) : null };
  if (basis?.ok) {
    const [primaryAlone, closesAt] = basis.value as readonly [boolean, bigint];
    if (primaryAlone) risk.onePriceSourceUntil = closesAt;
  }
  if (plan.some((e) => e.key === 'unitValue')) {
    risk.liquidationPrice = liquidationPriceOf(hf, ok.get('unitValue'), ok.get('numeraire'));
  }
  return risk;
}

/** `unitValue / hf`, in WAD, rounded up — see `LiquidationPrice`. */
export function liquidationPriceOf(
  healthFactor: bigint,
  unitValue: unknown,
  numeraireWord: unknown,
): LiquidationPrice {
  if (healthFactor === MAX_UINT256) return { kind: 'none' };
  if (typeof unitValue !== 'bigint' || unitValue === 0n || healthFactor === 0n) {
    return { kind: 'unknown' };
  }
  const perUnitWad = (unitValue * WAD + healthFactor - 1n) / healthFactor;
  return {
    kind: 'priced',
    perUnitWad,
    numeraire: typeof numeraireWord === 'string' ? numeraireOf(numeraireWord) : null,
  };
}
