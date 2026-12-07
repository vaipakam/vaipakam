/**
 * #4321 — the estimated network fee of a step that opens or changes a loan,
 * stated beside the loan amount: in the network's coin, in the unit of
 * account, and as a share of the loan amount.
 *
 * Facts only. The figure is an estimate at the current fee level, so the
 * line always says so; a part that cannot be read is said to be unread and
 * never filled in. Nothing here compares networks or suggests a choice.
 *
 * One rule on every network where it shows (the chain setting
 * `networkFeeConfirm`). The fee is the step's gas estimate times the
 * network's current gas price. Where the network also charges a data fee for
 * posting the transaction to Ethereum (the chain setting `l1DataFee`), which
 * that product leaves out, the card says the figure does not include it
 * rather than presenting a part as the whole. When the estimate itself is
 * refused (the step would fail now), the card states the refusal and no fee.
 * The coin is valued through the wrapped-coin asset only where the network's
 * coin is ETH and the deployment names WETH; elsewhere the value is unread.
 */

/** Everything the line is computed from. `null` is "could not be read". */
export interface NetworkFeeInputs {
  /** The step's gas estimate. */
  gasUnits: bigint | null;
  /** The network's current gas price, in wei per gas. */
  gasPriceWei: bigint | null;
  /** The fee's value in the unit of account, 1e18-scaled, as the protocol
   *  values it; null when it could not be read. */
  feeValueWad: bigint | null;
  /** The loan amount's value in the unit of account, 1e18-scaled; null when
   *  it could not be read or the asset is not priced. */
  loanValueWad: bigint | null;
}

export type NetworkFeeView =
  | { kind: 'unknown' }
  /** The node refused to estimate the step: it would fail if sent now.
   *  `reason` is the decoded refusal, shown instead of any fee. */
  | { kind: 'refused'; reason: string }
  | {
      kind: 'known';
      /** The fee in the network's coin, in wei. */
      feeWei: bigint;
      /** The fee's value in the unit of account, 1e18-scaled, or null. */
      feeValueWad: bigint | null;
      /** The fee as a share of the loan amount, in millionths (1e6 = 100%),
       *  rounded up; null when either value is unread or the loan's value
       *  is zero. */
      shareMillionths: bigint | null;
    };

/** The gas a step would cost in the network's coin, or null when either
 *  part is unread. */
export function feeWeiOf(gasUnits: bigint | null, gasPriceWei: bigint | null): bigint | null {
  if (gasUnits === null || gasPriceWei === null) return null;
  return gasUnits * gasPriceWei;
}

/** Pure: the line's content from its inputs. Without a gas estimate and a gas
 *  price there is no figure at all; each later part is independent. */
export function networkFeeView(i: NetworkFeeInputs): NetworkFeeView {
  const feeWei = feeWeiOf(i.gasUnits, i.gasPriceWei);
  if (feeWei === null) return { kind: 'unknown' };
  const shareMillionths =
    i.feeValueWad !== null && i.loanValueWad !== null && i.loanValueWad > 0n
      ? (i.feeValueWad * 1_000_000n + i.loanValueWad - 1n) / i.loanValueWad
      : null;
  return { kind: 'known', feeWei, feeValueWad: i.feeValueWad, shareMillionths };
}

/** A share in millionths as a percentage string with up to two decimals,
 *  never shown as zero when it is not: below 0.01% it reads "<0.01". */
export function formatShare(shareMillionths: bigint): string {
  if (shareMillionths === 0n) return '0';
  if (shareMillionths < 100n) return '<0.01';
  // Round up to the hundredth of a percent (100 millionths).
  const hundredths = (shareMillionths + 99n) / 100n;
  const whole = hundredths / 100n;
  const frac = hundredths % 100n;
  if (frac === 0n) return whole.toString();
  return `${whole}.${frac.toString().padStart(2, '0').replace(/0$/, '')}`;
}

/** Whether the protocol's value of the wrapped coin is the network coin's
 *  value: only where the coin is ETH and the deployment names WETH. */
export function valuesCoinThroughWeth(nativeGasSymbol: string, weth: string | undefined): boolean {
  return nativeGasSymbol === 'ETH' && typeof weth === 'string' && /^0x[0-9a-fA-F]{40}$/.test(weth);
}
