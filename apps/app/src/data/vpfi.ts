/**
 * VPFI snapshot for the current read chain + connected wallet, in one
 * react-query round-trip:
 *   - registration (`getVPFIToken`; zero address = the chain can't
 *     accept VPFI yet → the page's availability-first state)
 *   - wallet + vault balances
 *   - effective vs raw discount tier (the fee path applies the
 *     EFFECTIVE tier — a minimum-holding gate, a recency-weighted
 *     average, and a clamp to the lowest tier over the holding's own
 *     history, three separate checks — so raw > effective means "still
 *     warming up", and the UI must say so instead of promising the raw
 *     tier)
 *   - the platform-level discount consent flag
 *
 * VPFI is 18-decimals on every deploy (OFT-mesh requirement).
 */
import { useQuery } from '@tanstack/react-query';
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
} from 'viem';
import { usePublicClient } from 'wagmi';
import type { PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';
import { signalAware } from '../chain/railHealth';
import { fetchFreshConfigValues } from './indexer';
import { readConfigBundleLive } from './protocol';
import { copy } from '../content/copy';
import { isMissingSelectorError } from '../contracts/preflights';
import { generationScoped, walletReadGeneration } from '../chainOnly/walletReads';

export const VPFI_DECIMALS = 18;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

export interface VpfiSnapshot {
  registered: boolean;
  token: `0x${string}` | null;
  /** Connected wallet's VPFI (0n when disconnected/unregistered). */
  walletBalance: bigint;
  /** Protocol-tracked VPFI in the user's vault (what discounts read). */
  vaultBalance: bigint;
  /** VPFI actually withdrawable — vault balance minus what's
   *  encumbered as loan collateral. Withdrawals above this revert. */
  freeBalance: bigint;
  /** Effective tier (0..4) — what fee settlement actually applies. */
  effectiveTier: number;
  /** Effective discount in bps (e.g. 1000 = 10%). */
  effectiveBps: number;
  /** Raw tier from the tracked vault balance, pre-history-gate. */
  rawTier: number;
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

/** LIVE tier table — thresholds and discount bps are admin-tunable
 *  (`setVpfiTierThresholds` / `setVpfiTierDiscountBps`), so the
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

/** Cache for the VPFI token address — static in practice (it changes
 *  only via a governance registration/rotation), so re-reading it
 *  every 30s cycle was pure waste. Three escape hatches keep it
 *  honest against exactly those events (Codex rounds 1+2):
 *  - the not-registered (zero) result is NEVER cached, so a later
 *    registration surfaces on the next cycle;
 *  - the deposit path's rotation recovery calls
 *    `clearVpfiTokenCache` before invalidating ['vpfi'];
 *  - a TTL bounds EVERY other path (withdraw's encumbrance read,
 *    the rendered snapshot.token): after a rotation the stale
 *    address self-heals within one TTL without a reload — still
 *    ~10× fewer reads than the old per-cycle shape. */
const VPFI_TOKEN_TTL_MS = 5 * 60_000;

/** #4431 (Codex #4636 r7): in the chain-only copy a read-again moves every
 *  figure to the wallet, so an address memoized from an earlier source (a
 *  public endpoint) is never reused after one. The hosted app never reads
 *  again, so there it is one map for the tab.
 *
 *  So it is one map per read-again generation (Security's root rule B on
 *  #4636): a read begun before a read-again never writes into the new map. */
const vpfiTokenCache = generationScoped(
  () => new Map<number, { token: `0x${string}`; at: number }>(),
);

export function clearVpfiTokenCache(chainId: number): void {
  vpfiTokenCache.write(walletReadGeneration(), (m) => m.delete(chainId));
}

export function useVpfi() {
  const { readChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });

  return useQuery({
    queryKey: ['vpfi', readChain.chainId, address?.toLowerCase()],
    enabled: Boolean(publicClient),
    // RPC read-diet PR A — receipt + focus + push + 180s net (§4.1.2).
    refetchInterval: signalAware(30_000),
    queryFn: async (): Promise<VpfiSnapshot> => {
      if (!publicClient) throw new Error('unreachable');
      const diamond = readChain.diamondAddress;
      const read = <T,>(functionName: string, args: readonly unknown[] = []) =>
        publicClient.readContract({
          address: diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName,
          args: args as unknown[],
        }) as Promise<T>;

      // getVPFIToken is deploy-static: one successful read per chain
      // per session (RPC diet — the previous shape re-read it every
      // 30s cycle, including for disconnected visitors, where it was
      // the ONLY on-chain call of the whole cycle). Failures are not
      // cached, so a transient RPC blip can't stick.
      // The generation is taken before the read, so an answer that lands
      // after a read-again is dropped rather than stored in the new map.
      const gen = walletReadGeneration();
      const cached = vpfiTokenCache.get().get(readChain.chainId);
      let token =
        cached && Date.now() - cached.at < VPFI_TOKEN_TTL_MS
          ? cached.token
          : undefined;
      if (token === undefined) {
        token = await read<`0x${string}`>('getVPFIToken');
        if (token.toLowerCase() !== ZERO_ADDRESS) {
          vpfiTokenCache.write(gen, (m) => m.set(readChain.chainId, { token: token!, at: Date.now() }));
        }
      }
      const registered = token.toLowerCase() !== ZERO_ADDRESS;
      if (!registered || !address) {
        return {
          registered,
          token: registered ? token : null,
          walletBalance: 0n,
          vaultBalance: 0n,
          freeBalance: 0n,
          effectiveTier: 0,
          effectiveBps: 0,
          rawTier: 0,
          consent: false,
        };
      }

      const [walletBalance, effective, tracked, consent, encumbered, earmark] =
        await Promise.all([
          read<bigint>('getVPFIBalanceOf', [address]),
          read<readonly [number, number]>('getEffectiveDiscount', [address]),
          read<readonly [bigint, bigint, bigint]>('getTrackedVPFIDiscountTier', [
            address,
          ]),
          read<boolean>('getVPFIDiscountConsent', [address]),
          // VPFI pledged as loan collateral can't be withdrawn. Only a
          // REVERT/zero-data (selector absent on an older deploy) may
          // mean "no encumbrance tracking → 0"; a transport failure is
          // NOT knowledge — treating it as 0 would offer the full
          // balance as withdrawable and burn gas on
          // VPFIEncumberedByActiveLoan. Rethrow → snapshot unavailable.
          read<bigint>('getEncumbered', [address, token, 0n]).catch((err) => {
            const isRevert =
              err instanceof BaseError &&
              (err.walk((e) => e instanceof ContractFunctionRevertedError) !== null ||
                err.walk((e) => e instanceof ContractFunctionZeroDataError) !== null);
            if (isRevert) return 0n;
            throw err;
          }),
          // What protected account mode holds back for the owner's queued
          // payouts: not withdrawable either. A Diamond without protected
          // account mode (a confirmed missing selector) holds nothing back;
          // a transport failure is not knowledge, so it rethrows like the
          // lien read above.
          read<bigint>('getPayoutEarmark', [address, token, 0n]).catch((err) => {
            if (isMissingSelectorError(err)) return 0n;
            throw err;
          }),
        ]);
      const [effTier, effBps] = effective;
      const [trackedTier, trackedBal] = tracked;
      const heldBack = encumbered + earmark;
      const freeBalance = trackedBal > heldBack ? trackedBal - heldBack : 0n;

      return {
        registered,
        token,
        walletBalance,
        vaultBalance: trackedBal,
        freeBalance,
        effectiveTier: Number(effTier),
        effectiveBps: Number(effBps),
        rawTier: Number(trackedTier),
        consent,
      };
    },
  });
}
