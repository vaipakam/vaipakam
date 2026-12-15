/**
 * #4540 — the matcher's bundled send: cleared pairs are queued and sent
 * several to a transaction, each previewed after the pairs already queued,
 * and each item's outcome is read from the receipt, never assumed.
 */
import { describe, expect, it } from 'vitest';
import { encodeEventTopics, encodeAbiParameters, type Abi, type Address, type Hex } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import {
  DEFAULT_MATCH_BUNDLE_GAS_CAP,
  DEFAULT_MATCH_BUNDLE_MAX_ITEMS,
  MULTICALL_MAX_CALLS,
  bundleCalls,
  landedFromLogs,
  matchBundleConfig,
  type BundleItemOutcome,
  type MatchPair,
} from '../src/matchBundle';
import {
  MAX_PREVIEW_CALLS_PER_TICK,
  partitionByBucket,
  runMatchWalks,
  type MatchBundleWalkIO,
  type MatchPreview,
  type MatchWalkIO,
  type OfferLite,
} from '../src/matcher';
import { freshLaneBudget } from '../src/freshLane';

const COLL = '0x00000000000000000000000000000000000000c2';
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as `0x${string}`;

function offer(id: number, creator: `0x${string}`, offerType: 0 | 1, amount = 100n): OfferLite {
  return {
    id: BigInt(id), creator, offerType, accepted: false, assetType: 0, collateralAssetType: 0,
    lendingAsset: addr(0xa1), collateralAsset: COLL, durationDays: 30n, amount,
    amountMax: amount, amountFilled: 0n, interestRateBpsMax: 1000n, fillMode: 0,
    useFullTermInterest: true, allowsPartialRepay: false, createdAt: 0n, termsSetAt: 0n,
  };
}

const ok = (amount: bigint, lenderLeft = 0n): MatchPreview => ({
  errorCode: 0, matchAmount: amount, matchRateBps: 500n, reqCollateral: 1n, lenderRemainingPostMatch: lenderLeft,
});

interface Recorder {
  previews: { pair: string; queued: string[] }[];
  sends: string[][];
}

/** A walk io with a bundle: every pair clears for `amount`, the lender is
 *  then filled; `outcome` decides each sent item's result. */
function bundleIO(
  rec: Recorder,
  opts: {
    maxItems?: number;
    outcome?: (p: MatchPair) => BundleItemOutcome;
    fits?: (queued: readonly MatchPair[], next: MatchPair) => boolean;
    reserveMs?: number;
  } = {},
): MatchWalkIO {
  const key = (p: MatchPair) => `${p.lenderId}:${p.borrowerId}`;
  const bundle: MatchBundleWalkIO = {
    maxItems: opts.maxItems ?? 5,
    reserveMs: opts.reserveMs ?? 0,
    fits: async (q, n) => (opts.fits ? opts.fits(q, n) : true),
    send: async (pairs) => {
      rec.sends.push(pairs.map(key));
      return pairs.map((p) => (opts.outcome ? opts.outcome(p) : 'landed'));
    },
  };
  return {
    preview: async (L, B, _d, queued) => {
      rec.previews.push({ pair: `${L.id}:${B.id}`, queued: (queued ?? []).map(key) });
      return ok(10n);
    },
    submit: async () => {
      throw new Error('submit must not be called with a bundle');
    },
    bundle,
  };
}

function args(offers: OfferLite[], io: MatchWalkIO, extra: Partial<{ passEndMs: number; now: () => number }> = {}) {
  const { lenders, borrowers } = partitionByBucket(offers);
  return {
    lenders,
    borrowers,
    run: 0,
    fresh: new Set<string>(),
    lane: freshLaneBudget(0, { previews: MAX_PREVIEW_CALLS_PER_TICK, submits: 25 }),
    passEndMs: extra.passEndMs ?? Number.POSITIVE_INFINITY,
    laneEndMs: Number.POSITIVE_INFINITY,
    now: extra.now,
    onEntered: () => {},
    io,
    log: () => {},
  };
}

/** n lenders and n borrowers, each from its own wallet, so every lender can
 *  pair with every borrower. */
function book(n: number): OfferLite[] {
  const out: OfferLite[] = [];
  for (let i = 0; i < n; i++) {
    out.push(offer(100 + i, addr(0x100 + i), 0));
    out.push(offer(200 + i, addr(0x200 + i), 1, 1000n));
  }
  return out;
}

describe('matchBundleConfig', () => {
  it('takes the defaults when unset or unreadable', () => {
    expect(matchBundleConfig({})).toEqual({ maxItems: DEFAULT_MATCH_BUNDLE_MAX_ITEMS, gasCap: DEFAULT_MATCH_BUNDLE_GAS_CAP });
    expect(matchBundleConfig({ MATCH_BUNDLE_MAX_ITEMS: 'x', MATCH_BUNDLE_GAS_CAP: '-5' })).toEqual({
      maxItems: DEFAULT_MATCH_BUNDLE_MAX_ITEMS,
      gasCap: DEFAULT_MATCH_BUNDLE_GAS_CAP,
    });
    expect(matchBundleConfig({ MATCH_BUNDLE_GAS_CAP: '0' }).gasCap).toBe(DEFAULT_MATCH_BUNDLE_GAS_CAP);
  });

  it('clamps the item count to the multicall bound and reads the gas cap', () => {
    expect(matchBundleConfig({ MATCH_BUNDLE_MAX_ITEMS: '0' }).maxItems).toBe(1);
    expect(matchBundleConfig({ MATCH_BUNDLE_MAX_ITEMS: '99' }).maxItems).toBe(MULTICALL_MAX_CALLS);
    expect(matchBundleConfig({ MATCH_BUNDLE_MAX_ITEMS: ' 8 ' }).maxItems).toBe(8);
    expect(matchBundleConfig({ MATCH_BUNDLE_GAS_CAP: '9000000' }).gasCap).toBe(9_000_000n);
  });
});

describe('bundleCalls', () => {
  it('lets every item fail alone', () => {
    const calls = bundleCalls([{ lenderId: 1n, borrowerId: 2n }, { lenderId: 3n, borrowerId: 4n }]);
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.allowFailure)).toBe(true);
    expect(calls[0].callData).not.toBe(calls[1].callData);
  });
});

describe('landedFromLogs', () => {
  const diamond = addr(0xd1a);
  const self = addr(0x5e1f);
  const evAbi = (DIAMOND_ABI_VIEM as Abi).filter((x) => x.type === 'event' && x.name === 'OfferMatched');

  const matched = (L: bigint, B: bigint, matcher: Address, at: Address = diamond) => ({
    address: at,
    topics: encodeEventTopics({ abi: evAbi, eventName: 'OfferMatched', args: { lenderOfferId: L, borrowerOfferId: B, loanId: 7n } } as never) as Hex[],
    data: encodeAbiParameters(
      [
        { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' },
        { type: 'uint256' }, { type: 'uint256' }, { type: 'bool' },
      ],
      [matcher, 10n, 500n, 0n, 0n, 10n, false],
    ),
  });

  it('marks only the pairs whose OfferMatched this keeper emitted from the Diamond', () => {
    const pairs = [
      { lenderId: 1n, borrowerId: 2n },
      { lenderId: 3n, borrowerId: 4n },
      { lenderId: 5n, borrowerId: 6n },
      { lenderId: 7n, borrowerId: 8n },
    ];
    const logs = [
      matched(1n, 2n, self),
      matched(3n, 4n, addr(0xbad)), // another matcher
      matched(5n, 6n, self, addr(0xeee)), // another contract
      { address: diamond, topics: ['0x' + '11'.repeat(32)] as Hex[], data: '0x' as Hex }, // not the event
    ];
    expect(landedFromLogs(diamond, self, pairs, logs)).toEqual([true, false, false, false]);
  });
});

describe('runMatchWalks with a bundle', () => {
  it('queues cleared pairs, previews each after the queue, and sends a full bundle at once', async () => {
    const rec: Recorder = { previews: [], sends: [] };
    const r = await runMatchWalks(args(book(3), bundleIO(rec, { maxItems: 2 })));
    // Each lender fills on its first pair, so three pairs clear: one bundle of
    // two at the cap, then the last pair in the final flush.
    expect(rec.sends.map((s) => s.length)).toEqual([2, 1]);
    expect(r.bundles).toBe(2);
    expect(r.submits).toBe(3);
    // The second preview saw the first pair queued; the third saw an empty
    // queue, because the bundle had gone.
    expect(rec.previews[0].queued).toEqual([]);
    expect(rec.previews[1].queued).toEqual([rec.previews[0].pair]);
    expect(rec.previews[2].queued).toEqual([]);
  });

  it('books a moved item as no match: the lender backs off and the borrower gets its room back', async () => {
    const rec: Recorder = { previews: [], sends: [] };
    const offers = book(1);
    const borrower = offers[1];
    const r = await runMatchWalks(args(offers, bundleIO(rec, { outcome: () => 'moved' })));
    expect(r.submits).toBe(0);
    expect(r.bundles).toBe(1);
    expect(borrower.amountFilled).toBe(0n);
    expect(r.uncertainBorrowers.size).toBe(0);
  });

  it('books an uncertain item as an uncertain match: the borrower is held in flight', async () => {
    const rec: Recorder = { previews: [], sends: [] };
    const offers = book(1);
    const r = await runMatchWalks(args(offers, bundleIO(rec, { outcome: () => 'uncertain' })));
    expect(r.submits).toBe(0);
    expect([...r.uncertainBorrowers]).toEqual([offers[1].id.toString()]);
    // The optimistic fill stays: the transaction may still land.
    expect(offers[1].amountFilled).toBe(10n);
  });

  it('counts only the items that landed', async () => {
    const rec: Recorder = { previews: [], sends: [] };
    const r = await runMatchWalks(
      args(book(3), bundleIO(rec, { outcome: (p) => (p.lenderId === 101n ? 'moved' : 'landed') })),
    );
    expect(r.submits).toBe(2);
  });

  it('sends the queue first when a pair would pass the gas cap, then previews that pair again alone', async () => {
    const rec: Recorder = { previews: [], sends: [] };
    const io = bundleIO(rec, { maxItems: 5, fits: (q) => q.length < 1 });
    const r = await runMatchWalks(args(book(2), io));
    expect(rec.sends.map((s) => s.length)).toEqual([1, 1]);
    // The second pair was previewed twice: once after the queue, then again
    // on its own once the first bundle had gone.
    const second = rec.previews[1].pair;
    expect(rec.previews.filter((p) => p.pair === second).map((p) => p.queued.length)).toEqual([1, 0]);
    expect(r.submits).toBe(2);
  });

  it('queues nothing once less than the reserve is left, and still sends what is queued', async () => {
    const rec: Recorder = { previews: [], sends: [] };
    let t = 0;
    // Each preview takes 10 ms of the 100 ms pass; with a 75 ms reserve the
    // walk stops queueing after the third preview.
    const io = bundleIO(rec, { reserveMs: 75 });
    const preview = io.preview;
    io.preview = async (...a) => {
      t += 10;
      return preview(...a);
    };
    const r = await runMatchWalks(args(book(10), io, { passEndMs: 100, now: () => t }));
    expect(rec.previews.length).toBeLessThanOrEqual(3);
    expect(rec.sends.flat().length).toBe(r.submits);
    expect(r.submits).toBeGreaterThan(0);
  });
});
