/**
 * #4889 (Codex #4897) — the one Push sender for owner alerts sends
 * exactly what the one Push renderer wrote: its title, its body and its link
 * (none when the configured origin cannot be linked), and only to a wallet
 * opted in to Push on that chain.
 */
import { describe, expect, it, vi } from 'vitest';
import { parseAddressedAlert, renderPushAlert, type AddressedAlert } from '@vaipakam/lib/telegramAlerts/message';
import { alertContentProblems } from '@vaipakam/lib/telegramAlerts/contentRules';
import { ALERT_MARKERS } from '@vaipakam/lib/alertsMessage';
import { makeOwnerAlertPush, type OwnerPushNotice } from '../src/ownerAlertPush';

const WALLET = '0xAbC0000000000000000000000000000000000001';
const OTHER = '0x00000000000000000000000000000000000000Ff';
const ORIGIN = 'https://app.example';

function fakeDb(optedIn: boolean, locale: string | null = null) {
  const seen: unknown[][] = [];
  const db = {
    prepare: () => {
      const s = {
        bind: (...a: unknown[]) => {
          seen.push(a);
          return s;
        },
        first: async () => ({ push_channel: optedIn ? 'subscribed' : null, locale }),
      };
      return s;
    },
  } as unknown as D1Database;
  return { db, seen };
}

const alerts: AddressedAlert[] = [
  { kind: 'outflow', txHash: `0x${'ab'.repeat(32)}`, at: 1_800_000_000, items: [{ what: '1.5 USDC', to: OTHER, route: 'wallet', className: 'Owner', ref: 0 }], more: 0 },
  { kind: 'delegation', delegate: OTHER, previous: null },
  { kind: 'vaultCode', notice: 'proposed', change: 'current', version: 3, next: 3, runs: 2, pinned: 0, pinPending: false, pinDelay: 0, effectiveAt: 1_800_000_000 },
].map((alert) => parseAddressedAlert({ chainId: 84532, wallet: WALLET, alert })!);

describe('owner alert Push caller (#4889)', () => {
  it('parses every owner alert in the set', () => {
    for (const m of alerts) expect(m).not.toBeNull();
  });

  it('sends the renderer’s title, body and link, which keep the content rules', async () => {
    for (const m of alerts) {
      const sent: OwnerPushNotice[] = [];
      const push = makeOwnerAlertPush({
        db: fakeDb(true).db,
        appOrigin: ORIGIN, meant: true,
        chainName: () => 'Base Sepolia',
        send: async (n) => {
          sent.push(n);
          return 'accepted';
        },
      });
      expect(await push(WALLET, m)).toBe('sent');
      const want = renderPushAlert(m, { locale: null, chainName: 'Base Sepolia', appOrigin: ORIGIN });
      expect(sent).toEqual([{ subscriber: WALLET, title: want.title, body: want.body, deepLinkUrl: want.link }]);
      const n = sent[0]!;
      expect(alertContentProblems(`${n.title}\n${n.body}\n${n.deepLinkUrl}`, { appOrigin: ORIGIN, meant: true, english: true }), m.alert.kind).toEqual([]);
    }
  });

  it('carries neither the alert phrase nor its marker (#4888): Push takes no mark', async () => {
    const sent: OwnerPushNotice[] = [];
    const push = makeOwnerAlertPush({ db: fakeDb(true).db, appOrigin: ORIGIN, meant: true, chainName: () => 'Base Sepolia', send: async (n) => (sent.push(n), 'accepted') });
    for (const m of alerts) await push(WALLET, m);
    expect(sent.length).toBe(alerts.length);
    for (const n of sent) {
      const text = `${n.title}\n${n.body}`;
      expect(text).not.toMatch(/[«»]/);
      for (const mk of ALERT_MARKERS) expect(text.includes(mk.emoji), mk.name).toBe(false);
    }
  });

  it('sends no link when the configured origin cannot be linked', async () => {
    for (const appOrigin of ['', 'https://app.example/path', 'javascript:alert(1)']) {
      const sent: OwnerPushNotice[] = [];
      const push = makeOwnerAlertPush({ db: fakeDb(true).db, appOrigin, meant: true, chainName: () => 'Base Sepolia', send: async (n) => (sent.push(n), 'accepted') });
      for (const m of alerts) await push(WALLET, m);
      for (const n of sent) {
        expect('deepLinkUrl' in n, appOrigin).toBe(false);
        expect(n.body, appOrigin).not.toMatch(/https?:\/\/|javascript:/);
      }
    }
  });

  it('sends nothing to a wallet not opted in, and counts only an accepted send', async () => {
    const sent: OwnerPushNotice[] = [];
    const off = makeOwnerAlertPush({ db: fakeDb(false).db, appOrigin: ORIGIN, meant: true, chainName: () => 'x', send: async (n) => (sent.push(n), 'accepted') });
    expect(await off(WALLET, alerts[0]!)).toBe('off');
    expect(sent).toEqual([]);
    const { db, seen } = fakeDb(true);
    const failed = makeOwnerAlertPush({ db, appOrigin: ORIGIN, meant: true, chainName: () => 'x', send: async () => 'failed' });
    expect(await failed(WALLET, alerts[0]!)).toBe('retry');
    expect(seen[0]).toEqual([WALLET.toLowerCase(), 84532]);
    const cannot = makeOwnerAlertPush({ db, appOrigin: ORIGIN, meant: true, chainName: () => 'x', send: async () => 'not-requested' });
    expect(await cannot(WALLET, alerts[0]!)).toBe('retry');
    const none = makeOwnerAlertPush({ db, appOrigin: ORIGIN, meant: false, chainName: () => 'x', send: async () => 'not-requested' });
    expect(await none(WALLET, alerts[0]!)).toBe('refused');
  });

  it('writes in the language the recipient saved', async () => {
    const m = parseAddressedAlert({ chainId: 84532, wallet: WALLET, alert: { kind: 'hf', band: 'critical', loanId: 7, hf: 1.01 } })!;
    const sent: OwnerPushNotice[] = [];
    const push = makeOwnerAlertPush({ db: fakeDb(true, 'es').db, appOrigin: ORIGIN, meant: true, chainName: () => 'x', send: async (n) => (sent.push(n), 'accepted') });
    await push(WALLET, m);
    const as = (locale: string) => renderPushAlert(m, { locale, chainName: 'x', appOrigin: ORIGIN }).body;
    expect(sent[0]!.body).toBe(as('es'));
    expect(as('es')).not.toBe(as('en'));
  });

  it('answers "try again", without a send, when the opt-in cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = { prepare: () => { throw new Error('D1 is unavailable'); } } as unknown as D1Database;
    const send = vi.fn(async () => 'accepted' as const);
    const push = makeOwnerAlertPush({ db, appOrigin: ORIGIN, meant: true, chainName: () => 'x', send });
    expect(await push(WALLET, alerts[0]!)).toBe('retry');
    expect(send).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(' ')).not.toContain(WALLET);
    warn.mockRestore();
  });
});
