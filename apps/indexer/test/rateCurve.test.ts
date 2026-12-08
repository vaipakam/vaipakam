import { describe, expect, it } from 'vitest';
import {
  CURVE_TERMS,
  OWN_LOANS_RULE,
  capWalletShares,
  largestWalletShares,
  curveTermFor,
  lookbackDays,
  ownLoansCurve,
  paidInterestOf,
  repaidAtOf,
  weightedQuantile,
  WITHHELD_REASONS,
  type CurveLoanRow,
  type PaidInterestEvent,
} from '../src/rateCurve';
import { daysToCompute, BACKFILL_DAYS_PER_RUN, ruleStatement } from '../src/rateCurveRoutes';
import {
  RATE_CURVE_RULE_LISTS,
  parseRateCurveAnswer,
  parseRateCurveHistoryAnswer,
  parseRateCurveRule,
} from '@vaipakam/lib/rateCurveAnswer';

const DAY = 86_400;
const NOW = 1_800_000_000;

const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;

let nextId = 1;
/** When each test loan was closed by repayment (its status edge to Repaid);
 *  absent = its history shows no such close. */
const REPAID = new Map<number, number>();
type LoanOver = Partial<CurveLoanRow> & { repaidAt?: number | null };
function loan(over: LoanOver = {}): CurveLoanRow {
  // The opening parties default to the lender and borrower given, so a row
  // reads as a loan nobody has sold or handed over (#3879).
  const lender = over.lender ?? addr(1);
  const borrower = over.borrower ?? addr(1001);
  const { repaidAt = NOW - 10 * DAY, ...rest } = over;
  const id = nextId++;
  if (repaidAt !== null) REPAID.set(id, repaidAt);
  return {
    loan_id: id,
    lender,
    borrower,
    init_lender: 'init_lender' in over ? (over.init_lender ?? null) : lender,
    init_borrower: 'init_borrower' in over ? (over.init_borrower ?? null) : borrower,
    start_at: NOW - 40 * DAY,
    init_rate_bps: 500,
    init_duration_days: 30,
    init_terms_unbacked: 0,
    init_rate_from_link: 0,
    ...rest,
  };
}

/** n repaid 30-day loans, each between its own lender and borrower. */
function market(n: number, rate: (i: number) => number, paid = 100n) {
  const rows: CurveLoanRow[] = [];
  const pay = new Map<number, bigint>();
  for (let i = 0; i < n; i++) {
    const r = loan({ lender: addr(10 + i), borrower: addr(500 + i), init_rate_bps: rate(i) });
    rows.push(r);
    pay.set(r.loan_id, paid);
  }
  return { rows, pay };
}

const point = (figs: ReturnType<typeof ownLoansCurve>, days: number) => figs.find((f) => f.days === days)!;

describe('rate curve: terms and look-backs', () => {
  it('groups loan durations into the five points by range', () => {
    expect(curveTermFor(1)).toBe(7);
    expect(curveTermFor(14)).toBe(7);
    expect(curveTermFor(15)).toBe(30);
    expect(curveTermFor(60)).toBe(30);
    expect(curveTermFor(61)).toBe(90);
    expect(curveTermFor(270)).toBe(180);
    expect(curveTermFor(271)).toBe(365);
    expect(curveTermFor(2000)).toBe(365);
    expect(curveTermFor(0)).toBeNull();
  });

  it('looks back the larger of 90 days and twice the term', () => {
    expect(CURVE_TERMS.map(lookbackDays)).toEqual([90, 90, 180, 360, 730]);
  });
});

describe('rate curve: which loans count', () => {
  it('shows a point with five distinct lenders and borrowers', () => {
    const { rows, pay } = market(5, (i) => 400 + i * 100);
    const f = point(ownLoansCurve(rows, pay, REPAID, NOW), 30);
    expect(f.state).toBe('shown');
    expect(f.loans).toBe(5);
    expect([f.p25Bps, f.medianBps, f.p75Bps]).toEqual([500, 600, 700]);
  });

  it('withholds below five lenders or five borrowers', () => {
    const { rows, pay } = market(5, () => 500);
    rows[4].init_lender = rows[3].init_lender; // four distinct lenders
    const f = point(ownLoansCurve(rows, pay, REPAID, NOW), 30);
    expect(f.state).toBe('withheld');
    expect(f.reason).toBe('not-enough-loans');
    expect(f.p25Bps).toBeNull();
    expect(OWN_LOANS_RULE.minLenders).toBe(5);
    expect(OWN_LOANS_RULE.minBorrowers).toBe(5);
  });

  it('leaves out open, defaulted, one-address, unconfirmed, rate-linked, link-unknown, too-young and unpaid loans', () => {
    const { rows, pay } = market(5, () => 500);
    const extra = [
      // Open, and defaulted or liquidated (later settled or not): no status
      // edge to Repaid in the history.
      loan({ repaidAt: null, init_rate_bps: 9_000 }),
      loan({ repaidAt: null, init_rate_bps: 9_000 }),
      loan({ lender: addr(77), borrower: addr(77), init_rate_bps: 9_000 }),
      loan({ init_terms_unbacked: 1, init_rate_bps: 9_000 }),
      loan({ init_rate_from_link: 1, init_rate_bps: 9_000 }),
      loan({ init_rate_from_link: null, init_rate_bps: 9_000 }),
      loan({ start_at: NOW - 2 * DAY, repaidAt: NOW - DAY, init_rate_bps: 9_000 }),
      loan({ init_rate_bps: 9_000 }), // repaid, but no interest recorded
    ];
    for (const e of extra.slice(0, 7)) pay.set(e.loan_id, 10_000n);
    const f = point(ownLoansCurve([...rows, ...extra], pay, REPAID, NOW), 30);
    expect(f.loans).toBe(5);
    expect(f.p75Bps).toBe(500);
  });

  describe('the counting rule for public figures (#3879)', () => {
    it('leaves out one-address and unknown-party loans and counts each on its own line', () => {
      const { rows, pay } = market(5, () => 500);
      const one = loan({ lender: addr(77), borrower: addr(77), init_rate_bps: 9_000 });
      const unknown = loan({ init_lender: null, init_rate_bps: 9_000 });
      // A one-address loan that fails another test is not in scope at all.
      const oneOpen = loan({ lender: addr(78), borrower: addr(78), repaidAt: null });
      for (const e of [one, unknown, oneOpen]) pay.set(e.loan_id, 10_000n);
      const f = point(ownLoansCurve([...rows, one, unknown, oneOpen], pay, REPAID, NOW), 30);
      expect(f.loans).toBe(5);
      expect(f.p75Bps).toBe(500);
      expect(f.oneAddress).toBe(1);
      expect(f.openingPartiesUnknown).toBe(1);
    });

    it('reads the opening parties, so a later sale or handover moves a loan neither in nor out', () => {
      const { rows, pay } = market(5, () => 500);
      // Loan 0 was later sold to its own borrower: the current holders are
      // one address, the opening parties two. It stays counted.
      rows[0].lender = rows[0].borrower;
      // A loan opened with one address on both sides and later sold to a
      // different lender stays out.
      const sold = loan({ lender: addr(90), borrower: addr(91), init_lender: addr(91), init_borrower: addr(91), init_rate_bps: 9_000 });
      pay.set(sold.loan_id, 10_000n);
      const f = point(ownLoansCurve([...rows, sold], pay, REPAID, NOW), 30);
      expect(f.loans).toBe(5);
      expect(f.state).toBe('shown');
      expect(f.oneAddress).toBe(1);
    });

    it('states the rule on every response', () => {
      const r = ruleStatement();
      expect(r.excludes).toEqual(expect.arrayContaining(['one-address-at-opening', 'opening-parties-unknown']));
      expect(r.excludes).not.toContain('self-trade-pairs');
      expect(r.oneAddressRule).toMatch(/cannot see two addresses that belong to one person/);
      expect(r.rates).toMatch(/per lending asset and term range/);
    });
  });

  it('counts a loan repaid AFTER the as-of time as not yet closed on that day', () => {
    const { rows, pay } = market(5, () => 500);
    const asOf = NOW - 20 * DAY; // before every repayment (NOW - 10d)
    expect(point(ownLoansCurve(rows, pay, REPAID, asOf), 30).loans).toBe(0);
  });

  it('respects each point\'s own look-back', () => {
    const { rows, pay } = market(5, () => 500);
    for (const r of rows) {
      r.start_at = NOW - 100 * DAY;
      REPAID.set(r.loan_id, NOW - 60 * DAY);
    }
    expect(point(ownLoansCurve(rows, pay, REPAID, NOW), 30).loans).toBe(0); // 90-day look-back
    for (const r of rows) r.init_duration_days = 100;
    expect(point(ownLoansCurve(rows, pay, REPAID, NOW), 90).loans).toBe(5); // 180-day look-back
  });

  it('withholds a point whose look-back reaches before a truncated scan', () => {
    const { rows, pay } = market(5, () => 500);
    const coveredFrom = NOW - 60 * DAY;
    const f = point(ownLoansCurve(rows, pay, REPAID, NOW, coveredFrom), 30);
    expect(f.state).toBe('withheld');
    expect(f.reason).toBe('history-incomplete');
  });
});

describe('rate curve: closed by repayment, from the lifecycle history', () => {
  const edge = (loan_id: number, from: number, to: number, block_at: number | null): PaidInterestEvent => ({
    loan_id,
    kind: 'LoanStatusChanged',
    args_json: JSON.stringify({ loanId: String(loan_id), from, to }),
    block_at,
  });

  it('dates the close by the edge to Repaid, and ignores the later edge to Settled', () => {
    const m = repaidAtOf([
      edge(1, 0, 1, 100),
      edge(1, 1, 3, 900), // both sides claimed later
      edge(2, 0, 2, 200), // defaulted
      edge(2, 2, 3, 300), // then settled
      edge(3, 0, 4, 50), // fallback pending
      edge(3, 4, 2, 60), // then defaulted
      edge(4, 0, 1, null), // block time unknown: dates nothing
    ]);
    expect(m.get(1)).toBe(100);
    expect(m.has(2)).toBe(false);
    expect(m.has(3)).toBe(false);
    expect(m.has(4)).toBe(false);
  });

  it('keeps a fully claimed repayment on the curve, and keeps a settled default off it', () => {
    const { rows, pay } = market(5, () => 500);
    // A default that later settled carries a large interest figure from its
    // settlement events, but no edge to Repaid.
    const settledDefault = loan({ repaidAt: null, init_rate_bps: 9_000 });
    pay.set(settledDefault.loan_id, 10_000n);
    const f = point(ownLoansCurve([...rows, settledDefault], pay, REPAID, NOW), 30);
    expect(f.state).toBe('shown');
    expect(f.loans).toBe(5);
    expect(f.p75Bps).toBe(500);
  });
});

describe('rate curve: weight is interest paid', () => {
  it('weighs by interest paid, so a large payer moves the median', () => {
    const { rows, pay } = market(6, (i) => 400 + i * 100);
    pay.set(rows[5].loan_id, 1_000n); // the 900 bps loan paid far more
    const f = point(ownLoansCurve(rows, pay, REPAID, NOW), 30);
    expect(f.medianBps).toBeGreaterThan(600);
  });

  it('sums the two payment events and ignores others and later ones', () => {
    const ev = (loan_id: number, kind: string, args: object, block_at: number): PaidInterestEvent => ({
      loan_id,
      kind,
      args_json: JSON.stringify(args),
      block_at,
    });
    const events = [
      ev(1, 'LoanSettlementBreakdown', { interest: '70' }, 100),
      ev(1, 'InterestPaymentBooked', { settled: '30' }, 50),
      ev(1, 'PeriodicInterestSettled', { paidByBorrower: '30' }, 50),
      ev(2, 'LoanSettlementBreakdown', { interest: '5' }, 500),
      ev(3, 'toString', { interest: '9' }, 10),
    ];
    const m = paidInterestOf(events, 200);
    expect(m.get(1)).toBe(100n);
    expect(m.has(2)).toBe(false);
    expect(m.has(3)).toBe(false);
  });
});

describe('rate curve: wallet cap and quantiles', () => {
  it('withholds a point whose overlapping lender and borrower concentration cannot meet the caps (Codex #4096 r2)', () => {
    // Eight equal loans: L0 lends to B1-B4, and L1-L4 lend to B0. Five
    // distinct wallets on each side, yet L0 carries half the lender weight
    // and B0 half the borrower weight, on disjoint loans: no weights put
    // both under 20%, since the two shares would have to sum to 100%.
    const rows: CurveLoanRow[] = [];
    const pay = new Map<number, bigint>();
    for (let i = 1; i <= 4; i++) {
      rows.push(loan({ lender: addr(10), borrower: addr(500 + i) }));
      rows.push(loan({ lender: addr(10 + i), borrower: addr(500) }));
    }
    for (const r of rows) pay.set(r.loan_id, 100n);
    const f = point(ownLoansCurve(rows, pay, REPAID, NOW), 30);
    expect([f.lenders, f.borrowers]).toEqual([5, 5]);
    expect(f.state).toBe('withheld');
    expect(f.reason).toBe('wallet-cap-not-met');
    expect([f.p25Bps, f.medianBps, f.p75Bps]).toEqual([null, null, null]);
  });

  it('reports each side\'s largest share against the final total', () => {
    const items = [
      ...[1, 2, 3, 4].map((i) => ({ weight: 1, lender: 'L0', borrower: `B${i}`, rate: 1 })),
      ...[1, 2, 3, 4].map((i) => ({ weight: 1, lender: `L${i}`, borrower: 'B0', rate: 1 })),
    ];
    const out = capWalletShares(items, 2_000);
    const share = largestWalletShares(out);
    expect(share.lender + share.borrower).toBeGreaterThan(0.99);
    expect(Math.max(share.lender, share.borrower)).toBeGreaterThan(0.2);
  });

  it('caps one wallet at 20% of the weight on each side', () => {
    const items = [
      { weight: 100, lender: 'a', borrower: 'x1', rate: 1 },
      ...[2, 3, 4, 5, 6].map((i) => ({ weight: 1, lender: `l${i}`, borrower: `x${i}`, rate: i })),
    ];
    const out = capWalletShares(items, 2_000);
    const total = out.reduce((s, i) => s + i.weight, 0);
    const a = out.filter((i) => i.lender === 'a').reduce((s, i) => s + i.weight, 0);
    expect(a / total).toBeLessThanOrEqual(0.2 + 1e-6);
  });

  it('returns an observed rate, never an average', () => {
    expect(weightedQuantile([{ rate: 100, weight: 1 }, { rate: 300, weight: 1 }], 0.5)).toBe(100);
    expect(weightedQuantile([], 0.5)).toBeNull();
  });
});

describe('rate curve: the pass and the stated rule', () => {
  it('computes today, yesterday and a bounded backfill of missing days', () => {
    const today = Math.floor(NOW / DAY);
    const days = daysToCompute(NOW, new Set([today - 2, today - 4]));
    expect(days[0]).toEqual({ day: today, asOf: NOW });
    expect(days[1]).toEqual({ day: today - 1, asOf: today * DAY - 1 });
    expect(days.length).toBe(2 + BACKFILL_DAYS_PER_RUN);
    expect(days.map((d) => d.day)).not.toContain(today - 2);
  });

  it('states every setting and each point\'s range and look-back', () => {
    const r = ruleStatement();
    expect(r.provisional).toBe(true);
    expect(r.weight).toBe('interest-paid');
    expect(r.points.map((p) => p.lookbackDays)).toEqual([90, 90, 180, 360, 730]);
    expect(r.points[4].termRange).toEqual([271, null]);
    expect(r.withheldReasons).toEqual(['not-enough-loans', 'history-incomplete', 'wallet-cap-not-met']);
  });

  it('states a rule the shared reader parses, list by list and setting by setting', () => {
    // The index's REAL rule through the reader every app uses: a list the
    // reader does not know, or a renamed one, fails here before it ships.
    const raw = ruleStatement();
    const rule = parseRateCurveRule(JSON.parse(JSON.stringify(raw)));
    expect(rule.interestNotYetCounted).toEqual(raw.interestNotYetCounted);
    expect(rule.withheldReasons).toEqual([...WITHHELD_REASONS]);
    expect(rule.excludes).toEqual(raw.excludes);
    expect(rule.points).toEqual(raw.points);
    // Every key of the statement is either a named list or a setting.
    const named = new Set<string>(['provisional', ...RATE_CURVE_RULE_LISTS]);
    expect(rule.settings.map((x) => x.key)).toEqual(Object.keys(raw).filter((k) => !named.has(k)));
  });
});

// ─── Against the REAL migrated schema ──────────────────────────────────
// The pass's three reads and its one json_each upsert, and both public
// reads, executed on every migration in order (the sqlSchemaGuard floor
// counts the pass's dynamic `kind IN (…)` read as executed here).

import { readFileSync, readdirSync } from 'node:fs';
import { createSqliteD1 } from './helpers/sqliteD1';
import {
  handleRateCurve,
  handleRateCurveHistory,
  refreshRateCurveForChain,
} from '../src/rateCurveRoutes';
import type { Env } from '../src/env';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const migrations = () =>
  readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const BASE = 84532;
const USDC = '0x00000000000000000000000000000000000000c1';
const OPEN = { limit: async () => ({ success: true }) };

describe('rate curve against the migrated schema', () => {
  function seeded(now: number) {
    const h = createSqliteD1(migrations());
    // Six two-party loans, then one opened with one address on both sides
    // (id 7, rate 9000) that the counting rule leaves out (#3879).
    for (let i = 0; i < 7; i++) {
      const id = i + 1;
      const [lender, borrower] = i < 6 ? [addr(10 + i), addr(500 + i)] : [addr(77), addr(77)];
      h.db
        .prepare(
          `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower, principal,
             collateral_amount, lending_asset, collateral_asset, duration_days, start_block, start_at,
             terminal_at, updated_at, init_rate_bps, init_duration_days, init_terms_unbacked,
             init_principal, init_principal_unbacked, init_lender, init_borrower)
           VALUES (?, ?, ?, 'settled', ?, ?, '1000', '2000', ?, ?, 30, 1, ?, ?, ?, ?, 30, 0, '1000', 0, ?, ?)`,
        )
        .run(
          BASE, id, id, lender, borrower, USDC, addr(99), now - 40 * DAY, now - 10 * DAY, now,
          i < 6 ? 400 + i * 100 : 9_000, lender, borrower,
        );
      // The opening event: no rate link (loan_id NULL on these rows, 0058).
      h.db
        .prepare(
          `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, loan_id, actor, args_json, block_at)
           VALUES (?, ?, 9, ?, 'LoanInitiatedDetails', NULL, NULL, ?, ?)`,
        )
        .run(BASE, id, `0x${id}`, JSON.stringify({ loanId: String(id), details: { interestRateBps: '500', rateFromLink: false } }), now - 40 * DAY);
      h.db
        .prepare(
          `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, loan_id, actor, args_json, block_at)
           VALUES (?, ?, 0, ?, 'LoanSettlementBreakdown', ?, NULL, ?, ?)`,
        )
        .run(BASE, id, `0x${id}`, id, JSON.stringify({ loanId: String(id), interest: '50' }), now - 10 * DAY);
      // The lifecycle history: repaid at the settlement, then both sides
      // claimed, so the row reads `settled` (#4096 r1: such a loan dropped
      // off the curve while the pass read the row's status).
      for (const [li, to, at] of [[1, 1, now - 10 * DAY], [2, 3, now - 2 * DAY]] as const) {
        h.db
          .prepare(
            `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, loan_id, actor, args_json, block_at)
             VALUES (?, ?, ?, ?, 'LoanStatusChanged', ?, NULL, ?, ?)`,
          )
          .run(BASE, id, li, `0x${id}`, id, JSON.stringify({ loanId: String(id), from: to === 1 ? 0 : 1, to }), at);
      }
    }
    return h;
  }

  it('leaves out a repaid loan whose opening event says a rate link set its rate (#4096 r7)', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded(now);
    // Two more two-party repaid loans at 9000 bps: one rate-linked, one whose
    // opening event is not held. Counted, either would move the 75th.
    for (const [id, details] of [[8, { rateFromLink: true }], [9, null]] as const) {
      h.db
        .prepare(
          `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower, principal,
             collateral_amount, lending_asset, collateral_asset, duration_days, start_block, start_at,
             terminal_at, updated_at, init_rate_bps, init_duration_days, init_terms_unbacked,
             init_principal, init_principal_unbacked, init_lender, init_borrower)
           VALUES (?, ?, ?, 'settled', ?, ?, '1000', '2000', ?, ?, 30, 1, ?, ?, ?, 9000, 30, 0, '1000', 0, ?, ?)`,
        )
        .run(BASE, id, id, addr(30 + id), addr(600 + id), USDC, addr(99), now - 40 * DAY, now - 10 * DAY, now, addr(30 + id), addr(600 + id));
      if (details) {
        h.db
          .prepare(
            `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, loan_id, actor, args_json, block_at)
             VALUES (?, ?, 9, ?, 'LoanInitiatedDetails', NULL, NULL, ?, ?)`,
          )
          .run(BASE, id, `0x${id}`, JSON.stringify({ loanId: String(id), details }), now - 40 * DAY);
      }
      for (const [li, kind, args] of [
        [0, 'LoanSettlementBreakdown', { loanId: String(id), interest: '5000' }],
        [1, 'LoanStatusChanged', { loanId: String(id), from: 0, to: 1 }],
      ] as const) {
        h.db
          .prepare(
            `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, loan_id, actor, args_json, block_at)
             VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
          )
          .run(BASE, id, li, `0x${id}`, kind, id, JSON.stringify(args), now - 10 * DAY);
      }
    }
    await refreshRateCurveForChain(h.d1 as D1Database, BASE, now);
    const env = { DB: h.d1, RATE_CURVE_RATELIMIT: OPEN, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
    const res = await handleRateCurve(new Request(`https://x/rates/curve?chainId=${BASE}&asset=${USDC}`), env);
    const body = (await res.json()) as any;
    expect(body.ownLoans.terms.find((t: any) => t.days === 30)).toMatchObject({ state: 'shown', loans: 6, p75Bps: 800 });
    expect(body.ownLoans.rule.excludes).toEqual(expect.arrayContaining(['linked-rate-loans', 'opening-event-not-held']));
  });

  it('writes the daily rows and serves both halves labelled apart', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded(now);
    const r = await refreshRateCurveForChain(h.d1 as D1Database, BASE, now);
    expect(r.rows).toBe(r.days * 5);

    const env = { DB: h.d1, RATE_CURVE_RATELIMIT: OPEN, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
    const res = await handleRateCurve(new Request(`https://x/rates/curve?chainId=${BASE}&asset=${USDC}`), env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.computed).toBe(true);
    expect(body.reference.source).toBe('outside-rate-reference');
    // No reading was taken in this test, and the rows say so.
    expect(body.reference.terms.every((t: any) => t.state === 'not-recorded' && t.valueBps === null)).toBe(true);
    expect(body.ownLoans.source).toBe('platform-repaid-loans');
    const p30 = body.ownLoans.terms.find((t: any) => t.days === 30);
    expect(p30).toMatchObject({
      state: 'shown',
      loans: 6,
      lenders: 6,
      borrowers: 6,
      p25Bps: 500,
      medianBps: 600,
      leftOut: { oneAddress: 1, openingPartiesUnknown: 0 },
    });
    expect(body.ownLoans.rule.excludes).toContain('one-address-at-opening');
    expect(body.ownLoans.terms.find((t: any) => t.days === 7).state).toBe('withheld');

    const hist = await handleRateCurveHistory(
      new Request(`https://x/rates/curve/history?chainId=${BASE}&asset=${USDC}&days=30&range=30d`),
      env,
    );
    const hb = (await hist.json()) as any;
    expect(hb.rows.length).toBe(r.days);
    expect(hb.rows.at(-1).ownLoans.medianBps).toBe(600);

    // Both real responses through the shared reader every app parses with.
    const parsed = parseRateCurveAnswer(body, { chainId: BASE, asset: USDC });
    expect(parsed.ownLoans.terms.find((t) => t.days === 30)).toMatchObject({ state: 'shown', medianBps: 600 });
    expect(parsed.ownLoans.terms.find((t) => t.days === 7)?.reason).toBeTruthy();
    const ph = parseRateCurveHistoryAnswer(hb, { chainId: BASE, asset: USDC, days: 30 });
    expect(ph.rows.length).toBe(r.days);
    expect(ph.rows[0].day).toBeGreaterThan(ph.rows.at(-1)!.day);
  });

  it('serves a never-computed asset in the shared shape, with nothing counted', async () => {
    const h = seeded(Math.floor(Date.now() / 1000));
    const env = { DB: h.d1, RATE_CURVE_RATELIMIT: OPEN, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
    const other = '0x' + 'ab'.repeat(20);
    const res = await handleRateCurve(new Request(`https://x/rates/curve?chainId=${BASE}&asset=${other}`), env);
    const parsed = parseRateCurveAnswer(await res.json(), { chainId: BASE, asset: other });
    expect(parsed.computed).toBe(false);
    expect(parsed.ownLoans.terms.every((t) => t.state === 'not-computed' && t.leftOut === null)).toBe(true);
  });

  it('refuses a bad asset, a bad term and a spent budget', async () => {
    const h = seeded(Math.floor(Date.now() / 1000));
    const env = { DB: h.d1, RATE_CURVE_RATELIMIT: OPEN, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
    expect((await handleRateCurve(new Request('https://x/rates/curve?asset=nope'), env)).status).toBe(400);
    expect(
      (await handleRateCurveHistory(new Request(`https://x/rates/curve/history?asset=${USDC}&days=31`), env)).status,
    ).toBe(400);
    const spent = { ...env, RATE_CURVE_RATELIMIT: { limit: async () => ({ success: false }) } } as unknown as Env;
    expect((await handleRateCurve(new Request(`https://x/rates/curve?asset=${USDC}`), spent)).status).toBe(429);
    const missing = { ...env, RATE_CURVE_RATELIMIT: undefined } as unknown as Env;
    expect((await handleRateCurve(new Request(`https://x/rates/curve?asset=${USDC}`), missing)).status).toBe(503);
  });
});
