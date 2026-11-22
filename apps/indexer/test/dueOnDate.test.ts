/**
 * #3822 — "Already due on this date": the read counts each open loan of the
 * pair whose STATED due date (the loan clock's, pause credit included) falls
 * inside the UTC day, over the real migrated schema.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';
import { countDueOnDay, handleLoansDueOn, utcDayStart } from '../src/dueOnDate';
import type { Env } from '../src/env';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const ALL = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const CHAIN = 84532;
const DAY = 86_400;
const USDC = '0x00000000000000000000000000000000000000a1';
const WETH = '0x00000000000000000000000000000000000000a2';
const WBTC = '0x00000000000000000000000000000000000000a3';
// Tuesday 2026-12-01 00:00 UTC.
const TUESDAY = Date.UTC(2026, 11, 1) / 1000;

let nextId = 1;
function seedLoan(
  h: SqliteD1,
  o: { start: number; days: number; principal: string; coll?: string; status?: string; saleVehicle?: number; stub?: number },
) {
  h.db
    .prepare(
      `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower,
         principal, collateral_amount, asset_type, collateral_asset_type,
         lending_asset, collateral_asset, duration_days, token_id,
         collateral_token_id, lender_token_id, borrower_token_id,
         lender_current_owner, borrower_current_owner, interest_rate_bps,
         start_time, start_block, start_at, updated_at, is_sale_vehicle, is_stub)
       VALUES (?, ?, 1, ?, '0xl', '0xb', ?, '1', 0, 0, ?, ?, ?, '0', '0', '1', '2', '0xl', '0xb', 500, ?, 0, 0, 0, ?, ?)`,
    )
    .run(CHAIN, nextId++, o.status ?? 'active', o.principal, USDC, o.coll ?? WETH, o.days, o.start, o.saleVehicle ?? 0, o.stub ?? 0);
}
function seedClock(h: SqliteD1, pauseLogJson: string | null = '[]') {
  h.db
    .prepare(
      `INSERT INTO protocol_config (chain_id, bundle_json, grace_buckets_json, pause_intervals_json, source_block, updated_at)
       VALUES (?, '[]', '[]', ?, 1, 0)`,
    )
    .run(CHAIN, pauseLogJson);
}
const env = (h: SqliteD1) => ({ DB: h.d1, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' }) as unknown as Env;
async function read(h: SqliteD1, q: Record<string, string>) {
  const params = new URLSearchParams({ chainId: String(CHAIN), lendingAsset: USDC, collateralAsset: WETH, date: '2026-12-01', ...q });
  const res = await handleLoansDueOn(new Request(`https://x/loans/due-on?${params}`), env(h));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => {
  nextId = 1;
  vi.useFakeTimers();
  vi.setSystemTime(new Date((TUESDAY - 3 * DAY) * 1000));
});
afterEach(() => vi.useRealTimers());

describe('#3822 — loans due on a date', () => {
  it('parses a UTC date and refuses one the calendar rolls over', () => {
    expect(utcDayStart('2026-12-01')).toBe(TUESDAY);
    expect(utcDayStart('2026-02-30')).toBeNull();
    expect(utcDayStart('2026-12-1')).toBeNull();
  });

  it('counts the pair\'s open loans whose due moment falls inside the UTC day, and sums their outstanding amount', async () => {
    const h = createSqliteD1(ALL);
    seedClock(h);
    // Opened 30 days before Tuesday at 09:00 and at 23:59: both due Tuesday.
    seedLoan(h, { start: TUESDAY - 30 * DAY + 9 * 3600, days: 30, principal: '100' });
    seedLoan(h, { start: TUESDAY - 30 * DAY + DAY - 1, days: 30, principal: '250' });
    // Due at Wednesday 00:00 exactly: the next day.
    seedLoan(h, { start: TUESDAY - 30 * DAY + DAY, days: 30, principal: '7' });
    // Same day but another pair, repaid, a sale vehicle, a stub: not counted.
    seedLoan(h, { start: TUESDAY - 30 * DAY, days: 30, principal: '9', coll: WBTC });
    seedLoan(h, { start: TUESDAY - 30 * DAY, days: 30, principal: '9', status: 'repaid' });
    seedLoan(h, { start: TUESDAY - 30 * DAY, days: 30, principal: '9', saleVehicle: 1 });
    seedLoan(h, { start: TUESDAY - 30 * DAY, days: 30, principal: '9', stub: 1 });
    const { status, body } = await read(h, {});
    expect(status).toBe(200);
    expect(body).toMatchObject({ available: true, count: 2, totalPrincipal: '350', pauseInForce: false });
  });

  it('counts a loan on its stated due date after a pause moved it', async () => {
    const h = createSqliteD1(ALL);
    // A two-day pause ended before now; the loan started before it.
    const pauseStart = TUESDAY - 10 * DAY;
    seedClock(h, JSON.stringify([{ start: String(pauseStart), end: String(pauseStart + 2 * DAY), pausedBefore: '0' }]));
    // Originally due Sunday at noon; the pause moves it to Tuesday at noon.
    seedLoan(h, { start: TUESDAY - 2 * DAY - 30 * DAY + 12 * 3600, days: 30, principal: '42' });
    // Originally due Tuesday, now Thursday: no longer counted on Tuesday.
    seedLoan(h, { start: TUESDAY - 30 * DAY + 3600, days: 30, principal: '5' });
    expect((await read(h, {})).body).toMatchObject({ available: true, count: 1, totalPrincipal: '42' });
    expect((await read(h, { date: '2026-12-03' })).body).toMatchObject({ available: true, count: 1, totalPrincipal: '5' });
  });

  it('says it cannot answer when the loan clock is not known, rather than guess', async () => {
    const h = createSqliteD1(ALL);
    seedClock(h, null);
    seedLoan(h, { start: TUESDAY - 30 * DAY, days: 30, principal: '1' });
    expect((await read(h, {})).body).toMatchObject({ available: false, reason: 'pause-log-unread' });
  });

  it('refuses a malformed pair or date', async () => {
    const h = createSqliteD1(ALL);
    expect((await read(h, { lendingAsset: 'x' })).status).toBe(400);
    expect((await read(h, { date: 'tuesday' })).status).toBe(400);
  });

  it('the pure count skips an unhealed stub with no start', () => {
    expect(countDueOnDay([{ start_time: 0, duration_days: 30, principal: '1' }], TUESDAY, [], 0n)).toEqual({ count: 0, totalPrincipal: '0' });
  });
});
