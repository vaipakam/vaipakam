/**
 * What an opening step checks live, in one place: everything the contract
 * refuses an opening for that the wallet could otherwise pay for first.
 *
 *  - every party the contract screens: the connected wallet, and for each
 *    stored offer its creator and whoever holds its position token now;
 *  - every asset the step or a stored offer names is not paused;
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

/** A side of the opening other than the connected wallet: a stored offer (its
 *  creator, its current holder and its assets), or the signer of an order that
 *  isn't stored. */
export type OpeningSide = { offerId: bigint } | { signer: Addr };

export interface OpeningStep {
  publicClient: PublicClient;
  diamondAddress: Addr;
  /** The connected wallet, which sends the opening. */
  wallet: Addr;
  /** Every other side: one for an acceptance, both offers for a match, none
   *  when the step posts. */
  others?: readonly OpeningSide[];
  /** Every asset the opening names, beside those of its stored offers. */
  assets: readonly Addr[];
  /** What the opening takes from the wallet. */
  pulls: readonly { token: Addr; amount: bigint; symbol?: string }[];
  /** What only this step checks, asked with the rest. */
  also?: () => Promise<void>;
}

/** What a side brings to the checks. */
interface SideFacts {
  parties: Addr[];
  assets: Addr[];
}

/** The parties a stored offer opens for: its creator, and the holder of its
 *  position token when that is someone else; and the assets it names. A refinance request stays its
 *  creator's wherever its token went (`LibOfferRefund.holderOf`). */
async function offerFacts(publicClient: PublicClient, diamond: Addr, offerId: bigint): Promise<SideFacts> {
  let creator: Addr;
  let assets: Addr[];
  let holder: Addr | 'gone';
  try {
    const o = (await publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getOffer',
      args: [offerId],
    })) as unknown as {
      creator: Addr;
      positionTokenId: bigint;
      refinanceTargetLoanId: bigint;
      lendingAsset: Addr;
      collateralAsset: Addr;
    };
    creator = o.creator;
    // A basket offer's collateral is its legs, which the step names.
    assets = [o.lendingAsset, o.collateralAsset].filter((a) => a !== zeroAddress);
    holder =
      creator === zeroAddress || o.positionTokenId === 0n || o.refinanceTargetLoanId !== 0n
        ? creator
        : await readPositionHolderOn(publicClient, diamond, o.positionTokenId);
  } catch {
    throw new Error(copy.errors.checkRetry);
  }
  if (creator === zeroAddress || holder === 'gone') throw new Error(copy.match.offerGone);
  return { parties: [creator, holder], assets };
}

/** Who holds offer `offerId` now, read live: the wallet its fill settles with.
 *  Throws when the offer is gone or could not be read. */
export async function readOfferHolderLive(publicClient: PublicClient, diamond: Addr, offerId: bigint): Promise<Addr> {
  const { parties } = await offerFacts(publicClient, diamond, offerId);
  return parties[1];
}

/** The addresses, each once. */
function once(addresses: readonly Addr[]): Addr[] {
  return [...new Map(addresses.map((a) => [a.toLowerCase(), a])).values()];
}

async function runChecks(s: OpeningStep): Promise<void> {
  const { publicClient, diamondAddress, wallet } = s;
  const sides = await Promise.all(
    (s.others ?? []).map((o): Promise<SideFacts> | SideFacts =>
      'signer' in o ? { parties: [o.signer], assets: [] } : offerFacts(publicClient, diamondAddress, o.offerId),
    ),
  );
  const parties = once(sides.flatMap((o) => o.parties));
  const assets = once([...s.assets, ...sides.flatMap((o) => o.assets)]);
  await assertMayOpenLive(publicClient, diamondAddress, wallet);
  await Promise.all(parties.map((p) => assertCounterpartyMayOpenLive(publicClient, diamondAddress, p)));
  await Promise.all([
    ...assets.map((asset) => assertAssetNotPausedLive({ publicClient, diamondAddress, asset })),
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
