import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { CHAIN_CLOCK_UNREAD, withChainDeadlines } from "./liveLoanRow";
import type { IndexedLoan } from "./indexer";

const DIAMOND = "0x00000000000000000000000000000000000000dd" as const;
const DAY = 86_400;
const START = 1_000_000;
const NOW = START + 40 * DAY;

/** Original due date, paused time, due date, grace end. */
const PLAIN = [
  START + 30 * DAY,
  0,
  START + 30 * DAY,
  START + 33 * DAY,
] as const;

const row = (over: Partial<IndexedLoan> = {}): IndexedLoan =>
  ({
    loanId: 1,
    status: "active",
    startTime: START,
    durationDays: 30,
    ...over,
  }) as IndexedLoan;

interface Chain {
  pauses?: { start: bigint; end: bigint; pausedBefore: bigint }[];
  fails?: boolean;
  /** What the contract answers for a loan; a missing one reverts. */
  dates?: Record<number, readonly [number, number, number, number]>;
}

function client(chain: Chain, reads: string[] = []): PublicClient {
  return {
    getBlock: async () => ({ number: 9n, timestamp: BigInt(NOW) }),
    readContract: async ({
      functionName,
      args,
      blockNumber,
    }: {
      functionName: string;
      args?: readonly bigint[];
      blockNumber?: bigint;
    }) => {
      reads.push(`${functionName}@${String(blockNumber)}`);
      if (chain.fails) throw new Error("rpc down");
      if (functionName === "getPauseIntervals") {
        return [chain.pauses ?? [], BigInt(chain.pauses?.length ?? 0)];
      }
      if (functionName === "getLoanDeadlines") {
        const d = (chain.dates ?? { 1: PLAIN })[Number(args![0])];
        if (d === undefined) throw new Error("reverted");
        return d.map(BigInt);
      }
      throw new Error(`unexpected read ${functionName}`);
    },
  } as unknown as PublicClient;
}

describe("withChainDeadlines (#2808)", () => {
  it("states the contract's own dates for each loan, all reads at one block", async () => {
    const reads: string[] = [];
    // Two loans of the same term, each held to the grace it opened with.
    const dates = {
      1: [START + 30 * DAY, 2 * DAY, START + 32 * DAY, START + 35 * DAY],
      2: [START + 30 * DAY, 2 * DAY, START + 32 * DAY, START + 39 * DAY],
    } as const;
    const rows = await withChainDeadlines(client({ dates }, reads), DIAMOND, [
      row(),
      row({ loanId: 2 }),
    ]);
    expect(rows[0].deadlines).toEqual({
      available: true,
      originalMaturity: START + 30 * DAY,
      pauseCredit: 2 * DAY,
      maturity: START + 32 * DAY,
      graceEnd: START + 35 * DAY,
      graceEndMayMove: false,
      pauseInForce: false,
      asOf: NOW,
    });
    expect(rows[1].deadlines).toMatchObject({ graceEnd: START + 39 * DAY });
    expect(reads.sort()).toEqual([
      "getLoanDeadlines@9",
      "getLoanDeadlines@9",
      "getPauseIntervals@9",
    ]);
  });

  it("leaves only the loan whose dates did not read undated", async () => {
    const rows = await withChainDeadlines(
      client({ dates: { 1: PLAIN } }),
      DIAMOND,
      [row(), row({ loanId: 2 })],
    );
    expect(rows[0].deadlines).toMatchObject({ available: true });
    expect(rows[1].deadlines).toEqual({
      available: false,
      reason: CHAIN_CLOCK_UNREAD,
    });
  });

  it("says a pause in force is still moving the dates", async () => {
    const pauses = [
      { start: BigInt(NOW - DAY), end: 2n ** 64n - 1n, pausedBefore: 0n },
    ];
    const [r] = await withChainDeadlines(client({ pauses }), DIAMOND, [row()]);
    expect(r.deadlines).toMatchObject({
      available: true,
      pauseInForce: true,
    });
  });

  it("states unknown, never the original date, when the clock does not read", async () => {
    const [r] = await withChainDeadlines(client({ fails: true }), DIAMOND, [
      row(),
    ]);
    expect(r.deadlines).toEqual({
      available: false,
      reason: CHAIN_CLOCK_UNREAD,
    });
  });

  it("leaves rows that are not active alone, and reads nothing for them", async () => {
    const reads: string[] = [];
    const rows = [row({ status: "repaid" })];
    expect(await withChainDeadlines(client({}, reads), DIAMOND, rows)).toEqual(
      rows,
    );
    expect(reads).toEqual([]);
  });
});
