/**
 * D1 helpers — thin wrappers over the prepared-statement API. Keeps
 * the watcher loop readable and centralises query shapes so schema
 * changes in `migrations/*.sql` touch only this file.
 */
import type { AlertSettingField, AlertSettingValues, StoredAlertSettings } from './alertLessening';

export type Band = 'healthy' | 'warn' | 'alert' | 'critical';

export interface UserThresholds {
  wallet: string;
  chain_id: number;
  warn_hf: number;
  alert_hf: number;
  critical_hf: number;
  push_channel: string | null;
  /** 2-letter ISO 639-1 locale code (`en`, `es`, ...) for the
   *  language to send Telegram / Push notifications in. Defaults to
   *  `'en'` when the user hasn't explicitly set one. */
  locale: string;
  /** #1033 — 1 = send the periodic-interest pre-notify (default),
   *  0 = user opted out via the connected app Alerts card. */
  notify_maturity_approaching: number;
}

export interface NotifyState {
  wallet: string;
  chain_id: number;
  loan_id: number;
  last_band: Band;
  last_hf_milli: number;
  last_sent_ts: number;
}

/** All thresholds enabled on a given chain — one row per user. Used by
 *  the cron tick to fan out per-user HF reads. */
export async function listThresholdsForChain(
  db: D1Database,
  chainId: number,
): Promise<UserThresholds[]> {
  const res = await db
    .prepare(
      `SELECT wallet, chain_id, warn_hf, alert_hf, critical_hf, push_channel, locale
       FROM user_thresholds
       WHERE chain_id = ?`,
    )
    .bind(chainId)
    .all<UserThresholds>();
  return res.results ?? [];
}

/** Thrown when an OPT-OUT write arrives before migration 0027 — the
 *  column to store it doesn't exist yet, and silently dropping the
 *  flag would make the toggle theater. The HTTP handler maps this to
 *  a distinct 503 so the client can say "try again shortly". */
export class OptOutStorageUnavailableError extends Error {
  constructor() {
    super(
      'notify_maturity_approaching column missing (migration 0027 pending)',
    );
    this.name = 'OptOutStorageUnavailableError';
  }
}

/** #3836 — the settings save cannot be ordered: this deployment's schema
 *  predates the `settings_issued_at` column (migration 0116). The handler
 *  refuses the save (503) rather than apply it unordered. */
export class SettingsOrderUnavailableError extends Error {
  constructor(cause: unknown) {
    super(`settings_issued_at column missing (migration 0116 pending): ${String(cause)}`);
    this.name = 'SettingsOrderUnavailableError';
  }
}

/** #3434 — a vault outflow choice arrived before migration 0148 added its
 *  column. Refused (503) rather than dropped: a choice that is not stored is
 *  a toggle that does nothing. */
export class OutflowStorageUnavailableError extends Error {
  constructor(cause: unknown) {
    super(`notify_vault_outflow column missing (migration 0148 pending): ${String(cause)}`);
    this.name = 'OutflowStorageUnavailableError';
  }
}

function isMissingOutflowColumn(err: unknown): boolean {
  return /(no such column|has no column named):?\s*notify_vault_outflow/i.test(String(err));
}

function isMissingOrderColumn(err: unknown): boolean {
  return /(no such column|has no column named):?\s*settings_issued_at/i.test(String(err));
}

/** What a settings upsert did (#3836): `applied`, or `superseded` when
 *  the row already holds a save signed later than this one, in which
 *  case nothing was written. */
export type ThresholdsUpsertOutcome = 'applied' | 'superseded';

export type ThresholdsUpsert = Omit<
  UserThresholds,
  | 'warn_hf'
  | 'alert_hf'
  | 'critical_hf'
  | 'push_channel'
  | 'locale'
  | 'notify_maturity_approaching'
> & {
  /** #2000 — the bands are optional AS A SET (the parser enforces
   *  all-or-none): absent means "no band change" and the stored
   *  values are preserved, the same contract `push_channel` and the
   *  pre-notify flag already carry. The bands express the risky
   *  lane's state, so a client save that did not touch that lane
   *  omits them — otherwise a fresh device's defaults overwrote an
   *  opt-out made elsewhere. */
  warn_hf?: number;
  alert_hf?: number;
  critical_hf?: number;
  push_channel?: string | null;
  locale?: string | null;
  /** #1033 — optional; absent keeps the historical opted-in state. */
  notify_maturity_approaching?: boolean;
  /** #3434 — the vault outflow alert choice: true always, false never,
   *  null the default (on while protected mode is on). Absent keeps the
   *  stored choice. */
  notify_vault_outflow?: boolean | null;
  /** #3836 — the time the wallet signed this save. The row keeps the
   *  newest one applied, and an older save changes nothing. */
  issued_at: number;
  /** The signed time the row held when the caller decided what to write.
   *  Given, the write applies only while the row still holds it. */
  over_issued_at?: number;
  /** Keep every setting as stored and end what waits (`alertSettingsFlow.ts`);
   *  the write itself only takes the signed time. */
  keep_waiting?: true;
};

/** What a BANDLESS upsert's INSERT arm writes when no row exists —
 *  the same sensible defaults `apps/app` shows as the risky lane's
 *  starting state (`DEFAULT_BANDS` there; keep the two in step). A
 *  first-ever write that omitted bands intends no lane change, and
 *  for a wallet with no record the lane's state IS the default. The
 *  values reach ONLY a genuine insert: on conflict the bandless
 *  statement's update arm does not assign the band columns at all. */
const DEFAULT_BANDS = { warn_hf: 1.5, alert_hf: 1.2, critical_hf: 1.05 };

function hasBands(
  t: ThresholdsUpsert,
): t is ThresholdsUpsert & { warn_hf: number; alert_hf: number; critical_hf: number } {
  return (
    t.warn_hf !== undefined && t.alert_hf !== undefined && t.critical_hf !== undefined
  );
}

/**
 * Compose the upsert for the four statement shapes: with/without the
 * pre-notify column (the 0027 rollout split), with/without band
 * assignments in the conflict arm (#2000). Preservation of omitted
 * bands lives in the STATEMENT — the conflict arm simply does not
 * assign the band columns — which is what makes it ATOMIC (PR #2005
 * round 1 P1: an earlier read-then-write preserve could read stored
 * bands, lose the race to a concurrent band update from another
 * device, and write the stale read back over it — reintroducing the
 * exact cross-device overwrite #2000 removes). The VALUES always
 * carry concrete bands because the columns are NOT NULL and a
 * genuine insert needs them; on conflict those values are simply
 * never consulted for a bandless write.
 */
/*
 * #3836 — every shape also carries the save's signed time, and the
 * conflict arm applies only when that time is not older than the one the
 * row holds: the order check and the write are one statement, so two
 * saves racing each other, or a slow approval landing after a newer save,
 * can never leave the older one in place. A first-ever save always
 * inserts; a row made by the link handshake holds no time yet and takes
 * any save.
 */
function thresholdsUpsertSql(withFlag: boolean, withBands: boolean, withOutflow = false, onRead = false): string {
  const flagCol = (withFlag ? ', notify_maturity_approaching' : '') + (withOutflow ? ', notify_vault_outflow' : '');
  const flagPlaceholder = (withFlag ? ', ?' : '') + (withOutflow ? ', ?' : '');
  const bandArm = withBands
    ? `warn_hf = excluded.warn_hf,
         alert_hf = excluded.alert_hf,
         critical_hf = excluded.critical_hf,
         `
    : '';
  const flagArm =
    (withFlag
      ? `notify_maturity_approaching = excluded.notify_maturity_approaching,
         `
      : '') +
    (withOutflow
      ? `notify_vault_outflow = excluded.notify_vault_outflow,
         `
      : '');
  return `INSERT INTO user_thresholds
         (wallet, chain_id, warn_hf, alert_hf, critical_hf, push_channel, locale${flagCol}, settings_issued_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?${flagPlaceholder}, ?, ?, ?)
       ON CONFLICT(wallet, chain_id) DO UPDATE SET
         ${bandArm}push_channel = COALESCE(excluded.push_channel, user_thresholds.push_channel),
         locale = COALESCE(excluded.locale, user_thresholds.locale),
         ${flagArm}settings_issued_at = excluded.settings_issued_at,
         updated_at = excluded.updated_at
       WHERE excluded.settings_issued_at >= COALESCE(user_thresholds.settings_issued_at, 0)${
         onRead ? '\n         AND COALESCE(user_thresholds.settings_issued_at, 0) = ?' : ''
       }`;
}

/** Run one upsert shape and say whether it wrote (#3836): an older save
 *  matches the conflict arm's order condition false and changes no row. A
 *  schema without the order column is named, never written unordered. */
async function runUpsert(stmt: D1PreparedStatement): Promise<ThresholdsUpsertOutcome> {
  let changes: number;
  try {
    const res = await stmt.run();
    changes = Number(res.meta?.changes ?? 0);
  } catch (err) {
    if (isMissingOrderColumn(err)) throw new SettingsOrderUnavailableError(err);
    if (isMissingOutflowColumn(err)) throw new OutflowStorageUnavailableError(err);
    throw err;
  }
  return changes > 0 ? 'applied' : 'superseded';
}

/** The pre-0027 column set. Used when the flag is absent (no change
 *  intended) AND as the rollout-window fallback for an opted-IN write
 *  (true equals the column default, so nothing is lost). */
async function upsertThresholdsLegacy(
  db: D1Database,
  t: ThresholdsUpsert,
  now: number,
): Promise<ThresholdsUpsertOutcome> {
  const withOutflow = t.notify_vault_outflow !== undefined;
  return runUpsert(
    db
      .prepare(thresholdsUpsertSql(false, hasBands(t), withOutflow, t.over_issued_at !== undefined))
      .bind(
        t.wallet.toLowerCase(),
        t.chain_id,
        t.warn_hf ?? DEFAULT_BANDS.warn_hf,
        t.alert_hf ?? DEFAULT_BANDS.alert_hf,
        t.critical_hf ?? DEFAULT_BANDS.critical_hf,
        t.push_channel ?? null,
        t.locale ?? 'en',
        ...(withOutflow ? [outflowValue(t.notify_vault_outflow)] : []),
        t.issued_at,
        now,
        now,
        ...(t.over_issued_at === undefined ? [] : [t.over_issued_at]),
      ),
  );
}

/** The stored form of the outflow choice: 1, 0, or NULL for the default. */
function outflowValue(v: boolean | null | undefined): number | null {
  return v === true ? 1 : v === false ? 0 : null;
}

/** #3434 — whether this database keeps the vault outflow choice (migration
 *  0148). `GET /thresholds/fields` names the setting only then, so an app
 *  offers no choice a save would be refused for. Null when the read failed. */
export async function keepsVaultOutflowChoice(db: D1Database): Promise<boolean | null> {
  try {
    const res = await db.prepare(`SELECT name FROM pragma_table_info('user_thresholds')`).all<{ name: string }>();
    return (res.results ?? []).some((r) => r.name === 'notify_vault_outflow');
  } catch {
    return null;
  }
}

/** Upsert a user's thresholds. Called from the frontend settings page
 *  via the HTTP handler. Returns `superseded` (and writes nothing) when
 *  the row already holds a save signed later than this one (#3836). */
export async function upsertThresholds(
  db: D1Database,
  t: ThresholdsUpsert,
): Promise<ThresholdsUpsertOutcome> {
  const now = Math.floor(Date.now() / 1000);
  // The pre-notify opt-out updates ONLY when the caller sent it —
  // absence must preserve a stored opt-out (an older client updating
  // its bands must not re-enable reminders), while new rows take the
  // column default (opted in). Two statements because `excluded.` in
  // the conflict arm sees post-default values, which can't express
  // "no change".
  if (t.notify_maturity_approaching === undefined) {
    return upsertThresholdsLegacy(db, t, now);
  }
  const withOutflow = t.notify_vault_outflow !== undefined;
  try {
    return await runUpsert(
      db
        .prepare(thresholdsUpsertSql(true, hasBands(t), withOutflow, t.over_issued_at !== undefined))
        .bind(
          t.wallet.toLowerCase(),
          t.chain_id,
          t.warn_hf ?? DEFAULT_BANDS.warn_hf,
          t.alert_hf ?? DEFAULT_BANDS.alert_hf,
          t.critical_hf ?? DEFAULT_BANDS.critical_hf,
          t.push_channel ?? null,
          t.locale ?? 'en',
          t.notify_maturity_approaching ? 1 : 0,
          ...(withOutflow ? [outflowValue(t.notify_vault_outflow)] : []),
          t.issued_at,
          now,
          now,
          ...(t.over_issued_at === undefined ? [] : [t.over_issued_at]),
        ),
    );
  } catch (err) {
    // A schema without the order column (#3836), or without the outflow
    // column (#3434), is its own refusal.
    if (err instanceof SettingsOrderUnavailableError || err instanceof OutflowStorageUnavailableError) throw err;
    // Rollout window — migration 0027 not applied yet. Only the
    // missing-column condition gets special handling; anything else
    // (transient D1 failure, constraint error) propagates untouched.
    // SQLite phrases the condition differently by statement kind:
    // "no such column: X" for expressions/SELECT, but "table T has
    // no column named X" for an INSERT column list — this INSERT
    // path hits the latter (verified live on the staging D1).
    if (!/no such column|has no column named/i.test(String(err))) throw err;
    if (t.notify_maturity_approaching) {
      // Opted-in equals the column default — the legacy write loses
      // nothing.
      return upsertThresholdsLegacy(db, t, now);
    }
    // An opt-out CANNOT be stored without the column; surface it
    // rather than pretending (a silently-dropped opt-out would be
    // the "toggle is theater" bug all over again).
    throw new OptOutStorageUnavailableError();
  }
}

/** What `wallet` has stored on `chainId`, and the signed time of the save
 *  that stored it (0 when none did). A wallet with no row has the defaults a
 *  first save would write. A schema older than a column reads as that
 *  column's default. */
export async function readAlertSettings(
  db: D1Database,
  wallet: string,
  chainId: number,
): Promise<{ stored: StoredAlertSettings; issuedAt: number }> {
  const row = await db
    .prepare(`SELECT * FROM user_thresholds WHERE wallet = ? AND chain_id = ?`)
    .bind(wallet.toLowerCase(), chainId)
    .first<Record<string, unknown>>();
  const outflow = row?.notify_vault_outflow ?? null;
  return {
    stored: {
      warn_hf: Number(row?.warn_hf ?? DEFAULT_BANDS.warn_hf),
      alert_hf: Number(row?.alert_hf ?? DEFAULT_BANDS.alert_hf),
      critical_hf: Number(row?.critical_hf ?? DEFAULT_BANDS.critical_hf),
      push_channel: typeof row?.push_channel === 'string' ? row.push_channel : null,
      notify_maturity_approaching: Number(row?.notify_maturity_approaching ?? 1) !== 0,
      notify_vault_outflow: outflow === null ? null : Number(outflow) !== 0,
    },
    issuedAt: Number(row?.settings_issued_at ?? 0),
  };
}

/** Write a settings change whose wait is over: only the fields it carries,
 *  and only while no save signed later than `issuedAt` is stored. The row's
 *  signed time stays: this is that save taking effect, not a new one. False
 *  when nothing was written. */
export async function applyLessenedSettings(
  db: D1Database,
  wallet: string,
  chainId: number,
  lessened: Readonly<AlertSettingValues>,
  issuedAt: number,
): Promise<boolean> {
  const has = (f: AlertSettingField) => (Object.hasOwn(lessened, f) ? 1 : 0);
  const level = (f: AlertSettingField) => (typeof lessened[f] === 'number' ? lessened[f] : null);
  const res = await db
    .prepare(
      `UPDATE user_thresholds SET
         warn_hf = COALESCE(?, warn_hf),
         alert_hf = COALESCE(?, alert_hf),
         critical_hf = COALESCE(?, critical_hf),
         push_channel = CASE WHEN ? = 1 THEN NULL ELSE push_channel END,
         notify_maturity_approaching = CASE WHEN ? = 1 THEN 0 ELSE notify_maturity_approaching END,
         notify_vault_outflow = CASE WHEN ? = 1 THEN ? ELSE notify_vault_outflow END,
         updated_at = ?
       WHERE wallet = ? AND chain_id = ? AND COALESCE(settings_issued_at, 0) <= ?`,
    )
    .bind(
      level('warn_hf'),
      level('alert_hf'),
      level('critical_hf'),
      has('push_channel'),
      has('notify_maturity_approaching'),
      has('notify_vault_outflow'),
      lessened.notify_vault_outflow === false ? 0 : null,
      Math.floor(Date.now() / 1000),
      wallet.toLowerCase(),
      chainId,
      issuedAt,
    )
    .run();
  return Number(res.meta?.changes ?? 0) > 0;
}

/** Read the notify-state row for a loan. Returns defaults when the
 *  loan has never been polled (new user, new loan, etc.). */
export async function getNotifyState(
  db: D1Database,
  wallet: string,
  chainId: number,
  loanId: number,
): Promise<NotifyState> {
  const res = await db
    .prepare(
      `SELECT wallet, chain_id, loan_id, last_band, last_hf_milli, last_sent_ts
       FROM notify_state
       WHERE wallet = ? AND chain_id = ? AND loan_id = ?`,
    )
    .bind(wallet, chainId, loanId)
    .first<NotifyState>();
  return (
    res ?? {
      wallet,
      chain_id: chainId,
      loan_id: loanId,
      last_band: 'healthy',
      last_hf_milli: 0,
      last_sent_ts: 0,
    }
  );
}

/** Commit the latest band + HF reading. */
export async function putNotifyState(
  db: D1Database,
  s: NotifyState,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO notify_state
         (wallet, chain_id, loan_id, last_band, last_hf_milli, last_sent_ts)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(wallet, chain_id, loan_id) DO UPDATE SET
         last_band = excluded.last_band,
         last_hf_milli = excluded.last_hf_milli,
         last_sent_ts = excluded.last_sent_ts`,
    )
    .bind(
      s.wallet,
      s.chain_id,
      s.loan_id,
      s.last_band,
      s.last_hf_milli,
      s.last_sent_ts,
    )
    .run();
}

/** True iff the D1 error is the missing-`last_test_alert_at`-column
 *  condition (migration 0034 not applied yet). SQLite phrases it
 *  differently for a SELECT expression vs an INSERT/UPDATE column list,
 *  so both forms are matched — same rollout-tolerance pattern as the
 *  notify_maturity_approaching column. */
function isMissingTestAlertColumn(err: unknown): boolean {
  return /no such column|has no column named/i.test(String(err));
}

/** #2251 — whether this wallet/chain already has a Push opt-in stored, so a
 *  save that re-sends it during a rail outage is told it is KEPT rather than
 *  refused (only a NEW opt-in is refused). */
export async function hasStoredPushOptIn(
  db: D1Database,
  wallet: string,
  chainId: number,
): Promise<boolean> {
  const row = await db
    .prepare(`SELECT push_channel FROM user_thresholds WHERE wallet = ? AND chain_id = ?`)
    .bind(wallet.toLowerCase(), chainId)
    .first<{ push_channel: string | null }>();
  return Boolean(row?.push_channel);
}

/** UX-012 / Codex #1175 — atomically reserve this wallet's test-alert
 *  slot BEFORE sending, so parallel replays of one signed body can't all
 *  pass a read-then-write check and each fire a message. The single
 *  conditional UPDATE only flips `last_test_alert_at` when the prior
 *  stamp is at least `cooldownSeconds` old; SQLite serialises writes, so
 *  exactly one concurrent request sees the old value and wins (changes =
 *  1) while the rest match zero rows. Returns whether THIS call won the
 *  slot — the caller sends only on true and returns 429 on false.
 *
 *  Reserving before the send means a failed send still consumes the slot
 *  (the user waits out the cooldown before retrying) — the deliberate,
 *  race-free trade the atomic guarantee requires.
 *
 *  Pre-0034 rollout window (column absent): the UPDATE throws the
 *  missing-column error, which we treat as "reserved" (return true) so
 *  the feature keeps working with no cooldown until the migration
 *  lands — same fail-open rollout policy as notify_maturity. */
export async function reserveTestAlert(
  db: D1Database,
  wallet: string,
  chainId: number,
  now: number,
  cooldownSeconds: number,
): Promise<boolean> {
  try {
    const res = await db
      .prepare(
        `UPDATE user_thresholds
         SET last_test_alert_at = ?
         WHERE wallet = ? AND chain_id = ? AND last_test_alert_at <= ?`,
      )
      .bind(now, wallet.toLowerCase(), chainId, now - cooldownSeconds)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  } catch (err) {
    if (!isMissingTestAlertColumn(err)) throw err;
    // Pre-0034 — no cooldown column to gate on; allow the send.
    return true;
  }
}

/** #1722 — make sure (`wallet`, `chainId`) has a `user_thresholds` row, with
 *  the default bands when it is new. Run at a completed Telegram handshake: a
 *  first-time owner can link before ever saving settings, and the keeper's
 *  watchers iterate these rows to know whose positions to watch. The chat
 *  itself is NOT stored here (it lives in the agent's Telegram state object);
 *  an existing row is left exactly as it is. The insert is safe against third
 *  parties because a link code is issued only to a caller who proved
 *  ownership of the wallet (`linkAuth.ts`). */
export async function ensureThresholdsRow(db: D1Database, wallet: string, chainId: number): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db
    .prepare(
      `INSERT INTO user_thresholds
         (wallet, chain_id, warn_hf, alert_hf, critical_hf, push_channel, locale, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, 'en', ?, ?)
       ON CONFLICT(wallet, chain_id) DO NOTHING`,
    )
    .bind(wallet.toLowerCase(), chainId, DEFAULT_BANDS.warn_hf, DEFAULT_BANDS.alert_hf, DEFAULT_BANDS.critical_hf, now, now)
    .run();
}

/** #1040 phase 1 — persist a support ticket captured by the connected app
 *  support widget. The ticket row is the durable record: the
 *  ops-Telegram notify and the user's mailto escalation are both
 *  best-effort layers on top of it. Throws on D1 failure (including
 *  the migration not being applied yet) — the handler maps that to
 *  an honest 503 so the widget can fall back to the mailto path. */
export async function insertSupportTicket(
  db: D1Database,
  ticket: {
    ticketId: string;
    message: string;
    email: string | null;
    diagnostics: string | null;
    page: string | null;
    chainId: number | null;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO support_tickets
         (ticket_id, created_at, message, email, diagnostics, page, chain_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      ticket.ticketId,
      Math.floor(Date.now() / 1000),
      ticket.message,
      ticket.email,
      ticket.diagnostics,
      ticket.page,
      ticket.chainId,
    )
    .run();
}
