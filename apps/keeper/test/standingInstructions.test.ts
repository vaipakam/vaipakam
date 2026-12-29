/**
 * #3681 / Borrowing A — the standing-instructions pass over borrowings: the
 * top-up walk and the one payment walk, run against a fake Diamond whose
 * `getBorrowingReserve` and `previewCollateralTopUp` return the contract's plan
 * of each walk and whose executors carry that plan out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, zeroAddress, type Abi, type AbiEvent, type AbiFunction, type AbiParameter, type Address, type Hex, type PublicClient } from 'viem';
import {
  ABI,
  FLOOR_ITEM,
  HOLDS_ITEM,
  SKIP_HOLD_SEC,
  STEP_SENDS,
  borrowingFinished,
  borrowingVerdict,
  describeReport,
  landedWalk,
  liveHolds,
  runStandingInstructions,
  standingInstructionsOnce,
  INSTRUCTION_FIELDS,
  PLAN_FIELDS,
  type BorrowingPlan,
  type RefillPlan,
  type SharedPlan,
  type TopUpPlan,
  type Step,
  type WalkSkip,
} from '../src/standingInstructions';
import type { EventLedger, LedgerPos, LedgerRow } from '../src/eventLedger';
import { memoryScanCursors } from '../src/scanCursors';
import type { KeeperContext } from '../src/keeper';
import type { Env } from '../src/env';
import { armHeldFence } from './helpers/epochFence';
import { withCloseOutReads } from './helpers/closeOutAnswers';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';

const CHAIN = 84532;
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const OWNER: Address = '0x00000000000000000000000000000000000000a1';
const NOW = 10_000_000n;
const E18 = 10n ** 18n;

function logOf(eventName: string, args: Record<string, unknown>): { address: Address; data: Hex; topics: Hex[] } {
  const ev = ABI.find((x) => x.type === 'event' && x.name === eventName) as AbiEvent;
  const topics = encodeEventTopics({ abi: [ev], eventName, args } as never) as Hex[];
  const plain = ev.inputs.filter((i) => !i.indexed);
  return { address: DIAMOND, topics, data: encodeAbiParameters(plain, plain.map((i) => args[i.name!])) };
}

/** A borrowing as the fake keeps it: its settings and the plan of each walk. */
interface FakeBorrowing {
  owner: Address;
  trigger: bigint;
  payInterest: boolean;
  repayAtDue: boolean;
  topUps: { loanId: bigint; healthFactor: bigint; amount: bigint }[];
  topUpSkips: WalkSkip[];
  payments: { loanId: bigint; kind: number; fellDueAt: bigint; amount: bigint }[];
  paymentSkips: WalkSkip[];
  /** A skip the plan cannot see: the walk lands and records it for every
   *  planned loan, moving nothing. */
  hiddenSkip: number;
  /** The shared top-up step's plan (#4534); `unrouted` = a Diamond without it. */
  shared: SharedPlan | 'unrouted';
  /** The reserve refill's plan (#4534 step 3b). The reserve's plan (`topUps`)
   *  counts it, as the contract's does. */
  refill: RefillPlan | 'unrouted';
}

const NO_REFILL: RefillPlan = { gap: 0n, amount: 0n, reason: 0, nextAt: 0n };

const borrowing = (over: Partial<FakeBorrowing> = {}): FakeBorrowing => ({
  owner: OWNER,
  trigger: 0n,
  payInterest: false,
  repayAtDue: false,
  topUps: [],
  topUpSkips: [],
  payments: [],
  paymentSkips: [],
  hiddenSkip: 0,
  shared: { moves: [], skips: [] },
  refill: NO_REFILL,
  ...over,
});

const skip = (loanId: bigint, instruction: number, reason: number, missing = 0n): WalkSkip => ({ loanId, instruction, reason, missing });

const planOf = (b: FakeBorrowing): BorrowingPlan => ({
  owner: b.owner,
  instructions: { topUpTriggerHf: b.trigger, payInterest: b.payInterest, repayAtDue: b.repayAtDue },
  paymentsNow: b.payments,
  paymentSkipsNow: b.paymentSkips,
});

const topUpOf = (b: FakeBorrowing): TopUpPlan => ({ items: b.topUps, skips: b.topUpSkips });
/** The verdict on `b` with its own top-up plan read. */
const judge = (b: FakeBorrowing, shared?: SharedPlan, refill?: RefillPlan) => borrowingVerdict(planOf(b), topUpOf(b), shared, refill);

class FakeDiamond {
  chainServed = CHAIN;
  now = NOW;
  paused = false;
  borrowings = new Map<bigint, FakeBorrowing>();
  sent: string[] = [];
  sharedReads: bigint[] = [];
  refillReads: bigint[] = [];
  lastLogs: ReturnType<typeof logOf>[] = [];
  /** Borrowings whose top-up plan the chain refuses. */
  topUpRefused = new Set<bigint>();
  /** Borrowings asked for a top-up plan, with the block of each. */
  topUpAsked: [bigint, bigint | undefined][] = [];

  readContract = async ({ functionName, args = [] }: { functionName: string; args?: readonly unknown[] }): Promise<unknown> => {
    const a = args as readonly any[];
    switch (functionName) {
      case 'paused':
        return this.paused;
      case 'getBorrowingReserve':
        expect(a[1]).toBe(zeroAddress);
        return planOf(this.borrowings.get(a[0]) ?? borrowing({ owner: zeroAddress }));
      case 'previewSharedTopUp': {
        this.sharedReads.push(a[0] as bigint);
        const sh = (this.borrowings.get(a[0]) ?? borrowing()).shared;
        if (sh === 'unrouted') throw new Error('FunctionDoesNotExist');
        return [sh.moves, sh.skips];
      }
      case 'refillPlan': {
        this.refillReads.push(a[0] as bigint);
        const rf = (this.borrowings.get(a[0]) ?? borrowing()).refill;
        if (rf === 'unrouted') throw new Error('FunctionDoesNotExist');
        return rf;
      }
      default:
        throw new Error(`unexpected read ${functionName}`);
    }
  };

  multicall = async ({ contracts }: { contracts: { functionName: string; args?: readonly unknown[] }[] }) =>
    Promise.all(
      contracts.map(async (c) => {
        try {
          return { status: 'success' as const, result: await this.readContract(c) };
        } catch (error) {
          return { status: 'failure' as const, error };
        }
      }),
    );

  /** The walk, as the contract runs it: every planned skip, then every item. */
  private walk(fn: string, id: bigint): () => void {
    const b = this.borrowings.get(id)!;
    const top = fn === 'runCollateralTopUp';
    const items = top ? b.topUps : b.payments;
    const skips = top ? b.topUpSkips : b.paymentSkips;
    return () => {
      const logs = skips.map((k) => logOf('StandingInstructionSkipped', { loanId: k.loanId, instruction: k.instruction, reason: k.reason, missing: k.missing, caller: KEEPER }));
      const rf = b.refill;
      if (top && rf !== 'unrouted' && rf.gap > 0n) {
        logs.push(
          rf.amount > 0n
            ? logOf('ReserveRefillRun', { borrowingId: id, owner: b.owner, asset: zeroAddress, amount: rf.amount, reserved: rf.amount, binding: 1, caller: KEEPER })
            : logOf('ReserveRefillSkipped', { borrowingId: id, owner: b.owner, reason: rf.reason, nextAt: rf.nextAt, gap: rf.gap, inner: '0x00000000', caller: KEEPER }),
        );
      }
      for (const it of items) {
        const instruction = top ? 1 : (it as { kind: number }).kind;
        if (b.hiddenSkip !== 0) {
          logs.push(logOf('StandingInstructionSkipped', { loanId: it.loanId, instruction, reason: b.hiddenSkip, missing: 0n, caller: KEEPER }));
          continue;
        }
        if (top) {
          logs.push(logOf('CollateralTopUpRun', { loanId: it.loanId, borrowingId: id, holder: b.owner, amount: it.amount, newCollateralAmount: it.amount, hfBefore: E18, hfAfter: 2n * E18, reserveLeft: 0n, caller: KEEPER, hfAfterRead: true, onePriceSource: false }));
        } else if (instruction === 2) {
          logs.push(logOf('InterestPaidFromReserve', { loanId: it.loanId, borrowingId: id, holder: b.owner, amount: it.amount, shortfall: it.amount, periodClosed: true, reserveLeft: 0n, caller: KEEPER, hfAfterRead: true, onePriceSource: false }));
        } else {
          logs.push(logOf('DueRepaymentRun', { loanId: it.loanId, borrowingId: id, holder: b.owner, amount: it.amount, reserveLeft: 0n, caller: KEEPER, hfAfterRead: true, onePriceSource: false }));
        }
      }
      if (top && b.shared !== 'unrouted') {
        for (const k of b.shared.skips) logs.push(logOf('StandingInstructionSkipped', { loanId: k.loanId, instruction: 5, reason: k.reason, missing: k.missing, caller: KEEPER }));
        for (const m of b.shared.moves) {
          logs.push(logOf('SharedTopUpMoved', { borrowingId: id, fromLoanId: m.fromLoanId, toLoanId: m.toLoanId, owner: b.owner, asset: zeroAddress, amount: m.amount, fromHfBefore: m.fromHfBefore, fromHfAfter: 0n, toHfBefore: m.toHfBefore, toHfAfter: 0n, fromCollateralAfter: 0n, toCollateralAfter: 0n, caller: KEEPER }));
        }
      }
      if (b.hiddenSkip === 0) {
        if (top && b.shared !== 'unrouted') b.shared = { moves: [], skips: [] };
        if (top) b.topUps = [];
        else b.payments = [];
      }
      this.lastLogs = logs;
    };
  }

  simulateContract = withCloseOutReads(
    ({ functionName, args, blockNumber }) => {
      expect(functionName).toBe('previewCollateralTopUp');
      const id = args[0] as bigint;
      this.topUpAsked.push([id, blockNumber]);
      if (this.topUpRefused.has(id)) throw new Error('execution reverted: OracleCrossCheckDivergence');
      const { items, skips } = topUpOf(this.borrowings.get(id)!);
      return [items, skips];
    },
    async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
      this.walk(functionName, args[0] as bigint);
      return { result: undefined };
    },
  );

  getChainId = async () => this.chainServed;
  getBlockNumber = async () => 120n;
  getBlock = async ({ blockTag }: { blockTag?: string } = {}) =>
    blockTag === 'finalized' ? { number: 100n, timestamp: this.now } : { number: 120n, timestamp: this.now };
  getTransactionCount = async () => 7;
  waitForTransactionReceipt = async ({ hash }: { hash: string }) => ({ transactionHash: hash, status: 'success', logs: this.lastLogs, blockNumber: 121n });

  client(): PublicClient {
    return this as unknown as PublicClient;
  }

  ctx(): KeeperContext {
    return {
      client: this.client(),
      diamond: DIAMOND,
      chainId: CHAIN,
      notAfterMs: Number.POSITIVE_INFINITY,
      wallet: {
        account: { address: KEEPER },
        writeContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
          this.walk(functionName, args[0] as bigint)();
          this.sent.push(`${functionName}(${args[0]})`);
          return `0x${'1'.repeat(64)}`;
        },
      },
    } as unknown as KeeperContext;
  }
}

class FakeLedger implements EventLedger {
  rows: LedgerRow[] = [];

  add(borrowingId: bigint): void {
    const n = this.rows.length + 1;
    this.rows.push({ kind: 'StandingInstructionsSet', args: { borrowingId: borrowingId.toString(), owner: OWNER }, blockAt: n, block: n, log: 0, tx: '0x' });
  }

  async matching(): Promise<LedgerRow[] | null> {
    throw new Error('unexpected ledger lookup');
  }

  async page(_chainId: number, kinds: readonly string[], after: LedgerPos | null, limit: number) {
    expect(kinds).toEqual(['StandingInstructionsSet']);
    const rest = this.rows.filter((r) => after === null || r.block > after.block || (r.block === after.block && r.log > after.log));
    return { rows: rest.slice(0, limit), more: rest.length > limit };
  }
}

const ALL: ReadonlySet<Step> = new Set(['topUp', 'payments']);
const TRIGGER = 13n * E18 / 10n;

describe('borrowingVerdict', () => {
  it('sends a walk only when its plan moves something, and names every planned skip', () => {
    expect(judge(borrowing({ trigger: TRIGGER, topUps: [{ loanId: 1n, healthFactor: E18, amount: 5n }] })).send).toEqual(['topUp']);
    const onlySkips = judge(borrowing({ trigger: TRIGGER, topUpSkips: [skip(1n, 1, 2)] }));
    expect(onlySkips.send, 'a walk that would only skip costs gas for nothing').toEqual([]);
    expect(onlySkips.held).toEqual([{ step: 'topUp', why: 'loan 1 top-up: the reserve is empty' }]);
    const pay = judge(
      borrowing({ payInterest: true, repayAtDue: true, payments: [{ loanId: 2n, kind: 2, fellDueAt: 1n, amount: 4n }], paymentSkips: [skip(3n, 3, 3, 70n)] }),
    );
    expect(pay.send).toEqual(['payments']);
    expect(pay.held).toEqual([{ step: 'payments', why: 'loan 3 repayment: the reserve is short of the whole repayment (70 missing)' }]);
  });

  it('ignores a plan for an instruction that is not set, and an unknown borrowing', () => {
    expect(judge(borrowing({ topUps: [{ loanId: 1n, healthFactor: 1n, amount: 1n }] })).send).toEqual([]);
    expect(judge(borrowing({ owner: zeroAddress, trigger: TRIGGER, topUps: [{ loanId: 1n, healthFactor: 1n, amount: 1n }], payInterest: true, payments: [{ loanId: 1n, kind: 2, fellDueAt: 0n, amount: 1n }] })).send).toEqual([]);
  });

  it('sends no top-up while its plan is not known, and still judges the payments', () => {
    const b = borrowing({ trigger: TRIGGER, topUps: [{ loanId: 1n, healthFactor: E18, amount: 5n }], payInterest: true, payments: [{ loanId: 1n, kind: 2, fellDueAt: 1n, amount: 4n }] });
    expect(borrowingVerdict(planOf(b), null).send).toEqual(['payments']);
  });

  it('finishes a row only when the borrowing carries no instruction or is unknown', () => {
    expect(borrowingFinished(planOf(borrowing()))).toBe(true);
    expect(borrowingFinished(planOf(borrowing({ owner: zeroAddress, trigger: TRIGGER })))).toBe(true);
    expect(borrowingFinished(planOf(borrowing({ repayAtDue: true })))).toBe(false);
    expect(borrowingFinished(planOf(borrowing({ trigger: TRIGGER })))).toBe(false);
  });
});

describe('borrowingVerdict with a shared top-up (#4534)', () => {
  const move = (fromLoanId: bigint, toLoanId: bigint, amount: bigint) => ({ fromLoanId, toLoanId, amount, fromHfBefore: 3n * E18, toHfBefore: E18 });
  it('sends the top-up walk when only the shared step moves, and does not name the covered loan as held', () => {
    const v = judge(borrowing({ trigger: TRIGGER, topUpSkips: [skip(1n, 1, 2), skip(2n, 1, 2)] }), {
      moves: [move(9n, 1n, 5n)],
      skips: [{ loanId: 2n, reason: 18, missing: 7n }],
    });
    expect(v.send).toEqual(['topUp']);
    expect(v.held).toEqual([
      { step: 'topUp', why: 'loan 2 top-up: the reserve is empty' },
      { step: 'topUp', why: 'loan 2 shared top-up: no other loan of the borrowing may give collateral now (7 missing)' },
    ]);
  });
  it('holds a walk whose shared step would only skip', () => {
    const v = judge(borrowing({ trigger: TRIGGER, topUpSkips: [skip(1n, 1, 2)] }), { moves: [], skips: [{ loanId: 1n, reason: 11, missing: 3n }] });
    expect(v.send).toEqual([]);
  });
});

describe('the fields the pass reads', () => {
  const outputs = (name: string) => ((DIAMOND_ABI_VIEM as Abi).find((x) => x.type === 'function' && x.name === name) as AbiFunction).outputs as readonly AbiParameter[];
  const fields = (p: AbiParameter) => ((p as { components?: readonly AbiParameter[] }).components ?? []).map((c) => c.name);

  it('are all in what the contract returns', () => {
    const reserve = outputs('getBorrowingReserve')[0]!;
    expect(fields(reserve)).toEqual(expect.arrayContaining([...PLAN_FIELDS]));
    const instructions = (reserve as { components: readonly AbiParameter[] }).components.find((c) => c.name === 'instructions')!;
    expect(fields(instructions)).toEqual(expect.arrayContaining([...INSTRUCTION_FIELDS]));
    const [items, skips] = outputs('previewCollateralTopUp');
    expect(fields(items!)).toEqual(expect.arrayContaining(['loanId', 'healthFactor', 'amount']));
    expect(fields(skips!)).toEqual(expect.arrayContaining(['loanId', 'reason', 'missing', 'instruction']));
  });
});

describe('landedWalk', () => {
  it("reads what moved for this borrowing and the planned loans' skips only", () => {
    const logs = [
      logOf('CollateralTopUpRun', { loanId: 1n, borrowingId: 7n, holder: OWNER, amount: 9n, newCollateralAmount: 0n, hfBefore: 0n, hfAfter: 0n, reserveLeft: 0n, caller: KEEPER, hfAfterRead: true, onePriceSource: false }),
      logOf('CollateralTopUpRun', { loanId: 5n, borrowingId: 8n, holder: OWNER, amount: 1n, newCollateralAmount: 0n, hfBefore: 0n, hfAfter: 0n, reserveLeft: 0n, caller: KEEPER, hfAfterRead: true, onePriceSource: false }),
      logOf('StandingInstructionSkipped', { loanId: 2n, instruction: 1, reason: 8, missing: 0n, caller: KEEPER }),
      logOf('StandingInstructionSkipped', { loanId: 6n, instruction: 1, reason: 2, missing: 0n, caller: KEEPER }),
      logOf('StandingInstructionAttemptFailed', { loanId: 3n, instruction: 1, inner: '0x12345678' }),
    ];
    const run = landedWalk(DIAMOND, 'topUp', 7n, new Set([1n, 2n, 3n]), logs);
    expect(run.moved).toEqual(['1:9']);
    expect(run.skipped).toEqual(["loan 2 top-up: the collateral has not yet moved to the holder's vault", 'loan 3 top-up: the attempt failed (0x12345678)']);
  });

  it('reads a basket leg top-up as a move, with its asset (#4537 A4)', () => {
    const WETH: Address = '0x00000000000000000000000000000000000000b7';
    const logs = [
      logOf('BasketLegTopUpRun', { loanId: 1n, borrowingId: 7n, holder: OWNER, asset: WETH, legIndex: 1n, amount: 6n, newLegAmount: 0n, hfBefore: 0n, hfAfter: 0n, reserveLeft: 0n, caller: KEEPER, hfAfterRead: true, onePriceSource: false }),
      logOf('BasketLegTopUpRun', { loanId: 5n, borrowingId: 8n, holder: OWNER, asset: WETH, legIndex: 0n, amount: 1n, newLegAmount: 0n, hfBefore: 0n, hfAfter: 0n, reserveLeft: 0n, caller: KEEPER, hfAfterRead: true, onePriceSource: false }),
    ];
    expect(landedWalk(DIAMOND, 'topUp', 7n, new Set([1n]), logs).moved).toEqual([`1:6 of ${WETH}`]);
  });

  it('marks a repayment apart from an interest payment', () => {
    const logs = [
      logOf('InterestPaidFromReserve', { loanId: 1n, borrowingId: 7n, holder: OWNER, amount: 4n, shortfall: 4n, periodClosed: true, reserveLeft: 0n, caller: KEEPER, hfAfterRead: true, onePriceSource: false }),
      logOf('DueRepaymentRun', { loanId: 2n, borrowingId: 7n, holder: OWNER, amount: 100n, reserveLeft: 0n, caller: KEEPER, hfAfterRead: true, onePriceSource: false }),
    ];
    expect(landedWalk(DIAMOND, 'payments', 7n, new Set([1n, 2n]), logs).moved).toEqual(['1:4', '2:100 repaid']);
  });
});

describe('runStandingInstructions', () => {
  afterEach(() => vi.restoreAllMocks());

  it('does nothing while no step is armed, and says which flags are unset', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    // Any chain read would throw: there is no RPC and no database here.
    const env = { KEEPER_ENABLED: 'true', KEEPER_PRIVATE_KEY: `0x${'a'.repeat(64)}`, DB: null } as unknown as Env;
    await runStandingInstructions(env, { scheduledTimeMs: 0, deadlineMs: Date.now() + 60_000 });
    expect(lines).toEqual([
      '[keeper] standingInstructions start',
      '[keeper] standingInstructions collateral top-up: off: STANDING_TOPUP_ENABLED unset',
      '[keeper] standingInstructions payments: off: STANDING_PAYMENTS_ENABLED unset',
      '[keeper] standingInstructions: no instruction step is armed, so nothing runs',
    ]);
  });
});

describe('a run', () => {
  let d: FakeDiamond;
  let ledger: FakeLedger;
  let cursors: ReturnType<typeof memoryScanCursors>;

  beforeEach(() => {
    armHeldFence([{ id: CHAIN, diamond: DIAMOND }]);
    d = new FakeDiamond();
    ledger = new FakeLedger();
    cursors = memoryScanCursors();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const run = (opts: { armed?: ReadonlySet<Step>; visit?: number } = {}) =>
    standingInstructionsOnce(CHAIN, DIAMOND, {
      client: d.client(),
      readClient: d.client(),
      context: () => d.ctx(),
      sendDeadline: Number.POSITIVE_INFINITY,
      cursors,
      ledger,
      visit: opts.visit ?? 0,
      armed: opts.armed ?? ALL,
    });
  const add = (id: bigint, b: FakeBorrowing) => {
    d.borrowings.set(id, b);
    ledger.add(id);
  };

  it('runs each walk its plan says moves something, top-ups first, and reports what moved', async () => {
    add(1n, borrowing({ payInterest: true, repayAtDue: true, payments: [{ loanId: 10n, kind: 2, fellDueAt: 1n, amount: 4n }, { loanId: 11n, kind: 3, fellDueAt: 2n, amount: 50n }] }));
    add(2n, borrowing({ trigger: TRIGGER, topUps: [{ loanId: 20n, healthFactor: E18, amount: 7n }], topUpSkips: [skip(21n, 1, 4)] }));
    add(3n, borrowing({ trigger: TRIGGER, payInterest: true })); // nothing due
    const report = await run();
    expect(d.sent).toEqual(['runCollateralTopUp(2)', 'runPayments(1)']);
    expect(report.named).toBe(3);
    expect(report.due).toBe(2);
    expect(report.ran.map((x) => [x.step, x.borrowingId, x.moved, x.skipped])).toEqual([
      ['topUp', 2n, ['20:7'], ['loan 21 top-up: a sale, offset, refinance or intent is live on the loan']],
      ['payments', 1n, ['10:4', '11:50 repaid'], []],
    ]);
    expect(describeReport(report)).toContain('ran=topUp:2(20:7; skipped loan 21 top-up');
  });

  it('sends a top-up walk the shared step alone moves, and reports the shared moves (#4534)', async () => {
    add(1n, borrowing({
      trigger: TRIGGER,
      topUpSkips: [skip(5n, 1, 2)],
      shared: { moves: [{ fromLoanId: 6n, toLoanId: 5n, amount: 4n, fromHfBefore: 3n * E18, toHfBefore: E18 }], skips: [] },
    }));
    add(2n, borrowing({ trigger: TRIGGER, topUps: [{ loanId: 7n, healthFactor: E18, amount: 1n }] }));
    const report = await run();
    expect(d.sent).toContain('runCollateralTopUp(1)');
    const r1 = report.ran.find((x) => x.borrowingId === 1n)!;
    expect(r1.moved).toEqual(['5:4 from loan 6']);
    expect([...liveHolds(cursors.rows.get(HOLDS_ITEM), NOW)], 'a shared move is a move, not a hold').toEqual([]);
    expect(d.sharedReads.sort()).toEqual([1n, 2n]);
  });

  it('judges the walk on the reserve plan alone where the Diamond has no shared step, naming the unread plan', async () => {
    add(1n, borrowing({ trigger: TRIGGER, topUpSkips: [skip(5n, 1, 2)], shared: 'unrouted' }));
    add(2n, borrowing({ trigger: TRIGGER, topUps: [{ loanId: 7n, healthFactor: E18, amount: 1n }], shared: 'unrouted' }));
    const report = await run();
    expect(d.sent).toEqual(['runCollateralTopUp(2)']);
    expect([...report.unread.keys()]).toEqual(['borrowing:1']);
  });

  it('reads no shared plan while the top-up step is unarmed or no top-up is set', async () => {
    add(1n, borrowing({ trigger: TRIGGER, topUpSkips: [skip(5n, 1, 2)] }));
    add(2n, borrowing({ trigger: TRIGGER }));
    add(3n, borrowing({ payInterest: true }));
    await run({ armed: new Set(['payments']) });
    expect(d.sharedReads).toEqual([]);
    await run({ visit: 1 });
    expect(d.sharedReads.sort()).toEqual([1n, 2n]);
  });

  it('sends the walk when the reserve plan is empty but the shared step would move (Codex #4882)', async () => {
    // The loan was topped up by the reserve earlier in the block, so the
    // reserve's plan leaves it out; the shared step still draws into it.
    add(1n, borrowing({ trigger: TRIGGER, shared: { moves: [{ fromLoanId: 6n, toLoanId: 5n, amount: 4n, fromHfBefore: 3n * E18, toHfBefore: E18 }], skips: [] } }));
    const report = await run();
    expect(d.sent).toEqual(['runCollateralTopUp(1)']);
    expect(report.ran[0].moved).toEqual(['5:4 from loan 6']);
  });

  it('sends a short reserve a refill completes, and reports what was set aside (#4534 step 3b)', async () => {
    add(1n, borrowing({
      trigger: TRIGGER,
      topUps: [{ loanId: 5n, healthFactor: E18, amount: 4n }],
      refill: { gap: 4n, amount: 4n, reason: 0, nextAt: 0n },
      // Asked on its own, the shared step waits for the refill.
      shared: { moves: [], skips: [{ loanId: 5n, reason: 17, missing: 4n }] },
    }));
    const report = await run();
    expect(d.sent).toEqual(['runCollateralTopUp(1)']);
    expect(report.held).toEqual([]);
    expect(report.ran[0]).toMatchObject({ moved: ['5:4'], refilled: `4 of ${zeroAddress}` });
    expect(describeReport(report)).toContain(`ran=topUp:1(refilled 4 of ${zeroAddress}; 5:4`);
  });

  it('names why a due refill cannot run and when it can, and holds the walk', async () => {
    add(1n, borrowing({ trigger: TRIGGER, topUpSkips: [skip(5n, 1, 2)], refill: { gap: 9n, amount: 0n, reason: 7, nextAt: NOW + 60n } }));
    const report = await run();
    expect(d.sent).toEqual([]);
    expect(report.held).toEqual([
      'topUp borrowing 1: loan 5 top-up: the reserve is empty',
      `topUp borrowing 1: reserve refill: the last refill was less than an hour ago (9 lacking, possible from ${NOW + 60n})`,
    ]);
    expect(report.unread.size).toBe(0);
  });

  it('holds a walk whose refill ran but whose top-up moved nothing', async () => {
    add(1n, borrowing({ trigger: TRIGGER, topUps: [{ loanId: 5n, healthFactor: E18, amount: 4n }], refill: { gap: 4n, amount: 4n, reason: 0, nextAt: 0n }, hiddenSkip: 4 }));
    await run();
    expect([...liveHolds(cursors.rows.get(HOLDS_ITEM), NOW).keys()]).toEqual(['topUp:1']);
  });

  it('says nothing of refills while the switch is off, and reads no plan where no loan is due', async () => {
    add(1n, borrowing({ trigger: TRIGGER, topUpSkips: [skip(5n, 1, 2)] }));
    add(2n, borrowing({ trigger: TRIGGER }));
    const report = await run();
    expect(report.held).toEqual(['topUp borrowing 1: loan 5 top-up: the reserve is empty']);
    expect(report.unread.size).toBe(0);
    expect(d.refillReads).toEqual([1n]);
    await run({ armed: new Set(['payments']), visit: 1 });
    expect(d.refillReads).toEqual([1n]);
  });

  it('still sends a walk whose refill plan did not come back', async () => {
    add(1n, borrowing({ trigger: TRIGGER, topUps: [{ loanId: 5n, healthFactor: E18, amount: 4n }], refill: 'unrouted' }));
    add(2n, borrowing({ trigger: TRIGGER, topUpSkips: [skip(6n, 1, 2)], refill: 'unrouted' }));
    const report = await run();
    expect(d.sent).toEqual(['runCollateralTopUp(1)']);
    expect([...report.unread.keys()]).toEqual(['refill:2']);
  });

  it('names no unread shared plan for a quiet borrowing on a Diamond without the step', async () => {
    add(1n, borrowing({ trigger: TRIGGER, shared: 'unrouted' }));
    const report = await run();
    expect(d.sent).toEqual([]);
    expect(report.unread.size).toBe(0);
  });

  it('holds a walk that would only skip, naming why, and sends nothing', async () => {
    add(1n, borrowing({ trigger: TRIGGER, topUpSkips: [skip(5n, 1, 7)], payInterest: true, paymentSkips: [skip(6n, 2, 2)] }));
    const report = await run();
    expect(d.sent).toEqual([]);
    expect(report.held).toEqual([
      "topUp borrowing 1: loan 5 top-up: the owner's account is locked, was replaced or was recovered",
      'payments borrowing 1: loan 6 interest: the reserve is empty',
    ]);
  });

  it('holds a walk that landed moving nothing, and tries it again only after the hold', async () => {
    add(1n, borrowing({ trigger: TRIGGER, topUps: [{ loanId: 5n, healthFactor: E18, amount: 3n }], hiddenSkip: 8 }));
    const first = await run();
    expect(d.sent).toEqual(['runCollateralTopUp(1)']);
    expect(first.ran[0].moved).toEqual([]);
    expect(first.ran[0].skipped).toEqual(["loan 5 top-up: the collateral has not yet moved to the holder's vault"]);
    expect([...liveHolds(cursors.rows.get(HOLDS_ITEM), NOW)]).toEqual([['topUp:1', NOW + BigInt(SKIP_HOLD_SEC)]]);
    const second = await run({ visit: 1 });
    expect(d.sent, 'held').toHaveLength(1);
    expect(second.held[0]).toMatch(/landed moving nothing on an earlier run/);
    d.now = NOW + BigInt(SKIP_HOLD_SEC);
    await run({ visit: 2 });
    expect(d.sent, 'the hold lapsed').toHaveLength(2);
  });

  it('sends only the armed step', async () => {
    add(1n, borrowing({ trigger: TRIGGER, topUps: [{ loanId: 5n, healthFactor: E18, amount: 3n }], payInterest: true, payments: [{ loanId: 5n, kind: 2, fellDueAt: 1n, amount: 1n }] }));
    await run({ armed: new Set(['payments']) });
    expect(d.sent).toEqual(['runPayments(1)']);
  });

  it("keeps each step within its share of the run's sends", async () => {
    for (let i = 1n; i <= BigInt(STEP_SENDS.topUp) + 2n; i++) add(i, borrowing({ trigger: TRIGGER, topUps: [{ loanId: i, healthFactor: E18, amount: 1n }] }));
    add(100n, borrowing({ payInterest: true, payments: [{ loanId: 100n, kind: 2, fellDueAt: 1n, amount: 1n }] }));
    const report = await run();
    expect(d.sent.filter((s) => s.startsWith('runCollateralTopUp'))).toHaveLength(STEP_SENDS.topUp);
    expect(d.sent).toContain('runPayments(100)');
    expect(report.deferred).toBe(2);
  });

  it('asks for a top-up plan only where a level is set and the step is armed, at the block of the rest', async () => {
    add(1n, borrowing({ trigger: TRIGGER }));
    add(2n, borrowing({ payInterest: true }));
    await run();
    expect(d.topUpAsked).toEqual([[1n, 120n]]);
    await run({ armed: new Set(['payments']), visit: 1 });
    expect(d.topUpAsked).toHaveLength(1);
  });

  it('says a refused top-up plan is not known, sends nothing on it, and asks again', async () => {
    add(1n, borrowing({ trigger: TRIGGER, topUps: [{ loanId: 5n, healthFactor: E18, amount: 3n }], payInterest: true, payments: [{ loanId: 5n, kind: 2, fellDueAt: 1n, amount: 1n }] }));
    d.topUpRefused.add(1n);
    const report = await run();
    expect(d.sent).toEqual(['runPayments(1)']);
    expect(describeReport(report)).toMatch(/top-up plan \(.*OracleCrossCheckDivergence/);
    d.topUpRefused.clear();
    await run({ visit: 1 });
    expect(d.sent).toEqual(['runPayments(1)', 'runCollateralTopUp(1)']);
  });

  it('sends nothing while the platform is paused', async () => {
    add(1n, borrowing({ trigger: TRIGGER, topUps: [{ loanId: 5n, healthFactor: E18, amount: 3n }] }));
    d.paused = true;
    const report = await run();
    expect(d.sent).toEqual([]);
    expect(report.held).toEqual(['every walk: the platform is paused']);
  });

  it('moves the floor past a borrowing whose instructions were cleared, and never past a live one', async () => {
    add(1n, borrowing()); // cleared
    add(2n, borrowing({ trigger: TRIGGER }));
    add(3n, borrowing()); // cleared, but behind a live row
    await run();
    expect(cursors.rows.get(FLOOR_ITEM)).toBe('1:0');
  });

  it('refuses a chain whose RPC serves another chain', async () => {
    d.chainServed = 1;
    const report = await run();
    expect(report.skipped).toMatch(/serves chain 1/);
  });
});
