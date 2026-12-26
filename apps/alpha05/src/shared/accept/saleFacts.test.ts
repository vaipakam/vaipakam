import { describe, expect, it } from 'vitest';
import { encodeEventTopics, type Abi, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import type { PublicClient } from 'viem';
import { readSaleFacts, saleCompleted, saleFactsKey, saleInterestToDue, saleTopUp, type SaleFacts } from './saleFacts';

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
  collateralAsset: '0x00000000000000000000000000000000000000b2',
  collateralAmount: 5n,
  treasuryFeeBps: 200n,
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
  const client = (deadlines: readonly [bigint, bigint, bigint, bigint], worthDue: bigint, worthGrace: bigint) =>
    ({
      readContract: async ({ address, functionName }: { address: string; functionName: string }) => {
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
              treasuryFeeBpsAtInit: 200,
              liquidationLtvBpsAtInit: 8000,
            };
          case 'positionWorth':
            return {
              status: 0,
              collateralAsset: '0x00000000000000000000000000000000000000b2',
              collateralAmount: 5n,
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
            return [false, 0n, 0n, 0n, 0n];
          case 'getInterestLedger':
            return [3n, 0n, 0, []];
          case 'getLoanDeadlines':
            return deadlines;
          case 'getEffectiveGraceSeconds':
            return 50n;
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
  it('reads the grace period for the loan\'s own term, not the grace end less the due date (#3525)', async () => {
    // The clock's grace end sits 100 s after the due date, as after an
    // outage move; the loan's grace period is still the configured 50 s.
    const f = await readSaleFacts(client([90n, 5n, 100n, 200n], 100n, 200n), LIVE, 9n);
    expect(f.graceSeconds).toBe(50n);
    expect(asked.some((a) => a.functionName === 'getEffectiveGraceSeconds')).toBe(true);
  });
  it('refuses when the position read could not read the loan clock (Codex #4440 r7)', async () => {
    await expect(readSaleFacts(client([90n, 5n, 100n, 200n], 0n, 0n), LIVE, 9n)).rejects.toThrow('loan clock');
    await expect(readSaleFacts(client([0n, 0n, 0n, 0n], 0n, 0n), LIVE, 9n)).rejects.toThrow('loan clock');
  });
});
