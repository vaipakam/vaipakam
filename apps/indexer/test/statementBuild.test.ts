/**
 * #4103 — the activity statement's rows (LenderKitDesign §12): one test per
 * mapping row, then the design's scenarios on the pure builder.
 */
import { describe, expect, it } from 'vitest';
import {
  FEE_UNSTATED,
  MARK_HOLDER_DERIVED,
  MARK_HOLDER_UNCERTAIN,
  MARK_SELLER_SHARE_OPEN,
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
import { FALLBACK_MOVE, ROW_RULES, holderNamedRules, interestPairs, sellerPaymentsOf, type AmountRef, type RowRule } from '../src/statement/rowTable';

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
  collateralAssetType: 0,
  collateralQuantity: null,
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

/** The lender's vault: the address a vault move names as its receiver. */
const LENDER_VAULT = '0x' + 'd7'.repeat(20);

/** The vault move that delivers a fallback hand-over into the stored lender's vault (claim custody), after the custody event. */
const custodyOut = (asset: string, amount: string, delivered = amount, o: { tx?: string } = {}): StatementEvent =>
  ev('VaultOutflow', { owner: BORROWER, asset, tokenId: '0', amount, delivered, to: LENDER_VAULT, class_: 13, reason: 0, ref: '1' }, { ...o, loanId: null });

function input(wallet: string, events: StatementEvent[], over: Partial<StatementInput> = {}): StatementInput {
  return {
    wallet,
    chainId: CHAIN,
    from: T0,
    to: T0 + 365 * DAY,
    events,
    vaultAccounts: new Map([[LENDER_VAULT, LENDER]]),
    acquisitions: holders(),
    openings: new Map([[1, opening()]]),
    prices: new Map(),
    undecodedTx: new Set(),
    coverageMarks: [],
    ...over,
  };
}

// ─── One test per mapping row ─────────────────────────────────────────────

/** The fixture loan a rule applies to: a rental for a rental-only rule. */
// A rule that states the collateral token sold reads its count from an
// ERC-1155 opening; an ERC-20 loan's collateral at a sale is not stated.
const loanFor = (rule: RowRule): Partial<StatementInput> => {
  const sellsToken = 'loan' in rule.amount;
  if (!rule.rentalOnly && !sellsToken) return {};
  return {
    openings: new Map([
      [1, opening({ ...(rule.rentalOnly ? { assetType: 1 } : {}), ...(sellsToken ? { collateralAssetType: 2, collateralQuantity: '5000' } : {}) })],
    ]),
  };
};

/** Arguments that make a rule's `when` hold (the rules without one need none). */
const INTEGRATOR_ID = '0x' + 'f3'.repeat(20);
const INTEGRATOR_PAYOUT = '0x' + 'f4'.repeat(20);
const WHEN_ARGS: Record<string, Record<string, unknown>> = {
  'ForcedSaleSettled.lenderPaid': { kind: 2 },
  'ForcedSaleSettled.debtPaid': { kind: 2 },
  'FallbackCustodyMoved.toLender': { move: FALLBACK_MOVE.ToLender, counterparty: LENDER },
  'FallbackCustodyMoved.matchToLender': { move: FALLBACK_MOVE.MatchToLender },
  'FallbackCustodyMoved.toMatcher': { move: FALLBACK_MOVE.MatchToMatcher },
  'FallbackCustodyMoved.toTreasury': { move: FALLBACK_MOVE.ToTreasury },
  'IntegratorShareSettled.amount': { delivered: true, integrator: INTEGRATOR_ID },
  'MatcherSliceSettled.amount': { delivered: true },
  'CollateralConsolidated.lenderSide': { isLenderSide: true },
  'ReferralShareSettled.share': { outcome: 0 },
  'StagingDelivered.amount': { venue: 2 },
  'LoanSettlementBreakdown.lateFee': { interest: '5' },
  'LoanSettlementBreakdown.lateFeeOnly': { interest: '0' },
  'PaymentCreditedToVault.fromAnotherWallet': { amount: '500' },
  'VaultOutflow.sent': { class_: 16 },
  'VaultOutflow.received': { class_: 16 },
  'VaultOutflow.offerEscrowSent': { class_: 20, amount: '700', delivered: '690' },
  'VaultOutflow.offerEscrowReceived': { class_: 20, owner: LENDER, amount: '700', delivered: '690' },
};

/** The holder of an offer's position token, other than its creator. */
const OFFER_HOLDER = '0x' + 'f5'.repeat(20);
/** The offer event after an offer-holder vault move that names the holder it paid. */
const offerEscrowReturned = (holder = OFFER_HOLDER, over: Record<string, unknown> = {}, o: { tx?: string; loanId?: number | null } = {}) =>
  ev('OfferEscrowReturned', { offerId: '5', positionToken: '9', holder, asset: USDC, tokenId: '0', amount: '700', ...over }, o);

/** Same-transaction companions a rule's `when` needs (the rules without one need none). */
const COMPANIONS: Record<string, () => StatementEvent[]> = {
  // A share is paid to the payout account registered before it (an earlier block).
  'IntegratorShareSettled.amount': () => [
    ev('IntegratorSet', { integrator: INTEGRATOR_ID, payout: INTEGRATOR_PAYOUT, rateBps: 10 }, { block: 99, loanId: null }),
  ],
  'PaymentCreditedToVault.fromAnotherWallet': () => [
    ev('VaultOutflow', { owner: BUYER, asset: USDC, amount: '500', delivered: '500', to: '0x' + 'f2'.repeat(20), class_: 16 }),
  ],
  // The vault move that delivered the seized collateral to the recipient
  // (the rule's second leg's party), stated before the liquidation.
  'LiquidationDiscounted.collateralSeized': () => [
    {
      ...ev('VaultOutflow', { owner: BORROWER, asset: WETH, amount: '1111', delivered: '1111', to: '0x' + '11'.repeat(20), class_: 9, ref: '1' }, { loanId: null }),
      logIndex: -1,
    },
  ],
  'FallbackCustodyMoved.toLender': () => [custodyOut(USDC, '1111')],
  'LastResortInKind.lot': () => [custodyOut(USDC, '1111')],
  'VaultOutflow.offerEscrowSent': () => [offerEscrowReturned()],
  'VaultOutflow.offerEscrowReceived': () => [offerEscrowReturned()],
};

const fromOf = (d: { from: string | readonly string[] }) => (typeof d.from === 'string' ? [d.from] : d.from);

/** Distinct values for every field a rule reads, so each figure is checkable. */
function fixtureArgs(rule: RowRule): { args: Record<string, unknown>; parties: Record<string, string> } {
  const args: Record<string, unknown> = { asset: USDC, ...(WHEN_ARGS[rule.id] ?? {}) };
  const parties: Record<string, string> = {};
  let n = 1000;
  const setAmount = (ref: AmountRef | undefined) => {
    if (!ref) return;
    if ('arg' in ref && args[ref.arg] === undefined) args[ref.arg] = String((n += 111));
    if ('sum' in ref) for (const f of ref.sum) if (args[f] === undefined) args[f] = String((n += 111));
    if ('diff' in ref) {
      for (const f of fromOf(ref.diff)) if (args[f] === undefined) args[f] = String((n += 111));
      for (const f of typeof ref.diff.less === 'string' ? [ref.diff.less] : ref.diff.less) if (args[f] === undefined) args[f] = '13';
    }
  };
  // An event settling several loans: the rule's loan is the fixture's loan 1,
  // and a two-way match names no third loan.
  if (rule.loanArg) {
    args[rule.loanArg] = '1';
    if (rule.id.endsWith('.twoWay')) args.loanIdC = '0';
    if (rule.id.endsWith('.threeWay') && rule.loanArg !== 'loanIdC') args.loanIdC = '2';
  }
  setAmount(rule.amount);
  setAmount(rule.counter?.amount);
  // A plain move with its arrival measured: all of it arrives here.
  const short = rule.shortDelivery;
  if (short && 'arg' in rule.amount && rule.amount.arg === short.net) args[short.received] = args[rule.amount.arg];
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
        for (const f of typeof l.fee.diff.less === 'string' ? [l.fee.diff.less] : l.fee.diff.less)
          if (args[f] === undefined) args[f] = String(fromOf(l.fee.diff).reduce((v, x) => v + Number((args[x] ??= '1000')), 0) - 9);
      }
    }
  });
  // A field read one item at a time is a list of one here.
  for (const f of rule.each ?? []) args[f] = [args[f]];
  return { args, parties };
}

function expectedAmount(rule: RowRule, args: Record<string, unknown>): string | null {
  const ref = rule.amount;
  // No event states this amount: the row is there, with an empty amount.
  if ('unstated' in ref) return null;
  if ('arg' in ref) return String(args[ref.arg]);
  if ('sum' in ref) return ref.sum.reduce((s, f) => s + BigInt(String(args[f])), 0n).toString();
  if ('diff' in ref) {
    const less = typeof ref.diff.less === 'string' ? [ref.diff.less] : ref.diff.less;
    return less.reduce((v, f) => v - BigInt(String(args[f])), fromOf(ref.diff).reduce((v, f) => v + BigInt(String(args[f])), 0n)).toString();
  }
  return '5000';
}

describe('statement rows: one test per mapping row', () => {
  for (const rule of ROW_RULES) {
    it(rule.id, () => {
      const { args, parties } = fixtureArgs(rule);
      const e = ev(rule.event, args);
      const companions = COMPANIONS[rule.id]?.() ?? [];
      for (const leg of rule.legs) {
        const wallet =
          'arg' in leg.party
            ? parties[leg.party.arg]!
            : 'integratorPayout' in leg.party
              ? INTEGRATOR_PAYOUT
              : 'recordBorrower' in leg.party
                ? BORROWER
                : 'namedBy' in leg.party && leg.party.holder === undefined
                ? OFFER_HOLDER
                : leg.party.holder === 'lender'
                ? LENDER
                : BORROWER;
        const st = buildStatement(input(wallet, [e, ...companions], loanFor(rule)), VPFI);
        const row = st.rows.find((r) => r.rule === rule.id && r.kind === leg.kind && r.direction === leg.direction);
        expect(row, `${rule.id} / ${leg.kind} for ${wallet}`).toBeDefined();
        expect(row!.amount).toBe(expectedAmount(rule, args));
        if ('unstated' in rule.amount) {
          expect(row!.valueReason).toBe('amount not stated');
          expect(row!.priceDetail).toBe(rule.amount.unstated);
        }
        expect(row!.side).toBe(leg.side);
        // An asset no event names is stated as unknown, never guessed.
        if (rule.asset !== 'vpfi' && 'unstated' in rule.asset) expect(row!.asset).toBeNull();
        else expect(row!.asset).not.toBeNull();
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
        const exact = buildStatement(input(side === 'lender' ? LENDER : BORROWER, [e], loanFor(rule)), VPFI).rows.filter((r) => r.rule === id && r.kind === leg.kind);
        expect(exact.length).toBe(1);
        expect(exact[0]!.markCodes).toContain('holder-derived');
        // Two holders placed only by time, both in the event's own second: a tie, for both, never a guess.
        const tied: Acquisition[] = [
          { loanId: 1, wallet: LENDER, role: side, fromAt: T0, block: null, logIndex: null },
          { loanId: 1, wallet: BUYER, role: side, fromAt: T0 + DAY, block: null, logIndex: null },
        ];
        for (const w of [LENDER, BUYER]) {
          const rows = buildStatement(input(w, [e], { ...loanFor(rule), acquisitions: tied }), VPFI).rows.filter((r) => r.rule === id && r.kind === leg.kind);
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
    const l = buildStatement(input(LENDER, [e, custodyOut(WETH, '4000')])).rows;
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
      ev('LoanInitiated', { loanId: '2', lender: LENDER, borrower: BUYER, lenderHolder: LENDER, borrowerHolder: BUYER, principal: '1000300' }, { loanId: 2, tx: '0x04', at: T0 + 30 * DAY }),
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
    expect(open.sellerClaim).toEqual({ grossOwed: '90', grossPaid: '30', paidAtClose: [], open: true, incomplete: false });
    const closed = buildLoanView(input(LENDER, events), 1);
    expect(closed.sellerClaim).toEqual({
      incomplete: false,
      grossOwed: '90',
      grossPaid: '30',
      paidAtClose: [{ asset: USDC, paid: '58', grossOwed: '90', netOwed: '88', fullyPaid: true }],
      open: false,
    });
    expect(open.terms?.interestRateBps).toBe(500);
    // The held balance moves on paths with no event of their own, so the view states none.
    expect('heldForLender' in closed).toBe(false);
  });

  it('states the opening fee as a row with no amount, and its total as incomplete', () => {
    const e = ev('LoanInitiated', { lender: LENDER, borrower: BORROWER, lenderHolder: LENDER, borrowerHolder: BORROWER, principal: '1000000', collateralAmount: '5000' });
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
    // The contract states the payment's LoanInterestPaid first, then its breakdown.
    const events = [ev('LoanInterestPaid', { gross: '50000', asset: USDC }, { tx }), repay({}, { tx })];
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

describe('statement rows: review round 1 (#4106)', () => {
  const OTHER_L = '0x' + 'b1'.repeat(20);
  const OTHER_B = '0x' + 'b2'.repeat(20);
  const MATCHER = '0x' + 'b3'.repeat(20);
  const twoLoans = (): Partial<StatementInput> => ({
    acquisitions: [
      ...holders(),
      { loanId: 2, wallet: OTHER_L, role: 'lender', fromAt: T0, block: 10, logIndex: 1 },
      { loanId: 2, wallet: OTHER_B, role: 'borrower', fromAt: T0, block: 10, logIndex: 1 },
    ],
    // Loan 2 lends WETH against USDC: each loan's collateral is the other's principal.
    openings: new Map([
      [1, opening()],
      [2, opening({ principalAsset: WETH, collateralAsset: USDC, lender: OTHER_L, borrower: OTHER_B })],
    ]),
  });
  const match = (fallbackMoves = false) => {
    const tx = '0x' + '9'.repeat(64);
    const out: StatementEvent[] = [];
    if (fallbackMoves) {
      out.push(ev('FallbackCustodyMoved', { loanId: '2', asset: USDC, amount: '990', move: FALLBACK_MOVE.MatchToLender, counterparty: LENDER }, { tx, loanId: 2 }));
      out.push(ev('FallbackCustodyMoved', { loanId: '2', asset: USDC, amount: '10', move: FALLBACK_MOVE.MatchToMatcher, counterparty: MATCHER }, { tx, loanId: 2 }));
    }
    out.push(
      ev(
        'InternalMatchExecuted',
        { loanIdA: '1', loanIdB: '2', loanIdC: '0', matcher: MATCHER, notionalA: '1000', notionalB: '40', notionalC: '0', incentivePaidA: '10', incentivePaidB: '1', incentivePaidC: '0' },
        { tx, loanId: 1 },
      ),
    );
    return out;
  };

  it('states an internal match per loan, from the one event, for every party', () => {
    const rows = (w: string, events = match()) =>
      buildStatement(input(w, events, twoLoans())).rows.map((r) => [r.loanId, r.kind, r.direction, r.asset, r.amount]);
    // Loan 1's lender is paid its leg less the matcher's incentive; its borrower's debt is cleared by that much
    // and its collateral pays loan 2's leg.
    expect(rows(LENDER)).toEqual([[1, 'Internal match proceeds received', 'in', USDC, '990']]);
    expect(rows(BORROWER)).toEqual([
      [1, 'Debt settled by internal match', 'out', USDC, '990'],
      [1, 'Collateral handed over (match)', 'out', WETH, '40'],
    ]);
    // Loan 2, filed under loan 1, is stated for its own holders.
    expect(rows(OTHER_L)).toEqual([[2, 'Internal match proceeds received', 'in', WETH, '39']]);
    expect(rows(OTHER_B)).toEqual([
      [2, 'Debt settled by internal match', 'out', WETH, '39'],
      [2, 'Collateral handed over (match)', 'out', USDC, '1000'],
    ]);
    expect(rows(MATCHER)).toEqual([
      [1, 'Match incentive received', 'in', USDC, '10'],
      [2, 'Match incentive received', 'in', WETH, '1'],
    ]);
    // A loan filter keeps the other loan's rows out.
    expect(buildStatement(input(BORROWER, match(), { ...twoLoans(), loanId: 2 })).rows).toEqual([]);
  });

  it('does not state a fallback match twice: the custody moves of a match make no row', () => {
    const rows = (w: string) => buildStatement(input(w, match(true), twoLoans())).rows.map((r) => [r.kind, r.amount]);
    expect(rows(LENDER)).toEqual([['Internal match proceeds received', '990']]);
    expect(rows(MATCHER)).toEqual([
      ['Match incentive received', '10'],
      ['Match incentive received', '1'],
    ]);
    expect(rows(OTHER_B).filter(([k]) => k === 'Collateral handed over (match)' || k === 'Collateral handed over')).toEqual([
      ['Collateral handed over (match)', '1000'],
    ]);
  });

  it('states a match leg that cleared interest as one payment: the interest row carries the interest, the match rows the rest', () => {
    // Loan 1's leg clears 1,000 of debt (notional 1,010 less the matcher's 10): 100 of it is interest, booked with a
    // 10 treasury share, so the lender receives 900 + 90 = 990.
    const tx = '0x' + '9'.repeat(64);
    const events = [
      ev('InterestPaymentBooked', { source: 3, asset: USDC, gross: '100', recovered: '100', lenderPaid: '90', treasuryPaid: '10', settled: '100' }, { tx }),
      ev(
        'InternalMatchExecuted',
        { loanIdA: '1', loanIdB: '2', loanIdC: '0', matcher: MATCHER, notionalA: '1010', notionalB: '40', notionalC: '0', incentivePaidA: '10', incentivePaidB: '1', incentivePaidC: '0' },
        { tx, loanId: 1 },
      ),
    ];
    const rows = (w: string) =>
      buildStatement(input(w, events, twoLoans())).rows.map((r) => [r.loanId, r.kind, r.direction, r.amount, r.fee]);
    expect(rows(LENDER)).toEqual([
      [1, 'Interest received', 'in', '100', '10'],
      [1, 'Internal match proceeds received', 'in', '900', null],
    ]);
    const lenderIn = buildStatement(input(LENDER, events, twoLoans())).rows.reduce((t, r) => t + BigInt(r.amount!) - BigInt(r.fee ?? '0'), 0n);
    expect(lenderIn).toBe(990n);
    // The borrower's debt row is the leg less the interest, which its own row states: 1,000 in all.
    // The matcher's 10 clears no debt.
    expect(rows(BORROWER)).toEqual([
      [1, 'Interest paid', 'out', '100', null],
      [1, 'Debt settled by internal match', 'out', '900', null],
      [1, 'Collateral handed over (match)', 'out', '40', null],
    ]);
    // The other loan's leg booked no interest, so its rows are the event's figures.
    expect(rows(OTHER_L)).toEqual([[2, 'Internal match proceeds received', 'in', '39', null]]);
  });

  it('takes only the match leg\'s own booking off the match rows, never another payment\'s in the transaction', () => {
    const tx = '0x' + '9'.repeat(64);
    const events = [
      ev('InterestPaymentBooked', { source: 2, asset: USDC, gross: '7', recovered: '7', lenderPaid: '7', treasuryPaid: '0', settled: '7' }, { tx }),
      ev(
        'InternalMatchExecuted',
        { loanIdA: '1', loanIdB: '2', loanIdC: '0', matcher: MATCHER, notionalA: '1000', notionalB: '40', notionalC: '0', incentivePaidA: '10', incentivePaidB: '1', incentivePaidC: '0' },
        { tx, loanId: 1 },
      ),
    ];
    const proceeds = buildStatement(input(LENDER, events, twoLoans())).rows.find((r) => r.kind === 'Internal match proceeds received')!;
    expect(proceeds.amount).toBe('990');
  });

  it('states an advance once on each side: taken, set aside from the position or repaid, and paid to the slot owner', () => {
    const rows = (w: string, events: StatementEvent[]) =>
      buildStatement(input(w, events)).rows.map((r) => [r.kind, r.direction, r.amount, r.fee]);
    const taken = ev('AdvanceTaken', { holder: LENDER, slotOwner: BUYER, slot: 0, asset: USDC, amount: '1000', rateBps: '500', fee: '2', received: '998' });
    expect(rows(LENDER, [taken])).toEqual([['Advance received', 'in', '1000', '2']]);
    expect(rows(BUYER, [taken])).toEqual([['Advance lent', 'out', '1000', null]]);

    // A repayment while the slot owner is flagged is set aside in the holder's vault: the set-aside states it, once.
    const tx = '0x' + '7'.repeat(64);
    const flagged = [
      ev('AdvancePaidFromPosition', { asset: USDC, interestPart: '5', principalPart: '95', principalStillOwed: '905', interestStillOwed: '0' }, { tx }),
      ev('AdvanceRepaidByHolder', { holder: LENDER, asset: USDC, paid: '100' }, { tx }),
    ];
    expect(rows(LENDER, flagged)).toEqual([['Advance repaid from a loan payment', 'out', '100', null]]);
    // A plain repayment goes straight to the slot owner: the holder's repayment and the slot owner's receipt.
    const plain = [
      ev('AdvancePaidOut', { slotOwner: BUYER, asset: USDC, setAside: '100', delivered: '99', treasuryCut: '1' }, { tx }),
      ev('AdvanceRepaidByHolder', { holder: LENDER, asset: USDC, paid: '100' }, { tx }),
    ];
    expect(rows(LENDER, plain)).toEqual([['Advance repaid', 'out', '100', null]]);
    expect(rows(BUYER, plain)).toEqual([['Advance repayment received', 'in', '100', '1']]);
  });

  it('gives a plain fallback hand-over to the lender token holder, not to the stored lender the event names', () => {
    const e = ev('FallbackCustodyMoved', { asset: WETH, amount: '5', move: FALLBACK_MOVE.ToLender, counterparty: LENDER });
    const out = custodyOut(WETH, '5');
    const moved: Acquisition[] = [...holders(), { loanId: 1, wallet: BUYER, role: 'lender', fromAt: T0 + 1, block: 50, logIndex: 0 }];
    expect(buildStatement(input(LENDER, [e, out], { acquisitions: moved })).rows).toEqual([]);
    const row = buildStatement(input(BUYER, [e, out], { acquisitions: moved })).rows[0]!;
    expect(row).toMatchObject({ kind: 'Collateral received instead', direction: 'in', amount: '5', markCodes: ['holder-derived'] });
  });

  it('states a refinance payoff paid as the whole payoff, the treasury cut as its fee', () => {
    const e = ev('RefinancePayoffSettled', { asset: USDC, newLenderToOldLender: '900', borrowerToOldLender: '100', borrowerToTreasury: '4' });
    expect(buildStatement(input(BORROWER, [e])).rows.map((r) => [r.direction, r.amount, r.fee])).toEqual([['out', '1004', '4']]);
    expect(buildStatement(input(LENDER, [e])).rows.map((r) => [r.direction, r.amount, r.fee])).toEqual([['in', '1000', null]]);
  });

  it('marks a receipt whose seller claim stays open after it, and only while it is open', () => {
    const recorded = ev('SellerInterestClaimRecorded', { seller: BUYER, grossAdded: '30', grossOwed: '30', openClaims: '1' }, { at: T0 - DAY, block: 50 });
    const repayTx = '0x' + '7'.repeat(64);
    const repayEv = ev('LoanSettlementBreakdown', { principal: '1000', interest: '50', lateFee: '0', treasuryShare: '1' }, { tx: repayTx, block: 120 });
    // The claim was opened before the period: still open after the repayment.
    const open = buildStatement(input(LENDER, [recorded, repayEv])).rows.find((r) => r.kind === 'Interest received')!;
    expect(open.markCodes).toEqual(['holder-derived', 'seller-share-open']);
    expect(open.marks).toContain(MARK_SELLER_SHARE_OPEN);
    expect(buildStatement(input(LENDER, [recorded, repayEv])).totals.every((t) => t.incomplete)).toBe(true);
    // Closed in the same transaction: nothing left open, no mark.
    const closedSameTx = ev('SellerInterestClaimClosed', { seller: BUYER, grossOwed: '30', netOwed: '29', asset: USDC, paid: '30', credited: '0', fullyPaid: true }, { tx: repayTx, block: 120 });
    const done = buildStatement(input(LENDER, [recorded, repayEv, closedSameTx])).rows.find((r) => r.kind === 'Interest received')!;
    expect(done.markCodes).toEqual(['holder-derived']);
  });
});

describe('statement rows: review round 2 (#4106)', () => {
  it('states a collateral sale in the collateral\'s own units: one token for an ERC-721, the count for an ERC-1155', () => {
    const sale = ev('CollateralSaleProceedsSplit', { asset: USDC, proceeds: '900', lenderAmount: '800', treasuryAmount: '10', borrowerAmount: '90', lender: LENDER, borrower: BORROWER });
    const sold = (o: Partial<LoanOpening>) =>
      buildStatement(input(BORROWER, [sale], { openings: new Map([[1, opening(o)]]) })).rows.find((r) => r.kind === 'Collateral sold')?.amount;
    expect(sold({ collateralAssetType: 1, collateralAmount: '0', collateralQuantity: '0' })).toBe('1');
    expect(sold({ collateralAssetType: 2, collateralAmount: '0', collateralQuantity: '7' })).toBe('7');
    // An ERC-20 loan's collateral is resized by routes no event states as a
    // total at the sale (round 11): the amount is unknown, never the opening's.
    expect(sold({ collateralAssetType: 0, collateralAmount: '5000' })).toBeNull();
    // An opening that does not say what the collateral is states no amount.
    expect(sold({ collateralAssetType: null })).toBeNull();
  });

  it('closes a seller claim paid in full mid-loan, which ends with no close event', () => {
    const recorded = ev('SellerInterestClaimRecorded', { seller: BUYER, grossAdded: '30', grossOwed: '30', openClaims: '1' }, { block: 50 });
    const tx1 = '0x' + '6'.repeat(64);
    const tx2 = '0x' + '5'.repeat(64);
    const pay1 = ev('LoanSettlementBreakdown', { principal: '0', interest: '40', lateFee: '0', treasuryShare: '0' }, { tx: tx1, block: 60 });
    const part = ev('SellerInterestPaid', { seller: BUYER, asset: USDC, gross: '20', net: '20', credited: '0' }, { tx: tx1, block: 60 });
    const pay2 = ev('LoanSettlementBreakdown', { principal: '0', interest: '50', lateFee: '0', treasuryShare: '0' }, { tx: tx2, block: 70 });
    const rest = ev('SellerInterestPaid', { seller: BUYER, asset: USDC, gross: '10', net: '10', credited: '0' }, { tx: tx2, block: 70 });
    const events = [recorded, pay1, part, pay2, rest];
    const rows = buildStatement(input(LENDER, events)).rows.filter((r) => r.kind === 'Interest received').sort((a, b) => Number(a.amount) - Number(b.amount));
    expect(rows.map((r) => r.amount)).toEqual(['20', '40']);
    // The first payment paid part of the claim: the rest is still owed.
    expect(rows[0]!.markCodes).toContain('seller-share-open');
    // The second paid the rest: the claim is gone, no mark.
    expect(rows[1]!.markCodes).not.toContain('seller-share-open');
    // The seller's own view: owed in full, paid in full, not open.
    expect(buildLoanView(input(BUYER, events), 1).sellerClaim).toEqual({ grossOwed: '30', grossPaid: '30', paidAtClose: [], open: false, incomplete: false });
  });

  it('pays the oldest claim first when one seller has two', () => {
    const OTHER = '0x' + 'c4'.repeat(20);
    const events = [
      ev('SellerInterestClaimRecorded', { seller: BUYER, grossAdded: '10', grossOwed: '10', openClaims: '1' }, { block: 50 }),
      ev('SellerInterestClaimRecorded', { seller: OTHER, grossAdded: '5', grossOwed: '5', openClaims: '2' }, { block: 51 }),
      ev('SellerInterestClaimRecorded', { seller: BUYER, grossAdded: '8', grossOwed: '8', openClaims: '3' }, { block: 52 }),
      ev('SellerInterestPaid', { seller: BUYER, asset: USDC, gross: '10', net: '10', credited: '0' }, { block: 60 }),
      ev('SellerInterestPaid', { seller: OTHER, asset: USDC, gross: '5', net: '5', credited: '0' }, { block: 60 }),
    ];
    expect(buildLoanView(input(BUYER, events), 1).sellerClaim).toEqual({ grossOwed: '18', grossPaid: '10', paidAtClose: [], open: true, incomplete: false });
    expect(buildLoanView(input(OTHER, events), 1).sellerClaim).toEqual({ grossOwed: '5', grossPaid: '5', paidAtClose: [], open: false, incomplete: false });
  });
});

describe('statement rows: review round 3 (#4106)', () => {
  it('states the debt a terminal forced sale settled, and the lender’s receipt with the treasury’s part as its fee', () => {
    const e = ev('ForcedSaleSettled', { kind: 2, debt: '1100', need: '1100', collateralSold: '9', proceeds: '1200', lenderPaid: '1080', treasuryInterest: '20', handlingFee: '10', keeperBonus: '5', borrowerExtra: '85', collateralUnsold: '0', covered: true, keeper: BUYER });
    const debt = buildStatement(input(BORROWER, [e])).rows.find((r) => r.kind === 'Debt settled from sale proceeds')!;
    expect(debt.amount).toBe('1100');
    const got = buildStatement(input(LENDER, [e])).rows.find((r) => r.rule === 'ForcedSaleSettled.lenderPaid')!;
    expect([got.amount, got.fee]).toEqual(['1100', '20']);
  });

  it('takes in-kind seller payouts off a fallback hand-over to the lender, and only in that asset', () => {
    const tx = '0x' + '3'.repeat(64);
    const events = [
      ev('FallbackCustodyMoved', { asset: WETH, amount: '120', move: FALLBACK_MOVE.ToLender, counterparty: LENDER }, { tx }),
      custodyOut(WETH, '120', '120', { tx }),
      ev('SellerInterestClaimClosed', { seller: BUYER, grossOwed: '20', netOwed: '20', asset: WETH, paid: '20', credited: '0', fullyPaid: true }, { tx }),
      ev('SellerInterestClaimClosed', { seller: BUYER, grossOwed: '7', netOwed: '7', asset: USDC, paid: '7', credited: '0', fullyPaid: true }, { tx }),
    ];
    expect(buildStatement(input(LENDER, events)).rows.find((r) => r.kind === 'Collateral received instead')!.amount).toBe('100');
    // The borrower handed over the whole slice.
    expect(buildStatement(input(BORROWER, events)).rows.find((r) => r.kind === 'Collateral handed over')!.amount).toBe('120');
  });

  it('names the lender’s receipt of a filled swap-to-repay order as a gap', () => {
    const e = ev('SwapToRepayIntentFilled', { consumed: '9', delivered: '1010' });
    const row = buildStatement(input(LENDER, [e])).rows.find((r) => r.rule === 'SwapToRepayIntentFilled.lenderReceipt')!;
    expect(row).toMatchObject({ kind: 'Loan repaid by collateral swap', amount: null });
  });

  it('counts an obligation handover’s interest once: the handover row holds the shortfall only', () => {
    const tx = '0x' + '2'.repeat(64);
    const events = [
      ev('LoanInterestPaid', { asset: USDC, gross: '10' }, { tx }),
      ev('LoanObligationTransferred', { originalBorrower: BORROWER, newBorrower: BUYER, shortfallPaid: '15' }, { tx }),
    ];
    const rows = buildStatement(input(BORROWER, events)).rows.map((r) => [r.kind, r.amount]);
    expect(rows).toEqual([
      ['Interest paid', '10'],
      ['Handover shortfall paid', '5'],
    ]);
  });
});

describe('statement rows: review round 4 (#4106)', () => {
  it('charges a full repayment to the payer LoanRepaid names, not the borrower holder', () => {
    const tx = '0x' + '41'.repeat(32);
    const events = [
      ev('LoanRepaid', { repayer: BUYER, interestPaid: '10', lateFeePaid: '0' }, { tx }),
      ev('LoanSettlementBreakdown', { principal: '1000', interest: '10', lateFee: '0', treasuryShare: '1' }, { tx }),
    ];
    const payer = buildStatement(input(BUYER, events)).rows;
    expect(payer.map((r) => [r.kind, r.direction, r.amount])).toEqual([
      ['Principal repaid', 'out', '1000'],
      ['Interest paid', 'out', '10'],
    ]);
    // Named by the chain, so not a derived party.
    expect(payer.every((r) => r.markCodes.length === 0)).toBe(true);
    expect(buildStatement(input(BORROWER, events)).rows).toEqual([]);
    // The lender's receipts are unchanged.
    expect(buildStatement(input(LENDER, events)).rows.map((r) => r.kind)).toEqual(['Principal returned', 'Interest received']);
  });

  it('charges a direct close to the caller LoanPreclosedDirect names', () => {
    const tx = '0x' + '42'.repeat(32);
    const events = [
      ev('LoanPreclosedDirect', { borrower: BUYER, interestPaid: '10' }, { tx }),
      ev('LoanSettlementBreakdown', { principal: '1000', interest: '10', lateFee: '0', treasuryShare: '1' }, { tx }),
    ];
    expect(buildStatement(input(BUYER, events)).rows.map((r) => r.kind)).toEqual(['Principal repaid', 'Interest paid']);
    expect(buildStatement(input(BORROWER, events)).rows).toEqual([]);
  });

  it('states a same-second hand-on and take-back as a tie, even with exact positions', () => {
    const e = ev('LoanSettlementBreakdown', { principal: '1000', interest: '0', lateFee: '0', treasuryShare: '0' }, { block: 200, at: T0 + 2 * DAY });
    const acqs: Acquisition[] = [
      { loanId: 1, wallet: LENDER, role: 'lender', fromAt: T0, block: 10, logIndex: 0 },
      // LENDER to BUYER and back in one second: the record keeps BUYER's row
      // and drops LENDER's second one.
      { loanId: 1, wallet: BUYER, role: 'lender', fromAt: T0 + DAY, block: 150, logIndex: 3 },
      { loanId: 1, wallet: BORROWER, role: 'borrower', fromAt: T0, block: 10, logIndex: 0 },
    ];
    // Only one wallet in that second: exact.
    expect(buildStatement(input(BUYER, [e], { acquisitions: acqs })).rows[0]!.markCodes).toEqual(['holder-derived']);
    // Two wallets taking the side in the same second: a tie for both.
    const same: Acquisition[] = [...acqs, { loanId: 1, wallet: '0x' + 'a4'.repeat(20), role: 'lender', fromAt: T0 + DAY, block: 150, logIndex: 1 }];
    for (const w of [BUYER, '0x' + 'a4'.repeat(20)]) {
      const rows = buildStatement(input(w, [e], { acquisitions: same })).rows;
      expect(rows.map((r) => r.markCodes)).toEqual([['holder-uncertain']]);
    }
  });

  it('shows the matcher slice paid, and nothing for one that stayed in the remainder', () => {
    const paid = buildStatement(input(BUYER, [ev('MatcherSliceSettled', { matcher: BUYER, asset: USDC, offerId: '5', amount: '4', delivered: true })])).rows;
    expect(paid).toHaveLength(1);
    expect(paid[0]).toMatchObject({ kind: 'Matcher fee received', amount: '4', asset: USDC });
    const kept = buildStatement(input(BUYER, [ev('MatcherSliceSettled', { matcher: BUYER, asset: USDC, offerId: '5', amount: '4', delivered: false })])).rows;
    expect(kept).toHaveLength(0);
  });

  it('shows the rent and late fee of a rental repayment and direct close', () => {
    const rental = { openings: new Map([[1, opening({ assetType: 1 })]]) };
    const repaid = [ev('LoanRepaid', { repayer: BORROWER, interestPaid: '100', lateFeePaid: '5' })];
    const l = buildStatement(input(LENDER, repaid, rental)).rows;
    expect(l.map((r) => [r.kind, r.amount, r.asset, r.fee, r.feeReason])).toEqual([
      ['Rental fee received', '100', PREPAY, null, FEE_UNSTATED],
      ['Late fee received', '5', PREPAY, null, FEE_UNSTATED],
    ]);
    expect(buildStatement(input(BORROWER, repaid, rental)).rows.map((r) => [r.kind, r.amount])).toEqual([
      ['Rental fee paid', '100'],
      ['Late fee paid', '5'],
    ]);
    const closed = [ev('LoanPreclosedDirect', { borrower: BORROWER, interestPaid: '40' })];
    // A late fee paid in the grace window is not in the event's figure, and
    // nothing states whether there was one: a named gap, never a guess.
    expect(buildStatement(input(LENDER, closed, rental)).rows.map((r) => [r.kind, r.amount])).toEqual([
      ['Rental fee received', '40'],
      ['Late fee received', null],
    ]);
    // An ERC-20 close is stated by its breakdown alone, never twice.
    const tx = '0x' + '43'.repeat(32);
    const erc20 = [
      ev('LoanRepaid', { repayer: BORROWER, interestPaid: '10', lateFeePaid: '0' }, { tx }),
      ev('LoanSettlementBreakdown', { principal: '1000', interest: '10', lateFee: '0', treasuryShare: '1' }, { tx }),
    ];
    expect(buildStatement(input(LENDER, erc20)).rows.map((r) => r.rule)).toEqual(['LoanSettlementBreakdown.principal', 'LoanSettlementBreakdown.interest']);
  });
});

describe('statement rows: the last sale (#3640)', () => {
  const tx = '0x' + '64'.repeat(32);
  const bought = (over: Record<string, unknown> = {}) => [
    ev('LoanInterestPaid', { asset: USDC, gross: '10' }, { tx }),
    ev(
      'LastSaleBought',
      {
        buyer: BUYER, payAsset: USDC, paid: '1100', lenderPaid: '1009', treasuryPaid: '1', borrowerHeld: '90',
        lotAssets: [WETH, PREPAY], lots: ['7', '20'], received: ['7', '19'], ...over,
      },
      { tx },
    ),
  ];
  const rows = (w: string, e = bought()) => buildStatement(input(w, e)).rows.map((r) => [r.kind, r.direction, r.amount, r.asset]);

  it('states each asset of the lot as its own row, and the parts of the price once', () => {
    expect(rows(BUYER)).toEqual([
      ['Collateral bought', 'in', '7', WETH],
      ['Collateral bought', 'in', '19', PREPAY],
      ['Price paid for collateral', 'out', '1100', USDC],
    ]);
    // The sale's interest is inside the debt it settled, never a row beside it.
    expect(rows(BORROWER)).toEqual([
      ['Collateral sold', 'out', '7', WETH],
      ['Collateral sold', 'out', '20', PREPAY],
      ['Debt settled from sale proceeds', 'out', '1010', USDC],
      ['Extra returned', 'in', '90', USDC],
    ]);
    expect(rows(LENDER)).toEqual([['Liquidation or default proceeds received', 'in', '1009', USDC]]);
  });

  it('pairs no amount with an asset when the lists differ in length', () => {
    expect(rows(BORROWER, bought({ lots: ['7'] })).filter((r) => r[0] === 'Collateral sold')).toEqual([]);
  });

  // The contract's order: the lot is stated, then moved, then the loan ends.
  const handedOver = (move: () => StatementEvent) => [
    ev('LastResortInKind', { silentAsset: WETH, lotAsset: WETH, lot: '7' }, { tx }),
    move(),
    ev('LoanDefaulted', { fallbackConsentFromBoth: true }, { tx }),
  ];

  it('states what an unsold lot handed over, in place of the default’s unstated amount', () => {
    const e = handedOver(() => custodyOut(WETH, '7', '7', { tx }));
    expect(rows(BORROWER, e)).toEqual([['Collateral handed over', 'out', '7', WETH]]);
    expect(rows(LENDER, e)).toEqual([['Collateral received instead', 'in', '7', WETH]]);
  });

  it('states what arrived of an unsold lot, when the token keeps part of it', () => {
    const e = handedOver(() => custodyOut(WETH, '7', '6', { tx }));
    expect(rows(BORROWER, e)).toEqual([['Collateral handed over', 'out', '7', WETH]]);
    expect(rows(LENDER, e)).toEqual([['Collateral received instead', 'in', '6', WETH]]);
  });

  it('states no receipt for an unsold lot still waiting in the borrower’s vault', () => {
    const e = handedOver(() =>
      ev('SettlementLegParked', { payer: BORROWER, asset: WETH, assetType: 0, tokenId: '0', amount: '7' }, { tx }),
    );
    const row = buildStatement(input(LENDER, e)).rows[0]!;
    expect([row.kind, row.amount]).toEqual(['Collateral received instead', null]);
    expect(row.note).toContain('waits in the borrower’s vault');
  });
});

describe('statement rows: review round 5 (#4106)', () => {

  it('lists a rental partial repayment as a named gap for both sides', () => {
    const rental = { openings: new Map([[1, opening({ assetType: 1 })]]) };
    const e = [ev('PartialRepaid', { amountRepaid: '3', newPrincipal: '7' })];
    for (const [w, kind] of [[LENDER, 'Rental fee received'], [BORROWER, 'Rental fee paid']] as const) {
      const rows = buildStatement(input(w, e, rental)).rows;
      expect(rows.map((r) => [r.kind, r.amount, r.asset, r.valueReason])).toEqual([[kind, null, PREPAY, 'amount not stated']]);
    }
    // An ERC-20 loan's partial repayment keeps its stated principal row.
    expect(buildStatement(input(LENDER, e)).rows.map((r) => [r.rule, r.amount])).toEqual([['PartialRepaid.amountRepaid', '3']]);
  });

  it('states a fallback retry that sold through its settlement, like any other forced sale', () => {
    const tx = '0x' + '52'.repeat(32);
    const events = [
      ev('FallbackCustodyMoved', { move: FALLBACK_MOVE.RetryPulled, asset: WETH, amount: '7', counterparty: LENDER }, { tx }),
      ev('ForcedSaleSettled', { kind: 4, debt: '450', need: '460', collateralSold: '7', proceeds: '500', lenderPaid: '440', treasuryInterest: '10', handlingFee: '10', keeperBonus: '0', borrowerExtra: '40', collateralUnsold: '0', covered: true, keeper: LENDER }, { tx }),
    ];
    const rows = buildStatement(input(BORROWER, events)).rows;
    expect(rows.filter((r) => r.kind === 'Collateral sold').map((r) => r.amount)).toEqual(['7']);
    expect(rows.filter((r) => r.kind === 'Debt settled from sale proceeds').map((r) => r.amount)).toEqual(['450']);
    expect(buildStatement(input(LENDER, events)).rows.map((r) => [r.kind, r.amount])).toEqual([['Liquidation or default proceeds received', '450']]);
  });

  it('lists the principal an offset completion returns as a named gap', () => {
    const e = [ev('OffsetCompleted', { borrower: BORROWER, newOfferId: '9', newStatus: 1 })];
    expect(buildStatement(input(BORROWER, e)).rows.map((r) => [r.kind, r.direction, r.amount])).toEqual([['Principal repaid', 'out', null]]);
    expect(buildStatement(input(LENDER, e)).rows.map((r) => [r.kind, r.direction, r.amount])).toEqual([['Principal returned', 'in', null]]);
  });

  describe('an offset completion states each part of the payoff once', () => {
    const tx = '0x' + '57'.repeat(32);
    const breakdown = (interest = '10') =>
      ev('LoanSettlementBreakdown', { principal: '1000', interest, lateFee: '2', treasuryShare: '1', lenderShare: '11' }, { tx });
    const interestPaid = () => ev('LoanInterestPaid', { asset: USDC, gross: '12' }, { tx });
    const done = () => ev('OffsetCompleted', { borrower: BORROWER, newOfferId: '9', newStatus: 1 }, { tx });
    const figures = (w: string, e: StatementEvent[]) => buildStatement(input(w, e)).rows.map((r) => [r.kind, r.amount]);
    const paid = [['Principal repaid', '1000'], ['Interest paid', '10'], ['Late fee paid', '2']];
    const got = [['Principal returned', '1000'], ['Interest received', '10'], ['Late fee received', '2']];

    it('when the breakdown comes before the interest event, as the offset emits them', () => {
      const e = [breakdown(), interestPaid(), done()];
      expect(figures(BORROWER, e)).toEqual(paid);
      expect(figures(LENDER, e)).toEqual(got);
    });

    it('and when the interest event comes first, as every other close emits them', () => {
      const e = [interestPaid(), breakdown(), done()];
      expect(figures(BORROWER, e)).toEqual(paid);
      expect(figures(LENDER, e)).toEqual(got);
    });

    it('with an earlier holder’s part taken off the lender’s interest', () => {
      const e = [
        breakdown(),
        interestPaid(),
        ev('SellerInterestPaid', { seller: BUYER, asset: USDC, gross: '4', net: '4', credited: '4' }, { tx }),
        done(),
      ];
      expect(figures(LENDER, e)).toEqual([['Principal returned', '1000'], ['Interest received', '6'], ['Late fee received', '2']]);
    });

    it('and an earlier payment of the same transaction keeps its own interest row', () => {
      const e = [
        ev('LoanInterestPaid', { asset: USDC, gross: '12' }, { tx }),
        ev('PartialRepaid', { amountRepaid: '100', newPrincipal: '1000', payer: BORROWER }, { tx }),
        breakdown(),
        interestPaid(),
        done(),
      ];
      const all = figures(BORROWER, e);
      expect(all).toHaveLength(5);
      expect(all).toEqual(expect.arrayContaining([['Interest paid', '12'], ['Principal repaid', '100'], ...paid]));
    });
  });

  it('keeps a partial repayment’s interest when a full repayment follows in the same transaction', () => {
    const tx = '0x' + '54'.repeat(32);
    const events = [
      ev('LoanInterestPaid', { asset: USDC, gross: '10' }, { tx }),
      ev('PartialRepaid', { amountRepaid: '100', newPrincipal: '900' }, { tx }),
      ev('LoanInterestPaid', { asset: USDC, gross: '5' }, { tx }),
      ev('LoanRepaid', { repayer: BORROWER, interestPaid: '5', lateFeePaid: '0' }, { tx }),
      ev('LoanSettlementBreakdown', { principal: '900', interest: '5', lateFee: '0', treasuryShare: '1' }, { tx }),
    ];
    const interest = buildStatement(input(LENDER, events)).rows.filter((r) => r.kind === 'Interest received');
    expect(interest.map((r) => [r.rule, r.amount])).toEqual([
      ['LoanInterestPaid.gross', '10'],
      ['LoanSettlementBreakdown.interest', '5'],
    ]);
  });
});

describe('statement rows: defaults settled with no sale (#4106 round 5 scout)', () => {
  it('lists an in-kind default and a rental default as named gaps, and nothing extra for a sold default', () => {
    const d = [ev('LoanDefaulted', { riskAndTermsConsentFromBoth: true, newStatus: 2 })];
    expect(buildStatement(input(LENDER, d)).rows.map((r) => [r.kind, r.amount, r.asset])).toEqual([['Collateral received instead', null, WETH]]);
    expect(buildStatement(input(BORROWER, d)).rows.map((r) => [r.kind, r.amount])).toEqual([['Collateral handed over', null]]);
    const rental = { openings: new Map([[1, opening({ assetType: 1 })]]) };
    expect(buildStatement(input(LENDER, d, rental)).rows.map((r) => [r.kind, r.asset, r.feeReason])).toEqual([['Rental fee received', PREPAY, FEE_UNSTATED]]);
    const tx = '0x' + '55'.repeat(32);
    const sold = [
      ev('ForcedSaleSettled', { kind: 2, lenderPaid: '900', debtPaid: '0' }, { tx }),
      ev('LoanDefaulted', { riskAndTermsConsentFromBoth: true, newStatus: 2 }, { tx }),
    ];
    expect(buildStatement(input(LENDER, sold)).rows.filter((r) => r.event === 'LoanDefaulted')).toEqual([]);
  });
});

describe('statement rows: review round 6 (#4106)', () => {
  it('takes off each payment only its own seller payments when two payments share a transaction', () => {
    const tx = '0x' + '61'.repeat(32);
    const SELLER = '0x' + 'a5'.repeat(20);
    const events = [
      ev('LoanInterestPaid', { asset: USDC, gross: '10' }, { tx }),
      ev('SellerInterestPaid', { seller: SELLER, asset: USDC, gross: '5', net: '5' }, { tx }),
      ev('PartialRepaid', { amountRepaid: '100', newPrincipal: '900' }, { tx }),
      ev('LoanInterestPaid', { asset: USDC, gross: '50' }, { tx }),
      ev('LoanRepaid', { repayer: BORROWER, interestPaid: '50', lateFeePaid: '0' }, { tx }),
      ev('LoanSettlementBreakdown', { principal: '900', interest: '50', lateFee: '0', treasuryShare: '0' }, { tx }),
    ];
    const got = buildStatement(input(LENDER, events)).rows.filter((r) => r.kind === 'Interest received');
    expect(got.map((r) => [r.rule, r.amount])).toEqual([
      ['LoanInterestPaid.gross', '5'],
      ['LoanSettlementBreakdown.interest', '50'],
    ]);
  });

  it('puts the treasury share on the late fee row when the settlement has no interest', () => {
    const e = [ev('LoanSettlementBreakdown', { principal: '900', interest: '0', lateFee: '10', treasuryShare: '2' })];
    const late = buildStatement(input(LENDER, e)).rows.filter((r) => r.kind === 'Late fee received');
    expect(late.map((r) => [r.amount, r.fee, r.note])).toEqual([['10', '2', null]]);
    const withInterest = [ev('LoanSettlementBreakdown', { principal: '900', interest: '5', lateFee: '10', treasuryShare: '2' })];
    expect(buildStatement(input(LENDER, withInterest)).rows.map((r) => [r.kind, r.fee])).toEqual([
      ['Principal returned', null],
      ['Interest received', '2'],
      ['Late fee received', null],
    ]);
  });

  it('shows the proceeds of a collateral listing sold before its offer was taken', () => {
    const e = [ev('OfferSaleProceedsCredited', { offerId: '7', borrower: BORROWER, principalAsset: USDC, amount: '321' }, { loanId: null })];
    expect(buildStatement(input(BORROWER, e)).rows.map((r) => [r.kind, r.direction, r.amount, r.asset])).toEqual([
      ['Collateral sale proceeds received', 'in', '321', USDC],
      ['Collateral sold', 'out', null, null],
    ]);
  });

  it('states a takeover buyer’s payment as a gap and the seller’s receipt as measured', () => {
    const IN = '0x' + 'a6'.repeat(20);
    const e = [ev('InstantTakenOver', { incomingLender: IN, outgoingLender: LENDER, principalPaid: '900' })];
    expect(buildStatement(input(LENDER, e)).rows.map((r) => [r.kind, r.amount])).toEqual([['Lender position sold', '900']]);
    expect(buildStatement(input(IN, e)).rows.map((r) => [r.kind, r.amount])).toEqual([['Lender position bought', null]]);
  });
});

describe('statement rows: review round 7 (#4106)', () => {
  it('lists a filled swap-to-repay order’s surplus as a named gap', () => {
    const e = ev('SwapToRepayIntentFilled', { consumed: '3', delivered: '1500', residualToBorrowerVault: '0' });
    const extra = buildStatement(input(BORROWER, [e])).rows.filter((r) => r.kind === 'Extra returned');
    expect(extra.map((r) => [r.amount, r.valueReason])).toEqual([[null, 'amount not stated']]);
  });

  it('names the unstated treasury share on a daily rental receipt', () => {
    const rental = { openings: new Map([[1, opening({ assetType: 1 })]]) };
    const rows = buildStatement(input(LENDER, [ev('AutoDailyDeducted', { dayFeeDeducted: '12' })], rental)).rows;
    expect(rows.map((r) => [r.kind, r.fee, r.feeReason])).toEqual([['Rental fee received', null, FEE_UNSTATED]]);
  });

  it('shows no receipt for the collateral a discounted liquidation leaves in the borrower’s vault', () => {
    const rows = buildStatement(input(BORROWER, [ev('LiquidationDiscounted', { liquidator: BUYER, totalDebt: '500', collateralSeized: '60', borrowerSurplus: '40' })])).rows;
    expect(rows.some((r) => r.direction === 'in')).toBe(false);
  });
});

describe('statement rows: review round 8 (#4106)', () => {
  it('lists each party’s Full tariff as VPFI paid, from the party the opening names', () => {
    const tx = '0x' + '81'.repeat(32);
    const events = [
      ev('LoanInitiated', { lender: LENDER, borrower: BORROWER, lenderHolder: LENDER, borrowerHolder: BORROWER, principal: '1000' }, { tx }),
      ev('FeeEntitlementStamped', { borrowerMode: 2, lenderMode: 2, borrowerTariffPaid: '7', lenderTariffPaid: '10', cStarOpen: '0', keptFeeNumeraire18: '0' }, { tx }),
    ];
    const lender = buildStatement(input(LENDER, events), VPFI).rows.filter((r) => r.asset === VPFI);
    expect(lender.map((r) => [r.kind, r.direction, r.amount])).toEqual([['Fee tariff paid in VPFI', 'out', '10']]);
    const borrower = buildStatement(input(BORROWER, events), VPFI).rows.filter((r) => r.asset === VPFI);
    expect(borrower.map((r) => [r.kind, r.direction, r.amount])).toEqual([['Fee tariff paid in VPFI', 'out', '7']]);
  });

  it('credits the opening to the position holders when an offer token moved before the fill (#3744)', () => {
    // The offer's tokens moved: BUYER holds the borrower side and HOLDER_L the lender side as the loan opens,
    // while the loan record keeps the wallets whose vaults fund and hold its assets.
    const HOLDER_L = '0x' + 'a4'.repeat(20);
    const tx = '0x' + '83'.repeat(32);
    const events = [
      ev('LoanInitiated', { lender: LENDER, borrower: BORROWER, lenderHolder: HOLDER_L, borrowerHolder: BUYER, principal: '1000', collateralAmount: '5000' }, { tx }),
      ev('FeeEntitlementStamped', { borrowerMode: 2, lenderMode: 2, borrowerTariffPaid: '7', lenderTariffPaid: '10', cStarOpen: '0', keptFeeNumeraire18: '0' }, { tx }),
    ];
    const rows = (w: string) => buildStatement(input(w, events), VPFI).rows.map((r) => [r.kind, r.direction, r.amount]);
    // The principal arrives in the borrower holder's vault, who pays the opening fee and the borrower tariff.
    expect(rows(BUYER)).toEqual([
      ['Principal received', 'in', '1000'],
      ['Opening fee paid', 'out', null],
      ['Fee tariff paid in VPFI', 'out', '7'],
    ]);
    // The record borrower received nothing and paid nothing at the opening.
    expect(rows(BORROWER)).toEqual([]);
    // The principal leaves the record lender's vault; the lender holder pays the lender tariff.
    expect(rows(LENDER)).toEqual([['Principal lent', 'out', '1000']]);
    expect(rows(HOLDER_L)).toEqual([['Fee tariff paid in VPFI', 'out', '10']]);
  });

  it('lists the rent a rental handover pays as a named gap', () => {
    const rental = { openings: new Map([[1, opening({ assetType: 1 })]]) };
    const handover = ev('LoanObligationTransferred', { originalBorrower: BORROWER, newBorrower: BUYER, shortfallPaid: '0' });
    const paid = buildStatement(input(BORROWER, [handover], rental)).rows;
    expect(paid.map((r) => [r.kind, r.amount, r.asset])).toEqual([['Rental fee paid', null, PREPAY]]);
    const got = buildStatement(input(LENDER, [handover], rental)).rows;
    expect(got.map((r) => [r.kind, r.amount, r.feeReason])).toEqual([['Rental fee received', null, FEE_UNSTATED]]);
    // An ERC-20 handover has no rent.
    expect(buildStatement(input(BORROWER, [handover])).rows.some((r) => r.kind === 'Rental fee paid')).toBe(false);
  });

  it('keeps an earlier payment’s interest when the close in the same transaction charges none', () => {
    const tx = '0x' + '82'.repeat(32);
    const events = [
      ev('LoanInterestPaid', { gross: '10' }, { tx }),
      ev('PartialRepaid', { repayer: BORROWER, amount: '100' }, { tx }),
      ev('LoanSettlementBreakdown', { principal: '900', interest: '0', lateFee: '0', treasuryShare: '0' }, { tx }),
    ];
    const interest = buildStatement(input(LENDER, events)).rows.filter((r) => r.kind === 'Interest received');
    expect(interest.map((r) => r.amount)).toEqual(['10']);
  });

  it('keeps an in-kind seller-claim close apart from the principal-asset payments', () => {
    const events = [
      ev('SellerInterestClaimRecorded', { seller: LENDER, grossAdded: '90', grossOwed: '90', openClaims: '1' }, { at: T0 + 2 * DAY }),
      ev('SellerInterestPaid', { seller: LENDER, asset: USDC, gross: '20', net: '20', credited: '0' }, { at: T0 + 3 * DAY }),
      ev('SellerInterestClaimClosed', { seller: LENDER, grossOwed: '90', netOwed: '70', asset: WETH, paid: '40000000000000000', credited: '0', fullyPaid: true }, { at: T0 + 50 * DAY }),
    ];
    expect(buildLoanView(input(LENDER, events), 1).sellerClaim).toEqual({
      incomplete: false,
      grossOwed: '90',
      grossPaid: '20',
      paidAtClose: [{ asset: WETH, paid: '40000000000000000', grossOwed: '90', netOwed: '70', fullyPaid: true }],
      open: false,
    });
  });
});

describe('statement rows: review round 9 (#4106)', () => {
  const RECOVERY = '0x' + 'a9'.repeat(20);
  const outflow = (class_: number, to: string, over: Record<string, unknown> = {}) =>
    ev('VaultOutflow', { owner: LENDER, vault: '0x' + 'f1'.repeat(20), asset: USDC, tokenId: '0', amount: '100', delivered: '98', to, class_, reason: 0, ref: '0', ...over }, { loanId: null });

  it('states a recovery move on both wallets, each with its own figure', () => {
    const e = outflow(16, RECOVERY);
    const sent = buildStatement(input(LENDER, [e])).rows;
    expect(sent.map((r) => [r.kind, r.direction, r.amount, r.asset])).toEqual([['Sent from the vault to another wallet', 'out', '100', USDC]]);
    const got = buildStatement(input(RECOVERY, [e])).rows;
    expect(got.map((r) => [r.kind, r.direction, r.amount])).toEqual([['Received from another wallet’s vault', 'in', '98']]);
  });

  it('states an allowlisted withdrawal to another wallet, never one to the owner’s own', () => {
    expect(buildStatement(input(LENDER, [outflow(1, BUYER)])).rows.map((r) => r.amount)).toEqual(['100']);
    expect(buildStatement(input(LENDER, [outflow(1, LENDER)])).rows).toEqual([]);
    // An owner withdrawal to the wallet and a loan payout are not rows here.
    expect(buildStatement(input(LENDER, [outflow(0, LENDER)])).rows).toEqual([]);
    expect(buildStatement(input(LENDER, [outflow(3, BUYER)])).rows).toEqual([]);
  });

  it('lists a part sale’s handling fee and bonus as the borrower’s sale cost', () => {
    const e = ev('PartSaleSettled', { keeper: BUYER, proceeds: '600', principalRepaid: '500', interestPaid: '40', lateFee: '0', treasuryCut: '4', handlingFee: '48', keeperBonus: '12' });
    const cost = buildStatement(input(BORROWER, [e])).rows.filter((r) => r.kind === 'Sale handling fee and keeper bonus paid');
    expect(cost.map((r) => [r.direction, r.amount])).toEqual([['out', '60']]);
    const bonus = buildStatement(input(BUYER, [e])).rows.map((r) => [r.kind, r.amount]);
    expect(bonus).toEqual([['Keeper bonus received', '12']]);
  });

  it('builds a statement over many loans in linear time', () => {
    const N = 10_000;
    const many = Array.from({ length: N }, (_, i) =>
      ev('LoanInterestPaid', { gross: '10' }, { loanId: i + 1, block: 100 + i, tx: '0x' + i.toString(16).padStart(64, '0') }),
    );
    const acquisitions = Array.from({ length: N }, (_, i) => [
      { loanId: i + 1, wallet: LENDER, role: 'lender' as const, fromAt: T0, block: 10, logIndex: 0 },
      { loanId: i + 1, wallet: BORROWER, role: 'borrower' as const, fromAt: T0, block: 10, logIndex: 0 },
    ]).flat();
    const t = Date.now();
    expect(buildStatement(input(LENDER, many, { acquisitions })).rows).toHaveLength(N);
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it('builds a statement of many receipts with no seller claims in linear time', () => {
    const many = Array.from({ length: 20_000 }, (_, i) =>
      ev('LoanInterestPaid', { gross: '10' }, { block: 100 + i, tx: '0x' + i.toString(16).padStart(64, '0') }),
    );
    const t = Date.now();
    expect(buildStatement(input(LENDER, many)).rows).toHaveLength(20_000);
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe('statement rows: review round 10 (#4106)', () => {
  const PROTECTED = '0x' + 'a8'.repeat(20);
  const ITS_VAULT = '0x' + 'f8'.repeat(20);

  it('credits a recovery move redirected into a protected account’s vault to that account', () => {
    const events = [
      ev('PaymentCreditedToVault', { account: PROTECTED, asset: USDC, tokenId: '0', amount: '100', received: '97' }, { loanId: null }),
      ev('VaultOutflow', { owner: LENDER, asset: USDC, tokenId: '0', amount: '100', delivered: '97', to: ITS_VAULT, class_: 16, reason: 0, ref: '0' }, { loanId: null }),
    ];
    expect(buildStatement(input(PROTECTED, events)).rows.map((r) => [r.kind, r.direction, r.amount])).toEqual([['Received from another wallet’s vault', 'in', '97']]);
    // The vault contract is never treated as a wallet that received it.
    expect(buildStatement(input(ITS_VAULT, events)).rows).toEqual([]);
    expect(buildStatement(input(LENDER, events)).rows.map((r) => [r.direction, r.amount])).toEqual([['out', '100']]);
  });

  it('leaves a loan payout credited to a protected vault to its settlement', () => {
    const credit = ev('PaymentCreditedToVault', { account: PROTECTED, asset: USDC, tokenId: '0', amount: '100', received: '100' }, { loanId: null });
    expect(buildStatement(input(PROTECTED, [credit])).rows).toEqual([]);
  });

  it('gives the bidder of a listing fill the collateral it bought', () => {
    const nft = { openings: new Map([[1, opening({ assetType: 1, collateralAsset: WETH, collateralAmount: '1', collateralAssetType: 1 })]]) };
    const e = ev('PrepayListingMatched', { bidder: BUYER, paymentToken: USDC, offerValue: '900', bidderFeeTotal: '20' });
    const rows = buildStatement(input(BUYER, [e], nft)).rows;
    expect(rows.map((r) => [r.kind, r.direction, r.amount, r.asset])).toEqual([
      ['Collateral bought', 'out', '900', USDC],
      ['Collateral received', 'in', '1', WETH],
    ]);
  });
});

describe('statement rows: review round 11 (#4106)', () => {
  it('states no collateral count for a sale after a handover replaced an ERC-1155 collateral', () => {
    const handover = ev('LoanObligationTransferred', { loanId: '1', originalBorrower: BORROWER, newBorrower: BUYER, shortfallPaid: '0', newCollateralAmount: '0' }, { block: 90, tx: '0x' + '1'.repeat(64) });
    const sale = ev('CollateralSaleProceedsSplit', { asset: USDC, proceeds: '900', lenderAmount: '800', treasuryAmount: '10', borrowerAmount: '90', lender: LENDER, borrower: BORROWER });
    const sold = (o: Partial<LoanOpening>, events: StatementEvent[]) =>
      buildStatement(input(BORROWER, events, { openings: new Map([[1, opening(o)]]) })).rows.find((r) => r.kind === 'Collateral sold');
    const erc1155 = { collateralAssetType: 2, collateralAmount: '0', collateralQuantity: '7' };
    expect(sold(erc1155, [sale])?.amount).toBe('7');
    const after = sold(erc1155, [handover, sale])!;
    expect(after.amount).toBeNull();
    expect(after.valueReason).toBe('amount unknown');
    // An ERC-721 is one token whatever replaced it.
    expect(sold({ collateralAssetType: 1, collateralAmount: '0', collateralQuantity: '0' }, [handover, sale])?.amount).toBe('1');
  });
});

describe('statement rows: review round 12 (#4106)', () => {
  const PROTECTED = '0x' + 'a7'.repeat(20);
  const PAYEE = '0x' + 'a8'.repeat(20);
  const VAULT = '0x' + 'a9'.repeat(20);

  it('pairs a redirected credit with its own outflow, never with an equal payment beside it', () => {
    const tx = '0x' + '2'.repeat(64);
    const out = (to: string) =>
      ev('VaultOutflow', { owner: LENDER, vault: '0x' + 'aa'.repeat(20), asset: USDC, tokenId: '0', amount: '10', delivered: '10', to, class_: 16, reason: 0, ref: '0' }, { tx, loanId: null });
    // An ordinary payment, then the redirected one (its credit, then its
    // outflow), created in log order.
    const ordinary = out(PAYEE);
    const credit = ev('PaymentCreditedToVault', { account: PROTECTED, asset: USDC, tokenId: '0', amount: '10', received: '10' }, { tx, loanId: null });
    const events = [ordinary, credit, out(VAULT)];
    const payee = buildStatement(input(PAYEE, events)).rows;
    expect(payee.map((r) => [r.kind, r.amount])).toEqual([['Received from another wallet’s vault', '10']]);
    const prot = buildStatement(input(PROTECTED, events)).rows;
    expect(prot.map((r) => [r.kind, r.amount])).toEqual([['Received from another wallet’s vault', '10']]);
    // The redirected outflow's vault gets no row of its own.
    expect(buildStatement(input(VAULT, events)).rows).toEqual([]);
  });

  it('states a terminal seller payout as what reached the seller’s vault', () => {
    const closed = ev('SellerInterestClaimClosed', { loanId: '1', seller: BUYER, grossOwed: '110', netOwed: '100', asset: USDC, paid: '100', credited: '90', fullyPaid: false });
    const row = buildStatement(input(BUYER, [closed])).rows.find((r) => r.kind === 'Seller interest received')!;
    expect(row.amount).toBe('90');
  });

  it('takes off a handover only its own interest, never an earlier payment’s in the same transaction', () => {
    const tx = '0x' + '3'.repeat(64);
    // Created in log order.
    const partialInterest = ev('LoanInterestPaid', { loanId: '1', asset: USDC, gross: '10' }, { tx });
    const partial = ev('PartialRepaid', { loanId: '1', amountRepaid: '100', newPrincipal: '900', accruedInterest: '0' }, { tx });
    const ownInterest = ev('LoanInterestPaid', { loanId: '1', asset: USDC, gross: '4' }, { tx });
    const handover = ev('LoanObligationTransferred', { loanId: '1', originalBorrower: BORROWER, newBorrower: BUYER, shortfallPaid: '15', newCollateralAmount: '0' }, { tx });
    const amountOf = (events: StatementEvent[]) =>
      buildStatement(input(BORROWER, events)).rows.find((r) => r.kind === 'Handover shortfall paid')?.amount;
    expect(amountOf([partialInterest, partial, handover])).toBe('15');
    // With its own interest stated, that is taken off.
    expect(amountOf([partialInterest, partial, ownInterest, handover])).toBe('11');
    // Two statements with no payment end between them: no figure is guessed.
    expect(amountOf([partialInterest, ownInterest, handover])).toBeNull();
  });
});

describe('statement rows: review round 13 (#4106)', () => {
  it('states no new receipt for held interest a sale releases to the seller', () => {
    const tx = '0x' + '4'.repeat(64);
    const release = ev('SellerInterestPaid', { loanId: '1', seller: LENDER, asset: USDC, gross: '10', net: '9', credited: '9' }, { tx });
    const sold = ev('LoanSold', { loanId: '1' }, { tx });
    expect(buildStatement(input(LENDER, [release, sold])).rows.filter((r) => r.kind === 'Seller interest received')).toEqual([]);
    // An ordinary seller payment follows the loan's own interest statement.
    const tx2 = '0x' + '5'.repeat(64);
    const lip = ev('LoanInterestPaid', { loanId: '1', asset: USDC, gross: '10' }, { tx: tx2, block: 120 });
    const paid = ev('SellerInterestPaid', { loanId: '1', seller: BUYER, asset: USDC, gross: '10', net: '9', credited: '9' }, { tx: tx2, block: 120 });
    expect(buildStatement(input(BUYER, [lip, paid])).rows.filter((r) => r.kind === 'Seller interest received').map((r) => r.amount)).toEqual(['10']);
  });

  it('says on the row when a seller payment reached the vault short', () => {
    const lip = ev('LoanInterestPaid', { loanId: '1', asset: USDC, gross: '100' });
    const paid = ev('SellerInterestPaid', { loanId: '1', seller: BUYER, asset: USDC, gross: '100', net: '95', credited: '90' });
    const row = buildStatement(input(BUYER, [lip, paid])).rows.find((r) => r.kind === 'Seller interest received')!;
    expect(row.amount).toBe('100');
    expect(row.fee).toBe('5');
    expect(row.note).toContain('received 90 of the 95');
  });

  it('places an integrator share with the payout account registered when it was paid', () => {
    const ID = '0x' + 'c1'.repeat(20);
    const A = '0x' + 'c2'.repeat(20);
    const B = '0x' + 'c3'.repeat(20);
    const setA = ev('IntegratorSet', { integrator: ID, payout: A, rateBps: 10 }, { block: 90, loanId: null });
    const shareA = ev('IntegratorShareSettled', { integrator: ID, asset: USDC, amount: '25', delivered: true }, { block: 95 });
    const setB = ev('IntegratorSet', { integrator: ID, payout: B, rateBps: 10 }, { block: 96, loanId: null });
    const shareB = ev('IntegratorShareSettled', { integrator: ID, asset: USDC, amount: '30', delivered: true }, { block: 97 });
    const events = [setA, shareA, setB, shareB];
    const amounts = (w: string) => buildStatement(input(w, events)).rows.filter((r) => r.kind === 'Integrator share received').map((r) => r.amount);
    expect(amounts(A)).toEqual(['25']);
    expect(amounts(B)).toEqual(['30']);
    expect(amounts(ID)).toEqual([]);
  });
});

describe('statement rows: review round 14 (#4106)', () => {
  it('states a consolidation as a move out of the previous holder and into the new one', () => {
    const NEW = '0x' + 'd1'.repeat(20);
    const moved = ev('CollateralConsolidated', { loanId: '1', isLenderSide: false, from: BORROWER, to: NEW, asset: WETH, amount: '700' });
    const out = buildStatement(input(BORROWER, [moved])).rows;
    expect(out.map((r) => [r.kind, r.direction, r.asset, r.amount])).toEqual([['Collateral moved to the position’s new holder', 'out', WETH, '700']]);
    const inn = buildStatement(input(NEW, [moved])).rows;
    expect(inn.map((r) => [r.kind, r.direction, r.amount])).toEqual([['Collateral received with the position', 'in', '700']]);
    expect(inn[0]!.note).toContain('not stated by this event');
  });
});

describe('statement rows: review round 15 (#4106)', () => {
  it('keeps an earlier payment’s interest when a later settlement in the transaction paid none', () => {
    const tx = '0x' + '15'.repeat(32);
    const events = [
      ev('LoanInterestPaid', { asset: USDC, gross: '10' }, { tx }),
      ev('PartialRepaid', { amountRepaid: '100', newPrincipal: '900' }, { tx }),
      ev('LiquidationDiscounted', { liquidator: BUYER, totalDebt: '900', collateralSeized: '60', borrowerSurplus: '0' }, { tx }),
    ];
    const got = buildStatement(input(LENDER, events)).rows.filter((r) => r.direction === 'in');
    expect(got.map((r) => [r.rule, r.amount])).toEqual([
      ['LoanInterestPaid.gross', '10'],
      ['PartialRepaid.amountRepaid', '100'],
      ['LiquidationDiscounted.totalDebt', '900'],
    ]);
  });

  it('still lets a settlement that paid interest cover its own interest statement', () => {
    const tx = '0x' + '16'.repeat(32);
    const events = [
      ev('LoanInterestPaid', { asset: USDC, gross: '10' }, { tx }),
      ev('PartialRepaid', { amountRepaid: '100', newPrincipal: '900' }, { tx }),
      ev('LoanInterestPaid', { asset: USDC, gross: '4' }, { tx }),
      ev('LiquidationDiscounted', { liquidator: BUYER, totalDebt: '904', collateralSeized: '60', borrowerSurplus: '0' }, { tx }),
    ];
    const got = buildStatement(input(LENDER, events)).rows.filter((r) => r.direction === 'in');
    expect(got.map((r) => [r.rule, r.amount])).toEqual([
      ['LoanInterestPaid.gross', '10'],
      ['PartialRepaid.amountRepaid', '100'],
      ['LiquidationDiscounted.totalDebt', '904'],
    ]);
  });
});

describe('statement rows: parked interest released at a sale (#4106 follow-up)', () => {
  it('leaves a release of held interest out of the seller claim figures', () => {
    const sale = '0x' + '71'.repeat(32);
    const later = '0x' + '72'.repeat(32);
    const events = [
      // At the sale: the held interest is released first, then the claim for the rest is recorded.
      ev('SellerInterestPaid', { seller: BUYER, asset: USDC, gross: '10', net: '10', credited: '10' }, { tx: sale, block: 50 }),
      ev('SellerInterestClaimRecorded', { seller: BUYER, grossAdded: '5', grossOwed: '5', openClaims: '1' }, { tx: sale, block: 50 }),
      ev('LoanSaleCompleted', {}, { tx: sale, block: 50 }),
      // A later payment pays the claim.
      ev('LoanInterestPaid', { asset: USDC, gross: '20' }, { tx: later, block: 60 }),
      ev('SellerInterestPaid', { seller: BUYER, asset: USDC, gross: '5', net: '5', credited: '5' }, { tx: later, block: 60 }),
    ];
    expect(buildLoanView(input(BUYER, events), 1).sellerClaim).toEqual({ grossOwed: '5', grossPaid: '5', paidAtClose: [], open: false, incomplete: false });
  });

  it('does not let a release pay down an earlier claim of the same seller', () => {
    const sale = '0x' + '73'.repeat(32);
    const events = [
      ev('SellerInterestClaimRecorded', { seller: BUYER, grossAdded: '8', grossOwed: '8', openClaims: '1' }, { block: 40 }),
      ev('SellerInterestPaid', { seller: BUYER, asset: USDC, gross: '8', net: '8', credited: '8' }, { tx: sale, block: 50 }),
      ev('LoanSaleCompleted', {}, { tx: sale, block: 50 }),
    ];
    expect(buildLoanView(input(BUYER, events), 1).sellerClaim).toEqual({ grossOwed: '8', grossPaid: '0', paidAtClose: [], open: true, incomplete: false });
  });
});

describe('statement rows: review round 26 (#4106)', () => {
  it('does not take a sale’s release of held interest off a collateral sale batched after it', () => {
    const tx = '0x' + '79'.repeat(32);
    const events = [
      // The lender position is sold: 20 held for the lender is released to the seller ...
      ev('SellerInterestPaid', { seller: LENDER, asset: USDC, gross: '20', net: '20', credited: '20' }, { tx }),
      ev('LoanSaleCompleted', {}, { tx }),
      // ... then the collateral listing fills: 100 to the new lender.
      ev('CollateralSaleProceedsSplit', { asset: USDC, proceeds: '150', lenderAmount: '100', treasuryAmount: '10', borrowerAmount: '40', lender: BUYER, borrower: BORROWER }, { tx }),
    ];
    const got = buildStatement(input(BUYER, events, { acquisitions: holders(BUYER) })).rows.filter((r) => r.event === 'CollateralSaleProceedsSplit' && r.direction === 'in');
    expect(got.map((r) => r.amount)).toEqual(['100']);
  });

  it('pairs each richer statement with its own payment’s interest when two payments carry the same gross', () => {
    // A partial repayment of 10 interest, a lender sale, then a full repayment of 10 interest.
    const tx = {
      events: [
        { name: 'LoanInterestPaid', args: { gross: '10' } },
        { name: 'PartialRepaid', args: {} },
        { name: 'LoanSold', args: {} },
        { name: 'LoanInterestPaid', args: { gross: '10' } },
        { name: 'LoanSettlementBreakdown', args: { interest: '10', lateFee: '0' } },
        { name: 'LoanRepaid', args: {} },
      ],
    };
    // The breakdown covers the second LoanInterestPaid, never the partial repayment's.
    expect([...interestPairs(tx).entries()]).toEqual([[3, 4]]);
  });
});

describe('statement rows: review round 25 (#4106)', () => {
  it('keeps a reserve payment’s end apart from a later release at a sale in the claim replay', () => {
    const tx = '0x' + '78'.repeat(32);
    const events = [
      ev('SellerInterestClaimRecorded', { seller: BUYER, grossAdded: '8', grossOwed: '8', openClaims: '1' }, { block: 40 }),
      // A reserve payment of 2 pays the claim, and its booking ends that payment ...
      ev('LoanInterestPaid', { asset: USDC, gross: '2' }, { tx, block: 50 }),
      ev('SellerInterestPaid', { seller: BUYER, asset: USDC, gross: '2', net: '2', credited: '2' }, { tx, block: 50 }),
      ev('InterestPaymentBooked', { source: 1, asset: USDC, gross: '2', recovered: '2', lenderPaid: '0', treasuryPaid: '0', settled: '2' }, { tx, block: 50 }),
      // ... then a sale releases 6 held for the lender: no payment against the claim.
      ev('SellerInterestPaid', { seller: BUYER, asset: USDC, gross: '6', net: '6', credited: '6' }, { tx, block: 50 }),
      ev('LoanSaleCompleted', {}, { tx, block: 50 }),
    ];
    expect(buildLoanView(input(BUYER, events), 1).sellerClaim).toEqual({ grossOwed: '8', grossPaid: '2', paidAtClose: [], open: true, incomplete: false });
  });
});

describe('statement rows: a refused treasury share at a collateral sale (#4106 follow-up)', () => {
  it('states the parked share as part of the debt paid and its fee', () => {
    const tx = '0x' + '74'.repeat(32);
    const events = [
      ev('TreasuryShareParked', { loanId: '1', owner: BORROWER, asset: USDC, amount: '10' }, { tx, loanId: null }),
      ev('CollateralSaleProceedsSplit', { asset: USDC, proceeds: '150', lenderAmount: '100', treasuryAmount: '0', borrowerAmount: '40', lender: LENDER, borrower: BORROWER }, { tx }),
      // Its later release is no new charge.
      ev('TreasuryShareReleased', { owner: BORROWER, asset: USDC, amount: '10', accrued: '10' }, { tx: '0x' + '75'.repeat(32), loanId: null, block: 200 }),
    ];
    const rows = buildStatement(input(BORROWER, events)).rows.filter((r) => r.asset === USDC);
    expect(rows.map((r) => [r.rule, r.direction, r.amount, r.fee])).toEqual([
      ['CollateralSaleProceedsSplit.debt', 'out', '110', '10'],
      ['CollateralSaleProceedsSplit.borrowerAmount', 'in', '40', null],
    ]);
  });

  it('does not take a share another loan’s settlement parked earlier in the transaction', () => {
    const tx = '0x' + '77'.repeat(32);
    const events = [
      // A repayment of loan 2 parks 7 and states itself, then loan 1's sale parks 3.
      ev('TreasuryShareParked', { loanId: '2', owner: BORROWER, asset: USDC, amount: '7' }, { tx, loanId: null }),
      ev('LoanSettlementBreakdown', { asset: USDC }, { tx, loanId: 2 }),
      ev('TreasuryShareParked', { loanId: '1', owner: BORROWER, asset: USDC, amount: '3' }, { tx, loanId: null }),
      ev('CollateralSaleProceedsSplit', { asset: USDC, proceeds: '150', lenderAmount: '100', treasuryAmount: '0', borrowerAmount: '47', lender: LENDER, borrower: BORROWER }, { tx }),
    ];
    const debt = buildStatement(input(BORROWER, events)).rows.find((r) => r.rule === 'CollateralSaleProceedsSplit.debt');
    expect([debt!.amount, debt!.fee]).toEqual(['103', '3']);
  });

  it('adds nothing when the share reached the treasury', () => {
    const e = [ev('CollateralSaleProceedsSplit', { asset: USDC, proceeds: '150', lenderAmount: '100', treasuryAmount: '10', borrowerAmount: '40', lender: LENDER, borrower: BORROWER })];
    const debt = buildStatement(input(BORROWER, e)).rows.find((r) => r.rule === 'CollateralSaleProceedsSplit.debt');
    expect([debt!.amount, debt!.fee]).toEqual(['110', '10']);
  });
});

describe('statement rows: review round 17 (#4106)', () => {
  it('keeps a reserve payment before a sale apart from the sale’s release of held interest', () => {
    const tx = '0x' + '76'.repeat(32);
    const SELLER = LENDER;
    const events = [
      // A reserve payment of 10 interest on the open loan.
      ev('LoanInterestPaid', { asset: USDC, gross: '10' }, { tx }),
      ev('InterestPaymentBooked', { source: 1, asset: USDC, gross: '10', recovered: '10', lenderPaid: '10', treasuryPaid: '0', settled: '10' }, { tx }),
      // Then the lender sells: 20 held earlier is released to it.
      ev('SellerInterestPaid', { seller: SELLER, asset: USDC, gross: '20', net: '20', credited: '20' }, { tx }),
      ev('LoanSaleCompleted', {}, { tx }),
    ];
    const got = buildStatement(input(LENDER, events)).rows.filter((r) => r.direction === 'in' && r.asset === USDC);
    expect(got.map((r) => [r.rule, r.amount])).toEqual([['InterestPaymentBooked.recovered', '10']]);
  });

  it('states the collateral an offer sold before it was taken as a row with an unstated asset', () => {
    const e = [ev('OfferSaleProceedsCredited', { offerId: '7', borrower: BORROWER, principalAsset: USDC, amount: '500' }, { loanId: null })];
    const rows = buildStatement(input(BORROWER, e)).rows;
    expect(rows.map((r) => [r.rule, r.direction, r.asset, r.amount, r.valueReason])).toEqual([
      ['OfferSaleProceedsCredited.amount', 'in', USDC, '500', expect.anything()],
      ['OfferSaleProceedsCredited.collateral', 'out', null, null, 'amount not stated'],
    ]);
  });
});

describe('statement rows: review round 18 (#4106)', () => {
  it('says the shortfall when a booked interest payment reached the lender short', () => {
    const e = [ev('InterestPaymentBooked', { source: 1, asset: USDC, gross: '100', recovered: '100', lenderPaid: '90', treasuryPaid: '5', settled: '100' })];
    const row = buildStatement(input(LENDER, e)).rows.find((r) => r.rule === 'InterestPaymentBooked.recovered' && r.direction === 'in');
    expect([row!.amount, row!.fee]).toEqual(['100', '5']);
    expect(row!.note).toContain('received 90 of the 95 due after the fee');
    const full = [ev('InterestPaymentBooked', { source: 1, asset: USDC, gross: '100', recovered: '100', lenderPaid: '95', treasuryPaid: '5', settled: '100' })];
    expect(buildStatement(input(LENDER, full)).rows.find((r) => r.direction === 'in')!.note).toBeNull();
    // The borrower's side carries no delivery note.
    expect(buildStatement(input(BORROWER, e)).rows.find((r) => r.direction === 'out')!.note).toBeNull();
  });

  it('states the principal a filled swap-to-repay order repaid as an outgoing gap for the borrower', () => {
    const e = [ev('SwapToRepayIntentFilled', { borrower: BORROWER, consumed: '5', delivered: '110' })];
    const rows = buildStatement(input(BORROWER, e), VPFI).rows.filter((r) => r.kind === 'Principal repaid by collateral swap');
    expect(rows.map((r) => [r.direction, r.amount, r.valueReason])).toEqual([['out', null, 'amount not stated']]);
  });

  it('states every figure of a swap-to-repay, its interest once', () => {
    const tx = '0x' + '5b'.repeat(32);
    const interest = ev('LoanInterestPaid', { asset: USDC, gross: '10' }, { tx });
    const settled = ev('SwapToRepaySettled', { closed: true, proceeds: '150', principal: '100', interest: '10', lateFee: '2', lenderPaid: '109', treasuryDue: '1', treasuryReceived: '1', borrowerSurplus: '40' }, { tx });
    const events = [interest, settled, ev('SwapToRepayExecuted', { borrower: BORROWER, collateralIn: '3', principalOut: '150' }, { tx })];
    const pick = (w: string, e = events) => buildStatement(input(w, e)).rows.map((r) => [r.kind, r.direction, r.amount]);
    expect(pick(BORROWER)).toEqual([
      ['Principal repaid', 'out', '100'],
      ['Interest paid', 'out', '10'],
      ['Extra returned', 'in', '40'],
      ['Collateral sold', 'out', '3'],
    ]);
    expect(pick(LENDER, [settled])).toEqual([['Principal returned', 'in', '100'], ['Interest received', 'in', '10']]);
  });
});

describe('statement rows: review round 19 (#4106)', () => {
  it('compares a booked payment’s delivery on the holder’s own figures when seller claims were paid', () => {
    const tx = '0x' + '77'.repeat(32);
    const SELLER = '0x' + 'a7'.repeat(20);
    const events = [
      ev('LoanInterestPaid', { asset: USDC, gross: '100' }, { tx }),
      ev('SellerInterestPaid', { seller: SELLER, asset: USDC, gross: '20', net: '19', credited: '19' }, { tx }),
      ev('InterestPaymentBooked', { source: 1, asset: USDC, gross: '100', recovered: '100', lenderPaid: '90', treasuryPaid: '5', settled: '100' }, { tx }),
    ];
    const row = buildStatement(input(LENDER, events)).rows.find((r) => r.rule === 'InterestPaymentBooked.recovered' && r.direction === 'in');
    expect(row!.note).toContain('received 71 of the 76 due after the fee');
  });

  it('charges a rental handover’s rent to the borrower holder from before the handover, not to a keeper that ran it', () => {
    const tx = '0x' + '78'.repeat(32);
    const KEEPER = '0x' + 'ee'.repeat(20);
    const NEW = '0x' + 'd2'.repeat(20);
    const h = ev('LoanObligationTransferred', { originalBorrower: KEEPER, newBorrower: NEW, shortfallPaid: '0' }, { tx, block: 300 });
    const acqs: Acquisition[] = [
      { loanId: 1, wallet: LENDER, role: 'lender', fromAt: T0, block: 10, logIndex: 0 },
      { loanId: 1, wallet: BORROWER, role: 'borrower', fromAt: T0, block: 10, logIndex: 0 },
      // The new borrower takes the side earlier in the same transaction.
      { loanId: 1, wallet: NEW, role: 'borrower', fromAt: h.blockAt, block: 300, logIndex: h.logIndex - 1 },
    ];
    const pre = ev('VaultOutflow', {}, { tx, block: 300 });
    pre.logIndex = h.logIndex - 2;
    const rental = { openings: new Map([[1, opening({ assetType: 1 })]]), acquisitions: acqs };
    const rent = (w: string) => buildStatement(input(w, [pre, h], rental)).rows.filter((r) => r.rule === 'LoanObligationTransferred.rent' && r.direction === 'out');
    expect(rent(BORROWER)).toHaveLength(1);
    expect(rent(KEEPER)).toHaveLength(0);
    expect(rent(NEW)).toHaveLength(0);
  });
});

describe('statement rows: review round 20 (#4106)', () => {
  it('charges an ERC-20 handover’s interest to the caller that paid it, a keeper possibly', () => {
    const tx = '0x' + '79'.repeat(32);
    const KEEPER = '0x' + 'ef'.repeat(20);
    const events = [
      ev('LoanInterestPaid', { asset: USDC, gross: '10' }, { tx }),
      ev('LoanObligationTransferred', { originalBorrower: KEEPER, newBorrower: BUYER, shortfallPaid: '15' }, { tx }),
    ];
    const out = (w: string) => buildStatement(input(w, events)).rows.filter((r) => r.direction === 'out').map((r) => [r.kind, r.amount]);
    expect(out(KEEPER)).toEqual([
      ['Interest paid', '10'],
      ['Handover shortfall paid', '5'],
    ]);
    expect(out(BORROWER)).toEqual([]);
  });

  it('keeps the payer of one payment from naming the payer of another in the same transaction', () => {
    const tx = '0x' + '7a'.repeat(32);
    const KEEPER = '0x' + 'ef'.repeat(20);
    const events = [
      // A reserve payment drawn from the borrower's vault, then a handover the keeper runs.
      ev('LoanInterestPaid', { asset: USDC, gross: '4' }, { tx }),
      ev('InterestPaymentBooked', { source: 1, asset: USDC, gross: '4', recovered: '4', lenderPaid: '4', treasuryPaid: '0', settled: '4' }, { tx }),
      ev('LoanInterestPaid', { asset: USDC, gross: '10' }, { tx }),
      ev('LoanObligationTransferred', { originalBorrower: KEEPER, newBorrower: BUYER, shortfallPaid: '10' }, { tx }),
    ];
    const lip = (w: string) => buildStatement(input(w, events)).rows.filter((r) => r.rule === 'LoanInterestPaid.gross' && r.direction === 'out').map((r) => r.amount);
    expect(lip(KEEPER)).toEqual(['10']);
    expect(lip(BORROWER)).toEqual([]);
  });

  it('ends a partial liquidation’s payment before a sale’s release of held interest', () => {
    const tx = '0x' + '7b'.repeat(32);
    const LIQ = '0x' + 'e1'.repeat(20);
    const events = [
      ev('LoanInterestPaid', { asset: USDC, gross: '10' }, { tx }),
      ev('PartSaleSettled', { keeper: LIQ, proceeds: '120', principalRepaid: '100', interestPaid: '10', lateFee: '0', treasuryCut: '1', handlingFee: '5', keeperBonus: '5' }, { tx }),
      ev('LoanPartiallyLiquidated', { liquidator: LIQ, fractionBps: '2000', swappedCollateral: '1', proceeds: '120', principalRepaid: '100', interestRepaid: '10', hfAfter: '0' }, { tx }),
      // The lender then sells: 20 held earlier is released to it.
      ev('SellerInterestPaid', { seller: LENDER, asset: USDC, gross: '20', net: '20', credited: '20' }, { tx }),
      ev('LoanSaleCompleted', {}, { tx }),
    ];
    const got = buildStatement(input(LENDER, events)).rows.filter((r) => r.direction === 'in' && r.asset === USDC);
    expect(got.map((r) => [r.rule, r.amount])).toEqual([
      ['PartSaleSettled.principalRepaid', '100'],
      ['PartSaleSettled.interestPaid', '10'],
    ]);
  });
  it('states a terminal seller-claim close on its own net basis, apart from the gross paid while open', () => {
    const events = [
      ev('SellerInterestClaimRecorded', { seller: LENDER, grossAdded: '100', grossOwed: '100', openClaims: '1' }, { at: T0 + 2 * DAY }),
      ev('SellerInterestPaid', { seller: LENDER, asset: USDC, gross: '20', net: '19', credited: '19' }, { at: T0 + 3 * DAY }),
      ev('SellerInterestClaimClosed', { seller: LENDER, grossOwed: '80', netOwed: '76', asset: USDC, paid: '76', credited: '76', fullyPaid: true }, { at: T0 + 50 * DAY }),
    ];
    expect(buildLoanView(input(LENDER, events), 1).sellerClaim).toEqual({
      incomplete: false,
      grossOwed: '100',
      grossPaid: '20',
      paidAtClose: [{ asset: USDC, paid: '76', grossOwed: '80', netOwed: '76', fullyPaid: true }],
      open: false,
    });
  });

  it('states a sale’s price and what the seller owed the buyer from it, for both parties and both routes', () => {
    const divided = ev('LenderSalePaymentDivided', { seller: LENDER, buyer: BUYER, asset: USDC, price: '100', toBuyer: '7', toSeller: '93' });
    for (const sale of [
      ev('LoanSaleCompleted', { originalLender: LENDER, newLender: BUYER }),
      ev('LoanSold', { originalLender: LENDER, newLender: BUYER, shortfallPaid: '7' }),
    ]) {
      const pick = (w: string) => buildStatement(input(w, [divided, sale])).rows.map((r) => [r.kind, r.direction, r.amount]);
      expect(pick(LENDER)).toEqual([['Lender position sold', 'in', '100'], ['Sale shortfall paid', 'out', '7']]);
      expect(pick(BUYER)).toEqual([['Lender position bought', 'out', '100'], ['Sale shortfall received', 'in', '7']]);
    }
  });

});

describe('statement rows: a part repayment is its payer’s', () => {
  const tx = '0x' + '7f'.repeat(32);
  const OTHER = '0x' + 'a7'.repeat(20);
  const paidBy = (payer: string) => [
    ev('LoanInterestPaid', { asset: USDC, gross: '5' }, { tx }),
    ev('PartialRepaid', { payer, amountRepaid: '100', newPrincipal: '850', accruedInterest: '0' }, { tx }),
  ];
  const out = (w: string, payer: string) =>
    buildStatement(input(w, paidBy(payer))).rows.filter((r) => r.direction === 'out').map((r) => [r.kind, r.amount]);
  const both = [['Interest paid', '5'], ['Principal repaid', '100']];

  it('is in the statement of the wallet that paid it, never in the borrower’s when somebody else paid', () => {
    expect(out(OTHER, OTHER)).toEqual(both);
    expect(out(BORROWER, OTHER)).toEqual([]);
    expect(out(BORROWER, BORROWER)).toEqual(both);
    // The lender's side receives it either way.
    expect(buildStatement(input(LENDER, paidBy(OTHER))).rows.map((r) => [r.direction, r.amount])).toEqual([['in', '5'], ['in', '100']]);
  });
});

describe('statement rows: review round 22 (#4106)', () => {
  it('says a row placed by holding alone may be a replaced account’s replacement wallet’s', () => {
    const tx = '0x' + '7c'.repeat(32);
    const retire = ev('ProtectionApplied', { account: BORROWER, enabled: true, locked: false, retired: true, delaySeconds: 0 }, { block: 90, loanId: null });
    // Interest no event of its transaction names a payer for.
    const before = [
      ev('LoanInterestPaid', { asset: USDC, gross: '3' }, { tx: '0x' + '7d'.repeat(32), block: 80 }),
    ];
    const after = [
      ev('LoanInterestPaid', { asset: USDC, gross: '5' }, { tx, block: 100 }),
    ];
    const rows = buildStatement(input(BORROWER, [...before, retire, ...after])).rows.filter((r) => r.direction === 'out');
    expect(rows.map((r) => [r.amount, r.markCodes.includes('account-replaced')])).toEqual([
      ['3', false],
      ['5', true],
    ]);
    // A payer the chain names is never so marked.
    const named = [
      retire,
      ev('LoanRepaid', { repayer: BORROWER, interestPaid: '1', lateFeePaid: '0' }, { tx: '0x' + '7e'.repeat(32), block: 110 }),
      ev('LoanSettlementBreakdown', { principal: '850', interest: '1', lateFee: '0', treasuryShare: '0' }, { tx: '0x' + '7e'.repeat(32), block: 110 }),
    ];
    const st = buildStatement(input(BORROWER, named));
    expect(st.rows.every((r) => !r.markCodes.includes('account-replaced'))).toBe(true);
    expect(buildStatement(input(BORROWER, [...before, retire, ...after])).marks.map((m) => m.code)).toContain('account-replaced');
  });
});

describe('statement rows: review round 28 (#4106)', () => {
  it('takes a terminal seller-claim close batched after a repayment off that repayment’s receipt', () => {
    const tx = '0x' + '7f'.repeat(32);
    const recorded = ev('SellerInterestClaimRecorded', { seller: BUYER, grossAdded: '20', grossOwed: '20', openClaims: '1' }, { block: 50 });
    // Contract order: the interest, the breakdown, the repayment; then the
    // seller's claim splits the lender claim row the repayment wrote.
    const repay = [
      ev('LoanInterestPaid', { asset: USDC, gross: '100' }, { tx, block: 120 }),
      ev('LoanSettlementBreakdown', { principal: '1000', interest: '100', lateFee: '0', treasuryShare: '5' }, { tx, block: 120 }),
      ev('LoanRepaid', { repayer: BORROWER, interestPaid: '100', lateFeePaid: '0' }, { tx, block: 120 }),
    ];
    const close = ev('SellerInterestClaimClosed', { seller: BUYER, grossOwed: '20', netOwed: '19', asset: USDC, paid: '19', credited: '19', fullyPaid: true }, { tx, block: 120 });
    const rows = buildStatement(input(LENDER, [recorded, ...repay, close])).rows.filter((r) => r.direction === 'in');
    expect(rows.map((r) => [r.kind, r.amount, r.fee])).toEqual([
      ['Principal returned', '1000', null],
      ['Interest received', '81', '5'],
    ]);
    expect(rows.every((r) => !r.markCodes.includes('seller-share-open'))).toBe(true);
    // Claimed in a later transaction instead: the receipt is marked, not reduced.
    const later = ev('SellerInterestClaimClosed', { seller: BUYER, grossOwed: '20', netOwed: '19', asset: USDC, paid: '19', credited: '19', fullyPaid: true }, { tx: '0x' + '80'.repeat(32), block: 130 });
    const open = buildStatement(input(LENDER, [recorded, ...repay, later])).rows.find((r) => r.kind === 'Interest received')!;
    expect([open.amount, open.markCodes.includes('seller-share-open')]).toEqual(['100', true]);
  });

  it('gives a close after an interest-paying settlement to that settlement only, never to an earlier hand-over', () => {
    const tx = {
      events: [
        { name: 'FallbackCustodyMoved', args: {} },
        { name: 'LoanInterestPaid', args: { gross: '100' } },
        { name: 'LoanSettlementBreakdown', args: { interest: '100', lateFee: '0' } },
        { name: 'LoanRepaid', args: {} },
        { name: 'SellerInterestClaimClosed', args: {} },
      ],
    };
    expect(sellerPaymentsOf({ ...tx, self: 2 })).toEqual([4]);
    expect(sellerPaymentsOf({ ...tx, self: 0 })).toEqual([]);
  });
});

describe('statement rows: review round 29 (#4106)', () => {
  const LIQ = '0x' + 'c6'.repeat(20);
  const tx = '0x' + '81'.repeat(32);
  const outflow = (delivered: string) =>
    // The vault move to the liquidation buyer: filed under no loan, `ref` names it.
    ev('VaultOutflow', { owner: BORROWER, vault: '0x' + '99'.repeat(20), asset: WETH, tokenId: '0', amount: '100', delivered, to: LIQ, class_: 9, reason: 0, ref: '1' }, { tx, loanId: null });
  const liquidation = () =>
    ev('LiquidationDiscounted', { liquidator: LIQ, recipient: LIQ, tier: 1, discountBps: 500, totalDebt: '900', collateralSeized: '100', borrowerSurplus: '0' }, { tx });
  const received = (events: StatementEvent[]) =>
    buildStatement(input(LIQ, events)).rows.find((r) => r.rule === 'LiquidationDiscounted.collateralSeized' && r.direction === 'in')!;

  it('states what reached a discounted liquidation’s recipient, and the shortfall, apart from what the borrower handed over', () => {
    const out = outflow('90');
    const liq = liquidation();
    const row = received([out, liq]);
    expect(row.amount).toBe('90');
    expect(row.note).toContain('The vault sent 100; 90 arrived');
    // The borrower's debit stays what left their vault.
    const handed = buildStatement(input(BORROWER, [out, liq])).rows.find((r) => r.kind === 'Collateral handed over')!;
    expect(handed.amount).toBe('100');
  });

  it('states a full delivery plainly, and no figure when the vault move is not indexed', () => {
    expect(received([outflow('100'), liquidation()])).toMatchObject({ amount: '100', note: null });
    const none = received([liquidation()]);
    expect(none.amount).toBeNull();
    expect(none.note).toContain('What arrived is not stated');
  });
});

describe('statement rows: review round 30 (#4106)', () => {
  it('states a fallback hand-over’s receipt as what reached the lender’s vault, after the parts sellers were paid', () => {
    const tx = '0x' + '82'.repeat(32);
    const events = [
      // The custody record moves first; the vault move then delivers 110 of the 120.
      ev('FallbackCustodyMoved', { asset: WETH, amount: '120', move: FALLBACK_MOVE.ToLender, counterparty: LENDER }, { tx }),
      custodyOut(WETH, '120', '110', { tx }),
      ev('SellerInterestClaimClosed', { seller: BUYER, grossOwed: '20', netOwed: '20', asset: WETH, paid: '20', credited: '20', fullyPaid: true }, { tx }),
    ];
    const row = buildStatement(input(LENDER, events)).rows.find((r) => r.kind === 'Collateral received instead')!;
    expect(row.amount).toBe('90');
    expect(row.note).toContain('The vault sent 120; 110 arrived');
    // The borrower's row stays what left the vault.
    expect(buildStatement(input(BORROWER, events)).rows.find((r) => r.kind === 'Collateral handed over')!.amount).toBe('120');
    // Without the vault move in the index, the receipt states no figure.
    const none = buildStatement(input(LENDER, [events[0]!, events[2]!])).rows.find((r) => r.kind === 'Collateral received instead')!;
    expect(none.amount).toBeNull();
  });

  it('pairs each of two equal hand-overs in one transaction with its own vault move', () => {
    const tx = '0x' + '83'.repeat(32);
    const events = [
      ev('FallbackCustodyMoved', { asset: WETH, amount: '50', move: FALLBACK_MOVE.ToLender, counterparty: LENDER }, { tx }),
      custodyOut(WETH, '50', '45', { tx }),
      ev('FallbackCustodyMoved', { asset: WETH, amount: '50', move: FALLBACK_MOVE.ToLender, counterparty: LENDER }, { tx }),
      custodyOut(WETH, '50', '50', { tx }),
    ];
    const rows = buildStatement(input(LENDER, events)).rows.filter((r) => r.kind === 'Collateral received instead');
    expect(rows.map((r) => r.amount)).toEqual(['45', '50']);
  });
});

describe('statement rows: review round 31 (#4106)', () => {
  it('finds a batched close’s settlement by its statement, across the status change a repayment states in between', () => {
    const tx = '0x' + '84'.repeat(32);
    const recorded = ev('SellerInterestClaimRecorded', { seller: BUYER, grossAdded: '20', grossOwed: '20', openClaims: '1' }, { block: 50 });
    const events = [
      recorded,
      ev('LoanInterestPaid', { asset: USDC, gross: '100' }, { tx, block: 120 }),
      ev('LoanSettlementBreakdown', { principal: '1000', interest: '100', lateFee: '0', treasuryShare: '5' }, { tx, block: 120 }),
      // RepayFacet terminalizes between the breakdown and LoanRepaid.
      ev('LoanStatusChanged', { from: 0, to: 1 }, { tx, block: 120 }),
      ev('LoanRepaid', { repayer: BORROWER, interestPaid: '100', lateFeePaid: '0' }, { tx, block: 120 }),
      ev('SellerInterestClaimClosed', { seller: BUYER, grossOwed: '20', netOwed: '19', asset: USDC, paid: '19', credited: '19', fullyPaid: true }, { tx, block: 120 }),
    ];
    const row = buildStatement(input(LENDER, events)).rows.find((r) => r.kind === 'Interest received')!;
    expect([row.amount, row.fee, row.markCodes.includes('seller-share-open')]).toEqual(['81', '5', false]);
  });

  it('gives a close to a terminal repayment of no interest, never to a partial repayment before it', () => {
    const tx = {
      events: [
        { name: 'LoanInterestPaid', args: { gross: '10' } },
        { name: 'PartialRepaid', args: {} },
        { name: 'LoanSettlementBreakdown', args: { interest: '0', lateFee: '0' } },
        { name: 'LoanStatusChanged', args: {} },
        { name: 'LoanRepaid', args: {} },
        { name: 'SellerInterestClaimClosed', args: {} },
      ],
    };
    // The partial repayment's own payment takes no part of the close.
    expect(sellerPaymentsOf({ ...tx, self: 0 })).toEqual([]);
    expect(sellerPaymentsOf({ ...tx, self: 1 })).toEqual([]);
    // The terminal repayment's own statement takes it.
    expect(sellerPaymentsOf({ ...tx, self: 2 })).toEqual([5]);
  });
});

describe('statement rows: round 32, a rental fee is placed with the loan record\'s borrower', () => {
  const rental = (over: Partial<LoanOpening> = {}) => new Map([[1, opening({ assetType: 1, ...over })]]);
  const OTHER = '0x' + 'a9'.repeat(20);
  const fee = () => ev('AutoDailyDeducted', { dayFeeDeducted: '7' }, { block: 200, at: T0 + 2 * DAY, tx: '0x' + '32'.repeat(32) });
  const feeRows = (wallet: string, events: StatementEvent[], over: Partial<StatementInput> = {}) =>
    buildStatement(input(wallet, events, { openings: rental(), ...over }), VPFI).rows.filter(
      (r) => r.rule === 'AutoDailyDeducted.dayFeeDeducted' && r.direction === 'out',
    );

  it('a borrower token transfer alone leaves the fee with the wallet whose vault paid', () => {
    // BUYER took the borrower token at block 150; the loan record still names BORROWER.
    const acqs = [...holders(), { loanId: 1, wallet: BUYER, role: 'borrower' as const, fromAt: T0 + DAY, block: 150, logIndex: 0 }];
    const e = [fee()];
    expect(feeRows(BORROWER, e, { acquisitions: acqs }).map((r) => r.amount)).toEqual(['7']);
    expect(feeRows(BORROWER, e, { acquisitions: acqs })[0]!.markCodes).toEqual([]);
    expect(feeRows(BUYER, e, { acquisitions: acqs })).toEqual([]);
  });

  it('an obligation handover and a borrower-side consolidation change the record borrower', () => {
    const handover = ev('LoanObligationTransferred', { originalBorrower: BORROWER, newBorrower: OTHER, shortfallPaid: '0' }, { block: 120, tx: '0x' + '33'.repeat(32) });
    expect(feeRows(OTHER, [handover, fee()]).length).toBe(1);
    expect(feeRows(BORROWER, [handover, fee()]).filter((r) => r.block === 200)).toEqual([]);
    const consolidated = ev('CollateralConsolidated', { isLenderSide: false, from: BORROWER, to: BUYER, asset: PREPAY, amount: '0' }, { block: 130, tx: '0x' + '34'.repeat(32) });
    expect(feeRows(BUYER, [consolidated, fee()]).length).toBe(1);
    expect(feeRows(BORROWER, [consolidated, fee()])).toEqual([]);
    // A lender-side consolidation leaves the borrower as it was.
    const lenderSide = ev('CollateralConsolidated', { isLenderSide: true, from: LENDER, to: BUYER, asset: USDC, amount: '0' }, { block: 131, tx: '0x' + '35'.repeat(32) });
    expect(feeRows(BORROWER, [lenderSide, fee()]).length).toBe(1);
  });

  it('a rental handover\'s rent is the exiting record borrower\'s, whoever held the token', () => {
    const acqs = [...holders(), { loanId: 1, wallet: BUYER, role: 'borrower' as const, fromAt: T0 + DAY, block: 150, logIndex: 0 }];
    const handover = ev('LoanObligationTransferred', { originalBorrower: BUYER, newBorrower: OTHER, shortfallPaid: '0' }, { block: 300, at: T0 + 3 * DAY, tx: '0x' + '36'.repeat(32) });
    const rent = (w: string) =>
      buildStatement(input(w, [handover], { openings: rental(), acquisitions: acqs }), VPFI).rows.filter((r) => r.rule === 'LoanObligationTransferred.rent');
    expect(rent(BORROWER).length).toBe(1);
    expect(rent(BUYER)).toEqual([]);
    expect(rent(OTHER)).toEqual([]);
  });

  it('with no opening borrower, the fee is placed with the token holder and marked as such', () => {
    const rows = feeRows(BORROWER, [fee()], { openings: rental({ borrower: null }) });
    expect(rows.length).toBe(1);
    expect(rows[0]!.markCodes).toContain('holder-derived');
  });
});

describe('statement rows: round 32, a seller claim\'s state is read once per loan', () => {
  it('twenty thousand receipts against one paid claim stay fast and stay correct', () => {
    const SELLER = '0x' + 'a7'.repeat(20);
    const events: StatementEvent[] = [
      ev('SellerInterestClaimRecorded', { seller: SELLER, grossAdded: '10', grossOwed: '10' }, { block: 50, tx: '0x' + '40'.repeat(32) }),
      ev('SellerInterestPaid', { seller: SELLER, gross: '10' }, { block: 51, tx: '0x' + '41'.repeat(32) }),
    ];
    for (let i = 0; i < 20_000; i++) {
      events.push(ev('LoanInterestPaid', { gross: '1', treasuryShare: '0' }, { block: 100 + i, tx: '0x' + i.toString(16).padStart(64, '0') }));
    }
    const started = Date.now();
    const st = buildStatement(input(LENDER, events), VPFI);
    expect(Date.now() - started).toBeLessThan(2000);
    const receipts = st.rows.filter((r) => r.rule === 'LoanInterestPaid.gross' && r.direction === 'in');
    expect(receipts.length).toBe(20_000);
    // The claim was paid in full before every receipt: none is marked open.
    expect(receipts.some((r) => r.markCodes.includes('seller-share-open'))).toBe(false);
  });
});

describe('statement rows: interest paid from a wallet names its payer', () => {
  const booked = (amount: string, tx: string) =>
    ev('InterestPaymentBooked', { source: 2, asset: USDC, gross: amount, recovered: amount, lenderPaid: amount, treasuryPaid: '0', settled: amount }, { tx });
  const fromWallet = (payer: string, amount: string, tx: string) =>
    ev('InterestPaidFromWallet', { payer, amount, owedBefore: amount, periodClosed: false }, { tx });
  const paid = (w: string, events: StatementEvent[]) =>
    buildStatement(input(w, events), VPFI).rows.filter((r) => r.rule === 'InterestPaymentBooked.recovered' && r.direction === 'out');

  it('the wallet that paid gets the row, not the borrower holder', () => {
    const tx = '0x' + '51'.repeat(32);
    const e = [booked('30', tx), fromWallet(BUYER, '30', tx)];
    expect(paid(BUYER, e).map((r) => [r.amount, r.markCodes])).toEqual([['30', []]]);
    expect(paid(BORROWER, e)).toEqual([]);
  });

  it('two payments in one transaction each take their own payer', () => {
    const tx = '0x' + '52'.repeat(32);
    const e = [booked('30', tx), fromWallet(BUYER, '30', tx), booked('40', tx), fromWallet(BORROWER, '40', tx)];
    expect(paid(BUYER, e).map((r) => r.amount)).toEqual(['30']);
    expect(paid(BORROWER, e).map((r) => r.amount)).toEqual(['40']);
  });

  it('a payment with no wallet named (a reserve, a forced sale) stays with the borrower holder', () => {
    const e = [booked('25', '0x' + '53'.repeat(32))];
    const rows = paid(BORROWER, e);
    expect(rows.map((r) => r.amount)).toEqual(['25']);
    expect(rows[0]!.markCodes).toContain('holder-derived');
  });
});

describe('statement rows: an offer’s set-aside amount follows its position token (wave 3)', () => {
  const CREATOR = LENDER;
  const offerMove = (over: Record<string, unknown> = {}, o: { tx?: string } = {}) =>
    ev('VaultOutflow', { owner: CREATOR, vault: '0x' + 'f1'.repeat(20), asset: USDC, tokenId: '0', amount: '700', delivered: '690', to: '0x' + 'f6'.repeat(20), class_: 20, reason: 0, ref: '5', ...over }, { loanId: null, ...o });
  const rowsOf = (wallet: string, events: StatementEvent[]) =>
    buildStatement(input(wallet, events)).rows.map((r) => [r.kind, r.direction, r.amount, r.asset]);

  it('states a return to another holder on both wallets, each with its own figure', () => {
    const events = [offerMove(), offerEscrowReturned(OFFER_HOLDER, {}, { loanId: null })];
    expect(rowsOf(CREATOR, events)).toEqual([['Offer’s set-aside amount sent to its token’s holder', 'out', '700', USDC]]);
    expect(rowsOf(OFFER_HOLDER, events)).toEqual([['Offer’s set-aside amount received as its token’s holder', 'in', '690', USDC]]);
    expect(rowsOf(BUYER, events)).toEqual([]);
  });

  it('states nothing for a return inside the creator’s own vault', () => {
    const same = [offerMove(), offerEscrowReturned(CREATOR, {}, { loanId: null })];
    expect(rowsOf(CREATOR, same)).toEqual([]);
    // A refinance request's amount is released in its own vault, never moved.
    const own = [offerMove({ class_: 19 }), offerEscrowReturned(OFFER_HOLDER, {}, { loanId: null })];
    expect(rowsOf(CREATOR, own)).toEqual([]);
    expect(rowsOf(OFFER_HOLDER, own)).toEqual([]);
  });

  it('states a held amount only when its holder collects it', () => {
    const held = ev('OfferRefundHeld', { offerId: '5', positionToken: '9', holder: OFFER_HOLDER, asset: USDC, tokenId: '0', amount: '700' }, { loanId: null });
    expect(rowsOf(OFFER_HOLDER, [held])).toEqual([]);
    expect(rowsOf(CREATOR, [held])).toEqual([]);
    const tx = '0x' + 'c'.repeat(64);
    const collect = [
      offerMove({ ref: '0' }, { tx }),
      ev('OfferRefundCollected', { positionToken: '9', holder: OFFER_HOLDER, asset: USDC, tokenId: '0', amount: '700' }, { tx, loanId: null }),
    ];
    expect(rowsOf(CREATOR, collect).map((r) => [r[1], r[2]])).toEqual([['out', '700']]);
    expect(rowsOf(OFFER_HOLDER, collect).map((r) => [r[1], r[2]])).toEqual([['in', '690']]);
  });

  it('pairs each move with its own event, never another refund’s', () => {
    const OTHER = '0x' + 'f7'.repeat(20);
    const events = [
      offerMove(),
      offerEscrowReturned(OFFER_HOLDER, {}, { loanId: null }),
      offerMove({ amount: '300', delivered: '300' }),
      offerEscrowReturned(OTHER, { amount: '300' }, { loanId: null }),
    ];
    expect(rowsOf(OFFER_HOLDER, events).map((r) => r[2])).toEqual(['690']);
    expect(rowsOf(OTHER, events).map((r) => r[2])).toEqual(['300']);
    expect(rowsOf(CREATOR, events).map((r) => r[2])).toEqual(['700', '300']);
    // A move whose event states another figure is not paired with it.
    const mismatch = [offerMove(), offerEscrowReturned(OFFER_HOLDER, { amount: '701' }, { loanId: null })];
    expect(rowsOf(CREATOR, mismatch)).toEqual([]);
    expect(rowsOf(OFFER_HOLDER, mismatch)).toEqual([]);
  });
});

describe('statement rows: repay by selling a vault token (#4210)', () => {
  const TOKEN = '0x' + 'c5'.repeat(20);
  const USDC = '0x' + 'c6'.repeat(20);
  const sale = ev('RepaidWithVaultAsset', {
    loanId: '1', holder: BORROWER, payAsset: TOKEN, sold: '9000', principalAsset: USDC, received: '1200',
    repaid: '1100', leftover: '100', full: true, routeUsed: '0', floor: '1150', floorSource: '1',
  });

  it('shows the token sold and what the sale brought, each against the other, for the holder only', () => {
    const rows = buildStatement(input(BORROWER, [sale])).rows;
    expect(rows.map((r) => [r.kind, r.direction, r.amount, r.asset])).toEqual([
      ['Vault token sold to repay', 'out', '9000', TOKEN],
      ['Sale proceeds for repayment', 'in', '1200', USDC],
    ]);
    expect(buildStatement(input(LENDER, [sale])).rows).toEqual([]);
  });
});

describe('statement rows: collateral swap (#4191)', () => {
  const NEW = '0x' + 'c4'.repeat(20);
  const swap = (block: number) =>
    ev(
      'CollateralSwapped',
      { actor: BORROWER, consentingLender: LENDER, vaultOwner: BORROWER, oldAsset: WETH, oldAmount: '5000', newAsset: NEW, newAmount: '4900', slot: '0', adapterUsed: '1' },
      { block },
    );

  it('shows the collateral sold and the new collateral bought, each against the other', () => {
    const rows = buildStatement(input(BORROWER, [swap(100)])).rows;
    expect(rows.map((r) => [r.kind, r.direction, r.amount, r.asset])).toEqual([
      ['Collateral sold for new collateral', 'out', '5000', WETH],
      ['New collateral bought', 'in', '4900', NEW],
    ]);
    expect(buildStatement(input(LENDER, [swap(100)])).rows).toEqual([]);
  });

  it('names the new asset on a later sale of the loan’s collateral, and the old one before the swap', () => {
    const sale = (block: number) => ev('SwapToRepayExecuted', { borrower: BORROWER, collateralIn: '3', principalOut: '1500' }, { block });
    const assetOf = (events: StatementEvent[]) =>
      buildStatement(input(BORROWER, events)).rows.find((r) => r.kind === 'Collateral sold')?.asset;
    expect(assetOf([swap(100), sale(101)])).toBe(NEW);
    expect(assetOf([sale(99), swap(100)])).toBe(WETH);
  });
});

describe('statement rows: basket swap-to-repay (#4537 C3b)', () => {
  const settled = (kind: number, tx: string) =>
    ev('BasketRepaySettled', { kind, proceeds: '1300', principalPaid: '1000', interestPaid: '100', lenderPaid: '1090', treasuryShare: '10', borrowerSurplus: '200', holder: BORROWER }, { tx });

  it('states the principal, the interest with its treasury share, and the extra held for the borrower', () => {
    const tx = '0x' + '5'.repeat(64);
    const lender = buildStatement(input(LENDER, [settled(4, tx)])).rows;
    expect(lender.map((r) => [r.rule, r.amount, r.direction])).toEqual([
      ['BasketRepaySettled.principalPaid', '1000', 'in'],
      ['BasketRepaySettled.interestPaid', '100', 'in'],
    ]);
    expect(lender.find((r) => r.rule === 'BasketRepaySettled.interestPaid')!.fee).toBe('10');
    const borrower = buildStatement(input(BORROWER, [settled(5, tx)])).rows;
    expect(borrower.map((r) => [r.rule, r.amount, r.direction])).toEqual([
      ['BasketRepaySettled.principalPaid', '1000', 'out'],
      ['BasketRepaySettled.interestPaid', '100', 'out'],
      ['BasketRepaySettled.borrowerSurplus', '200', 'in'],
    ]);
  });

  it('states the interest once when the same payment carries a LoanInterestPaid', () => {
    const tx = '0x' + '6'.repeat(64);
    const rows = buildStatement(input(LENDER, [ev('LoanInterestPaid', { asset: USDC, gross: '100' }, { tx }), settled(5, tx)])).rows;
    expect(rows.filter((r) => r.rule === 'LoanInterestPaid.gross')).toHaveLength(0);
    expect(rows.filter((r) => r.rule === 'BasketRepaySettled.interestPaid').map((r) => r.amount)).toEqual(['100']);
  });
});

describe('statement rows: basket sales (#4537 part E)', () => {
  it('states a part sale’s interest once, from the settlement, when LoanInterestPaid is in the same transaction', () => {
    const tx = '0x' + '4'.repeat(64);
    const interest = ev('LoanInterestPaid', { asset: USDC, gross: '45' }, { tx });
    const sale = ev('PartSaleSettled', { slice: '1', need: '300', proceeds: '260', principalRepaid: '200', interestPaid: '40', lateFee: '5', lenderPaid: '240', treasuryCut: '5', handlingFee: '4', keeperBonus: '6', keeper: BUYER }, { tx });
    const alone = buildStatement(input(LENDER, [sale])).rows.filter((r) => r.rule === 'PartSaleSettled.interestPaid');
    expect(alone.map((r) => [r.amount, r.fee, r.feeReason])).toEqual([['45', '5', null]]);
    const withPaid = buildStatement(input(LENDER, [interest, sale])).rows;
    expect(withPaid.filter((r) => r.kind === 'Interest received').map((r) => [r.rule, r.amount])).toEqual([['PartSaleSettled.interestPaid', '45']]);
  });

  it('states the debt a terminal basket sale settled as the lender’s receipt plus the treasury’s interest cut, and the lender’s receipt as the same figure with that cut as its fee', () => {
    const e = ev('BasketSaleSettled', { kind: 1, debt: '1100', need: '1100', proceeds: '1200', lenderPaid: '1080', handlingFee: '10', treasuryInterest: '20', keeperBonus: '5', borrowerExtra: '85', keeper: BUYER, holder: BORROWER, asset: USDC });
    const debt = buildStatement(input(BORROWER, [e])).rows.find((r) => r.rule === 'BasketSaleSettled.debtPaid')!;
    expect(debt.amount).toBe('1100');
    const got = buildStatement(input(LENDER, [e])).rows.find((r) => r.rule === 'BasketSaleSettled.lenderPaid')!;
    expect([got.amount, got.fee, got.feeReason]).toEqual(['1100', '20', null]);
  });

  it('states no fee, and no unstated one, where the treasury took no share of a basket sale', () => {
    const e = ev('BasketSaleSettled', { kind: 1, debt: '1100', need: '1100', proceeds: '900', lenderPaid: '885', handlingFee: '10', treasuryInterest: '0', keeperBonus: '5', borrowerExtra: '0', keeper: BUYER, holder: BORROWER, asset: USDC });
    const got = buildStatement(input(LENDER, [e])).rows.find((r) => r.rule === 'BasketSaleSettled.lenderPaid')!;
    expect([got.amount, got.fee, got.feeReason]).toEqual(['885', null, null]);
  });

  it('takes an earlier holder’s paid seller claim off a basket sale’s receipt and its fee', () => {
    const tx = '0x' + '6'.repeat(64);
    const paid = ev('SellerInterestPaid', { seller: BUYER, asset: USDC, gross: '30', net: '27', credited: '27' }, { tx });
    const e = ev('BasketSaleSettled', { kind: 1, debt: '1100', need: '1100', proceeds: '1200', lenderPaid: '1080', handlingFee: '10', treasuryInterest: '20', keeperBonus: '5', borrowerExtra: '85', keeper: BUYER, holder: BORROWER, asset: USDC }, { tx });
    const got = buildStatement(input(LENDER, [paid, e])).rows.find((r) => r.rule === 'BasketSaleSettled.lenderPaid')!;
    expect([got.amount, got.fee]).toEqual(['1070', '17']);
  });

  // #4537 C4 — a basket closed out in kind.
  it('states a lender slice’s hand-over as the borrower side’s out and the receiving holder’s in, with a short arrival said', () => {
    const e = ev('BasketSliceHandedOver', { asset: WETH, amount: '50', arrived: '48', to: LENDER });
    const out = buildStatement(input(BORROWER, [e])).rows.find((r) => r.rule === 'BasketSliceHandedOver.amount')!;
    expect(out.amount).toBe('50');
    const got = buildStatement(input(LENDER, [e])).rows.find((r) => r.rule === 'BasketSliceHandedOver.amount')!;
    expect(got.kind).toBe('Collateral received instead');
    expect(got.amount).toBe('48');
    expect(got.note).toContain('sent 50; 48 arrived');
  });

  it('totals and values a short hand-over at what arrived for the receiver and at what left for the sender', () => {
    const e = ev('BasketSliceHandedOver', { asset: WETH, amount: '50', arrived: '48', to: LENDER });
    const total = (wallet: string) => buildStatement(input(wallet, [e])).totals.filter((t) => t.asset === WETH).map((t) => [t.direction, t.amount]);
    expect(total(LENDER)).toEqual([['in', '48']]);
    expect(total(BORROWER)).toEqual([['out', '50']]);
  });


  it('charges a lender slice and a treasury share to the record borrower’s vault after the borrower token moved (Codex #4824 r6)', () => {
    // The borrower position changed hands before the close-out: the moves
    // still leave the loan record's borrower's vault, so the new holder has
    // no row and the record borrower keeps the out.
    const acq: Acquisition[] = [...holders(), { loanId: 1, wallet: BUYER, role: 'borrower', fromAt: T0 + 5 * DAY, block: 150, logIndex: 3 }];
    const slice = ev('BasketSliceHandedOver', { asset: WETH, amount: '50', arrived: '50', to: LENDER }, { block: 200, at: T0 + 9 * DAY });
    const share = ev('BasketTreasuryShareTaken', { asset: WETH, amount: '7', accrued: '7' }, { block: 200, at: T0 + 9 * DAY });
    const record = buildStatement(input(BORROWER, [share, slice], { acquisitions: acq })).rows;
    expect(record.map((r) => [r.rule, r.direction, r.amount]).sort()).toEqual([
      ['BasketSliceHandedOver.amount', 'out', '50'],
      ['BasketTreasuryShareTaken.amount', 'out', '7'],
    ]);
    expect(buildStatement(input(BUYER, [share, slice], { acquisitions: acq })).rows).toHaveLength(0);
  });

  // #4537 C4 round 2 — a borrower rest held for a flagged holder.
  it('states a held borrower rest released in the record borrower’s own vault as no row, and its hold as no row', () => {
    const held = ev('BasketRestHeld', { asset: WETH, amount: '30', holder: BORROWER });
    const released = ev('BasketRestReleased', { asset: WETH, amount: '30', arrived: '30', to: BORROWER }, { block: 20 });
    expect(buildStatement(input(BORROWER, [held, released])).rows).toHaveLength(0);
  });

  it('states a held borrower rest claimed by a new holder as the record borrower’s out and the holder’s in, with a short arrival said', () => {
    const e = ev('BasketRestReleased', { asset: WETH, amount: '30', arrived: '29', to: BUYER });
    const out = buildStatement(input(BORROWER, [e])).rows.find((r) => r.rule === 'BasketRestReleased.amount')!;
    expect(out.amount).toBe('30');
    expect(out.kind).toBe('Collateral moved to the position’s new holder');
    const got = buildStatement(input(BUYER, [e])).rows.find((r) => r.rule === 'BasketRestReleased.amount')!;
    expect(got.kind).toBe('Collateral released to the position’s holder');
    expect(got.amount).toBe('29');
    expect(got.note).toContain('sent 30; 29 arrived');
  });

  it('states a leg’s treasury share as handed over by the borrower side, and the split itself as no row', () => {
    const taken = ev('BasketTreasuryShareTaken', { asset: WETH, amount: '7', accrued: '7' });
    const split = ev('BasketInKindSplit', { failedAsset: WETH, lenderDue: '100', treasuryDue: '7', covered: true });
    const rows = buildStatement(input(BORROWER, [split, taken])).rows;
    expect(rows.map((r) => r.rule)).toEqual(['BasketTreasuryShareTaken.amount']);
    expect(rows[0]!.amount).toBe('7');
  });

  it('states a periodic basket sale’s lender receipt once, through the interest booking', () => {
    const e = ev('BasketSaleSettled', { kind: 0, debt: '100', need: '110', proceeds: '110', lenderPaid: '90', handlingFee: '2', treasuryInterest: '10', keeperBonus: '3', borrowerExtra: '5', keeper: BUYER, holder: BORROWER, asset: USDC });
    const rows = buildStatement(input(LENDER, [e])).rows;
    expect(rows.filter((r) => r.rule === 'BasketSaleSettled.lenderPaid')).toHaveLength(0);
    expect(buildStatement(input(BORROWER, [e])).rows.filter((r) => r.rule === 'BasketSaleSettled.debtPaid')).toHaveLength(0);
  });
});

describe('statement rows: a basket leg moved with the borrower position (#4537 part B)', () => {
  const NEW_HOLDER = '0x' + 'a3'.repeat(20);

  it('states the leg as the old holder’s out and the new holder’s in, with a short arrival said', () => {
    const e = ev('BasketLegMoved', { legIndex: 0, asset: WETH, from: BORROWER, to: NEW_HOLDER, asked: '50', arrived: '48', reason: 15 });
    const out = buildStatement(input(BORROWER, [e])).rows.find((r) => r.rule === 'BasketLegMoved.asked')!;
    expect(out.direction).toBe('out');
    expect(out.amount).toBe('50');
    const got = buildStatement(input(NEW_HOLDER, [e])).rows.find((r) => r.rule === 'BasketLegMoved.arrived')!;
    expect(got.kind).toBe('Collateral received with the position');
    // Codex #4837 r2 — the receipt is the measured arrival, not what was sent.
    expect(got.amount).toBe('48');
    expect(got.note).toContain('received 48 of the 50');
    expect(buildStatement(input(NEW_HOLDER, [e])).rows.filter((r) => r.rule === 'BasketLegMoved.asked')).toHaveLength(0);
  });

  it('states a release after the close the same way', () => {
    const e = ev('BasketLegMoved', { legIndex: 1, asset: WETH, from: BORROWER, to: NEW_HOLDER, asked: '9', arrived: '9', reason: 7 });
    const got = buildStatement(input(NEW_HOLDER, [e])).rows.find((r) => r.rule === 'BasketLegMoved.arrived')!;
    expect(got.direction).toBe('in');
    expect(got.amount).toBe('9');
  });
});

describe('statement rows: the receiver of a vault move', () => {
  const tx = '0x' + '91'.repeat(32);
  const events = () => [
    ev('FallbackCustodyMoved', { asset: WETH, amount: '120', move: FALLBACK_MOVE.ToLender, counterparty: LENDER }, { tx }),
    custodyOut(WETH, '120', '110', { tx }),
  ];
  const receipt = (over: Partial<StatementInput>) =>
    buildStatement(input(LENDER, events(), over)).rows.filter((r) => r.kind === 'Collateral received instead');

  it('reads the vault the move names back to its account', () => {
    expect(receipt({}).map((r) => r.amount)).toEqual(['110']);
  });

  it('says the receiver is not established when the vault has no known account', () => {
    const rows = receipt({ vaultAccounts: new Map() });
    expect(rows.map((r) => r.amount)).toEqual([null]);
    expect(rows[0]!.note).toContain('the receiver of the vault move is not established');
  });

  it('never takes a move into another account’s vault for this one', () => {
    const rows = receipt({ vaultAccounts: new Map([[LENDER_VAULT, BUYER]]) });
    expect(rows.map((r) => r.amount)).toEqual([null]);
    expect(rows[0]!.note).toContain('no vault move delivering it is in the index');
  });
});
