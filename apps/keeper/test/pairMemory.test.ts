/**
 * pairMemory.ts: which refusals are kept, for how long, and what ends them.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseError, ContractFunctionExecutionError, ContractFunctionRevertedError, encodeErrorResult, parseAbi, type Address } from 'viem';
import { SendBudget } from '../src/sendBudget';
import { multicallFromReads } from './helpers/multicallFromReads';
import { pairJudge, partitionByBucket, runIntentFillPass, runMatchWalks, submitMatch, type MatchSendOutcome, type OfferLite } from '../src/matcher';
import {
  FROM_ELSEWHERE,
  FROM_THE_OFFERS,
  INTENT_REFUSES_REQUEST,
  KEEP_OFFERS_MS,
  KEEP_OTHER_MS,
  RefusalMemory,
  intentRefusalKeepMs,
  matchRefusalKeepMs,
  refusalsOf,
  refusedSend,
  RefusedWallets,
  resetRefusals,
} from '../src/pairMemory';

const fresh = () => ({ pairs: new RefusalMemory(), wallets: new RefusedWallets() });

const SOURCE = readFileSync(new URL('../../../contracts/src/libraries/LibOfferMatch.sol', import.meta.url), 'utf8');
function members(name: string): string[] {
  const body = new RegExp(`enum ${name} \\{([\\s\\S]*?)\\n    \\}`).exec(SOURCE)![1];
  return body.replace(/\/\/.*$/gm, '').split(',').map((s) => s.trim()).filter((s) => s !== '');
}

describe('the refusals by name', () => {
  const m = members('MatchError');
  it('sorts every refusal of the contract, by name', () => {
    expect([...FROM_THE_OFFERS].map((i) => m[i])).toEqual([
      'AssetMismatch', 'AssetTypeMismatch', 'DurationMismatch', 'OfferAccepted', 'WrongOfferType', 'SelfTrade',
      'OfferExpired', 'RefinanceTagged', 'SaleVehicleTagged', 'OffsetVehicleTagged', 'LifecycleTermsMismatch',
      'CollectionParent', 'TakeoverOffer', 'RentalNotMatchable',
    ]);
    expect([...FROM_ELSEWHERE].map((i) => m[i])).toEqual([
      'AmountNoOverlap', 'RateNoOverlap', 'CollateralBelowRequired', 'HFTooLow', 'LtvAboveTier', 'AonRequiresFullFill',
      'RefinanceCarryOverCollateralShortfall', 'CadenceNotAdmitted', 'PriceGuardRefused', 'ReferenceUnavailable',
      'ReferenceUnusual', 'OfferHolderFlagged', 'ExposureLimitReached', 'PledgeRecordShort', 'OpeningStampOutsideBound',
      'LendingLimitReached', 'LoanAssetPaused', 'AssetsNotAsAgreed', 'PayeeHasNoVault',
    ]);
    // A member added to the contract lands here: decide which kind it is.
    expect(m.filter((_, i) => !FROM_THE_OFFERS.has(i) && !FROM_ELSEWHERE.has(i))).toEqual([
      'Ok', 'CapacityExhausted', 'Paused', 'Sanctioned', 'MatcherDisabled', 'TermsTooFresh', 'TermsNotAccepted', 'NetworkClosing',
    ]);
  });
  it("keeps a slot's refusal of one request, not of the slot", () => {
    const i = members('IntentError');
    expect([...INTENT_REFUSES_REQUEST].map((n) => i[n])).toEqual([
      'DurationTooLong', 'FullTermRequired', 'PartialRepayNotAllowed', 'AcceptGateBlocked', 'PastLendUntil', 'PairNoCheckpoint',
      'PairNotCalm', 'PairUnpriced', 'DueByTooClose', 'RequestNotStored', 'LenderSideRefused', 'RequestNotMatchable', 'BorrowerCannotOpen',
    ]);
    expect(intentRefusalKeepMs({ intentError: 0, matchError: 6 })).toBe(KEEP_OTHER_MS);
    expect(intentRefusalKeepMs({ intentError: 0, matchError: 0 }), 'refused by the risk gate alone').toBe(0);
    expect(intentRefusalKeepMs({ intentError: 24, matchError: 0 })).toBe(0);
  });
  it('does not keep a number it does not know', () => {
    expect(matchRefusalKeepMs(200)).toBe(0);
    expect(matchRefusalKeepMs(3)).toBe(KEEP_OFFERS_MS);
  });
});

describe('RefusalMemory', () => {
  beforeEach(resetRefusals);
  afterEach(resetRefusals);
  it('holds one reading for its time and no longer', () => {
    const m = new RefusalMemory();
    m.note('1:2', 'a', 1000, 0);
    expect(m.holds('1:2', 'a', 999)).toBe(true);
    expect(m.holds('1:2', 'a', 1000)).toBe(false);
    expect(m.holds('1:2', 'b', 1)).toBe(false);
    m.note('1:3', 'a', 0, 0);
    expect(m.size).toBe(1);
    m.prune(1000);
    expect(m.size).toBe(0);
  });
  it('starts over with a new Diamond', () => {
    refusalsOf(1, '0xAA', 0).pairs.note('k', 's', 1000, 0);
    expect(refusalsOf(1, '0xaa', 1).pairs.holds('k', 's', 1)).toBe(true);
    expect(refusalsOf(2, '0xaa', 1).pairs.holds('k', 's', 1)).toBe(false);
    expect(refusalsOf(1, '0xbb', 1).pairs.holds('k', 's', 1)).toBe(false);
  });
});

const offer = (o: Partial<OfferLite>) =>
  ({
    id: 1n, creator: '0x01', offerType: 0, assetType: 0, collateralAssetType: 0, lendingAsset: '0xa', collateralAsset: '0xb',
    durationDays: 30n, amount: 1n, amountMax: 10n, amountFilled: 0n, interestRateBps: 1n, interestRateBpsMax: 9n, fillMode: 0,
    useFullTermInterest: false, allowsPartialRepay: false, lifecycleFlex: 0, rev: 1, ...o,
  }) as OfferLite;

describe('pairJudge', () => {
  const L = offer({});
  const B = offer({ id: 2n, creator: '0x02', offerType: 1, rev: 2 });

  it('leaves out what was just refused until an offer changes or its time is up', () => {
    let now = 0;
    const j = pairJudge(fresh(), true, () => now);
    expect(j.leaveOut(L, B)).toBe(false);
    j.refused(L, B, 9);
    expect(j.leaveOut(L, B)).toBe(true);
    expect(j.leaveOut(L, { ...B, rev: 3 })).toBe(false);
    now = KEEP_OTHER_MS;
    expect(j.leaveOut(L, B)).toBe(false);
  });
  it('never keeps a refusal of offers read without a number', () => {
    const j = pairJudge(fresh(), true);
    const loose = { ...B, rev: undefined };
    j.refused(L, loose, 3);
    expect(j.leaveOut(L, loose)).toBe(false);
  });
  it('uses the term rule alone where the pair rule is not trusted', () => {
    const dear = { ...L, interestRateBps: 10n, interestRateBpsMax: 12n };
    expect(pairJudge(fresh(), true).leaveOut(dear, B)).toBe(true);
    expect(pairJudge(fresh(), false).leaveOut(dear, B)).toBe(false);
    expect(pairJudge(fresh(), false).leaveOut(L, { ...B, durationDays: 31n })).toBe(true);
  });
  it('keeps a refused send, and every pair of the wallet it names', () => {
    let now = 0;
    const j = pairJudge(fresh(), true, () => now);
    const B2 = { ...B, id: 3n, creator: '0x03' } as OfferLite;
    j.sendRefused(L, B, null);
    expect(j.leaveOut(L, B)).toBe(true);
    expect(j.leaveOut(L, B2)).toBe(false);
    j.sendRefused(L, B, '0x01');
    expect(j.leaveOut(L, B2)).toBe(true);
    now = KEEP_OTHER_MS;
    expect(j.leaveOut(L, B2)).toBe(false);
  });

  /** Walks lender wallets 0x01 (offers 1 and 5) and 0x03 (3) against borrower
   *  wallet 0x02 (2 and 4), every preview allowing the match. */
  const walked = async (submit: (l: bigint, b: bigint) => MatchSendOutcome) => {
    const book = [L, { ...L, id: 5n }, { ...L, id: 3n, creator: '0x03' }, B, { ...B, id: 4n }] as OfferLite[];
    const { lenders, borrowers } = partitionByBucket(book);
    const sends: string[] = [];
    const memory = fresh();
    const run = () => runMatchWalks({
      lenders, borrowers, run: 0, fresh: new Set<string>(), lane: { previews: 0, submits: 0 },
      passEndMs: Number.POSITIVE_INFINITY, laneEndMs: Number.POSITIVE_INFINITY, onEntered: () => {}, log: () => {},
      judge: pairJudge(memory, true),
      io: {
        preview: async () => ({ errorCode: 0, matchAmount: 1n, matchRateBps: 1n, reqCollateral: 1n, lenderRemainingPostMatch: 0n }),
        submit: async (l, b) => {
          sends.push(`${l.id}:${b.id}`);
          return submit(l.id, b.id);
        },
      },
    });
    const first = await run();
    const n = sends.length;
    await run();
    return { first: sends.slice(0, n), second: sends.slice(n), uncertain: [...first.uncertainBorrowers] };
  };
  it('tries a wallet the contract refuses once, and leaves the other side free', async () => {
    const r = await walked((l) => (l === 1n || l === 5n ? { refused: '0x01' as never } : 'landed'));
    expect(r.first.filter((p) => !p.startsWith('3:'))).toHaveLength(1);
    expect(r.first.filter((p) => p.startsWith('3:'))).toHaveLength(1);
    expect(r.second.filter((p) => !p.startsWith('3:'))).toEqual([]);
    expect(r.uncertain).toEqual([]);
  });
  it('does not try a pair refused without a name again next run', async () => {
    const r = await walked(() => ({ refused: null }));
    expect(r.first.length).toBeGreaterThan(0);
    expect(r.second.filter((p) => r.first.includes(p))).toEqual([]);
  });
});

const REFUSAL_ABI = parseAbi(['error SanctionedAddress(address who)', 'error Other(address who)', 'function f()']);
const refusal = (who: Address, errorName: 'SanctionedAddress' | 'Other' = 'SanctionedAddress') =>
  new ContractFunctionExecutionError(
    new ContractFunctionRevertedError({ abi: REFUSAL_ABI, functionName: 'f', data: encodeErrorResult({ abi: REFUSAL_ABI, errorName, args: [who] }) }),
    { abi: REFUSAL_ABI, functionName: 'f' },
  );

describe('refusedSend', () => {
  const who = '0x00000000000000000000000000000000000000aa' as const;
  it('names the wallet only where the Diamond says it is flagged', async () => {
    expect((await refusedSend(refusal(who), async () => true))?.refused?.toLowerCase()).toBe(who);
    expect(await refusedSend(refusal(who), async () => false)).toEqual({ refused: null });
    expect(await refusedSend(refusal(who), () => Promise.reject(new Error('no answer')))).toEqual({ refused: null });
  });
  it('names nobody for any other refusal, and asks nothing', async () => {
    const asked = vi.fn(async () => true);
    expect(await refusedSend(refusal(who, 'Other'), asked)).toEqual({ refused: null });
    expect(asked).not.toHaveBeenCalled();
  });
  it('says nothing about a send that failed for another reason', async () => {
    expect(await refusedSend(new BaseError('timeout'), async () => true)).toBeUndefined();
    expect(await refusedSend(new Error('SanctionedAddress'), async () => true)).toBeUndefined();
  });
});

// A match moves the lending token, and a token's own revert reaches the keeper
// unchanged: anybody can post two offers in a token that "refuses" a stranger.
describe('a refusal that names a wallet', () => {
  const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
  const NAMED = addr(0xaa);
  /** A Diamond whose every match and fill is refused in NAMED's name. */
  const keeperCtx = (status: () => number, read: (functionName: string) => unknown = () => undefined) => {
    const asked: string[] = [];
    const readContract = async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
      if (functionName !== 'openingSanctionsStatus') return read(functionName);
      asked.push(args[0] as string);
      return status();
    };
    const client = { readContract, multicall: multicallFromReads(readContract as never) };
    const wallet = { account: { address: addr(0xee), type: 'local' }, writeContract: async () => Promise.reject(refusal(NAMED)) };
    return { asked, ctx: { client, wallet, diamond: addr(0xd1), chainId: 84532 } as never };
  };
  beforeEach(() => {
    for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const answers: [string, () => number, boolean][] = [
    ['flagged', () => 1, true],
    ['clean', () => 0, false],
    ['unavailable', () => 2, false],
    ['no answer', () => { throw new Error('no answer'); }, false],
  ];

  it.each(answers)('the matching walk asks the Diamond first: %s', async (_name, status, flagged) => {
    const k = keeperCtx(status);
    const memory = fresh();
    const of = (id: bigint, creator: Address, offerType: number) => offer({ id, creator, offerType, rev: Number(id) });
    // The stranger's own pair, and NAMED's offer beside it.
    const [l, b, theirs] = [of(11n, addr(1), 0), of(12n, addr(2), 1), of(13n, NAMED, 1)];
    const judge = pairJudge(memory, true);
    const sent = await submitMatch(k.ctx, l.id, b.id, {} as never, Date.now() + 1_000);
    expect(k.asked.map((x) => x.toLowerCase())).toEqual([NAMED]);
    judge.sendRefused(l, b, (sent as { refused: Address | null }).refused);
    expect(judge.leaveOut(l, b)).toBe(true);
    expect(judge.leaveOut(l, theirs)).toBe(flagged);
  });

  it.each(answers)('the Auto-lend walk asks the Diamond first: %s', async (_name, status, flagged) => {
    const [LEND, COLL, OWNER] = [addr(0xc1), addr(0xc2), addr(1)];
    const k = keeperCtx(status, (fn) => {
      if (fn === 'keepersPaused') return false;
      if (fn === 'getFundedBalances') return [[{ owner: OWNER, lendingAsset: LEND, balance: 100n, activeSlots: 1n }], 1n];
      if (fn === 'getOwnerAssetSlots') {
        return [{ owner: OWNER, lendingAsset: LEND, collateralAsset: COLL, slot: 0, maxExposure: 10n ** 24n, minRateBps: 0n, maxInitLtvBps: 8000,
          maxDurationDays: 365, minFillAmount: 1n, requiresKeeperAuth: false, lendUntil: 0n, acceptsProRata: false, livePrincipal: 0n, couldFill: 100n }];
      }
      if (fn === 'previewIntent') return { ok: true, intentError: 0, matchError: 0, riskBlock: 0, matchAmount: 100n, matchRateBps: 500n, reqCollateral: 1n, lendingBalance: 100n };
      throw new Error(`unexpected read ${fn}`);
    });
    const memory = { ...fresh(), slots: new RefusalMemory() };
    const request = { id: 21n, rev: 1, creator: addr(2), offerType: 1, accepted: false, assetType: 0, collateralAssetType: 0, lendingAsset: LEND, collateralAsset: COLL,
      durationDays: 30n, amount: 10n, amountMax: 100n, amountFilled: 0n, interestRateBpsMax: 1000n, fillMode: 0, useFullTermInterest: true, allowsPartialRepay: false };
    const budget = new SendBudget(25);
    await runIntentFillPass(k.ctx, [request] as never, () => false, budget, 0, new Set(), false, 0, undefined, undefined, undefined, memory);
    expect(k.asked.map((x) => x.toLowerCase())).toEqual([NAMED]);
    expect(budget.used).toBe(0);
    expect(memory.slots.size).toBe(1);
    expect(memory.wallets.has(NAMED, Date.now())).toBe(flagged);
  });
});
