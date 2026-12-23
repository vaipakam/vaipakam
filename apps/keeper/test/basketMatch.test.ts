/**
 * #4537 part D — the matcher's basket match step: which offers count as
 * baskets, the free check before a preview, and the walk's handling of a
 * preview, a simulated refusal, a match and an uncertain send.
 */
import { describe, expect, it } from 'vitest';
import {
  BASKET_MATCH_ABI,
  BASKET_MAX_SUBMITS_PER_RUN,
  basketFit,
  basketReadCutoffMs,
  borrowersWithAdmittedLegs,
  basketKindCutoffMs,
  mayBeBasket,
  readBasketLegs,
  runBasketMatchWalk,
  submitBasketMatch,
  type BasketMatchIo,
  type BasketSendOutcome,
} from '../src/basketMatch';
import { STAGE_RESERVE_MS } from '../src/runWindow';
import { TermsNotCurrent } from '../src/termsRefusal';
import { offerMatchUnits, partitionByBucket, termsFit, type MatchPreview, type OfferLite } from '../src/matcher';

const ZERO = '0x0000000000000000000000000000000000000000' as const;
const USDC = '0x00000000000000000000000000000000000000aa' as const;
const WETH = '0x00000000000000000000000000000000000000B1' as const;
const WBTC = '0x00000000000000000000000000000000000000b2' as const;
const LINK = '0x00000000000000000000000000000000000000b3' as const;

function offer(p: Partial<OfferLite> & { id: bigint; offerType: number; creator: `0x${string}` }): OfferLite {
  return {
    accepted: false,
    assetType: 0,
    collateralAssetType: 0,
    lendingAsset: USDC,
    collateralAsset: ZERO,
    durationDays: 30n,
    amount: 1_000n,
    amountMax: 1_000n,
    amountFilled: 0n,
    interestRateBpsMax: 1_000n,
    fillMode: 0,
    useFullTermInterest: true,
    allowsPartialRepay: false,
    createdAt: 0n,
    termsSetAt: 0n,
    minLiquidationLtvBps: 0,
    maxLiqDiscountBps: 10_000,
    ...p,
  };
}

const lender = (id: bigint, creator: `0x${string}`, p: Partial<OfferLite> = {}) =>
  offer({ id, creator, offerType: 0, amount: 500n, amountMax: 5_000n, ...p });
const borrower = (id: bigint, creator: `0x${string}`, p: Partial<OfferLite> = {}) =>
  offer({ id, creator, offerType: 1, ...p });

const A = '0x000000000000000000000000000000000000000A' as const;
const B = '0x000000000000000000000000000000000000000B' as const;
const C = '0x000000000000000000000000000000000000000C' as const;

const ok = (amount: bigint, remaining: bigint): MatchPreview => ({
  errorCode: 0,
  matchAmount: amount,
  matchRateBps: 500n,
  reqCollateral: 0n,
  lenderRemainingPostMatch: remaining,
});

type WalkIo = Omit<BasketMatchIo, 'termsSide'> & Partial<Pick<BasketMatchIo, 'termsSide'>>;

function walk(
  offers: OfferLite[],
  legs: Map<bigint, Set<string>>,
  io: WalkIo,
  uncertain = new Set<string>(),
  left: { previews: number; submits: number } = { previews: 2000, submits: 25 },
  notCurrent = new TermsNotCurrent(),
) {
  const book = partitionByBucket(offers);
  const lines: string[] = [];
  return runBasketMatchWalk({
    units: offerMatchUnits(book.lenders, book.borrowers, 0),
    legs,
    termsFit,
    uncertainBorrowers: uncertain,
    notCurrent,
    passEndMs: Date.now() + 60_000,
    previewsLeft: left.previews,
    submitsLeft: left.submits,
    io: { termsSide: async () => null, ...io },
    log: (l) => lines.push(l),
  }).then((r) => ({ r, lines }));
}

describe('mayBeBasket', () => {
  it('asks only offers whose single collateral reads as zero', () => {
    expect(mayBeBasket(lender(1n, A))).toBe(true);
    expect(mayBeBasket(lender(2n, A, { collateralAsset: WETH }))).toBe(false);
  });
});

describe('readBasketLegs', () => {
  it('keeps only the offers that read as baskets, legs lower-cased', async () => {
    const offers = [lender(1n, A), borrower(2n, B), lender(3n, A, { collateralAsset: WETH }), borrower(4n, C)];
    const asked: bigint[] = [];
    const client = {
      multicall: async (req: { contracts: { args: readonly [bigint] }[] }) =>
        req.contracts.map((c) => {
          asked.push(c.args[0]);
          if (c.args[0] === 4n) return { status: 'failure', error: new Error('unread') };
          return {
            status: 'success',
            result: [c.args[0] === 2n ? 1 : 1, [{ asset: WETH }, { asset: WBTC }]],
          };
        }),
    };
    const { legs, unread } = await readBasketLegs({ client, diamond: USDC, chainId: 84532 } as never, offers, Date.now() + 10_000);
    expect(asked).toEqual([1n, 2n, 4n]);
    expect([...legs.keys()]).toEqual([1n, 2n]);
    expect([...unread], 'an unread offer is named, not passed off as an ordinary one').toEqual([4n]);
    expect([...legs.get(1n)!]).toEqual([WETH.toLowerCase(), WBTC.toLowerCase()]);
  });

  it('leaves out an offer that reads as a single collateral', async () => {
    const client = {
      multicall: async (req: { contracts: unknown[] }) => req.contracts.map(() => ({ status: 'success', result: [0, []] })),
    };
    const { legs, unread } = await readBasketLegs({ client, diamond: USDC, chainId: 84532 } as never, [lender(1n, A)], Date.now() + 10_000);
    expect(legs.size).toBe(0);
    expect(unread.size).toBe(0);
  });

  it('names every candidate when the whole read is past its cutoff', async () => {
    const client = { multicall: () => new Promise(() => {}) };
    const { legs, unread } = await readBasketLegs({ client, diamond: USDC, chainId: 84532 } as never, [lender(1n, A), borrower(2n, B)], Date.now() - 1);
    expect(legs.size).toBe(0);
    expect([...unread]).toEqual([1n, 2n]);
  });
});

describe('basketKindCutoffMs', () => {
  it('keeps the stage reserve the listing left when the share would be less, and never passes the book cutoff', () => {
    expect(basketKindCutoffMs(1_000, 1_000 + STAGE_RESERVE_MS)).toBe(1_000 + STAGE_RESERVE_MS);
    expect(basketKindCutoffMs(0, 60_000)).toBe(15_000);
    expect(basketKindCutoffMs(10_000, 9_000)).toBe(9_000);
  });
});

describe('borrowersWithAdmittedLegs (#4829)', () => {
  // The lender (1) names WETH and WBTC; borrower 2 pledges both, borrower 3 WETH and LINK.
  const legs = new Map<bigint, Set<string>>([
    [2n, new Set([WETH.toLowerCase(), WBTC.toLowerCase()])],
    [3n, new Set([WETH.toLowerCase(), LINK.toLowerCase()])],
  ]);
  const book = [borrower(2n, B), borrower(3n, C)];
  type Call = { functionName: string; args: readonly unknown[] };
  const run = (answer: (c: Call) => unknown, offers = book) =>
    borrowersWithAdmittedLegs(
      { client: { multicall: async (req: { contracts: Call[] }) => req.contracts.map(answer) }, diamond: USDC, chainId: 97 } as never,
      offers,
      legs,
      Date.now() + 10_000,
    );
  const isSetting = (c: Call) => c.functionName === 'getBasketLowestTier';
  const failure = { status: 'failure', error: new Error('unread') };

  it('reads the setting and each distinct pledged asset once, and drops a borrower pledging one below it', async () => {
    const asked: string[] = [];
    const tiers: Record<string, number> = { [WETH.toLowerCase()]: 3, [WBTC.toLowerCase()]: 1, [LINK.toLowerCase()]: 2 };
    const kept = await run((c) => {
      asked.push(isSetting(c) ? 'lowest' : String(c.args[0]));
      return { status: 'success', result: isSetting(c) ? 2 : tiers[String(c.args[0])] };
    });
    expect(asked).toHaveLength(4);
    expect(asked[0]).toBe('lowest');
    expect(kept!.map((o) => o.id)).toEqual([3n]);
  });

  it('counts an asset whose tier read failed as below, as the contract reads it as tier 0', async () => {
    const kept = await run((c) =>
      isSetting(c) ? { status: 'success', result: 1 } : String(c.args[0]) === LINK.toLowerCase() ? failure : { status: 'success', result: 3 },
    );
    expect(kept!.map((o) => o.id)).toEqual([2n]);
  });

  it('returns null when the setting, or the whole read, could not be read', async () => {
    expect(await run((c) => (isSetting(c) ? failure : { status: 'success', result: 3 }))).toBeNull();
    expect(
      await run(() => {
        throw new Error('rpc down');
      }),
    ).toBeNull();
  });

  it('a tier read that hangs gives up after its share of the time left, so the later steps still run', async () => {
    // 400 ms left to the chain's budget, the run's own deadline far off.
    const started = Date.now();
    const passEnd = started + 400;
    const kept = await borrowersWithAdmittedLegs(
      { client: { multicall: () => new Promise(() => {}) }, diamond: USDC, chainId: 97 } as never,
      book,
      legs,
      basketReadCutoffMs(started, started + 60_000, passEnd),
    );
    expect(kept).toBeNull();
    expect(Date.now()).toBeLessThan(passEnd);
  });

  it('a basket read keeps to the run read cutoff when that is earlier, and gets no time once it has passed', () => {
    expect(basketReadCutoffMs(1_000, 1_000_000, 5_000)).toBe(2_000);
    expect(basketReadCutoffMs(1_000, 15_000, 100_000)).toBe(2_000);
    expect(basketReadCutoffMs(9_000, 15_000, 100_000)).toBe(9_000);
  });

  it('reads nothing for an empty book', async () => {
    expect(
      await run(() => {
        throw new Error('must not read');
      }, []),
    ).toEqual([]);
  });
});

describe('basketFit', () => {
  const legs = new Map<bigint, Set<string>>([
    [1n, new Set([WETH.toLowerCase(), WBTC.toLowerCase()])],
    [2n, new Set([WETH.toLowerCase(), WBTC.toLowerCase()])],
    [3n, new Set([WETH.toLowerCase(), LINK.toLowerCase()])],
  ]);
  it('fits a borrower whose every leg the lender named and whose amount is in range', () => {
    expect(basketFit(lender(1n, A), borrower(2n, B), legs)).toBe(true);
  });
  it('refuses a leg the lender did not name', () => {
    expect(basketFit(lender(1n, A), borrower(3n, B), legs)).toBe(false);
  });
  it('refuses a borrower amount outside the lender range or room', () => {
    expect(basketFit(lender(1n, A, { amount: 2_000n }), borrower(2n, B), legs)).toBe(false);
    expect(basketFit(lender(1n, A, { amountFilled: 4_500n }), borrower(2n, B), legs)).toBe(false);
  });
  it('refuses a partly filled borrower offer', () => {
    expect(basketFit(lender(1n, A), borrower(2n, B, { amountFilled: 1n }), legs)).toBe(false);
  });
  it('holds an all-or-nothing lender to its exact amount', () => {
    expect(basketFit(lender(1n, A, { fillMode: 1, amount: 1_000n, amountMax: 1_000n }), borrower(2n, B), legs)).toBe(true);
    expect(basketFit(lender(1n, A, { fillMode: 1, amount: 900n, amountMax: 1_000n }), borrower(2n, B), legs)).toBe(false);
  });
  it('refuses an offer whose legs were not read', () => {
    expect(basketFit(lender(9n, A), borrower(2n, B), legs)).toBe(false);
  });
});

describe('runBasketMatchWalk', () => {
  const legs = new Map<bigint, Set<string>>([
    [1n, new Set([WETH.toLowerCase(), WBTC.toLowerCase()])],
    [2n, new Set([WETH.toLowerCase()])],
    [3n, new Set([WBTC.toLowerCase()])],
  ]);

  it('matches a fitting pair once and takes the borrower out of the walk', async () => {
    const L1 = lender(1n, A);
    const L4 = lender(4n, C);
    legs.set(4n, new Set([WETH.toLowerCase()]));
    const sent: string[] = [];
    const io: WalkIo = {
      preview: async (L, Bo) => ok(Bo.amount, L.amountMax - L.amountFilled - Bo.amount),
      submit: async (L, Bo) => {
        sent.push(`${L.id}:${Bo.id}`);
        return { kind: 'matched' };
      },
    };
    const { r } = await walk([L1, L4, borrower(2n, B)], legs, io);
    expect(r.submits).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it('logs a simulated refusal by name and sends nothing for it', async () => {
    const io: WalkIo = {
      preview: async () => ok(1_000n, 4_000n),
      submit: async (): Promise<BasketSendOutcome> => ({ kind: 'refused', reason: 'BasketOpeningRefused' }),
    };
    const { r, lines } = await walk([lender(1n, A), borrower(2n, B)], legs, io);
    expect(r).toMatchObject({ submits: 0, attempts: 0, refused: 1 });
    expect(lines.some((l) => l.includes('BasketOpeningRefused'))).toBe(true);
  });

  it('skips a preview that is not Ok without sending', async () => {
    let submits = 0;
    const io: WalkIo = {
      preview: async () => ({ ...ok(0n, 0n), errorCode: 7 }),
      submit: async () => {
        submits += 1;
        return { kind: 'matched' };
      },
    };
    const { r } = await walk([lender(1n, A), borrower(2n, B)], legs, io);
    expect(r.previews).toBe(1);
    expect(submits).toBe(0);
  });

  it('stops when the keeper capacity is spent', async () => {
    const io: WalkIo = {
      preview: async () => ({ ...ok(0n, 0n), errorCode: 18 }),
      submit: async () => ({ kind: 'matched' }),
    };
    const { r } = await walk([lender(1n, A), borrower(2n, B), borrower(3n, C)], legs, io);
    expect(r.capacitySpent).toBe(true);
    expect(r.previews).toBe(1);
  });

  it('backs off the lender and the borrower after an uncertain send', async () => {
    const io: WalkIo = {
      preview: async () => ok(1_000n, 4_000n),
      submit: async () => ({ kind: 'uncertain' }),
    };
    const { r } = await walk([lender(1n, A), borrower(2n, B), borrower(3n, C)], legs, io);
    expect(r.attempts).toBe(1);
    expect([...r.uncertainBorrowers]).toHaveLength(1);
  });

  it('passes over a borrower another step left in flight', async () => {
    let previews = 0;
    const io: WalkIo = {
      preview: async () => {
        previews += 1;
        return ok(1_000n, 4_000n);
      },
      submit: async () => ({ kind: 'matched' }),
    };
    await walk([lender(1n, A), borrower(2n, B)], legs, io, new Set(['2']));
    expect(previews).toBe(0);
  });

  it('stops at a deferred send', async () => {
    const io: WalkIo = {
      preview: async () => ok(1_000n, 4_000n),
      submit: async () => ({ kind: 'deferred' }),
    };
    const { r } = await walk([lender(1n, A), borrower(2n, B), borrower(3n, C)], legs, io);
    expect(r).toMatchObject({ previews: 1, attempts: 0 });
  });

  it('sends at most the per-run cap', async () => {
    const offers: OfferLite[] = [];
    const many = new Map<bigint, Set<string>>();
    for (let i = 0; i < 10; i++) {
      const creator = `0x${(100 + i).toString(16).padStart(40, '0')}` as `0x${string}`;
      offers.push(lender(BigInt(100 + i), creator, { amountMax: 100_000n }));
      many.set(BigInt(100 + i), new Set([WETH.toLowerCase()]));
      const bc = `0x${(200 + i).toString(16).padStart(40, '0')}` as `0x${string}`;
      offers.push(borrower(BigInt(200 + i), bc));
      many.set(BigInt(200 + i), new Set([WETH.toLowerCase()]));
    }
    const io: WalkIo = {
      preview: async () => ok(1_000n, 1n),
      submit: async () => ({ kind: 'matched' }),
    };
    const { r } = await walk(offers, many, io);
    expect(r.attempts).toBe(BASKET_MAX_SUBMITS_PER_RUN);
  });

  it('takes the lower of its own caps and what the shared limits leave', async () => {
    const offers: OfferLite[] = [];
    const many = new Map<bigint, Set<string>>();
    for (let i = 0; i < 6; i++) {
      const lc = `0x${(300 + i).toString(16).padStart(40, '0')}` as `0x${string}`;
      const bc = `0x${(400 + i).toString(16).padStart(40, '0')}` as `0x${string}`;
      offers.push(lender(BigInt(300 + i), lc, { amountMax: 100_000n }), borrower(BigInt(400 + i), bc));
      many.set(BigInt(300 + i), new Set([WETH.toLowerCase()]));
      many.set(BigInt(400 + i), new Set([WETH.toLowerCase()]));
    }
    const io: WalkIo = {
      preview: async () => ok(1_000n, 1n),
      submit: async () => ({ kind: 'matched' }),
    };
    const sends = await walk(offers, many, io, new Set(), { previews: 2000, submits: 2 });
    expect(sends.r.attempts).toBe(2);
    const previews = await walk(offers.map((o) => ({ ...o, amountFilled: 0n })), many, io, new Set(), { previews: 3, submits: 25 });
    expect(previews.r.previews).toBe(3);
  });

  it('passes over a wallet the Terms rule refused, for the rest of the run', async () => {
    const notCurrent = new TermsNotCurrent();
    let previews = 0;
    const io: WalkIo = {
      preview: async () => {
        previews += 1;
        return ok(1_000n, 4_000n);
      },
      submit: async () => ({ kind: 'refused', reason: 'TermsNotAccepted' }),
      termsSide: async () => ({ side: 'b', block: { wallet: B, version: 4 } }),
    };
    const legs2 = new Map<bigint, Set<string>>([
      [1n, new Set([WETH.toLowerCase()])],
      [5n, new Set([WETH.toLowerCase()])],
      [2n, new Set([WETH.toLowerCase()])],
      [6n, new Set([WETH.toLowerCase()])],
    ]);
    // Borrower creator B has two offers; after the first refusal the second is
    // not previewed.
    await walk([lender(1n, A), lender(5n, C), borrower(2n, B), borrower(6n, B)], legs2, io, new Set(), undefined, notCurrent);
    expect(notCurrent.has(B)).toBe(true);
    expect(previews).toBe(1);
    expect(notCurrent.summary()).toContain('version 4');
  });
});

describe('submitBasketMatch', () => {
  const base = { diamond: USDC, chainId: 84532, notAfterMs: Date.now() + 60_000 };
  const preview = ok(1_000n, 0n);

  it('defers, sending nothing, when the simulation outlasts the walk deadline', async () => {
    let writes = 0;
    const ctx = {
      ...base,
      client: { simulateContract: () => new Promise(() => {}) },
      wallet: { account: { address: A }, chain: undefined, writeContract: async () => { writes += 1; return '0x1'; } },
    };
    const out = await submitBasketMatch(ctx as never, 1n, 2n, preview, Date.now() + 20);
    expect(out).toEqual({ kind: 'deferred' });
    expect(writes).toBe(0);
  });

  it('decodes a simulated refusal by its error name', async () => {
    const { BaseError, ContractFunctionRevertedError, encodeErrorResult } = await import('viem');
    const data = encodeErrorResult({ abi: BASKET_MATCH_ABI, errorName: 'FunctionDoesNotExist' });
    const ctx = {
      ...base,
      client: {
        simulateContract: async () => {
          const inner = new ContractFunctionRevertedError({ abi: BASKET_MATCH_ABI, data, functionName: 'matchBasketOffers' });
          throw new BaseError('simulation reverted', { cause: inner });
        },
      },
      wallet: { account: { address: A }, chain: undefined, writeContract: async () => '0x1' },
    };
    const out = await submitBasketMatch(ctx as never, 1n, 2n, preview, Date.now() + 10_000);
    expect(out).toEqual({ kind: 'refused', reason: 'FunctionDoesNotExist' });
  });

  it('reports a simulated refusal and sends nothing', async () => {
    let writes = 0;
    const ctx = {
      ...base,
      client: { simulateContract: async () => { throw new Error('execution reverted'); } },
      wallet: { account: { address: A }, chain: undefined, writeContract: async () => { writes += 1; return '0x1'; } },
    };
    const out = await submitBasketMatch(ctx as never, 1n, 2n, preview, Date.now() + 10_000);
    expect(out.kind).toBe('refused');
    expect(writes).toBe(0);
  });
});
