/**
 * #2808 — the loan routes date an Active loan on the D2 loan clock
 * (#668 / #935): the original due date moved by the protocol's paused time
 * since the loan's start, from the pause log the config refresh
 * snapshots, plus the grace of the schedule the loan opened with. What the indexer does not know is said, never filled
 * in with the original date. Runs against the real migrated schema.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';
import { handleLoanById, handleLoansActive } from '../src/loanRoutes';
import { createSqliteD1 } from './helpers/sqliteD1';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const FILES = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const load = (files: string[]) => files.map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const CHAIN = 84532;
const DAY = 86_400;
const NOW = 1_800_000_000;
const START = NOW - 20 * DAY; // a 30-day loan, 20 days in

type Deadlines = {
  available: boolean;
  reason?: string;
  originalMaturity?: number;
  pauseCredit?: number;
  maturity?: number;
  graceEnd?: number;
  graceEndMayMove?: boolean;
  pauseInForce?: boolean;
  asOf?: number;
};

function harness(files = FILES) {
  const h = createSqliteD1(load(files));
  const env = { DB: h.d1, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
  const seedLoan = (loanId: number, status = 'active', graceSchedule: number | null = 0) =>
    h.db
      .prepare(
        `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower,
           principal, collateral_amount, asset_type, collateral_asset_type,
           lending_asset, collateral_asset, duration_days, token_id,
           collateral_token_id, lender_token_id, borrower_token_id,
           lender_current_owner, borrower_current_owner, interest_rate_bps,
           start_time, start_block, start_at, updated_at, grace_schedule)
         VALUES (?, ?, 1, ?, '0xa', '0xb', '100', '200', 0, 0, '0xd', '0xc',
           30, '0', '0', '1', '2', '0xa', '0xb', 500, ?, 0, 0, 0, ?)`,
      )
      .run(CHAIN, loanId, status, START, graceSchedule);
  const seedClock = (pauseLog: string | null) =>
    h.db
      .prepare(
        `INSERT INTO protocol_config
           (chain_id, bundle_json, pause_intervals_json,
            source_block, updated_at)
         VALUES (?, '[]', ?, 1, ?)`,
      )
      .run(CHAIN, pauseLog, NOW);
  const seedOutage = (json: string | null, block: number | null) =>
    h.db
      .prepare(
        `UPDATE protocol_config SET outage_window_json = ?, outage_window_block = ?
         WHERE chain_id = ?`,
      )
      .run(json, block, CHAIN);
  const byId = async (loanId: number) =>
    (await (
      await handleLoanById(new Request(`https://idx/loans/${loanId}?chainId=${CHAIN}`), env, String(loanId))
    ).json()) as { deadlines?: Deadlines };
  const active = async () =>
    (await (
      await handleLoansActive(new Request(`https://idx/loans/active?chainId=${CHAIN}`), env)
    ).json()) as { loans: { loanId: number; deadlines?: Deadlines }[] };
  return { ...h, seedLoan, seedClock, seedOutage, byId, active };
}

/** A 2-day pause during the loan, long over. */
const CLOSED = JSON.stringify([
  { start: String(START + 3 * DAY), end: String(START + 5 * DAY), pausedBefore: '0' },
]);

describe('loan routes on the loan clock (#2808)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW * 1000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('serves the moved due date and grace end beside the original', async () => {
    const h = harness();
    h.seedClock(CLOSED);
    h.seedLoan(1);
    const d = (await h.byId(1)).deadlines!;
    expect(d).toEqual({
      available: true,
      originalMaturity: START + 30 * DAY,
      pauseCredit: 2 * DAY,
      maturity: START + 32 * DAY,
      graceEnd: START + 32 * DAY + 3 * DAY, // 30-day loan: 3 days' default grace
      // No outage window stored yet: the grace end is the unmoved one (#3525).
      graceEndMayMove: true,
      pauseInForce: false,
      asOf: NOW,
    });
    // The list routes date every loan at the same instant, the same way.
    const list = await h.active();
    expect(list.loans[0].deadlines).toEqual(d);
  });

  it('dates each loan on the grace schedule it opened with', async () => {
    const h = harness();
    h.seedClock('[]');
    h.db
      .prepare(`INSERT INTO grace_schedules (chain_id, number, rows_json) VALUES (?, 1, ?)`)
      .run(CHAIN, JSON.stringify([{ maxDurationDays: '0', graceSeconds: String(10 * DAY) }]));
    h.seedLoan(1, 'active', 1);
    h.seedLoan(2); // opened before the change: still the built-in schedule
    h.seedLoan(3, 'active', 2); // a schedule this indexer has not stored
    h.seedLoan(4, 'active', null);
    expect((await h.byId(1)).deadlines).toMatchObject({ pauseCredit: 0, graceEnd: START + 40 * DAY });
    expect((await h.byId(2)).deadlines).toMatchObject({ graceEnd: START + 33 * DAY });
    const unknown = { available: false, reason: 'grace-schedule-unknown' };
    expect((await h.byId(3)).deadlines).toEqual(unknown);
    expect((await h.byId(4)).deadlines).toEqual(unknown);
  });

  it('says a pause is in force, with the credit counted up to now', async () => {
    const h = harness();
    h.seedClock(
      JSON.stringify([{ start: String(NOW - DAY), end: '18446744073709551615', pausedBefore: '0' }]),
    );
    h.seedLoan(1);
    const d = (await h.byId(1)).deadlines!;
    expect(d.pauseInForce).toBe(true);
    expect(d.pauseCredit).toBe(DAY);
  });

  it('withholds the dates, by reason, when the clock inputs are not known', async () => {
    const noRow = harness();
    noRow.seedLoan(1);
    expect((await noRow.byId(1)).deadlines).toEqual({ available: false, reason: 'no-row' });

    const unread = harness();
    unread.seedClock(null);
    unread.seedLoan(1);
    expect((await unread.byId(1)).deadlines).toEqual({ available: false, reason: 'pause-log-unread' });

    const damaged = harness();
    damaged.seedClock('[{"start":"9"}]');
    damaged.seedLoan(1);
    expect((await damaged.byId(1)).deadlines).toEqual({ available: false, reason: 'damaged' });
  });

  it('tolerates a database the pause-log migration has not reached', async () => {
    const h = harness(FILES.filter((f) => f !== '0072_protocol_config_pause_log.sql'));
    h.seedLoan(1);
    h.db
      .prepare(
        `INSERT INTO protocol_config (chain_id, bundle_json,
           source_block, updated_at) VALUES (?, '[]', 1, ?)`,
      )
      .run(CHAIN, NOW);
    expect((await h.byId(1)).deadlines).toEqual({ available: false, reason: 'pre-migration' });
  });

  it('moves the grace end past the stored sequencer outage window (#3525)', async () => {
    const h = harness();
    h.seedClock('[]');
    h.seedLoan(1);
    const unmoved = START + 33 * DAY;
    // A window that holds the grace end: it moves to the window's end.
    h.seedOutage(JSON.stringify({ downAt: String(unmoved - 3600), windowEnd: String(unmoved + 7200) }), 9);
    let d = (await h.byId(1)).deadlines!;
    expect(d.graceEnd).toBe(unmoved + 7200);
    expect(d.graceEndMayMove).toBe(false);
    expect(d.maturity).toBe(START + 30 * DAY); // the due date never moves for an outage
    // The definitive "no outage": unmoved, and known.
    h.seedOutage(JSON.stringify({ downAt: '0', windowEnd: '0' }), 10);
    d = (await h.byId(1)).deadlines!;
    expect(d.graceEnd).toBe(unmoved);
    expect(d.graceEndMayMove).toBe(false);
    // A failed read (NULL) or a damaged value: unmoved, and said to be able to move.
    h.seedOutage(null, null);
    expect((await h.byId(1)).deadlines!.graceEndMayMove).toBe(true);
    h.seedOutage('{"downAt":"x"}', 11);
    expect((await h.byId(1)).deadlines!.graceEndMayMove).toBe(true);
  });

  it('serves the dates on a database the outage migration has not reached', async () => {
    const h = harness(FILES.filter((f) => f !== '0151_protocol_config_outage_window.sql'));
    h.seedClock('[]');
    h.seedLoan(1);
    const d = (await h.byId(1)).deadlines!;
    expect(d.available).toBe(true);
    expect(d.graceEnd).toBe(START + 33 * DAY);
    expect(d.graceEndMayMove).toBe(true);
  });

  it('omits deadlines for a loan that is no longer Active', async () => {
    const h = harness();
    h.seedClock(CLOSED);
    h.seedLoan(1, 'repaid');
    expect((await h.byId(1)).deadlines).toBeUndefined();
  });
});
