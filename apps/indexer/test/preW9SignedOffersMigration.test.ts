/**
 * Migration 0164 (#4734, #4810, Codex #4884 r4): every stored signed offer
 * is the order the route writes now, and the summaries that counted an older
 * one go with it.
 *
 * The due date, the taker stages and the liquidation bounds changed the
 * typehash, so a row stored before them can never fill and
 * `parseStoredOrderJson` refuses it ("order_json lacks dueBy"). These cases
 * pin what the migration removes, what it keeps, and that the summaries of
 * the touched pairs and the chain's sweep watermark are cleared so the next
 * sweep recomputes from the table.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from './helpers/sqliteD1';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const read = (f: string) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8');
const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
const THIS = '0164_delete_pre_w9_signed_offers.sql';
const BEFORE = files.filter((f) => f < THIS).map(read);

type Db = ReturnType<typeof createSqliteD1>['db'];

function insert(db: Db, orderHash: string, orderJson: string, opts: { status?: string; chain?: number; lending?: string } = {}) {
  db.prepare(
    `INSERT INTO signed_offers
       (chain_id, order_hash, signer, order_json, signature,
        offer_type, lending_asset, collateral_asset, duration_days,
        asset_type, collateral_asset_type, interest_rate_bps, interest_rate_bps_max,
        amount, amount_max, collateral_amount, collateral_amount_max,
        fill_mode, expires_at, deadline, nonce, status, filled_amount, created_at, updated_at)
     VALUES (?, ?, '0xs', ?, '0xsig', 0, ?, '0xc', 30, 0, 0, 500, 500,
             '1', '1', '1', '1', 0, 0, 0, '0', ?, '0', 1, 1)`,
  ).run(opts.chain ?? 84532, orderHash, orderJson, opts.lending ?? '0xl', opts.status ?? 'active');
}

function summary(db: Db, chain: number, lending: string) {
  db.prepare(
    `INSERT INTO market_summary (chain_id, lending_asset, collateral_asset, duration_days,
       lender_offers, borrower_offers, best_ask_bps, best_bid_bps, total, updated_at)
     VALUES (?, ?, '0xc', 30, 1, 0, 500, NULL, 1, 1)`,
  ).run(chain, lending);
}

function cursor(db: Db, chain: number) {
  db.prepare(
    `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, 'market_summary_sweep', 5000, 5000)`,
  ).run(chain);
}

const CURRENT = JSON.stringify({
  dueBy: '0',
  takerRoot: '0x' + '00'.repeat(32),
  listOpenAt: '0',
  openToAllAt: '0',
  minLiquidationLtvBps: 0,
  maxLiqDiscountBps: 0,
});
const OLD = JSON.stringify({ coSigner: '0x0000000000000000000000000000000000000000' });

describe('migration 0164 — signed offers before this release', () => {
  it('deletes every row not in the current shape and keeps every row that is', () => {
    const { db } = createSqliteD1(BEFORE);
    insert(db, 'current-active', CURRENT);
    insert(db, 'current-filled', CURRENT, { status: 'filled' });
    insert(db, 'old-active', OLD);
    insert(db, 'old-cancelled', OLD, { status: 'cancelled' });
    insert(db, 'partly-new', JSON.stringify({ ...JSON.parse(CURRENT), openToAllAt: undefined }));
    insert(db, 'not-json', 'not-json');
    db.exec(read(THIS));
    const left = (db.prepare('SELECT order_hash FROM signed_offers ORDER BY order_hash').all() as Array<{ order_hash: string }>)
      .map((r) => r.order_hash);
    expect(left).toEqual(['current-active', 'current-filled']);
  });

  it('clears the summaries of the pairs an old order was in and the sweep watermark of its chain, and nothing else', () => {
    const { db } = createSqliteD1(BEFORE);
    insert(db, 'old', OLD, { chain: 1, lending: '0xa' });
    insert(db, 'current', CURRENT, { chain: 2, lending: '0xb' });
    summary(db, 1, '0xa');
    summary(db, 1, '0xb');
    summary(db, 2, '0xb');
    cursor(db, 1);
    cursor(db, 2);
    db.exec(read(THIS));
    expect(db.prepare('SELECT chain_id, lending_asset FROM market_summary ORDER BY chain_id, lending_asset').all()).toEqual([
      { chain_id: 1, lending_asset: '0xb' },
      { chain_id: 2, lending_asset: '0xb' },
    ]);
    expect(db.prepare(`SELECT chain_id FROM indexer_cursor WHERE kind = 'market_summary_sweep'`).all()).toEqual([
      { chain_id: 2 },
    ]);
  });

  it('is a no-op on a table with nothing to remove, and runs twice', () => {
    const { db } = createSqliteD1(BEFORE);
    insert(db, 'current-active', CURRENT);
    summary(db, 84532, '0xl');
    cursor(db, 84532);
    db.exec(read(THIS));
    db.exec(read(THIS));
    expect(db.prepare('SELECT COUNT(*) AS n FROM signed_offers').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM market_summary').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM indexer_cursor').get()).toEqual({ n: 1 });
  });
});
