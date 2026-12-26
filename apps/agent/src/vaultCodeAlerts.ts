/**
 * #3422 — owner alerts for a change to the platform's vault code.
 *
 * Every vault runs the code its registry (the VaultBeacon) resolves for it:
 * the platform's current version, unless the owner set the vault to stay on
 * one (a pin). The registry's owner (the Timelock) proposes a new current
 * version or the withdrawal of a version; the proposal waits the registry's
 * code delay, during which it can be cancelled, and then anyone applies it.
 * In an emergency, while the platform is paused, the guardian can withdraw a
 * version at once. Owner decision 2026-11-09: every vault owner is told of a
 * change before it reaches the vault, on every channel they use.
 *
 * WHAT IT READS. The registry's events, which the indexer stores in
 * `chain_event_log` (the registry is a watched platform contract) in the same
 * pass as their block. Only blocks the indexer has finished: its `diamond`
 * scan cursor moves past a block only after every row of it is stored. Each
 * opening event becomes a row of `vault_code_proposal`; a cancellation, an
 * execution or a withdrawal closes the row it is about.
 *
 * WHO IS TOLD, AND WHAT.
 *  - `proposed`: while a proposal waits (before its `executableAt`), every
 *    owner with alert settings on the network and a vault there. A proposed
 *    new current version tells each of them what their vault runs now, and
 *    either that it is set to stay on a version (the change does not reach it)
 *    or that it will run the new one, with the one step that keeps the version
 *    it runs. A proposed withdrawal tells only the owners whose vault runs the
 *    withdrawn version now, and what it runs afterwards. Protected accounts
 *    are told first (by the indexer's record of their vault's protection
 *    events, a hint for the order only).
 *  - `reminder`: for a proposed new current version, from 48 hours before it
 *    can take effect, the owners told of it whose account is protected now
 *    (read from the chain) and whose vault is not set to stay on a version
 *    and has no pin change waiting.
 *  - `withdrawn`: for 7 days after a proposal is cancelled, the owners a
 *    message about it actually reached.
 *  - `revoked`: for 7 days after the guardian's immediate withdrawal, the
 *    owners whose vault ran the withdrawn version.
 * An owner who set vault alerts off (`notify_vault_outflow` = 0) is told
 * nothing; an owner with no settings row on the network has asked for no
 * alerts there. Nothing is told about a proposal past its `executableAt`, or
 * a withdrawal older than 7 days: stale news is not an alert. So a cursor
 * that starts at the registry's first row (a new deployment, a new Diamond, a
 * rebuild of the network's rows) announces only what is still ahead. During a
 * rebuild the pass waits until the indexer has read the network again, and the
 * record of who was told is kept, so nobody is told twice.
 *
 * WHERE. The Telegram chat linked to the owner's wallet on the network
 * (through the keeper routes' own `deliver`, so the owner's alert phrase leads
 * the message) and Push when the owner opted in, each channel on its own. A
 * Telegram send refused for now is tried again on a later tick, sending only
 * what did not go (`vault_code_alert_sent`); after
 * {@link CODE_MAX_ATTEMPTS} the owner is left as attempted. Push is best
 * effort, tried once per owner and message.
 *
 * WHEN. In an invocation of its own, four minutes after each main tick
 * (`tickCadence.ts`), with one budget for every network
 * (`ownerAlertBudget.ts`). At {@link CODE_OWNERS_PER_TICK} owners per network
 * per tick, one network reaches about 1,100 owners a day, so a 7-day proposal
 * alone reaches about 8,000; notices due together share each tick (an even
 * share each, so none starves), which divides that figure between them. More
 * owners than that need a larger budget, stated here rather than discovered. Ships dark: it runs only while
 * `VAULT_CODE_ALERTS_ENABLED` is `"true"`.
 */
import { parseAddressedAlert, type AddressedAlert, type VaultCodeAlert, type VaultCodeNotice } from '@vaipakam/lib/telegramAlerts/message';
import { INDEX_SETTLED_SQL, readReplayState } from '@vaipakam/lib/indexReplay';
import type { ProtectionReader } from './alertChannelChange';
import { take, type AlertBudget } from './ownerAlertBudget';
import type { KeeperChannelResult } from './keeperRoutes';

/** Registry rows one network's pass reads per tick. */
export const CODE_ROWS_PER_TICK = 40;
/** Owners one network's pass works on per tick, over all its notices. */
export const CODE_OWNERS_PER_TICK = 4;
/** Telegram attempts before an owner is left as attempted. */
export const CODE_MAX_ATTEMPTS = 5;
/** How long before a new current version can take effect the reminder goes. */
export const CODE_REMINDER_LEAD_SECONDS = 48 * 60 * 60;
/** How long after a cancellation or a guardian withdrawal its notice goes. */
export const CODE_NOTICE_WINDOW_SECONDS = 7 * 24 * 60 * 60;
/** What the pass charges the invocation's budget (`ownerAlertBudget.ts`):
 *  its opening queries (the indexer's progress, the cursor, the registry's
 *  rows, the open changes) and the write of what it read; one candidate
 *  query and one chat lookup per notice it works on; and each owner: the
 *  vault's registry reads (one batched request), the locale, the phrase, the
 *  Telegram send, the Push settings, the Push send and the record of it. A
 *  reminder also reads the account's protection (two chain reads). */
export const CODE_OPEN_COST = 5;
export const CODE_NOTICE_COST = 2;
export const CODE_OWNER_COST = 7;
export const CODE_PROTECTION_COST = 2;

/** The registry events this pass reads, by name. */
export const VAULT_CODE_EVENTS = [
  'CurrentVaultVersionProposed',
  'VaultRevokeProposed',
  'VaultCodeProposalCancelled',
  'CurrentVaultVersionSet',
  'VaultVersionRevoked',
] as const;
const EVENTS_SQL = `event_name IN (${VAULT_CODE_EVENTS.map((e) => `'${e}'`).join(', ')})`;

/** The vault's standing in the registry, as one batched read returns it;
 *  null for a field the read could not answer. */
export interface VaultCodeState {
  /** The version the vault runs now (`resolvedVersionOf`). */
  runs: number | null;
  /** The version it is set to stay on (`pinnedVersion`; 0 = none). */
  pinned: number | null;
  /** A pin change waits (`pendingPinOf`'s `executableAt` > 0). */
  pinPending: boolean | null;
  /** The vault's own pin delay in seconds (`pinDelay`): how long a request
   *  to keep its version waits before it applies. */
  pinDelay: number | null;
  /** The platform's current version (`currentVersionId`). */
  current: number | null;
}

export interface VaultCodePassDeps {
  db: D1Database;
  chainId: number;
  /** The registry's address on this network, lower-case; null when the
   *  deployment names none (the pass then does nothing). */
  beacon: string | null;
  /** Unix seconds now. */
  now: number;
  /** The vault's registry state. Implemented as one batched request. */
  stateOf(vault: string): Promise<VaultCodeState>;
  protection: ProtectionReader;
  chatsOf(pairs: { wallet: string; chainId: number }[]): Promise<(string | null)[]>;
  deliver(m: AddressedAlert, chatId: string): Promise<KeeperChannelResult>;
  /** Resolves true only when a notice was actually sent (the owner opted in). */
  push?: (wallet: string, m: AddressedAlert) => Promise<boolean>;
  /** The invocation's budget, shared by every network's pass. */
  budget: AlertBudget;
}

export interface VaultCodePassResult {
  read: number;
  told: number;
  skipped: number;
  retry: number;
}

/** One stored registry row. */
interface EventRow {
  block_number: number;
  log_index: number;
  tx_hash: string;
  event_name: string;
  args_json: string | null;
  block_at: number;
}

/** One open or recent change. */
export interface ProposalRow {
  /** `<block>:<log>:<transaction>` of the event that opened it. */
  proposal_key: string;
  kind: 'current' | 'revoke' | 'guardian';
  version_id: number;
  successor_id: number;
  executable_at: number;
  state: 'pending' | 'withdrawn' | 'applied';
  opened_at: number;
  closed_at: number | null;
}

/** An owner a notice may go to. */
interface Candidate {
  wallet: string;
  vault: string;
  /** The row already recorded for this owner and notice (a retry). */
  telegram_done: number | null;
  push_done: number | null;
  told: number | null;
  attempts: number | null;
  /** Where the vault was created (its `UserVaultCreated`). */
  created_block: number;
  created_log: number;
}

/** What the pass does with one owner, decided from the vault's state. */
export type OwnerDecision = { send: VaultCodeAlert } | { skip: true } | { unknown: true };

/** Run the pass for one network. */
export async function runVaultCodePass(d: VaultCodePassDeps): Promise<VaultCodePassResult> {
  const out: VaultCodePassResult = { read: 0, told: 0, skipped: 0, retry: 0 };
  if (!d.beacon) return out;
  if (!take(d.budget, CODE_OPEN_COST)) return out;
  // While the indexer reads the network again from the start, the registry's
  // history is partial: a proposal could be read without its cancellation.
  // Unknown is not settled either.
  const index = await readReplayState(d.db, d.chainId);
  const indexed = index.cursorBlock;
  if (indexed === null || index.replaying !== false) return out;
  const registry = await readRegistry(d, indexed);
  out.read = registry.read;
  // Nothing is announced from part of the history: a proposal read now may
  // already be cancelled further on, in rows still to read.
  if (!registry.caughtUp) return out;

  const { results: open } = await d.db
    .prepare(
      `SELECT proposal_key, kind, version_id, successor_id, executable_at, state, opened_at, closed_at
         FROM vault_code_proposal
        WHERE chain_id = ?
          AND ((state = 'pending' AND executable_at > ?) OR (state <> 'pending' AND closed_at >= ?))
        ORDER BY opened_at ASC`,
    )
    .bind(d.chainId, d.now, d.now - CODE_NOTICE_WINDOW_SECONDS)
    .all<ProposalRow>();

  // The tick's owners are shared across every notice due, so no notice waits
  // behind another's backlog (an emergency withdrawal behind a large
  // proposal, a proposal behind its reminders): first an even share each, in
  // priority order, then any room left in priority order.
  const due = noticesDue(open, d.now);
  const drained = new Set<number>();
  let owners = CODE_OWNERS_PER_TICK;
  for (const even of [true, false]) {
    for (let i = 0; i < due.length && owners > 0; i++) {
      if (drained.has(i)) continue;
      const limit = even ? Math.max(1, Math.floor(owners / (due.length - i))) : owners;
      const worked = await workNotice(d, due[i]!.proposal, due[i]!.notice, limit, out);
      if (worked < 0) return out; // the budget is spent
      if (worked < limit) drained.add(i);
      owners -= worked;
    }
  }
  return out;
}

/** The notices due now, in priority order: the guardian's withdrawals (it
 *  has already happened), new proposals, reminders (which go only to owners
 *  a proposal reached), then cancellations. Each still gets a share of every
 *  tick (`runVaultCodePass`). */
export function noticesDue(open: readonly ProposalRow[], now: number): { proposal: ProposalRow; notice: VaultCodeNotice }[] {
  const due: { proposal: ProposalRow; notice: VaultCodeNotice; rank: number }[] = [];
  for (const p of open) {
    if (p.state === 'pending' && p.executable_at > now) {
      due.push({ proposal: p, notice: 'proposed', rank: 1 });
      if (p.kind === 'current' && now >= p.executable_at - CODE_REMINDER_LEAD_SECONDS) due.push({ proposal: p, notice: 'reminder', rank: 2 });
    } else if (p.kind === 'guardian' && p.closed_at !== null && p.closed_at >= now - CODE_NOTICE_WINDOW_SECONDS) {
      due.push({ proposal: p, notice: 'revoked', rank: 0 });
    } else if (p.state === 'withdrawn' && p.closed_at !== null && p.closed_at >= now - CODE_NOTICE_WINDOW_SECONDS) {
      due.push({ proposal: p, notice: 'withdrawn', rank: 3 });
    }
  }
  return due.sort((a, b) => a.rank - b.rank).map(({ proposal, notice }) => ({ proposal, notice }));
}

/**
 * Decide what one owner is told, from their vault's registry state. Pure.
 * Returns `unknown` when a read this notice cannot do without failed, so the
 * owner is tried again on a later tick rather than told something unsure or
 * skipped for good. `ranIt` is for the guardian's withdrawal only: whether
 * the vault ran the withdrawn version at that moment.
 */
export function decide(
  p: ProposalRow,
  notice: VaultCodeNotice,
  s: VaultCodeState,
  protectedNow: boolean | null,
  ranIt: boolean | null = null,
): OwnerDecision {
  const base = { kind: 'vaultCode' as const, notice, version: p.version_id, effectiveAt: p.kind === 'guardian' ? (p.closed_at ?? p.opened_at) : p.executable_at };
  // An unread version is 0 in the message (said to be unknown); an unread
  // pin stays null, so the message never asserts whether the vault stays on
  // a version it could not read.
  const runs = s.runs ?? 0;
  const pinned = s.pinned;
  switch (notice) {
    case 'proposed':
      if (p.kind === 'current') {
        // Every owner is told: what the vault runs now is part of the
        // message, and an unread figure is said to be unknown.
        return { send: { ...base, change: 'current', next: p.version_id, runs, pinned, pinPending: s.pinPending, pinDelay: s.pinDelay } };
      }
      // A withdrawal reaches a vault only when it runs the version now.
      if (s.runs === null) return { unknown: true };
      if (s.runs !== p.version_id) return { skip: true };
      return { send: { ...base, change: 'revoke', next: nextAfterWithdrawal(p, s), runs, pinned, pinPending: s.pinPending, pinDelay: s.pinDelay } };
    case 'reminder':
      if (s.runs === null || s.pinned === null || s.pinPending === null || protectedNow === null) return { unknown: true };
      if (!protectedNow || s.pinPending || (s.pinned > 0 && s.runs === s.pinned) || s.runs === p.version_id) return { skip: true };
      return { send: { ...base, change: 'current', next: p.version_id, runs, pinned, pinPending: false, pinDelay: s.pinDelay } };
    case 'withdrawn':
      // Only owners a message about the proposal reached are candidates.
      return { send: { ...base, change: p.kind === 'current' ? 'current' : 'revoke', next: p.kind === 'current' ? p.version_id : 0, runs, pinned, pinPending: null, pinDelay: s.pinDelay } };
    case 'revoked':
      // Whether it ran the withdrawn version is history, read at the
      // withdrawal (`ranAtWithdrawal`), never from today's pin: the owner may
      // have changed it since, or created the vault afterwards.
      if (ranIt === null) return { unknown: true };
      if (!ranIt) return { skip: true };
      // What it runs NOW, as read: a later change may already have replaced
      // the successor the withdrawal named (0 when unread: said unknown).
      return { send: { ...base, change: 'guardian', next: runs, runs, pinned, pinPending: s.pinPending, pinDelay: s.pinDelay } };
  }
}

/**
 * Whether `c`'s vault ran the version the guardian withdrew (`p`), at that
 * moment, from the registry's own history in `chain_event_log`: the vault
 * existed, and either its pin then named a version not yet withdrawn (it ran
 * that) or it had none in force (it ran the current version, which was the
 * withdrawn one exactly when the withdrawal named a successor, VLT-220).
 * Null when the history could not be read: the owner is tried again.
 */
export async function ranAtWithdrawal(
  d: VaultCodePassDeps,
  c: { vault: string; created_block: number; created_log: number },
  p: ProposalRow,
): Promise<boolean | null> {
  const [block, log] = p.proposal_key.split(':').map(Number) as [number, number];
  if (!Number.isSafeInteger(block) || !Number.isSafeInteger(log)) return null;
  // Created after the withdrawal: it never ran that version.
  if (c.created_block > block || (c.created_block === block && c.created_log > log)) return false;
  const before = `(block_number < ? OR (block_number = ? AND log_index < ?))`;
  try {
    const pin = await d.db
      .prepare(
        `SELECT event_name, args_json FROM chain_event_log
          WHERE chain_id = ? AND address = ? AND event_name IN ('VaultVersionPinned', 'VaultVersionUnpinned')
            AND ${before} AND LOWER(json_extract(args_json, '$.vault')) = ?
          ORDER BY block_number DESC, log_index DESC LIMIT 1`,
      )
      .bind(d.chainId, d.beacon, block, block, log, c.vault.toLowerCase())
      .first<{ event_name: string; args_json: string | null }>();
    let pinned = 0;
    if (pin?.event_name === 'VaultVersionPinned') {
      const id = Number((JSON.parse(pin.args_json ?? '{}') as { id?: unknown }).id);
      if (!Number.isSafeInteger(id) || id < 1) return null;
      pinned = id;
    }
    if (pinned > 0) {
      const withdrawn = await d.db
        .prepare(
          `SELECT 1 AS x FROM chain_event_log
            WHERE chain_id = ? AND address = ? AND event_name = 'VaultVersionRevoked'
              AND ${before} AND CAST(json_extract(args_json, '$.id') AS INTEGER) = ?
            LIMIT 1`,
        )
        .bind(d.chainId, d.beacon, block, block, log, pinned)
        .first();
      if (!withdrawn) return pinned === p.version_id;
    }
    return p.successor_id > 0;
  } catch (err) {
    console.error('[agent] vault code history unreadable:', err instanceof Error ? err.name : 'error');
    return null;
  }
}

/** The version a vault runs once `p`'s version is withdrawn: the successor
 *  when the current version is withdrawn, otherwise the current version; 0
 *  when it could not be read. */
function nextAfterWithdrawal(p: ProposalRow, s: VaultCodeState): number {
  if (p.successor_id > 0) return p.successor_id;
  return s.current ?? 0;
}

/** Work one notice for up to `limit` owners. Returns how many owners it
 *  worked on, or -1 when the budget ran out. */
async function workNotice(
  d: VaultCodePassDeps,
  p: ProposalRow,
  notice: VaultCodeNotice,
  limit: number,
  out: VaultCodePassResult,
): Promise<number> {
  if (!take(d.budget, CODE_NOTICE_COST)) return -1;
  const perOwner = CODE_OWNER_COST + (notice === 'reminder' ? CODE_PROTECTION_COST : 0);
  const affordable = Math.min(limit, Math.floor(d.budget.remaining / perOwner));
  if (affordable <= 0) return -1;
  const candidates = await candidatesOf(d, p, notice, affordable);
  if (candidates.length === 0) return 0;
  d.budget.remaining -= candidates.length * perOwner;
  const chats = await d.chatsOf(candidates.map((c) => ({ wallet: c.wallet, chainId: d.chainId })));
  const writes: D1PreparedStatement[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!;
    // A withdrawal notice states nothing about the vault, so it reads nothing.
    const state: VaultCodeState =
      notice === 'withdrawn' ? { runs: null, pinned: null, pinPending: null, pinDelay: null, current: null } : await d.stateOf(c.vault);
    const protectedNow = notice === 'reminder' ? ((await d.protection(c.wallet, d.chainId))?.enabled ?? null) : null;
    const ranIt = notice === 'revoked' ? await ranAtWithdrawal(d, c, p) : null;
    const decision = decide(p, notice, state, protectedNow, ranIt);
    const attempts = (c.attempts ?? 0) + 1;
    // What an earlier attempt already delivered is kept, whatever this one
    // decides: a retry never forgets a channel that went, or that the owner
    // was told (which a later withdrawal notice reads).
    const prior = { telegram: c.telegram_done ?? 0, push: c.push_done ?? 0, told: c.told ?? 0 };
    if ('skip' in decision) {
      out.skipped++;
      writes.push(record(d, p, notice, c.wallet, { outcome: 'skipped', telegram: 1, push: 1, told: prior.told, attempts }));
      continue;
    }
    if ('unknown' in decision) {
      // Tried again later; after the last attempt, left as attempted.
      writes.push(record(d, p, notice, c.wallet, { outcome: attempts >= CODE_MAX_ATTEMPTS ? 'skipped' : 'retry', ...prior, attempts }));
      continue;
    }
    // Through the one alert parser, as every keeper alert is.
    const alert = parseAddressedAlert({ chainId: d.chainId, wallet: c.wallet, alert: decision.send });
    if (!alert) {
      out.skipped++;
      writes.push(record(d, p, notice, c.wallet, { outcome: 'skipped', telegram: 1, push: 1, told: prior.told, attempts }));
      continue;
    }
    let telegram = c.telegram_done ?? 0;
    let push = c.push_done ?? 0;
    let told = c.told ?? 0;
    let retryHere = false;
    const chatId = chats[i] ?? null;
    if (!telegram) {
      if (chatId === null) telegram = 1;
      else {
        const r = await d.deliver(alert, chatId);
        if (r === 'retry') retryHere = true;
        else {
          telegram = 1;
          if (r === 'sent') told = 1;
        }
      }
    }
    if (!push) {
      if (d.push) {
        try {
          if (await d.push(c.wallet, alert)) told = 1;
        } catch (err) {
          console.error('[agent] vault code Push not sent:', err instanceof Error ? err.name : 'error');
        }
      }
      // Push is best effort: tried once per owner and message.
      push = 1;
    }
    if (told) out.told++;
    if (retryHere) out.retry++;
    const outcome = retryHere && attempts < CODE_MAX_ATTEMPTS ? 'retry' : 'sent';
    writes.push(record(d, p, notice, c.wallet, { outcome, telegram, push, told, attempts }));
  }
  if (writes.length > 0) await d.db.batch(writes);
  return candidates.length;
}

function record(
  d: VaultCodePassDeps,
  p: ProposalRow,
  notice: VaultCodeNotice,
  wallet: string,
  r: { outcome: 'sent' | 'skipped' | 'retry'; telegram: number; push: number; told: number; attempts: number },
): D1PreparedStatement {
  return d.db
    .prepare(
      `INSERT INTO vault_code_alert_sent
         (chain_id, proposal_key, notice, wallet, outcome, telegram_done, push_done, told, attempts, attempted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (chain_id, proposal_key, notice, wallet) DO UPDATE SET
         outcome = excluded.outcome,
         telegram_done = excluded.telegram_done,
         push_done = excluded.push_done,
         told = excluded.told,
         attempts = excluded.attempts,
         attempted_at = excluded.attempted_at`,
    )
    .bind(d.chainId, p.proposal_key, notice, wallet, r.outcome, r.telegram, r.push, r.told, r.attempts, d.now);
}

/**
 * The owners `notice` may go to next: those not yet recorded for it first
 * (protected accounts first, by the indexer's record of their vault's last
 * protection event, then by wallet), then those waiting a retry, least
 * recently attempted first, so a failing owner never holds the line. Only
 * owners with alert settings, vault alerts not off, and a vault.
 */
async function candidatesOf(d: VaultCodePassDeps, p: ProposalRow, notice: VaultCodeNotice, limit: number): Promise<Candidate[]> {
  // `proposed` and `revoked` go to every owner with settings and a vault;
  // `reminder` and `withdrawn` only to owners the proposal's message reached.
  const toldOfProposal =
    notice === 'reminder' || notice === 'withdrawn'
      ? `AND EXISTS (SELECT 1 FROM vault_code_alert_sent t
                      WHERE t.chain_id = s.chain_id AND t.proposal_key = ? AND t.notice = 'proposed'
                        AND t.wallet = s.wallet AND t.told = 1)`
      : '';
  const sql = `
    WITH prot AS (
      SELECT vault_emitter AS vault, kind,
             ROW_NUMBER() OVER (PARTITION BY vault_emitter ORDER BY block_number DESC, log_index DESC) AS rn
        FROM activity_events
       WHERE chain_id = ? AND kind IN ('ProtectionEnabled', 'ProtectionDisabled') AND vault_emitter IS NOT NULL
    ),
    s AS (
      SELECT t.chain_id AS chain_id, LOWER(t.wallet) AS wallet, v.vault AS vault,
             v.block_number AS created_block, v.log_index AS created_log,
             CASE WHEN p.kind = 'ProtectionEnabled' THEN 1 ELSE 0 END AS hint
        FROM user_thresholds t
        JOIN user_vaults v ON v.chain_id = t.chain_id AND v.account = LOWER(t.wallet)
        LEFT JOIN prot p ON p.vault = v.vault AND p.rn = 1
       WHERE t.chain_id = ? AND (t.notify_vault_outflow IS NULL OR t.notify_vault_outflow <> 0)
    )
    SELECT s.wallet AS wallet, s.vault AS vault, r.telegram_done AS telegram_done, r.push_done AS push_done,
           r.told AS told, r.attempts AS attempts, s.created_block AS created_block, s.created_log AS created_log
      FROM s
      LEFT JOIN vault_code_alert_sent r
        ON r.chain_id = s.chain_id AND r.proposal_key = ? AND r.notice = ? AND r.wallet = s.wallet
     WHERE (r.wallet IS NULL OR r.outcome = 'retry') ${toldOfProposal}
     ORDER BY CASE WHEN r.wallet IS NULL THEN 0 ELSE 1 END ASC, s.hint DESC, COALESCE(r.attempted_at, 0) ASC, s.wallet ASC
     LIMIT ?`;
  const binds: unknown[] = [d.chainId, d.chainId, p.proposal_key, notice];
  if (toldOfProposal) binds.push(p.proposal_key);
  binds.push(limit);
  const { results } = await d.db
    .prepare(sql)
    .bind(...binds)
    .all<Candidate>();
  return results;
}

/**
 * Read the registry's rows after the cursor (finished blocks only) into
 * `vault_code_proposal`, then move the cursor, in one batch. Returns how many
 * rows it read.
 */
async function readRegistry(d: VaultCodePassDeps, indexed: number): Promise<{ read: number; caughtUp: boolean }> {
  const cursor = await d.db
    .prepare(`SELECT block_number, log_index FROM vault_code_alert_cursor WHERE chain_id = ?`)
    .bind(d.chainId)
    .first<{ block_number: number; log_index: number }>();
  const from = cursor ?? { block_number: -1, log_index: -1 };
  const { results: rows } = await d.db
    .prepare(
      `SELECT block_number, log_index, tx_hash, event_name, args_json, block_at
         FROM chain_event_log
        WHERE chain_id = ? AND address = ? AND ${EVENTS_SQL}
          AND block_number <= ?
          AND (block_number > ? OR (block_number = ? AND log_index > ?))
        ORDER BY block_number ASC, log_index ASC
        LIMIT ?`,
    )
    .bind(d.chainId, d.beacon, indexed, from.block_number, from.block_number, from.log_index, CODE_ROWS_PER_TICK + 1)
    .all<EventRow>();
  // One row past the page says whether more are waiting.
  const caughtUp = rows.length <= CODE_ROWS_PER_TICK;
  if (!caughtUp) rows.length = CODE_ROWS_PER_TICK;
  if (rows.length === 0) return { read: 0, caughtUp };
  const writes: D1PreparedStatement[] = [];
  for (const row of rows) writes.push(...statementsFor(d, row));
  const last = rows[rows.length - 1]!;
  writes.push(
    d.db
      .prepare(
        `INSERT INTO vault_code_alert_cursor (chain_id, block_number, log_index, updated_at)
         SELECT ?, ?, ?, ? WHERE ${INDEX_SETTLED_SQL}
         ON CONFLICT (chain_id) DO UPDATE SET block_number = excluded.block_number, log_index = excluded.log_index, updated_at = excluded.updated_at`,
      )
      .bind(d.chainId, last.block_number, last.log_index, d.now, d.chainId),
  );
  // One batch: the rows and the cursor move together, so a failure reads the
  // same rows again, and every write is idempotent. Neither a new change nor
  // the cursor is written once a rebuild has been claimed: it clears both, and
  // these rows may be of a replaced block.
  await d.db.batch(writes);
  return { read: rows.length, caughtUp };
}

/** The decoded arguments of a registry row; null when out of shape. */
export function registryEvent(row: { event_name: string; args_json: string | null }):
  | { name: 'CurrentVaultVersionProposed'; id: number; executableAt: number }
  | { name: 'VaultRevokeProposed'; id: number; successorId: number; executableAt: number }
  | { name: 'VaultCodeProposalCancelled'; kind: number; id: number }
  | { name: 'CurrentVaultVersionSet'; newId: number }
  | { name: 'VaultVersionRevoked'; id: number; successorId: number; byGuardian: boolean }
  | null {
  let a: Record<string, unknown>;
  try {
    a = JSON.parse(row.args_json ?? 'null') as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof a !== 'object' || a === null) return null;
  const n = (v: unknown): number | null => {
    if (typeof v !== 'string' && typeof v !== 'number') return null;
    try {
      const b = BigInt(v);
      return b >= 0n && b <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(b) : null;
    } catch {
      return null;
    }
  };
  switch (row.event_name) {
    case 'CurrentVaultVersionProposed': {
      const id = n(a.id), at = n(a.executableAt);
      return id !== null && at !== null ? { name: row.event_name, id, executableAt: at } : null;
    }
    case 'VaultRevokeProposed': {
      const id = n(a.id), succ = n(a.successorId), at = n(a.executableAt);
      return id !== null && succ !== null && at !== null ? { name: row.event_name, id, successorId: succ, executableAt: at } : null;
    }
    case 'VaultCodeProposalCancelled': {
      const kind = n(a.kind), id = n(a.id);
      return kind !== null && id !== null ? { name: row.event_name, kind, id } : null;
    }
    case 'CurrentVaultVersionSet': {
      const newId = n(a.newId);
      return newId !== null ? { name: row.event_name, newId } : null;
    }
    case 'VaultVersionRevoked': {
      const id = n(a.id), succ = n(a.successorId);
      return id !== null && succ !== null && typeof a.byGuardian === 'boolean'
        ? { name: row.event_name, id, successorId: succ, byGuardian: a.byGuardian }
        : null;
    }
    default:
      return null;
  }
}

/** The registry's proposal kinds (`VaultBeacon.ProposalKind`): 1 a new
 *  current version, 2 a withdrawal. */
const PROPOSAL_KIND: Record<number, 'current' | 'revoke'> = { 1: 'current', 2: 'revoke' };

/** The writes one registry row makes. The registry holds one proposal at a
 *  time, so a closing event closes the pending row of its kind and version. */
function statementsFor(d: VaultCodePassDeps, row: EventRow): D1PreparedStatement[] {
  const e = registryEvent(row);
  if (!e) {
    console.warn(`[agent] vault code chain ${d.chainId}: ${row.event_name} at ${row.block_number}:${row.log_index} out of shape; skipped`);
    return [];
  }
  // The event's position AND its transaction: after a reorganisation another
  // event can stand at the same position, and who was told of the one it
  // replaced says nothing about it.
  const key = `${row.block_number}:${row.log_index}:${row.tx_hash.toLowerCase()}`;
  const open = (kind: 'current' | 'revoke' | 'guardian', id: number, successor: number, at: number, state: string, closedAt: number | null) =>
    d.db
      .prepare(
        `INSERT INTO vault_code_proposal
           (chain_id, proposal_key, kind, version_id, successor_id, executable_at, tx_hash, state, opened_at, closed_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${INDEX_SETTLED_SQL}
         ON CONFLICT (chain_id, proposal_key) DO NOTHING`,
      )
      .bind(d.chainId, key, kind, id, successor, at, row.tx_hash.toLowerCase(), state, row.block_at, closedAt, d.chainId);
  const close = (kind: 'current' | 'revoke', id: number, state: 'withdrawn' | 'applied') =>
    d.db
      .prepare(
        `UPDATE vault_code_proposal SET state = ?, closed_at = ?
          WHERE chain_id = ? AND kind = ? AND version_id = ? AND state = 'pending'`,
      )
      .bind(state, row.block_at, d.chainId, kind, id);
  switch (e.name) {
    case 'CurrentVaultVersionProposed':
      return [open('current', e.id, 0, e.executableAt, 'pending', null)];
    case 'VaultRevokeProposed':
      return [open('revoke', e.id, e.successorId, e.executableAt, 'pending', null)];
    case 'VaultCodeProposalCancelled': {
      const kind = PROPOSAL_KIND[e.kind];
      return kind ? [close(kind, e.id, 'withdrawn')] : [];
    }
    case 'CurrentVaultVersionSet':
      return [close('current', e.newId, 'applied')];
    case 'VaultVersionRevoked':
      if (!e.byGuardian) return [close('revoke', e.id, 'applied')];
      // An immediate withdrawal (VLT-224): its own row, applied at once. A
      // waiting withdrawal of the same version is overtaken by it (applied);
      // every other waiting change it leaves unable to apply ends with it:
      // making the withdrawn version current, withdrawing a version onto it
      // as successor, or withdrawing the successor it made current. Making
      // the successor current was closed as applied by the
      // CurrentVaultVersionSet the same step emits just before.
      return [
        open('guardian', e.id, e.successorId, row.block_at, 'applied', row.block_at),
        close('revoke', e.id, 'applied'),
        close('current', e.id, 'withdrawn'),
        d.db
          .prepare(
            `UPDATE vault_code_proposal SET state = 'withdrawn', closed_at = ?
              WHERE chain_id = ? AND kind = 'revoke' AND successor_id = ? AND state = 'pending'`,
          )
          .bind(row.block_at, d.chainId, e.id),
        ...(e.successorId > 0 ? [close('revoke', e.successorId, 'withdrawn')] : []),
      ];
  }
}
