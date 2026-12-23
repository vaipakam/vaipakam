/**
 * #4540 — the matcher's bundled send: cleared pairs are queued and sent
 * several to a transaction, each previewed after the pairs already queued,
 * and each item's outcome is read from the receipt, never assumed.
 */
import { SendBudget } from '../src/sendBudget';
import { describe, expect, it } from 'vitest';
import { encodeEventTopics, encodeAbiParameters, encodeFunctionResult, type Abi, type Address, type Hex } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import {
  DEFAULT_MATCH_BUNDLE_GAS_CAP,
  TRANSACTION_GAS_MAX,
  DEFAULT_MATCH_BUNDLE_MAX_ITEMS,
  MULTICALL_MAX_CALLS,
  bundleCalls,
  landedFromLogs,
  matchBundleChainIO,
  matchBundleConfig,
  type BundleItemOutcome,
  type LandedFill,
  type MatchPair,
} from '../src/matchBundle';
import {
  MAX_PREVIEW_CALLS_PER_TICK,
  partitionByBucket,
  MAX_SUBMITS_PER_TICK,
  runMatchWalks,
  type MatchBundleWalkIO,
  type MatchPreview,
  type MatchWalkIO,
  type OfferLite,
} from '../src/matcher';
import { freshLaneBudget } from '../src/freshLane';
import { gasLimitFromEstimate } from '@vaipakam/lib/gasLimit';
import type { KeeperContext } from '../src/keeper';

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

/** A landed item that left the borrower offer filled to `filled`. */
const landed = (filled: bigint, extra: Partial<LandedFill> = {}): LandedFill => ({
  borrowerFilled: filled, borrowerClosed: false, lenderRemaining: 0n, ...extra,
});

interface Recorder {
  /** The deadline each bundle was sent with. */
  deadlines?: number[];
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
    send: async (pairs, deadlineMs) => {
      rec.deadlines?.push(deadlineMs);
      rec.sends.push(pairs.map(key));
      return pairs.map((p) => (opts.outcome ? opts.outcome(p) : landed(10n)));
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
    expect(matchBundleConfig({ MATCH_BUNDLE_GAS_CAP: '30000000' }).gasCap).toBe(TRANSACTION_GAS_MAX);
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
    expect(landedFromLogs(diamond, self, pairs, logs)).toEqual([landed(10n), null, null, null]);
  });
});

describe('the bundle gas limit', () => {
  const pairs = [{ lenderId: 1n, borrowerId: 2n }, { lenderId: 3n, borrowerId: 4n }];
  type Call = { allowFailure: boolean };
  /** A chain whose best-effort estimate is far too low, as a node's is, and
   *  whose strict estimate is `strict` (null: it reverts). */
  function chain(strict: bigint | null) {
    const sent: { gas?: bigint; args: [Call[]] }[] = [];
    const ctx = {
      chainId: 1,
      diamond: addr(0xd1a),
      client: {
        simulateContract: async ({ args }: { args: [Call[]] }) => ({
          result: args[0].map(() => ({ success: true, returnData: '0x' })),
        }),
        estimateContractGas: async ({ args }: { args: [Call[]] }) => {
          if (args[0].every((c) => c.allowFailure)) return 50_000n;
          if (strict === null) throw new Error('reverts');
          return strict;
        },
      },
      wallet: {
        account: { address: addr(0x5e1f) },
        writeContract: async (a: { gas?: bigint; args: [Call[]] }) => {
          sent.push(a);
          throw new Error('stop after the send');
        },
      },
    } as unknown as KeeperContext;
    return { ctx, sent };
  }
  const cfg = { maxItems: 5, gasCap: 15_600_000n };

  it('is sized from the form where every item must run, and the items are still sent best-effort', async () => {
    const { ctx, sent } = chain(9_000_000n);
    await matchBundleChainIO(ctx, cfg).send(pairs, Number.POSITIVE_INFINITY);
    expect(sent).toHaveLength(1);
    expect(sent[0].gas).toBe(gasLimitFromEstimate(9_000_000n));
    expect(sent[0].args[0].every((c) => c.allowFailure)).toBe(true);
  });

  it('sends nothing without a figure under which its items run', async () => {
    const { ctx, sent } = chain(null);
    expect(await matchBundleChainIO(ctx, cfg).send(pairs, Number.POSITIVE_INFINITY)).toEqual(['unsent', 'unsent']);
    expect(sent).toHaveLength(0);
  });

  it('never sends a limit past what a network takes, at the highest cap', async () => {
    const top = { maxItems: 5, gasCap: matchBundleConfig({ MATCH_BUNDLE_GAS_CAP: '99000000' }).gasCap };
    const over = chain(13_000_000n); // under the cap as an estimate, past it as a limit
    expect(await matchBundleChainIO(over.ctx, top).send([pairs[0]], Number.POSITIVE_INFINITY)).toEqual(['unsent']);
    expect(await matchBundleChainIO(over.ctx, top).fits([pairs[0]], pairs[1])).toBe(false);
    expect(over.sent).toHaveLength(0);
  });

  it('refuses a single pair past the gas cap, and takes one exactly at it', async () => {
    const over = chain(12_000_001n);
    expect(await matchBundleChainIO(over.ctx, cfg).send([pairs[0]], Number.POSITIVE_INFINITY)).toEqual(['unsent']);
    expect(over.sent).toHaveLength(0);
    const at = chain(12_000_000n);
    await matchBundleChainIO(at.ctx, cfg).send([pairs[0]], Number.POSITIVE_INFINITY);
    expect(at.sent).toHaveLength(1);
    expect(at.sent[0].gas).toBe(gasLimitFromEstimate(12_000_000n));
  });

  it('leaves the later items for the next run when the bundle outgrew the cap', async () => {
    const { ctx, sent } = chain(0n);
    (ctx.client as unknown as { estimateContractGas: unknown }).estimateContractGas = async ({ args }: { args: [Call[]] }) =>
      BigInt(args[0].length) * 8_000_000n;
    expect(await matchBundleChainIO(ctx, cfg).send(pairs, Number.POSITIVE_INFINITY)).toEqual(['uncertain', 'unsent']);
    expect(sent).toHaveLength(1);
    expect(sent[0].args[0]).toHaveLength(1);
    expect(sent[0].gas).toBe(gasLimitFromEstimate(8_000_000n));
  });

  it('measures the gas cap by the same figure', async () => {
    const [first, next] = pairs;
    expect(await matchBundleChainIO(chain(12_000_000n).ctx, cfg).fits([first], next)).toBe(true);
    expect(await matchBundleChainIO(chain(12_000_001n).ctx, cfg).fits([first], next)).toBe(false);
    expect(await matchBundleChainIO(chain(null).ctx, cfg).fits([first], next)).toBe(false);
  });
});

describe('the preview after a queue', () => {
  const pairs = [{ lenderId: 1n, borrowerId: 2n }, { lenderId: 3n, borrowerId: 4n }];
  const ctx = (simulateContract: (a: { args: [unknown[]] }) => Promise<unknown>) =>
    ({
      chainId: 1,
      diamond: addr(0xd1a),
      client: { simulateContract },
      wallet: { account: { address: addr(0x5e1f) } },
    }) as unknown as KeeperContext;
  const cfg = { maxItems: 5, gasCap: 15_600_000n };

  it('encodes and reads the preview with the deployed function', async () => {
    const result = {
      errorCode: 0, matchAmount: 7n, matchRateBps: 500n, reqCollateral: 1n, lenderRemainingPostMatch: 3n, rateFromLink: false,
    };
    const data = encodeFunctionResult({
      abi: DIAMOND_ABI_VIEM as Abi, functionName: 'previewMatch', result: result as never,
    });
    const io = matchBundleChainIO(
      ctx(async ({ args }) => ({ result: args[0].map(() => ({ success: true, returnData: data })) })), cfg,
    );
    expect(await io.previewAfter([pairs[0]], pairs[1])).toMatchObject({ matchAmount: 7n, lenderRemainingPostMatch: 3n });
  });

  it('sends nothing when the final simulation is still in flight at the deadline', async () => {
    const io = matchBundleChainIO(ctx(() => new Promise(() => {})), cfg);
    expect(await io.send(pairs, Date.now() + 20)).toEqual(['unsent', 'unsent']);
  });
});

describe('the run\'s send budget', () => {
  it.each(['moved', 'uncertain'] as const)('stops at the cap when every bundle ends %s, and leaves later stages nothing', async (outcome) => {
    const rec: Recorder = { previews: [], sends: [] };
    const budget = new SendBudget(MAX_SUBMITS_PER_TICK);
    const r = await runMatchWalks({ ...args(book(40), bundleIO(rec, { maxItems: 1, outcome: () => outcome })), budget });
    expect(rec.sends).toHaveLength(MAX_SUBMITS_PER_TICK);
    expect(r.submits).toBe(0);
    expect(budget.left).toBe(0);
  });

  it('gives back what never went out', async () => {
    const rec: Recorder = { previews: [], sends: [] };
    const budget = new SendBudget(MAX_SUBMITS_PER_TICK);
    await runMatchWalks({ ...args(book(40), bundleIO(rec, { maxItems: 1, outcome: () => 'unsent' })), budget });
    expect(rec.sends).toHaveLength(40);
    expect(budget.used).toBe(0);
  });

  it('settles a queue that holds the last slots before giving up on the rest', async () => {
    const rec: Recorder = { previews: [], sends: [] };
    const budget = new SendBudget(3);
    let n = 0;
    await runMatchWalks({
      ...args(book(8), bundleIO(rec, { maxItems: 5, outcome: () => (n++ < 3 ? 'unsent' : 'moved') })),
      budget,
    });
    expect(rec.sends.map((s) => s.length)).toEqual([3, 3]);
    expect(budget.left).toBe(0);
  });

  it.each([['uncertain', 25], ['unsent', 40]] as const)('counts single sends that end %s', async (outcome, sends) => {
    let sent = 0;
    const io: MatchWalkIO = { preview: async () => ok(10n), submit: async () => { sent += 1; return outcome; } };
    await runMatchWalks(args(book(40), io));
    expect(sent).toBe(sends);
  });

  it('starts from what earlier stages already sent', async () => {
    const rec: Recorder = { previews: [], sends: [] };
    const budget = new SendBudget(MAX_SUBMITS_PER_TICK);
    budget.charge(24);
    await runMatchWalks({ ...args(book(5), bundleIO(rec, { maxItems: 1, outcome: () => 'moved' })), budget });
    expect(rec.sends).toHaveLength(1);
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
      args(book(3), bundleIO(rec, { outcome: (p) => (p.lenderId === 101n ? 'moved' : landed(10n)) })),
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

  it.each([true, false])('keeps the queue for the final flush when the gas-cap check (answer %s) runs out the walk\'s time', async (answer) => {
    const rec: Recorder = { deadlines: [], previews: [], sends: [] };
    let t = 0;
    const io = bundleIO(rec, { reserveMs: 100, fits: () => { t = 900; return answer; } });
    const r = await runMatchWalks(args(book(2), io, { passEndMs: 1_000, now: () => t }));
    expect(rec.sends.map((s) => s.length)).toEqual([1]);
    expect(rec.deadlines).toEqual([1_000]);
    expect(rec.previews).toHaveLength(2);
    expect(r.submits).toBe(1);
  });

  it('in the fresh lane, bounds the gas-cap check by the lane\'s end and leaves the pair to the ordinary walk', async () => {
    const rec: Recorder = { deadlines: [], previews: [], sends: [] };
    let t = 0;
    const checkedBy: number[] = [];
    const io = bundleIO(rec, { reserveMs: 100 });
    io.bundle!.fits = async (_q, _n, deadlineMs) => {
      checkedBy.push(deadlineMs);
      if (t < 400) t = 400;
      return true;
    };
    const offers = book(2);
    const r = await runMatchWalks({
      ...args(offers, io, { passEndMs: 1_000, now: () => t }),
      laneEndMs: 400,
      fresh: new Set(offers.map((o) => o.id.toString())),
      lane: { previews: 10, submits: 10 },
    });
    expect(checkedBy).toEqual([400, 900]);
    expect(rec.sends.map((s) => s.length)).toEqual([2]);
    expect(r.laneSubmits).toBe(1);
  });

  it('after a gas-cap flush, does not retry a pair whose borrower that bundle left in flight', async () => {
    const rec: Recorder = { previews: [], sends: [] };
    // Two lenders, one borrower with room for both.
    const offers = [offer(100, addr(0x100), 0), offer(101, addr(0x101), 0), offer(200, addr(0x200), 1, 1000n)];
    const r = await runMatchWalks(args(offers, bundleIO(rec, { fits: (q) => q.length < 1, outcome: () => 'uncertain' })));
    expect(rec.sends).toHaveLength(1);
    expect(rec.previews).toHaveLength(2);
    expect([...r.uncertainBorrowers]).toEqual(['200']);
  });

  it('books what the chain says a borrower filled, not what the previews said', async () => {
    const rec: Recorder = { previews: [], sends: [] };
    const offers = [offer(100, addr(0x100), 0), offer(101, addr(0x101), 0), offer(200, addr(0x200), 1, 100n)];
    const borrower = offers[2];
    // Previewed 60 then 40; the first item fails, so the second fills all 100.
    let first = '';
    const io = bundleIO(rec, { outcome: (p) => (`${p.lenderId}` === first ? 'moved' : landed(100n)) });
    io.preview = async (L, _B, _d, queued) => {
      if ((queued ?? []).length === 0) first = `${L.id}`;
      return ok((queued ?? []).length === 0 ? 60n : 40n);
    };
    const r = await runMatchWalks(args(offers, io));
    expect(r.submits).toBe(1);
    expect(borrower.amountFilled).toBe(100n);
  });

  it('two landed items on one borrower leave it at the later filled amount; a closed offer has no room', async () => {
    const offers = [offer(100, addr(0x100), 0), offer(101, addr(0x101), 0), offer(200, addr(0x200), 1, 1000n)];
    let n = 0n;
    await runMatchWalks(args(offers, bundleIO({ previews: [], sends: [] }, { outcome: () => landed((n += 15n)) })));
    expect(offers[2].amountFilled).toBe(30n);
    const one = book(1);
    await runMatchWalks(args(one, bundleIO({ previews: [], sends: [] }, { outcome: () => landed(990n, { borrowerClosed: true }) })));
    expect(one[1].amountFilled).toBe(one[1].amountMax);
  });

  it('a bundle filled in the fresh lane is sent by the lane deadline, and the rest by the pass deadline', async () => {
    const rec: Recorder = { previews: [], sends: [], deadlines: [] };
    const offers = book(3);
    const a = args(offers, bundleIO(rec, { maxItems: 2 }), { passEndMs: 1_000, now: () => 0 });
    await runMatchWalks({
      ...a,
      laneEndMs: 400,
      fresh: new Set(offers.map((o) => o.id.toString())),
      lane: { previews: 2, submits: 2 },
    });
    expect(rec.sends.map((s) => s.length)).toEqual([2, 1]);
    expect(rec.deadlines).toEqual([400, 1_000]);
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
