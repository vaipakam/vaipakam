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
// (`nextLook`). A look at a chain with nothing announced is one read. The
// chains share the tick's deadline in fair shares, and the first chain moves
// each tick (`lookChainsFairly`), so a slow chain cannot starve the others.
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
//   4. Its commitments are read in full, every source paged to its end
//      (`readWalletCommitments`, walletCommitments.ts, which names each kind
//      and the rule it answers to): open and signed offers, active Auto-lend
//      slots, standing instructions (the exit instruction among them) on a
//      borrowing it owns, and due-date plans on its side of the loans whose
//      positions it holds. A read that fails in any part is named in the run's
//      line and the wallet is tried again; it is never read as "nothing
//      standing". A wallet with none of them is not alerted: the announcement
//      changes nothing it has standing.
//   5. The alert goes to the wallet's linked Telegram chat through the agent,
//      and by Push when it subscribed there, naming the version, the date and
//      what changes for each kind it holds (a loan set to extend or roll
//      runs to its agreed end; a standing instruction keeps running as set,
//      setting or changing one waits for acceptance, and switching one off
//      is always open). One delivered
//      alert per wallet per announcement (version and date); one that did
//      not arrive is tried again: at the next look when it may arrive then,
//      later when no channel can reach the wallet.
//
// One daily budget per network (TERMS_ALERT_DAILY_BUDGET, default 500
// delivered alerts a UTC day) bounds the whole pass. A run that meets it says
// how many wallets wait for the next day.
//
// The keeper records nothing on-chain and accepts nothing for anyone: only the
// wallet's own transaction makes it current. Read-only. Gated by
// KEEPER_ENABLED + TERMS_ALERT_ENABLED. Ships disarmed.

import { type Abi, type Address, type PublicClient } from 'viem';
import { LegalFacetABI } from '@vaipakam/contracts/abis';
import type { AddressedAlert } from '@vaipakam/lib/telegramAlerts/message';
import type { ChainConfig, Env, KeeperD1 } from './env';
import { getChainConfigs } from './env';
import { passIsArmed } from './keeper';
import type { PassTick } from './passSchedule';
import { AlertDelivery, delivered, worthRetrying, type Alert, type DeliveryOutcome } from './alertDelivery';
import { listThresholdsForChain, type UserThresholds } from './db';
import { d1SignedOfferSigners, holdsAny, readWalletCommitments, type Commitments } from './walletCommitments';
import { batchedRead, deadlineClient } from './batchRead';
import { rotate } from './rotate';
import { runIndex } from './runWindow';
import { shortErr } from './callErrors';
import { readClient } from './providers';

/** Wallets looked at per chain per run. Each costs one batch for its
 *  acceptances and, when it is not current, the full read of its commitments
 *  (`readWalletCommitments`). */
export const WALLETS_PER_RUN = 60;
/** How long a wallet no channel could reach is passed over before it is tried
 *  again. An announcement gives at least 7 days of notice, so one who links a
 *  chat or subscribes meanwhile still hears of it in good time. */
export const UNREACHABLE_RETRY_SEC = 6 * 3600;
/** Delivered alerts per network per UTC day by default. */
export const DEFAULT_DAILY_BUDGET = 500;
const DAY_SEC = 86_400;

const ABI = (LegalFacetABI as Abi).filter(
  (x) => x.type === 'function' && ['getAnnouncedTos', 'getUserAcceptedTosVersions', 'getTosVersionInForceAt'].includes(x.name),
) as Abi;

/** A pending announcement, as `getAnnouncedTos` reads. */
export interface Announcement {
  version: number;
  effectiveAt: number;
  minVersion: number;
}

export type { Commitments };

/** The keeper-private record of alerts sent (`terms_alert_sent`). An
 *  announcement is keyed by its version AND its date, so a withdrawn version
 *  announced again with a new date is a new notice. */
export interface TermsAlertStore {
  /** Wallets (lowercase) to pass over for announcement `a` on this Diamond at
   *  `nowSec`: those already alerted, and those no channel could reach within
   *  {@link UNREACHABLE_RETRY_SEC}. */
  settled(chainId: number, diamond: string, a: Announcement, nowSec: number): Promise<Set<string>>;
  /** Delivered alerts on this chain and Diamond since `since` (unix s). */
  deliveredSince(chainId: number, diamond: string, since: number): Promise<number>;
  record(chainId: number, diamond: string, a: Announcement, wallet: string, at: number, wasDelivered: boolean): Promise<void>;
}

export interface ChainDeps {
  client: Pick<PublicClient, 'readContract' | 'multicall'>;
  /** The batch's wallets with a live signed offer off the book (lowercase),
   *  or null when the book cannot be read. */
  signedOffers: (wallets: readonly string[]) => Promise<Set<string> | null>;
  store: TermsAlertStore;
  subscribers: () => Promise<UserThresholds[]>;
  deliver: (alert: Alert) => Promise<DeliveryOutcome>;
  nowSec: number;
  run: number;
  budget: number;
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
  /** Alerts no channel could take (no linked chat, no Push subscription);
   *  tried again after {@link UNREACHABLE_RETRY_SEC}. */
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
  let settled: Set<string>;
  let subs: UserThresholds[];
  try {
    budgetLeft = deps.budget - (await deps.store.deliveredSince(chain.id, diamond, dayStart));
    settled = await deps.store.settled(chain.id, diamond, a, deps.nowSec);
    subs = await deps.subscribers();
  } catch (err) {
    rep.idle = `the alert record or the subscriptions could not be read (${shortErr(err)})`;
    return rep;
  }
  const pending = rotate(
    subs.filter((s) => !settled.has(s.wallet.toLowerCase())),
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

  // The acceptances, in one batch; the commitments only of a wallet that is
  // not current.
  const res = await batchedRead(
    deps.client,
    batch.map((s) => ({ address: diamond, abi: ABI, functionName: 'getUserAcceptedTosVersions', args: [s.wallet as Address] })),
    'termsAnnouncementAlert acceptances',
    undefined,
    'unread',
  );
  const signed = await deps.signedOffers(batch.map((s) => s.wallet));

  for (let i = 0; i < batch.length; i++) {
    const sub = batch[i];
    const wallet = sub.wallet.toLowerCase();
    const acc = res[i] as { status: string; result?: unknown };
    if (acc.status !== 'success' || acc.result === undefined) {
      rep.unread.push(`${wallet} (its acceptances; tried next run)`);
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
    // eslint-disable-next-line no-await-in-loop
    const read = await readWalletCommitments({ client: deps.client, diamond, signedOffers: signed }, sub.wallet as Address);
    if ('unread' in read) {
      rep.unread.push(`${wallet} (${read.unread}; tried next run)`);
      continue;
    }
    const c: Commitments = read.commitments;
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
      diamond,
      message,
      push: sub.push_channel ? { subscriber: sub.wallet, locale: sub.locale ?? null, chainName: chain.name } : null,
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
    async settled(chainId, diamond, a, nowSec) {
      const r = await db
        .prepare(`SELECT wallet FROM terms_alert_sent WHERE chain_id = ?1 AND diamond = ?2 AND version = ?3 AND effective_at = ?4 AND (delivered = 1 OR sent_at > ?5)`)
        .bind(chainId, diamond.toLowerCase(), a.version, a.effectiveAt, nowSec - UNREACHABLE_RETRY_SEC)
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
           ON CONFLICT(chain_id, diamond, version, effective_at, wallet) DO UPDATE SET sent_at = excluded.sent_at, delivered = excluded.delivered
             WHERE terms_alert_sent.delivered = 0`,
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

/** What {@link lookChainsFairly} needs to run one tick. */
export interface FairLookArgs<C> {
  /** This tick's index ({@link runIndex}); it moves which chain goes first. */
  run: number;
  /** The tick's start, in seconds; the next look is reckoned from it. */
  nowSec: number;
  /** When the tick's work must end, in milliseconds. */
  deadlineMs: number;
  /** The clock, in milliseconds (tests pass their own). */
  now: () => number;
  /** One chain's look, bounded by `sliceEndMs`; null when it failed. */
  look: (chain: C, sliceEndMs: number) => Promise<ChainReport | null>;
}

/**
 * One tick over the chains whose next look is due. The chains share the
 * tick's one deadline, so each look gets a fair share of what is left of it
 * (the time left divided by the chains still to look, so a chain that
 * finishes early passes its leftover on), and the first chain moves by one
 * each tick, so no chain is always the one left with the end of the window.
 *
 * A chain whose turn never came (the deadline passed first) keeps its next
 * look, so the next tick looks at it. A chain whose look ran to the end of
 * its share is looked at again the next tick too, since its report may say a
 * read failed only because its share ran out; only a look that finished in
 * time sets the next look by its report ({@link nextLook}).
 */
export async function lookChainsFairly<C extends { id: number; diamond?: string | null }>(
  chains: readonly C[],
  args: FairLookArgs<C>,
  looks: Map<string, number> = nextLookAt,
): Promise<void> {
  const keyOf = (c: C) => `${c.id}:${String(c.diamond).toLowerCase()}`;
  const due = rotate(
    chains.filter((c) => args.nowSec >= (looks.get(keyOf(c)) ?? 0)),
    args.run,
  );
  for (let i = 0; i < due.length; i++) {
    const chain = due[i];
    const start = args.now();
    if (start >= args.deadlineMs) {
      console.log(
        `[keeper] termsAnnouncementAlert: ${due.length - i} chain(s) not reached before the deadline (${due.slice(i).map((c) => c.id).join(',')}); looked at next tick`,
      );
      return;
    }
    const sliceEnd = start + Math.floor((args.deadlineMs - start) / (due.length - i));
    // eslint-disable-next-line no-await-in-loop
    const rep = await args.look(chain, sliceEnd);
    if (rep === null) continue;
    looks.set(keyOf(chain), args.now() >= sliceEnd ? args.nowSec : nextLook(rep, args.nowSec));
  }
}

/** One tick over every chain with a Diamond, each looked at when its next
 *  look is due (`nextLook`), sharing the tick fairly ({@link lookChainsFairly}). */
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
  const alerts = new AlertDelivery(env);
  const run = runIndex(tick, 60_000);
  const nowSec = Math.floor(Date.now() / 1000);
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  await lookChainsFairly(chains, {
    run,
    nowSec,
    deadlineMs: tick.deadlineMs,
    now: Date.now,
    look: async (chain, sliceEndMs) => {
      try {
        const client = deadlineClient(readClient(chain.providers), sliceEndMs);
        const rep = await alertChain(chain, {
          client,
          signedOffers: (wallets) => d1SignedOfferSigners(db, chain.id, wallets, nowSec),
          store,
          subscribers: () => listThresholdsForChain(db, chain.id),
          deliver: (a) => alerts.deliver(a),
          nowSec,
          run,
          budget: budget.value,
        });
        console.log(describeReport(rep));
        return rep;
      } catch (err) {
        console.error(`[keeper] termsAnnouncementAlert chain=${chain.id} failed: ${shortErr(err)}`);
        return null;
      }
    },
  });
  alerts.disclose('termsAnnouncementAlert');
}
