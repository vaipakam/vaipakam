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
  chainId: number;
  token: `0x${string}`;
  owner: `0x${string}`;
  spender: `0x${string}`;
}

let entries: readonly StandingApproval[] = [];
const listeners = new Set<() => void>();

const keyOf = (a: StandingApproval) =>
  `${a.chainId}:${a.token.toLowerCase()}:${a.owner.toLowerCase()}:${a.spender.toLowerCase()}`;

function changed(): void {
  for (const l of listeners) l();
}

/** Records an approval a stopped cleanup left in force (once per key). */
export function noteStandingApproval(a: StandingApproval): void {
  if (entries.some((e) => keyOf(e) === keyOf(a))) return;
  entries = [...entries, a];
  changed();
}

/** Drops the record: the approval was removed, read as zero, or kept by the user. */
export function clearStandingApproval(a: StandingApproval): void {
  const k = keyOf(a);
  const next = entries.filter((e) => keyOf(e) !== k);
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

export { keyOf as standingApprovalKey };
