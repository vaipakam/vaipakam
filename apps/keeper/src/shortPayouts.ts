// apps/keeper/src/shortPayouts.ts
//
// A due payout the chain refuses because too little would arrive
// (`TokenDeliveryShort`): the token delivers less than is sent, and the owner
// named a least that has to arrive. Nothing moves, and the row stays queued.
// Such a refusal is final until the owner acts: only cancelling the payout and
// asking again can accept a smaller amount. So the release step
// (`protectedAccount.ts`) records it here, tries the row no more, and tells
// the owner once.
//
// A record is bound to the row as it stood ({@link rowKey}): a payout whose
// row has changed since (a part of it was paid) is tried again.

import { isAddress, type Address } from 'viem';
import { delivered, worthRetrying } from './alertDelivery';
import { PastRunDeadline } from './batchRead';
import { shortErr } from './callErrors';
import { boundedCall } from './passReader';
import { describeAsset, managerOf, sendOne, type TelegramStepDeps } from './protectedTelegram';
import type { NoticeMarks } from './readyChanges';
import type { StepSender } from './stepSender';

/** The refusal of a payout that would arrive short. */
export const SHORT_REFUSAL = 'TokenDeliveryShort';

/** What a queued row has to say for a record to be about it. */
export interface PayoutRow {
  user: Address;
  recipient: Address;
  asset: Address;
  amount: bigint;
  releaseAt: bigint;
}

/** One recorded short payout: the least that has to arrive, and what would. */
export interface ShortPayout {
  row: string;
  least: bigint;
  arrives: bigint;
  told: boolean;
}

const rowKey = (p: PayoutRow): string => [p.user, p.recipient, p.asset, p.amount, p.releaseAt].map((x) => String(x).toLowerCase()).join(':');

const encode = (s: ShortPayout): string => JSON.stringify({ row: s.row, least: String(s.least), arrives: String(s.arrives), told: s.told });

/** A stored record; null when it is not one, and then the row is tried. */
function decode(tag: string | undefined): ShortPayout | null {
  if (tag === undefined) return null;
  try {
    const x = JSON.parse(tag) as { row?: unknown; least?: unknown; arrives?: unknown; told?: unknown };
    if (typeof x.row !== 'string' || typeof x.least !== 'string' || typeof x.arrives !== 'string') return null;
    return { row: x.row, least: BigInt(x.least), arrives: BigInt(x.arrives), told: x.told === true };
  } catch {
    return null;
  }
}

/** The figures of a short refusal; null for any other refusal. */
export function shortFigures(refusal: StepSender['refusal']): { least: bigint; arrives: bigint } | null {
  if (refusal === null || refusal.name !== SHORT_REFUSAL) return null;
  const [token, least, arrives] = refusal.args;
  if (typeof token !== 'string' || !isAddress(token, { strict: false }) || typeof least !== 'bigint' || typeof arrives !== 'bigint') return null;
  return { least, arrives };
}

/** The short payouts among one page's rows. */
export class ShortPayouts {
  private constructor(
    private readonly marks: NoticeMarks,
    private readonly cutoff: number,
    private readonly sender: StepSender,
    private readonly held: ReadonlyMap<string, string> | null,
  ) {}

  /** Read the records of these payouts. When they cannot be read, every row is
   *  tried as before and nothing is recorded or told: a second notice would be
   *  worse than one more simulation that sends nothing. */
  static async read(marks: NoticeMarks, ids: readonly bigint[], cutoff: number, sender: StepSender): Promise<ShortPayouts> {
    try {
      const held = await boundedCall(cutoff, 'the short payouts on record', () => marks.told(ids.map(String)));
      return new ShortPayouts(marks, cutoff, sender, held);
    } catch (err) {
      if (err instanceof PastRunDeadline) throw err;
      sender.noteUnread('release', `which payouts were refused for a short arrival (${shortErr(err)}); none is recorded or told this run`);
      return new ShortPayouts(marks, cutoff, sender, null);
    }
  }

  /** The record that holds this row back, or null. */
  of(id: bigint, p: PayoutRow): ShortPayout | null {
    const s = decode(this.held?.get(String(id)));
    return s !== null && s.row === rowKey(p) ? s : null;
  }

  /** Record a refusal just met; null when it was not one, or records are
   *  unread this run. */
  async note(id: bigint, p: PayoutRow): Promise<ShortPayout | null> {
    const f = shortFigures(this.sender.refusal);
    if (f === null || this.held === null) return null;
    const s: ShortPayout = { row: rowKey(p), ...f, told: false };
    return (await this.put(id, s)) ? s : null;
  }

  /**
   * Tell the owner of a recorded payout, once. A notice that did not go out
   * but may on another try is left for the next run; one no channel can take
   * (the owner has none) counts as told, as every owner notice does.
   */
  async tell(d: TelegramStepDeps, id: bigint, p: PayoutRow, s: ShortPayout): Promise<'told' | 'no-channel' | 'later'> {
    const account = p.user.toLowerCase() as Address;
    const manager = await managerOf(d, this.cutoff, account);
    if (manager === null) {
      this.sender.noteUnread(`release:${id}`, "its account's owner, to tell them it would arrive short");
      return 'later';
    }
    let sub;
    try {
      sub = await boundedCall(this.cutoff, 'the subscription', () => d.store.subscriber(d.chainId, manager));
    } catch (err) {
      if (err instanceof PastRunDeadline) throw err;
      this.sender.noteUnread(`release:${id}`, `the owner's subscription (${shortErr(err)})`);
      return 'later';
    }
    const words = (amount: bigint) => describeAsset(d, ERC20_KIND, p.asset, 0n, amount);
    const outcome = await sendOne(d, account, manager, sub, {
      kind: 'payoutShort',
      least: await words(s.least),
      arrives: await words(s.arrives),
      recipient: p.recipient,
    }, null);
    if (!delivered(outcome) && worthRetrying(outcome)) return 'later';
    await this.put(id, { ...s, told: true });
    return delivered(outcome) ? 'told' : 'no-channel';
  }

  /** Not bounded by the run's cutoff: an unwritten record repeats a notice. */
  private async put(id: bigint, s: ShortPayout): Promise<boolean> {
    try {
      await this.marks.put(String(id), encode(s));
      return true;
    } catch (err) {
      this.sender.noteUnread(`release:${id}`, `the record that it would arrive short was not written (${shortErr(err)})`);
      return false;
    }
  }
}

/** The payout kind of a token amount: only that can arrive short. */
const ERC20_KIND = 0;
