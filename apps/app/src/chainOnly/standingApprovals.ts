/**
 * #4431 (Security, #4636 r3) — token approvals a step left standing because
 * the generation fence stopped its cleanup.
 *
 * A step that approved a token and then had to put the approval back
 * (an unwind or a restore) is refused at that send if the figures were
 * read again meanwhile: the step belongs to the old screens. The approval
 * it wrote is then still in force. This list records where it is, so the
 * new screen can read it from the chain and offer its removal as a step
 * of its own (`StandingApprovalNotice`). Nothing here holds an amount: the
 * notice reads it.
 */

export interface StandingApproval {
  /**
   * This record's own number (Codex #4636 r5). A later record for the same
   * approval gets a new one, so its notice reads the chain afresh and never
   * takes an earlier record's cached answer, and a step begun on an earlier
   * record never drops a later one.
   */
  id: number;
  chainId: number;
  token: `0x${string}`;
  owner: `0x${string}`;
  spender: `0x${string}`;
}

let entries: readonly StandingApproval[] = [];
/**
 * The token approvals each step has sent, by the step's own object
 * (`beginFlow`, Codex #4636 r10). Weak, so a step that ends is forgotten;
 * a step refused at a later send by the read-again fence has them recorded
 * (`flowRefused`), since its own warning went with the old screen.
 */
const writtenByFlow = new WeakMap<object, Array<Omit<StandingApproval, 'id'>>>();

/** Called as soon as a step's approve is submitted with a non-zero value. */
export function noteFlowApproval(flow: object, a: Omit<StandingApproval, 'id'>): void {
  const list = writtenByFlow.get(flow) ?? [];
  list.push(a);
  writtenByFlow.set(flow, list);
}

/** Called when the fence refuses a step: its approvals are recorded as standing. */
export function flowRefused(flow: object): void {
  const list = writtenByFlow.get(flow);
  if (!list) return;
  writtenByFlow.delete(flow);
  for (const a of list) noteStandingApproval(a);
}
let nextId = 1;
const listeners = new Set<() => void>();

const keyOf = (a: StandingApproval) =>
  `${a.chainId}:${a.token.toLowerCase()}:${a.owner.toLowerCase()}:${a.spender.toLowerCase()}`;

function changed(): void {
  for (const l of listeners) l();
}

/**
 * Records an approval a stopped cleanup left in force. One record per
 * approval: a later note replaces an earlier one with a new record, so the
 * notice reads that approval again.
 */
export function noteStandingApproval(a: Omit<StandingApproval, 'id'>): void {
  const record: StandingApproval = { ...a, id: nextId++ };
  const k = keyOf(record);
  entries = [...entries.filter((e) => keyOf(e) !== k), record];
  changed();
}

/**
 * Drops this record: the approval was removed, or the user kept or
 * dismissed it. A reading alone never drops it (Codex #4636 r6). A later record for the same approval stays.
 */
export function clearStandingApproval(a: StandingApproval): void {
  const next = entries.filter((e) => e.id !== a.id);
  if (next.length === entries.length) return;
  entries = next;
  changed();
}

/** For `useSyncExternalStore`. */
export function standingApprovals(): readonly StandingApproval[] {
  return entries;
}

export function subscribeStandingApprovals(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** One record's key: the approval plus the record's own number. */
export function standingApprovalKey(a: StandingApproval): string {
  return `${keyOf(a)}#${a.id}`;
}
