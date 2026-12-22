import { describe, expect, it } from 'vitest';
import type { AbiEvent } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import {
  RESERVE_REFILL_NOTIF_MAP,
  planReserveRefillNotifications,
  type ReserveRefillSourceLog,
} from './reserveRefillNotifications';

const OWNER = '0x00000000000000000000000000000000000000Aa';
const ASSET = '0x00000000000000000000000000000000000000Cc';
const DAY = 86_400;

const log = (eventName: string, args: Record<string, unknown>, blockNumber = 100n, logIndex = 0): ReserveRefillSourceLog => ({
  eventName,
  args: { borrowingId: 7n, owner: OWNER, ...args },
  blockNumber,
  logIndex,
});
const run = (o: Record<string, unknown> = {}, b = 100n, i = 0) =>
  log('ReserveRefillRun', { asset: ASSET, amount: 5n, reserved: 9n, binding: 2, caller: ASSET, ...o }, b, i);
const skip = (reason: number, b = 100n, i = 0, o: Record<string, unknown> = {}) =>
  log('ReserveRefillSkipped', { reason, nextAt: 0n, gap: 11n, inner: '0x00000000', caller: ASSET, ...o }, b, i);

describe('planReserveRefillNotifications', () => {
  it('tells the owner, not the caller, what joined the reserve', () => {
    const [row] = planReserveRefillNotifications(1, [run()], new Map([[100n, 500]]), 9);
    expect(row).toMatchObject({ recipient: OWNER.toLowerCase(), kind: 'reserve_refilled', loanId: null, createdAt: 500 });
    expect(JSON.parse(row.dataJson)).toEqual({ borrowingId: '7', asset: ASSET.toLowerCase(), amount: '5', reserved: '9', binding: 2 });
  });

  it('records a signed rule with every limit it carries', () => {
    const terms = { triggerHf: 1n, targetHf: 2n, floor: 0n, maxPerRefill: 3n, maxPerWindow: 4n, endsAt: 1000n };
    const [row] = planReserveRefillNotifications(1, [log('ReserveRefillRuleSet', { asset: ASSET, ...terms })], new Map(), 9);
    expect(row.kind).toBe('refill_rule_set');
    expect(JSON.parse(row.dataJson)).toEqual({
      borrowingId: '7',
      asset: ASSET.toLowerCase(),
      triggerHf: '1',
      targetHf: '2',
      floor: '0',
      maxPerRefill: '3',
      maxPerWindow: '4',
      endsAt: 1000,
    });
  });

  it('writes every run, but one skip per reason and day', () => {
    const at = new Map([
      [100n, DAY * 10],
      [101n, DAY * 10 + 60],
      [102n, DAY * 11],
    ]);
    const rows = planReserveRefillNotifications(1, [run({}, 100n), run({}, 101n), skip(9, 100n), skip(9, 101n), skip(10, 101n), skip(9, 102n)], at, 0);
    expect(rows.map((r) => [r.kind, r.blockNumber])).toEqual([
      ['reserve_refilled', 100],
      ['reserve_refilled', 101],
      ['refill_skipped', 100],
      ['refill_skipped', 101],
      ['refill_skipped', 102],
    ]);
    // The key alone thins them, so a later scan of the same day adds nothing.
    const again = planReserveRefillNotifications(1, [skip(9, 101n, 4)], at, 0);
    expect(again[0].dedupKey).toBe(rows[2].dedupKey);
  });

  it('says why the platform ended a rule, once per ending', () => {
    const commitment = `0x${'Ab'.repeat(32)}`;
    const ended = (reason: number, b: bigint) => log('RefillRuleEndedByPlatform', { commitment, reason }, b);
    const at = new Map([[100n, DAY], [101n, DAY + 60]]);
    const rows = planReserveRefillNotifications(1, [ended(1, 100n), ended(1, 101n), ended(2, 101n)].map((l, i) => ({ ...l, logIndex: i })), at, 0);
    // Two endings on one day for one reason are two facts, unlike a skip.
    expect(rows.map((r) => [r.recipient, r.kind, JSON.parse(r.dataJson).reason])).toEqual([1, 1, 2].map((r) => [OWNER.toLowerCase(), 'refill_rule_ended', r]));
    expect(JSON.parse(rows[0].dataJson)).toEqual({ borrowingId: '7', commitment: commitment.toLowerCase(), reason: 1 });
    expect(planReserveRefillNotifications(1, [log('RefillRuleEndedByPlatform', { reason: 1 })], at, 0)).toEqual([]);
  });

  it('writes nothing when the owner, the borrowing or a stated figure is missing', () => {
    const bad = [run({ owner: `0x${'0'.repeat(40)}` }), run({ borrowingId: undefined }), run({ amount: undefined }), skip(9, 1n, 0, { gap: undefined })];
    expect(planReserveRefillNotifications(1, bad, new Map(), 0)).toEqual([]);
  });

  it('reads only fields the compiled events carry', () => {
    const fields = (n: string) =>
      (DIAMOND_ABI_VIEM as readonly { type: string; name?: string }[])
        .filter((e): e is AbiEvent => e.type === 'event' && e.name === n)
        .flatMap((e) => e.inputs.map((i) => i.name));
    expect(fields('ReserveRefillRun')).toEqual(expect.arrayContaining(['borrowingId', 'owner', 'asset', 'amount', 'reserved', 'binding']));
    expect(fields('ReserveRefillSkipped')).toEqual(expect.arrayContaining(['borrowingId', 'owner', 'reason', 'nextAt', 'gap']));
    expect(fields('ReserveRefillRuleSet')).toEqual(
      expect.arrayContaining(['borrowingId', 'owner', 'asset', 'triggerHf', 'targetHf', 'floor', 'maxPerRefill', 'maxPerWindow', 'endsAt']),
    );
    expect(fields('RefillRuleEndedByPlatform')).toEqual(['borrowingId', 'owner', 'commitment', 'reason']);
    expect(Object.keys(RESERVE_REFILL_NOTIF_MAP)).toHaveLength(4);
  });
});
