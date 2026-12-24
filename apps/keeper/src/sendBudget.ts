/**
 * How many sends one chain's matcher run may still make.
 *
 * One budget is made per chain per run and every stage draws on it: the fresh
 * lane, the ordinary walk (single or bundled), the basket match, the
 * Auto-lend fills, the basket slot fills and the rolls. It counts SENDS, not
 * results: a transaction that reverts, or whose outcome is not known, costs
 * the keeper the same as one that lands. How many landed is a separate count,
 * kept by each stage for its own report.
 *
 * A slot is charged before the send (a queued bundle item when it is queued)
 * and given back only when it is known that nothing reached the network
 * ({@link knownUnsent}).
 */
import { isRevert } from '@vaipakam/lib/contractRevert';
import { isDefinitiveRejection } from './submissionQueue';

export class SendBudget {
  #used = 0;

  constructor(readonly max: number) {}

  /** Slots charged so far, queued items included. */
  get used(): number {
    return this.#used;
  }

  get left(): number {
    return Math.max(0, this.max - this.#used);
  }

  charge(n = 1): void {
    this.#used += n;
  }

  /** Gives back slots whose sends are known not to have gone out. */
  release(n = 1): void {
    this.#used = Math.max(0, this.#used - n);
  }
}

/** Whether a failed `writeContract` is known to have put nothing on the
 *  network: the call reverted while its gas was estimated, or the send was
 *  refused outright ({@link isDefinitiveRejection}). */
export function knownUnsent(err: unknown): boolean {
  return isRevert(err) || isDefinitiveRejection(err);
}
