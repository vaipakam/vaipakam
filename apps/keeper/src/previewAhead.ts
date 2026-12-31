/**
 * Previews read several to a request, for a walk that takes its candidates one
 * at a time.
 *
 * The matcher's walks look at one pair after another and most pairs do not
 * clear, so one request per pair was the keeper's largest use of its
 * providers. Here the walk still takes, judges and sends in the same order;
 * only the reading changes: the first pair that needs a preview brings those
 * of the next pairs with it.
 *
 * Three rules keep the answers as good as single reads:
 *
 *   1. A preview speaks for the book at the moment it was read. Whatever may
 *      have changed the book (a send, landed or not) must
 *      {@link PreviewAhead.forget} what was read ahead, so the next pair is
 *      read again; and an answer older than {@link PREVIEW_MAX_AGE_MS} is not
 *      used either, for others change the book too.
 *   2. A pair taken earlier than the walk needed it was chosen under earlier
 *      rules, so {@link PreviewAhead.take} asks `live` again before handing it out.
 *   3. A pair the batch did not answer (the whole request refused, or that one
 *      call out of gas) is never a refusal: it is read again when its turn
 *      comes, and alone if it is still not answered, so batching cannot hide a
 *      pair.
 *
 * How many previews a node answers in one request differs from node to node
 * and with the pairs, so the size is learned: a request that left some
 * unanswered makes the next ones of this walk as small as what it answered.
 */

/** The most previews in a request. */
export const PREVIEWS_PER_REQUEST = 25;

/** The longest a preview read ahead may wait for its turn. */
export const PREVIEW_MAX_AGE_MS = 10_000;

export class PreviewAhead<T, R> {
  /** Items taken from the source ahead of the walk, in the walk's order. */
  private readonly ahead: T[] = [];
  /** Each with the time its own request was made. */
  private readonly answers = new Map<T, { readonly value: R; readonly readAt: number }>();

  constructor(
    private readonly source: Iterator<T>,
    private readonly live: (item: T) => boolean,
    /** One request for `items`; `undefined` where it gave no answer. Absent:
     *  nothing is read ahead. */
    private readonly readMany?: (items: readonly T[]) => Promise<readonly (R | undefined)[]>,
    private perRequest: number = PREVIEWS_PER_REQUEST,
    private readonly now: () => number = Date.now,
  ) {}

  /** The walk's next live item, or undefined at its end. */
  take(): T | undefined {
    for (;;) {
      const item = this.ahead.length > 0 ? this.ahead.shift() : this.pull();
      if (item === undefined || this.live(item)) return item;
      this.answers.delete(item);
    }
  }

  /** `item`'s preview, read with those of up to `max - 1` items after it, or
   *  undefined when it must be read alone. */
  async preview(item: T, max: number): Promise<R | undefined> {
    if (!this.isFresh(item)) {
      this.answers.delete(item);
      if (!this.readMany) return undefined;
      const size = Math.min(this.perRequest, max);
      while (this.ahead.length < size - 1) {
        const next = this.pull();
        if (next === undefined) break;
        this.ahead.push(next);
      }
      const items = [item, ...this.ahead.slice(0, Math.max(0, size - 1))];
      // One item is read the ordinary way.
      if (items.length === 1) return undefined;
      const readAt = this.now();
      const read = await this.readMany(items);
      let answered = 0;
      items.forEach((it, i) => {
        if (read[i] === undefined) return;
        this.answers.set(it, { value: read[i], readAt });
        answered += 1;
      });
      if (answered < items.length) this.perRequest = Math.max(1, answered || Math.floor(items.length / 2));
    }
    const answer = this.answers.get(item);
    this.answers.delete(item);
    return answer?.value;
  }

  /** Whether `item` has an answer young enough to use. A later request for
   *  other items makes this one no younger. */
  private isFresh(item: T): boolean {
    const answer = this.answers.get(item);
    return answer !== undefined && this.now() - answer.readAt <= PREVIEW_MAX_AGE_MS;
  }

  /** The book may have changed: nothing read so far is used. */
  forget(): void {
    this.answers.clear();
  }

  private pull(): T | undefined {
    const n = this.source.next();
    return n.done ? undefined : n.value;
  }
}
