import { describe, expect, it } from 'vitest';
import { planHolds, sourceText, type Plan } from './GetCash';
import type { SellOption } from '../../shared/exit/getCash';

const A = '0x00000000000000000000000000000000000000aa' as const;
const list: Plan = { route: 'list', rateBps: 900n, days: 7, minNet: 1000n, maxHeld: 50n };
const slot: SellOption = { source: { kind: 'takeover', owner: A, slot: 1 }, received: 1000n, held: 0n };
const offer: SellOption = { source: { kind: 'buyOffer', offerId: 3n, rateBps: 900n }, received: 990n, held: 50n };
const now: Plan = { route: 'now', options: [slot, offer], least: 1000n, maxHeld: 50n, principal: 1000n };

describe('planHolds', () => {
  it('keeps a reviewed listing when the floor only rises and no more is swept', () => {
    expect(planHolds(list, { ...list, minNet: 1001n })).toBe(true);
    expect(planHolds(list, { ...list, minNet: 999n })).toBe(false);
    expect(planHolds(list, { ...list, maxHeld: 51n })).toBe(false);
    expect(planHolds(list, { ...list, days: 8 })).toBe(false);
  });
  it('keeps a reviewed sale now only with the same first buyer, paying at least the reviewed figure', () => {
    const upper = { ...slot, source: { kind: 'takeover' as const, owner: A.toUpperCase().replace('0X', '0x') as `0x${string}`, slot: 1 } };
    expect(planHolds(now, { ...now, options: [upper, offer] })).toBe(true);
    expect(planHolds(now, { ...now, options: [{ ...slot, received: 1005n }], maxHeld: 0n })).toBe(true);
    expect(planHolds(now, { ...now, options: [{ ...slot, received: 999n }, offer] })).toBe(false);
    expect(planHolds(now, { ...now, options: [offer, slot] })).toBe(false);
    expect(planHolds(now, { ...now, options: [] })).toBe(false);
    expect(planHolds(now, { ...now, maxHeld: 51n })).toBe(false);
    expect(planHolds(now, list)).toBe(false);
  });
});

describe('sourceText', () => {
  const copy = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k} ${JSON.stringify(v)}` } as never;
  it('names each kind of buyer', () => {
    expect(sourceText(slot.source, copy)).toContain('getCash.srcTakeover');
    expect(sourceText({ kind: 'buyingSlot', owner: A, slot: 0 }, copy)).toContain('getCash.srcBuyingSlot');
    expect(sourceText(offer.source, copy)).toContain('getCash.srcBuyOffer');
    expect(sourceText(offer.source, copy)).toContain('"id":"3"');
  });
});
