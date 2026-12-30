import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, type Abi, type AbiEvent, type Log } from 'viem';
import { copyEntry } from '../copy/useCopy';
import { INTENT } from './autoLend';
import { stopPairBlocker, stopPairCall, stopPairKey, stopPairLegs, stopPairReceipt, type StopPairReview } from './stopPair';

type Hex = `0x${string}`;
const USDC = '0x1111111111111111111111111111111111111111' as Hex;
const WETH = '0x2222222222222222222222222222222222222222' as Hex;
const ME = '0x3333333333333333333333333333333333333333' as Hex;
const DIAMOND = '0x4444444444444444444444444444444444444444' as Hex;
const PAIR = { lending: USDC, collateral: WETH };
const copy = {
  text: (k: Parameters<typeof copyEntry>[0]) => copyEntry(k).text,
  format: (k: Parameters<typeof copyEntry>[0], v: Record<string, string>) => copyEntry(k).text.replace(/\{\{(\w+)\}\}/g, (_, n: string) => v[n] ?? ''),
};
const review = (over: Partial<StopPairReview> = {}): StopPairReview => ({
  pair: PAIR,
  identity: 'i',
  readAt: 1,
  slots: [0, 3],
  balance: 400n,
  lent: 600n,
  others: 1,
  verdict: { kind: 'ok' },
  ...over,
});
const cancelled = (slot: number, over: { address?: Hex; owner?: Hex; collateral?: Hex } = {}): Log => {
  const ev = (INTENT as Abi).find((i): i is AbiEvent => i.type === 'event' && i.name === 'LenderIntentCancelled')!;
  const args = { owner: over.owner ?? ME, lendingAsset: USDC, collateralAsset: over.collateral ?? WETH, slot } as Record<string, unknown>;
  const rest = ev.inputs.filter((i) => !i.indexed);
  return {
    address: over.address ?? DIAMOND,
    topics: encodeEventTopics({ abi: [ev], eventName: ev.name, args }),
    data: encodeAbiParameters(rest, rest.map((i) => args[i.name!])),
  } as unknown as Log;
};

describe('stopPairCall', () => {
  it('sends one cancel per running setting, all or none', () => {
    const one = stopPairCall(PAIR, [3]);
    expect([one.functionName, one.args]).toEqual(['cancelLenderIntent', [USDC, WETH, 3]]);
    const both = stopPairCall(PAIR, [0, 3]);
    expect(both.functionName).toBe('multicall');
    const calls = (both.args as unknown as [{ callData: Hex; allowFailure: boolean }[]])[0];
    expect(calls.map((c) => [decodeFunctionData({ abi: INTENT as Abi, data: c.callData }), c.allowFailure])).toEqual([
      [{ functionName: 'cancelLenderIntent', args: [USDC, WETH, 0] }, false],
      [{ functionName: 'cancelLenderIntent', args: [USDC, WETH, 3] }, false],
    ]);
  });
});

describe('stopPairReceipt', () => {
  it('states what continues, what is held and what stays', () => {
    const r = stopPairReceipt(review(), null, copy);
    const said = r.consequences.join(' ');
    expect(said).toContain('Open loans continue on their own terms');
    expect(said).toContain('yours once you claim it');
    expect(said).toContain('your other settings for this token still lend it');
    expect(said).toContain('starts new terms');
    expect(r.rows.some((x) => x.movesOut)).toBe(false);
    expect(stopPairReceipt(review({ others: 0 }), null, copy).consequences.join(' ')).toContain('No other setting lends it');
  });
});

describe('stopPairBlocker and key', () => {
  it('blocks when nothing runs any more, and asks again when a figure moved', () => {
    expect(stopPairBlocker(review(), copy)).toBeNull();
    expect(stopPairBlocker(review({ slots: [], verdict: null }), copy)).toContain('nothing to stop');
    expect(stopPairKey(review())).not.toBe(stopPairKey(review({ slots: [0] })));
    expect(stopPairKey(review())).not.toBe(stopPairKey(review({ balance: 1n })));
  });
});

describe('stopPairLegs', () => {
  const legs = (logs: Log[]) => stopPairLegs(review(), logs, DIAMOND, ME, copy);
  it('is done only when every setting is recorded as stopped', () => {
    expect(legs([cancelled(0), cancelled(3)])).toMatchObject([{ status: 'done' }]);
    expect(legs([cancelled(0)])).toMatchObject([{ status: 'unknown', reason: expect.stringContaining('1 of 2') }]);
    expect(legs([cancelled(0), cancelled(3, { owner: DIAMOND }), cancelled(3, { collateral: USDC }), cancelled(3, { address: ME })])).toMatchObject([{ status: 'unknown' }]);
  });
});
