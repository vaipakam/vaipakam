import { describe, expect, it } from 'vitest';
import { encodeErrorResult } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { revertArgs } from '../eligibility/refusal';
import { bandFromRefusal, bandVerdict, bpsOf1e18, offerCheckedRate, termAverageView, WARN_FAR_ABOVE, WARN_FAR_BELOW } from './termAverage';
import { bandLine, farLines } from '../post/FarRateConfirm';
import { termAverageLines } from '../post/TermAverageLine';

const BPS = 10n ** 14n;
const status = { seriesId: 1, holding: false, stale: false };
const ta = { available: true, rate1e18: 512n * BPS, average24h: 520n * BPS, averageLong: 500n * BPS, longWindow: 30n * 86_400n, weightBps: 7_500 };
const text = (k: string) => k;
const format = (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}`;
const copy = { text, format } as never;

describe('termAverageView', () => {
  it('states every reason no figure is shown, in the order the reference is trusted', () => {
    expect(termAverageView({ ...status, seriesId: 0 }, 1, ta)).toEqual({ kind: 'no-series' });
    expect(termAverageView({ ...status, holding: true, stale: true }, 2, ta)).toEqual({ kind: 'held' });
    expect(termAverageView({ ...status, stale: true }, 2, ta)).toEqual({ kind: 'stale' });
    expect(termAverageView(status, 2, ta)).toEqual({ kind: 'unusual' });
    expect(termAverageView(status, 0, { ...ta, available: false })).toEqual({ kind: 'unavailable' });
  });
  it('gives the figure in whole basis points with what it is built from', () => {
    expect(termAverageView(status, 1, ta)).toEqual({ kind: 'average', termBps: 512n, dayBps: 520n, longBps: 500n, longWindowDays: 30, weightBps: 7_500 });
    expect(termAverageView(status, 0, { ...ta, longWindow: 0n, weightBps: 10_000 })).toMatchObject({ longBps: null, longWindowDays: null });
    expect(bpsOf1e18(BPS - 1n)).toBe(0n);
  });
});

describe('bandVerdict', () => {
  const band = { available: true, termAverage1e18: 500n * BPS, outside: true, above: true, distanceBps: 300n };
  it('has no band without an average, and reads the side from the warning bits', () => {
    expect(bandVerdict(WARN_FAR_ABOVE, { ...band, available: false })).toEqual({ kind: 'no-band' });
    expect(bandVerdict(0, band)).toEqual({ kind: 'inside', averageBps: 500n });
    expect(bandVerdict(1, band)).toEqual({ kind: 'inside', averageBps: 500n });
    expect(bandVerdict(WARN_FAR_ABOVE, band)).toEqual({ kind: 'outside', above: true, averageBps: 500n, distanceBps: 300n });
    expect(bandVerdict(WARN_FAR_BELOW, band)).toMatchObject({ kind: 'outside', above: false });
  });
});

describe('bandFromRefusal', () => {
  it("reads the protocol's refusal back as an outside verdict, or nothing it cannot read", () => {
    expect(bandFromRefusal(['0xa', 30n, 900n, 500n, true])).toEqual({ kind: 'outside', above: true, averageBps: 500n, distanceBps: 400n });
    expect(bandFromRefusal(['0xa', 30n, 100n, 500n, false])).toEqual({ kind: 'outside', above: false, averageBps: 500n, distanceBps: 400n });
    expect(bandFromRefusal(null)).toBeNull();
    expect(bandFromRefusal(['0xa', 30n, 100n])).toBeNull();
    expect(bandFromRefusal(['0xa', 30n, 100, 500n, false])).toBeNull();
  });
  it('reads the refusal from raw bytes the calling ABI did not decode', () => {
    const asset = '0x00000000000000000000000000000000000000a1';
    const data = encodeErrorResult({ abi: DIAMOND_ABI_VIEM, errorName: 'RateFarFromTermAverage', args: [asset, 30n, 900n, 500n, true] });
    const err = { shortMessage: 'reverted', cause: { name: 'ContractFunctionRevertedError', raw: data, data: undefined } };
    expect(bandFromRefusal(revertArgs(err))).toEqual({ kind: 'outside', above: true, averageBps: 500n, distanceBps: 400n });
  });
});

describe('offerCheckedRate', () => {
  it("checks a lender's floor and a borrower's ceiling, or the one rate", () => {
    expect(offerCheckedRate({ offerType: 0, interestRateBps: 500n, interestRateBpsMax: 900n }, 0)).toBe(500n);
    expect(offerCheckedRate({ offerType: 1, interestRateBps: 500n, interestRateBpsMax: 900n }, 0)).toBe(900n);
    expect(offerCheckedRate({ offerType: 1, interestRateBps: 500n, interestRateBpsMax: 0n }, 0)).toBe(500n);
  });
});

describe('the lines', () => {
  it('names the weights only when the long average carries some', () => {
    const v = termAverageView(status, 1, ta);
    const lines = termAverageLines(v, text as never, format as never);
    expect(lines[1]).toContain('termAverage.builtFrom{');
    expect(termAverageLines({ ...(v as Extract<typeof v, { kind: 'average' }>), weightBps: 10_000 }, text as never, format as never)[1]).toBe('termAverage.builtFromDay');
    expect(termAverageLines({ kind: 'held' }, text as never, format as never)).toEqual(['termAverage.held']);
  });
  it('states the band, and the far warning by side and direction', () => {
    expect(bandLine({ kind: 'no-band', rateBps: 800n }, copy)).toBe('termAverage.bandNone');
    expect(bandLine({ kind: 'unread', reason: 'r' }, copy)).toContain('termAverage.bandUnread');
    const outside = { kind: 'outside' as const, above: true, averageBps: 500n, distanceBps: 300n, rateBps: 800n, windows: null };
    expect(farLines(outside, 'lender', 'USDC', 30, copy)).toEqual([expect.stringContaining('termAverage.farNoWindows'), 'termAverage.farLenderAbove', 'termAverage.farAsk']);
    const windows = { day: { kind: 'value' as const, bps: 510n }, month: { kind: 'none' as const }, quarter: { kind: 'value' as const, bps: 490n } };
    const below = farLines({ ...outside, above: false, windows }, 'borrower', 'USDC', 30, copy);
    expect(below[0]).toContain('termAverage.farBelow');
    expect(below[0]).toContain('termAverage.windowNone');
    expect(below[1]).toBe('termAverage.farBorrowerBelow');
  });
});
