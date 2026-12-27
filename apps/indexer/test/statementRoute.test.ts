/**
 * #4103 — `GET /statements/{address}` against the REAL migrated schema on
 * SQLite: the wallet's rows found through both legs (events that name it,
 * events of loans it held), stored prices, the unread-event mark, the CSV and
 * JSON agreeing, the filters, the paging and the refusals by name.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from './helpers/sqliteD1';
import { CURSOR_KIND } from '../src/chainIndexer';
import type { Env } from '../src/env';
import { CSV_COLUMNS, csvCell } from '../src/statement/csv';
import { handleStatement, parseBound, parseParams } from '../src/statement/route';

/** An open caller budget (#4157); the refusal cases replace it. */
const OPEN = { limit: async () => ({ success: true }) };

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const CHAIN = 84532;
const ME = '0x' + 'a1'.repeat(20);
const BORROWER = '0x' + 'a2'.repeat(20);
const USDC = '0x' + 'ee'.repeat(20);
const WETH = '0x' + 'dd'.repeat(20);
const T0 = Date.parse('2026-03-01T00:00:00Z') / 1000;
const DAY = 86_400;

type Row = Record<string, unknown>;

function setup() {
  const h = createSqliteD1(MIGRATIONS);
  const insert = (table: string, row: Row) => {
    const cols = Object.keys(row);
    h.db
      .prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
      .run(...(Object.values(row) as (string | number | null)[]));
  };
  let log = 0;
  const event = (o: {
    block: number;
    at: number;
    tx: string;
    kind: string;
    loanId: number | null;
    args: Row;
    wallets?: string[];
    undecodedBeside?: boolean;
  }) => {
    const logIndex = log++;
    insert('activity_events', {
      chain_id: CHAIN,
      block_number: o.block,
      log_index: logIndex,
      tx_hash: o.tx,
      kind: o.kind,
      loan_id: o.loanId,
      args_json: JSON.stringify(o.args),
      block_at: o.at,
    });
    insert('chain_event_log', {
      chain_id: CHAIN,
      block_number: o.block,
      log_index: logIndex,
      tx_index: 2,
      tx_hash: o.tx,
      address: '0x' + '01'.repeat(20),
      event_name: o.kind,
      args_json: JSON.stringify(o.args),
      block_at: o.at,
    });
    if (o.undecodedBeside) {
      insert('chain_event_log', {
        chain_id: CHAIN,
        block_number: o.block,
        log_index: log++,
        tx_index: 2,
        tx_hash: o.tx,
        address: '0x' + '01'.repeat(20),
        event_name: null,
        raw_json: '{}',
        block_at: o.at,
      });
    }
    for (const w of o.wallets ?? []) insert('activity_participants', { chain_id: CHAIN, block_number: o.block, log_index: logIndex, wallet: w });
  };
  insert('indexer_cursor', { chain_id: CHAIN, kind: CURSOR_KIND, last_block: 10_000, updated_at: T0 + 400 * DAY });
  insert('activity_participants_state', { chain_id: CHAIN, through_block: 10_000, through_log: 0, done: 1 });
  // The newest block the index recorded, well after every period below.
  insert('chain_event_log', {
    chain_id: CHAIN, block_number: 9_999, log_index: 0, tx_index: 0, tx_hash: '0xff', address: '0x' + '01'.repeat(20),
    event_name: 'Other', block_at: T0 + 399 * DAY,
  });

  // Loan 1: ME lends USDC to BORROWER; opened in block 10, repaid in block 200.
  insert('loan_participants', { chain_id: CHAIN, loan_id: 1, wallet: ME, role: 'lender', from_at: T0, last_event_block: 10, last_event_log_index: 0 });
  insert('loan_participants', { chain_id: CHAIN, loan_id: 1, wallet: BORROWER, role: 'borrower', from_at: T0, last_event_block: 10, last_event_log_index: 0 });
  event({ block: 10, at: T0, tx: '0x10', kind: 'LoanInitiated', loanId: 1, args: { loanId: '1', offerId: '1', lender: ME, borrower: BORROWER, principal: '1000000000', collateralAmount: '1' }, wallets: [ME, BORROWER] });
  event({
    block: 10, at: T0, tx: '0x10', kind: 'LoanInitiatedDetails', loanId: null,
    args: { loanId: '1', lender: ME, borrower: BORROWER, details: { principalAsset: USDC, collateralAsset: WETH, prepayAsset: '0x' + '0'.repeat(40), collateralAmount: '1', collateralAssetType: 0, assetType: 0, interestRateBps: 800, durationDays: 30, dueTimestamp: T0 + 30 * DAY } },
  });
  event({ block: 200, at: T0 + 30 * DAY, tx: '0x20', kind: 'LoanSettlementBreakdown', loanId: 1, args: { loanId: '1', principal: '1000000000', interest: '6575342', lateFee: '0', treasuryShare: '131506' }, undecodedBeside: true });
  // A reward that names ME and no loan.
  event({ block: 300, at: T0 + 40 * DAY, tx: '0x30', kind: 'InteractionRewardsClaimed', loanId: null, args: { user: ME, amount: '5000000000000000000' }, wallets: [ME] });
  // Prices: block 10 priced, block 200 refused.
  insert('statement_prices', { chain_id: CHAIN, block_number: 10, asset: USDC, status: 'priced', price: '100000000', price_decimals: 8, asset_decimals: 6, unit: 'USD', block_at: T0 });
  insert('statement_prices', { chain_id: CHAIN, block_number: 200, asset: USDC, status: 'refused', reason: 'StalePriceData', asset_decimals: 6, unit: 'USD', block_at: T0 + 30 * DAY });
  const env = { DB: h.d1, STATEMENT_RATELIMIT: OPEN, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
  return { env, event, insert, db: h.db };
}

const get = (env: Env, qs: string, addr = ME) => handleStatement(new Request(`https://x/statements/${addr}?${qs}`), env, addr);

describe('GET /statements/{address}', () => {
  it('lists the wallet’s rows from both legs, with values and reasons', async () => {
    const { env } = setup();
    const res = await get(env, `chainId=${CHAIN}&from=2026-03-01&to=2026-12-31`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { rows: Row[]; totals: Row[]; marks: Array<{ code: string; text: string }> };
    expect(body.rows.map((r) => [r.kind, r.direction, r.amount, r.value, r.valueReason, r.txIndex])).toEqual([
      ['Principal lent', 'out', '1000000000', '1000', null, 2],
      ['Principal returned', 'in', '1000000000', null, 'price not trusted at that block', 2],
      ['Interest received', 'in', '6575342', null, 'price not trusted at that block', 2],
      ['Reward received', 'in', '5000000000000000000', null, 'not recorded', 2],
    ]);
    // The repayment's transaction holds an unread event.
    expect((body.rows[1] as { markCodes: string[] }).markCodes).toEqual(['holder-derived', 'unread-event']);
    expect(body.marks.map((m) => m.code)).toEqual(['holder-derived', 'unread-event']);
  });

  it('marks every total, and the seller claim’s sums, when the period was not read in full', async () => {
    const gaps: Array<[string, string, ((h: ReturnType<typeof setup>) => void)?]> = [
      ['participants-incomplete', 'from=2026-03-01&to=2026-03-01', (h) => h.db.exec('UPDATE activity_participants_state SET done = 0')],
      ['index-reach', 'from=2026-03-01&to=2026-03-01', (h) => h.db.exec('DELETE FROM chain_event_log WHERE block_number > 10')],
      ['unread-coverage', 'from=2026-02-28&to=2026-03-01'],
    ];
    type Body = { totals: Row[]; marks: Array<{ code: string }>; loanView: { sellerClaim: Row } | null };
    const read = async (period: string, open?: (h: ReturnType<typeof setup>) => void) => {
      const h = setup();
      h.event({ block: 10, at: T0, tx: '0x11', kind: 'SellerInterestClaimRecorded', loanId: 1, args: { loanId: '1', seller: ME, grossAdded: '7' } });
      open?.(h);
      return (await (await get(h.env, `chainId=${CHAIN}&${period}&loan=1`)).json()) as Body;
    };
    const whole = await read('from=2026-03-01&to=2026-03-01');
    expect(whole.totals).toMatchObject([{ amount: '1000000000', value: '1000', incomplete: false, valueIncomplete: false }]);
    expect(whole.loanView!.sellerClaim).toMatchObject({ grossOwed: '7', incomplete: false });
    for (const [code, period, open] of gaps) {
      const body = await read(period, open);
      expect(body.marks.map((m) => m.code)).toContain(code);
      expect(body.totals).toMatchObject([{ amount: '1000000000', value: '1000', incomplete: true, valueIncomplete: true }]);
      expect(body.loanView!.sellerClaim).toMatchObject({ grossOwed: '7', incomplete: true });
    }
  });

  it('gives the same figures in the CSV as in the JSON', async () => {
    const { env } = setup();
    const qs = `chainId=${CHAIN}&from=2026-03-01&to=2026-12-31`;
    const j = (await (await get(env, qs)).json()) as { rows: Array<Record<string, string | null>> };
    const res = await get(env, `${qs}&format=csv`);
    expect(res.headers.get('Content-Type')).toContain('text/csv');
    const lines = (await res.text()).trim().split('\r\n');
    expect(lines[0]).toBe(CSV_COLUMNS.join(','));
    // The rows, then one line per statement mark, so the CSV alone says what it lacks.
    const jm = (await (await get(env, qs)).json()) as { marks: Array<{ code: string; text: string }> };
    expect(lines.length).toBe(j.rows.length + 1 + jm.marks.length);
    lines.slice(1 + j.rows.length).forEach((line, i) => {
      expect(line).toContain(csvCell('Statement mark'));
      expect(line).toContain(csvCell(jm.marks[i]!.text));
      expect(line).toContain(csvCell(jm.marks[i]!.code));
    });
    lines.slice(1, 1 + j.rows.length).forEach((line, i) => {
      const r = j.rows[i]!;
      expect(line).toContain(csvCell(r.amount));
      expect(line).toContain(csvCell(r.kind));
      expect(line).toContain(csvCell(r.txHash));
    });
    expect(lines[1]).toContain('"1000"');
    expect(lines[2]).toContain('price not trusted at that block: StalePriceData');
  });

  it('filters by asset and by loan, with the per-loan view', async () => {
    const { env } = setup();
    const base = `chainId=${CHAIN}&from=2026-03-01&to=2026-12-31`;
    const byAsset = (await (await get(env, `${base}&asset=${USDC}`)).json()) as { rows: Row[] };
    expect(byAsset.rows.every((r) => r.asset === USDC)).toBe(true);
    expect(byAsset.rows.length).toBe(3);
    const byLoan = (await (await get(env, `${base}&loan=1`)).json()) as { rows: Row[]; loanView: Row };
    expect(byLoan.rows.length).toBe(3);
    expect(byLoan.loanView).toMatchObject({ loanId: 1, sides: ['lender'] });
  });

  it('reads the receiver of a vault move back to its account from the vault record', async () => {
    const { env, event, insert } = setup();
    const VAULT = '0x' + 'b7'.repeat(20);
    event({ block: 210, at: T0 + 31 * DAY, tx: '0x41', kind: 'FallbackCustodyMoved', loanId: 1, args: { loanId: '1', move: 2, asset: WETH, amount: '120', counterparty: ME } });
    event({ block: 210, at: T0 + 31 * DAY, tx: '0x41', kind: 'VaultOutflow', loanId: null, args: { owner: BORROWER, vault: '0x' + 'b8'.repeat(20), asset: WETH, tokenId: '0', amount: '120', delivered: '110', to: VAULT, class_: 13, reason: 0, ref: '1' } });
    const receipt = async () => {
      const body = (await (await get(env, `chainId=${CHAIN}&from=2026-03-01&to=2026-12-31`)).json()) as { rows: Row[] };
      return body.rows.filter((r) => r.kind === 'Collateral received instead').map((r) => r.amount);
    };
    expect(await receipt()).toEqual([null]);
    insert('user_vaults', { chain_id: CHAIN, account: ME, vault: VAULT, block_number: 5, log_index: 0 });
    expect(await receipt()).toEqual(['110']);
  });

  it('finds a match that names the filtered loan second, for its matcher, with that loan\'s opening', async () => {
    const { env, event } = setup();
    const MATCHER = '0x' + 'a3'.repeat(20);
    event({
      block: 20, at: T0 + DAY, tx: '0x40', kind: 'LoanInitiatedDetails', loanId: null,
      args: { loanId: '2', lender: BORROWER, borrower: ME, details: { principalAsset: WETH, collateralAsset: USDC, prepayAsset: '0x' + '0'.repeat(40), collateralAmount: '9', collateralAssetType: 0, assetType: 0, interestRateBps: 800, durationDays: 30, dueTimestamp: T0 + 31 * DAY } },
    });
    event({
      block: 150, at: T0 + 20 * DAY, tx: '0x50', kind: 'InternalMatchExecuted', loanId: 1,
      args: { loanIdA: '1', loanIdB: '2', loanIdC: '0', matcher: MATCHER, notionalA: '100', notionalB: '40', notionalC: '0', incentivePaidA: '3', incentivePaidB: '2', incentivePaidC: '0' },
      wallets: [MATCHER],
    });
    const base = `chainId=${CHAIN}&from=2026-03-01&to=2026-12-31`;
    const onB = (await (await get(env, `${base}&loan=2`, MATCHER)).json()) as { rows: Row[] };
    expect(onB.rows.map((r) => [r.loanId, r.kind, r.asset, r.amount])).toEqual([[2, 'Match incentive received', WETH, '2']]);
    const all = (await (await get(env, base, MATCHER)).json()) as { rows: Row[] };
    expect(all.rows.map((r) => [r.loanId, r.asset, r.amount])).toEqual([
      [1, USDC, '3'],
      [2, WETH, '2'],
    ]);
  });

  it('reads the vault outflow filed under other wallets beside a payment redirected into the wallet’s vault', async () => {
    const { env, event } = setup();
    const PROTECTED = '0x' + 'a4'.repeat(20);
    const VAULT = '0x' + 'a5'.repeat(20);
    // The vault move books the credit, then states itself.
    event({
      block: 400, at: T0 + 50 * DAY, tx: '0x60', kind: 'PaymentCreditedToVault', loanId: null,
      args: { account: PROTECTED, asset: USDC, tokenId: '0', amount: '500', received: '500' },
      wallets: [PROTECTED],
    });
    event({
      block: 400, at: T0 + 50 * DAY, tx: '0x60', kind: 'VaultOutflow', loanId: null,
      args: { owner: BORROWER, vault: '0x' + 'a6'.repeat(20), asset: USDC, tokenId: '0', amount: '500', delivered: '500', to: VAULT, class_: 16, reason: 0, ref: '0' },
      wallets: [BORROWER, VAULT],
    });
    const body = (await (await get(env, `chainId=${CHAIN}&from=2026-03-01&to=2026-12-31`, PROTECTED)).json()) as { rows: Row[] };
    expect(body.rows.map((r) => [r.kind, r.direction, r.amount])).toEqual([['Received from another wallet’s vault', 'in', '500']]);
  });

  it('keeps a loan settlement’s loan-free companion under a loan filter', async () => {
    const { env, event } = setup();
    // The borrower's collateral sale on loan 1 parks the treasury share it could not pay.
    event({ block: 250, at: T0 + 35 * DAY, tx: '0x70', kind: 'TreasuryShareParked', loanId: null, args: { loanId: '1', owner: BORROWER, asset: USDC, amount: '10' }, wallets: [BORROWER] });
    event({
      block: 250, at: T0 + 35 * DAY, tx: '0x70', kind: 'CollateralSaleProceedsSplit', loanId: 1,
      args: { loanId: '1', asset: USDC, proceeds: '150', lenderAmount: '100', treasuryAmount: '0', borrowerAmount: '40', lender: ME, borrower: BORROWER },
      wallets: [ME, BORROWER],
    });
    const base = `chainId=${CHAIN}&from=2026-03-01&to=2026-12-31`;
    const debt = async (qs: string) => {
      const body = (await (await get(env, qs, BORROWER)).json()) as { rows: Row[] };
      const r = body.rows.find((x) => x.rule === 'CollateralSaleProceedsSplit.debt')!;
      return [r.amount, r.fee];
    };
    expect(await debt(base)).toEqual(['110', '10']);
    expect(await debt(`${base}&loan=1`)).toEqual(['110', '10']);
  });

  it('does not add a share parked by another wallet’s loan settled earlier in the transaction', async () => {
    const { env, event } = setup();
    const OTHER = '0x' + 'c9'.repeat(20);
    // The borrower repays loan 9 (not its own, so not in its statement), which parks 7 ...
    event({ block: 250, at: T0 + 35 * DAY, tx: '0x70', kind: 'TreasuryShareParked', loanId: null, args: { loanId: '9', owner: BORROWER, asset: USDC, amount: '7' }, wallets: [BORROWER] });
    event({ block: 250, at: T0 + 35 * DAY, tx: '0x70', kind: 'LoanRepaid', loanId: 9, args: { loanId: '9', repayer: OTHER }, wallets: [OTHER] });
    // ... then its own collateral sale on loan 1 parks 3.
    event({ block: 250, at: T0 + 35 * DAY, tx: '0x70', kind: 'TreasuryShareParked', loanId: null, args: { loanId: '1', owner: BORROWER, asset: USDC, amount: '3' }, wallets: [BORROWER] });
    event({
      block: 250, at: T0 + 35 * DAY, tx: '0x70', kind: 'CollateralSaleProceedsSplit', loanId: 1,
      args: { loanId: '1', asset: USDC, proceeds: '150', lenderAmount: '100', treasuryAmount: '0', borrowerAmount: '47', lender: ME, borrower: BORROWER },
      wallets: [ME, BORROWER],
    });
    const base = `chainId=${CHAIN}&from=2026-03-01&to=2026-12-31`;
    for (const qs of [base, `${base}&loan=1`]) {
      const body = (await (await get(env, qs, BORROWER)).json()) as { rows: Row[] };
      const r = body.rows.find((x) => x.rule === 'CollateralSaleProceedsSplit.debt')!;
      expect([r.amount, r.fee]).toEqual(['103', '3']);
    }
  });

  it('marks rows placed by holding alone for an account replaced before the period', async () => {
    const { env, event } = setup();
    event({ block: 5, at: T0 - DAY, tx: '0x05', kind: 'ProtectionApplied', loanId: null, args: { account: ME, enabled: true, locked: false, retired: true, delaySeconds: 0 }, wallets: [ME] });
    const body = (await (await get(env, `chainId=${CHAIN}&from=2026-03-01&to=2026-12-31`)).json()) as { rows: Array<Row & { markCodes: string[] }> };
    const returned = body.rows.find((r) => r.kind === 'Principal returned')!;
    expect(returned.markCodes).toContain('account-replaced');
  });

  it('finds an integrator share for the registered payout account, which the share does not name', async () => {
    const { env, event } = setup();
    const ID = '0x' + 'c1'.repeat(20);
    const PAYOUT = '0x' + 'c2'.repeat(20);
    // A registration is governance's act: filed under no party.
    event({ block: 500, at: T0 + 60 * DAY, tx: '0x70', kind: 'IntegratorSet', loanId: null, args: { integrator: ID, payout: PAYOUT, rateBps: 10, oldName: '', newName: 'x' } });
    event({
      block: 501, at: T0 + 61 * DAY, tx: '0x71', kind: 'IntegratorShareSettled', loanId: 1,
      args: { loanId: '1', integrator: ID, asset: USDC, offerId: '1', amount: '25', delivered: true, refusal: 0 },
      wallets: [ID],
    });
    const body = (await (await get(env, `chainId=${CHAIN}&from=2026-03-01&to=2026-12-31`, PAYOUT)).json()) as { rows: Row[] };
    expect(body.rows.map((r) => [r.kind, r.amount])).toEqual([['Integrator share received', '25']]);
    const forId = (await (await get(env, `chainId=${CHAIN}&from=2026-03-01&to=2026-12-31`, ID)).json()) as { rows: Row[] };
    expect(forId.rows).toEqual([]);
  });

  it('reads no history for a quiet period, however long the history is', async () => {
    const { env, insert } = setup();
    for (let i = 0; i < 20_001; i++) {
      insert('activity_events', {
        chain_id: CHAIN, block_number: 1_000 + i, log_index: 0, tx_hash: '0xa' + i.toString(16), kind: 'SellerInterestPaid', loan_id: 1,
        args_json: JSON.stringify({ loanId: '1', seller: ME, asset: USDC, gross: '1', net: '1', credited: '1' }), block_at: T0 + DAY,
      });
    }
    const res = await get(env, `chainId=${CHAIN}&from=2026-11-01&to=2026-11-02`);
    expect(res.status).toBe(200);
  }, 30_000);

  it('states the marks of an empty statement in its CSV', async () => {
    const { env } = setup();
    const res = await get(env, `chainId=${CHAIN}&from=2025-03-01&to=2025-06-01&format=csv`);
    const lines = (await res.text()).trim().split('\r\n');
    // No rows: the header, then the marks (here the period before the index read anything).
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.slice(1).every((l) => l.includes(csvCell('Statement mark')))).toBe(true);
    expect(lines.some((l) => l.includes(csvCell('unread-coverage')))).toBe(true);
  });

  it('marks unread coverage against the period asked for, not against the wallet’s first event', async () => {
    const { env } = setup();
    // The period starts before the index's first block, though the wallet's first event is after it.
    const early = (await (await get(env, `chainId=${CHAIN}&from=2026-02-01&to=2026-12-31`)).json()) as { marks: Array<{ code: string }> };
    expect(early.marks.map((m) => m.code)).toContain('unread-coverage');
    const inside = (await (await get(env, `chainId=${CHAIN}&from=2026-03-01&to=2026-12-31`)).json()) as { marks: Array<{ code: string }> };
    expect(inside.marks.map((m) => m.code)).not.toContain('unread-coverage');
    // A loan view reads from the loan's opening, which the index covers.
    const loan = (await (await get(env, `chainId=${CHAIN}&from=2026-03-01&to=2026-12-31&loan=1`)).json()) as { marks: Array<{ code: string }> };
    expect(loan.marks.map((m) => m.code)).not.toContain('unread-coverage');
  });

  it('pages by event, with the whole period’s totals on every page', async () => {
    const { env } = setup();
    const base = `chainId=${CHAIN}&from=2026-03-01&to=2026-12-31`;
    const all = (await (await get(env, base)).json()) as { totals: Row[] };
    const page = (await (await get(env, `${base}&after=10:0`)).json()) as { rows: Row[]; totals: Row[] };
    expect(page.rows.map((r) => r.kind)).toEqual(['Principal returned', 'Interest received', 'Reward received']);
    expect(page.totals).toEqual(all.totals);
  });

  it('takes the caller budget first: a spent budget is 429, a missing or failing limiter 503 (#4157)', async () => {
    const { env } = setup();
    const qs = `chainId=${CHAIN}&from=2026-03-01&to=2026-12-31`;
    const spent = { ...env, STATEMENT_RATELIMIT: { limit: async () => ({ success: false }) } } as unknown as Env;
    const r = await get(spent, qs);
    expect(r.status).toBe(429);
    expect(((await r.json()) as { error: string }).error).toBe('rate-limited');
    const missing = { ...env, STATEMENT_RATELIMIT: undefined } as unknown as Env;
    expect((await get(missing, qs)).status).toBe(503);
    const failing = { ...env, STATEMENT_RATELIMIT: { limit: async () => { throw new Error('down'); } } } as unknown as Env;
    expect((await get(failing, qs)).status).toBe(503);
  });

  it('refuses by name a period over one year, a missing network and a bad address', async () => {
    const { env } = setup();
    expect(await (await get(env, `chainId=${CHAIN}&from=2026-01-01&to=2027-01-02`)).json()).toEqual({ error: 'period-over-one-year' });
    expect(await (await get(env, `from=2026-01-01&to=2026-02-01`)).json()).toEqual({ error: 'chain-required' });
    expect((await get(env, `chainId=${CHAIN}&from=2026-01-01&to=2026-02-01`, '0x12')).status).toBe(400);
  });

  it('reads a calendar year as a whole year, and a to-date as the end of that day', () => {
    expect(parseBound('2026-12-31', true)! - parseBound('2026-01-01', false)!).toBe(365 * DAY);
    const p = parseParams(new URL(`https://x/?chainId=1&from=2028-01-01&to=2028-12-31`), ME);
    expect('error' in p).toBe(false);
  });

  it('guards CSV cells against formulas', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('@SUM(A1)')).toBe(`"'@SUM(A1)"`);
    expect(csvCell('12.5')).toBe('"12.5"');
  });
});
