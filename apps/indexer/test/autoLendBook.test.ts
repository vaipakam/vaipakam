/**
 * #4147 — the Auto-lend book (migration 0140): each slot's terms, market
 * link, live principal and instant consent, and each lender's lending
 * balance, as the market ledger last stated them.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from './helpers/sqliteD1';
import {
  BOOK_SEED_CURSOR_KIND,
  BOOK_SEED_PASS_COST,
  BOOK_SEED_PROGRESS_KIND,
  bookRows,
  instantConsentLive,
  recordAutoLendBook,
  seedAutoLendBook,
  type BookDb,
  type BookLog,
} from '../src/autoLendBook';
import { handleLendBook } from '../src/lendBookRoute';
import { CURSOR_KIND } from '../src/chainIndexer';
import { INGESTED_BEFORE_TIME_KIND } from '../src/rewardLoopLedger';
import { parseLendBookAnswer } from '@vaipakam/lib/lendBookAnswer';
import type { Env } from '../src/env';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const CHAIN = 84532;
const NOW = 1_800_000_000;
const OWNER = '0x' + 'Aa'.repeat(20);
const USDC = '0x' + 'Bb'.repeat(20);
const WETH = '0x' + 'Cc'.repeat(20);

const slotArgs = (slot = 0) => ({ owner: OWNER, lendingAsset: USDC, collateralAsset: WETH, slot: BigInt(slot) });

function log(eventName: string, args: Record<string, unknown>, block: number, logIndex = 0): BookLog {
  return { eventName, args, blockNumber: BigInt(block), logIndex };
}
const terms = (block: number, o: { slot?: number; minRateBps?: number; log?: number } = {}) =>
  log(
    'LenderIntentSet',
    {
      ...slotArgs(o.slot),
      maxExposure: 5_000_000n,
      minRateBps: BigInt(o.minRateBps ?? 800),
      maxInitLtvBps: 7_000n,
      maxDurationDays: 90n,
      minFillAmount: 100n,
      requiresKeeperAuth: false,
      lendUntil: BigInt(NOW + 30 * 86_400),
      acceptsProRata: true,
    },
    block,
    o.log,
  );
const cancelled = (block: number, slot = 0) => log('LenderIntentCancelled', slotArgs(slot), block);
const link = (block: number, linkKind: number, margin: number) =>
  log('LenderIntentRateTermsSet', { ...slotArgs(), linkKind, linkMarginBps: margin, warnings: 0n }, block);
const live = (block: number, amount: bigint, logIndex = 0) =>
  log('SlotLedgerSet', { ...slotArgs(), loanId: 1n, live: amount }, block, logIndex);
const instant = (block: number, fills: boolean, logIndex = 0) =>
  log('InstantSlotSet', { ...slotArgs(), fills, renewal: false, takeover: false }, block, logIndex);
const balance = (block: number, bal: bigint, room: bigint) =>
  log('LendingBalanceSet', { owner: OWNER, lendingAsset: USDC, balance: bal, openRoom: room }, block);

const ZERO = '0x0000000000000000000000000000000000000000';
const DAI = '0x' + 'Dd'.repeat(20);
const basketSet = (
  block: number,
  o: { slot?: number; minRateBps?: number; assets?: string[]; caps?: number[]; log?: number } = {},
) =>
  log(
    'BasketSlotSet',
    {
      owner: OWNER,
      lendingAsset: USDC,
      slot: BigInt(o.slot ?? 0),
      terms: {
        maxExposure: 9_000n,
        minRateBps: BigInt(o.minRateBps ?? 700),
        maxDurationDays: 60n,
        minFillAmount: 50n,
        requiresKeeperAuth: false,
        lendUntil: 0n,
        acceptsProRata: true,
      },
      linkKind: 1,
      linkMarginBps: -25,
      warnings: 0,
      assets: o.assets ?? [WETH, DAI],
      lenderCapsBps: o.caps ?? [6_000, 4_000],
    },
    block,
    o.log,
  );
const basketCancelled = (block: number, slot = 0) =>
  log('BasketSlotCancelled', { owner: OWNER, lendingAsset: USDC, slot: BigInt(slot) }, block);

function db() {
  const h = createSqliteD1(MIGRATIONS);
  const slots = () =>
    h.db.prepare('SELECT * FROM auto_lend_slot ORDER BY slot').all() as Array<Record<string, number | string | null>>;
  const balances = () => h.db.prepare('SELECT * FROM lending_balance').all() as Array<Record<string, number | string | null>>;
  const basketAssets = () =>
    h.db
      .prepare('SELECT slot, leg_index, asset, lender_cap_bps, terms_block FROM basket_slot_assets ORDER BY slot, leg_index')
      .all() as Array<Record<string, number | string>>;
  return { h, slots, balances, basketAssets, d1: h.d1 as unknown as BookDb };
}

describe('bookRows', () => {
  it('maps each event to its group, lower-cases addresses, and keeps chain order', () => {
    const rows = bookRows([
      balance(9, 10n, 4n),
      live(7, 250n),
      terms(5),
      cancelled(8),
      link(6, 1, 150),
      instant(6, true, 1),
      log('LoanRepaid', { loanId: 1n }, 5),
    ]);
    expect(rows.terms.map((r) => [r.blockNumber, r.active, r.minRateBps])).toEqual([
      [5, 1, 800],
      [8, 0, null],
    ]);
    expect(rows.terms[0]).toMatchObject({
      owner: OWNER.toLowerCase(),
      lendingAsset: USDC.toLowerCase(),
      collateralAsset: WETH.toLowerCase(),
      maxExposure: '5000000',
      maxDurationDays: 90,
      minFill: '100',
      lendUntil: NOW + 30 * 86_400,
    });
    expect(rows.terms[1]).toMatchObject({ maxExposure: null, maxDurationDays: null, lendUntil: null });
    expect(rows.link).toMatchObject([{ linkKind: 1, linkMarginBps: 150 }]);
    expect(rows.live).toMatchObject([{ live: '250' }]);
    expect(rows.instant).toMatchObject([{ fills: 1, logIndex: 1 }]);
    expect(rows.balance).toMatchObject([{ balance: '10', openRoom: '4' }]);
  });

  it('holds a lend-until past the largest exact JS number at that number', () => {
    const big = terms(5);
    big.args.lendUntil = 2n ** 64n - 1n;
    expect(bookRows([big]).terms[0].lendUntil).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('reads the JSON shape activity_events stores (decimal strings, booleans)', () => {
    const rows = bookRows([
      log('InstantSlotSet', { owner: OWNER, lendingAsset: USDC, collateralAsset: WETH, slot: '2', fills: true }, 3),
      log('SlotLedgerSet', { owner: OWNER, lendingAsset: USDC, collateralAsset: WETH, slot: '2', loanId: '4', live: '77' }, 3, 1),
    ]);
    expect(rows.instant).toMatchObject([{ slot: 2, fills: 1 }]);
    expect(rows.live).toMatchObject([{ slot: 2, live: '77' }]);
  });
});

describe('instantConsentLive', () => {
  const r = (fills: number | null, ib: number | null, il: number | null, tb: number | null, tl: number | null) => ({
    instant_fills: fills,
    instant_block: ib,
    instant_log: il,
    terms_block: tb,
    terms_log: tl,
  });
  it('stands only when given after the current terms', () => {
    expect(instantConsentLive(r(1, 10, 0, 9, 5))).toBe(true);
    expect(instantConsentLive(r(1, 10, 3, 10, 2))).toBe(true);
    expect(instantConsentLive(r(1, 10, 2, 10, 3))).toBe(false);
    expect(instantConsentLive(r(1, 9, 0, 10, 0))).toBe(false);
    expect(instantConsentLive(r(0, 10, 0, 9, 0))).toBe(false);
    expect(instantConsentLive(r(null, null, null, 9, 0))).toBe(false);
    expect(instantConsentLive(r(1, 10, 0, null, null))).toBe(true);
  });
});

describe('recordAutoLendBook', () => {
  it('folds a scan into one slot row and one balance row', async () => {
    const t = db();
    const n = await recordAutoLendBook(
      t.d1,
      CHAIN,
      [terms(5), link(6, 1, 150), live(7, 250n), instant(8, true), balance(9, 1_000n, 600n)],
      NOW,
    );
    expect(n).toBe(5);
    const [s] = t.slots();
    expect(s).toMatchObject({
      chain_id: CHAIN,
      owner: OWNER.toLowerCase(),
      active: 1,
      max_exposure: '5000000',
      min_rate_bps: 800,
      link_kind: 1,
      link_margin_bps: 150,
      live: '250',
      instant_fills: 1,
      terms_block: 5,
      instant_block: 8,
      last_event_block: 8,
    });
    expect(instantConsentLive(s as never)).toBe(true);
    expect(t.balances()).toMatchObject([{ balance: '1000', open_room: '600', block_number: 9 }]);
  });

  it('writes nothing for a scan with no book events', async () => {
    const t = db();
    expect(await recordAutoLendBook(t.d1, CHAIN, [log('LoanRepaid', {}, 4)], NOW)).toBe(0);
    expect(t.slots()).toHaveLength(0);
  });

  it('never puts an older state back: each group keeps its own latest event', async () => {
    const t = db();
    await recordAutoLendBook(t.d1, CHAIN, [terms(10, { minRateBps: 900 }), live(12, 300n), balance(12, 50n, 20n)], NOW);
    // A re-scan delivers older events of every group, and a newer link.
    await recordAutoLendBook(t.d1, CHAIN, [terms(8, { minRateBps: 500 }), live(11, 100n), link(13, 2, 25), balance(11, 1n, 1n)], NOW);
    const [s] = t.slots();
    expect(s).toMatchObject({ min_rate_bps: 900, terms_block: 10, live: '300', live_block: 12, link_kind: 2, link_block: 13 });
    expect(t.balances()).toMatchObject([{ balance: '50', block_number: 12 }]);
    // Same block: the later log index wins, the earlier does not.
    await recordAutoLendBook(t.d1, CHAIN, [live(12, 999n, 3)], NOW);
    await recordAutoLendBook(t.d1, CHAIN, [live(12, 1n, 1)], NOW);
    expect(t.slots()[0]).toMatchObject({ live: '999', live_log: 3 });
  });

  it('a cancel ends the slot and keeps its last live figure; new terms clear the instant consent', async () => {
    const t = db();
    await recordAutoLendBook(t.d1, CHAIN, [terms(5), instant(6, true), live(6, 40n, 1)], NOW);
    expect(instantConsentLive(t.slots()[0] as never)).toBe(true);
    await recordAutoLendBook(t.d1, CHAIN, [terms(7, { minRateBps: 1_000 })], NOW);
    expect(instantConsentLive(t.slots()[0] as never)).toBe(false);
    await recordAutoLendBook(t.d1, CHAIN, [cancelled(9)], NOW);
    expect(t.slots()[0]).toMatchObject({ active: 0, max_exposure: null, min_rate_bps: null, live: '40' });
  });

  it('keeps slots of one owner and pair apart', async () => {
    const t = db();
    await recordAutoLendBook(t.d1, CHAIN, [terms(5, { slot: 0 }), terms(5, { slot: 1, log: 1, minRateBps: 1_200 })], NOW);
    expect(t.slots().map((s) => [s.slot, s.min_rate_bps])).toEqual([
      [0, 800],
      [1, 1_200],
    ]);
  });
});

describe('basket slots (#4537)', () => {
  it('keys a basket slot under the zero address, with its link and accepted assets from the one event', async () => {
    const t = db();
    expect(await recordAutoLendBook(t.d1, CHAIN, [basketSet(5)], NOW)).toBe(1);
    expect(t.slots()).toMatchObject([
      {
        collateral_asset: ZERO,
        active: 1,
        max_exposure: '9000',
        min_rate_bps: 700,
        max_duration_days: 60,
        min_fill: '50',
        link_kind: 1,
        link_margin_bps: -25,
        terms_block: 5,
      },
    ]);
    expect(t.basketAssets()).toEqual([
      { slot: 0, leg_index: 0, asset: WETH.toLowerCase(), lender_cap_bps: 6_000, terms_block: 5 },
      { slot: 0, leg_index: 1, asset: DAI.toLowerCase(), lender_cap_bps: 4_000, terms_block: 5 },
    ]);
  });

  it('replaces the accepted assets whole on a later set, and never takes back an older one', async () => {
    const t = db();
    await recordAutoLendBook(t.d1, CHAIN, [basketSet(5, { assets: [WETH, DAI, USDC], caps: [5_000, 3_000, 2_000] })], NOW);
    await recordAutoLendBook(t.d1, CHAIN, [basketSet(8, { assets: [DAI, WETH], caps: [7_000, 1_000] })], NOW);
    expect(t.basketAssets().map((r) => [r.asset, r.lender_cap_bps, r.terms_block])).toEqual([
      [DAI.toLowerCase(), 7_000, 8],
      [WETH.toLowerCase(), 1_000, 8],
    ]);
    // An older set replayed late (a re-scan) changes neither the terms nor the list.
    await recordAutoLendBook(t.d1, CHAIN, [basketSet(6, { minRateBps: 100, assets: [USDC, WETH, DAI], caps: [1, 1, 1] })], NOW);
    expect(t.slots()[0]).toMatchObject({ min_rate_bps: 700, terms_block: 8 });
    expect(t.basketAssets()).toHaveLength(2);
    expect(t.basketAssets().every((r) => r.terms_block === 8)).toBe(true);
  });

  it('a cancel ends the slot and removes its accepted assets; a set and cancel in one scan leave none', async () => {
    const t = db();
    await recordAutoLendBook(t.d1, CHAIN, [basketSet(5)], NOW);
    await recordAutoLendBook(t.d1, CHAIN, [basketCancelled(7)], NOW);
    expect(t.slots()[0]).toMatchObject({ active: 0, collateral_asset: ZERO, max_exposure: null });
    expect(t.basketAssets()).toHaveLength(0);
    await recordAutoLendBook(t.d1, CHAIN, [basketSet(9, { slot: 1 }), basketCancelled(10, 1)], NOW);
    expect(t.basketAssets()).toHaveLength(0);
    // A set after the cancel opens the slot again with its new list.
    await recordAutoLendBook(t.d1, CHAIN, [basketSet(11, { slot: 1, assets: [WETH, USDC], caps: [10_000, 500] })], NOW);
    expect(t.basketAssets().map((r) => [r.slot, r.asset])).toEqual([
      [1, WETH.toLowerCase()],
      [1, USDC.toLowerCase()],
    ]);
  });

  it('keeps a basket slot apart from a pair slot of the same number on the same lending asset', async () => {
    const t = db();
    await recordAutoLendBook(t.d1, CHAIN, [terms(5), basketSet(5, { log: 1 })], NOW);
    const rows = t.slots().map((s) => [s.collateral_asset, s.min_rate_bps]);
    expect(rows).toEqual(
      expect.arrayContaining([
        [WETH.toLowerCase(), 800],
        [ZERO, 700],
      ]),
    );
    expect(rows).toHaveLength(2);
  });
});

describe('seedAutoLendBook', () => {
  const record = (t: ReturnType<typeof db>, rows: Array<[block: number, logIndex: number, kind: string, args: object]>) => {
    const act = t.h.db.prepare(
      `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, args_json, block_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const [block, logIndex, kind, args] of rows) {
      act.run(CHAIN, block, logIndex, `0x${block.toString(16)}${logIndex}`, kind, JSON.stringify(args), NOW);
    }
  };
  // As activity_events stores args: every bigint, nested ones included, as a string.
  const asJson = (a: Record<string, unknown>) =>
    JSON.parse(JSON.stringify(a, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))) as object;
  const seedDb = (t: ReturnType<typeof db>) => t.h.d1 as unknown as Parameters<typeof seedAutoLendBook>[0];
  const mark = (t: ReturnType<typeof db>, kind: string) =>
    (t.h.db.prepare('SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?').get(CHAIN, kind) as
      | { last_block: number }
      | undefined)?.last_block;

  it('replays the recorded history up to the cursor once, under the same write rule', async () => {
    const t = db();
    record(t, [
      [5, 0, 'LenderIntentSet', asJson(terms(5).args)],
      [6, 0, 'InstantSlotSet', asJson(instant(6, true).args)],
      [7, 0, 'SlotLedgerSet', asJson(live(7, 80n).args)],
      [8, 0, 'LendingBalanceSet', asJson(balance(8, 500n, 300n).args)],
      [8, 1, 'LoanRepaid', { loanId: '1' }],
      [2_000, 0, 'SlotLedgerSet', asJson(live(2_000, 1n).args)],
    ]);
    // The live hook already wrote a LATER live figure: the seed never puts the older back.
    await recordAutoLendBook(t.d1, CHAIN, [live(1_500, 120n)], NOW);
    expect(await seedAutoLendBook(seedDb(t), CHAIN, 1_000, NOW)).toEqual({ state: 'done', replayed: 4 });
    expect(mark(t, BOOK_SEED_CURSOR_KIND)).toBe(1_000);
    expect(await seedAutoLendBook(seedDb(t), CHAIN, 1_000, NOW)).toEqual({ state: 'seeded' });
    const [s] = t.slots();
    expect(s).toMatchObject({ active: 1, min_rate_bps: 800, live: '120', live_block: 1_500, instant_fills: 1 });
    expect(instantConsentLive(s as never)).toBe(true);
    expect(t.balances()).toMatchObject([{ balance: '500', open_room: '300' }]);
  });

  it('runs in bounded steps that give back a block a page ends inside, and marks only at the end', async () => {
    const t = db();
    const rows: Array<[number, number, string, object]> = [];
    for (let b = 1; b <= 499; b++) rows.push([b, 0, 'SlotLedgerSet', asJson(live(b, BigInt(b)).args)]);
    rows.push([500, 0, 'SlotLedgerSet', asJson(live(500, 500n).args)], [500, 1, 'SlotLedgerSet', asJson(live(500, 501n, 1).args)]);
    record(t, rows);
    let prepared = 0;
    const d1 = new Proxy(t.h.d1, {
      get(target, prop, recv) {
        if (prop === 'prepare') {
          return (sql: string) => {
            prepared++;
            return (target as unknown as { prepare: (q: string) => unknown }).prepare(sql);
          };
        }
        const v = Reflect.get(target, prop, recv);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as unknown as Parameters<typeof seedAutoLendBook>[0];
    expect(await seedAutoLendBook(d1, CHAIN, 1_000, NOW)).toEqual({ state: 'progress', replayed: 499, through: 499 });
    expect(prepared).toBeLessThanOrEqual(BOOK_SEED_PASS_COST.d1Queries);
    expect(mark(t, BOOK_SEED_PROGRESS_KIND)).toBe(499);
    expect(mark(t, BOOK_SEED_CURSOR_KIND)).toBeUndefined();
    expect(t.slots()[0]).toMatchObject({ live: '499' });
    prepared = 0;
    expect(await seedAutoLendBook(d1, CHAIN, 1_000, NOW)).toEqual({ state: 'done', replayed: 2 });
    expect(prepared).toBeLessThanOrEqual(BOOK_SEED_PASS_COST.d1Queries);
    expect(mark(t, BOOK_SEED_PROGRESS_KIND)).toBeUndefined();
    expect(t.slots()[0]).toMatchObject({ live: '501', live_log: 1 });
  });

  it('stays inside its stated cost when a page carries every kind of book event', async () => {
    const t = db();
    // Block 5 alone fills more than a page with every group, a basket set included (the
    // whole-block read path); block 6 carries all again and ends the seed (the mark and the
    // progress delete).
    const mixed = (b: number, from: number) =>
      [terms(b), link(b, 1, 50), live(b, 7n), instant(b, true), balance(b, 9n, 9n), basketSet(b)].map(
        (l, i) => [b, from + i, l.eventName, asJson(l.args)] as [number, number, string, object],
      );
    const rows: Array<[number, number, string, object]> = [];
    for (let k = 0; k < 101; k++) rows.push(...mixed(5, k * 6));
    rows.push(...mixed(6, 0));
    record(t, rows);
    let prepared = 0;
    const d1 = new Proxy(t.h.d1, {
      get(target, prop, recv) {
        if (prop === 'prepare') {
          return (sql: string) => {
            prepared++;
            return (target as unknown as { prepare: (q: string) => unknown }).prepare(sql);
          };
        }
        const v = Reflect.get(target, prop, recv);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as unknown as Parameters<typeof seedAutoLendBook>[0];
    expect(await seedAutoLendBook(d1, CHAIN, 1_000, NOW)).toEqual({ state: 'progress', replayed: 606, through: 5 });
    expect(prepared).toBe(BOOK_SEED_PASS_COST.d1Queries);
    prepared = 0;
    expect(await seedAutoLendBook(d1, CHAIN, 1_000, NOW)).toEqual({ state: 'done', replayed: 6 });
    expect(prepared).toBe(BOOK_SEED_PASS_COST.d1Queries);
    expect(mark(t, BOOK_SEED_CURSOR_KIND)).toBe(1_000);
  });

  it('reads a page lying wholly inside one block in full', async () => {
    const t = db();
    const rows: Array<[number, number, string, object]> = [];
    for (let l = 0; l < 501; l++) rows.push([5, l, 'SlotLedgerSet', asJson(live(5, BigInt(l), l).args)]);
    rows.push([6, 0, 'LendingBalanceSet', asJson(balance(6, 9n, 9n).args)]);
    record(t, rows);
    expect(await seedAutoLendBook(seedDb(t), CHAIN, 1_000, NOW)).toEqual({ state: 'progress', replayed: 501, through: 5 });
    expect(t.slots()[0]).toMatchObject({ live: '500' });
    expect(await seedAutoLendBook(seedDb(t), CHAIN, 1_000, NOW)).toEqual({ state: 'done', replayed: 1 });
  });
});

describe('GET /market/lend-book', () => {
  const OPEN = { limit: async () => ({ success: true }) };
  const url = (lending = USDC, collateral = WETH) =>
    `https://x/market/lend-book?chainId=${CHAIN}&lendingAsset=${lending}&collateralAsset=${collateral}`;
  const setup = (seeded = true) => {
    const t = db();
    const ins = t.h.db.prepare('INSERT OR REPLACE INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, ?, ?, ?)');
    const now = Math.floor(Date.now() / 1000);
    ins.run(CHAIN, CURSOR_KIND, 1_000, now);
    ins.run(CHAIN, INGESTED_BEFORE_TIME_KIND, now, now);
    if (seeded) ins.run(CHAIN, BOOK_SEED_CURSOR_KIND, 1_000, now);
    const env = { DB: t.h.d1, LENDER_WAIT_RATELIMIT: OPEN, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
    return { ...t, env };
  };
  const slotTerms = (block: number, o: { owner?: string; slot?: number; minRateBps?: number; maxExposure?: bigint; maxDurationDays?: number }) =>
    log(
      'LenderIntentSet',
      {
        owner: o.owner ?? OWNER,
        lendingAsset: USDC,
        collateralAsset: WETH,
        slot: BigInt(o.slot ?? 0),
        maxExposure: o.maxExposure ?? 1_000n,
        minRateBps: BigInt(o.minRateBps ?? 800),
        maxInitLtvBps: 7_000n,
        maxDurationDays: BigInt(o.maxDurationDays ?? 30),
        minFillAmount: 10n,
        requiresKeeperAuth: false,
        lendUntil: 0n,
        acceptsProRata: true,
      },
      block,
    );

  it('reallocates shared funds at an exact term within one range', async () => {
    const t = setup();
    await recordAutoLendBook(t.d1, CHAIN, [
      slotTerms(5, { slot: 0, minRateBps: 300, maxDurationDays: 10 }),
      slotTerms(6, { slot: 1, minRateBps: 400, maxDurationDays: 21 }),
      balance(7, 800n, 800n),
    ], NOW);
    const read = (days: string) => handleLendBook(new Request(url() + '&termDays=' + days), t.env);
    for (const days of ['0', '8.5', '366', '1&termDays=2']) expect((await read(days)).status).toBe(400);
    for (const [days, rateBps] of [['10', 300], ['11', 400], ['21', 400]] as const) {
      const result = await (await read(days)).json();
      expect(result).toMatchObject({ termDays: Number(days), total: '800', lenders: 1, levels: [{ rateBps, amount: '800' }] });
      expect(JSON.stringify(result)).not.toContain(OWNER);
    }
    expect(await (await read('22')).json()).toMatchObject({ total: '0', lenders: 0, levels: [] });
  });

  it('answers 503 until the book is seeded', async () => {
    const t = setup(false);
    const res = await handleLendBook(new Request(url()), t.env);
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe('lend-book-building');
  });

  it('holds the answer back while a row holds an event past the scan cursor', async () => {
    const t = setup();
    // A pass wrote block 1_500's events but has not moved its cursor (1_000) yet.
    await recordAutoLendBook(t.d1, CHAIN, [slotTerms(1_500, { minRateBps: 700 })], NOW);
    const held = await handleLendBook(new Request(url()), t.env);
    expect(held.status).toBe(503);
    expect(((await held.json()) as { error: string }).error).toBe('lend-book-catching-up');
    t.h.db.prepare('UPDATE indexer_cursor SET last_block = ? WHERE chain_id = ? AND kind = ?').run(1_500, CHAIN, CURSOR_KIND);
    const res = await handleLendBook(new Request(url()), t.env);
    expect(res.status).toBe(200);
    const a = parseLendBookAnswer(await res.json(), { chainId: CHAIN, lendingAsset: USDC, collateralAsset: WETH });
    expect(a.asOf.block).toBe(1_500);
  });

  it('holds the answer back while an open offer was recorded from a read with no known block', async () => {
    const t = setup();
    const now = Math.floor(Date.now() / 1000);
    const lc = (x: string) => x.toLowerCase();
    t.h.db
      .prepare(
        `INSERT INTO offers (chain_id, offer_id, creator, offer_type, lending_asset, collateral_asset,
           asset_type, collateral_asset_type, amount, amount_max, amount_filled, interest_rate_bps, collateral_amount,
           duration_days, first_seen_block, first_seen_at, updated_at, created_at, status, expires_at, link_kind)
         VALUES (?, 1, ?, 0, ?, ?, 0, 0, '100', '100', '0', 600, '200', 5, 1, ?, ?, ?, 'active', 0, 0)`,
      )
      .run(CHAIN, OWNER, lc(USDC), lc(WETH), now, now, now);
    const held = await handleLendBook(new Request(url()), t.env);
    expect(held.status).toBe(503);
    expect(((await held.json()) as { error: string }).error).toBe('lend-book-offer-unplaced');
    // A pinned read (or a later event) places it at a scanned block.
    t.h.db.prepare('UPDATE offers SET last_event_block = 900 WHERE offer_id = 1').run();
    expect((await handleLendBook(new Request(url()), t.env)).status).toBe(200);
  });

  it('states each range, counts an owner balance once, and names no lender', async () => {
    const t = setup();
    const other = '0x' + 'dd'.repeat(20);
    await recordAutoLendBook(
      t.d1,
      CHAIN,
      [
        slotTerms(5, { slot: 0, minRateBps: 700 }),
        slotTerms(5, { slot: 1, minRateBps: 900, maxDurationDays: 200 }),
        slotTerms(6, { owner: other, minRateBps: 900, maxExposure: 300n }),
        log('InstantSlotSet', { owner: other, lendingAsset: USDC, collateralAsset: WETH, slot: 0n, fills: true }, 7),
        log('SlotLedgerSet', { owner: OWNER, lendingAsset: USDC, collateralAsset: WETH, slot: 0n, loanId: 1n, live: 400n }, 8),
        balance(9, 1_000n, 1_600n),
        log('LendingBalanceSet', { owner: other, lendingAsset: USDC, balance: 5_000n, openRoom: 300n }, 9, 1),
        cancelled(10, 5),
      ],
      NOW,
    );
    const res = await handleLendBook(new Request(url()), t.env);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text.toLowerCase()).not.toContain(OWNER.toLowerCase().slice(2));
    expect(text).not.toContain(other.slice(2));
    const a = parseLendBookAnswer(JSON.parse(text), { chainId: CHAIN, lendingAsset: USDC, collateralAsset: WETH });
    expect(a.asOf.block).toBe(1_000);
    expect(a.indexBehind).toBe(false);
    if (a.autoLend.state !== 'shown') throw new Error('auto-lend not shown');
    expect(a.autoLend.activeSlots).toBe(3);
    const ranges = a.autoLend.ranges;
    const r1 = ranges[0]!;
    // Owner: slot 0 has 600 of room and takes 600 of 1000; slot 1 takes the 400 left.
    expect(r1.levels.map((l) => [l.rateBps, l.amount, l.slots, l.instantAmount])).toEqual([
      [700, '600', 1, '0'],
      [900, '700', 2, '300'],
    ]);
    expect(r1).toMatchObject({ total: '1300', lenders: 2 });
    // Only the 200-day slot serves 31 days and longer; it then takes the owner's whole balance.
    expect(ranges.map((r) => r.total)).toEqual(['1300', '1300', '1000', '1000', '1000', '0']);
    expect(ranges[3]!.levels[0]).toMatchObject({ rateBps: 900, longestMinDays: 200, longestMaxDays: 200 });
  });

  it('states open on-book and signed lender offers apart, each at its own term', async () => {
    const t = setup();
    const now = Math.floor(Date.now() / 1000);
    const offer = t.h.db.prepare(
      `INSERT INTO offers (chain_id, offer_id, creator, offer_type, lending_asset, collateral_asset,
         asset_type, collateral_asset_type, amount, amount_max, amount_filled, interest_rate_bps, collateral_amount,
         duration_days, first_seen_block, first_seen_at, updated_at, created_at, status, expires_at, is_sale_vehicle,
         last_event_block)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0, '100', ?, ?, ?, '200', ?, 1, ?, ?, ?, ?, ?, ?, 1)`,
    );
    const lc = (a: string) => a.toLowerCase();
    // [id, type, amountMax, filled, rate, days, status, expiresAt, saleVehicle]
    const rows: Array<[number, number, string, string, number, number, string, number, number]> = [
      [1, 0, '1000', '250', 600, 5, 'active', 0, 0],
      [2, 0, '500', '0', 600, 30, 'active', now + 3_600, 0],
      [3, 0, '500', '0', 500, 30, 'active', now - 10, 0], // expired
      [4, 1, '500', '0', 500, 30, 'active', 0, 0], // a borrower offer
      [5, 0, '500', '0', 500, 30, 'cancelled', 0, 0],
      [6, 0, '500', '0', 500, 30, 'active', 0, 1], // a sale vehicle
    ];
    for (const [id, type, max, filled, rate, days, status, exp, sale] of rows) {
      offer.run(CHAIN, id, OWNER, type, lc(USDC), lc(WETH), max, filled, rate, days, now, now, now, status, exp, sale);
    }
    const signed = t.h.db.prepare(
      `INSERT INTO signed_offers (chain_id, order_hash, signer, order_json, signature, offer_type,
         lending_asset, collateral_asset, duration_days, asset_type, collateral_asset_type,
         interest_rate_bps, interest_rate_bps_max, amount, amount_max, collateral_amount,
         collateral_amount_max, fill_mode, expires_at, deadline, nonce, status, created_at, updated_at, filled_amount, min_term_days)
       VALUES (?, ?, ?, '{"collateralAssetIlliquid":false}', '0x', 0, ?, ?, ?, 0, 0, ?, 0, ?, ?, '1', '0', 0, 0, ?, '0', ?, ?, ?, ?, 1)`,
    );
    signed.run(CHAIN, '0x' + '01'.repeat(32), OWNER, lc(USDC), lc(WETH), 400, 700, '300', '0', 0, 'active', now, now, '100');
    signed.run(CHAIN, '0x' + '02'.repeat(32), OWNER, lc(USDC), lc(WETH), 3, 700, '10', '90', 0, 'active', now, now, '0');
    signed.run(CHAIN, '0x' + '03'.repeat(32), OWNER, lc(USDC), lc(WETH), 3, 650, '10', '90', now - 1, 'active', now, now, '0');
    const res = await handleLendBook(new Request(url()), t.env);
    const a = parseLendBookAnswer(await res.json(), { chainId: CHAIN, lendingAsset: USDC, collateralAsset: WETH });
    if (a.offers.state !== 'shown' || a.signed.state !== 'shown') throw new Error('offers not shown');
    expect(a.offers.count).toBe(2);
    expect(a.offers.ranges.map((r) => r.total)).toEqual(['750', '500', '0', '0', '0', '0']);
    expect(a.signed.count).toBe(2);
    expect(a.signed.ranges.map((r) => r.total)).toEqual(['90', '0', '0', '0', '0', '200']);
    expect(a.autoLend).toEqual({ state: 'shown', activeSlots: 0, ranges: expect.any(Array) });
  });

  it('reads a linked offer, and one whose link is not recorded, as at least its floor', async () => {
    const t = setup();
    const now = Math.floor(Date.now() / 1000);
    const lc = (a: string) => a.toLowerCase();
    const offer = t.h.db.prepare(
      `INSERT INTO offers (chain_id, offer_id, creator, offer_type, lending_asset, collateral_asset,
         asset_type, collateral_asset_type, amount, amount_max, amount_filled, interest_rate_bps, collateral_amount,
         duration_days, first_seen_block, first_seen_at, updated_at, created_at, status, expires_at, is_sale_vehicle, link_kind,
         last_event_block)
       VALUES (?, ?, ?, 0, ?, ?, 0, 0, '100', ?, '0', 600, '200', 5, 1, ?, ?, ?, 'active', 0, 0, ?, 1)`,
    );
    offer.run(CHAIN, 1, OWNER, lc(USDC), lc(WETH), '100', now, now, now, 0); // fixed
    offer.run(CHAIN, 2, OWNER, lc(USDC), lc(WETH), '40', now, now, now, 2); // linked
    offer.run(CHAIN, 3, OWNER, lc(USDC), lc(WETH), '7', now, now, now, null); // not recorded
    const signed = t.h.db.prepare(
      `INSERT INTO signed_offers (chain_id, order_hash, signer, order_json, signature, offer_type,
         lending_asset, collateral_asset, duration_days, asset_type, collateral_asset_type,
         interest_rate_bps, interest_rate_bps_max, amount, amount_max, collateral_amount,
         collateral_amount_max, fill_mode, expires_at, deadline, nonce, status, created_at, updated_at, filled_amount, min_term_days)
       VALUES (?, ?, ?, ?, '0x', 0, ?, ?, 5, 0, 0, 600, 0, ?, '0', '1', '0', 0, 0, 0, '0', 'active', ?, ?, '0', 1)`,
    );
    signed.run(CHAIN, '0x' + '01'.repeat(32), OWNER, '{"linkKind":"0","collateralAssetIlliquid":false}', lc(USDC), lc(WETH), '30', now, now);
    signed.run(CHAIN, '0x' + '02'.repeat(32), OWNER, '{"linkKind":"1","collateralAssetIlliquid":false}', lc(USDC), lc(WETH), '20', now, now);
    signed.run(CHAIN, '0x' + '03'.repeat(32), OWNER, '{"collateralAssetIlliquid":false}', lc(USDC), lc(WETH), '5', now, now);
    const res = await handleLendBook(new Request(url()), t.env);
    const a = parseLendBookAnswer(await res.json(), { chainId: CHAIN, lendingAsset: USDC, collateralAsset: WETH });
    if (a.offers.state !== 'shown' || a.signed.state !== 'shown') throw new Error('offers not shown');
    expect(a.offers.ranges[0]!.levels).toEqual([
      { rateBps: 600, atLeast: false, amount: '100', count: 1 },
      { rateBps: 600, atLeast: true, amount: '47', count: 2 },
    ]);
    expect(a.signed.ranges[0]!.levels).toEqual([
      { rateBps: 600, atLeast: false, amount: '30', count: 1 },
      { rateBps: 600, atLeast: true, amount: '25', count: 2 },
    ]);
  });

  it('states the signed source as not shown while a reorg re-read of its orders is pending', async () => {
    const t = setup();
    const now = Math.floor(Date.now() / 1000);
    const lc = (a: string) => a.toLowerCase();
    const signed = t.h.db.prepare(
      `INSERT INTO signed_offers (chain_id, order_hash, signer, order_json, signature, offer_type,
         lending_asset, collateral_asset, duration_days, asset_type, collateral_asset_type,
         interest_rate_bps, interest_rate_bps_max, amount, amount_max, collateral_amount,
         collateral_amount_max, fill_mode, expires_at, deadline, nonce, status, created_at, updated_at, filled_amount,
         replay_pending_through, min_term_days)
       VALUES (?, ?, ?, '{"collateralAssetIlliquid":false}', '0x', 0, ?, ?, 5, 0, 0, 600, 0, '50', '0', '1', '0', 0, ?, 0, '0', 'active', ?, ?, '0', ?, 1)`,
    );
    signed.run(CHAIN, '0x' + '01'.repeat(32), OWNER, lc(USDC), lc(WETH), 0, now, now, null);
    // Kept by a reorg rebuild, its fills and cancellations not re-read yet.
    signed.run(CHAIN, '0x' + '02'.repeat(32), OWNER, lc(USDC), lc(WETH), 0, now, now, 900);
    // Expired: a pending re-read of it changes nothing the view could show.
    signed.run(CHAIN, '0x' + '03'.repeat(32), OWNER, lc(USDC), lc(WETH), now - 5, now, now, 900);
    const res = await handleLendBook(new Request(url()), t.env);
    expect(res.status).toBe(200);
    const a = parseLendBookAnswer(await res.json());
    expect(a.signed).toEqual({ state: 'replay-pending', count: 1 });
    expect(a.offers.state).toBe('shown');
    t.h.db.prepare('UPDATE signed_offers SET replay_pending_through = NULL').run();
    const after = parseLendBookAnswer(await (await handleLendBook(new Request(url()), t.env)).json());
    expect(after.signed.state === 'shown' && after.signed.count).toBe(2);
  });

  it('holds the answer back while a signed order carries a fill read past the scan cursor', async () => {
    const t = setup();
    const now = Math.floor(Date.now() / 1000);
    const lc = (a: string) => a.toLowerCase();
    // Posted after a fill: the POST read the fill at block 1_100, beyond the
    // cursor (1_000), and names that block (signedOfferRoutes' pinned gate).
    t.h.db
      .prepare(
        `INSERT INTO signed_offers (chain_id, order_hash, signer, order_json, signature, offer_type,
           lending_asset, collateral_asset, duration_days, asset_type, collateral_asset_type,
           interest_rate_bps, interest_rate_bps_max, amount, amount_max, collateral_amount,
           collateral_amount_max, fill_mode, expires_at, deadline, nonce, status, created_at, updated_at, filled_amount,
           last_event_block, min_term_days)
         VALUES (?, ?, ?, '{"collateralAssetIlliquid":false}', '0x', 0, ?, ?, 5, 0, 0, 600, 0, '50', '100', '1', '2', 0, 0, 0, '0', 'active', ?, ?, '30', 1100, 1)`,
      )
      .run(CHAIN, '0x' + '04'.repeat(32), OWNER, lc(USDC), lc(WETH), now, now);
    // While it is not in the book yet, it holds nothing back.
    t.h.db.prepare('UPDATE signed_offers SET public_from = NULL').run();
    expect((await handleLendBook(new Request(url()), t.env)).status).toBe(200);
    t.h.db.prepare('UPDATE signed_offers SET public_from = 0').run();
    const held = await handleLendBook(new Request(url()), t.env);
    expect(held.status).toBe(503);
    expect(((await held.json()) as { error: string }).error).toBe('lend-book-catching-up');
    t.h.db.prepare('UPDATE indexer_cursor SET last_block = ? WHERE chain_id = ? AND kind = ?').run(1_100, CHAIN, CURSOR_KIND);
    const a = parseLendBookAnswer(await (await handleLendBook(new Request(url()), t.env)).json());
    expect(a.signed.state === 'shown' && a.signed.count).toBe(1);
  });

  it('refuses a malformed pair and a spent caller budget', async () => {
    const t = setup();
    expect((await handleLendBook(new Request(url('0x12')), t.env)).status).toBe(400);
    // The zero address keys basket slots, never a pair (#4537).
    const basket = await handleLendBook(new Request(url(USDC, ZERO)), t.env);
    expect(basket.status).toBe(400);
    expect(await basket.json()).toMatchObject({ error: 'basket-slots-not-a-pair' });
    const spent = { ...t.env, LENDER_WAIT_RATELIMIT: { limit: async () => ({ success: false }) } } as unknown as Env;
    expect((await handleLendBook(new Request(url()), spent)).status).toBe(429);
  });
});
