import { describe, expect, it } from 'vitest';
import { copySource } from '../content/copy';
import {
  KIND_KEYS,
  MARK_CODES,
  MARK_KEYS,
  REASON_KEYS,
  REFUSAL_KEYS,
  STATEMENT_REFUSALS,
  VALUE_REASONS,
  checkPeriod,
  joinPages,
  presetPeriod,
  readStatementPage,
  statementPath,
  type StatementPage,
} from './statement';

const ME = '0x' + 'A1'.repeat(20);
const USDC = '0x' + 'ee'.repeat(20);

const row = (over: Record<string, unknown> = {}) => ({
  at: 1_800_000_000,
  chainId: 84532,
  block: 10,
  logIndex: 0,
  txIndex: 2,
  txHash: '0x10',
  rule: 'LoanInitiated.principal',
  event: 'LoanInitiated',
  kind: 'Principal lent',
  direction: 'out',
  side: 'lender',
  loanId: 1,
  asset: USDC,
  amount: '1000000000',
  amountDecimal: '1000',
  assetDecimals: 6,
  counterAsset: null,
  counterAmount: null,
  fee: null,
  feeAsset: null,
  feeReason: null,
  value: '1000',
  unit: 'USD',
  valueReason: null,
  priceDetail: null,
  note: null,
  marks: [],
  markCodes: [],
  ...over,
});

const page = (over: Record<string, unknown> = {}) => ({
  address: ME.toLowerCase(),
  chainId: 84532,
  from: 0,
  to: 1,
  asset: null,
  loan: null,
  readThroughBlock: 100,
  rows: [row()],
  nextAfter: null,
  totals: [{ asset: USDC, direction: 'out', rows: 1, amount: '1000000000', incomplete: false, value: '1000', unit: 'USD', valueIncomplete: false }],
  marks: [],
  loanView: null,
  ...over,
});

describe('the statement period', () => {
  it('takes a calendar year, leap year included, and refuses a year and a day', () => {
    expect(checkPeriod({ from: '2026-01-01', to: '2026-12-31' })).toBeNull();
    expect(checkPeriod({ from: '2028-01-01', to: '2028-12-31' })).toBeNull();
    expect(checkPeriod({ from: '2026-01-01', to: '2027-01-02' })).toBe('period-over-one-year');
  });

  it('names an empty or missing period', () => {
    expect(checkPeriod({ from: '2026-03-02', to: '2026-03-01' })).toBe('period-empty');
    expect(checkPeriod({ from: '2026-03-01', to: '2026-03-01' })).toBeNull();
    expect(checkPeriod({ from: '', to: '2026-03-01' })).toBe('period-required');
    expect(checkPeriod({ from: '2026-02-31', to: '2026-03-01' })).toBe('period-required');
  });

  it('gives every preset a period the indexer accepts', () => {
    const today = new Date(Date.UTC(2026, 10, 30));
    expect(presetPeriod('last30', today)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(presetPeriod('thisYear', today)).toEqual({ from: '2026-01-01', to: '2026-11-30' });
    expect(presetPeriod('lastYear', today)).toEqual({ from: '2025-01-01', to: '2025-12-31' });
    expect(presetPeriod('lastQuarter', today)).toEqual({ from: '2026-07-01', to: '2026-09-30' });
    expect(presetPeriod('lastQuarter', new Date(Date.UTC(2026, 1, 3)))).toEqual({ from: '2025-10-01', to: '2025-12-31' });
    for (const p of ['last30', 'thisYear', 'lastYear', 'lastQuarter'] as const) expect(checkPeriod(presetPeriod(p, today))).toBeNull();
  });
});

describe('the statement request and answer', () => {
  it('builds the path with the filters, in lower case', () => {
    const q = { chainId: 84532, address: ME, period: { from: '2026-01-01', to: '2026-12-31' }, asset: USDC.toUpperCase().replace('0X', '0x'), loan: 7 };
    expect(statementPath(q, { format: 'csv' })).toBe(
      `/statements/${ME.toLowerCase()}?chainId=84532&from=2026-01-01&to=2026-12-31&asset=${USDC}&loan=7&format=csv`,
    );
    expect(statementPath({ ...q, asset: undefined, loan: undefined }, { after: '10:3' })).toBe(
      `/statements/${ME.toLowerCase()}?chainId=84532&from=2026-01-01&to=2026-12-31&after=10%3A3`,
    );
  });

  it('reads a well-formed page and keeps an empty amount empty', () => {
    const p = readStatementPage(page({ rows: [row({ amount: null, amountDecimal: null, value: null, valueReason: 'amount not stated', markCodes: ['holder-derived'] })] }));
    expect(p?.rows[0]?.amount).toBeNull();
    expect(p?.rows[0]?.valueReason).toBe('amount not stated');
  });

  it('reads a malformed body as unavailable, never as a shorter statement', () => {
    expect(readStatementPage(null)).toBeNull();
    expect(readStatementPage(page({ rows: [row({ direction: 'sideways' })] }))).toBeNull();
    expect(readStatementPage(page({ rows: [row({ valueReason: 'a guess' })] }))).toBeNull();
    // Every field the row view renders is checked: an object where text belongs is refused.
    for (const field of ['note', 'priceDetail', 'feeReason', 'counterAmount', 'counterAsset', 'feeAsset', 'side', 'event']) {
      expect(readStatementPage(page({ rows: [row({ [field]: { text: 'unexpected' } })] })), field).toBeNull();
    }
    expect(readStatementPage(page({ rows: [row({ assetDecimals: '6' })] }))).toBeNull();
    expect(readStatementPage(page({ totals: [{ asset: USDC }] }))).toBeNull();
    expect(readStatementPage(page({ marks: 'none' }))).toBeNull();
  });

  it('checks the per-loan view down to its nested fields', () => {
    const view = { loanId: 7, sides: ['lender'], closed: null, sellerClaim: null, terms: null };
    expect(readStatementPage(page({ loanView: view }))?.loanView).toEqual(view);
    const claimed = {
      ...view,
      sellerClaim: {
        grossOwed: '100',
        grossPaid: '20',
        paidAtClose: [{ asset: USDC, paid: '76', grossOwed: '80', netOwed: '76', fullyPaid: true }],
        open: false,
      },
    };
    expect(readStatementPage(page({ loanView: claimed }))?.loanView).toEqual(claimed);
    for (const bad of [
      { loanId: 7, sides: [] },
      { ...view, closed: { status: 'repaid', at: 1 } },
      { ...view, sellerClaim: { grossOwed: 1, grossPaid: '0', paidAtClose: [], open: true } },
      // A claim without its closes, or with a close missing a figure.
      { ...view, sellerClaim: { grossOwed: '1', grossPaid: '0', open: true } },
      { ...view, sellerClaim: { grossOwed: '1', grossPaid: '0', paidAtClose: [{ asset: USDC, paid: '1', grossOwed: '1', fullyPaid: true }], open: false } },
      { ...view, terms: { principalAsset: 5 } },
      { ...view, sides: [1] },
    ]) {
      expect(readStatementPage(page({ loanView: bad }))).toBeNull();
    }
  });

  it('joins pages: rows appended, the whole period’s totals and marks kept', () => {
    const a = readStatementPage(page({ nextAfter: '10:0' })) as StatementPage;
    const b = readStatementPage(page({ rows: [row({ block: 11 })], nextAfter: null })) as StatementPage;
    const j = joinPages([a, b])!;
    expect(j.rows.map((r) => r.block)).toEqual([10, 11]);
    expect(j.totals).toEqual(a.totals);
    expect(j.nextAfter).toBeNull();
  });
});

describe('the statement words', () => {
  const st = copySource.statement as unknown as Record<string, Record<string, unknown>>;
  it('has a translated label for every row kind it maps, and no unused label', () => {
    for (const key of Object.values(KIND_KEYS)) expect(st.kinds[key], key).toBeTruthy();
    expect(Object.keys(st.kinds).sort()).toEqual([...new Set(Object.values(KIND_KEYS))].sort());
  });

  it('words every reason, mark and refusal the indexer names', () => {
    for (const r of VALUE_REASONS) expect(st.reasons[REASON_KEYS[r]], r).toBeTruthy();
    for (const m of MARK_CODES) expect(st.marks[MARK_KEYS[m]], m).toBeTruthy();
    for (const r of STATEMENT_REFUSALS) expect(st.refusals[REFUSAL_KEYS[r]], r).toBeTruthy();
  });

  it('keeps the statement words neutral', () => {
    const text = JSON.stringify(copySource.statement).toLowerCase();
    for (const w of ['income', 'gain', 'loss', 'profit', 'tax', 'yield', 'apy', 'earning', 'safe', 'escrow', 'custody', 'pool', 'deposit', 'credit', 'score']) {
      expect(new RegExp(`\\b${w}`).test(text), w).toBe(false);
    }
  });
});
