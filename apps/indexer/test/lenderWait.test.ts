/**
 * #4145 part 1 — how long lender offers took to fill, per pair: the pure rule,
 * then the pass and the read against the migrated schema, every answer run
 * through the shared parser the app uses.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { processOfferLogs } from '../src/chainIndexer';
import { createSqliteD1 } from './helpers/sqliteD1';
import { DAY, MIN_POSTED, nearestRank, outcomeOf, waitFigures, type WaitOffer } from '../src/lenderWait';
import {
  handleLenderWait,
  lenderWaitAnswerOf,
  refreshLenderWaitForChain,
  INDEX_STALE_AFTER_SEC,
} from '../src/lenderWaitRoutes';
import { pruneOldCancelledOffers } from '../src/cancelledOfferRetention';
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
    heldUntil: null,
    usedUpHeldAt: null,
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

  it('counts a reserved signed order from when it opens to everyone, and one that ended reserved on its own line (#4810)', () => {
    const opens = NOW - 3 * DAY;
    const offers: WaitOffer[] = [
      // Opened 3 days ago, filled a day later: counted as posted at opening.
      offer({ creator: addr(1), heldUntil: opens, firstFillAt: opens + DAY, firstFillBorrower: addr(500) }),
      // Used up by the reserved taker before opening: its own line.
      offer({ creator: addr(2), heldUntil: opens, usedUpHeldAt: opens - 3600 }),
      // Cancelled before opening, and expired before an opening that never comes.
      offer({ creator: addr(3), heldUntil: opens, cancelledAt: opens - 60 }),
      offer({ creator: addr(4), heldUntil: Number.POSITIVE_INFINITY, expiresAt: NOW - DAY }),
      // Still reserved now (opens tomorrow, or never): not counted yet.
      offer({ creator: addr(5), heldUntil: NOW + DAY }),
      offer({ creator: addr(6), heldUntil: Number.POSITIVE_INFINITY }),
      // Posted 40 days ago but opened inside the window: counted.
      offer({ creator: addr(7), postedAt: NOW - 40 * DAY, heldUntil: NOW - 10 * DAY }),
    ];
    const [f] = waitFigures(offers, 30, NOW);
    expect(f).toMatchObject({ posted: 2, filled: 1, open: 1, endedHeld: 3, oneAddress: 0 });
  });

  it('counts an order posted after its open time from its posting, never from the earlier open time (Codex #4884 r1)', () => {
    // Open to everyone from 40 days ago, but posted 2 days ago: it joined
    // the market when posted, inside the window.
    const late = offer({ creator: addr(8), postedAt: NOW - 2 * DAY, heldUntil: NOW - 40 * DAY, firstFillAt: NOW - DAY, firstFillBorrower: addr(502) });
    const [f] = waitFigures([late], 30, NOW);
    expect(f).toMatchObject({ posted: 1, filled: 1, endedHeld: 0 });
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
      { ingestedBefore: NOW - 60, replayPending: false, historyFrom: 0 },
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
    // A window with no figure states no counts either.
    refuses((b) => {
      b.windows[1].state = 'history-incomplete';
      b.windows[1].reason = null;
    }, 'windows[1].counts');
    refuses((b) => (b.historyFrom = -1), 'historyFrom');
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
         first_seen_block, first_seen_at, updated_at, created_at, cancelled_at, is_sale_vehicle,
         refinance_target_loan_id)
       VALUES (?, ?, ?, 0, ?, ?, 0, 0, '1000', 500, '2000', 30, ?, ?, ?, ?, ?, ?, 0)`,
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
           collateral_amount_max, fill_mode, expires_at, deadline, nonce, status, created_at, updated_at, min_term_days, ended_at)
         VALUES (?, ?, ?, '{"collateralAssetIlliquid":false}', '0x', 0, ?, ?, 30, 0, 0, 500, 0, '1000', '0', '2000', '0', 0, 0, 0, '0', 'filled', ?, ?, 1, ?)`,
      )
      .run(BASE, hash, addr(40), USDC, WETH, now - 2 * DAY, now, now - 2 * DAY + 1800);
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
  // The ingest's caught-up time watermark: last_block is the head's time.
  const cursor = (h: ReturnType<typeof seeded>, at: number) =>
    h.db
      .prepare(
        `INSERT OR REPLACE INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, 'ingested-before-time', ?, ?)`,
      )
      .run(BASE, at, at);
  const RETENTION = 30;
  const pass = (h: ReturnType<typeof seeded>, now: number) =>
    refreshLenderWaitForChain(h.d1 as D1Database, BASE, now, RETENTION);
  const read = (h: ReturnType<typeof seeded>, q = `lendingAsset=${USDC}&collateralAsset=${WETH}`) =>
    handleLenderWait(new Request(`https://x/lenders/wait?chainId=${BASE}&${q}`), env(h));

  it('writes the pair and serves it as the parser reads it', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded(now);
    cursor(h, now);
    const r = await pass(h, now);
    expect(r).toEqual({ rows: 2 });
    // Running again the same day replaces, never adds.
    await pass(h, now);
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
    // The index held every offer only from the retention back, so the
    // 90-day window reaching before it states nothing.
    expect(a.historyFrom).toBe(now - RETENTION * DAY);
    expect(a.windows[1]).toMatchObject({ state: 'history-incomplete', posted: 0, medianSec: null });
  });

  it('gives basket offers no pair, and refuses a read of one', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded(now);
    cursor(h, now);
    const ZERO = addr(0);
    // Every seeded book offer again, as baskets on the same lending asset.
    h.db.exec(`INSERT INTO offers (chain_id, offer_id, creator, offer_type, lending_asset, collateral_asset,
         asset_type, collateral_asset_type, amount, interest_rate_bps, collateral_amount, duration_days,
         first_seen_block, first_seen_at, updated_at, created_at, is_sale_vehicle, refinance_target_loan_id)
       SELECT chain_id, offer_id + 1000, creator, 0, lending_asset, '${ZERO}', 0, 0, amount, interest_rate_bps, '0', duration_days,
         first_seen_block, first_seen_at, updated_at, created_at, 0, 0 FROM offers WHERE offer_id <= 10`);
    expect(await pass(h, now)).toEqual({ rows: 2 });
    expect(h.db.prepare('SELECT DISTINCT collateral_asset AS c FROM lender_pair_wait_daily').all()).toEqual([{ c: WETH }]);
    const res = await read(h, `lendingAsset=${USDC}&collateralAsset=${ZERO}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'basket-not-a-pair' });
  });

  it('holds the whole history on a Diamond the indexer adopted by a reset within the retention', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded(now);
    cursor(h, now);
    h.db
      .prepare(
        `INSERT INTO indexer_deployment (chain_id, diamond, deploy_block, adopted_at, reset_pending, adopted_blind)
         VALUES (?, ?, 1, ?, 0, 0)`,
      )
      .run(BASE, addr(0xd1), now - 10 * DAY);
    await pass(h, now);
    const a = parseLenderWaitAnswer(await (await read(h)).json());
    expect(a.historyFrom).toBe(0);
    expect(a.windows.map((w) => w.state)).toEqual(['shown', 'shown']);
  });

  it('finds a matched lender offer\'s fill from the match event, not the loan row', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded(now);
    cursor(h, now);
    // Lender offer 20, posted 3 days ago, matched an hour later: the loan
    // records the borrower offer (21), and only OfferMatched names 20.
    h.db
      .prepare(
        `INSERT INTO offers (chain_id, offer_id, creator, offer_type, lending_asset, collateral_asset,
           asset_type, collateral_asset_type, amount, interest_rate_bps, collateral_amount, duration_days,
           first_seen_block, first_seen_at, updated_at, created_at, is_sale_vehicle)
         VALUES (?, 20, ?, 0, ?, ?, 0, 0, '1000', 500, '2000', 30, 600, ?, ?, ?, 0)`,
      )
      .run(BASE, addr(60), USDC, WETH, now - 3 * DAY, now, now - 3 * DAY);
    h.db
      .prepare(
        `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower, principal,
           collateral_amount, lending_asset, collateral_asset, duration_days, start_block, start_at,
           updated_at, init_lender, init_borrower)
         VALUES (?, 20, 21, 'active', ?, ?, '1000', '2000', ?, ?, 30, 650, ?, ?, ?, ?)`,
      )
      .run(BASE, addr(60), addr(900), USDC, WETH, now - 3 * DAY + 3600, now, addr(60), addr(900));
    h.db
      .prepare(
        `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, loan_id, actor, args_json, block_at)
         VALUES (?, 650, 0, '0x20', 'OfferMatched', 20, NULL, ?, ?)`,
      )
      .run(BASE, JSON.stringify({ lenderOfferId: '20', borrowerOfferId: '21', loanId: '20' }), now - 3 * DAY + 3600);
    await pass(h, now);
    const a = parseLenderWaitAnswer(await (await read(h)).json());
    // Counted as filled (12 before it), never as still open.
    expect(a.windows[0]).toMatchObject({ posted: 13, filled: 12, open: 0 });
  });

  it('never reads a fill before a signed remainder was posted as its wait', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded(now);
    cursor(h, now);
    // The signed order filled 30 minutes after posting; republish it as a
    // remainder posted after that fill.
    h.db.prepare(`UPDATE signed_offers SET created_at = ?, status = 'active' WHERE chain_id = ?`).run(now - DAY, BASE);
    await pass(h, now);
    const a = parseLenderWaitAnswer(await (await read(h)).json());
    // Ten book fills and the slice-free offers; the remainder is open, not filled at zero.
    expect(a.windows[0]).toMatchObject({ posted: 12, filled: 10, open: 1 });
  });

  /** A reserved signed order of the pair, and its fills. */
  function reserved(h: ReturnType<typeof seeded>, o: { hash: string; signer: string; postedAt: number; publicFrom: number; status: string; fills: number[]; endedAt?: number | null; seenAt?: number }) {
    h.db
      .prepare(
        `INSERT INTO signed_offers (chain_id, order_hash, signer, order_json, signature, offer_type,
           lending_asset, collateral_asset, duration_days, asset_type, collateral_asset_type,
           interest_rate_bps, interest_rate_bps_max, amount, amount_max, collateral_amount,
           collateral_amount_max, fill_mode, expires_at, deadline, nonce, status, created_at, updated_at, min_term_days, public_from, ended_at)
         VALUES (?, ?, ?, '{"collateralAssetIlliquid":false}', '0x', 0, ?, ?, 30, 0, 0, 500, 0, '20', '100', '40', '200', 0, 0, 0, '0', ?, ?, ?, 1, ?, ?)`,
      )
      .run(BASE, o.hash, o.signer, USDC, WETH, o.status, o.postedAt, o.seenAt ?? o.postedAt, o.publicFrom, o.endedAt ?? null);
    o.fills.forEach((at, i) =>
      h.db
        .prepare(
          `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, loan_id, actor, args_json, block_at)
           VALUES (?, 500, ?, ?, 'SignedOfferFilled', ?, NULL, ?, ?)`,
        )
        .run(BASE, i, `${o.hash}-${i}`, 9000 + i, JSON.stringify({ orderHash: o.hash, loanId: String(9000 + i) }), at),
    );
  }
  const wait30 = (h: ReturnType<typeof seeded>) =>
    h.db
      .prepare(`SELECT posted, filled, open_count AS open, ended_held AS endedHeld FROM lender_pair_wait_daily WHERE window_days = 30`)
      .get() as Record<string, number>;

  it('counts a reserved order as opened only once the indexed time reaches its opening (#4944 r6)', async () => {
    const now = Math.floor(Date.now() / 1000);
    const opens = now - 60;
    const at = async (indexed: number) => {
      const h = seeded(now);
      reserved(h, { hash: `0x${'cd'.repeat(32)}`, signer: addr(60), postedAt: now - DAY, publicFrom: opens, status: 'active', fills: [] });
      cursor(h, indexed);
      expect(await pass(h, now)).toHaveProperty('rows');
      return wait30(h);
    };
    // The index is two minutes behind: the book still keeps the order back.
    expect(await at(now - 120)).toMatchObject({ posted: 12, open: 0, endedHeld: 0 });
    expect(await at(opens - 1)).toMatchObject({ posted: 12, open: 0 });
    expect(await at(opens)).toMatchObject({ posted: 13, open: 1 });
  });

  it('counts what a reserved taker left of an order from its opening, and one used up before it on its own line (#4944 r6)', async () => {
    const now = Math.floor(Date.now() / 1000);
    const opens = now - 2 * DAY;
    const figure = async (status: string, fills: number[]) => {
      const h = seeded(now);
      reserved(h, { hash: `0x${'cd'.repeat(32)}`, signer: addr(60), postedAt: now - 3 * DAY, publicFrom: opens, status, fills, endedAt: status === 'filled' ? fills.at(-1) : null });
      cursor(h, now);
      await pass(h, now);
      return wait30(h);
    };
    // A part taken privately, the rest open: posted, still waiting.
    expect(await figure('active', [opens - 3600])).toMatchObject({ posted: 13, filled: 11, open: 1, endedHeld: 0 });
    // Then a public match: that one is its first fill.
    expect(await figure('active', [opens - 3600, opens + 3600])).toMatchObject({ posted: 13, filled: 12, open: 0, endedHeld: 0 });
    // All of it taken privately: never in the market.
    expect(await figure('filled', [opens - 7200, opens - 3600])).toMatchObject({ posted: 12, filled: 11, endedHeld: 1 });
  });

  it('dates a cancelled reserved order by its block, not by when the index saw it (#4944 r7)', async () => {
    const now = Math.floor(Date.now() / 1000);
    const opens = now - 60;
    const figure = async (status: string, endedAt: number | null) => {
      const h = seeded(now);
      // Seen twenty seconds after the opening, with the index five past it.
      reserved(h, { hash: `0x${'cd'.repeat(32)}`, signer: addr(60), postedAt: now - DAY, publicFrom: opens, status, fills: [], endedAt, seenAt: opens + 20 });
      cursor(h, opens + 5);
      return { result: await pass(h, now), row: wait30(h) };
    };
    for (const status of ['cancelled', 'nonce_burned']) {
      // Ten seconds before it opened: never in the market.
      expect((await figure(status, opens - 10)).row).toMatchObject({ posted: 12, open: 0, endedHeld: 1 });
      // Once open: it was in the market, and is cancelled, not still open.
      expect((await figure(status, opens + 2)).row).toMatchObject({ posted: 13, open: 0, endedHeld: 0 });
    }
    // An ended order that does not say when: no figure, never a guess.
    expect(await figure('cancelled', null)).toEqual({ result: { capped: true }, row: undefined });
  });

  it('dates an on-chain offer that left the book by its block too (#4944 r7)', async () => {
    const h = seeded(Math.floor(Date.now() / 1000));
    const log = (eventName: string, args: Record<string, unknown>, logIndex: number) =>
      ({ eventName, args, blockNumber: 900n, transactionHash: '0xt', transactionIndex: 0, logIndex });
    await processOfferLogs(
      [
        log('OfferCanceled', { offerId: 12n, creator: addr(31) }, 0),
        log('OfferClosed', { offerId: 13n, reason: 2 }, 1),
        log('OfferConsumedBySale', { offerId: 14n, executor: addr(1) }, 2),
      ],
      env(h), BASE, new Map([[900n, 1_234]]), {} as never, '0x0000000000000000000000000000000000000001', 1_000n,
    );
    const rows = h.db.prepare('SELECT status, cancelled_at FROM offers WHERE offer_id IN (12, 13, 14) ORDER BY offer_id').all();
    expect(rows).toEqual([
      { status: 'cancelled', cancelled_at: 1_234 },
      { status: 'cancelled', cancelled_at: 1_234 },
      { status: 'consumed_by_sale', cancelled_at: 1_234 },
    ]);
  });

  it('checks the history from the time the figure is stated for, not when the pass ran (#4984 r1)', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded(now);
    cursor(h, now - 120);
    await pass(h, now);
    const ask = async () =>
      parseLenderWaitAnswer(await (await read(h)).json(), { chainId: BASE, lendingAsset: USDC, collateralAsset: WETH });
    // The window starts two minutes before the history is known to be whole.
    const first = await ask();
    expect(first.asOf).toBe(now - 120);
    expect(first.historyFrom).toBe(now - RETENTION * DAY);
    expect(first.windows[0]).toMatchObject({ state: 'history-incomplete', posted: 0, medianSec: null });
    // Once the index has passed that point the window is whole.
    cursor(h, now);
    await pass(h, now);
    expect((await ask()).windows[0]).toMatchObject({ state: 'shown', posted: 12 });
  });

  it('writes nothing while a signed-book reorg rebuild is pending', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded(now);
    cursor(h, now);
    h.db.prepare(`UPDATE signed_offers SET replay_pending_through = 999 WHERE chain_id = ?`).run(BASE);
    expect(await pass(h, now)).toEqual({ behind: true });
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM lender_pair_wait_daily').get()).toEqual({ n: 0 });
    const a = parseLenderWaitAnswer(await (await read(h)).json());
    expect(a.windows.map((w) => w.state)).toEqual(['indexer-behind', 'indexer-behind']);
  });

  it('keeps a cancelled offer posted within the longest window past the retention', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded(now);
    const ins = h.db.prepare(
      `INSERT INTO offers (chain_id, offer_id, creator, offer_type, lending_asset, collateral_asset,
         asset_type, collateral_asset_type, amount, interest_rate_bps, collateral_amount, duration_days,
         first_seen_block, first_seen_at, updated_at, created_at, cancelled_at, status, is_sale_vehicle)
       VALUES (?, ?, ?, 0, ?, ?, 0, 0, '1000', 500, '2000', 30, 1, ?, ?, ?, ?, 'cancelled', 0)`,
    );
    // Posted 60 days ago, cancelled 50 days ago: inside the 90-day window.
    ins.run(BASE, 30, addr(70), USDC, WETH, now - 60 * DAY, now, now - 60 * DAY, now - 50 * DAY);
    // Posted 120 days ago, cancelled 100 days ago: outside it.
    ins.run(BASE, 31, addr(71), USDC, WETH, now - 120 * DAY, now, now - 120 * DAY, now - 100 * DAY);
    await pruneOldCancelledOffers(env(h), now);
    const left = h.db.prepare('SELECT offer_id FROM offers WHERE offer_id IN (30, 31) ORDER BY offer_id').all();
    expect(left).toEqual([{ offer_id: 30 }]);
  });

  it('says the index is behind and shows no figure when the cursor is stale', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded(now);
    cursor(h, now - INDEX_STALE_AFTER_SEC - 60);
    expect(await pass(h, now)).toEqual({ behind: true });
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
