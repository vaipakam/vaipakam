/**
 * #4147 — the per-asset lending depth read: open lender offers in one asset,
 * on-book and signed apart, across every collateral asset.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from './helpers/sqliteD1';
import { handleAssetDepth } from '../src/assetDepthRoute';
import { CURSOR_KIND } from '../src/chainIndexer';
import { INGESTED_BEFORE_TIME_KIND } from '../src/rewardLoopLedger';
import { parseAssetDepthAnswer } from '@vaipakam/lib/assetDepthAnswer';
import type { Env } from '../src/env';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const CHAIN = 84532;
const OWNER = '0x' + 'aa'.repeat(20);
const USDC = '0x' + 'bb'.repeat(20);
const WETH = '0x' + 'cc'.repeat(20);
const WBTC = '0x' + 'dd'.repeat(20);
const OPEN = { limit: async () => ({ success: true }) };
const url = (lending = USDC) => `https://x/market/asset-depth?chainId=${CHAIN}&lendingAsset=${lending}`;

function setup() {
  const h = createSqliteD1(MIGRATIONS);
  const now = Math.floor(Date.now() / 1000);
  const ins = h.db.prepare('INSERT OR REPLACE INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, ?, ?, ?)');
  ins.run(CHAIN, CURSOR_KIND, 1_000, now);
  ins.run(CHAIN, INGESTED_BEFORE_TIME_KIND, now, now);
  const env = { DB: h.d1, LENDER_WAIT_RATELIMIT: OPEN, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
  const offer = h.db.prepare(
    `INSERT INTO offers (chain_id, offer_id, creator, offer_type, lending_asset, collateral_asset,
       asset_type, collateral_asset_type, amount, amount_max, amount_filled, interest_rate_bps, collateral_amount,
       duration_days, first_seen_block, first_seen_at, updated_at, created_at, status, expires_at, is_sale_vehicle,
       last_event_block)
     VALUES (?, ?, ?, ?, ?, ?, 0, 0, '100', ?, ?, 700, '200', 30, 1, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const signed = h.db.prepare(
    `INSERT INTO signed_offers (chain_id, order_hash, signer, order_json, signature, offer_type,
       lending_asset, collateral_asset, duration_days, asset_type, collateral_asset_type,
       interest_rate_bps, interest_rate_bps_max, amount, amount_max, collateral_amount,
       collateral_amount_max, fill_mode, expires_at, deadline, nonce, status, created_at, updated_at, filled_amount, min_term_days)
     VALUES (?, ?, ?, '{"collateralAssetIlliquid":false}', '0x', 0, ?, ?, 30, 0, 0, 700, 0, ?, ?, '1', '0', 0, 0, ?, '0', 'active', ?, ?, ?, 1)`,
  );
  return { h, env, now, offer, signed };
}

describe('GET /market/asset-depth', () => {
  it('sums open lender offers in the asset across collateral, each book apart', async () => {
    const t = setup();
    const { now } = t;
    // [id, type, lending, collateral, max, filled, status, expiresAt, saleVehicle]
    const rows: Array<[number, number, string, string, string, string, string, number, number]> = [
      [1, 0, USDC, WETH, '1000', '250', 'active', 0, 0],
      [2, 0, USDC, WBTC, '500', '0', 'active', now + 3_600, 0],
      [3, 0, USDC, WETH, '500', '0', 'active', now - 10, 0], // expired
      [4, 1, USDC, WETH, '500', '0', 'active', 0, 0], // a borrower offer
      [5, 0, USDC, WETH, '500', '0', 'cancelled', 0, 0],
      [6, 0, USDC, WETH, '500', '0', 'active', 0, 1], // a sale vehicle
      [7, 0, WETH, USDC, '900', '0', 'active', 0, 0], // another lending asset
    ];
    for (const [id, type, lending, coll, max, filled, status, exp, sale] of rows) {
      t.offer.run(CHAIN, id, OWNER, type, lending, coll, max, filled, now, now, now, status, exp, sale, 10);
    }
    t.signed.run(CHAIN, '0x' + '01'.repeat(32), OWNER, USDC, WETH, '300', '0', 0, now, now, '100');
    t.signed.run(CHAIN, '0x' + '02'.repeat(32), OWNER, USDC, WBTC, '10', '90', 0, now, now, '0');
    t.signed.run(CHAIN, '0x' + '03'.repeat(32), OWNER, USDC, WETH, '10', '90', now - 1, now, now, '0'); // past deadline
    const res = await handleAssetDepth(new Request(url()), t.env);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(OWNER.slice(2));
    const a = parseAssetDepthAnswer(JSON.parse(text), { chainId: CHAIN, lendingAsset: USDC });
    expect(a.asOf.block).toBe(1_000);
    expect(a.offers).toEqual({ state: 'shown', count: 2, amount: '1250' });
    expect(a.signed).toEqual({ state: 'shown', count: 2, amount: '290' });
  });

  it('holds the answer back while an offer row holds an event past the scan cursor', async () => {
    const t = setup();
    t.offer.run(CHAIN, 1, OWNER, 0, USDC, WETH, '1000', '0', t.now, t.now, t.now, 'cancelled', 0, 0, 1_500);
    const held = await handleAssetDepth(new Request(url()), t.env);
    expect(held.status).toBe(503);
    expect(((await held.json()) as { error: string }).error).toBe('asset-depth-catching-up');
    t.h.db.prepare('UPDATE indexer_cursor SET last_block = ? WHERE chain_id = ? AND kind = ?').run(1_500, CHAIN, CURSOR_KIND);
    const res = await handleAssetDepth(new Request(url()), t.env);
    expect(res.status).toBe(200);
    const a = parseAssetDepthAnswer(await res.json());
    expect(a.offers).toEqual({ state: 'shown', count: 0, amount: '0' });
  });

  it('holds the answer back while an open offer was recorded from a read with no known block', async () => {
    const t = setup();
    // Written from the unpinned creation read: no event or pinned read has placed it yet.
    t.offer.run(CHAIN, 1, OWNER, 0, USDC, WBTC, '1000', '0', t.now, t.now, t.now, 'active', 0, 0, null);
    const held = await handleAssetDepth(new Request(url()), t.env);
    expect(held.status).toBe(503);
    expect(((await held.json()) as { error: string }).error).toBe('asset-depth-offer-unplaced');
    t.h.db.prepare('UPDATE offers SET last_event_block = 900 WHERE offer_id = 1').run();
    const res = await handleAssetDepth(new Request(url()), t.env);
    expect(res.status).toBe(200);
    expect(parseAssetDepthAnswer(await res.json()).offers).toEqual({ state: 'shown', count: 1, amount: '1000' });
  });

  it('states the signed source as not shown while a reorg re-read of its orders is pending', async () => {
    const t = setup();
    t.signed.run(CHAIN, '0x' + '01'.repeat(32), OWNER, USDC, WETH, '300', '0', 0, t.now, t.now, '0');
    t.signed.run(CHAIN, '0x' + '02'.repeat(32), OWNER, USDC, WBTC, '10', '90', 0, t.now, t.now, '0');
    t.h.db.prepare("UPDATE signed_offers SET replay_pending_through = 900 WHERE order_hash = ?").run('0x' + '02'.repeat(32));
    const a = parseAssetDepthAnswer(await (await handleAssetDepth(new Request(url()), t.env)).json());
    expect(a.signed).toEqual({ state: 'replay-pending', count: 1 });
    t.h.db.prepare('UPDATE signed_offers SET replay_pending_through = NULL').run();
    const after = parseAssetDepthAnswer(await (await handleAssetDepth(new Request(url()), t.env)).json());
    expect(after.signed).toEqual({ state: 'shown', count: 2, amount: '390' });
  });

  it('holds the answer back while a signed order carries a fill read past the scan cursor', async () => {
    const t = setup();
    // Posted after a fill: the POST read the fill at block 1_100, past the
    // cursor (1_000), and names that block (signedOfferRoutes' pinned gate).
    t.signed.run(CHAIN, '0x' + '01'.repeat(32), OWNER, USDC, WETH, '10', '100', 0, t.now, t.now, '30');
    t.h.db.prepare('UPDATE signed_offers SET last_event_block = 1100').run();
    const held = await handleAssetDepth(new Request(url()), t.env);
    expect(held.status).toBe(503);
    expect(((await held.json()) as { error: string }).error).toBe('asset-depth-catching-up');
    t.h.db.prepare('UPDATE indexer_cursor SET last_block = ? WHERE chain_id = ? AND kind = ?').run(1_100, CHAIN, CURSOR_KIND);
    const a = parseAssetDepthAnswer(await (await handleAssetDepth(new Request(url()), t.env)).json());
    expect(a.signed).toEqual({ state: 'shown', count: 1, amount: '70' });
  });

  it('answers from the public book alone while a held order is ahead of the cursor', async () => {
    const t = setup();
    t.offer.run(CHAIN, 1, OWNER, 0, USDC, WETH, '1000', '0', t.now, t.now, t.now, 'active', 0, 0, 10);
    t.signed.run(CHAIN, '0x' + '01'.repeat(32), OWNER, USDC, WETH, '10', '100', 0, t.now, t.now, '30');
    t.h.db.prepare('UPDATE signed_offers SET last_event_block = 1100, public_from = NULL').run();
    const a = parseAssetDepthAnswer(await (await handleAssetDepth(new Request(url()), t.env)).json());
    expect(a.offers).toEqual({ state: 'shown', count: 1, amount: '1000' });
    expect(a.signed).toEqual({ state: 'shown', count: 0, amount: '0' });
    // Once it is in the book, its fill read holds the figures back as any other's.
    t.h.db.prepare('UPDATE signed_offers SET public_from = 0').run();
    expect((await handleAssetDepth(new Request(url()), t.env)).status).toBe(503);
  });

  it('refuses a malformed asset and a spent caller budget', async () => {
    const t = setup();
    expect((await handleAssetDepth(new Request(url('0x12')), t.env)).status).toBe(400);
    const spent = { ...t.env, LENDER_WAIT_RATELIMIT: { limit: async () => ({ success: false }) } } as unknown as Env;
    expect((await handleAssetDepth(new Request(url()), spent)).status).toBe(429);
  });
});
