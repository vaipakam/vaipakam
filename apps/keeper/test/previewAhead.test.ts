/**
 * The matcher's previews are read several to a request, with the walk's order,
 * verdicts and sends unchanged.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_PREVIEW_CALLS_PER_TICK,
  partitionByBucket,
  previewMatches,
  runMatchWalks,
  type MatchPreview,
  type MatchWalkIO,
  type OfferLite,
} from '../src/matcher';
import { PREVIEWS_PER_REQUEST, PREVIEW_MAX_AGE_MS, PreviewAhead } from '../src/previewAhead';

const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as `0x${string}`;

function offer(id: number, offerType: 0 | 1): OfferLite {
  return {
    id: BigInt(id), creator: addr(id), offerType, accepted: false, assetType: 0, collateralAssetType: 0,
    lendingAsset: addr(0xa1), collateralAsset: addr(0xc2), durationDays: 30n, amount: 100n, amountMax: 100n,
    amountFilled: 0n, interestRateBpsMax: 1000n, fillMode: 0, useFullTermInterest: true, allowsPartialRepay: false,
    createdAt: 0n, termsSetAt: 0n,
  };
}
/** 8 lenders (1-8) and 8 borrowers (101-108): 64 pairs. */
const book = () => Array.from({ length: 8 }, (_, i) => [offer(i + 1, 0), offer(i + 101, 1)]).flat();
const verdict = (errorCode: number): MatchPreview => ({
  errorCode, matchAmount: errorCode === 0 ? 100n : 0n, matchRateBps: 0n, reqCollateral: 0n, lenderRemainingPostMatch: 0n,
});

/** A book where pair `ok` clears until it is matched. `batched` adds the
 *  many-pair read; `drop` leaves that pair out of the batch's answers. */
function chain(ok: string, batched: boolean, drop?: string) {
  const log = { singles: [] as string[], batches: [] as string[][], sent: [] as string[], epochRead: [] as number[] };
  const state = { matched: false };
  const read = (L: OfferLite, B: OfferLite) => {
    const key = `${L.id}:${B.id}`;
    return verdict(key === ok && !state.matched ? 0 : 4);
  };
  const io: MatchWalkIO = {
    preview: async (L, B) => {
      log.singles.push(`${L.id}:${B.id}`);
      return read(L, B);
    },
    ...(batched && {
      previewMany: async (pairs: readonly (readonly [OfferLite, OfferLite])[]) => {
        log.batches.push(pairs.map(([L, B]) => `${L.id}:${B.id}`));
        return pairs.map(([L, B]) => (`${L.id}:${B.id}` === drop ? undefined : read(L, B)));
      },
    }),
    submit: async (L, B) => {
      log.sent.push(`${L.id}:${B.id}`);
      state.matched = true;
      return 'landed';
    },
  };
  return { io, log };
}

function walk(io: MatchWalkIO) {
  const { lenders, borrowers } = partitionByBucket(book());
  return runMatchWalks({
    lenders, borrowers, run: 0, fresh: new Set(), lane: { previews: 0, submits: 0 },
    passEndMs: Number.POSITIVE_INFINITY, laneEndMs: Number.POSITIVE_INFINITY, onEntered: () => {}, io, log: () => {},
  });
}

describe('runMatchWalks with several previews to a request', () => {
  it('sends the same match and looks at the same number of pairs, in a few requests', async () => {
    const one = chain('3:105', false);
    const many = chain('3:105', true);
    const a = await walk(one.io);
    const b = await walk(many.io);
    expect(one.log.sent).toEqual(['3:105']);
    expect(many.log.sent).toEqual(['3:105']);
    expect(b.previews).toBe(a.previews);
    expect(one.log.singles.length).toBe(a.previews);
    expect(many.log.singles.length + many.log.batches.length).toBeLessThanOrEqual(6);
    expect(Math.max(...many.log.batches.map((x) => x.length))).toBe(PREVIEWS_PER_REQUEST);
  });

  it('reads again, after a send, every pair it had read ahead', async () => {
    const c = chain('1:101', true);
    await walk(c.io);
    expect(c.log.sent).toEqual(['1:101']);
    const [first, second] = c.log.batches;
    expect(first[0]).toBe('1:101');
    const later = first.slice(1).filter((k) => !k.startsWith('1:'));
    expect(later.length).toBeGreaterThan(0);
    expect(second.slice(0, later.length)).toEqual(later);
  });

  it('reads a pair the request left unanswered alone, so its match is not missed', async () => {
    const c = chain('3:105', true, '3:105');
    await walk(c.io);
    expect(c.log.singles).toEqual(['3:105']);
    expect(c.log.sent).toEqual(['3:105']);
  });
});

describe('PreviewAhead', () => {
  const source = (n: number) => Array.from({ length: n }, (_, i) => ({ i }))[Symbol.iterator]();

  it('never reads more than the previews left, nor uses an answer grown old', async () => {
    let now = 0;
    const asked: number[][] = [];
    const ahead = new PreviewAhead(source(10), () => true, async (xs: readonly { i: number }[]) => {
      asked.push(xs.map((x) => x.i));
      return xs.map((x) => x.i);
    }, 5, () => now);
    expect(await ahead.preview(ahead.take()!, 3)).toBe(0);
    expect(await ahead.preview(ahead.take()!, 5)).toBe(1);
    expect(asked).toEqual([[0, 1, 2]]);
    now = PREVIEW_MAX_AGE_MS + 1;
    expect(await ahead.preview(ahead.take()!, 5)).toBe(2);
    expect(asked[1]).toEqual([2, 3, 4, 5, 6]);
  });

  it('keeps each answer its own age when a smaller request follows', async () => {
    let now = 0;
    const asked: number[][] = [];
    const ahead = new PreviewAhead(source(5), () => true, async (xs: readonly { i: number }[]) => {
      asked.push(xs.map((x) => x.i));
      // The first request answers only its first and its last item.
      return xs.map((x) => (now === 0 && x.i !== 0 && x.i !== 4 ? undefined : `${x.i}@${now}`));
    }, 5, () => now);
    const next = () => ahead.preview(ahead.take()!, 100);
    expect(await next()).toBe('0@0');
    now = PREVIEW_MAX_AGE_MS - 1000;
    expect(await next()).toBe(`1@${now}`);
    expect(asked).toEqual([[0, 1, 2, 3, 4], [1, 2]]);
    now = PREVIEW_MAX_AGE_MS + 1000;
    expect(await next(), 'read a moment ago').toBe(`2@${PREVIEW_MAX_AGE_MS - 1000}`);
    expect(await next()).toBe(`3@${now}`);
    expect(await next(), 'not the answer of the first request').not.toBe('4@0');
  });

  it('makes its requests as small as what the node answers', async () => {
    const asked: number[][] = [];
    const node = (fits: number, whole: boolean) => async (xs: readonly { i: number }[]) => {
      asked.push(xs.map((x) => x.i));
      return xs.map((x, k) => ((whole ? xs.length <= fits : k < fits) ? x.i : undefined));
    };
    const alone: number[] = [];
    const run = async (fits: number, whole: boolean) => {
      asked.length = 0;
      alone.length = 0;
      const ahead = new PreviewAhead(source(12), () => true, node(fits, whole), 8);
      for (let it = ahead.take(); it !== undefined; it = ahead.take()) {
        if ((await ahead.preview(it, 100)) === undefined) alone.push(it.i);
      }
    };
    // The node runs out of gas after three.
    await run(3, false);
    expect(asked).toEqual([[0, 1, 2, 3, 4, 5, 6, 7], [3, 4, 5], [6, 7, 8], [9, 10, 11]]);
    expect(alone).toEqual([]);
    // The node refuses the whole request when it is too large.
    await run(3, true);
    expect(asked.map((x) => x.length)).toEqual([8, 4, 2, 2, 2, 2, 2]);
    expect(alone).toEqual([0, 1]);
    // The node answers no batch at all: every pair is read alone.
    await run(0, true);
    expect(alone).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(asked.map((x) => x.length)).toEqual([8, 4, 2]);
  });

  it('asks again whether a pair taken early may still be looked at', async () => {
    const dead = new Set<number>();
    const ahead = new PreviewAhead(source(4), (x: { i: number }) => !dead.has(x.i), async (xs) => xs.map((x) => x.i));
    await ahead.preview(ahead.take()!, 10);
    dead.add(1);
    expect(ahead.take()?.i).toBe(2);
    expect(ahead.take()?.i).toBe(3);
    expect(ahead.take()).toBeUndefined();
  });
});

describe('previewMatches', () => {
  it('leaves every pair unanswered when the request is refused, and asks nothing past the deadline', async () => {
    let requests = 0;
    const error = new Error('out of gas');
    const client = {
      multicall: async ({ contracts }: { contracts: readonly unknown[] }) => {
        requests += 1;
        return contracts.map(() => ({ status: 'failure', error }));
      },
      readContract: async () => {
        throw new Error('not one by one here');
      },
    };
    const ctx = { client, diamond: addr(1), wallet: { account: { address: addr(2) } }, chainId: 84532 } as never;
    const pairs = [[{ id: 1n }, { id: 2n }], [{ id: 1n }, { id: 3n }]] as const;
    expect(await previewMatches(ctx, pairs, Date.now() + 5_000)).toEqual([undefined, undefined]);
    expect(await previewMatches(ctx, pairs, 0)).toEqual([undefined, undefined]);
    expect(requests).toBe(1);
    expect(MAX_PREVIEW_CALLS_PER_TICK).toBeGreaterThan(PREVIEWS_PER_REQUEST);
  });
});
