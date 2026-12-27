/**
 * The alert-settings changes waiting on protected accounts: the part of a
 * signed save that would lessen a wallet's alerts, held until its wait ends.
 *
 * Kept in the agent's private state object, beside the pending chat changes,
 * for the reason given in `store.ts`: no other Worker can delete or hurry
 * one. A table of its own, not a kind of `channel_changes`: a settings change
 * and a chat change of one wallet wait independently, and an account with
 * only Push has one without having a chat.
 *
 * `settings_order` holds the newest signed save settled per wallet and
 * network, so of two saves racing each other the older can never put back a
 * change the newer one ended.
 *
 * `settings_saves` holds every save from before it is stored until it is
 * settled. The settings and this object cannot be written together, so a save
 * that was stored and never settled is found here and settled later. `stored`
 * is set once a later save found this one in the settings.
 */
import type { AlertSettingValues } from '../alertLessening';
import { CLOSED_RETENTION_SECONDS, ORDER_RETENTION_SECONDS, type SqlLike, type TxRunner } from './store';

/** A lessening waiting on one wallet and network. */
export interface SettingsChange {
  id: number;
  wallet: string;
  chainId: number;
  /** The fields to write once the wait ends, and nothing else. */
  lessened: AlertSettingValues;
  /** The signed time of the newest save this change still agrees with. */
  issuedAt: number;
  delaySeconds: number;
  /** Null until the owner was told; then the time of that plus the delay. */
  effectiveAt: number | null;
}

/** What a settled save left waiting. `fresh` when its wait is new, so the
 *  owner has to be told of it. */
export type SettleResult = { kind: 'superseded' } | { kind: 'settled'; pending: SettingsChange | null; fresh: boolean };

/** What came of a change taken to be written. */
export type SettingsOutcome = 'applied' | 'superseded' | 'unwritable' | 'again';

/** A signed save noted before it was stored; `stored` once a later save
 *  found it in the settings. */
export interface NotedSave {
  wallet: string;
  chainId: number;
  issuedAt: number;
  stored: boolean;
}

type Row = {
  id: number;
  wallet: string;
  chain_id: number;
  lessened: string;
  issued_at: number;
  delay_seconds: number;
  effective_at: number | null;
};

const read = (r: Row): SettingsChange => ({
  id: Number(r.id),
  wallet: r.wallet,
  chainId: Number(r.chain_id),
  lessened: JSON.parse(r.lessened) as AlertSettingValues,
  issuedAt: Number(r.issued_at),
  delaySeconds: Number(r.delay_seconds),
  effectiveAt: r.effective_at === null ? null : Number(r.effective_at),
});

/** One text per set of values, whatever order they were put in. */
const textOf = (v: AlertSettingValues) => JSON.stringify(Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))));

/** The store. Construct after `TelegramStateStore`, which migrates. */
export class SettingsChangeStore {
  constructor(
    private readonly sql: SqlLike,
    private readonly tx: TxRunner,
  ) {}

  /** Note a save signed at `issuedAt` that writes the fields `touched` over
   *  the save signed at `over`, before it is stored: `over` was read in the
   *  settings, so that one is known stored. {@link settleSettings} takes the
   *  notes away. */
  noteSettingsSave(wallet: string, chainId: number, issuedAt: number, over: number, touched: readonly string[], now: number): void {
    const w = wallet.toLowerCase();
    this.tx(() => {
      if (over !== issuedAt) this.sql.exec(`UPDATE settings_saves SET stored = 1 WHERE wallet = ? AND chain_id = ? AND issued_at = ?`, w, chainId, over);
      this.sql.exec(
        `INSERT INTO settings_saves (wallet, chain_id, issued_at, touched, noted_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (wallet, chain_id, issued_at) DO UPDATE SET touched = excluded.touched, noted_at = excluded.noted_at`,
        w,
        chainId,
        issuedAt,
        JSON.stringify(touched),
        now,
      );
    });
  }

  /** Saves noted at or before `notedBy` and not settled since, oldest first. */
  unsettledSaves(notedBy: number, limit: number): NotedSave[] {
    return this.sql
      .exec<{ wallet: string; chain_id: number; issued_at: number; stored: number }>(
        `SELECT wallet, chain_id, issued_at, stored FROM settings_saves WHERE noted_at <= ? ORDER BY noted_at, issued_at LIMIT ?`,
        notedBy,
        limit,
      )
      .toArray()
      .map((r) => ({ wallet: r.wallet, chainId: Number(r.chain_id), issuedAt: Number(r.issued_at), stored: Number(r.stored) === 1 }));
  }

  /** The noted save was never stored, or is settled: nothing is owed for it. */
  dropSettingsSave(wallet: string, chainId: number, issuedAt: number): void {
    this.sql.exec(`DELETE FROM settings_saves WHERE wallet = ? AND chain_id = ? AND issued_at = ?`, wallet.toLowerCase(), chainId, issuedAt);
  }

  /**
   * Settle a save signed at `issuedAt` that chose the fields `chosen`, of
   * which `lessened` must wait. Every field it chose leaves the pending
   * change (the save decides them now); the lessened ones join it. The wait
   * starts again whenever a lessening is new or different, and goes on as it
   * was when the save asks for exactly what already waits or only takes
   * something out. A save older than one already settled changes nothing.
   *
   * A change taken to be written is part of this while its outcome is open:
   * once this save is stored, the taken write is refused. Its fields that
   * the save did not choose and `inForce` does not hold join what waits, with
   * a new wait. `inForce` is the settings read after the save was stored.
   *
   * What the noted save of `issuedAt` wrote is chosen too, and what every
   * earlier one known stored wrote: this save was stored over them, and a
   * waiting change must not undo them.
   */
  settleSettings(
    wallet: string,
    chainId: number,
    issuedAt: number,
    chosen: readonly string[],
    lessened: AlertSettingValues,
    delaySeconds: number,
    now: number,
    inForce: AlertSettingValues,
  ): SettleResult {
    const w = wallet.toLowerCase();
    return this.tx(() => {
      const newest = this.sql
        .exec<{ last_issued_at: number }>(`SELECT last_issued_at FROM settings_order WHERE wallet = ? AND chain_id = ?`, w, chainId)
        .toArray()[0];
      if (newest && issuedAt < Number(newest.last_issued_at)) return { kind: 'superseded' as const };
      this.sql.exec(
        `INSERT INTO settings_order (wallet, chain_id, last_issued_at) VALUES (?, ?, ?)
         ON CONFLICT (wallet, chain_id) DO UPDATE SET last_issued_at = excluded.last_issued_at`,
        w,
        chainId,
        issuedAt,
      );
      const noted = this.sql
        .exec<{ issued_at: number; touched: string; stored: number }>(
          `DELETE FROM settings_saves WHERE wallet = ? AND chain_id = ? AND issued_at <= ? RETURNING issued_at, touched, stored`,
          w,
          chainId,
          issuedAt,
        )
        .toArray()
        .filter((r) => Number(r.stored) === 1 || Number(r.issued_at) === issuedAt);
      const touched = [...chosen, ...noted.flatMap((r) => JSON.parse(r.touched) as string[])];
      const current = this.openOf(w, chainId, 'pending');
      const taken = this.openOf(w, chainId, 'writing');
      const untouched = (change: SettingsChange | null) => Object.entries(change?.lessened ?? {}).filter(([f]) => !touched.includes(f));
      const unwritten = Object.fromEntries(untouched(taken).filter(([f, v]) => inForce[f] !== v));
      const reopened = taken !== null && Object.keys(unwritten).length > 0;
      if (reopened) this.sql.exec(`UPDATE settings_changes SET state = 'superseded', closed_at = ? WHERE id = ?`, now, taken.id);
      const next = { ...unwritten, ...Object.fromEntries(untouched(current)), ...lessened };
      if (current) {
        const same = textOf(next) === textOf(current.lessened);
        if (!reopened && (same || (Object.keys(lessened).length === 0 && Object.keys(next).length > 0))) {
          this.sql.exec(`UPDATE settings_changes SET lessened = ?, issued_at = ? WHERE id = ?`, textOf(next), issuedAt, current.id);
          return { kind: 'settled' as const, pending: { ...current, lessened: next, issuedAt }, fresh: false };
        }
        this.sql.exec(`UPDATE settings_changes SET state = 'superseded', closed_at = ? WHERE id = ?`, now, current.id);
      }
      if (Object.keys(next).length === 0) return { kind: 'settled' as const, pending: null, fresh: false };
      this.sql.exec(
        `INSERT INTO settings_changes (wallet, chain_id, lessened, issued_at, requested_at, delay_seconds) VALUES (?, ?, ?, ?, ?, ?)`,
        w,
        chainId,
        textOf(next),
        issuedAt,
        now,
        Math.max(delaySeconds, reopened ? taken.delaySeconds : 0, reopened && current ? current.delaySeconds : 0),
      );
      return { kind: 'settled' as const, pending: this.openOf(w, chainId, 'pending'), fresh: true };
    });
  }

  /** The newest change of this wallet and network in `state`. */
  private openOf(w: string, chainId: number, state: 'pending' | 'writing'): SettingsChange | null {
    const row = this.sql
      .exec<Row>(
        `SELECT id, wallet, chain_id, lessened, issued_at, delay_seconds, effective_at FROM settings_changes
          WHERE wallet = ? AND chain_id = ? AND state = ? ORDER BY id DESC LIMIT 1`,
        w,
        chainId,
        state,
      )
      .toArray()[0];
    return row ? read(row) : null;
  }

  /** The owner was told of change `id`: its wait starts. Returns when it
   *  ends, or null when it is not pending any more. */
  startSettingsWait(id: number, now: number): number | null {
    const row = this.sql
      .exec<{ effective_at: number }>(
        `UPDATE settings_changes SET effective_at = COALESCE(effective_at, ? + delay_seconds)
          WHERE id = ? AND state = 'pending' RETURNING effective_at`,
        now,
        id,
      )
      .toArray()[0];
    return row ? Number(row.effective_at) : null;
  }

  /** The notice of change `id` was tried and not accepted. */
  settingsNoticeTried(id: number, now: number): void {
    this.sql.exec(`UPDATE settings_changes SET notice_attempt_at = ? WHERE id = ? AND state = 'pending'`, now, id);
  }

  /** Changes whose owner has not been told, not tried since `retryBefore`. */
  untoldSettings(retryBefore: number, limit: number): SettingsChange[] {
    return this.sql
      .exec<Row>(
        `SELECT id, wallet, chain_id, lessened, issued_at, delay_seconds, effective_at FROM settings_changes
          WHERE state = 'pending' AND effective_at IS NULL AND COALESCE(notice_attempt_at, 0) <= ?
          ORDER BY COALESCE(notice_attempt_at, 0), id LIMIT ?`,
        retryBefore,
        limit,
      )
      .toArray()
      .map(read);
  }

  /** Changes whose wait is over. */
  dueSettings(now: number, limit: number): SettingsChange[] {
    return this.sql
      .exec<Row>(
        `SELECT id, wallet, chain_id, lessened, issued_at, delay_seconds, effective_at FROM settings_changes
          WHERE state = 'pending' AND effective_at <= ? ORDER BY effective_at, id LIMIT ?`,
        now,
        limit,
      )
      .toArray()
      .map(read);
  }

  /** Take the due change `id` to write it: from here a CANCEL is too late.
   *  The change as it stands now, or null when it is not due any more. It
   *  stays `writing` until {@link finishSettings} says what came of it. */
  takeSettings(id: number, now: number): SettingsChange | null {
    const row = this.sql
      .exec<Row>(
        `UPDATE settings_changes SET state = 'writing', taken_at = ?
          WHERE id = ? AND state = 'pending' AND effective_at <= ?
          RETURNING id, wallet, chain_id, lessened, issued_at, delay_seconds, effective_at`,
        now,
        id,
        now,
      )
      .toArray()[0];
    return row ? read(row) : null;
  }

  /** Changes taken at or before `takenBy` whose outcome was never recorded:
   *  the run that took them ended first, or its call was lost. */
  unfinishedSettings(takenBy: number, limit: number): SettingsChange[] {
    return this.sql
      .exec<Row>(
        `SELECT id, wallet, chain_id, lessened, issued_at, delay_seconds, effective_at FROM settings_changes
          WHERE state = 'writing' AND taken_at <= ? ORDER BY taken_at, id LIMIT ?`,
        takenBy,
        limit,
      )
      .toArray()
      .map(read);
  }

  /**
   * What came of the taken change `id`. `applied`: it is in the settings.
   * `superseded`: a later save was stored over it. While any save of the
   * wallet and network is noted and not settled this changes nothing: that
   * save settles the change itself and keeps what it left alone.
   * `unwritable`: this version cannot write it. `again`: it was not
   * written; it goes back untold, unless a newer change waits by now, so the
   * owner is told again and a new wait starts, and a CANCEL sent while it was
   * taken is never lost.
   */
  finishSettings(id: number, outcome: SettingsOutcome, now: number): void {
    this.tx(() => {
      if (outcome === 'again') {
        this.sql.exec(
          `UPDATE settings_changes SET state = 'pending', taken_at = NULL, effective_at = NULL, notice_attempt_at = NULL
            WHERE id = ? AND state = 'writing'
              AND NOT EXISTS (SELECT 1 FROM settings_changes o
                               WHERE o.wallet = settings_changes.wallet AND o.chain_id = settings_changes.chain_id AND o.state = 'pending')`,
          id,
        );
      }
      this.sql.exec(
        `UPDATE settings_changes SET state = ?, closed_at = ? WHERE id = ? AND state = 'writing'
            AND (? <> 'superseded' OR NOT EXISTS (SELECT 1 FROM settings_saves n
                                                   WHERE n.wallet = settings_changes.wallet AND n.chain_id = settings_changes.chain_id))`,
        outcome === 'applied' ? 'applied' : 'superseded',
        now,
        id,
        outcome,
      );
    });
  }

  /** CANCEL from `chatId`: end every waiting change of a wallet and network
   *  that chat is linked to now. */
  cancelSettingsForChat(chatId: string, now: number): { wallet: string; chainId: number }[] {
    return this.sql
      .exec<{ wallet: string; chain_id: number }>(
        `UPDATE settings_changes SET state = 'cancelled', closed_at = ?
          WHERE state = 'pending'
            AND EXISTS (SELECT 1 FROM links l
                         WHERE l.wallet = settings_changes.wallet AND l.chain_id = settings_changes.chain_id AND l.chat_id = ?)
          RETURNING wallet, chain_id`,
        now,
        chatId,
      )
      .toArray()
      .map((r) => ({ wallet: r.wallet, chainId: Number(r.chain_id) }));
  }

  /** Drop closed changes and order marks past their retention. */
  pruneSettings(now: number): void {
    this.sql.exec(`DELETE FROM settings_changes WHERE state NOT IN ('pending', 'writing') AND closed_at < ?`, now - CLOSED_RETENTION_SECONDS);
    this.sql.exec(`DELETE FROM settings_order WHERE last_issued_at < ?`, now - ORDER_RETENTION_SECONDS);
  }
}
