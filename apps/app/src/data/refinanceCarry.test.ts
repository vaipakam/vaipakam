import { describe, expect, it } from 'vitest';
import { encodeEventTopics, encodeAbiParameters, type Address, type Hex } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import {
  DROP_TOKEN_MOVED,
  carriedSettings,
  carryState,
  lastBorrowingOf,
  refinancedFrom,
  type BorrowingView,
  type CarryInputs,
} from './refinanceCarry';
import type { IndexedActivityEvent } from './indexer';
import { gatherWaits, hfText } from '../components/RefinanceCarryCard';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as Address;
const ME = '0x00000000000000000000000000000000000000aa' as Address;
const LEND = '0x0000000000000000000000000000000000000011' as Address;
const COLL = '0x0000000000000000000000000000000000000022' as Address;

let pos = 0;
const row = (kind: string, args: Record<string, unknown>): IndexedActivityEvent => ({
  chainId: 1,
  blockNumber: 100 + pos,
  logIndex: pos++,
  txHash: '0x',
  kind,
  loanId: 7,
  offerId: null,
  actor: null,
  args,
  blockAt: 0,
});

describe('lastBorrowingOf (#4068)', () => {
  it('takes the last borrowing the loan was added to', () => {
    pos = 0;
    const rows = [
      row('BorrowingLoanAdded', { borrowingId: '3', loanId: '7' }),
      row('BorrowingLoanAdded', { borrowingId: '5', loanId: '7' }),
      // The lazy record of leaving borrowing 3, after it joined 5.
      row('BorrowingLoanDropped', { borrowingId: '3', loanId: '7', reason: 3 }),
      // It closed while counting in 5.
      row('BorrowingLoanDropped', { borrowingId: '5', loanId: '7', reason: 1 }),
    ];
    expect(lastBorrowingOf(rows.reverse())).toBe(5n);
  });
  it('reads none after the owner separated it, or its token moved', () => {
    pos = 0;
    expect(
      lastBorrowingOf([
        row('BorrowingLoanAdded', { borrowingId: '5', loanId: '7' }),
        row('BorrowingLoanSeparated', { borrowingId: '5', loanId: '7', by: ME }),
      ]),
    ).toBe(0n);
    expect(
      lastBorrowingOf([
        row('BorrowingLoanAdded', { borrowingId: '5', loanId: '7' }),
        row('BorrowingLoanDropped', { borrowingId: '5', loanId: '7', reason: DROP_TOKEN_MOVED }),
      ]),
    ).toBe(0n);
    expect(lastBorrowingOf([])).toBe(0n);
  });
  it('reads args stored as JSON text', () => {
    pos = 0;
    expect(lastBorrowingOf([row('BorrowingLoanAdded', {}), { ...row('x', {}), kind: 'BorrowingLoanAdded', args: '{"borrowingId":"9"}' }])).toBe(9n);
  });
});

describe('refinancedFrom (#4068)', () => {
  const log = (oldLoanId: bigint, newLoanId: bigint, address: string = DIAMOND) => ({
    address,
    topics: encodeEventTopics({
      abi: DIAMOND_ABI_VIEM,
      eventName: 'LoanRefinanced',
      args: { oldLoanId, newLoanId, borrower: ME },
    } as never) as Hex[],
    data: encodeAbiParameters(
      [{ type: 'address' }, { type: 'address' }, { type: 'uint8' }],
      [LEND, COLL, 1],
    ),
  });
  it('finds the old loan for this new loan, from the Diamond only', () => {
    expect(refinancedFrom([log(4n, 9n)], DIAMOND, 9)).toBe(4n);
    expect(refinancedFrom([log(4n, 8n)], DIAMOND, 9)).toBeNull();
    expect(refinancedFrom([log(4n, 9n, LEND)], DIAMOND, 9)).toBeNull();
    expect(refinancedFrom([{ address: DIAMOND, topics: ['0x01'] as Hex[], data: '0x' }], DIAMOND, 9)).toBeNull();
  });
});

const view = (over: Partial<BorrowingView> = {}): BorrowingView => ({
  owner: ME,
  lendingAsset: LEND,
  collateralAsset: COLL,
  instructions: { topUpTriggerHf: 0n, topUpTargetHf: 0n, payInterest: false, repayAtDue: false, repayLeadSeconds: 0 },
  exitLive: { form: 0, levelHf: 0n, targetHf: 0n },
  exitPending: { form: 0 },
  exitPendingAt: 0n,
  extendCaps: { enabled: false, minRateBps: 0, maxRateBps: 0, maxNewExpiry: 0n },
  ...over,
});

describe('carriedSettings (#4068)', () => {
  it('lists every setting with its figures, exit first', () => {
    const b = view({
      instructions: { topUpTriggerHf: 13n * 10n ** 17n, topUpTargetHf: 16n * 10n ** 17n, payInterest: true, repayAtDue: true, repayLeadSeconds: 3600 },
      exitLive: { form: 1, levelHf: 0n, targetHf: 0n },
      extendCaps: { enabled: true, minRateBps: 500, maxRateBps: 900, maxNewExpiry: 2_000_000_000n },
    });
    expect(carriedSettings(b).map((s) => s.kind)).toEqual(['exit', 'topUp', 'payInterest', 'repayAtDue', 'extend']);
    expect(carriedSettings(view())).toEqual([]);
    expect(carriedSettings(view({ exitPendingAt: 5n }))).toEqual([{ kind: 'exit', changeWaitingFrom: 5n }]);
  });
});

describe('carryState (#4068)', () => {
  const inputs = (over: Partial<CarryInputs> = {}): CarryInputs => ({
    oldLoanId: 4n,
    borrowingId: 5n,
    borrowing: view({ instructions: { topUpTriggerHf: 0n, topUpTargetHf: 0n, payInterest: true, repayAtDue: false, repayLeadSeconds: 0 } }),
    countsIn: 0n,
    pending: { borrowingId: 0n, effectiveAt: 0n, tokenUnmoved: false },
    chainNowSec: 100n,
    holder: ME,
    lendingAsset: LEND,
    collateralAsset: COLL,
    ...over,
  });
  it('offers the step when the pair matches and the holder owns the borrowing', () => {
    const s = carryState(inputs());
    expect(s.kind).toBe('ready');
    if (s.kind === 'ready') expect(s.exit).toBe(false);
  });
  it('says so when the loan already counts there, or a change waits', () => {
    expect(carryState(inputs({ countsIn: 5n })).kind).toBe('joined');
    const w = carryState(inputs({ pending: { borrowingId: 5n, effectiveAt: 99n, tokenUnmoved: true } }));
    expect(w).toMatchObject({ kind: 'waiting', effectiveAt: 99n, due: true, tokenUnmoved: true });
    const early = carryState(inputs({ pending: { borrowingId: 5n, effectiveAt: 101n, tokenUnmoved: true } }));
    expect(early).toMatchObject({ kind: 'waiting', due: false });
  });
  it('never offers another pair, another owner, or an empty borrowing', () => {
    expect(carryState(inputs({ collateralAsset: LEND })).kind).toBe('pairDiffers');
    expect(carryState(inputs({ holder: LEND })).kind).toBe('notOwner');
    expect(carryState(inputs({ borrowing: view() })).kind).toBe('none');
  });
});

describe('gatherWaits / hfText (#4068)', () => {
  const rec = { enabled: true, retired: false, delaySeconds: 86_400, locked: false };
  it('waits only with protected mode governing, a delay and an exit', () => {
    expect(gatherWaits(rec, true)).toEqual({ waits: true, delaySeconds: 86_400, locked: false });
    expect(gatherWaits(rec, false)?.waits).toBe(false);
    expect(gatherWaits({ ...rec, enabled: false }, true)?.waits).toBe(false);
    expect(gatherWaits({ ...rec, enabled: false, retired: true }, true)?.waits).toBe(true);
    expect(gatherWaits({ ...rec, locked: true }, true)?.locked).toBe(true);
    expect(gatherWaits(null, true)).toBeNull();
  });
  it('writes a health factor to two places', () => {
    expect(hfText(13n * 10n ** 17n)).toBe('1.30');
    expect(hfText(1_555n * 10n ** 15n)).toBe('1.55');
  });
});
