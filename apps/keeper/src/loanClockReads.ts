/**
 * The keeper's reads of the loan clock for a partial liquidation (#2808,
 * #4110).
 *
 * A partial liquidation is open until the loan's EFFECTIVE grace end
 * (`RiskFacet` refuses one after it with `PartialAfterGrace`, #4096). Past the
 * effective due date the slice also pays the late fee on the principal it
 * retires, so the keeper must know that rate to size the slice. Every date
 * here is the contract's own: the deadlines come from
 * `LoanClockFacet.getLoanDeadlines` (the pause credit already applied), the
 * late fee start is moved by the total sequencer outage time between the due
 * date and the fee's moment, read from
 * `LoanClockFacet.getSequencerOutageBetween` exactly as
 * `LibLoanClock.lateFeeStart` reads it (#4404), and the rate is the schedule
 * `ConfigFacet.getLateFeeSchedule` reports. The arithmetic lives once, in
 * `@vaipakam/lib/loanClock`; this module only reads its inputs.
 */
import type { Address, PublicClient } from 'viem';
import { describeFailure } from '@vaipakam/lib/errorDescription';
import { lateFeeBpsAt, lateFeeStartAt } from '@vaipakam/lib/loanClock';

/** The reads, typed. */
export const LOAN_CLOCK_PARTIAL_ABI = [
  {
    type: 'function',
    name: 'getLoanDeadlines',
    stateMutability: 'view',
    inputs: [{ name: 'loanId', type: 'uint256' }],
    outputs: [
      { name: 'originalMaturity', type: 'uint256' },
      { name: 'pauseCredit', type: 'uint256' },
      { name: 'maturity', type: 'uint256' },
      { name: 'graceEnd', type: 'uint256' },
    ],
  },
  {
    type: 'function',
    name: 'getSequencerOutageBetween',
    stateMutability: 'view',
    inputs: [
      { name: 'from', type: 'uint256' },
      { name: 'to', type: 'uint256' },
    ],
    outputs: [{ name: 'total', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'getLateFeeSchedule',
    stateMutability: 'view',
    inputs: [],
    outputs: [
      { name: 'firstDayBps', type: 'uint256' },
      { name: 'perDayBps', type: 'uint256' },
      { name: 'capBps', type: 'uint256' },
    ],
  },
] as const;

/**
 * How far ahead of `now` the window is judged. The partial is sent a few
 * blocks after this read, and the late-fee rate only rises with time, so the
 * rate is taken at the later moment (a slice sized for the higher fee still
 * restores the health factor when it lands earlier), and a loan whose grace
 * end falls inside this margin is treated as past it.
 */
export const PARTIAL_WINDOW_LOOKAHEAD_SECONDS = 120n;

/** Where a loan stands for a partial liquidation, or why that is unknown. */
export type PartialWindow =
  | {
      known: true;
      /** `inTerm`: before the effective due date, no late fee.
       *  `lateInGrace`: past it but before the grace end; the slice pays
       *  `lateFeeBps` on the principal it retires.
       *  `pastGrace`: the contract refuses a partial. */
      phase: 'inTerm' | 'lateInGrace' | 'pastGrace';
      /** The late-fee rate the slice is sized for, in BPS of the principal
       *  it retires; 0 in term and past grace. */
      lateFeeBps: bigint;
    }
  | { known: false; reason: string };

/**
 * Reads the loan's effective deadlines and the late-fee schedule, places
 * `now` (plus the lookahead) among them, and past the due date reads the
 * sequencer outage total since it. Any read that fails leaves the answer
 * (and so the loan's late fee) unknown, and the caller skips the loan
 * for the tick rather than sizing against a date or a rate the chain may not
 * hold it to.
 */
export async function partialWindowOnLoanClock(
  client: PublicClient,
  diamond: Address,
  loanId: bigint,
  now: bigint,
): Promise<PartialWindow> {
  let deadlines: readonly [bigint, bigint, bigint, bigint];
  let schedule: readonly [bigint, bigint, bigint];
  try {
    [deadlines, schedule] = await Promise.all([
      client.readContract({
        address: diamond,
        abi: LOAN_CLOCK_PARTIAL_ABI,
        functionName: 'getLoanDeadlines',
        args: [loanId],
      }),
      client.readContract({ address: diamond, abi: LOAN_CLOCK_PARTIAL_ABI, functionName: 'getLateFeeSchedule' }),
    ]);
  } catch (err) {
    // A bounded description, never the message: a transport error carries
    // the RPC URL, and with it any key in that URL (Codex #2822 r2).
    return { known: false, reason: `loan clock unread: ${describeFailure(err)}` };
  }
  const [, , maturity, graceEnd] = deadlines;
  const at = now + PARTIAL_WINDOW_LOOKAHEAD_SECONDS;
  if (at > graceEnd) return { known: true, phase: 'pastGrace', lateFeeBps: 0n };
  if (at <= maturity) return { known: true, phase: 'inTerm', lateFeeBps: 0n };
  let outageTotal: bigint;
  try {
    outageTotal = await client.readContract({
      address: diamond,
      abi: LOAN_CLOCK_PARTIAL_ABI,
      functionName: 'getSequencerOutageBetween',
      args: [maturity, at],
    });
  } catch (err) {
    // The late fee is unknown without it: skip rather than guess (#4404).
    return { known: false, reason: `sequencer outage total unread: ${describeFailure(err)}` };
  }
  const start = lateFeeStartAt(maturity, outageTotal, at);
  const lateFeeBps = lateFeeBpsAt(start, at, {
    firstDayBps: schedule[0],
    perDayBps: schedule[1],
    capBps: schedule[2],
  });
  return { known: true, phase: 'lateInGrace', lateFeeBps };
}
