/**
 * #3864 — the closing switch as the keeper's opening passes read it, and the
 * MatchError ordinals the matcher acts on, pinned to the contract's enum.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  MATCH_ERR_CAPACITY_EXHAUSTED,
  MATCH_ERR_NETWORK_CLOSING,
  MATCH_ERR_OK,
  MATCH_ERR_TERMS_TOO_FRESH,
} from '../src/matcher';
import { networkStateOf, openingStandDown, readNetworkState } from '../src/networkClosing';

const DIAMOND = '0x0000000000000000000000000000000000000001' as const;
const answering = (v: unknown) => ({ readContract: async () => v }) as never;
const failing = { readContract: async () => { throw new Error('rpc down'); } } as never;

describe('readNetworkState', () => {
  it('reads an open network', async () => {
    expect(await readNetworkState(answering([false, 0n]), DIAMOND)).toEqual({ kind: 'open' });
  });

  it('reads a closing network with the time it closed', async () => {
    expect(await readNetworkState(answering([true, 1_800_000_000n]), DIAMOND)).toEqual({
      kind: 'closing',
      since: 1_800_000_000n,
    });
  });

  it('reads a failed read as unread, while networkStateOf throws it', async () => {
    const s = await readNetworkState(failing, DIAMOND);
    expect(s.kind).toBe('unread');
    await expect(networkStateOf(failing, DIAMOND)).rejects.toThrow('rpc down');
  });
});

describe('openingStandDown', () => {
  it('lets an open network open positions', () => {
    expect(openingStandDown({ kind: 'open' })).toBeNull();
  });

  it('stands opening down on a closing network, naming when it closed', () => {
    expect(openingStandDown({ kind: 'closing', since: 1_800_000_000n })).toBe(
      'the network is closing (since 2027-01-15T08:00:00.000Z); no new position opens here',
    );
  });

  it('stands opening down when the switch could not be read', () => {
    expect(openingStandDown({ kind: 'unread', why: 'rpc down' })).toMatch(/could not be read \(rpc down\)/);
  });
});

describe('MatchError ordinals', () => {
  it('match the contract enum the preview returns', () => {
    const src = readFileSync(
      fileURLToPath(new URL('../../../contracts/src/libraries/LibOfferMatch.sol', import.meta.url)),
      'utf8',
    );
    const body = /enum MatchError\s*\{([\s\S]*?)\}/.exec(src)?.[1];
    expect(body).toBeTruthy();
    const members = body!
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
      .split(',')
      .map((m) => m.trim())
      .filter(Boolean);
    expect(members.indexOf('Ok')).toBe(MATCH_ERR_OK);
    expect(members.indexOf('CapacityExhausted')).toBe(MATCH_ERR_CAPACITY_EXHAUSTED);
    expect(members.indexOf('TermsTooFresh')).toBe(MATCH_ERR_TERMS_TOO_FRESH);
    expect(members.indexOf('NetworkClosing')).toBe(MATCH_ERR_NETWORK_CLOSING);
  });
});
