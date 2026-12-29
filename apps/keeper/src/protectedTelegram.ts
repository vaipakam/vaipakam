// apps/keeper/src/protectedTelegram.ts
//
// #3088 — the two Telegram steps of the protected account pass
// (`protectedAccount.ts`), each armed by its own flag. Since #1722 both reach
// Telegram only through the agent (`agentClient.ts`): the agent alone holds
// the bot token, the wallet-to-chat links and the LOCK requests, and the
// keeper says what happened as data, which the agent renders in the owner's
// language and sends to the chat linked now.
//
//   LOCK (PROTECTED_LOCK_ENABLED) — an owner whose wallet is linked to a
//   Telegram chat sends LOCK there; the agent records one request per linked
//   wallet and chain and signs nothing. This step asks the agent for the
//   requests not handled yet, oldest first (asking also tells the agent a
//   keeper able to sign is working the chain, so it is asked only by a keeper
//   that can sign), and for each one calls
//   `ProtectedAccountFacet.lockVaultFor(wallet)` when the chain allows it:
//   the wallet has a vault, protected mode on or off, not locked already. The owner must have granted the
//   keeper `KEEPER_ACTION_LOCK_VAULT`; without it the protocol refuses
//   (`KeeperAccessRequired`) and the chat is told so. Each request's outcome
//   is reported to the agent, which records it and answers in the chat the
//   wallet is linked to then (none once the owner has unlinked Telegram). A
//   request reached more than an hour after it was made is dropped, and the
//   chat is told; one more than a day old is dropped silently, so a backlog
//   found late never messages owners about old requests. The step runs first
//   in the pass, before any release: a lock cancels every queued row.
//   `lockVaultFor` works during a pause.
//
//   ALERTS (PROTECTED_ALERTS_ENABLED) — the owner of a protected account is
//   told, on every channel they have (Telegram through the agent, Push from
//   here), when their vault is locked, when a payout from it is queued (with
//   its request code, which the app shows for the same payout, and its asset,
//   amount, recipient and release time) and when a replacement of the
//   primary wallet is proposed. Read from the indexer's event ledger after
//   the step's own cursor. An event more than an hour old when first read is
//   not alerted (stale news is not a warning); the run counts those. A payout
//   alert waits for its request code: a run that cannot read it stops there
//   and the next run tries again. So does an alert no channel accepted but
//   one may on another try (a rate limit, a server fault, a send that may not
//   have gone): the step stops on it without moving its cursor, and an alert
//   that every channel refused for good is counted undelivered and passed
//   over.
//
// Neither step moves value; the lock pays only gas. Every alert goes through
// `AlertDelivery`, so the epoch fence holds for them as for every other
// alert, and the agent refuses any request naming another Diamond than the
// one it serves (`AgentDiamondMismatch`, a kind of the fence's refusal).

import { erc20Abi, formatUnits, type Address } from 'viem';
import { EpochFenceRefusal } from './epochFence';
import { delivered, worthRetrying, type Alert, type DeliveryOutcome } from './alertDelivery';
import { turnsOf, type ItemTurns } from './itemTurns';
import { AgentRequestFailed, lockReason, type AgentClient, type AgentLockOutcome, type LockHandledAnswer } from './agentClient';
import { PastRunDeadline } from './batchRead';
import { shortErr } from './callErrors';
import { decodePos, encodePos, posAfter, type EventLedger, type LateLedger, type LedgerPos, type LedgerRow } from './eventLedger';
import { boundedCall, type PassReader } from './passReader';
import { protectedCopy, shortAddress } from './protectedCopy';
import { noVault, readProtectedAccount } from './protectedVault';
import { HELD_FOR_PRICE } from './payoutParts';
import { leadStageCutoffMs, RUN_DEADLINE_MARGIN_MS } from './runWindow';
import type { ScanCursors } from './scanCursors';
import type { StepSender } from './stepSender';

/** A request dropped (and the chat told) when reached later than this after
 *  it was sent: the one limit the agent also applies before recording it. */
import { LOCK_REQUEST_TTL_SEC } from '@vaipakam/lib/protectedLock';
import { formatRequestCode } from '@vaipakam/lib/requestCode';
import {
  parseAddressedAlert,
  plainField,
  type AddressedAlert,
  type StepPayoutFigures,
  type TelegramAlert,
} from '@vaipakam/lib/telegramAlerts/message';
import {
  PROTECTION_STEP_EVENTS,
  classifyProtectionStep,
  withoutDuplicateRoleChanges,
  type ProtectionSourceLog,
  type ProtectionStep,
  type ProtectionStepKind,
} from '@vaipakam/lib/protectionSteps';
export { LOCK_REQUEST_TTL_SEC };
/** A request dropped without a message when older than this. */
export const LOCK_REQUEST_SILENT_SEC = 24 * 60 * 60;
/** Requests read per chain per run. */
export const LOCK_PAGE = 50;
/** This many wallets in a row that cannot be finished is the endpoint or the
 *  channel, not the wallets, so a step stops for the run. */
export const UNFINISHED_IN_A_ROW = 3;
/** Ledger rows read per chain per run for the alerts. */
export const ALERT_PAGE = 50;
/** Cursor item: how far the alerts got ({@link AlertPlace}). */
export const ALERT_NEXT_ITEM = 'alert-next';
/** Cursor item: the last late range fully told, and how far the alerts got in
 *  the one after it (`<id>/<place>`). */
export const ALERT_LATE_ITEM = 'alert-late';
/** Late ranges worked per chain per run. */
export const ALERT_LATE_RANGES = 5;
/** The share of the alert step's time the late alerts may use. */
const LATE_ALERT_SHARE = 1 / 2;

/** How far the alerts got: the last event with nothing unfinished before it,
 *  and the events past it that are already finished. */
export interface AlertPlace {
  after: LedgerPos | null;
  ahead: readonly string[];
}
/** Both parts as ONE stored value, so no failed write can keep one of them
 *  without the other and send an alert twice. Pure. */
export function encodePlace({ after, ahead }: AlertPlace): string {
  return `${after === null ? '' : encodePos(after)}${ahead.length > 0 ? `|${ahead.join()}` : ''}`;
}
/** Pure. */
export function decodePlace(raw: string | undefined): AlertPlace {
  const [at, ahead = ''] = (raw ?? '').split('|');
  return { after: decodePos(at), ahead: ahead.split(',').filter(Boolean) };
}
/** An event older than this when first read is not alerted. */
export const ALERT_MAX_AGE_SEC = 60 * 60;
/**
 * #4890 — every protection step the alerts carry: the one list the shared
 * classifier (`@vaipakam/lib/protectionSteps`) reads, so the owner hears of
 * each step the app's bell shows, in every phase (asked, asked again,
 * cancelled, dropped by another step, in force). The vault emits most of
 * them; the Diamond emits the co-sign switch-off, the Ready top-up and idle
 * change, the exit loosening, the payout queue, the gather, the asset access
 * raise and the pair consent. A vault event reaches this step once the
 * indexer's ledger carries the vault's events (emitter-checked, under the
 * event's own name); until then those rows simply do not appear.
 *
 * A row the classifier reads as no step (a raised delay, a setting kind other
 * than the co-sign switch-off, a lowered asset access level) alerts nobody and
 * is passed. Four events keep their own, richer alert: a lock (`locked`), a
 * queued payout (`payout`, with its request code), a first proposal of an
 * owner replacement (`replacement`) and a queued gather (`gather`).
 *
 * The keeper sends no alert for a change coming into force by its wait alone
 * (a recovery address, VLT-600): a step is reported in force only from an
 * event that says so, or from a request whose time had already come at its
 * block. #4915 tracks the notice read from the vault's state at that time.
 * A change somebody still has to apply once its wait is over is told then, by
 * its own notice (`readyChanges.ts`).
 */
export const ALERT_EVENTS: readonly string[] = PROTECTION_STEP_EVENTS;
const GATHER_EVENT = 'BorrowingGatherQueued';
const GATHER_CANCELLED = 'BorrowingGatherCancelled';
/** The refusal of a keeper the owner has not granted the lock bit. */
export const NOT_GRANTED = 'KeeperAccessRequired';

/** One wallet's open LOCK requests on a chain, as one: an owner who sends
 *  LOCK again before the keeper answers asks for the same thing, and one
 *  lock answers every one of them. */
export interface LockRequest {
  /** The newest of the wallet's open requests: every open one up to it is
   *  handled together. */
  id: number;
  wallet: Address;
  /** When the newest of them was made, in Unix seconds (the agent's clock). */
  requestedAt: number;
}

/** One owner's Push subscription and language on one chain. Whether they
 *  linked Telegram only the agent knows. */
export interface Subscriber {
  push: boolean;
  locale: string | null;
}

/** Where these steps read and report. Each call throws on failure. */
export interface ProtectedStore {
  /** At most `limit` wallets with requests on `chainId` not handled yet,
   *  one entry per wallet, in the order of each wallet's oldest open request.
   *  Asking tells the agent a keeper able to sign works LOCK requests on the
   *  chain now (it records a LOCK only while that is fresh), so only a keeper
   *  that can sign asks. */
  lockRequests(chainId: number, limit: number): Promise<LockRequest[]>;
  /** Report that `wallet`'s open requests on `chainId` up to `upToId` are
   *  finished, and how. The agent records it and answers in the chat. */
  markHandled(chainId: number, wallet: Address, upToId: number, outcome: LockOutcome): Promise<LockHandledAnswer>;
  /** `wallet`'s Push subscription on `chainId`, if it has one. */
  subscriber(chainId: number, wallet: Address): Promise<Subscriber | null>;
  /** The wallets with a LOCK request on `chainId` made at or after
   *  `sinceSec` that is not handled yet. */
  pendingLockWallets(chainId: number, sinceSec: number): Promise<Set<Address>>;
}

/** The LOCK requests through the agent, for the chain whose Diamond is
 *  `diamond`; the Push subscriptions from the shared database. With no agent
 *  configured every LOCK call throws (the pass does not arm the LOCK step
 *  then, `runProtectedAccount`). */
export function protectedStoreOf(agent: AgentClient | null, db: D1Database, diamond: Address, unconfigured = 'no agent is configured'): ProtectedStore {
  const need = (): AgentClient => {
    if (agent === null) throw new Error(`the agent is not reachable: ${unconfigured}`);
    return agent;
  };
  return {
    async lockRequests(chainId, limit) {
      const reqs = await need().lockPoll(chainId, diamond, limit);
      return reqs.map((q) => ({ id: q.id, wallet: q.wallet.toLowerCase() as Address, requestedAt: q.requestedAt }));
    },
    async markHandled(chainId, wallet, upToId, outcome) {
      const refused = outcome.startsWith('refused: ');
      const kind: AgentLockOutcome = refused ? 'refused' : (outcome as AgentLockOutcome);
      return need().lockHandled(chainId, diamond, wallet.toLowerCase(), upToId, kind, refused ? lockReason(outcome.slice('refused: '.length)) : undefined);
    },
    async pendingLockWallets(chainId, sinceSec) {
      const wallets = await need().lockPending(chainId, diamond, sinceSec);
      return new Set(wallets.map((w) => w.toLowerCase() as Address));
    },
    async subscriber(chainId, wallet) {
      const r = await db
        .prepare(`SELECT push_channel, locale FROM user_thresholds WHERE wallet = ?1 AND chain_id = ?2`)
        .bind(wallet.toLowerCase(), chainId)
        .first<{ push_channel: string | null; locale: string | null }>();
      if (!r) return null;
      return { push: r.push_channel === 'subscribed', locale: r.locale };
    },
  };
}

/** How each LOCK request ended this run. */
export type LockOutcome = 'locked' | 'locked-again' | 'already-locked' | 'no-vault' | 'not-allowed' | 'expired' | 'dropped-old' | `refused: ${string}`;

/** What the Telegram steps share with the pass. */
export interface TelegramStepDeps {
  /** A successful ledger read does not establish delivery. */
  onAlertScan?: () => void;
  r: PassReader;
  sender: StepSender;
  cursors: ScanCursors;
  store: ProtectedStore;
  ledger: EventLedger & LateLedger;
  chainId: number;
  /** The Diamond this keeper serves on the chain, which every message to the
   *  agent names. */
  diamond: Address;
  /** One message to one subscriber (`AlertDelivery.deliver`), and what
   *  each channel did with it. */
  notify: (alert: Alert) => Promise<DeliveryOutcome>;
  /** Whether this keeper has a signing key for the chain: without one it
   *  can lock nothing, so it does not say it is working LOCK requests. */
  canSign: () => boolean;
  /** Whether this run works LOCK requests on this chain (the LOCK duty is
   *  armed). With it off, LOCK from Telegram locks nothing here, so no alert
   *  suggests it (Codex #3092 r11). */
  lockOn: boolean;
  /** Wall-clock seconds now (injected for tests). */
  nowSec: () => number;
  /** The account's lock as this run last read or set it, so the release
   *  step does not try an account the lock step just locked. */
  markLocked: (wallet: Address) => void;
  /** The run's send deadline (ms); the run ends `RUN_DEADLINE_MARGIN_MS`
   *  after it, and a request's record may be written until then. */
  sendDeadline: number;
  /** How often the pass runs these steps on this chain (ms). */
  cadenceMs: number;
}

interface AccountLock {
  /** The account's vault; zero when it has none. */
  vault: Address;
  locked: boolean;
  /** When the current lock was first set (a repeat lock keeps it). */
  lockedAt: bigint;
}

// ─── LOCK ───────────────────────────────────────────────────────────────────

/** Work this run's LOCK requests; returns each one's outcome. No lock starts
 *  at or past `sendCutoff`: the pass gives the step a share of the read
 *  window, so its receipt waits cannot use the time every release after it
 *  needs (Codex #3092 r10). A request not reached waits for the next run,
 *  and its account's releases are held meanwhile (`holdForLockRequests`). */
export async function lockFromTelegram(d: TelegramStepDeps, sendCutoff: number = d.r.cutoff): Promise<LockResult[]> {
  const out: LockResult[] = [];
  // Only a keeper that can sign asks: asking tells the agent a keeper is
  // working LOCK requests here, and the agent takes a LOCK only while that
  // is fresh, so an owner is told a lock is coming only when something here
  // will make it. Without asking, the agent's record of it ages out and it
  // sends owners to the app.
  if (!d.canSign()) {
    d.sender.noteUnread('lock', 'a signing key for this chain, so LOCK requests are not taken here (the agent tells owners to lock from the app)');
    return out;
  }
  let reqs: LockRequest[];
  try {
    reqs = await boundedCall(d.r.cutoff, 'the lock requests', () => d.store.lockRequests(d.chainId, LOCK_PAGE));
  } catch (err) {
    if (err instanceof PastRunDeadline || err instanceof EpochFenceRefusal) throw err;
    d.sender.noteUnread('lock', `the LOCK requests (${shortErr(err)}); the agent stops taking LOCK on this chain once the last answered request ages out`);
    return out;
  }
  // A request's report is made after its lock, which may have waited for its
  // receipt past the read cutoff: it is bounded by the run's end instead. A
  // lock starts only before the read cutoff (`lockOne`), which is the send
  // reserve ahead of the deadline, so even a receipt that takes its whole
  // wait (`RECEIPT_TIMEOUT_MS`) leaves the report time before the run ends.
  const recordCutoff = d.sendDeadline + RUN_DEADLINE_MARGIN_MS;
  // Oldest first, but a wallet this step tried and could not finish goes
  // after the others (`itemTurns.ts`), so it never keeps the front run after
  // run: the agent orders by a wallet's oldest open request, so one that
  // sends LOCK again would otherwise stay first for as long as it does.
  const turns = turnsOf('lock', d.chainId, d.diamond, { everyMs: d.cadenceMs, windows: 1 });
  await workLocks(d, turns.order(reqs, (q) => q.wallet), turns, { sendCutoff, recordCutoff }, out);
  return out;
}

/** Work `reqs` in order into `out`, recording in `turns` each wallet that was
 *  tried and not finished. One wallet's own fault passes over that wallet
 *  only; what would stop every request after it ends the step. */
async function workLocks(
  d: TelegramStepDeps,
  reqs: readonly LockRequest[],
  turns: ItemTurns,
  cut: { sendCutoff: number; recordCutoff: number },
  out: LockResult[],
): Promise<void> {
  let unreadInARow = 0;
  for (const q of reqs) {
    // eslint-disable-next-line no-await-in-loop
    const outcome = await lockOne(d, q, cut.sendCutoff);
    if (outcome === 'no-time') return; // not tried: it keeps its place
    if (outcome === 'no-send-left') continue; // a later one may need no send
    if (outcome === 'unread' || outcome === 'stopped') {
      turns.tried(q.wallet);
      unreadInARow += 1;
      if (outcome === 'stopped' || unreadInARow >= UNFINISHED_IN_A_ROW || Date.now() >= cut.sendCutoff) return;
      continue;
    }
    unreadInARow = 0;
    let answer: LockHandledAnswer;
    try {
      // The agent records the outcome first and answers in the chat after,
      // so a request the chain has acted on is never acted on again because
      // its answer was slow, and a repeated report sends nothing twice.
      // eslint-disable-next-line no-await-in-loop
      answer = await boundedCall(cut.recordCutoff, 'the lock request report', () => d.store.markHandled(d.chainId, q.wallet, q.id, outcome));
    } catch (err) {
      if (err instanceof PastRunDeadline || err instanceof EpochFenceRefusal) throw err;
      // Unreported, the requests are read again next run; a lock made since
      // they were sent is then answered as already locked, not made again.
      d.sender.noteUnread(`lock:${q.wallet}`, `the report of its LOCK request (${shortErr(err)})`);
      out.push({ wallet: q.wallet, outcome, answered: null, recorded: null });
      // Only a 400 is about this report. An agent that did not answer, or
      // refused the keeper itself, would fail the whole page.
      if (!(err instanceof AgentRequestFailed && err.status === 400)) return;
      turns.tried(q.wallet);
      continue;
    }
    turns.done(q.wallet);
    out.push({ wallet: q.wallet, outcome, answered: answeredBy(answer), recorded: answer.recorded });
  }
}

/** Whether the agent's answer reached the chat: null when none was sent (a
 *  request dropped silently, a wallet no longer linked, or a report the agent
 *  already had, which it does not answer twice). An answer not delivered is
 *  not sent later: the outcome is on record, so the run line says so once. */
function answeredBy(a: LockHandledAnswer): boolean | null {
  if (!a.recorded || a.telegram === 'off') return null;
  return a.telegram === 'sent';
}

/** One request's end: what the keeper did, whether the agent recorded it,
 *  and whether its answer reached the chat (`answeredBy`). */
export interface LockResult {
  wallet: Address;
  outcome: LockOutcome;
  answered: boolean | null;
  /** True when the agent recorded the outcome, false when it had it already
   *  (an earlier report whose answer was lost), null when the report did not
   *  land (the requests are read again next run). */
  recorded: boolean | null;
}

/** Why a request is not finished this run: its settings or its lock could not
 *  be read, the sender stopped for the run while on it, no send is left in
 *  the step's budget, or the step's share of the window is spent. */
type LockUnfinished = 'unread' | 'stopped' | 'no-send-left' | 'no-time';

/** What a wallet's open requests came to, or why this run cannot finish
 *  them. The agent answers each outcome in the chat but a silent one
 *  (`dropped-old`). */
async function lockOne(d: TelegramStepDeps, q: LockRequest, sendCutoff: number): Promise<LockOutcome | LockUnfinished> {
  const age = d.nowSec() - q.requestedAt;
  if (age > LOCK_REQUEST_SILENT_SEC) return 'dropped-old';
  if (age > LOCK_REQUEST_TTL_SEC) return 'expired';
  let a: AccountLock;
  try {
    a = (await readProtectedAccount(d.r, q.wallet)) satisfies AccountLock;
  } catch (err) {
    if (err instanceof PastRunDeadline) throw err;
    d.sender.noteUnread(`lock:${q.wallet}`, `its account's settings (${shortErr(err)})`);
    return 'unread';
  }
  if (noVault(a)) return 'no-vault';
  // A lock set since the newest request already did everything they asked:
  // a lock drops every loosening change pending when it is set, and one
  // asked for after it is newer than the request, so it is not the
  // keeper's to cancel. (The request's time is the agent's clock and the
  // lock's the chain's; they agree to within seconds.)
  if (a.locked && a.lockedAt >= BigInt(q.requestedAt)) {
    d.markLocked(q.wallet);
    return 'already-locked';
  }
  // Locked before the request, the vault is locked again: the chain drops
  // every pending loosening change on a repeat lock too, and answering
  // "already locked" without the call would leave an unlock asked for since
  // the first lock to mature, perhaps in this very run.
  const wasLocked = a.locked;
  // A lock starts only inside the step's share of the read window (never
  // past the read cutoff), so its report fits in the run and the releases
  // after it keep their time.
  if (Date.now() >= Math.min(sendCutoff, d.r.cutoff)) return 'no-time';
  const res = await d.sender.call('lock', q.wallet, 'lockVaultFor', [q.wallet]);
  if (res === 'landed') {
    d.markLocked(q.wallet);
    return wasLocked ? 'locked-again' : 'locked';
  }
  if (res === 'skipped' || res === 'idle') return d.sender.stopped ? 'stopped' : 'no-send-left';
  if (res === NOT_GRANTED) return 'not-allowed';
  if (res === 'NoVaultToLock') return 'no-vault';
  return `refused: ${res}`;
}

// ─── Alerts ─────────────────────────────────────────────────────────────────

/** What the alert step did this run. */
export interface AlertReport {
  /** Alerts at least one channel accepted. */
  sent: number;
  /** Alerts every channel refused for good (a chat that blocked the bot, a
   *  Push rail that cannot send): passed over, never retried. */
  undelivered: number;
  /** Alerts no channel accepted this run but one may on another try: the
   *  step stopped there, and the next run sends it again (until it is
   *  `ALERT_MAX_AGE_SEC` old, when it is counted stale). */
  retrying: number;
  /** Events past `ALERT_MAX_AGE_SEC` when first read. */
  stale: number;
  /** Events whose owner has no chat linked and no Push subscription. */
  unsubscribed: number;
  /** VLT-602 copies of a recovery step at least one channel of a signer or
   *  of the recovery address accepted. */
  copies: number;
  /** Copies not sent: whom to copy could not be read, or every channel
   *  refused or would only take it on a later try (a copy is not retried). */
  copiesMissed: number;
}

/**
 * Alert the owners of this run's page of events. `d.r` bounds the step: the
 * pass gives it a share of the read window (`runWindow.leadStageCutoffMs`),
 * so a slow channel cannot use the time the LOCK step and the releases after
 * it need. Its reads stop there, and so do its sends: none starts at or past
 * the stage's cutoff. Where the step stopped is written after every alert
 * that went out, by `writeCutoff` (the pass's own, later read cutoff), so a
 * run cut short never repeats the alerts it already sent.
 */
export async function alertOwners(d: TelegramStepDeps, writeCutoff: number = d.r.cutoff): Promise<AlertReport> {
  const report: AlertReport = { sent: 0, undelivered: 0, retrying: 0, stale: 0, unsubscribed: 0, copies: 0, copiesMissed: 0 };
  // The late ranges first. Which of the two tells an event is a fact of the
  // event (`LedgerRow.arrivedLate`), never of where a cursor stands: a run
  // that could not read the ranges leaves theirs to a later run, untold.
  await alertLate({ ...d, r: d.r.withCutoff(leadStageCutoffMs(Date.now(), d.r.cutoff, LATE_ALERT_SHARE)) }, writeCutoff, report);
  let place: AlertPlace;
  let page: Awaited<ReturnType<EventLedger['page']>>;
  try {
    const stored = await boundedCall(d.r.cutoff, 'the alert cursor', () => d.cursors.get([ALERT_NEXT_ITEM]));
    place = decodePlace(stored.get(ALERT_NEXT_ITEM));
    page = await alertPage(d, place.after, null);
  } catch (err) {
    if (!(err instanceof PastRunDeadline)) throw err;
    d.sender.noteUnread('alert', `the alert cursor or the event ledger by the step's cutoff (${shortErr(err)})`);
    return report;
  }
  if (page === null) {
    d.sender.noteUnread('alert', 'the event ledger of protected-account events');
    return report;
  }
  d.onAlertScan?.();
  await workAlerts(
    d,
    {
      page,
      place,
      turns: 'ownerAlerts',
      tells: (row) => row.arrivedLate !== true,
      fresh: (row) => recent(d, row.blockAt),
      late: false,
      save: (now) => boundedCall(writeCutoff, 'the alert cursor', () => d.cursors.put(ALERT_NEXT_ITEM, now)),
    },
    report,
  );
  return report;
}

/** Whether `at` is recent enough to alert on. */
const recent = (d: TelegramStepDeps, at: number) => d.nowSec() - at <= ALERT_MAX_AGE_SEC;

/**
 * A page of the ledger after `after`, or from `start` when nothing is worked
 * yet. The page starts at the cursor's BLOCK, not after its row: the rows of
 * the cursor's transaction already worked are read again as context, so a run
 * that resumes inside a transaction classifies it whole (#4890).
 */
async function alertPage(d: TelegramStepDeps, after: LedgerPos | null, start: LedgerPos | null): Promise<Awaited<ReturnType<EventLedger['page']>>> {
  const read = (from: LedgerPos | null) => boundedCall(d.r.cutoff, 'the event ledger', () => d.ledger.page(d.chainId, ALERT_EVENTS, from, ALERT_PAGE));
  const page = await read(after === null ? start : { block: after.block, log: -1 });
  // A block holding a full page of rows already worked: page from the cursor
  // itself, without context, rather than make no progress.
  if (page !== null && after !== null && page.more && !page.rows.some((r) => posAfter(r, after))) return read(after);
  return page;
}

/**
 * The alerts of events that arrived late (`LateLedger`): a vault's own events
 * whose read a node refused, read again after the alert cursor passed their
 * blocks. Each range is told once, in the order the ranges arrived, and each
 * message opens by saying when the event happened.
 *
 * An event is told when it was recent at the time its range was refused, so
 * it would have been told then, and when the range arrived recently: the same
 * age rule as any alert, counted from when the event could first be read. Only
 * the rows that arrived late are told, since the platform's were there all
 * along; the ordinary cursor passes them wherever it stands.
 */
async function alertLate(d: TelegramStepDeps, writeCutoff: number, report: AlertReport): Promise<void> {
  try {
    const stored = await boundedCall(d.r.cutoff, 'the late-alert cursor', () => d.cursors.get([ALERT_LATE_ITEM]));
    const [id, at] = (stored.get(ALERT_LATE_ITEM) ?? '0/').split('/');
    let done = Number(id);
    let place = decodePlace(at);
    const save = (value: string) => boundedCall(writeCutoff, 'the late-alert cursor', () => d.cursors.put(ALERT_LATE_ITEM, value));
    const ranges = await boundedCall(d.r.cutoff, 'the ranges that arrived late', () => d.ledger.lateRanges(d.chainId, done, ALERT_LATE_RANGES));
    if (ranges === null) {
      d.sender.noteUnread('alert', 'the ranges of vault events that arrived late');
      return;
    }
    for (const range of ranges) {
      // A place kept for another range (this one's was removed) is dropped.
      if (place.after !== null && (place.after.block < range.from || place.after.block > range.to)) place = { after: null, ahead: [] };
      for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const read = await alertPage(d, place.after, { block: range.from, log: -1 });
        if (read === null) {
          d.sender.noteUnread('alert', 'the vault events of a range that arrived late');
          return;
        }
        const inRange = read.rows.filter((r) => r.block <= range.to);
        const page = { rows: inRange, more: read.more && inRange.length === read.rows.length };
        // eslint-disable-next-line no-await-in-loop
        const next = await workAlerts(
          d,
          {
            page,
            place,
            turns: 'lateOwnerAlerts',
            tells: (row) => row.arrivedLate === true,
            fresh: (row) => recent(d, range.arrivedAt) && row.blockAt >= range.since - ALERT_MAX_AGE_SEC,
            late: true,
            save: (now) => save(`${done}/${now}`),
          },
          report,
        );
        // Something in the page waits: the next run goes on from here.
        if (next === null) return;
        place = next;
        if (!page.more) break;
      }
      done = range.id;
      place = { after: null, ahead: [] };
      // eslint-disable-next-line no-await-in-loop
      await save(`${done}/`);
    }
  } catch (err) {
    if (!(err instanceof PastRunDeadline)) throw err;
    d.sender.noteUnread('alert', `the late alerts by their cutoff (${shortErr(err)}); sent next run`);
  }
}

/** One page of events to tell, and by which rules. */
interface AlertWork {
  page: { rows: readonly LedgerRow[]; more: boolean };
  place: AlertPlace;
  /** Whose turns these are (`itemTurns.ts`). */
  turns: string;
  /** Whether a row is this work's to tell; one that is not is passed. */
  tells: (row: LedgerRow) => boolean;
  /** Whether a row is recent enough to tell. */
  fresh: (row: LedgerRow) => boolean;
  /** The messages say when the event happened. */
  late: boolean;
  /** Write how far this got ({@link encodePlace}). */
  save: (place: string) => Promise<void>;
}

/** Tell the owners of one page of events. Returns the place past the page once
 *  every row of it is finished; null while one still waits. */
async function workAlerts(d: TelegramStepDeps, work: AlertWork, report: AlertReport): Promise<AlertPlace | null> {
  const { place } = work;
  const { after } = place;
  const { rows, dropped, replaced } = alertRows(work.page.rows, work.page.more, after);
  // The rows this step is finished with. The cursor stands before the first
  // one it is not; the finished ones past that are kept by position, so an alert
  // that waits holds back only its own owner's, and none is sent twice.
  const finishedRows = new Set(place.ahead);
  let written = encodePlace(place);
  const reached = (): AlertPlace => {
    let at: LedgerPos | null = after;
    const ahead: string[] = [];
    let contiguous = true;
    for (const row of rows) {
      if (after !== null && !posAfter(row, after)) continue;
      const finished = finishedRows.has(encodePos(row));
      if (!finished) contiguous = false;
      else if (contiguous) at = { block: row.block, log: row.log };
      else ahead.push(encodePos(row));
    }
    return { after: at, ahead };
  };
  const checkpoint = async () => {
    const now = encodePlace(reached());
    if (now === written) return;
    try {
      await work.save(now);
      written = now;
    } catch {
      // Unwritten, the next run sends from the last place written.
    }
  };
  // Who else hears of a recovery step, read once per account this step.
  const copiesTo = new Map<string, Recipients | null>();
  // Each row still to be worked, with the owner it is for: known before the
  // order is set, because the turns are the owners'.
  const pending = rows.filter((row) => (after === null || posAfter(row, after)) && !finishedRows.has(encodePos(row)));
  const works = await addressed(d, pending, dropped, replaced, work);
  // Owners with an alert that waits: their later ones wait behind it, in
  // order. Every other owner's go on. One that waited last run is worked after
  // the others (`itemTurns.ts`), and a few in a row waiting is the channel or
  // the endpoint, not the owners, so the step stops.
  const waiting = new Set<string>();
  const turns = turnsOf(work.turns, d.chainId, d.diamond, { everyMs: d.cadenceMs, windows: 1 });
  let waitingInARow = 0;
  try {
    for (const w of turns.order(works, (x) => x.turn)) {
      const { row, step, own, account, manager } = w;
      let finished = true;
      let wentOut = false;
      if (!own && step === null) {
        // Not a step (or a duplicate of one): nobody to tell.
      } else if (!w.fresh) {
        report.stale += 1;
      } else if (waiting.has(w.turn)) {
        continue;
      } else if (account === 'unread') {
        d.sender.noteUnread('alert', `the owner of borrowing ${String(row.args.borrowingId)} (a gather)`);
        finished = false;
      } else if (account !== null) {
        if (manager === null) {
          d.sender.noteUnread('alert', `whom ${account}'s alerts go to (its protected-account settings)`);
          finished = false;
        } else {
          let sub: Subscriber | null;
          try {
            // eslint-disable-next-line no-await-in-loop
            sub = await boundedCall(d.r.cutoff, 'the subscription', () => d.store.subscriber(d.chainId, manager));
          } catch (err) {
            if (err instanceof PastRunDeadline) throw err;
            d.sender.noteUnread('alert', `the owner's subscription (${shortErr(err)})`);
            break;
          }
          // eslint-disable-next-line no-await-in-loop
          const alert = own ? await ownAlert(d, row.kind, row.args, account, manager) : await stepAlert(d, step!, replaced.has(rowKey(row)), account, manager);
          if (alert === 'wait') {
            finished = false;
          } else if (alert === 'skip') {
            // An event this step cannot put into words alerts nobody.
            report.undelivered += 1;
          } else {
            // eslint-disable-next-line no-await-in-loop
            const outcome = await sendOne(d, account, manager, sub, alert, work.late ? row.blockAt : null);
            wentOut = true;
            if (outcome.telegram === 'off' && outcome.push === 'off') {
              // No chat linked and no Push subscription: nobody to tell.
              report.unsubscribed += 1;
            } else if (delivered(outcome)) {
              // One channel is enough: an owner told once is warned, and a
              // second try would repeat it on the channel that worked.
              report.sent += 1;
            } else if (worthRetrying(outcome)) {
              // Keep its place: the next run sends it again, and this owner's
              // later events wait behind it rather than overtake it.
              report.retrying += 1;
              finished = false;
              wentOut = false;
            } else {
              report.undelivered += 1;
            }
            if (finished && step !== null && COPIED_STEPS.has(step.kind)) {
              // VLT-602: a step of the recovery address is also told to the
              // signers and, on a recovered account, to the recovery address
              // in force. Once, after the manager's own alert is settled: a
              // copy is best effort and never holds the owner's place.
              // eslint-disable-next-line no-await-in-loop
              await sendCopies(d, copiesTo, account, row.block, manager, alert, work.late ? row.blockAt : null, report);
            }
          }
        }
        // A row whose vault cannot be read alerts nobody, and keeps its place.
      }
      if (!finished) {
        waiting.add(w.turn);
        turns.tried(w.turn);
        waitingInARow += 1;
        if (waitingInARow >= UNFINISHED_IN_A_ROW) break;
        continue;
      }
      finishedRows.add(encodePos(row));
      if (wentOut) waitingInARow = 0;
      // eslint-disable-next-line no-await-in-loop
      if (wentOut) await checkpoint();
    }
  } catch (err) {
    if (!(err instanceof PastRunDeadline)) throw err;
    d.sender.noteUnread('alert', `the rest of the page, past the step's cutoff (${shortErr(err)}); sent next run`);
  }
  await checkpoint();
  const waits = pending.some((row) => !finishedRows.has(encodePos(row)));
  return waits ? null : reached();
}

/**
 * The wallet that manages `account` now, which is whom its alerts go to: the
 * account's own wallet, or its controller once a replacement retired it
 * (`LibProtectedAccount.manager`). A retired account's events still name the
 * old wallet, which lost every right over it, so alerting that wallet's
 * channels would warn the wrong person and leave the owner unwarned (Codex
 * #3092 r9). Read at the head, once per account a step; null when it could
 * not be read, and the alert then waits.
 */
export async function managerOf(d: TelegramStepDeps, cutoff: number, account: Address): Promise<Address | null> {
  try {
    const a = await boundedCall(cutoff, "the account's settings", () => readProtectedAccount(d.r, account));
    return a.retired ? lower(a.controller) : account;
  } catch {
    return null;
  }
}

/**
 * The owner of a borrowing, the vault a queued gather into it is about. Read
 * at the head, once per borrowing a step; `unread` when the read failed (the
 * alert then waits), null for a borrowing with no owner (nobody to tell).
 */
async function borrowingOwner(d: TelegramStepDeps, cutoff: number, id: bigint | null): Promise<Address | null | 'unread'> {
  if (id === null) return null;
  try {
    const v = await boundedCall(cutoff, "the borrowing's owner", () => d.r.one<{ owner: string }>('getBorrowing', [id]));
    const owner = lower(v?.owner);
    return owner === ZERO ? null : owner;
  } catch {
    return 'unread';
  }
}

/** An event still to be alerted, and whom it is for. */
interface AddressedRow {
  row: LedgerRow;
  /** The step it announces; null for an event with its own alert, or none. */
  step: ProtectionStep | null;
  own: boolean;
  /** Recent enough to alert. */
  fresh: boolean;
  /** The vault it is about: null for nobody, `unread` when that is not known. */
  account: Address | null | 'unread';
  /** Whom that vault's alerts go to; null when it could not be read. */
  manager: Address | null;
  /** Whose turn it takes: the wallet that hears of it, or the nearest name for
   *  that wallet the reads gave. An event that alerts nobody has its own. */
  turn: string;
}

/**
 * `rows` with whom each is for. One owner's events may name it as an account,
 * an owner, a vault, a retired account it manages or only a borrowing, so the
 * owner is read before the turns are set: named by the event's own words, one
 * owner's alerts would take several turns and pass each other. Only a recent
 * event is looked up, each vault and borrowing once, side by side, within
 * half of the step's time, so a read that hangs leaves the others theirs.
 */
async function addressed(d: TelegramStepDeps, rows: readonly LedgerRow[], dropped: ReadonlySet<LedgerRow>, replaced: ReadonlySet<string>, rules: Pick<AlertWork, 'tells' | 'fresh'>): Promise<AddressedRow[]> {
  const cutoff = leadStageCutoffMs(Date.now(), d.r.cutoff, 0.5);
  const once = <K, V>(read: (key: K) => Promise<V>) => {
    const seen = new Map<K, Promise<V>>();
    return (key: K) => {
      const had = seen.get(key) ?? read(key);
      seen.set(key, had);
      return had;
    };
  };
  const ownerOf = once((id: bigint | null) => borrowingOwner(d, cutoff, id));
  const manages = once((account: Address) => managerOf(d, cutoff, account));
  return Promise.all(
    rows.map(async (row): Promise<AddressedRow> => {
      // A role change restating a step of the same transaction: the step's
      // own alert says it.
      const tells = rules.tells(row);
      const step = dropped.has(row) || !tells ? null : classifyProtectionStep(asLog(row), row.blockAt);
      const own = tells && OWN_ALERT.has(row.kind) && !(row.kind === 'ReplacementProposed' && replaced.has(rowKey(row)));
      const fresh = rules.fresh(row);
      const nobody = { row, step, own, fresh, account: null, manager: null, turn: `event:${encodePos(row)}` };
      if (!fresh || (!own && step === null)) return nobody;
      // A gather names no vault: its vault is the borrowing's owner.
      const gather = row.kind === GATHER_EVENT || row.kind === GATHER_CANCELLED;
      const account = gather ? await ownerOf(uint(row.args.borrowingId)) : own ? lower(row.args.account) : lower(step?.account);
      if (account === null) return nobody;
      if (account === 'unread') return { ...nobody, account, turn: `borrowing:${String(row.args.borrowingId)}` };
      const manager = await manages(account);
      return { ...nobody, account, manager, turn: manager ?? account };
    }),
  );
}
const ZERO = '0x0000000000000000000000000000000000000000';

/** One of the four events with their own alert (`OWN_ALERT`), as data, `wait`
 *  when a read it needs is not available yet, or `skip` for an event it
 *  cannot put into words. It names the vault (`account`); `manager` is who
 *  receives it. */
async function ownAlert(
  d: TelegramStepDeps,
  kind: string,
  args: Record<string, unknown>,
  account: Address,
  manager: Address,
): Promise<TelegramAlert | 'wait' | 'skip'> {
  switch (kind) {
    case 'VaultLocked':
      return { kind: 'locked', by: lower(args.by) };
    case GATHER_EVENT: {
      const loanId = uint(args.loanId);
      const borrowingId = uint(args.borrowingId);
      const by = lower(args.setBy);
      const effectiveAt = uint(args.effectiveAt);
      if (loanId === null || borrowingId === null || by === null || effectiveAt === null) return 'skip';
      if (loanId > BigInt(Number.MAX_SAFE_INTEGER) || borrowingId > BigInt(Number.MAX_SAFE_INTEGER) || effectiveAt < 1n || effectiveAt > 2n ** 40n) return 'skip';
      return { kind: 'gather', loanId: Number(loanId), borrowingId: Number(borrowingId), by, effectiveAt: Number(effectiveAt) };
    }
    case 'ReplacementProposed': {
      const nominee = lower(args.nominee);
      const by = lower(args.by);
      return nominee === null || by === null ? 'skip' : { kind: 'replacement', nominee, by };
    }
    case 'PayoutQueued': {
      const id = uint(args.id);
      const recipient = lower(args.recipient);
      if (id === null || recipient === null) return 'skip';
      let code: bigint;
      let priceHeld: boolean;
      try {
        code = BigInt(await d.r.one<number | bigint>('requestCode', [id]));
        // Why the withdrawal limit held it is on its row, not in the event.
        priceHeld = Number((await d.r.one<{ limitReason: number }>('getPendingPayout', [id])).limitReason) === HELD_FOR_PRICE;
      } catch (err) {
        if (err instanceof PastRunDeadline) throw err;
        d.sender.noteUnread(`alert:${id}`, `its request code and what holds it (${shortErr(err)})`);
        return 'wait';
      }
      // The app's own rendering of the code (`formatRequestCode`), so the two
      // match; a value it will not render is not printed as a code.
      const shown = formatRequestCode(code);
      if (shown === null) {
        d.sender.noteUnread(`alert:${id}`, 'its request code (not a 30-bit value)');
        return 'wait';
      }
      const what = await describeAsset(d, Number(args.kind), lower(args.asset), uint(args.tokenId) ?? 0n, uint(args.amount) ?? 0n);
      const releaseAt = Number(uint(args.releaseAt) ?? 0n);
      return { kind: 'payout', what, recipient, releaseAt, code: shown, lockHint: await lockWouldWork(d, account, manager), ...(priceHeld ? { priceHeld: true as const } : {}) };
    }
    default:
      return 'skip';
  }
}

/**
 * #4890 — a protection step as its alert, from the one classifier's reading,
 * or `skip` for a step the agent would refuse. Figures the classifier carries
 * raw are formatted here, where the token can be read: a payout's amount,
 * what arrived and what stays queued, and a Ready top-up's amount. A step that
 * still waits says whether a LOCK from the linked chat would end it; a step
 * already done or ended offers nothing to lock against. `replaced` marks a
 * first replacement proposal that moved a waiting nominee in the same
 * transaction: it is the replacement asked again.
 */
async function stepAlert(
  d: TelegramStepDeps,
  step: ProtectionStep,
  replaced: boolean,
  account: Address,
  manager: Address,
): Promise<TelegramAlert | 'wait' | 'skip'> {
  const phase = replaced && step.phase === 'requested' ? 'replaced' : step.phase;
  let payout: StepPayoutFigures | null = null;
  if (step.payout !== undefined && (step.kind === 'payout' || step.kind === 'payoutPart')) {
    const p = step.payout;
    // A release names no asset kind or token id: the payout's own record
    // does, and keeps them in every state, so they are read from it rather
    // than assumed fungible.
    let kind = p.assetKind;
    let tokenId = p.tokenId === null ? null : BigInt(p.tokenId);
    if (kind === null || tokenId === null) {
      const id = step.value === null ? null : BigInt(step.value);
      if (id === null) return 'skip';
      try {
        const row = await d.r.one<{ kind: number | bigint; tokenId: bigint }>('getPendingPayout', [id]);
        kind = Number(row.kind);
        tokenId = BigInt(row.tokenId);
      } catch (err) {
        if (err instanceof PastRunDeadline) throw err;
        d.sender.noteUnread(`alert:${id}`, `the asset of payout ${id} (${shortErr(err)})`);
        return 'wait';
      }
    }
    const assetKind = kind;
    const assetId = tokenId;
    const fig = async (v: string | null): Promise<string | null> =>
      v === null ? null : describeAsset(d, assetKind, lower(p.asset), assetId, BigInt(v));
    payout = { amount: await fig(p.amount), received: await fig(p.delivered), remaining: await fig(p.remaining) };
  }
  const topUp = step.kind === 'readyTopUp' && step.value !== null && step.subject !== null;
  const alert: TelegramAlert = {
    kind: 'protectionStep',
    step: step.kind,
    phase,
    subject: step.subject,
    other: step.other,
    ref: step.ref,
    by: step.by,
    effectiveAt: phase === 'requested' ? step.effectiveAt : null,
    lockHint: phase === 'requested' ? await lockWouldWork(d, account, manager) : false,
    payout,
    value: step.value,
    amount: topUp ? await describeAsset(d, 0, lower(step.subject), 0n, BigInt(step.value!)) : null,
    exit: step.exit ?? null,
    until: step.until ?? null,
  };
  // The shape the agent accepts, checked here so a value it would refuse
  // (a zero wait, a figure out of shape) is not sent to be refused there.
  return parseAddressedAlert({ chainId: d.chainId, wallet: account, alert }) === null ? 'skip' : alert;
}

/** The events with their own alert rather than a step's. A replacement
 *  proposal that moved a waiting nominee is the step instead (asked again). */
const OWN_ALERT = new Set(['VaultLocked', 'PayoutQueued', 'ReplacementProposed', GATHER_EVENT]);

/** The steps of the recovery address and of a clawback, which VLT-602 has
 *  told to the signers and to a recovered account's recovery address too. */
const COPIED_STEPS: ReadonlySet<ProtectionStepKind> = new Set(['recoveryAddress', 'recoveryClear', 'recoveryClaim', 'clawback']);

/** A ledger row's place, as the classifier's de-duplication names it. */
const rowKey = (row: LedgerRow): string => `${row.tx.toLowerCase()}:${row.log}`;

/** A ledger row in the log shape the classifier reads. */
function asLog(row: LedgerRow): ProtectionSourceLog {
  return { eventName: row.kind, args: row.args, blockNumber: BigInt(row.block), logIndex: row.log, transactionHash: row.tx };
}

/**
 * The page's rows this run works, and which of them the classifier sets aside:
 * `dropped`, a role change that restates a step of the same transaction, and
 * `replaced`, a replacement proposal that moved a waiting nominee. Both are
 * read across one transaction, so when the page stops inside a transaction
 * (more rows follow) its trailing rows of that transaction wait for the next
 * run, which reads them whole. A page whose only rows still to be worked are
 * in its last transaction is worked as it is: it cannot be cut shorter, and
 * the next run starts after it. Rows at or before `after` (the cursor) are
 * the cursor's own block read again: they are classified with their
 * transaction, so a run that resumes inside one (a retried alert, a cutoff)
 * reads it as the first run did, and are not worked again.
 */
function alertRows(
  all: readonly LedgerRow[],
  more: boolean,
  after: LedgerPos | null,
): { rows: LedgerRow[]; dropped: Set<LedgerRow>; replaced: Set<string> } {
  let rows = [...all];
  if (more && rows.length > 0) {
    // The ledger is in block and log order, so a transaction's rows are
    // contiguous: the last one's start where its run begins. It is held back
    // only when a row before it is still to be worked, so the run moves on.
    const last = rows[rows.length - 1].tx.toLowerCase();
    let start = rows.length - 1;
    while (start > 0 && rows[start - 1].tx.toLowerCase() === last) start -= 1;
    if (rows.slice(0, start).some((r) => after === null || posAfter(r, after))) rows = rows.slice(0, start);
  }
  const logs = rows.map((row) => ({ ...asLog(row), row }));
  const { logs: kept, replaced } = withoutDuplicateRoleChanges(logs);
  const keptRows = new Set(kept.map((l) => l.row));
  const dropped = new Set(rows.filter((r) => !keptRows.has(r)));
  return { rows, dropped, replaced };
}

/**
 * One alert to one recipient: Telegram always (only the agent knows whether
 * the recipient linked a chat, and it answers `off` when not), Push only to a
 * subscriber and without the LOCK hint, which only a linked chat can act on.
 * A send is not bounded once started, so none starts past the step's cutoff.
 */
export async function sendOne(
  d: TelegramStepDeps,
  account: Address,
  to: Address,
  sub: Subscriber | null,
  alert: TelegramAlert,
  /** When the event happened, for a late alert; else null. */
  happenedAt: number | null,
): Promise<DeliveryOutcome> {
  if (Date.now() >= d.r.cutoff) throw new PastRunDeadline('owner alerts: the step reached its cutoff');
  const message: AddressedAlert = { chainId: d.chainId, wallet: account, ...(to !== account ? { to } : {}), ...(happenedAt === null ? {} : { happenedAt }), alert };
  const hinted = alert.kind === 'payout' || alert.kind === 'change' || alert.kind === 'protectionStep' || alert.kind === 'changeReady';
  const push = hinted ? { ...message, alert: { ...alert, lockHint: false } } : message;
  try {
    return await d.notify({
      diamond: d.diamond,
      message,
      push: sub?.push ? { subscriber: to, locale: sub.locale ?? null, chainName: String(d.chainId), message: push } : null,
    });
  } catch (err) {
    if (err instanceof PastRunDeadline || err instanceof EpochFenceRefusal) throw err;
    // A send that threw (the network) may go on another try.
    return { telegram: 'retry', push: 'off' };
  }
}

/**
 * VLT-602 — a step of the recovery address told to the account's signers and,
 * on a recovered account, to its recovery address in force, besides the
 * manager. The recipients are those of the account just before the step's
 * block together with those at the head, read once per account and block a
 * step: a step that clears the signers (a switch-off drops a pending
 * recovery address after the signer list is emptied) or a signer removed
 * since still hears of it. Best effort: a copy that is refused, or that a
 * channel would take on another try, is counted and not repeated, so it never
 * holds the manager's alerts back. A copy never offers LOCK, which locks only
 * the sender's own vault.
 */
async function sendCopies(
  d: TelegramStepDeps,
  seen: Map<string, Recipients | null>,
  account: Address,
  block: number,
  manager: Address,
  alert: TelegramAlert,
  happenedAt: number | null,
  report: AlertReport,
): Promise<void> {
  const key = `${account}:${block}`;
  let got = seen.get(key);
  if (got === undefined) {
    got = await copyRecipients(d, account, block);
    seen.set(key, got);
    if (got !== null && !got.beforeRead) {
      // Those before the step are unknown (the node no longer keeps that
      // block): the head's are told, and the rest are counted missed.
      d.sender.noteUnread('alert', `${account}'s signers before block ${block} (copies go to its signers now)`);
      report.copiesMissed += 1;
    }
  }
  if (got === null) {
    d.sender.noteUnread('alert', `who else hears of ${account}'s recovery steps (its signers and recovery address)`);
    report.copiesMissed += 1;
    return;
  }
  const copy = alert.kind === 'protectionStep' ? { ...alert, lockHint: false } : alert;
  // Never the manager (told already), nor a retired account's old wallet,
  // which lost every right over it.
  const wallets = got.to.filter((w) => w !== manager && w !== account);
  for (let i = 0; i < wallets.length; i += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const sub = await boundedCall(d.r.cutoff, 'the subscription', () => d.store.subscriber(d.chainId, wallets[i]));
      // eslint-disable-next-line no-await-in-loop
      const outcome = await sendOne(d, account, wallets[i], sub, copy, happenedAt);
      if (delivered(outcome)) report.copies += 1;
      else if (!(outcome.telegram === 'off' && outcome.push === 'off')) report.copiesMissed += 1;
    } catch (err) {
      // Past the step's cutoff the rest are missed, not sent next run: the
      // manager's alert they follow is already out, and its row is worked.
      if (err instanceof PastRunDeadline) {
        report.copiesMissed += wallets.length - i;
        return;
      }
      if (err instanceof EpochFenceRefusal) throw err;
      report.copiesMissed += 1;
    }
  }
}

/** Who hears of a recovery step besides the manager, and whether the state
 *  before the step's block could be read. */
interface Recipients {
  to: Address[];
  beforeRead: boolean;
}

/** The account's signers and, once recovered, its recovery address in force,
 *  each named once: at the head, and just before `block` where the node
 *  still keeps that state. Null when the head cannot be read. */
async function copyRecipients(d: TelegramStepDeps, account: Address, block: number): Promise<Recipients | null> {
  const out = new Set<Address>();
  const add = (state: readonly unknown[], recovery: readonly unknown[]) => {
    for (const s of (state[5] as readonly unknown[]) ?? []) {
      const a = lower(s);
      if (a !== null && a !== ZERO) out.add(a);
    }
    const inForce = lower(recovery[0]);
    if (recovery[3] === true && inForce !== null && inForce !== ZERO) out.add(inForce);
  };
  let vault: Address | null;
  try {
    const [v] = await d.r.one<readonly [Address, boolean, bigint]>('getProtection', [account]);
    vault = lower(v);
    if (vault === null || vault === ZERO) return { to: [], beforeRead: true };
    const [state, recovery] = await Promise.all([
      d.r.one<readonly unknown[]>('protectionState', [], vault),
      d.r.one<readonly unknown[]>('protectionRecovery', [], vault),
    ]);
    add(state, recovery);
  } catch {
    // Unread (past the cutoff too): the copies are missed, never the owner's
    // alert, which is already out.
    return null;
  }
  let beforeRead = true;
  if (block > 0) {
    const at = BigInt(block - 1);
    try {
      const [state, recovery] = await Promise.all([
        d.r.oneAt<readonly unknown[]>(at, 'protectionState', [], vault),
        d.r.oneAt<readonly unknown[]>(at, 'protectionRecovery', [], vault),
      ]);
      add(state, recovery);
    } catch {
      beforeRead = false;
    }
  }
  return { to: [...out], beforeRead };
}

/**
 * Whether a LOCK the subscriber sends from Telegram now would lock this vault,
 * so a payout alert may suggest it (Codex #3092 r10–r12). Every condition is
 * here, in one place, and anything not known reads as no: the alert then
 * gives the app-only advice, which is always true.
 *
 * The off-chain conditions are checked first: this run works LOCK requests
 * (the duty is armed and the keeper can sign); the alert goes to the vault's
 * own wallet (a retired account's go to its controller, whose LOCK would lock
 * the controller's vault). Whether that wallet is linked to a Telegram chat
 * only the agent knows; the hint is in the Telegram message alone, which
 * reaches only a linked chat. The on-chain part is the protocol's own answer:
 * `lockVaultFor(account)` simulated from this keeper, so the grant, protected
 * mode and the global keeper pause are read from the contract rather than
 * from a copy of its rules.
 */
export async function lockWouldWork(d: TelegramStepDeps, account: Address, manager: Address): Promise<boolean> {
  if (!d.lockOn || !d.canSign() || manager !== account) return false;
  try {
    return (await boundedCall(d.r.cutoff, 'the lock simulation', () => d.sender.wouldTake('lockVaultFor', [account]))) === true;
  } catch (err) {
    if (err instanceof PastRunDeadline) throw err;
    return false;
  }
}

/** The asset and amount, from the token's own decimals and symbol; the raw
 *  amount and the token address when those cannot be read. At most 96 plain
 *  characters (the agent's limit for a free field). Every part is bounded on
 *  its own, so nothing is ever cut off the end: a number too long to show
 *  whole keeps its first and last digits around an ellipsis, and a token
 *  symbol is reduced to plain characters and shortened the same visible way. */
export async function describeAsset(d: TelegramStepDeps, kind: number, asset: Address | null, tokenId: bigint, amount: bigint): Promise<string> {
  return plainField(await assetWords(d, kind, asset, tokenId, amount)) ?? '?';
}

async function assetWords(d: TelegramStepDeps, kind: number, asset: Address | null, tokenId: bigint, amount: bigint): Promise<string> {
  const token = asset === null ? '?' : shortAddress(asset);
  if (kind === 1) return `NFT ${token} #${shortDigits(String(tokenId))}`;
  if (kind === 2) return `${shortDigits(String(amount))} × ${token} #${shortDigits(String(tokenId))}`;
  if (asset === null) return `${shortDigits(String(amount))} (raw) ?`;
  try {
    const [decimals, symbol] = await Promise.all([
      d.r.one<number>('decimals', [], asset, erc20Abi),
      d.r.one<string>('symbol', [], asset, erc20Abi),
    ]);
    return `${shortDigits(formatUnits(amount, Number(decimals)))} ${shortLabel(String(symbol))} (${token})`;
  } catch (err) {
    if (err instanceof PastRunDeadline) throw err;
    return `${shortDigits(String(amount))} (raw units) ${token}`;
  }
}

/** Longest number shown whole; a longer one keeps 10 digits at each end. */
const DIGITS_SHOWN = 24;
export function shortDigits(s: string): string {
  return s.length <= DIGITS_SHOWN ? s : `${s.slice(0, 10)}…${s.slice(-10)}`;
}

/** A token's own symbol, which its deployer chose: plain characters only and
 *  at most 24 of them, a longer one ending in an ellipsis. */
const LABEL_SHOWN = 24;
function shortLabel(s: string): string {
  const plain = plainField(s) ?? '?';
  return [...plain].length <= LABEL_SHOWN ? plain : `${[...plain].slice(0, LABEL_SHOWN - 1).join('').trimEnd()}…`;
}

export const lower = (a: unknown): Address | null => {
  const s = String(a ?? '').toLowerCase();
  return /^0x[0-9a-f]{40}$/.test(s) ? (s as Address) : null;
};
export const uint = (v: unknown): bigint | null => {
  const s = String(v ?? '');
  return /^\d+$/.test(s) ? BigInt(s) : null;
};
