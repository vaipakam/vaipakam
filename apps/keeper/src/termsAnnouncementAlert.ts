// apps/keeper/src/termsAnnouncementAlert.ts
//
// #3734 — the TERMS ANNOUNCEMENT alert: tells a wallet, ahead of the date,
// that a new version of the Terms will stop its commitments filling unless it
// accepts (TermsAcceptanceEnforcementDesign §5.2, §6: "It carries the
// announcement's alert to affected wallets and does no more").
//
// The pass is on every tick, because every staggered minute of the hour is
// taken, and paces itself per chain: it looks again the next minute while
// wallets wait only for the per-run cap, and otherwise an hour later
// (`nextLook`). A look at a chain with nothing announced is one read.
//
// Each look, per chain with a Diamond:
//
//   1. Read the pending announcement (`LegalFacet.getAnnouncedTos`). None, or
//      one whose time has come, ends the chain's run: the alert is a notice,
//      and after the date the fill passes name the refusal themselves.
//   2. The candidates are the wallets subscribed to alerts on the chain
//      (`user_thresholds`, the same subscriptions the other user alerts go
//      to), less those already alerted for this announcement on this Diamond
//      (the keeper-private `terms_alert_sent`). An announcement is its
//      version AND its date: one withdrawn and announced again at the same
//      version with a new date is a new notice, and every wallet hears it. At most WALLETS_PER_RUN are
//      looked at a run, rotated, so a large list is covered over a few runs.
//   3. A candidate that has already accepted a version that will count (from
//      the new minimum up to the announced version, a withdrawn one never
//      counting) needs nothing and is skipped.
//   4. Its commitments are read from the chain: open offers
//      (`getUserActiveOffers`), active Auto-lend slots
//      (`getLenderIntentsByOwner`), standing instructions, the exit
//      instruction among them, on a borrowing with an active loan (the
//      borrowings nominated by the indexer's rows of either lifecycle, which
//      name the borrowing; whether one is set, its owner and its counted
//      loans read on-chain with `getBorrowing`, the loans' status too),
//      and due-date plans on the loans whose positions it holds
//      (`getUserPositionLoansPaginated`, then each loan's auto-extend and
//      auto-refinance caps on the wallet's side, `holdsDueDatePlan`). A
//      wallet with none of them is not alerted: the announcement changes
//      nothing it has standing.
//   5. The alert goes to the wallet's linked Telegram chat through the agent,
//      and by Push when it subscribed there, naming the version, the date and
//      what changes for each kind it holds (a loan set to extend or roll
//      runs to its agreed end; a standing instruction keeps running as set,
//      setting or changing one waits for acceptance, and switching one off
//      is always open). One delivered
//      alert per wallet per announcement (version and date); a delivery that may succeed later is
//      left unrecorded and tried again.
//
// One daily budget per network (TERMS_ALERT_DAILY_BUDGET, default 500
// delivered alerts a UTC day) bounds the whole pass. A run that meets it says
// how many wallets wait for the next day.
//
// The keeper records nothing on-chain and accepts nothing for anyone: only the
// wallet's own transaction makes it current. Read-only. Gated by
// KEEPER_ENABLED + TERMS_ALERT_ENABLED. Ships disarmed.

import { createPublicClient, getAddress, http, type Abi, type Address, type PublicClient } from 'viem';
import { AutoLifecycleSettingsFacetABI, BorrowingFacetABI, LegalFacetABI, LenderIntentViewFacetABI, LoanFacetABI, MetricsFacetABI } from '@vaipakam/contracts/abis';
import type { AddressedAlert } from '@vaipakam/lib/telegramAlerts/message';
import { formatTermsAnnounced } from '@vaipakam/lib/telegramAlerts/message';
import type { ChainConfig, Env, KeeperD1 } from './env';
import { getChainConfigs } from './env';
import { passIsArmed } from './keeper';
import type { PassTick } from './passSchedule';
import { AlertDelivery, delivered, worthRetrying, type Alert, type DeliveryOutcome } from './alertDelivery';
import { listThresholdsForChain, type UserThresholds } from './db';
import { d1EventLedger, type EventLedger } from './eventLedger';
import { deadlineClient } from './batchRead';
import { rotate } from './rotate';
import { runIndex } from './runWindow';
import { shortErr } from './callErrors';

/** Wallets looked at per chain per run. Each costs four reads in one batch,
 *  and a wallet that is not current one more batch for its loans' plans. */
export const WALLETS_PER_RUN = 60;
/** Delivered alerts per network per UTC day by default. */
export const DEFAULT_DAILY_BUDGET = 500;
/** Auto-lend slots read per wallet (an owner has at most eight per pair). */
const INTENT_PAGE = 64;
/** Position tokens read per wallet when looking for a due-date plan. */
export const POSITION_PAGE = 64;
const LOAN_ACTIVE = 0;
const DAY_SEC = 86_400;

const ABI = [
  ...(LegalFacetABI as Abi).filter((x) => x.type === 'function' && ['getAnnouncedTos', 'getUserAcceptedTosVersions', 'getTosVersionInForceAt'].includes(x.name)),
  ...(MetricsFacetABI as Abi).filter((x) => x.type === 'function' && ['getUserActiveOffers', 'getUserPositionLoansPaginated'].includes(x.name)),
  ...(AutoLifecycleSettingsFacetABI as Abi).filter(
    (x) => x.type === 'function' && ['getAutoExtendBorrowerCaps', 'getAutoExtendLenderCaps', 'getAutoRefinanceCaps'].includes(x.name),
  ),
  ...(LenderIntentViewFacetABI as Abi).filter((x) => x.type === 'function' && x.name === 'getLenderIntentsByOwner'),
  ...(LoanFacetABI as Abi).filter((x) => x.type === 'function' && x.name === 'getLoanDetails'),
  ...(BorrowingFacetABI as Abi).filter((x) => x.type === 'function' && x.name === 'getBorrowing'),
] as Abi;

/** A pending announcement, as `getAnnouncedTos` reads. */
export interface Announcement {
  version: number;
  effectiveAt: number;
  minVersion: number;
}

/** The kinds of commitment a wallet holds that the announcement affects. */
export interface Commitments {
  offers: boolean;
  autoLend: boolean;
  instructions: boolean;
  /** A loan whose position the wallet holds is set to extend in place or to
   *  refinance at its due date, on the wallet's side. */
  plans: boolean;
}

export const holdsAny = (c: Commitments): boolean => c.offers || c.autoLend || c.instructions || c.plans;

/**
 * Whether any of the wallet's positions carries a due-date plan on its side:
 * as the borrower, auto-extend or auto-refinance caps switched on; as the
 * lender, auto-extend caps switched on. Each of those starts a new term,
 * which the opening rule refuses a wallet that is not current. The getters
 * already treat caps set by an earlier holder of the position as off. Null
 * when a read failed (never read as "no plan").
 */
export async function holdsDueDatePlan(
  client: Pick<PublicClient, 'multicall'>,
  diamond: Address,
  loanIds: readonly bigint[],
  tokenIds: readonly bigint[],
): Promise<boolean | null> {
  if (loanIds.length === 0) return false;
  const calls = loanIds.flatMap((id) => [
    { address: diamond, abi: ABI, functionName: 'getLoanDetails', args: [id] },
    { address: diamond, abi: ABI, functionName: 'getAutoExtendBorrowerCaps', args: [id] },
    { address: diamond, abi: ABI, functionName: 'getAutoRefinanceCaps', args: [id] },
    { address: diamond, abi: ABI, functionName: 'getAutoExtendLenderCaps', args: [id] },
  ]);
  const r = (await client.multicall({ contracts: calls as never, allowFailure: true })) as { status: string; result?: unknown }[];
  if (r.some((x) => x.status !== 'success' || x.result === undefined)) return null;
  for (let i = 0; i < loanIds.length; i++) {
    const loan = r[4 * i].result as { status: number | bigint; lenderTokenId: bigint; borrowerTokenId: bigint };
    if (Number(loan.status) !== LOAN_ACTIVE) continue;
    const on = (k: number) => (r[4 * i + k].result as { enabled: boolean }).enabled;
    if (BigInt(loan.borrowerTokenId) === BigInt(tokenIds[i]) && (on(1) || on(2))) return true;
    if (BigInt(loan.lenderTokenId) === BigInt(tokenIds[i]) && on(3)) return true;
  }
  return false;
}

/** The keeper-private record of alerts sent (`terms_alert_sent`). An
 *  announcement is keyed by its version AND its date, so a withdrawn version
 *  announced again with a new date is a new notice. */
export interface TermsAlertStore {
  /** Wallets (lowercase) already alerted for announcement `a` on this Diamond. */
  alerted(chainId: number, diamond: string, a: Announcement): Promise<Set<string>>;
  /** Delivered alerts on this chain and Diamond since `since` (unix s). */
  deliveredSince(chainId: number, diamond: string, since: number): Promise<number>;
  record(chainId: number, diamond: string, a: Announcement, wallet: string, at: number, wasDelivered: boolean): Promise<void>;
}

export interface ChainDeps {
  client: Pick<PublicClient, 'readContract' | 'multicall'>;
  ledger: EventLedger;
  store: TermsAlertStore;
  subscribers: () => Promise<UserThresholds[]>;
  deliver: (alert: Alert) => Promise<DeliveryOutcome>;
  nowSec: number;
  run: number;
  budget: number;
  appOrigin: string;
}

export interface ChainReport {
  chain: ChainConfig;
  /** Set when the chain did nothing: no announcement, the budget spent, or a
   *  read that failed. */
  idle?: string;
  version?: number;
  looked: number;
  current: number;
  noCommitments: number;
  sent: number;
  /** Alerts not delivered and left for another try. */
  retry: number;
  /** Alerts no channel could take (no linked chat, no Push subscription). */
  unreachable: number;
  /** Candidates left for a later run by the per-run cap or the budget. */
  waiting: number;
  unread: string[];
}

/** The announcement, or null when none is pending at `nowSec`. Pure. */
export function pendingAnnouncement(raw: readonly [number | bigint, unknown, number | bigint, number | bigint, boolean], nowSec: number): Announcement | null {
  const version = Number(raw[0]);
  const effectiveAt = Number(raw[2]);
  if (version === 0 || effectiveAt === 0 || effectiveAt <= nowSec) return null;
  return { version, effectiveAt, minVersion: Number(raw[3]) };
}

/** The accepted versions that MAY count after the announcement: from the new
 *  minimum up to the announced version. One below the announced version
 *  counts only if it came into force (a withdrawn version never does); the
 *  caller checks those. Pure. */
export function versionsToConfirm(accepted: readonly number[], a: Announcement): { counts: boolean; confirm: number[] } {
  const inRange = accepted.filter((v) => v >= a.minVersion && v <= a.version);
  if (inRange.includes(a.version)) return { counts: true, confirm: [] };
  return { counts: false, confirm: inRange };
}

/** The ledger events that may change whether a borrowing carries a standing
 *  instruction: the three borrower instructions (top-up, interest, repay at
 *  due) and the exit instruction, with its waiting change (#3752). Each names
 *  the borrowing and its owner. They only NOMINATE borrowings: what is set is
 *  read on-chain (`getBorrowing`), so a missed or reordered row cannot decide
 *  it. */
export const INSTRUCTION_EVENTS = [
  'StandingInstructionsSet',
  'StandingInstructionsCleared',
  'ExitInstructionSet',
  'ExitInstructionChangeQueued',
  'ExitInstructionChangeApplied',
  'ExitInstructionChangeCancelled',
  'ExitInstructionCleared',
] as const;

/** A borrowing as `getBorrowing` reads it, the fields this pass uses. */
export interface BorrowingRead {
  owner: string;
  instructions: { topUpTriggerHf: number | bigint; payInterest: boolean; repayAtDue: boolean };
  exitLive: { form: number | bigint };
  exitPending: { form: number | bigint };
  exitPendingAt: number | bigint;
  countedLoans: readonly (number | bigint)[];
}

/** Whether a borrowing carries a standing instruction now: a borrower
 *  instruction switched on, an exit instruction live, or an exit change
 *  waiting (it will run unless the owner clears it). Pure. */
export function carriesInstruction(b: BorrowingRead): boolean {
  const i = b.instructions;
  if (BigInt(i.topUpTriggerHf) !== 0n || i.payInterest || i.repayAtDue) return true;
  if (Number(b.exitLive.form) !== 0) return true;
  return BigInt(b.exitPendingAt) !== 0n && Number(b.exitPending.form) !== 0;
}

/** Which wallets hold a standing instruction (the exit instruction among
 *  them) on a borrowing with an active loan. The ledger rows only nominate
 *  borrowings (`borrowingId`); each is read on-chain (`readBorrowings`), and
 *  counts for its CURRENT owner when it carries an instruction and one of its
 *  counted loans is active (`loanActive`). Keys are lowercase wallets. Null
 *  when a read failed (never read as "none"). */
export async function instructionHolders(
  rows: readonly { kind: string; args: Record<string, unknown> }[],
  readBorrowings: (borrowingIds: bigint[]) => Promise<Map<string, BorrowingRead> | null>,
  loanActive: (loanIds: bigint[]) => Promise<Map<string, boolean> | null>,
): Promise<Set<string> | null> {
  const nominated = new Set<string>();
  for (const r of rows) {
    const id = r.args.borrowingId;
    if (typeof id !== 'string' && typeof id !== 'number' && typeof id !== 'bigint') continue;
    nominated.add(String(id));
  }
  if (nominated.size === 0) return new Set();
  const read = await readBorrowings([...nominated].map((id) => BigInt(id)));
  if (read === null) return null;
  const open = [...nominated].flatMap((id) => {
    const b = read.get(id);
    return b !== undefined && carriesInstruction(b) ? [{ owner: b.owner.toLowerCase(), loans: b.countedLoans.map(String) }] : [];
  });
  const loanIds = [...new Set(open.flatMap((o) => o.loans))];
  if (loanIds.length === 0) return new Set();
  const active = await loanActive(loanIds.map((id) => BigInt(id)));
  if (active === null) return null;
  return new Set(open.filter((o) => o.loans.some((l) => active.get(l) === true)).map((o) => o.owner));
}

/** One chain's run. */
export async function alertChain(chain: ChainConfig, deps: ChainDeps): Promise<ChainReport> {
  const rep: ChainReport = { chain, looked: 0, current: 0, noCommitments: 0, sent: 0, retry: 0, unreachable: 0, waiting: 0, unread: [] };
  const diamond = chain.diamond as Address;
  let raw: readonly [number, unknown, bigint, number, boolean];
  try {
    raw = (await deps.client.readContract({ address: diamond, abi: ABI, functionName: 'getAnnouncedTos' })) as typeof raw;
  } catch (err) {
    rep.idle = `the announcement could not be read (${shortErr(err)})`;
    return rep;
  }
  const a = pendingAnnouncement(raw, deps.nowSec);
  if (a === null) {
    rep.idle = 'no announcement in its notice period';
    return rep;
  }
  rep.version = a.version;

  const dayStart = deps.nowSec - (deps.nowSec % DAY_SEC);
  let budgetLeft: number;
  let alerted: Set<string>;
  let subs: UserThresholds[];
  try {
    budgetLeft = deps.budget - (await deps.store.deliveredSince(chain.id, diamond, dayStart));
    alerted = await deps.store.alerted(chain.id, diamond, a);
    subs = await deps.subscribers();
  } catch (err) {
    rep.idle = `the alert record or the subscriptions could not be read (${shortErr(err)})`;
    return rep;
  }
  const pending = rotate(
    subs.filter((s) => !alerted.has(s.wallet.toLowerCase())),
    deps.run,
  );
  if (pending.length === 0) {
    rep.idle = `every subscribed wallet has been seen for version ${a.version} (in force from ${a.effectiveAt})`;
    return rep;
  }
  if (budgetLeft <= 0) {
    rep.idle = `the day's budget of ${deps.budget} alerts is spent; ${pending.length} wallet(s) wait for tomorrow`;
    return rep;
  }
  const batch = pending.slice(0, WALLETS_PER_RUN);
  rep.waiting = pending.length - batch.length;
  rep.looked = batch.length;

  // The four reads per wallet, in one batch.
  const calls = batch.flatMap((s) => {
    const w = s.wallet as Address;
    return [
      { address: diamond, abi: ABI, functionName: 'getUserAcceptedTosVersions', args: [w] },
      { address: diamond, abi: ABI, functionName: 'getUserActiveOffers', args: [w] },
      { address: diamond, abi: ABI, functionName: 'getLenderIntentsByOwner', args: [w, 0n, BigInt(INTENT_PAGE)] },
      { address: diamond, abi: ABI, functionName: 'getUserPositionLoansPaginated', args: [w, 0n, BigInt(POSITION_PAGE)] },
    ];
  });
  const res = await deps.client.multicall({ contracts: calls as never, allowFailure: true });

  // Standing instructions, from the ledger, for the whole batch at once. The
  // ledger stores addresses as the decoder wrote them, so both spellings are
  // asked for.
  const spellings = batch.flatMap((s) => [s.wallet.toLowerCase(), getAddress(s.wallet)]);
  const rows = await deps.ledger.matching(chain.id, INSTRUCTION_EVENTS, 'owner', spellings);
  let holders: Set<string> | null = null;
  if (rows === null) rep.unread.push('the event ledger (standing instructions not counted this run)');
  else {
    holders = await instructionHolders(
      rows,
      async (ids) => {
        const r = await deps.client.multicall({
          contracts: ids.map((id) => ({ address: diamond, abi: ABI, functionName: 'getBorrowing', args: [id] })) as never,
          allowFailure: true,
        });
        const out = new Map<string, BorrowingRead>();
        for (let i = 0; i < ids.length; i++) {
          const x = r[i] as { status: string; result?: BorrowingRead };
          if (x.status !== 'success' || x.result === undefined) return null;
          out.set(String(ids[i]), x.result);
        }
        return out;
      },
      async (ids) => {
        const r = await deps.client.multicall({
          contracts: ids.map((id) => ({ address: diamond, abi: ABI, functionName: 'getLoanDetails', args: [id] })) as never,
          allowFailure: true,
        });
        const out = new Map<string, boolean>();
        for (let i = 0; i < ids.length; i++) {
          const x = r[i] as { status: string; result?: { status: number | bigint } };
          if (x.status !== 'success' || x.result === undefined) return null;
          out.set(String(ids[i]), Number(x.result.status) === LOAN_ACTIVE);
        }
        return out;
      },
    );
    if (holders === null) rep.unread.push('the borrowings and loans behind standing instructions (not counted this run)');
  }

  for (let i = 0; i < batch.length; i++) {
    const sub = batch[i];
    const wallet = sub.wallet.toLowerCase();
    const [acc, off, intents, pos] = [res[4 * i], res[4 * i + 1], res[4 * i + 2], res[4 * i + 3]] as { status: string; result?: unknown }[];
    if (acc.status !== 'success' || off.status !== 'success' || intents.status !== 'success' || pos.status !== 'success') {
      rep.unread.push(`${wallet} (its acceptances or commitments; tried next run)`);
      continue;
    }
    const accepted = (acc.result as readonly (number | bigint)[]).map(Number);
    const v = versionsToConfirm(accepted, a);
    let counts = v.counts;
    for (const older of v.confirm) {
      if (counts) break;
      try {
        // eslint-disable-next-line no-await-in-loop
        const at = (await deps.client.readContract({ address: diamond, abi: ABI, functionName: 'getTosVersionInForceAt', args: [older] })) as bigint;
        if (BigInt(at) !== 0n) counts = true;
      } catch {
        // Unread: treated as not counting, so the wallet is told (a notice it
        // did not need costs it little; a missed one costs its fills).
      }
    }
    if (counts) {
      rep.current += 1;
      continue;
    }
    const [rows2] = intents.result as readonly [readonly { active: boolean }[], bigint];
    const [loanIds, tokenIds, held] = pos.result as readonly [readonly bigint[], readonly bigint[], bigint];
    let plans: boolean | null;
    try {
      // eslint-disable-next-line no-await-in-loop
      plans = await holdsDueDatePlan(deps.client, diamond, loanIds, tokenIds);
    } catch {
      plans = null;
    }
    if (plans === null) {
      rep.unread.push(`${wallet} (its loans' due-date plans; tried next run)`);
      continue;
    }
    if (!plans && BigInt(held) > BigInt(POSITION_PAGE)) {
      rep.unread.push(`${wallet} (positions beyond the first ${POSITION_PAGE} not checked for a due-date plan)`);
    }
    const c: Commitments = {
      offers: (off.result as readonly bigint[]).length > 0,
      autoLend: rows2.some((r) => r.active),
      instructions: holders?.has(wallet) ?? false,
      plans,
    };
    if (!holdsAny(c)) {
      rep.noCommitments += 1;
      continue;
    }
    if (rep.sent >= budgetLeft) {
      rep.waiting += batch.length - i;
      break;
    }
    const message: AddressedAlert = {
      chainId: chain.id,
      wallet,
      alert: { kind: 'termsAnnounced', version: a.version, effectiveAt: a.effectiveAt, ...c },
    };
    // eslint-disable-next-line no-await-in-loop
    const outcome = await deps.deliver({
      telegram: { diamond, message },
      pushSubscriber: sub.push_channel ? sub.wallet : null,
      text: formatTermsAnnounced(chain.name, { version: a.version, effectiveAt: a.effectiveAt, ...c }, deps.appOrigin),
      pushTitle: 'New Terms of use announced',
      deepLinkUrl: deps.appOrigin,
    });
    if (worthRetrying(outcome)) {
      rep.retry += 1;
      continue;
    }
    const ok = delivered(outcome);
    if (ok) rep.sent += 1;
    else rep.unreachable += 1;
    // eslint-disable-next-line no-await-in-loop
    await deps.store.record(chain.id, diamond, a, wallet, deps.nowSec, ok);
  }
  return rep;
}

/** The run's line for one chain. */
export function describeReport(r: ChainReport): string {
  const head = `[keeper] termsAnnouncementAlert chain=${r.chain.id}`;
  if (r.idle !== undefined) return `${head} idle: ${r.idle}`;
  const parts = [
    `version=${r.version}`,
    `looked=${r.looked}`,
    `sent=${r.sent}`,
    `already-current=${r.current}`,
    `no-commitments=${r.noCommitments}`,
    ...(r.unreachable > 0 ? [`no-channel=${r.unreachable}`] : []),
    ...(r.retry > 0 ? [`retry=${r.retry}`] : []),
    ...(r.waiting > 0 ? [`waiting=${r.waiting}`] : []),
    ...(r.unread.length > 0 ? [`unread=${r.unread.join('; ')}`] : []),
  ];
  return `${head} ${parts.join(' ')}`;
}

/** The daily budget from TERMS_ALERT_DAILY_BUDGET; the default, said, when
 *  unset or malformed. */
export function dailyBudget(raw: string | undefined): { value: number; malformed?: string } {
  if (raw === undefined || raw.trim() === '') return { value: DEFAULT_DAILY_BUDGET };
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < 1) {
    return { value: DEFAULT_DAILY_BUDGET, malformed: `TERMS_ALERT_DAILY_BUDGET is not a positive whole number, so the default ${DEFAULT_DAILY_BUDGET} is used` };
  }
  return { value: n };
}

/** The keeper-private store over `terms_alert_sent`. */
export function d1TermsAlertStore(db: KeeperD1): TermsAlertStore {
  return {
    async alerted(chainId, diamond, a) {
      const r = await db
        .prepare(`SELECT wallet FROM terms_alert_sent WHERE chain_id = ?1 AND diamond = ?2 AND version = ?3 AND effective_at = ?4`)
        .bind(chainId, diamond.toLowerCase(), a.version, a.effectiveAt)
        .all<{ wallet: string }>();
      return new Set((r.results ?? []).map((x) => x.wallet));
    },
    async deliveredSince(chainId, diamond, since) {
      const r = await db
        .prepare(`SELECT COUNT(*) AS n FROM terms_alert_sent WHERE chain_id = ?1 AND diamond = ?2 AND sent_at >= ?3 AND delivered = 1`)
        .bind(chainId, diamond.toLowerCase(), since)
        .first<{ n: number }>();
      return Number(r?.n ?? 0);
    },
    async record(chainId, diamond, a, wallet, at, wasDelivered) {
      await db
        .prepare(
          `INSERT INTO terms_alert_sent (chain_id, diamond, version, effective_at, wallet, sent_at, delivered)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
           ON CONFLICT(chain_id, diamond, version, effective_at, wallet) DO NOTHING`,
        )
        .bind(chainId, diamond.toLowerCase(), a.version, a.effectiveAt, wallet.toLowerCase(), at, wasDelivered ? 1 : 0)
        .run();
    },
  };
}

/** How long a chain is left alone after a run with nothing more to do now:
 *  an announcement gives at least 7 days of notice, so an hour is not
 *  material. */
export const QUIET_SEC = 3600;

/** When the pass next looks at a chain after run `rep` at `nowSec`: the next
 *  minute while wallets wait only for the per-run cap, otherwise QUIET_SEC
 *  later (no announcement, everyone seen, the day's budget spent, a read that
 *  failed, or deliveries left to retry). Pure. */
export function nextLook(rep: ChainReport, nowSec: number): number {
  return rep.idle === undefined && rep.waiting > 0 && rep.sent > 0 ? nowSec : nowSec + QUIET_SEC;
}

/** Per chain and Diamond, the second before which the pass does not look
 *  again. Process memory: the keeper machine runs passes in one long-lived
 *  process, and a restart only means one early look. */
const nextLookAt = new Map<string, number>();

/** Forget every chain's next look (tests). */
export function resetTermsAlertLooks(): void {
  nextLookAt.clear();
}

/** One tick over every chain with a Diamond, each looked at when its next
 *  look is due (`nextLook`). */
export async function runTermsAnnouncementAlert(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'termsAnnouncementAlert', 'TERMS_ALERT_ENABLED')) return;
  if (!env.DB || !env.KEEPER_DB) {
    console.log('[keeper] termsAnnouncementAlert skipped: the shared or the keeper database is not bound');
    return;
  }
  const budget = dailyBudget(env.TERMS_ALERT_DAILY_BUDGET);
  if (budget.malformed) console.warn(`[keeper] termsAnnouncementAlert: ${budget.malformed}`);
  const db = env.DB;
  const store = d1TermsAlertStore(env.KEEPER_DB);
  const ledger = d1EventLedger(db);
  const alerts = new AlertDelivery(env);
  const run = runIndex(tick, 60_000);
  const nowSec = Math.floor(Date.now() / 1000);
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  for (const chain of chains) {
    const key = `${chain.id}:${String(chain.diamond).toLowerCase()}`;
    if (nowSec < (nextLookAt.get(key) ?? 0)) continue;
    try {
      const client = deadlineClient(createPublicClient({ transport: http(chain.rpc) }) as PublicClient, tick.deadlineMs);
      // eslint-disable-next-line no-await-in-loop
      const rep = await alertChain(chain, {
        client,
        ledger,
        store,
        subscribers: () => listThresholdsForChain(db, chain.id),
        deliver: (a) => alerts.deliver(a),
        nowSec,
        run,
        budget: budget.value,
        appOrigin: env.FRONTEND_ORIGIN ?? '',
      });
      console.log(describeReport(rep));
      nextLookAt.set(key, nextLook(rep, nowSec));
    } catch (err) {
      console.error(`[keeper] termsAnnouncementAlert chain=${chain.id} failed: ${shortErr(err)}`);
    }
  }
  alerts.disclose('termsAnnouncementAlert');
}
