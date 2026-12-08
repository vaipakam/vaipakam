/**
 * #3715 — the term average beside a fixed rate, and the warning band a
 * fixed rate is checked against (TermAverageAndLinkGuardsDesign sections 5
 * and 6). Every figure here is the rate reference's own, read live: the
 * term average and the two averages it is built from
 * (`RateReferenceReads.termAverage`), the reference's held and unusual
 * states, the 24-hour, 30-day and 90-day averages the prompt names
 * (`RateReference.averaged`), and the band verdict the protocol applies to
 * the rate when it is written (`RateLinkFacet.rateWarnings`, the read half
 * of `checkRateWrite`), so the page never computes a band it could get
 * wrong.
 *
 * It is called an average, never a guide, a recommendation or an expected
 * rate. When the reference is missing, held, unusual or has no average,
 * that is said and no figure is shown. The band never blocks: outside it,
 * the protocol asks for the creator's acknowledgement, which the review
 * sets only after a second confirmation.
 */
import type { Abi, PublicClient } from 'viem';
import { RateLinkFacetABI, RateReferenceABI, RateReferenceReadsABI } from '@vaipakam/contracts/abis';

type Hex = `0x${string}`;

const LINK = RateLinkFacetABI as Abi;
const REFERENCE = RateReferenceABI as Abi;
const READS = RateReferenceReadsABI as Abi;
const ZERO = '0x0000000000000000000000000000000000000000';

/** One basis point of annual rate at the reference's 1e18 scale. */
const BPS_1E18 = 10n ** 14n;
const HOUR = 3_600n;
const DAY = 86_400n;

/** The protocol's warning bits (`RateLinkFacet.WARN_FAR_ABOVE` / `_BELOW`). */
export const WARN_FAR_ABOVE = 1 << 1;
export const WARN_FAR_BELOW = 1 << 2;

/** The reference's unusual state (`IRateReference.Unusual`). */
const UNUSUAL_UNUSUAL = 2;

/** A reference figure, in whole basis points of annual rate, cut down
 *  (the protocol states its average to the basis point the same way). */
export function bpsOf1e18(v: bigint): bigint {
  return v / BPS_1E18;
}

/** An average as the reference reports it: a figure, or "not available". */
export type Averaged = { kind: 'value'; bps: bigint } | { kind: 'none' };

/**
 * The term average for one asset and term, as the page shows it.
 * - `no-reference`: this network's protocol names no rate reference.
 * - `no-series`: the reference keeps no series for this asset.
 * - `held`: the reference is holding its last value (its sources disagree
 *   or failed); no figure is shown.
 * - `stale`: the reference has not been updated for longer than its
 *   staleness limit; no figure is shown.
 * - `unusual`: the 24-hour average is far from the 30-day one; no figure.
 * - `unavailable`: an average the figure needs is not available yet.
 * - `average`: the figure, the 24-hour average, the long average and its
 *   window, and the weight on the 24-hour average for this term.
 */
export type TermAverageView =
  | { kind: 'no-reference' }
  | { kind: 'no-series' }
  | { kind: 'held' }
  | { kind: 'stale' }
  | { kind: 'unusual' }
  | { kind: 'unavailable' }
  | { kind: 'average'; termBps: bigint; dayBps: bigint; longBps: bigint | null; longWindowDays: number | null; weightBps: number };

interface TermAverageRaw {
  available: boolean;
  rate1e18: bigint;
  average24h: bigint;
  averageLong: bigint;
  longWindow: bigint;
  weightBps: number;
}

interface StatusRaw {
  seriesId: number;
  holding: boolean;
  stale: boolean;
}

/** The reference's reads contract, or null when the protocol names no
 *  reference. */
export async function readReferenceReads(client: PublicClient, diamond: Hex): Promise<{ reference: Hex; reads: Hex } | null> {
  const reference = (await client.readContract({ address: diamond, abi: LINK, functionName: 'getRateReference' })) as Hex;
  if (reference.toLowerCase() === ZERO) return null;
  const reads = (await client.readContract({ address: reference, abi: REFERENCE, functionName: 'READS' })) as Hex;
  return { reference, reads };
}

/** Turns the reference's three reads into the view (pure, for tests). */
export function termAverageView(status: StatusRaw, unusual: number, ta: TermAverageRaw): TermAverageView {
  if (status.seriesId === 0) return { kind: 'no-series' };
  if (status.holding) return { kind: 'held' };
  if (status.stale) return { kind: 'stale' };
  if (unusual === UNUSUAL_UNUSUAL) return { kind: 'unusual' };
  if (!ta.available) return { kind: 'unavailable' };
  const long = ta.longWindow > 0n;
  return {
    kind: 'average',
    termBps: bpsOf1e18(ta.rate1e18),
    dayBps: bpsOf1e18(ta.average24h),
    longBps: long ? bpsOf1e18(ta.averageLong) : null,
    longWindowDays: long ? Number(ta.longWindow / DAY) : null,
    weightBps: Number(ta.weightBps),
  };
}

/** The term average for `asset` over `termDays`, read live. */
export async function readTermAverage(client: PublicClient, diamond: Hex, asset: Hex, termDays: bigint): Promise<TermAverageView> {
  const ref = await readReferenceReads(client, diamond);
  if (ref === null) return { kind: 'no-reference' };
  const [status, unusual, ta] = await Promise.all([
    client.readContract({ address: ref.reads, abi: READS, functionName: 'status', args: [asset] }) as Promise<StatusRaw>,
    client.readContract({ address: ref.reads, abi: READS, functionName: 'unusual', args: [asset] }) as Promise<number>,
    client.readContract({ address: ref.reads, abi: READS, functionName: 'termAverage', args: [asset, termDays] }) as Promise<TermAverageRaw>,
  ]);
  return termAverageView(status, Number(unusual), ta);
}

/** The three averages the second confirmation names: 24 hours, 30 days,
 *  90 days. One the reference cannot give is "not available", never 0. */
export interface WindowAverages {
  day: Averaged;
  month: Averaged;
  quarter: Averaged;
}

async function averaged(client: PublicClient, reference: Hex, asset: Hex, window: bigint): Promise<Averaged> {
  const [ok, value] = (await client.readContract({ address: reference, abi: REFERENCE, functionName: 'averaged', args: [asset, window] })) as readonly [boolean, bigint, number];
  return ok ? { kind: 'value', bps: bpsOf1e18(value) } : { kind: 'none' };
}

export async function readWindowAverages(client: PublicClient, diamond: Hex, asset: Hex): Promise<WindowAverages | null> {
  const ref = await readReferenceReads(client, diamond);
  if (ref === null) return null;
  const [day, month, quarter] = await Promise.all([
    averaged(client, ref.reference, asset, 24n * HOUR),
    averaged(client, ref.reference, asset, 30n * DAY),
    averaged(client, ref.reference, asset, 90n * DAY),
  ]);
  return { day, month, quarter };
}

/**
 * A fixed rate against the warning band, as the protocol answers it.
 * - `no-band`: the term average is unavailable, so there is no band and no
 *   acknowledgement is asked for.
 * - `inside`: within the band.
 * - `outside`: far above or far below the average for this term; the
 *   protocol refuses the write unless it carries the acknowledgement.
 */
export type BandVerdict =
  | { kind: 'no-band' }
  | { kind: 'inside'; averageBps: bigint }
  | { kind: 'outside'; above: boolean; averageBps: bigint; distanceBps: bigint };

interface BandRaw {
  available: boolean;
  termAverage1e18: bigint;
  outside: boolean;
  above: boolean;
  distanceBps: bigint;
}

/** Turns `rateWarnings` into the verdict (pure, for tests). The warning
 *  bits are the protocol's answer; the band's own fields say by how much. */
export function bandVerdict(warnings: number, band: BandRaw): BandVerdict {
  if (!band.available) return { kind: 'no-band' };
  const averageBps = bpsOf1e18(band.termAverage1e18);
  if ((warnings & (WARN_FAR_ABOVE | WARN_FAR_BELOW)) === 0) return { kind: 'inside', averageBps };
  return { kind: 'outside', above: (warnings & WARN_FAR_ABOVE) !== 0, averageBps, distanceBps: band.distanceBps };
}

/** The band verdict on `rateBps` for a loan of `termDays` lending `asset`,
 *  from the same view the protocol's write check reads. */
export async function readBandVerdict(client: PublicClient, diamond: Hex, asset: Hex, termDays: bigint, rateBps: bigint): Promise<BandVerdict> {
  const [warnings, band] = (await client.readContract({ address: diamond, abi: LINK, functionName: 'rateWarnings', args: [asset, termDays, rateBps] })) as readonly [number, BandRaw];
  return bandVerdict(Number(warnings), band);
}

/** The protocol's refusal of a rate outside the band:
 *  `RateFarFromTermAverage(asset, termDays, rateBps, averageBps, above)`.
 *  Read back as a verdict when a dry run meets it (a band that moved
 *  between the read and the dry run, or a band read that failed). */
export const RATE_FAR_ERROR = 'RateFarFromTermAverage';

export function bandFromRefusal(args: readonly unknown[] | null | undefined): BandVerdict | null {
  if (!args || args.length < 5) return null;
  const [, , rate, average, above] = args;
  if (typeof rate !== 'bigint' || typeof average !== 'bigint' || typeof above !== 'boolean') return null;
  return { kind: 'outside', above, averageBps: average, distanceBps: rate > average ? rate - average : average - rate };
}

/**
 * The rate the band checks on an offer (the design thread's ruling of
 * 2026-11-19, `RateLinkFacet.offerCheckedRate`): a lender's floor, a
 * borrower's ceiling, the one rate when the ceiling is not set. NFT
 * rentals are not checked (their rate is a daily fee).
 */
export function offerCheckedRate(p: { offerType: number; interestRateBps: bigint; interestRateBpsMax: bigint }, lenderType: number): bigint {
  if (p.offerType === lenderType) return p.interestRateBps;
  return p.interestRateBpsMax === 0n ? p.interestRateBps : p.interestRateBpsMax;
}

/** #3751 — one term of the curve: its length and the reference's answer. */
export interface TermCurvePoint {
  days: number;
  view: TermAverageView;
}

/**
 * The term average at each of `terms`, read live from the rate reference in
 * one go: the reference and its reads contract once, the asset's state once,
 * then `termAverage` per term. Every point carries its own view, so a term
 * the reference cannot answer is stated as such beside one it can.
 */
export type TermCurve = { kind: 'no-reference' } | { kind: 'points'; points: TermCurvePoint[] };

export async function readTermCurve(client: PublicClient, diamond: Hex, asset: Hex, terms: readonly number[]): Promise<TermCurve> {
  const ref = await readReferenceReads(client, diamond);
  if (ref === null) return { kind: 'no-reference' };
  const [status, unusual, ...averages] = await Promise.all([
    client.readContract({ address: ref.reads, abi: READS, functionName: 'status', args: [asset] }) as Promise<StatusRaw>,
    client.readContract({ address: ref.reads, abi: READS, functionName: 'unusual', args: [asset] }) as Promise<number>,
    ...terms.map((d) => client.readContract({ address: ref.reads, abi: READS, functionName: 'termAverage', args: [asset, BigInt(d)] }) as Promise<TermAverageRaw>),
  ]);
  return { kind: 'points', points: terms.map((days, i) => ({ days, view: termAverageView(status as StatusRaw, Number(unusual), averages[i] as TermAverageRaw) })) };
}
