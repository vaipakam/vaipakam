/**
 * #4145 part 1 — how long lender offers took to fill, per pair: the pure rule,
 * then the pass and the read against the migrated schema, every answer run
 * through the shared parser the app uses.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { createSqliteD1 } from './helpers/sqliteD1';
import { DAY, MIN_POSTED, nearestRank, outcomeOf, waitFigures, type WaitOffer } from '../src/lenderWait';
import {
  handleLenderWait,
  lenderWaitAnswerOf,
  refreshLenderWaitForChain,
  INDEX_STALE_AFTER_SEC,
} from '../src/lenderWaitRoutes';
import {
  LenderWaitAnswerError,
  parseLenderWaitAnswer,
  type LenderWaitAnswer,
} from '@vaipakam/lib/lenderWaitAnswer';
import type { Env } from '../src/env';

const NOW = 1_800_000_000;
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
const USDC = addr(0xc1);
const WETH = addr(0xe1);

function offer(over: Partial<WaitOffer> = {}): WaitOffer {
  return {
    lendingAsset: USDC,
    collateralAsset: WETH,
    creator: addr(1),
    postedAt: NOW - 5 * DAY,
    firstFillAt: null,
    firstFillBorrower: null,
    cancelledAt: null,
    expiresAt: null,
    madeAtFill: false,
    ...over,
  };
}

describe('lender wait: the rule', () => {
  it('reads an outcome in precedence: filled, cancelled, expired, open', () => {
    expect(outcomeOf(offer({ firstFillAt: NOW - DAY, cancelledAt: NOW - 2 * DAY }), NOW)).toBe('filled');
    expect(outcomeOf(offer({ cancelledAt: NOW - DAY, expiresAt: NOW - 2 * DAY }), NOW)).toBe('cancelled');
    expect(outcomeOf(offer({ expiresAt: NOW - DAY }), NOW)).toBe('expired');
    expect(outcomeOf(offer({ expiresAt: NOW + DAY }), NOW)).toBe('open');
    // A fill after the moment computed for is not a fill yet.
    expect(outcomeOf(offer({ firstFillAt: NOW + 1 }), NOW)).toBe('open');
  });

  it('takes nearest-rank quantiles, never an interpolated figure', () => {
    expect(nearestRank([], 0.5)).toBeNull();
    expect(nearestRank([10, 20, 30, 40], 0.5)).toBe(20);
    expect(nearestRank([10, 20, 30, 40], 0.25)).toBe(10);
    expect(nearestRank([10, 20, 30, 40], 0.75)).toBe(30);
    expect(nearestRank([7], 0.25)).toBe(7);
  });

  it('withholds the times below the minimum and states the counts', () => {
    const offers = Array.from({ length: MIN_POSTED - 1 }, (_, i) =>
      offer({ creator: addr(10 + i), firstFillAt: NOW - 4 * DAY, firstFillBorrower: addr(500 + i) }),
    );
    const [f] = waitFigures(offers, 30, NOW);
    expect(f).toMatchObject({ state: 'withheld', reason: 'not-enough-activity', posted: 9, filled: 9 });
    expect(f!.medianSec).toBeNull();
  });

  it('counts each outcome, leaves out one-address and made-at-fill offers, and windows by posting time', () => {
    const offers: WaitOffer[] = [];
    // 8 filled after 1..8 hours, 1 cancelled, 1 expired, 1 open: 11 counted.
    for (let i = 1; i <= 8; i++) {
      offers.push(offer({ creator: addr(10 + i), firstFillAt: NOW - 5 * DAY + i * 3600, firstFillBorrower: addr(500 + i) }));
    }
    offers.push(offer({ creator: addr(30), cancelledAt: NOW - DAY }));
    offers.push(offer({ creator: addr(31), expiresAt: NOW - DAY }));
    offers.push(offer({ creator: addr(30) }));
    // Left out: the poster took its own first fill; one made at the fill;
    // one posted before the 30-day window.
    offers.push(offer({ creator: addr(40), firstFillAt: NOW - 4 * DAY, firstFillBorrower: addr(40) }));
    offers.push(offer({ creator: addr(41), firstFillAt: NOW - 5 * DAY, madeAtFill: true }));
    offers.push(offer({ creator: addr(42), postedAt: NOW - 40 * DAY, firstFillAt: NOW - 39 * DAY, firstFillBorrower: addr(600) }));

    const [f30] = waitFigures(offers, 30, NOW);
    expect(f30).toMatchObject({
      state: 'shown',
      posted: 11,
      filled: 8,
      cancelled: 1,
      expired: 1,
      open: 1,
      oneAddress: 1,
      lenders: 10,
      p25Sec: 2 * 3600,
      medianSec: 4 * 3600,
      p75Sec: 6 * 3600,
    });
    const [f90] = waitFigures(offers, 90, NOW);
    expect(f90).toMatchObject({ posted: 12, filled: 9, oneAddress: 1 });
  });

  it('gives each pair its own figure', () => {
    const offers = [offer(), offer({ collateralAsset: addr(0xe2) })];
    expect(waitFigures(offers, 30, NOW).map((f) => f.collateralAsset)).toEqual([WETH, addr(0xe2)]);
  });
});

describe('lender wait: the answer parser', () => {
  const good = (): LenderWaitAnswer =>
    lenderWaitAnswerOf(
      { chainId: 84532, lendingAsset: USDC, collateralAsset: WETH },
      [
        {
          window_days: 30, day: 20_000, state: 'shown', reason: null, posted: 10, filled: 4, cancelled: 3,
          expired: 2, open_count: 1, one_address: 0, lenders: 6, p25_sec: 60, median_sec: 120, p75_sec: 600,
          computed_at: NOW - 60,
        },
        {
          window_days: 90, day: 20_000, state: 'withheld', reason: 'not-enough-activity', posted: 3, filled: 1,
          cancelled: 0, expired: 0, open_count: 2, one_address: 1, lenders: 2, p25_sec: null, median_sec: null,
          p75_sec: null, computed_at: NOW - 60,
        },
      ],
      NOW - 60,
      NOW,
    );

  it('accepts a well-formed answer checked against the request', () => {
    const a = parseLenderWaitAnswer(JSON.parse(JSON.stringify(good())), {
      chainId: 84532,
      lendingAsset: USDC.toUpperCase().replace('0X', '0x'),
      collateralAsset: WETH,
    });
    expect(a.windows.map((w) => w.state)).toEqual(['shown', 'withheld']);
  });

  const refuses = (mutate: (b: any) => void, part: string) => {
    const b = JSON.parse(JSON.stringify(good()));
    mutate(b);
    expect(() => parseLenderWaitAnswer(b)).toThrow(new LenderWaitAnswerError(part));
  };

  it('refuses a malformed answer by the part that failed', () => {
    refuses((b) => (b.notice = 'forecast'), 'notice');
    refuses((b) => (b.windows[0].open = 5), 'windows[0].counts');
    refuses((b) => (b.windows[1].medianSec = 5), 'windows[1].medianSec');
    refuses((b) => (b.windows[0].p25Sec = 9999), 'windows[0].order');
    refuses((b) => b.windows.reverse(), 'windows[0].windowDays');
    refuses((b) => (b.windows[0].reason = 'not-enough-activity'), 'windows[0].reason');
    refuses((b) => (b.rule.quantile = 'interpolated'), 'rule.quantile');
  });

  it('refuses an answer for another pair', () => {
    expect(() =>
      parseLenderWaitAnswer(JSON.parse(JSON.stringify(good())), { chainId: 84532, lendingAsset: WETH, collateralAsset: WETH }),
    ).toThrow(new LenderWaitAnswerError('lendingAsset'));
  });
});

// ─── Against the migrated schema ─────────────────────────────────────

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const migrations = () =>
  readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const BASE = 84532;
const OPEN = { limit: async () => ({ success: true }) };

describe('lender wait against the migrated schema', () => {
  function seeded(now: number) {
    const h = createSqliteD1(migrations());
    const insertOffer = h.db.prepare(
      `INSERT INTO offers (chain_id, offer_id, creator, offer_type, lending_asset, collateral_asset,
         asset_type, collateral_asset_type, amount, interest_rate_bps, collateral_amount, duration_days,
         first_seen_block, first_seen_at, updated_at, created_at, cancelled_at, is_sale_vehicle)
       VALUES (?, ?, ?, 0, ?, ?, 0, 0, '1000', 500, '2000', 30, ?, ?, ?, ?, ?, ?)`,
    );
    const insertLoan = h.db.prepare(
      `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower, principal,
         collateral_amount, lending_asset, collateral_asset, duration_days, start_block, start_at,
         updated_at, init_lender, init_borrower)
       VALUES (?, ?, ?, 'active', ?, ?, '1000', '2000', ?, ?, 30, ?, ?, ?, ?, ?)`,
    );
    // Ten book offers posted 5 days ago at block 100+i, filled after i hours.
    for (let i = 1; i <= 10; i++) {
      const posted = now - 5 * DAY;
      insertOffer.run(BASE, i, addr(10 + i), USDC, WETH, 100 + i, posted, now, posted, null, 0);
      insertLoan.run(BASE, i, i, addr(10 + i), addr(500 + i), USDC, WETH, 200 + i, posted + i * 3600, now, addr(10 + i), addr(500 + i));
    }
    // A cancelled offer; a slice made at its fill (loan in the creation
    // block); a sale vehicle; a self-filled offer.
    insertOffer.run(BASE, 11, addr(30), USDC, WETH, 300, now - 4 * DAY, now, now - 4 * DAY, now - 3 * DAY, 0);
    insertOffer.run(BASE, 12, addr(31), USDC, WETH, 310, now - 4 * DAY, now, now - 4 * DAY, null, 0);
    insertLoan.run(BASE, 12, 12, addr(31), addr(700), USDC, WETH, 310, now - 4 * DAY, now, addr(31), addr(700));
    insertOffer.run(BASE, 13, addr(32), USDC, WETH, 320, now - 4 * DAY, now, now - 4 * DAY, null, 1);
    insertOffer.run(BASE, 14, addr(33), USDC, WETH, 330, now - 4 * DAY, now, now - 4 * DAY, null, 0);
    insertLoan.run(BASE, 14, 14, addr(33), addr(33), USDC, WETH, 340, now - 3 * DAY, now, addr(33), addr(33));
    // A signed lender offer, filled 30 minutes after it was posted.
    const hash = `0x${'ab'.repeat(32)}`;
    h.db
      .prepare(
        `INSERT INTO signed_offers (chain_id, order_hash, signer, order_json, signature, offer_type,
           lending_asset, collateral_asset, duration_days, asset_type, collateral_asset_type,
           interest_rate_bps, interest_rate_bps_max, amount, amount_max, collateral_amount,
           collateral_amount_max, fill_mode, expires_at, deadline, nonce, status, created_at, updated_at)
         VALUES (?, ?, ?, '{}', '0x', 0, ?, ?, 30, 0, 0, 500, 0, '1000', '0', '2000', '0', 0, 0, 0, '0', 'filled', ?, ?)`,
      )
      .run(BASE, hash, addr(40), USDC, WETH, now - 2 * DAY, now);
    insertLoan.run(BASE, 15, 15, addr(40), addr(800), USDC, WETH, 400, now - 2 * DAY + 1800, now, addr(40), addr(800));
    h.db
      .prepare(
        `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, loan_id, actor, args_json, block_at)
         VALUES (?, 400, 0, '0x15', 'SignedOfferFilled', 15, NULL, ?, ?)`,
      )
      .run(BASE, JSON.stringify({ orderHash: hash, loanId: '15' }), now - 2 * DAY + 1800);
    return h;
  }

  const env = (h: ReturnType<typeof seeded>) =>
    ({ DB: h.d1, LENDER_WAIT_RATELIMIT: OPEN, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' }) as unknown as Env;
  const cursor = (h: ReturnType<typeof seeded>, at: number) =>
    h.db
      .prepare(`INSERT OR REPLACE INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, 'diamond', 1, ?)`)
      .run(BASE, at);
  const read = (h: ReturnType<typeof seeded>, q = `lendingAsset=${USDC}&collateralAsset=${WETH}`) =>
    handleLenderWait(new Request(`https://x/lenders/wait?chainId=${BASE}&${q}`), env(h));

  it('writes the pair and serves it as the parser reads it', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded(now);
    cursor(h, now);
    const r = await refreshLenderWaitForChain(h.d1 as D1Database, BASE, now);
    expect(r).toEqual({ rows: 2 });
    // Running again the same day replaces, never adds.
    await refreshLenderWaitForChain(h.d1 as D1Database, BASE, now);
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM lender_pair_wait_daily').get()).toEqual({ n: 2 });

    const res = await read(h);
    expect(res.status).toBe(200);
    const a = parseLenderWaitAnswer(await res.json(), { chainId: BASE, lendingAsset: USDC, collateralAsset: WETH });
    expect(a.windows[0]).toMatchObject({
      windowDays: 30,
      state: 'shown',
      posted: 12, // ten book offers, the cancelled one, the signed one
      filled: 11,
      cancelled: 1,
      oneAddress: 1,
      p25Sec: 2 * 3600,
      medianSec: 5 * 3600,
      p75Sec: 8 * 3600,
    });
    expect(a.rule.minPosted).toBe(MIN_POSTED);
  });

  it('says the index is behind and shows no figure when the cursor is stale', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded(now);
    cursor(h, now - INDEX_STALE_AFTER_SEC - 60);
    await refreshLenderWaitForChain(h.d1 as D1Database, BASE, now);
    const a = parseLenderWaitAnswer(await (await read(h)).json());
    expect(a.windows.map((w) => [w.state, w.medianSec])).toEqual([
      ['indexer-behind', null],
      ['indexer-behind', null],
    ]);
  });

  it('answers not-computed for a pair the pass has not written', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded(now);
    cursor(h, now);
    const a = parseLenderWaitAnswer(await (await read(h, `lendingAsset=${WETH}&collateralAsset=${USDC}`)).json());
    expect(a.windows.map((w) => w.state)).toEqual(['not-computed', 'not-computed']);
    expect(a.asOf).toBeNull();
  });

  it('refuses a bad asset and a spent caller', async () => {
    const h = seeded(Math.floor(Date.now() / 1000));
    expect((await read(h, `lendingAsset=nope&collateralAsset=${WETH}`)).status).toBe(400);
    const spent = { ...env(h), LENDER_WAIT_RATELIMIT: { limit: async () => ({ success: false }) } } as unknown as Env;
    const res = await handleLenderWait(
      new Request(`https://x/lenders/wait?chainId=${BASE}&lendingAsset=${USDC}&collateralAsset=${WETH}`),
      spent,
    );
    expect(res.status).toBe(429);
  });
});
