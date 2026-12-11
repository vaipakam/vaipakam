/**
 * #3097 — the position upkeep pass: the daily NFT-rental deduction, run
 * against a fake Diamond that applies the contract's own admission rules to
 * each call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ContractFunctionRevertedError,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  type AbiEvent,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import {
  ABI,
  MAX_DEDUCTIONS_PER_RUN,
  ONE_DAY,
  deductedFee,
  describeReport,
  positionUpkeepOnce,
  rentalVerdict,
  runPositionUpkeep,
  type RentalLoan,
} from '../src/positionUpkeep';
import { SEND_RESERVE_MS } from '../src/runWindow';
import { memoryScanCursors } from '../src/scanCursors';
import type { KeeperContext } from '../src/keeper';
import type { Env } from '../src/env';

const CHAIN = 84532;
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const NOW = 10_000_000n;
const START = NOW - 3n * ONE_DAY - 60n;

function revert(errorName: string, args: readonly unknown[] = []): ContractFunctionRevertedError {
  return new ContractFunctionRevertedError({ abi: ABI, data: encodeErrorResult({ abi: ABI, errorName, args } as never), functionName: 'x' });
}

function logOf(eventName: string, args: Record<string, unknown>): { address: Address; data: Hex; topics: Hex[] } {
  const ev = ABI.find((x) => x.type === 'event' && x.name === eventName) as AbiEvent;
  const topics = encodeEventTopics({ abi: [ev], eventName, args } as never) as Hex[];
  const plain = ev.inputs.filter((i) => !i.indexed);
  return { address: DIAMOND, topics, data: encodeAbiParameters(plain, plain.map((i) => args[i.name!])) };
}

/** An NFT rental of 5 days at 100 a day, 3 days of which have elapsed and 2
 *  of them deducted: one day due. */
const rental = (over: Partial<RentalLoan> = {}): RentalLoan => ({
  status: 0,
  assetType: 1,
  principal: 100n,
  startTime: START,
  durationDays: 5n,
  prepayAmount: 300n,
  lastDeductTime: START + 2n * ONE_DAY,
  ...over,
});

class FakeDiamond {
  chainServed = CHAIN;
  now = NOW;
  paused = false;
  loans = new Map<bigint, RentalLoan>();
  sent: { fn: string; id: bigint }[] = [];
  simulated: { fn: string; id: bigint }[] = [];
  lastLogs: ReturnType<typeof logOf>[] = [];

  readContract = async ({ functionName, args = [], blockNumber }: { functionName: string; args?: readonly unknown[]; blockNumber?: bigint }): Promise<unknown> => {
    const a = args as readonly any[];
    switch (functionName) {
      case 'getActiveLoansCount':
        return BigInt([...this.loans.values()].filter((l) => l.status === 0).length);
      case 'getActiveLoansPaginated': {
        const ids = [...this.loans].filter(([, l]) => l.status === 0).map(([id]) => id);
        return ids.slice(Number(a[0]), Number(a[0]) + Number(a[1]));
      }
      case 'getLoanDetails':
        return { ...this.loans.get(a[0])! };
      default:
        throw new Error(`unexpected read ${functionName}`);
    }
  };

  multicall = async ({ contracts, blockNumber }: { contracts: { functionName: string; args?: readonly unknown[] }[]; blockNumber?: bigint }) =>
    Promise.all(
      contracts.map(async (c) => {
        try {
          return { status: 'success' as const, result: await this.readContract({ ...c, blockNumber }) };
        } catch (error) {
          return { status: 'failure' as const, error };
        }
      }),
    );

  /** The contract's order of checks, in the parts the pass can meet. */
  private admit(fn: string, id: bigint): () => void {
    if (this.paused) throw revert('EnforcedPause');
    if (fn === 'autoDeductDaily') {
      const l = this.loans.get(id)!;
      if (l.status !== 0) throw revert('InvalidLoanStatus');
      if (l.assetType === 0) throw revert('NotNFTRental');
      if (this.now < l.lastDeductTime + ONE_DAY) throw revert('NotDailyYet');
      if (l.principal > l.prepayAmount) throw revert('InsufficientPrepay');
      return () => {
        l.prepayAmount -= l.principal;
        l.lastDeductTime += ONE_DAY;
        if ((l.lastDeductTime - l.startTime) / ONE_DAY >= l.durationDays) l.status = 1;
        this.lastLogs = [logOf('AutoDailyDeducted', { loanId: id, dayFeeDeducted: l.principal })];
      };
    }
    throw new Error(`unexpected call ${fn}`);
  }

  simulateContract = async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
    this.simulated.push({ fn: functionName, id: args[0] as bigint });
    this.admit(functionName, args[0] as bigint);
    return { result: 0n };
  };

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
          this.admit(functionName, args[0] as bigint)();
          this.sent.push({ fn: functionName, id: args[0] as bigint });
          return `0x${'1'.repeat(64)}`;
        },
      },
    } as unknown as KeeperContext;
  }
}

describe('rentalVerdict', () => {
  it('finds a day due only on an active NFT rental with an unused agreed day, a whole day since its last deduction and the prepayment to cover it', () => {
    expect(rentalVerdict(rental(), NOW)).toEqual({ kind: 'due', lastDay: false });
    expect(rentalVerdict(rental({ lastDeductTime: START + 4n * ONE_DAY }), START + 5n * ONE_DAY), 'the fifth of five days').toEqual({ kind: 'due', lastDay: true });
    expect(rentalVerdict(rental({ assetType: 0 }), NOW), 'an ERC-20 loan').toEqual({ kind: 'none' });
    expect(rentalVerdict(rental({ status: 1 }), NOW), 'a closed rental').toEqual({ kind: 'none' });
    expect(rentalVerdict(rental({ assetType: 2 }), NOW), 'an ERC-1155 rental').toEqual({ kind: 'due', lastDay: false });
    expect(rentalVerdict(rental({ lastDeductTime: NOW - ONE_DAY + 1n }), NOW)).toEqual({ kind: 'not-due' });
  });

  it('never charges past the agreed term, behind a legacy clock, or beyond the prepayment', () => {
    const past = rentalVerdict(rental({ lastDeductTime: START + 5n * ONE_DAY }), START + 7n * ONE_DAY);
    expect(past.kind).toBe('held');
    expect(past.kind === 'held' && past.why).toMatch(/agreed day is already paid/);
    const legacy = rentalVerdict(rental({ lastDeductTime: 0n }), NOW);
    expect(legacy.kind === 'held' && legacy.why).toMatch(/behind its start/);
    const short = rentalVerdict(rental({ prepayAmount: 99n }), NOW);
    expect(short.kind === 'held' && short.why).toMatch(/prepayment no longer covers/);
  });
});

describe('receipt events', () => {
  it('reads the outcome from the Diamond\'s own event for this loan only', () => {
    expect(deductedFee(DIAMOND, 1n, [logOf('AutoDailyDeducted', { loanId: 1n, dayFeeDeducted: 100n })])).toBe(100n);
    expect(deductedFee(DIAMOND, 1n, [logOf('AutoDailyDeducted', { loanId: 2n, dayFeeDeducted: 100n })])).toBeNull();
    expect(deductedFee(DIAMOND, 1n, [{ ...logOf('AutoDailyDeducted', { loanId: 1n, dayFeeDeducted: 100n }), address: KEEPER }])).toBeNull();
  });
});

describe('runPositionUpkeep', () => {
  afterEach(() => vi.restoreAllMocks());

  it('does nothing while disarmed, and says which flag is unset', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    // Any chain read would throw: there is no RPC and no database here.
    const env = { KEEPER_ENABLED: 'true', KEEPER_PRIVATE_KEY: `0x${'a'.repeat(64)}` } as unknown as Env;
    await runPositionUpkeep(env, { scheduledTimeMs: 0, deadlineMs: Date.now() + 60_000 });
    expect(lines).toEqual(['[keeper] positionUpkeep skipped: POSITION_UPKEEP_ENABLED unset']);
  });
});

describe('a run', () => {
  let d: FakeDiamond;
  let cursors: ReturnType<typeof memoryScanCursors>;

  beforeEach(() => {
    d = new FakeDiamond();
    cursors = memoryScanCursors();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const run = (opts: { sendDeadline?: number; visit?: number } = {}) =>
    positionUpkeepOnce(CHAIN, DIAMOND, {
      client: d.client(),
      readClient: d.client(),
      context: () => d.ctx(),
      sendDeadline: opts.sendDeadline ?? Number.POSITIVE_INFINITY,
      cursors,
      visit: opts.visit ?? 0,
    });
  const sent = () => d.sent.map((s) => `${s.fn}(${s.id})`);

  describe('rental deduction', () => {
    it('deducts only the rentals with a day due, and reports the fee from the receipt', async () => {
      d.loans.set(1n, rental()); // due
      d.loans.set(2n, rental({ lastDeductTime: NOW - 60n })); // deducted a minute ago
      d.loans.set(3n, rental({ assetType: 0 })); // an ERC-20 loan
      d.loans.set(4n, rental({ lastDeductTime: 0n })); // a legacy clock
      d.loans.set(5n, rental({ lastDeductTime: START + 5n * ONE_DAY, prepayAmount: 0n })); // every day paid
      const r = await run();
      expect(sent()).toEqual(['autoDeductDaily(1)']);
      expect(d.simulated.map((s) => s.id), 'nothing else is even simulated').toEqual([1n]);
      expect(r.rentalsDue).toBe(1);
      expect(r.deducted).toEqual([{ loanId: 1n, fee: 100n, closed: false }]);
      expect(r.rentalsHeld).toHaveLength(2);
      expect(describeReport(r)).toContain('deducted=1(100) open');
      expect(describeReport(r)).not.toMatch(/backstop/);
    });

    it('says from the loan\'s status after it that the last agreed day closed the rental', async () => {
      d.now = START + 5n * ONE_DAY;
      d.loans.set(1n, rental({ lastDeductTime: START + 4n * ONE_DAY, prepayAmount: 100n }));
      const r = await run();
      expect(r.deducted).toEqual([{ loanId: 1n, fee: 100n, closed: true }]);
      expect(describeReport(r)).toContain('deducted=1(100) closed');
    });

    it('reads closure after every deduction, so a day another caller took since the scan is not missed (Codex #3131)', async () => {
      // The scan sees day 4 of 5 due (not the last). Another caller then takes
      // day 4 before the keeper's call lands, so the keeper's deduction is
      // day 5 and closes the rental.
      d.now = START + 5n * ONE_DAY;
      d.loans.set(1n, rental({ lastDeductTime: START + 3n * ONE_DAY, prepayAmount: 200n }));
      const inner = d.simulateContract;
      let raced = false;
      d.simulateContract = async (req) => {
        if (!raced && req.functionName === 'autoDeductDaily') {
          raced = true;
          const l = d.loans.get(1n)!;
          l.prepayAmount -= l.principal;
          l.lastDeductTime += ONE_DAY;
        }
        return inner(req);
      };
      const r = await run();
      expect(sent()).toEqual(['autoDeductDaily(1)']);
      expect(r.deducted).toEqual([{ loanId: 1n, fee: 100n, closed: true }]);
      expect(describeReport(r)).toContain('deducted=1(100) closed');
    });

    it('sends nothing when the simulation refuses, and names the refusal', async () => {
      d.loans.set(1n, rental());
      // The window block shows a day due; the current state does not (the
      // renter repaid a day in between).
      d.simulateContract = async ({ functionName, args }) => {
        d.simulated.push({ fn: functionName, id: args[0] as bigint });
        throw revert('NotDailyYet');
      };
      const r = await run();
      expect(d.sent).toEqual([]);
      expect(r.deducted).toEqual([]);
      expect(r.rentalsDeclined).toEqual(['loan 1: its next day has not elapsed at the current block']);
    });

    it('takes at most its share of sends a run, and later runs take the rest', async () => {
      const n = MAX_DEDUCTIONS_PER_RUN + 3;
      for (let i = 1; i <= n; i += 1) d.loans.set(BigInt(i), rental());
      const first = await run({ visit: 0 });
      expect(d.sent).toHaveLength(MAX_DEDUCTIONS_PER_RUN);
      expect(first.deferred).toBe(3);
      // A day later, the next window visit takes the next batch.
      d.now += ONE_DAY;
      await run({ visit: 1 });
      expect(new Set(d.sent.map((s) => s.id)).size, 'every rental deducted across the two runs').toBe(n);
    });

    it('stops the run on a pause', async () => {
      d.loans.set(1n, rental());
      d.loans.set(2n, rental());
      d.paused = true;
      const r = await run();
      expect(d.simulated).toHaveLength(1);
      expect(d.sent).toEqual([]);
      expect(r.stopped).toBe('EnforcedPause');
    });
  });

  describe('the run deadline', () => {
    // A send starts before the deadline and its receipt arrives inside the
    // final send reserve, after the read cutoff: every read after it is
    // refused. The charge it made must still be reported (Codex #3131 P1).
    const receiptLateBy = (ms: number) => {
      const wait = d.waitForTransactionReceipt;
      d.waitForTransactionReceipt = async (args: { hash: string }) => {
        vi.setSystemTime(Date.now() + ms);
        return wait(args);
      };
    };

    it('reports a last-day deduction whose receipt lands past the read cutoff, with its closure unknown', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        d.now = START + 5n * ONE_DAY;
        d.loans.set(1n, rental({ lastDeductTime: START + 4n * ONE_DAY, prepayAmount: 100n }));
        // A 22 s read window, then the 10 s send reserve; the receipt comes
        // 25 s in, inside the reserve.
        const sendDeadline = Date.now() + SEND_RESERVE_MS + 22_000;
        receiptLateBy(25_000);
        const r = await run({ sendDeadline });
        expect(Date.now()).toBeLessThan(sendDeadline);
        expect(sent()).toEqual(['autoDeductDaily(1)']);
        expect(r.deducted).toEqual([{ loanId: 1n, fee: 100n, closed: 'unknown' }]);
        expect(r.unread.get('deduct:1')).toMatch(/status after the deduction/);
        expect(r.unread.has('run'), 'the late read is the deduction\'s unknown, not a lost run').toBe(false);
        expect(describeReport(r)).toContain('deducted=1(100) closure-unknown');
      } finally {
        vi.useRealTimers();
      }
    });

    it('sends nothing once the deadline has passed', async () => {
      d.loans.set(1n, rental());
      const r = await run({ sendDeadline: Date.now() - 1 });
      expect(d.sent).toEqual([]);
      expect(d.simulated).toEqual([]);
      expect(r.unread.get('run')).toMatch(/deadline/);
    });

    it('abandons a read still in flight at the read cutoff, before the send deadline', async () => {
      d.loans.set(1n, rental());
      const slow = d.readContract;
      d.readContract = (args) =>
        args.functionName === 'getActiveLoansCount' ? new Promise((resolve) => setTimeout(() => resolve(slow(args)), 3_000)) : slow(args);
      // A read window of 11 s: the window read stops two stage reserves
      // before that, about 1 s in.
      const t0 = Date.now();
      const r = await run({ sendDeadline: Date.now() + SEND_RESERVE_MS + 11_000 });
      const took = Date.now() - t0;
      expect(took).toBeGreaterThanOrEqual(500);
      expect(took).toBeLessThan(2_500);
      expect(d.sent).toEqual([]);
      expect(r.unread.get('deduct')).toMatch(/read cutoff/);
    });

  });
});
