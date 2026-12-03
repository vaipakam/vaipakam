/**
 * outsideTierSources.ts — the optional outside market-data checks on an
 * asset at the top confidence tier, and the record of whether each source
 * still answers.
 *
 * Owner decision 2026-11-29 (approved confidence-tier rule, rule 6). Outside
 * data never raises a tier. Each source has its own switch and key
 * (`marketDataSources.ts`, #4077). While a source is on:
 *   - a clear answer against the asset holds it one step below the top tier,
 *     at once;
 *   - a failed or missing answer raises nothing and lowers nothing;
 *   - a source with no clear answer for {@link SILENT_AFTER_SEC} in a row
 *     counts as off: each run says so and the operator is alerted;
 *   - no outside answer ever raises a tier.
 *
 * What a clear answer is, per source (both read only on the networks they
 * map; on any other network the source is not asked):
 *
 *   DeFiLlama — the asset is, or is not, enabled as collateral on a curated
 *     lending venue on this chain: a `/pools` row for Aave v3 or Compound v3
 *     carrying the asset with TVL at least `LIQ_TIER3_MIN_TVL_USD` (default
 *     $10M), whose `/lendBorrow` row (joined on the pool id) has a
 *     loan-to-value above zero. Against = both responses read and no such
 *     row. A supply-only pool (LTV 0) and a pool with no lendBorrow row are
 *     not listings. Morpho Blue does not count (anyone can make a market for
 *     any collateral), nor does `morpho-aave-v3` (a mirror of Aave v3).
 *   CoinGecko — `/coins/{platform}/contract/{address}`. Against = the
 *     response reads and both the circulating market cap is under
 *     `LIQ_TIER3_MIN_MCAP_USD` (default $1B) and the 24h volume is under
 *     `LIQ_TIER3_MIN_VOL_USD` (default $50M), or the source answers 404 (it
 *     lists no such token on this network).
 * Every other outcome (a network error, a 429 or 5xx, a body without the
 * figures) is no answer.
 */
import type { Address } from 'viem';
import type { Env, KeeperD1 } from './env';
import { MARKET_DATA_SETTINGS, sourceEndpoint, type SourceEndpoint } from './marketDataSources';
import { sendOpsAlert } from './opsAlert';
import { redactedError } from '@vaipakam/lib/errorDescription';

/** The sources this check reads, in the order a run reports them. */
export const OUTSIDE_TIER_SOURCES = ['defillama', 'coingecko'] as const;
export type OutsideTierSource = (typeof OUTSIDE_TIER_SOURCES)[number];

/** A source with no clear answer for this long counts as off (7 days). */
export const SILENT_AFTER_SEC = 7 * 86_400;

/** One source's reading for one asset. */
export interface OutsideReading {
  readonly source: OutsideTierSource;
  /** False when the source is off, refused, or does not map this network. */
  readonly asked: boolean;
  /** 'for' / 'against' = a clear answer; 'none' = failed or missing. */
  readonly answer: 'for' | 'against' | 'none';
  /** A short reason, naming no key. */
  readonly detail: string;
}

/** The sources answering against the asset (they hold it below the top). */
export function holdingSources(readings: readonly OutsideReading[]): OutsideTierSource[] {
  return readings.filter((r) => r.asked && r.answer === 'against').map((r) => r.source);
}

function parsePosInt(v: string | undefined, dflt: number): number {
  if (!v) return dflt;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : dflt;
}

// ─── DeFiLlama: collateral listing on a curated venue ─────────────────────

/** One curated-venue pool: the `/pools` row joined to its `/lendBorrow` row. */
export interface CollateralPool {
  project: string;
  chain: string;
  tvlUsd: number;
  /** Lowercased 0x addresses. */
  underlyingTokens: string[];
  /** The venue's loan-to-value for this pool, as a fraction; 0 = not usable
   *  as collateral. */
  ltv: number;
}

/** A successful read is kept an hour (listing decisions move on days); a
 *  failed one (an HTTP error, a thrown read, or a 200 whose body is not the
 *  documented shape) ten minutes, so one outage does not refetch per asset. */
const ANSWER_TTL_MS = 60 * 60 * 1000;
const FAILURE_TTL_MS = 10 * 60 * 1000;

/** Only the joined rows are kept (the two responses run to tens of MB). */
let collateralPoolsCache: { pools: CollateralPool[] | null; why: string; fetchedAt: number } | null = null;

/** DeFiLlama display chain names for the networks it is asked about. Verify
 *  additions against https://api.llama.fi/chains. */
const LLAMA_CHAIN_NAMES: Record<number, string> = {
  1: 'Ethereum',
  10: 'Optimism',
  56: 'BSC',
  1101: 'Polygon zkEVM',
  8453: 'Base',
  42161: 'Arbitrum',
};

const TIER3_COLLATERAL_VENUES: ReadonlySet<string> = new Set(['aave-v3', 'compound-v3']);

/** What is wrong with the shape of DeFiLlama's two responses, or null when
 *  both are the shapes it documents: `/pools` an object whose `data` is an
 *  array (and whose `status`, when present, is 'success'), `/lendBorrow` an
 *  array. An HTTP 200 carrying an error object is NOT an empty pool list. */
export function collateralEnvelopeProblem(poolsBody: unknown, lendBorrowBody: unknown): string | null {
  const body = poolsBody !== null && typeof poolsBody === 'object' ? (poolsBody as Record<string, unknown>) : null;
  if (body === null) return 'pools body is not an object';
  if ('status' in body && body.status !== 'success') return 'pools status is not success';
  if (!Array.isArray(body.data)) return 'pools data is not a list';
  if (!Array.isArray(lendBorrowBody)) return 'lendBorrow body is not a list';
  return null;
}

/** Join DeFiLlama's `/pools` and `/lendBorrow` responses into curated-venue
 *  rows, or null when either response is not the documented shape
 *  (`collateralEnvelopeProblem`): a malformed envelope is missing evidence,
 *  never an empty list, which would read as "listed nowhere". Within a
 *  well-formed envelope a row is kept only when every field it needs is
 *  present and well-typed; a pool with no lendBorrow row has no stated LTV and
 *  is dropped. */
export function joinCollateralPools(poolsBody: unknown, lendBorrowBody: unknown): CollateralPool[] | null {
  if (collateralEnvelopeProblem(poolsBody, lendBorrowBody) !== null) return null;
  const ltvByPool = new Map<string, number>();
  for (const r of lendBorrowBody as Record<string, unknown>[]) {
    if (typeof r?.pool === 'string' && typeof r.ltv === 'number' && Number.isFinite(r.ltv)) {
      ltvByPool.set(r.pool, r.ltv);
    }
  }
  const chains = new Set(Object.values(LLAMA_CHAIN_NAMES));
  const data = (poolsBody as { data: unknown[] }).data;
  const out: CollateralPool[] = [];
  for (const r of data as Record<string, unknown>[]) {
    if (typeof r?.project !== 'string' || !TIER3_COLLATERAL_VENUES.has(r.project)) continue;
    if (typeof r.chain !== 'string' || !chains.has(r.chain)) continue;
    if (typeof r.pool !== 'string' || typeof r.tvlUsd !== 'number') continue;
    if (!Array.isArray(r.underlyingTokens)) continue;
    const ltv = ltvByPool.get(r.pool);
    if (ltv === undefined) continue;
    out.push({
      project: r.project,
      chain: r.chain,
      tvlUsd: r.tvlUsd,
      underlyingTokens: (r.underlyingTokens as unknown[])
        .filter((t): t is string => typeof t === 'string')
        .map((t) => t.toLowerCase()),
      ltv,
    });
  }
  return out;
}

/** A curated venue on this chain lists the asset with enough TVL AND enables
 *  it as collateral. */
export function collateralListed(
  pools: readonly CollateralPool[],
  chainName: string,
  asset: string,
  minTvlUsd: number,
): boolean {
  const target = asset.toLowerCase();
  return pools.some(
    (p) =>
      TIER3_COLLATERAL_VENUES.has(p.project) &&
      p.chain === chainName &&
      p.tvlUsd >= minTvlUsd &&
      p.ltv > 0 &&
      p.underlyingTokens.includes(target),
  );
}

async function collateralPools(llama: SourceEndpoint): Promise<{ pools: CollateralPool[] | null; why: string }> {
  const now = Date.now();
  const c = collateralPoolsCache;
  if (c && now - c.fetchedAt < (c.pools ? ANSWER_TTL_MS : FAILURE_TTL_MS)) return c;
  let out: { pools: CollateralPool[] | null; why: string };
  try {
    const [poolsRes, lbRes] = await Promise.all([
      fetch(llama.url('/pools'), { headers: llama.headers }),
      fetch(llama.url('/lendBorrow'), { headers: llama.headers }),
    ]);
    if (!poolsRes.ok || !lbRes.ok) {
      out = { pools: null, why: `pools ${poolsRes.status}, lendBorrow ${lbRes.status}` };
    } else {
      const [poolsBody, lbBody] = [await poolsRes.json(), await lbRes.json()];
      const problem = collateralEnvelopeProblem(poolsBody, lbBody);
      // A malformed envelope is a failed read: no answer, kept only for the
      // failure TTL like an HTTP error, never the hour a real answer gets.
      out = problem ? { pools: null, why: `malformed response (${problem})` } : { pools: joinCollateralPools(poolsBody, lbBody), why: 'read' };
    }
  } catch (err) {
    out = { pools: null, why: llama.scrub(redactedError(err, { stack: false })).slice(0, 200) };
  }
  collateralPoolsCache = { ...out, fetchedAt: now };
  return out;
}

async function readDefiLlama(env: Env, chainId: number, asset: Address): Promise<OutsideReading> {
  const source = 'defillama' as const;
  const chainName = LLAMA_CHAIN_NAMES[chainId];
  const llama = sourceEndpoint(env, source);
  if (!('endpoint' in llama)) return { source, asked: false, answer: 'none', detail: llama.why };
  if (!chainName) return { source, asked: false, answer: 'none', detail: 'network not mapped' };
  const { pools, why } = await collateralPools(llama.endpoint);
  if (pools === null) return { source, asked: true, answer: 'none', detail: `no answer (${why})` };
  const minTvl = parsePosInt(env.LIQ_TIER3_MIN_TVL_USD, 10_000_000);
  return collateralListed(pools, chainName, asset, minTvl)
    ? { source, asked: true, answer: 'for', detail: 'collateral on a curated venue' }
    : { source, asked: true, answer: 'against', detail: 'not collateral on a curated venue' };
}

// ─── CoinGecko: market cap and 24h volume ─────────────────────────────────

const COINGECKO_PLATFORMS: Record<number, string> = {
  1: 'ethereum',
  10: 'optimistic-ethereum',
  56: 'binance-smart-chain',
  1101: 'polygon-zkevm',
  8453: 'base',
  42161: 'arbitrum-one',
};

/** Per-(chain, asset) reading, kept like the DeFiLlama read. */
const coinGeckoCache = new Map<string, { reading: OutsideReading; fetchedAt: number }>();

/** CoinGecko's verdict on a response. Pure; exported for its tests. */
export function coinGeckoAnswer(
  status: number,
  body: unknown,
  minMcapUsd: number,
  minVolUsd: number,
): Pick<OutsideReading, 'answer' | 'detail'> {
  if (status === 404) return { answer: 'against', detail: 'not listed on this network' };
  if (status < 200 || status >= 300) return { answer: 'none', detail: `no answer (status ${status})` };
  const md = (body as { market_data?: { market_cap?: { usd?: unknown }; total_volume?: { usd?: unknown } } } | null)
    ?.market_data;
  const mc = md?.market_cap?.usd;
  const v = md?.total_volume?.usd;
  if (typeof mc !== 'number' || typeof v !== 'number' || !Number.isFinite(mc) || !Number.isFinite(v)) {
    return { answer: 'none', detail: 'no answer (figures missing)' };
  }
  return mc >= minMcapUsd || v >= minVolUsd
    ? { answer: 'for', detail: 'market cap or volume at its threshold' }
    : { answer: 'against', detail: 'market cap and volume both under their thresholds' };
}

async function readCoinGecko(env: Env, chainId: number, asset: Address): Promise<OutsideReading> {
  const source = 'coingecko' as const;
  const platform = COINGECKO_PLATFORMS[chainId];
  const cg = sourceEndpoint(env, source);
  if (!('endpoint' in cg)) return { source, asked: false, answer: 'none', detail: cg.why };
  if (!platform) return { source, asked: false, answer: 'none', detail: 'network not mapped' };
  const key = `${chainId}:${asset.toLowerCase()}`;
  const hit = coinGeckoCache.get(key);
  const now = Date.now();
  if (hit && now - hit.fetchedAt < (hit.reading.answer === 'none' ? FAILURE_TTL_MS : ANSWER_TTL_MS)) {
    return hit.reading;
  }
  let verdict: Pick<OutsideReading, 'answer' | 'detail'>;
  try {
    const res = await fetch(cg.endpoint.url(`/coins/${platform}/contract/${asset.toLowerCase()}`), {
      headers: cg.endpoint.headers,
    });
    let body: unknown = null;
    if (res.ok) {
      try {
        body = await res.json();
      } catch {
        body = null;
      }
    }
    verdict = coinGeckoAnswer(
      res.status,
      body,
      parsePosInt(env.LIQ_TIER3_MIN_MCAP_USD, 1_000_000_000),
      parsePosInt(env.LIQ_TIER3_MIN_VOL_USD, 50_000_000),
    );
  } catch (err) {
    verdict = { answer: 'none', detail: `no answer (${cg.endpoint.scrub(redactedError(err, { stack: false })).slice(0, 200)})` };
  }
  const reading: OutsideReading = { source, asked: true, ...verdict };
  coinGeckoCache.set(key, { reading, fetchedAt: now });
  return reading;
}

/** Every outside source's reading for one asset, in report order. */
export async function readOutsideSources(env: Env, chainId: number, asset: Address): Promise<OutsideReading[]> {
  return Promise.all([readDefiLlama(env, chainId, asset), readCoinGecko(env, chainId, asset)]);
}

// ─── Silence: a source with no clear answer for 7 days counts as off ──────

/** One run's asks per source. */
export type SourceTally = Record<OutsideTierSource, { asked: number; answered: number }>;

export function newSourceTally(): SourceTally {
  return { defillama: { asked: 0, answered: 0 }, coingecko: { asked: 0, answered: 0 } };
}

export function tallyReadings(tally: SourceTally, readings: readonly OutsideReading[]): void {
  for (const r of readings) {
    if (!r.asked) continue;
    tally[r.source].asked += 1;
    if (r.answer !== 'none') tally[r.source].answered += 1;
  }
}

export interface SourceAnswerRow {
  source: OutsideTierSource;
  last_answer_ts: number | null;
  silent_since_ts: number | null;
}

/** The record after a run. Pure: an answer clears the silence; asks with no
 *  answer start it (or keep it); a run that asked nothing changes nothing. */
export function nextSourceAnswer(
  prev: SourceAnswerRow,
  tally: { asked: number; answered: number },
  nowSec: number,
): SourceAnswerRow {
  if (tally.answered > 0) return { ...prev, last_answer_ts: nowSec, silent_since_ts: null };
  if (tally.asked > 0) return { ...prev, silent_since_ts: prev.silent_since_ts ?? nowSec };
  return prev;
}

/** Whether a source counts as off for silence now. Pure. */
export function countsAsOff(row: SourceAnswerRow, nowSec: number): boolean {
  return row.silent_since_ts !== null && nowSec - row.silent_since_ts >= SILENT_AFTER_SEC;
}

async function getSourceAnswer(db: KeeperD1, source: OutsideTierSource): Promise<SourceAnswerRow> {
  const row = await db
    .prepare(`SELECT source, last_answer_ts, silent_since_ts FROM keeper_market_source_answer WHERE source = ?1`)
    .bind(source)
    .first<SourceAnswerRow>();
  return row ?? { source, last_answer_ts: null, silent_since_ts: null };
}

async function putSourceAnswer(db: KeeperD1, row: SourceAnswerRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO keeper_market_source_answer (source, last_answer_ts, silent_since_ts) VALUES (?1, ?2, ?3)
       ON CONFLICT(source) DO UPDATE SET
         last_answer_ts = excluded.last_answer_ts,
         silent_since_ts = excluded.silent_since_ts`,
    )
    .bind(row.source, row.last_answer_ts, row.silent_since_ts)
    .run();
}

/**
 * Record this run's asks, then say for each source whether it counts as off
 * for silence. A silent source is named in the run log every run and the
 * operator is alerted at most once a day while it stays silent. Returns the
 * line, or null when no source counts as off. Never throws.
 */
export async function recordSourceAnswers(env: Env, tally: SourceTally, nowSec: number): Promise<string | null> {
  const silent: string[] = [];
  for (const source of OUTSIDE_TIER_SOURCES) {
    try {
      const prev = await getSourceAnswer(env.KEEPER_DB, source);
      const next = nextSourceAnswer(prev, tally[source], nowSec);
      if (next !== prev) await putSourceAnswer(env.KEEPER_DB, next);
      if (countsAsOff(next, nowSec)) {
        const days = Math.floor((nowSec - (next.silent_since_ts as number)) / 86_400);
        silent.push(`${MARKET_DATA_SETTINGS[source].name} counts as off: no clear answer for ${days} days`);
      }
    } catch (err) {
      console.error(
        `[keeper] liq-confidence: the answer record for ${source} could not be kept: ${redactedError(err, { stack: false }).slice(0, 200)}`,
      );
    }
  }
  if (silent.length === 0) return null;
  const line = `[keeper] liq-confidence: ${silent.join('; ')} (it holds no tier back while silent)`;
  console.log(line);
  await sendOpsAlert(env, 'liq-confidence-source-silent', line.replace('[keeper] ', ''), 86_400, nowSec);
  return line;
}
