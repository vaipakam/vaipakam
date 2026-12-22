import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, type Log } from 'viem';
import { FILL_AON, type StoredOffer } from '../offers/acceptTerms';
import { balanceKey, type IntentSummary } from '../offers/intents';
import { allowanceKey, candidateSlots } from '../tx/allowanceOverride';
import {
  borrowNowCall,
  borrowNowLogs,
  NEW_BORROWING,
  previewBorrowCall,
  coverage,
  DEFAULT_BORROW_NOW,
  INSTANT_MARKET,
  instantRequest,
  offerCandidate,
  orderSources,
  replayFills,
  BEST_RATE,
  estimateFills,
  learnFrom,
  parseBorrowNow,
  planFrom,
  previewFrom,
  restOf,
  restRequestInput,
  allocateSlots,
  eligibleSlots,
  type BorrowNowTerms,
  type Candidate,
  type SourceOrder,
} from './borrowNow';
import { planBorrow, planChoice } from './borrowPlan';

type Hex = `0x${string}`;
const USDC: Hex = '0x00000000000000000000000000000000000000a1';
const WETH: Hex = '0x00000000000000000000000000000000000000b2';
const ME: Hex = '0x00000000000000000000000000000000000000c3';
const L1: Hex = '0x00000000000000000000000000000000000000d4';
const ZERO_ADDR: Hex = '0x0000000000000000000000000000000000000000';
const DIAMOND: Hex = '0x00000000000000000000000000000000000000e5';

const intent = (p: Partial<IntentSummary> = {}): IntentSummary => ({
  owner: L1,
  lendingAsset: USDC,
  collateralAsset: WETH,
  slot: 0,
  maxExposure: 1000n,
  minRateBps: 500n,
  maxInitLtvBps: 7000,
  maxDurationDays: 90,
  minFillAmount: 10n,
  requiresKeeperAuth: false,
  livePrincipal: 0n,
  couldFill: 800n,
  lendUntil: 0n,
  acceptsProRata: true,
  ...p,
});

const offer = (p: Partial<StoredOffer> = {}): StoredOffer =>
  ({
    id: 7n,
    creator: L1,
    offerType: 0,
    assetType: 0,
    lendingAsset: USDC,
    collateralAsset: WETH,
    amount: 300n,
    amountMax: 0n,
    amountFilled: 0n,
    interestRateBps: 600n,
    useFullTermInterest: false,
    accepted: false,
    durationDays: 30n,
    allowsPartialRepay: true,
    allowsPrepayListing: false,
    periodicInterestCadence: 0,
    lifecycleFlex: 0,
    ...p,
  }) as StoredOffer;

const WANT = { termDays: 30, allowsPartialRepay: true };

/** No network limit, for the ordering and replay cases. */
const ALL = Number.POSITIVE_INFINITY;
const NO_LIMIT = { maxFills: ALL, maxSources: ALL };
const terms: BorrowNowTerms = { lending: USDC, collateral: WETH, amount: 1000n, collateralOffered: 5n, termDays: 30, maxRateBps: 800n, allowsPartialRepay: true, order: BEST_RATE };

// Every slot here consents, so the two steps run back to back.
const slotCandidates = (xs: IntentSummary[], l: Hex, c: Hex, at: bigint, b: Hex, term: number, max: bigint, balances?: Map<string, bigint>) =>
  allocateSlots(eligibleSlots(xs, l, c, at, b, term, max), balances);
// The fills the protocol would make from the list it is handed, replayed in
// the chosen order up to `amount`. Only the slot and amount matter here.
const handed = (cs: Candidate[], order: SourceOrder = BEST_RATE, amount = 1000n) =>
  replayFills(orderSources(cs, order, ALL), amount).map((f) => ({ slot: f.candidate.source.slot, room: f.amount }));

/** The chosen order beside the other, with no signed order in play. */
const sourceChoice = (cs: readonly Candidate[], amount: bigint, order: SourceOrder, spread: bigint, limit: { maxFills: number; maxSources: number }) => {
  const t: BorrowNowTerms = { lending: USDC, collateral: WETH, amount, collateralOffered: 1n, termDays: 30, maxRateBps: 10_000n, allowsPartialRepay: true, order };
  const planIn = (x: BorrowNowTerms) => planBorrow(x, { kind: 'off' }, cs, { enabled: true, ...limit });
  return planChoice(planIn(t), t, spread, planIn);
};

describe('eligibleSlots + allocateSlots', () => {
  it('keeps a slot that fits, with its room the lower of exposure room and capital', () => {
    const c = slotCandidates([intent()], USDC, WETH, 0n, ME, 30, 800n);
    expect(c).toEqual([{ source: { kind: 0, owner: L1, slot: 0, offerId: 0n }, rateBps: 500n, room: 800n }]);
  });
  it('leaves out the borrower’s own, keeper-only, full-term-only, dearer, too-short and too-small slots', () => {
    const out = [
      intent({ owner: ME }),
      intent({ requiresKeeperAuth: true }),
      intent({ acceptsProRata: false }),
      intent({ minRateBps: 900n }),
      intent({ maxDurationDays: 20 }),
      intent({ couldFill: 5n }),
      intent({ collateralAsset: USDC }),
    ];
    expect(slotCandidates(out, USDC, WETH, 0n, ME, 30, 800n)).toEqual([]);
  });
  it('takes an owner’s slots against their one shared balance, cheapest first (#3811)', () => {
    // Two slots of one owner over a balance of 100, each reading 100: the
    // cheaper takes it all and the other is left out, never 200 between them.
    const two = [intent({ slot: 1, minRateBps: 600n, couldFill: 100n }), intent({ slot: 0, minRateBps: 500n, couldFill: 100n })];
    const balances = new Map([[balanceKey(L1, USDC), 100n]]);
    expect(handed(slotCandidates(two, USDC, WETH, 0n, ME, 30, 800n, balances))).toEqual([{ slot: 0, room: 100n }]);
    // A balance of 150 leaves 50 for the dearer slot, above its smallest fill.
    const more = new Map([[balanceKey(L1, USDC), 150n]]);
    expect(handed(slotCandidates(two, USDC, WETH, 0n, ME, 30, 800n, more))).toEqual([
      { slot: 0, room: 100n },
      { slot: 1, room: 50n },
    ]);
  });
  it('splits the shared balance among consenting slots only, so a cheaper slot without consent takes none of it', () => {
    // The cheaper slot 0 has no instant-fill consent; the caller drops it
    // before the split, so the dearer slot 1 keeps the whole balance.
    const cheapNoConsent = intent({ slot: 0, minRateBps: 500n, couldFill: 100n });
    const dearConsents = intent({ slot: 1, minRateBps: 600n, couldFill: 100n });
    const balances = new Map([[balanceKey(L1, USDC), 100n]]);
    const eligible = eligibleSlots([cheapNoConsent, dearConsents], USDC, WETH, 0n, ME, 30, 800n);
    expect(eligible).toHaveLength(2);
    const consenting = eligible.filter((i) => i.slot === 1);
    expect(handed(allocateSlots(consenting, balances))).toEqual([{ slot: 1, room: 100n }]);
  });
});

describe('allocateSlots against the amount wanted', () => {
  it('leaves out a cheaper slot whose smallest fill is above the request, so its sibling keeps the balance', () => {
    const cheapBigMin = intent({ slot: 0, minRateBps: 500n, couldFill: 100n, minFillAmount: 100n });
    const dearSmallMin = intent({ slot: 1, minRateBps: 600n, couldFill: 100n, minFillAmount: 1n });
    const balances = new Map([[balanceKey(L1, USDC), 100n]]);
    expect(handed(allocateSlots([cheapBigMin, dearSmallMin], balances, 50n), BEST_RATE, 50n)).toEqual([{ slot: 1, room: 50n }]);
  });
  it('caps each room at the request, leaving the rest of the balance to the next slot', () => {
    const a = intent({ slot: 0, minRateBps: 500n, couldFill: 100n, minFillAmount: 1n });
    const b = intent({ slot: 1, minRateBps: 600n, couldFill: 100n, minFillAmount: 1n });
    const balances = new Map([[balanceKey(L1, USDC), 100n]]);
    expect(handed(allocateSlots([a, b], balances, 60n))).toEqual([
      { slot: 0, room: 60n },
      { slot: 1, room: 40n },
    ]);
  });
});

describe('the shared balance follows the chosen order (#4096 r24)', () => {
  // One owner, balance 1,000: slot A lends 600 at 5.00%, slot B 1,000 at 5.25%.
  const A = intent({ slot: 0, minRateBps: 500n, couldFill: 600n, maxExposure: 600n, minFillAmount: 1n });
  const B = intent({ slot: 1, minRateBps: 525n, couldFill: 1000n, maxExposure: 1000n, minFillAmount: 1n });
  const balances = new Map([[balanceKey(L1, USDC), 1000n]]);
  const cands = allocateSlots([A, B], balances, 1000n);
  const fewest: SourceOrder = { kind: 'fewest-lenders', spreadBps: 50n };
  it('caps each slot at the whole balance only, leaving the split to the order', () => {
    expect(cands.map((c) => c.room)).toEqual([600n, 1000n]);
  });
  it('for fewest lenders, B draws the balance first and funds it alone', () => {
    expect(handed(cands, fewest)).toEqual([{ slot: 1, room: 1000n }]);
    expect(estimateFills(orderSources(cands, fewest, ALL), 1000n)).toMatchObject({ lenders: 1, covered: 1000n, acrossBps: 525n });
  });
  it('for best rate, A draws first and B lends the rest', () => {
    expect(handed(cands)).toEqual([
      { slot: 0, room: 600n },
      { slot: 1, room: 400n },
    ]);
    expect(estimateFills(orderSources(cands, BEST_RATE, ALL), 1000n)).toMatchObject({ lenders: 2, covered: 1000n, acrossBps: 510n });
  });
  it('estimates each order from its own split', () => {
    const fromBest = sourceChoice(cands, 1000n, BEST_RATE, 50n, NO_LIMIT);
    expect(fromBest.chosen).toMatchObject({ lenders: 2 });
    expect(fromBest.other.estimate).toMatchObject({ lenders: 1, acrossBps: 525n });
    const fromFewest = sourceChoice(cands, 1000n, fewest, 50n, NO_LIMIT);
    expect(fromFewest.chosen).toMatchObject({ lenders: 1 });
    expect(fromFewest.other.estimate).toMatchObject({ lenders: 2, acrossBps: 510n });
  });
  it('leaves out a slot the remainder no longer covers to its smallest fill', () => {
    const bigMin = intent({ slot: 0, minRateBps: 500n, couldFill: 600n, maxExposure: 600n, minFillAmount: 500n });
    const xs = allocateSlots([bigMin, B], balances, 1000n);
    expect(handed(xs, fewest)).toEqual([{ slot: 1, room: 1000n }]);
  });
});

describe('replayFills walks the list as the protocol does (#4096 r25)', () => {
  // 100 wanted. X's slot lends 50; Y has a balance of 100 over two slots, the
  // first with a smallest fill of 100, the second of 1.
  const X: Hex = '0x00000000000000000000000000000000000000f6';
  const x = intent({ owner: X, slot: 0, minRateBps: 500n, couldFill: 50n, maxExposure: 50n, minFillAmount: 1n });
  const y1 = intent({ slot: 1, minRateBps: 510n, couldFill: 100n, maxExposure: 100n, minFillAmount: 100n });
  const y2 = intent({ slot: 2, minRateBps: 520n, couldFill: 100n, maxExposure: 100n, minFillAmount: 1n });
  const balances = new Map([
    [balanceKey(X, USDC), 50n],
    [balanceKey(L1, USDC), 100n],
  ]);
  const cands = allocateSlots([x, y1, y2], balances, 100n);
  it('keeps every slot in the list, so a sibling is there when one is refused', () => {
    expect(orderSources(cands, BEST_RATE, ALL).map((c) => c.source.slot)).toEqual([0, 1, 2]);
  });
  it('skips the slot whose smallest fill no longer fits what is left, and fills the rest from its sibling', () => {
    const fills = replayFills(orderSources(cands, BEST_RATE, ALL), 100n);
    expect(fills.map((f) => [f.candidate.source.owner, f.candidate.source.slot, f.amount])).toEqual([
      [X, 0, 50n],
      [L1, 2, 50n],
    ]);
    expect(estimateFills(orderSources(cands, BEST_RATE, ALL), 100n)).toMatchObject({ lenders: 2, covered: 100n, acrossBps: 510n });
  });
  it('draws an owner’s balance only by a fill that is made', () => {
    // With 100 wanted and X absent, slot 1 takes the whole balance and slot 2 is not reached.
    const yOnly = allocateSlots([y1, y2], balances, 100n);
    expect(handed(yOnly, BEST_RATE, 100n)).toEqual([{ slot: 1, room: 100n }]);
  });
  it('counts only fills that are made against the fill bound', () => {
    expect(replayFills(orderSources(cands, BEST_RATE, ALL), 100n, 1)).toHaveLength(1);
  });
  it('takes an all-or-nothing offer only while its whole amount is still wanted, as the protocol does', () => {
    const aon = offerCandidate(7n, offer({ fillMode: FILL_AON, amount: 80n, amountMax: 80n }), USDC, WETH, ME, 800n, WANT);
    expect(aon).toMatchObject({ room: 80n, whole: true });
    const partial = offerCandidate(8n, offer({ interestRateBps: 700n, amount: 10n, amountMax: 100n }), USDC, WETH, ME, 800n, WANT);
    // X lends 50 first, so 50 is still wanted: the 80 all-or-nothing offer
    // is refused and skipped, and the dearer partial offer lends the rest.
    const list = orderSources([...allocateSlots([x], balances, 100n), aon!, partial!], BEST_RATE, ALL);
    expect(list.map((c) => c.source.offerId)).toEqual([0n, 7n, 8n]);
    expect(replayFills(list, 100n).map((f) => [f.candidate.source.offerId, f.amount])).toEqual([
      [0n, 50n],
      [8n, 50n],
    ]);
    // Asked for 130, 80 is still wanted after X, so the offer lends it whole.
    expect(replayFills(list, 130n).map((f) => [f.candidate.source.offerId, f.amount])).toEqual([
      [0n, 50n],
      [7n, 80n],
    ]);
  });
});

describe('offerCandidate', () => {
  it('takes an open lender offer that charges by time, at or under the limit', () => {
    expect(offerCandidate(7n, offer(), USDC, WETH, ME, 800n, WANT)).toEqual({
      source: { kind: 1, owner: '0x0000000000000000000000000000000000000000', slot: 0, offerId: 7n },
      rateBps: 600n,
      room: 300n,
      least: 300n,
    });
  });
  it('refuses a full-term, accepted, own, dearer or borrower offer', () => {
    expect(offerCandidate(7n, offer({ useFullTermInterest: true }), USDC, WETH, ME, 800n, WANT)).toBeNull();
    expect(offerCandidate(7n, offer({ accepted: true }), USDC, WETH, ME, 800n, WANT)).toBeNull();
    expect(offerCandidate(7n, offer({ creator: ME }), USDC, WETH, ME, 800n, WANT)).toBeNull();
    expect(offerCandidate(7n, offer({ interestRateBps: 900n }), USDC, WETH, ME, 800n, WANT)).toBeNull();
    expect(offerCandidate(7n, offer({ offerType: 1 }), USDC, WETH, ME, 800n, WANT)).toBeNull();
  });
  it('leaves out an offer the match rule would refuse for this request, before the cut', () => {
    expect(offerCandidate(7n, offer({ durationDays: 7n }), USDC, WETH, ME, 800n, WANT)).toBeNull();
    expect(offerCandidate(7n, offer({ durationDays: 60n }), USDC, WETH, ME, 800n, WANT)).not.toBeNull();
    expect(offerCandidate(7n, offer({ allowsPartialRepay: false }), USDC, WETH, ME, 800n, WANT)).toBeNull();
    expect(offerCandidate(7n, offer({ allowsPartialRepay: false, lifecycleFlex: 1 }), USDC, WETH, ME, 800n, WANT)).not.toBeNull();
    expect(offerCandidate(7n, offer({ allowsPrepayListing: true }), USDC, WETH, ME, 800n, WANT)).toBeNull();
    expect(offerCandidate(7n, offer({ allowsPrepayListing: true, lifecycleFlex: 2 }), USDC, WETH, ME, 800n, WANT)).not.toBeNull();
    expect(offerCandidate(7n, offer({ periodicInterestCadence: 1 }), USDC, WETH, ME, 800n, WANT)).toBeNull();
  });
  it('counts a range’s room from its ceiling less what is filled', () => {
    expect(offerCandidate(7n, offer({ amountMax: 500n, amountFilled: 200n }), USDC, WETH, ME, 800n, WANT)?.room).toBe(300n);
  });
});

describe('offerCandidate leaves out an offer that cannot fill (#4886 review)', () => {
  const at = (o: Partial<StoredOffer>, now?: bigint) => offerCandidate(7n, offer(o), USDC, WETH, ME, 800n, WANT, now);
  it('an offer past its own expiry, from the second it expires', () => {
    expect(at({ expiresAt: 100n }, 99n)).not.toBeNull();
    expect(at({ expiresAt: 100n }, 100n)).toBeNull();
    expect(at({ expiresAt: 0n }, 100n)).not.toBeNull();
  });
  it('one with less left than the least it lends in one fill', () => {
    expect(at({ amount: 50n, amountMax: 100n, amountFilled: 60n })).toBeNull();
    const c = at({ amount: 50n, amountMax: 100n, amountFilled: 0n })!;
    expect(replayFills([c], 40n)).toEqual([]);
    expect(replayFills([c], 60n)).toHaveLength(1);
  });
});

describe('orderSources', () => {
  it('orders by rate, then by room, and caps at the protocol’s limit', () => {
    const mk = (rate: bigint, room: bigint, slot: number): Candidate => ({ source: { kind: 0, owner: L1, slot, offerId: 0n }, rateBps: rate, room });
    const out = orderSources([mk(600n, 10n, 1), mk(500n, 5n, 2), mk(500n, 50n, 3)], BEST_RATE, ALL);
    expect(out.map((c) => c.source.slot)).toEqual([3, 2, 1]);
    const many = Array.from({ length: 20 }, (_, i) => mk(500n, 1n, i));
    // At most the network's source limit (#3985): a longer list is refused.
    expect(orderSources(many, BEST_RATE, 4)).toHaveLength(4);
    expect(orderSources(many, { kind: 'fewest-lenders', spreadBps: 50n }, 2)).toHaveLength(2);
  });
  it('for fewest lenders, among sources that each cover the amount takes the cheaper', () => {
    const mk = (rate: bigint, room: bigint, slot: number): Candidate => ({ source: { kind: 0, owner: L1, slot, offerId: 0n }, rateBps: rate, room });
    expect(orderSources([mk(540n, 5000n, 1), mk(500n, 300n, 2)], { kind: 'fewest-lenders', spreadBps: 50n }, ALL, 300n).map((c) => c.source.slot)).toEqual([2, 1]);
  });
  it('for fewest lenders, takes the largest within the accepted difference first, then the rest cheapest first', () => {
    const mk = (rate: bigint, room: bigint, slot: number): Candidate => ({ source: { kind: 0, owner: L1, slot, offerId: 0n }, rateBps: rate, room });
    const cands = [mk(500n, 100n, 1), mk(520n, 100n, 2), mk(540n, 1000n, 3), mk(600n, 5000n, 4)];
    expect(orderSources(cands, { kind: 'fewest-lenders', spreadBps: 50n }, ALL).map((c) => c.source.slot)).toEqual([3, 1, 2, 4]);
    expect(orderSources(cands, BEST_RATE, ALL).map((c) => c.source.slot)).toEqual([1, 2, 3, 4]);
  });
});

describe('learnFrom: the read corrected by the protocol’s answer (#4886 review)', () => {
  const mk = (rate: bigint, room: bigint, slot: number, more: Partial<Candidate> = {}): Candidate => ({ source: { kind: 0, owner: L1, slot, offerId: 0n }, rateBps: rate, room, ...more });
  const fill = (c: Candidate, amount: bigint, rateBps = c.rateBps) => ({ source: c.source, amount, rateBps, collateral: 0n });
  const a = mk(400n, 100n, 1);
  const b = mk(500n, 100n, 2);
  it('takes out a source passed over though it had something to lend', () => {
    expect(learnFrom([a, b], [a, b], [fill(b, 100n)], 150n, 8)).toEqual([b]);
  });
  it('learns nothing from an answer that agrees, nor about a source the walk never reached', () => {
    const cands = [a, b];
    expect(learnFrom(cands, cands, [fill(a, 100n)], 100n, 8)).toBe(cands);
    expect(learnFrom(cands, cands, [fill(a, 100n)], 200n, 1)).toBe(cands);
  });
  it('keeps a source passed over because it could not fit, as the walk expected', () => {
    const whole = mk(450n, 80n, 3, { whole: true });
    const cands = [a, whole, b];
    expect(learnFrom(cands, cands, [fill(a, 100n), fill(b, 50n)], 150n, 8)).toBe(cands);
  });
  it('carries the rate and the amount it really filled at', () => {
    expect(learnFrom([a, b], [a, b], [fill(a, 60n, 550n), fill(b, 90n)], 150n, 8)).toEqual([{ ...a, rateBps: 550n, room: 60n }, b]);
  });
});

describe('estimateFills and sourceChoice', () => {
  const mk = (rate: bigint, room: bigint, slot: number): Candidate => ({ source: { kind: 0, owner: L1, slot, offerId: 0n }, rateBps: rate, room });
  const cands = [mk(500n, 100n, 1), mk(520n, 100n, 2), mk(540n, 1000n, 3)];
  it('counts lenders and the rate across them, weighted by amount', () => {
    expect(estimateFills(orderSources(cands, BEST_RATE, ALL), 300n)).toEqual({ lenders: 3, covered: 300n, lowBps: 500n, highBps: 540n, acrossBps: 520n });
    expect(estimateFills(orderSources(cands, { kind: 'fewest-lenders', spreadBps: 50n }, ALL), 300n)).toEqual({ lenders: 1, covered: 300n, lowBps: 540n, highBps: 540n, acrossBps: 540n });
    expect(estimateFills([], 300n)).toBeNull();
    // #4067: the estimate stops at the network's fill bound.
    expect(estimateFills(orderSources(cands, BEST_RATE, ALL), 300n, 2)).toMatchObject({ lenders: 2 });
    expect(estimateFills(orderSources(cands, BEST_RATE, ALL), 300n, 2)!.covered).toBeLessThan(300n);
  });
  it('states the chosen order beside the other', () => {
    const c = sourceChoice(cands, 300n, BEST_RATE, 50n, NO_LIMIT);
    expect(c.chosen?.lenders).toBe(3);
    expect(c.other.order).toEqual({ kind: 'fewest-lenders', spreadBps: 50n });
    expect(c.other.estimate?.lenders).toBe(1);
  });
});

describe('the plan', () => {
  const sources = [
    { kind: 0 as const, owner: L1, slot: 0, offerId: 0n },
    { kind: 1 as const, owner: '0x0000000000000000000000000000000000000000' as Hex, slot: 0, offerId: 7n },
  ];
  const plan = planFrom(
    [
      1n,
      [
        { sourceIndex: 1n, loanId: 4n, amount: 300n, rateBps: 600n, collateral: 2n },
        { sourceIndex: 0n, loanId: 5n, amount: 400n, rateBps: 500n, collateral: 2n },
      ],
    ],
    sources,
  );
  it('reads each fill against its source and totals them', () => {
    expect(plan.total).toBe(700n);
    expect(plan.collateralLocked).toBe(4n);
    expect(plan.fills[0]!.source.offerId).toBe(7n);
  });
  it('states the coverage and exactly the rest', () => {
    expect(coverage(plan, 1000n)).toBe('part');
    expect(coverage(plan, 700n)).toBe('all');
    expect(coverage(null, 700n)).toBe('none');
    expect(restOf(terms, plan)).toEqual({ amount: 300n, collateral: 1n });
  });
  it('fills the request form with the rest and the same limits, interest by time', () => {
    const input = restRequestInput(terms, { amount: 300_000_000n, collateral: 10n ** 17n }, { lending: 6, collateral: 18 });
    expect(input).toMatchObject({ amount: '300', collateral: '0.1', rate: '8', customTerm: true, termDays: '30', fullTerm: false, allowsPartialRepay: true });
  });
  it('carries the shown figure as the least the transaction borrows', () => {
    expect(instantRequest(terms, 700n, 99n)).toMatchObject({ minTotal: 700n, validUntil: 99n, amountWanted: 1000n, kind: 0 });
  });
  it('#4475 — carries the stamp the review read as its bound, and none when given none', () => {
    expect(instantRequest(terms, 700n, 99n, { minLiquidationLtvBps: 8_000, maxLiqDiscountBps: 350 })).toMatchObject({ minLiquidationLtvBps: 8_000, maxLiqDiscountBps: 350 });
    expect(instantRequest(terms, 700n, 99n)).toMatchObject({ minLiquidationLtvBps: 0, maxLiqDiscountBps: 10_000 });
  });
  it('encodes against the compiled ABI, for the borrow and its preview, with a new borrowing (#4096)', () => {
    // Encoding is the check tsc alone missed: a field the contract adds that
    // the request leaves out throws here, as it did on every borrow.
    const req = instantRequest(terms, 700n, 99n);
    const sources = [{ kind: 0, owner: L1, slot: 2, offerId: 0n }, { kind: 1, owner: ZERO_ADDR, slot: 0, offerId: 7n }];
    const borrow = borrowNowCall(req, sources);
    const data = encodeFunctionData({ abi: borrow.abi, functionName: borrow.functionName, args: borrow.args });
    const back = decodeFunctionData({ abi: borrow.abi, data });
    expect(back.functionName).toBe('borrowInstant');
    expect(back.args?.[0]).toMatchObject({ borrowingId: NEW_BORROWING, minTotal: 700n, validUntil: 99n, amountWanted: 1000n });
    const sent = back.args?.[1] as readonly { kind: number; owner: Hex; slot: number; offerId: bigint }[];
    expect(sent.map((x) => ({ ...x, owner: x.owner.toLowerCase() }))).toEqual(sources);
    const preview = previewBorrowCall(req, sources, ME);
    expect(() => encodeFunctionData({ abi: preview.abi, functionName: preview.functionName, args: preview.args })).not.toThrow();
  });
});

describe('parseBorrowNow', () => {
  it('parses exact figures', () => {
    const r = parseBorrowNow({ ...DEFAULT_BORROW_NOW, amount: '100', collateral: '0.5', rate: '7.5' }, USDC, WETH, { lending: 6, collateral: 18 }, 365);
    expect(r).toEqual({
      ok: true,
      terms: { lending: USDC, collateral: WETH, amount: 100_000_000n, collateralOffered: 5n * 10n ** 17n, termDays: 30, maxRateBps: 750n, allowsPartialRepay: true, order: BEST_RATE },
    });
  });
  it('reads the spread only for fewest lenders', () => {
    const base = { ...DEFAULT_BORROW_NOW, amount: '100', collateral: '0.5', rate: '7.5' };
    const r = parseBorrowNow({ ...base, order: 'fewest-lenders', spread: '0.25' }, USDC, WETH, { lending: 6, collateral: 18 }, 365);
    expect(r.ok && r.terms.order).toEqual({ kind: 'fewest-lenders', spreadBps: 25n });
    expect(parseBorrowNow({ ...base, order: 'fewest-lenders', spread: '' }, USDC, WETH, { lending: 6, collateral: 18 }, 365)).toEqual({ ok: false, errors: { spread: 'empty' } });
    expect(parseBorrowNow({ ...base, spread: 'x' }, USDC, WETH, { lending: 6, collateral: 18 }, 365).ok).toBe(true);
  });
  it('names each field it cannot read; the rate is never filled in', () => {
    const r = parseBorrowNow({ ...DEFAULT_BORROW_NOW, amount: '1.0000001', days: '999' }, USDC, WETH, { lending: 6, collateral: 18 }, 365);
    expect(r).toEqual({ ok: false, errors: { amount: 'decimals', collateral: 'empty', days: 'high', rate: 'empty' } });
  });
});

describe('borrowNowLogs', () => {
  const ev = (name: string, args: Record<string, unknown>): Log => {
    const item = (INSTANT_MARKET as readonly { type: string; name?: string; inputs?: readonly { name: string; type: string; indexed?: boolean; components?: unknown }[] }[]).find(
      (x) => x.type === 'event' && x.name === name,
    )!;
    const topics = (encodeEventTopics as (p: unknown) => Hex[])({ abi: [item], eventName: name, args }) as Hex[];
    const plain = item.inputs!.filter((i) => !i.indexed);
    const data = encodeAbiParameters(plain as never, plain.map((i) => args[i.name]) as never);
    return { address: DIAMOND, topics, data } as unknown as Log;
  };
  it('reads the total, the loans and the skipped count for this borrower', () => {
    const borrowed = (INSTANT_MARKET as readonly { type: string; name?: string; inputs?: readonly { name: string; type: string; components?: unknown }[] }[]).find(
      (x) => x.name === 'InstantBorrowed',
    )!;
    const args: Record<string, unknown> = {};
    for (const i of borrowed.inputs!) {
      if (i.name === 'borrower') args[i.name] = ME;
      else if (i.type === 'address') args[i.name] = USDC;
      else if (i.name === 'totalBorrowed') args[i.name] = 700n;
      else if (i.name === 'collateralLocked') args[i.name] = 4n;
      else if (i.name === 'fromWallet') args[i.name] = 1n;
      else if (i.type.endsWith('[]')) args[i.name] = [];
      else args[i.name] = 2n;
    }
    const opened = (INSTANT_MARKET as readonly { type: string; name?: string; inputs?: readonly { name: string; type: string }[] }[]).find((x) => x.name === 'InstantLoanOpened')!;
    const oargs: Record<string, unknown> = {};
    for (const i of opened.inputs!) oargs[i.name] = i.name === 'loanId' ? 42n : 1n;
    const out = borrowNowLogs([ev('InstantLoanOpened', oargs), ev('InstantBorrowed', args)], DIAMOND, ME);
    expect(out).toEqual({ total: 700n, collateralLocked: 4n, fromWallet: 1n, loans: [42n], skipped: 0 });
    expect(borrowNowLogs([ev('InstantBorrowed', { ...args, borrower: L1 })], DIAMOND, ME)).toBeNull();
  });
});

describe('allowance override', () => {
  it('keys a plain mapping the Solidity way and tries the common slots first', () => {
    expect(allowanceKey(ME, DIAMOND, 1n)).toMatch(/^0x[0-9a-f]{64}$/);
    expect(allowanceKey(ME, DIAMOND, 1n)).not.toBe(allowanceKey(ME, DIAMOND, 2n));
    const slots = candidateSlots();
    expect(slots.slice(0, 2)).toEqual([1n, 2n]);
    expect(new Set(slots).size).toBe(slots.length);
  });
});

describe('previewFrom (#3786)', () => {
  const a = { kind: 1 as const, owner: L1, slot: 0, offerId: 7n };
  const b = { kind: 0 as const, owner: L1, slot: 2, offerId: 0n };
  it('reads fills and skips against the sources sent, with the vault and wallet split', () => {
    const p = previewFrom([[{ sourceIndex: 1n, amount: 60n, rateBps: 500n, collateral: 90n }], [{ sourceIndex: 0n, reason: '0x1234' }], 60n, 40n, 20n], [a, b]);
    expect(p.plan).toEqual({ fills: [{ source: b, amount: 60n, rateBps: 500n, collateral: 90n }], total: 60n, collateralLocked: 90n });
    expect(p.skipped).toEqual([{ source: a, reason: '0x1234' }]);
    expect([p.fromVault, p.fromWallet]).toEqual([40n, 20n]);
  });
  it('refuses a preview naming a source the borrow did not send', () => {
    expect(() => previewFrom([[{ sourceIndex: 2n, amount: 1n, rateBps: 1n, collateral: 1n }], [], 1n, 0n, 0n], [a, b])).toThrow(/did not send/);
    expect(() => previewFrom([[], [{ sourceIndex: 5n, reason: '0x' }], 0n, 0n, 0n], [a])).toThrow(/did not send/);
  });
});
