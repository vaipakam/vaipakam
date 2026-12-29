/**
 * #3640 — the last sale of a loan whose price source ended.
 *
 * A loan opened with a price for each asset is closed out only at a price. When
 * an asset's source has ended, `LastSaleViewFacet.lastSale(loanId)` says how the
 * loan goes on: how long the silence has counted, whether the sale of the whole
 * collateral can start, its price now and why a step would be refused. The page
 * states that read and works out none of it; the price falls with time, so it is
 * always read, never taken from a recorded event.
 *
 * Trust rules: a Diamond without the reads is `unsupported`; any other failure
 * is `unknown`, never "no last sale". Both reads are made at one block, whose
 * time is the clock the card's dates are compared with.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { Address, Hex, PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';
import { isFunctionDoesNotExistRevert } from '../contracts/preflights';
import { freshData } from '../lib/freshData';
import { idleAware } from '../lib/idle';
import { readRepaymentWindow, type RepaymentWindow } from './repaymentWindow';

/** `ILastSaleTypes.LastSalePhase`, in the contract's order. */
export const LAST_SALE_PHASES = ['none', 'waiting', 'open', 'on-sale', 'in-kind'] as const;
export type LastSalePhase = (typeof LAST_SALE_PHASES)[number];

export function lastSalePhaseOf(raw: unknown): LastSalePhase | undefined {
  return typeof raw === 'number' || typeof raw === 'bigint' ? LAST_SALE_PHASES[Number(raw)] : undefined;
}

export interface LotAsset {
  asset: Address;
  amount: bigint;
}

export interface LastSale {
  phase: LastSalePhase;
  silentAsset: Address;
  /** The guard's record of the silence: seconds counted, the seconds it must
   *  stand for, and when it was confirmed (0 = not yet). */
  countedFor: bigint;
  waitFor: bigint;
  confirmedAt: bigint;
  saleFor: bigint;
  /** When the sale ends if nothing stands still from now on; 0 unless it runs. */
  endsAt: bigint;
  lot: LotAsset[];
  payAsset: Address;
  owed: bigint;
  slowFrom: bigint;
  /** The price of the whole lot now; 0 unless the sale runs. */
  priceNow: bigint;
  /** Why the next step would be refused now, as revert bytes; null = it would not. */
  refusal: Hex | null;
}

interface RawLastSale {
  phase: number | bigint;
  silentAsset: Address;
  confirmedAt: bigint;
  countedFor: bigint;
  waitFor: number | bigint;
  saleFor: number | bigint;
  endsAt: bigint;
  lotAssets: readonly Address[];
  lots: readonly bigint[];
  payAsset: Address;
  owed: bigint;
  slowFrom: bigint;
  priceNow: bigint;
  refusal: Hex;
}

export type LastSaleState =
  | { kind: 'unsupported' }
  | { kind: 'unknown' }
  | {
      kind: 'ready';
      window: RepaymentWindow;
      sale: LastSale;
      /** The chain's time at the block read. */
      now: bigint;
    };

export async function readLastSale(client: PublicClient, diamond: Address, loanId: number): Promise<LastSaleState> {
  try {
    const block = await client.getBlock({ blockTag: 'latest' });
    const [window, v] = await Promise.all([
      readRepaymentWindow(client, diamond, loanId, block.number),
      client.readContract({
        address: diamond,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'lastSale',
        args: [BigInt(loanId)],
        blockNumber: block.number,
      }) as unknown as Promise<RawLastSale>,
    ]);
    const phase = lastSalePhaseOf(v.phase);
    if (window === null) return { kind: 'unsupported' };
    if (phase === undefined || v.lotAssets.length !== v.lots.length) return { kind: 'unknown' };
    return {
      kind: 'ready',
      window,
      now: block.timestamp,
      sale: {
        phase,
        silentAsset: v.silentAsset,
        countedFor: BigInt(v.countedFor),
        waitFor: BigInt(v.waitFor),
        confirmedAt: BigInt(v.confirmedAt),
        saleFor: BigInt(v.saleFor),
        endsAt: BigInt(v.endsAt),
        lot: v.lotAssets.map((asset, i) => ({ asset, amount: v.lots[i] })),
        payAsset: v.payAsset,
        owed: v.owed,
        slowFrom: v.slowFrom,
        priceNow: v.priceNow,
        refusal: v.refusal === '0x' ? null : v.refusal,
      },
    };
  } catch (e) {
    return { kind: isFunctionDoesNotExistRevert(e) ? 'unsupported' : 'unknown' };
  }
}

/** What the price will be at the ends of the sale's three parts that are still
 *  ahead, if nothing stands still from now on (`LibLastSale.priceAt`): four
 *  times the slow figure, twice it, then exactly what the loan owes. Never
 *  under what is owed now. */
export function priceSteps(s: LastSale, now: bigint): { at: bigint; price: bigint }[] {
  if (s.phase !== 'on-sale') return [];
  const third = s.saleFor / 3n;
  const start = s.endsAt - s.saleFor;
  const floor = (p: bigint) => (p > s.owed ? p : s.owed);
  return [
    { at: start + third, price: floor(4n * s.slowFrom) },
    { at: start + 2n * third, price: floor(2n * s.slowFrom) },
    { at: s.endsAt, price: s.owed },
  ].filter((step) => step.at > now);
}

/** Whether what is for sale is still what was reviewed. The price only falls
 *  (a late fee can lift its floor), so it is held by the most the buyer pays,
 *  not compared here. */
export function sameLot(a: LastSale, b: LastSale): boolean {
  return (
    a.payAsset.toLowerCase() === b.payAsset.toLowerCase() &&
    a.lot.length === b.lot.length &&
    a.lot.every((l, i) => l.asset.toLowerCase() === b.lot[i].asset.toLowerCase() && l.amount === b.lot[i].amount)
  );
}

export const lastSaleQueryKey = (chainId: number, loanId: number) => ['lastSale', chainId, loanId] as const;

export function useLastSale(loanId: number, enabled: boolean) {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const q = useQuery({
    queryKey: lastSaleQueryKey(readChain.chainId, loanId),
    enabled: enabled && Boolean(client),
    // A running sale's price falls with every second.
    refetchInterval: (query: { state: { data?: LastSaleState } }) => {
      const d = query.state.data;
      if (d?.kind === 'unsupported') return false;
      return idleAware(d?.kind === 'ready' && d.sale.phase === 'on-sale' ? 15_000 : 60_000)();
    },
    queryFn: () => readLastSale(client as PublicClient, readChain.diamondAddress as Address, loanId),
  });
  return { ...q, data: freshData(q) };
}
