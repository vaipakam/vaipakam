import { describe, expect, it } from 'vitest';
import { gracePostureBlock, gracePublicError, graceWillRetry, GRACE_STANDING_BLOCKS, parseGraceHandoff, parseGraceRelayPosture } from './graceRelay';

const HASH = `0x${'ab'.repeat(32)}`;

describe('graceWillRetry', () => {
  it('promises a retry only when the pass is on, nothing standing stops it and the order is open', () => {
    expect(graceWillRetry('failed', true, false)).toBe(true);
    expect(graceWillRetry('sent', true, false)).toBe(true);
    expect(graceWillRetry(null, true, false)).toBe(true);
    expect(graceWillRetry('failed', false, false)).toBe(false);
    expect(graceWillRetry('failed', true, true)).toBe(false);
    expect(graceWillRetry('acknowledged', true, false)).toBe(false);
    expect(graceWillRetry('ended', true, false)).toBe(false);
  });
});

describe('parseGraceHandoff', () => {
  const ok = { orderHash: HASH, status: 'failed', lastError: 'relay_budget', willRetry: true };
  it('reads the answer for the order asked about, and nothing else', () => {
    expect(parseGraceHandoff(ok, HASH.toUpperCase().replace('0X', '0x'))).toEqual(ok);
    expect(parseGraceHandoff({ ...ok, lastError: null }, HASH)?.lastError).toBeNull();
    for (const bad of [
      null, [], { ...ok, orderHash: `0x${'cd'.repeat(32)}` }, { ...ok, status: 'queued' },
      { ...ok, willRetry: undefined }, { ...ok, lastError: undefined },
    ]) {
      expect(parseGraceHandoff(bad, HASH)).toBeNull();
    }
  });
});

describe('gracePublicError', () => {
  it('states one code for every part of the set-up, and the rest as recorded', () => {
    expect([...new Set(GRACE_STANDING_BLOCKS.map(gracePublicError))]).toEqual(['network_not_served', 'not_set_up_here']);
    for (const e of ['relay_budget', 'relay_refused_400', 'relay_unreachable', null]) expect(gracePublicError(e)).toBe(e);
  });
});

describe('parseGraceRelayPosture', () => {
  const ok = { retryPassArmed: true, chains: [{ chainId: 8453, block: null }, { chainId: 1, block: 'not_set_up_here' }] };
  it('reads what stops each network; one not listed is not served', () => {
    const p = parseGraceRelayPosture(ok)!;
    expect(p).toEqual(ok);
    expect(gracePostureBlock(p, 8453)).toBeNull();
    expect(gracePostureBlock(p, 1)).toBe('not_set_up_here');
    expect(gracePostureBlock(p, 84532)).toBe('network_not_served');
  });
  it('refuses a body it cannot read whole, an unknown reason included', () => {
    for (const bad of [
      null, { chains: [] }, { ...ok, retryPassArmed: 'true' }, { ...ok, chains: {} },
      { ...ok, chains: [{ chainId: '1', block: null }] }, { ...ok, chains: [{ chainId: 1, block: 'rpc_missing' }] },
      { ...ok, chains: [{ chainId: 1 }] },
      { retryPassArmed: true, relayKey: true, servedChainIds: [1] },
    ]) {
      expect(parseGraceRelayPosture(bad)).toBeNull();
    }
  });
});
