import { describe, expect, it } from 'vitest';
import { requestKeyHash } from '@vaipakam/lib/alertsMessage';
import { buildViewLinkCreateMessage, buildViewLinkWithdrawMessage, viewLinkId } from '@vaipakam/lib/viewLinkMessage';
import type { AgentClient } from '../alerts/agentClient';
import { expiryFor, openViewLink, readOpenAnswer, readViewLinkAnswer, secretFromHash, viewLinkBody, viewLinkMessage, viewLinkPath, viewLinkUrl, type ViewLinkAction } from './viewLinks';

const WALLET = '0x00000000000000000000000000000000000000aa' as const;
const SECRET = `0x${'ab'.repeat(32)}` as const;
const KEY = `0x${'01'.repeat(32)}` as const;
const CREATE: ViewLinkAction = { kind: 'create', secret: SECRET, label: 'Accountant', expiresAt: 2_000_000, requestKey: KEY };

describe('read-only link requests', () => {
  it('signs the hash of the secret, and the body never carries the secret', () => {
    const id = viewLinkId(SECRET);
    expect(viewLinkMessage(CREATE, WALLET, 84532, 1_000)).toBe(buildViewLinkCreateMessage(WALLET, 84532, { id, label: 'Accountant', expiresAt: 2_000_000 }, 1_000, requestKeyHash(KEY)));
    const body = viewLinkBody(CREATE, WALLET, 84532, 1_000, '0xsig');
    expect(body).toMatchObject({ id, label: 'Accountant', expiresAt: 2_000_000, requestKey: KEY, chain_id: 84532 });
    expect(JSON.stringify(body)).not.toContain(SECRET.slice(2));
    expect(viewLinkPath(CREATE)).toBe('/view-links');
  });

  it('names one link or every link to withdraw', () => {
    const id = viewLinkId(SECRET);
    expect(viewLinkMessage({ kind: 'withdraw-all', requestKey: KEY }, WALLET, 1, 5)).toBe(buildViewLinkWithdrawMessage(WALLET, 1, 'all', 5, requestKeyHash(KEY)));
    expect(viewLinkBody({ kind: 'withdraw', id, requestKey: KEY }, WALLET, 1, 5, '0xs')).toMatchObject({ id });
    expect(viewLinkBody({ kind: 'withdraw-all', requestKey: KEY }, WALLET, 1, 5, '0xs')).toMatchObject({ all: true });
    expect(viewLinkPath({ kind: 'list', requestKey: KEY })).toBe('/view-links/list');
    expect(viewLinkPath({ kind: 'withdraw', id, requestKey: KEY })).toBe('/view-links/withdraw');
  });
});

describe('reading the service', () => {
  it('reports a made link only when the answer names the same link and expiry', () => {
    const id = viewLinkId(SECRET);
    expect(readViewLinkAnswer(CREATE, 200, { ok: true, id, chainId: 84532, expiresAt: 2_000_000 })).toEqual({ ok: true, kind: 'create', id, chainId: 84532, expiresAt: 2_000_000 });
    expect(readViewLinkAnswer(CREATE, 200, { ok: true, id: viewLinkId(`0x${'cd'.repeat(32)}`), chainId: 84532, expiresAt: 2_000_000 })).toMatchObject({ ok: false, problem: 'other' });
    expect(readViewLinkAnswer(CREATE, 200, { ok: true, id, chainId: 84532, expiresAt: 3 })).toMatchObject({ ok: false, problem: 'other' });
  });

  it('refuses a list with any row it cannot read', () => {
    const list: ViewLinkAction = { kind: 'list', requestKey: KEY };
    const row = { id: viewLinkId(SECRET), chainId: 1, label: 'A', createdAt: 1, expiresAt: 2, lastOpenedAt: null };
    expect(readViewLinkAnswer(list, 200, { ok: true, scope: 'wallet', links: [row] })).toEqual({ ok: true, kind: 'list', scope: 'wallet', links: [row] });
    expect(readViewLinkAnswer(list, 200, { ok: true, scope: 'wallet', links: [{ ...row, lastOpenedAt: 'x' }] })).toMatchObject({ ok: false, problem: 'other' });
    expect(readViewLinkAnswer(list, 200, { ok: true, links: [row] })).toMatchObject({ ok: false, problem: 'other' });
  });

  it('maps each refusal to its own problem', () => {
    const list: ViewLinkAction = { kind: 'list', requestKey: KEY };
    expect(readViewLinkAnswer(list, 409, { error: 'request-already-used' })).toMatchObject({ problem: 'used' });
    expect(readViewLinkAnswer(CREATE, 409, { error: 'not-created' })).toMatchObject({ problem: 'limit' });
    expect(readViewLinkAnswer(list, 503, { error: 'verification-unavailable' })).toMatchObject({ problem: 'verify-down' });
    expect(readViewLinkAnswer(list, 503, { error: 'view-links-unavailable' })).toMatchObject({ problem: 'storage-down' });
    expect(readViewLinkAnswer(list, 429, null)).toMatchObject({ problem: 'rate-limited' });
    expect(readViewLinkAnswer(list, 401, null)).toMatchObject({ problem: 'refused' });
    expect(readViewLinkAnswer(list, 500, null)).toMatchObject({ problem: 'other', status: 500 });
  });
});

describe('the link itself', () => {
  it('carries the secret after #, and reads it back only when well formed', () => {
    const url = viewLinkUrl('https://alpha05.vaipakam.com', SECRET);
    expect(url).toBe(`https://alpha05.vaipakam.com/view#${SECRET}`);
    expect(secretFromHash(new URL(url).hash)).toBe(SECRET);
    expect(secretFromHash('')).toBeNull();
    expect(secretFromHash('#0x12')).toBeNull();
    expect(secretFromHash(`#${SECRET.toUpperCase()}`)).toBeNull();
  });

  it('reads an open answer, and never calls an unreadable one withdrawn', () => {
    expect(readOpenAnswer(200, { active: false })).toEqual({ active: false });
    expect(readOpenAnswer(200, { active: true, wallet: WALLET, chainId: 84532, expiresAt: 9 })).toEqual({ active: true, wallet: WALLET, chainId: 84532, expiresAt: 9 });
    expect(readOpenAnswer(200, { active: true, wallet: 'nope', chainId: 84532, expiresAt: 9 })).toEqual({ active: 'unknown', status: 200 });
    expect(readOpenAnswer(429, { error: 'rate-limited' })).toEqual({ active: 'unknown', status: 429 });
    expect(readOpenAnswer(503, null)).toEqual({ active: 'unknown', status: 503 });
  });

  it('sends the secret to the open route once, and states an unreachable service', async () => {
    const calls: unknown[] = [];
    const ok: AgentClient = { origin: 'x', request: async (_m, path, body) => (calls.push([path, body]), { status: 200, data: { active: false }, reference: null }) } as AgentClient;
    expect(await openViewLink(ok, SECRET)).toEqual({ active: false });
    expect(calls).toEqual([['/view-links/open', { secret: SECRET }]]);
    const down = { origin: 'x', request: async () => Promise.reject(new Error('offline')) } as unknown as AgentClient;
    expect(await openViewLink(down, SECRET)).toEqual({ active: 'unreachable', message: 'offline' });
  });

  it('counts the expiry in whole days from now', () => {
    expect(expiryFor(7, 100)).toBe(100 + 7 * 86_400);
  });
});
