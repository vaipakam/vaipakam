/**
 * offerBook.ts: a network's open offers, for the matcher.
 *
 * A small book (at most SMALL_BOOK offers) is read whole every run: that is
 * one count, one page and one request for the offers, and nothing is cheaper.
 *
 * A LARGER BOOK IS REMEMBERED. Most offers do not change from one minute to
 * the next, so each run asks the network's log which offers something happened
 * to and reads only those again, with the count of open offers beside them.
 *
 *   - Every log read covers this run's blocks AND the run before's, so each
 *     event is met twice, about a minute apart, and its offer read twice. A
 *     block that was replaced meanwhile, or an answer from a node that was
 *     behind, is put right on the second look.
 *   - A log read that fails moves nothing forward: the next one covers its
 *     blocks too. After two in a row the book is read whole.
 *   - An offer that did not answer is asked again next run.
 *   - The whole book is read again every FULL_READ_MS, when the count of open
 *     offers does not agree with what is kept, when too many blocks or offers
 *     are behind, and for a new Diamond. A whole read that was cut short is
 *     repeated.
 *
 * WHAT IS KEPT NEVER DECIDES A MATCH. Every pair is previewed on the chain
 * before it is sent, and the chain checks it again. A stale entry costs one
 * refused preview, a missing one waits at most FULL_READ_MS.
 *
 * ONLY the matcher uses this. No liquidation, default or repayment may rest on
 * it (`test/offerBook.test.ts`): those read the loans themselves, every run.
 */
import type { Abi, AbiEvent, Address } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { redactedError, summarizeFailure } from '@vaipakam/lib/errorDescription';
import { batchedRead } from './batchRead';
import { termWindow } from './dueBy';
import type { KeeperContext } from './keeper';
import type { OfferLite } from './matcher';
import { pagedWalk } from './rotate';

/** From the combined Diamond ABI, so a function that moves to another facet
 *  cannot leave a read unencodable. */
const BOOK_ABI: Abi = (DIAMOND_ABI_VIEM as Abi).filter(
  (x) =>
    x.type === 'function' &&
    ['getActiveOffersCount', 'getActiveOffersPaginated', 'getOffer', 'getOfferState'].includes(x.name),
);

/** An event input that names an offer, or several. */
const NAMES_OFFER = /offerIds?$/i;

/** Every event of the Diamond that names an offer, whatever it reports. */
export const OFFER_EVENTS: readonly AbiEvent[] = (DIAMOND_ABI_VIEM as Abi).filter(
  (x): x is AbiEvent => x.type === 'event' && x.inputs.some((i) => NAMES_OFFER.test(i.name ?? '')),
);

/** The first log read after a whole read starts this many blocks before it:
 *  the node that listed the offers can be a little behind the one that gave
 *  the block. */
const LAG_BLOCKS = 40n;

/** Pagination size for `getActiveOffersPaginated`. */
const SCAN_PAGE = 200n;
/** `getOffer` calls per `aggregate3`. */
const HYDRATE_CHUNK = 40;
/** A book of at most this many offers is read whole every run. */
export const SMALL_BOOK = HYDRATE_CHUNK;
/** How often a remembered book is read whole again. */
export const FULL_READ_MS = 15 * 60_000;
/** The most blocks one run's log read covers; further behind, the book is read
 *  whole. */
export const MAX_LOG_BLOCKS = 5_000n;
/** More changed offers than this are read with the whole book. */
const MAX_CHANGED = 200;
/** A count that still disagrees this soon after a whole read is not a missed
 *  offer, and does not bring the next one forward. */
const COUNT_REPAIR_MS = 3 * 60_000;

/** `LibMetricsTypes.OfferState`: an offer on the open list is one of these. */
const OFFER_STATE_OPEN = 0;
const OFFER_STATE_EXPIRED = 4;

type RawOffer = Record<string, unknown>;

const optionalBig = (v: unknown): bigint | undefined => (v === undefined ? undefined : BigInt(v as bigint | number));

export function liftOffer(raw: RawOffer, nowSec: bigint = BigInt(Math.floor(Date.now() / 1000))): OfferLite {
  const durationDays = BigInt(raw['durationDays'] as bigint | number);
  // An offer read from a Diamond that predates #4734 carries no due-by date.
  const dueBy = BigInt((raw['dueBy'] as bigint | number | undefined) ?? 0);
  return {
    ...(dueBy === 0n ? {} : { dueBy, termWindow: termWindow({ durationDays, dueBy }, nowSec) }),
    id: BigInt(raw['id'] as bigint | number),
    creator: raw['creator'] as Address,
    offerType: Number(raw['offerType']),
    accepted: Boolean(raw['accepted']),
    assetType: Number(raw['assetType']),
    collateralAssetType: Number(raw['collateralAssetType']),
    lendingAsset: raw['lendingAsset'] as Address,
    collateralAsset: raw['collateralAsset'] as Address,
    durationDays,
    amount: BigInt(raw['amount'] as bigint | number),
    amountMax: BigInt(raw['amountMax'] as bigint | number),
    expiresAt: BigInt((raw['expiresAt'] as bigint | number | undefined) ?? 0),
    amountFilled: BigInt(raw['amountFilled'] as bigint | number),
    interestRateBpsMax: BigInt(raw['interestRateBpsMax'] as bigint | number),
    fillMode: Number(raw['fillMode']),
    useFullTermInterest: Boolean(raw['useFullTermInterest']),
    allowsPartialRepay: Boolean(raw['allowsPartialRepay']),
    createdAt: BigInt((raw['createdAt'] as bigint | number | undefined) ?? 0),
    termsSetAt: BigInt((raw['termsSetAt'] as bigint | number | undefined) ?? 0),
    // An offer read from a Diamond that predates #4475 carries no bound:
    // read it as none, so nothing is skipped on its account.
    minLiquidationLtvBps: Number((raw['minLiquidationLtvBps'] as number | undefined) ?? 0),
    maxLiqDiscountBps: Number((raw['maxLiqDiscountBps'] as number | undefined) ?? 10_000),
    lifecycleFlex: Number((raw['lifecycleFlex'] as number | undefined) ?? 0),
    interestRateBps: optionalBig(raw['interestRateBps']),
    periodicInterestCadence: raw['periodicInterestCadence'] === undefined ? undefined : Number(raw['periodicInterestCadence']),
    allowsPrepayListing: raw['allowsPrepayListing'] === undefined ? undefined : Boolean(raw['allowsPrepayListing']),
    refinanceTargetLoanId: optionalBig(raw['refinanceTargetLoanId']),
    collateralAmount: optionalBig(raw['collateralAmount']),
    collateralAmountMax: optionalBig(raw['collateralAmountMax']),
    collateralAmountFilled: optionalBig(raw['collateralAmountFilled']),
    collateralTokenId: optionalBig(raw['collateralTokenId']),
    collateralQuantity: optionalBig(raw['collateralQuantity']),
  };
}

/** One whole read of the list of open offers. */
interface Listing {
  offers: OfferLite[];
  /** Ids read, repeats included: tells an empty book from offers that all read
   *  as taken. */
  listed: number;
  /** Each offer still open, as the contract returned it. */
  raws: Map<bigint, RawOffer>;
  /** Listed offers that did not answer. */
  unread: bigint[];
  /** Every page of the list was read. */
  whole: boolean;
}

/** The active offers, walked from an offer that moves each run, each page
 *  hydrated before the next is listed, and stopped before the next page once
 *  `stop()` holds (#2572 r8/r9, `runWindow.ts` rules 2 and 3). A slow book
 *  still yields hydrated offers to match, and later runs reach the rest.
 *  Listing every id before hydrating any left a run the cutoff stopped during
 *  listing with ids and nothing to match. */
export async function listActiveOffers(
  ctx: Pick<KeeperContext, 'client' | 'diamond' | 'chainId'>,
  run: number,
  stop: () => boolean,
): Promise<Listing> {
  const out: Listing = { offers: [], listed: 0, raws: new Map(), unread: [], whole: false };
  let total: bigint;
  try {
    total = (await ctx.client.readContract({
      address: ctx.diamond,
      abi: BOOK_ABI,
      functionName: 'getActiveOffersCount',
    })) as bigint;
  } catch (err) {
    console.error(`[matcher] chain=${ctx.chainId} getActiveOffersCount failed: ${summarizeFailure(err, 200)}`);
    return out;
  }
  // An offer id is listed once per run (#2760). The active set is read page by
  // page while it can change underneath (a removal moves another id into the
  // freed slot), so a later page can repeat an id an earlier one returned.
  // Dropping repeats here is what lets the match pass visit each lender ×
  // borrower pair at most once without keeping a set of the pairs it tried.
  const seen = new Set<bigint>();
  for (const { cursor: offset, limit } of pagedWalk(total, SCAN_PAGE, run)) {
    if (stop()) return out;
    let page: readonly bigint[];
    try {
      // eslint-disable-next-line no-await-in-loop
      page = (await ctx.client.readContract({
        address: ctx.diamond,
        abi: BOOK_ABI,
        functionName: 'getActiveOffersPaginated',
        args: [offset, limit],
      })) as readonly bigint[];
    } catch (err) {
      console.error(
        `[matcher] chain=${ctx.chainId} getActiveOffersPaginated offset=${Number(offset)} failed: ${summarizeFailure(err, 200)}`,
      );
      return out;
    }
    out.listed += page.length;
    const fresh = page.filter((id) => !seen.has(id));
    for (const id of fresh) seen.add(id);
    // The page is hydrated whole even if the cutoff passes meanwhile: it is a
    // bounded read, and stopping inside it would leave ids with nothing to
    // match, which is the stall this order exists to prevent.
    // eslint-disable-next-line no-await-in-loop
    await hydrateOffers(ctx, fresh, out);
  }
  out.whole = true;
  return out;
}

async function hydrateOffers(
  ctx: Pick<KeeperContext, 'client' | 'diamond' | 'chainId'>,
  ids: readonly bigint[],
  out: Listing,
): Promise<void> {
  // One `aggregate3` per chunk (#1896). An offer that does not answer is left
  // out alone.
  for (let i = 0; i < ids.length; i += HYDRATE_CHUNK) {
    const chunk = ids.slice(i, i + HYDRATE_CHUNK);
    // eslint-disable-next-line no-await-in-loop
    const results = await batchedRead(
      ctx.client,
      chunk.map((id) => ({
        address: ctx.diamond,
        abi: BOOK_ABI,
        functionName: 'getOffer' as const,
        args: [id] as const,
      })),
      `matcher chain=${ctx.chainId} getOffer ${i}/${ids.length}`,
    );
    results.forEach((r, j) => {
      if (r.status !== 'success') {
        out.unread.push(chunk[j]);
        return;
      }
      const o = liftOffer(r.result as RawOffer);
      if (o.accepted) return;
      out.offers.push(o);
      out.raws.set(chunk[j], r.result as RawOffer);
    });
  }
}

/** An offer as last read, and which reading of it this is. */
interface Kept {
  raw: RawOffer;
  /** Its content, to tell a change. */
  print: string;
  /** A number no other reading has: a new one each time the offer changed or
   *  an event named it. What is remembered about a pair holds only while both
   *  its numbers stand (`pairMemory.ts`). */
  rev: number;
}

interface Book {
  readonly diamond: string;
  readonly offers: Map<bigint, Kept>;
  /** Offers to ask again. */
  pending: Set<bigint>;
  /** Where the last log read started and ended; null before a whole read that
   *  knew its block. */
  seen: { from: bigint; to: bigint } | null;
  /** Log reads that failed in a row. */
  missed: number;
  /** When the book was last read whole; null when that is due. */
  fullAt: number | null;
}

const books = new Map<number, Book>();
let lastRev = 0;

/** Forget every book (tests). */
export function resetOfferBooks(): void {
  books.clear();
}

const printOf = (raw: RawOffer): string => JSON.stringify(raw, (_k, v) => (typeof v === 'bigint' ? `${v}n` : (v as unknown)));

/** Keeps `raw` as offer `id`'s reading. `named`: an event named the offer, so
 *  something about it may have changed that the reading does not show. */
function keep(book: Book, id: bigint, raw: RawOffer, named: boolean): void {
  const print = printOf(raw);
  const was = book.offers.get(id);
  const rev = was !== undefined && !named && was.print === print ? was.rev : (lastRev += 1);
  book.offers.set(id, { raw, print, rev });
}

/** The offers events name, from the inputs of whatever events they are. */
export function offersNamed(logs: readonly { args?: unknown }[]): bigint[] {
  const out = new Set<bigint>();
  for (const { args } of logs) {
    for (const [name, v] of Object.entries((args ?? {}) as Record<string, unknown>)) {
      if (!NAMES_OFFER.test(name)) continue;
      for (const id of Array.isArray(v) ? v : [v]) if (typeof id === 'bigint' && id !== 0n) out.add(id);
    }
  }
  return [...out];
}

/** Why the remembered book could not be used this run, or null when it was
 *  brought up to date (or its log could not be read, which the next run makes
 *  good). */
async function follow(ctx: KeeperContext, book: Book, stop: () => boolean): Promise<string | null> {
  const seen = book.seen!;
  const where = `matcher chain=${ctx.chainId}`;
  let logs: readonly { args?: unknown }[];
  let head: bigint;
  try {
    head = await ctx.client.getBlockNumber({ cacheTime: 0 });
    // A node behind the last read: nothing new to learn from it.
    if (head <= seen.to) return null;
    if (head - seen.from > MAX_LOG_BLOCKS) return 'too many blocks behind';
    if (stop()) return null;
    logs = (await ctx.client.getLogs({
      address: ctx.diamond,
      events: OFFER_EVENTS,
      fromBlock: seen.from,
      toBlock: head,
    })) as readonly { args?: unknown }[];
  } catch (err) {
    console.error(`[matcher] chain=${ctx.chainId} offer log not read, read again next run: ${redactedError(err, { stack: false }).slice(0, 200)}`);
    // New offers are seen only in the log: without it, once is a minute, twice
    // is a book that no longer follows.
    book.missed += 1;
    return book.missed < 2 ? null : 'its log could not be read twice in a row';
  }
  book.missed = 0;
  const named = new Set(offersNamed(logs));
  const ids = [...new Set([...book.pending, ...named])];
  if (ids.length > MAX_CHANGED) return `${ids.length} offers changed`;
  // From here on the events are accounted for: every offer they name is in
  // `pending` until it has answered.
  book.pending = new Set(ids);
  book.seen = { from: seen.to + 1n, to: head };

  const call = (functionName: string, args: readonly unknown[] = []) => ({ address: ctx.diamond, abi: BOOK_ABI, functionName, args });
  let count: bigint | null = null;
  for (let i = 0; i === 0 || i < ids.length; i += HYDRATE_CHUNK) {
    if (stop()) return null;
    const chunk = ids.slice(i, i + HYDRATE_CHUNK);
    // At the log's own block, so a node that is behind gives no answer rather
    // than an old one, and at one request whatever happens.
    // eslint-disable-next-line no-await-in-loop
    const got = await batchedRead(
      ctx.client,
      [
        ...(i === 0 ? [call('getActiveOffersCount')] : []),
        ...chunk.flatMap((id) => [call('getOffer', [id]), call('getOfferState', [id])]),
      ],
      `${where} changed offers`,
      head,
      'unread',
    );
    if (i === 0) {
      const c = got.shift();
      if (c?.status === 'success') count = BigInt(c.result as bigint);
    }
    chunk.forEach((id, j) => {
      const [offer, state] = [got[2 * j], got[2 * j + 1]];
      if (offer?.status !== 'success' || state?.status !== 'success') return;
      book.pending.delete(id);
      const s = Number(state.result);
      if (s === OFFER_STATE_OPEN || s === OFFER_STATE_EXPIRED) keep(book, id, offer.result as RawOffer, named.has(id));
      else book.offers.delete(id);
    });
  }
  if (count !== null && book.pending.size === 0 && Number(count) !== book.offers.size && Date.now() - book.fullAt! >= COUNT_REPAIR_MS) {
    return `the network counts ${count} open offers, ${book.offers.size} are kept`;
  }
  return null;
}

/** The network's open offers for this run, each with the number of its reading
 *  ({@link OfferLite.rev}). `listed` is 0 only for a book that is empty or
 *  could not be read at all. */
export async function readOfferBook(
  ctx: KeeperContext,
  run: number,
  stop: () => boolean,
): Promise<{ offers: OfferLite[]; listed: number }> {
  let book = books.get(ctx.chainId);
  if (book === undefined || book.diamond !== ctx.diamond.toLowerCase()) {
    book = { diamond: ctx.diamond.toLowerCase(), offers: new Map(), pending: new Set(), seen: null, missed: 0, fullAt: null };
    books.set(ctx.chainId, book);
  }
  const answer = () => {
    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    return {
      // Lifted anew each run: the walks write what they filled into the offer
      // they were given, and a due-by term depends on the time.
      offers: [...book.offers.values()].map(({ raw, rev }) => ({ ...liftOffer(raw, nowSec), rev })),
      listed: book.offers.size + book.pending.size,
    };
  };

  const large = book.offers.size > SMALL_BOOK;
  if (large && book.seen !== null && book.fullAt !== null && Date.now() - book.fullAt < FULL_READ_MS) {
    const why = await follow(ctx, book, stop);
    if (why === null) return answer();
    console.log(`[matcher] chain=${ctx.chainId} reading every open offer again: ${why}`);
  }

  // The block is asked before the list, so what happens during the read is in
  // the next log read. A small book needs none.
  const at = large ? await ctx.client.getBlockNumber({ cacheTime: 0 }).catch(() => null) : null;
  const startedAt = Date.now();
  const read = await listActiveOffers(ctx, run, stop);
  if (read.whole) {
    const open = new Set([...read.raws.keys(), ...read.unread]);
    for (const id of book.offers.keys()) if (!open.has(id)) book.offers.delete(id);
    book.pending = new Set(read.unread);
    book.fullAt = startedAt;
    book.missed = 0;
    book.seen = at === null ? null : { from: at > LAG_BLOCKS ? at - LAG_BLOCKS : 0n, to: at };
  } else {
    // What was read is used; the whole read is due again.
    book.fullAt = null;
  }
  for (const [id, raw] of read.raws) keep(book, id, raw, false);
  return answer();
}
