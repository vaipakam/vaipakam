import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, type Abi, type AbiEvent, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { refillRowKey, VAULT_REFILL_ABI, type RefillFacts, type RefillRoom } from '@vaipakam/lib/reserveRefillView';
import type { RefillRule } from '@vaipakam/lib/vaultFundingCommitment';
import { stepClass } from '@vaipakam/lib/txDeadline';
import { lendUntilSeconds } from '../autolend/autoLend';
import {
  EMPTY_REFILL,
  inputFromRule,
  measureRefill,
  parseRefill,
  refillBlockers,
  refillCall,
  refillChanged,
  refillNowText,
  refillPrompts,
  refillReceipt,
  refillSet,
  refillShown,
  refillTypedData,
  statusText,
  type RefillInput,
  type RefillReview,
} from './refill';

type Hex = `0x${string}`;
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Hex;
const [OWNER, VAULT, ASSET, DIAMOND, OTHER] = [1, 2, 3, 4, 5].map(addr) as [Hex, Hex, Hex, Hex, Hex];
const HF = 10n ** 17n;
const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;
const amount = (_a: Hex, v: bigint) => `${v}`;

const rule: RefillRule = { triggerHf: 13n * HF, targetHf: 16n * HF, floor: 0n, maxPerRefill: 5_000_000n, maxPerWindow: 9_000_000n, endsAt: 5_000n };
const stored = { commitment: `0x${'11'.repeat(32)}` as Hex, asset: ASSET, ended: false, ...rule };
const room = (over: Partial<RefillRoom> = {}): RefillRoom => ({ rule: stored, room: 5n, reason: 0, nextAt: 0n, windowLeft: 9n, aboveFloor: 9n, window: 86_400n, spacing: 3_600n, ...over });
const facts = (over: Partial<RefillFacts> = {}): RefillFacts => ({
  enabled: true,
  borrowingId: 7n,
  owner: OWNER,
  vault: VAULT,
  setter: OWNER,
  ender: OWNER,
  topUpTriggerHf: 14n * HF,
  topUpTargetHf: 17n * HF,
  targetMaxHf: 30n * HF,
  basket: false,
  asset: ASSET,
  priced: true,
  reserved: 5n,
  free: 500n,
  accountSkip: 0,
  collateralElsewhere: null,
  room: room(),
  plan: { gap: 0n, room: 0n, amount: 0n, reason: 0, nextAt: 0n, binding: 0 },
  nowSec: 1_000n,
  ...over,
});
const review = (over: Partial<RefillReview> = {}): RefillReview => ({ identity: 'x', account: OWNER, loanId: 3n, choice: { action: 'set', rule }, facts: facts(), dryRun: null, readAt: 0, ...over });
const end = (over: Partial<RefillFacts> = {}) => review({ choice: { action: 'end' }, facts: facts(over) });

describe('who sees the card', () => {
  const ready = (over: Partial<RefillFacts> = {}) => ({ kind: 'ready', ...facts(over) }) as never;
  it('the owner or the ender, where there is a top-up or a rule', () => {
    expect(refillShown(ready(), OWNER)).toBe(true);
    expect(refillShown(ready({ ender: OTHER }), OTHER)).toBe(true);
    expect(refillShown(ready({ topUpTriggerHf: 0n }), OWNER)).toBe(true);
    expect(refillShown(ready({ topUpTriggerHf: 0n, room: room({ rule: null }) }), OWNER)).toBe(false);
    expect(refillShown(ready(), OTHER)).toBe(false);
    expect(refillShown({ kind: 'unsupported' } as never, OWNER)).toBe(false);
    expect(refillShown(null, OWNER)).toBe(false);
  });
});

describe('what the card states', () => {
  it('names a wait with its time and a stop with its reason', () => {
    expect(statusText(facts({ room: room({ reason: 7, nextAt: 9n }) }), copy)).toContain('refill.statusSpacing');
    expect(statusText(facts({ room: room({ reason: 5 }) }), copy)).toBe('refill.statusChanged');
    expect(statusText(facts({ room: room({ rule: null, reason: 1 }) }), copy)).toBe('refill.statusNone');
  });
  it('says nothing of a refill now while the switch is off: the plan is empty then', () => {
    expect(refillNowText(facts({ enabled: false }), amount, copy)).toBeNull();
    expect(refillNowText(facts({ room: room({ rule: null, reason: 1 }) }), amount, copy)).toBeNull();
    expect(refillNowText(facts(), amount, copy)).toBe('refill.nowNone');
  });
  it('states the amount with its limit, or the skip with its reason', () => {
    const plan = { gap: 10n, room: 5n, amount: 5n, reason: 0, nextAt: 0n, binding: 2 };
    expect(refillNowText(facts({ plan }), amount, copy)).toContain('"amount":"5"');
    const skipped = refillNowText(facts({ plan: { ...plan, amount: 0n, reason: 9 } }), amount, copy);
    expect(skipped).toContain('refill.nowSkipped');
    expect(skipped).toContain('refill.skipDayUsed');
    expect(refillNowText(facts({ plan: { ...plan, amount: 0n, reason: 99 } }), amount, copy)).toContain('refill.skipOther');
  });
});

describe('the form', () => {
  const typed: RefillInput = { trigger: '1.3', target: '1.6', floor: '0', perRefill: '5', perDay: '9', until: '2027-01-10' };
  const parse = (over: Partial<RefillInput> = {}) => parseRefill({ ...typed, ...over }, 6, '2026-12-22', facts(), copy);
  it('takes zero as a floor and never as a limit', () => {
    expect(parse().rule).toEqual({ ...rule, endsAt: lendUntilSeconds('2027-01-10') });
    expect(parse({ perRefill: '0' }).errors).toEqual({ perRefill: 'refill.errPerRefill' });
    expect(parse({ perDay: '0' }).errors).toEqual({ perDay: 'refill.errPerDay' });
  });
  it('fills in nothing, and an empty form names every field', () => {
    expect(Object.values(EMPTY_REFILL).join('')).toBe('');
    const p = parseRefill(EMPTY_REFILL, 6, '2026-12-22', facts(), copy);
    expect(p.rule).toBeNull();
    expect(Object.keys(p.errors).sort()).toEqual(['floor', 'perDay', 'perRefill', 'target', 'trigger', 'until']);
  });
  it('holds the levels and the date to what the contract takes', () => {
    expect(parse({ target: '1.3' }).errors.target).toBe('refill.errOrder');
    expect(parse({ target: '3.1' }).errors.target).toContain('refill.errTargetMax');
    expect(parse({ until: '2026-12-22' }).errors.until).toBe('refill.errEnd');
    expect(parse({ perDay: '0.0000001' }).errors.perDay).toContain('refill.errDecimals');
  });
  it('changing a rule starts from its own values, but not another token’s', () => {
    const endsAt = lendUntilSeconds('2027-01-10');
    const f = facts({ room: room({ rule: { ...stored, endsAt } }) });
    expect(inputFromRule(f, 6)).toEqual(typed);
    expect(inputFromRule({ ...f, asset: OTHER }, 6)).toEqual(EMPTY_REFILL);
    expect(inputFromRule({ ...f, nowSec: endsAt }, 6).until).toBe('');
  });
});

describe('what is signed and sent', () => {
  const proof = { signature: '0x1234', nonce: 1n, deadline: 2n, permitted: 0n, permit2: false } as never;
  it('the signature and the call carry one value', () => {
    const r = review();
    const typed = refillTypedData(84532, VAULT, refillSet(r), 1n, 2n) as unknown as { domain: { verifyingContract: Hex }; message: Record<string, unknown> };
    expect(typed.domain.verifyingContract).toBe(VAULT);
    const call = refillCall(r, DIAMOND, proof);
    expect(call.address).toBe(DIAMOND);
    expect(call.args[0]).toBe(7n);
    const flat = JSON.stringify(typed.message, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
    for (const v of [7n, ...Object.values(rule)]) expect(flat).toContain(`"${v}"`);
    expect(flat.toLowerCase()).toContain(ASSET);
    expect(call.args[1]).toEqual(rule);
  });
  it('a rule is never sent without its proof; an end goes to the vault itself', () => {
    expect(() => refillCall(review(), DIAMOND, null)).toThrow();
    const call = refillCall(end(), DIAMOND, null);
    expect(call.address).toBe(VAULT);
    const data = encodeFunctionData(call as never);
    expect(decodeFunctionData({ abi: call.abi, data }).functionName).toBe('ledger');
  });
  it('counts its wallet prompts and names its step', () => {
    expect(refillPrompts({ action: 'set', rule })).toBe(2);
    expect(refillPrompts({ action: 'end' })).toBe(1);
    expect(stepClass('setRefillRule')).toBe(stepClass('fundReserve'));
  });
});

describe('the review', () => {
  it('closes a rule while the switch is off, but not its end', () => {
    expect(refillBlockers(review({ facts: facts({ enabled: false }) }), copy)).toEqual(['refill.switchOff']);
    expect(refillBlockers(end({ enabled: false }), copy)).toEqual([]);
  });
  it('closes an end with nothing in force or by another wallet', () => {
    expect(refillBlockers(end({ room: room({ rule: null, reason: 1 }) }), copy)).toEqual(['refill.refuseNothingToEnd']);
    expect(refillBlockers(end({ ender: OTHER }), copy)[0]).toContain('refill.refuseNotEnder');
  });
  it('an unread or refused dry run closes the step', () => {
    expect(refillBlockers(review({ dryRun: 'unread' }), copy)).toEqual(['basketTopUp.dryRunUnread']);
    expect(refillBlockers(review({ dryRun: { code: 'X', reason: 'why', reopensAt: null, remedy: null } }), copy)[0]).toContain('why');
  });
  it('reopens when the rule, top-up or token moved, not when balances did', () => {
    const a = review();
    expect(refillChanged(a, review({ facts: facts({ free: 1n, reserved: 9n }) }), copy)).toBeNull();
    expect(refillChanged(a, review({ facts: facts({ topUpTargetHf: 18n * HF }) }), copy)).toBe('refill.changed');
    expect(refillChanged(a, review({ facts: facts({ room: room({ rule: { ...stored, ended: true } }) }) }), copy)).toBe('refill.changed');
    expect(refillChanged(a, review({ facts: facts({ enabled: false }) }), copy)).toBe('repay.changedVerdict');
  });
  const lines = (r: RefillReview) => refillReceipt(r, amount, () => 'T', copy).consequences as string[];
  it('states what the rule does and does not promise', () => {
    const l = lines(review());
    for (const k of ['refill.noMoneyNow', 'refill.canLose', 'refill.replaces', 'refill.whatEnds', 'refill.noPromise']) expect(l).toContain(k);
    expect(l).not.toContain('refill.basketLeg');
    expect(lines(review({ facts: facts({ basket: true }) }))).toContain('refill.basketLeg');
    expect(lines(review({ facts: facts({ room: room({ rule: null, reason: 1 }) }) }))).not.toContain('refill.replaces');
  });
  it('says which levels apply when the top-up’s are lower', () => {
    expect(lines(review()).some((x) => x.startsWith('refill.capped'))).toBe(false);
    expect(lines(review({ facts: facts({ topUpTriggerHf: 12n * HF }) })).some((x) => x.startsWith('refill.capped'))).toBe(true);
  });
});

describe('the measured outcome', () => {
  const key = refillRowKey(7n);
  const ended = (address: Hex): Log =>
    ({
      address,
      topics: encodeEventTopics({ abi: VAULT_REFILL_ABI as Abi, eventName: 'RefillRuleEnded', args: { key, commitment: stored.commitment } } as never),
      data: encodeAbiParameters([{ type: 'uint8' }], [1]),
    }) as unknown as Log;
  it('reads an end from the vault’s own record alone', () => {
    expect(measureRefill(end(), [ended(VAULT)], DIAMOND, copy)[0]!.status).toBe('done');
    expect(measureRefill(end(), [ended(OTHER)], DIAMOND, copy)[0]!.status).toBe('not-done');
  });
  it('reads a rule from the platform’s own record of this borrowing', () => {
    const ev = (DIAMOND_ABI_VIEM as Abi).find((e) => e.type === 'event' && e.name === 'ReserveRefillRuleSet') as AbiEvent;
    const zero = (t: string) => (t === 'address' ? ASSET : t === 'bytes32' ? stored.commitment : 0n);
    const data = ev.inputs.filter((i) => !i.indexed);
    const log = (id: bigint): Log =>
      ({
        address: DIAMOND,
        topics: encodeEventTopics({ abi: [ev], args: Object.fromEntries(ev.inputs.filter((i) => i.indexed).map((i) => [i.name, i.name === 'borrowingId' ? id : zero(i.type)])) } as never),
        data: encodeAbiParameters(data, data.map((i) => ('components' in i ? Object.fromEntries((i.components as readonly { name?: string }[]).map((c) => [c.name ?? '', 0n])) : zero(i.type)))),
      }) as unknown as Log;
    expect(measureRefill(review(), [log(7n)], DIAMOND, copy)[0]!.status).toBe('done');
    expect(measureRefill(review(), [log(8n)], DIAMOND, copy)[0]!.status).toBe('not-done');
  });
  it('a rule with no record is not called set', () => {
    expect(measureRefill(review(), [], DIAMOND, copy)[0]!.status).toBe('not-done');
  });
});
