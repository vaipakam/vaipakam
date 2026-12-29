/**
 * An offer its holder closed while the platform was paused: it ends at the
 * time the event states and stays an active row, because what it holds is
 * still in place until somebody cancels it. Runs against the real migrated
 * schema.
 */
import { readFileSync, readdirSync } from 'node:fs';
import type { Address, PublicClient } from 'viem';
import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import { processOfferLogs } from '../src/chainIndexer';
import { createSqliteD1 } from './helpers/sqliteD1';

const DIR = new URL('../migrations/', import.meta.url);
const ALL = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(new URL(f, DIR), 'utf8'));
const CHAIN = 84532;
const client = { readContract: async () => { throw new Error('no read expected'); } } as unknown as PublicClient;
const log = (eventName: string, args: Record<string, unknown>, block: bigint) => ({
  eventName, args, blockNumber: block, transactionHash: '0xt', transactionIndex: 0, logIndex: 1,
});

describe('OfferClosedInPause', () => {
  it('ends the offer at the stated time, then lets its cancel close the row', async () => {
    const h = createSqliteD1(ALL);
    const env = { DB: h.d1 } as unknown as Env;
    const seed = (id: number, status: string) =>
      h.db.prepare(
        `INSERT INTO offers (chain_id, offer_id, status, creator, offer_type, lending_asset, collateral_asset,
           asset_type, collateral_asset_type, principal_liquidity, collateral_liquidity, token_id, collateral_token_id,
           duration_days, interest_rate_bps, amount, collateral_amount, first_seen_block, first_seen_at, updated_at)
         VALUES (?, ?, ?, '0xmaker', 0, '0xl', '0xc', 0, 0, 0, 0, '0', '0', 30, 500, '1', '1', 1, 1, 1)`,
      ).run(CHAIN, id, status);
    seed(7, 'active');
    seed(8, 'accepted');
    const row = (id: number) => h.db.prepare('SELECT status, expires_at FROM offers WHERE offer_id = ?').get(id);
    const at = new Map([[50n, 5_000], [60n, 6_000]]);
    const run = (l: ReturnType<typeof log>) => processOfferLogs([l], env, CHAIN, at, client, '0xd1' as Address);
    await run(log('OfferClosedInPause', { offerId: 7n, holder: '0xmaker', by: '0xmaker', endsAt: 5_000n }, 50n));
    await run(log('OfferClosedInPause', { offerId: 8n, holder: '0xmaker', by: '0xmaker', endsAt: 5_000n }, 50n));
    expect(row(7)).toEqual({ status: 'active', expires_at: 5_000 });
    expect(row(8)).toEqual({ status: 'accepted', expires_at: 0 });
    await run(log('OfferCanceled', { offerId: 7n, creator: '0xmaker' }, 60n));
    expect(row(7)).toEqual({ status: 'cancelled', expires_at: 5_000 });
  });
});
