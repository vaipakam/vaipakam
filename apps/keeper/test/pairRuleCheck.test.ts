/**
 * pairRuleCheck.ts: the pair rule is put to the chain, and switched off where
 * the chain contradicts it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfferLite } from '../src/matcher';
import { CHECK_EVERY_MS, CHECK_PAIRS, checkPairRule, drawnPairs, pairRuleTrusted, refusedSample, resetPairRuleChecks } from '../src/pairRuleCheck';

const sendOpsAlert = vi.hoisted(() => vi.fn(async () => 'sent'));
const clearOpsAlert = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../src/opsAlert', () => ({ sendOpsAlert }));
vi.mock('../src/db', () => ({ clearOpsAlert }));

const T = 1_800_000_000;
const offer = (o: Partial<OfferLite>) =>
  ({
    id: 1n, creator: '0x01', offerType: 0, accepted: false, assetType: 0, collateralAssetType: 0, lendingAsset: '0xa', collateralAsset: '0xb',
    durationDays: 30n, amount: 1n, amountMax: 10n, amountFilled: 0n, interestRateBps: 1n, interestRateBpsMax: 9n, fillMode: 0,
    useFullTermInterest: false, allowsPartialRepay: false, lifecycleFlex: 0, ...o,
  }) as OfferLite;
const dear = offer({ interestRateBps: 10n, interestRateBpsMax: 12n });
const B = offer({ id: 2n, creator: '0x02', offerType: 1 });
const chain = { client: {} as never, diamond: '0xdd' as `0x${string}`, chainId: 1 };

type Answer = { offers?: Record<string, OfferLite>; code?: number; time?: number | null; silent?: boolean };
const book = { lenders: new Map([['k', [dear]]]), borrowers: new Map([['k', [B]]]) };
function run(answer: Answer) {
  const asked: number[] = [];
  const client = {
    multicall: async ({ contracts }: { contracts: { functionName: string; args?: bigint[] }[] }) => {
      asked.push(contracts.length);
      return contracts.map((c) => {
        if (c.functionName === 'getCurrentBlockTimestamp') {
          return answer.time === null ? { status: 'failure', error: new Error('x') } : { status: 'success', result: BigInt(answer.time ?? T) };
        }
        if (answer.silent) return { status: 'failure', error: new Error('y') };
        if (c.functionName === 'previewMatch') return { status: 'success', result: { errorCode: answer.code ?? 5 } };
        const id = String(c.args![0]);
        return { status: 'success', result: answer.offers?.[id] ?? (id === '1' ? dear : B) };
      });
    },
  };
  return checkPairRule(
    { KEEPER_DB: {} } as never,
    { ...chain, client: client as never },
    book,
    { offer: (id) => ({ functionName: 'getOffer', args: [id] }), preview: (l, b) => ({ functionName: 'previewMatch', args: [l, b] }) },
    Date.now() + 10_000,
  ).then(() => asked);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T * 1000);
  resetPairRuleChecks();
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('refusedSample', () => {
  it('takes the reasons in turn, and only refused pairs', () => {
    const late = offer({ id: 3n, durationDays: 5n });
    const many = Array.from({ length: 60 }, (_, i) => [{ ...dear, id: BigInt(100 + i) }, B] as const);
    const s = refusedSample([[offer({}), B], ...many, many[0], [late, B]], T);
    expect(s).toHaveLength(CHECK_PAIRS);
    expect(s[1][0]).toBe(late);
    expect(new Set(s.map(([l]) => l.id)).size, 'each pair once').toBe(CHECK_PAIRS);
  });
});

describe('drawnPairs', () => {
  const many = (n: number, o: Partial<OfferLite>) => Array.from({ length: n }, (_, i) => offer({ ...o, id: BigInt(i + 1) }));
  it('reaches the last offers of two wallets with a book too large to look through', () => {
    // 1,000,000 pairs of one lender wallet and one borrower wallet.
    const big = {
      lenders: new Map([['k', many(1000, { interestRateBps: 10n })]]),
      borrowers: new Map([['k', many(1000, { creator: '0x02', offerType: 1 })]]),
    };
    let x = 1;
    const random = () => (x = (x * 48271) % 2147483647) / 2147483647;
    const lendersSeen = new Set<bigint>();
    const borrowersSeen = new Set<bigint>();
    for (let check = 0; check < 200; check += 1) {
      for (const [l, b] of refusedSample(drawnPairs(big, random), T)) {
        lendersSeen.add(l.id);
        borrowersSeen.add(b.id);
      }
    }
    expect(lendersSeen.size).toBeGreaterThan(950);
    expect(borrowersSeen.size).toBeGreaterThan(950);
  });
  it('never pairs a wallet with itself or across buckets, and ends on any book', () => {
    const own = offer({ id: 9n, creator: '0x0A', offerType: 1 });
    const l = offer({ creator: '0x0a' });
    expect([...drawnPairs({ lenders: new Map([['k', [l]]]), borrowers: new Map([['k', [own]]]) })]).toEqual([]);
    expect([...drawnPairs({ lenders: new Map([['k', [l]]]), borrowers: new Map([['j', [B]]]) })]).toEqual([]);
  });
});

describe('checkPairRule', () => {
  it('asks once in a while and keeps the rule while the chain agrees', async () => {
    expect(await run({})).toEqual([4]);
    expect(await run({})).toEqual([]);
    vi.setSystemTime(Date.now() + CHECK_EVERY_MS);
    expect(await run({})).toEqual([4]);
    expect(pairRuleTrusted(1, '0xDD')).toBe(true);
    expect(sendOpsAlert).not.toHaveBeenCalled();
    expect(clearOpsAlert).toHaveBeenCalledTimes(1);
  });
  it('switches the rule off and tells the operator when the chain would match', async () => {
    await run({ code: 0 });
    expect(pairRuleTrusted(1, '0xdd')).toBe(false);
    expect(pairRuleTrusted(2, '0xdd')).toBe(true);
    expect(sendOpsAlert).toHaveBeenCalledTimes(1);
    expect(sendOpsAlert.mock.calls[0][1 as never]).toBe('matcher-pair-rule:1');
    vi.setSystemTime(Date.now() + CHECK_EVERY_MS);
    expect(await run({}), 'no further check').toEqual([]);
    expect(pairRuleTrusted(1, '0xee'), 'a new Diamond').toBe(true);
  });
  it('does not mind an offer that changed since the book was read', async () => {
    await run({ code: 0, offers: { '1': offer({}) } });
    expect(pairRuleTrusted(1, '0xdd')).toBe(true);
  });
  it('asks again next run when nothing was answered', async () => {
    await run({ silent: true });
    expect(await run({ time: null })).toEqual([4]);
    expect(await run({})).toEqual([4]);
  });
});
