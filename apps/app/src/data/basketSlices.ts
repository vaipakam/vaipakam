/**
 * #4537 C4 (Codex #4824 r5) — basket collateral still owed to the lender's
 * side after an in-kind close-out, because a leg's token refused the move at
 * the lender's claim.
 *
 * The lender's claim (`claimAsLender`) moves each leg's lender slice to the
 * lender position holder's vault. A leg whose token refuses stays recorded
 * under the loan's lien (`BasketSliceKept`), the lender position token is
 * kept, and the holder collects it later with
 * `BasketInKindFacet.claimBasketSlices`. The chain states whether any slice is
 * still recorded (`basketSlicesRecorded`); each leg's slice is that leg's
 * record less the rest held for the borrower's side, the contract's own rule
 * (`getLoanCollateral` less `getBasketRestHeld`). Nothing here guesses an
 * amount the chain does not hold for that side.
 *
 * The reads name ONE block, so a claim landing between them never
 * mixes two states. A Diamond that does not route the record's view has
 * nothing recorded; any other failure of it is `unconfirmed`, never
 * "nothing". Once the record says slices remain, an amount that cannot be
 * worked out is stated as not read, never as the leg's whole amount.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { decodeEventLog, type Log, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { useActiveChain } from '../chain/useActiveChain';
import { loanLiveRead } from './loanLiveRead';
import { isFunctionDoesNotExistRevert } from '@vaipakam/lib/contractRevert';

/** One leg's lender slice still recorded. */
export interface WaitingSlice {
  asset: `0x${string}`;
  amount: bigint;
}

/** What the chain holds for the lender's side now. `legs` is null when the
 *  record says slices remain but their amounts could not be read. `claimed`
 *  is whether the lender's ordinary claim has run, from the claim's own
 *  record; null when it could not be read. The slices are recorded at the
 *  close-out, before any claim, so a recorded slice alone never means a claim
 *  was tried: only `claimed` slices are ones a token refused. */
export type SlicesRead =
  | { recorded: false }
  | { recorded: true; claimed: boolean | null; legs: WaitingSlice[] | null }
  | 'unconfirmed';

/** Each leg's slice: the leg record less the rest held for the borrower's
 *  side, matched by leg position (both reads are in leg order). Null when the
 *  two do not name the same legs: the slices cannot be told then. Pure. */
export function slicesFromLegs(
  legs: readonly { asset: `0x${string}`; amount: bigint }[],
  rest: readonly { asset: `0x${string}`; amount: bigint }[],
): WaitingSlice[] | null {
  if (rest.length !== legs.length) return null;
  const out: WaitingSlice[] = [];
  for (const [i, leg] of legs.entries()) {
    const held = rest[i];
    if (held.asset.toLowerCase() !== leg.asset.toLowerCase()) return null;
    const amount = leg.amount > held.amount ? leg.amount - held.amount : 0n;
    if (amount > 0n) out.push({ asset: leg.asset, amount });
  }
  return out;
}

export async function readBasketSlices(
  publicClient: Pick<PublicClient, 'readContract' | 'getBlockNumber'>,
  diamond: `0x${string}`,
  loanId: number | string,
): Promise<SlicesRead> {
  let blockNumber: bigint;
  let recorded: boolean;
  try {
    // Never a cached height: a read right after a claim must see it.
    blockNumber = await publicClient.getBlockNumber({ cacheTime: 0 });
    recorded = (await publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'basketSlicesRecorded',
      args: [BigInt(loanId)],
      blockNumber,
    } as never)) as boolean;
  } catch (e) {
    return isFunctionDoesNotExistRevert(e) ? { recorded: false } : 'unconfirmed';
  }
  if (!recorded) return { recorded: false };
  let claimed: boolean | null = null;
  try {
    const claim = (await publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getClaimable',
      args: [BigInt(loanId), true],
      blockNumber,
    } as never)) as { claimed?: boolean; 2?: boolean };
    claimed = claim.claimed ?? claim[2] ?? null;
  } catch {
    // Unknown: neither "still to claim" nor "refused at the claim".
  }
  try {
    const [, legs] = (await publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getLoanCollateral',
      args: [BigInt(loanId)],
      blockNumber,
    } as never)) as readonly [number, readonly { asset: `0x${string}`; amount: bigint }[]];
    // The rest held for the borrower's side, by leg position.
    const [assets, amounts] = (await publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getBasketRestHeld',
      args: [BigInt(loanId)],
      blockNumber,
    } as never)) as readonly [readonly `0x${string}`[], readonly bigint[]];
    return { recorded: true, claimed, legs: slicesFromLegs(legs, assets.map((asset, i) => ({ asset, amount: amounts[i] }))) };
  } catch {
    // Any failure, a refusal included: the record already said slices remain.
    return { recorded: true, claimed, legs: null };
  }
}

/** One slice that left the record: `amount` is what the record held for it and
 *  gave up, `arrived` what the holder's vault measured. When a token takes a
 *  charge on the move `arrived` is less, and the difference is not recorded
 *  for anyone any more. */
export interface HandedSlice {
  asset: `0x${string}`;
  amount: bigint;
  arrived: bigint;
}

export interface SliceOutcome {
  handedOver: HandedSlice[];
  kept: WaitingSlice[];
}

/** What this page's own transactions did with the slices, the claim and every
 *  later collection together, and when the last of them settled. */
export interface SlicesDone extends SliceOutcome {
  at: number;
}

/** One more transaction's outcome. What moved stays said; what is kept is what
 *  the LAST one reports, because each tries every slice still recorded. */
export function addSliceOutcome(before: SlicesDone | null, outcome: SliceOutcome, at: number = Date.now()): SlicesDone {
  return { handedOver: [...(before?.handedOver ?? []), ...outcome.handedOver], kept: outcome.kept, at };
}

/** What a transaction's receipt says about the lender slices of `loanId`:
 *  each slice that reached the holder's vault (recorded and measured) and each
 *  one whose token refused and stays recorded. Only the Diamond's own logs
 *  count. Pure. */
export function sliceOutcome(
  logs: readonly Log[],
  diamond: `0x${string}`,
  loanId: bigint,
): SliceOutcome {
  const handedOver: HandedSlice[] = [];
  const kept: WaitingSlice[] = [];
  for (const log of logs) {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) continue;
    let ev: { eventName: string; args: Record<string, unknown> };
    try {
      ev = decodeEventLog({ abi: DIAMOND_ABI_VIEM, data: log.data, topics: log.topics }) as never;
    } catch {
      continue;
    }
    if (ev.args.loanId !== loanId) continue;
    if (ev.eventName === 'BasketSliceHandedOver') {
      handedOver.push({
        asset: ev.args.asset as `0x${string}`,
        amount: ev.args.amount as bigint,
        arrived: ev.args.arrived as bigint,
      });
    } else if (ev.eventName === 'BasketSliceKept') {
      kept.push({ asset: ev.args.asset as `0x${string}`, amount: ev.args.amount as bigint });
    }
  }
  return { handedOver, kept };
}

/** The lender slices of `loanId` on the active chain. Disabled until `enabled`. */
export function useBasketSlices(loanId: number, enabled: boolean) {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  return useQuery({
    ...loanLiveRead('basketSlices', readChain, loanId),
    enabled: enabled && Boolean(client) && loanId > 0,
    queryFn: () => readBasketSlices(client!, readChain.diamondAddress, loanId),
  });
}

