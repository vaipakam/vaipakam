/**
 * #1722 — the agent's private Telegram state: which chat receives a wallet's
 * alerts, the handshake codes that link one, the protected-mode waits on
 * removing one (#3246), and the Telegram LOCK requests the keeper acts on
 * (#3088).
 *
 * WHY IT IS NOT IN THE SHARED DATABASE. Every Worker bound to the shared D1
 * (indexer, agent, keeper) could write these rows, and the keeper machine
 * reaches D1 with an account-wide token that writes every D1 database in the
 * account. A writer there could redirect a wallet's alerts to its own chat,
 * insert a LOCK request, or quietly delete a pending removal. The state now
 * lives in a SQLite Durable Object bound only to the agent (`object.ts`).
 * Cloudflare has no API that reads or writes a Durable Object's storage from
 * outside its own Worker, so nothing but the agent's code can touch it (owner
 * decision 2026-11-11, #1722). The keeper reaches the two things it needs, the
 * LOCK requests and alert delivery, through the agent's keeper-only routes.
 *
 * This file is the store itself, written against a narrow SQL surface
 * ({@link SqlLike}) so the tests run it on Node's built-in SQLite. Every
 * method is synchronous and every multi-statement method runs inside one
 * transaction ({@link TxRunner}): a Durable Object runs one request at a time,
 * so a method's read and its writes are one atomic step and no other request
 * can land between them. The guards the shared-database version needed (a
 * deliberate JSON error to abort a D1 batch) are plain comparisons here.
 *
 * The store holds no locale and no thresholds: those stay in the shared
 * `user_thresholds` row, which the keeper's watchers also read.
 */

import { LINK_SIGNATURE_CHAIN_MAX_AGE_SECONDS } from '@vaipakam/lib/alertsMessage';

/** The SQL surface the store uses: a Durable Object's `ctx.storage.sql`, or
 *  the test harness over `node:sqlite`. */
export interface SqlLike {
  exec<T extends Record<string, unknown> = Record<string, unknown>>(query: string, ...bindings: unknown[]): SqlCursorLike<T>;
}

/** The part of a SQL cursor the store reads. */
export interface SqlCursorLike<T> {
  toArray(): T[];
  readonly rowsWritten: number;
}

/** Runs `fn` as one transaction: every write it made is rolled back when it
 *  throws. A Durable Object's `ctx.storage.transactionSync`. */
export type TxRunner = <T>(fn: () => T) => T;

/** One wallet/chain row with a chat linked. */
export interface LinkedRow {
  chainId: number;
  chatId: string;
}

/** A pending removal or move of a chat (#3246). */
export interface PendingChange {
  id: number;
  wallet: string;
  chainId: number;
  kind: 'unlink' | 'replace';
  oldChatId: string;
  newChatId: string | null;
  delaySeconds: number;
  /** Null until the old chat accepted the notice; then notice time + delay. */
  effectiveAt: number | null;
}

/** #3573 — what the owner's signed status read reports for one network. */
export interface LinkStatus {
  /** When the chat was linked, or null when none is. */
  linkedAt: number | null;
  /** The removal (`unlink`) or chat move (`replace`) waiting under protected
   *  mode. `effectiveAt` is null until the chat being removed has received
   *  the notice: the wait has not started. */
  pending: { kind: 'unlink' | 'replace'; delaySeconds: number; requestedAt: number; effectiveAt: number | null } | null;
  /** The linked chat as its last handshake saw it: whether it is a private
   *  chat (`unknown` for a chat whose handshake predates the record), and
   *  its label (null when none was recorded). Null when no chat is linked.
   *  Never the chat id. */
  chat: { kind: 'private' | 'group' | 'unknown'; label: string | null } | null;
}

/**
 * #4888 — what a chat is shown beside a message for a wallet: the alert
 * phrase (#3346) and the recognition marker picked with it (an id on the
 * fixed list in `@vaipakam/lib/alertsMessage`, 0 for none). They are set,
 * told and shown together, so one value carries both.
 */
export interface AlertMark {
  phrase: string;
  marker: number;
}

/** The mark a row holds, or null when it holds no phrase. A marker never
 *  stands without its phrase. */
function markOf(phrase: string | null | undefined, marker: number | null | undefined): AlertMark | null {
  return phrase === null || phrase === undefined ? null : { phrase: String(phrase), marker: Number(marker ?? 0) };
}

/** One string per distinct mark, for grouping and comparing ('' for none). */
export function markKeyOf(mark: AlertMark | null): string {
  return mark === null ? '' : `${mark.marker}:${mark.phrase}`;
}

/** One write a channel decision makes. The whole list is applied, or none of
 *  it, by {@link TelegramStateStore.commit}. */
export type ChannelOp =
  /** Close the pending change of one chain, or of every chain (null). */
  | { op: 'supersede'; chainId: number | null }
  /** Clear one chain's chat now. */
  | { op: 'clear'; chainId: number }
  /** Record a pending change for one chain (superseding its pending one). */
  | { op: 'pend'; chainId: number; kind: 'unlink' | 'replace'; oldChatId: string; newChatId: string | null; delaySeconds: number }
  /** Revoke the handshake codes of one chain, or of every chain (null). */
  | { op: 'revokeCodes'; chainId: number | null }
  /** Link `chatId` to one chain. */
  | { op: 'link'; chainId: number; chatId: string }
  /** #3346 — queue a notice to `chatId` about a change this commit makes at
   *  once, so the notice exists exactly when the change does. */
  | { op: 'chatNotice'; chatId: string; chainId: number; kind: 'unlink' | 'replace' | 'added'; mark: AlertMark | null };

/** What {@link TelegramStateStore.commit} did: nothing (the rows in scope
 *  moved after the caller read them), or every op, with the id of each
 *  pending change it recorded (`ids`) and of each chat notice it queued
 *  (`noticeIds`), in op order. */
export type CommitResult = { ok: false; superseded?: true } | { ok: true; ids: number[]; noticeIds: number[] };

/**
 * #3836 — the signed request a write carries, for the newest-first order
 * of link and unlink requests. `scope` is the chain the request applies to,
 * or null for one that applies to every chain (an unlink signed with the
 * wallet's own key). A request is refused when it is strictly older than
 * the newest one already applied to its scope: for one chain, that chain's
 * mark and the wallet-wide mark; for every chain, every mark the wallet
 * has. Applying it raises its scope's mark, so a wallet-wide request
 * raises the mark on every chain at once.
 */
export interface RequestOrder {
  issuedAt: number;
  scope: number | null;
}

/** What {@link TelegramStateStore.issueLinkCode} did. */
export type IssueResult = 'issued' | 'taken' | 'superseded';

/** #3836 — an order mark outlives the oldest request it could still refuse
 *  (seven days, the longest a signed alert request is presentable) by this
 *  margin; past that the request's own age check refuses it anyway. */
export const ORDER_RETENTION_SECONDS = LINK_SIGNATURE_CHAIN_MAX_AGE_SECONDS + 60;

/** One wallet's open LOCK requests on a chain, taken together. */
export interface LockRequest {
  /** The newest open request: every open one up to it is handled together. */
  id: number;
  wallet: string;
  /** When the newest was sent, in Unix seconds. */
  requestedAt: number;
}

/** A LOCK request no outcome has come back for, to tell its chat. */
export interface UnansweredLock {
  chainId: number;
  wallet: string;
  upToId: number;
  chatId: string;
}

/** One deployment of the protocol: a chain and the Diamond on it. LOCK
 *  state is kept per deployment, never per chain alone, so a request made
 *  against one Diamond is never handed to a keeper working another one on
 *  the same chain (a fresh deploy keeps the chain id). */
export interface ChainDeployment {
  chainId: number;
  diamond: string;
}

/** How a recorded LOCK went, as the agent tells the chat. */
export interface LockLink {
  wallet: string;
  chainId: number;
  /** Recorded for the keeper: a keeper is working LOCK requests on the chain. */
  recorded: boolean;
}

/** #3346 — a notice to a chat that stopped getting alerts is retried for
 *  this long, then dropped with the chat id it holds. */
export const CHAT_NOTICE_TTL_SECONDS = 60 * 60;
/** Closed changes are kept this long for the record, then pruned. */
export const CLOSED_RETENTION_SECONDS = 90 * 24 * 60 * 60;
/** Handled LOCK requests are kept this long, then pruned. */
export const LOCK_RETENTION_SECONDS = 30 * 24 * 60 * 60;

/** The schema, by version. A new version appends; nothing is edited in place,
 *  because a deployed object has already run the earlier steps. */
const SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS link_codes (
     code       TEXT PRIMARY KEY,
     wallet     TEXT NOT NULL,
     chain_id   INTEGER NOT NULL,
     expires_at INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS idx_link_codes_exp ON link_codes(expires_at);
   CREATE INDEX IF NOT EXISTS idx_link_codes_wallet ON link_codes(wallet, chain_id);
   CREATE TABLE IF NOT EXISTS links (
     wallet    TEXT NOT NULL,
     chain_id  INTEGER NOT NULL,
     chat_id   TEXT NOT NULL,
     linked_at INTEGER NOT NULL,
     PRIMARY KEY (wallet, chain_id)
   );
   CREATE INDEX IF NOT EXISTS idx_links_chat ON links(chat_id);
   CREATE TABLE IF NOT EXISTS channel_changes (
     id                INTEGER PRIMARY KEY AUTOINCREMENT,
     wallet            TEXT    NOT NULL,
     chain_id          INTEGER NOT NULL,
     kind              TEXT    NOT NULL CHECK (kind IN ('unlink', 'replace')),
     old_chat_id       TEXT    NOT NULL,
     new_chat_id       TEXT,
     requested_at      INTEGER NOT NULL,
     delay_seconds     INTEGER NOT NULL,
     notified_at       INTEGER,
     notice_attempt_at INTEGER,
     effective_at      INTEGER,
     state             TEXT    NOT NULL DEFAULT 'pending'
                       CHECK (state IN ('pending', 'applied', 'cancelled', 'superseded')),
     closed_at         INTEGER
   );
   CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_changes_one_pending
     ON channel_changes (wallet, chain_id) WHERE state = 'pending';
   CREATE INDEX IF NOT EXISTS idx_channel_changes_due ON channel_changes (state, effective_at);
   CREATE INDEX IF NOT EXISTS idx_channel_changes_unnotified ON channel_changes (state, notified_at, notice_attempt_at);
   CREATE INDEX IF NOT EXISTS idx_channel_changes_old_chat ON channel_changes (old_chat_id, state);
   CREATE TABLE IF NOT EXISTS lock_requests (
     id           INTEGER PRIMARY KEY AUTOINCREMENT,
     chain_id     INTEGER NOT NULL,
     diamond      TEXT NOT NULL,
     wallet       TEXT NOT NULL,
     update_id    INTEGER NOT NULL,
     requested_at INTEGER NOT NULL,
     handled_at   INTEGER,
     outcome      TEXT,
     warned_at    INTEGER,
     UNIQUE (update_id, chain_id, wallet)
   );
   CREATE INDEX IF NOT EXISTS idx_lock_requests_open ON lock_requests(chain_id, diamond, handled_at, id);
   CREATE TABLE IF NOT EXISTS lock_readiness (
     chain_id INTEGER NOT NULL,
     diamond  TEXT NOT NULL,
     seen_at  INTEGER NOT NULL,
     PRIMARY KEY (chain_id, diamond)
   );`,
  // #3836 — the newest applied link or unlink request's signed time, per
  // wallet and chain, and per wallet for a request that applied to every
  // chain (see RequestOrder).
  `CREATE TABLE IF NOT EXISTS request_order_chain (
     wallet         TEXT NOT NULL,
     chain_id       INTEGER NOT NULL,
     last_issued_at INTEGER NOT NULL,
     PRIMARY KEY (wallet, chain_id)
   );
   CREATE TABLE IF NOT EXISTS request_order_wallet (
     wallet         TEXT PRIMARY KEY,
     last_issued_at INTEGER NOT NULL
   );`,
  // #3346 — the alert phrase and what each chat was told of it; the chat
  // types the handshake saw; and the notices to a chat that just stopped
  // (or started) getting a wallet's alerts.
  // A phrase row is the wallet's on every network (`chain_id` 0, set by a
  // key-signed request) or one network's (set by a contract wallet's
  // approval, which proves control on that network only); a network's row
  // takes precedence there. What a chat was told follows the same rule.
  `CREATE TABLE IF NOT EXISTS alert_phrases (
     wallet    TEXT NOT NULL,
     chain_id  INTEGER NOT NULL,
     phrase    TEXT,
     issued_at INTEGER NOT NULL,
     set_at    INTEGER NOT NULL,
     PRIMARY KEY (wallet, chain_id)
   );
   CREATE TABLE IF NOT EXISTS phrase_told (
     wallet   TEXT NOT NULL,
     chat_id  TEXT NOT NULL,
     chain_id INTEGER NOT NULL,
     phrase   TEXT,
     told_at  INTEGER NOT NULL,
     PRIMARY KEY (wallet, chat_id, chain_id)
   );
   CREATE TABLE IF NOT EXISTS phrase_notices (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     wallet     TEXT NOT NULL,
     chat_id    TEXT NOT NULL,
     chain_id   INTEGER NOT NULL,
     target     TEXT,
     created_at INTEGER NOT NULL,
     attempt_at INTEGER,
     UNIQUE (wallet, chat_id, chain_id)
   );
   CREATE INDEX IF NOT EXISTS idx_phrase_notices_attempt ON phrase_notices (attempt_at);
   CREATE TABLE IF NOT EXISTS chat_types (
     chat_id    TEXT PRIMARY KEY,
     is_private INTEGER NOT NULL,
     seen_at    INTEGER NOT NULL
   );
   CREATE TABLE IF NOT EXISTS chat_notices (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     chat_id    TEXT NOT NULL,
     wallet     TEXT NOT NULL,
     chain_id   INTEGER NOT NULL,
     kind       TEXT NOT NULL CHECK (kind IN ('unlink', 'replace', 'added')),
     phrase     TEXT,
     created_at INTEGER NOT NULL,
     attempt_at INTEGER
   );`,
  // #4888 — the recognition marker beside the phrase: in the phrase record,
  // in what each chat was told, in the notice of a change, and in a chat
  // notice's captured mark. 0 is none; a row with no phrase has none.
  `ALTER TABLE alert_phrases ADD COLUMN marker INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE phrase_told ADD COLUMN marker INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE phrase_notices ADD COLUMN target_marker INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE chat_notices ADD COLUMN marker INTEGER NOT NULL DEFAULT 0;`,
  // The label of a chat (its account's @username or name, or a group's
  // title), as its last handshake saw it, so the owner's signed status read
  // can say WHICH Telegram account the alerts go to. Null for a chat whose
  // handshake predates this column.
  `ALTER TABLE chat_types ADD COLUMN label TEXT;`,
  // #3771 / #3769 — the wallet's goals, the loans it watches without holding
  // a side, and the count of a day's changes to each. `scope` is 0 for an
  // entry kept by a key's signature and the network for one kept by a
  // contract wallet's approval (see `ownerLists.ts`). `watch_order` outlives
  // the watch, so a request signed earlier cannot undo a later one.
  `CREATE TABLE IF NOT EXISTS goals (
     id            INTEGER PRIMARY KEY AUTOINCREMENT,
     wallet        TEXT NOT NULL,
     scope         INTEGER NOT NULL,
     chain_id      INTEGER NOT NULL,
     diamond       TEXT NOT NULL,
     name          TEXT NOT NULL,
     asset         TEXT NOT NULL,
     target_amount TEXT NOT NULL,
     target_date   INTEGER NOT NULL,
     attach_kind   TEXT NOT NULL CHECK (attach_kind IN ('slot', 'loans')),
     attach_json   TEXT NOT NULL,
     signed_at     INTEGER NOT NULL,
     created_at    INTEGER NOT NULL,
     updated_at    INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS idx_goals_wallet ON goals (wallet, chain_id, diamond);
   CREATE TABLE IF NOT EXISTS watched_loans (
     wallet       TEXT NOT NULL,
     chain_id     INTEGER NOT NULL,
     diamond      TEXT NOT NULL,
     loan_id      INTEGER NOT NULL,
     scope        INTEGER NOT NULL,
     created_at   INTEGER NOT NULL,
     last_band    TEXT NOT NULL DEFAULT 'healthy',
     due_told_for INTEGER NOT NULL DEFAULT 0,
     checked_at   INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (wallet, chain_id, diamond, loan_id)
   );
   CREATE INDEX IF NOT EXISTS idx_watched_loans_due ON watched_loans (chain_id, diamond, checked_at);
   CREATE TABLE IF NOT EXISTS watch_order (
     wallet         TEXT NOT NULL,
     chain_id       INTEGER NOT NULL,
     diamond        TEXT NOT NULL,
     loan_id        INTEGER NOT NULL,
     last_issued_at INTEGER NOT NULL,
     PRIMARY KEY (wallet, chain_id, diamond, loan_id)
   );
   CREATE INDEX IF NOT EXISTS idx_watch_order_age ON watch_order (last_issued_at);
   CREATE TABLE IF NOT EXISTS owner_changes (
     wallet TEXT NOT NULL,
     scope  INTEGER NOT NULL,
     list   TEXT NOT NULL,
     day    INTEGER NOT NULL,
     count  INTEGER NOT NULL,
     PRIMARY KEY (wallet, scope, list, day)
   );`,
  // The alert-settings changes waiting on protected accounts, and the newest
  // settled save per wallet and network (see `settingsChanges.ts`).
  `CREATE TABLE IF NOT EXISTS settings_changes (
     id                INTEGER PRIMARY KEY AUTOINCREMENT,
     wallet            TEXT    NOT NULL,
     chain_id          INTEGER NOT NULL,
     lessened          TEXT    NOT NULL,
     issued_at         INTEGER NOT NULL,
     requested_at      INTEGER NOT NULL,
     delay_seconds     INTEGER NOT NULL,
     notice_attempt_at INTEGER,
     effective_at      INTEGER,
     state             TEXT    NOT NULL DEFAULT 'pending'
                       CHECK (state IN ('pending', 'writing', 'applied', 'cancelled', 'superseded')),
     taken_at          INTEGER,
     closed_at         INTEGER
   );
   CREATE UNIQUE INDEX IF NOT EXISTS idx_settings_changes_one_pending
     ON settings_changes (wallet, chain_id) WHERE state = 'pending';
   CREATE INDEX IF NOT EXISTS idx_settings_changes_due ON settings_changes (state, effective_at);
   CREATE TABLE IF NOT EXISTS settings_order (
     wallet         TEXT NOT NULL,
     chain_id       INTEGER NOT NULL,
     last_issued_at INTEGER NOT NULL,
     PRIMARY KEY (wallet, chain_id)
   );
   CREATE TABLE IF NOT EXISTS settings_saves (
     wallet    TEXT NOT NULL,
     chain_id  INTEGER NOT NULL,
     issued_at INTEGER NOT NULL,
     touched   TEXT NOT NULL,
     noted_at  INTEGER NOT NULL,
     stored    INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (wallet, chain_id, issued_at)
   );
   CREATE INDEX IF NOT EXISTS idx_settings_saves_noted ON settings_saves (noted_at);`,
];

/** Bring the schema to the current version. Idempotent. */
export function migrate(sql: SqlLike, tx: TxRunner): void {
  tx(() => {
    sql.exec(`CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)`);
    const row = sql.exec<{ version: number }>(`SELECT version FROM schema_version`).toArray()[0];
    let version = row ? Number(row.version) : 0;
    if (!row) sql.exec(`INSERT INTO schema_version (version) VALUES (0)`);
    for (; version < SCHEMA.length; version++) {
      for (const stmt of SCHEMA[version]!.split(';').map((s) => s.trim()).filter(Boolean)) sql.exec(stmt);
      sql.exec(`UPDATE schema_version SET version = ?`, version + 1);
    }
  });
}

const lower = (w: string) => w.toLowerCase();

/** The store. Construct once per object; {@link migrate} runs first. */
export class TelegramStateStore {
  constructor(
    private readonly sql: SqlLike,
    private readonly tx: TxRunner,
  ) {
    migrate(sql, tx);
  }

  // ─── Handshake codes ──────────────────────────────────────────────────

  /** Store a handshake code for a link request signed at `issuedAt`.
   *  `taken` when the code is already taken (a collision; the caller draws
   *  another); `superseded` when a later-signed link or unlink request was
   *  already applied for this wallet and chain (#3836), and nothing is
   *  stored. The order check, the mark and the code are one transaction. */
  issueLinkCode(code: string, wallet: string, chainId: number, expiresAt: number, issuedAt: number): IssueResult {
    const w = lower(wallet);
    return this.tx(() => {
      const taken = this.sql.exec(`SELECT 1 FROM link_codes WHERE code = ?`, code).toArray().length > 0;
      if (taken) return 'taken';
      const order = { issuedAt, scope: chainId };
      if (!this.inOrder(w, order)) return 'superseded';
      this.raiseOrder(w, order);
      this.sql.exec(
        `INSERT INTO link_codes (code, wallet, chain_id, expires_at) VALUES (?, ?, ?, ?)`,
        code,
        w,
        chainId,
        expiresAt,
      );
      return 'issued';
    });
  }

  // ─── Request order (#3836) ────────────────────────────────────────────

  /** True when `order` is not older than the newest request already applied
   *  to its scope (see {@link RequestOrder}). */
  private inOrder(w: string, order: RequestOrder): boolean {
    const walletMark = this.sql
      .exec<{ m: number | null }>(`SELECT MAX(last_issued_at) AS m FROM request_order_wallet WHERE wallet = ?`, w)
      .toArray()[0]?.m;
    const chainMark =
      order.scope === null
        ? this.sql
            .exec<{ m: number | null }>(`SELECT MAX(last_issued_at) AS m FROM request_order_chain WHERE wallet = ?`, w)
            .toArray()[0]?.m
        : this.sql
            .exec<{ m: number | null }>(
              `SELECT MAX(last_issued_at) AS m FROM request_order_chain WHERE wallet = ? AND chain_id = ?`,
              w,
              order.scope,
            )
            .toArray()[0]?.m;
    const newest = Math.max(Number(walletMark ?? 0), Number(chainMark ?? 0));
    return order.issuedAt >= newest;
  }

  /** Record `order` as the newest request applied to its scope. Only after
   *  {@link inOrder} passed, so the mark never moves back. */
  private raiseOrder(w: string, order: RequestOrder): void {
    if (order.scope === null) {
      this.sql.exec(
        `INSERT INTO request_order_wallet (wallet, last_issued_at) VALUES (?, ?)
         ON CONFLICT (wallet) DO UPDATE SET last_issued_at = MAX(last_issued_at, excluded.last_issued_at)`,
        w,
        order.issuedAt,
      );
    } else {
      this.sql.exec(
        `INSERT INTO request_order_chain (wallet, chain_id, last_issued_at) VALUES (?, ?, ?)
         ON CONFLICT (wallet, chain_id) DO UPDATE SET last_issued_at = MAX(last_issued_at, excluded.last_issued_at)`,
        w,
        order.scope,
        order.issuedAt,
      );
    }
  }

  /** Consume a code: it is deleted whatever happens, so it is good once.
   *  Null when unknown or expired. */
  consumeLinkCode(code: string, now: number): { wallet: string; chainId: number } | null {
    return this.tx(() => {
      const row = this.sql
        .exec<{ wallet: string; chain_id: number; expires_at: number }>(
          `SELECT wallet, chain_id, expires_at FROM link_codes WHERE code = ?`,
          code,
        )
        .toArray()[0];
      if (!row) return null;
      this.sql.exec(`DELETE FROM link_codes WHERE code = ?`, code);
      if (Number(row.expires_at) < now) return null;
      return { wallet: row.wallet, chainId: Number(row.chain_id) };
    });
  }

  /** Delete expired codes; returns how many. */
  sweepExpiredCodes(now: number): number {
    return this.sql.exec(`DELETE FROM link_codes WHERE expires_at < ?`, now).rowsWritten;
  }

  // ─── Links ────────────────────────────────────────────────────────────

  /** The rows of `wallet` with a chat linked, on one chain or every chain. */
  linkedRows(wallet: string, chainId: number | null): LinkedRow[] {
    const rows =
      chainId === null
        ? this.sql
            .exec<{ chain_id: number; chat_id: string }>(
              `SELECT chain_id, chat_id FROM links WHERE wallet = ? ORDER BY chain_id`,
              lower(wallet),
            )
            .toArray()
        : this.sql
            .exec<{ chain_id: number; chat_id: string }>(
              `SELECT chain_id, chat_id FROM links WHERE wallet = ? AND chain_id = ?`,
              lower(wallet),
              chainId,
            )
            .toArray();
    return rows.map((r) => ({ chainId: Number(r.chain_id), chatId: String(r.chat_id) }));
  }

  /** #3573 — the link status of `wallet` on `chainId`, as the owner's signed
   *  read reports it: when its chat was linked (null: none), and the removal
   *  or chat move waiting there, if any. Never a chat id. A pending change
   *  whose wait has passed stays reported until the tick applies it. */
  linkStatus(wallet: string, chainId: number): LinkStatus {
    const w = lower(wallet);
    const link = this.sql
      .exec<{ linked_at: number; is_private: number | null; label: string | null }>(
        `SELECT l.linked_at, t.is_private, t.label FROM links l LEFT JOIN chat_types t ON t.chat_id = l.chat_id
          WHERE l.wallet = ? AND l.chain_id = ?`,
        w,
        chainId,
      )
      .toArray()[0];
    const change = this.sql
      .exec<{ kind: 'unlink' | 'replace'; delay_seconds: number; requested_at: number; effective_at: number | null }>(
        `SELECT kind, delay_seconds, requested_at, effective_at FROM channel_changes
          WHERE wallet = ? AND chain_id = ? AND state = 'pending' ORDER BY id DESC LIMIT 1`,
        w,
        chainId,
      )
      .toArray()[0];
    return {
      linkedAt: link ? Number(link.linked_at) : null,
      pending: change
        ? {
            kind: change.kind,
            delaySeconds: Number(change.delay_seconds),
            requestedAt: Number(change.requested_at),
            effectiveAt: change.effective_at === null ? null : Number(change.effective_at),
          }
        : null,
      chat: link
        ? {
            kind: link.is_private === null || link.is_private === undefined ? 'unknown' : Number(link.is_private) === 1 ? 'private' : 'group',
            label: typeof link.label === 'string' ? link.label : null,
          }
        : null,
    };
  }

  /** The chat each (wallet, chain) is linked to, in input order (null: none). */
  chatsOf(pairs: readonly { wallet: string; chainId: number }[]): (string | null)[] {
    return pairs.map((p) => {
      const row = this.sql
        .exec<{ chat_id: string }>(`SELECT chat_id FROM links WHERE wallet = ? AND chain_id = ?`, lower(p.wallet), p.chainId)
        .toArray()[0];
      return row ? String(row.chat_id) : null;
    });
  }

  // ─── Alert phrase (#3346) ─────────────────────────────────────────────

  /** Record whether `chatId` is a private chat, and its label, as a
   *  handshake from it saw. A chat never seen counts as a group: it is shown
   *  no phrase. */
  recordChatType(chatId: string, isPrivate: boolean, now: number, label: string | null = null): void {
    this.sql.exec(
      `INSERT INTO chat_types (chat_id, is_private, seen_at, label) VALUES (?, ?, ?, ?)
       ON CONFLICT (chat_id) DO UPDATE SET is_private = excluded.is_private, seen_at = excluded.seen_at, label = excluded.label`,
      chatId,
      isPrivate ? 1 : 0,
      now,
      label,
    );
  }

  private isPrivateChat(chatId: string): boolean {
    const row = this.sql.exec<{ p: number }>(`SELECT is_private AS p FROM chat_types WHERE chat_id = ?`, chatId).toArray()[0];
    return row !== undefined && Number(row.p) === 1;
  }

  /** What `chatId` was last told for `w` on `chainId` (the phrase and its
   *  marker): that network's own record when it has one, else the
   *  wallet-wide one. */
  private toldFor(w: string, chatId: string, chainId: number): AlertMark | null {
    const row = this.sql
      .exec<{ phrase: string | null; marker: number }>(
        `SELECT phrase, marker FROM phrase_told WHERE wallet = ? AND chat_id = ? AND chain_id IN (?, 0)
          ORDER BY chain_id DESC LIMIT 1`,
        w,
        chatId,
        chainId,
      )
      .toArray()[0];
    return row ? markOf(row.phrase, row.marker) : null;
  }

  /**
   * The mark each message should lead with, in input order: the phrase and
   * marker `chatId` was last told for `wallet` (the recipient wallet) on
   * `chainId` (the network the message is about), and only for a private
   * chat still linked for that wallet. Null otherwise, including for a chat
   * linked after the phrase was set, until the owner sets it again. This is
   * the one step that puts a mark on a message (#4888): every send path
   * reads it here.
   */
  phraseMarksOf(items: readonly { wallet: string; chatId: string; chainId: number }[]): (AlertMark | null)[] {
    return items.map(({ wallet, chatId, chainId }) => {
      const w = lower(wallet);
      if (!this.isPrivateChat(chatId)) return null;
      const linked = this.sql
        .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM links WHERE wallet = ? AND chat_id = ?`, w, chatId)
        .toArray()[0];
      if (!linked || Number(linked.n) === 0) return null;
      return this.toldFor(w, chatId, chainId);
    });
  }

  /** The chat linked to each (wallet, chain) and the phrase that chat was
   *  last told for it, in one read: the due-date reminder's batch lookup. */
  chatMarksOf(pairs: readonly { wallet: string; chainId: number }[]): { chatId: string | null; mark: AlertMark | null }[] {
    const chats = this.chatsOf(pairs);
    return pairs.map((p, i) => {
      const chatId = chats[i] ?? null;
      return { chatId, mark: chatId ? (this.phraseMarksOf([{ wallet: p.wallet, chatId, chainId: p.chainId }])[0] ?? null) : null };
    });
  }

  /** Whether `wallet` has a phrase on `chainId`, since when, whether it
   *  is that network's own (`network`) or the wallet's on every network
   *  (`all`), and whether a marker is set with it (#4888). Never the phrase
   *  and never the marker's id. */
  phraseStatus(
    wallet: string,
    chainId: number,
  ): { set: boolean; setAt: number | null; scope: 'all' | 'network' | null; markerSet: boolean } {
    const row = this.sql
      .exec<{ phrase: string | null; marker: number; set_at: number; chain_id: number }>(
        `SELECT phrase, marker, set_at, chain_id FROM alert_phrases WHERE wallet = ? AND chain_id IN (?, 0)
          ORDER BY chain_id DESC LIMIT 1`,
        lower(wallet),
        chainId,
      )
      .toArray()[0];
    if (!row) return { set: false, setAt: null, scope: null, markerSet: false };
    const scope = Number(row.chain_id) === 0 ? ('all' as const) : ('network' as const);
    return row.phrase !== null
      ? { set: true, setAt: Number(row.set_at), scope, markerSet: Number(row.marker) !== 0 }
      : { set: false, setAt: Number(row.set_at), scope, markerSet: false };
  }

  /**
   * Set (or, with `mark` null, remove) the alert phrase of `wallet` and the
   * marker picked with it (#4888), for a request signed at `issuedAt`.
   * Removing the phrase removes the marker: a marker never stands alone. The scope follows the signer's authority:
   * `chainId` null (a key-signed request) is the wallet's phrase on every
   * network and replaces every record the wallet has; a network id (a
   * contract wallet's approval, which proves control there only) sets that
   * network's own phrase, which takes precedence there and leaves the others
   * alone.
   *
   * A request signed strictly before the newest one that set a phrase on the
   * networks it covers (either kind) is `superseded`. A phrase is set only
   * while a private chat is linked for the wallet (on that network, for a
   * network's phrase) — `no-private-chat` otherwise — because the owner
   * confirms it there: each such private chat gets a pending notice of the
   * phrase now in force on those networks, and moves to it only once Telegram
   * accepted that notice ({@link phraseNoticeSent}). Removing needs no chat.
   * Returns whether any linked chat in scope is a group, which is shown no
   * phrase.
   */
  setPhrase(
    wallet: string,
    chainId: number | null,
    mark: AlertMark | null,
    issuedAt: number,
    now: number,
  ): { kind: 'superseded' } | { kind: 'no-private-chat' } | { kind: 'set'; groupLinked: boolean; scope: 'all' | 'network' } {
    const w = lower(wallet);
    const c = chainId ?? 0;
    return this.tx(() => {
      const newest = this.sql
        .exec<{ i: number | null }>(
          c === 0
            ? `SELECT MAX(issued_at) AS i FROM alert_phrases WHERE wallet = ?`
            : `SELECT MAX(issued_at) AS i FROM alert_phrases WHERE wallet = ? AND chain_id IN (?, 0)`,
          ...(c === 0 ? [w] : [w, c]),
        )
        .toArray()[0];
      if (newest && newest.i !== null && issuedAt < Number(newest.i)) return { kind: 'superseded' as const };
      const chats = this.sql
        .exec<{ chat_id: string }>(
          c === 0
            ? `SELECT DISTINCT chat_id FROM links WHERE wallet = ? ORDER BY chat_id`
            : `SELECT DISTINCT chat_id FROM links WHERE wallet = ? AND chain_id = ? ORDER BY chat_id`,
          ...(c === 0 ? [w] : [w, c]),
        )
        .toArray()
        .map((r) => String(r.chat_id));
      const privateChats = chats.filter((id) => this.isPrivateChat(id));
      if (mark !== null && privateChats.length === 0) return { kind: 'no-private-chat' as const };
      if (c === 0) {
        // The wallet's phrase everywhere: no network keeps its own, and no
        // notice of a network's earlier change is still to be sent.
        this.sql.exec(`DELETE FROM alert_phrases WHERE wallet = ?`, w);
        this.sql.exec(`DELETE FROM phrase_notices WHERE wallet = ? AND chain_id <> 0`, w);
      }
      this.sql.exec(
        `INSERT INTO alert_phrases (wallet, chain_id, phrase, marker, issued_at, set_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (wallet, chain_id) DO UPDATE SET phrase = excluded.phrase, marker = excluded.marker,
           issued_at = excluded.issued_at, set_at = excluded.set_at`,
        w,
        c,
        mark?.phrase ?? null,
        mark?.marker ?? 0,
        issuedAt,
        now,
      );
      for (const chatId of privateChats) {
        // A replaced notice is deleted and a new one inserted, so the new
        // one has a new id (AUTOINCREMENT never reuses one): the answer to
        // a send of the replaced notice can never close this one.
        this.sql.exec(`DELETE FROM phrase_notices WHERE wallet = ? AND chat_id = ? AND chain_id = ?`, w, chatId, c);
        this.sql.exec(
          `INSERT INTO phrase_notices (wallet, chat_id, chain_id, target, target_marker, created_at, attempt_at) VALUES (?, ?, ?, ?, ?, ?, NULL)`,
          w,
          chatId,
          c,
          mark?.phrase ?? null,
          mark?.marker ?? 0,
          now,
        );
      }
      return { kind: 'set' as const, groupLinked: privateChats.length < chats.length, scope: c === 0 ? ('all' as const) : ('network' as const) };
    });
  }

  /** Phrase notices to send: never tried, or last tried before
   *  `retryBefore`, least recently tried first. Each names the networks it
   *  covers (`chainIds`: the one network of a network's phrase, else every
   *  network the chat is linked on for the wallet that has no phrase of its
   *  own), what the chat was last told on each of them (`told`, in
   *  `chainIds` order) and the phrase it is to be told (`target`). `id`
   *  names this revision of the notice for {@link phraseNoticeSent}. */
  duePhraseNotices(
    retryBefore: number,
    limit: number,
  ): {
    id: number;
    wallet: string;
    chatId: string;
    chainId: number;
    told: (AlertMark | null)[];
    target: AlertMark | null;
    chainIds: number[];
  }[] {
    // A notice that covers no network any more (every chat link it named was
    // removed, or each network set its own phrase since) has nothing to say:
    // it is retired here, so it never holds a place in the batch.
    const out: ReturnType<TelegramStateStore['duePhraseNotices']> = [];
    for (;;) {
      const rows = this.sql
        .exec<{ id: number; wallet: string; chat_id: string; chain_id: number; target: string | null; target_marker: number }>(
          `SELECT id, wallet, chat_id, chain_id, target, target_marker FROM phrase_notices
            WHERE attempt_at IS NULL OR attempt_at < ?
            ORDER BY COALESCE(attempt_at, 0), id
            LIMIT ?`,
          retryBefore,
          limit,
        )
        .toArray()
        // A re-read after a retirement returns the notices already taken
        // too (they are still due); only the rest are new.
        .filter((r) => !out.some((o) => o.id === Number(r.id)));
      if (rows.length === 0) return out;
      let retired = 0;
      for (const r of rows) {
        const notice = this.phraseNoticeOf(r);
        if (notice.chainIds.length === 0) {
          this.sql.exec(`DELETE FROM phrase_notices WHERE id = ?`, notice.id);
          retired++;
        } else {
          out.push(notice);
        }
      }
      if (retired === 0 || out.length >= limit) return out;
    }
  }

  /** One due phrase notice, with the networks it covers now. */
  private phraseNoticeOf(r: {
    id: number;
    wallet: string;
    chat_id: string;
    chain_id: number;
    target: string | null;
    target_marker: number;
  }): {
    id: number;
    wallet: string;
    chatId: string;
    chainId: number;
    told: (AlertMark | null)[];
    target: AlertMark | null;
    chainIds: number[];
  } {
    const c = Number(r.chain_id);
    const linked = this.sql
      .exec<{ chain_id: number }>(
        `SELECT chain_id FROM links WHERE wallet = ? AND chat_id = ? ORDER BY chain_id`,
        r.wallet,
        r.chat_id,
      )
      .toArray()
      .map((x) => Number(x.chain_id));
    // The wallet-wide phrase does not cover a network that set its own
    // phrase after it: that network's phrase stays in force there.
    const own = new Set(
      this.sql
        .exec<{ chain_id: number }>(`SELECT chain_id FROM alert_phrases WHERE wallet = ? AND chain_id <> 0`, r.wallet)
        .toArray()
        .map((x) => Number(x.chain_id)),
    );
    const chainIds = c === 0 ? linked.filter((x) => !own.has(x)) : linked.filter((x) => x === c);
    return {
      id: Number(r.id),
      wallet: r.wallet,
      chatId: String(r.chat_id),
      chainId: c,
      // What the chat was last told on each network the notice covers,
      // the same phrase its other messages there lead with.
      told: chainIds.map((x) => this.toldFor(r.wallet, String(r.chat_id), x)),
      target: markOf(r.target, r.target_marker),
      chainIds,
    };
  }

  /**
   * The notice `id` of `target` to `chatId`, for `chainId`
   * (0: the wallet's phrase on every network), was sent: when Telegram
   * accepted it, the chat is told `target` and the notice closes; otherwise
   * the attempt is stamped for the retry. A notice replaced by a newer change
   * meanwhile is left for that change.
   */
  phraseNoticeSent(wallet: string, chatId: string, chainId: number, id: number, accepted: boolean, now: number): void {
    const w = lower(wallet);
    this.tx(() => {
      const row = this.sql
        .exec<{ target: string | null; target_marker: number }>(
          `SELECT target, target_marker FROM phrase_notices WHERE id = ? AND wallet = ? AND chat_id = ? AND chain_id = ?`,
          id,
          w,
          chatId,
          chainId,
        )
        .toArray()[0];
      if (!row) return;
      if (!accepted) {
        this.sql.exec(`UPDATE phrase_notices SET attempt_at = ? WHERE id = ?`, now, id);
        return;
      }
      if (chainId === 0) {
        // A network that set its own phrase is not covered by this notice,
        // but until now it may have read the wallet-wide record. Pin what it
        // was last told on its own row first, so replacing the wallet-wide
        // record below does not tell it a phrase it never received.
        const prior = this.sql
          .exec<{ phrase: string | null; marker: number; told_at: number }>(
            `SELECT phrase, marker, told_at FROM phrase_told WHERE wallet = ? AND chat_id = ? AND chain_id = 0`,
            w,
            chatId,
          )
          .toArray()[0];
        if (prior) {
          this.sql.exec(
            `INSERT INTO phrase_told (wallet, chat_id, chain_id, phrase, marker, told_at)
             SELECT l.wallet, l.chat_id, l.chain_id, ?, ?, ? FROM links l
              WHERE l.wallet = ? AND l.chat_id = ? AND l.chain_id <> 0
                AND EXISTS (SELECT 1 FROM alert_phrases a WHERE a.wallet = l.wallet AND a.chain_id = l.chain_id)
                AND NOT EXISTS (SELECT 1 FROM phrase_told t WHERE t.wallet = l.wallet AND t.chat_id = l.chat_id AND t.chain_id = l.chain_id)`,
            prior.phrase,
            prior.marker,
            prior.told_at,
            w,
            chatId,
          );
        }
        // Told the wallet-wide phrase: what the chat was told for a network
        // goes, except for a network that set its own phrase since.
        this.sql.exec(
          `DELETE FROM phrase_told WHERE wallet = ? AND chat_id = ?
             AND (chain_id = 0 OR NOT EXISTS (SELECT 1 FROM alert_phrases a WHERE a.wallet = phrase_told.wallet AND a.chain_id = phrase_told.chain_id))`,
          w,
          chatId,
        );
      }
      this.sql.exec(
        `INSERT INTO phrase_told (wallet, chat_id, chain_id, phrase, marker, told_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (wallet, chat_id, chain_id) DO UPDATE SET phrase = excluded.phrase, marker = excluded.marker, told_at = excluded.told_at`,
        w,
        chatId,
        chainId,
        row.target,
        row.target === null ? 0 : Number(row.target_marker),
        now,
      );
      this.sql.exec(`DELETE FROM phrase_notices WHERE id = ?`, id);
    });
  }

  /** A chat that no longer has any link for `w` forgets what it was told,
   *  and one no longer linked on a network forgets that network's record,
   *  so linking it again later starts with no phrase. */
  private forgetUnlinkedChats(w: string): void {
    for (const t of ['phrase_told', 'phrase_notices']) {
      this.sql.exec(
        `DELETE FROM ${t} WHERE wallet = ? AND (
           (chain_id = 0 AND NOT EXISTS (SELECT 1 FROM links l WHERE l.wallet = ${t}.wallet AND l.chat_id = ${t}.chat_id))
           OR (chain_id <> 0 AND NOT EXISTS (SELECT 1 FROM links l WHERE l.wallet = ${t}.wallet AND l.chat_id = ${t}.chat_id AND l.chain_id = ${t}.chain_id)))`,
        w,
      );
    }
  }

  // ─── Notices to a chat that stopped (or started) getting alerts ───────

  /**
   * Queue a notice to `chatId` about `wallet` on `chainId` (#3346): it
   * stopped getting the alerts (`unlink`, `replace`) or another chat started
   * (`added`). `mark` is what the chat was last told, captured now since
   * the chat may no longer be linked when it is sent. Kept only until it is
   * sent, or for {@link CHAT_NOTICE_TTL_SECONDS}. Reached only through a
   * `chatNotice` op of {@link commit}, so a notice is queued in the same
   * transaction as the change it reports.
   */
  queueChatNotice(chatId: string, wallet: string, chainId: number, kind: 'unlink' | 'replace' | 'added', mark: AlertMark | null, now: number): number {
    return Number(
      this.sql
        .exec<{ id: number }>(
          `INSERT INTO chat_notices (chat_id, wallet, chain_id, kind, phrase, marker, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
          chatId,
          lower(wallet),
          chainId,
          kind,
          mark?.phrase ?? null,
          mark?.marker ?? 0,
          now,
        )
        .toArray()[0]!.id,
    );
  }

  /** Close a chat notice (sent), or stamp its attempt (not accepted). */
  chatNoticeSent(id: number, accepted: boolean, now: number): void {
    if (accepted) this.sql.exec(`DELETE FROM chat_notices WHERE id = ?`, id);
    else this.sql.exec(`UPDATE chat_notices SET attempt_at = ? WHERE id = ?`, now, id);
  }

  /** Chat notices to retry: last tried before `retryBefore`, made within the
   *  last hour. Older ones are dropped here, chat id and all. */
  dueChatNotices(
    retryBefore: number,
    now: number,
    limit: number,
  ): { id: number; chatId: string; wallet: string; chainId: number; kind: 'unlink' | 'replace' | 'added'; mark: AlertMark | null }[] {
    this.sql.exec(`DELETE FROM chat_notices WHERE created_at < ?`, now - CHAT_NOTICE_TTL_SECONDS);
    return this.sql
      .exec<{ id: number; chat_id: string; wallet: string; chain_id: number; kind: 'unlink' | 'replace' | 'added'; phrase: string | null; marker: number }>(
        `SELECT id, chat_id, wallet, chain_id, kind, phrase, marker FROM chat_notices
          WHERE attempt_at IS NULL OR attempt_at < ? ORDER BY COALESCE(attempt_at, 0), id LIMIT ?`,
        retryBefore,
        limit,
      )
      .toArray()
      .map((r) => ({
        id: Number(r.id),
        chatId: String(r.chat_id),
        wallet: r.wallet,
        chainId: Number(r.chain_id),
        kind: r.kind,
        mark: markOf(r.phrase, r.marker),
      }));
  }

  /** The wallets with a chat linked on `chainId`. */
  linkedWallets(chainId: number): string[] {
    return this.sql
      .exec<{ wallet: string }>(`SELECT wallet FROM links WHERE chain_id = ? ORDER BY wallet`, chainId)
      .toArray()
      .map((r) => r.wallet);
  }

  /** Every (wallet, chain) a chat is linked to. */
  linksOfChat(chatId: string): { wallet: string; chainId: number }[] {
    return this.sql
      .exec<{ wallet: string; chain_id: number }>(
        `SELECT wallet, chain_id FROM links WHERE chat_id = ? ORDER BY chain_id, wallet`,
        chatId,
      )
      .toArray()
      .map((r) => ({ wallet: r.wallet, chainId: Number(r.chain_id) }));
  }

  /**
   * Apply `ops` for `wallet` only while its linked rows in scope (`chainId`
   * null = every chain) are still exactly `observed`, as the caller read them
   * before deciding. One transaction: when the rows moved, nothing is written
   * and the caller reads and decides again. This is what makes a decision
   * that needed a chain read in between (the protection status) and its
   * writes one atomic step.
   *
   * `order` is the signed request the decision answers, when it answers one
   * (#3836): a request older than one already applied to its scope writes
   * nothing (`superseded`), and an applied one raises its scope's mark, in
   * the same transaction as the writes.
   */
  commit(
    wallet: string,
    chainId: number | null,
    observed: readonly LinkedRow[],
    ops: readonly ChannelOp[],
    now: number,
    order?: RequestOrder,
  ): CommitResult {
    const w = lower(wallet);
    return this.tx(() => {
      if (order && !this.inOrder(w, order)) return { ok: false, superseded: true };
      if (!sameRows(this.linkedRows(w, chainId), observed)) return { ok: false };
      if (order) this.raiseOrder(w, order);
      const ids: number[] = [];
      const noticeIds: number[] = [];
      for (const o of ops) {
        switch (o.op) {
          case 'chatNotice':
            noticeIds.push(this.queueChatNotice(o.chatId, w, o.chainId, o.kind, o.mark, now));
            break;
          case 'supersede':
            this.supersede(w, o.chainId, now);
            break;
          case 'clear':
            this.sql.exec(`DELETE FROM links WHERE wallet = ? AND chain_id = ?`, w, o.chainId);
            break;
          case 'pend':
            this.supersede(w, o.chainId, now);
            ids.push(
              Number(
                this.sql
                  .exec<{ id: number }>(
                    `INSERT INTO channel_changes
                       (wallet, chain_id, kind, old_chat_id, new_chat_id, requested_at, delay_seconds, state)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending') RETURNING id`,
                    w,
                    o.chainId,
                    o.kind,
                    o.oldChatId,
                    o.newChatId,
                    now,
                    o.delaySeconds,
                  )
                  .toArray()[0]!.id,
              ),
            );
            break;
          case 'revokeCodes':
            if (o.chainId === null) this.sql.exec(`DELETE FROM link_codes WHERE wallet = ?`, w);
            else this.sql.exec(`DELETE FROM link_codes WHERE wallet = ? AND chain_id = ?`, w, o.chainId);
            break;
          case 'link':
            this.sql.exec(
              `INSERT INTO links (wallet, chain_id, chat_id, linked_at) VALUES (?, ?, ?, ?)
               ON CONFLICT (wallet, chain_id) DO UPDATE SET chat_id = excluded.chat_id, linked_at = excluded.linked_at`,
              w,
              o.chainId,
              o.chatId,
              now,
            );
            break;
        }
      }
      this.forgetUnlinkedChats(w);
      return { ok: true, ids, noticeIds };
    });
  }

  private supersede(w: string, chainId: number | null, now: number): void {
    if (chainId === null) {
      this.sql.exec(`UPDATE channel_changes SET state = 'superseded', closed_at = ? WHERE wallet = ? AND state = 'pending'`, now, w);
    } else {
      this.sql.exec(
        `UPDATE channel_changes SET state = 'superseded', closed_at = ? WHERE wallet = ? AND chain_id = ? AND state = 'pending'`,
        now,
        w,
        chainId,
      );
    }
  }

  // ─── Pending changes (#3246) ──────────────────────────────────────────

  /** The old chat accepted the notice for `ids`: their wait starts now. Only
   *  the ids the notice named, and only while still pending and untold. */
  markNotified(ids: readonly number[], now: number): void {
    if (ids.length === 0) return;
    this.sql.exec(
      `UPDATE channel_changes SET notified_at = ?, effective_at = ? + delay_seconds, notice_attempt_at = ?
        WHERE state = 'pending' AND notified_at IS NULL AND id IN (${ids.map(() => '?').join(', ')})`,
      now,
      now,
      now,
      ...ids,
    );
  }

  /** A notice for `ids` that Telegram did not accept: the retry waits, and
   *  the retry order rotates past it. */
  markNoticeAttempt(ids: readonly number[], now: number): void {
    if (ids.length === 0) return;
    this.sql.exec(
      `UPDATE channel_changes SET notice_attempt_at = ?
        WHERE state = 'pending' AND notified_at IS NULL AND id IN (${ids.map(() => '?').join(', ')})`,
      now,
      ...ids,
    );
  }

  /** Pending changes whose notice still has to reach the old chat, last
   *  tried at or before `retryBefore` (or never), least recently tried first
   *  so a chat that keeps refusing cannot starve the rest. */
  unnotifiedChanges(retryBefore: number, limit: number): PendingChange[] {
    return this.readChanges(
      `state = 'pending' AND notified_at IS NULL AND (notice_attempt_at IS NULL OR notice_attempt_at <= ?)`,
      retryBefore,
      limit,
      'COALESCE(notice_attempt_at, 0), id',
    );
  }

  /** Pending changes due at `now` (told, and their wait passed), oldest first. */
  dueChanges(now: number, limit: number): PendingChange[] {
    return this.readChanges(`state = 'pending' AND effective_at IS NOT NULL AND effective_at <= ?`, now, limit, 'id');
  }

  private readChanges(where: string, arg: number, limit: number, orderBy: string): PendingChange[] {
    return this.sql
      .exec<{
        id: number;
        wallet: string;
        chain_id: number;
        kind: 'unlink' | 'replace';
        old_chat_id: string;
        new_chat_id: string | null;
        delay_seconds: number;
        effective_at: number | null;
      }>(
        `SELECT id, wallet, chain_id, kind, old_chat_id, new_chat_id, delay_seconds, effective_at
           FROM channel_changes WHERE ${where} ORDER BY ${orderBy} LIMIT ?`,
        arg,
        limit,
      )
      .toArray()
      .map((r) => ({
        id: Number(r.id),
        wallet: r.wallet,
        chainId: Number(r.chain_id),
        kind: r.kind,
        oldChatId: String(r.old_chat_id),
        newChatId: r.new_chat_id === null ? null : String(r.new_chat_id),
        delaySeconds: Number(r.delay_seconds),
        effectiveAt: r.effective_at === null ? null : Number(r.effective_at),
      }));
  }

  /** CANCEL from `chatId`: close every pending change that would remove that
   *  chat. Only that chat may cancel: it is the one the change would silence. */
  cancelPendingForChat(chatId: string, now: number): { wallet: string; chainId: number; kind: 'unlink' | 'replace' }[] {
    return this.sql
      .exec<{ wallet: string; chain_id: number; kind: 'unlink' | 'replace' }>(
        `UPDATE channel_changes SET state = 'cancelled', closed_at = ?
          WHERE old_chat_id = ? AND state = 'pending' RETURNING wallet, chain_id, kind`,
        now,
        chatId,
      )
      .toArray()
      .map((r) => ({ wallet: r.wallet, chainId: Number(r.chain_id), kind: r.kind }));
  }

  /** Apply the due change `id`, atomically with marking it applied. Null when
   *  it is not pending any more (applied or cancelled meanwhile); otherwise
   *  whether the chat row changed, which it does only while the chat it moves
   *  away from is still the linked one (anything else means a later immediate
   *  change already decided it). */
  applyChange(id: number, now: number): { change: PendingChange; applied: boolean } | null {
    return this.tx(() => {
      const [c] = this.readChanges(`id = ? AND state = 'pending'`, id, 1, 'id');
      if (!c) return null;
      if (c.effectiveAt === null || c.effectiveAt > now) return null;
      this.sql.exec(`UPDATE channel_changes SET state = 'applied', closed_at = ? WHERE id = ?`, now, id);
      let changed: number;
      if (c.kind === 'unlink') {
        changed = this.sql.exec(
          `DELETE FROM links WHERE wallet = ? AND chain_id = ? AND chat_id = ?`,
          c.wallet,
          c.chainId,
          c.oldChatId,
        ).rowsWritten;
        // As the immediate unlink does: a live handshake code for the row
        // could otherwise re-link it at once.
        this.sql.exec(`DELETE FROM link_codes WHERE wallet = ? AND chain_id = ?`, c.wallet, c.chainId);
      } else {
        changed = this.sql.exec(
          `UPDATE links SET chat_id = ?, linked_at = ? WHERE wallet = ? AND chain_id = ? AND chat_id = ?`,
          c.newChatId,
          now,
          c.wallet,
          c.chainId,
          c.oldChatId,
        ).rowsWritten;
      }
      if (changed > 0) this.forgetUnlinkedChats(c.wallet);
      return { change: c, applied: changed > 0 };
    });
  }

  /** Drop closed changes, handled LOCK requests and request-order marks
   *  past their retention, and chat types nothing names any more. */
  pruneClosed(now: number): void {
    this.sql.exec(`DELETE FROM channel_changes WHERE state <> 'pending' AND closed_at < ?`, now - CLOSED_RETENTION_SECONDS);
    this.sql.exec(`DELETE FROM lock_requests WHERE handled_at IS NOT NULL AND handled_at < ?`, now - LOCK_RETENTION_SECONDS);
    this.sql.exec(`DELETE FROM request_order_chain WHERE last_issued_at < ?`, now - ORDER_RETENTION_SECONDS);
    this.sql.exec(`DELETE FROM request_order_wallet WHERE last_issued_at < ?`, now - ORDER_RETENTION_SECONDS);
    // #3346 — a chat's type is kept only while something still names the
    // chat: a link, a pending change to or from it, a notice owed to it, or
    // what it was told. A handshake that never linked, and an old chat whose
    // last notice was sent or expired, leave nothing behind. The hour's grace
    // covers a handshake that recorded the type and has not linked yet.
    this.sql.exec(
      `DELETE FROM chat_types
        WHERE seen_at < ?
          AND chat_id NOT IN (SELECT chat_id FROM links)
          AND chat_id NOT IN (SELECT chat_id FROM chat_notices)
          AND chat_id NOT IN (SELECT chat_id FROM phrase_notices)
          AND chat_id NOT IN (SELECT chat_id FROM phrase_told)
          AND chat_id NOT IN (SELECT old_chat_id FROM channel_changes WHERE state = 'pending')
          AND chat_id NOT IN (SELECT new_chat_id FROM channel_changes WHERE state = 'pending' AND new_chat_id IS NOT NULL)`,
      now - CHAT_NOTICE_TTL_SECONDS,
    );
  }

  // ─── Telegram LOCK (#3088) ────────────────────────────────────────────

  /**
   * Record a LOCK from `chatId` for every (wallet, chain) the chat is linked
   * to on which a keeper is working LOCK requests for the chain's CURRENT
   * Diamond now (its last poll for that Diamond at or after `freshFrom`).
   * `diamonds` is the agent's own deployment list, chain id to Diamond; a
   * request is recorded against that Diamond, and a keeper still polling a
   * retired one counts for nothing. Returns every link with whether it was
   * recorded.
   * `requestedAt` null records nothing (a request too old, or with no send
   * time): the links come back unrecorded and the caller says why. A
   * redelivered update records nothing new: a row is unique on (update,
   * chain, wallet).
   */
  recordLockRequests(
    chatId: string,
    updateId: number,
    requestedAt: number | null,
    freshFrom: number,
    diamonds: Readonly<Record<number, string>>,
  ): LockLink[] {
    return this.tx(() => {
      const links = this.linksOfChat(chatId);
      const running = new Set(
        this.sql
          .exec<{ chain_id: number; diamond: string }>(`SELECT chain_id, diamond FROM lock_readiness WHERE seen_at >= ?`, freshFrom)
          .toArray()
          .filter((r) => diamonds[Number(r.chain_id)]?.toLowerCase() === r.diamond)
          .map((r) => Number(r.chain_id)),
      );
      return links.map((l) => {
        const recordable = requestedAt !== null && running.has(l.chainId);
        if (recordable) {
          this.sql.exec(
            `INSERT OR IGNORE INTO lock_requests (chain_id, diamond, wallet, update_id, requested_at) VALUES (?, ?, ?, ?, ?)`,
            l.chainId,
            lower(diamonds[l.chainId]!),
            l.wallet,
            updateId,
            requestedAt,
          );
        }
        return { wallet: l.wallet, chainId: l.chainId, recorded: recordable };
      });
    });
  }

  /**
   * The keeper's poll for deployment `dep`: it says a keeper able to sign is
   * working LOCK requests for that Diamond now (the agent records a LOCK only while that is
   * fresh), and returns at most `limit` wallets with open requests, one entry
   * per wallet, in the order of each wallet's oldest open request.
   */
  keeperPoll(dep: ChainDeployment, now: number, limit: number): LockRequest[] {
    const diamond = lower(dep.diamond);
    return this.tx(() => {
      this.sql.exec(
        `INSERT INTO lock_readiness (chain_id, diamond, seen_at) VALUES (?, ?, ?)
         ON CONFLICT (chain_id, diamond) DO UPDATE SET seen_at = excluded.seen_at`,
        dep.chainId,
        diamond,
        now,
      );
      return this.sql
        .exec<{ id: number; wallet: string; requested_at: number }>(
          `SELECT MAX(id) AS id, wallet, MAX(requested_at) AS requested_at, MIN(id) AS first_id
             FROM lock_requests WHERE chain_id = ? AND diamond = ? AND handled_at IS NULL
            GROUP BY wallet ORDER BY first_id ASC LIMIT ?`,
          dep.chainId,
          diamond,
          limit,
        )
        .toArray()
        .map((r) => ({ id: Number(r.id), wallet: r.wallet, requestedAt: Number(r.requested_at) }));
    });
  }

  /** The wallets with a LOCK request on deployment `dep` sent at or after
   *  `since` and not handled yet (the keeper holds their releases). */
  pendingLockWallets(dep: ChainDeployment, since: number): string[] {
    return this.sql
      .exec<{ wallet: string }>(
        `SELECT DISTINCT wallet FROM lock_requests
          WHERE chain_id = ? AND diamond = ? AND handled_at IS NULL AND requested_at >= ?`,
        dep.chainId,
        lower(dep.diamond),
        since,
      )
      .toArray()
      .map((r) => r.wallet);
  }

  /** Record that `wallet`'s open requests on deployment `dep` up to `upToId` are
   *  finished, and how. Returns the chat the wallet is linked to now (where
   *  the answer goes; null once unlinked), or undefined when no open request
   *  matched (already handled, or never made: nothing is answered). */
  markLockHandled(dep: ChainDeployment, wallet: string, upToId: number, outcome: string, at: number): { chatId: string | null } | undefined {
    const w = lower(wallet);
    const chainId = dep.chainId;
    return this.tx(() => {
      const changed = this.sql.exec(
        `UPDATE lock_requests SET handled_at = ?, outcome = ?
          WHERE chain_id = ? AND diamond = ? AND wallet = ? AND id <= ? AND handled_at IS NULL`,
        at,
        outcome,
        chainId,
        lower(dep.diamond),
        w,
        upToId,
      ).rowsWritten;
      if (changed === 0) return undefined;
      const [chatId] = this.chatsOf([{ wallet: w, chainId }]);
      return { chatId: chatId ?? null };
    });
  }

  /** Open LOCK requests sent at or before `sentBefore` that no outcome has
   *  come back for and whose chat has not been warned, one entry per wallet
   *  and chain, with the chat linked now. Marks them warned, so each is told
   *  once. Requests of a wallet no longer linked are marked and skipped. */
  takeUnansweredLocks(sentBefore: number, now: number, limit: number): UnansweredLock[] {
    return this.tx(() => {
      const rows = this.sql
        .exec<{ chain_id: number; wallet: string; up_to: number }>(
          `SELECT chain_id, wallet, MAX(id) AS up_to FROM lock_requests
            WHERE handled_at IS NULL AND warned_at IS NULL AND requested_at <= ?
            GROUP BY chain_id, wallet ORDER BY MIN(id) LIMIT ?`,
          sentBefore,
          limit,
        )
        .toArray();
      const out: UnansweredLock[] = [];
      for (const r of rows) {
        const chainId = Number(r.chain_id);
        this.sql.exec(
          `UPDATE lock_requests SET warned_at = ? WHERE chain_id = ? AND wallet = ? AND id <= ? AND handled_at IS NULL`,
          now,
          chainId,
          r.wallet,
          Number(r.up_to),
        );
        const [chatId] = this.chatsOf([{ wallet: r.wallet, chainId }]);
        if (chatId) out.push({ chainId, wallet: r.wallet, upToId: Number(r.up_to), chatId });
      }
      return out;
    });
  }
}

/** Whether two sets of linked rows are the same (order-insensitive). */
function sameRows(a: readonly LinkedRow[], b: readonly LinkedRow[]): boolean {
  if (a.length !== b.length) return false;
  const key = (r: LinkedRow) => `${r.chainId}|${r.chatId}`;
  const set = new Set(a.map(key));
  return b.every((r) => set.has(key(r)));
}
