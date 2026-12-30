import { describe, expect, it } from 'vitest';
import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  type Address,
  type Hex,
} from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import {
  DROP_TOKEN_MOVED,
  carriedSettings,
  extendInForce,
  carryState,
  gatherLoosens,
  lastBorrowingOf,
  refinancedFrom,
  type BorrowingView,
  type CarryInputs,
  type ExitView,
  type ExtendCapsView,
  type GatherCompare,
} from './refinanceCarry';
import type { IndexedActivityEvent } from './indexer';
import { gatherWaits, hfText, isLockRefusal } from '../components/RefinanceCarryCard';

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
      [{ type: 'address' }, { type: 'address' }, { type: 'uint8' }, { type: 'address' }],
      [LEND, COLL, 1, LEND],
    ),
  });
  it('finds the old loan for this new loan, from the Diamond only', () => {
    expect(refinancedFrom([log(4n, 9n)], DIAMOND, 9)).toBe(4n);
    expect(refinancedFrom([log(4n, 8n)], DIAMOND, 9)).toBeNull();
    expect(refinancedFrom([log(4n, 9n, LEND)], DIAMOND, 9)).toBeNull();
    expect(refinancedFrom([{ address: DIAMOND, topics: ['0x01'] as Hex[], data: '0x' }], DIAMOND, 9)).toBeNull();
  });
});

const MGR = '0x00000000000000000000000000000000000000bb' as Address;
const exit = (over: Partial<ExitView> = {}): ExitView => ({
  form: 0,
  actInFastMarket: false,
  toleranceBps: 0,
  levelHf: 0n,
  targetHf: 0n,
  ...over,
});
const caps = (over: Partial<ExtendCapsView> = {}): ExtendCapsView => ({
  enabled: false,
  minRateBps: 0,
  maxRateBps: 0,
  maxNewExpiry: 0n,
  setter: MGR,
  ...over,
});
const view = (over: Partial<BorrowingView> = {}): BorrowingView => ({
  owner: ME,
  lendingAsset: LEND,
  collateralAsset: COLL,
  instructions: { topUpTriggerHf: 0n, topUpTargetHf: 0n, payInterest: false, repayAtDue: false, repayLeadSeconds: 0 },
  exitLive: exit(),
  exitPending: exit(),
  exitPendingAt: 0n,
  extendCaps: caps(),
  extendCapsPending: caps(),
  extendCapsPendingAt: 0n,
  ...over,
});

describe('carriedSettings (#4068)', () => {
  it('lists every setting with its figures, exit first', () => {
    const b = view({
      instructions: { topUpTriggerHf: 13n * 10n ** 17n, topUpTargetHf: 16n * 10n ** 17n, payInterest: true, repayAtDue: true, repayLeadSeconds: 3600 },
      exitLive: exit({ form: 1 }),
      extendCaps: caps({ enabled: true, minRateBps: 500, maxRateBps: 900, maxNewExpiry: 2_000_000_000n }),
    });
    expect(carriedSettings(b, MGR).map((s) => s.kind)).toEqual(['exit', 'topUp', 'payInterest', 'repayAtDue', 'extend']);
    expect(carriedSettings(view(), MGR)).toEqual([]);
    expect(carriedSettings(view({ exitPendingAt: 5n }), MGR)).toEqual([{ kind: 'exit', changeWaitingFrom: 5n }]);
  });

  it('counts renewal limits only when the current manager wrote them', () => {
    const b = view({ extendCaps: caps({ enabled: true, maxRateBps: 900, setter: ME }) });
    expect(carriedSettings(b, MGR)).toEqual([]);
  });

  it('lists renewal limits a waiting change switches on, and resolves the limits in force', () => {
    const b = view({
      extendCaps: caps({ enabled: false }),
      extendCapsPending: caps({ enabled: true, minRateBps: 500, maxRateBps: 1200 }),
      extendCapsPendingAt: 100n,
    });
    const [s] = carriedSettings(b, MGR);
    expect(s.kind).toBe('extend');
    if (s.kind !== 'extend') return;
    // Before the change is due: the live (off) limits, with the change waiting.
    expect(extendInForce(s, 99n, false)).toMatchObject({ inForce: { on: false }, waiting: { at: 100n } });
    // Once due, unlocked: the pending limits are in force with no further write.
    expect(extendInForce(s, 100n, false)).toMatchObject({ inForce: { on: true, maxRateBps: 1200 }, waiting: null });
    // A lock cancels the due change.
    expect(extendInForce(s, 100n, true)).toMatchObject({ inForce: { on: false }, waiting: null, dueUnread: null });
    // Lock unread: the due change is reported as possibly applying.
    expect(extendInForce(s, 100n, null)).toMatchObject({ dueUnread: { at: 100n, next: { maxRateBps: 1200 } } });
  });
});

describe('carryState (#4068)', () => {
  const inputs = (over: Partial<CarryInputs> = {}): CarryInputs => ({
    oldLoanId: 4n,
    borrowingId: 5n,
    borrowing: view({ instructions: { topUpTriggerHf: 0n, topUpTargetHf: 0n, payInterest: true, repayAtDue: false, repayLeadSeconds: 0 } }),
    countsIn: 0n,
    current: null,
    manager: MGR,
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
    if (s.kind === 'ready') {
      expect(s.compare).toEqual({ src: null, dst: inputs().borrowing, manager: MGR, nowSec: 100n });
      expect(gatherLoosens(s.compare, false)).toBe(false);
    }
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

describe('gatherLoosens (#4068, LibSettingsLoosening.gatherLoosens)', () => {
  const g = (dst: BorrowingView, src: BorrowingView | null = null, nowSec = 100n): GatherCompare => ({
    src,
    dst,
    manager: MGR,
    nowSec,
  });
  it('an exit instruction the loan does not have loosens; the same one does not', () => {
    const withExit = view({ exitLive: exit({ form: 1, levelHf: 12n, targetHf: 15n }) });
    expect(gatherLoosens(g(withExit), false)).toBe(true);
    expect(gatherLoosens(g(withExit, withExit), false)).toBe(false);
    expect(gatherLoosens(g(withExit, view({ exitLive: exit({ form: 1, levelHf: 13n, targetHf: 15n }) })), false)).toBe(false);
    expect(gatherLoosens(g(withExit, view({ exitLive: exit({ form: 1, levelHf: 11n, targetHf: 15n }) })), false)).toBe(true);
    expect(gatherLoosens(g(withExit, view({ exitLive: exit({ form: 2, levelHf: 12n, targetHf: 15n }) })), false)).toBe(true);
    const fast = view({ exitLive: exit({ form: 1, levelHf: 12n, targetHf: 15n, actInFastMarket: true }) });
    expect(gatherLoosens(g(fast, withExit), false)).toBe(true);
    const wide = view({ exitLive: exit({ form: 1, levelHf: 12n, targetHf: 15n, toleranceBps: 300 }) });
    expect(gatherLoosens(g(wide, withExit), false)).toBe(true);
  });
  it('a waiting exit change on the destination counts too', () => {
    expect(gatherLoosens(g(view({ exitPending: exit({ form: 1 }), exitPendingAt: 500n })), false)).toBe(true);
  });
  it('renewal limits switched on, or a higher highest rate, loosen; without an exit too', () => {
    const on = view({ extendCaps: caps({ enabled: true, maxRateBps: 900 }) });
    expect(gatherLoosens(g(on), false)).toBe(true);
    expect(gatherLoosens(g(on, on), false)).toBe(false);
    expect(gatherLoosens(g(on, view({ extendCaps: caps({ enabled: true, maxRateBps: 800 }) })), false)).toBe(true);
    expect(gatherLoosens(g(view({ extendCaps: caps({ enabled: true, maxRateBps: 800 }) }), on), false)).toBe(false);
    expect(gatherLoosens(g(view({ extendCapsPending: caps({ enabled: true, maxRateBps: 900 }), extendCapsPendingAt: 500n })), false)).toBe(
      true,
    );
  });
  it('limits a former manager wrote do not count, on either side', () => {
    const stale = caps({ enabled: true, maxRateBps: 900, setter: ME });
    expect(gatherLoosens(g(view({ extendCaps: stale })), false)).toBe(false);
    const on = view({ extendCaps: caps({ enabled: true, maxRateBps: 900 }) });
    expect(gatherLoosens(g(on, view({ extendCaps: stale })), false)).toBe(true);
  });
  it('a due change waiting on the source is in force unless the vault is locked', () => {
    const dst = view({ exitLive: exit({ form: 1, levelHf: 12n }) });
    const src = view({ exitPending: exit({ form: 1, levelHf: 12n }), exitPendingAt: 90n });
    expect(gatherLoosens(g(dst, src, 100n), false)).toBe(false);
    expect(gatherLoosens(g(dst, src, 100n), true)).toBe(true);
    expect(gatherLoosens(g(dst, src, 80n), false)).toBe(true);
  });
});

describe('gatherWaits / hfText (#4068)', () => {
  const rec = { enabled: true, retired: false, delaySeconds: 86_400, locked: false };
  const loosens: GatherCompare = { src: null, dst: view({ exitLive: exit({ form: 1 }) }), manager: MGR, nowSec: 100n };
  const capsOnly: GatherCompare = {
    src: null,
    dst: view({ extendCaps: caps({ enabled: true, maxRateBps: 900 }) }),
    manager: MGR,
    nowSec: 100n,
  };
  const tightens: GatherCompare = { src: null, dst: view(), manager: MGR, nowSec: 100n };
  it('waits only with protected mode governing, a delay and a loosening gather', () => {
    expect(gatherWaits(rec, loosens)).toEqual({ waits: true, delaySeconds: 86_400, locked: false });
    expect(gatherWaits(rec, capsOnly)?.waits).toBe(true);
    expect(gatherWaits(rec, tightens)?.waits).toBe(false);
    expect(gatherWaits({ ...rec, enabled: false }, loosens)?.waits).toBe(false);
    expect(gatherWaits({ ...rec, enabled: false, retired: true }, loosens)?.waits).toBe(true);
    expect(gatherWaits({ ...rec, delaySeconds: 0 }, loosens)?.waits).toBe(false);
    expect(gatherWaits({ ...rec, locked: true }, capsOnly)?.locked).toBe(true);
    expect(gatherWaits({ ...rec, locked: true }, tightens)?.locked).toBe(false);
    expect(gatherWaits(null, loosens)).toBeNull();
  });
  it('recognises only the lock refusal', () => {
    const reverted = (errorName: string, args: readonly unknown[]) =>
      new ContractFunctionExecutionError(
        new ContractFunctionRevertedError({
          abi: DIAMOND_ABI_VIEM,
          data: encodeErrorResult({ abi: DIAMOND_ABI_VIEM, errorName, args } as never),
          functionName: 'gather',
        }),
        { abi: DIAMOND_ABI_VIEM, functionName: 'gather', args: [1n, 2n] } as never,
      );
    expect(isLockRefusal(reverted('ProtectedVaultLocked', [ME]))).toBe(true);
    expect(isLockRefusal(reverted('GatherNotPending', [2n]))).toBe(false);
    expect(isLockRefusal(new Error('ProtectedVaultLocked'))).toBe(false);
  });
  it('writes a health factor to two places', () => {
    expect(hfText(13n * 10n ** 17n)).toBe('1.30');
    expect(hfText(1_555n * 10n ** 15n)).toBe('1.55');
  });
});
