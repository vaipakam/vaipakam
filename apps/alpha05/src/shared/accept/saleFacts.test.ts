import { describe, expect, it } from 'vitest';
import { encodeEventTopics, type Abi, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import type { PublicClient } from 'viem';
import { signedBasketLegs } from './basketTake';
import { readSaleFacts, saleCollateral, saleCollateralAssets, saleCompleted, saleFactsKey, saleInterestToDue, saleTopUp, signedSaleCollateral, type SaleFacts } from './saleFacts';

type Hex = `0x${string}`;
const DIAMOND: Hex = '0x00000000000000000000000000000000000000e5';
const BUYER: Hex = '0x00000000000000000000000000000000000000c3';
const SELLER: Hex = '0x00000000000000000000000000000000000000d4';

const facts: SaleFacts = {
  loanId: 9n,
  lenderTokenId: 41n,
  active: true,
  borrower: '0x00000000000000000000000000000000000000f6',
  borrowerHolder: '0x00000000000000000000000000000000000000f6',
  principal: 1000n,
  loanRateBps: 800n,
  durationDays: 90n,
  collateral: { kind: 'single', asset: '0x00000000000000000000000000000000000000b2', amount: 5n },
  treasuryFeeBps: 200n,
  mostTreasuryFeeBps: 200n,
  liquidationLtvBps: 8000n,
  owedNow: 1010n,
  risk: null,
  dueAt: 100,
  graceEnd: 200,
  pastDue: false,
  sellerClaimsAhead: 0n,
  graceSeconds: 7n * 86_400n,
  pauseCredit: 0n,
  sellerEarnedNow: 3n,
  sellerPaidAtSale: 0n,
  heldNow: 0n,
  advance: null,
  bounds: { minSellerNet: 990n, maxHeld: 0n, expiry: 1_000 },
};

describe('saleTopUp', () => {
  it('is none when the listing rate is not above the loan rate', () => {
    expect(saleTopUp(facts, 800n, 10)).toEqual({ kind: 'none' });
    expect(saleTopUp(facts, 700n, 10)).toEqual({ kind: 'none' });
  });
  it('is bounded by the principal less the seller floor while the floor holds', () => {
    expect(saleTopUp(facts, 900n, 10)).toEqual({ kind: 'atMost', amount: 10n });
    expect(saleTopUp({ ...facts, bounds: { ...facts.bounds!, minSellerNet: 1200n } }, 900n, 10)).toEqual({ kind: 'atMost', amount: 0n });
  });
  it('states no bound past the listing expiry or with none recorded', () => {
    expect(saleTopUp(facts, 900n, 1_001)).toEqual({ kind: 'unbounded' });
    expect(saleTopUp({ ...facts, bounds: null }, 900n, 10)).toEqual({ kind: 'unbounded' });
  });
});

describe('saleFactsKey', () => {
  it('moves with what the review states, not with risk or what is owed', () => {
    expect(saleFactsKey(facts)).toBe(saleFactsKey({ ...facts, owedNow: 1011n, risk: { ltvBps: 1n, healthFactor: 1n }, sellerEarnedNow: 4n }));
    expect(saleFactsKey(facts)).not.toBe(saleFactsKey({ ...facts, durationDays: 91n }));
    expect(saleFactsKey(facts)).not.toBe(saleFactsKey({ ...facts, heldNow: 1n }));
    expect(saleFactsKey(facts)).not.toBe(saleFactsKey({ ...facts, sellerPaidAtSale: 1n }));
    expect(saleFactsKey(facts)).not.toBe(saleFactsKey({ ...facts, advance: { owed: 1n } }));
    expect(saleFactsKey(facts)).not.toBe(saleFactsKey({ ...facts, borrowerHolder: '0x00000000000000000000000000000000000000f7' }));
    expect(saleFactsKey(facts)).not.toBe(saleFactsKey(null));
  });
});

describe('saleCompleted', () => {
  const log = (loanId: bigint, newLender: Hex): Log => {
    const item = (DIAMOND_ABI_VIEM as readonly { type: string; name?: string }[]).find((x) => x.type === 'event' && x.name === 'LoanSaleCompleted')!;
    const topics = (encodeEventTopics as (p: unknown) => Hex[])({ abi: [item] as unknown as Abi, eventName: 'LoanSaleCompleted', args: { loanId, originalLender: SELLER, newLender } });
    return { address: DIAMOND, topics, data: '0x' } as unknown as Log;
  };
  it('reads the completion of this loan to this buyer only', () => {
    expect(saleCompleted([log(9n, BUYER)], DIAMOND, 9n, BUYER)).toBe(true);
    expect(saleCompleted([log(8n, BUYER)], DIAMOND, 9n, BUYER)).toBe(false);
    expect(saleCompleted([log(9n, SELLER)], DIAMOND, 9n, BUYER)).toBe(false);
    expect(saleCompleted([{ ...log(9n, BUYER), address: BUYER } as Log], DIAMOND, 9n, BUYER)).toBe(false);
  });
});

describe('saleInterestToDue', () => {
  it('accrues the loan rate on the principal from now to the due date, and nothing past it', () => {
    const f = { principal: 365n * 10_000n * 86_400n, loanRateBps: 1n, dueAt: 1_000 };
    // 0.01% a year on that principal earns 1 a second, so 100 seconds earn 100.
    expect(saleInterestToDue(f, 900)).toBe(100n);
    expect(saleInterestToDue(f, 1_000)).toBe(0n);
    expect(saleInterestToDue(f, 2_000)).toBe(0n);
  });
});

describe('readSaleFacts', () => {
  const HOLDER: Hex = '0x00000000000000000000000000000000000000f7';
  // A recorded chain, so the owner read can find its PositionNFT (#3205).
  const record = Object.values(DEPLOYMENTS as Record<string, { diamond: Hex; positionNFT: Hex }>)[0]!;
  const LIVE = record.diamond;
  const asked: { address: string; functionName: string }[] = [];
  let ledger: readonly unknown[] = [30n, 1000n, 0n, [], 10n, 8n];
  const client = (deadlines: readonly [bigint, bigint, bigint, bigint], worthDue: bigint, worthGrace: bigint) =>
    ({
      readContract: async ({ address, functionName, args }: { address: string; functionName: string; args?: readonly unknown[] }) => {
        asked.push({ address, functionName });
        switch (functionName) {
          case 'getLoanDetails':
            return {
              status: 0,
              borrower: '0x00000000000000000000000000000000000000f6',
              principal: 1000n,
              interestRateBps: 800n,
              durationDays: 90n,
              collateralAmount: 5n,
              lenderTokenId: 41n,
              borrowerTokenId: 42n,
              graceSchedule: 3,
              liquidationLtvBpsAtInit: 8000,
            };
          case 'positionWorth':
            return {
              status: 0,
              collateralAsset: '0x00000000000000000000000000000000000000b2',
              collateralAmount: 5n,
              collateralKind: 0,
              collateralLegs: [],
              owedNow: 1010n,
              owedKnown: true,
              ltvBps: 1n,
              healthFactor: 1n,
              riskKnown: true,
              dueAt: worthDue,
              graceEnd: worthGrace,
              pastDue: false,
              sellerClaimsAhead: 0n,
              advanceOpen: false,
              advanceOwed: 0n,
            };
          case 'getSaleListingBounds':
            return [false, 0n, 0n, 0n, 9n];
          case 'getInterestLedger':
            return ledger;
          case 'getLoanDeadlines':
            return deadlines;
          case 'getGraceSchedule':
            expect(args).toEqual([3]);
            return [{ maxDurationDays: 30n, graceSeconds: 10n }, { maxDurationDays: 0n, graceSeconds: 50n }];
          case 'saleFees':
            return [{ interestShareBps: 300 }, { interestShareBps: 200 }, 250n];
          case 'holderOf':
            return HOLDER;
          case 'isPositionRetired':
            return false;
          default:
            throw new Error(functionName);
        }
      },
    }) as unknown as PublicClient;
  it('reads the borrower position holder and the dates from the loan clock', async () => {
    asked.length = 0;
    const f = await readSaleFacts(client([90n, 5n, 100n, 200n], 100n, 200n), LIVE, 9n);
    expect(f.borrowerHolder).toBe(HOLDER);
    // The owner is asked of the PositionNFT, never the Diamond (#4440 CI).
    expect(asked.find((a) => a.functionName === 'holderOf')?.address.toLowerCase()).toBe(record.positionNFT.toLowerCase());
    expect(f.dueAt).toBe(100);
    expect(f.graceEnd).toBe(200);
    expect(f.pauseCredit).toBe(5n);
  });
  it('reads the grace period of the loan\'s own schedule and term, not the grace end less the due date (#3525)', async () => {
    // The clock's grace end sits 100 s after the due date, as after an
    // outage move; the loan's grace period is still the 50 s its own schedule gives.
    const f = await readSaleFacts(client([90n, 5n, 100n, 200n], 100n, 200n), LIVE, 9n);
    expect(f.graceSeconds).toBe(50n);
  });
  it('states the share a sale leaves on the loan, and the most it can be after an announced rise', async () => {
    const f = await readSaleFacts(client([90n, 5n, 100n, 200n], 100n, 200n), LIVE, 9n);
    expect([f.treasuryFeeBps, f.mostTreasuryFeeBps]).toEqual([200n, 250n]);
    expect(saleFactsKey({ ...facts, mostTreasuryFeeBps: 250n })).not.toBe(saleFactsKey(facts));
  });
  it('states apart what the seller is paid at the sale, what stays their claim and what moves to the buyer', async () => {
    const at = () => readSaleFacts(client([90n, 5n, 100n, 200n], 100n, 200n), LIVE, 9n);
    expect(await at()).toMatchObject({ sellerEarnedNow: 20n, sellerPaidAtSale: 8n, heldNow: 1n });
    // Parts that exceed what they are part of are no answer.
    ledger = [30n, 1000n, 0n, [], 31n, 8n];
    await expect(at()).rejects.toThrow('interest');
    ledger = [30n, 1000n, 0n, [], 10n, 10n];
    await expect(at()).rejects.toThrow('interest');
    ledger = [30n, 1000n, 0n, [], 10n, 8n];
  });
  it('refuses when the position read could not read the loan clock (Codex #4440 r7)', async () => {
    await expect(readSaleFacts(client([90n, 5n, 100n, 200n], 0n, 0n), LIVE, 9n)).rejects.toThrow('loan clock');
    await expect(readSaleFacts(client([0n, 0n, 0n, 0n], 0n, 0n), LIVE, 9n)).rejects.toThrow('loan clock');
  });
});

describe('the collateral of a loan for sale (#4537)', () => {
  const A: Hex = '0x00000000000000000000000000000000000000a1';
  const C: Hex = '0x00000000000000000000000000000000000000a2';
  const ZERO: Hex = '0x0000000000000000000000000000000000000000';
  const leg = (asset: Hex, amount: bigint, value: bigint, valueKnown = true) => ({ asset, amount, value, valueKnown, tier: 3 });
  const rec = (asset: Hex, amount: bigint, openingCapBps: number) => ({ asset, amount, openingCapBps });
  const basket = saleCollateral({ collateralKind: 1, collateralAsset: ZERO, collateralLegs: [leg(A, 5n, 7n), leg(C, 6n, 0n, false)] }, 0n, [rec(A, 5n, 7000), rec(C, 6n, 5000)]);

  it('states each asset of a basket, an unread value as unread and never as zero', () => {
    expect(basket).toEqual({ kind: 'basket', legs: [{ asset: A, amount: 5n, value: 7n, openingCapBps: 7000 }, { asset: C, amount: 6n, value: null, openingCapBps: 5000 }] });
    expect(saleCollateralAssets(basket)).toEqual([A, C]);
  });
  it('states one asset as one asset', () => {
    expect(saleCollateral({ collateralKind: 0, collateralAsset: A, collateralLegs: [] }, 5n)).toEqual({ kind: 'single', asset: A, amount: 5n });
  });
  it('refuses a kind it does not know and a basket with no asset stated', () => {
    expect(() => saleCollateral({ collateralKind: 2, collateralAsset: A, collateralLegs: [] }, 5n)).toThrow('collateral could not be read');
    expect(() => saleCollateral({ collateralKind: 1, collateralAsset: ZERO, collateralLegs: [] }, 0n)).toThrow('collateral could not be read');
  });
  it('refuses a basket its two reads disagree on, or whose opening limit is not recorded', () => {
    const worth = { collateralKind: 1, collateralAsset: ZERO, collateralLegs: [leg(A, 5n, 7n), leg(C, 6n, 7n)] };
    for (const recorded of [[], [rec(A, 5n, 7000)], [rec(C, 6n, 5000), rec(A, 5n, 7000)], [rec(A, 4n, 7000), rec(C, 6n, 5000)], [rec(A, 5n, 7000), rec(C, 6n, 0)]])
      expect(() => saleCollateral(worth, 0n, recorded)).toThrow('collateral could not be read');
  });
  it('signs each asset of a basket with its amount and its own opening limit, never “any”', () => {
    expect(signedSaleCollateral(facts)).toBe(5n);
    expect(signedBasketLegs(facts.collateral)).toBeNull();
    expect(signedSaleCollateral({ collateral: basket })).toBe(0n);
    expect(signedBasketLegs(basket)).toEqual([
      { asset: A, amount: 5n, capBps: 7000, minLineBps: 0 },
      { asset: C, amount: 6n, capBps: 5000, minLineBps: 0 },
    ]);
    if (basket.kind !== 'basket') throw new Error('a basket');
    expect(() => signedBasketLegs({ kind: 'basket', legs: [{ ...basket.legs[0]!, openingCapBps: 0 }] })).toThrow('opening limit');
  });
  it('is part of what the review states, by asset and amount and not by value', () => {
    const held = { ...facts, collateral: basket };
    expect(saleFactsKey(held)).not.toBe(saleFactsKey(facts));
    if (basket.kind !== 'basket') throw new Error('a basket');
    const [first, second] = [basket.legs[0]!, basket.legs[1]!];
    expect(saleFactsKey(held)).toBe(saleFactsKey({ ...facts, collateral: { kind: 'basket', legs: [{ ...first, value: 8n }, second] } }));
    expect(saleFactsKey(held)).not.toBe(saleFactsKey({ ...facts, collateral: { kind: 'basket', legs: [{ ...first, amount: 4n }, second] } }));
    expect(saleFactsKey(held)).not.toBe(saleFactsKey({ ...facts, collateral: { kind: 'basket', legs: [{ ...first, openingCapBps: 6000 }, second] } }));
  });
});
