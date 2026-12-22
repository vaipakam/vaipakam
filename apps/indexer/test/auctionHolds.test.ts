/**
 * #4987 — which vault holds what for a rate auction (migration 0167), read
 * off the Diamond's own `AuctionFundsHeld`. The logs are encoded and decoded
 * with the compiled ABI, so a renamed argument fails here.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { decodeEventLog, encodeAbiParameters, encodeEventTopics, type Abi, type AbiEvent } from 'viem';
import { describe, expect, it } from 'vitest';
import { recordAuctionHolds, type AuctionHoldDb, type AuctionHoldLog } from '../src/auctionHolds';
import { listTablesResetOnDiamondChange, listTablesResetOnRebuild, type EpochDb } from '../src/deploymentEpoch';
import { createSqliteD1 } from './helpers/sqliteD1';

const DIR = new URL('../migrations/', import.meta.url);
const MIGRATIONS = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, DIR), 'utf8'));

const ABI = DIAMOND_ABI_VIEM as Abi;
const CHAIN = 84532;
const BORROWER = `0x${'aB'.repeat(20)}`;
const BIDDER = `0x${'cD'.repeat(20)}`;
const WETH = `0x${'eF'.repeat(20)}`;
const USDC = `0x${'Ba'.repeat(20)}`;

function log(eventName: string, args: Record<string, unknown>, block: number, logIndex = 0): AuctionHoldLog {
  const event = ABI.find((e): e is AbiEvent => e.type === 'event' && e.name === eventName)!;
  const plain = event.inputs.filter((i) => !i.indexed);
  const lower = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === 'string' ? v.toLowerCase() : v]));
  const topics = encodeEventTopics({ abi: [event], eventName, args: lower } as never) as [`0x${string}`, ...`0x${string}`[]];
  const data = encodeAbiParameters(plain, plain.map((i) => lower[i.name!]) as never);
  // viem decodes addresses to their checksummed form, as the scan sees them.
  return { eventName, args: decodeEventLog({ abi: [event], topics, data }).args, blockNumber: BigInt(block), logIndex };
}
const held = (auctionId: bigint, bidId: bigint, owner: string, asset: string, block: number, logIndex = 0) =>
  log('AuctionFundsHeld', { auctionId, bidId, owner, asset, fromVault: 5n, fromWallet: 7n }, block, logIndex);
const released = (auctionId: bigint, bidId: bigint, owner: string, asset: string, block: number) =>
  log('AuctionFundsReleased', { auctionId, bidId, owner, asset, amount: 12n, reason: 1 }, block);

function setup() {
  const h = createSqliteD1(MIGRATIONS);
  const rows = () =>
    h.db
      .prepare('SELECT auction_id, bid_id, account, asset, block_number FROM auction_holds WHERE chain_id = ? ORDER BY auction_id, bid_id')
      .all(CHAIN)
      .map((r) => ({ ...r }));
  return { h, rows, d1: h.d1 as AuctionHoldDb };
}
const COLLATERAL = { auction_id: 1, bid_id: 0, account: BORROWER.toLowerCase(), asset: WETH.toLowerCase(), block_number: 10 };
const BID = { auction_id: 1, bid_id: 4, account: BIDDER.toLowerCase(), asset: USDC.toLowerCase(), block_number: 20 };

describe('auction holds', () => {
  it('an opening and a bid give one row each, with the vault owner and the asset', async () => {
    const t = setup();
    expect(await recordAuctionHolds(t.d1, CHAIN, [held(1n, 0n, BORROWER, WETH, 10)])).toBe(1);
    await recordAuctionHolds(t.d1, CHAIN, [held(1n, 4n, BIDDER, USDC, 20)]);
    expect(t.rows()).toEqual([COLLATERAL, BID]);
  });

  it('added collateral and a raised bid keep one row per hold, in one scan or in several', async () => {
    const t = setup();
    // One scan, handed over out of order: the first event on chain is the record.
    await recordAuctionHolds(t.d1, CHAIN, [held(1n, 0n, BORROWER, WETH, 12), held(1n, 0n, BORROWER, WETH, 10)]);
    await recordAuctionHolds(t.d1, CHAIN, [held(1n, 4n, BIDDER, USDC, 20)]);
    await recordAuctionHolds(t.d1, CHAIN, [held(1n, 4n, BIDDER, USDC, 25), held(1n, 0n, BORROWER, WETH, 26)]);
    expect(t.rows()).toEqual([COLLATERAL, BID]);
  });

  it('a release leaves the row, and a replay gives the same rows', async () => {
    const t = setup();
    const history = [held(1n, 0n, BORROWER, WETH, 10), held(1n, 4n, BIDDER, USDC, 20), released(1n, 4n, BIDDER, USDC, 30)];
    await recordAuctionHolds(t.d1, CHAIN, history);
    await recordAuctionHolds(t.d1, CHAIN, history);
    expect(t.rows()).toEqual([COLLATERAL, BID]);
    expect(await recordAuctionHolds(t.d1, CHAIN, [released(1n, 0n, BORROWER, WETH, 31)])).toBe(0);
  });

  it('holds of the same numbers on another network are separate rows', async () => {
    const t = setup();
    await recordAuctionHolds(t.d1, CHAIN, [held(1n, 0n, BORROWER, WETH, 10)]);
    await recordAuctionHolds(t.d1, 421614, [held(1n, 0n, BIDDER, USDC, 10)]);
    expect(t.rows()).toEqual([COLLATERAL]);
  });

  it('a rebuild and a new deployment both clear the table for the replay', async () => {
    const db = setup().h.d1 as EpochDb;
    expect(await listTablesResetOnRebuild(db)).toContain('auction_holds');
    expect(await listTablesResetOnDiamondChange(db)).toContain('auction_holds');
  });

  it('one account\'s held assets are answered from the index alone', () => {
    const { h } = setup();
    const plan = h.db
      .prepare('EXPLAIN QUERY PLAN SELECT DISTINCT asset FROM auction_holds WHERE chain_id = ? AND account = ?')
      .all(CHAIN, BORROWER.toLowerCase()) as { detail: string }[];
    expect(plan.map((p) => p.detail)).toEqual([expect.stringContaining('USING COVERING INDEX idx_auction_holds_account')]);
  });
});
