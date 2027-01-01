/**
 * pairRuleCheck.ts: is the pair rule (`pairRule.ts`) still the contract's?
 *
 * The rule leaves pairs out without asking the chain, so if the contract ever
 * allowed a pair the rule refuses, nothing in the matching run would show it.
 * So every CHECK_EVERY_MS a few refused pairs are put to the chain anyway, drawn
 * at random from the whole book each time, and as many of the rule's reasons as
 * the draw has.
 *
 * The two offers, the block's time and the preview are read in ONE request, so
 * the rule is judged on exactly what the chain answered about. If the chain
 * says yes where the rule says never, the rule is switched off on that network
 * for as long as this process runs (the walks then use the term rule alone, as
 * before it existed) and the operator is told. No answer proves nothing: the
 * check is made again next run.
 */
import type { Abi } from 'viem';
import { settledRead } from './batchRead';
import { clearOpsAlert } from './db';
import type { Env } from './env';
import type { KeeperContext } from './keeper';
import type { OfferLite } from './matcher';
import { MULTICALL3_ADDRESS } from './multicall3';
import { liftOffer } from './offerBook';
import { sendOpsAlert } from './opsAlert';
import { neverMatches, type NeverReason } from './pairRule';

export const CHECK_EVERY_MS = 15 * 60_000;
/** Pairs per check: one request. */
export const CHECK_PAIRS = 25;
/** Pairs drawn for the sample. */
const LOOK_AT = 5_000;
const ALERT_EVERY_SEC = 24 * 3600;
const MATCH_OK = 0;

const BLOCK_TIME_ABI = [
  { type: 'function', name: 'getCurrentBlockTimestamp', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
] as const satisfies Abi;

interface State {
  readonly diamond: string;
  nextAt: number;
  off: boolean;
  /** This process has cleared an alert an earlier one may have left. */
  cleared: boolean;
}
const states = new Map<number, State>();

/** Forget every check (tests). */
export function resetPairRuleChecks(): void {
  states.clear();
}

function stateOf(chainId: number, diamond: string): State {
  let s = states.get(chainId);
  if (s === undefined || s.diamond !== diamond.toLowerCase()) {
    s = { diamond: diamond.toLowerCase(), nextAt: 0, off: false, cleared: false };
    states.set(chainId, s);
  }
  return s;
}

/** Whether the rule may be used on this network. */
export function pairRuleTrusted(chainId: number, diamond: string): boolean {
  return !stateOf(chainId, diamond).off;
}

/** The book's offers by bucket, as `partitionByBucket` gives them. */
export interface PairBook {
  readonly lenders: ReadonlyMap<string, readonly OfferLite[]>;
  readonly borrowers: ReadonlyMap<string, readonly OfferLite[]>;
}

/**
 * LOOK_AT pairs of the book at random, each of two wallets in one bucket. Every
 * pair can come up at every check, so none stays unchecked because of its place
 * in a book too large to look through. Buckets are drawn evenly, so a full one
 * does not push out a small one. A pair may come up twice.
 */
export function* drawnPairs(
  { lenders, borrowers }: PairBook,
  random: () => number = Math.random,
): Generator<readonly [OfferLite, OfferLite]> {
  const buckets = [...lenders].flatMap(([key, ls]) => {
    const bs = borrowers.get(key) ?? [];
    return ls.length > 0 && bs.length > 0 ? [[ls, bs] as const] : [];
  });
  if (buckets.length === 0) return;
  const one = <X>(xs: readonly X[]): X => xs[Math.floor(random() * xs.length)];
  for (let i = 0; i < LOOK_AT; i += 1) {
    const [ls, bs] = one(buckets);
    const [L, B] = [one(ls), one(bs)];
    if (L.creator.toLowerCase() !== B.creator.toLowerCase()) yield [L, B];
  }
}

/** Up to CHECK_PAIRS different ones of `pairs` that the rule refuses, taking its reasons in
 *  turn. Pure. */
export function refusedSample(
  pairs: Iterable<readonly [OfferLite, OfferLite]>,
  nowSec: number,
): (readonly [OfferLite, OfferLite])[] {
  const by = new Map<NeverReason, (readonly [OfferLite, OfferLite])[]>();
  const seen = new Set<string>();
  for (const pair of pairs) {
    const key = `${pair[0].id}:${pair[1].id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const why = neverMatches(pair[0], pair[1], nowSec);
    if (why === null) continue;
    const list = by.get(why) ?? [];
    if (list.length < CHECK_PAIRS) by.set(why, [...list, pair]);
  }
  const out: (readonly [OfferLite, OfferLite])[] = [];
  for (let i = 0; i < CHECK_PAIRS; i += 1) {
    for (const list of by.values()) if (i < list.length && out.length < CHECK_PAIRS) out.push(list[i]);
  }
  return out;
}

/** Makes the check when it is due. Never throws, and takes one request. */
export async function checkPairRule(
  env: Env,
  ctx: Pick<KeeperContext, 'client' | 'diamond' | 'chainId'>,
  book: PairBook,
  /** The read of offer `id`, and the preview of a pair, as the walks make them. */
  calls: { offer(id: bigint): unknown; preview(lenderId: bigint, borrowerId: bigint): unknown },
  deadlineMs: number,
): Promise<void> {
  const s = stateOf(ctx.chainId, ctx.diamond);
  const now = Date.now();
  if (s.off || now < s.nextAt || now >= deadlineMs) return;
  const sample = refusedSample(drawnPairs(book), Math.floor(now / 1000));
  if (sample.length === 0) return;
  let read: Awaited<ReturnType<typeof settledRead>>;
  try {
    read = await settledRead(
      ctx.client,
      [
        { address: MULTICALL3_ADDRESS, abi: BLOCK_TIME_ABI, functionName: 'getCurrentBlockTimestamp' },
        ...sample.flatMap(([L, B]) => [calls.offer(L.id), calls.offer(B.id), calls.preview(L.id, B.id)]),
      ],
      `matcher chain=${ctx.chainId} pair rule check`,
      deadlineMs,
    );
  } catch {
    return;
  }
  const time = read[0]?.status === 'success' ? Number(read[0].result) : null;
  if (time === null) return;
  let answered = 0;
  const wrong: string[] = [];
  sample.forEach((_pair, i) => {
    const [l, b, p] = read.slice(1 + 3 * i, 4 + 3 * i);
    if (l?.status !== 'success' || b?.status !== 'success' || p?.status !== 'success') return;
    answered += 1;
    if (Number((p.result as Record<string, unknown>)['errorCode']) !== MATCH_OK) return;
    const [L, B] = [l, b].map((r) => liftOffer(r.result as Record<string, unknown>, BigInt(time)));
    const why = neverMatches(L, B, time);
    if (why !== null) wrong.push(`offers ${L.id} and ${B.id} (${why})`);
  });
  if (answered === 0) return;
  s.nextAt = now + CHECK_EVERY_MS;
  const key = `matcher-pair-rule:${ctx.chainId}`;
  if (wrong.length === 0) {
    if (s.cleared) return;
    try {
      await clearOpsAlert(env.KEEPER_DB, key);
      s.cleared = true;
    } catch {
      // Tried again at the next check.
    }
    return;
  }
  s.off = true;
  const text =
    `Matcher on chain ${ctx.chainId}: the keeper's own rule for offers that can never match disagrees with the contract. ` +
    `The contract would match ${wrong.join('; ')}. The rule is off on this network until the keeper restarts; every pair is asked of the chain. ` +
    `Compare pairRule.ts with the contract's match rules before restarting.`;
  console.error(`[matcher] ${text}`);
  await sendOpsAlert(env, key, text, ALERT_EVERY_SEC, Math.floor(now / 1000), ctx.chainId);
}
