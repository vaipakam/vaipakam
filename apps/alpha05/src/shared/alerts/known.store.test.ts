// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { knownSnapshot, readKnown, recordAnswer, subscribeKnown, writeKnown } from './known';

const W = '0xabcdef0000000000000000000000000000000002' as const;

describe('the record every alert card shows', () => {
  it('reads storage again when a card mounts after none was listening for other tabs', () => {
    const off = subscribeKnown(() => undefined);
    writeKnown(84532, W, { dueDate: { on: true, at: 1 } });
    expect(knownSnapshot(84532, W).dueDate?.on).toBe(true);
    off();
    // Another tab switches reminders off while no card is mounted here: no
    // storage event reaches this tab's cache.
    const k = Object.keys(localStorage).find((x) => x.endsWith(W))!;
    localStorage.setItem(k, JSON.stringify({ dueDate: { on: false, at: 2 } }));
    const again = subscribeKnown(() => undefined);
    expect(knownSnapshot(84532, W).dueDate?.on).toBe(false);
    again();
  });
});

describe('a stored record this browser cannot read', () => {
  const OTHER = 421614;
  const put = (w: string, chainId: number, text: string) => localStorage.setItem(`alpha05.alerts.v1:${chainId}:${w}`, text);
  const wallet = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as const;

  it.each([
    ['no record at all', '{bad'],
    ['a damaged hold', JSON.stringify({ dueDate: { on: true, at: 1 }, held: { at: 1, pending: 'x' } })],
  ])('keeps the new answer and the mark over %s', (_, text) => {
    const w = wallet(text.length);
    put(w, 84532, text);
    expect(readKnown(84532, w).earlierUnreadable).toBeDefined();
    recordAnswer(84532, w, 'test-alert', { ok: true, action: 'test-alert' } as never, 50);
    const after = JSON.parse(localStorage.getItem(`alpha05.alerts.v1:84532:${w}`)!);
    expect(after.telegram).toEqual({ state: 'confirmed', at: 50 });
    expect(after.earlierUnreadable.at).toBeGreaterThan(0);
  });

  it('drops the mark for the network the service answers for, and only there', () => {
    const w = wallet(9001);
    put(w, 84532, '{bad');
    put(w, OTHER, '{bad');
    recordAnswer(84532, w, 'link-status', { ok: true, action: 'link-status', chainId: 84532, linked: false, pending: null } as never, 60);
    expect(readKnown(84532, w).earlierUnreadable).toBeUndefined();
    expect(readKnown(84532, w).held).toEqual({ at: 60, pending: [] });
    expect(readKnown(OTHER, w).earlierUnreadable).toBeDefined();
  });

  it('drops it everywhere after an unlink of the whole wallet, and for one network after a one-network unlink', () => {
    const w = wallet(9002);
    put(w, 84532, '{bad');
    put(w, OTHER, '{bad');
    recordAnswer(84532, w, 'unlink', { ok: true, action: 'unlink', scope: 'chain', pending: [] } as never, 70);
    expect(readKnown(84532, w).earlierUnreadable).toBeUndefined();
    expect(readKnown(OTHER, w).earlierUnreadable).toBeDefined();
    recordAnswer(84532, w, 'unlink', { ok: true, action: 'unlink', scope: 'wallet', pending: [] } as never, 80);
    expect(readKnown(OTHER, w).earlierUnreadable).toBeUndefined();
  });

  it('marks nothing when another field is damaged or nothing is stored', () => {
    const w = wallet(9003);
    put(w, 84532, JSON.stringify({ push: 'x', dueDate: { on: true, at: 1 } }));
    expect(readKnown(84532, w)).toEqual({ dueDate: { on: true, at: 1 } });
    expect(readKnown(OTHER, w)).toEqual({});
  });
});
