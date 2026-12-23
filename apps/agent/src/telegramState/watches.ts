/**
 * #3769 — the loans a wallet watches without holding them, kept in the
 * agent's private state object beside the Telegram links they are delivered
 * through (see `store.ts` for why that state is not in the shared database).
 * Which loans a wallet watches is the wallet's own setting: nothing serves it
 * publicly, and only a request the wallet signed reads it back.
 *
 * Every method runs inside the object's single-threaded request loop, and
 * each multi-statement one inside one transaction, so a limit check and the
 * write it guards are one step. Limits and scope are the shared rules in
 * `ownerLists.ts`.
 *
 * NEWEST FIRST. `watch_order` keeps the signed time of the newest request
 * applied to a wallet and loan, past the watch itself, so an older signed
 * request that arrives after a newer one is `superseded`: a late "watch"
 * cannot start again a watch the wallet has since stopped. A mark is kept as
 * long as an older request could still be presented.
 */
import { dropRetired, heldEntries, lower, scopeOf, takeChange, type OwnerRequest } from './ownerLists';
import { ORDER_RETENTION_SECONDS, type ChainDeployment, type SqlLike, type TxRunner } from './store';

/** The limits a change is checked against (the agent's configuration). */
export interface WatchLimits {
  maxLoansPerWallet: number;
  maxChangesPerDay: number;
}

export type WatchAddOutcome = 'added' | 'already-watching' | 'too-many-loans' | 'changes-spent' | 'superseded';
export type WatchRemoveOutcome = 'removed' | 'not-watching' | 'changes-spent' | 'superseded';

/** One watch, as its wallet reads it back. */
export interface WatchedLoan {
  chainId: number;
  loanId: number;
  watchedAt: number;
}

/** One watch, as the alert lane reads it. */
export interface WatchRow {
  wallet: string;
  loanId: number;
  /** The Telegram chat the wallet linked on this network. */
  chatId: string;
  lastBand: string;
  dueToldFor: number;
}

/** What the alert lane decided for one watch. `end` removes it (the loan
 *  ended); otherwise the given fields are stored and the watch is marked
 *  checked. */
export interface WatchUpdate {
  wallet: string;
  loanId: number;
  end?: boolean;
  lastBand?: string;
  dueToldFor?: number;
}

export class WatchStore {
  constructor(
    private readonly sql: SqlLike,
    private readonly tx: TxRunner,
  ) {}

  private key(r: OwnerRequest, loanId: number): readonly [string, number, string, number] {
    return [lower(r.wallet), r.dep.chainId, lower(r.dep.diamond), loanId];
  }

  private watching(r: OwnerRequest, loanId: number): boolean {
    return (
      this.sql
        .exec(`SELECT 1 FROM watched_loans WHERE wallet = ? AND chain_id = ? AND diamond = ? AND loan_id = ?`, ...this.key(r, loanId))
        .toArray().length > 0
    );
  }

  /** Whether a request signed later was already applied to this loan. */
  private overtaken(r: OwnerRequest, loanId: number): boolean {
    const row = this.sql
      .exec<{ last_issued_at: number }>(
        `SELECT last_issued_at FROM watch_order WHERE wallet = ? AND chain_id = ? AND diamond = ? AND loan_id = ?`,
        ...this.key(r, loanId),
      )
      .toArray()[0];
    return row !== undefined && r.issuedAt < Number(row.last_issued_at);
  }

  /** Note this request as the newest applied to the loan. Only after
   *  {@link overtaken} said no, so the mark never moves back. */
  private mark(r: OwnerRequest, loanId: number): void {
    this.sql.exec(`DELETE FROM watch_order WHERE last_issued_at < ?`, r.now - ORDER_RETENTION_SECONDS);
    this.sql.exec(
      `INSERT INTO watch_order (wallet, chain_id, diamond, loan_id, last_issued_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (wallet, chain_id, diamond, loan_id) DO UPDATE SET last_issued_at = excluded.last_issued_at`,
      ...this.key(r, loanId),
      r.issuedAt,
    );
  }

  /** Watch a loan. Watching a loan already watched changes nothing and
   *  spends nothing. */
  add(r: OwnerRequest, loanId: number, limits: WatchLimits): WatchAddOutcome {
    return this.tx((): WatchAddOutcome => {
      dropRetired(this.sql, 'watched_loans', r.wallet, r.deployments);
      if (this.overtaken(r, loanId)) return 'superseded';
      if (this.watching(r, loanId)) {
        this.mark(r, loanId);
        return 'already-watching';
      }
      if (heldEntries(this.sql, 'watched_loans', r) >= limits.maxLoansPerWallet) return 'too-many-loans';
      if (!takeChange(this.sql, 'watched_loans', r, limits.maxChangesPerDay)) return 'changes-spent';
      this.mark(r, loanId);
      this.sql.exec(
        `INSERT INTO watched_loans (wallet, chain_id, diamond, loan_id, scope, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        ...this.key(r, loanId),
        scopeOf(r),
        r.now,
      );
      return 'added';
    });
  }

  /** Stop watching a loan. A stop for a loan not watched is still noted, so
   *  an older "watch" that has not arrived yet cannot start it afterwards.
   *  The note is a row, so it takes a change from the day's allowance too. */
  remove(r: OwnerRequest, loanId: number, limits: WatchLimits): WatchRemoveOutcome {
    return this.tx((): WatchRemoveOutcome => {
      dropRetired(this.sql, 'watched_loans', r.wallet, r.deployments);
      if (this.overtaken(r, loanId)) return 'superseded';
      const watching = this.watching(r, loanId);
      if (!takeChange(this.sql, 'watched_loans', r, limits.maxChangesPerDay)) return 'changes-spent';
      this.mark(r, loanId);
      if (!watching) return 'not-watching';
      this.sql.exec(
        `DELETE FROM watched_loans WHERE wallet = ? AND chain_id = ? AND diamond = ? AND loan_id = ?`,
        ...this.key(r, loanId),
      );
      return 'removed';
    });
  }

  /** The wallet's watches on the given deployments: every served one for a
   *  key's signature, the signed network's alone for a contract's approval. */
  list(walletRaw: string, deps: readonly ChainDeployment[]): WatchedLoan[] {
    const wallet = lower(walletRaw);
    dropRetired(this.sql, 'watched_loans', wallet, deps);
    const out: WatchedLoan[] = [];
    for (const dep of deps) {
      for (const r of this.sql
        .exec<{ loan_id: number; created_at: number }>(
          `SELECT loan_id, created_at FROM watched_loans
            WHERE wallet = ? AND chain_id = ? AND diamond = ? ORDER BY loan_id`,
          wallet,
          dep.chainId,
          lower(dep.diamond),
        )
        .toArray()) {
        out.push({ chainId: dep.chainId, loanId: Number(r.loan_id), watchedAt: Number(r.created_at) });
      }
    }
    return out;
  }

  /**
   * The watches on one deployment to check now, least recently checked
   * first, so a long list is worked through in turn. Watches kept for any
   * other Diamond on the chain are deleted first: their loan ids belong to a
   * retired deployment, and a wallet that wants the new loan watches it anew.
   *
   * Only watches whose wallet has a chat linked on this network are taken: a
   * wallet that can be told nothing takes no place in the pass, and once it
   * links, its first check tells it where the loan stands.
   */
  due(dep: ChainDeployment, limit: number): WatchRow[] {
    const diamond = lower(dep.diamond);
    return this.tx(() => {
      this.sql.exec(`DELETE FROM watched_loans WHERE chain_id = ? AND diamond <> ?`, dep.chainId, diamond);
      return this.sql
        .exec<{ wallet: string; loan_id: number; chat_id: string; last_band: string; due_told_for: number }>(
          `SELECT w.wallet, w.loan_id, l.chat_id, w.last_band, w.due_told_for
             FROM watched_loans w JOIN links l ON l.wallet = w.wallet AND l.chain_id = w.chain_id
            WHERE w.chain_id = ? AND w.diamond = ?
            ORDER BY w.checked_at, w.wallet, w.loan_id LIMIT ?`,
          dep.chainId,
          diamond,
          limit,
        )
        .toArray()
        .map((r) => ({
          wallet: r.wallet,
          loanId: Number(r.loan_id),
          chatId: String(r.chat_id),
          lastBand: String(r.last_band),
          dueToldFor: Number(r.due_told_for),
        }));
    });
  }

  /** Record what the lane decided, all together. */
  record(dep: ChainDeployment, updates: readonly WatchUpdate[], now: number): void {
    const diamond = lower(dep.diamond);
    this.tx(() => {
      for (const u of updates) {
        const key = [lower(u.wallet), dep.chainId, diamond, u.loanId] as const;
        if (u.end) {
          this.sql.exec(
            `DELETE FROM watched_loans WHERE wallet = ? AND chain_id = ? AND diamond = ? AND loan_id = ?`,
            ...key,
          );
          continue;
        }
        this.sql.exec(
          `UPDATE watched_loans
              SET last_band = COALESCE(?, last_band),
                  due_told_for = COALESCE(?, due_told_for),
                  checked_at = ?
            WHERE wallet = ? AND chain_id = ? AND diamond = ? AND loan_id = ?`,
          u.lastBand ?? null,
          u.dueToldFor ?? null,
          now,
          ...key,
        );
      }
    });
  }
}
