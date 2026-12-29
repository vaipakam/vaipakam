import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, type Abi, type Log } from 'viem';
import { describe, expect, it } from 'vitest';
import { ReadyBalanceFacetABI } from '@vaipakam/contracts/abis';
import { idleWaits, measureReady, READY_TO_PROTECTED, readyBlockers, readyCall, releasableReady, reviewedRelease, type ReadyAssetView, type ReadyChoice, type ReadyFacts, type ReadyReview } from './ready';
import { readyReceipt } from './readyReceipt';

type Hex = `0x${string}`;
const READY = ReadyBalanceFacetABI as Abi;
const ME = '0x00000000000000000000000000000000000000e1' as Hex;
const OTHER = '0x00000000000000000000000000000000000000e2' as Hex;
const ASSET = '0x00000000000000000000000000000000000000a1' as Hex;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const DAY = 86_400;
const NOW = 1_800_000_000;

const copy = {
  text: (k: string) => k,
  format: (k: string, v: Record<string, string>) => `${k}:${JSON.stringify(v)}`,
};

function facts(over: Partial<ReadyFacts> = {}): ReadyFacts {
  return {
    account: ME,
    mode: { enabled: true, locked: false, retired: false, delaySeconds: 2 * DAY },
    paused: false,
    idle: 7 * DAY,
    pendingIdle: null,
    bounds: { min: DAY, max: 30 * DAY },
    asset: av({ effective: 5n, stored: 5n, pending: 0n, pendingAt: 0 }),
    chainNow: NOW,
    readAt: Date.now(),
    ...over,
  };
}

const av = (over: Partial<ReadyAssetView> = {}): ReadyAssetView => ({
  effective: 0n,
  stored: 0n,
  pending: 0n,
  pendingAt: 0,
  readyUntil: 0,
  status: 'counts',
  free: 10n ** 30n,
  ...over,
});

const review = (choice: ReadyChoice, over: Partial<ReadyFacts> = {}): ReadyReview => ({ identity: 'me', choice, facts: facts(over), dryRun: null, readAt: Date.now() });
const first = (r: ReadyReview) => readyBlockers(r, copy)[0] ?? null;

describe('idleWaits (#3344 rule)', () => {
  it('applies turning an expiry on or shortening it at once, and waits a longer period or none', () => {
    expect(idleWaits(0, 3 * DAY)).toBe(false);
    expect(idleWaits(7 * DAY, 3 * DAY)).toBe(false);
    expect(idleWaits(7 * DAY, 7 * DAY)).toBe(false);
    expect(idleWaits(3 * DAY, 7 * DAY)).toBe(true);
    expect(idleWaits(3 * DAY, 0)).toBe(true);
  });
});

describe('readyCall', () => {
  it('sends the idle period, a release of everything, and a cancel to the Diamond', () => {
    const set = readyCall({ action: 'setIdle', idle: 3 * DAY }, ME, DIAMOND);
    expect(set.address).toBe(DIAMOND);
    expect(decodeFunctionData({ abi: READY, data: encode(set) }).args).toEqual([3 * DAY]);
    const rel = readyCall({ action: 'release', asset: ASSET }, ME, DIAMOND);
    expect(rel.functionName).toBe('releaseReady');
    expect(rel.args).toEqual([ME, ASSET, 0n]);
    expect(readyCall({ action: 'release', asset: ASSET }, ME, DIAMOND, 7n).args).toEqual([ME, ASSET, 7n]);
    expect(readyCall({ action: 'cancelTopUp', asset: ASSET }, ME, DIAMOND).args).toEqual([ME, ASSET]);
  });
});

const encode = (c: { abi: Abi; functionName: string; args: readonly unknown[] }): Hex =>
  encodeFunctionData({ abi: c.abi, functionName: c.functionName, args: c.args } as never);

describe('readyBlockers', () => {
  it('refuses every change when protected mode is off', () => {
    expect(first(review({ action: 'release', asset: ASSET }, { mode: { enabled: false, locked: false, retired: false, delaySeconds: DAY } }))).toBe('ready.modeOff');
  });

  it('refuses an idle change while locked, paused, out of range, the same, or already waiting', () => {
    const set = { action: 'setIdle', idle: 3 * DAY } as const;
    expect(first(review(set, { mode: { enabled: true, locked: true, retired: false, delaySeconds: DAY } }))).toBe('ready.locked');
    // Shortening the period goes through in a pause; ending it doesn't.
    expect(first(review(set, { paused: true }))).toBeNull();
    expect(first(review({ action: 'setIdle', idle: 0 }, { paused: true }))).toBe('ready.paused');
    expect(first(review({ action: 'setIdle', idle: 31 * DAY }))).toMatch(/^ready.outOfRange/);
    expect(first(review({ action: 'setIdle', idle: 7 * DAY }))).toBe('ready.idleSame');
    expect(first(review(set, { pendingIdle: { seconds: 3 * DAY, at: NOW + DAY } }))).toMatch(/^ready.idleAsked/);
    expect(first(review({ action: 'setIdle', idle: 0 }))).toBeNull();
  });

  it('lets a release run while locked or paused, and refuses one with nothing held', () => {
    const rel = { action: 'release', asset: ASSET } as const;
    expect(first(review(rel, { paused: true, mode: { enabled: true, locked: true, retired: false, delaySeconds: DAY } }))).toBeNull();
    expect(first(review(rel, { asset: av({ effective: 0n, stored: 0n, pending: 3n, pendingAt: NOW + DAY }) }))).toBe('ready.nothingHeld');
    // A matured top-up is folded in by the release itself.
    expect(first(review(rel, { asset: av({ effective: 0n, stored: 0n, pending: 3n, pendingAt: NOW - 1 }) }))).toBeNull();
  });

  it('refuses a release of a balance that expired, naming when', () => {
    const rel = { action: 'release', asset: ASSET } as const;
    expect(first(review(rel, { asset: av({ stored: 5n, status: 'expired', readyUntil: NOW - DAY }) }))).toMatch(/^ready.expiredNothing/);
  });

  it('cancels only a top-up still waiting', () => {
    const c = { action: 'cancelTopUp', asset: ASSET } as const;
    expect(first(review(c))).toBe('ready.noTopUp');
    expect(first(review(c, { asset: av({ effective: 0n, stored: 0n, pending: 3n, pendingAt: NOW - 1 }) }))).toBe('ready.topUpLive');
    expect(first(review(c, { asset: av({ effective: 0n, stored: 0n, pending: 3n, pendingAt: NOW + DAY }) }))).toBeNull();
  });

  it('states the protocol refusal last', () => {
    const r = { ...review({ action: 'setIdle', idle: 3 * DAY }), dryRun: { code: 'ReadyNotOwner', reason: 'not owner', reopensAt: null, remedy: null } };
    expect(first(r)).toMatch(/^safety.dryRunRefused/);
  });
});

describe('releasableReady', () => {
  it('moves only what has not expired, and says when it can only bound it', () => {
    expect(releasableReady(av({ stored: 5n, status: 'expired', readyUntil: NOW - 1 }), NOW)).toEqual({ amount: 0n, exact: true });
    expect(releasableReady(av({ stored: 5n, effective: 5n, readyUntil: NOW + DAY }), NOW)).toEqual({ amount: 5n, exact: true });
    expect(releasableReady(av({ stored: 5n, readyUntil: NOW - 1 }), NOW)).toEqual({ amount: 0n, exact: true });
    expect(releasableReady(av({ pending: 3n, pendingAt: NOW - 1, readyUntil: NOW + DAY }), NOW)).toEqual({ amount: 3n, exact: true });
    expect(releasableReady(av({ pending: 3n, pendingAt: NOW + 1 }), NOW)).toEqual({ amount: 0n, exact: true });
    // Both parts under one date: the counted figure decides when it is not capped.
    expect(releasableReady(av({ stored: 5n, pending: 3n, pendingAt: NOW - 1, effective: 3n, readyUntil: NOW + DAY }), NOW)).toEqual({ amount: 3n, exact: true });
    expect(releasableReady(av({ stored: 5n, pending: 3n, pendingAt: NOW - 1, effective: 4n, free: 4n, readyUntil: NOW + DAY }), NOW)).toEqual({ amount: 8n, exact: false });
  });
});

describe('reviewedRelease', () => {
  it('sends the amount reviewed at the read, never a top-up that matures later', () => {
    expect(reviewedRelease(review({ action: 'release', asset: ASSET }, { asset: av({ stored: 5n, effective: 5n, pending: 2n, pendingAt: NOW + 10 }) }))).toBe(5n);
    expect(reviewedRelease(review({ action: 'release', asset: ASSET }, { asset: null }))).toBeNull();
    expect(first(review({ action: 'release', asset: ASSET }, { asset: null }))).toBe('ready.balanceUnread');
  });
});

describe('readyReceipt', () => {
  it('states whether the idle change applies at once or after the delay', () => {
    const at = (idle: number) => readyReceipt(review({ action: 'setIdle', idle }), copy).rows.find((x) => x.label === 'ready.rowApplies')!.value;
    expect(at(3 * DAY)).toEqual({ kind: 'text', text: 'ready.atOnce' });
    expect(at(0)).toMatchObject({ kind: 'text', text: expect.stringMatching(/^dest.afterDelay/) });
    const unread = readyReceipt(review({ action: 'setIdle', idle: 3 * DAY }, { idle: null }), copy);
    expect(unread.rows.find((x) => x.label === 'ready.rowApplies')!.value.kind).toBe('unknown');
  });

  it('says an extension keeps its own date whatever the new idle period', () => {
    const r = readyReceipt(review({ action: 'setIdle', idle: DAY }), copy);
    expect(r.consequences).toEqual(expect.arrayContaining(['ready.idleExtended']));
    expect(readyReceipt(review({ action: 'setIdle', idle: 0 }), copy).consequences).not.toContain('ready.idleExtended');
  });

  it('names the whole amount a release moves, a matured top-up included', () => {
    const r = readyReceipt(review({ action: 'release', asset: ASSET }, { asset: av({ effective: 5n, stored: 5n, pending: 2n, pendingAt: NOW - 1 }) }), copy);
    expect(r.rows[0].value).toEqual({ kind: 'amount', asset: ASSET, amount: 7n });
  });
});

describe('measureReady', () => {
  const log = (eventName: string, args: Record<string, unknown>, data: Hex): Log =>
    ({ address: DIAMOND, topics: encodeEventTopics({ abi: READY, eventName, args } as never), data }) as unknown as Log;
  const amt = (_a: Hex, n: bigint) => `${n}`;

  it('reads an idle change applied at once or waiting', () => {
    const set = log('ReadyIdlePeriodSet', { account: ME }, encodeAbiParameters([{ type: 'uint32' }], [3 * DAY]));
    expect(measureReady(review({ action: 'setIdle', idle: 3 * DAY }), [set], DIAMOND, copy, amt)[0].label).toMatch(/^ready.legIdleSet/);
    const asked = log('ReadyIdlePeriodChangeRequested', { account: ME }, encodeAbiParameters([{ type: 'uint32' }, { type: 'uint64' }], [0, BigInt(NOW + DAY)]));
    expect(measureReady(review({ action: 'setIdle', idle: 0 }), [asked], DIAMOND, copy, amt)[0].label).toMatch(/^ready.legIdleOffAsked/);
  });

  it('takes the change this step made, not an earlier one it recorded on the way', () => {
    const earlier = log('ReadyIdlePeriodSet', { account: ME }, encodeAbiParameters([{ type: 'uint32' }, { type: 'uint64' }], [9 * DAY, BigInt(NOW)]));
    const asked = log('ReadyIdlePeriodChangeRequested', { account: ME }, encodeAbiParameters([{ type: 'uint32' }, { type: 'uint64' }], [0, BigInt(NOW + DAY)]));
    expect(measureReady(review({ action: 'setIdle', idle: 0 }), [earlier, asked], DIAMOND, copy, amt)[0].label).toMatch(/^ready.legIdleOffAsked/);
  });

  it('cancels a waiting change of the period, also in a pause, and only while it waits', () => {
    const step = { action: 'cancelIdle' } as const;
    const waiting = { pendingIdle: { seconds: 0, at: NOW + DAY } };
    expect(readyCall(step, ME, DIAMOND)).toMatchObject({ functionName: 'cancelReadyIdleChange', args: [ME] });
    expect(first(review(step, { ...waiting, paused: true }))).toBeNull();
    expect(first(review(step))).toBe('ready.noIdleChange');
    expect(first(review(step, { pendingIdle: { seconds: 0, at: NOW - 1 } }))).toBe('ready.noIdleChange');
    const gone = log('ReadyIdlePeriodChangeCancelled', { account: ME }, encodeAbiParameters([{ type: 'uint32' }, { type: 'address' }, { type: 'uint64' }], [0, ME, BigInt(NOW)]));
    expect(measureReady(review(step, waiting), [gone], DIAMOND, copy, amt)[0]).toEqual({ status: 'done', label: 'ready.legIdleCancelled' });
    expect(measureReady(review(step, waiting), [], DIAMOND, copy, amt)[0].status).toBe('unknown');
  });

  it('reads the release for this account and asset only', () => {
    const data = encodeAbiParameters([{ type: 'uint8' }, { type: 'uint256' }, { type: 'uint64' }], [READY_TO_PROTECTED, 7n, BigInt(NOW)]);
    const mine = log('ReadyMoved', { account: ME, asset: ASSET }, data);
    expect(measureReady(review({ action: 'release', asset: ASSET }), [mine], DIAMOND, copy, amt)[0]).toMatchObject({ status: 'done', label: 'ready.legReleased:{"amount":"7"}' });
    const theirs = log('ReadyMoved', { account: OTHER, asset: ASSET }, data);
    expect(measureReady(review({ action: 'release', asset: ASSET }), [theirs], DIAMOND, copy, amt)[0].status).toBe('unknown');
  });
});
