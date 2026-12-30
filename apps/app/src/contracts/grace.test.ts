/** A new loan's grace is the one in force now; an open loan keeps its own. */
import { describe, expect, it } from 'vitest';
import type { PublicClient } from 'viem';
import { readLoanGraceSecondsLive, readOpeningGraceSecondsLive } from './preflights';

const diamondAddress = '0x00000000000000000000000000000000000000dd' as const;
const DAY = 86_400n;

function client(answers: Record<string, unknown>, seen: string[] = []) {
  return {
    readContract: async ({ functionName, args }: { functionName: string; args: unknown[] }) => {
      seen.push(`${functionName}(${args.map(String).join()})`);
      if (!(functionName in answers)) throw new Error('reverted');
      return answers[functionName];
    },
  } as unknown as PublicClient;
}

describe('grace windows', () => {
  it('takes the contract answer for a loan opened now', async () => {
    const seen: string[] = [];
    const publicClient = client({ getOpeningGrace: [2, 5n * DAY] }, seen);
    expect(await readOpeningGraceSecondsLive({ publicClient, diamondAddress, durationDays: 45 })).toBe(5n * DAY);
    expect(seen).toEqual(['getOpeningGrace(45)']);
  });

  it('walks the rows of the schedule the loan opened with', async () => {
    const seen: string[] = [];
    const rows = [
      { maxDurationDays: 60n, graceSeconds: 2n * DAY },
      { maxDurationDays: 0n, graceSeconds: 9n * DAY },
    ];
    const publicClient = client({ getGraceSchedule: rows }, seen);
    const read = (durationDays: bigint) =>
      readLoanGraceSecondsLive({ publicClient, diamondAddress, loan: { durationDays, graceSchedule: 3 } });
    expect(await read(45n)).toBe(2n * DAY);
    expect(await read(60n)).toBe(9n * DAY);
    expect(seen).toEqual(['getGraceSchedule(3)', 'getGraceSchedule(3)']);
  });

  it('knows the built-in schedule, and never guesses when a read fails', async () => {
    const loan = { durationDays: 30n, graceSchedule: 0 };
    expect(await readLoanGraceSecondsLive({ publicClient: client({}), diamondAddress, loan })).toBe(3n * DAY);
    await expect(
      readLoanGraceSecondsLive({ publicClient: client({}), diamondAddress, loan: { ...loan, graceSchedule: 1 } }),
    ).rejects.toThrow('reverted');
    await expect(
      readLoanGraceSecondsLive({
        publicClient: client({ getGraceSchedule: [] }),
        diamondAddress,
        loan: { ...loan, graceSchedule: 1 },
      }),
    ).rejects.toThrow();
  });
});
