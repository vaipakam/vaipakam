import { describe, expect, it } from 'vitest';
import type { PublicClient } from 'viem';
import { PARTIAL_WINDOW_LOOKAHEAD_SECONDS, partialWindowOnLoanClock } from '../src/loanClockReads';
import { computeOptimalPartialFractionBps, partialSwapEfficiencyBps } from '../src/keeper';

const DIAMOND = '0x0000000000000000000000000000000000000d1a' as const;
const DAY = 86_400n;
const MATURITY = 10_000_000n;
const GRACE_END = MATURITY + 3n * DAY;
const SCHEDULE = [100n, 50n, 500n] as const;
const AHEAD = PARTIAL_WINDOW_LOOKAHEAD_SECONDS;

function client(opts: { outageTotal?: bigint; fail?: string; calls?: string[] } = {}): PublicClient {
  return {
    readContract: async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
      opts.calls?.push(functionName);
      if (functionName === opts.fail) throw new Error('rpc https://node.example/KEY down');
      switch (functionName) {
        case 'getLoanDeadlines':
          expect(args).toEqual([7n]);
          return [MATURITY - 100n, 100n, MATURITY, GRACE_END];
        case 'getSequencerOutageBetween':
          // From the effective due date to the moment the fee is priced.
          expect((args as readonly bigint[])[0]).toBe(MATURITY);
          return opts.outageTotal ?? 0n;
        case 'getLateFeeSchedule':
          return SCHEDULE;
        default:
          throw new Error(`unexpected ${functionName}`);
      }
    },
  } as unknown as PublicClient;
}

describe('partialWindowOnLoanClock (#4110)', () => {
  it('is in term, with no late fee, before the effective due date', async () => {
    expect(await partialWindowOnLoanClock(client(), DIAMOND, 7n, MATURITY - AHEAD)).toEqual({
      known: true,
      phase: 'inTerm',
      lateFeeBps: 0n,
    });
  });

  it('is late in grace past the due date, with the rate the slice will pay', async () => {
    expect(await partialWindowOnLoanClock(client(), DIAMOND, 7n, MATURITY + 10n)).toEqual({
      known: true,
      phase: 'lateInGrace',
      lateFeeBps: 100n,
    });
    expect(await partialWindowOnLoanClock(client(), DIAMOND, 7n, MATURITY + 2n * DAY)).toEqual({
      known: true,
      phase: 'lateInGrace',
      lateFeeBps: 200n,
    });
  });

  it('prices the rate at the lookahead, the higher of the two moments', async () => {
    // One second short of a whole late day now; past it at send time.
    const now = MATURITY + DAY - AHEAD;
    expect(await partialWindowOnLoanClock(client(), DIAMOND, 7n, now)).toMatchObject({ lateFeeBps: 150n });
  });

  it('starts the late fee after every sequencer outage past the due date (#4404)', async () => {
    // Two days past due at send time, one of them (in total, over however
    // many windows) inside an outage: the rate is that of one whole late day
    // (150), not two (200).
    const r = await partialWindowOnLoanClock(client({ outageTotal: DAY }), DIAMOND, 7n, MATURITY + 2n * DAY - AHEAD);
    expect(r).toEqual({ known: true, phase: 'lateInGrace', lateFeeBps: 150n });
  });

  it('does not read the outage total while the loan is in term', async () => {
    const calls: string[] = [];
    await partialWindowOnLoanClock(client({ calls }), DIAMOND, 7n, MATURITY - AHEAD);
    expect(calls).not.toContain('getSequencerOutageBetween');
  });

  it('is unknown, without the RPC URL, when the outage total does not read (#4404)', async () => {
    const r = await partialWindowOnLoanClock(client({ fail: 'getSequencerOutageBetween' }), DIAMOND, 7n, MATURITY + 10n);
    expect(r.known).toBe(false);
    if (!r.known) {
      expect(r.reason).toMatch(/^sequencer outage total unread: /);
      expect(r.reason).not.toContain('node.example');
      expect(r.reason).not.toContain('KEY');
    }
  });

  it('is past grace once the lookahead passes the grace end', async () => {
    expect(await partialWindowOnLoanClock(client(), DIAMOND, 7n, GRACE_END - AHEAD + 1n)).toEqual({
      known: true,
      phase: 'pastGrace',
      lateFeeBps: 0n,
    });
    expect(await partialWindowOnLoanClock(client(), DIAMOND, 7n, GRACE_END - AHEAD)).toMatchObject({
      phase: 'lateInGrace',
    });
  });

  it.each(['getLoanDeadlines', 'getLateFeeSchedule'])(
    'is unknown, without the RPC URL, when %s does not read',
    async (fail) => {
      const r = await partialWindowOnLoanClock(client({ fail }), DIAMOND, 7n, MATURITY);
      expect(r.known).toBe(false);
      if (!r.known) {
        expect(r.reason).toMatch(/^loan clock unread: /);
        expect(r.reason).not.toContain('node.example');
        expect(r.reason).not.toContain('KEY');
      }
    },
  );
});

describe('partialSwapEfficiencyBps (#4110)', () => {
  it('is the in-term figure when no late fee applies', () => {
    expect(partialSwapEfficiencyBps(0n)).toBe(9_500);
  });

  it('falls as the late fee rises, about 9_070 at the 5% cap', () => {
    expect(partialSwapEfficiencyBps(100n)).toBe(9_410);
    expect(partialSwapEfficiencyBps(500n)).toBe(9_069);
  });

  it('sizes a larger slice past the due date for the same health factor', () => {
    const hf = (10n ** 18n * 9_800n) / 10_000n;
    const inTerm = computeOptimalPartialFractionBps(hf, 8_500n);
    const late = computeOptimalPartialFractionBps(hf, 8_500n, undefined, partialSwapEfficiencyBps(500n));
    expect(late).toBeGreaterThan(inTerm);
  });
});
