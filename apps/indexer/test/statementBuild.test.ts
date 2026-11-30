/**
 * #4103 — the activity statement's rows (LenderKitDesign §12): one test per
 * mapping row, then the design's scenarios on the pure builder.
 */
import { describe, expect, it } from 'vitest';
import {
  FEE_UNSTATED,
  MARK_HOLDER_DERIVED,
  MARK_HOLDER_UNCERTAIN,
  MARK_UNDECODED,
  buildLoanView,
  buildStatement,
  holderAt,
  toDecimal,
  valueOf,
  type Acquisition,
  type LoanOpening,
  type StatementEvent,
  type StatementInput,
  type StoredPrice,
} from '../src/statement/build';
import { FALLBACK_MOVE, ROW_RULES, holderNamedRules, type AmountRef, type RowRule } from '../src/statement/rowTable';

const CHAIN = 84532;
const USDC = '0x' + 'ee'.repeat(20);
const WETH = '0x' + 'dd'.repeat(20);
const PREPAY = '0x' + 'cc'.repeat(20);
const VPFI = '0x' + 'bb'.repeat(20);
const LENDER = '0x' + 'a1'.repeat(20);
const BORROWER = '0x' + 'a2'.repeat(20);
const BUYER = '0x' + 'a3'.repeat(20);
const T0 = 1_800_000_000;
const DAY = 86_400;

const opening = (over: Partial<LoanOpening> = {}): LoanOpening => ({
  principalAsset: USDC,
  collateralAsset: WETH,
  prepayAsset: PREPAY,
  collateralAmount: '5000',
  assetType: 0,
  interestRateBps: 500,
  durationDays: 30,
  dueTimestamp: T0 + 30 * DAY,
  openedAt: T0,
  lender: LENDER,
  borrower: BORROWER,
  ...over,
});

let logIx = 0;
const ev = (kind: string, args: Record<string, unknown>, o: { block?: number; at?: number; tx?: string; loanId?: number | null } = {}): StatementEvent => ({
  block: o.block ?? 100,
  logIndex: logIx++,
  txIndex: 0,
  txHash: o.tx ?? '0x' + 'f'.repeat(64),
  blockAt: o.at ?? T0 + DAY,
  kind,
  loanId: o.loanId === undefined ? 1 : o.loanId,
  args: { loanId: '1', ...args },
});

const holders = (lender = LENDER, borrower = BORROWER): Acquisition[] => [
  { loanId: 1, wallet: lender, role: 'lender', fromAt: T0, block: 10, logIndex: 0 },
  { loanId: 1, wallet: borrower, role: 'borrower', fromAt: T0, block: 10, logIndex: 0 },
];

function input(wallet: string, events: StatementEvent[], over: Partial<StatementInput> = {}): StatementInput {
  return {
    wallet,
    chainId: CHAIN,
    from: T0,
    to: T0 + 365 * DAY,
    events,
    acquisitions: holders(),
    openings: new Map([[1, opening()]]),
    prices: new Map(),
    undecodedTx: new Set(),
    ...over,
  };
}

// ─── One test per mapping row ─────────────────────────────────────────────

/** Arguments that make a rule's `when` hold (the rules without one need none). */
const WHEN_ARGS: Record<string, Record<string, unknown>> = {
  'ForcedSaleSettled.lenderPaid': { kind: 2 },
  'FallbackCustodyMoved.toLender': { move: FALLBACK_MOVE.ToLender },
  'FallbackCustodyMoved.toMatcher': { move: FALLBACK_MOVE.MatchToMatcher },
  'FallbackCustodyMoved.toTreasuryOrBackstop': { move: FALLBACK_MOVE.ToTreasury },
  'IntegratorShareSettled.amount': { delivered: true },
  'ReferralShareSettled.share': { outcome: 0 },
  'StagingDelivered.amount': { venue: 2 },
};

/** Distinct values for every field a rule reads, so each figure is checkable. */
function fixtureArgs(rule: RowRule): { args: Record<string, unknown>; parties: Record<string, string> } {
  const args: Record<string, unknown> = { asset: USDC, ...(WHEN_ARGS[rule.id] ?? {}) };
  const parties: Record<string, string> = {};
  let n = 1000;
  const setAmount = (ref: AmountRef | undefined) => {
    if (!ref) return;
    if ('arg' in ref && args[ref.arg] === undefined) args[ref.arg] = String((n += 111));
    if ('sum' in ref) for (const f of ref.sum) if (args[f] === undefined) args[f] = String((n += 111));
  };
  setAmount(rule.amount);
  setAmount(rule.counter?.amount);
  for (const a of [rule.asset, rule.counter?.asset]) if (a && typeof a === 'object' && 'arg' in a && args[a.arg] === undefined) args[a.arg] = USDC;
  rule.legs.forEach((l, i) => {
    if ('arg' in l.party) {
      const w = '0x' + (0x10 + i).toString(16).padStart(2, '0').repeat(20);
      args[l.party.arg] = w;
      parties[l.party.arg] = w;
    }
    if (l.fee) {
      if ('arg' in l.fee && args[l.fee.arg] === undefined) args[l.fee.arg] = '7';
      if ('sum' in l.fee) for (const f of l.fee.sum) if (args[f] === undefined) args[f] = '3';
      if ('diff' in l.fee) {
        if (args[l.fee.diff.less] === undefined) args[l.fee.diff.less] = String(Number(args[l.fee.diff.from] ?? 1000) - 9);
      }
    }
  });
  return { args, parties };
}

function expectedAmount(rule: RowRule, args: Record<string, unknown>): string | null {
  const ref = rule.amount;
  // No event states this amount: the row is there, with an empty amount.
  if ('unstated' in ref) return null;
  if ('arg' in ref) return String(args[ref.arg]);
  if ('sum' in ref) return ref.sum.reduce((s, f) => s + BigInt(String(args[f])), 0n).toString();
  return '5000';
}

describe('statement rows: one test per mapping row', () => {
  for (const rule of ROW_RULES) {
    it(rule.id, () => {
      const { args, parties } = fixtureArgs(rule);
      const e = ev(rule.event, args);
      for (const leg of rule.legs) {
        const wallet = 'arg' in leg.party ? parties[leg.party.arg]! : leg.party.holder === 'lender' ? LENDER : BORROWER;
        const st = buildStatement(input(wallet, [e]), VPFI);
        const row = st.rows.find((r) => r.rule === rule.id && r.kind === leg.kind && r.direction === leg.direction);
        expect(row, `${rule.id} / ${leg.kind} for ${wallet}`).toBeDefined();
        expect(row!.amount).toBe(expectedAmount(rule, args));
        if ('unstated' in rule.amount) {
          expect(row!.valueReason).toBe('amount not stated');
          expect(row!.priceDetail).toBe(rule.amount.unstated);
        }
        expect(row!.side).toBe(leg.side);
        expect(row!.asset).not.toBeNull();
        if (leg.fee) expect(row!.fee).not.toBeNull();
        // A party the event does not name is derived, and the row says so.
        expect(row!.markCodes.includes('holder-derived')).toBe('holder' in leg.party);
      }
      // A wallet the event does not concern gets no row from it.
      expect(buildStatement(input(BUYER, [e], { acquisitions: holders() }), VPFI).rows.filter((r) => r.rule === rule.id)).toEqual([]);
    });
  }
});

// ─── The design's scenarios ───────────────────────────────────────────────

describe('statement rows: parties derived from the position history', () => {
  for (const id of holderNamedRules()) {
    it(`${id} marks every holder-derived row, and a same-block tie as a tie`, () => {
      const rule = ROW_RULES.find((r) => r.id === id)!;
      const { args } = fixtureArgs(rule);
      const e = ev(rule.event, args, { block: 100, at: T0 + DAY });
      for (const leg of rule.legs) {
        if (!('holder' in leg.party)) continue;
        const side = leg.party.holder;
        const exact = buildStatement(input(side === 'lender' ? LENDER : BORROWER, [e]), VPFI).rows.filter((r) => r.rule === id && r.kind === leg.kind);
        expect(exact.length).toBe(1);
        expect(exact[0]!.markCodes).toContain('holder-derived');
        // Two holders placed only by time, both in the event's own second: a tie, for both, never a guess.
        const tied: Acquisition[] = [
          { loanId: 1, wallet: LENDER, role: side, fromAt: T0, block: null, logIndex: null },
          { loanId: 1, wallet: BUYER, role: side, fromAt: T0 + DAY, block: null, logIndex: null },
        ];
        for (const w of [LENDER, BUYER]) {
          const rows = buildStatement(input(w, [e], { acquisitions: tied }), VPFI).rows.filter((r) => r.rule === id && r.kind === leg.kind);
          expect(rows.length).toBe(1);
          expect(rows[0]!.markCodes).toEqual(['holder-uncertain']);
        }
      }
    });
  }
});

describe('statement rows: scenarios', () => {
  const repay = (over: Record<string, unknown> = {}, o = {}) =>
    ev('LoanSettlementBreakdown', { principal: '1000000', interest: '50000', lateFee: '0', treasuryShare: '1000', ...over }, o);

  it('shows the lender and the borrower mirror rows of one repayment', () => {
    const events = [repay()];
    const l = buildStatement(input(LENDER, events)).rows;
    const b = buildStatement(input(BORROWER, events)).rows;
    expect(l.map((r) => [r.kind, r.direction, r.amount, r.fee])).toEqual([
      ['Principal returned', 'in', '1000000', null],
      ['Interest received', 'in', '50000', '1000'],
    ]);
    expect(b.map((r) => [r.kind, r.direction, r.amount])).toEqual([
      ['Principal repaid', 'out', '1000000'],
      ['Interest paid', 'out', '50000'],
    ]);
  });

  it('places a loan bought mid-life: the buyer has the rows after the purchase, the seller before', () => {
    const acq: Acquisition[] = [...holders(), { loanId: 1, wallet: BUYER, role: 'lender', fromAt: T0 + 5 * DAY, block: 150, logIndex: 3 }];
    const before = ev('LoanInterestPaid', { gross: '100', asset: USDC }, { block: 120, at: T0 + 2 * DAY, tx: '0x01' });
    const after = ev('LoanInterestPaid', { gross: '200', asset: USDC }, { block: 200, at: T0 + 9 * DAY, tx: '0x02' });
    const seller = buildStatement(input(LENDER, [before, after], { acquisitions: acq })).rows;
    const buyer = buildStatement(input(BUYER, [before, after], { acquisitions: acq })).rows;
    expect(seller.map((r) => r.amount)).toEqual(['100']);
    expect(buyer.map((r) => r.amount)).toEqual(['200']);
  });

  it('shows a seller paid inside the period for a loan sold before it, and takes it off the holder’s receipt', () => {
    const acq: Acquisition[] = [...holders(), { loanId: 1, wallet: BUYER, role: 'lender', fromAt: T0 + DAY, block: 110, logIndex: 0 }];
    const tx = '0x03';
    const events = [
      repay({ interest: '500', treasuryShare: '10' }, { block: 300, at: T0 + 40 * DAY, tx }),
      ev('SellerInterestPaid', { seller: LENDER, asset: USDC, gross: '120', net: '118', credited: '0' }, { block: 300, at: T0 + 40 * DAY, tx }),
    ];
    const period = { from: T0 + 30 * DAY };
    const seller = buildStatement(input(LENDER, events, { acquisitions: acq, ...period })).rows;
    expect(seller.map((r) => [r.kind, r.amount, r.fee])).toEqual([['Seller interest received', '120', '2']]);
    const holder = buildStatement(input(BUYER, events, { acquisitions: acq, ...period })).rows;
    const interest = holder.find((r) => r.kind === 'Interest received')!;
    expect(interest.amount).toBe('380');
    expect(interest.fee).toBe('8');
  });

  it('shows a default with collateral received in place of a sale', () => {
    const e = ev('FallbackCustodyMoved', { move: FALLBACK_MOVE.ToLender, asset: WETH, amount: '4000', counterparty: LENDER });
    const l = buildStatement(input(LENDER, [e])).rows;
    expect(l.map((r) => [r.kind, r.direction, r.asset, r.amount, r.counterAsset])).toEqual([
      ['Collateral received instead', 'in', WETH, '4000', USDC],
    ]);
    const b = buildStatement(input(BORROWER, [e])).rows;
    expect(b.map((r) => [r.kind, r.direction])).toEqual([['Collateral handed over', 'out']]);
  });

  it('still shows interest re-lent by an Auto-lend slot as received on the repayment day', () => {
    // The re-lend is a new loan's opening, a separate row; the interest row stays.
    const events = [
      repay({ interest: '300' }, { tx: '0x04', at: T0 + 30 * DAY }),
      ev('LoanInitiated', { loanId: '2', lender: LENDER, borrower: BUYER, principal: '1000300' }, { loanId: 2, tx: '0x04', at: T0 + 30 * DAY }),
    ];
    const rows = buildStatement(input(LENDER, events, { openings: new Map([[1, opening()], [2, opening()]]) })).rows;
    expect(rows.map((r) => [r.kind, r.amount, r.at])).toEqual([
      ['Principal returned', '1000000', T0 + 30 * DAY],
      ['Interest received', '300', T0 + 30 * DAY],
      ['Principal lent', '1000300', T0 + 30 * DAY],
    ]);
  });

  it('shows a reward row', () => {
    const e = ev('InteractionRewardsClaimed', { user: LENDER, amount: '42' }, { loanId: null });
    const rows = buildStatement(input(LENDER, [e]), VPFI).rows;
    expect(rows.map((r) => [r.kind, r.asset, r.amount, r.side])).toEqual([['Reward received', VPFI, '42', null]]);
  });

  it('values a row from its stored price, and leaves a refused price empty with its reason', () => {
    const e = repay({ principal: '2500000', interest: '0' }, { block: 400 });
    const priced = new Map<string, StoredPrice>([
      ['400|' + USDC, { status: 'priced', price: '99990000', priceDecimals: 8, assetDecimals: 6, unit: 'USD', reason: null }],
    ]);
    const row = buildStatement(input(LENDER, [e], { prices: priced })).rows[0]!;
    expect(row).toMatchObject({ value: '2.49975', unit: 'USD', amountDecimal: '2.5', valueReason: null });
    const refused = new Map<string, StoredPrice>([
      ['400|' + USDC, { status: 'refused', price: null, priceDecimals: null, assetDecimals: 6, unit: 'USD', reason: 'StalePriceData' }],
    ]);
    const r2 = buildStatement(input(LENDER, [e], { prices: refused })).rows[0]!;
    expect(r2).toMatchObject({ value: null, valueReason: 'price not trusted at that block', priceDetail: 'StalePriceData', amountDecimal: '2.5' });
  });

  it('says "no price for this asset" when the guard has no feed for it', () => {
    const none = new Map<string, StoredPrice>([
      ['400|' + USDC, { status: 'refused', price: null, priceDecimals: null, assetDecimals: 6, unit: 'USD', reason: 'NoPriceFeed' }],
    ]);
    const row = buildStatement(input(LENDER, [repay({}, { block: 400 })], { prices: none })).rows[0]!;
    expect(row).toMatchObject({ value: null, valueReason: 'no price for this asset', priceDetail: 'NoPriceFeed' });
  });

  it('reads an event from before the build as "not recorded"', () => {
    const row = buildStatement(input(LENDER, [repay()])).rows[0]!;
    expect(row).toMatchObject({ value: null, valueReason: 'not recorded', amountDecimal: null, amount: '1000000' });
  });

  it('keeps a seller claim open at the period end open in the per-loan view', () => {
    const events = [
      ev('SellerInterestClaimRecorded', { seller: LENDER, grossAdded: '90', grossOwed: '90', openClaims: '1' }, { at: T0 + 2 * DAY }),
      ev('SellerInterestPaid', { seller: LENDER, asset: USDC, gross: '30', net: '29', credited: '0' }, { at: T0 + 3 * DAY }),
      ev('SellerInterestClaimClosed', { seller: LENDER, grossOwed: '90', netOwed: '88', asset: USDC, paid: '58', credited: '0', fullyPaid: true }, { at: T0 + 50 * DAY }),
    ];
    const open = buildLoanView(input(LENDER, events, { to: T0 + 10 * DAY }), 1);
    expect(open.sellerClaim).toEqual({ grossOwed: '90', grossPaid: '30', open: true });
    const closed = buildLoanView(input(LENDER, events), 1);
    expect(closed.sellerClaim).toEqual({ grossOwed: '90', grossPaid: '88', open: false });
    expect(open.terms?.interestRateBps).toBe(500);
  });

  it('states the opening fee as a row with no amount, and its total as incomplete', () => {
    const e = ev('LoanInitiated', { lender: LENDER, borrower: BORROWER, principal: '1000000', collateralAmount: '5000' });
    const st = buildStatement(input(BORROWER, [e]));
    const fee = st.rows.find((r) => r.kind === 'Opening fee paid');
    expect(fee).toMatchObject({ direction: 'out', amount: null, value: null, valueReason: 'amount not stated' });
    expect(fee!.priceDetail).toBeTruthy();
    // The borrowed principal is stated in full beside it; only the fee is unknown.
    expect(st.rows.find((r) => r.kind === 'Principal received')?.amount).toBe('1000000');
    expect(st.totals.find((t) => t.direction === 'out')?.incomplete).toBe(true);
  });

  it('marks a row and its totals when its transaction holds an unread event', () => {
    const e = repay({}, { tx: '0x05' });
    const st = buildStatement(input(LENDER, [e], { undecodedTx: new Set(['0x05']) }));
    expect(st.rows.every((r) => r.marks.includes(MARK_UNDECODED))).toBe(true);
    expect(st.totals.every((t) => t.incomplete)).toBe(true);
    expect(st.marks).toContainEqual({ code: 'unread-event', block: null, text: MARK_UNDECODED });
    expect(st.rows[0]!.markCodes).toEqual(['holder-derived', 'unread-event']);
  });

  it('marks a row whose holder cannot be placed exactly in its block', () => {
    const acq: Acquisition[] = [
      { loanId: 1, wallet: LENDER, role: 'lender', fromAt: T0, block: null, logIndex: null },
      { loanId: 1, wallet: BUYER, role: 'lender', fromAt: T0 + DAY, block: null, logIndex: null },
      { loanId: 1, wallet: BORROWER, role: 'borrower', fromAt: T0, block: null, logIndex: null },
    ];
    const rows = buildStatement(input(LENDER, [repay()], { acquisitions: acq })).rows;
    expect(rows.length).toBe(2);
    expect(rows.every((r) => r.marks.includes(MARK_HOLDER_UNCERTAIN))).toBe(true);
  });

  it('says a receipt carries no fee because its route does not state the share', () => {
    const e = ev('LoanInterestPaid', { gross: '100', asset: USDC });
    const row = buildStatement(input(LENDER, [e])).rows[0]!;
    expect(row).toMatchObject({ fee: null, feeReason: FEE_UNSTATED });
  });

  it('does not show LoanInterestPaid twice beside a richer statement of the same payment', () => {
    const tx = '0x06';
    const events = [repay({}, { tx }), ev('LoanInterestPaid', { gross: '50000', asset: USDC }, { tx })];
    const rows = buildStatement(input(LENDER, events)).rows;
    expect(rows.filter((r) => r.kind === 'Interest received').length).toBe(1);
  });

  it('filters by period, asset and loan', () => {
    const events = [
      repay({}, { at: T0 + DAY }),
      ev('InteractionRewardsClaimed', { user: LENDER, amount: '5' }, { loanId: null, at: T0 + 2 * DAY }),
      repay({}, { at: T0 + 100 * DAY }),
    ];
    expect(buildStatement(input(LENDER, events, { to: T0 + 50 * DAY }), VPFI).rows.length).toBe(3);
    expect(buildStatement(input(LENDER, events, { asset: VPFI }), VPFI).rows.map((r) => r.kind)).toEqual(['Reward received']);
    expect(buildStatement(input(LENDER, events, { loanId: 1 }), VPFI).rows.length).toBe(4);
  });

  it('sums totals per asset and direction, and says when a value is missing', () => {
    const priced = new Map<string, StoredPrice>([
      ['100|' + USDC, { status: 'priced', price: '100000000', priceDecimals: 8, assetDecimals: 6, unit: 'USD', reason: null }],
    ]);
    const events = [repay({}, { block: 100 }), repay({}, { block: 101 })];
    const t = buildStatement(input(LENDER, events, { prices: priced })).totals;
    expect(t).toEqual([
      { asset: USDC, direction: 'in', rows: 4, amount: '2100000', incomplete: false, value: '1.05', unit: 'USD', valueIncomplete: true },
    ]);
  });

  it('uses none of the refused words in any row kind or note', () => {
    const banned = /\b(income|gain|loss|profit|yield|apy|earnings?|taxable|capital|escrow|custody|pool|deposit|syndicat\w*|safe)\b/i;
    for (const r of ROW_RULES) for (const l of r.legs) expect(`${l.kind} ${l.note ?? ''}`).not.toMatch(banned);
    expect(FEE_UNSTATED + MARK_UNDECODED + MARK_HOLDER_UNCERTAIN + MARK_HOLDER_DERIVED).not.toMatch(banned);
  });
});

describe('statement arithmetic', () => {
  it('states values exactly', () => {
    expect(valueOf(1_500_000n, 200_000_000n, 8, 6)).toBe('3');
    expect(valueOf(1n, 1n, 8, 18)).toBe('0.00000000000000000000000001');
    expect(toDecimal(1234n, 2)).toBe('12.34');
    expect(toDecimal(1200n, 2)).toBe('12');
  });

  it('places the holder by the event that made it', () => {
    const acq: Acquisition[] = [
      { loanId: 1, wallet: LENDER, role: 'lender', fromAt: T0, block: 10, logIndex: 0 },
      { loanId: 1, wallet: BUYER, role: 'lender', fromAt: T0 + DAY, block: 100, logIndex: 5 },
    ];
    const at = (logIndex: number) => ({ ...ev('X', {}, { block: 100, at: T0 + DAY }), logIndex });
    expect(holderAt(acq, 1, 'lender', at(4))).toEqual({ wallet: LENDER, exact: true });
    expect(holderAt(acq, 1, 'lender', at(6))).toEqual({ wallet: BUYER, exact: true });
  });
});
