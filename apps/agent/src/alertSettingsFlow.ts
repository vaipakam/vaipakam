/**
 * Saving a wallet's alert settings, with the protected-mode wait.
 *
 * The rule: on a protected account, the part of a save that lessens the
 * owner's alerts (`alertLessening.ts`) waits the account's delay, exactly as
 * removing its alert chat does (`alertChannelFlow.ts`). The owner is told
 * through the chat linked now, or by Push without one, the wait starts once
 * that notice was accepted, and CANCEL in the chat or any later save of the
 * same settings ends it. The rest of the save, and every save that lessens
 * nothing, is written at once. An account that is not protected, or that has
 * no way to be told, keeps settings that change at once.
 *
 * The settings and the changes that wait are kept in two stores. A save is
 * noted beside the waiting changes before it is stored, so one that was stored
 * and never settled with them is settled by the scheduled step.
 *
 * A protection status that cannot be read refuses the whole save: nothing is
 * written, so a failed read never silences a protected account.
 */
import { APPLY_BATCH, formatUtc, linkedRows, protectionByRow, shortWallet } from './alertChannelChange';
import { NOTICE_RETRY_SECONDS, sendMarked, type ChannelDeps } from './alertChannelFlow';
import { ALERT_FIELDS, alertFields, lessens, partsOf, type AlertSettingValues, type StoredAlertSettings } from './alertLessening';
import { applyLessenedSettings, readAlertSettings, upsertThresholds, type ThresholdsUpsert } from './db';
import type { AlertSettingPart } from '@vaipakam/lib/alertSettingsWaiting';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { settingsCopy } from './i18n';
import type { SettingsChange } from './telegramState/settingsChanges';

export interface SettingsDeps extends ChannelDeps {
  db: D1Database;
}

/** What the save left waiting, as the HTTP reply reports it. `effective_at`
 *  is null while the owner has not been told yet (the wait has not started). */
export interface WaitingReport {
  fields: AlertSettingPart[];
  effective_at: number | null;
}

export type SaveResult =
  | {
      kind: 'saved';
      saved: AlertSettingPart[];
      waiting: WaitingReport | null;
      /** After a request to keep the settings: what is stored now. */
      inForce?: AlertSettingValues;
    }
  | { kind: 'superseded' }
  | { kind: 'unknown' };

/** How many times a save decides again when another write moved the row
 *  between its read and its write. */
const DECIDE_ATTEMPTS = 3;

/** What a save does with the fields that lessen. */
interface Decision {
  /** Every field of the save that lessens. */
  lessened: AlertSettingValues;
  /** The account's delay, when they have to wait; null when they do not. */
  delaySeconds: number | null;
}

/** Save `ask`, signed at `ask.issued_at`. `superseded` when a later-signed
 *  save is stored; `unknown` when it could not be decided (the protection
 *  status was unreadable, or the row kept moving). Neither writes anything.
 *
 *  `keep_waiting` changes no setting: it decides every one as it is stored
 *  now, so whatever waits ends. The caller names no value, since it may not
 *  know them. */
export async function saveAlertSettings(deps: SettingsDeps, ask: ThresholdsUpsert): Promise<SaveResult> {
  const w = ask.wallet.toLowerCase();
  // On the wire a null channel means "no change", never "off".
  const { push_channel: push, over_issued_at: _guard, keep_waiting: keep, ...rest } = ask;
  const asked = alertFields({ ...rest, ...(push ? { push_channel: push } : {}) });
  for (let attempt = 0; attempt < DECIDE_ATTEMPTS; attempt++) {
    const { stored, issuedAt } = await readAlertSettings(deps.db, w, ask.chain_id);
    if (ask.issued_at < issuedAt) return { kind: 'superseded' };
    const decision = await decide(deps, w, ask.chain_id, stored, asked);
    if (decision === null) return { kind: 'unknown' };
    const waits = decision.delaySeconds === null ? {} : decision.lessened;
    const written = keep ? ALERT_FIELDS : Object.keys(asked).filter((f) => !(f in waits));
    await deps.state.noteSettingsSave(w, ask.chain_id, ask.issued_at, issuedAt, written, deps.now);
    const outcome = await upsertThresholds(deps.db, { ...withoutWaiting(ask, waits, stored), over_issued_at: issuedAt });
    // The row moved after the read: nothing was written; decide again.
    if (outcome === 'superseded') continue;
    return settle(deps, w, ask, asked, stored, decision);
  }
  return { kind: 'unknown' };
}

/** Which fields of `asked` lessen, and whether they wait. Null when the
 *  account's protection could not be read. */
async function decide(
  deps: SettingsDeps,
  w: string,
  chainId: number,
  stored: StoredAlertSettings,
  asked: AlertSettingValues,
): Promise<Decision | null> {
  // Whatever lessens on a protected account lessens on an open one too, so a
  // save with nothing here needs no chain read.
  const open = lessens(stored, asked, false);
  if (Object.keys(open).length === 0) return { lessened: open, delaySeconds: null };
  const delays = await protectionByRow(deps.read, w, [{ chainId }]);
  if (delays === null) return null;
  const delay = delays.get(chainId) ?? null;
  if (delay === null) return { lessened: open, delaySeconds: null };
  const lessened = lessens(stored, asked, true);
  if (Object.keys(lessened).length === 0) return { lessened, delaySeconds: null };
  const { rows } = await linkedRows(deps.state, deps.locales, w, chainId);
  const canTell = rows.length > 0 || (Boolean(stored.push_channel) && deps.push !== undefined);
  return { lessened, delaySeconds: canTell ? delay : null };
}

/** `ask` without the fields that wait. The health levels are stored as a set,
 *  so a level that waits is written as it is stored now; the higher of the
 *  two for each level keeps the set in order. */
function withoutWaiting(ask: ThresholdsUpsert, waits: AlertSettingValues, stored: StoredAlertSettings): ThresholdsUpsert {
  const out: ThresholdsUpsert = { ...ask };
  for (const field of ['warn_hf', 'alert_hf', 'critical_hf'] as const) if (field in waits) out[field] = stored[field];
  if ('notify_maturity_approaching' in waits) delete out.notify_maturity_approaching;
  if ('notify_vault_outflow' in waits) delete out.notify_vault_outflow;
  return out;
}

/** The settings are written: record what waits, end what the save replaced,
 *  and tell the owner. */
async function settle(
  deps: SettingsDeps,
  w: string,
  ask: ThresholdsUpsert,
  asked: AlertSettingValues,
  stored: StoredAlertSettings,
  { lessened, delaySeconds }: Decision,
): Promise<SaveResult> {
  const chainId = ask.chain_id;
  const waits = delaySeconds === null ? {} : lessened;
  const saved = partsOf(Object.fromEntries(Object.entries(asked).filter(([f, v]) => !(f in waits) && !unchangedLevel(f, v, stored, waits)))) ?? [];
  const chosen = ask.keep_waiting ? ALERT_FIELDS : Object.keys(asked);
  let pending: SettingsChange | null = null;
  let inForce: AlertSettingValues | undefined;
  try {
    inForce = alertFields({ ...(await readAlertSettings(deps.db, w, chainId)).stored });
    const result = await deps.state.settleSettings(w, chainId, ask.issued_at, chosen, waits, delaySeconds ?? 0, deps.now, inForce);
    if (result.kind === 'superseded') return { kind: 'superseded' };
    pending = result.pending;
    if (pending && result.fresh) pending = { ...pending, effectiveAt: await tellPending(deps, pending) };
  } catch (err) {
    // A part that has to wait and could not be recorded is a failed save: the
    // owner must not read it as waiting. Its alerts stay on.
    if (delaySeconds !== null) throw err;
    // Otherwise the save stands, and its note is settled by the scheduled step.
    console.error('[agent] settings change not settled:', redactedError(err));
  }
  if (delaySeconds === null && Object.keys(lessened).length > 0) await tellNow(deps, w, chainId, lessened);
  return {
    kind: 'saved',
    saved,
    waiting: pending ? { fields: partsOf(pending.lessened) ?? [], effective_at: pending.effectiveAt } : null,
    ...(ask.keep_waiting && inForce ? { inForce } : {}),
  };
}

/** While a health level waits, a level the save left as stored was not
 *  "saved": naming it would read as if the waiting part had been. */
function unchangedLevel(field: string, value: unknown, stored: StoredAlertSettings, waits: AlertSettingValues): boolean {
  const levels = ['warn_hf', 'alert_hf', 'critical_hf'];
  return levels.includes(field) && levels.some((l) => l in waits) && value === stored[field as keyof StoredAlertSettings];
}

/** Tell the owner that `change` waits, and start its wait once the notice was
 *  accepted: the chat linked now, or Push without one. With nobody left to
 *  tell, the wait starts untold. Returns when it ends, or null when it has
 *  not started; the tick tries again. */
async function tellPending(deps: SettingsDeps, change: SettingsChange): Promise<number | null> {
  const { id, wallet, chainId, lessened, delaySeconds } = change;
  const parts = partsOf(lessened);
  const when = formatUtc(deps.now + delaySeconds);
  const outcome =
    parts === null
      ? 'failed'
      : await tell(
          deps,
          wallet,
          chainId,
          (locale) => settingsCopy.pending(locale, { walletShort: shortWallet(wallet), chainId }, parts, when),
          (locale) => settingsCopy.pushPending(locale, chainId, parts, when),
        );
  if (outcome === 'failed') {
    await deps.state.settingsNoticeTried(id, deps.now);
    return null;
  }
  return deps.state.startSettingsWait(id, deps.now);
}

/** One notice to the chat linked now, or by Push without one. `none` when
 *  the account has neither. */
async function tell(
  deps: SettingsDeps,
  wallet: string,
  chainId: number,
  chatText: (locale: string) => string,
  pushText: (locale: string | null) => { title: string; body: string },
): Promise<'accepted' | 'failed' | 'none'> {
  const [chat] = (await linkedRows(deps.state, deps.locales, wallet, chainId)).rows;
  if (chat) return (await sendMarked(deps, chat.chatId, wallet, [chainId], chat.locale, chatText(chat.locale))) === 'accepted' ? 'accepted' : 'failed';
  return deps.push ? deps.push(wallet, chainId, pushText) : 'none';
}

/** An open account's alerts were lessened at once: tell its chat, once and
 *  best effort. The save stands either way. */
async function tellNow(deps: SettingsDeps, wallet: string, chainId: number, lessened: AlertSettingValues): Promise<void> {
  const parts = partsOf(lessened);
  if (parts === null) return;
  try {
    const [chat] = (await linkedRows(deps.state, deps.locales, wallet, chainId)).rows;
    if (!chat) return;
    await sendMarked(deps, chat.chatId, wallet, [chainId], chat.locale, settingsCopy.now(chat.locale, { walletShort: shortWallet(wallet), chainId }, parts));
  } catch (err) {
    console.error('[agent] settings change not told:', redactedError(err));
  }
}

/** The scheduled step: tell the owners not told yet, write every change whose
 *  wait is over, and drop old closed ones. Returns how many were written. */
export async function applyDueSettingsChanges(deps: SettingsDeps): Promise<number> {
  for (const change of await deps.state.untoldSettings(deps.now - NOTICE_RETRY_SECONDS, APPLY_BATCH)) {
    await tellPending(deps, change);
  }
  await settleNoted(deps);
  let applied = await finishInterrupted(deps);
  for (const due of await deps.state.dueSettings(deps.now, APPLY_BATCH)) {
    // From here a CANCEL is too late; one that came first left nothing here.
    const change = await deps.state.takeSettings(due.id, deps.now);
    if (change === null) continue;
    const { wallet, chainId, lessened, issuedAt } = change;
    // A field this version does not know cannot be written, so nothing of
    // the change is: its alerts stay on.
    if (partsOf(lessened) === null) {
      await deps.state.finishSettings(change.id, 'unwritable', deps.now);
      continue;
    }
    let written = false;
    try {
      written = await applyLessenedSettings(deps.db, wallet, chainId, lessened, issuedAt);
    } catch (err) {
      console.error('[agent] settings change not written:', redactedError(err));
      await deps.state.finishSettings(change.id, 'again', deps.now);
      continue;
    }
    // Refused: a later save is stored. What of this change that save left
    // open is settled with it, so the change stays open for that.
    if (!written) continue;
    await deps.state.finishSettings(change.id, 'applied', deps.now);
    applied += 1;
    await tellApplied(deps, change);
  }
  await deps.state.pruneSettings(deps.now);
  return applied;
}

/** Settle the saves that were stored and whose settling never happened, and
 *  forget the ones that were never stored. */
async function settleNoted(deps: SettingsDeps): Promise<void> {
  for (const { wallet, chainId, issuedAt, stored: overwritten } of await deps.state.unsettledSaves(deps.now - UNFINISHED_AFTER_SECONDS, APPLY_BATCH)) {
    try {
      const { stored, issuedAt: storedAt } = await readAlertSettings(deps.db, wallet, chainId);
      if (storedAt === issuedAt || (overwritten && storedAt > issuedAt)) {
        await deps.state.settleSettings(wallet, chainId, storedAt, [], {}, 0, deps.now, alertFields({ ...stored }));
      }
      await deps.state.dropSettingsSave(wallet, chainId, issuedAt);
    } catch (err) {
      console.error('[agent] noted settings save not settled:', redactedError(err));
    }
  }
}

/** A save or a taken change is another run's to finish for this long: longer
 *  than any request or scheduled run may last. */
const UNFINISHED_AFTER_SECONDS = 20 * 60;

/** Settle the changes an earlier run took and never finished, by what the
 *  settings say: in them already, decided by a later save, or neither, and
 *  then the owner is told again and a new wait starts. Returns how many were
 *  in the settings. */
async function finishInterrupted(deps: SettingsDeps): Promise<number> {
  let applied = 0;
  for (const change of await deps.state.unfinishedSettings(deps.now - UNFINISHED_AFTER_SECONDS, APPLY_BATCH)) {
    try {
      const { stored, issuedAt } = await readAlertSettings(deps.db, change.wallet, change.chainId);
      const inForce = Object.entries(change.lessened).every(([field, value]) => stored[field as keyof StoredAlertSettings] === value);
      const outcome = issuedAt > change.issuedAt ? 'superseded' : inForce ? 'applied' : 'again';
      await deps.state.finishSettings(change.id, outcome, deps.now);
      if (outcome !== 'applied') continue;
      applied += 1;
      await tellApplied(deps, change);
    } catch (err) {
      // Not read this run: the change keeps its place for the next one.
      console.error('[agent] unfinished settings change not settled:', redactedError(err));
    }
  }
  return applied;
}

/** Tell the owner that `change` is in force, best effort. */
async function tellApplied(deps: SettingsDeps, { wallet, chainId, lessened }: SettingsChange): Promise<void> {
  const parts = partsOf(lessened);
  if (parts === null) return;
  try {
    await tell(
      deps,
      wallet,
      chainId,
      (locale) => settingsCopy.applied(locale, { walletShort: shortWallet(wallet), chainId }, parts),
      (locale) => settingsCopy.pushApplied(locale, chainId, parts),
    );
  } catch (err) {
    console.error('[agent] settings change written but not told:', redactedError(err));
  }
}
