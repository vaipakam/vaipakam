/**
 * #4103 — the statement's price at the event, against the REAL migrated
 * schema on SQLite: which assets a block's money events record, and how one
 * batched read per block fills them (priced, refused by name, unreadable
 * after the attempts, never another block's price).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { stringToHex } from 'viem';
import { createSqliteD1 } from './helpers/sqliteD1';
import {
  PRICE_READ_ATTEMPTS,
  blockPriceAssets,
  fillStatementPrices,
  loansNeeded,
  loanAssetsFromDetails,
  recordBlockPrices,
  unitSymbol,
  type BlockPrices,
  type PriceDb,
} from '../src/statement/prices';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const CHAIN = 84532;
const USDC = '0x' + 'ee'.repeat(20);
const WETH = '0x' + 'dd'.repeat(20);
const PREPAY = '0x' + 'cc'.repeat(20);
const ME = '0x' + 'a1'.repeat(20);

const details = (loanId: number) => ({
  eventName: 'LoanInitiatedDetails',
  args: { loanId: BigInt(loanId), details: { principalAsset: USDC, collateralAsset: WETH, prepayAsset: PREPAY } },
});

function setup() {
  const h = createSqliteD1(MIGRATIONS);
  return { d1: h.d1 as PriceDb, raw: h.db };
}

const rows = (raw: ReturnType<typeof setup>['raw']) =>
  raw.prepare(`SELECT block_number, asset, status, price, price_decimals, asset_decimals, unit, reason, read_attempts FROM statement_prices ORDER BY block_number, asset`).all();

describe('statement prices: what a block records', () => {
  it('reads the assets a loan opening names', () => {
    expect(loanAssetsFromDetails(details(1).args)).toEqual({ principal: USDC, collateral: WETH, prepay: PREPAY });
  });

  it('records the asset an event names and the loan assets its rules use', () => {
    const loans = new Map([['7', { principal: USDC, collateral: WETH }]]);
    const assets = blockPriceAssets(
      [
        { eventName: 'LoanSettlementBreakdown', args: { loanId: 7n } },
        { eventName: 'SellerInterestClaimClosed', args: { loanId: 7n, asset: WETH.toUpperCase().replace('0X', '0x') } },
        { eventName: 'OfferCreated', args: { offerId: 1n } },
      ],
      loans,
      undefined,
    );
    expect(assets).toEqual([WETH, USDC].sort());
  });

  it('records every asset a list field names', () => {
    const args = { loanId: 7n, payAsset: USDC, lotAssets: [WETH, PREPAY], lots: [1n, 2n], received: [1n, 2n] };
    expect(blockPriceAssets([{ eventName: 'LastSaleBought', args }], new Map(), undefined)).toEqual([WETH, PREPAY, USDC].sort());
  });

  it('reads each loan of an internal match by the field that names it', () => {
    const PEPE = '0x' + 'ab'.repeat(20);
    const args = { loanIdA: 7n, loanIdB: 8n, loanIdC: 0n };
    expect(loansNeeded([{ eventName: 'InternalMatchExecuted', args }]).sort()).toEqual(['7', '8']);
    const loans = new Map([
      ['7', { principal: USDC, collateral: WETH }],
      ['8', { principal: WETH, collateral: PEPE }],
    ]);
    expect(blockPriceAssets([{ eventName: 'InternalMatchExecuted', args }], loans, undefined)).toEqual([USDC, WETH, PEPE].sort());
  });

  it('leaves out an asset it cannot resolve rather than guessing', () => {
    expect(blockPriceAssets([{ eventName: 'LoanSettlementBreakdown', args: { loanId: 9n } }], new Map(), undefined)).toEqual([]);
  });

  it('writes one pending row per asset, from the block itself or the stored opening, once', async () => {
    const { d1, raw } = setup();
    // Loan 3 opened earlier: its opening is stored.
    raw
      .prepare(
        `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, loan_id, args_json, block_at)
         VALUES (?, 5, 0, '0x01', 'LoanInitiatedDetails', NULL, ?, 100)`,
      )
      .run(CHAIN, JSON.stringify({ loanId: '3', details: { principalAsset: WETH, collateralAsset: USDC, prepayAsset: '0x' + '0'.repeat(40) } }));
    const logs = [
      details(4),
      { eventName: 'LoanInitiated', args: { loanId: 4n, lender: ME } },
      { eventName: 'LoanSettlementBreakdown', args: { loanId: 3n } },
    ];
    await recordBlockPrices({ db: d1, chainId: CHAIN, blockNumber: 10, blockAt: 1000, logs });
    await recordBlockPrices({ db: d1, chainId: CHAIN, blockNumber: 10, blockAt: 1000, logs });
    expect(rows(raw).map((r) => [r.asset, r.status])).toEqual([
      [WETH, 'pending'],
      [USDC, 'pending'],
    ].sort((a, b) => a[0]!.localeCompare(b[0]!)));
  });

  it('records nothing for a block with no money event', async () => {
    const { d1, raw } = setup();
    await recordBlockPrices({ db: d1, chainId: CHAIN, blockNumber: 10, blockAt: 1000, logs: [{ eventName: 'OfferCreated', args: {} }] });
    expect(rows(raw)).toEqual([]);
  });
});

describe('statement prices: the read', () => {
  const pending = (raw: ReturnType<typeof setup>['raw'], block: number, asset: string) =>
    raw.prepare(`INSERT INTO statement_prices (chain_id, block_number, asset, block_at) VALUES (?, ?, ?, 0)`).run(CHAIN, block, asset);

  it('stores the price, the unit, a refusal by name and the decimals, one read per block', async () => {
    const { d1, raw } = setup();
    pending(raw, 10, USDC);
    pending(raw, 10, WETH);
    pending(raw, 11, USDC);
    const reads: Array<[bigint, readonly string[]]> = [];
    const answers: Record<string, BlockPrices> = {
      '10': {
        unit: 'USD',
        answers: new Map([
          [USDC, { status: 'priced', price: '100000000', priceDecimals: 8, assetDecimals: 6 }],
          [WETH, { status: 'refused', reason: 'StalePriceData', assetDecimals: 18 }],
        ]),
      },
      '11': { unit: 'USD', answers: new Map([[USDC, { status: 'priced', price: '99990000', priceDecimals: 8, assetDecimals: 6 }]]) },
    };
    const n = await fillStatementPrices({
      db: d1,
      chainId: CHAIN,
      throughBlock: 100,
      maxBlocks: 10,
      canRead: () => true,
      read: async (b, assets) => {
        reads.push([b, assets]);
        return answers[String(b)]!;
      },
    });
    expect(n).toBe(2);
    expect(reads).toEqual([
      [10n, [WETH, USDC].sort()],
      [11n, [USDC]],
    ]);
    const got = rows(raw);
    const usdc10 = got.find((r) => r.block_number === 10 && r.asset === USDC)!;
    expect(usdc10).toMatchObject({ status: 'priced', price: '100000000', price_decimals: 8, asset_decimals: 6, unit: 'USD', reason: null });
    const weth10 = got.find((r) => r.block_number === 10 && r.asset === WETH)!;
    expect(weth10).toMatchObject({ status: 'refused', price: null, reason: 'StalePriceData', asset_decimals: 18 });
    expect(got.find((r) => r.block_number === 11)!.price).toBe('99990000');
  });

  it('marks a block unreadable after the attempts, never filling it from another block', async () => {
    const { d1, raw } = setup();
    pending(raw, 10, USDC);
    const fail = () =>
      fillStatementPrices({
        db: d1,
        chainId: CHAIN,
        throughBlock: 100,
        maxBlocks: 10,
        canRead: () => true,
        read: async () => {
          throw new Error('missing trie node');
        },
      });
    for (let i = 1; i < PRICE_READ_ATTEMPTS; i++) {
      await fail();
      expect(rows(raw)[0]).toMatchObject({ status: 'pending', read_attempts: i });
    }
    await fail();
    expect(rows(raw)[0]).toMatchObject({ status: 'unreadable', price: null, read_attempts: PRICE_READ_ATTEMPTS });
  });

  it('reads nothing above the scan cursor and stops when the pass cannot afford more', async () => {
    const { d1, raw } = setup();
    pending(raw, 10, USDC);
    pending(raw, 50, USDC);
    let reads = 0;
    const read = async () => {
      reads++;
      return { unit: 'USD', answers: new Map() } as BlockPrices;
    };
    await fillStatementPrices({ db: d1, chainId: CHAIN, throughBlock: 20, maxBlocks: 10, canRead: () => true, read });
    expect(reads).toBe(1);
    await fillStatementPrices({ db: d1, chainId: CHAIN, throughBlock: 100, maxBlocks: 10, canRead: () => false, read });
    expect(reads).toBe(1);
  });

  it('reads the unit of account symbol from its bytes32', () => {
    expect(unitSymbol(stringToHex('USD', { size: 32 }))).toBe('USD');
    expect(unitSymbol('0x' + '00'.repeat(32))).toBeNull();
    expect(unitSymbol('nonsense')).toBeNull();
  });
});
