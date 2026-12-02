/**
 * #4147 — the ONE shape of the per-asset lending depth answer, shared by the
 * index that serves it and every app that reads it:
 *
 *   GET /market/asset-depth?chainId=&lendingAsset=0x..
 *     → {@link AssetDepthAnswer}
 *
 * What lenders have OFFERED to lend in one asset on one network, across
 * every collateral asset, as the index last recorded it (`asOf`). Two
 * sources, each stated on its own and never added together by the answer:
 *   - On-book lender offers: open, unexpired, ERC-20 on both legs, not a sale
 *     or offset vehicle; each offer's unfilled amount.
 *   - Signed lender offers: open, unexpired, past any reorg re-read; each
 *     order's unfilled amount. A signed order's money is checked only when it
 *     is taken.
 * The Auto-lend figures and what is already lent are NOT here: the contracts
 * keep them (the market ledger, `getMarketLedger`) and the app reads them
 * from the chain, so this answer never restates a figure the chain holds.
 *
 * A source with more open offers than the read takes is answered
 * `too-many`, never summed from part of it, and the signed source is
 * `replay-pending` while a reorg re-read of its orders is outstanding.
 * No lender is named.
 */
import { AUTO_LEND_BOOK_NOTICE, LEND_BOOK_SOURCE, SUM_MAX_DIGITS, type ReplayPending, type TooMany } from './lendBookAnswer';

/** One offer source summed over the asset: how many, and their unfilled money. */
export type OfferTotal = { state: 'shown'; count: number; amount: string } | TooMany | ReplayPending;

export interface AssetDepthAnswer {
  chainId: number;
  lendingAsset: string;
  notice: typeof AUTO_LEND_BOOK_NOTICE;
  source: typeof LEND_BOOK_SOURCE;
  /** The scan cursor the figures are facts through, and that block's time when known. */
  asOf: { block: number; chainTime: number | null };
  /** The time offer expiries were judged at (seconds). */
  judgedAt: number;
  /** The index's caught-up time is old: later events may be missing. */
  indexBehind: boolean;
  offers: OfferTotal;
  signed: OfferTotal;
}

/** Sum one source's unfilled amounts, or say it is too large to sum. */
export function offerTotal(read: number, remaining: readonly bigint[], cap: number): OfferTotal {
  if (read > cap) return { state: 'too-many', cap };
  const open = remaining.filter((r) => r > 0n);
  return { state: 'shown', count: open.length, amount: open.reduce((t, r) => t + r, 0n).toString() };
}

export class AssetDepthAnswerError extends Error {
  /** The part of the answer that failed. */
  readonly part: string;
  constructor(part: string) {
    super(`asset depth answer: bad ${part}`);
    this.name = 'AssetDepthAnswerError';
    this.part = part;
  }
}

const UINT = /^(0|[1-9][0-9]*)$/;
const ADDRESS = /^0x[0-9a-f]{40}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown, part: string): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new AssetDepthAnswerError(part);
  return v;
};

function parseTotal(v: unknown, part: 'offers' | 'signed'): OfferTotal {
  if (!isObj(v)) throw new AssetDepthAnswerError(part);
  if (v.state === 'too-many') return { state: 'too-many', cap: count(v.cap, `${part}.cap`) };
  // Only signed orders can wait on a reorg re-read (see `ReplayPending`).
  if (v.state === 'replay-pending' && part === 'signed') {
    const pending = count(v.count, `${part}.count`);
    if (pending < 1) throw new AssetDepthAnswerError(`${part}.count`);
    return { state: 'replay-pending', count: pending };
  }
  if (v.state !== 'shown') throw new AssetDepthAnswerError(`${part}.state`);
  const c = count(v.count, `${part}.count`);
  const amount = v.amount;
  // A sum of many orders, each of which may state any uint256 (see SUM_MAX_DIGITS).
  if (typeof amount !== 'string' || !UINT.test(amount) || amount.length > SUM_MAX_DIGITS) {
    throw new AssetDepthAnswerError(`${part}.amount`);
  }
  // No offers is no money, and an open offer always has some unfilled money.
  if ((c === 0) !== (BigInt(amount) === 0n)) throw new AssetDepthAnswerError(`${part}.amount`);
  return { state: 'shown', count: c, amount };
}

/** Parse an `/market/asset-depth` answer, checked against the request when `want` is given. */
export function parseAssetDepthAnswer(body: unknown, want?: { chainId: number; lendingAsset: string }): AssetDepthAnswer {
  if (!isObj(body)) throw new AssetDepthAnswerError('body');
  if (body.notice !== AUTO_LEND_BOOK_NOTICE) throw new AssetDepthAnswerError('notice');
  if (body.source !== LEND_BOOK_SOURCE) throw new AssetDepthAnswerError('source');
  const chainId = count(body.chainId, 'chainId');
  const lendingAsset = body.lendingAsset;
  if (typeof lendingAsset !== 'string' || !ADDRESS.test(lendingAsset)) throw new AssetDepthAnswerError('lendingAsset');
  if (want) {
    if (want.chainId !== chainId) throw new AssetDepthAnswerError('chainId');
    if (want.lendingAsset.toLowerCase() !== lendingAsset) throw new AssetDepthAnswerError('lendingAsset');
  }
  if (!isObj(body.asOf)) throw new AssetDepthAnswerError('asOf');
  const asOf = {
    block: count(body.asOf.block, 'asOf.block'),
    chainTime: body.asOf.chainTime === null ? null : count(body.asOf.chainTime, 'asOf.chainTime'),
  };
  const judgedAt = count(body.judgedAt, 'judgedAt');
  if (asOf.chainTime !== null && judgedAt < asOf.chainTime) throw new AssetDepthAnswerError('judgedAt');
  if (typeof body.indexBehind !== 'boolean') throw new AssetDepthAnswerError('indexBehind');
  return {
    chainId,
    lendingAsset,
    notice: AUTO_LEND_BOOK_NOTICE,
    source: LEND_BOOK_SOURCE,
    asOf,
    judgedAt,
    indexBehind: body.indexBehind,
    offers: parseTotal(body.offers, 'offers'),
    signed: parseTotal(body.signed, 'signed'),
  };
}
