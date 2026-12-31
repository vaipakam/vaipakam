/**
 * pairMemory.ts: the pairs the chain has just refused, so the matcher does not
 * ask about them again every minute.
 *
 * A refusal is kept for ONE READING of both sides (`OfferLite.rev`): as soon
 * as either offer changes, or an event names it, the pair is asked again. How
 * long it is kept beyond that depends on what refused it:
 *
 *   - something the two offers say (a rate, an amount, a term): KEEP_OFFERS_MS,
 *     by when the whole book is read again too;
 *   - something else that can change without either offer changing (a price, a
 *     balance, a limit, a wallet's standing): KEEP_OTHER_MS;
 *   - a refusal of the whole run, one the walks handle themselves, no answer,
 *     or a number this build does not know: not kept, asked again next run.
 *
 * A match can also be refused only when its send is prepared, after a preview
 * that allowed it. Nothing went out, and asking again next minute would end the
 * same way, so the pair is kept for KEEP_OTHER_MS; where the refusal names the
 * wallet it is about ({@link refusedSend}), so is every pair of that wallet. A
 * name in a revert is no proof: a match moves tokens, and a token's own revert
 * reaches the keeper unchanged. So the wallet counts only where the Diamond
 * itself, asked again, says it is flagged.
 *
 * SO A PAIR THAT CAN MATCH IS NEVER HELD BACK LONGER THAN THAT, and nothing is
 * sent on what is kept here: it only ever leaves a pair out. In this process's
 * memory only; a restart asks about every pair again.
 *
 * ONLY the matcher uses this (`test/offerBook.test.ts`).
 */

import type { Address } from 'viem';
import { isRevert } from '@vaipakam/lib/contractRevert';

/** Kept at most this long when the two offers themselves are the reason. */
export const KEEP_OFFERS_MS = 15 * 60_000;
/** Kept at most this long when anything else is. */
export const KEEP_OTHER_MS = 5 * 60_000;
/** The most refusals kept per network; past it, further ones are asked again. */
const MAX_KEPT = 200_000;

/** `LibOfferMatch.MatchError` by what can lift it, pinned by name in
 *  `test/pairMemory.test.ts`. */
export const FROM_THE_OFFERS: ReadonlySet<number> = new Set([
  1, 2, 3, 7, 8, 11, 12, 14, 16, 17, 22, 26, 32, 36,
]);
export const FROM_ELSEWHERE: ReadonlySet<number> = new Set([
  4, 5, 6, 9, 10, 13, 15, 23, 24, 28, 29, 31, 33, 34, 35, 37, 38, 39, 40,
]);

/** How long a pair's `previewMatch` refusal may be kept; 0 = not at all. */
export function matchRefusalKeepMs(code: number): number {
  if (FROM_THE_OFFERS.has(code)) return KEEP_OFFERS_MS;
  return FROM_ELSEWHERE.has(code) ? KEEP_OTHER_MS : 0;
}

/** `LibOfferMatch.IntentError` refusals of one request by one slot. The ones
 *  that end a slot or the pass are not here: the pass acts on them itself. */
export const INTENT_REFUSES_REQUEST: ReadonlySet<number> = new Set([
  11, 12, 13, 20, 25, 26, 27, 28, 31, 33, 34, 35, 36,
]);

/** The same for an Auto-lend slot's `previewIntent`. The slot's own figures
 *  are part of the key, so the match core's refusals keep their times. */
export function intentRefusalKeepMs(p: { intentError: number; matchError: number }): number {
  if (p.intentError !== 0) return INTENT_REFUSES_REQUEST.has(p.intentError) ? KEEP_OTHER_MS : 0;
  return matchRefusalKeepMs(p.matchError);
}

/** One kind of refusal on one network. */
export class RefusalMemory {
  private readonly kept = new Map<string, { stamp: string; until: number }>();

  /** Whether `key` was refused as it stands (`stamp`) and need not be asked. */
  holds(key: string, stamp: string, nowMs: number): boolean {
    const k = this.kept.get(key);
    return k !== undefined && k.stamp === stamp && nowMs < k.until;
  }

  note(key: string, stamp: string, keepMs: number, nowMs: number): void {
    if (keepMs <= 0) return;
    if (this.kept.size >= MAX_KEPT && !this.kept.has(key)) return;
    this.kept.set(key, { stamp, until: nowMs + keepMs });
  }

  /** Drops what no longer holds anything back. */
  prune(nowMs: number): void {
    for (const [key, { until }] of this.kept) if (until <= nowMs) this.kept.delete(key);
  }

  get size(): number {
    return this.kept.size;
  }
}

/** What a send that failed says when it was refused on the chain while it was
 *  being prepared: the wallet it is about, or null when it is about none.
 *  Undefined for any other failure, after which the send may be in flight.
 *
 *  A wallet the refusal names is given only when `flagged`, the Diamond's own
 *  answer, says so; no answer is no. */
export async function refusedSend(
  err: unknown,
  flagged: (who: Address) => Promise<boolean>,
): Promise<{ readonly refused: Address | null } | undefined> {
  if (!isRevert(err)) return undefined;
  const named = (err as { walk(fn: (x: unknown) => boolean): unknown }).walk(
    (x) => (x as { data?: { errorName?: string } } | null)?.data?.errorName === 'SanctionedAddress',
  ) as { data: { args?: readonly unknown[] } } | null;
  const wallet = named?.data.args?.[0];
  if (typeof wallet !== 'string') return { refused: null };
  const sure = await flagged(wallet as Address).catch(() => false);
  return { refused: sure ? (wallet as Address) : null };
}

/** The wallets a refused send was about. */
export class RefusedWallets {
  private readonly kept = new RefusalMemory();

  has(who: Address, nowMs: number): boolean {
    return this.kept.holds(who.toLowerCase(), '', nowMs);
  }

  note(who: Address, nowMs: number): void {
    this.kept.note(who.toLowerCase(), '', KEEP_OTHER_MS, nowMs);
  }

  prune(nowMs: number): void {
    this.kept.prune(nowMs);
  }
}

export interface NetworkMemory {
  readonly diamond: string;
  readonly wallets: RefusedWallets;
  readonly pairs: RefusalMemory;
  readonly slots: RefusalMemory;
}

const memories = new Map<number, NetworkMemory>();

/** The network's refusals, pruned for a new run. A new Diamond starts over. */
export function refusalsOf(chainId: number, diamond: string, nowMs: number): NetworkMemory {
  let m = memories.get(chainId);
  if (m === undefined || m.diamond !== diamond.toLowerCase()) {
    m = { diamond: diamond.toLowerCase(), wallets: new RefusedWallets(), pairs: new RefusalMemory(), slots: new RefusalMemory() };
    memories.set(chainId, m);
  }
  m.wallets.prune(nowMs);
  m.pairs.prune(nowMs);
  m.slots.prune(nowMs);
  return m;
}

/** Forget everything (tests). */
export function resetRefusals(): void {
  memories.clear();
}
