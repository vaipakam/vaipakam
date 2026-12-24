/** #2386 — the desk names what it knows about the signed book. */
import { describe, expect, it } from 'vitest';
import { signedDepthOf } from './signedDepth';

describe('signedDepthOf', () => {
  it('is loading before the signed book answers', () => {
    expect(signedDepthOf({ data: undefined, isError: false }, true)).toBe('loading');
  });
  it('is unavailable when the service did not answer', () => {
    expect(signedDepthOf({ data: null, isError: false }, true)).toBe('unavailable');
  });
  it('is unavailable when the latest refetch failed, even with a cached book', () => {
    expect(signedDepthOf({ data: { truncated: false }, isError: true }, true)).toBe('unavailable');
  });
  it('is partial when the service says it cut depth', () => {
    expect(signedDepthOf({ data: { truncated: true }, isError: false }, true)).toBe('partial');
  });
  it('is partial — never complete — when the service did not report the flag (r1)', () => {
    expect(signedDepthOf({ data: { truncated: null }, isError: false }, true)).toBe('partial');
  });
  it('is complete only on an explicit false', () => {
    expect(signedDepthOf({ data: { truncated: false }, isError: false }, true)).toBe('complete');
    expect(signedDepthOf({ data: { truncated: false, awaitingReplay: 0 }, isError: false }, true)).toBe('complete');
    // #3411 — orders being re-read after a reorg rebuild: depth is missing for a known reason.
    expect(signedDepthOf({ data: { truncated: false, awaitingReplay: 2 }, isError: false }, true)).toBe('rebuilding');
  });
  it('is partial when served orders were left out as unreadable', () => {
    expect(signedDepthOf({ data: { truncated: false, unreadable: 1 }, isError: false }, true)).toBe('partial');
    expect(signedDepthOf({ data: { truncated: false, unreadable: 0 }, isError: false }, true)).toBe('complete');
  });
  it('names an unconfigured service as such, never as an outage (r4)', () => {
    expect(signedDepthOf({ data: null, isError: false }, false)).toBe('unconfigured');
    expect(signedDepthOf({ data: undefined, isError: false }, false)).toBe('unconfigured');
  });
});
