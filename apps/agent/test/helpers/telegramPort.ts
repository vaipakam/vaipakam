/** The flows' state port over the real stores on Node's SQLite: each RPC
 *  method of the state object, made async as its stub makes it. */
import type { TelegramStatePort } from '../../src/alertChannelChange';
import { SettingsChangeStore } from '../../src/telegramState/settingsChanges';
import { TelegramStateStore } from '../../src/telegramState/store';
import { sqliteDo } from './sqliteDo';

const CHANNEL_METHODS = [
  'linkedRows',
  'linksOfChat',
  'commit',
  'markNotified',
  'markNoticeAttempt',
  'unnotifiedChanges',
  'dueChanges',
  'cancelPendingForChat',
  'applyChange',
  'pruneClosed',
  'phraseMarksOf',
  'chatNoticeSent',
  'dueChatNotices',
  'duePhraseNotices',
  'phraseNoticeSent',
] as const;
const SETTINGS_METHODS = [
  'noteSettingsSave',
  'unsettledSaves',
  'dropSettingsSave',
  'settleSettings',
  'startSettingsWait',
  'settingsNoticeTried',
  'untoldSettings',
  'dueSettings',
  'takeSettings',
  'unfinishedSettings',
  'finishSettings',
  'cancelSettingsForChat',
  'pruneSettings',
] as const;

export function harness() {
  const h = sqliteDo();
  const store = new TelegramStateStore(h.sql, h.tx);
  const settings = new SettingsChangeStore(h.sql, h.tx);
  const port: Record<string, unknown> = {};
  const add = (from: object, methods: readonly string[]) => {
    for (const m of methods) {
      const f = ((from as Record<string, unknown>)[m] as (...a: unknown[]) => unknown).bind(from);
      port[m] = async (...a: unknown[]) => f(...a);
    }
  };
  add(store, CHANNEL_METHODS);
  add(settings, SETTINGS_METHODS);
  return { db: h.db, store, settings, state: port as unknown as TelegramStatePort };
}
