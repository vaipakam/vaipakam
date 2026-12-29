/**
 * Why the protocol's most that can be taken back now is zero. The two "most"
 * reads answer zero alike when the loan needs all its collateral, when it is
 * late, while the holder's account or positions are locked and while an asset
 * is paused. The withdrawal itself names which: it is run against the chain
 * for the smallest amount, as the holder, and nothing is sent.
 */
import type { Abi, PublicClient } from 'viem';
import { PartialWithdrawalFacetABI } from '@vaipakam/contracts/abis';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import { isRevert } from '../tx/simulate';

type Hex = `0x${string}`;

const WITHDRAWAL = PartialWithdrawalFacetABI as Abi;

/** The refusals that only say the loan needs the collateral it has. */
const NEEDED: ReadonlySet<string> = new Set(['HealthFactorTooLow', 'LTVExceeded', 'AmountTooHigh']);

/**
 * The refusal that holds the collateral whatever the amount, or null when the
 * loan simply needs all of it. `leg` names the asset of a basket loan. A
 * source that fails throws, so the own rail moves on.
 */
export async function readTakeBackHold(c: PublicClient, diamond: Hex, loanId: bigint, holder: Hex, blockNumber: bigint | undefined, leg: Hex | null = null): Promise<Refusal | null> {
  const call = leg === null ? { functionName: 'partialWithdrawCollateral', args: [loanId, 1n] } : { functionName: 'withdrawBasketCollateral', args: [loanId, leg, 1n] };
  try {
    await c.simulateContract({ address: diamond, abi: WITHDRAWAL, ...call, account: holder, ...(blockNumber === undefined ? {} : { blockNumber }) });
    return null;
  } catch (e) {
    if (!isRevert(e)) throw e;
    const refusal = refusalFromError(e);
    return NEEDED.has(refusal.code) ? null : refusal;
  }
}
