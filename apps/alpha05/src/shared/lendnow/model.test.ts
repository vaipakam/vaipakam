import { describe, expect, it } from 'vitest';
import { offer, BORROWER, TLIQ } from '../offers/testOffer';
import type { AcceptPreview } from '../offers/reads';
import type { IntentSummary } from '../offers/intents';
import type { IntentVerdict } from '../autolend/whyIntent';
import {
  byTimeWaited,
  confirmationsOf,
  filtersFromSlot,
  fundingOf,
  NO_LIMITS,
  bestRateBps,
  walletRateBps,
  NO_FILTERS,
  openingHealthBps,
  passes,
  pickAmount,
  pickRefusals,
  slotKey,
  togglePick,
  unaccountedPicks,
  picksOutside,
  dropPicks,
  bestLtvBps,
  totalsOf,
  waitedSeconds,
  type LendPick,
  type WaitingRequest,
} from './model';
import { indexRequest, oldestFirst } from './reads';

type Hex = `0x${string}`;
const OTHER: Hex = '0x5555555555555555555555555555555555555555';
const E18 = 10n ** 18n;

function preview(over: Partial<AcceptPreview> = {}): AcceptPreview {
  return {
    effectivePrincipal: 1n * E18,
    interestRateBps: 900n,
    collateralAmount: 5000n * E18,
    lifEstimate: 0n,
    collateralResidualRefund: 0n,
    error: 'None',
    referralCut: 0n,
    ...over,
  };
}

function slot(over: Partial<IntentSummary> = {}): IntentSummary {
  return {
    owner: OTHER,
    lendingAsset: offer().lendingAsset,
    collateralAsset: TLIQ,
    slot: 0,
    maxExposure: 10n * E18,
    minRateBps: 400n,
    maxInitLtvBps: 6_000,
    maxDurationDays: 60,
    minFillAmount: 0n,
    requiresKeeperAuth: false,
    livePrincipal: 0n,
    couldFill: 3n * E18,
    lendUntil: 0n,
    acceptsProRata: false,
    ...over,
  };
}

const OK: IntentVerdict = { intentError: 0, matchError: 0, riskBlock: 0, matchRateBps: 900n, matchAmount: E18, reqCollateral: E18, spendsPriorityCredit: false, refusal: '0x' };
const RATIO = { kind: 'ratio', ltvBps: 5_000n, liqLtvBps: 8_000n } as const;
const REFUSED: IntentVerdict = { ...OK, intentError: 3 };

function request(id: bigint, over: Partial<WaitingRequest> = {}): WaitingRequest {
  return {
    offer: offer({ id, offerType: 1, creator: BORROWER }),
    createdAt: 1_000n,
    amount: 1n * E18,
    rateBps: 900n,
    refinanceLoanId: null,
    price: { kind: 'ratio', ltvBps: 5_000n, liqLtvBps: 8_000n },
    ltvCap: { kind: 'bps', bps: 7_000n },
    wallet: { kind: 'ok', preview: preview() },
    slots: [],
    ...over,
  };
}

const rowsOf = (...rs: WaitingRequest[]) => new Map(rs.map((r) => [r.offer.id, r]));

describe('fundingOf', () => {
  it('offers the wallet when the preview refuses nothing and the wallet holds the amount', () => {
    const f = fundingOf(request(1n), 2n * E18);
    expect(f.usable).toEqual([{ kind: 'wallet' }]);
    expect(f.wallet).toBeNull();
    expect(f.noSlot).toBe(true);
  });

  it('states the shortfall with both figures', () => {
    expect(fundingOf(request(1n), E18 - 1n).wallet).toEqual({ kind: 'short', have: E18 - 1n, need: E18 });
  });

  it('never offers the wallet against an unread balance', () => {
    const f = fundingOf(request(1n), null);
    expect(f.usable).toEqual([]);
    expect(f.wallet).toEqual({ kind: 'unread' });
  });

  it('passes on the protocol refusal', () => {
    const r = request(1n, { wallet: { kind: 'refused', why: { kind: 'refused', error: 'InsufficientCollateral' as never } } });
    expect(fundingOf(r, 10n * E18).wallet?.kind).toBe('refused');
  });

  it('offers a setting whose preview refuses nothing and explains one that refuses', () => {
    const good = slot({ slot: 0 });
    const bad = slot({ slot: 1 });
    const r = request(1n, { slots: [{ slot: good, fill: E18, verdict: OK, price: RATIO }, { slot: bad, fill: E18, verdict: REFUSED, price: RATIO }] });
    const f = fundingOf(r, null);
    expect(f.usable).toEqual([{ kind: 'slot', collateral: TLIQ, slot: 0 }]);
    expect(f.slots).toEqual([{ slot: bad, verdict: REFUSED }]);
    expect(f.noSlot).toBe(false);
  });

  it('checks the lender\'s loan-to-value limit against the setting\'s own ratio', () => {
    const tight = { kind: 'ratio', ltvBps: 7_500n, liqLtvBps: 8_000n } as const;
    const r = request(1n, { slots: [{ slot: slot(), fill: E18, verdict: OK, price: tight }] });
    expect(fundingOf(r, null, { ...NO_LIMITS, maxLtvBps: 8_000n }).usable).toEqual([{ kind: 'slot', collateral: TLIQ, slot: 0 }]);
    const f = fundingOf(r, null, { ...NO_LIMITS, maxLtvBps: 7_000n });
    expect(f.usable).toEqual([]);
    expect(f.slots).toEqual([{ slot: slot(), verdict: OK, outside: 'aboveLimit' }]);
    const unread = request(1n, { slots: [{ slot: slot(), fill: E18, verdict: OK, price: { kind: 'unread' } as never }] });
    expect(fundingOf(unread, null, { ...NO_LIMITS, maxLtvBps: 7_000n }).usable).toEqual([]);
  });

  it('treats an unanswered preview as not usable', () => {
    const r = request(1n, { slots: [{ slot: slot(), fill: E18, verdict: null, price: RATIO }] });
    expect(fundingOf(r, null).usable).toEqual([]);
  });

  it('keeps a wallet whose only refusal the lender can clear in the review, and names the step', () => {
    const r = request(1n, { wallet: { kind: 'step', preview: preview(), need: 'tier' } });
    const f = fundingOf(r, 2n * E18);
    expect(f.usable).toEqual([{ kind: 'wallet' }]);
    expect(f.walletStep).toBe('tier');
    expect(fundingOf(request(1n), 2n * E18).walletStep).toBeNull();
  });

  it('holds back a setting whose fill rate is below the lowest rate, by its own rate', () => {
    const cheap: IntentVerdict = { ...OK, matchRateBps: 900n };
    const r = request(1n, { rateBps: 1_200n, slots: [{ slot: slot(), fill: E18, verdict: cheap, price: RATIO }] });
    const f = fundingOf(r, null, { ...NO_LIMITS, minRateBps: 1_000n });
    expect(f.usable).toEqual([]);
    expect(f.slots).toEqual([{ slot: slot(), verdict: cheap, outside: 'belowRate' }]);
    expect(fundingOf(r, null, { ...NO_LIMITS, minRateBps: 900n }).usable).toEqual([{ kind: 'slot', collateral: TLIQ, slot: 0 }]);
  });

  it('holds the wallet to the rate its preview opens at, not the stored one (Codex #4505 r6)', () => {
    // A rate-linked request stored at 10% whose effective rate is 6% now.
    const r = request(1n, { rateBps: 1_000n, wallet: { kind: 'ok', preview: preview({ interestRateBps: 600n }) } });
    expect(walletRateBps(r)).toBe(600n);
    const f = fundingOf(r, 2n * E18, { ...NO_LIMITS, minRateBps: 800n });
    expect(f.usable).toEqual([]);
    expect(f.wallet).toEqual({ kind: 'outside', reason: 'belowRate', amount: E18, rateBps: 600n });
    // The list keeps a request while some route's rate meets the filter.
    expect(passes(r, { ...NO_FILTERS, minRateBps: 800n })).toBe(false);
    const withSlot = request(2n, { rateBps: 500n, wallet: { kind: 'ok', preview: preview({ interestRateBps: 500n }) }, slots: [{ slot: slot(), fill: E18, verdict: OK, price: RATIO }] });
    expect(bestRateBps(withSlot)).toBe(900n);
    expect(passes(withSlot, { ...NO_FILTERS, minRateBps: 800n })).toBe(true);
  });

  it('holds each route to the amount range on what it would lend (Codex #4505 r5)', () => {
    // A ranged request: the wallet accepts the lower 1, a slot fills 3.
    const big: IntentVerdict = { ...OK, matchAmount: 3n * E18 };
    const r = request(1n, { slots: [{ slot: slot(), fill: 3n * E18, verdict: big, price: RATIO }] });
    const capped = fundingOf(r, 2n * E18, { ...NO_LIMITS, amountMax: 2n * E18 });
    expect(capped.usable).toEqual([{ kind: 'wallet' }]);
    expect(capped.slots).toEqual([{ slot: slot(), verdict: big, outside: 'outsideAmount' }]);
    const floored = fundingOf(r, 2n * E18, { ...NO_LIMITS, amountMin: 2n * E18 });
    expect(floored.usable).toEqual([{ kind: 'slot', collateral: TLIQ, slot: 0 }]);
    expect(floored.wallet).toEqual({ kind: 'outside', reason: 'outsideAmount', amount: E18, rateBps: 900n });
    // A slot whose room caps it below the lender's least is held back too.
    const small: IntentVerdict = { ...OK, matchAmount: E18 / 2n };
    const r2 = request(1n, { slots: [{ slot: slot(), fill: E18 / 2n, verdict: small, price: RATIO }] });
    expect(fundingOf(r2, null, { ...NO_LIMITS, amountMin: E18 }).slots[0].outside).toBe('outsideAmount');
  });
});

describe('filters', () => {
  it('starts empty and keeps everything', () => {
    expect(passes(request(1n), NO_FILTERS)).toBe(true);
  });

  it('fills from a setting only its own limits', () => {
    expect(filtersFromSlot(slot({ minFillAmount: 5n }))).toEqual({
      collateral: TLIQ,
      maxLtvBps: 6_000n,
      maxTermDays: 60n,
      minRateBps: 400n,
      amountMin: 5n,
      amountMax: null,
    });
    expect(filtersFromSlot(slot({ maxInitLtvBps: 0, maxDurationDays: 0, minRateBps: 0n })).maxLtvBps).toBeNull();
  });

  it('keeps under a loan-to-value filter only requests whose ratio was read', () => {
    const f = { ...NO_FILTERS, maxLtvBps: 6_000n };
    expect(passes(request(1n), f)).toBe(true);
    expect(passes(request(1n, { price: { kind: 'ratio', ltvBps: 6_500n, liqLtvBps: 8_000n } }), f)).toBe(false);
    expect(passes(request(1n, { price: { kind: 'unread' } }), f)).toBe(false);
    expect(passes(request(1n, { price: { kind: 'illiquid' } }), f)).toBe(false);
  });

  it('keeps a request while a slot route opens under the loan-to-value filter (Codex #4505 r10)', () => {
    // The wallet accept opens at 60%; a slot locks more collateral and opens at 40%.
    const low = { kind: 'ratio', ltvBps: 4_000n, liqLtvBps: 8_000n } as const;
    const r = request(1n, { price: { kind: 'ratio', ltvBps: 6_000n, liqLtvBps: 8_000n }, slots: [{ slot: slot(), fill: E18, verdict: OK, price: low }] });
    expect(bestLtvBps(r)).toBe(4_000n);
    const f = { ...NO_FILTERS, maxLtvBps: 5_000n };
    expect(passes(r, f)).toBe(true);
    // Each route is still held to the limit on its own ratio.
    expect(fundingOf(r, 2n * E18, f).usable).toEqual([{ kind: 'slot', collateral: TLIQ, slot: 0 }]);
    // A refused slot is not a route.
    const refused = request(2n, { price: { kind: 'ratio', ltvBps: 6_000n, liqLtvBps: 8_000n }, slots: [{ slot: slot(), fill: E18, verdict: REFUSED, price: low }] });
    expect(passes(refused, f)).toBe(false);
  });

  it('applies collateral, term, rate and amount', () => {
    const r = request(1n);
    expect(passes(r, { ...NO_FILTERS, collateral: OTHER })).toBe(false);
    expect(passes(r, { ...NO_FILTERS, collateral: TLIQ.toUpperCase() as Hex })).toBe(true);
    expect(passes(r, { ...NO_FILTERS, maxTermDays: 29n })).toBe(false);
    expect(passes(r, { ...NO_FILTERS, minRateBps: 901n })).toBe(false);
    // A fixed-size request (its most equals its amount) is held to the range as is.
    const fixed = request(3n, { offer: offer({ id: 3n, offerType: 1, creator: BORROWER, amountMax: E18 }) });
    expect(passes(fixed, { ...NO_FILTERS, amountMin: E18 + 1n })).toBe(false);
    expect(passes(fixed, { ...NO_FILTERS, amountMax: E18 - 1n })).toBe(false);
    // A ranged request stays listed while its range meets the lender's.
    const ranged = request(2n, { offer: offer({ id: 2n, offerType: 1, creator: BORROWER, amountMax: 5n * E18 }) });
    expect(passes(ranged, { ...NO_FILTERS, amountMin: 3n * E18 })).toBe(true);
    expect(passes(ranged, { ...NO_FILTERS, amountMin: 6n * E18 })).toBe(false);
  });
});

describe('order and figures', () => {
  it('orders by time waited, longest first, then by offer number', () => {
    const rows = [request(3n, { createdAt: 50n }), request(2n, { createdAt: 10n }), request(1n, { createdAt: 50n })];
    expect(byTimeWaited(rows).map((r) => r.offer.id)).toEqual([2n, 1n, 3n]);
  });

  it('counts time waited to the read block, never below zero', () => {
    expect(waitedSeconds({ createdAt: 100n }, 160n)).toBe(60n);
    expect(waitedSeconds({ createdAt: 200n }, 160n)).toBe(0n);
  });

  it('states the health factor at opening only with a ratio', () => {
    expect(openingHealthBps({ kind: 'ratio', ltvBps: 5_000n, liqLtvBps: 8_000n })).toBe(16_000n);
    expect(openingHealthBps({ kind: 'illiquid' })).toBeNull();
    expect(openingHealthBps({ kind: 'ratio', ltvBps: 0n, liqLtvBps: 8_000n })).toBeNull();
  });

  it('a wallet pick moves the protocol figure, a setting pick its fill', () => {
    const r = request(1n, { wallet: { kind: 'ok', preview: preview({ effectivePrincipal: 7n }) }, slots: [{ slot: slot(), fill: 9n, verdict: OK, price: RATIO }] });
    expect(pickAmount(r, { kind: 'wallet' })).toBe(7n);
    expect(pickAmount(r, { kind: 'slot', collateral: TLIQ, slot: 0 })).toBe(9n);
  });
});

describe('picks', () => {
  const a = request(1n, { slots: [{ slot: slot(), fill: 2n * E18, verdict: OK, price: RATIO }] });
  const b = request(2n, { slots: [{ slot: slot(), fill: 2n * E18, verdict: OK, price: RATIO }] });
  const rows = rowsOf(a, b);

  it('one pick per request; the same source again drops it', () => {
    let p: LendPick[] = [];
    p = togglePick(p, 1n, { kind: 'wallet' });
    p = togglePick(p, 1n, { kind: 'slot', collateral: TLIQ, slot: 0 });
    expect(p).toEqual([{ offerId: 1n, source: { kind: 'slot', collateral: TLIQ, slot: 0 } }]);
    expect(togglePick(p, 1n, { kind: 'slot', collateral: TLIQ.toLowerCase() as Hex, slot: 0 })).toEqual([]);
  });

  it('totals the wallet, the shared balance and each setting apart', () => {
    const t = totalsOf(
      [
        { offerId: 1n, source: { kind: 'wallet' } },
        { offerId: 2n, source: { kind: 'slot', collateral: TLIQ, slot: 0 } },
      ],
      rows,
    );
    expect(t.wallet).toBe(E18);
    expect(t.balance).toBe(2n * E18);
    expect(t.bySlot.get(slotKey(TLIQ, 0))).toBe(2n * E18);
  });

  it('refuses a setting past what it could fill, and any pick against an unread figure', () => {
    const picks: LendPick[] = [
      { offerId: 1n, source: { kind: 'slot', collateral: TLIQ, slot: 0 } },
      { offerId: 2n, source: { kind: 'slot', collateral: TLIQ, slot: 0 } },
    ];
    const out = pickRefusals(picks, rows, { wallet: null, balance: 10n * E18 }, [slot()]);
    expect(out).toEqual([{ kind: 'slot', collateral: TLIQ, slot: 0, total: 4n * E18, have: 3n * E18 }]);
    const unread = pickRefusals([{ offerId: 1n, source: { kind: 'wallet' } }], rows, { wallet: null, balance: null }, []);
    expect(unread).toEqual([{ kind: 'wallet', total: E18, have: null }]);
  });

  it('a setting no longer listed has nothing to lend', () => {
    const out = pickRefusals([{ offerId: 1n, source: { kind: 'slot', collateral: TLIQ, slot: 0 } }], rows, { wallet: null, balance: 10n * E18 }, []);
    expect(out).toEqual([{ kind: 'slot', collateral: TLIQ, slot: 0, total: 2n * E18, have: 0n }]);
  });

  it('names the picks the current read does not cover', () => {
    const picks: LendPick[] = [
      { offerId: 1n, source: { kind: 'wallet' } },
      { offerId: 9n, source: { kind: 'wallet' } },
    ];
    expect(unaccountedPicks(picks, rows)).toEqual([{ offerId: 9n, source: { kind: 'wallet' } }]);
    expect(unaccountedPicks(picks.slice(0, 1), rows)).toEqual([]);
  });

  it('nothing refused within every figure', () => {
    expect(pickRefusals([{ offerId: 1n, source: { kind: 'wallet' } }], rows, { wallet: E18, balance: null }, [])).toEqual([]);
  });
});

describe('confirmationsOf', () => {
  const rows = rowsOf(request(1n), request(2n), request(3n, { slots: [{ slot: slot(), fill: E18, verdict: OK, price: RATIO }] }));
  const wallet = (id: bigint): LendPick => ({ offerId: id, source: { kind: 'wallet' } });

  it('needs no approval within the allowance left', () => {
    expect(confirmationsOf([wallet(1n), wallet(2n)], rows, 2n * E18, false)).toEqual({ approvals: 0, signatures: 2, transactions: 2 });
  });

  it('approves each short pick its own amount, with a reset where the token needs one', () => {
    expect(confirmationsOf([wallet(1n), wallet(2n)], rows, E18 / 2n, true)).toEqual({ approvals: 3, signatures: 2, transactions: 5 });
    expect(confirmationsOf([wallet(1n), wallet(2n)], rows, E18 / 2n, false)).toEqual({ approvals: 2, signatures: 2, transactions: 4 });
  });

  it('states the higher count when the reset was not read', () => {
    expect(confirmationsOf([wallet(1n)], rows, 1n, null).approvals).toBe(2);
  });

  it('a setting fill needs no approval and no signature', () => {
    expect(confirmationsOf([{ offerId: 3n, source: { kind: 'slot', collateral: TLIQ, slot: 0 } }], rows, 0n, null)).toEqual({ approvals: 0, signatures: 0, transactions: 1 });
  });
});

describe('index rows', () => {
  const row = { offerId: 9, offerType: 1, assetType: 0, collateralAssetType: 0, createdAt: 500 };

  it('keeps ERC-20 borrow requests with their posted time', () => {
    expect(indexRequest(row)).toEqual({ id: 9n, createdAt: 500n });
  });

  it('drops lender offers, other kinds and rows it cannot read', () => {
    expect(indexRequest({ ...row, offerType: 0 })).toBeNull();
    expect(indexRequest({ ...row, collateralAssetType: 1 })).toBeNull();
    expect(indexRequest({ ...row, createdAt: 'soon' })).toBeNull();
  });

  it('orders oldest first', () => {
    expect(oldestFirst([{ id: 5n, createdAt: 20n }, { id: 9n, createdAt: 10n }, { id: 4n, createdAt: 20n }])).toEqual([9n, 4n, 5n]);
  });
});

describe('picksOutside', () => {
  it('flags a pick the current filters or funding no longer allow, and drops only those (Codex #4505 r10)', () => {
    const a = request(1n, { price: { kind: 'ratio', ltvBps: 6_000n, liqLtvBps: 8_000n } });
    const b = request(2n);
    const rows = rowsOf(a, b);
    const picks = [
      { offerId: 1n, source: { kind: 'wallet' } as const },
      { offerId: 2n, source: { kind: 'wallet' } as const },
    ];
    expect(picksOutside(picks, rows, NO_FILTERS, 5n * E18)).toEqual([]);
    // Tightening the limit to 50% puts the 60% pick outside.
    const out = picksOutside(picks, rows, { ...NO_FILTERS, maxLtvBps: 5_000n }, 5n * E18);
    expect(out).toEqual([picks[0]]);
    expect(dropPicks(picks, out)).toEqual([picks[1]]);
    // A slot pick whose preview now refuses is outside too.
    const c = request(3n, { slots: [{ slot: slot(), fill: E18, verdict: REFUSED, price: RATIO }] });
    const slotPick = { offerId: 3n, source: { kind: 'slot', collateral: TLIQ, slot: 0 } as const };
    expect(picksOutside([slotPick], rowsOf(c), NO_FILTERS, 5n * E18)).toEqual([slotPick]);
    // A pick the read does not cover is not judged here.
    expect(picksOutside([{ offerId: 9n, source: { kind: 'wallet' } }], rows, NO_FILTERS, 5n * E18)).toEqual([]);
  });
});
