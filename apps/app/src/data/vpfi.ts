/**
 * VPFI snapshot for the current read chain + connected wallet, in one
 * react-query round-trip:
 *   - registration (`getVPFIToken`; zero address = the chain can't
 *     accept VPFI yet → the page's availability-first state)
 *   - the wallet balance, and three different vault figures: what is held,
 *     what counts toward the discount, and what may be withdrawn now
 *   - the discount the fee path applies and the protocol's own reason for
 *     it (`explainTier`)
 *   - the platform-level discount consent flag
 *
 * The token and every figure are read at ONE block, so a token change can
 * never pair one token's balance with another's deductions.
 *
 * VPFI is 18-decimals on every deploy (OFT-mesh requirement).
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';
import { signalAware } from '../chain/railHealth';
import { fetchFreshConfigValues } from './indexer';
import { readConfigBundleLive } from './protocol';
import { AssetType } from '../lib/types';
import { copy } from '../content/copy';
import { explanationOf, type RawExplanation, type TierExplanation } from '@vaipakam/lib/tierStanding';

export const VPFI_DECIMALS = 18;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

export interface VpfiSnapshot {
  registered: boolean;
  token: `0x${string}` | null;
  /** Connected wallet's VPFI (0n when disconnected/unregistered). */
  walletBalance: bigint;
  /** VPFI held in the user's vault, pledged and held-back amounts included. */
  vaultBalance: bigint;
  /** What the vault may pay out to the wallet now
   *  (`VaultDepositoryFacet.withdrawableNow`); null = could not be read. */
  withdrawable: bigint | null;
  /** What a VPFI fee can draw from the vault (`freeHolding`); null = could
   *  not be read. Not the withdrawal figure. */
  chargeable: bigint | null;
  /** Effective tier (0..4) — what fee settlement actually applies. */
  effectiveTier: number;
  /** Effective discount in bps (e.g. 1000 = 10%). */
  effectiveBps: number;
  /** Why that tier applies, and the VPFI that counts toward it; null =
   *  could not be read. */
  explain: TierExplanation | null;
  /** Platform-level consent flag; discounts are 0 while false. */
  consent: boolean;
}

export interface VpfiTierRow {
  held: string;
  discount: string;
}

/** The tier table as this chain reports it, or why there is none.
 *  `loading` is the first read in flight; `unknown` is a read that
 *  could not produce the two tier lists (no snapshot, and a bundle of
 *  another shape or a failed RPC). Neither carries figures: the
 *  thresholds and discounts are admin-tunable, so a default shown in
 *  their place would read as this chain's live table (#2812 r3). */
export type VpfiTierTable =
  | { state: 'loading' }
  | { state: 'unknown' }
  | {
      state: 'live';
      rows: VpfiTierRow[];
      /** Formatted first-threshold amount (e.g. "100") for the
       *  below-minimum no-discount note. Admin-tunable like the rows, so
       *  the note must be derived from it — never hardcoded (Codex #1175). */
      floorLabel: string;
    };

const fmtVpfi = (wei: bigint) =>
  (Number(wei) / 10 ** VPFI_DECIMALS).toLocaleString('en-US', {
    maximumFractionDigits: 0,
  });

// UX-035 — tiers are `held >= threshold` bands, so Tiers 1 and 2 are
// half-open intervals [min, next): the boundary value belongs to the
// HIGHER tier, and a fractional holding just under the next threshold
// (e.g. 999.5 VPFI) still falls inside its row (Codex #1175).
//
// UX3-002 (2026-10-03 live review) — Tier 3 is NOT half-open. The
// contract treats its top threshold as INCLUSIVE: exactly 20,000 VPFI is
// Tier 3 and Tier 4 starts strictly above it (`LibVaipakam.sol`
// "T4 starts strictly ABOVE this"; TokenomicsTechSpec §6 tier table).
// Rendering every band as [min, next) and the last as "min+" told a
// holder of exactly 20,000 VPFI they would get the Tier-4 discount when
// the contract applies Tier 3's. Sub-first-threshold holdings (no
// discount) are called out separately in the page.
/** The four tier rows, labelled with the contract's own boundary rules.
 *  Pure; exported for the unit test. Built at RENDER time from the
 *  numbers, so a language switch relabels the table — strings cached
 *  inside a query would not have followed it. */
export function tierBandRows(slots: TierSlots): VpfiTierRow[] {
  const [t1, t2, t3, t4] = slots.thresholds;
  const pct = (bps: bigint) => `${Number(bps) / 100}%`;
  const held = [
    copy.vpfi.tierBandUpTo(fmtVpfi(t1), fmtVpfi(t2)),
    copy.vpfi.tierBandUpTo(fmtVpfi(t2), fmtVpfi(t3)),
    copy.vpfi.tierBandThrough(fmtVpfi(t3), fmtVpfi(t4)),
    copy.vpfi.tierBandAbove(fmtVpfi(t4)),
  ];
  return held.map((h, i) => ({ held: h, discount: pct(slots.discounts[i as 0 | 1 | 2 | 3]) }));
}

type TierSlots = {
  thresholds: readonly [bigint, bigint, bigint, bigint];
  discounts: readonly [bigint, bigint, bigint, bigint];
};

/** Parse the snapshot's two uint256[4] slots (decimal strings from the
 *  indexer's JSON). Null on ANY shape surprise — wrong arity, missing
 *  slot, non-numeric string — so the caller falls back to the live
 *  chain read instead of rendering a garbled tier table. Exported for
 *  the unit test. */
export function parseTierSlots(t: unknown, d: unknown): TierSlots | null {
  if (!Array.isArray(t) || t.length !== 4 || !Array.isArray(d) || d.length !== 4) {
    return null;
  }
  // Entries must be the serializer's DECIMAL STRINGS — a bare BigInt()
  // also coerces booleans and Numbers, and an 18-decimal threshold
  // that arrived as a JSON number has already lost precision before
  // BigInt() could run (Codex #1240 r1). Anything else → chain
  // fallback, never a silently wrong tier table.
  const isDecimalString = (v: unknown): v is string =>
    typeof v === 'string' && /^\d+$/.test(v);
  if (![...t, ...d].every(isDecimalString)) return null;
  const toB4 = (a: string[]) =>
    [BigInt(a[0]), BigInt(a[1]), BigInt(a[2]), BigInt(a[3])] as const;
  return { thresholds: toB4(t as string[]), discounts: toB4(d as string[]) };
}

/** LIVE tier table — thresholds and discounts are admin-tunable, so the
 *  education table must never hardcode them, and shows no figures
 *  until a read has produced them (see {@link VpfiTierTable}). */
export function useVpfiTierTable(): VpfiTierTable {
  const { readChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });

  const { data, isError } = useQuery({
    queryKey: ['vpfiTierSlots', readChain.chainId],
    enabled: Boolean(publicClient),
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<TierSlots> => {
      // RPC read-diet PR B follow-up (#1238) — this is a pure DISPLAY
      // surface (the /vpfi tier table), so it reads the
      // indexer's config snapshot first like the fee/buffer/flag
      // hooks, and falls back to the live chain read when the
      // snapshot is absent or stale. Fee SETTLEMENT never reads this
      // hook — the contract applies tiers on-chain.
      // Both sources carry the two tier lists by NAME, as decimal strings
      // (#2812), so one parser checks either; a list that is absent or of
      // another shape is never rendered as a tier table.
      const snap = await fetchFreshConfigValues(readChain.chainId);
      const fromSnap = snap ? parseTierSlots(snap.tierThresholds, snap.tierDiscountBps) : null;
      if (fromSnap) return fromSnap;
      const live = await readConfigBundleLive(publicClient!, readChain.diamondAddress);
      const fromChain = parseTierSlots(live.tierThresholds, live.tierDiscountBps);
      if (!fromChain) throw new Error('the configuration bundle carries no tier table');
      return fromChain;
    },
  });

  // A failed query keeps its last good `data` (react-query), so a
  // table already read stays shown through a later failed refresh.
  if (data) {
    return { state: 'live', rows: tierBandRows(data), floorLabel: fmtVpfi(data.thresholds[0]) };
  }
  return isError ? { state: 'unknown' } : { state: 'loading' };
}

/** LIVE VPFI-token read for submit paths (fail closed with a retry
 *  message) — the cached snapshot can lag a governance registration/
 *  rotation. One helper so address casing, the zero-address meaning,
 *  and the error copy can't drift across call sites. */
export async function readVpfiTokenLive(
  publicClient: PublicClient,
  diamondAddress: `0x${string}`,
  retryMessage: string,
): Promise<string> {
  try {
    return (await publicClient.readContract({
      address: diamondAddress,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getVPFIToken',
    })) as string;
  } catch {
    throw new Error(retryMessage);
  }
}

export function useVpfi() {
  const { readChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });

  return useQuery({
    queryKey: ['vpfi', readChain.chainId, address?.toLowerCase()],
    enabled: Boolean(publicClient),
    // RPC read-diet PR A — receipt + focus + push + 180s net (§4.1.2).
    refetchInterval: signalAware(30_000),
    queryFn: () => readVpfiSnapshot(publicClient!, readChain.diamondAddress, address),
  });
}

/** The whole snapshot at one block. */
export async function readVpfiSnapshot(
  publicClient: PublicClient,
  diamond: `0x${string}`,
  address: `0x${string}` | undefined,
): Promise<VpfiSnapshot> {
  const blockNumber = await publicClient.getBlockNumber({ cacheTime: 0 });
  const read = <T,>(functionName: string, args: readonly unknown[] = []) =>
    publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName,
      args: args as unknown[],
      blockNumber,
    }) as Promise<T>;
  // A figure that could not be read is null and shown as unknown, never as
  // zero, and never replaced by one worked out here (#4641).
  const orNull = <T,>(answer: Promise<T>) => answer.catch(() => null);

  const token = await read<`0x${string}`>('getVPFIToken');
  const registered = token.toLowerCase() !== ZERO_ADDRESS;
  if (!registered || !address) {
    return {
      registered,
      token: registered ? token : null,
      walletBalance: 0n,
      vaultBalance: 0n,
      withdrawable: 0n,
      chargeable: 0n,
      effectiveTier: 0,
      effectiveBps: 0,
      explain: null,
      consent: false,
    };
  }

  const vaultAsset = [address, AssetType.ERC20, token, 0n];
  const [walletBalance, effective, held, consent, withdrawable, chargeable, explain] = await Promise.all([
    read<bigint>('getVPFIBalanceOf', [address]),
    read<readonly [number, number]>('getEffectiveDiscount', [address]),
    read<readonly [number, bigint, bigint]>('getVPFIDiscountTier', [address]),
    read<boolean>('getVPFIDiscountConsent', [address]),
    orNull(read<bigint>('withdrawableNow', vaultAsset)),
    orNull(read<bigint>('freeHolding', vaultAsset)),
    orNull(read<RawExplanation>('explainTier', [address])),
  ]);
  return {
    registered,
    token,
    walletBalance,
    vaultBalance: held[1],
    withdrawable,
    chargeable,
    effectiveTier: Number(effective[0]),
    effectiveBps: Number(effective[1]),
    explain: explain === null ? null : explanationOf(explain),
    consent,
  };
}

/** The token the user reviewed is still the network's VPFI, asked again
 *  before a signature; a failed read stops the step. */
export async function assertVpfiTokenLive(
  publicClient: PublicClient,
  diamondAddress: `0x${string}`,
  reviewed: `0x${string}`,
): Promise<void> {
  const live = await readVpfiTokenLive(publicClient, diamondAddress, copy.vpfi.tokenCheckRetry);
  if (live.toLowerCase() !== reviewed.toLowerCase()) throw new Error(copy.vpfi.tokenChanged);
}
