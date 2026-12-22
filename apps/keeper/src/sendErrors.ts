/**
 * What a failed send means: refused, so nothing reached the network, or
 * possibly relayed, so its nonce stays taken. The submission queue
 * (`submissionQueue.ts`, which re-exports these) and the public send rules
 * (`publicSends.ts`) both decide by it.
 */
import { HttpRequestError, TimeoutError } from 'viem';
import { LeaseLapsedBeforeBroadcast } from './signingGuard';
import { SubrequestBudgetExhausted } from './subrequestBudget';

/** A send refused because its pass's run deadline had passed (#2571 r1,
 *  #2572). Raised at its turn in the queue, before the nonce is read, or at
 *  the last moment before broadcast. Either way no nonce is spent and nothing
 *  reaches the network. The second check comes AFTER signing, so the bytes
 *  may have been signed locally and discarded: the guarantee is "not sent",
 *  never "not signed" (#2572 r4). */
export class SendPastDeadline extends Error {}

/** A send refused because the keeper's submission settings could not be read
 *  (#3240, `submissionRoute.ts`). Raised at the send's turn, before the nonce
 *  is read, so nothing is signed or sent. */
export class SubmissionRouteUnread extends Error {}

/**
 * Answers that say the nonce IS taken: the node already holds a
 * transaction there, quite possibly this one (viem retries a broadcast
 * whose answer was lost, and the retry is refused this way). These must
 * keep the floor, or the next send reuses the nonce and replaces it.
 */
const NONCE_TAKEN = /nonce too low|already known|known transaction|replacement transaction/i;

/**
 * Whether `err` is the node's own answer refusing the transaction, as
 * opposed to an outcome nobody saw. A JSON-RPC error carries a numeric
 * `code`; a timeout or a dropped connection does not. viem's
 * `UnknownRpcError` carries `-1`, its "no code" placeholder, so that
 * counts as unseen. A request the subrequest budget refused before
 * sending is definitive too, in the other direction: nothing left the
 * Worker. The whole cause chain is read before deciding, because viem
 * wraps the node's answer and a placeholder outer code must not hide an
 * inner timeout or a nonce-taken answer.
 */
export function isDefinitiveRejection(err: unknown): boolean {
  const chain: unknown[] = [];
  for (let e: unknown = err; e && chain.length < 8; e = (e as { cause?: unknown }).cause) {
    chain.push(e);
  }
  if (chain.some((e) => e instanceof SubrequestBudgetExhausted)) return true;
  // Refused by the slot before any broadcast (#2572): nothing reached the
  // network, like the subrequest budget's refusal above.
  if (chain.some((e) => e instanceof SendPastDeadline)) return true;
  // Refused before the nonce read, settings or the nonce record unreadable,
  // or the record not written before broadcast (#3240): nothing sent.
  if (chain.some((e) => e instanceof SubmissionRouteUnread)) return true;
  // Discarded after signing because the lease no longer left the broadcast
  // margin (#4320): checked before any network call, nothing sent.
  if (chain.some((e) => e instanceof LeaseLapsedBeforeBroadcast)) return true;
  if (chain.some((e) => e instanceof TimeoutError || e instanceof HttpRequestError)) return false;
  if (chain.some((e) => NONCE_TAKEN.test(String((e as { message?: unknown }).message ?? '')))) {
    return false;
  }
  return chain.some((e) => {
    const code = (e as { code?: unknown }).code;
    return typeof code === 'number' && code !== -1;
  });
}
