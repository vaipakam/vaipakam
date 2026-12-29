/**
 * #3327 — `SignedOfferCancelFloorRaised` cancels every active order of the
 * signer whose nonce is below the floor. The nonce column is decimal text of
 * a uint256, so the comparison must hold past 2^63, where a SQLite cast would
 * lose precision.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PublicClient } from 'viem';
import { createSqliteD1 } from './helpers/sqliteD1';
import { processSignedOfferLogs, type DecodedLog } from '../src/chainIndexer';
import type { Env } from '../src/env';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const ALL = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const SIGNER = '0x00000000000000000000000000000000000000aa';
const OTHER = '0x00000000000000000000000000000000000000bb';
const BIG = (1n << 200n).toString();

function insert(db: ReturnType<typeof createSqliteD1>['db'], orderHash: string, signer: string, nonce: string, status = 'active') {
  db.prepare(
    `INSERT INTO signed_offers
       (chain_id, order_hash, signer, order_json, signature,
        offer_type, lending_asset, collateral_asset, duration_days,
        asset_type, collateral_asset_type, interest_rate_bps, interest_rate_bps_max,
        amount, amount_max, collateral_amount, collateral_amount_max,
        fill_mode, expires_at, deadline, nonce, status, filled_amount, created_at, updated_at)
     VALUES (84532, ?, ?, '{}', '0xsig', 0, '0xl', '0xc', 30, 0, 0, 500, 500,
             '1', '1', '1', '1', 0, 0, 0, ?, ?, '0', 1, 1)`,
  ).run(orderHash, signer, nonce, status);
}

function floorLog(signer: string, floor: bigint): DecodedLog {
  return {
    eventName: 'SignedOfferCancelFloorRaised',
    args: { signer, floor },
    blockNumber: 10n,
    transactionHash: '0xtx',
    logIndex: 0,
  };
}

describe('SignedOfferCancelFloorRaised (#3327)', () => {
  it('cancels only the signer’s active orders below the floor, comparing as uint256', async () => {
    const { db, d1 } = createSqliteD1(ALL);
    insert(db, 'below', SIGNER, '5');
    insert(db, 'at', SIGNER, '100');
    insert(db, 'above-big', SIGNER, BIG);
    insert(db, 'below-big', SIGNER, (1n << 199n).toString());
    insert(db, 'filled', SIGNER, '1', 'filled');
    insert(db, 'other', OTHER, '1');
    const env = { DB: d1 } as unknown as Env;
    const n = await processSignedOfferLogs(
      [floorLog(SIGNER, 100n), floorLog(SIGNER, 1n << 200n)],
      env,
      84532,
      new Map([[10n, 1_000]]),
      {} as PublicClient,
      '0x0000000000000000000000000000000000000001',
    );
    expect(n).toBe(3);
    const status = Object.fromEntries(
      (db.prepare('SELECT order_hash, status FROM signed_offers').all() as Array<{ order_hash: string; status: string }>)
        .map((r) => [r.order_hash, r.status]),
    );
    expect(status).toEqual({
      below: 'nonce_burned',
      at: 'nonce_burned', // below the second floor, 2^200
      'above-big': 'active',
      'below-big': 'nonce_burned',
      filled: 'filled',
      other: 'active',
    });
  });
});

describe('a signed offer names the event that last changed it (#3921 B2)', () => {
  const at = (db: ReturnType<typeof createSqliteD1>['db'], orderHash: string) =>
    Object.values(
      db
        .prepare(
          'SELECT last_event_block, last_event_tx_index, last_event_log_index FROM signed_offers WHERE order_hash = ?',
        )
        .get(orderHash) as object,
    );
  const DIAMOND = '0x0000000000000000000000000000000000000001';

  it('a cancel or a floor names the event; a match names the read at its block', async () => {
    const { db, d1 } = createSqliteD1(ALL);
    const env = { DB: d1 } as unknown as Env;
    insert(db, '0xc1', SIGNER, '5');
    insert(db, '0xf1', OTHER, '1');
    insert(db, '0xm1', SIGNER, '7');
    db.prepare("UPDATE signed_offers SET amount = '1', amount_max = '10' WHERE order_hash = '0xm1'").run();
    expect(at(db, '0xc1')).toEqual([null, null, null]); // born off chain: no event yet
    const client = { readContract: async () => 4n } as unknown as PublicClient;
    await processSignedOfferLogs(
      [
        { eventName: 'SignedOfferCancelled', args: { orderHash: '0xc1' }, blockNumber: 20n, transactionHash: '0xt', transactionIndex: 3, logIndex: 8 },
        { ...floorLog(OTHER, 5n), blockNumber: 21n, transactionIndex: 0, logIndex: 1 },
        { eventName: 'SignedOfferMatched', args: { orderHash: '0xm1', fillAmount: 4n }, blockNumber: 22n, transactionHash: '0xt', transactionIndex: 2, logIndex: 5 },
      ],
      env,
      84532,
      new Map([[20n, 2_000], [21n, 2_100], [22n, 2_200]]),
      client,
      DIAMOND,
    );
    expect(at(db, '0xc1')).toEqual([20, 3, 8]);
    expect(at(db, '0xf1')).toEqual([21, 0, 1]);
    expect(at(db, '0xm1')).toEqual([22, null, null]);
    // When it ended is the block's time, whatever the clock here says; an
    // order with something left has not ended (#4944 r7).
    const ended = (h: string) =>
      (db.prepare('SELECT ended_at FROM signed_offers WHERE order_hash = ?').get(h) as { ended_at: number | null }).ended_at;
    expect([ended('0xc1'), ended('0xf1'), ended('0xm1')]).toEqual([2_000, 2_100, null]);
    const log = (eventName: string, args: Record<string, unknown>) =>
      processSignedOfferLogs(
        [{ eventName, args, blockNumber: 23n, transactionHash: '0xt', transactionIndex: 0, logIndex: 0 }],
        env, 84532, new Map([[23n, 2_300]]),
        { readContract: async () => 10n } as unknown as PublicClient, DIAMOND,
      );
    insert(db, '0xn1', OTHER, '9');
    insert(db, '0xo1', OTHER, '10');
    db.prepare("UPDATE signed_offers SET amount = '1', amount_max = '10' WHERE order_hash = '0xo1'").run();
    insert(db, '0xs1', OTHER, '11');
    await log('SignedOfferNonceBurned', { signer: OTHER, nonce: 9n });
    await log('SignedOfferFilled', { orderHash: '0xo1', amount: 6n });
    await log('SignedCollectionOfferFilled', { orderHash: '0xs1', loansLeft: 0n });
    await log('SignedOfferMatched', { orderHash: '0xm1', fillAmount: 6n });
    expect(['0xn1', '0xo1', '0xs1', '0xm1'].map(ended)).toEqual([2_300, 2_300, 2_300, 2_300]);
    // The accept's own principal, where the order asked for more.
    expect(db.prepare("SELECT status, amount_max, filled_amount FROM signed_offers WHERE order_hash = '0xo1'").get())
      .toEqual({ status: 'filled', amount_max: '10', filled_amount: '6' });
  });

  it('a match and a cancel in one block leave the order cancelled with what was lent under it', async () => {
    const { db, d1 } = createSqliteD1(ALL);
    const env = { DB: d1 } as unknown as Env;
    insert(db, '0xp1', SIGNER, '7');
    db.prepare("UPDATE signed_offers SET amount = '1', amount_max = '10' WHERE order_hash = '0xp1'").run();
    const base = { blockNumber: 30n, transactionHash: '0xt', transactionIndex: 0 };
    await processSignedOfferLogs(
      [
        { ...base, eventName: 'SignedOfferMatched', args: { orderHash: '0xp1', fillAmount: 4n }, logIndex: 1 },
        { ...base, eventName: 'SignedOfferCancelled', args: { orderHash: '0xp1' }, logIndex: 2 },
      ],
      env,
      84532,
      new Map([[30n, 3_000]]),
      { readContract: async () => 4n } as unknown as PublicClient,
      DIAMOND,
    );
    expect(db.prepare("SELECT status, filled_amount FROM signed_offers WHERE order_hash = '0xp1'").get())
      .toEqual({ status: 'cancelled', filled_amount: '4' });
  });
});
