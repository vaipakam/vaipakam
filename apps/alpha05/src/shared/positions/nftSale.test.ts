import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeErrorResult, encodeEventTopics, type Abi, type AbiEvent, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { keptMost, maySellNft, measureNftSale, mostToPay, nftSaleBlockers, nftSaleCall, nftSaleChanged, nftSaleOf, type NftSaleReview } from './nftSale';
import { nftSaleReceipt } from './nftSaleReceipt';

type Hex = `0x${string}`;
const ABI = DIAMOND_ABI_VIEM as unknown as Abi;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const OTHER = '0x00000000000000000000000000000000000000e2' as Hex;
const BUYER = '0x00000000000000000000000000000000000000aa' as Hex;
const NFT = '0x00000000000000000000000000000000000000c0' as Hex;
const PAY = '0x00000000000000000000000000000000000000e0' as Hex;
const NO_ORDER = `0x${'00'.repeat(32)}` as Hex;
const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;
const amount = (_a: Hex, v: bigint) => `${v}`;
const nft = (n: { tokenId: bigint }) => `#${n.tokenId}`;

const refusal = (errorName: string, args: readonly unknown[] = []) => encodeErrorResult({ abi: ABI, errorName, args } as never);
const raw = (over: Record<string, unknown> = {}) =>
  ({ started: true, startedAt: 600n, saleFor: 900, ran: 100n, price: 5_000n, endPrice: 1_000n, pieceEndsAt: 0n, orderHash: NO_ORDER, ownOrder: false, refusal: '0x', ...over }) as Parameters<typeof nftSaleOf>[0];
const lot = { collection: NFT, assetType: 1, tokenId: 7n, quantity: 0n, payAsset: PAY };
const review = (over: Partial<NftSaleReview> = {}): NftSaleReview => ({
  identity: '1:0xaa', subject: '9:buy', loanId: 9n, step: 'buy', lot, sale: nftSaleOf(raw(), 700), most: 5_000n, balance: 9_000n, allowance: 0n, approvalSteps: 1, senderBar: null, dryRun: null, readAt: 1, ...over,
});
const log = (eventName: string, args: Record<string, unknown>, address = DIAMOND): Log => {
  const ev = ABI.find((e) => e.type === 'event' && e.name === eventName) as AbiEvent;
  const data = ev.inputs.filter((i) => !i.indexed);
  return { address, topics: encodeEventTopics({ abi: [ev], eventName, args } as never), data: encodeAbiParameters(data, data.map((i) => args[i.name!])) } as unknown as Log;
};

describe('where the sale stands', () => {
  it('can be bought while it runs, and says when the price stops falling', () => {
    expect(nftSaleOf(raw(), 700)).toMatchObject({ phase: 'onSale', price: 5_000n, endPrice: 1_000n, reachesAt: 1_500, market: 'none', refusal: null });
    expect(nftSaleOf(raw({ ran: 900n }), 700).reachesAt).toBeNull();
    expect(nftSaleOf(raw({ orderHash: `0x${'11'.repeat(32)}`, ownOrder: true }), 700).market).toBe('own');
    expect(nftSaleOf(raw({ orderHash: `0x${'11'.repeat(32)}` }), 700).market).toBe('borrower');
  });
  it('can be started only when the protocol says nothing else stands in the way, and then states no price', () => {
    const idle = { started: false, startedAt: 0n, price: 3n, endPrice: 2n };
    const args = (ABI.find((e) => e.type === 'error' && e.name === 'NftSaleNotStarted') as { inputs: readonly unknown[] }).inputs.map(() => 9n);
    expect(nftSaleOf(raw({ ...idle, refusal: refusal('NftSaleNotStarted', args) }), 700)).toMatchObject({ phase: 'startable', price: null, endPrice: null });
    expect(nftSaleOf(raw({ ...idle, refusal: refusal('EnforcedPause') }), 700).phase).toBe('none');
    expect(nftSaleOf(raw({ refusal: refusal('EnforcedPause') }), 700).phase).toBe('stopped');
  });
  it('is only for an NFT behind an ERC-20 loan', () => {
    expect(maySellNft({ assetType: 0, collateralAssetType: 1 })).toBe(true);
    expect(maySellNft({ assetType: 0, collateralAssetType: 0 })).toBe(false);
    expect(maySellNft({ assetType: 1, collateralAssetType: 1 })).toBe(false);
  });
});

describe('the most a purchase states', () => {
  it('is the price now, or the lowest price with a little room once that is more', () => {
    expect(mostToPay(5_000n, 1_000n)).toBe(5_000n);
    expect(mostToPay(1_000n, 1_000n)).toBe(1_010n);
    expect(mostToPay(1n, 1n)).toBe(2n);
  });
  it('keeps the figure the reader saw while it covers the price and asks no more than a fresh one', () => {
    expect(keptMost(1_010n, 1_005n, 1_005n)).toBe(1_010n);
    expect(keptMost(1_010n, 1_011n, 1_011n)).toBe(1_022n);
    expect(keptMost(5_000n, 4_000n, 1_000n)).toBe(4_000n);
    expect(keptMost(null, 4_000n, 1_000n)).toBe(4_000n);
  });
  it('is exactly what the call and the receipt state', () => {
    expect(nftSaleCall(review(), DIAMOND)).toMatchObject({ address: DIAMOND, functionName: 'buyAtNftSale', args: [9n, 5_000n] });
    expect(nftSaleCall(review({ step: 'start' }), DIAMOND)).toMatchObject({ functionName: 'autoListAtFloorOnGrace', args: [9n] });
    const r = nftSaleReceipt(review(), null, copy);
    expect(r.rows[0]).toMatchObject({ value: { kind: 'amount', asset: PAY, amount: 5_000n }, binding: true, movesOut: true });
    // The collection's address stands in full.
    expect(r.rows.find((x) => x.label === 'nftSale.rowGet')).toMatchObject({ note: NFT, binding: true });
    expect(r.prompts).toBe(2);
  });
});

describe('what stops or restates a review', () => {
  it('stops a purchase the wallet can not pay, or that is not on now', () => {
    expect(nftSaleBlockers(review(), amount, copy)).toEqual([]);
    expect(nftSaleBlockers(review({ balance: 4_000n }), amount, copy)).toEqual(['lastSale.short{"amount":"1000"}']);
    expect(nftSaleBlockers(review({ sale: nftSaleOf(raw({ refusal: refusal('EnforcedPause') }), 700) }), amount, copy)).toHaveLength(1);
    expect(nftSaleBlockers(review({ step: 'start' }), amount, copy)).toEqual(['nftSale.startNotNow']);
  });
  it('asks nothing for a falling price, and asks again when the most rises', () => {
    expect(nftSaleChanged(review(), review({ most: 4_000n }), copy)).toBeNull();
    expect(nftSaleChanged(review(), review({ most: 5_001n }), copy)).toBe('nftSale.changedPrice');
    expect(nftSaleChanged(review(), review({ allowance: 1n }), copy)).toBe('reviewedStep.changedApproval');
    expect(nftSaleChanged(review(), review({ sale: nftSaleOf(raw({ startedAt: 650n }), 700) }), copy)).toBe('reviewedStep.changedState');
  });
});

describe('what happened, from the transaction itself', () => {
  const bought = (over: Record<string, unknown> = {}, address = DIAMOND) => {
    const ev = ABI.find((e) => e.type === 'event' && e.name === 'NftSaleBought') as AbiEvent;
    const known: Record<string, unknown> = { loanId: 9n, buyer: BUYER, payAsset: PAY, paid: 4_321n, collection: NFT, tokenId: 7n, quantity: 1n, ...over };
    const zero = (t: string) => (t === 'address' ? OTHER : t === 'bool' ? false : t === 'bytes32' ? NO_ORDER : 0n);
    return log('NftSaleBought', Object.fromEntries(ev.inputs.map((i) => [i.name!, known[i.name!] ?? zero(i.type)])), address);
  };
  const measure = (logs: Log[]) => measureNftSale(review(), logs, DIAMOND, BUYER, { amount, nft }, copy);
  it('states what was paid and received, for this loan, this buyer and this contract only', () => {
    expect(measure([bought()]).map((l) => l.label)).toEqual(['nftSale.legBought{"id":"9"}', 'lastSale.legPaid{"amount":"4321"}', 'lastSale.legReceived{"amount":"#7"}']);
    for (const other of [bought({ loanId: 8n }), bought({ buyer: OTHER }), bought({}, OTHER)]) expect(measure([other])[0]!.status).toBe('unknown');
  });
});
