import { describe, expect, it } from 'vitest';
import { BaseError, ContractFunctionRevertedError, encodeAbiParameters, encodeErrorResult, encodeEventTopics, type Abi, type Log, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import {
  LAST_SALE,
  earliestStart,
  lastSaleBlockers,
  lastSaleCall,
  lastSaleChanged,
  lastSaleOf,
  measurePurchase,
  measureStart,
  purchaseFromLogs,
  readLastSale,
  readPriceWait,
  startPrice,
  statedRefusal,
  type LastSale,
  type LastSaleReview,
} from './lastSale';
import { figure, lastSaleReceipt } from './lastSaleReceipt';

type Hex = `0x${string}`;
const ZERO = '0x0000000000000000000000000000000000000000' as Hex;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const BUYER = '0x00000000000000000000000000000000000000aa' as Hex;
const COLL = '0x00000000000000000000000000000000000000c0' as Hex;
const COLL2 = '0x00000000000000000000000000000000000000c2' as Hex;
const LEND = '0x00000000000000000000000000000000000000e0' as Hex;
const SRC = '0x00000000000000000000000000000000000000f0' as Hex;
const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;
const amount = figure(null, (k, v) => `${k}${JSON.stringify(v)}`);
const ABI = DIAMOND_ABI_VIEM as unknown as Abi;

const raw = (over: Record<string, unknown> = {}) =>
  ({
    phase: 3, silentAsset: COLL, source: SRC, recordedAt: 100n, confirmedAt: 500n, countedFor: 400n, waitFor: 300, startedAt: 600n, saleFor: 900, halvings: 2, endsAt: 1_500n,
    lotAssets: [COLL], lots: [50n], payAsset: LEND, owed: 10n, slowFrom: 20n, priceNow: 77n, refusal: '0x', ...over,
  }) as Parameters<typeof lastSaleOf>[0];
const sale = (over: Partial<LastSale> = {}): LastSale => ({ ...lastSaleOf(raw(), 700), ...over });
const review = (over: Partial<LastSaleReview> = {}): LastSaleReview => ({
  identity: '1:0xaa', subject: '7:buy', loanId: 7n, step: 'buy', sale: sale(), most: 77n, balance: 100n, allowance: 0n, approvalSteps: 1, senderBar: null, dryRun: null, readAt: 1, ...over,
});
const refusal = (code: string) => ({ code, reason: `why ${code}`, reopensAt: null, remedy: null }) as never;
const reverted = (errorName: string, args: readonly unknown[] = []) => {
  const data = encodeErrorResult({ abi: ABI, errorName, args } as never);
  return new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi: ABI, data, functionName: 'startLastSale' }) });
};
/** A client that answers each function with a value or throws its error. */
const client = (answers: Record<string, unknown>) =>
  ({
    getBlockNumber: async () => 9n,
    getBlock: async () => ({ timestamp: 700n }),
    readContract: async ({ functionName }: { functionName: string }) => {
      const a = answers[functionName];
      if (a instanceof Error) throw a;
      if (a === undefined) throw new Error(`unexpected ${functionName}`);
      return a;
    },
  }) as unknown as PublicClient;

function log(eventName: string, args: Record<string, unknown>, address: Hex = DIAMOND): Log {
  const event = LAST_SALE.find((e) => e.type === 'event' && e.name === eventName) as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
  const plain = event.inputs.filter((i) => !i.indexed);
  return { address, topics: encodeEventTopics({ abi: LAST_SALE, eventName, args } as never), data: encodeAbiParameters(plain, plain.map((i) => args[i.name])) } as unknown as Log;
}
const boughtLog = (loanId: bigint, buyer: Hex, address: Hex = DIAMOND) =>
  log('LastSaleBought', { loanId, buyer, payAsset: LEND, paid: 70n, lenderPaid: 9n, treasuryPaid: 1n, borrowerHeld: 60n, lotAssets: [COLL, COLL2], lots: [50n, 5n], received: [50n, 5n] }, address);

describe('where the loan stands', () => {
  it('reads each phase in the protocol’s own order, and keeps the price for a running sale', () => {
    expect([0, 1, 2, 3, 4].map((phase) => lastSaleOf(raw({ phase }), 700).phase)).toEqual(['none', 'waiting', 'open', 'onSale', 'inKind']);
    expect(lastSaleOf(raw(), 700).priceNow).toBe(77n);
    expect(lastSaleOf(raw({ phase: 4 }), 700).priceNow).toBeNull();
  });
  it('treats an unknown phase or a lot it cannot pair as unread', () => {
    expect(() => lastSaleOf(raw({ phase: 5 }), 700)).toThrow();
    expect(() => lastSaleOf(raw({ lots: [] }), 700)).toThrow();
  });
  it('tells a source that ended from an asset with no vouched price', () => {
    expect(lastSaleOf(raw(), 700).recordOf).toBe('source');
    expect(lastSaleOf(raw({ source: ZERO }), 700).recordOf).toBe('asset');
  });
  it('reads as none where the contracts have no last sale, and throws any other refusal', async () => {
    expect(await readLastSale(client({ lastSale: reverted('FunctionDoesNotExist') }), DIAMOND, 7n)).toBeNull();
    await expect(readLastSale(client({ lastSale: reverted('EnforcedPause') }), DIAMOND, 7n)).rejects.toThrow();
    await expect(readLastSale(client({ lastSale: new Error('timeout') }), DIAMOND, 7n)).rejects.toThrow('timeout');
    expect((await readLastSale(client({ lastSale: raw() }), DIAMOND, 7n))?.chainNow).toBe(700);
  });
  it('gives the later of the wait and the grace as the earliest start', () => {
    const w = { confirmedAt: null, countedFor: 100, waitFor: 300, chainNow: 700 };
    expect(earliestStart(w, 750n)).toBe(900);
    expect(earliestStart(w, 1_000n)).toBe(1_000);
    expect(earliestStart({ ...w, confirmedAt: 650 }, 750n)).toBe(750);
    expect(earliestStart({ ...w, confirmedAt: 650 }, 600n)).toBeNull();
    expect(earliestStart(w, null)).toBeNull();
  });
  it('states a refusal the dates do not already say', () => {
    expect(statedRefusal(sale({ refusal: refusal('LastResortNotOpen') }))).toBeNull();
    expect(statedRefusal(sale({ refusal: refusal('EnforcedPause') }))?.code).toBe('EnforcedPause');
  });
  it('opens at four times the slow base for each halving, never below what is owed', () => {
    expect(startPrice({ slowFrom: 20n, halvings: 2, owed: 10n })).toBe(320n);
    expect(startPrice({ slowFrom: 1n, halvings: 0, owed: 10n })).toBe(10n);
  });
});

describe('whether a price stops the default', () => {
  const single = (previewForcedSale: unknown) => readPriceWait(client({ previewForcedSale }), DIAMOND, 7n, false, 9n);
  it('asks the default’s own plan', async () => {
    expect(await single({})).toBeNull();
    expect(await single(reverted('CloseOutPriceMissing', [COLL]))).toBe('price');
    expect(await single(reverted('LastSaleRunning', [7n, 99n]))).toBe('lastSale');
    expect(await single(reverted('EnforcedPause'))).toBe('unread');
    await expect(single(new Error('timeout'))).rejects.toThrow('timeout');
  });
  it('asks a basket for its last sale first, then for its plan', async () => {
    const basket = (a: Record<string, unknown>) => readPriceWait(client(a), DIAMOND, 7n, true, 9n);
    expect(await basket({ lastResortInKind: reverted('LastSaleNotStarted', [7n]) })).toBe('price');
    expect(await basket({ lastResortInKind: true })).toBeNull();
    expect(await basket({ lastResortInKind: false, previewBasketSale: reverted('CloseOutPriceMissing', [COLL]) })).toBe('price');
    expect(await basket({ lastResortInKind: false, previewBasketSale: {} })).toBeNull();
  });
});

describe('the review', () => {
  it('sends the most the review stated and asks for the whole lot', () => {
    const r = review({ sale: sale({ lot: [{ asset: COLL, amount: 50n }, { asset: COLL2, amount: 5n }] }) });
    expect(lastSaleCall(r)).toMatchObject({ functionName: 'buyAtLastSale', args: [7n, 77n, [50n, 5n]] });
    expect(lastSaleCall(review({ step: 'start' }))).toMatchObject({ functionName: 'startLastSale', args: [7n] });
  });
  it('asks nothing for a lower price, and says a higher one, another lot or another sale', () => {
    expect(lastSaleChanged(review(), review({ most: 70n }), copy)).toBeNull();
    expect(lastSaleChanged(review(), review({ most: 78n }), copy)).toBe('lastSale.changedPrice');
    expect(lastSaleChanged(review(), review({ sale: sale({ lot: [{ asset: COLL, amount: 49n }] }) }), copy)).toBe('lastSale.changedLot');
    expect(lastSaleChanged(review(), review({ sale: sale({ startedAt: 650 }) }), copy)).toBe('lastSale.changedState');
    expect(lastSaleChanged(review(), review({ allowance: 5n }), copy)).toBe('lastSale.changedApproval');
  });
  it('stops on the protocol’s refusal, the wrong phase, a barred wallet and a short balance', () => {
    expect(lastSaleBlockers(review(), amount, copy)).toEqual([]);
    expect(lastSaleBlockers(review({ sale: sale({ refusal: refusal('EnforcedPause') }) }), amount, copy)).toEqual(['why EnforcedPause']);
    expect(lastSaleBlockers(review({ sale: sale({ phase: 'inKind' }) }), amount, copy)).toEqual(['lastSale.buyNotNow']);
    expect(lastSaleBlockers(review({ senderBar: 'flagged' }), amount, copy)).toEqual(['runYourself.senderFlagged']);
    expect(lastSaleBlockers(review({ balance: 76n }), amount, copy)[0]).toContain('lastSale.short');
    expect(lastSaleBlockers(review({ step: 'start', sale: sale({ phase: 'open' }), dryRun: 'unread' }), amount, copy)).toEqual(['reviewedStep.dryRunUnread']);
  });
  it('states the most paid, the least received, and that nothing vouches for its worth', () => {
    const r = lastSaleReceipt(review(), null, 'ABC', copy);
    expect(r.rows[0]).toMatchObject({ value: { kind: 'amount', asset: LEND, amount: 77n }, binding: true, movesOut: true });
    expect(r.rows[1]).toMatchObject({ value: { kind: 'amount', asset: COLL, amount: 50n }, binding: true });
    expect(r.consequences[0]).toContain('lastSale.loseNoPrice');
    expect(r.prompts).toBe(2);
    expect(lastSaleReceipt(review({ step: 'start', sale: sale({ phase: 'open' }) }), null, 'ABC', copy).rows.some((x) => x.movesOut)).toBe(false);
  });
});

describe('the outcome', () => {
  it('reads this wallet’s purchase of this loan from the protocol’s own record only', () => {
    const bought = purchaseFromLogs([boughtLog(7n, BUYER)], DIAMOND, 7n, BUYER)!;
    expect([bought.payAsset.toLowerCase(), bought.paid]).toEqual([LEND, 70n]);
    expect(bought.received.map((r) => [r.asset.toLowerCase(), r.amount])).toEqual([[COLL, 50n], [COLL2, 5n]]);
    expect(purchaseFromLogs([boughtLog(8n, BUYER)], DIAMOND, 7n, BUYER)).toBeNull();
    expect(purchaseFromLogs([boughtLog(7n, SRC)], DIAMOND, 7n, BUYER)).toBeNull();
    expect(purchaseFromLogs([boughtLog(7n, BUYER, SRC)], DIAMOND, 7n, BUYER)).toBeNull();
  });
  it('states what was paid and each asset received, or that nothing was bought', () => {
    const bought = purchaseFromLogs([boughtLog(7n, BUYER)], DIAMOND, 7n, BUYER);
    expect(measurePurchase(review(), bought, amount, copy).map((l) => l.status)).toEqual(['done', 'done', 'done', 'done']);
    expect(measurePurchase(review(), null, amount, copy)).toMatchObject([{ status: 'unknown' }]);
  });
  it('confirms a start only by its own record', () => {
    const started = log('LastSaleStarted', { loanId: 7n, silentAsset: COLL, source: SRC, recordedAt: 1n, saleFor: 9, startPrice: 3n, slowFrom: 1n, halvings: 1, lotAssets: [COLL], lots: [1n], payAsset: LEND, owed: 1n });
    expect(measureStart(review({ step: 'start' }), [started], DIAMOND, copy)[0]?.status).toBe('done');
    expect(measureStart(review({ step: 'start' }), [], DIAMOND, copy)[0]?.status).toBe('unknown');
  });
});
