// apps/keeper/src/payoutParts.ts
//
// What the withdrawal limit says of a due payout, and when the release step
// (`protectedAccount.ts`) tries it again. `OutflowLimitViewFacet.payoutWait`
// answers for the platform's line and the vault's own together: what a
// release would pay now, why no more, and when to look again.
//
// A payout that can be paid whole is sent at once. One the rooms cover only in
// part is paid that part, and then waits until the time the chain names for
// it: the rooms refill all the time, so a step that asked every run would send
// one tiny part a minute, each for the keeper's own gas. The time is kept per
// payout and never holds back a payout that can go out whole.

import { PastRunDeadline } from './batchRead';
import { shortErr } from './callErrors';
import { boundedCall } from './passReader';
import type { NoticeMarks } from './readyChanges';
import type { StepSender } from './stepSender';

/** The answer of `payoutWait(id)`, as far as the step uses it. */
export interface PayoutWait {
  /** Why nothing more can be paid now; 0 when nothing holds it. */
  reason: number;
  payNow: bigint;
  /** When to look again: the chain's own time, its last dates included. */
  nextAt: bigint;
}

/** The limit's reason for an asset with no vouched price. */
export const HELD_FOR_PRICE = 2;

/** What holds a payout, by the limit's reason (`LibOutflowRule.REASON_*`). */
const HELD_BY: Readonly<Record<number, string>> = {
  1: 'its size',
  [HELD_FOR_PRICE]: 'no vouched price',
  3: 'no price of the unit of account',
  4: "the vault's room",
  5: "all vaults' room",
  6: 'the NFT room',
  7: "the vault's room in token units",
  8: "all vaults' room in token units",
};

/** The label a payout the limit lets nothing out of waits under. */
export const heldLabel = (reason: number): string => `payout-held-by-the-withdrawal-limit: ${HELD_BY[reason] ?? `reason ${reason}`}`;

/** A read answer as a {@link PayoutWait}; null when it did not come back. */
export function payoutWaitOf(x: unknown): PayoutWait | null {
  if (!Array.isArray(x) || typeof x[1] !== 'bigint' || typeof x[3] !== 'bigint') return null;
  return { reason: Number(x[0]), payNow: x[1], nextAt: x[3] };
}

/** When each payout paid in part may be asked again. */
export class PayoutParts {
  private constructor(
    private readonly marks: NoticeMarks,
    private readonly sender: StepSender,
    private readonly held: ReadonlyMap<string, string> | null,
  ) {}

  /** Read the times on record for these payouts. */
  static async read(marks: NoticeMarks, ids: readonly bigint[], cutoff: number, sender: StepSender): Promise<PayoutParts> {
    try {
      return new PayoutParts(marks, sender, await boundedCall(cutoff, 'when each payout may be paid its next part', () => marks.told(ids.map(String))));
    } catch (err) {
      if (err instanceof PastRunDeadline) throw err;
      sender.noteUnread('release', `when each payout may be paid its next part (${shortErr(err)}); only whole payouts go out this run`);
      return new PayoutParts(marks, sender, null);
    }
  }

  /** Whether a part of this payout may go out now. While the times are
   *  unread it may not: a whole payout still does. */
  mayPayPart(id: bigint, now: bigint): boolean {
    if (this.held === null) return false;
    const at = this.held.get(String(id));
    return at === undefined || !/^\d+$/.test(at) || BigInt(at) <= now;
  }

  /** Keep the time the chain named after a part went out. Not bounded by the
   *  run's cutoff: a time not written means one more small part next run. */
  async keep(id: bigint, nextAt: bigint): Promise<void> {
    try {
      await this.marks.put(String(id), String(nextAt));
    } catch (err) {
      this.sender.noteUnread(`release:${id}`, `when its next part may go out was not written (${shortErr(err)})`);
    }
  }
}
