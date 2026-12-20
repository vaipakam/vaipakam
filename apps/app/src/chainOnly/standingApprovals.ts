/**
 * #4431 (Security, #4636 r3; #4730 for NFTs) — token approvals a step left standing because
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

/**
 * What was approved (#4730). An ERC-20 allowance, an NFT collection's
 * operator approval (`setApprovalForAll`), or one ERC-721 token's approval
 * (`approve(spender, tokenId)`). Each is read and removed by its own call.
 */
export type ApprovalWhat =
  | { kind: 'erc20' }
  | { kind: 'nftOperator' }
  | { kind: 'nftToken'; tokenId: bigint };

export type StandingApproval = {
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
} & ApprovalWhat;

let entries: readonly StandingApproval[] = [];
/** An approval without the record's number. */
export type ApprovalAt = {
  chainId: number;
  token: `0x${string}`;
  owner: `0x${string}`;
  spender: `0x${string}`;
} & ApprovalWhat;
/**
 * The token approvals each step has sent and not yet settled, by the step's
 * own object (`beginFlow`, Codex #4636 r10, r14). A step's approvals are
 * settled when its Diamond write succeeds (the approval did what it was for)
 * or when its own cleanup puts one back. Whatever is still open when the
 * figures are read again is recorded for the new screen at that moment
 * (`publishOpenFlowApprovals`), because a step begun before a read-again can
 * send nothing more, its cleanup included, and its own warning goes with the
 * old screen. That is one boundary for every step, whichever read, gate or
 * preflight it fails in afterwards.
 */
const openByFlow = new Map<object, ApprovalAt[]>();

/** One key per approval: who approved whom, for what (#4730). */
const keyOf = (a: ApprovalAt) =>
  `${a.chainId}:${a.kind}:${a.token.toLowerCase()}:${a.owner.toLowerCase()}:${a.spender.toLowerCase()}` +
  (a.kind === 'nftToken' ? `:${a.tokenId.toString()}` : '');

const sameApproval = (a: ApprovalAt, b: ApprovalAt) => keyOf(a) === keyOf(b);

/**
 * Called as soon as a step's approval is submitted: an ERC-20 approve with
 * a non-zero value, or an NFT operator or token approval (#4730).
 * `stale`: the figures were read again since the step began, so nothing is
 * left to publish it later and it is recorded now.
 */
export function noteFlowApproval(flow: object, a: ApprovalAt, stale: boolean): void {
  if (stale) {
    noteStandingApproval(a);
    return;
  }
  const list = openByFlow.get(flow) ?? [];
  list.push(a);
  openByFlow.set(flow, list);
}

/** The step's Diamond write succeeded: its approvals did what they were for. */
export function flowSettled(flow: object): void {
  openByFlow.delete(flow);
}

/** The step's own cleanup put this approval back. */
export function flowApprovalSettled(flow: object, a: ApprovalAt): void {
  const list = openByFlow.get(flow);
  if (!list) return;
  const rest = list.filter((x) => !sameApproval(x, a));
  if (rest.length === 0) openByFlow.delete(flow);
  else openByFlow.set(flow, rest);
}

/**
 * Called by the read-again, once per new generation: every step begun before
 * it is now refused at its next send, so each approval still open is recorded
 * as standing for the new screen, which reads it from the chain.
 */
export function publishOpenFlowApprovals(): void {
  const open = [...openByFlow.values()].flat();
  openByFlow.clear();
  for (const a of open) noteStandingApproval(a);
}
let nextId = 1;
const listeners = new Set<() => void>();

function changed(): void {
  for (const l of listeners) l();
}

/**
 * Records an approval a stopped cleanup left in force. One record per
 * approval: a later note replaces an earlier one with a new record, so the
 * notice reads that approval again.
 */
export function noteStandingApproval(a: ApprovalAt): void {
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

/**
 * The query key of the notice row's own read of one recorded approval.
 * It sits under the `standingApprovals` root on purpose: that root is in
 * the receipt floor (`RECEIPT_FLOOR_ROOTS`) and the per-block live set
 * (`LiveChainSync`), so a pending approval that settles, or one changed
 * from another tab or app, is read again instead of showing a stale
 * "still in force" or "cleared" state. Both the ERC-20 and the NFT rows
 * use this one builder, so neither can fall off that rail alone.
 */
export function standingApprovalQueryKey(a: StandingApproval): readonly ['standingApprovals', 'notice', string] {
  return ['standingApprovals', 'notice', standingApprovalKey(a)];
}
