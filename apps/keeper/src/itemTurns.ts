/**
 * Turns: how a pass that works a list in an order of its own keeps some items
 * from holding the others back.
 *
 * A pass that always starts at the same end of its list (the oldest request,
 * the lowest health factor) and does only part of it in a run gives an item
 * that never finishes the front of every run, and what is behind it no turn
 * at all. The rule here is one for every such pass: the pass's order stands
 * for the items it has not tried lately; an item it tried and that is still
 * on the list goes after them, the least recently tried first. Nothing is
 * dropped, and an item is tried again as soon as the others have had their
 * turn.
 *
 * That is enough where the pass's order is by age: what waits moves to the
 * front. Where it is by urgency, items that keep arriving, or that leave the
 * list and come back as new, could stay ahead of one that waits for good. Such
 * a pass uses {@link ItemTurns.alternate}: every second attempt goes to the
 * item that has waited longest, which bounds every wait.
 *
 * The record is in memory, by pass, network and Diamond: a restart forgets it,
 * which costs one round in the pass's own order. An item is remembered for as
 * long as it stays on the list, however long the others' turns take, and is
 * forgotten once it has been off it for longer than the pass can take to look
 * at it again ({@link turnMemoryMs}), so the record holds little more than the
 * list did.
 */

/** How often a pass looks at one item: it runs every `everyMs`, and each run
 *  sees one of `windows` parts of the whole list, in rotation. */
export interface TurnRound {
  everyMs: number;
  windows: number;
}

/** What {@link turnMemoryMs} keeps beyond the rounds, for runs that start late. */
export const TURN_MEMORY_MARGIN_MS = 60 * 60 * 1000;

/** How long an item is remembered after it was last on the list: two full
 *  rounds, so one round missed (a failed read, a list whose windows moved)
 *  forgets nothing, and the margin. */
export function turnMemoryMs({ everyMs, windows }: TurnRound): number {
  return 2 * everyMs * Math.max(1, windows) + TURN_MEMORY_MARGIN_MS;
}

interface Turn {
  tried: boolean;
  /** Its last try or, untried, when it was first seen. */
  waitingFrom: number;
  seenAt: number;
}

export class ItemTurns {
  private readonly turns = new Map<string, Turn>();
  /** Attempts made: {@link alternate} takes the longest wait after an odd count. */
  private attempts = 0;

  /** `memoryMs`: how long an item off the list is remembered. */
  constructor(public memoryMs: number = TURN_MEMORY_MARGIN_MS) {}

  /** `items` (already in the pass's order) in the order to work them now. */
  order<T>(items: readonly T[], idOf: (item: T) => string, nowMs: number = Date.now()): T[] {
    return this.urgentFirst(this.see(items, idOf, nowMs)).map((x) => x.item);
  }

  /**
   * As {@link order}, but every second attempt goes to the item that has waited
   * longest since its last try or, untried, since it was first seen. Items that
   * have waited alike keep the pass's order. The count runs on between runs, so
   * a pass that makes one attempt a run alternates too.
   */
  alternate<T>(items: readonly T[], idOf: (item: T) => string, nowMs: number = Date.now()): T[] {
    const seen = this.see(items, idOf, nowMs);
    const urgent = this.urgentFirst(seen);
    const longest = [...seen].sort((a, b) => a.turn.waitingFrom - b.turn.waitingFrom);
    const sides = this.attempts % 2 === 0 ? [urgent, longest] : [longest, urgent];
    const next = [0, 0];
    const out = new Set<{ item: T; turn: Turn }>();
    for (let side = 0; out.size < seen.length; side = 1 - side) {
      while (out.has(sides[side][next[side]])) next[side] += 1;
      out.add(sides[side][next[side]]);
    }
    return [...out].map((x) => x.item);
  }

  /** The items with their turns, those long off the list forgotten. */
  private see<T>(items: readonly T[], idOf: (item: T) => string, nowMs: number): { item: T; turn: Turn }[] {
    for (const [id, t] of this.turns) if (nowMs - t.seenAt >= this.memoryMs) this.turns.delete(id);
    return items.map((item) => {
      const id = idOf(item);
      let turn = this.turns.get(id);
      if (turn === undefined) this.turns.set(id, (turn = { tried: false, waitingFrom: nowMs, seenAt: nowMs }));
      turn.seenAt = nowMs;
      return { item, turn };
    });
  }

  private urgentFirst<T>(seen: readonly { item: T; turn: Turn }[]): { item: T; turn: Turn }[] {
    // Stable: items tried in one millisecond keep the pass's order.
    const again = seen.filter((x) => x.turn.tried).sort((a, b) => a.turn.waitingFrom - b.turn.waitingFrom);
    return [...seen.filter((x) => !x.turn.tried), ...again];
  }

  /** The item had its turn. */
  tried(id: string, nowMs: number = Date.now()): void {
    this.attempts += 1;
    this.turns.set(id, { tried: true, waitingFrom: nowMs, seenAt: nowMs });
  }

  /** The item is finished: if it comes back it is new. */
  done(id: string): void {
    this.turns.delete(id);
  }
}

const kept = new Map<string, ItemTurns>();

/** The turns of `pass` on one network's Diamond, kept between its runs. The
 *  pass states its `round` as it stands this run: the windows change with the
 *  list. */
export function turnsOf(pass: string, chainId: number, diamond: string, round: TurnRound): ItemTurns {
  const key = `${pass}:${chainId}:${diamond.toLowerCase()}`;
  let t = kept.get(key);
  if (!t) kept.set(key, (t = new ItemTurns()));
  t.memoryMs = turnMemoryMs(round);
  return t;
}

/** Forget every pass's turns (tests). */
export function forgetTurns(): void {
  kept.clear();
}
