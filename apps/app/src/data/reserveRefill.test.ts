import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { RefillFacts } from '@vaipakam/lib/reserveRefillView';
import { copy } from '../content/copy';
import { refillLines } from '../components/NotificationRefillDetail';
import { boundText, dueText, endOfDay, parseRefillForm, refusalText, skippedText, statusText } from './reserveRefill';

const E = 10n ** 18n;
const facts = (over: Partial<RefillFacts> = {}, plan: Partial<RefillFacts['plan']> = {}): RefillFacts =>
  ({
    enabled: true,
    topUpTriggerHf: (13n * E) / 10n,
    room: {
      rule: { ended: false, endsAt: 2_000_000_000n },
      reason: 0,
      nextAt: 0n,
      windowLeft: 5n,
      aboveFloor: 5n,
    },
    plan: { gap: 9n, room: 5n, amount: 5n, reason: 0, nextAt: 0n, binding: 2, ...plan },
    ...over,
  }) as unknown as RefillFacts;
const amount = (v: bigint) => `${v} TOK`;

describe('the refill rule in words (#4534 step 3b)', () => {
  it('states what a due refill would set aside, and never while the switch is off', () => {
    expect(dueText(facts(), amount)).toContain('5 TOK');
    expect(dueText(facts({ enabled: false }), amount)).toBeNull();
    expect(dueText(facts({}, { gap: 0n }), amount)).toBeNull();
  });
  it('says a due refill would not run, naming the free balance when that is why', () => {
    expect(dueText(facts({}, { amount: 0n, reason: 7 }), amount)).toBe(copy.reserveRefill.dueBlocked);
    expect(dueText(facts({}, { amount: 0n, reason: 12 }), amount)).toBe(copy.reserveRefill.dueNoFree);
  });
  it('says nothing is due on a rule that is over', () => {
    const over = facts();
    over.room.rule!.ended = true;
    expect(dueText(over, amount)).toBeNull();
  });
  it('gives each status and each reason its own words, and an unknown code as a code', () => {
    const texts = [
      statusText({ kind: 'none' }),
      statusText({ kind: 'ended' }),
      statusText({ kind: 'stopped', why: 'recovered' }),
      statusText({ kind: 'stopped', why: 'changed' }),
      statusText({ kind: 'noRoom', why: 'window' }),
      statusText({ kind: 'noRoom', why: 'floor' }),
      statusText({ kind: 'noTopUp' }),
      statusText({ kind: 'ready' }),
    ];
    expect(new Set(texts).size).toBe(texts.length);
    const reasons = Array.from({ length: 13 }, (_, i) => skippedText(i + 1));
    expect(new Set(reasons).size).toBe(13);
    expect(skippedText(99)).toContain('99');
    expect(statusText({ kind: 'other', reason: 99 })).toContain('99');
  });
  it('names a binding limit only when a limit held the refill', () => {
    expect(boundText(1)).toBeNull();
    expect(boundText(0)).toBeNull();
    expect(boundText(2)).toBe(copy.reserveRefill.bound.perRefill);
  });
  it('says who may set a rule, or that nobody can', () => {
    expect(refusalText({ code: 'notSetter', setter: '0x00000000000000000000000000000000000000aa' })).toContain('0x0000');
    expect(refusalText({ code: 'notSetter', setter: null })).toBe(copy.reserveRefill.refusal.noSetter);
    expect(refusalText({ code: 'targetAboveMax', maxHf: 2n * E })).toContain('2.00');
  });
});

describe('parseRefillForm', () => {
  const form = { trigger: '1.3', target: '1.5', perRefill: '2', perDay: '5.5', floor: '0', end: '2027-03-01' };
  it('reads the typed figures exactly', () => {
    expect(parseRefillForm(form, 6)).toEqual({
      triggerHf: (13n * E) / 10n,
      targetHf: (15n * E) / 10n,
      maxPerRefill: 2_000_000n,
      maxPerWindow: 5_500_000n,
      floor: 0n,
      endsAt: endOfDay('2027-03-01'),
    });
  });
  it('is no rule while any field is empty or too precise: an empty floor is not zero', () => {
    for (const key of Object.keys(form) as (keyof typeof form)[]) {
      expect(parseRefillForm({ ...form, [key]: '' }, 6), key).toBeNull();
    }
    expect(parseRefillForm({ ...form, perRefill: '0.0000001' }, 6)).toBeNull();
  });
  it('ends at the last second of the typed day', () => {
    expect(endOfDay('2027-03-02')! - endOfDay('2027-03-01')!).toBe(86_400n);
    expect(endOfDay('soon')).toBeNull();
  });
});

describe('the refill inbox rows', () => {
  const meta = { decimals: 6, symbol: 'TOK' };
  it('states a refill, the reserve after it, the limit that held it and that nothing left', () => {
    const lines = refillLines(
      { kind: 'reserve_refilled', data: { borrowingId: '7', asset: '0x', amount: '2000000', reserved: '3000000', binding: 2 } },
      meta,
    );
    expect(lines).toEqual([
      copy.notifications.refill.borrowing('7'),
      copy.notifications.refill.amount('2 TOK'),
      copy.notifications.refill.reserved('3 TOK'),
      copy.reserveRefill.bound.perRefill,
      copy.notifications.refill.nothingLeft,
    ]);
  });
  it('states a signed rule with what to do when the reader did not sign it', () => {
    const lines = refillLines(
      {
        kind: 'refill_rule_set',
        data: { borrowingId: '7', triggerHf: String(E), targetHf: String(2n * E), floor: '0', maxPerRefill: '1', maxPerWindow: '2', endsAt: 2_000_000_000 },
      },
      meta,
    );
    expect(lines).toHaveLength(7);
    expect(lines[lines.length - 1]).toBe(copy.notifications.refill.ruleNotYou);
  });
  it('states why a refill did not run and leaves out a figure the row lacks', () => {
    expect(refillLines({ kind: 'refill_skipped', data: { borrowingId: '7', reason: 9, nextAt: 0, gap: '1' } }, meta)).toEqual([
      copy.notifications.refill.borrowing('7'),
      copy.reserveRefill.skipped.perDayUsed,
    ]);
    expect(refillLines({ kind: 'refill_skipped', data: null }, meta)).toEqual([]);
    const ended = (reason: number) => refillLines({ kind: 'refill_rule_ended', data: { borrowingId: '7', commitment: '0x', reason } }, meta);
    const { endedWhy } = copy.reserveRefill;
    expect(ended(1).slice(1)).toEqual([endedWhy.holderChanged, copy.notifications.refill.endedNoMore]);
    expect(ended(2)[1]).toBe(endedWhy.assetChanged);
    expect(ended(3)[1]).toBe(endedWhy.other('3'));
  });
});

describe('the refill card', () => {
  it('ends the rule on the vault and dry-runs both writes', () => {
    const src = readFileSync(new URL('../components/ReserveRefillCard.tsx', import.meta.url), 'utf8');
    expect(src.match(/simulateContract\(/g)).toHaveLength(1);
    expect(src.match(/simulateNamedStep\(/g)).toHaveLength(1);
    expect(src).toContain('target: { address: call.address, abi: call.abi }');
  });
});
