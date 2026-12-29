/**
 * #3751 — the rate curve's reference half: one reading of the outside-source
 * term average for every asset the rate reference follows, all at one block.
 *
 * The rate reference is found from the Diamond (`getRateReference`, the
 * registry's RATE_REFERENCE pointer), its read side from the reference
 * (`READS`), and its assets from its series (`seriesCount`, `seriesOf`), the
 * same way the keeper's update pass finds them. For each asset with a live
 * or pending series it reads `unusual(asset)` and `termAverage(asset, term)`
 * at every curve point (7, 30, 90, 180 and 365 days).
 *
 * Every read goes through Multicall3 at one settled block, so the figures of
 * one reading describe one moment. What the reading cannot say is stated as
 * a state, never filled with a figure:
 *
 *   not-published  the Diamond names no rate reference (or predates the read)
 *   unread         the node did not answer, or named no settled block;
 *                  nothing is stored for the hour
 *   read           the reading, asset by asset
 *
 * Pure decoding lives in the exported helpers so the tests pin it without a
 * node.
 */
import type { Abi, Address, PublicClient } from 'viem';
import { RateLinkFacetABI, RateReferenceABI, RateReferenceReadsABI } from '@vaipakam/contracts/abis';
import { describeFailure } from '@vaipakam/lib/errorDescription';
import { MULTICALL3_ADDRESS } from '@vaipakam/lib/multicall';
import { anyTransportFailure } from '@vaipakam/lib/protocolKnobs';
import { resolveSettledHead } from './settledHead';
import { isMissingSelectorRevert } from './recycleRoutes';
import type { Cost } from './subrequestBudget';
import { CURVE_TERMS, type CurveTerm } from './rateCurve';

const DAY = 86_400;
const ZERO = '0x0000000000000000000000000000000000000000';
/** One basis point of annual rate at the reference's 1e18 scale. */
const BPS_1E18 = 10n ** 14n;

/** `IRateReference.SeriesState`. */
export const SERIES_STATE = { None: 0, Pending: 1, Live: 2, Cancelled: 3, Replaced: 4 } as const;
/** `IRateReference.Unusual`, as the curve names it. */
export const UNUSUAL_NAMES = ['not-known', 'calm', 'unusual'] as const;
export type UnusualName = (typeof UNUSUAL_NAMES)[number];

/** Most series one reading lists; a reference with more is read in part and
 *  the assets left unread say so. */
export const MAX_SERIES = 200;
/** Most assets one reading reads; the rest say `unread`. */
export const MAX_ASSETS = 40;
/** Series reads per Multicall3 call. */
const SERIES_PER_CALL = 100;
/** Assets per Multicall3 call (six reads each). */
const ASSETS_PER_CALL = 10;

/** The most one reading costs: the chain id, up to three head reads, the
 *  pointer, the reference's two reads, the series calls and the asset calls. */
export const REFERENCE_READ_COST: Cost = {
  external: 1 + 3 + 1 + 1 + Math.ceil(MAX_SERIES / SERIES_PER_CALL) + Math.ceil(MAX_ASSETS / ASSETS_PER_CALL),
  d1Queries: 0,
};

/** The curve point's reference figure as stored. Rates are basis points of
 *  annual rate, rounded down from the reference's 1e18 scale. */
export interface ReferenceTermReading {
  days: CurveTerm;
  /** True when the reference answered a term average for this point. */
  available: boolean;
  valueBps: number | null;
  a24Bps: number | null;
  /** The 90-day average, only when the term average used the 90-day window. */
  a90Bps: number | null;
  /** The long average the term average used, whatever its window. */
  longBps: number | null;
  longWindowDays: number | null;
  /** Weight on the 24-hour average, basis points of one. Stated even when
   *  the term average is unavailable (it is the reference's setting); null
   *  only when the read itself was refused. */
  weightBps: number | null;
}

export interface ReferenceAssetReading {
  asset: string;
  unusual: UnusualName;
  terms: ReferenceTermReading[];
}

export type ReferenceReading =
  | { kind: 'not-published'; why: string }
  | { kind: 'unread'; why: string }
  | {
      kind: 'read';
      reference: string;
      block: number;
      readAt: number;
      day: number;
      /** Every asset with a live or pending series, read or not. */
      seriesAssets: string[];
      assets: ReferenceAssetReading[];
      /** Series that could not be listed (past {@link MAX_SERIES}). */
      seriesNotListed: number;
      /** True when every series was listed and every listing answered, so
       *  an asset outside {@link seriesAssets} is known to have no series. */
      seriesComplete: boolean;
    };

/** A 1e18 annual rate as whole basis points, rounded down; null when it is
 *  past what a number holds exactly. Pure. */
export function bpsOf(rate1e18: bigint): number | null {
  const bps = rate1e18 / BPS_1E18;
  return bps <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(bps) : null;
}

/** `termAverage`'s answer, decoded for one curve point. An unavailable term
 *  average carries no figure: the 24-hour or long half it may have read is
 *  not shown alone, so nothing is read as the term average that is not.
 *  Pure. */
export function termReadingOf(
  days: CurveTerm,
  ta: { available: boolean; rate1e18: bigint; average24h: bigint; averageLong: bigint; longWindow: bigint; weightBps: number | bigint },
): ReferenceTermReading {
  const weightBps = Number(ta.weightBps);
  if (!ta.available) {
    return { days, available: false, valueBps: null, a24Bps: null, a90Bps: null, longBps: null, longWindowDays: null, weightBps };
  }
  const hasLong = ta.longWindow > 0n;
  const longWindowDays = hasLong ? Number(ta.longWindow / BigInt(DAY)) : null;
  const longBps = hasLong ? bpsOf(ta.averageLong) : null;
  return {
    days,
    available: true,
    valueBps: bpsOf(ta.rate1e18),
    a24Bps: bpsOf(ta.average24h),
    a90Bps: longWindowDays === 90 ? longBps : null,
    longBps,
    longWindowDays,
    weightBps,
  };
}

/** `unusual(asset)`'s enum as the curve names it. Pure. */
export function unusualNameOf(v: unknown): UnusualName {
  const n = typeof v === 'bigint' ? Number(v) : typeof v === 'number' ? v : -1;
  return UNUSUAL_NAMES[n] ?? 'not-known';
}

type CallResult = { status: 'success'; result: unknown } | { status: 'failure'; error: unknown };

/** The assets of live and pending series, lower-case, deduplicated, sorted.
 *  Pure. */
export function seriesAssetsOf(results: readonly CallResult[]): string[] {
  const out = new Set<string>();
  for (const r of results) {
    if (r.status !== 'success') continue;
    const s = r.result as { asset?: string; state?: number | bigint };
    const state = Number(s.state);
    if (typeof s.asset !== 'string' || s.asset === ZERO) continue;
    if (state === SERIES_STATE.Live || state === SERIES_STATE.Pending) out.add(s.asset.toLowerCase());
  }
  return [...out].sort();
}

/** The reading of one network. Throws on nothing: every failure is a state. */
export async function readReference(client: PublicClient, chainId: number, diamond: Address): Promise<ReferenceReading> {
  try {
    const observed = await client.getChainId();
    if (observed !== chainId) return { kind: 'unread', why: `the node answers for chain ${observed}` };
    const head = await resolveSettledHead(client);
    // A reading is history: one taken at a guessed block could describe a
    // block a reorganisation later removes, and the stored row could never
    // say so. So a head the chain did not call settled reads nothing.
    if (!head.settled) {
      return { kind: 'unread', why: `the chain named no settled block (${head.fallbackReason ?? 'no reason given'})` };
    }
    const blockNumber = head.block;
    let reference: Address;
    try {
      reference = (await client.readContract({
        address: diamond,
        abi: RateLinkFacetABI as Abi,
        functionName: 'getRateReference',
        blockNumber,
      })) as Address;
    } catch (err) {
      if (isMissingSelectorRevert(err)) return { kind: 'not-published', why: 'the Diamond routes no getRateReference' };
      throw err;
    }
    if (!reference || reference.toLowerCase() === ZERO) {
      return { kind: 'not-published', why: 'the Diamond names no rate reference' };
    }
    const multicall = (contracts: unknown[]) =>
      client.multicall({
        contracts: contracts as never,
        allowFailure: true,
        blockNumber,
        multicallAddress: MULTICALL3_ADDRESS,
        // One request per group, as REFERENCE_READ_COST counts: viem's
        // default byte-size split would turn a group into several.
        batchSize: 0,
      }) as Promise<CallResult[]>;

    const top = await multicall([
      { address: reference, abi: RateReferenceABI as Abi, functionName: 'READS' },
      { address: reference, abi: RateReferenceABI as Abi, functionName: 'seriesCount' },
    ]);
    if (anyTransportFailure(top)) return { kind: 'unread', why: "the reference's reads did not answer" };
    if (top[0].status !== 'success' || top[1].status !== 'success') {
      return { kind: 'unread', why: 'the reference refused its READS or seriesCount read' };
    }
    const reads = top[0].result as Address;
    const count = Number(top[1].result as number | bigint);
    const listed = Math.min(count, MAX_SERIES);

    const seriesResults: CallResult[] = [];
    for (let from = 1; from <= listed; from += SERIES_PER_CALL) {
      const ids = Array.from({ length: Math.min(SERIES_PER_CALL, listed - from + 1) }, (_, i) => from + i);
      const res = await multicall(
        ids.map((id) => ({ address: reference, abi: RateReferenceABI as Abi, functionName: 'seriesOf', args: [id] })),
      );
      if (anyTransportFailure(res)) return { kind: 'unread', why: 'the series reads did not answer' };
      seriesResults.push(...res);
    }
    const seriesAssets = seriesAssetsOf(seriesResults);
    // Absence of a series is established only when every series was listed
    // and every listing answered.
    const seriesComplete = listed === count && seriesResults.every((r) => r.status === 'success');
    const toRead = seriesAssets.slice(0, MAX_ASSETS);

    const assets: ReferenceAssetReading[] = [];
    for (let i = 0; i < toRead.length; i += ASSETS_PER_CALL) {
      const group = toRead.slice(i, i + ASSETS_PER_CALL);
      const res = await multicall(
        group.flatMap((asset) => [
          { address: reads, abi: RateReferenceReadsABI as Abi, functionName: 'unusual', args: [asset] },
          ...CURVE_TERMS.map((t) => ({
            address: reads,
            abi: RateReferenceReadsABI as Abi,
            functionName: 'termAverage',
            args: [asset, BigInt(t)],
          })),
        ]),
      );
      if (anyTransportFailure(res)) return { kind: 'unread', why: 'the term-average reads did not answer' };
      const per = 1 + CURVE_TERMS.length;
      group.forEach((asset, j) => {
        const u = res[j * per]!;
        const terms = CURVE_TERMS.map((t, k) => {
          const r = res[j * per + 1 + k]!;
          // A refused read is the reference saying it has no answer here.
          if (r.status !== 'success') {
            return { days: t, available: false, valueBps: null, a24Bps: null, a90Bps: null, longBps: null, longWindowDays: null, weightBps: null };
          }
          return termReadingOf(t, r.result as Parameters<typeof termReadingOf>[1]);
        });
        assets.push({ asset, unusual: u.status === 'success' ? unusualNameOf(u.result) : 'not-known', terms });
      });
    }
    const readAt = Number(head.timestamp);
    return {
      kind: 'read',
      reference: reference.toLowerCase(),
      block: Number(blockNumber),
      readAt,
      day: Math.floor(readAt / DAY),
      seriesAssets,
      assets,
      seriesNotListed: count - listed,
      seriesComplete,
    };
  } catch (err) {
    // Bounded fields only: an RPC URL carries a key (describeFailure).
    return { kind: 'unread', why: describeFailure(err) };
  }
}
