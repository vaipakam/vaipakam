/**
 * What an opening step checks live, in one place: everything the contract
 * refuses an opening for that the wallet could otherwise pay for first.
 *
 *  - every party the contract screens: the connected wallet, the offer's
 *    creator, and whoever holds the offer's position token now;
 *  - every asset the opening moves is not paused;
 *  - the wallet still holds what the opening takes from it.
 *
 * A screen runs {@link checkOpeningStep} before its first prompt. The step
 * then keeps the checks, and asks them again before EVERY later prompt: each
 * approval (a reset to zero included), each signature and the transaction. A
 * prompt can be held for minutes, and an approval has to mine; a fact that
 * changed in between must stop the next prompt, not the last transaction.
 */
import type { PublicClient } from 'viem';
import { zeroAddress } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { copy } from '../content/copy';
import { assertCounterpartyMayOpenLive, assertMayOpenLive } from '../data/sanctions';
import { setStepCheck, type ApprovalFlow } from './approvalFlow';
import { readPositionHolderOn } from './positionNft';
import { assertAssetNotPausedLive, assertErc20BalanceLive } from './preflights';

type Addr = `0x${string}`;

export interface OpeningStep {
  publicClient: PublicClient;
  diamondAddress: Addr;
  /** The connected wallet, which opens the position. */
  wallet: Addr;
  /** The other side: a stored offer (its creator and its current holder), or
   *  the signer of an order that isn't stored. Absent when the step posts. */
  other?: { offerId: bigint } | { signer: Addr };
  /** Every asset the opening names. */
  assets: readonly Addr[];
  /** What the opening takes from the wallet. */
  pulls: readonly { token: Addr; amount: bigint; symbol?: string }[];
  /** What only this step checks, asked with the rest. */
  also?: () => Promise<void>;
}

/** The parties a stored offer opens for: its creator, and the holder of its
 *  position token when that is someone else. A refinance request stays its
 *  creator's wherever its token went (`LibOfferRefund.holderOf`). */
async function offerParties(publicClient: PublicClient, diamond: Addr, offerId: bigint): Promise<Addr[]> {
  let creator: Addr;
  let holder: Addr | 'gone';
  try {
    const o = (await publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getOffer',
      args: [offerId],
    })) as unknown as { creator: Addr; positionTokenId: bigint; refinanceTargetLoanId: bigint };
    creator = o.creator;
    holder =
      creator === zeroAddress || o.positionTokenId === 0n || o.refinanceTargetLoanId !== 0n
        ? creator
        : await readPositionHolderOn(publicClient, diamond, o.positionTokenId);
  } catch {
    throw new Error(copy.errors.checkRetry);
  }
  if (creator === zeroAddress || holder === 'gone') throw new Error(copy.match.offerGone);
  return holder.toLowerCase() === creator.toLowerCase() ? [creator] : [creator, holder];
}

async function runChecks(s: OpeningStep): Promise<void> {
  const { publicClient, diamondAddress, wallet } = s;
  const others = !s.other
    ? []
    : 'signer' in s.other
      ? [s.other.signer]
      : await offerParties(publicClient, diamondAddress, s.other.offerId);
  await assertMayOpenLive(publicClient, diamondAddress, wallet);
  await Promise.all(others.map((p) => assertCounterpartyMayOpenLive(publicClient, diamondAddress, p)));
  await Promise.all([
    ...s.assets.map((asset) => assertAssetNotPausedLive({ publicClient, diamondAddress, asset })),
    ...s.pulls.map((p) => assertErc20BalanceLive({ publicClient, owner: wallet, ...p })),
    s.also?.(),
  ]);
}

/** Runs the checks now, and before every later prompt of this step. */
export async function checkOpeningStep(flow: ApprovalFlow, s: OpeningStep): Promise<void> {
  const check = () => runChecks(s);
  setStepCheck(flow, check);
  await check();
}
