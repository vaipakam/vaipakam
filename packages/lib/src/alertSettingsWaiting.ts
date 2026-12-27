/**
 * What an alert-settings save left waiting, as the alert service answers it.
 *
 * On an account with protected mode on, a change that means fewer alerts
 * takes effect after the account's own delay. The service's answer to
 * `PUT /thresholds` then names every part that waits for the wallet on that
 * network, from this save or an earlier one, and when it takes effect. The
 * part names and the reader live here, so the service and each app that shows
 * the answer use one list.
 */

/** Every part of the alert settings a change can touch. */
export const ALERT_SETTING_PARTS = [
  'health-levels',
  'due-date-reminders',
  'vault-outflow',
  'vault-outflow-default',
  'push',
] as const;

export type AlertSettingPart = (typeof ALERT_SETTING_PARTS)[number];

export interface WaitingSettings {
  parts: AlertSettingPart[];
  /** When the parts take effect, in unix seconds. Null while the owner has
   *  not been told yet, which is when the wait starts. */
  effectiveAt: number | null;
}

const isPart = (v: unknown): v is AlertSettingPart => (ALERT_SETTING_PARTS as readonly unknown[]).includes(v);
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** The `waiting` field of a save's answer, `{ fields, effective_at }`. A
 *  service without it applies every change at once, so nothing waits. An
 *  answer that says something waits but not readably what counts as every
 *  part waiting: a page never shows a change as made on an answer it could
 *  not read. */
export function readWaitingSettings(raw: unknown): WaitingSettings | null {
  if (raw === undefined || raw === null) return null;
  const { fields, effective_at } = (typeof raw === 'object' ? raw : {}) as { fields?: unknown; effective_at?: unknown };
  return {
    parts: Array.isArray(fields) && fields.length > 0 && fields.every(isPart) ? fields : [...ALERT_SETTING_PARTS],
    effectiveAt: isTime(effective_at) ? effective_at : null,
  };
}

/** The alert settings the service holds, as its answer to a request to keep
 *  them states. */
export interface SettingsInForce {
  bands: HealthLevels;
  dueDateReminders: boolean;
  vaultOutflowAlerts: 'on' | 'off' | 'default';
  push: boolean;
}

/** The `in_force` field of that answer. Null unless every setting reads, so
 *  a page never shows a setting it was not told. */
export function readSettingsInForce(raw: unknown): SettingsInForce | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const levels = [r.warn_hf, r.alert_hf, r.critical_hf];
  const outflow = r.notify_vault_outflow;
  if (!levels.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  if (typeof r.notify_maturity_approaching !== 'boolean') return null;
  if (outflow !== null && typeof outflow !== 'boolean') return null;
  if (r.push_channel !== null && typeof r.push_channel !== 'string') return null;
  const [warnHf, alertHf, criticalHf] = levels as [number, number, number];
  return {
    bands: { warnHf, alertHf, criticalHf },
    dueDateReminders: r.notify_maturity_approaching,
    vaultOutflowAlerts: outflow === null ? 'default' : outflow ? 'on' : 'off',
    push: r.push_channel !== null,
  };
}

/** The three health levels an alert is sent at. */
export interface HealthLevels {
  warnHf: number;
  alertHf: number;
  criticalHf: number;
}

/** The health levels in force after a save whose `health-levels` part waits:
 *  each level on its own. A raised level means more alerts and is in force at
 *  once; a lowered one waits, so the level before it still stands. */
export const levelsInForce = (before: HealthLevels, asked: HealthLevels): HealthLevels => ({
  warnHf: Math.max(before.warnHf, asked.warnHf),
  alertHf: Math.max(before.alertHf, asked.alertHf),
  criticalHf: Math.max(before.criticalHf, asked.criticalHf),
});
