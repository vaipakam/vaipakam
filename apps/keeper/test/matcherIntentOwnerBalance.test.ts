/**
 * Two Auto-lend slots of one owner on one asset share the owner's lending
 * balance. The intent pass plans each fill against what the run has left of
 * that balance, so a second slot is never sized against the whole of it after
 * the first slot drew from it (W2 security review, low).
 */
import { SendBudget } from '../src/sendBudget';
import { describe, expect, it, vi } from 'vitest';
import { multicallFromReads } from './helpers/multicallFromReads';
import { runBasketMatchWalk } from '../src/basketMatch';
import { TermsNotCurrent } from '../src/termsRefusal';
import {
  intentFillUnits, offerMatchUnits, partitionByBucket, runIntentFillPass, sizeIntentFill, termsFit,
  type MatchPreview, type OfferLite,
} from '../src/matcher';

const SOLVER = '0x00000000000000000000000000000000000000aa';
const DIAMOND = '0x00000000000000000000000000000000000000d1';
const LEND = '0x00000000000000000000000000000000000000c1';
const COLL = '0x00000000000000000000000000000000000000c2';
const OWNER = '0x0000000000000000000000000000000000000001';

function slot(n: number, couldFill: bigint) {
  return {
    owner: OWNER, lendingAsset: LEND, collateralAsset: COLL, slot: n, maxExposure: 10n ** 24n, minRateBps: 0n,
    maxInitLtvBps: 8000, maxDurationDays: 365, minFillAmount: 1n, requiresKeeperAuth: false, lendUntil: 0n,
    acceptsProRata: false, livePrincipal: 0n, couldFill,
  };
}

function borrower(id: bigint, amount: bigint, amountMax: bigint) {
  return {
    id, creator: `0x${(0xbb00 + Number(id)).toString(16).padStart(40, '0')}`, offerType: 1, accepted: false,
    assetType: 0, collateralAssetType: 0, lendingAsset: LEND, collateralAsset: COLL, durationDays: 30n, amount,
    amountMax, amountFilled: 0n, interestRateBpsMax: 1000n, fillMode: 0, useFullTermInterest: true,
    allowsPartialRepay: false,
  };
}

/** One owner with `balance` to lend and two slots that each read the whole of
 *  it. `mined` false leaves every send in flight: the receipt never comes, so
 *  the chain's balance (and each later preview's) still shows it unspent. */
function fakeCtx(balance: bigint, mined = true) {
  let left = balance;
  const previews: bigint[] = [];
  const fills: bigint[] = [];
  const client = {
    readContract: vi.fn(async (req: { functionName: string; args: readonly unknown[] }) => {
      switch (req.functionName) {
        case 'keepersPaused':
          return false;
        case 'getFundedBalances': {
          const [offset, limit] = req.args as readonly [bigint, bigint];
          const rows = [{ owner: OWNER, lendingAsset: LEND, balance, activeSlots: 2n }];
          return [rows.slice(Number(offset), Number(offset + limit)), BigInt(rows.length)];
        }
        case 'getOwnerAssetSlots':
          return [slot(0, balance), slot(1, balance)];
        case 'previewIntent': {
          const amount = req.args[7] as bigint;
          previews.push(amount);
          const ok = amount <= left;
          return {
            ok, intentError: ok ? 0 : 9, matchError: 0, riskBlock: 0,
            matchAmount: ok ? amount : 0n, matchRateBps: 500n, reqCollateral: 1n, lendingBalance: left,
          };
        }
        default:
          throw new Error(`unexpected read ${req.functionName}`);
      }
    }),
    waitForTransactionReceipt: vi.fn(async ({ hash }: { hash: string }) => {
      if (!mined) throw new Error('timed out');
      left -= fills[fills.length - 1];
      return { transactionHash: hash, status: 'success', logs: [] };
    }),
  };
  Object.assign(client, { multicall: multicallFromReads(client.readContract) });
  const wallet = {
    account: { address: SOLVER, type: 'local' },
    chain: undefined,
    writeContract: vi.fn(async (req: { args: readonly unknown[] }) => {
      fills.push(req.args[5] as bigint);
      return `0x${'ab'.repeat(32)}`;
    }),
  };
  return { ctx: { client, wallet, diamond: DIAMOND, chainId: 84532 } as never, previews, fills };
}

async function run(c: ReturnType<typeof fakeCtx>, book: ReturnType<typeof borrower>[], budget = new SendBudget(25)) {
  const quiet = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')].map((s) =>
    s.mockImplementation(() => {}),
  );
  const now = vi.spyOn(Date, 'now').mockReturnValue(0);
  try {
    await runIntentFillPass(c.ctx, book as never, () => false, budget, 0, new Set());
    return budget.used;
  } finally {
    now.mockRestore();
    for (const s of quiet) s.mockRestore();
  }
}

describe('sizeIntentFill — what the run has left of the owner balance', () => {
  it('caps the fill at the balance left, and finds none below the borrower minimum', () => {
    const b = borrower(1n, 10n, 100n);
    expect(sizeIntentFill(slot(0, 150n) as never, b as never)).toBe(100n);
    expect(sizeIntentFill(slot(0, 150n) as never, b as never, 50n)).toBe(50n);
    expect(sizeIntentFill(slot(0, 150n) as never, b as never, 5n)).toBeNull();
  });
});

describe('runIntentFillPass — two slots of one owner share one balance', () => {
  it('sizes the second slot from what the first left', async () => {
    const c = fakeCtx(150n);
    await run(c, [borrower(1n, 10n, 100n), borrower(2n, 10n, 100n)]);
    expect(c.fills).toEqual([100n, 50n]);
    // What was read ahead of the first fill is not used after it.
    expect(c.previews.at(-1)).toBe(50n);
  });

  it('plans no second fill when nothing the borrower would take is left', async () => {
    const c = fakeCtx(150n);
    await run(c, [borrower(1n, 10n, 100n), borrower(2n, 60n, 100n)]);
    expect(c.fills).toEqual([100n]);
    expect(c.previews.every((fill) => fill === 100n), 'nothing is asked for after the fill').toBe(true);
  });

  it('counts a fill still in flight as drawn, though the next preview shows the balance whole', async () => {
    const c = fakeCtx(150n, false);
    await run(c, [borrower(1n, 10n, 100n), borrower(2n, 10n, 100n)]);
    expect(c.fills).toEqual([100n, 50n]);
  });
});

describe('the run\'s send budget across stages', () => {
  it('leaves an Auto-lend fill nothing after 24 matches and one basket send still in flight', async () => {
    const zero = '0x0000000000000000000000000000000000000000';
    const offer = (id: bigint, offerType: number) =>
      ({ ...borrower(id, 100n, 100n), offerType, collateralAsset: zero, createdAt: 0n, termsSetAt: 0n,
        minLiquidationLtvBps: 0, maxLiqDiscountBps: 10_000 }) as unknown as OfferLite;
    const book = partitionByBucket([offer(11n, 0), offer(12n, 0), offer(13n, 1), offer(14n, 1)]);
    const budget = new SendBudget(25);
    budget.charge(24);
    let sends = 0;
    const bw = await runBasketMatchWalk({
      units: offerMatchUnits(book.lenders, book.borrowers, 0),
      legs: new Map([11n, 12n, 13n, 14n].map((id) => [id, new Set([COLL])])),
      termsFit,
      uncertainBorrowers: new Set(),
      notCurrent: new TermsNotCurrent(),
      passEndMs: Date.now() + 60_000,
      previewsLeft: 100,
      submitsLeft: budget.left,
      io: {
        termsSide: async () => null,
        preview: async () => ({ errorCode: 0, matchAmount: 100n, matchRateBps: 500n, reqCollateral: 0n, lenderRemainingPostMatch: 0n }) as MatchPreview,
        submit: async () => {
          sends += 1;
          return { kind: 'uncertain' };
        },
      },
      log: () => {},
    });
    budget.charge(bw.attempts);
    expect([sends, bw.submits, bw.attempts, budget.left]).toEqual([1, 0, 1, 0]);

    const c = fakeCtx(150n);
    expect(await run(c, [borrower(1n, 10n, 100n)], budget)).toBe(25);
    expect(c.fills).toEqual([]);
    // With a place left, the same fill goes.
    expect(await run(fakeCtx(150n), [borrower(1n, 10n, 100n)], new SendBudget(1))).toBe(1);
  });
});

describe('same-wallet Auto-lend priorities', () => {
  it('finishes requests before splitting and ranks stranded remainders last without mutating the book', () => {
    const rows = [borrower(1n, 30n, 110n), borrower(2n, 30n, 150n), borrower(3n, 30n, 100n),
      { ...borrower(4n, 30n, 200n), amountFilled: 110n }];
    for (const row of rows) row.creator = rows[0].creator;
    const order = (run: number, left: bigint) => [...intentFillUnits([slot(0, 200n)] as never, rows as never, run,
      new Map([[`${OWNER.toLowerCase()}|${LEND.toLowerCase()}`, left]]))][0].bs.map(b => b.id);
    expect(order(0, 100n)).toEqual([4n, 3n, 2n, 1n]);
    expect(order(0, 50n)).toEqual([1n, 2n, 3n, 4n]);
    expect(order(1, 100n)).toEqual([1n, 2n, 3n, 4n]);
  });
});

it('uses a live funding deadline only to break a same-wallet fill tie on alternating runs', () => {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const rows = [0n, -30n, 3600n, 300n, 200000n].map((offset, i) => ({
    ...borrower(BigInt(i + 1), 30n, 100n), creator: borrower(1n, 30n, 100n).creator, expiresAt: offset ? now + offset : 0n,
  }));
  const order = (run: number) => [...intentFillUnits([slot(0, 200n)] as never, rows as never, run,
    new Map([[`${OWNER.toLowerCase()}|${LEND.toLowerCase()}`, 100n]]))][0].bs.map(b => b.id);
  expect(order(0)).toEqual([4n, 3n, 1n, 2n, 5n]);
  expect(order(1)).toEqual([1n, 2n, 3n, 4n, 5n]);
});
