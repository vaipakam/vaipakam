/**
 * One transaction at a time per keeper account per chain (#2486).
 *
 * Every signing pass a tick launches runs as its own task and signs with
 * the same keeper key. Without coordination, two passes sending on one
 * chain in one tick can both read the same pending nonce before either
 * broadcast is visible. One transaction is then rejected (`nonce too low`,
 * `replacement underpriced`) or silently replaces the other, even when
 * they act on different loans.
 *
 * So every send goes through {@link withSubmissionSlot}: a per-key queue
 * that admits one send at a time. Inside its slot a send reads the pending
 * nonce fresh, prepares, signs and broadcasts; the next send starts only
 * after that broadcast has returned or failed.
 *
 * ## Why not viem's `nonceManager`
 *
 * It hands out a nonce in `prepareTransactionRequest`, before gas
 * estimation. A send whose estimate then reverts (common here: a loan
 * someone else already closed) leaves it remembering a nonce that was
 * never broadcast, and the next send takes the one after it. That is a
 * nonce gap, and every later keeper transaction on the chain waits behind
 * it. Here a nonce is remembered only after a broadcast the RPC accepted.
 *
 * ## The remembered floor
 *
 * Reading the pending count right after a broadcast is usually enough,
 * but a load-balanced RPC can answer from a node that has not seen the
 * transaction yet. So a slot also remembers the nonce after the last
 * broadcast and skips it ({@link chooseNonce}). Each remembered nonce
 * expires {@link FLOOR_TTL_MS} after its own broadcast: if that broadcast is
 * then dropped, the gap it leaves lasts at most that long before the next
 * send fills it, however many sends follow it (Codex #3275 r7, r8).
 *
 * Which failures set the floor is the point of the design:
 *
 * - **Before signing** (a reverted gas estimate, a refused request): no
 *   transaction with this nonce exists anywhere, so nothing is recorded
 *   and the next send reuses the nonce. This is what keeps a reverted
 *   estimate from opening a gap.
 * - **After signing** (the broadcast threw, or its answer never came
 *   back): the RPC may have relayed it. Reusing the nonce could then
 *   replace a keeper action already in flight, so the nonce is
 *   quarantined behind the floor exactly as if the broadcast had been
 *   accepted. If it really was lost, that costs at most one floor
 *   lifetime of later sends waiting behind the gap; replacing a relayed
 *   close-out has no such bound. The send reports the boundary by calling
 *   `signed()` once it holds signed bytes.
 *
 * What remains: a relayed transaction that the answering RPC still cannot
 * see when the floor expires. A later send can then take its nonce. The
 * node refuses that as an underpriced replacement unless the later send's
 * fees are enough higher to replace it, in which case the earlier action
 * is dropped. Closing that needs reconciling against the chain, which an
 * isolate-local queue cannot do reliably on a lagging RPC either.
 *
 * ## Scope
 *
 * The queue lives in this isolate's memory. It orders every pass of one
 * tick, and of overlapping ticks that land in the same isolate. Two ticks
 * running at once in DIFFERENT isolates are not ordered by it. At a
 * one-minute cadence that needs a tick still sending a minute after it
 * started, which the free plan's CPU limit makes unlikely but does not
 * rule out. If it happens, the two can sign different actions with the
 * same nonce. Usually the second is refused and its pass retries it on a
 * later tick. But if the second carries a high enough fee, the node lets
 * it REPLACE the first, and the first pass, which already has a hash,
 * logs an action that never lands. Its own next attempt finds the loan
 * still open and tries again, so the action is delayed rather than lost
 * for good, but the log line that said it was sent is wrong. Closing that
 * needs a nonce lease shared between isolates (for example in D1).
 */
import type { Account, Address, WalletClient } from 'viem';
import {
  estimateGas,
  getTransactionCount,
  prepareTransactionRequest,
  sendRawTransaction,
  sendTransaction,
  writeContract,
} from 'viem/actions';
import { createPublicClient, http, keccak256, parseTransaction, type Hex, type PublicClient } from 'viem';
import { describeFailure, summarizeFailure } from '@vaipakam/lib/errorDescription';
import { gasLimitFromEstimate } from '@vaipakam/lib/gasLimit';
import { assertEpochsHold } from './epochFence';
import { requireLeaseForBroadcast, signGuarded } from './signingGuard';
import { noteSend } from './decisionRecord';
import { broadcastPublic, chooseNonce, FLOOR_TTL_MS, forgetPublicSend, lateBaseline, lateHandovers, recentPublicNonces, reofferPublic, resetPublicSends } from './publicSends';
import { sendSessionOf } from './providers';
import { countedFetch } from './requestCounts';
import { EarlierSendHandedOver, isDefinitiveRejection, SendDeferred, SendPastDeadline, SubmissionRouteUnread } from './sendErrors';
import {
  armedNonceReservations,
  armedRouteEvents,
  armedSubmissionRoute,
  describeEndpoint,
  PRIVATE_ENDPOINT_ANSWER_TIMEOUT_MS,
  PRIVATE_ROUTE_FLOOR_TTL_MS,
  PRIVATE_TX_FALLBACK_VAR,
  privateOnlyScope,
  type AcceptedPrivateSend,
  type PrivateEndpoint,
} from './submissionRoute';
import type { NonceReservation } from './privateNonce';

export { chooseNonce, FLOOR_TTL_MS } from './publicSends';
export { isDefinitiveRejection, SendPastDeadline, SubmissionRouteUnread } from './sendErrors';

const tails = new Map<string, Promise<void>>();
/** Per queue: each nonce this process broadcast, and when. */
const floors = new Map<string, Map<number, number>>();
/** One client per private submission endpoint (#3240), for wallets with no
 *  request budget of their own. */
const privateClients = new Map<string, PublicClient>();
/** The fetch a budgeted pass built its wallet with ({@link queuedWallet}). */
const walletFetch = new WeakMap<object, typeof fetch>();

function keyOf(chainId: number, address: Address): string {
  return `${chainId}:${address.toLowerCase()}`;
}

/**
 * How many nonces at or above `mined` (the account's mined count) this keeper
 * still holds as sent and not yet seen mined: its own recent broadcasts in
 * this process, and, once records are armed, the recent rows of the private
 * nonce record (Codex #3275 r9). The ordinary RPC's pending count cannot see a
 * private transaction, so the pending-action hold (`keeperTxPending`) adds
 * this to it; otherwise a later run would read the loan as untouched and send
 * the same action again behind the first. A record that cannot be read
 * throws, and the hold then sends nothing.
 */
export async function heldUnminedNonces(chainId: number, address: Address, mined: number, now: () => number = Date.now): Promise<number> {
  const held = new Set<number>();
  const reservations = armedNonceReservations();
  if (reservations) {
    for (const r of await reservations.read(chainId, address)) {
      if (r.nonce >= mined && now() - r.atMs < PRIVATE_ROUTE_FLOOR_TTL_MS) held.add(r.nonce);
    }
  }
  // A public send is usually in the pending count, but a provider that lags,
  // or one just switched to, may not have it (#4921). It counts for the
  // floor's own window and no longer, so a send that was dropped never holds
  // the next action back beyond it.
  for (const n of recentPublicNonces(chainId, address, mined, now)) held.add(n);
  const route = armedSubmissionRoute(chainId);
  if (!('kind' in route) || route.kind === 'private') {
    for (const [n, at] of floors.get(keyOf(chainId, address)) ?? []) {
      if (n >= mined && now() - at < PRIVATE_ROUTE_FLOOR_TTL_MS) held.add(n);
    }
  }
  return held.size;
}

/** Test seam: forget every queue and floor. */
export function resetSubmissionQueues(): void {
  tails.clear();
  floors.clear();
  privateClients.clear();
  resetPublicSends();
}

/** The {@link SendDeferred} `err` is or wraps, or null. viem wraps an
 *  error raised inside `writeContract` (`ContractFunctionExecutionError`,
 *  with the original as `cause`), so a top-level `instanceof` misses it; the
 *  cause chain is walked the way {@link isDefinitiveRejection} walks it. */
export function sendDeferral(err: unknown): SendDeferred | null {
  let depth = 0;
  for (let e: unknown = err; e && depth < 8; e = (e as { cause?: unknown }).cause, depth++) {
    if (e instanceof SendDeferred) return e;
  }
  return null;
}

/** Whether the slot put this send off ({@link sendDeferral}). */
export function isSendDeferred(err: unknown): boolean {
  return sendDeferral(err) !== null;
}

/** How a deferral reads in a log line, wherever a send reports one. */
export function deferredWording(deferral: SendDeferred): string {
  return `deferred to the next run: ${deferral.because}, so nothing was sent`;
}

/** The one way a send site reports a send that did not go out (#2572 r3).
 *  A send the slot put off is logged as such, never as a failure: the slot
 *  refused it before anything was broadcast, so there is nothing to chase
 *  and the next run retries. Anything else is logged with `failure`, through
 *  `logFailure` (the site's own level). Returns whether it was a deferral. */
export function reportSendError(
  prefix: string,
  err: unknown,
  failure: string,
  logFailure: (line: string) => void = console.error,
): boolean {
  const deferral = sendDeferral(err);
  if (deferral) {
    console.log(`${prefix} ${deferredWording(deferral)}`);
    return true;
  }
  logFailure(`${prefix} ${failure}`);
  return false;
}

/** The one rule for a run deadline, applied wherever a send states one. */
function assertFiniteDeadline(notAfterMs: unknown, where: string): asserts notAfterMs is number {
  // Refused as well as typed: the keeper's typecheck does not cover its tests
  // or any untyped caller, and a missing or NaN deadline would compare false
  // forever and silently switch the check off.
  if (typeof notAfterMs !== 'number' || !Number.isFinite(notAfterMs)) {
    throw new TypeError(`${where}: a finite run deadline is required (got ${String(notAfterMs)})`);
  }
}

/**
 * Run `send` in this account's next slot on `chainId`, handing it the
 * nonce to use. `send` must broadcast at most one transaction with that
 * nonce, call `signed()` once it holds the signed bytes and before
 * broadcasting them, and resolve only once the broadcast has returned.
 *
 * `notAfterMs` is the run deadline of the pass sending (#2572), enforced HERE
 * because this is the one place every send passes through — the queued wallet
 * and the keeper's own prepared sends alike. It is checked twice:
 *
 *  - when the slot's turn comes, so a send that waited out its deadline behind
 *    another pass's costs no nonce read or preparation;
 *  - inside `signed()`, the boundary every sender calls between holding the
 *    signed bytes and broadcasting them (#2572 r2). The nonce read, the epoch
 *    fence and the sender's own preparation all await the network, and any of
 *    them can cross the deadline; this is the last moment before anything
 *    leaves the process. Refused there, the signed bytes are discarded unsent
 *    and the nonce is released.
 *
 * Either refusal is a {@link SendPastDeadline}. A send is refused with
 * {@link EarlierSendHandedOver} when an earlier one was handed over after its
 * window since the attempt began (since the slot was asked for, outside an
 * attempt): its pass decided without seeing that one.
 *
 * The nonce is read through `wallet`'s own transport, so a pass that caps
 * its requests counts the read.
 */
export async function withSubmissionSlot<T>(
  wallet: WalletClient,
  chainId: number,
  address: Address,
  notAfterMs: number,
  send: (nonce: number, signed: () => void) => Promise<T>,
  now: () => number = Date.now,
): Promise<T> {
  assertFiniteDeadline(notAfterMs, 'withSubmissionSlot');
  const key = keyOf(chainId, address);
  const lateBefore = lateBaseline(wallet, chainId, address);
  const handedLate = () => lateHandovers(chainId, address) !== lateBefore;
  const previous = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => mine);
  tails.set(key, tail);
  await previous;
  // The provider this send prepares on (#4921): the nonce, the gas and the
  // fees all come from it. Released once the bytes are signed, or on any way
  // out, since the broadcast may move on.
  let onProvider: { release(): void } | null = null;
  try {
    if (now() >= notAfterMs) {
      throw new SendPastDeadline(`send refused at its turn: the run's deadline passed while it waited — next run`);
    }
    // Before anything that can fail: a read's fault would let the caller try
    // its next route in this run, whose slot starts counting from now.
    if (handedLate()) throw handedOver();
    // #3240 — the chain's route, before anything is read or signed: settings
    // that cannot be read send nothing.
    const route = armedSubmissionRoute(chainId);
    if ('unread' in route) throw new SubmissionRouteUnread(`send refused: ${route.unread}`);
    refuseUnlessPrivate(route, chainId);
    // A private broadcast is invisible to the pending count until it is
    // mined, and this process's memory does not survive a restart, so the
    // nonce record (`privateNonce.ts`) is read too, and a record that cannot
    // be read sends nothing. It is read on EVERY chain once records are armed,
    // not only on a chain whose route is private now (Codex #3275 r4): a
    // route removed while a private send is still pending leaves that send's
    // reservation in force, and the public pending count cannot see it.
    const reservations = armedNonceReservations();
    if (route.kind === 'private' && !reservations) {
      throw new SubmissionRouteUnread('send refused: no private nonce record is armed for a private route');
    }
    // A recorded nonce is always a private send's or one behind it, so it
    // keeps the private window whatever the chain's route is now.
    const held = new Set<number>();
    if (reservations) {
      let rows: NonceReservation[];
      try {
        rows = await reservations.read(chainId, address);
      } catch (err) {
        throw new SubmissionRouteUnread(`send refused: the private nonce record could not be read (${describeFailure(err)})`);
      }
      for (const r of rows) if (now() - r.atMs < PRIVATE_ROUTE_FLOOR_TTL_MS) held.add(r.nonce);
    }
    onProvider = sendSessionOf(wallet).prepare();
    const pending = await getTransactionCount(wallet, { address, blockTag: 'pending' });
    let mine = floors.get(key);
    if (!mine) floors.set(key, (mine = new Map()));
    // A provider this process did not hand an earlier public send to says
    // nothing about it, so it is given the same bytes before its count is
    // believed (#4921), and the send's window starts then.
    try {
      await reofferPublic({ client: wallet, chainId, address, pending, now, guard: () => mayBroadcast(chainId, notAfterMs, now) });
    } catch (err) {
      // A late handover outranks a fault after it, for the same reason.
      if (!handedLate()) throw err;
    }
    if (handedLate()) throw handedOver();
    // The send record's own window counts beside the floor's, so a send handed
    // over is held whatever its floor says.
    const recent = new Set(recentPublicNonces(chainId, address, pending, now));
    for (const n of recent) held.add(n);
    // ...and a remembered nonce is trusted for longer on a private route.
    const ttl = route.kind === 'private' ? PRIVATE_ROUTE_FLOOR_TTL_MS : FLOOR_TTL_MS;
    for (const [n, at] of mine) {
      if (n >= pending && (recent.has(n) || now() - at < ttl)) {
        held.add(n);
        continue;
      }
      mine.delete(n);
      // Given up. One below the count is not: another provider may lack it.
      if (n >= pending) forgetPublicSend(chainId, address, n);
    }
    const nonce = chooseNonce(pending, held);
    // The epoch fence (#2569 r4), before the signature: a send is made only
    // while the indexer's epoch this process was launched under still holds.
    // Thrown here, nothing was signed, so the nonce is simply released.
    await assertEpochsHold();
    let wasSigned = false;
    let result: T;
    try {
      result = await send(nonce, () => {
        // Thrown before `wasSigned` is set: nothing is broadcast, so the
        // nonce stays free for the next send.
        if (now() >= notAfterMs) {
          throw new SendPastDeadline(`send refused before broadcast: the run's deadline passed while it was prepared — next run`);
        }
        wasSigned = true;
        onProvider?.release();
        sendSessionOf(wallet).signed();
      });
    } catch (err) {
      // Possibly relayed: the nonce is spoken for. A node that ANSWERED
      // with a refusal took nothing, and moving the floor past an unused
      // nonce would make every later send "nonce too high" and refresh
      // the floor each time, so the gap would never close.
      if (wasSigned && !isDefinitiveRejection(err)) mine.set(nonce, now());
      throw err;
    }
    mine.set(nonce, now());
    return result;
  } finally {
    onProvider?.release();
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}

/** A send put off because an earlier one was handed over late. */
function handedOver(): EarlierSendHandedOver {
  return new EarlierSendHandedOver('send refused at its turn: an earlier send was handed to a provider after its window had ended — next run');
}

/** The last checks before one more broadcast of bytes signed earlier: the
 *  run's deadline, its epoch and its lease. */
async function mayBroadcast(chainId: number, notAfterMs: number, now: () => number): Promise<void> {
  await assertEpochsHold();
  if (now() >= notAfterMs) throw new SendPastDeadline(`send refused before broadcast: the run's deadline passed — next run`);
  await requireLeaseForBroadcast(chainId);
}

/** Test seam: the client the private route to `url` broadcasts through. */
export function setPrivateSubmissionClientForTest(url: string, client: PublicClient): void {
  privateClients.set(url, client);
}

/**
 * Broadcast `serialized` on `chainId` by the chain's armed route (#3240,
 * `submissionRoute.ts`). The one broadcast every keeper send makes: the
 * queued wallet and the raw slot (`keeperSend.ts`) both end here.
 *
 *  - public: the network's own providers (`publicSends.ts`).
 *  - private: each private endpoint in turn (#3408), until one accepts. When
 *    every one refuses or does not answer and the chain is allowed a
 *    fallback, the SAME signed bytes go to the wallet's RPC, so no second
 *    transaction can result, and the operator is alerted. If a private
 *    attempt may have relayed and the fallback also fails, the private error
 *    is what is thrown: the nonce stays reserved and the hash stays findable,
 *    exactly as for any broadcast whose answer was lost. On a chain with a
 *    fallback, an accepted send is recorded so that a copy goes public if it
 *    is still unmined after the stated time (`privateRebroadcast.ts`).
 *
 * Called inside a submission slot, after `signed()`. `notAfterMs` is the
 * sending run's deadline: on a private route it is checked again after the
 * nonce record is written, since that write can carry a send past it.
 */
export async function broadcastSigned(
  wallet: WalletClient,
  chainId: number,
  serialized: Hex,
  notAfterMs: number,
  now: () => number = Date.now,
): Promise<Hex> {
  // #3920 — every broadcast is recorded with the pass and subject that caused
  // it: accepted, or possibly relayed with no answer. A send that never left
  // (a deferral, an unreadable route, a node's outright refusal) is not one.
  // #4320 — only while this pass's lease leaves the broadcast margin. Asked
  // here first, so a lapsed lease touches no nonce record, and again by
  // broadcastSignedOnce right before every send that leaves the process
  // (Codex #4331 r1): the record's read and write can take long enough for
  // the margin to pass.
  await requireLeaseForBroadcast(chainId);
  try {
    const hash = await broadcastSignedOnce(wallet, chainId, serialized, notAfterMs, now);
    noteBroadcast(chainId, serialized, hash, true);
    return hash;
  } catch (err) {
    if (mayHaveLeft(err)) noteBroadcast(chainId, serialized, keccak256(serialized), false);
    throw err;
  }
}

/** Inside a private-only scope (#4451), refuse a route that is not private,
 *  before anything is read, signed or sent. */
function refuseUnlessPrivate(route: { kind: 'public' | 'private' }, chainId: number): void {
  const what = privateOnlyScope();
  if (what !== null && route.kind !== 'private') {
    throw new SubmissionRouteUnread(`send refused: ${what} goes only by a private route, and chain ${chainId} has none`);
  }
}

/** Whether a broadcast that threw may still have reached the network. */
function mayHaveLeft(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === 'object' &&
    !(err instanceof SendPastDeadline) &&
    !(err instanceof SubmissionRouteUnread) &&
    !isDefinitiveRejection(err)
  );
}

/** Record one broadcast in the decision record (#3920): the called
 *  function's selector is read from the signed bytes, never guessed. */
function noteBroadcast(chainId: number, serialized: Hex, hash: Hex, answered: boolean): void {
  let selector = '';
  try {
    const data = parseTransaction(serialized).data;
    if (typeof data === 'string' && data.length >= 10) selector = data.slice(0, 10).toLowerCase();
  } catch {
    // An unparsable transaction still gets its row, with no selector.
  }
  noteSend(chainId, hash, selector, answered);
}

async function broadcastSignedOnce(
  wallet: WalletClient,
  chainId: number,
  serialized: Hex,
  notAfterMs: number,
  now: () => number,
): Promise<Hex> {
  const route = armedSubmissionRoute(chainId);
  if ('unread' in route) throw new SubmissionRouteUnread(`send refused: ${route.unread}`);
  refuseUnlessPrivate(route, chainId);
  const isPrivate = route.kind === 'private';
  // #4451 — a private-only send (`withPrivateOnly`) never goes public: no
  // fallback after every private endpoint fails, and no public copy of an
  // accepted send that stays unmined.
  const fallback = isPrivate && route.fallback && privateOnlyScope() === null;

  // One rule for the nonce record, on every route (Codex #3275 r1, r2, r4,
  // r5, r7, r8). A row for this nonce is written BEFORE the bytes leave the
  // process:
  //  - by every private send, so a restart still finds its nonce taken;
  //  - by any send made while another recorded nonce is still recent, so a
  //    successor sent publicly after the route was removed is protected as
  //    long as the private send it sits behind.
  // Each row carries its own send time ({@link chooseNonce}). A public send
  // with no recent row writes nothing. A refusal the node answered puts this
  // nonce's row back as it stood. A record that cannot be read or written
  // sends nothing.
  const reservations = armedNonceReservations();
  const address = wallet.account?.address;
  // Read from the signed bytes only where a record is kept.
  const nonce = reservations || isPrivate ? parseTransaction(serialized).nonce : undefined;
  if (isPrivate && (!reservations || !address || nonce === undefined)) {
    throw new SubmissionRouteUnread('send refused: the private send could not be recorded (no nonce record, account or nonce)');
  }
  let release = async (_err: unknown): Promise<void> => {};
  // When this send's nonce row was written: the nonce window an inclusion
  // fallback must stay inside runs from here, not from the acceptance.
  let reservedAtMs: number | undefined;
  if (reservations && address && nonce !== undefined) {
    let rows: NonceReservation[];
    try {
      rows = await reservations.read(chainId, address);
    } catch (err) {
      throw new SubmissionRouteUnread(`send refused: the private nonce record could not be read (${describeFailure(err)})`);
    }
    const t = now();
    const anyLive = rows.some((r) => t - r.atMs < PRIVATE_ROUTE_FLOOR_TTL_MS);
    if (isPrivate || anyLive) {
      const prior = rows.find((r) => r.nonce === nonce)?.atMs ?? null;
      try {
        await reservations.write(chainId, address, nonce, t);
        reservedAtMs = t;
      } catch (err) {
        throw new SubmissionRouteUnread(`send refused: the private nonce record could not be written (${describeFailure(err)})`);
      }
      // Housekeeping only: an expired row is ignored whether or not it is gone.
      await reservations.prune(chainId, address, t - PRIVATE_ROUTE_FLOOR_TTL_MS).catch((err: unknown) => {
        console.warn(`[submission] chain=${chainId} could not prune expired nonce rows (${describeFailure(err)})`);
      });
      // If this write fails, the row holds the nonce for at most
      // PRIVATE_ROUTE_FLOOR_TTL_MS: a delay, never a replacement.
      release = async (err: unknown): Promise<void> => {
        if (!isDefinitiveRejection(err)) return;
        try {
          await reservations.write(chainId, address, nonce, prior);
        } catch (writeErr) {
          console.warn(`[submission] chain=${chainId} could not release nonce ${nonce} in the private nonce record (${describeFailure(writeErr)}); later sends wait for it to expire`);
        }
      };
    }
    // The record's read and write can be slow (the machine's D1 adapter waits
    // up to 20 s), so the run's deadline is checked again after them, on
    // every route, before anything leaves (Codex #3275 r2, r6).
    if (now() >= notAfterMs) {
      const late = new SendPastDeadline(`send refused before broadcast: the run's deadline passed while the nonce record was read — next run`);
      await release(late);
      throw late;
    }
  }

  // The network's own providers, under the public send rules (#4921).
  const sendPublicly = () =>
    broadcastPublic({ client: wallet, chainId, address, serialized, now, guard: () => mayBroadcast(chainId, notAfterMs, now) });

  if (!isPrivate) {
    const lapsed = await leaseLapsedBefore(chainId, [], release);
    if (lapsed) throw lapsed;
    try {
      return await sendPublicly();
    } catch (err) {
      await release(err);
      throw err;
    }
  }

  // Each private endpoint in the order the operator wrote, with the SAME
  // signed bytes (#3408), so trying the next one can never produce a second
  // transaction. The first that accepts ends the broadcast.
  const failures: unknown[] = [];
  for (let i = 0; i < route.endpoints.length; i += 1) {
    const endpoint = route.endpoints[i];
    // Every attempt after the first is a new broadcast, so the run's deadline
    // is checked again first (Codex #3275 r9).
    if (i > 0) {
      const late = await deferIfLate(failures, notAfterMs, now, release, 'the next private endpoint');
      if (late) throw late;
    }
    // And the lease, before every attempt (#4320, Codex #4331 r1).
    const lapsed = await leaseLapsedBefore(chainId, failures, release);
    if (lapsed) throw lapsed;
    try {
      const hash = await sendPrivately(wallet, chainId, endpoint, serialized);
      if (fallback && address && nonce !== undefined && reservedAtMs !== undefined) {
        await recordAccepted({ chainId, address, nonce, hash, serialized, atMs: now(), reservedAtMs });
      }
      return hash;
    } catch (err) {
      failures.push(err);
      // Summarized, never the raw message: a provider's message can carry the
      // endpoint URL, and with it an access key.
      console.warn(
        `[submission] chain=${chainId} private endpoint ${i + 1} of ${route.endpoints.length} (${describeEndpoint(endpoint)}) failed (${summarizeFailure(err)})`,
      );
    }
  }
  // The error a failed private broadcast throws: one that may have relayed
  // keeps the nonce reserved and the hash findable, so it outranks a refusal.
  const privateErr = failures.find((e) => !isDefinitiveRejection(e)) ?? failures[failures.length - 1];
  if (!fallback) {
    await release(privateErr);
    throw privateErr;
  }
  const late = await deferIfLate(failures, notAfterMs, now, release, 'the public fallback');
  if (late) throw late;
  const lapsed = await leaseLapsedBefore(chainId, failures, release);
  if (lapsed) throw lapsed;
  try {
    const hash = await sendPublicly();
    const line = `every private endpoint failed, so the same signed transaction ${hash} was sent through the public RPC, as ${PRIVATE_TX_FALLBACK_VAR} allows`;
    console.warn(`[submission] chain=${chainId} ${line}`);
    reportPublicFallback(chainId, line);
    return hash;
  } catch (publicErr) {
    const thrown = isDefinitiveRejection(privateErr) ? publicErr : privateErr;
    await release(thrown);
    throw thrown;
  }
}

/**
 * A deferral when the run's deadline has passed before `next` (another
 * broadcast of the same bytes), or null to go on. Every earlier attempt the
 * endpoint refused outright sent nothing, so the nonce is released and the
 * send deferred. If any may have relayed, its error is thrown instead: the
 * reservation and the unknown outcome stand.
 */
async function deferIfLate(
  failures: readonly unknown[],
  notAfterMs: number,
  now: () => number,
  release: (err: unknown) => Promise<void>,
  next: string,
): Promise<unknown> {
  if (now() < notAfterMs) return null;
  const relayed = failures.find((e) => !isDefinitiveRejection(e));
  if (relayed !== undefined) return relayed;
  const late = new SendPastDeadline(`send refused before ${next}: the run's deadline passed during the private attempt — next run`);
  await release(late);
  return late;
}

/**
 * The lease check before one more broadcast of the same bytes (#4320): null
 * to go on, else the error to throw. As in {@link deferIfLate}, when every
 * earlier attempt was refused outright nothing has left, so the nonce row is
 * released with the lease's refusal; when one may have relayed, its error is
 * thrown instead and the reservation stands.
 */
async function leaseLapsedBefore(
  chainId: number,
  failures: readonly unknown[],
  release: (err: unknown) => Promise<void>,
): Promise<unknown> {
  try {
    await requireLeaseForBroadcast(chainId);
    return null;
  } catch (err) {
    const relayed = failures.find((e) => !isDefinitiveRejection(e));
    if (relayed !== undefined) return relayed;
    await release(err);
    return err;
  }
}

/** One private endpoint's broadcast of `serialized`, through the sending
 *  pass's own fetch when it has one, so a capped pass counts it like any other
 *  request (Codex #3275 r1). Bounded by {@link PRIVATE_ENDPOINT_ANSWER_TIMEOUT_MS}.
 *  Returns the transaction's own hash, the one the signed bytes determine. */
async function sendPrivately(wallet: WalletClient, chainId: number, endpoint: PrivateEndpoint, serialized: Hex): Promise<Hex> {
  const fetchFn = walletFetch.get(wallet);
  let client = fetchFn ? undefined : privateClients.get(endpoint.url);
  if (!client) {
    client = createPublicClient({
      transport: http(endpoint.url, { retryCount: 0, timeout: PRIVATE_ENDPOINT_ANSWER_TIMEOUT_MS, fetchFn: countedFetch(chainId, 'private-send', fetchFn) }),
    });
    if (!fetchFn) privateClients.set(endpoint.url, client);
  }
  const hash = keccak256(serialized);
  const answer =
    endpoint.method === 'eth_sendPrivateTransaction'
      ? // The provider's private-transaction method (#3408): the signed bytes
        // in `tx`, asking for the fastest inclusion it offers.
        await client.request({
          method: 'eth_sendPrivateTransaction',
          params: [{ tx: serialized, preferences: { fast: true } }],
        } as never)
      : await sendRawTransaction(client, { serializedTransaction: serialized });
  if (typeof answer !== 'string' || answer.toLowerCase() !== hash) {
    // Accepted, but the answer is not the transaction's hash. The bytes decide
    // the hash, so that is what the send reports; the mismatch is stated.
    console.warn(`[submission] private endpoint ${describeEndpoint(endpoint)} accepted the transaction but answered something other than its hash; reporting ${hash}`);
  }
  return hash;
}

/** Record an accepted private send for the inclusion fallback
 *  (`privateRebroadcast.ts`). Never fails the send, which has already gone
 *  out: a record that cannot be written is stated, with what it costs. */
async function recordAccepted(send: AcceptedPrivateSend): Promise<void> {
  const events = armedRouteEvents();
  if (!events) return;
  try {
    await events.privateAccepted(send);
  } catch (err) {
    console.warn(
      `[submission] chain=${send.chainId} could not record the private send ${send.hash} (${describeFailure(err)}); if it stays unmined it will not be sent through the public RPC`,
    );
  }
}

/** Tell the operator a send went public, without holding up the send. */
function reportPublicFallback(chainId: number, line: string): void {
  const events = armedRouteEvents();
  if (!events) return;
  void events.publicFallback(chainId, line).catch((err: unknown) => {
    console.warn(`[submission] chain=${chainId} could not raise the public-fallback alert (${describeFailure(err)})`);
  });
}

/** The signed transaction a failed broadcast may still have relayed, by the
 *  error it failed with (Codex #2602 r6). */
const relayedHashes = new WeakMap<object, Hex>();

/**
 * The hash of the transaction `err`'s broadcast may have RELAYED, or
 * undefined. A broadcast that fails after signing without a definitive node
 * answer (a timeout, a lost response) may still reach the chain: the queue
 * keeps its nonce reserved for exactly that reason ({@link withSubmissionSlot}).
 * Its hash is the hash of the signed bytes, known before they left the
 * process, so a caller can still look for its receipt instead of reading the
 * send as one that moved nothing. The whole cause chain is read, because viem
 * wraps a broadcast's error (`writeContract` → `sendTransaction`).
 */
export function possiblyRelayedHash(err: unknown): Hex | undefined {
  let n = 0;
  for (let e: unknown = err; e && typeof e === 'object' && n < 8; e = (e as { cause?: unknown }).cause, n++) {
    const h = relayedHashes.get(e as object);
    if (h) return h;
  }
  return undefined;
}

/**
 * A prepared transaction with the gas limit every keeper send uses (#2997):
 * when the caller (`args`) named no limit, the node's estimate plus the
 * one margin {@link gasLimitFromEstimate} adds. A node estimates in the
 * latest block's environment with no margin at all, and the transaction
 * mines in a later block, so a call whose cost moves with time can run out
 * of gas at the bare estimate. Unused gas is not charged, so the margin
 * costs nothing when it is not needed; it does mean the account must hold
 * the fee for the higher limit to be accepted.
 *
 * The keeper's two preparation sites both apply it: the queued wallet
 * ({@link queuedWallet}) and the raw slot (`keeperSend.ts`).
 */
export function withGasLimitRule<R extends object>(args: { gas?: unknown }, request: R): R {
  const gas = (request as { gas?: unknown }).gas;
  return args.gas === undefined && typeof gas === 'bigint' ? { ...request, gas: gasLimitFromEstimate(gas) } : request;
}

/**
 * `wallet`, with `sendTransaction` AND `writeContract` routed through the
 * queue. Both must be replaced: the wallet's own `writeContract` is a
 * closure over the client it was built with, so replacing
 * `sendTransaction` alone leaves every `writeContract` call unqueued. The
 * replacement `writeContract` runs viem's action against a client whose
 * `sendTransaction` is the queued one, which is where viem looks it up.
 * The queued send calls viem's actions on the UNEXTENDED client, so
 * nothing re-enters the queue. Every other action is untouched.
 */
export function queuedWallet(
  wallet: WalletClient,
  chainId: number,
  /** The run deadline of the pass this wallet sends for (#2571 r1; required
   *  since #2572). Checked INSIDE the submission slot, at the moment the
   *  send's turn comes — a check before queuing cannot cover the wait behind
   *  another pass's send, or a slow fee estimate. Every pass has one: the
   *  tick computes it from the pass's cadence, so a send signed after its
   *  run's slot has ended waits for the next run instead of competing with
   *  it. */
  notAfterMs: number,
  /** The fetch the pass's requests go through when it caps them
   *  (`subrequestBudget.ts`): the private broadcast uses it too (#3240). */
  fetchFn?: typeof fetch,
): WalletClient {
  // At build time too, so a wallet without a deadline fails where it is made
  // rather than at its first send.
  assertFiniteDeadline(notAfterMs, 'queuedWallet');
  if (fetchFn) walletFetch.set(wallet, fetchFn);
  const queued = wallet.extend((base) => {
    // Typed loosely: viem's generic signatures for these actions cannot be
    // restated by a wrapper; the arguments pass through unchanged.
    const queuedSend = async (args: Parameters<typeof sendTransaction>[1]) => {
      const account = (args.account ?? base.account) as Account | Address | undefined;
      // Not a local signer: the key is not held here, so viem hands the
      // send to the node (and reports a missing account). The same gas-limit
      // rule on this path too (#2997): viem would otherwise prepare it at the
      // bare estimate.
      if (typeof account !== 'object' || account.type !== 'local') {
        const gas = args.gas ?? gasLimitFromEstimate(await estimateGas(base, args as never));
        return sendTransaction(base, { ...args, gas } as never);
      }
      // A nonce the caller chose is the caller's to coordinate, so it takes
      // no submission slot. It is still signed by the local key, so it is held
      // to the same ceilings before signing (#3543): every signature this
      // wallet makes passes the guard, whichever path reaches it.
      // Never inside an attempt (#4921): the attempt learns from the slot that
      // it has signed, and one that did not could be made again as a second
      // transaction.
      if (args.nonce !== undefined) {
        if (sendSessionOf(base).attempt) throw new Error('send refused: a send inside an attempt takes its nonce from the submission slot');
        const request = withGasLimitRule(
          args,
          await prepareTransactionRequest(base, { ...(args as object), account } as never),
        );
        const serialized = await signGuarded(chainId, account, request as object);
        await requireLeaseForBroadcast(chainId);
        try {
          const hash = await broadcastPublic({
            client: base,
            chainId,
            address: account.address,
            serialized,
            guard: () => mayBroadcast(chainId, notAfterMs, Date.now),
          });
          noteBroadcast(chainId, serialized, hash, true);
          return hash;
        } catch (err) {
          if (mayHaveLeft(err)) noteBroadcast(chainId, serialized, keccak256(serialized), false);
          throw err;
        }
      }
      // viem's own sendTransaction, split at the signature so the slot
      // knows whether a failure could have reached the network.
      return withSubmissionSlot(base, chainId, account.address, notAfterMs, async (nonce, signed) => {
        const request = withGasLimitRule(
          args,
          await prepareTransactionRequest(base, {
            ...(args as object),
            account,
            nonce,
          } as never),
        );
        // The last check before the key signs (#3543): the chain id and the
        // fee fields came from the RPC, so they are held to figures it does
        // not supply, and the key signs over the configured chain id without
        // asking the RPC again. A refusal throws here, before `signed()`, so
        // the slot releases the nonce.
        const serialized = await signGuarded(chainId, account, request as object);
        signed();
        try {
          return await broadcastSigned(base, chainId, serialized, notAfterMs);
        } catch (err) {
          // Possibly relayed: the same rule that keeps the nonce reserved
          // ({@link withSubmissionSlot}) keeps the hash findable.
          if (err && typeof err === 'object' && !isDefinitiveRejection(err)) relayedHashes.set(err, keccak256(serialized));
          throw err;
        }
      });
    };
    const routed = { ...base, sendTransaction: queuedSend };
    return {
      sendTransaction: queuedSend as never,
      writeContract: ((args: Parameters<typeof writeContract>[1]) =>
        writeContract(routed as never, args)) as never,
    };
  }) as unknown as WalletClient;
  if (fetchFn) walletFetch.set(queued, fetchFn);
  return queued;
}
