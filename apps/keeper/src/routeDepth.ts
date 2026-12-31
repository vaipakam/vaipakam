/**
 * routeDepth.ts: how large a sale of an asset the platform's sale routes take
 * at a fair price, asked in the order that costs least (#1896).
 *
 * The answer is a step of the confidence tier: the largest of its four test
 * sizes that some route sells within the allowed slippage, provided the
 * smallest clears too (`measuredStep`). So one good price at the largest size
 * settles it, and {@link settleStep} asks in this order:
 *
 *   1. the largest and the smallest size at the trading pools, one request;
 *   2. what is still missing at the outside sale services;
 *   3. the next smaller size, the same way.
 *
 * It stops at the first answer that decides. THE STEP IS THE ONE EVERY QUESTION
 * TOGETHER WOULD GIVE, on the same answers (`test/routeDepth.test.ts` compares
 * the two over all kinds of answers, silence included): a size nobody quoted
 * does not clear, and a run in which nobody quoted at any size is no evidence,
 * `null`, not a zero.
 */
import type { Address, PublicClient } from 'viem';
import {
  quoteUniV3Tier,
  UNIV3_GET_POOL_ABI,
  UNIV3_VENUES,
  uniV3QuoteCall,
  uniV3QuoterFactory,
} from '@vaipakam/lib/swapRoutes';
import { batchedRead, type BatchResult } from './batchRead';
import { measuredStep } from './tierEvidence';

/** What one size's routes said: whether any quoted, and the lowest slippage in
 *  basis points among them (`-1n` when none could be compared). */
export interface SizeAnswer {
  readonly quoted: boolean;
  readonly best: bigint;
}

export const NO_QUOTE: SizeAnswer = { quoted: false, best: -1n };

/** The better of two answers for one size. */
export function betterOf(a: SizeAnswer, b: SizeAnswer): SizeAnswer {
  const best = a.best === -1n ? b.best : b.best === -1n || a.best < b.best ? a.best : b.best;
  return { quoted: a.quoted || b.quoted, best };
}

/** The two kinds of route, each asked for a size by its index (0 the smallest,
 *  3 the largest). */
export interface DepthRoutes {
  /** The trading pools, any number of sizes in one request; answers in order. */
  pools(sizes: readonly number[]): Promise<SizeAnswer[]>;
  /** The outside sale services, one size; may stop at the first quote that
   *  `clears`. */
  outside(size: number, clears: (a: SizeAnswer) => boolean): Promise<SizeAnswer>;
}

const FLOOR = 0;
const TOP = 3;

/** The step the routes clear, 0..3; null when nobody quoted at any size. */
export async function settleStep(routes: DepthRoutes, slippageBps: bigint): Promise<number | null> {
  const answers: SizeAnswer[] = [NO_QUOTE, NO_QUOTE, NO_QUOTE, NO_QUOTE];
  const clears = (a: SizeAnswer): boolean => a.best !== -1n && a.best <= slippageBps;
  const askPools = async (sizes: readonly number[]): Promise<void> => {
    const got = await routes.pools(sizes);
    sizes.forEach((size, i) => (answers[size] = betterOf(answers[size], got[i] ?? NO_QUOTE)));
  };
  const askOutside = async (size: number): Promise<void> => {
    if (!clears(answers[size])) answers[size] = betterOf(answers[size], await routes.outside(size, clears));
  };

  await askPools([TOP, FLOOR]);
  await askOutside(FLOOR);
  if (clears(answers[FLOOR])) {
    await askOutside(TOP);
    if (!clears(answers[TOP])) {
      // Size 1 is not asked: with the smallest clear, the step is 1 at least,
      // whatever size 1 brings.
      await askPools([2]);
      await askOutside(2);
    }
    return measuredStep(answers.map((a) => a.best), slippageBps);
  }
  // The smallest size does not clear, so the step is 0, unless nobody quoted
  // at any size: then nothing was learned.
  const anyQuote = (): boolean => answers.some((a) => a.quoted);
  if (anyQuote()) return 0;
  await askPools([1, 2]);
  for (const size of [TOP, 2, 1]) {
    if (anyQuote()) return 0;
    // eslint-disable-next-line no-await-in-loop
    await askOutside(size);
  }
  return anyQuote() ? 0 : null;
}

/** The V3 factory behind each network's quoter; fixed in the quoter's code. */
const quoterFactories = new Map<number, Address>();

async function factoryOf(client: PublicClient, chainId: number): Promise<Address | null> {
  const known = quoterFactories.get(chainId);
  if (known !== undefined) return known;
  const factory = await uniV3QuoterFactory(client, chainId).catch(() => null);
  if (factory !== null) quoterFactories.set(chainId, factory);
  return factory;
}

/** Forget the factories (tests). */
export function resetQuoterFactories(): void {
  quoterFactories.clear();
}

/** One sale to price: `amount` of the asset for `buy`. */
export interface PoolSale {
  readonly buy: Address;
  readonly amount: bigint;
}

export interface PoolQuotes {
  /** Each sale's best output over the fee tiers; null when no tier quotes. */
  readonly outputs: (bigint | null)[];
  /** The answers to `beside`, read at the same block as the quotes. */
  readonly beside: BatchResult[];
}

/**
 * Every sale of `sell` in `sales` at every V3 fee tier, in one request, with
 * the reads in `beside` answered at the same block.
 *
 * A quoter that fails inside a large request may have failed for want of a
 * pool, or because the request ran out of gas; the failure looks the same. So
 * the factory is asked, in the same request, whether each pool exists. "No
 * pool" is believed. A failure on a pool that exists, or one the request could
 * not judge, is asked again on its own, where a refusal is a refusal.
 */
export async function quotePools(
  client: PublicClient,
  chainId: number,
  sell: Address,
  sales: readonly PoolSale[],
  beside: readonly unknown[],
): Promise<PoolQuotes> {
  const fees = UNIV3_VENUES[chainId]?.feeTiers ?? [];
  const buys = [...new Set(sales.map((s) => s.buy))];
  const pools = buys.flatMap((buy) => fees.map((fee) => ({ buy, fee })));
  const asks = sales.flatMap((sale, at) => fees.map((fee) => ({ at, sale, fee })));
  const factory = pools.length > 0 ? await factoryOf(client, chainId) : null;
  const saleOf = (s: PoolSale) => ({ sellToken: sell, buyToken: s.buy, sellAmount: s.amount });
  const poolReads =
    factory === null
      ? []
      : pools.map(({ buy, fee }) => ({
          address: factory,
          abi: UNIV3_GET_POOL_ABI,
          functionName: 'getPool',
          args: [sell, buy, fee],
        }));
  const res = await batchedRead(
    client,
    [...beside, ...poolReads, ...asks.map((a) => uniV3QuoteCall(chainId, saleOf(a.sale), a.fee))],
    'route depth',
    undefined,
    'unread',
  );
  const poolAnswers = res.slice(beside.length, beside.length + poolReads.length);
  const quotes = res.slice(beside.length + poolReads.length);
  const noPool = (buy: Address, fee: number): boolean => {
    const r = poolAnswers[pools.findIndex((p) => p.buy === buy && p.fee === fee)];
    return r?.status === 'success' && /^0x0{40}$/.test(String(r.result));
  };
  const outputs: (bigint | null)[] = sales.map(() => null);
  for (const [i, { at, sale, fee }] of asks.entries()) {
    const r = quotes[i];
    let out: bigint | 'none' | 'unanswered';
    if (r?.status === 'success') out = (r.result as readonly [bigint, ...unknown[]])[0];
    else if (noPool(sale.buy, fee)) out = 'none';
    // eslint-disable-next-line no-await-in-loop
    else out = await quoteUniV3Tier(client, chainId, saleOf(sale), fee);
    if (typeof out === 'bigint' && out > 0n && (outputs[at] === null || out > outputs[at]!)) outputs[at] = out;
  }
  return { outputs, beside: res.slice(0, beside.length) };
}

