/**
 * An offer its holder closed while the platform was paused: it ends at the
 * time the event states and stays an active row, because what it holds is
 * still in place until somebody cancels it. Runs against the real migrated
 * schema.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { zeroAddress, type Address, type PublicClient } from 'viem';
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
    const run = (l: ReturnType<typeof log>) => processOfferLogs([l], env, CHAIN, at, client, '0xd1' as Address, 1_000n);
    await run(log('OfferClosedInPause', { offerId: 7n, holder: '0xmaker', by: '0xmaker', endsAt: 5_000n }, 50n));
    await run(log('OfferClosedInPause', { offerId: 8n, holder: '0xmaker', by: '0xmaker', endsAt: 5_000n }, 50n));
    expect(row(7)).toEqual({ status: 'active', expires_at: 5_000 });
    expect(row(8)).toEqual({ status: 'accepted', expires_at: 0 });
    await run(log('OfferCanceled', { offerId: 7n, creator: '0xmaker' }, 60n));
    expect(row(7)).toEqual({ status: 'cancelled', expires_at: 5_000 });
  });
});

describe('OfferCreated', () => {
  it('opens the row with the offer as it stands at the settled block', async () => {
    const h = createSqliteD1(ALL);
    const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
    const offer = (amount: bigint) => ({
      creator: A(1), offerType: 0, principalLiquidity: 0, collateralLiquidity: 0, accepted: false, assetType: 0,
      collateralAssetType: 0, useFullTermInterest: false, creatorRiskAndTermsConsent: false, allowsPartialRepay: false,
      lendingAsset: A(2), amount, interestRateBps: 500n, collateralAsset: A(3), collateralAmount: 9n, durationDays: 30n,
      tokenId: 0n, positionTokenId: 4n, quantity: 0n, collateralTokenId: 0n, collateralQuantity: 0n, prepayAsset: zeroAddress,
    });
    // The newest block (no number) shows an edit the network may still replace.
    const read = { readContract: async (q: { blockNumber?: bigint }) => offer(q.blockNumber === 180n ? 700n : 1n) } as unknown as PublicClient;
    await processOfferLogs(
      [log('OfferCreated', { offerId: 7n, creator: A(1), offerType: 0 }, 150n)],
      { DB: h.d1 } as unknown as Env, CHAIN, new Map([[150n, 5_000]]), read, '0xd1' as Address, 180n,
    );
    expect(h.db.prepare('SELECT amount, is_stub, last_event_block FROM offers WHERE offer_id = 7').get())
      .toEqual({ amount: '700', is_stub: 0, last_event_block: null });
  });
});
