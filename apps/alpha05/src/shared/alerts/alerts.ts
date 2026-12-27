/**
 * Alert channels and preferences (#3180 Alerts slice 2, ACC-50 / ACC-52;
 * RB-ALERT-CHANNELS): what the app asks the alert service, what it signs,
 * and how it reads each answer. Pure, so every outcome is tested.
 *
 * Every change is signed by the wallet with a plain message that names what
 * it does: link Telegram, unlink it, send a test alert, or save settings.
 * The messages come from the one shared source the service rebuilds them
 * from (`@vaipakam/lib/alertsMessage`), so the prompt the wallet shows and
 * the text the service checks cannot differ. A save carries only what it
 * changes; an absent setting keeps its stored value. The service accepts a
 * signed request once: inside ten minutes for a wallet's own key, inside
 * seven days for a wallet whose contract approves it (a multi-signature
 * wallet, whose owners can take days). Each request names a key only the
 * requesting browser holds (#3836): the signed text carries its hash and
 * the request carries the key, so only that browser can finish it.
 *
 * The service tells the app what it has stored only for the Telegram link,
 * and only to the owner's signed read (`link-status`, #3573). Everything
 * else the app states as what THIS browser has done ({@link KnownAlerts},
 * kept in `known.ts`) and says a setting made elsewhere may exist.
 */
import {
  buildAlertSettingsMessage,
  buildTelegramLinkMessage,
  buildTelegramStatusMessage,
  buildTelegramTestMessage,
  buildTelegramUnlinkMessage,
  type AlertSettingsChange,
} from '@vaipakam/lib/alertsMessage';
import { readSettingsInForce, readWaitingSettings, type SettingsInForce, type WaitingSettings } from '@vaipakam/lib/alertSettingsWaiting';

type Hex = `0x${string}`;

/** The service's default health bands: a warning at 1.5, an alert at 1.2
 *  and a critical warning at 1.05, before liquidation at 1.0. */
export const DEFAULT_BANDS: Bands = { warnHf: 1.5, alertHf: 1.2, criticalHf: 1.05 };

export interface Bands {
  warnHf: number;
  alertHf: number;
  criticalHf: number;
}

/** Why three bands cannot be saved, or `null` when they can: each a finite
 *  number, the warning above the alert above the critical line, and the
 *  critical line above 1.0 (the service refuses anything else). */
export function bandsProblem(b: Bands): 'not-numbers' | 'order' | 'floor' | null {
  if (![b.warnHf, b.alertHf, b.criticalHf].every((n) => Number.isFinite(n))) return 'not-numbers';
  if (!(b.warnHf > b.alertHf && b.alertHf > b.criticalHf)) return 'order';
  if (b.criticalHf <= 1) return 'floor';
  return null;
}

/** Read a band the user typed: a plain decimal number, or `NaN`. */
export function parseBand(raw: string): number {
  const t = raw.trim();
  return /^\d{1,3}(\.\d{1,4})?$/.test(t) ? Number(t) : Number.NaN;
}

// ─── Push status ────────────────────────────────────────────────────

/** Whose senders the service's answer covers: `service` is both (payment
 *  reminders and health warnings); `agent` is the reminder sender only,
 *  because nothing current is known about the warning sender. */
export type PushScope = 'agent' | 'service';

export type PushStatus =
  | { kind: 'available'; channel: Hex; scope: PushScope; billedChainIds: number[] }
  | { kind: 'unavailable'; reason: string; rail: 'agent' | 'keeper' | null; scope: PushScope; billedChainIds: number[] };

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** The service's `GET /push/status` answer, read strictly: anything that is
 *  not exactly one of its two shapes is `null`, and the page says it could
 *  not tell, never that push is on. */
export function parsePushStatus(raw: unknown): PushStatus | null {
  if (raw === null || typeof raw !== 'object') return null;
  const b = raw as Record<string, unknown>;
  const scope = b.scope === 'agent' || b.scope === 'service' ? b.scope : null;
  if (scope === null) return null;
  const billed = Array.isArray(b.billedChainIds) && b.billedChainIds.every((n) => Number.isSafeInteger(n) && (n as number) > 0) ? (b.billedChainIds as number[]) : null;
  if (billed === null) return null;
  if (b.available === true) {
    if (typeof b.channel !== 'string' || !ADDRESS_RE.test(b.channel)) return null;
    return { kind: 'available', channel: b.channel as Hex, scope, billedChainIds: billed };
  }
  if (b.available === false) {
    if (typeof b.reason !== 'string' || b.reason.length === 0 || b.reason.length > 64) return null;
    const rail = b.rail === 'agent' || b.rail === 'keeper' ? b.rail : b.rail === undefined ? null : undefined;
    if (rail === undefined) return null;
    return { kind: 'unavailable', reason: b.reason, rail, scope, billedChainIds: billed };
  }
  return null;
}

/** The service's word that push alerts are not offered: a choice about the
 *  service, not a fault or a missing setting, so the pages say only that and
 *  offer nothing to switch on, subscribe to or pay for. */
export const PUSH_NOT_OFFERED = 'not-offered';

export function pushNotOffered(push: PushStatus | null): boolean {
  return push?.kind === 'unavailable' && push.reason === PUSH_NOT_OFFERED;
}

/** Where the wallet subscribes to the service's push channel. */
export function pushChannelUrl(channel: Hex): string {
  return `https://app.push.org/channels/${channel}`;
}

// ─── Signed requests ────────────────────────────────────────────────

/** One signed action: one of the fixed ones, or a settings save.
 *  `link-status` (#3573) changes nothing: it is the owner's signed read of
 *  the Telegram link on the network. */
export type AlertAction = 'link' | 'unlink' | 'test-alert' | 'link-status' | { save: AlertSettingsChange };

/** The exact message the wallet signs for `action`; `keyHash` is the hash
 *  of the request's key (#3836). */
export function alertMessage(action: AlertAction, wallet: Hex, chainId: number, issuedAt: number, keyHash: string): string {
  if (action === 'link') return buildTelegramLinkMessage(wallet, chainId, issuedAt, keyHash);
  if (action === 'unlink') return buildTelegramUnlinkMessage(wallet, chainId, issuedAt, keyHash);
  if (action === 'test-alert') return buildTelegramTestMessage(wallet, chainId, issuedAt, keyHash);
  if (action === 'link-status') return buildTelegramStatusMessage(wallet, chainId, issuedAt, keyHash);
  return buildAlertSettingsMessage(wallet, chainId, action.save, issuedAt, keyHash);
}

/** Where each action is sent, and how. */
export function alertRoute(action: AlertAction): { method: 'POST' | 'PUT'; path: string } {
  if (action === 'link') return { method: 'POST', path: '/link/telegram' };
  if (action === 'unlink') return { method: 'POST', path: '/unlink/telegram' };
  if (action === 'test-alert') return { method: 'POST', path: '/telegram/test' };
  if (action === 'link-status') return { method: 'POST', path: '/telegram/status' };
  return { method: 'PUT', path: '/thresholds' };
}

/** The request body for `action`: the signed fields, the request's key, and
 *  for a save the values the message names (and nothing it does not). */
export function alertBody(action: AlertAction, wallet: Hex, chainId: number, issuedAt: number, signature: Hex, requestKey: Hex): Record<string, unknown> {
  const signed = { wallet, chain_id: chainId, issuedAt, signature, requestKey };
  if (typeof action === 'string') return signed;
  const { bands, dueDateReminders, pushAlerts, vaultOutflowAlerts, keepWaiting } = action.save;
  return {
    ...signed,
    ...(bands ? { warn_hf: bands.warnHf, alert_hf: bands.alertHf, critical_hf: bands.criticalHf } : {}),
    ...(dueDateReminders !== undefined ? { notify_maturity_approaching: dueDateReminders } : {}),
    // #3434 — the service reads `null` as "back to the default".
    ...(vaultOutflowAlerts !== undefined ? { notify_vault_outflow: vaultOutflowAlerts === 'default' ? null : vaultOutflowAlerts === 'on' } : {}),
    ...(pushAlerts ? { push_channel: 'subscribed' } : {}),
    ...(keepWaiting ? { keep_waiting: true } : {}),
  };
}

// ─── Answers ────────────────────────────────────────────────────────

/** Why the service did not do what was asked. Each has its own words and,
 *  where there is one, its own remedy. */
export type AlertProblem =
  /** The signed request was already accepted once: sign again. */
  | 'used'
  /** A request for the same change, signed later, was already applied
   *  (#3836): this older one changes nothing. */
  | 'superseded'
  /** The signature did not prove the wallet, or the request was too old. */
  | 'refused'
  /** The service could not check a smart account's signature right now. */
  | 'verify-down'
  /** Too many requests from here: wait and try again. */
  | 'busy'
  /** A test alert: the bot has not received the link code yet. */
  | 'not-linked'
  /** A test alert: one was sent less than a minute ago. */
  | 'cooldown'
  /** A test alert: the service has no Telegram bot set up. */
  | 'bot-off'
  /** A test alert: Telegram did not accept the message. */
  | 'send-failed'
  /** A save that switched push on: the service cannot send push now, so
   *  nothing in the save was stored. */
  | 'push-unavailable'
  /** A save: the service's storage is being updated; try again shortly. */
  | 'storage-pending'
  /** A save: the service does not watch this network. */
  | 'chain-not-watched'
  /** An unlink: the service could not check protected mode, so nothing changed. */
  | 'protection-unknown'
  /** A link status read: the service could not read its Telegram record. */
  | 'status-unavailable'
  /** Anything else: the status is stated. */
  | 'other';

/** A network whose chat keeps receiving alerts after an unlink, because
 *  protected mode holds it until the protection delay passes. The service
 *  reports `effective_at` as null while the chat has not yet been told, so
 *  the delay has not started. */
export interface PendingRemoval {
  chainId: number;
  effectiveAt: number | null;
}

/** One pending entry as the service sends it, `{ chain_id, effective_at }`;
 *  anything else is not read. */
export function parsePendingRemoval(v: unknown): PendingRemoval | null {
  if (!v || typeof v !== 'object') return null;
  const { chain_id, effective_at } = v as { chain_id?: unknown; effective_at?: unknown };
  if (!Number.isSafeInteger(chain_id) || (chain_id as number) <= 0) return null;
  if (effective_at === null) return { chainId: chain_id as number, effectiveAt: null };
  if (!Number.isSafeInteger(effective_at) || (effective_at as number) <= 0) return null;
  return { chainId: chain_id as number, effectiveAt: effective_at as number };
}

/** #3573 — a removal (`unlink`) or chat move (`replace`) waiting under
 *  protected mode. `effectiveAt` is null while the chat being removed has not
 *  yet received the notice, so the wait has not started. */
export interface PendingChange {
  kind: 'unlink' | 'replace';
  effectiveAt: number | null;
}

export type AlertAnswer =
  | { ok: true; action: 'link'; code: string; botUrl: string | null }
  | { ok: true; action: 'link-status'; chainId: number; linked: true; linkedAt: number | null; pending: PendingChange | null }
  | { ok: true; action: 'link-status'; chainId: number; linked: false }
  | { ok: true; action: 'unlink'; scope: 'wallet' | 'chain'; pending: PendingRemoval[] }
  | { ok: true; action: 'test-alert' }
  | { ok: true; action: 'save'; push: 'stored' | 'kept' | 'not-requested'; waiting: WaitingSettings | null; inForce?: SettingsInForce }
  | { ok: false; problem: AlertProblem; status: number };

const BOT_URL_RE = /^https:\/\/t\.me\/[A-Za-z0-9_]{1,64}\?start=[A-Za-z0-9_-]{1,64}$/;

/** Read the service's answer to `action`. A 2xx whose body is not the shape
 *  the action returns is `other`: the page never reports a link, a test or
 *  a save it cannot substantiate. */
export function readAlertAnswer(action: AlertAction, status: number, data: Record<string, unknown> | null): AlertAnswer {
  const error = typeof data?.error === 'string' ? data.error : null;
  const kind = typeof action === 'string' ? action : 'save';
  if (status >= 200 && status < 300) {
    if (data?.ok !== true) return { ok: false, problem: 'other', status };
    if (kind === 'link') {
      const code = data.code;
      if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{4,64}$/.test(code)) return { ok: false, problem: 'other', status };
      const botUrl = typeof data.bot_url === 'string' && BOT_URL_RE.test(data.bot_url) ? data.bot_url : null;
      return { ok: true, action: 'link', code, botUrl };
    }
    if (kind === 'unlink') {
      const scope = data.scope === 'wallet' || data.scope === 'chain' ? data.scope : null;
      if (scope === null) return { ok: false, problem: 'other', status };
      const pending = Array.isArray(data.pending) ? data.pending.map(parsePendingRemoval).filter((p): p is PendingRemoval => p !== null) : [];
      return { ok: true, action: 'unlink', scope, pending };
    }
    if (kind === 'test-alert') return { ok: true, action: 'test-alert' };
    if (kind === 'link-status') return readLinkStatus(data, status);
    // An answer from before the service reported Push says nothing: read
    // it as stored, which is what that service did.
    const push =
      data.push === 'stored' || data.push === 'kept' || data.push === 'not-requested'
        ? data.push
        : typeof action !== 'string' && action.save.pushAlerts
          ? 'stored'
          : 'not-requested';
    const inForce = readSettingsInForce(data.in_force);
    return { ok: true, action: 'save', push, waiting: readWaitingSettings(data.waiting), ...(inForce ? { inForce } : {}) };
  }
  if (status === 409 && error === 'request-already-used') return { ok: false, problem: 'used', status };
  if (status === 409 && error === 'request-superseded') return { ok: false, problem: 'superseded', status };
  if (status === 409 && error === 'push-unavailable') return { ok: false, problem: 'push-unavailable', status };
  if (status === 503 && error === 'verification-unavailable') return { ok: false, problem: 'verify-down', status };
  if (status === 503 && (error === 'optout-unavailable' || error === 'order-unavailable')) return { ok: false, problem: 'storage-pending', status };
  if (status === 503 && error === 'protection-unknown') return { ok: false, problem: 'protection-unknown', status };
  if (status === 503 && error === 'status-unavailable') return { ok: false, problem: 'status-unavailable', status };
  if (status === 503 && error === 'bot-not-configured') return { ok: false, problem: 'bot-off', status };
  if (status === 404 && error === 'not-linked') return { ok: false, problem: 'not-linked', status };
  if (status === 429 && error === 'test-alert-cooldown') return { ok: false, problem: 'cooldown', status };
  if (status === 429) return { ok: false, problem: 'busy', status };
  if (status === 502 && error === 'send-failed') return { ok: false, problem: 'send-failed', status };
  if (status === 400 && error === 'chain-not-configured') return { ok: false, problem: 'chain-not-watched', status };
  if (status === 401 || (status === 400 && (error === 'invalid-payload' || error === 'verification_failed'))) return { ok: false, problem: 'refused', status };
  return { ok: false, problem: 'other', status };
}

/** #3573 — the status read's answer, strictly: a link with any change
 *  waiting, or none, and the network it speaks for (the caller checks it is
 *  the one signed for). Anything else is `other`, and the page says it
 *  could not tell. */
function readLinkStatus(data: Record<string, unknown>, status: number): AlertAnswer {
  const other: AlertAnswer = { ok: false, problem: 'other', status };
  if (!Number.isSafeInteger(data.chain_id) || typeof data.linked !== 'boolean') return other;
  const chainId = data.chain_id as number;
  if (!data.linked) return data.pending === null || data.pending === undefined ? { ok: true, action: 'link-status', chainId, linked: false } : other;
  const linkedAt = Number.isSafeInteger(data.linked_at) && (data.linked_at as number) > 0 ? (data.linked_at as number) : null;
  if (data.pending === null || data.pending === undefined) return { ok: true, action: 'link-status', chainId, linked: true, linkedAt, pending: null };
  const p = data.pending as Record<string, unknown>;
  if (p.kind !== 'unlink' && p.kind !== 'replace') return other;
  if (p.effective_at === null) return { ok: true, action: 'link-status', chainId, linked: true, linkedAt, pending: { kind: p.kind, effectiveAt: null } };
  if (!Number.isSafeInteger(p.effective_at) || (p.effective_at as number) <= 0) return other;
  return { ok: true, action: 'link-status', chainId, linked: true, linkedAt, pending: { kind: p.kind, effectiveAt: p.effective_at as number } };
}
