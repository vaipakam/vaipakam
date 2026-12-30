import { describe, expect, it } from 'vitest';
import { buildAlertSettingsMessage, buildTelegramLinkMessage, buildTelegramStatusMessage, buildTelegramTestMessage, buildTelegramUnlinkMessage } from '@vaipakam/lib/alertsMessage';
import { alertBody, alertMessage, alertRoute, bandsProblem, parseBand, parsePushStatus, readAlertAnswer } from './alerts';
import { parseKnown, readKnown, recordAnswer, writeKnown } from './known';

const W = '0xAbCdEf0000000000000000000000000000000001' as const;
const SIG = '0x1234' as const;
const KEY = `0x${'ab'.repeat(32)}` as const;
const KH = `0x${'cd'.repeat(32)}`;

describe('alert messages and bodies', () => {
  it('signs the shared messages, byte for byte', () => {
    expect(alertMessage('link', W, 84532, 100, KH)).toBe(buildTelegramLinkMessage(W, 84532, 100, KH));
    expect(alertMessage('unlink', W, 84532, 100, KH)).toBe(buildTelegramUnlinkMessage(W, 84532, 100, KH));
    expect(alertMessage('test-alert', W, 84532, 100, KH)).toBe(buildTelegramTestMessage(W, 84532, 100, KH));
    expect(alertMessage('link-status', W, 84532, 100, KH)).toBe(buildTelegramStatusMessage(W, 84532, 100, KH));
    const save = { dueDateReminders: false } as const;
    expect(alertMessage({ save }, W, 84532, 100, KH)).toBe(buildAlertSettingsMessage(W, 84532, save, 100, KH));
  });

  it('routes each action', () => {
    expect(alertRoute('link')).toEqual({ method: 'POST', path: '/link/telegram' });
    expect(alertRoute('unlink')).toEqual({ method: 'POST', path: '/unlink/telegram' });
    expect(alertRoute('test-alert')).toEqual({ method: 'POST', path: '/telegram/test' });
    expect(alertRoute('link-status')).toEqual({ method: 'POST', path: '/telegram/status' });
    expect(alertRoute({ save: {} })).toEqual({ method: 'PUT', path: '/thresholds' });
  });

  it('sends only what a save changes', () => {
    expect(alertBody('link', W, 1, 2, SIG, KEY)).toEqual({ wallet: W, chain_id: 1, issuedAt: 2, signature: SIG, requestKey: KEY });
    expect(alertBody({ save: { dueDateReminders: false } }, W, 1, 2, SIG, KEY)).toEqual({ wallet: W, chain_id: 1, issuedAt: 2, signature: SIG, requestKey: KEY, notify_maturity_approaching: false });
    // #3434 — the outflow choice: the default goes as null, the others as booleans.
    expect(alertBody({ save: { vaultOutflowAlerts: 'default' } }, W, 1, 2, SIG, KEY)).toMatchObject({ notify_vault_outflow: null });
    expect(alertBody({ save: { vaultOutflowAlerts: 'on' } }, W, 1, 2, SIG, KEY)).toMatchObject({ notify_vault_outflow: true });
    expect(alertBody({ save: { vaultOutflowAlerts: 'off' } }, W, 1, 2, SIG, KEY)).toMatchObject({ notify_vault_outflow: false });
    expect(alertBody({ save: { dueDateReminders: true } }, W, 1, 2, SIG, KEY)).not.toHaveProperty('notify_vault_outflow');
    expect(alertBody({ save: { pushAlerts: true } }, W, 1, 2, SIG, KEY)).toEqual({ wallet: W, chain_id: 1, issuedAt: 2, signature: SIG, requestKey: KEY, push_channel: 'subscribed' });
    expect(alertBody({ save: { bands: { warnHf: 1.6, alertHf: 1.3, criticalHf: 1.1 } } }, W, 1, 2, SIG, KEY)).toEqual({
      wallet: W,
      chain_id: 1,
      issuedAt: 2,
      signature: SIG,
      requestKey: KEY,
      warn_hf: 1.6,
      alert_hf: 1.3,
      critical_hf: 1.1,
    });
  });
});

describe('bands', () => {
  it('reads plain decimals only', () => {
    expect(parseBand(' 1.5 ')).toBe(1.5);
    expect(parseBand('1.0500')).toBe(1.05);
    expect(parseBand('1e1')).toBeNaN();
    expect(parseBand('')).toBeNaN();
    expect(parseBand('-1')).toBeNaN();
  });
  it('refuses what the service refuses', () => {
    expect(bandsProblem({ warnHf: 1.5, alertHf: 1.2, criticalHf: 1.05 })).toBeNull();
    expect(bandsProblem({ warnHf: Number.NaN, alertHf: 1.2, criticalHf: 1.05 })).toBe('not-numbers');
    expect(bandsProblem({ warnHf: 1.2, alertHf: 1.2, criticalHf: 1.05 })).toBe('order');
    expect(bandsProblem({ warnHf: 1.5, alertHf: 1.2, criticalHf: 1 })).toBe('floor');
  });
});

describe('push status', () => {
  const channel = '0x00000000000000000000000000000000000000aa';
  it('reads the two shapes strictly', () => {
    expect(parsePushStatus({ available: true, channel, scope: 'service', billedChainIds: [] })).toEqual({ kind: 'available', channel, scope: 'service', billedChainIds: [] });
    expect(parsePushStatus({ available: false, reason: 'signer-unset', rail: 'keeper', scope: 'service', billedChainIds: [84532] })).toEqual({
      kind: 'unavailable',
      reason: 'signer-unset',
      rail: 'keeper',
      scope: 'service',
      billedChainIds: [84532],
    });
    expect(parsePushStatus({ available: false, reason: 'x', scope: 'agent', billedChainIds: [] })).toMatchObject({ rail: null });
  });
  it('never reads an odd answer as available', () => {
    expect(parsePushStatus(null)).toBeNull();
    expect(parsePushStatus({ available: true, channel: 'nope', scope: 'service', billedChainIds: [] })).toBeNull();
    expect(parsePushStatus({ available: true, channel, scope: 'all', billedChainIds: [] })).toBeNull();
    expect(parsePushStatus({ available: true, channel, scope: 'service' })).toBeNull();
    expect(parsePushStatus({ available: false, reason: 'x', rail: 'other', scope: 'agent', billedChainIds: [] })).toBeNull();
    expect(parsePushStatus({ available: 'yes', channel, scope: 'service', billedChainIds: [] })).toBeNull();
  });
});

describe('answers', () => {
  it('reads a link code and only a real bot link', () => {
    expect(readAlertAnswer('link', 200, { ok: true, code: 'ABCD2345', bot_url: 'https://t.me/vaipakam_bot?start=ABCD2345' })).toEqual({
      ok: true,
      action: 'link',
      code: 'ABCD2345',
      botUrl: 'https://t.me/vaipakam_bot?start=ABCD2345',
    });
    expect(readAlertAnswer('link', 200, { ok: true, code: 'ABCD2345', bot_url: 'https://evil.example/x' })).toMatchObject({ botUrl: null });
    expect(readAlertAnswer('link', 200, { ok: true })).toEqual({ ok: false, problem: 'other', status: 200 });
  });
  it('reads an unlink’s scope and pending networks', () => {
    expect(
      readAlertAnswer('unlink', 200, {
        ok: true,
        scope: 'chain',
        pending: [{ chain_id: 84532, effective_at: 1_800_000_000 }, { chain_id: 97, effective_at: null }, 84532, { chain_id: 'x', effective_at: 1 }],
      }),
    ).toEqual({
      ok: true,
      action: 'unlink',
      scope: 'chain',
      pending: [
        { chainId: 84532, effectiveAt: 1_800_000_000 },
        { chainId: 97, effectiveAt: null },
      ],
    });
    expect(readAlertAnswer('unlink', 200, { ok: true })).toEqual({ ok: false, problem: 'other', status: 200 });
  });
  it('reads a save’s push outcome, older services as stored', () => {
    expect(readAlertAnswer({ save: { pushAlerts: true } }, 200, { ok: true, push: 'kept' })).toEqual({ ok: true, action: 'save', push: 'kept', waiting: null });
    expect(readAlertAnswer({ save: { pushAlerts: true } }, 200, { ok: true })).toEqual({ ok: true, action: 'save', push: 'stored', waiting: null });
    expect(readAlertAnswer({ save: { dueDateReminders: true } }, 200, { ok: true })).toEqual({ ok: true, action: 'save', push: 'not-requested', waiting: null });
  });
  it('names each refusal', () => {
    const cases: [Parameters<typeof readAlertAnswer>[0], number, Record<string, unknown> | null, string][] = [
      ['link', 409, { error: 'request-already-used' }, 'used'],
      ['unlink', 409, { error: 'request-superseded' }, 'superseded'],
      [{ save: {} }, 503, { error: 'order-unavailable' }, 'storage-pending'],
      [{ save: { pushAlerts: true } }, 409, { error: 'push-unavailable' }, 'push-unavailable'],
      ['link', 503, { error: 'verification-unavailable' }, 'verify-down'],
      [{ save: {} }, 503, { error: 'optout-unavailable' }, 'storage-pending'],
      ['unlink', 503, { error: 'protection-unknown' }, 'protection-unknown'],
      ['test-alert', 503, { error: 'bot-not-configured' }, 'bot-off'],
      ['test-alert', 404, { error: 'not-linked' }, 'not-linked'],
      ['test-alert', 429, { error: 'test-alert-cooldown' }, 'cooldown'],
      ['test-alert', 429, { error: 'rate-limited' }, 'busy'],
      ['link', 429, { error: 'rate-limited' }, 'busy'],
      ['test-alert', 502, { error: 'send-failed' }, 'send-failed'],
      [{ save: {} }, 400, { error: 'chain-not-configured' }, 'chain-not-watched'],
      ['link', 401, { error: 'verification_failed' }, 'refused'],
      ['link', 400, { error: 'verification_failed' }, 'refused'],
      ['test-alert', 404, null, 'other'],
      ['link', 500, null, 'other'],
    ];
    for (const [action, status, data, problem] of cases) expect(readAlertAnswer(action, status, data)).toEqual({ ok: false, problem, status });
  });
});

describe('the link status read (#3573)', () => {
  const ok = (over: Record<string, unknown>) => ({ ok: true, chain_id: 84532, linked: true, linked_at: 5, pending: null, ...over });
  it('reads a link, none, and a waiting removal or chat move', () => {
    expect(readAlertAnswer('link-status', 200, ok({}))).toEqual({ ok: true, action: 'link-status', chainId: 84532, linked: true, linkedAt: 5, pending: null });
    expect(readAlertAnswer('link-status', 200, ok({ linked: false, linked_at: null }))).toEqual({ ok: true, action: 'link-status', chainId: 84532, linked: false });
    expect(readAlertAnswer('link-status', 200, ok({ pending: { kind: 'unlink', delay_seconds: 60, requested_at: 1, effective_at: null } }))).toMatchObject({
      pending: { kind: 'unlink', effectiveAt: null },
    });
    expect(readAlertAnswer('link-status', 200, ok({ pending: { kind: 'replace', effective_at: 1_800_000_000 } }))).toMatchObject({
      pending: { kind: 'replace', effectiveAt: 1_800_000_000 },
    });
  });
  it('never reads an odd answer as a status', () => {
    for (const bad of [ok({ linked: 'yes' }), ok({ chain_id: 'x' }), ok({ pending: { kind: 'move', effective_at: null } }), ok({ pending: { kind: 'unlink', effective_at: 'soon' } }), ok({ linked: false, pending: { kind: 'unlink', effective_at: null } }), { ...ok({}), ok: false }]) {
      expect(readAlertAnswer('link-status', 200, bad)).toEqual({ ok: false, problem: 'other', status: 200 });
    }
    expect(readAlertAnswer('link-status', 503, { error: 'status-unavailable' })).toEqual({ ok: false, problem: 'status-unavailable', status: 503 });
    expect(readAlertAnswer('link-status', 409, { error: 'request-already-used' })).toEqual({ ok: false, problem: 'used', status: 409 });
  });
  it("replaces this network's hold with the service's answer, and leaves other networks'", () => {
    const w = '0x00000000000000000000000000000000000000b1' as const;
    recordAnswer(84532, w, 'unlink', { ok: true, action: 'unlink', scope: 'chain', pending: [{ chainId: 84532, effectiveAt: null }] }, 1);
    writeKnown(421614, w, { held: { at: 1, pending: [{ chainId: 421614, effectiveAt: 9 }] } });
    recordAnswer(84532, w, 'link-status', { ok: true, action: 'link-status', chainId: 84532, linked: true, linkedAt: 1, pending: { kind: 'unlink', effectiveAt: 500 } }, 2);
    expect(readKnown(84532, w).held).toEqual({ at: 2, pending: [{ chainId: 84532, effectiveAt: 500 }] });
    // No removal waiting any more: the hold here is gone. A chat move holds nothing.
    recordAnswer(84532, w, 'link-status', { ok: true, action: 'link-status', chainId: 84532, linked: true, linkedAt: 1, pending: { kind: 'replace', effectiveAt: 600 } }, 3);
    expect(readKnown(84532, w).held).toEqual({ at: 3, pending: [] });
    expect(readKnown(421614, w).held).toEqual({ at: 1, pending: [{ chainId: 421614, effectiveAt: 9 }] });
    // An answer about another network changes nothing here.
    recordAnswer(84532, w, 'link-status', { ok: true, action: 'link-status', chainId: 1, linked: false }, 4);
    expect(readKnown(84532, w).held?.at).toBe(3);
  });
});

describe('a save that waits under protected mode', () => {
  it('is ended without naming a value, and the record becomes what the service holds', () => {
    const w = '0x00000000000000000000000000000000000000ce' as const;
    const action = { save: { keepWaiting: true as const } };
    expect(alertBody(action, w, 1, 2, SIG, KEY)).toEqual({ wallet: w, chain_id: 1, issuedAt: 2, signature: SIG, requestKey: KEY, keep_waiting: true });
    const in_force = { warn_hf: 1.8, alert_hf: 1.4, critical_hf: 1.1, notify_maturity_approaching: true, notify_vault_outflow: false, push_channel: 'subscribed' };
    recordAnswer(84532, w, action, readAlertAnswer(action, 200, { ok: true, push: 'not-requested', saved: [], waiting: null, in_force }), 7);
    expect(readKnown(84532, w)).toEqual({
      waiting: null,
      bands: { warnHf: 1.8, alertHf: 1.4, criticalHf: 1.1, at: 7 },
      dueDate: { on: true, at: 7 },
      outflow: { choice: 'off', at: 7 },
      push: { at: 7, outcome: 'stored' },
    });
    recordAnswer(84532, w, action, readAlertAnswer(action, 200, { ok: true, push: 'not-requested', saved: [], waiting: null, in_force: { ...in_force, push_channel: null } }), 8);
    expect(readKnown(84532, w).push).toBeUndefined();
  });
  it('is read with its parts and time, and only the rest is recorded as saved', () => {
    const w = '0x00000000000000000000000000000000000000b2' as const;
    const action = { save: { dueDateReminders: false, vaultOutflowAlerts: 'on' as const } };
    const answer = readAlertAnswer(action, 200, { ok: true, push: 'not-requested', saved: ['vault-outflow'], waiting: { fields: ['due-date-reminders'], effective_at: 900 } });
    const waiting = { parts: ['due-date-reminders'], effectiveAt: 900 };
    expect(answer).toEqual({ ok: true, action: 'save', push: 'not-requested', waiting });
    recordAnswer(84532, w, action, answer, 5);
    expect(readKnown(84532, w)).toMatchObject({ waiting, outflow: { choice: 'on', at: 5 } });
    expect(readKnown(84532, w).dueDate).toBeUndefined();
    expect(parseKnown(JSON.parse(JSON.stringify(readKnown(84532, w))))).toMatchObject({ state: 'ok', known: { waiting }, dropped: [] });
    // A later answer that names no wait clears it.
    recordAnswer(84532, w, { save: { dueDateReminders: true } }, { ok: true, action: 'save', push: 'not-requested', waiting: null }, 6);
    expect(readKnown(84532, w)).toMatchObject({ waiting: null, dueDate: { on: true, at: 6 } });
  });

  it('records each health level on its own: a raised one at once, a lowered one not yet', () => {
    const w = '0x00000000000000000000000000000000000000b3' as const;
    const save = (warnHf: number, alertHf: number, at: number, waits: boolean) =>
      recordAnswer(84532, w, { save: { bands: { warnHf, alertHf, criticalHf: 1.05 } } }, { ok: true, action: 'save', push: 'not-requested', waiting: waits ? { parts: ['health-levels'], effectiveAt: 900 } : null }, at);
    save(1.3, 1.25, 1, true); // nothing known from before
    expect(readKnown(84532, w).bands).toBeUndefined();
    save(1.5, 1.2, 2, false);
    save(1.3, 1.25, 3, true);
    expect(readKnown(84532, w).bands).toEqual({ warnHf: 1.5, alertHf: 1.25, criticalHf: 1.05, at: 3 });
  });
});

describe('what this browser knows', () => {
  function memory() {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  }
  it('keeps one record per network and wallet, merged', () => {
    const s = memory();
    writeKnown(84532, W, { dueDate: { on: false, at: 5 } }, s);
    writeKnown(84532, W.toLowerCase() as `0x${string}`, { telegram: { state: 'confirmed', at: 6 } }, s);
    expect(readKnown(84532, W, s)).toEqual({ dueDate: { on: false, at: 5 }, telegram: { state: 'confirmed', at: 6 } });
    expect(readKnown(97, W, s)).toEqual({});
  });
  it('drops a field it cannot read', () => {
    expect(parseKnown({ telegram: { state: 'linked', at: 1 }, push: { at: 2, outcome: 'stored' }, bands: { warnHf: 'x' } })).toEqual({ state: 'ok', known: { push: { at: 2, outcome: 'stored' } }, dropped: ['telegram', 'bands'] });
    expect(parseKnown('nope')).toEqual({ state: 'unreadable' });
    const unlinked = { state: 'unlinked', at: 3, scope: 'chain' };
    const held = { at: 3, pending: [{ chainId: 84532, effectiveAt: null }, { chainId: 421614, effectiveAt: 1_800_000_000 }] };
    expect(parseKnown({ telegram: unlinked, held })).toEqual({ state: 'ok', known: { telegram: unlinked, held }, dropped: [] });
    // A malformed hold is dropped on its own; the link state stays.
    expect(parseKnown({ telegram: unlinked, held: { ...held, pending: [84532] } })).toEqual({ state: 'ok', known: { telegram: unlinked }, dropped: ['held'] });
    expect(parseKnown({ held: { pending: [] } })).toEqual({ state: 'ok', known: {}, dropped: ['held'] });
  });
  it('keeps a hold when a code or a test alert is recorded later', () => {
    const s = memory();
    const held = { at: 3, pending: [{ chainId: 421614, effectiveAt: null }] };
    writeKnown(84532, W, { telegram: { state: 'unlinked', at: 3, scope: 'wallet' }, held }, s);
    writeKnown(84532, W, { telegram: { state: 'code', at: 4, expiresAt: 604 } }, s);
    writeKnown(84532, W, { telegram: { state: 'confirmed', at: 5 } }, s);
    expect(readKnown(84532, W, s)).toEqual({ telegram: { state: 'confirmed', at: 5 }, held });
  });
  it('works with no storage, and keeps what this visit did when storage refuses', () => {
    const none = '0x00000000000000000000000000000000000000a1' as const;
    expect(readKnown(1, none, null)).toEqual({});
    writeKnown(1, none, { dueDate: { on: false, at: 1 } }, null);
    // A later change merges into what this visit did, not into nothing.
    expect(writeKnown(1, none, { bands: { warnHf: 1.5, alertHf: 1.2, criticalHf: 1.05, at: 2 } }, null)).toEqual({
      dueDate: { on: false, at: 1 },
      bands: { warnHf: 1.5, alertHf: 1.2, criticalHf: 1.05, at: 2 },
    });
    // Storage holding an older copy, then refusing writes: the visit's own record wins.
    const w = '0x00000000000000000000000000000000000000a2' as const;
    const old = memory();
    writeKnown(84532, w, { dueDate: { on: true, at: 1 } }, old);
    const full = { getItem: old.getItem, setItem: () => { throw new Error('quota'); } };
    writeKnown(84532, w, { dueDate: { on: false, at: 2 } }, full);
    writeKnown(84532, w, { push: { at: 3, outcome: 'stored' } }, full);
    expect(readKnown(84532, w, full)).toEqual({ dueDate: { on: false, at: 2 }, push: { at: 3, outcome: 'stored' } });
    // Once a write reaches storage again, storage is the record.
    writeKnown(84532, w, {}, old);
    expect(readKnown(84532, w, old)).toEqual({ dueDate: { on: false, at: 2 }, push: { at: 3, outcome: 'stored' } });
  });
});

describe('issuedAt', () => {
  it('never repeats a second, so a quick second request is not a repeat', async () => {
    const { nextIssuedAt } = await import('./useAlertAction');
    const a = nextIssuedAt(1_000_000_000_000);
    const b = nextIssuedAt(1_000_000_000_500);
    const c = nextIssuedAt(1_000_000_010_000);
    expect(b).toBe(a + 1);
    expect(c).toBe(1_000_000_010);
  });
  it('carries the last second across a reload through storage', async () => {
    const { nextIssuedAt } = await import('./useAlertAction');
    const m = new Map<string, string>([['alpha05.alerts.lastIssuedAt', '1500000100']]);
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(nextIssuedAt(1_500_000_000_000, store)).toBe(1_500_000_101);
    expect(m.get('alpha05.alerts.lastIssuedAt')).toBe('1500000101');
  });
  it('drops a count left far ahead by a clock that was fast, so requests work again once it is corrected', async () => {
    const { nextIssuedAt } = await import('./useAlertAction');
    const m = new Map<string, string>([['alpha05.alerts.lastIssuedAt', '1600003600']]);
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    // The fast clock's own count is an hour ahead of the corrected clock.
    nextIssuedAt(1_600_003_600_000, store);
    expect(nextIssuedAt(1_600_000_000_000, store)).toBe(1_600_000_000);
    expect(nextIssuedAt(1_600_000_000_000, store)).toBe(1_600_000_001);
  });
});
