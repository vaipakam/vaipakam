/**
 * Auto-lend per-slot history — the pure rules (terms, rate comparison, share
 * of time lent) and the route over the real migrated schema.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import {
  SLOT_EVENT_SCAN_CAP,
  compareRates,
  lentShareFrom,
  lentSharePeriod,
  slotCouldLend,
  slotTermsFrom,
  type ComparableCandidate,
  type SlotEventRow,
  type SlotLedgerRow,
  type SlotTerms,
} from '../src/slotHistory';
import { handleSlotHistory, parseSlotKey } from '../src/slotHistoryRoute';
import { createSqliteD1 } from './helpers/sqliteD1';

const DAY = 86_400;
const NOW = 1_800_000_000;
const OWNER = '0x1111111111111111111111111111111111111111';
const LEND = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const COLL = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const CHAIN_ID = 84532;

function setArgs(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    // Checksummed spelling, as viem decodes it: the route lower-cases.
    owner: '0x1111111111111111111111111111111111111111'.toUpperCase().replace('0X', '0x'),
    lendingAsset: LEND,
    collateralAsset: COLL,
    slot: 0,
    maxExposure: '1000',
    minRateBps: '500',
    maxInitLtvBps: 7000,
    maxDurationDays: 60,
    minFillAmount: '100',
    requiresKeeperAuth: false,
    lendUntil: '0',
    acceptsProRata: true,
    ...over,
  };
}

let seq = 0;
function ev(kind: string, at: number, args: Record<string, unknown>): SlotEventRow {
  seq += 1;
  return { kind, block_number: seq, log_index: 0, block_at: at, args_json: JSON.stringify(args) };
}

describe('slotTermsFrom', () => {
  it('keeps termsSince across a re-set with the same terms, moves it on a change', () => {
    const t = slotTermsFrom([
      ev('LenderIntentSet', 100, setArgs()),
      ev('LenderIntentSet', 200, setArgs()),
      ev('LenderIntentSet', 300, setArgs({ minRateBps: '600' })),
      ev('LenderIntentSet', 400, setArgs({ minRateBps: '600' })),
    ]);
    expect(t).toMatchObject({ state: 'open', minRateBps: 600, termsSince: 300, lastChangedAt: 400 });
  });

  it('restarts after a cancel, and reports a cancelled slot', () => {
    expect(
      slotTermsFrom([ev('LenderIntentSet', 100, setArgs()), ev('LenderIntentCancelled', 150, setArgs())]),
    ).toMatchObject({ state: 'cancelled', termsSince: 100, cancelledAt: 150 });
    expect(
      slotTermsFrom([
        ev('LenderIntentSet', 100, setArgs()),
        ev('LenderIntentCancelled', 150, setArgs()),
        ev('LenderIntentSet', 200, setArgs()),
      ]),
    ).toMatchObject({ state: 'open', termsSince: 200, cancelledAt: null });
  });

  it('counts a changed market link as a change of terms', () => {
    const link = (over: Record<string, unknown> = {}) => ({ ...setArgs(), linkKind: 0, linkMarginBps: '0', ...over });
    const t = slotTermsFrom([
      ev('LenderIntentSet', 100, setArgs()),
      ev('LenderIntentRateTermsSet', 100, link()),
      ev('LenderIntentSet', 200, setArgs()),
      ev('LenderIntentRateTermsSet', 200, link()),
      ev('LenderIntentSet', 300, setArgs()),
      ev('LenderIntentRateTermsSet', 300, link({ linkKind: 2, linkMarginBps: '-25' })),
    ]);
    expect(t).toMatchObject({ termsSince: 300, linkKind: 2, linkMarginBps: -25 });
  });

  it('leaves the start unknown when older events were left out, unless a change or a cancel shows it', () => {
    const same = [ev('LenderIntentSet', 100, setArgs()), ev('LenderIntentSet', 200, setArgs())];
    expect(slotTermsFrom(same, false)).toMatchObject({ state: 'open', minRateBps: 500, termsSince: null, lastChangedAt: 200 });
    const changed = [...same, ev('LenderIntentSet', 300, setArgs({ minRateBps: '600' }))];
    expect(slotTermsFrom(changed, false)).toMatchObject({ termsSince: 300 });
    const reopened = [...same, ev('LenderIntentCancelled', 250, setArgs()), ev('LenderIntentSet', 300, setArgs())];
    expect(slotTermsFrom(reopened, false)).toMatchObject({ termsSince: 300 });
    // A cancel ends the terms; it doesn't show when they began.
    const ended = slotTermsFrom([...same, ev('LenderIntentCancelled', 250, setArgs())], false)!;
    expect(ended).toMatchObject({ state: 'cancelled', termsSince: null, cancelledAt: 250 });
    expect(lentShareFrom(ended, { live: null, balance: null }, [], 300)).toMatchObject({ available: false, reason: 'record-too-long' });
  });

  it('is unknown with no set, or a set it cannot read', () => {
    expect(slotTermsFrom([])).toBeNull();
    expect(slotTermsFrom([ev('LenderIntentSet', 1, setArgs({ minRateBps: 'x' }))])).toBeNull();
  });
});

function loan(id: number, rate: number, principal: string, borrower: string, lender = '0xL'): ComparableCandidate {
  return { loan_id: id, init_rate_bps: rate, init_principal: principal, init_principal_unbacked: 0, init_lender: lender, init_borrower: borrower };
}

describe('compareRates', () => {
  it('states the range and the rate below which half the amount opened', () => {
    const { comparison } = compareRates(
      [
        loan(1, 400, '100', '0xb1'),
        loan(2, 500, '100', '0xb2'),
        loan(3, 600, '600', '0xb3'),
        loan(4, 700, '100', '0xb1'),
        loan(5, 800, '100', '0xb2'),
      ],
      '100',
    );
    // Total 1,000: 400 and 500 reach 200, 600 reaches 800 ≥ 500.
    expect(comparison).toEqual({
      enough: true,
      loanCount: 5,
      borrowerCount: 3,
      lowestBps: 400,
      highestBps: 800,
      halfAmountBps: 600,
    });
  });

  it('leaves out self loans, loans under the smallest fill and unknown parties', () => {
    const { comparison, excluded } = compareRates(
      [
        loan(1, 400, '100', '0xb1'),
        loan(2, 500, '100', '0xAA', '0xaa'),
        loan(3, 600, '99', '0xb3'),
        { ...loan(4, 700, '100', '0xb1'), init_borrower: null },
        { ...loan(6, 700, '100', '0xb1'), init_principal_unbacked: 1 },
      ],
      '100',
    );
    expect(excluded).toEqual({ selfLoans: 1, belowMinimumFill: 1, partiesUnknown: 1, amountUnknown: 1 });
    expect(comparison).toEqual({ enough: false });
  });

  it('shows no figure below five loans or three borrowers', () => {
    const fourLoans = [1, 2, 3, 4].map((i) => loan(i, 500, '100', `0xb${i}`));
    expect(compareRates(fourLoans, '1').comparison).toEqual({ enough: false });
    const twoBorrowers = [1, 2, 3, 4, 5].map((i) => loan(i, 500, '100', `0xb${i % 2}`));
    expect(compareRates(twoBorrowers, '1').comparison).toEqual({ enough: false });
  });
});

const TERMS: SlotTerms = {
  state: 'open',
  minRateBps: 500,
  maxDurationDays: 60,
  minFillAmount: '100',
  maxExposure: '1000',
  maxInitLtvBps: 7000,
  lendUntil: 0,
  linkKind: 0,
  linkMarginBps: 0,
  cancelledAt: null,
  termsSince: NOW - 10 * DAY,
  lastChangedAt: NOW - 10 * DAY,
};

function row(kind: string, at: number, args: Record<string, unknown>): SlotLedgerRow {
  seq += 1;
  return { kind, block_number: seq, log_index: 0, block_at: at, args_json: JSON.stringify(args) };
}
const live = (at: number, v: string) => row('SlotLedgerSet', at, { live: v });
const balance = (at: number, v: string) => row('LendingBalanceSet', at, { balance: v });
const opening = (at: number, l: string, b: string) => ({ live: live(at, l), balance: balance(at, b) });
const NONE = { live: null, balance: null };

describe('lentShareFrom', () => {
  it('weights live principal by time over the money behind the slot, capped at its exposure', () => {
    const start = NOW - 10 * DAY;
    // Days 0–5: 500 lent of 1,500 behind (capped at 1,000) → 500/1,000.
    // Days 5–10: 1,000 lent, nothing unlent → 1,000/1,000.
    const within = [live(start + 5 * DAY, '1000'), balance(start + 5 * DAY, '0')];
    const share = lentShareFrom(TERMS, opening(start - 1, '500', '1000'), within, NOW);
    expect(share).toMatchObject({ available: true, daysOfRecord: 10, shareBps: 7_500, fundedSeconds: 10 * DAY });
  });

  it('counts time with nothing behind the slot for nothing', () => {
    const start = NOW - 10 * DAY;
    const share = lentShareFrom(TERMS, opening(start, '0', '0'), [live(start + 5 * DAY, '500'), balance(start + 5 * DAY, '500')], NOW);
    expect(share).toMatchObject({ available: true, shareBps: 5_000, fundedSeconds: 5 * DAY });
    const empty = lentShareFrom(TERMS, opening(start, '0', '0'), [], NOW);
    expect(empty).toMatchObject({ available: true, shareBps: null, fundedSeconds: 0 });
  });

  it('counts the balance only as far as the slot could lend it', () => {
    const start = NOW - 10 * DAY;
    // 50 waiting is under the smallest fill of 100: only the 500 lent is behind the slot.
    expect(lentShareFrom(TERMS, opening(start, '500', '50'), [], NOW)).toMatchObject({ shareBps: 10_000 });
    expect(lentShareFrom(TERMS, opening(start, '0', '50'), [], NOW)).toMatchObject({ shareBps: null, fundedSeconds: 0 });
    expect(slotCouldLend(1000n, 100n, 950n, 500n)).toBe(0n);
    expect(slotCouldLend(1000n, 100n, 800n, 500n)).toBe(200n);
    expect(slotCouldLend(1000n, 100n, 1200n, 500n)).toBe(0n);
  });

  it('ends when the slot stopped lending', () => {
    const cancelled = { ...TERMS, state: 'cancelled' as const, cancelledAt: NOW - 5 * DAY };
    expect(lentShareFrom(cancelled, opening(NOW - 10 * DAY, '0', '500'), [], NOW)).toMatchObject({
      periodEnd: NOW - 5 * DAY,
      daysOfRecord: 5,
      shareBps: 0,
    });
    // The shortest loan is one day, so the window closes a day before lend-until.
    expect(lentSharePeriod({ ...TERMS, lendUntil: NOW - 2 * DAY }, NOW)).toMatchObject({ periodEnd: NOW - 3 * DAY });
    expect(lentSharePeriod({ ...TERMS, lendUntil: NOW + 9 * DAY }, NOW)).toMatchObject({ periodEnd: NOW });
  });

  it('says so when a record cannot be read', () => {
    const start = NOW - 10 * DAY;
    const broken = lentShareFrom(TERMS, opening(start, '0', '500'), [row('SlotLedgerSet', start + 1, {})], NOW);
    expect(broken).toMatchObject({ available: false, reason: 'unreadable-record' });
  });

  it('is unavailable without both records at the start of the period', () => {
    for (const part of [{ live: live(1, '0') }, { balance: balance(1, '0') }]) {
      expect(lentShareFrom(TERMS, { ...NONE, ...part }, [], NOW)).toMatchObject({ available: false });
    }
    expect(lentShareFrom(TERMS, NONE, [], NOW)).toMatchObject({
      available: false,
      reason: 'no-record-at-period-start',
      periodStart: NOW - 10 * DAY,
      daysOfRecord: 10,
    });
  });

  it('covers at most 30 days', () => {
    const old = { ...TERMS, termsSince: NOW - 90 * DAY };
    expect(lentShareFrom(old, NONE, [], NOW)).toMatchObject({ periodStart: NOW - 30 * DAY, daysOfRecord: 30 });
  });
});

describe('parseSlotKey', () => {
  it('needs every part well formed', () => {
    const ok = new URL(`https://i/x?owner=${OWNER}&lendingAsset=${LEND}&collateralAsset=${COLL}&slot=2`);
    expect(parseSlotKey(ok)).toEqual({ owner: OWNER, lendingAsset: LEND, collateralAsset: COLL, slot: 2 });
    for (const bad of ['slot=-1', 'slot=x', 'slot=1000', 'slot=']) {
      expect(parseSlotKey(new URL(`https://i/x?owner=${OWNER}&lendingAsset=${LEND}&collateralAsset=${COLL}&${bad}`))).toBeNull();
    }
    expect(parseSlotKey(new URL(`https://i/x?owner=0x12&lendingAsset=${LEND}&collateralAsset=${COLL}&slot=0`))).toBeNull();
  });
});

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

describe('GET /loans/slot-history', () => {
  function harness(admit = true, readTo: number | null = NOW) {
    const limiter = { limit: async () => ({ success: admit }) };
    const h = createSqliteD1(ALL_MIGRATIONS);
    const env = { DB: h.d1, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9', LENDER_WAIT_RATELIMIT: limiter } as unknown as Env;
    if (readTo !== null)
      h.db
        .prepare(`INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, 'ingested-before-time', ?, 0)`)
        .run(CHAIN_ID, readTo);
    let block = 0;
    const event = (kind: string, at: number, args: Record<string, unknown>, loanId: number | null = null) => {
      block += 1;
      h.db
        .prepare(
          `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, loan_id, args_json, block_at)
           VALUES (?, ?, 0, '0x1', ?, ?, ?, ?)`,
        )
        .run(CHAIN_ID, block, kind, loanId, JSON.stringify(args), at);
    };
    const loanRow = (id: number, rate: number, principal: string, durationDays: number, startAt: number, saleVehicle = 0, parties: [string | null, string | null] = ['0xl', '0xb']) =>
      h.db
        .prepare(
          `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower,
             principal, collateral_amount, asset_type, collateral_asset_type,
             lending_asset, collateral_asset, duration_days, token_id,
             collateral_token_id, lender_token_id, borrower_token_id,
             lender_current_owner, borrower_current_owner, interest_rate_bps,
             start_time, start_block, start_at, updated_at,
             init_rate_bps, init_duration_days, init_principal,
             init_terms_unbacked, init_principal_unbacked, is_sale_vehicle, init_lender, init_borrower)
           VALUES (?, ?, 1, 'active', '0xl', '0xb', ?, '200', 0, 0, ?, ?,
             ?, '0', '0', '1', '2', '0xl', '0xb', ?, 0, 0, ?, 0,
             ?, ?, ?, 0, 0, ?, ?, ?)`,
        )
        .run(CHAIN_ID, id, principal, LEND, COLL, durationDays, rate, startAt, rate, durationDays, principal, saleVehicle, ...parties);
    const call = async (q = `owner=${OWNER}&lendingAsset=${LEND}&collateralAsset=${COLL}&slot=0`) => {
      const res = await handleSlotHistory(new Request(`https://idx/loans/slot-history?chainId=${CHAIN_ID}&${q}`), env, NOW);
      return { status: res.status, body: (await res.json()) as Record<string, any> };
    };
    return { h, event, loanRow, call };
  }

  it('serves the terms, the comparison and the share from the ledger', async () => {
    const { h, event, loanRow, call } = harness();
    event('LenderIntentSet', NOW - 40 * DAY, setArgs());
    // Another slot of the same owner, and another owner: never read.
    event('LenderIntentSet', NOW - 40 * DAY, setArgs({ slot: 1, minRateBps: '900' }));
    event('LenderIntentSet', NOW - 40 * DAY, setArgs({ owner: LEND, minRateBps: '900' }));
    event('SlotLedgerSet', NOW - 31 * DAY, { owner: OWNER, lendingAsset: LEND, collateralAsset: COLL, slot: 0, loanId: '0', live: '0' });
    event('LendingBalanceSet', NOW - 31 * DAY, { owner: OWNER, lendingAsset: LEND, balance: '1000', openRoom: '1000' });
    event('SlotLedgerSet', NOW - 15 * DAY, { owner: OWNER, lendingAsset: LEND, collateralAsset: COLL, slot: 0, loanId: '7', live: '1000' });
    event('LendingBalanceSet', NOW - 15 * DAY, { owner: OWNER, lendingAsset: LEND, balance: '0', openRoom: '0' });
    // Another slot's figure and another asset's balance: never read.
    event('SlotLedgerSet', NOW - 14 * DAY, { owner: OWNER, lendingAsset: LEND, collateralAsset: COLL, slot: 1, loanId: '8', live: '5' });
    event('LendingBalanceSet', NOW - 14 * DAY, { owner: OWNER, lendingAsset: COLL, balance: '900', openRoom: '0' });
    const rates = [400, 500, 600, 700, 800];
    rates.forEach((r, i) => {
      loanRow(i + 1, r, '200', 30, NOW - DAY, 0, ['0xl', `0xb${i % 3}`]);
    });
    // Left out: too long a term, a sale vehicle, too old.
    loanRow(20, 100, '200', 90, NOW - DAY);
    loanRow(21, 100, '200', 30, NOW - DAY, 1);
    loanRow(22, 100, '200', 30, NOW - 31 * DAY);
    // Not confirmed: the terms of one, the amount of another.
    loanRow(23, 100, '200', 30, NOW - DAY);
    loanRow(24, 100, '200', 30, NOW - DAY);
    h.db.exec('UPDATE loans SET init_terms_unbacked = 1 WHERE loan_id = 23; UPDATE loans SET init_principal_unbacked = 1 WHERE loan_id = 24');
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(body.rates.unplaced).toEqual({ count: 1, capped: false });
    expect(body.rates.excluded).toEqual({ selfLoans: 0, belowMinimumFill: 0, partiesUnknown: 0, amountUnknown: 1 });
    expect(body.basis).toBe('past-loans-not-a-forecast');
    expect(body.terms).toMatchObject({ state: 'open', minRateBps: 500 });
    expect(body.rates.slotMinimumBps).toBe(500);
    expect(body.rates.comparison).toEqual({
      enough: true,
      loanCount: 5,
      borrowerCount: 3,
      lowestBps: 400,
      highestBps: 800,
      halfAmountBps: 600,
    });
    expect(body.lentShare).toMatchObject({ available: true, daysOfRecord: 30, shareBps: 5_000 });
  });

  it('ends every period at the time the index has read to, and says so', async () => {
    const readTo = NOW - 10 * DAY;
    const { event, call, loanRow } = harness(true, readTo);
    event('LenderIntentSet', NOW - 20 * DAY, setArgs());
    event('SlotLedgerSet', NOW - 20 * DAY, { owner: OWNER, lendingAsset: LEND, collateralAsset: COLL, slot: 0, loanId: '0', live: '0' });
    event('LendingBalanceSet', NOW - 20 * DAY, { owner: OWNER, lendingAsset: LEND, balance: '1000', openRoom: '1000' });
    event('SlotLedgerSet', NOW - 15 * DAY, { owner: OWNER, lendingAsset: LEND, collateralAsset: COLL, slot: 0, loanId: '7', live: '1000' });
    event('LendingBalanceSet', NOW - 15 * DAY, { owner: OWNER, lendingAsset: LEND, balance: '0', openRoom: '0' });
    // Five loans inside the period, and one past what the index can vouch for.
    [400, 500, 600, 700, 800].forEach((r, i) => loanRow(i + 1, r, '200', 30, readTo - DAY, 0, ['0xl', `0xb${i % 3}`]));
    loanRow(9, 100, '200', 30, readTo + DAY);
    // A change of terms past it: not used either.
    event('LenderIntentSet', readTo + DAY, setArgs({ minRateBps: '900' }));
    const { body } = await call();
    expect(body.asOf).toBe(readTo);
    expect(body.terms).toMatchObject({ minRateBps: 500, termsSince: NOW - 20 * DAY });
    // Five days unlent, five days lent: the ten unread days count for nothing.
    expect(body.lentShare).toMatchObject({ available: true, periodEnd: readTo, daysOfRecord: 10, shareBps: 5_000 });
    expect(body.rates).toMatchObject({ periodStart: readTo - 30 * DAY, periodEnd: readTo, comparison: { loanCount: 5, lowestBps: 400 } });
  });

  it('answers no figure before the index has first caught up', async () => {
    const { event, call } = harness(true, null);
    event('LenderIntentSet', NOW - 5 * DAY, setArgs());
    expect(await call()).toEqual({ status: 503, body: { error: 'index-incomplete' } });
  });

  it('states no start and no share when a slot has more terms events than it reads', async () => {
    const { event, call } = harness();
    for (let i = 0; i <= SLOT_EVENT_SCAN_CAP; i += 1) event('LenderIntentSet', NOW - 20 * DAY + i, setArgs());
    const { body } = await call();
    expect(body.terms).toMatchObject({ state: 'open', termsSince: null });
    expect(body.lentShare).toMatchObject({ available: false, reason: 'record-too-long' });
  });

  it('says the share is unavailable when the ledger holds no move of the slot', async () => {
    const { event, call } = harness();
    event('LenderIntentSet', NOW - 5 * DAY, setArgs());
    const { body } = await call();
    expect(body.lentShare).toMatchObject({ available: false, reason: 'no-record-at-period-start', daysOfRecord: 5 });
    expect(body.rates.comparison).toEqual({ enough: false });
  });

  it('is 404 for a slot the ledger has never seen, and 400 on a bad key', async () => {
    const { call } = harness();
    expect((await call()).status).toBe(404);
    expect((await call('owner=0x1&slot=0')).status).toBe(400);
  });

  it('refuses a basket slot by name, and a caller over its budget', async () => {
    const basket = await harness().call(`owner=${OWNER}&lendingAsset=${LEND}&collateralAsset=0x${'0'.repeat(40)}&slot=0`);
    expect(basket).toMatchObject({ status: 400, body: { error: 'basket-slot-not-covered' } });
    expect((await harness(false).call()).status).toBe(429);
  });

  it('reads the ledger through the owner indexes', () => {
    const { h } = harness();
    const plan = (sql: string) =>
      (h.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail).join(' ');
    const owner = `lower(json_extract(args_json, '$.owner')) = '${OWNER}'`;
    expect(
      plan(`SELECT 1 FROM activity_events WHERE chain_id = 1 AND kind IN ('LenderIntentSet', 'LenderIntentRateTermsSet', 'LenderIntentCancelled') AND ${owner} ORDER BY block_number DESC, log_index DESC`),
    ).toContain('idx_activity_slot_terms_owner');
    expect(
      plan(`SELECT 1 FROM activity_events WHERE chain_id = 1 AND kind IN ('SlotLedgerSet', 'LendingBalanceSet') AND ${owner} ORDER BY block_number DESC, log_index DESC`),
    ).toContain('idx_activity_slot_ledger_owner');
  });
});
