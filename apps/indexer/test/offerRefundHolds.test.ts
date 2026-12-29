/** #3744 — the offer amounts kept for an offer token's holder: recorded from
 *  the contract's events, followed as the token moves, listed until collected. */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { processOfferLogs, refreshStubOffers } from '../src/chainIndexer';
import { createBudget } from '../src/subrequestBudget';
import { pruneOldCancelledOffers } from '../src/cancelledOfferRetention';
import { handleOfferKeptAmounts, recordOfferRefundHolds, KEPT_AMOUNTS_PAGE } from '../src/offerRefundHolds';
import type { Env } from '../src/env';
import { createSqliteD1 } from './helpers/sqliteD1';

const DIR = new URL('../migrations/', import.meta.url);
const DDL = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(new URL(f, DIR), 'utf8'));
const CHAIN = 84532;
const HOLDER = '0x00000000000000000000000000000000000000A1';
const BUYER = '0x00000000000000000000000000000000000000B2';
const COIN = '0x00000000000000000000000000000000000000c3';
const NFT = '0x00000000000000000000000000000000000000d4';
const ZERO = '0x0000000000000000000000000000000000000000';

function harness() {
  const h = createSqliteD1(DDL);
  const env = { DB: h.d1, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
  return { ...h, env };
}
type H = ReturnType<typeof harness>;

function seedOffer(h: H, offerId: number, over: { lending?: string; type?: number; tokenId?: string; stub?: number } = {}) {
  h.db
    .prepare(
      `INSERT INTO offers (chain_id, offer_id, creator, offer_type, lending_asset, collateral_asset, asset_type,
         collateral_asset_type, token_id, amount, interest_rate_bps, collateral_amount, duration_days,
         first_seen_block, first_seen_at, updated_at, status, is_stub)
       VALUES (?, ?, ?, 0, ?, '0xcc', ?, 0, ?, '1', 1, '1', 1, 1, 1, 1, 'cancelled', ?)`,
    )
    .run(CHAIN, offerId, HOLDER, over.lending ?? COIN, over.type ?? 0, over.tokenId ?? '0', over.stub ?? 0);
}

const ev = (eventName: string, args: Record<string, unknown>, block: number, logIndex = 0) => ({
  eventName, args, blockNumber: BigInt(block), logIndex,
});
const held = (block: number, over: Record<string, unknown> = {}, logIndex = 0) =>
  ev('OfferRefundHeld', { offerId: 5n, positionToken: 9n, holder: HOLDER, asset: COIN, tokenId: 0n, amount: 700n, ...over }, block, logIndex);
const collected = (block: number, over: Record<string, unknown> = {}) =>
  ev('OfferRefundCollected', { positionToken: 9n, holder: HOLDER, asset: COIN, tokenId: 0n, amount: 700n, received: 700n, ...over }, block);
const moved = (from: string, to: string, block: number, logIndex = 0) => ev('Transfer', { from, to, tokenId: 9n }, block, logIndex);

const record = (h: H, ...logs: ReturnType<typeof ev>[]) =>
  recordOfferRefundHolds(h.d1, CHAIN, logs, new Map(logs.map((l) => [l.blockNumber, 1_000 + Number(l.blockNumber)])));

async function kept(h: H, who: string, before?: string) {
  const query = `chainId=${CHAIN}${before === undefined ? '' : `&before=${before}`}`;
  const res = await handleOfferKeptAmounts(new Request(`https://idx/offers/kept-amounts/${who}?${query}`), h.env, who);
  expect(res.status).toBe(200);
  return (await res.json()) as { kept: Record<string, unknown>[]; nextBefore: string | null; truncated: boolean };
}

describe('offer amounts kept for the token holder', () => {
  it('reads the names the contract declares', () => {
    const inputs = (n: string) =>
      (DIAMOND_ABI_VIEM as { type: string; name?: string; inputs?: { name: string }[] }[])
        .find((e) => e.type === 'event' && e.name === n)!.inputs!.map((i) => i.name);
    expect(inputs('OfferRefundHeld')).toEqual(['offerId', 'positionToken', 'holder', 'asset', 'tokenId', 'amount']);
    expect(inputs('OfferRefundCollected')).toEqual(['positionToken', 'holder', 'asset', 'tokenId', 'amount', 'received']);
  });

  it('lists one line per collect call, adding up what was kept at different times', async () => {
    const h = harness();
    seedOffer(h, 5);
    await record(h, held(10), held(12, { amount: 300n }));
    expect(await kept(h, HOLDER)).toMatchObject({
      truncated: false,
      kept: [{ positionTokenId: '9', offerId: 5, assetKind: 0, asset: COIN, tokenId: '0', amount: '1000', heldSince: 1_010 }],
    });
  });

  it('drops a line once it is collected, and lists what is kept after that', async () => {
    const h = harness();
    seedOffer(h, 5);
    await record(h, held(10), collected(11));
    expect((await kept(h, HOLDER)).kept).toEqual([]);
    await record(h, held(12, { amount: 40n }));
    expect((await kept(h, HOLDER)).kept).toMatchObject([{ amount: '40', heldSince: 1_012 }]);
  });

  it('an old cancelled offer keeps its row, and so the asset kind, until the amount is collected', async () => {
    const h = harness();
    seedOffer(h, 5, { lending: NFT, type: 1, tokenId: '3' });
    seedOffer(h, 6);
    h.db.prepare('UPDATE offers SET cancelled_at = 1, created_at = 1').run();
    await record(h, held(10, { asset: NFT, tokenId: 3n, amount: 1n }));
    const offers = () => h.db.prepare('SELECT offer_id FROM offers').all().map((o) => (o as { offer_id: number }).offer_id);
    await pruneOldCancelledOffers(h.env);
    expect(offers()).toEqual([5]);
    expect((await kept(h, HOLDER)).kept).toMatchObject([{ asset: NFT, assetKind: 1 }]);
    await record(h, collected(11, { asset: NFT, tokenId: 3n, amount: 1n }));
    await pruneOldCancelledOffers(h.env);
    expect(offers()).toEqual([]);
  });

  it('a collection of one asset leaves the others kept', async () => {
    const h = harness();
    seedOffer(h, 5);
    await record(h, held(10), held(10, { asset: NFT, tokenId: 3n, amount: 1n }, 1), collected(11));
    expect((await kept(h, HOLDER)).kept).toMatchObject([{ asset: NFT, tokenId: '3' }]);
  });

  it('follows the token to its new holder, after its retirement too', async () => {
    const h = harness();
    seedOffer(h, 5);
    await record(h, held(10), ev('PositionRetired', { tokenId: 9n }, 10, 1), moved(HOLDER, BUYER, 11));
    expect((await kept(h, HOLDER)).kept).toEqual([]);
    expect((await kept(h, BUYER)).kept).toHaveLength(1);
  });

  it('changes nothing when blocks are recorded again', async () => {
    const h = harness();
    seedOffer(h, 5);
    const logs = [held(10), moved(HOLDER, BUYER, 11), moved(BUYER, HOLDER, 12), held(13)];
    await record(h, ...logs);
    await record(h, moved(HOLDER, BUYER, 11));
    await record(h, ...logs);
    expect((await kept(h, HOLDER)).kept).toMatchObject([{ amount: '1400' }]);
    expect((await kept(h, BUYER)).kept).toEqual([]);
  });

  it('ignores a coin transfer and a mint', async () => {
    const h = harness();
    seedOffer(h, 5);
    await record(h, held(10), ev('Transfer', { from: HOLDER, to: BUYER, value: 9n }, 11), moved(ZERO, BUYER, 12));
    expect((await kept(h, HOLDER)).kept).toHaveLength(1);
  });

  it('states the kind of an NFT the offer lent, and not known without its offer', async () => {
    const h = harness();
    seedOffer(h, 5, { lending: NFT, type: 1, tokenId: '3' });
    await record(
      h,
      held(10, { asset: NFT, tokenId: 3n, amount: 1n }),
      held(10, { asset: COIN }, 1),
      held(10, { offerId: 6n, positionToken: 10n }, 2),
    );
    expect((await kept(h, HOLDER)).kept.map((k) => k.assetKind)).toEqual([null, 0, 1]);
    // The offer's row arrives later: the kind is then known.
    seedOffer(h, 6);
    expect((await kept(h, HOLDER)).kept.map((k) => k.assetKind)).toEqual([0, 0, 1]);
  });

  it('knows the kind of an offer cancelled unfilled before it was indexed, which the chain no longer holds', async () => {
    const h = harness();
    const DIAMOND = '0x0000000000000000000000000000000000000001' as const;
    const gone = { readContract: async () => ({ creator: ZERO }) } as never;
    const index = async (offerId: bigint, described: boolean) => {
      const logs = [
        ev('OfferCreated', { offerId, creator: HOLDER, offerType: 1 }, 10, 0),
        ev('OfferCreatedDetails', {
          offerId, creator: HOLDER, lendingAsset: COIN,
          fields: {
            offerType: 1, assetType: 0, collateralAssetType: 2, amount: 500n, tokenId: 0n, collateralAsset: NFT,
            collateralAmount: 1n, interestRateBps: 700n, durationDays: 30n, amountMax: 500n,
            interestRateBpsMax: 700n, expiresAt: 5_000n, fillMode: 1, linkKind: 0,
          },
        }, 10, 1),
        ev('OfferCanceled', { offerId, creator: HOLDER, by: BUYER }, 11, 0),
      ].filter((l) => described || l.eventName !== 'OfferCreatedDetails');
      await processOfferLogs(logs as never, h.env, CHAIN, new Map([[10n, 1_010], [11n, 1_011]]), gone, DIAMOND, 1_000n);
    };
    const kinds = async () => (await kept(h, HOLDER)).kept.map((k) => [k.tokenId, k.assetKind]);
    await index(5n, true);
    await index(6n, false);
    await record(
      h,
      held(11, { asset: NFT, tokenId: 3n, amount: 1n }, 1),
      held(11, { offerId: 6n, positionToken: 10n, asset: NFT, tokenId: 4n, amount: 1n }, 2),
    );
    // Without the creation details nothing names the assets: not known, never a guess.
    expect(await kinds()).toEqual([['4', null], ['3', 2]]);
    const row = () => h.db.prepare('SELECT * FROM offers WHERE offer_id = 5').get();
    expect(row()).toMatchObject({
      status: 'cancelled', is_stub: 1, lending_asset: COIN, collateral_asset: NFT, amount: '500',
      interest_rate_bps: 700, collateral_amount: '1', duration_days: 30, expires_at: 5_000, fill_mode: 1,
    });
    const budget = createBudget('test', { external: 1_000, d1Queries: 1_000 });
    await refreshStubOffers(gone, DIAMOND, CHAIN, h.env, budget, 12n);
    expect(row()).toMatchObject({ is_stub: 0, collateral_asset_type: 2 });
    expect(await kinds()).toEqual([['4', null], ['3', 2]]);
  });

  it('serves whole lines in pages, newest first, and the cursor reaches every one once', async () => {
    const h = harness();
    const n = KEPT_AMOUNTS_PAGE + 3;
    await record(h, ...Array.from({ length: n }, (_, i) => held(10, { positionToken: BigInt(i + 1) }, i)));
    // More kept for the oldest line: it now stands first, with both amounts.
    await record(h, held(11, { positionToken: 1n, amount: 5n }));
    const first = await kept(h, HOLDER);
    expect(first.kept).toHaveLength(KEPT_AMOUNTS_PAGE);
    expect(first.truncated).toBe(true);
    expect(first.kept[0]).toMatchObject({ positionTokenId: '1', amount: '705', heldSince: 1_010 });
    const rest = await kept(h, HOLDER, first.nextBefore!);
    expect(rest).toMatchObject({ nextBefore: null, truncated: false });
    const seen = [...first.kept, ...rest.kept].map((k) => Number(k.positionTokenId));
    expect(seen).toEqual([1, ...Array.from({ length: n - 1 }, (_, i) => n - i)]);
  });

  it('ends the list when a page is exactly full, and refuses a cursor it did not give', async () => {
    const h = harness();
    await record(h, ...Array.from({ length: KEPT_AMOUNTS_PAGE }, (_, i) => held(10, { positionToken: BigInt(i + 1) }, i)));
    expect(await kept(h, HOLDER)).toMatchObject({ nextBefore: null, truncated: false });
    for (const bad of ['', '10', '10:x', '-1:0'])
      expect((await handleOfferKeptAmounts(new Request(`https://idx/x?chainId=${CHAIN}&before=${bad}`), h.env, HOLDER)).status).toBe(400);
  });

  it('never answers a failed read as empty', async () => {
    const h = harness();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.db.exec('DROP TABLE offer_refund_holds');
    const res = await handleOfferKeptAmounts(new Request(`https://idx/x?chainId=${CHAIN}`), h.env, HOLDER);
    expect(res.status).toBe(500);
    vi.restoreAllMocks();
  });
});
