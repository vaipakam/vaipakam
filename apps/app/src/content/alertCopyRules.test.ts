// @vitest-environment node
/**
 * #4889 — the app's alert copy keeps the content rules every alert channel
 * shares (`@vaipakam/lib/telegramAlerts/contentRules`). The in-app
 * notification rows are app copy keyed by notification kind, not text the
 * shared renderer writes, so they are checked here (a path check, by that
 * reason; chat and Push are checked at the renderer).
 *
 * - The notification rows, the test alert's status line and the alerts help
 *   answer: every rule, in English (the word rules read English).
 * - The whole alerts card and every notification row, in every checked
 *   locale: the link rule (no link off the app origin, no deep link, at most
 *   one link). The card's own controls may say "sign" (linking Telegram is a
 *   signature in the app, not a step taken from an alert), so the word rules
 *   do not apply to them.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { alertContentProblems } from '@vaipakam/lib/telegramAlerts/contentRules';

const LOCALES = ['en', 'de', 'es', 'fr', 'ja', 'zh', 'hi', 'ar', 'ta', 'ko'];
const ORIGIN = 'https://app.vaipakam.com';
/** The notification rows: one entry per notification kind, and the words
 *  every row is built from. */
const ROW_KEYS = ['openedRecordLender', 'openedRecordBorrower', 'line', 'terms', 'gather', 'protection', 'correctionNote'];

type Tree = { [k: string]: Tree | string };
const bundle = (l: string): { copy: Tree } =>
  JSON.parse(readFileSync(resolve(__dirname, `../i18n/locales/${l}.json`), 'utf8'));

function strings(t: Tree | string | undefined, path: string): [string, string][] {
  if (t === undefined) return [];
  if (typeof t === 'string') return [[path, t]];
  return Object.entries(t).flatMap(([k, v]) => strings(v, `${path}.${k}`));
}
const at = (t: Tree, path: string): Tree | string | undefined =>
  path.split('.').reduce<Tree | string | undefined>((n, k) => (n && typeof n === 'object' ? n[k] : undefined), t);

describe('alert copy keeps the shared content rules', () => {
  it('the notification rows, the test alert status and the alerts help answer, in English', () => {
    const c = bundle('en').copy;
    const rows = [
      // The rows themselves, keyed by notification kind. The inbox's own
      // controls (its title, loading and connect prompts) are app UI, not an
      // alert, so they are held to the link rule below only.
      ...ROW_KEYS.flatMap((k) => strings(at(c, `notifications.${k}`), `notifications.${k}`)),
      ...strings(at(c, 'alerts.linkStatusLinkedByTest'), 'alerts.linkStatusLinkedByTest'),
      ...strings(at(c, 'help.faq.alerts'), 'help.faq.alerts'),
    ];
    expect(rows.length).toBeGreaterThan(3);
    const broken = rows.flatMap(([k, v]) => alertContentProblems(v, { appOrigin: ORIGIN, english: true }).map((p) => `${k}: ${p}`));
    expect(broken).toEqual([]);
  });

  it('the alerts card and the notification rows carry no link off the app origin, in every checked locale', () => {
    for (const l of LOCALES) {
      const c = bundle(l).copy;
      const rows = [...strings(at(c, 'alerts'), 'alerts'), ...strings(at(c, 'notifications'), 'notifications'), ...strings(at(c, 'help.faq.alerts'), 'help.faq.alerts')];
      const broken = rows.flatMap(([k, v]) => alertContentProblems(v, { appOrigin: ORIGIN, english: false }).map((p) => `${l} ${k}: ${p}`));
      expect(broken).toEqual([]);
    }
  });

  it('states what the platform knows about a test alert: the service accepted it', () => {
    for (const l of LOCALES) expect(at(bundle(l).copy, 'alerts.linkStatusLinkedByTest')).toBeTypeOf('string');
    expect(at(bundle('en').copy, 'alerts.linkStatusLinkedByTest')).toMatch(/accepted/);
  });
});
