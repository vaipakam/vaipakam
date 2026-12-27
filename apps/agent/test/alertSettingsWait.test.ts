/**
 * Saving alert settings on a protected account: the part that lessens the
 * owner's alerts waits, is told, and can be cancelled; the rest is saved at
 * once. Driven over the real stores and the shared migrations.
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelFromChat, NOTICE_RETRY_SECONDS, type SendOutcome } from '../src/alertChannelFlow';
import { applyDueSettingsChanges, saveAlertSettings, type SettingsDeps } from '../src/alertSettingsFlow';
import { lessens, partsOf, type StoredAlertSettings } from '../src/alertLessening';
import { SUPPORTED_LOCALES, settingsCopy } from '../src/i18n';
import { harness } from './helpers/telegramPort';

const NOW = 1_800_000_000;
const DAY = 86_400;
const W = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const CHAIN = 84532;

const MIGRATIONS = [
  '0001_init.sql',
  '0002_user_locale.sql',
  '0027_notify_maturity_opt_in.sql',
  '0034_test_alert_cooldown.sql',
  '0116_settings_issued_at.sql',
  '0148_owner_outflow_and_delegation_alerts.sql',
];

/** The slice of D1 the flow uses, over SQLite. `fail` breaks the next write. */
function sqliteD1() {
  const db = new DatabaseSync(':memory:');
  for (const name of MIGRATIONS) db.exec(readFileSync(new URL(`../../indexer/migrations/${name}`, import.meta.url), 'utf8'));
  const knobs = { failWrites: false, beforeWrite: null as (() => void) | null };
  const d1 = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) {
          args = a;
          return stmt;
        },
        async run() {
          if (knobs.failWrites) throw new Error('D1 down');
          const hook = knobs.beforeWrite;
          knobs.beforeWrite = null;
          hook?.();
          const r = db.prepare(sql).run(...(args as never[]));
          return { meta: { changes: Number(r.changes) } };
        },
        async first() {
          return db.prepare(sql).get(...(args as never[])) ?? null;
        },
      };
      return stmt;
    },
  };
  return { db, d1: d1 as unknown as D1Database, knobs };
}

interface Options {
  protection?: { enabled: boolean; delaySeconds: number } | null;
  chat?: boolean;
  push?: 'accepted' | 'failed' | 'none';
  outcome?: SendOutcome;
}

function setup({ protection = { enabled: true, delaySeconds: 2 * DAY }, chat = true, push, outcome = 'accepted' }: Options = {}) {
  const h = harness();
  const d = sqliteD1();
  if (chat) h.store.commit(W, CHAIN, h.store.linkedRows(W, CHAIN), [{ op: 'link', chainId: CHAIN, chatId: '42' }], 0);
  const sent: string[] = [];
  const pushed: { title: string; body: string }[] = [];
  const answer = { outcome };
  const deps = (now = NOW): SettingsDeps => ({
    state: h.state,
    locales: async (pairs) => pairs.map(() => 'en'),
    read: async () => protection,
    now,
    db: d.d1,
    send: async (_chat, text) => {
      sent.push(text);
      return answer.outcome;
    },
    ...(push
      ? {
          push: async (_w, _c, text) => {
            pushed.push(text('en'));
            return push;
          },
        }
      : {}),
  });
  /** The stored settings. */
  const row = () =>
    d.db
      .prepare(
        `SELECT warn_hf AS warn, alert_hf AS alert, critical_hf AS critical, notify_maturity_approaching AS due,
                notify_vault_outflow AS outflow, push_channel AS push, settings_issued_at AS at FROM user_thresholds`,
      )
      .get() as Record<string, unknown> | undefined;
  const save = (fields: Record<string, unknown>, at: number, now = NOW) =>
    saveAlertSettings(deps(now), { wallet: W, chain_id: CHAIN, ...fields, issued_at: at });
  return { ...h, ...d, sent, pushed, deps, row, save, answer };
}

const STORED: StoredAlertSettings = {
  warn_hf: 1.5,
  alert_hf: 1.2,
  critical_hf: 1.05,
  push_channel: null,
  notify_maturity_approaching: true,
  notify_vault_outflow: null,
};

afterEach(() => vi.restoreAllMocks());

describe('lessens', () => {
  const by = (asked: Record<string, never> | Record<string, unknown>, over: Partial<StoredAlertSettings> = {}, on = true) =>
    Object.keys(lessens({ ...STORED, ...over }, asked as never, on));
  it('names each field that makes fewer alerts', () => {
    expect(by({ notify_vault_outflow: false })).toEqual(['notify_vault_outflow']);
    expect(by({ notify_vault_outflow: false }, { notify_vault_outflow: true })).toEqual(['notify_vault_outflow']);
    expect(by({ warn_hf: 1.4, alert_hf: 1.2, critical_hf: 1.06 })).toEqual(['warn_hf']);
    expect(by({ notify_maturity_approaching: false })).toEqual(['notify_maturity_approaching']);
    expect(by({ push_channel: null }, { push_channel: 'subscribed' })).toEqual(['push_channel']);
  });
  it('names none that keeps or adds alerts', () => {
    expect(by({ notify_vault_outflow: true, warn_hf: 1.6, alert_hf: 1.2, critical_hf: 1.05, notify_maturity_approaching: true, push_channel: 'subscribed' })).toEqual([]);
    expect(by({ notify_vault_outflow: false }, { notify_vault_outflow: false })).toEqual([]);
    expect(by({ notify_maturity_approaching: false }, { notify_maturity_approaching: false })).toEqual([]);
    expect(by({ notify_vault_outflow: undefined, locale: 'ta', wallet: W, chain_id: 1, issued_at: 1 })).toEqual([]);
  });
  it('reads the default as on only while protected mode is on', () => {
    expect(by({ notify_vault_outflow: null }, { notify_vault_outflow: true }, true)).toEqual([]);
    expect(by({ notify_vault_outflow: null }, { notify_vault_outflow: true }, false)).toEqual(['notify_vault_outflow']);
  });
  it('counts a field it does not know, and a level that is no number, as lessening', () => {
    expect(by({ notify_new_thing: true })).toEqual(['notify_new_thing']);
    expect(by({ toString: true })).toEqual(['toString']);
    expect(by({ warn_hf: Number.NaN })).toEqual(['warn_hf']);
    expect(partsOf({ notify_new_thing: true })).toBeNull();
  });
});

describe('saveAlertSettings on a protected account', () => {
  it('holds an outflow opt-out until its wait ends, then writes it and tells the chat', async () => {
    const s = setup();
    expect(await s.save({ notify_vault_outflow: false }, 100)).toEqual({
      kind: 'saved',
      saved: [],
      waiting: { fields: ['vault-outflow'], effective_at: NOW + 2 * DAY },
    });
    expect(s.row()!.outflow).toBeNull();
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toContain('CANCEL');
    expect(await applyDueSettingsChanges(s.deps(NOW + 2 * DAY - 1))).toBe(0);
    expect(s.row()!.outflow).toBeNull();
    expect(await applyDueSettingsChanges(s.deps(NOW + 2 * DAY))).toBe(1);
    expect(s.row()).toMatchObject({ outflow: 0, due: 1, warn: 1.5, at: 100 });
    expect(s.sent).toHaveLength(2);
    expect(s.sent[1]).toContain('As requested');
    expect(await applyDueSettingsChanges(s.deps(NOW + 3 * DAY))).toBe(0);
  });

  it('keeps the alerts on after CANCEL from the linked chat, and only from it', async () => {
    const s = setup();
    await s.save({ notify_vault_outflow: false }, 100);
    expect(await cancelFromChat(s.deps(), '43', true)).toBe(0);
    expect(await cancelFromChat(s.deps(), '42', false)).toBe(0);
    expect(await cancelFromChat(s.deps(), '42', true)).toBe(1);
    expect(s.sent.at(-1)).toContain('stay as they were');
    expect(await applyDueSettingsChanges(s.deps(NOW + 9 * DAY))).toBe(0);
    expect(s.row()!.outflow).toBeNull();
  });

  it('saves what strengthens at once while a lower level of the same save waits', async () => {
    const s = setup();
    await s.save({ notify_maturity_approaching: true, warn_hf: 1.5, alert_hf: 1.2, critical_hf: 1.05 }, 90);
    const out = await s.save({ warn_hf: 1.3, alert_hf: 1.25, critical_hf: 1.05, notify_vault_outflow: true }, 100);
    expect(out).toMatchObject({ saved: ['health-levels', 'vault-outflow'], waiting: { fields: ['health-levels'] } });
    expect(s.row()).toMatchObject({ warn: 1.5, alert: 1.25, outflow: 1 });
    await applyDueSettingsChanges(s.deps(NOW + 2 * DAY));
    expect(s.row()).toMatchObject({ warn: 1.3, alert: 1.25, critical: 1.05, outflow: 1 });
  });

  it('writes nothing when the protection status cannot be read', async () => {
    const s = setup({ protection: null });
    expect(await s.save({ notify_vault_outflow: false, notify_maturity_approaching: true }, 100)).toEqual({ kind: 'unknown' });
    expect(s.row()).toBeUndefined();
    expect(s.sent).toEqual([]);
    // A save that lessens nothing needs no answer from the chain.
    expect(await s.save({ notify_vault_outflow: true }, 101)).toMatchObject({ kind: 'saved', waiting: null });
  });

  it('ends every wait for a caller that knows no setting, and says what is stored', async () => {
    const s = setup();
    await s.save({ warn_hf: 1.8, alert_hf: 1.4, critical_hf: 1.1 }, 90);
    const lowered = { warn_hf: 1.3, alert_hf: 1.2, critical_hf: 1.05 };
    expect(await s.save({ ...lowered, notify_maturity_approaching: false, notify_vault_outflow: false }, 100)).toMatchObject({
      waiting: { fields: ['due-date-reminders', 'health-levels', 'vault-outflow'] },
    });
    expect(await s.save({ keep_waiting: true }, 200, NOW + DAY)).toEqual({
      kind: 'saved',
      saved: [],
      waiting: null,
      inForce: { warn_hf: 1.8, alert_hf: 1.4, critical_hf: 1.1, push_channel: null, notify_maturity_approaching: true, notify_vault_outflow: null },
    });
    expect(await applyDueSettingsChanges(s.deps(NOW + 9 * DAY))).toBe(0);
    expect(s.row()).toMatchObject({ warn: 1.8, alert: 1.4, critical: 1.1, due: 1, outflow: null, at: 200 });
  });

  it('keeps the settings although the wait was not ended with the save', async () => {
    const s = setup();
    await s.save({ notify_vault_outflow: false }, 100);
    const settle = vi.spyOn(s.state, 'settleSettings').mockRejectedValueOnce(new Error('lost'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await s.save({ keep_waiting: true }, 200)).toMatchObject({ kind: 'saved', waiting: null });
    expect(settle).toHaveBeenCalled();
    expect(await applyDueSettingsChanges(s.deps(NOW + 9 * DAY))).toBe(0);
    expect(s.row()).toMatchObject({ outflow: null, at: 200 });
    expect(await s.state.dueSettings(NOW + 99 * DAY, 9)).toEqual([]);
  });

  it('ends the wait when a later save strengthens the same setting', async () => {
    const s = setup();
    await s.save({ notify_vault_outflow: false, notify_maturity_approaching: false }, 100);
    const out = await s.save({ notify_vault_outflow: true }, 200, NOW + DAY);
    // The other part keeps waiting as it was.
    expect(out).toMatchObject({ saved: ['vault-outflow'], waiting: { fields: ['due-date-reminders'], effective_at: NOW + 2 * DAY } });
    await applyDueSettingsChanges(s.deps(NOW + 2 * DAY));
    expect(s.row()).toMatchObject({ outflow: 1, due: 0, at: 200 });
  });

  it('keeps the wait of the same ask, and starts a new one for a different ask', async () => {
    const s = setup();
    const levels = (warn: number) => ({ warn_hf: warn, alert_hf: 1.2, critical_hf: 1.05 });
    await s.save(levels(1.4), 100);
    expect(await s.save(levels(1.4), 200, NOW + DAY)).toMatchObject({ waiting: { effective_at: NOW + 2 * DAY } });
    expect(s.sent).toHaveLength(1);
    expect(await s.save(levels(1.3), 300, NOW + DAY)).toMatchObject({ waiting: { effective_at: NOW + 3 * DAY } });
    expect(s.sent).toHaveLength(2);
  });

  it('refuses a save signed before the stored one, whatever it asks', async () => {
    const s = setup();
    await s.save({ notify_vault_outflow: true }, 200);
    expect(await s.save({ notify_vault_outflow: false }, 100)).toEqual({ kind: 'superseded' });
    expect(await applyDueSettingsChanges(s.deps(NOW + 9 * DAY))).toBe(0);
    expect(s.row()!.outflow).toBe(1);
  });

  it('never lets an older save settle over a newer one', async () => {
    const s = setup();
    expect(s.settings.settleSettings(W, CHAIN, 200, ['notify_vault_outflow'], {}, 0, NOW, {})).toMatchObject({ kind: 'settled', pending: null });
    expect(s.settings.settleSettings(W, CHAIN, 100, ['notify_vault_outflow'], { notify_vault_outflow: false }, DAY, NOW, {})).toEqual({ kind: 'superseded' });
  });

  it('decides again when another save lands between its read and its write', async () => {
    const s = setup();
    await s.save({ notify_maturity_approaching: true }, 100);
    // Read as "never" stored, the ask for "never" would not lessen; by the
    // time it is written another save has switched the alerts on.
    s.db.exec(`UPDATE user_thresholds SET notify_vault_outflow = 0`);
    s.knobs.beforeWrite = () => s.db.exec(`UPDATE user_thresholds SET notify_vault_outflow = 1, settings_issued_at = 150`);
    expect(await s.save({ notify_vault_outflow: false }, 200)).toMatchObject({ waiting: { fields: ['vault-outflow'] } });
    expect(s.row()!.outflow).toBe(1);
  });

  it('starts the wait only once the chat accepted the notice', async () => {
    const s = setup({ outcome: 'transient' });
    expect(await s.save({ notify_vault_outflow: false }, 100)).toMatchObject({ waiting: { effective_at: null } });
    expect(await applyDueSettingsChanges(s.deps(NOW + 9 * DAY))).toBe(0);
    s.answer.outcome = 'accepted';
    const told = NOW + 9 * DAY + NOTICE_RETRY_SECONDS;
    expect(await applyDueSettingsChanges(s.deps(told))).toBe(0);
    expect(await applyDueSettingsChanges(s.deps(told + 2 * DAY))).toBe(1);
  });

  it('tells an account without a chat by Push, and does not wait when neither can tell it', async () => {
    const s = setup({ chat: false, push: 'accepted' });
    await s.save({ push_channel: 'subscribed' }, 100);
    expect(await s.save({ notify_maturity_approaching: false }, 200)).toMatchObject({ waiting: { fields: ['due-date-reminders'], effective_at: NOW + 2 * DAY } });
    expect(s.pushed).toHaveLength(1);
    expect(s.pushed[0]!.body).toContain('lock the vault');
    const none = setup({ chat: false, push: 'none' });
    expect(await none.save({ notify_maturity_approaching: false }, 200)).toMatchObject({ saved: ['due-date-reminders'], waiting: null });
    expect(none.row()!.due).toBe(0);
  });

  it('keeps the alerts on when the write fails, and tells the owner again before trying it once more', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = setup();
    await s.save({ notify_vault_outflow: false }, 100);
    s.knobs.failWrites = true;
    expect(await applyDueSettingsChanges(s.deps(NOW + 2 * DAY))).toBe(0);
    s.knobs.failWrites = false;
    expect(await applyDueSettingsChanges(s.deps(NOW + 2 * DAY + 300))).toBe(0);
    expect(s.sent).toHaveLength(2);
    expect(await applyDueSettingsChanges(s.deps(NOW + 4 * DAY + 300))).toBe(1);
    expect(s.row()!.outflow).toBe(0);
  });

  it('finishes a change whose run ended between taking it and saying what came of it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const due = NOW + 2 * DAY;
    // Ended before the write: the owner is told again, and it is written after a new wait.
    const before = setup();
    await before.save({ notify_vault_outflow: false }, 100);
    const taken = before.settings.takeSettings(before.settings.dueSettings(due, 5)[0]!.id, due)!;
    expect(await applyDueSettingsChanges(before.deps(due + 60)), 'its run may still be at it').toBe(0);
    expect(before.sent).toHaveLength(1);
    expect(await applyDueSettingsChanges(before.deps(due + DAY))).toBe(0);
    expect(await applyDueSettingsChanges(before.deps(due + DAY + 300))).toBe(0);
    expect(before.sent).toHaveLength(2);
    expect(before.row()!.outflow).not.toBe(0);
    expect(await applyDueSettingsChanges(before.deps(due + 4 * DAY))).toBe(1);
    expect(before.row()!.outflow).toBe(0);
    before.settings.finishSettings(taken.id, 'again', due + 4 * DAY); // the lost run, late
    expect(before.settings.dueSettings(due + 99 * DAY, 5)).toEqual([]);

    // Ended after the write: it is told as done, not asked again.
    const after = setup();
    await after.save({ notify_vault_outflow: false }, 100);
    vi.spyOn(after.state, 'finishSettings').mockRejectedValueOnce(new Error('lost'));
    await expect(applyDueSettingsChanges(after.deps(due))).rejects.toThrow('lost');
    expect(after.row()!.outflow).toBe(0);
    expect(await applyDueSettingsChanges(after.deps(due + DAY))).toBe(1);
    expect(after.settings.unfinishedSettings(due + 99 * DAY, 5)).toEqual([]);

    // A later save decided the setting while it was taken.
    const later = setup();
    await later.save({ notify_vault_outflow: false }, 100);
    later.settings.takeSettings(later.settings.dueSettings(due, 5)[0]!.id, due);
    await later.save({ notify_vault_outflow: true }, 200);
    expect(await applyDueSettingsChanges(later.deps(due + DAY))).toBe(0);
    expect(later.settings.untoldSettings(due + DAY, 5)).toEqual([]);
    expect(later.row()!.outflow).toBe(1);
  });

  it('keeps what a save left alone of a change being written: it waits again, whichever ended first', async () => {
    const due = NOW + 2 * DAY;
    const other = { fields: ['vault-outflow'], effective_at: due + 2 * DAY };
    const written = async (s: ReturnType<typeof setup>) => {
      expect(s.row()).toMatchObject({ due: 1, outflow: null });
      expect(await applyDueSettingsChanges(s.deps(due + 2 * DAY))).toBe(1);
      expect(s.row()).toMatchObject({ due: 1, outflow: 0 });
    };
    // The run that took it ended before its write.
    const lost = setup();
    await lost.save({ notify_vault_outflow: false }, 100);
    lost.settings.takeSettings(lost.settings.dueSettings(due, 5)[0]!.id, due);
    expect(await lost.save({ notify_maturity_approaching: true }, 200, due)).toMatchObject({ waiting: other });
    expect(lost.sent).toHaveLength(2);
    await written(lost);

    // The save is stored first, the write is refused, and only then does the save settle.
    const refused = setup();
    await refused.save({ notify_vault_outflow: false }, 100);
    const settle = refused.state.settleSettings;
    vi.spyOn(refused.state, 'settleSettings').mockImplementationOnce(async (...args) => {
      expect(await applyDueSettingsChanges(refused.deps(due))).toBe(0);
      return settle(...args);
    });
    expect(await refused.save({ notify_maturity_approaching: true }, 200, due)).toMatchObject({ waiting: other });
    await written(refused);

    // Written already, only not recorded: nothing of it waits again.
    const done = setup();
    await done.save({ notify_vault_outflow: false }, 100);
    vi.spyOn(done.state, 'finishSettings').mockRejectedValueOnce(new Error('lost'));
    await expect(applyDueSettingsChanges(done.deps(due))).rejects.toThrow('lost');
    expect(await done.save({ notify_maturity_approaching: true }, 200, due)).toMatchObject({ waiting: null });
    expect(done.row()!.outflow).toBe(0);

    // A second lowering joins it, in one change with one new wait.
    const both = setup();
    await both.save({ notify_vault_outflow: false }, 100);
    both.settings.takeSettings(both.settings.dueSettings(due, 5)[0]!.id, due);
    expect(await both.save({ notify_maturity_approaching: false }, 200, due)).toMatchObject({
      waiting: { fields: ['due-date-reminders', 'vault-outflow'], effective_at: due + 2 * DAY },
    });
  });

  it('settles a stored save later when its settling failed, and keeps what it left waiting', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const due = NOW + 2 * DAY;
    const unsettled = async (over: Parameters<ReturnType<typeof setup>['save']>[0], at: number) => {
      const s = setup();
      await s.save({ notify_vault_outflow: false }, 100);
      vi.spyOn(s.state, 'settleSettings').mockRejectedValueOnce(new Error('lost'));
      expect(await s.save(over, 200, at)).toMatchObject({ kind: 'saved' });
      return s;
    };
    // The save left the waiting part alone: it is written when its wait ends.
    const kept = await unsettled({ notify_maturity_approaching: true }, NOW + DAY);
    expect(await applyDueSettingsChanges(kept.deps(NOW + DAY + 3600))).toBe(0);
    expect(await applyDueSettingsChanges(kept.deps(due))).toBe(1);
    expect(kept.row()).toMatchObject({ due: 1, outflow: 0 });
    expect(kept.sent).toHaveLength(2);

    // The wait ended first: the owner is told again and it waits anew.
    const late = await unsettled({ notify_maturity_approaching: true }, due - 60);
    expect(await applyDueSettingsChanges(late.deps(due))).toBe(0);
    expect(await applyDueSettingsChanges(late.deps(due + 3600))).toBe(0);
    expect(await applyDueSettingsChanges(late.deps(due + 3900))).toBe(0);
    expect(await applyDueSettingsChanges(late.deps(due + 3900 + 2 * DAY))).toBe(1);
    expect(late.row()!.outflow).toBe(0);

    // The save chose the waiting part itself: it is not undone.
    const chosen = await unsettled({ notify_vault_outflow: true }, NOW + DAY);
    expect(await applyDueSettingsChanges(chosen.deps(NOW + DAY + 3600))).toBe(0);
    expect(await applyDueSettingsChanges(chosen.deps(due + DAY))).toBe(0);
    expect(chosen.row()!.outflow).toBe(1);

    // A save nobody settled counts for the next one too.
    const under = await unsettled({ notify_vault_outflow: true }, NOW + DAY);
    expect(await under.save({ notify_maturity_approaching: true }, 300, NOW + DAY)).toMatchObject({ waiting: null });
    expect(under.settings.unsettledSaves(due, 5)).toEqual([]);

    // The next one unsettled as well: both count when they are settled later.
    const two = await unsettled({ notify_vault_outflow: true }, NOW + DAY);
    vi.spyOn(two.state, 'settleSettings').mockRejectedValueOnce(new Error('lost'));
    await two.save({ notify_maturity_approaching: true }, 300, NOW + DAY);
    expect(await applyDueSettingsChanges(two.deps(NOW + DAY + 3600))).toBe(0);
    expect(two.settings.unsettledSaves(due, 5)).toEqual([]);
    expect(await applyDueSettingsChanges(two.deps(due + DAY))).toBe(0);
    expect(two.row()!.outflow).toBe(1);
  });

  it('leaves an unfinished change to the save being stored over it', async () => {
    const due = NOW + 2 * DAY;
    const s = setup();
    await s.save({ notify_vault_outflow: false }, 100);
    s.settings.takeSettings(s.settings.dueSettings(due, 5)[0]!.id, due);
    // The scheduled step runs once the save is stored and before it is settled.
    const settle = s.state.settleSettings;
    vi.spyOn(s.state, 'settleSettings').mockImplementationOnce(async (...args) => {
      expect(await applyDueSettingsChanges(s.deps(due + 3600))).toBe(0);
      return settle(...args);
    });
    expect(await s.save({ notify_maturity_approaching: true }, 200, due + 3600)).toMatchObject({
      waiting: { fields: ['vault-outflow'], effective_at: due + 3600 + 2 * DAY },
    });
    expect(await applyDueSettingsChanges(s.deps(due + 3600 + 2 * DAY))).toBe(1);
    expect(s.row()!.outflow).toBe(0);
  });

  it('lets a save that was not stored, or whose waiting part was not recorded, change nothing that waits', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = setup();
    await s.save({ notify_vault_outflow: false }, 100);
    s.knobs.failWrites = true;
    await expect(s.save({ notify_vault_outflow: true }, 200)).rejects.toThrow('D1 down');
    s.knobs.failWrites = false;
    expect(await s.save({ notify_maturity_approaching: true }, 300)).toMatchObject({ waiting: { fields: ['vault-outflow'] } });
    vi.spyOn(s.state, 'settleSettings').mockRejectedValueOnce(new Error('lost'));
    await expect(s.save({ notify_vault_outflow: false }, 400)).rejects.toThrow('lost');
    expect(await applyDueSettingsChanges(s.deps(NOW + 3600))).toBe(0);
    expect(await applyDueSettingsChanges(s.deps(NOW + 2 * DAY))).toBe(1);
    expect(s.row()!.outflow).toBe(0);
  });

  it('stores nothing when the save cannot be noted, and forgets a noted one that was never stored', async () => {
    const s = setup();
    vi.spyOn(s.state, 'noteSettingsSave').mockRejectedValueOnce(new Error('down'));
    await expect(s.save({ notify_maturity_approaching: true }, 100)).rejects.toThrow('down');
    expect(s.row()).toBeFalsy();
    await s.save({ notify_vault_outflow: false }, 200);
    s.knobs.failWrites = true;
    await expect(s.save({ notify_vault_outflow: true }, 300)).rejects.toThrow('D1 down');
    s.knobs.failWrites = false;
    expect(await applyDueSettingsChanges(s.deps(NOW + 3600))).toBe(0);
    expect(s.settings.unsettledSaves(NOW + DAY, 5)).toEqual([]);
    expect(await applyDueSettingsChanges(s.deps(NOW + 2 * DAY))).toBe(1);
  });

  it('never writes a waiting field this version does not know', async () => {
    const s = setup();
    await s.save({ notify_maturity_approaching: true }, 100);
    const r = s.settings.settleSettings(W, CHAIN, 100, ['x'], { x: 1 }, 0, NOW, {});
    if (r.kind === 'settled') s.settings.startSettingsWait(r.pending!.id, NOW);
    expect(await applyDueSettingsChanges(s.deps(NOW + DAY))).toBe(0);
    expect(s.settings.dueSettings(NOW + DAY, 5)).toEqual([]);
  });
});

describe('saveAlertSettings on an open account', () => {
  it('saves everything at once and tells the linked chat once', async () => {
    const s = setup({ protection: { enabled: false, delaySeconds: 0 } });
    expect(await s.save({ notify_vault_outflow: false, notify_maturity_approaching: false }, 100)).toEqual({
      kind: 'saved',
      saved: ['due-date-reminders', 'vault-outflow'],
      waiting: null,
    });
    expect(s.row()).toMatchObject({ outflow: 0, due: 0 });
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toContain('someone may hold your wallet key');
    await s.save({ notify_vault_outflow: true }, 200);
    expect(s.sent).toHaveLength(1);
  });

  it('keeps the save when the chat cannot be told', async () => {
    const s = setup({ protection: { enabled: false, delaySeconds: 0 }, outcome: 'refused' });
    expect(await s.save({ notify_vault_outflow: false }, 100)).toMatchObject({ kind: 'saved', waiting: null });
    expect(s.row()!.outflow).toBe(0);
  });
});

describe('settingsCopy', () => {
  it('names the wallet, every part and the time in every language', () => {
    const parts = ['health-levels', 'due-date-reminders', 'vault-outflow', 'vault-outflow-default', 'push'] as const;
    for (const l of SUPPORTED_LOCALES) {
      const text = settingsCopy.pending(l, { walletShort: '0xaaaa…aaaa', chainId: CHAIN }, parts, 'WHEN');
      expect(text, l).toContain('0xaaaa…aaaa');
      expect(text, l).toContain('WHEN');
      expect(text, l).toContain('CANCEL');
      expect(text, l).not.toContain('undefined');
      expect(settingsCopy.pushPending(l, CHAIN, parts, 'WHEN').body, l).toContain('WHEN');
    }
  });
});
