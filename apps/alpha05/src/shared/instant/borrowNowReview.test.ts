import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OwnStateClient } from '../../chain/ownRail';
import { collateralCeiling, walletDrawCeiling, type BorrowNowTerms, type Candidate, type InstantSource } from './borrowNow';
import type { SignedSource, SignedState } from './signedSources';

type Hex = `0x${string}`;
const LEND = '0x00000000000000000000000000000000000000a1' as Hex;
const COLL = '0x00000000000000000000000000000000000000b2' as Hex;
const MAKER = '0x00000000000000000000000000000000000000c3' as Hex;
const ME = '0x00000000000000000000000000000000000000d4' as Hex;
const DIAMOND = '0x00000000000000000000000000000000000000ee' as Hex;
const ZERO = '0x0000000000000000000000000000000000000000' as Hex;

const world = vi.hoisted(() => ({
  config: { enabled: true, maxFills: 8, maxSources: 12 },
  signed: null as unknown,
  // `fails`: listed, and refused when a fill is tried; `real`: the rate a fill
  // gets where it is not the one read; `floor`: the collateral it needs for
  // each unit lent, times ten.
  offers: [] as { id: bigint; rate: bigint; room: bigint; fails?: true; real?: bigint; floor?: bigint }[],
  wallet: 0n,
  asks: [] as { amount: bigint; sources: readonly { offerId: bigint }[] }[],
}));

vi.mock('./signedSources', async (orig) => ({ ...(await orig<object>()), groupedBorrowOn: () => true, readSignedSources: async () => world.signed }));
vi.mock('./borrowNow', async (orig) => ({
  ...(await orig<object>()),
  readInstantConfig: async () => world.config,
  offerCandidate: (id: bigint, o: { rate: bigint; room: bigint }): Candidate => ({ source: { kind: 1, owner: ZERO, slot: 0, offerId: id }, rateBps: o.rate, room: o.room }),
}));
vi.mock('../offers/intents', async (orig) => ({ ...(await orig<object>()), readLenderIntents: async () => ({ intents: [], at: 0n, balances: new Map(), scanned: 0, total: 0n }) }));
vi.mock('../offers/reads', async (orig) => ({
  ...(await orig<object>()),
  readPairOfferIds: async () => ({ ids: world.offers.map((o) => o.id), total: BigInt(world.offers.length) }),
  readOffer: async (_c: unknown, _d: Hex, id: bigint) => world.offers.find((o) => o.id === id),
  tokenAcceptsApproval: async () => true,
}));
vi.mock('../risk/riskNeed', () => ({ readRiskNeed: async () => null }));
vi.mock('../offers/initiationFee', async (orig) => ({ ...(await orig<object>()), readLifTerms: async () => null }));
vi.mock('../vault/spendable', () => ({ readVaultSpendable: async () => 0n }));
vi.mock('../risk/openingStamp', async (orig) => ({ ...(await orig<object>()), readStampBasis: async () => ({ lendingClass: 'liquid', collateralClass: 'liquid', stamp: null }) }));
vi.mock('../tx/allowanceOverride', () => ({ findAllowanceOverride: async () => [] }));
vi.mock('../tx/deadline', async (orig) => ({ ...(await orig<object>()), chainValidUntil: async () => 1n }));
// The protocol's walk, on the offers above: each source up to its room.
vi.mock('../tx/simulate', () => ({
  askThrough: async (_own: unknown, ask: (c: unknown) => Promise<unknown>) =>
    ask({
      simulateContract: async ({ args }: { args: readonly [{ amountWanted: bigint; collateralOffered: bigint }, readonly InstantSource[]] }) => {
        const [req, sources] = args;
        world.asks.push({ amount: req.amountWanted, sources });
        let left = req.amountWanted;
        let coll = req.collateralOffered;
        const fills: { sourceIndex: bigint; amount: bigint; rateBps: bigint; collateral: bigint }[] = [];
        sources.forEach((s, i) => {
          const o = world.offers.find((x) => x.id === s.offerId)!;
          const take = o.room < left ? o.room : left;
          if (take === 0n || o.fails) return;
          const share = take === left ? coll : (take * req.collateralOffered) / req.amountWanted;
          if (share > world.wallet) return;
          if (o.floor !== undefined && share * 10n < take * o.floor) return;
          left -= take;
          coll -= share;
          fills.push({ sourceIndex: BigInt(i), amount: take, rateBps: o.real ?? o.rate, collateral: share });
        });
        // As the protocol: a borrow that fills nothing reverts.
        if (fills.length === 0) throw new Error('InstantBelowLeast');
        return { result: [0n, fills] };
      },
    }).then(
      (value) => ({ kind: 'answered', value }),
      (error: unknown) => ({ kind: 'reverted', error }),
    ),
}));
vi.mock('../eligibility/refusal', async (orig) => ({ ...(await orig<object>()), refusalFromError: (e: Error) => ({ code: e.message, reason: e.message, reopensAt: null, remedy: null }) }));

const { readBorrowNowReview } = await import('./borrowNowReview');

const own = {
  account: ME,
  read: async (f: (c: unknown) => Promise<unknown>) => ({ value: await f({ readContract: async ({ functionName }: { functionName: string }) => (functionName === 'balanceOf' ? world.wallet : 0n) }) }),
} as unknown as OwnStateClient;
const terms: BorrowNowTerms = { lending: LEND, collateral: COLL, amount: 100n, collateralOffered: 1000n, termDays: 30, maxRateBps: 1000n, allowsPartialRepay: false, order: { kind: 'best-rate' } };
const order = (rateBps: bigint, amount: bigint, collateral: bigint): SignedSource =>
  ({ order: { orderHash: `0x${rateBps}`, order: { signer: MAKER, lendingAsset: LEND } }, rateBps, amount, collateral, fee: 0n, makerFree: 10_000n }) as unknown as SignedSource;
const read = (sources: SignedSource[], capacity: number | null = 8): SignedState => ({ kind: 'read', grouping: 'in-transaction', capacity, sources, left: 0, bookPartial: false });
const review = (t: Partial<BorrowNowTerms> = {}) => readBorrowNowReview(own, DIAMOND, { ...terms, ...t }, 'me', {} as never);

beforeEach(() => {
  Object.assign(world, { config: { enabled: true, maxFills: 8, maxSources: 12 }, signed: read([]), offers: [], wallet: 10_000n, asks: [] });
});

describe('readBorrowNowReview with signed orders (#4886 review)', () => {
  it('a borrow the signed order covers asks the wallet for that order’s collateral alone', async () => {
    world.signed = read([order(400n, 100n, 500n)]);
    world.offers = [{ id: 1n, rate: 600n, room: 1000n }];
    world.wallet = 500n;
    const r = await review();
    expect(r.state).toEqual({ kind: 'plan', plan: { fills: [], total: 0n, collateralLocked: 0n } });
    expect(r.walletPart).toBe(500n);
    expect(walletDrawCeiling(r)).toBe(500n);
    expect(collateralCeiling(r)).toBe(500n);
    expect(world.asks).toHaveLength(0);
  });

  it('with the market off, a signed order fills though a cheaper standing source is listed', async () => {
    world.config.enabled = false;
    world.signed = read([order(400n, 100n, 500n)]);
    world.offers = [{ id: 1n, rate: 300n, room: 1000n }];
    const r = await review();
    expect(r.state.kind).toBe('plan');
    expect(r.signedFills).toHaveLength(1);
    expect(r.sources).toEqual([]);
  });

  it('names only as many instant sources as the borrowing has places left', async () => {
    world.signed = read([order(400n, 100n, 100n)], 2);
    world.offers = [
      { id: 1n, rate: 500n, room: 50n },
      { id: 2n, rate: 600n, room: 50n },
    ];
    const r = await review({ amount: 200n });
    expect(r.signedFills).toHaveLength(1);
    expect(r.sources.map((s) => s.offerId)).toEqual([1n]);
    expect(r.state.kind === 'plan' && r.state.plan.total).toBe(50n);
    expect(r.maxFills).toBe(2);
    expect(world.asks).toHaveLength(2);
  });

  it('an instant market that fills nothing leaves the signed fills and their collateral alone', async () => {
    world.signed = read([order(400n, 100n, 500n)]);
    world.offers = [{ id: 1n, rate: 600n, room: 0n }];
    const r = await review({ amount: 200n });
    expect(r.state.kind).toBe('plan');
    expect(r.walletPart).toBe(500n);
  });

  it('beside an instant borrow the wallet must hold both parts', async () => {
    world.signed = read([order(400n, 100n, 500n)]);
    world.offers = [{ id: 1n, rate: 600n, room: 1000n }];
    world.wallet = 700n;
    expect((await review({ amount: 200n })).state).toEqual({ kind: 'short-collateral', have: 700n, need: 1000n });
  });

  it('with no signed order the review is the instant borrow’s own', async () => {
    world.offers = [{ id: 1n, rate: 600n, room: 1000n }];
    const r = await review();
    expect(r.state.kind === 'plan' && r.state.plan.total).toBe(100n);
    expect(r.walletPart).toBe(1000n);
    expect(r.maxFills).toBe(8);
  });
});

describe('the plan follows what the protocol answers (#4886 review)', () => {
  it('a cheaper standing source that cannot fill does not displace a signed order that can', async () => {
    world.signed = read([order(500n, 100n, 500n)]);
    world.offers = [{ id: 1n, rate: 400n, room: 1000n, fails: true }];
    const r = await review();
    expect(r.signedFills).toHaveLength(1);
    expect(r.state.kind).toBe('plan');
    expect(r.walletPart).toBe(500n);
    expect(world.asks).toHaveLength(1);
  });
  it('nor does one that would lend at a dearer rate than it was read at', async () => {
    world.signed = read([order(500n, 100n, 500n)]);
    world.offers = [{ id: 1n, rate: 400n, room: 1000n, real: 700n }];
    expect((await review()).signedFills).toHaveLength(1);
  });
  it('a source past the most one borrow may name is reached once those before it cannot fill', async () => {
    world.config.maxSources = 1;
    world.offers = [
      { id: 1n, rate: 400n, room: 1000n, fails: true },
      { id: 2n, rate: 500n, room: 1000n },
    ];
    const r = await review();
    expect(r.sources.map((s) => s.offerId)).toEqual([2n]);
    expect(r.state.kind === 'plan' && r.state.plan.total).toBe(100n);
  });
  it('asks once when the answer is the one expected', async () => {
    world.offers = [{ id: 1n, rate: 400n, room: 1000n }];
    await review();
    expect(world.asks).toHaveLength(1);
  });
  it('stops after a bounded number of rounds, and says no source when none fills', async () => {
    world.config.maxSources = 1;
    world.offers = Array.from({ length: 9 }, (_, i) => ({ id: BigInt(i + 1), rate: 400n + BigInt(i), room: 1000n, fails: true as const }));
    const r = await review();
    expect(r.state.kind).toBe('none-found');
    expect(world.asks).toHaveLength(4);
  });
  it('a signed order that takes the collateral the rest needs gives way when the instant borrow alone gives more', async () => {
    world.signed = read([order(400n, 100n, 900n)]);
    world.offers = [{ id: 1n, rate: 500n, room: 1000n, floor: 20n }];
    const r = await review({ amount: 200n });
    expect(r.signedFills).toHaveLength(0);
    expect(r.state.kind === 'plan' && r.state.plan.total).toBe(200n);
  });
  it('says what the wallet lacks when only a signed order could fill', async () => {
    world.signed = read([order(400n, 100n, 500n)]);
    world.wallet = 499n;
    expect((await review()).state).toEqual({ kind: 'short-collateral', have: 499n, need: 500n });
  });
});
