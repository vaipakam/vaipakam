/**
 * #4160 — a lender's turn among the Auto-lend slots at its rate on one pair.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from './helpers/sqliteD1';
import { handleLenderTurns, handleOfferTurns, balanceWaitingSinceOf } from '../src/lenderTurnsRoute';
import { CURSOR_KIND } from '../src/chainIndexer';
import { BOOK_SEED_CURSOR_KIND } from '../src/autoLendBook';
import { offerWaitingSince, parseLenderTurnsAnswer, parseOfferTurnsAnswer } from '@vaipakam/lib/lenderTurnsAnswer';
import type { Env } from '../src/env';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const CHAIN = 84532;
const ME = '0x' + 'aa'.repeat(20);
const B = '0x' + 'b1'.repeat(20);
const C = '0x' + 'c1'.repeat(20);
const D = '0x' + 'd1'.repeat(20);
const USDC = '0x' + 'bb'.repeat(20);
const WETH = '0x' + 'cc'.repeat(20);
const OPEN = { limit: async () => ({ success: true }) };
const SPENT = { limit: async () => ({ success: false }) };
const url = (owner = ME) =>
  `https://x/market/lender-turns?chainId=${CHAIN}&lendingAsset=${USDC}&collateralAsset=${WETH}&owner=${owner}`;

function setup({ seeded = true } = {}) {
  const h = createSqliteD1(MIGRATIONS);
  const now = Math.floor(Date.now() / 1000);
  const cur = h.db.prepare('INSERT OR REPLACE INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, ?, ?, ?)');
  cur.run(CHAIN, CURSOR_KIND, 1_000, now);
  if (seeded) cur.run(CHAIN, BOOK_SEED_CURSOR_KIND, 1_000, now);
  const env = { DB: h.d1, LENDER_WAIT_RATELIMIT: OPEN, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
  const slot = h.db.prepare(
    `INSERT INTO auto_lend_slot (chain_id, owner, lending_asset, collateral_asset, slot, active, min_rate_bps,
       lend_until, link_kind, link_margin_bps, terms_set_at, updated_at, last_event_block)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const bal = h.db.prepare(
    `INSERT INTO lending_balance (chain_id, owner, lending_asset, balance, open_room, block_number, log_index, updated_at, last_event_block)
     VALUES (?, ?, ?, ?, '0', 1, 0, ?, ?)`,
  );
  const wait = h.db.prepare(
    `INSERT INTO lending_waiting_since (chain_id, owner, lending_asset, waiting_since, block_number, log_index, updated_at, last_event_block)
     VALUES (?, ?, ?, ?, 1, 0, ?, ?)`,
  );
  return { h, env, now, slot, bal, wait };
}

describe('GET /market/lender-turns', () => {
  it('places each of the owner\'s slots among the open slots at its rate, naming no other lender', async () => {
    const t = setup();
    const { now } = t;
    // [owner, slot, rate, lendUntil, linkKind, margin, termsSetAt]
    const slots: Array<[string, number, number, number, number | null, number | null, number | null]> = [
      [ME, 0, 500, 0, 0, null, 2_000],
      [ME, 1, 600, 0, 1, 50, 2_000],
      [ME, 2, 500, now - 10, 0, null, 2_000], // lend-until passed
      [B, 0, 500, 0, 0, null, 1_000], // waited longer
      [C, 0, 500, 0, 0, null, 2_000], // tied
      [D, 0, 500, 0, 0, null, null], // terms time not recorded
      [B, 1, 500, 0, 1, 50, 1_000], // linked: a different rate
      [C, 1, 500, now - 10, 0, null, 1_000], // lapsed: not counted
    ];
    for (const [owner, s, rate, until, link, margin, setAt] of slots) {
      t.slot.run(CHAIN, owner, USDC, WETH, s, rate, until, link, margin, setAt, now, 10);
    }
    for (const o of [ME, B, C, D]) {
      t.bal.run(CHAIN, o, USDC, '100', now, 10);
      t.wait.run(CHAIN, o, USDC, 1_500, now, 10);
    }
    const res = await handleLenderTurns(new Request(url()), t.env);
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const o of [B, C, D]) expect(text).not.toContain(o.slice(2));
    const a = parseLenderTurnsAnswer(JSON.parse(text));
    expect(a.asOf.block).toBe(1_000);
    expect(a.balanceWaitingSince).toBe(1_500);
    expect(a.slots.map((s) => s.slot)).toEqual([0, 1, 2]);
    expect(a.slots[0]).toMatchObject({ waitingSince: 2_000, open: true, linked: false, place: { ahead: 1, tied: 1, unknown: 1, atRate: 4 } });
    expect(a.slots[1]).toMatchObject({ linked: true, linkMarginBps: 50, place: { ahead: 0, tied: 0, unknown: 0, atRate: 1 } });
    expect(a.slots[2]).toMatchObject({ open: false, place: null });
  });

  it('reads a funded balance with no waiting event as unknown, and an empty one as never funded', async () => {
    expect(balanceWaitingSinceOf({ balance: '5', balance_waiting_since: null })).toBeNull();
    expect(balanceWaitingSinceOf({ balance: '0', balance_waiting_since: null })).toBe(0);
    expect(balanceWaitingSinceOf({ balance: null, balance_waiting_since: null })).toBe(0);
    expect(balanceWaitingSinceOf({ balance: '5', balance_waiting_since: 7 })).toBe(7);
    const t = setup();
    t.slot.run(CHAIN, ME, USDC, WETH, 0, 500, 0, 0, null, 2_000, t.now, 10);
    t.bal.run(CHAIN, ME, USDC, '100', t.now, 10);
    const a = parseLenderTurnsAnswer(await (await handleLenderTurns(new Request(url()), t.env)).json());
    expect(a.balanceWaitingSince).toBeNull();
    expect(a.slots[0]).toMatchObject({ waitingSince: null, place: null });
  });

  it('answers building until the book is seeded, and holds back while a row is past the scan cursor', async () => {
    const unseeded = setup({ seeded: false });
    const b = await handleLenderTurns(new Request(url()), unseeded.env);
    expect(b.status).toBe(503);
    expect(((await b.json()) as { error: string }).error).toBe('lend-book-building');
    const t = setup();
    t.wait.run(CHAIN, ME, USDC, 1_500, t.now, 1_500);
    const held = await handleLenderTurns(new Request(url()), t.env);
    expect(held.status).toBe(503);
    expect(((await held.json()) as { error: string }).error).toBe('lend-book-catching-up');
    t.h.db.prepare('UPDATE indexer_cursor SET last_block = ? WHERE chain_id = ? AND kind = ?').run(1_500, CHAIN, CURSOR_KIND);
    expect((await handleLenderTurns(new Request(url()), t.env)).status).toBe(200);
  });

  it('refuses a malformed address and a spent caller budget', async () => {
    const t = setup();
    expect((await handleLenderTurns(new Request(url('0x12')), t.env)).status).toBe(400);
    const spent = { ...t.env, LENDER_WAIT_RATELIMIT: SPENT } as unknown as Env;
    expect((await handleLenderTurns(new Request(url()), spent)).status).toBe(429);
  });
});

describe('GET /market/offer-turns', () => {
  const offerUrl = `https://x/market/offer-turns?chainId=${CHAIN}&lendingAsset=${USDC}&collateralAsset=${WETH}`;
  function withOffers() {
    const t = setup();
    const offer = t.h.db.prepare(
      `INSERT INTO offers (chain_id, offer_id, creator, offer_type, lending_asset, collateral_asset,
         asset_type, collateral_asset_type, amount, amount_max, amount_filled, interest_rate_bps, collateral_amount,
         duration_days, first_seen_block, first_seen_at, updated_at, created_at, status, expires_at, is_sale_vehicle,
         last_event_block)
       VALUES (?, ?, ?, 0, ?, ?, 0, 0, '100', '100', '0', 500, '200', 30, 1, ?, ?, ?, ?, 0, 0, ?)`,
    );
    const act = t.h.db.prepare(
      `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, offer_id, args_json, block_at)
       VALUES (?, ?, ?, '0x01', ?, ?, '{}', ?)`,
    );
    const signed = t.h.db.prepare(
      `INSERT INTO signed_offers (chain_id, order_hash, signer, order_json, signature, offer_type,
         lending_asset, collateral_asset, duration_days, asset_type, collateral_asset_type,
         interest_rate_bps, interest_rate_bps_max, amount, amount_max, collateral_amount,
         collateral_amount_max, fill_mode, expires_at, deadline, nonce, status, created_at, updated_at, filled_amount)
       VALUES (?, ?, ?, '{}', '0x', 0, ?, ?, 30, 0, 0, 500, 0, '10', '10', '1', '0', 0, 0, 0, '0', 'active', ?, ?, '0')`,
    );
    return { ...t, offer, act, signed };
  }

  it('states each open lender offer\'s time: its posting or last change, and a signed offer\'s entry to the book', async () => {
    const t = withOffers();
    t.offer.run(CHAIN, 1, B, USDC, WETH, t.now, t.now, 1_000, 'active', 10);
    t.offer.run(CHAIN, 2, C, USDC, WETH, t.now, t.now, 1_000, 'active', 20);
    t.offer.run(CHAIN, 3, D, USDC, WETH, t.now, t.now, 0, 'active', 10); // posting time not recorded
    t.offer.run(CHAIN, 4, D, USDC, WETH, t.now, t.now, 900, 'cancelled', 10);
    t.act.run(CHAIN, 20, 0, 'OfferModified', 2, 1_800);
    t.act.run(CHAIN, 15, 0, 'OfferModified', 2, 1_200);
    t.act.run(CHAIN, 10, 0, 'OfferCreated', 1, 1_000);
    t.signed.run(CHAIN, '0x' + 'ab'.repeat(32), B, USDC, WETH, 1_400, t.now);
    const res = await handleOfferTurns(new Request(offerUrl), t.env);
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const o of [B, C, D]) expect(text).not.toContain(o.slice(2));
    const a = parseOfferTurnsAnswer(JSON.parse(text));
    expect(a.offers).toEqual([
      { offerId: 1, waitingSince: 1_000 },
      { offerId: 2, waitingSince: 1_800 },
      { offerId: 3, waitingSince: null },
    ]);
    expect(a.signed).toEqual([{ orderHash: '0x' + 'ab'.repeat(32), waitingSince: 1_400 }]);
  });

  it('holds the answer back while an offer row holds an event past the scan cursor', async () => {
    const t = withOffers();
    t.offer.run(CHAIN, 1, B, USDC, WETH, t.now, t.now, 1_000, 'active', 1_500);
    const held = await handleOfferTurns(new Request(offerUrl), t.env);
    expect(held.status).toBe(503);
    expect(((await held.json()) as { error: string }).error).toBe('offer-turns-catching-up');
  });

  it('takes the later of the posting and the last change, and no posting time as unknown', () => {
    expect(offerWaitingSince(100, null)).toBe(100);
    expect(offerWaitingSince(100, 50)).toBe(100);
    expect(offerWaitingSince(100, 150)).toBe(150);
    expect(offerWaitingSince(0, 150)).toBeNull();
    expect(offerWaitingSince(null, null)).toBeNull();
  });
});
