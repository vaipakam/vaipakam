import { describe, expect, it } from 'vitest';
import { takerRows, takerSentence } from './takerText';
import { formatUtc } from '../ui/format';

const FRIEND = '0x00000000000000000000000000000000000000d4';
const copy = {
  text: (k: string) => k,
  format: (k: string, v: Record<string, string>) => `${k}(${Object.values(v).join('|')})`,
} as unknown as Parameters<typeof takerSentence>[1];
const order = (openToAllAt: string) => ({ allowedTaker: FRIEND, takerRoot: `0x${'0'.repeat(64)}`, listOpenAt: '0', openToAllAt }) as Parameters<typeof takerSentence>[0];
const ANY = 1_800_100_000n;

describe('who may take a private order to one wallet, and from when', () => {
  it('states an order for one wallet as that wallet’s alone', () => {
    expect(takerSentence(order('0'), copy)).toBe(`privateLink.takersOnly(${FRIEND})`);
    expect(takerRows(order('0'), copy).map((r) => [r.id, r.label])).toEqual([['taker', 'privateLink.rowTaker']]);
  });

  it('states when any wallet may take it, and binds every stage', () => {
    expect(takerSentence(order(String(ANY)), copy, 'Asha')).toBe(`privateLink.takersThenAny(Asha|${formatUtc(ANY)})`);
    const rows = takerRows(order(String(ANY)), copy);
    expect(rows.map((r) => [r.id, r.label])).toEqual([
      ['taker', 'privateLink.rowTakerUntil'],
      ['opens', 'privateLink.rowOpensToAll'],
    ]);
    expect(rows.every((r) => r.binding)).toBe(true);
  });
});
