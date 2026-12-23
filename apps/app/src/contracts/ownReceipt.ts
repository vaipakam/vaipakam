/**
 * Wait for the outcome of the transaction WE sent (#1529 review rounds
 * 10-12).
 *
 * viem's `waitForTransactionReceipt` follows REPLACEMENTS. When a
 * pending transaction is replaced at the same nonce, the wait does not
 * fail — it resolves with the REPLACEMENT's receipt, and for a cancel
 * that receipt reads `status: 'success'`. A transaction that did nothing
 * we asked for therefore presents exactly like one that did, and every
 * `status === 'success'` check in this codebase rested on that not
 * happening.
 *
 * But "the hash changed" is NOT the same as "our call did not happen",
 * and round 11's fix conflated them. viem distinguishes three
 * replacement reasons, and only two of them mean our call was lost:
 *
 *   - `repriced`  — Speed Up. viem classifies it by comparing `to`,
 *                   `value` AND `input` against the original, so the
 *                   replacement IS our call, at a higher gas price. The
 *                   effect happens. Rejecting it told a user their offer
 *                   had failed while it sat live on chain.
 *   - `cancelled` — a zero-value self-send at the same nonce. Our call
 *                   never executed.
 *   - `replaced`  — some different transaction took the nonce. Ours
 *                   never executed either.
 *
 * So the question is not "is this the hash I submitted?" but "did the
 * call I submitted execute?", and the answer carries the reason, because
 * callers act on it differently: a cancel is positive evidence that no
 * side effect exists and an unwind is therefore SAFE, while a lost
 * receipt is an unknown outcome where unwinding may destroy something a
 * counterparty can act on.
 *
 * Where the intended effect is itself cheaply observable — an allowance,
 * an approval flag — prefer reading that as well: state answers "did
 * what I wanted happen?" while a receipt only answers "did my call
 * execute?", and state additionally covers reorgs. See `ensureAllowance`.
 */
import type { Log, PublicClient, TransactionReceipt } from 'viem';
import { captureTxError } from '../lib/errors';

/** Why the submitted call did not take effect. */
export type NotSettledReason =
  /** Replaced by a zero-value self-send at the same nonce. */
  | 'cancelled'
  /** A different transaction took the nonce. */
  | 'replaced'
  /** Our call executed and reverted. */
  | 'reverted';

export type SettledTx =
  | {
      ok: true;
      /** The receipt of the transaction that carried our call — the
       *  REPLACEMENT's when it was sped up, so callers must read logs
       *  and block numbers from here rather than re-fetching by the
       *  submitted hash, which may have no receipt at all. */
      receipt: TransactionReceipt;
      /** Our call, at a higher gas price, under a different hash. */
      repriced: boolean;
    }
  | { ok: false; reason: NotSettledReason; receipt: TransactionReceipt };

export interface SettledOptions {
  /** How long to keep waiting, in ms. Forwarded verbatim to viem, where
   *  `0` means "no deadline" and omitting it takes viem's own default of
   *  180 seconds.
   *
   *  WHY THIS IS EXPOSED AT ALL (round 54 P2). Replacement detection is
   *  a property of a LIVE wait: viem identifies a repriced or cancelled
   *  transaction by re-reading the original from the mempool, which it
   *  can only do while that transaction is still pending. So a wait that
   *  gives up and is restarted is not the same as a wait that continued
   *  — the restarted one may find nothing to reconcile against and can
   *  no longer classify what happened.
   *
   *  A caller that puts a deadline on the WAIT therefore buys a display
   *  posture at the cost of the evidence. Callers who want to say "this
   *  is taking a long time" while still watching should pass `0` here and
   *  time the message separately, which is what `ForcedCloseCard` does. */
  timeout?: number;
}

export async function settled(
  publicClient: PublicClient,
  hash: `0x${string}`,
  options: SettledOptions = {},
): Promise<SettledTx> {
  // A box rather than a bare `let`: TypeScript's control-flow analysis
  // cannot see an assignment made from inside a callback, and narrows
  // the variable to its initializer at every later read.
  const seen: { reason: NotSettledReason | 'repriced' | null } = { reason: null };
  const receipt = await publicClient.waitForTransactionReceipt({
    hash,
    onReplaced: (r) => {
      seen.reason = r.reason;
    },
    // `undefined` here takes viem's own 180s default — its destructuring
    // default applies to a present-but-undefined property — while `0`
    // disables the deadline. The two are opposite intents and both reach
    // viem unchanged.
    timeout: options.timeout,
  });
  // Belt and braces. `onReplaced` is the authoritative signal, but a
  // receipt under a hash we did not submit and no reason to explain it
  // is not something to wave through — treat the unexplained case as the
  // conservative one.
  const reason: NotSettledReason | 'repriced' | null =
    seen.reason ??
    (receipt.transactionHash.toLowerCase() !== hash.toLowerCase()
      ? 'replaced'
      : null);
  if (reason === 'cancelled' || reason === 'replaced') {
    return { ok: false, reason, receipt };
  }
  // A repriced transaction is still our call, so it can still revert.
  if (receipt.status !== 'success') {
    return { ok: false, reason: 'reverted', receipt };
  }
  return { ok: true, receipt, repriced: reason === 'repriced' };
}

/** Thrown by {@link assertSettled}. Carries the reason so a caller with
 *  a side effect to unwind can tell positive evidence of nothing having
 *  happened (safe to unwind) from an unknown outcome (not safe). */
export class TxNotSettledError extends Error {
  readonly reason: NotSettledReason;
  readonly hash: `0x${string}`;
  constructor(reason: NotSettledReason, hash: `0x${string}`, what: string) {
    super(
      reason === 'reverted'
        ? `${what} reverted (${hash})`
        : `${what} was ${reason === 'cancelled' ? 'cancelled' : 'replaced'}` +
          ` before it took effect (${hash})`,
    );
    this.name = 'TxNotSettledError';
    this.reason = reason;
    this.hash = hash;
  }
}

/** `settled`, raising for the common case where the caller has nothing
 *  to do but report failure. Returns the receipt of the transaction that
 *  carried the call, which for a Speed Up is not the submitted hash. */
export async function assertSettled(
  publicClient: PublicClient,
  hash: `0x${string}`,
  what: string,
): Promise<TransactionReceipt> {
  const r = await settled(publicClient, hash);
  if (!r.ok) throw new TxNotSettledError(r.reason, hash, what);
  return r.receipt;
}

/** How one multicall send ended, as far as the chain can say. A mined
 *  send carries its receipt's logs: the items that ran emitted them, and
 *  an item that reverted had its logs rolled back with it. */
export type Mined =
  | { block: bigint; logs: readonly Log[] }
  | { failure: string }
  | { pending: true };

/**
 * What a send that did not come back with a receipt actually did. Never
 * signed: a failure. Settled as not run (`TxNotSettledError`: reverted,
 * or cancelled or replaced in the wallet, which the receipt wait has
 * already established): a failure. Otherwise the write can throw while
 * its transaction is still on its way (a receipt wait that timed out),
 * so the submitted hash is looked up. Mined and successful: read back at
 * its block, as if the write had returned. Mined and reverted: a failure. Not found (still
 * pending, or replaced under another hash): pending, never a failure —
 * reading its loans as open and unwinding the approval would misreport a
 * batch that may still close them.
 */
export async function settleFailedSend(
  publicClient: PublicClient,
  submitted: `0x${string}` | null,
  err: unknown,
): Promise<Mined> {
  const failure = captureTxError(err);
  if (!submitted || err instanceof TxNotSettledError) return { failure };
  try {
    const receipt = await publicClient.getTransactionReceipt({ hash: submitted });
    return receipt.status === 'success'
      ? { block: receipt.blockNumber, logs: receipt.logs }
      : { failure };
  } catch {
    return { pending: true };
  }
}

/**
 * True when this wallet has a transaction IN FLIGHT.
 *
 * An allowance read answers from mined state, so it cannot see an
 * approve another tab has submitted but that has not landed yet. Read
 * "the allowance is still ours", queue a restore behind that pending
 * transaction, and the other grant mines first — our restore overwrites
 * it at the next nonce, which is the clobber this function exists to
 * prevent, just displaced by one block (#1529 review).
 *
 * The signal is coarse on purpose: it cannot tell an unrelated pending
 * transaction from a competing approve, so an unrelated one also
 * abstains. That direction is the right one to be wrong in. Abstaining
 * leaves the allowance where this flow last put it — and on the
 * zero-first path that is zero, which every spender reads as "no
 * permission" and the user can re-approve. Proceeding instead risks
 * silently re-granting spending authority over a decision someone else
 * has already made.
 *
 * Our own transactions never trip it: each approve here is awaited to
 * its receipt, so by the time this runs it is mined state, not pending.
 */
export async function ownerHasPendingTx(publicClient: PublicClient, owner: `0x${string}`): Promise<boolean> {
  try {
    const [pending, mined] = await Promise.all([
      publicClient.getTransactionCount({ address: owner, blockTag: 'pending' }),
      publicClient.getTransactionCount({ address: owner, blockTag: 'latest' }),
    ]);
    return pending !== mined;
  } catch {
    // Cannot tell — treat as in-flight and abstain. An unwind is a
    // best-effort courtesy; guessing wrong costs someone their grant.
    return true;
  }
}
