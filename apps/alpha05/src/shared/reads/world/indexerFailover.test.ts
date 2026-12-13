import { describe, expect, it } from 'vitest';
import { chooseOrigin, type OriginHealth } from './indexerFailover';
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
