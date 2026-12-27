/**
 * Which part of an alert-settings save makes fewer alerts reach the owner.
 *
 * One rule for the whole service: a change that lessens alerts waits on a
 * protected account, as removing its alert chat does (`alertChannelFlow.ts`);
 * a change that strengthens them never waits. This file only answers which
 * fields of a save lessen; `alertSettingsFlow.ts` decides what follows.
 *
 * The rule is a list by field, typed over every setting a save can carry, so
 * a new setting does not compile until it has its line. At run time a field
 * without one counts as lessening: a mistake makes a change wait, never slip
 * through.
 */

import type { AlertSettingPart } from '@vaipakam/lib/alertSettingsWaiting';

/** A wallet's stored alert settings on one network. */
export interface StoredAlertSettings {
  warn_hf: number;
  alert_hf: number;
  critical_hf: number;
  /** Null: no Push alerts. */
  push_channel: string | null;
  notify_maturity_approaching: boolean;
  /** True always, false never, null the default: on while protected mode is on. */
  notify_vault_outflow: boolean | null;
}

/** Settings by field name, as a save asks for them. */
export type AlertSettingValue = string | number | boolean | null;
export type AlertSettingValues = Record<string, AlertSettingValue>;

export type AlertSettingField = keyof StoredAlertSettings;

/** Fields of a save that choose no alert: whose it is, and its language. */
const NOT_ALERTS: ReadonlySet<string> = new Set(['wallet', 'chain_id', 'issued_at', 'locale']);

type Rule = (stored: StoredAlertSettings, asked: unknown, protectedNow: boolean) => boolean;

/** The vault outflow choice as it acts now. */
const outflowOn = (choice: unknown, protectedNow: boolean) => (choice === null ? protectedNow : choice === true);

/** A health level warns earlier the higher it is, so a lower one lessens. A
 *  value that is not a number lessens too. */
const lowerLevel =
  (field: 'warn_hf' | 'alert_hf' | 'critical_hf'): Rule =>
  (stored, asked) =>
    !(typeof asked === 'number' && asked >= stored[field]);

const LESSENS: { readonly [K in AlertSettingField]: Rule } = {
  warn_hf: lowerLevel('warn_hf'),
  alert_hf: lowerLevel('alert_hf'),
  critical_hf: lowerLevel('critical_hf'),
  // A save cannot switch Push off today; the line is for the day it can.
  push_channel: (stored, asked) => Boolean(stored.push_channel) && !asked,
  notify_maturity_approaching: (stored, asked) => stored.notify_maturity_approaching && asked !== true,
  // Off is less than on and less than the default; the default is less than
  // on only while it is itself off.
  notify_vault_outflow: (stored, asked, protectedNow) =>
    asked === false
      ? stored.notify_vault_outflow !== false
      : outflowOn(stored.notify_vault_outflow, protectedNow) && !outflowOn(asked, protectedNow),
};

/** Every alert setting a save can carry. */
export const ALERT_FIELDS: string[] = Object.keys(LESSENS);

/** The alert settings `asked` chooses. A field that is absent (undefined)
 *  chooses nothing. */
export function alertFields(asked: Readonly<Record<string, AlertSettingValue | undefined>>): AlertSettingValues {
  const out: AlertSettingValues = {};
  for (const [field, value] of Object.entries(asked)) {
    if (value !== undefined && !NOT_ALERTS.has(field)) out[field] = value;
  }
  return out;
}

/** The fields of `asked` that lessen the alerts `stored` gives, with the
 *  value asked for. */
export function lessens(
  stored: StoredAlertSettings,
  asked: Readonly<Record<string, AlertSettingValue | undefined>>,
  protectedNow: boolean,
): AlertSettingValues {
  return Object.fromEntries(
    Object.entries(alertFields(asked)).filter(([field, value]) => {
      const rule = Object.hasOwn(LESSENS, field) ? LESSENS[field as AlertSettingField] : null;
      return rule === null || rule(stored, value, protectedNow);
    }),
  );
}

/** The parts `change` touches, once each, in a fixed order. Null when it
 *  carries a field this version does not know. */
export function partsOf(change: Readonly<AlertSettingValues>): AlertSettingPart[] | null {
  const parts = new Set<AlertSettingPart>();
  for (const [field, value] of Object.entries(change)) {
    if (!Object.hasOwn(LESSENS, field)) return null;
    const f = field as AlertSettingField;
    if (f === 'warn_hf' || f === 'alert_hf' || f === 'critical_hf') parts.add('health-levels');
    else if (f === 'notify_maturity_approaching') parts.add('due-date-reminders');
    else if (f === 'push_channel') parts.add('push');
    else parts.add(value === null ? 'vault-outflow-default' : 'vault-outflow');
  }
  return [...parts].sort();
}
