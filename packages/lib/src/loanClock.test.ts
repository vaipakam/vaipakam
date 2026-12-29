import { describe, expect, it } from 'vitest';
import type { PublicClient } from 'viem';
import {
  OPEN_PAUSE_END,
  describePauseCredit,
  graceSecondsFromBuckets,
  interestTermEnd,
  lateFeeBpsAt,
  loanDeadlines,
  loanGraceSeconds,
  NO_OUTAGE,
  outageMoved,
  outageWindowFromJson,
  outageWindowToJson,
  periodicGraceEnd,
  readOutageWindow,
  minimumInterestSeconds,
  proRataInterestSeconds,
  settlementInterestAt,
  loanMaturity,
  pauseInForceAt,
  pauseLogFromJson,
  pauseLogToJson,
  pausedSecondsAt,
  pausedSecondsBetween,
  periodicPeriod,
  PauseLogTooLongError,
  readPauseLog,
  type PauseLog,
} from './loanClock';

const DAY = 86_400n;

/** Two closed pauses (1 day, then 2 hours) and a manual pause still open —
 *  built the way `LibPausable` appends: `pausedBefore` is the running total. */
const LOG: PauseLog = [
  { start: 1_000_000n, end: 1_000_000n + DAY, pausedBefore: 0n },
  { start: 2_000_000n, end: 2_007_200n, pausedBefore: DAY },
  { start: 3_000_000n, end: OPEN_PAUSE_END, pausedBefore: DAY + 7_200n },
];

describe('pausedSecondsAt — the contract mirror', () => {
  it('is zero before the first pause', () => {
    expect(pausedSecondsAt(LOG, 999_999n)).toBe(0n);
    expect(pausedSecondsAt([], 5_000_000n)).toBe(0n);
  });
  it('counts the part of an interval before t', () => {
    expect(pausedSecondsAt(LOG, 1_000_100n)).toBe(100n);
  });
  it('counts every closed interval after it', () => {
    expect(pausedSecondsAt(LOG, 2_500_000n)).toBe(DAY + 7_200n);
  });
  it('counts an open interval up to t', () => {
    expect(pausedSecondsAt(LOG, 3_000_500n)).toBe(DAY + 7_200n + 500n);
  });
  it('gives the paused time between two moments, zero when reversed', () => {
    expect(pausedSecondsBetween(LOG, 1_500_000n, 2_500_000n)).toBe(7_200n);
    expect(pausedSecondsBetween(LOG, 2_500_000n, 1_500_000n)).toBe(0n);
  });
});

describe('pauseInForceAt', () => {
  it('is true inside an interval and false between them', () => {
    expect(pauseInForceAt(LOG, 1_000_000n)).toBe(true);
    expect(pauseInForceAt(LOG, 1_000_000n + DAY)).toBe(false);
    expect(pauseInForceAt(LOG, 2_500_000n)).toBe(false);
    expect(pauseInForceAt(LOG, 9_000_000n)).toBe(true); // the open manual pause
    expect(pauseInForceAt([], 9_000_000n)).toBe(false);
  });
});

describe('loanDeadlines', () => {
  const loan = { startTime: 500_000n, durationDays: 30n };
  it('moves the due date and grace end by the pauses since the start', () => {
    const d = loanDeadlines(loan, 3n * DAY, LOG, 2_500_000n, NO_OUTAGE);
    expect(d.originalMaturity).toBe(500_000n + 30n * DAY);
    expect(d.pauseCredit).toBe(DAY + 7_200n);
    expect(d.maturity).toBe(d.originalMaturity + DAY + 7_200n);
    expect(d.graceEnd).toBe(d.maturity + 3n * DAY);
  });
  it('credits only the pauses after a reset start', () => {
    const d = loanDeadlines({ startTime: 1_500_000n, durationDays: 30n }, 0n, LOG, 2_500_000n, NO_OUTAGE);
    expect(d.pauseCredit).toBe(7_200n);
  });
  it('is the original schedule when the protocol was never paused', () => {
    const d = loanDeadlines(loan, DAY, [], 9_000_000n, NO_OUTAGE);
    expect(d.maturity).toBe(d.originalMaturity);
    expect(d.pauseCredit).toBe(0n);
  });
  it('gives the same due date through loanMaturity', () => {
    expect(loanMaturity(loan, LOG, 2_500_000n)).toBe(
      loanDeadlines(loan, 3n * DAY, LOG, 2_500_000n, NO_OUTAGE).maturity,
    );
  });
});

describe('outage move — #3410 / #3525, the contract mirror', () => {
  const W = { downAt: 5_000_000n, windowEnd: 5_010_000n };
  it('moves a deadline inside the window to its end, and only then', () => {
    expect(outageMoved(5_000_000n, W)).toBe(5_010_000n);
    expect(outageMoved(5_009_999n, W)).toBe(5_010_000n);
    expect(outageMoved(5_010_000n, W)).toBe(5_010_000n);
    expect(outageMoved(4_999_999n, W)).toBe(4_999_999n);
    expect(outageMoved(6_000_000n, W)).toBe(6_000_000n);
  });
  it('moves nothing where the network has no sequencer feed', () => {
    expect(outageMoved(0n, NO_OUTAGE)).toBe(0n);
    expect(outageMoved(5_000_000n, NO_OUTAGE)).toBe(5_000_000n);
  });
  it('moves the grace end and never the due date', () => {
    const loan = { startTime: 500_000n, durationDays: 30n };
    const base = loanDeadlines(loan, 3n * DAY, [], 0n, NO_OUTAGE);
    const win = { downAt: base.graceEnd - 100n, windowEnd: base.graceEnd + 7_200n };
    const d = loanDeadlines(loan, 3n * DAY, [], 0n, win);
    expect(d.maturity).toBe(base.maturity);
    expect(d.graceEnd).toBe(win.windowEnd);
    expect(d.graceEndMayMove).toBe(false);
  });
  it('says the grace end can move when no window was read', () => {
    const d = loanDeadlines({ startTime: 500_000n, durationDays: 30n }, DAY, [], 0n, null);
    expect(d.graceEnd).toBe(d.maturity + DAY);
    expect(d.graceEndMayMove).toBe(true);
  });
});

describe('loanGraceSeconds', () => {
  const schedules = new Map([[2, [{ maxDurationDays: 30n, graceSeconds: 5n }, { maxDurationDays: 0n, graceSeconds: 9n }]]]);
  it('reads the numbered schedule the loan opened with', () => {
    expect(loanGraceSeconds(schedules, 0, 30n)).toBe(3n * DAY);
    expect(loanGraceSeconds(schedules, 2, 29n)).toBe(5n);
    expect(loanGraceSeconds(schedules, 2, 30n)).toBe(9n);
  });
  it('answers unknown, never the default, for a number it does not know', () => {
    expect(loanGraceSeconds(schedules, 1, 30n)).toBeNull();
    expect(loanGraceSeconds(schedules, null, 30n)).toBeNull();
    expect(loanGraceSeconds(schedules, undefined, 30n)).toBeNull();
  });
});

describe('periodicGraceEnd — #3525, settleAllowedFromAt', () => {
  const period = periodicPeriod(
    { startTime: 500_000n, lastPeriodicInterestSettledAt: 600_000n },
    30n,
    LOG,
    2_500_000n,
  )!;
  it('is the payment deadline plus the grace the loan`s schedule gives interval - 1', () => {
    // Schedule 0: 29 days is under 30, so one day of grace.
    const grace = loanGraceSeconds(new Map(), 0, 29n)!;
    const g = periodicGraceEnd(period, grace, NO_OUTAGE);
    expect(g.graceEnd).toBe(period.deadline + DAY);
    expect(g.mayMove).toBe(false);
    // A 90-day cadence reads 89 days: three days.
    expect(periodicGraceEnd(period, loanGraceSeconds(new Map(), 0, 89n)!, NO_OUTAGE).graceEnd).toBe(period.deadline + 3n * DAY);
  });
  it('moves to the end of an outage window it falls inside', () => {
    const at = period.deadline + DAY;
    const g = periodicGraceEnd(period, DAY, { downAt: at - 1n, windowEnd: at + 3_600n });
    expect(g.graceEnd).toBe(at + 3_600n);
  });
  it('is unmoved, and says it can move, without a window', () => {
    const g = periodicGraceEnd(period, DAY, null);
    expect(g.graceEnd).toBe(period.deadline + DAY);
    expect(g.mayMove).toBe(true);
  });
});

describe('readOutageWindow', () => {
  const diamond = '0x0000000000000000000000000000000000000001' as const;
  it('reads the window once, at the given block', async () => {
    let block: bigint | undefined;
    const client = {
      readContract: async (req: { functionName: string; blockNumber?: bigint }) => {
        expect(req.functionName).toBe('getSequencerOutageWindow');
        block = req.blockNumber;
        return [10n, 20n];
      },
    } as unknown as PublicClient;
    expect(await readOutageWindow({ client, diamond, blockNumber: 7n })).toEqual({ downAt: 10n, windowEnd: 20n });
    expect(block).toBe(7n);
  });
  it('throws any failure that is not a missing route', async () => {
    const client = {
      readContract: async () => {
        throw new Error('rpc down');
      },
    } as unknown as PublicClient;
    await expect(readOutageWindow({ client, diamond })).rejects.toThrow('rpc down');
  });
  it('round-trips through JSON and refuses a malformed window', () => {
    const w = { downAt: 10n, windowEnd: 20n };
    expect(outageWindowFromJson(outageWindowToJson(w))).toEqual(w);
    expect(outageWindowFromJson({ downAt: '20', windowEnd: '10' })).toBeNull();
    expect(outageWindowFromJson({ downAt: 1, windowEnd: '10' })).toBeNull();
    expect(outageWindowFromJson(null)).toBeNull();
  });
});

describe('periodicPeriod', () => {
  it('keeps the unmoved period end as identity and moves only the deadline', () => {
    const p = periodicPeriod(
      { startTime: 500_000n, lastPeriodicInterestSettledAt: 600_000n },
      30n,
      LOG,
      2_500_000n,
    );
    expect(p).not.toBeNull();
    expect(p!.periodEnd).toBe(600_000n + 30n * DAY);
    expect(p!.pauseCredit).toBe(DAY + 7_200n);
    expect(p!.deadline).toBe(p!.periodEnd + DAY + 7_200n);
  });
  it('has no period without a cadence', () => {
    expect(periodicPeriod({ startTime: 1n, lastPeriodicInterestSettledAt: 1n }, 0n, LOG, 2n)).toBeNull();
  });
});

describe('interestTermEnd — #3169, derived from the term', () => {
  it('is the original maturity moved by the pauses since the loan started', () => {
    // Start 500,000; 30-day term; at 2,500,000 both closed pauses (1 day, 2 hours) are behind.
    expect(interestTermEnd({ startTime: 500_000n, durationDays: 30n }, LOG, 2_500_000n)).toBe(
      500_000n + 30n * DAY + DAY + 7_200n,
    );
  });
});

describe('minimumInterestSeconds — #3169', () => {
  it('is the whole term for a loan never re-stamped', () => {
    expect(minimumInterestSeconds({ startTime: 500_000n, durationDays: 30n, interestAccrualStart: 500_000n }, LOG)).toBe(
      30n * DAY,
    );
  });
  it('runs from a re-stamped clock to the term end as it stood then, to the second', () => {
    // Re-stamped at 1,500,000: the 1-day pause before it moved the term; the
    // 2-hour pause after it does not raise the minimum.
    const start = 500_000n;
    const restamp = 1_500_000n;
    expect(minimumInterestSeconds({ startTime: start, durationDays: 30n, interestAccrualStart: restamp }, LOG)).toBe(
      start + 30n * DAY + DAY - restamp,
    );
  });
  it('is zero once the clock starts at or past the term end', () => {
    expect(minimumInterestSeconds({ startTime: 0n, durationDays: 1n, interestAccrualStart: 10n * DAY }, [])).toBe(0n);
  });
});

describe('settlementInterestAt — #3169, the contract rule', () => {
  const loan = {
    startTime: 0n,
    durationDays: 30n,
    interestAccrualStart: 0n,
    principal: 1_000n * 10n ** 18n,
    interestRateBps: 500n,
    useFullTermInterest: false,
  };
  it('charges a sub-day hold by the second', () => {
    const held = 6n * 3_600n + 17n;
    expect(settlementInterestAt(loan, [], held)).toBe(proRataInterestSeconds(loan.principal, 500n, held));
    expect(settlementInterestAt(loan, [], held)).toBeGreaterThan(0n);
  });
  it('owes the whole term, exactly the whole-day figure, for a full-term loan settled early', () => {
    const full = { ...loan, useFullTermInterest: true };
    expect(settlementInterestAt(full, [], 3n * DAY)).toBe((loan.principal * 500n * 30n) / (365n * 10_000n));
  });
  it('accrues past the term by the second', () => {
    const full = { ...loan, useFullTermInterest: true };
    const at = 30n * DAY + 5n * 3_600n;
    expect(settlementInterestAt(full, [], at)).toBe(proRataInterestSeconds(loan.principal, 500n, at));
  });
});

describe('graceSecondsFromBuckets', () => {
  it('is the compile-time schedule for an empty set', () => {
    expect(graceSecondsFromBuckets([], 3n)).toBe(3_600n);
    expect(graceSecondsFromBuckets([], 30n)).toBe(3n * DAY);
    expect(graceSecondsFromBuckets([], 400n)).toBe(30n * DAY);
  });
  it('walks governance buckets like the contract, catch-all last', () => {
    const buckets = [
      { maxDurationDays: 10n, graceSeconds: 100n },
      { maxDurationDays: 0n, graceSeconds: 900n },
    ];
    expect(graceSecondsFromBuckets(buckets, 5n)).toBe(100n);
    expect(graceSecondsFromBuckets(buckets, 10n)).toBe(900n);
  });
  it('gives 6 hours under 7 days once the launch rows are set (#4423)', () => {
    const rows = [
      [7n, 21_600n], [30n, DAY], [90n, 3n * DAY], [180n, 7n * DAY], [365n, 14n * DAY], [0n, 30n * DAY],
    ].map(([maxDurationDays, graceSeconds]) => ({ maxDurationDays, graceSeconds }));
    expect(graceSecondsFromBuckets(rows, 1n)).toBe(21_600n);
    expect(graceSecondsFromBuckets(rows, 6n)).toBe(21_600n);
    expect(graceSecondsFromBuckets(rows, 7n)).toBe(DAY);
    expect(graceSecondsFromBuckets(rows, 400n)).toBe(30n * DAY);
  });
});

describe('describePauseCredit', () => {
  it('states the credit exactly, largest unit first, never rounded up', () => {
    expect(describePauseCredit(0n)).toBe('no time');
    expect(describePauseCredit(30n)).toBe('under a minute');
    expect(describePauseCredit(7_200n)).toBe('2 hours');
    expect(describePauseCredit(DAY + 60n)).toBe('1 day 1 minute');
    expect(describePauseCredit(2n * DAY + 3n * 3_600n + 120n)).toBe('2 days 3 hours 2 minutes');
  });
});

describe('pause log JSON', () => {
  it('round-trips, open end included', () => {
    expect(pauseLogFromJson(pauseLogToJson(LOG))).toEqual(LOG);
    expect(pauseLogFromJson([])).toEqual([]);
  });
  it('refuses a damaged log rather than reading it as fewer pauses', () => {
    expect(pauseLogFromJson(null)).toBeNull();
    expect(pauseLogFromJson([{ start: '1', end: '2' }])).toBeNull();
    expect(pauseLogFromJson([{ start: '5', end: '2', pausedBefore: '0' }])).toBeNull();
    // A running total that does not add up.
    const bad = pauseLogToJson(LOG);
    bad[1].pausedBefore = '1';
    expect(pauseLogFromJson(bad)).toBeNull();
    // Overlap.
    expect(
      pauseLogFromJson([
        { start: '10', end: '20', pausedBefore: '0' },
        { start: '15', end: '30', pausedBefore: '10' },
      ]),
    ).toBeNull();
  });
});

/** A viem-shaped revert: `walk` reaches a `ContractFunctionRevertedError`. */
function revertError(inner: Record<string, unknown>): Error {
  const err = new Error('reverted') as Error & { walk: (fn: (x: unknown) => boolean) => unknown };
  const node = { name: 'ContractFunctionRevertedError', ...inner };
  err.walk = (fn) => (fn(node) ? node : null);
  return err;
}

describe('readPauseLog', () => {
  const diamond = '0x0000000000000000000000000000000000000001' as const;

  it('pages the whole log at one block', async () => {
    const calls: { args: readonly bigint[]; blockNumber?: bigint }[] = [];
    const entries = Array.from({ length: 70 }, (_, i) => ({
      start: BigInt(i * 10),
      end: BigInt(i * 10 + 1),
      pausedBefore: BigInt(i),
    }));
    const client = {
      readContract: async (req: { args: readonly bigint[]; blockNumber?: bigint }) => {
        calls.push(req);
        const [from, count] = req.args;
        return [entries.slice(Number(from), Number(from + count)), BigInt(entries.length)];
      },
    } as unknown as PublicClient;
    const log = await readPauseLog({ client, diamond, blockNumber: 42n });
    expect(log).toHaveLength(70);
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.blockNumber === 42n)).toBe(true);
  });

  it('refuses, rather than truncates, a log longer than the caller allows', async () => {
    const calls: unknown[] = [];
    const client = {
      readContract: async (req: unknown) => {
        calls.push(req);
        return [[{ start: 1n, end: 2n, pausedBefore: 0n }], 5n];
      },
    } as unknown as PublicClient;
    const err = await readPauseLog({ client, diamond, pageSize: 4n, maxPages: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(PauseLogTooLongError);
    expect((err as PauseLogTooLongError).total).toBe(5n);
    expect(calls).toHaveLength(1);
  });

  it('reads a Diamond without the loan clock as never moving a deadline', async () => {
    const client = {
      readContract: async () => {
        throw revertError({ data: { errorName: 'FunctionDoesNotExist' } });
      },
    } as unknown as PublicClient;
    await expect(readPauseLog({ client, diamond })).resolves.toEqual([]);
    const rawClient = {
      readContract: async () => {
        throw revertError({ raw: '0xa9ad62f8' });
      },
    } as unknown as PublicClient;
    await expect(readPauseLog({ client: rawClient, diamond })).resolves.toEqual([]);
  });

  it('never reads a failed read as an empty log', async () => {
    const client = {
      readContract: async () => {
        throw new Error('fetch failed');
      },
    } as unknown as PublicClient;
    await expect(readPauseLog({ client, diamond })).rejects.toThrow('fetch failed');
    const otherRevert = {
      readContract: async () => {
        throw revertError({ data: { errorName: 'SomethingElse' } });
      },
    } as unknown as PublicClient;
    await expect(readPauseLog({ client: otherRevert, diamond })).rejects.toThrow();
  });
});

describe('late fee, #4110: the contract mirror', () => {
  const SCHEDULE = { firstDayBps: 100n, perDayBps: 50n, capBps: 500n };
  const M = 5_000_000n;

  it('charges nothing at or before the start', () => {
    expect(lateFeeBpsAt(M, M - 1n, SCHEDULE)).toBe(0n);
    expect(lateFeeBpsAt(M, M, SCHEDULE)).toBe(0n);
  });

  it('charges the first-day rate, then the per-day rate per whole day, up to the cap', () => {
    expect(lateFeeBpsAt(M, M + 1n, SCHEDULE)).toBe(100n);
    expect(lateFeeBpsAt(M, M + DAY - 1n, SCHEDULE)).toBe(100n);
    expect(lateFeeBpsAt(M, M + DAY, SCHEDULE)).toBe(150n);
    expect(lateFeeBpsAt(M, M + 8n * DAY, SCHEDULE)).toBe(500n);
    expect(lateFeeBpsAt(M, M + 40n * DAY, SCHEDULE)).toBe(500n);
  });
});
