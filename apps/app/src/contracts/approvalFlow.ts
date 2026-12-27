/**
 * The one owner of a step's spending approvals.
 *
 * A step that approves and then sends can stop in between: a signature
 * declined, a late check refusing, the transaction reverting. What it approved
 * must then not stay behind unsaid. So approvals belong to the STEP, not to the
 * screen that ran it:
 *
 *  - every approve helper (`ensureAllowance`, `ensureNftApproval`,
 *    `ensureNftTokenApproval`) records on the flow, by itself, how to put back
 *    what it changed;
 *  - those helpers take an {@link ApprovalFlow}, and only
 *    {@link withApprovals} makes one, so a screen that approves outside the
 *    wrapper doesn't compile;
 *  - `withApprovals` ends every flow, whichever way the step left.
 *
 * The rule at the end:
 *
 *   sent and ran                      the approvals did their job; they stand.
 *   not sent, declined, or reverted   each is put back to what it was before.
 *   sent, outcome unknown             left as they are, and said: the
 *                                     transaction may still need them.
 *   a put-back that failed            said: the approval still stands.
 *
 * If the tab closes before the end, nothing can run; the Approvals list reads
 * the chain and shows what stands.
 */
import type { Dispatch, SetStateAction } from 'react';
import type { PublicClient } from 'viem';
import { beginFlow, type ReadGeneration } from '../chainOnly/walletReads';
import { copy } from '../content/copy';

/** A step that may approve. Made only by {@link withApprovals}. */
export type ApprovalFlow = ReadGeneration & { readonly __approvalFlow: true };

/** One approval a step asked for, as the helper that sent it records it. */
export interface HeldApproval {
  /** Whether this step has changed the approval on chain, as far as known. */
  changed: () => boolean;
  /** Puts it back. True when it is back, or was never this step's to restore;
   *  false when it could not be established. Never throws. */
  putBack: () => Promise<boolean>;
  /** The latest block an approve of this record mined in, or null. */
  lastMinedBlock: () => bigint | null;
}

export type ApprovalsEnd =
  /** Nothing to put back. */
  | 'none'
  /** The step's transaction ran: its approvals did their job. */
  | 'used'
  /** Every approval is what it was before the step. */
  | 'putBack'
  /** The transaction's outcome is unknown: the approvals were left. */
  | 'unconfirmed'
  /** At least one put-back failed: an approval may still stand. */
  | 'left';

interface Ledger {
  /** Approvals no successful transaction has used yet. */
  open: HeldApproval[];
  /** Approvals a successful transaction followed. */
  used: HeldApproval[];
  /** A transaction submitted and not settled. */
  sent: { hash: `0x${string}`; publicClient: PublicClient } | null;
  /** What must still hold before each of the step's wallet prompts. */
  check: (() => Promise<void>) | null;
  /** What that check last refused with. */
  refusedWith: unknown;
}

const ledgers = new WeakMap<object, Ledger>();

/** Sets what must still hold before each of the step's wallet prompts: every
 *  approve helper, signature helper and Diamond write asks it by itself. */
export function setStepCheck(flow: ApprovalFlow, check: () => Promise<void>): void {
  const l = ledgers.get(flow);
  if (l) l.check = check;
}

/** The opening is sent: what the step still does completes it, so the checks
 *  for sending it are no longer asked. */
export function endStepCheck(flow: ApprovalFlow): void {
  const l = ledgers.get(flow);
  if (l) l.check = null;
}

/** Asks the step's check, right before a wallet prompt. Throws its refusal;
 *  does nothing for a step that set none. */
export async function runStepCheck(flow: object): Promise<void> {
  const l = ledgers.get(flow);
  if (!l?.check) return;
  try {
    await l.check();
  } catch (err) {
    l.refusedWith = err;
    throw err;
  }
}

/** Whether `err` is the step's own check refusing, so nothing was sent. */
export function isStepRefusal(flow: object, err: unknown): boolean {
  return err != null && ledgers.get(flow)?.refusedWith === err;
}

/** Records an approval on its step, before its first prompt. */
export function holdApproval(flow: ApprovalFlow, a: HeldApproval): void {
  ledgers.get(flow)?.open.push(a);
}

/** The step's transaction has a hash: its outcome is unknown until settled. */
export function flowSubmitted(flow: object, publicClient: PublicClient, hash: `0x${string}`): void {
  const l = ledgers.get(flow);
  if (l) l.sent = { hash, publicClient };
}

/** The step's transaction is established not to have run (reverted, or
 *  cancelled or replaced in the wallet). */
export function flowNotRun(flow: object): void {
  const l = ledgers.get(flow);
  if (l) l.sent = null;
}

/**
 * The step reached what it approved for: its transaction ran, or its order was
 * signed, or the approval was itself what the user asked for. Its approvals
 * stand.
 */
export function approvalsUsed(flow: object): void {
  const l = ledgers.get(flow);
  if (!l) return;
  l.sent = null;
  l.used.push(...l.open.splice(0));
}

/**
 * For a best-effort batch: its transaction ran and is established to have done
 * nothing, so its approvals were not used after all and the end puts them back.
 * That settles the transaction too: the end doesn't ask for its receipt again,
 * which would say only that it ran.
 */
export function approvalsUnused(flow: ApprovalFlow): void {
  const l = ledgers.get(flow);
  if (!l) return;
  l.sent = null;
  l.open.unshift(...l.used.splice(0));
}

/** The latest block any approve of this step mined in: a later allowance read
 *  must come from a node that has reached it. */
export function lastApprovalBlock(flow: ApprovalFlow): bigint | null {
  const l = ledgers.get(flow);
  let max: bigint | null = null;
  for (const a of l ? [...l.used, ...l.open] : []) {
    const b = a.lastMinedBlock();
    if (b !== null && (max === null || b > max)) max = b;
  }
  return max;
}

/** What a transaction whose result never arrived did, asked once more. */
async function sentOutcome(sent: NonNullable<Ledger['sent']>): Promise<'ran' | 'notRun' | 'unknown'> {
  try {
    const r = await sent.publicClient.getTransactionReceipt({ hash: sent.hash });
    return r.status === 'success' ? 'ran' : 'notRun';
  } catch {
    return 'unknown';
  }
}

/**
 * Ends the step's approvals by the rule above. `withApprovals` calls it for
 * every step; a step that reports what is left calls it earlier itself, and
 * the wrapper then finds nothing to do. `onStart` runs when there is something
 * to settle, `onPutBack` before the first wallet prompt a put-back needs.
 */
export async function endApprovals(
  flow: ApprovalFlow,
  on: { onStart?: () => void; onPutBack?: () => void } = {},
): Promise<ApprovalsEnd> {
  const l = ledgers.get(flow);
  if (!l || !l.open.some((a) => a.changed())) return 'none';
  on.onStart?.();
  if (l.sent) {
    const outcome = await sentOutcome(l.sent);
    if (outcome !== 'notRun') {
      approvalsUsed(flow);
      return outcome === 'ran' ? 'used' : 'unconfirmed';
    }
    l.sent = null;
  }
  // Latest first, and one at a time: a put-back stands down while another
  // transaction of the wallet is in flight, so two at once would stop each
  // other.
  const open = l.open.splice(0).reverse();
  l.used.push(...open);
  on.onPutBack?.();
  let all = true;
  for (const a of open) {
    if (!(await a.putBack())) all = false;
  }
  return all ? 'putBack' : 'left';
}

export interface ApprovalFlowUi {
  setError: Dispatch<SetStateAction<string | null>>;
  /** Holds (true) or releases (false) the screen's controls. */
  setBusy: (busy: boolean) => void;
}

/** `text` added to the message on screen, after removing `was` from it. */
function restate(message: string | null, was: string, text: string): string | null {
  const kept = (message ?? '').replace(was, '').trim();
  return [kept, text].filter(Boolean).join(' ') || null;
}

/**
 * Runs one user step that may approve, and ends its approvals however it
 * leaves. Call it in the click itself: the step's read generation is taken
 * before anything is awaited. The step keeps its own catch and its own
 * messages; what the end has to say is added to them.
 */
export async function withApprovals(ui: ApprovalFlowUi, step: (flow: ApprovalFlow) => Promise<unknown>): Promise<void> {
  const flow = beginFlow() as ApprovalFlow;
  ledgers.set(flow, { open: [], used: [], sent: null, check: null, refusedWith: null });
  try {
    await step(flow);
  } finally {
    const putting = copy.errors.approvalPuttingBack;
    let held = false;
    const end = await endApprovals(flow, {
      onStart: () => {
        held = true;
        ui.setBusy(true);
      },
      onPutBack: () => ui.setError((m) => restate(m, putting, putting)),
    });
    const note =
      end === 'left'
        ? copy.errors.approvalCleanupFailed
        : end === 'unconfirmed'
          ? copy.errors.approvalKeptUnconfirmed
          : '';
    if (held) {
      ui.setError((m) => restate(m, putting, note));
      ui.setBusy(false);
    }
  }
}
