/**
 * #4192 — new terms on an open loan. `LoanTermsChanged` is the one event for
 * an extension and for a change both sides agreed: the row takes the terms it
 * states, a sale listing priced on the old terms goes, and each side is told.
 * One side's step (agree, withdraw) is told to the other side.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import { processLoanLogs } from '../src/chainIndexer';
import { planNotifications, replayNotificationsFromArchive, type NotifSourceLog } from '../src/notifications';
import { paymentEndOf } from '../src/statement/rowTable';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const CHAIN = 84532;
const DIAMOND = '0x00000000000000000000000000000000000d1a90' as never;
const LENDER = '0x00000000000000000000000000000000000000aa';
const BORROWER = '0x00000000000000000000000000000000000000bb';
const TX = `0x${'cd'.repeat(32)}`;

const changedArgs = (byAgreement: boolean) => ({
  loanId: 7n,
  caller: LENDER,
  byAgreement,
  oldRateBps: 500n,
  newRateBps: 450n,
  oldStartTime: 1_000n,
  newStartTime: 90_000n,
  oldDurationDays: 30n,
  newDurationDays: 45n,
  accruedInterest: 3n,
});
const agreedArgs = (lenderSide: boolean) => ({
  loanId: 7n,
  lenderSide,
  by: lenderSide ? LENDER : BORROWER,
  rateBps: 450n,
  addedDays: 15n,
  maxPayment: 10n,
  countsFrom: 80_000n,
  until: 100_000n,
});
const ev = (eventName: string, args: Record<string, unknown>, logIndex = 0, transactionHash = TX): NotifSourceLog => ({
  eventName,
  args,
  blockNumber: 120n,
  logIndex,
  transactionHash,
});
const loan = new Map([
  [7, { lender: LENDER, borrower: BORROWER, lenderCurrentOwner: LENDER, borrowerCurrentOwner: BORROWER, status: 'active', isSaleVehicle: false }],
]);
const plan = (logs: NotifSourceLog[]) =>
  planNotifications(CHAIN, logs, loan, new Map(), 1).map((r) => ({
    to: r.recipient,
    kind: r.kind,
    data: r.dataJson === null ? null : JSON.parse(r.dataJson!),
  }));

function seed(h: SqliteD1) {
  h.db
    .prepare(
      `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower,
         principal, collateral_amount, asset_type, collateral_asset_type,
         lending_asset, collateral_asset, duration_days, token_id,
         collateral_token_id, lender_token_id, borrower_token_id,
         lender_current_owner, borrower_current_owner, interest_rate_bps,
         start_time, start_block, start_at, updated_at)
       VALUES (?, 7, 1, 'active', ?, ?, '100', '200', 0, 0,
         '0xasset', '0xcoll', 30, '0', '0', '1', '2', ?, ?,
         500, 1000, 0, 1000, 0)`,
    )
    .run(CHAIN, LENDER, BORROWER, LENDER, BORROWER);
  h.db
    .prepare(
      `INSERT INTO prepay_listings
         (chain_id, loan_id, order_hash, ask_price, conduit, lister, posted_at,
          updated_at, grace_period_end, block_number, tx_hash, log_index)
       VALUES (?, 7, '0xhash', '1000', '0xconduit', ?, 0, 0, 0, 1, '0xtx', 0)`,
    )
    .run(CHAIN, BORROWER);
}

describe('LoanTermsChanged on the loan row', () => {
  it.each([true, false])('writes the new terms and drops the listing (byAgreement %s)', async (byAgreement) => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seed(h);
    await processLoanLogs(
      [ev('LoanTermsChanged', changedArgs(byAgreement))] as never,
      { DB: h.d1 } as unknown as Env,
      CHAIN,
      new Map([[120n, 99_999]]),
      { readContract: async () => { throw new Error('no read is needed'); } } as never,
      DIAMOND,
    );
    expect(
      h.db.prepare('SELECT interest_rate_bps AS rate, start_time AS start, duration_days AS days, status FROM loans WHERE loan_id = 7').get(),
    ).toEqual({ rate: 450, start: 90_000, days: 45, status: 'active' });
    expect(h.db.prepare('SELECT count(*) AS n FROM prepay_listings').get()).toEqual({ n: 0 });
  });
});

describe('the interest paid for new terms', () => {
  it('belongs to the change that states them, not to a later payment', () => {
    const names = ['LoanInterestPaid', 'ExtensionFeeCharged', 'LoanTermsChanged', 'LoanInterestPaid', 'LoanRepaid'];
    const at = (self: number) => paymentEndOf({ self, events: names.map((name) => ({ name, args: {} })) } as never);
    expect(at(0)).toBe(2);
    expect(at(3)).toBe(4);
  });
});

describe('notices about a loan’s terms', () => {
  const changed = { oldRateBps: '500', newRateBps: '450', oldStartTime: '1000', newStartTime: '90000', oldDurationDays: '30', newDurationDays: '45' };

  it('tells both sides, by which kind of change it was', () => {
    expect(plan([ev('LoanTermsChanged', changedArgs(true))])).toEqual([
      { to: LENDER, kind: 'loan_terms_agreed', data: changed },
      { to: BORROWER, kind: 'loan_terms_agreed', data: changed },
    ]);
    expect(plan([ev('LoanTermsChanged', changedArgs(false))]).map((r) => r.kind)).toEqual(['loan_extended', 'loan_extended']);
  });

  it('tells the other side of an agreement and of its withdrawal', () => {
    const terms = { rateBps: '450', addedDays: '15', countsFrom: '80000', until: '100000' };
    expect(plan([ev('LoanChangeAgreed', agreedArgs(true))])).toEqual([{ to: BORROWER, kind: 'loan_change_proposed', data: terms }]);
    expect(plan([ev('LoanChangeAgreed', agreedArgs(false))])).toEqual([{ to: LENDER, kind: 'loan_change_proposed', data: terms }]);
    expect(plan([ev('LoanChangeWithdrawn', { loanId: 7n, lenderSide: false, by: BORROWER })])).toEqual([
      { to: LENDER, kind: 'loan_change_withdrawn', data: null },
    ]);
  });

  it('writes no step row for the agreement that makes the change; another transaction’s stands', () => {
    const second = [ev('LoanChangeAgreed', agreedArgs(true), 0), ev('LoanTermsChanged', changedArgs(true), 1)];
    expect(plan(second).map((r) => r.kind)).toEqual(['loan_terms_agreed', 'loan_terms_agreed']);
    const first = ev('LoanChangeAgreed', agreedArgs(false), 0, `0x${'ab'.repeat(32)}`);
    expect(plan([first, ...second]).map((r) => r.kind)).toEqual(['loan_change_proposed', 'loan_terms_agreed', 'loan_terms_agreed']);
  });

  it('names nobody when the event does not say which side stepped', () => {
    expect(plan([ev('LoanChangeAgreed', { ...agreedArgs(true), lenderSide: undefined })])).toEqual([]);
  });

  it('is re-derived from the archive the same way', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seed(h);
    const put = (logIndex: number, kind: string, args: Record<string, unknown>) =>
      h.db
        .prepare(
          `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, args_json, block_at)
           VALUES (?, 120, ?, ?, ?, ?, 1)`,
        )
        .run(CHAIN, logIndex, TX, kind, JSON.stringify(args, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
    put(0, 'LoanChangeAgreed', agreedArgs(true));
    put(1, 'LoanTermsChanged', changedArgs(true));
    await replayNotificationsFromArchive(h.d1 as never, CHAIN, 100n, 250n, 999);
    expect((h.db.prepare('SELECT kind FROM notifications').all() as Array<{ kind: string }>).map((r) => r.kind)).toEqual([
      'loan_terms_agreed',
      'loan_terms_agreed',
    ]);
  });
});
