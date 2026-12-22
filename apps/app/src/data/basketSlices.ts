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
 * A read the chain refuses (a Diamond without the reads) is "nothing
 * recorded"; a transport failure is `unconfirmed`, never "nothing".
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { decodeEventLog, type Log, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { useActiveChain } from '../chain/useActiveChain';
import { isRevert } from './liveLoanRow';

/** One leg's lender slice still recorded. */
export interface WaitingSlice {
  asset: `0x${string}`;
  amount: bigint;
}

/** What the chain holds for the lender's side now. `legs` is null when the
 *  record says slices remain but their amounts could not be read. */
export type SlicesRead =
  | { recorded: false }
  | { recorded: true; legs: WaitingSlice[] | null }
  | 'unconfirmed';

/** Each leg's slice: the leg record less the rest held for the borrower's
 *  side, matched by leg position (both reads are in leg order). Pure. */
export function slicesFromLegs(
  legs: readonly { asset: `0x${string}`; amount: bigint }[],
  rest: readonly { asset: `0x${string}`; amount: bigint }[] | null,
): WaitingSlice[] {
  const out: WaitingSlice[] = [];
  legs.forEach((leg, i) => {
    const held = rest?.[i] && rest[i].asset.toLowerCase() === leg.asset.toLowerCase() ? rest[i].amount : 0n;
    const amount = leg.amount > held ? leg.amount - held : 0n;
    if (amount > 0n) out.push({ asset: leg.asset, amount });
  });
  return out;
}

export async function readBasketSlices(
  publicClient: Pick<PublicClient, 'readContract'>,
  diamond: `0x${string}`,
  loanId: number | string,
): Promise<SlicesRead> {
  let recorded: boolean;
  try {
    recorded = (await publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'basketSlicesRecorded',
      args: [BigInt(loanId)],
    } as never)) as boolean;
  } catch (e) {
    return isRevert(e) ? { recorded: false } : 'unconfirmed';
  }
  if (!recorded) return { recorded: false };
  try {
    const [, legs] = (await publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getLoanCollateral',
      args: [BigInt(loanId)],
    } as never)) as readonly [number, readonly { asset: `0x${string}`; amount: bigint }[]];
    // The held rest is read the same way as the borrower's card reads it.
    // Every-leg positions are needed here, so the raw arrays are rebuilt.
    const held = await readBasketRestHeldByLeg(publicClient, diamond, loanId);
    if (held === 'unconfirmed') return { recorded: true, legs: null };
    return { recorded: true, legs: slicesFromLegs(legs, held) };
  } catch {
    return { recorded: true, legs: null };
  }
}

/** The held rest by leg position (zero where none), for the slice rule. */
async function readBasketRestHeldByLeg(
  publicClient: Pick<PublicClient, 'readContract'>,
  diamond: `0x${string}`,
  loanId: number | string,
): Promise<{ asset: `0x${string}`; amount: bigint }[] | 'unconfirmed'> {
  try {
    const [assets, amounts] = (await publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getBasketRestHeld',
      args: [BigInt(loanId)],
    } as never)) as readonly [readonly `0x${string}`[], readonly bigint[]];
    return assets.map((asset, i) => ({ asset, amount: amounts[i] ?? 0n }));
  } catch (e) {
    return isRevert(e) ? [] : 'unconfirmed';
  }
}

/** What a transaction's receipt says about the lender slices of `loanId`:
 *  each slice that reached the holder's vault (the measured amount) and each
 *  one whose token refused and stays recorded. Only the Diamond's own logs
 *  count. Pure. */
export function sliceOutcome(
  logs: readonly Log[],
  diamond: `0x${string}`,
  loanId: bigint,
): { handedOver: { asset: `0x${string}`; arrived: bigint }[]; kept: WaitingSlice[] } {
  const handedOver: { asset: `0x${string}`; arrived: bigint }[] = [];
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
      handedOver.push({ asset: ev.args.asset as `0x${string}`, arrived: ev.args.arrived as bigint });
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
    queryKey: ['basketSlices', readChain.chainId, loanId],
    enabled: enabled && Boolean(client) && loanId > 0,
    queryFn: () => readBasketSlices(client!, readChain.diamondAddress, loanId),
    refetchInterval: (q) =>
      q.state.data === 'unconfirmed' || (typeof q.state.data === 'object' && q.state.data.recorded && q.state.data.legs === null)
        ? 30_000
        : false,
  });
}

