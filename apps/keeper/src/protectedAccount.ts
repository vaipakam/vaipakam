// apps/keeper/src/protectedAccount.ts
//
// #3088 / #2984 — the PROTECTED ACCOUNT pass: the permissionless steps of
// protected account mode that nothing else calls on a schedule. Each one is
// open to anyone; without a keeper it waits until the owner, a signer or
// someone else makes the call by hand.
//
// Per chain, per run (every minute): the owner alerts when armed (a warning of
// each protection step, `protectedTelegram.ts`; then a notice of each change
// the owner can apply now, `readyChanges.ts`), then the Telegram LOCK step
// when armed, then:
//
//   RELEASE — pay each queued payout whose delay has passed
//   (`VaultPayoutFacet.releasePayout`). A row is sent only when the
//   chain's own record says it can go: still queued, past its release time by
//   the block's clock, its account not locked and with no open Telegram LOCK
//   request, and, while the account requires a co-sign, co-signed. A payout
//   whose destination has left the account's allowlist is cancelled by the
//   release itself (the asset stays in the vault); the run names it apart
//   from a paid one. A recipient the sanctions screen flags makes the release
//   revert and the row stays queued: the run names the refusal and tries
//   again next run. A payout that would arrive below the least its owner
//   named is refused too, and that is final until the owner cancels it: the
//   run records it, tells the owner once and tries it no more
//   (`shortPayouts.ts`). A payout the withdrawal limit covers only in part is
//   paid that part and asked again at the time the chain names for it, not
//   every run; one it lets nothing out of waits (`payoutParts.ts`). A row the
//   release would only close (its destination was removed, the account was
//   replaced, or a lock was taken after it) is sent at once, whatever its
//   date: that moves nothing, and frees what the row holds.
//
// A waiting change of an account's protection is not among this pass's sends:
// the owner applies it, or the new wallet for a replacement (#5092).
//
// The work is nominated by the indexer's event ledger (`PayoutQueued`). The
// step reads its own page a run, from where the last run stopped and wrapping
// round, above a floor every row before which is finished
// (`ledgerRotation.ts`). A row is finished only when the chain shows it so at
// the finalized block: a payout no longer queued. Every decision is the
// chain's own record against the chain's own clock; a row only nominates.
// A page's records and the settings of the accounts its events name are read
// in one batch, so the settings never wait behind the records; and each run
// tries the page from a different row (`ledgerRotation.attemptOrder`), so a
// run of slow refusals at its top cannot keep a row below them unsent.
//
// Every call is simulated on the current state first and waits for its
// receipt before the next (`stepSender.ts`). None carries value from the
// keeper, and none moves value to it: a release pays the account's own
// recipient from the account's own vault. Needs no on-chain role.
//
// Gated by KEEPER_ENABLED + PROTECTED_ACCOUNT_ENABLED. Ships disarmed.

import { decodeEventLog, type Abi, type Address, type Hex, type PublicClient } from 'viem';
import {
  BorrowingFacetABI,
  OutflowLimitViewFacetABI,
  ProtectedAccountFacetABI,
  VaipakamDiamondABI,
  VaipakamNFTFacetABI,
  VaipakamVaultImplementationABI,
  VaultDepositoryFacetABI,
  VaultPayoutFacetABI,
  VaultProtectionABI,
  VaultProtectionReadsABI,
} from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import { reportScan } from './stepStatus';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, subStepArmed, type KeeperContext } from './keeper';
import { AlertDelivery, type Alert, type DeliveryOutcome } from './alertDelivery';
import { agentClientOf, agentUnconfiguredReason } from './agentClient';
import { alertOwners, protectedStoreOf, LOCK_REQUEST_TTL_SEC, lockFromTelegram, lower, uint, type AlertReport, type LockResult, type ProtectedStore, type TelegramStepDeps } from './protectedTelegram';
import type { PassTick } from './passSchedule';
import { deadlineClient, PastRunDeadline } from './batchRead';
import { shortErr } from './callErrors';
import { d1EventLedger, type EventLedger, type LateLedger, type LedgerRow } from './eventLedger';
import { attemptOrder, readLedgerRotation, type LedgerRotation } from './ledgerRotation';
import { d1ScanCursors, type FinalBlock, type ScanCursors } from './scanCursors';
import { boundedCall, PassReader } from './passReader';
import { announceReadyChanges, d1NoticeMarks, type NoticeMarks, type ReadyReport } from './readyChanges';
import { heldLabel, PayoutParts, payoutWaitOf } from './payoutParts';
import { ShortPayouts } from './shortPayouts';
import { StepSender } from './stepSender';
import { leadStageCutoffMs, runIndex } from './runWindow';
import { VAULT_PROTECTION_VIEWS_ABI } from '@vaipakam/lib/protectedAccountView';
import type { DiamondProtection, VaultProtectionPending, VaultProtectionState } from '@vaipakam/lib/protectedAccountView';
import { accountFrom, noVault, protectionRead, vaultReads, type ProtectedAccount } from './protectedVault';
import { readClient } from './providers';

/** Only the functions and events this pass names, plus every Diamond error. */
const PICK: ReadonlySet<string> = new Set([
  'releasePayout',
  'lockVaultFor',
  'requestCode',
  'getPendingPayout',
  'payoutNeedsCosign',
  'payoutReleaseCancels',
  'payoutWait',
  // #3379 B2: the Diamond names the account's vault and keeps the co-sign
  // setting; the vault holds the rest of the record. The two calls that apply
  // a waiting change are only ever simulated here (`readyChanges.ts`).
  'getProtection',
  'finalizeSettingChanges',
  'protect',
  'protectionState',
  'vaultOwner',
  'changeAskedAt',
  'changeDates',
  'replacementProposal',
  'PayoutReleased',
  'PayoutPartlyReleased',
  'PayoutCancelled',
  // The owner of a borrowing a gather is queued into (the alert's vault).
  'getBorrowing',
  // VLT-602: a recovered account's recovery address in force, told of its
  // recovery steps with the signers.
  'protectionRecovery',
]);
const pick = (abi: unknown) => (abi as Abi).filter((x) => x.type === 'error' || ('name' in x && PICK.has(x.name)));
export const ABI = dedupe([
  ...pick(VaultPayoutFacetABI),
  ...pick(OutflowLimitViewFacetABI),
  ...pick(VaipakamNFTFacetABI),
  ...pick(ProtectedAccountFacetABI),
  ...pick(VaultDepositoryFacetABI),
  ...pick(VaipakamVaultImplementationABI),
  ...pick(BorrowingFacetABI),
  // The pending setting times, the lock time and the replacement's tally.
  ...(VAULT_PROTECTION_VIEWS_ABI as unknown as Abi),
  // The vault's protected-mode rules: its errors (a `protect` call reverts
  // with them) and the views its read part answers at the vault's address.
  ...pick(VaultProtectionABI),
  ...pick(VaultProtectionReadsABI),
  ...(VaipakamDiamondABI as Abi).filter((x) => x.type === 'error'),
]);

function dedupe(abi: Abi): Abi {
  const seen = new Set<string>();
  return abi.filter((x) => {
    const k = JSON.stringify(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }) as Abi;
}

/** The pass's cadence, in seconds; the scheduler reads it from here. A
 *  release is due to the second its delay ends, so a run every minute keeps
 *  the wait the owner chose from growing by more than that. */
export const PASS_CADENCE_SEC = 60;
/** Sends per step per chain per run. Each step has its own share, so a
 *  long payout queue cannot leave a LOCK unsent, and a burst of Telegram LOCK
 *  requests cannot hold back the releases (`StepSender.stepBudgets`). */
export const STEP_SENDS: Readonly<Record<string, number>> = { lock: 4, release: 4 };
/** The share of the read window the owner alerts may use. They run first,
 *  so no receipt wait holds them back; the share keeps a slow channel from
 *  using the time the LOCK step and the releases after them need. */
export const ALERT_STAGE_SHARE = 1 / 3;
/** The share of what is left of the read window the LOCK step may start
 *  locks in. It runs before every release, so without a bound a stream of
 *  LOCK requests with slow receipts would take the whole window each run and
 *  no release would ever run (Codex #3092 r10). A lock started
 *  inside the share may finish past it; the releases keep the rest. */
export const LOCK_STAGE_SHARE = 1 / 2;

/** Sends per chain per run: every step's share, and no more. */
export const MAX_SENDS_PER_RUN = Object.values(STEP_SENDS).reduce((a, b) => a + b, 0);
export const RECEIPT_TIMEOUT_MS = 30_000;
/** Ledger rows read per run, rotating above the step's floor. */
export const PAGE = 200;
export const PAYOUT_FLOOR_ITEM = 'payout-floor';
export const PAYOUT_NEXT_ITEM = 'payout-next';

/** `LibProtectedAccount.ROW_*`. */
const ROW_QUEUED = 1;
/** A row the chain does not hold reads as state 0 (never queued). */
const ROW_NONE = 0;

export const PAYOUT_EVENT = 'PayoutQueued';
/** Refusals that mean another caller got there first. */
export const RACES = new Set(['RowNotQueued']);
export const PAUSED_REFUSAL = 'EnforcedPause';
/** The account's protected record (`protectedVault.ts`). */
export type { ProtectedAccount } from './protectedVault';

interface PendingPayout {
  user: Address;
  kind: number;
  state: number;
  cosigned: boolean;
  releaseAt: bigint;
  asset: Address;
  recipient: Address;
  tokenId: bigint;
  amount: bigint;
  delivered: bigint;
}

/** What one chain's run reads and signs with. Injected so a run is testable. */
export interface ProtectedDeps {
  /** Deadline-bound client: single reads and the clock. */
  client: PublicClient;
  /** Plain client for the batched reads, which carry the deadline themselves. */
  readClient: PublicClient;
  context: () => KeeperContext | null;
  sendDeadline: number;
  cursors: ScanCursors;
  ledger: EventLedger & LateLedger;
  /** Which run this is (`runIndex`), for the rotated batched reads. */
  visit?: number;
  /** Which payouts were refused for a short arrival (`shortPayouts.ts`). */
  shortPayouts: NoticeMarks;
  /** When each payout paid in part may be asked again (`payoutParts.ts`). */
  payoutParts: NoticeMarks;
  /** The Telegram steps (`protectedTelegram.ts`); each off when its flag is. */
  telegram?: {
    lock: boolean;
    alerts: boolean;
    onAlertScan?: () => void;
    /** This chain's store: its Diamond is in every request to the agent. */
    store: ProtectedStore;
    /** Which waiting changes the owners were told of (`readyChanges.ts`). */
    marks: NoticeMarks;
    notify: (alert: Alert) => Promise<DeliveryOutcome>;
    nowSec?: () => number;
  };
}

/** What a run did on one chain: its log line's figures, and what tests read. */
export interface ProtectedReport {
  chainId: number;
  skipped?: string;
  /** Payouts paid this run, with what the recipient received: null when the
   *  receipt has no payment event for it. `remaining` is what a part payment
   *  left in the row (the withdrawal limit had room for no more); the row
   *  stays queued and is asked again when the chain says there is room. */
  released: { id: bigint; delivered: bigint | null; remaining?: bigint }[];
  /** Payouts whose owner was told this run that too little would arrive. */
  shortTold: bigint[];
  /** Payout ids the release closed without paying: the destination is no
   *  longer allowed, or the account was locked or replaced after it. */
  cancelled: bigint[];
  /** The notices of changes that can be applied now; null when the alerts
   *  are off. */
  ready: ReadyReport | null;
  /** Rows not sent this run for a reason the chain states, by reason. */
  waiting: Map<string, number>;
  /** Each LOCK request worked this run, with how it ended and whether its
   *  answer reached the chat; null when the LOCK step is off. */
  locks: LockResult[] | null;
  /** The alert step's figures; null when it is off. */
  alerts: AlertReport | null;
  refused: Map<string, string>;
  unread: Map<string, string>;
  /** Steps that used their whole share of sends this run; what they left
   *  stays queued for the next run. */
  budgetReached: Set<string>;
  stopped: string | null;
}

export async function runProtectedAccount(env: Env, tick: PassTick): Promise<void> {
  const observedAt = Math.floor(Date.now() / 1000);
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  if (!passIsArmed(env, 'protectedAccount', 'PROTECTED_ACCOUNT_ENABLED')) {
    await Promise.all(chains.map(c => reportScan(env.DB, c.id, c.diamond!, 'owner alerts', observedAt, false)));
    return;
  }
  const alertsOn = subStepArmed(env, 'protectedAccount', 'owner alerts', 'PROTECTED_ALERTS_ENABLED');
  const agent = agentClientOf(env);
  const unconfigured = agentUnconfiguredReason(env);
  // The LOCK requests are the agent's (#1722): with no agent configured
  // the step cannot read one, so it runs as if unarmed, and says so. The
  // agent then hears from no keeper and sends owners to the app.
  let lock = subStepArmed(env, 'protectedAccount', 'Telegram LOCK', 'PROTECTED_LOCK_ENABLED');
  if (lock && agent === null) {
    console.warn(`[keeper] protectedAccount: Telegram LOCK is armed but ${unconfigured ?? 'no agent is configured'}; LOCK requests are not worked this run`);
    lock = false;
  }
  const delivery = new AlertDelivery(env, agent);
  const sendDeadline = tick.deadlineMs;
  const visit = runIndex(tick, PASS_CADENCE_SEC * 1000);
  const ledger = d1EventLedger(env.DB);
  // Chains side by side (runWindow.ts, rule 1): each has its own nonce lane.
  await Promise.all(
    chains.map(async (chain: ChainConfig) => {
      let scanned = false;
      try {
        const plain = readClient(chain.providers);
        const client = deadlineClient(plain, sendDeadline);
        const report = await protectedOnce(chain.id, chain.diamond as Address, {
          client,
          readClient: plain,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          sendDeadline,
          cursors: d1ScanCursors(env.KEEPER_DB, chain.id, chain.diamond as string, 'protectedAccount'),
          ledger,
          visit,
          shortPayouts: d1NoticeMarks(env.KEEPER_DB, chain.id, chain.diamond as string, 'payout_short'),
          payoutParts: d1NoticeMarks(env.KEEPER_DB, chain.id, chain.diamond as string, 'payout_next'),
          telegram: {
            lock,
            alerts: alertsOn,
            onAlertScan: () => { scanned = true; },
            store: protectedStoreOf(agent, env.DB, chain.diamond as Address, unconfigured ?? undefined),
            marks: d1NoticeMarks(env.KEEPER_DB, chain.id, chain.diamond as string),
            notify: (a) => delivery.deliver(a),
          },
        });
        console.log(describeReport(report));
      } catch (err) {
        console.error(`[keeper] protectedAccount chain=${chain.id} failed: ${shortErr(err)}`);
      } finally {
        // Keep failed ledger reads unknown. Release and lock scans alone do not count.
        if (scanned || !alertsOn) await reportScan(env.DB, chain.id, chain.diamond!, 'owner alerts', observedAt, scanned);
      }
    }),
  );
  delivery.disclose('protectedAccount');
}

/** The run's one line for a chain. */
export function describeReport(r: ProtectedReport): string {
  if (r.skipped) return `[keeper] protectedAccount chain=${r.chainId}: not worked this run: ${r.skipped}`;
  const parts = [
    `[keeper] protectedAccount chain=${r.chainId}`,
    `payouts-released=${r.released.map((x) => `${x.id}(delivered ${x.delivered ?? 'not known'}${x.remaining === undefined ? '' : `, ${x.remaining} still queued`})`).join(',') || 'none'}`,
    ...(r.shortTold.length > 0 ? [`owners-told-payout-would-arrive-short=${r.shortTold.join(',')}`] : []),
    ...(r.cancelled.length > 0 ? [`payouts-cancelled-by-release=${r.cancelled.join(',')} (its destination is no longer allowed, or the account was locked or replaced after it; the asset stays in the vault)`] : []),
    ...(r.locks === null
      ? []
      : [`telegram-locks=${r.locks.map((l) => `${l.wallet.slice(0, 10)}(${l.outcome}${lockNote(l)})`).join(',') || 'none'}`]),
    ...(r.alerts === null
      ? []
      : [
          `owner-alerts=sent ${r.alerts.sent}, retrying ${r.alerts.retrying}, undelivered ${r.alerts.undelivered}, stale ${r.alerts.stale}, unsubscribed ${r.alerts.unsubscribed}, copies ${r.alerts.copies}, copies missed ${r.alerts.copiesMissed}`,
        ]),
    ...(r.ready === null
      ? []
      : [`changes-ready=told ${r.ready.sent}, retrying ${r.ready.retrying}, undelivered ${r.ready.undelivered}, unsubscribed ${r.ready.unsubscribed}`]),
    ...(r.waiting.size > 0 ? [`waiting=${[...r.waiting].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(r.refused.size > 0 ? [`refused=${[...r.refused].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(r.unread.size > 0 ? [`unread=${[...r.unread].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(r.budgetReached.size > 0 ? [`step-budget-reached=${[...r.budgetReached].join(',')} (the rest waits for the next run)`] : []),
    ...(r.stopped ? [`stopped=${r.stopped}`] : []),
  ];
  return parts.join(' ');
}

/** What the run line adds to a LOCK request's outcome: a report that did not
 *  land (read again next run), one the agent already had (an earlier answer
 *  was lost), or an outcome recorded whose chat answer did not arrive (never
 *  sent later: the outcome is on record). */
function lockNote(l: LockResult): string {
  if (l.recorded === null) return ', not reported';
  if (!l.recorded) return ', already on record';
  return l.answered === false ? ', answer not delivered' : '';
}

/** One chain's run. Exported for tests. */
export async function protectedOnce(chainId: number, diamond: Address, deps: ProtectedDeps): Promise<ProtectedReport> {
  const sender = new StepSender(
    {
      pass: 'protectedAccount',
      abi: ABI,
      maxSends: MAX_SENDS_PER_RUN,
      stepBudgets: STEP_SENDS,
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: RACES,
      pausedRefusal: PAUSED_REFUSAL,
      describe: (s) => String(s),
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const report: ProtectedReport = {
    chainId,
    released: [],
    shortTold: [],
    cancelled: [],
    ready: null,
    waiting: new Map(),
    locks: deps.telegram?.lock === true ? [] : null,
    alerts: deps.telegram?.alerts === true ? { sent: 0, undelivered: 0, retrying: 0, stale: 0, unsubscribed: 0, copies: 0, copiesMissed: 0 } : null,
    refused: sender.refused,
    unread: sender.unread,
    budgetReached: sender.budgetReached,
    stopped: null,
  };
  const r = new Reader(deps, diamond);
  try {
    // The RPC must answer for this chain: a deterministic deployment can put
    // a Diamond at the same address on another chain.
    let served: number;
    try {
      served = await r.call('the chain id', (c) => c.getChainId());
    } catch (err) {
      if (err instanceof PastRunDeadline) throw err;
      return { ...report, skipped: `the RPC's chain id could not be read (${shortErr(err)})` };
    }
    if (served !== chainId) return { ...report, skipped: `the RPC configured for chain ${chainId} serves chain ${served}` };
    const step = new Step(r, sender, report, deps, chainId);
    // The alerts first: they send nothing on chain, so no receipt wait of
    // any step can use up their time, and a warning about a queued payout is
    // never held behind a lock or a queue of releases. They take only a
    // share of the read window (`ALERT_STAGE_SHARE`), so a slow channel
    // cannot in turn hold back the LOCK step. The LOCK next, before
    // any release: a lock cancels every queued row, so nothing is released
    // this run for an account its owner just asked to lock. And a request
    // the LOCK step could not reach this run (its share of sends used, the
    // read window spent) still holds back that account's releases: an owner's
    // LOCK is never overtaken by the payout it was sent to stop. The LOCK
    // step in turn starts locks only in a share of what is left
    // (`LOCK_STAGE_SHARE`), so a run of LOCK requests cannot hold back every
    // other owner's releases run after run.
    const tg = deps.telegram;
    const tgDeps = tg
      ? {
          r,
          sender,
          cursors: deps.cursors,
          store: tg.store,
          ledger: deps.ledger,
          chainId,
          diamond,
          notify: tg.notify,
          onAlertScan: tg.onAlertScan,
          canSign: () => deps.context() !== null,
          lockOn: tg.lock === true,
          nowSec: tg.nowSec ?? (() => Math.floor(Date.now() / 1000)),
          cadenceMs: PASS_CADENCE_SEC * 1000,
          markLocked: (w: Address) => step.markLocked(w),
          sendDeadline: deps.sendDeadline,
        }
      : null;
    if (tgDeps && tg!.alerts) {
      const stage = r.withCutoff(leadStageCutoffMs(Date.now(), r.cutoff, ALERT_STAGE_SHARE));
      report.alerts = await alertOwners({ ...tgDeps, r: stage }, r.cutoff);
      report.ready = await announceReadyChanges({ ...tgDeps, r: stage }, tg!.marks, ABI, deps.visit ?? 0, (why) => step.wait(why));
    }
    if (tgDeps && tg!.lock) {
      report.locks = await lockFromTelegram(tgDeps, leadStageCutoffMs(Date.now(), r.cutoff, LOCK_STAGE_SHARE));
      await step.holdForLockRequests(tg!.store, tgDeps.nowSec());
    }
    await step.releasePayouts(tgDeps !== null && tg!.alerts ? tgDeps : null);
  } catch (err) {
    if (!(err instanceof PastRunDeadline)) throw err;
    sender.noteUnread('run', 'the run deadline passed during its reads');
  }
  report.stopped = sender.stopped ? sender.stopReason : null;
  return report;
}

/** The pass's reads, each stopped at the run's read cutoff (`passReader.ts`). */
class Reader extends PassReader {
  constructor(deps: ProtectedDeps, diamond: Address) {
    super(deps, deps.sendDeadline, diamond, ABI, 'protectedAccount');
  }
}

// ─── Ledger rows ────────────────────────────────────────────────────────────

/** The row id a `PayoutQueued` row names. */
export const rowId = (row: LedgerRow): bigint | null => uint(row.args.id);

// ─── The steps ──────────────────────────────────────────────────────────────

class Step {
  private now: bigint | null = null;
  /** Accounts read this run, at the head. */
  private readonly accounts = new Map<Address, ProtectedAccount | undefined>();

  constructor(
    private readonly r: Reader,
    private readonly sender: StepSender,
    private readonly report: ProtectedReport,
    private readonly deps: ProtectedDeps,
    private readonly chainId: number,
  ) {}

  /** Wallets with a LOCK request still open; null when they could not be
   *  read, and then nothing is released this run (`holdForLockRequests`). */
  private lockRequested: Set<Address> | null = new Set();

  /**
   * Read the wallets whose LOCK request is still open and young enough to be
   * acted on, and hold their payouts until the LOCK
   * step reaches them. When the read fails, hold every release this run: a
   * release cannot be undone, and an owner who sent LOCK sent it to stop one.
   */
  async holdForLockRequests(store: ProtectedStore, nowSec: number): Promise<void> {
    try {
      this.lockRequested = await boundedCall(this.r.cutoff, 'the open LOCK requests', () =>
        store.pendingLockWallets(this.chainId, nowSec - LOCK_REQUEST_TTL_SEC),
      );
    } catch (err) {
      if (err instanceof PastRunDeadline) throw err;
      this.lockRequested = null;
      this.sender.noteUnread('release', `the open LOCK requests (${shortErr(err)}); no payout is released this run`);
    }
  }

  /** The lock step locked `wallet` this run: read it as locked from here on. */
  markLocked(wallet: Address): void {
    const a = this.accounts.get(wallet);
    this.accounts.set(wallet, { ...(a ?? ({ enabled: true } as ProtectedAccount)), locked: true });
  }

  wait(why: string): void {
    this.report.waiting.set(why, (this.report.waiting.get(why) ?? 0) + 1);
  }

  /** The chain's clock, read once a run; null (and said) when unread. */
  private async clock(step: string): Promise<bigint | null> {
    if (this.now !== null) return this.now;
    try {
      this.now = (await this.r.call("the chain's clock", (c) => c.getBlock())).timestamp;
    } catch (err) {
      if (err instanceof PastRunDeadline) throw err;
      this.sender.noteUnread(step, `the chain's clock (${shortErr(err)})`);
      return null;
    }
    return this.now;
  }

  /** An account's settings as read this run; undefined until a read of
   *  them has come back. */
  private known(a: Address): boolean {
    return this.accounts.get(a) !== undefined;
  }

  /**
   * Complete the settings of the accounts whose Diamond answer
   * (`getProtection`: which vault) came back, from their vaults (#3379 B2).
   * An answer that did not come back, or a vault read that did not, changes
   * nothing, so a later read this run may still fill it. An account with no
   * vault is known at once: protected mode off.
   */
  private async learn(answers: readonly { account: Address; protection: unknown }[]): Promise<void> {
    const need = new Map<Address, DiamondProtection>();
    for (const { account, protection } of answers) {
      if (protection === undefined || this.known(account) || need.has(account)) continue;
      const p = protection as DiamondProtection;
      if (noVault({ vault: p[0] })) this.accounts.set(account, accountFrom(account, p, null, null, null));
      else need.set(account, p);
    }
    const want = [...need];
    const got = await this.r.groups(want.map(([, p]) => vaultReads(p[0])), 'vaults');
    want.forEach(([account, p], i) => {
      const [state, owner, pending] = got[i];
      if (state !== undefined && owner !== undefined && pending !== undefined) {
        this.accounts.set(account, accountFrom(account, p, state as VaultProtectionState, owner as Address, pending as VaultProtectionPending));
      }
    });
  }

  /** The accounts' settings at the head, for those not read yet this run. */
  private async readAccounts(accounts: readonly Address[]): Promise<void> {
    const want = [...new Set(accounts)].filter((a) => !this.known(a));
    const got = await this.r.many(want.map(protectionRead), 'accounts');
    await this.learn(want.map((account, i) => ({ account, protection: got[i] })));
  }

  /**
   * `calls`, each read TOGETHER with the Diamond's answer for the account it
   * names (which vault, and the co-sign setting), when its settings are not
   * read yet this run; returns `calls`' answers. A row's account is named by
   * the event that queued it, so its settings need not wait for its record.
   * The rest of the settings is then read from each named vault (#3379 B2:
   * the record lives there, and its address is the Diamond's answer).
   *
   * Each record and its Diamond answer are one group of the reader
   * (`PassReader.groups`), which never splits a group across chunks. A read
   * window that completes only some chunks therefore still yields whole
   * pairs. The Diamond read is repeated for every record of the same
   * account rather than shared: shared, it sits in one chunk, and a record of
   * that account in another chunk can be read every run without its settings
   * ever coming back with it (Codex #3090 r7). The vault's half is read
   * after, once per account; a record whose vault read did not come back has
   * no settings this run and waits, as an unread one always has.
   */
  private async readWithAccounts(calls: readonly AccountCalls[], label: string): Promise<unknown[][]> {
    const groups = calls.map((c) => (c.account !== null && !this.known(c.account) ? [...c.reads, protectionRead(c.account)] : [...c.reads]));
    const got = await this.r.groups(groups, label);
    await this.learn(
      calls.flatMap((c, i) => (c.account !== null && got[i].length > c.reads.length ? [{ account: c.account, protection: got[i][c.reads.length] }] : [])),
    );
    return got.map((g) => g.slice(0, calls[0].reads.length));
  }

  /** The order this run tries the page's nominees in (`attemptOrder`). */
  private order(n: number): number[] {
    return attemptOrder(n, this.deps.visit ?? 0);
  }

  /** `tell` is the owner alerts' own way to the owner; null while they are off. */
  async releasePayouts(tell: TelegramStepDeps | null): Promise<void> {
    if (this.lockRequested === null) return;
    const page = await readLedgerRotation<bigint>({
      ledger: this.deps.ledger,
      cursors: this.deps.cursors,
      chainId: this.chainId,
      kinds: [PAYOUT_EVENT],
      floorItem: PAYOUT_FLOOR_ITEM,
      nextItem: PAYOUT_NEXT_ITEM,
      limit: PAGE,
      cutoff: this.r.cutoff,
      nominee: rowId,
      id: (id) => String(id),
    });
    if (page === null) {
      this.sender.noteUnread('payout', 'the event ledger of queued payouts');
      return;
    }
    const ids = page.nominees;
    const read = (xs: readonly bigint[], label: string, block?: bigint) =>
      this.r.many(xs.map((id) => ({ functionName: 'getPendingPayout', args: [id] })), label, block);
    const settled = new Set<bigint>();
    if (ids.length > 0) {
      const now = await this.clock('payout');
      if (now === null) return;
      const named = accountsNamed(page);
      const got = await this.readWithAccounts(
        ids.map((id) => ({
          reads: [
            { functionName: 'getPendingPayout', args: [id] },
            { functionName: 'payoutReleaseCancels', args: [id] },
          ],
          account: named.get(id) ?? null,
        })),
        'payouts',
      );
      const rows = got.map((g) => g[0] as PendingPayout | undefined);
      // Whether the release would only close the row; unread, it is asked as
      // any other row is.
      const closes = got.map((g) => g[1] === true);
      // A record naming an account its event did not (none should) has that
      // account read now.
      await this.readAccounts(rows.flatMap((x) => (x && Number(x.state) === ROW_QUEUED ? [lower(x.user)!] : [])));
      const due = ids.filter((_, i) => rows[i] !== undefined && Number(rows[i]!.state) === ROW_QUEUED && rows[i]!.releaseAt <= now);
      const short = due.length > 0 ? await ShortPayouts.read(this.deps.shortPayouts, due, this.r.cutoff, this.sender) : null;
      const parts = due.length > 0 ? await PayoutParts.read(this.deps.payoutParts, due, this.r.cutoff, this.sender) : null;
      const facts = await this.dueFacts(due);
      for (const i of this.order(ids.length)) {
        const id = ids[i];
        const p = rows[i];
        if (p === undefined) {
          this.sender.noteUnread(`release:${id}`, 'its pending payout record');
          continue;
        }
        if (Number(p.state) !== ROW_QUEUED) {
          // Released or cancelled. A row never queued (state 0) is the
          // ledger ahead of the head the read was made at: not finished.
          if (Number(p.state) !== ROW_NONE) settled.add(id);
          continue;
        }
        if (closes[i]) {
          // Nothing leaves the vault, so no date, lock, co-signature or
          // record holds this one back.
          // eslint-disable-next-line no-await-in-loop
          if ((await this.sender.call('release', String(id), 'releasePayout', [id])) === 'landed') this.landed(id, settled);
          continue;
        }
        if (p.releaseAt > now) {
          this.wait('payout-not-due');
          continue;
        }
        const a = this.accounts.get(lower(p.user)!);
        if (a === undefined) {
          this.sender.noteUnread(`release:${id}`, "its account's settings");
          continue;
        }
        if (a.locked) {
          this.wait('payout-account-locked');
          continue;
        }
        if (this.lockRequested.has(lower(p.user)!)) {
          this.wait('payout-lock-requested');
          continue;
        }
        const known = short!.of(id, p);
        if (known !== null) {
          this.wait('payout-arrives-short');
          // eslint-disable-next-line no-await-in-loop
          if (!known.told && tell !== null && (await short!.tell(tell, id, p, known)) === 'told') this.report.shortTold.push(id);
          continue;
        }
        // Whether the row needs a co-signature is the release's own rule,
        // read per row (Codex #3489 r2): the account's co-sign setting binds
        // only while it has a signer, and an unverified allowlisted
        // destination needs one whatever that setting says (#3415).
        if (!p.cosigned) {
          const needs = facts.get(id)?.needsCosign;
          if (typeof needs !== 'boolean') {
            this.sender.noteUnread(`release:${id}`, 'whether it needs a co-signature');
            continue;
          }
          if (needs) {
            this.wait('payout-needs-cosign');
            continue;
          }
        }
        // What the withdrawal limit lets out now. Unread, the row is tried:
        // the simulation decides.
        const limit = payoutWaitOf(facts.get(id)?.wait);
        if (limit !== null && limit.payNow < p.amount) {
          if (limit.payNow === 0n) {
            this.wait(limit.reason === 0 ? 'payout-not-due' : heldLabel(limit.reason));
            continue;
          }
          if (!parts!.mayPayPart(id, now)) {
            this.wait('payout-next-part-not-due');
            continue;
          }
        }
        // eslint-disable-next-line no-await-in-loop
        const res = await this.sender.call('release', String(id), 'releasePayout', [id]);
        if (res !== 'landed') {
          // eslint-disable-next-line no-await-in-loop
          const found = await short!.note(id, p);
          // eslint-disable-next-line no-await-in-loop
          if (found !== null && tell !== null && (await short!.tell(tell, id, p, found)) === 'told') this.report.shortTold.push(id);
          continue;
        }
        const paid = this.landed(id, settled);
        if (paid?.remaining !== undefined && paid.remaining > 0n) {
          // The chain names the time of the next part with this one paid.
          // eslint-disable-next-line no-await-in-loop
          const [after] = await this.r.many([{ functionName: 'payoutWait', args: [id] }], `next-part:${id}`);
          const next = payoutWaitOf(after);
          if (next === null) this.sender.noteUnread(`release:${id}`, 'when its next part may go out');
          // eslint-disable-next-line no-await-in-loop
          else await parts!.keep(id, next.nextAt);
        }
      }
    }
    // A row is finished once its payout is no longer queued, at the finalized
    // block as at the head (`ledgerRotation.ts`): a release a reorg undoes
    // leaves its row above the floor, to be sent again.
    await page.liftFloor(this.r.finalized, (id) => settled.has(id), async (xs, block: FinalBlock) => {
      const at = (await read(xs, 'payouts-final', block.number)) as (PendingPayout | undefined)[];
      const done = new Set(xs.filter((_, j) => at[j] !== undefined && ![ROW_NONE, ROW_QUEUED].includes(Number(at[j]!.state))));
      if (done.size > 0) {
        // Best effort: a record left behind names a payout that is over.
        const over = [...done].map(String);
        await boundedCall(this.r.cutoff, 'the short payouts on record', () => this.deps.shortPayouts.drop(over)).catch(() => undefined);
        await boundedCall(this.r.cutoff, 'the times of next parts on record', () => this.deps.payoutParts.drop(over)).catch(() => undefined);
      }
      return (id) => done.has(id);
    });
  }

  /** Each due payout's co-sign rule and what the limit says of it, read
   *  together in one batch. */
  private async dueFacts(due: readonly bigint[]): Promise<Map<bigint, { needsCosign: unknown; wait: unknown }>> {
    const got = await this.r.groups(
      due.map((id) => [
        { functionName: 'payoutNeedsCosign', args: [id] },
        { functionName: 'payoutWait', args: [id] },
      ]),
      'payouts-due',
    );
    return new Map(due.map((id, i) => [id, { needsCosign: got[i][0], wait: got[i][1] }]));
  }

  /** Report a release that landed: closed without a payment (null), or what
   *  it paid. */
  private landed(id: bigint, settled: Set<bigint>): PayoutPaid | null {
    settled.add(id);
    const receipt = this.sender.receipt;
    if (receipt?.logs.some((l) => this.isEvent(l, 'PayoutCancelled', id)) ?? false) {
      this.report.cancelled.push(id);
      return null;
    }
    const paid = this.paid(receipt, id);
    this.report.released.push({ id, ...paid });
    return paid;
  }

  private isEvent(log: { topics: readonly string[]; address: string }, name: string, id: bigint): boolean {
    return log.address.toLowerCase() === this.r.diamond.toLowerCase() && eventIdOf(log, name) === id;
  }

  /** What the release paid, whole or in part, from its receipt. */
  private paid(receipt: StepSender['receipt'], id: bigint): PayoutPaid {
    for (const log of receipt?.logs ?? []) {
      if (log.address.toLowerCase() !== this.r.diamond.toLowerCase()) continue;
      const paid = payoutPaid(log, id);
      if (paid !== null) return paid;
    }
    return { delivered: null };
  }
}

/** A row's reads, as many for each row, and the account whose settings go
 *  with them (null: none named). */
type AccountCalls = { reads: readonly { functionName: string; args: readonly unknown[] }[]; account: Address | null };

/** The account the event that first named each nominee names, by nominee, so
 *  its settings are read with the row's own record. */
function accountsNamed(page: LedgerRotation<bigint>): Map<bigint, Address> {
  const out = new Map<bigint, Address>();
  page.rows.forEach((row, i) => {
    const id = page.named[i];
    const a = id === null ? null : lower(row.args.account);
    if (id !== null && a !== null && !out.has(id)) out.set(id, a);
  });
  return out;
}

// ─── Receipt logs ───────────────────────────────────────────────────────────

function eventIdOf(log: { topics: readonly string[]; data?: string }, name: string): bigint | null {
  try {
    const ev = decodeEventLog({ abi: ABI, data: (log.data ?? '0x') as Hex, topics: log.topics as [Hex, ...Hex[]] });
    if (ev.eventName !== name) return null;
    return BigInt((ev.args as unknown as { id: bigint }).id);
  } catch {
    return null;
  }
}

type PayoutPaid = { delivered: bigint | null; remaining?: bigint };

/** What a payment event of payout `id` says was paid; null for any other log. */
function payoutPaid(log: { topics: readonly string[]; data?: string }, id: bigint): PayoutPaid | null {
  try {
    const ev = decodeEventLog({ abi: ABI, data: (log.data ?? '0x') as Hex, topics: log.topics as [Hex, ...Hex[]] });
    if (ev.eventName !== 'PayoutReleased' && ev.eventName !== 'PayoutPartlyReleased') return null;
    const a = ev.args as unknown as { id: bigint; delivered: bigint; remaining?: bigint };
    if (BigInt(a.id) !== id) return null;
    return { delivered: BigInt(a.delivered), ...(a.remaining === undefined ? {} : { remaining: BigInt(a.remaining) }) };
  } catch {
    return null;
  }
}
