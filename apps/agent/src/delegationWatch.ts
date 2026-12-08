/**
 * #3434 — the EIP-7702 delegation watch.
 *
 * Since EIP-7702 a wallet (an externally owned account) can sign an
 * authorization that makes its address run a contract's code: its code then
 * reads `0xef0100 ‖ <delegate address>`. While it is delegated, that contract
 * can take any step the wallet can, including every step on the wallet's
 * vault. A delegation is one signature, and phishing kits ask for it. The
 * vault's own protections hold against a stranger with the key only where
 * they wait or lock; the owner should know the moment the wallet changes
 * hands this way.
 *
 * Each tick, per network, this pass reads the code of the wallets that keep
 * alert settings there (`user_thresholds`), least recently picked first,
 * {@link DELEGATION_CHECKS_PER_TICK} at a time in one batched request, and
 * records the delegate in `wallet_delegation_watch`. When it changes, the
 * owner is told: the contract it is delegated to now, the one before, and
 * what that means. A wallet seen for the first time with no delegation is
 * recorded silently; one seen for the first time already delegated is told,
 * since nobody has told it yet.
 *
 * Code that is not a delegation (a contract account, a smart wallet) is
 * recorded as no delegate: this watch is about EIP-7702 only. A read that
 * fails changes nothing and is tried again on the wallet's next turn (every
 * picked wallet goes to the back of the line, so a failing one never holds
 * the batch). An owner who set `notify_vault_outflow` to 0 (vault alerts
 * off) is not told; everyone else
 * with a linked chat or Push is, protected or not, because a delegation
 * reaches every step the wallet can take.
 *
 * In an invocation of its own, three minutes after each main tick
 * (`tickCadence.ts`), with one budget for every network
 * (`ownerAlertBudget.ts`): a change it cannot afford to tell is left
 * unrecorded and unattempted, so it leads the next batch. Ships dark: it runs
 * only while `DELEGATION_WATCH_ENABLED` is `"true"`.
 */
import { parseAddressedAlert, type AddressedAlert } from '@vaipakam/lib/telegramAlerts/message';
import type { KeeperChannelResult } from './keeperRoutes';
import { take, type AlertBudget } from './ownerAlertBudget';

/** Most wallets one network's pass checks per tick. */
export const DELEGATION_CHECKS_PER_TICK = 20;
/** What the pass charges the invocation's budget (`ownerAlertBudget.ts`):
 *  its opening and closing steps (the candidate query, the batched code read,
 *  the batched write), the chat lookup when anyone is to be told, and each
 *  wallet told: its locale, the Telegram send, its Push settings and the Push
 *  send. A change the budget cannot afford to tell is left unrecorded AND
 *  unattempted, so the wallet leads the next invocation's batch. */
export const DELEGATION_OPEN_COST = 3;
export const DELEGATION_CHATS_COST = 1;
export const DELEGATION_TELL_COST = 4;

/** The EIP-7702 delegation designator's prefix (EIP-7702, "delegation
 *  indicator"): the code of a delegated account is this followed by the
 *  20-byte delegate address, 23 bytes in all. */
const DESIGNATOR = '0xef0100';

/** The delegate a wallet's code names, or null when the code is not an
 *  EIP-7702 delegation (no code, or any other code). */
export function delegateOf(code: string | undefined | null): string | null {
  if (!code) return null;
  const c = code.toLowerCase();
  if (c.length !== DESIGNATOR.length + 40 || !c.startsWith(DESIGNATOR)) return null;
  const delegate = `0x${c.slice(DESIGNATOR.length)}`;
  return /^0x[0-9a-f]{40}$/.test(delegate) ? delegate : null;
}

export interface DelegationPassDeps {
  db: D1Database;
  chainId: number;
  /** Unix seconds now. */
  now: number;
  /** The wallets' code, in order; null where the read failed. Implemented as
   *  one batched request. */
  codesOf(wallets: readonly string[]): Promise<(string | null | undefined)[] | null>;
  chatsOf(pairs: { wallet: string; chainId: number }[]): Promise<(string | null)[]>;
  deliver(m: AddressedAlert, chatId: string): Promise<KeeperChannelResult>;
  /** Its result (whether a notice went) is not needed here: Push is best effort. */
  push?: (wallet: string, m: AddressedAlert) => Promise<boolean | void>;
  /** The invocation's budget, shared by every network's pass. */
  budget: AlertBudget;
}

export interface DelegationPassResult {
  checked: number;
  changed: number;
  told: number;
}

interface Candidate {
  wallet: string;
  flag: number | null;
  /** 1 once a read of this wallet has been recorded. */
  known: number;
  delegate: string | null;
  /** The delegate (or 'none') of an unrecorded change whose Push went. */
  pushed_for: string | null;
}

/** Run the watch for one network. */
export async function runDelegationPass(d: DelegationPassDeps): Promise<DelegationPassResult> {
  const out: DelegationPassResult = { checked: 0, changed: 0, told: 0 };
  if (!take(d.budget, DELEGATION_OPEN_COST)) return out;
  const { results: candidates } = await d.db
    .prepare(
      `SELECT t.wallet AS wallet, t.notify_vault_outflow AS flag,
              CASE WHEN w.checked_at IS NULL THEN 0 ELSE 1 END AS known, w.delegate AS delegate,
              w.pushed_for AS pushed_for
         FROM user_thresholds t
         LEFT JOIN wallet_delegation_watch w ON w.chain_id = t.chain_id AND w.wallet = LOWER(t.wallet)
        WHERE t.chain_id = ?
        ORDER BY COALESCE(w.attempted_at, 0) ASC, t.wallet ASC
        LIMIT ?`,
    )
    .bind(d.chainId, DELEGATION_CHECKS_PER_TICK)
    .all<Candidate>();
  if (candidates.length === 0) return out;

  const wallets = candidates.map((c) => c.wallet.toLowerCase());
  const codes = await d.codesOf(wallets);

  // Decide first, tell second, record last. Every picked wallet is marked
  // attempted, so one whose read keeps failing (or whose alert must be
  // retried) rotates to the back instead of holding the batch; its record is
  // left as it was, so the change is found, and told, again on its next turn.
  const recorded: { wallet: string; delegate: string | null }[] = [];
  const tell: { wallet: string; delegate: string | null; previous: string | null; pushedFor: string | null }[] = [];
  candidates.forEach((c, i) => {
    const code = codes ? codes[i] : null;
    if (code === null) return; // read failed: nothing changes
    const wallet = wallets[i]!;
    const delegate = delegateOf(code);
    const previous = c.known ? (c.delegate?.toLowerCase() ?? null) : null;
    const changed = c.known ? delegate !== previous : delegate !== null;
    out.checked++;
    recorded.push({ wallet, delegate });
    if (changed) {
      out.changed++;
      if (c.flag !== 0) tell.push({ wallet, delegate, previous, pushedFor: c.pushed_for });
    }
  });

  // Each channel on its own: a Telegram send that must be retried leaves the
  // change unrecorded (told again next turn), but Push is still tried, once
  // per change (`pushed_for`), as the keeper's own delivery does.
  const retry = new Set<string>();
  const deferred = new Set<string>();
  const pushedFor = new Map<string, string>();
  const affordable = tell.length > 0 ? Math.floor((d.budget.remaining - DELEGATION_CHATS_COST) / DELEGATION_TELL_COST) : 0;
  for (const c of tell.slice(Math.max(0, affordable))) deferred.add(c.wallet);
  const telling = tell.slice(0, Math.max(0, affordable));
  if (telling.length > 0 && take(d.budget, DELEGATION_CHATS_COST)) {
    d.budget.remaining -= telling.length * DELEGATION_TELL_COST;
    const chats = await d.chatsOf(telling.map((c) => ({ wallet: c.wallet, chainId: d.chainId })));
    for (let i = 0; i < telling.length; i++) {
      const c = telling[i]!;
      // Through the one alert parser, as every keeper alert is.
      const alert = parseAddressedAlert({
        chainId: d.chainId,
        wallet: c.wallet,
        alert: { kind: 'delegation', delegate: c.delegate, previous: c.previous },
      });
      if (!alert) continue;
      const chatId = chats[i] ?? null;
      if (chatId !== null) {
        const r = await d.deliver(alert, chatId);
        if (r === 'retry') retry.add(c.wallet);
        else if (r === 'sent') out.told++;
      }
      const key = c.delegate ?? 'none';
      if (d.push && c.pushedFor !== key) {
        try {
          await d.push(c.wallet, alert);
        } catch (err) {
          console.error('[agent] delegation Push not sent:', err instanceof Error ? err.name : 'error');
        }
        pushedFor.set(c.wallet, key);
      } else if (c.pushedFor === key) {
        pushedFor.set(c.wallet, key);
      }
    }
  }

  const keep = new Map(recorded.filter((r) => !retry.has(r.wallet) && !deferred.has(r.wallet)).map((r) => [r.wallet, r.delegate]));
  const writes = wallets.filter((wallet) => !deferred.has(wallet)).map((wallet) =>
    keep.has(wallet)
      ? d.db
          .prepare(
            `INSERT INTO wallet_delegation_watch (chain_id, wallet, delegate, checked_at, attempted_at, changed_at, pushed_for)
             VALUES (?, ?, ?, ?, ?, ?, NULL)
             ON CONFLICT (chain_id, wallet) DO UPDATE SET
               delegate = excluded.delegate,
               checked_at = excluded.checked_at,
               attempted_at = excluded.attempted_at,
               pushed_for = NULL,
               changed_at = CASE
                 WHEN wallet_delegation_watch.checked_at IS NOT NULL
                  AND wallet_delegation_watch.delegate IS excluded.delegate
                 THEN wallet_delegation_watch.changed_at ELSE excluded.changed_at END`,
          )
          .bind(d.chainId, wallet, keep.get(wallet) ?? null, d.now, d.now, d.now)
      : d.db
          .prepare(
            `INSERT INTO wallet_delegation_watch (chain_id, wallet, attempted_at, pushed_for) VALUES (?, ?, ?, ?)
             ON CONFLICT (chain_id, wallet) DO UPDATE SET
               attempted_at = excluded.attempted_at,
               pushed_for = COALESCE(excluded.pushed_for, wallet_delegation_watch.pushed_for)`,
          )
          .bind(d.chainId, wallet, d.now, pushedFor.get(wallet) ?? null),
  );
  if (writes.length > 0) await d.db.batch(writes);
  return out;
}
