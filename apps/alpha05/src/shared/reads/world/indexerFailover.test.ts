import { describe, expect, it } from 'vitest';
import { chooseOrigin, onFirstOrigin, routeClients, type OriginHealth } from './indexerFailover';
import type { IndexerClient, IndexerPoster } from './indexerClient';
import type { IngestHealth } from './ingestHealth';

const DIAMOND = '0x63816B149266C9dBFB7683dfd02D851915238049';
const OTHER = '0x' + '1'.repeat(40);
const health = (lastBlock: number, diamond = DIAMOND): IngestHealth => ({
  checkedAt: 1_000_000,
  schema: { state: 'current' },
  chains: [{ chainId: 84532, lastBlock, scannedAt: 999_940, ageSeconds: 60, deployment: { diamond, resetPending: false, adoptedBlind: false } }],
});
const at = (origin: string, h: IngestHealth | null, error: string | null = null): OriginHealth => ({ origin, health: h, error, elapsedSec: 0 });
const A = 'https://a.example';
const B = 'https://b.example';
const C = 'https://c.example';

describe('chooseOrigin (#4427 A5)', () => {
  it('prefers an origin that answered over one whose latest check failed, even one further on', () => {
    // A's cached answer is ahead, but its latest re-read failed.
    const c = chooseOrigin([at(A, health(600), 'The indexer did not answer'), at(B, health(500))], 84532, DIAMOND)!;
    expect(c.index).toBe(1);
    expect(c.others).toEqual([{ index: 0, origin: A, reason: { kind: 'silent', lastBlock: 600 } }]);
  });
  it('prefers an origin with whole records over one that is rebuilding, even one further on (#3733)', () => {
    const rebuilding = (h: IngestHealth): IngestHealth => ({ ...h, chains: h.chains.map((c) => ({ ...c, replay: { replaying: true, reason: 'rebuild', lagBlocks: 9000, caughtUpWithinBlocks: 2000 } })) });
    const c = chooseOrigin([at(A, rebuilding(health(600))), at(B, health(500))], 84532, DIAMOND)!;
    expect(c.index).toBe(1);
    expect(c.others).toEqual([{ index: 0, origin: A, reason: { kind: 'rebuilding' } }]);
    // A rebuilding one is still read when nothing whole answers.
    expect(chooseOrigin([at(A, null, 'down'), at(B, rebuilding(health(500)))], 84532, DIAMOND)!.index).toBe(1);
    // But never one whose reset still waits: its rows may be another contract's.
    const waiting: IngestHealth = { ...health(900), chains: health(900).chains.map((x) => ({ ...x, deployment: { diamond: DIAMOND, resetPending: true, adoptedBlind: false } })) };
    expect(chooseOrigin([at(A, null, 'down'), at(B, waiting)], 84532, DIAMOND)!.index).toBe(0);
  });
  it('judges each chain on its own', () => {
    const h: IngestHealth = { ...health(500), chains: [...health(500).chains, { chainId: 421614, lastBlock: 10, scannedAt: 999_940, ageSeconds: 60, deployment: { diamond: OTHER, resetPending: false, adoptedBlind: false } }] };
    expect(chooseOrigin([at(A, health(500)), at(B, h)], 421614, OTHER)!.index).toBe(1);
  });
  it('reads the one origin of a single-index build, whatever its state', () => {
    const c = chooseOrigin([at(A, null, 'timed out')], 84532, DIAMOND)!;
    expect(c.index).toBe(0);
    expect(c.freshness).toEqual({ kind: 'unavailable', reason: 'timed out' });
    expect(c.others).toEqual([]);
  });
  it('picks the freshest origin that proves this build\'s contract', () => {
    const c = chooseOrigin([at(A, health(500)), at(B, health(520)), at(C, health(510))], 84532, DIAMOND)!;
    expect(c.index).toBe(1);
    expect(c.freshness.kind).toBe('fresh');
    expect(c.others).toEqual([
      { index: 0, origin: A, reason: { kind: 'behind', lastBlock: 500 } },
      { index: 2, origin: C, reason: { kind: 'behind', lastBlock: 510 } },
    ]);
  });
  it('keeps the earlier origin on a tie, and says the other is level', () => {
    const c = chooseOrigin([at(A, health(500)), at(B, health(500))], 84532, DIAMOND)!;
    expect(c.index).toBe(0);
    expect(c.others).toEqual([{ index: 1, origin: B, reason: { kind: 'level', lastBlock: 500 } }]);
  });
  it('refuses an origin that cannot prove its deployment, even when it is further on', () => {
    const c = chooseOrigin([at(A, health(500)), at(B, health(900, OTHER))], 84532, DIAMOND)!;
    expect(c.index).toBe(0);
    expect(c.others).toEqual([{ index: 1, origin: B, reason: { kind: 'unproven', reason: 'The index describes a different protocol contract than this build.' } }]);
  });
  it('moves to a later origin when the first is down', () => {
    const c = chooseOrigin([at(A, null, 'The indexer did not answer'), at(B, health(500))], 84532, DIAMOND)!;
    expect(c.index).toBe(1);
    expect(c.others).toEqual([{ index: 0, origin: A, reason: { kind: 'unproven', reason: 'The indexer did not answer' } }]);
  });
  it('stays on the first origin when none proves its deployment, with that origin\'s own reason', () => {
    const c = chooseOrigin([at(A, null, 'down'), at(B, health(900, OTHER))], 84532, DIAMOND)!;
    expect(c.index).toBe(0);
    expect(c.freshness).toEqual({ kind: 'unavailable', reason: 'down' });
  });
  it('answers nothing for a build with no origin', () => {
    expect(chooseOrigin([], 84532, DIAMOND)).toBeNull();
  });
});

describe('routeClients (#4427 A5)', () => {
  const calls: string[] = [];
  const client = (origin: string): IndexerClient & IndexerPoster => ({
    origin,
    getJson: async <T,>(path: string) => {
      calls.push(`GET ${origin}${path}`);
      return null as T;
    },
    postJson: async (path: string) => {
      calls.push(`POST ${origin}${path}`);
      return { status: 201, body: null, reference: null };
    },
  });
  it('keeps the signed-order book and every write on the first origin', async () => {
    calls.length = 0;
    const [, b] = routeClients([client(A), client(B)]);
    await b!.getJson('/offers/active?chainId=1');
    await b!.getJson('/signed-offers?chainId=1');
    await b!.postJson('/signed-offers', {});
    expect(calls).toEqual([`GET ${B}/offers/active?chainId=1`, `GET ${A}/signed-offers?chainId=1`, `POST ${A}/signed-offers`]);
  });
  it('matches the store path, not a lookalike', () => {
    expect(onFirstOrigin('/signed-offers')).toBe(true);
    expect(onFirstOrigin('/signed-offers?x=1')).toBe(true);
    expect(onFirstOrigin('/signed-offers-extra')).toBe(false);
  });
});
