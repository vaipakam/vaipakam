import { describe, expect, it } from 'vitest';
import { graceStandingBlocks, graceWillRetry, parseGraceHandoff, parseGraceRelayPosture } from './graceRelay';

const HASH = `0x${'ab'.repeat(32)}`;

describe('graceWillRetry', () => {
  it('promises a retry only when the pass is on, nothing standing stops it and the order is open', () => {
    expect(graceWillRetry('failed', true, [])).toBe(true);
    expect(graceWillRetry('sent', true, [])).toBe(true);
    expect(graceWillRetry(null, true, [])).toBe(true);
    expect(graceWillRetry('failed', false, [])).toBe(false);
    expect(graceWillRetry('failed', true, ['rpc_missing'])).toBe(false);
    expect(graceWillRetry('acknowledged', true, [])).toBe(false);
    expect(graceWillRetry('ended', true, [])).toBe(false);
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

describe('parseGraceRelayPosture', () => {
  const ok = { retryPassArmed: true, chains: [{ chainId: 8453, blocks: [] }, { chainId: 1, blocks: ['rpc_missing'] }] };
  it('reads what stops each network; one not listed is not served', () => {
    const p = parseGraceRelayPosture(ok)!;
    expect(p).toEqual(ok);
    expect(graceStandingBlocks(p, 8453)).toEqual([]);
    expect(graceStandingBlocks(p, 1)).toEqual(['rpc_missing']);
    expect(graceStandingBlocks(p, 84532)).toEqual(['network_not_served']);
  });
  it('refuses a body it cannot read whole, an unknown reason included', () => {
    for (const bad of [
      null, { chains: [] }, { ...ok, retryPassArmed: 'true' }, { ...ok, chains: {} },
      { ...ok, chains: [{ chainId: '1', blocks: [] }] }, { ...ok, chains: [{ chainId: 1, blocks: ['other'] }] },
      { retryPassArmed: true, relayKey: true, servedChainIds: [1] },
    ]) {
      expect(parseGraceRelayPosture(bad)).toBeNull();
    }
  });
});
