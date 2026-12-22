import { describe, expect, it } from 'vitest';
import { withKeeperReport } from './CapabilityContext';
import { parseKeeperReport, readKeeperReport } from './keeperPosture';
import type { ChainCapabilities } from './types';

const BODY = {
  chainId: 84532,
  reportedAt: 1_800_000_100,
  rows: [
    { pass: 'exitRunner', armed: 'absent', reportedAt: 1_800_000_000, build: 'abc' },
    { pass: 'standingInstructions', armed: 'present', reportedAt: 1_800_000_100, build: null },
  ],
};

describe('parseKeeperReport', () => {
  it('reads the route shape for the network asked', () => {
    expect(parseKeeperReport(BODY, 84532)).toEqual({
      chainId: 84532,
      reportedAt: 1_800_000_100,
      rows: [
        { pass: 'exitRunner', armed: 'absent', reportedAt: 1_800_000_000 },
        { pass: 'standingInstructions', armed: 'present', reportedAt: 1_800_000_100 },
      ],
    });
  });

  it('refuses an answer for another network or of the wrong shape', () => {
    expect(parseKeeperReport(BODY, 421614)).toBeNull();
    expect(parseKeeperReport({ chainId: 84532 }, 84532)).toBeNull();
    expect(parseKeeperReport(null, 84532)).toBeNull();
    expect(parseKeeperReport('x', 84532)).toBeNull();
  });

  it('reads an unrecognised posture as unknown, never as on', () => {
    const r = parseKeeperReport({ chainId: 1, rows: [{ pass: 'matcher', armed: 1, reportedAt: 5 }] }, 1);
    expect(r?.rows).toEqual([{ pass: 'matcher', armed: 'unknown', reportedAt: 5 }]);
  });

  it('drops malformed rows so their pass reads unknown', () => {
    const r = parseKeeperReport(
      {
        chainId: 1,
        rows: [{ pass: '', armed: 'present', reportedAt: 5 }, { pass: 'matcher', armed: 'present' }, null, { pass: 'periodicSettle', armed: 'present', reportedAt: 1.5 }],
      },
      1,
    );
    expect(r).toEqual({ chainId: 1, reportedAt: null, rows: [] });
  });

  it('reads a pass reported twice with different postures as unknown', () => {
    const r = parseKeeperReport(
      {
        chainId: 1,
        rows: [
          { pass: 'matcher', armed: 'present', reportedAt: 5 },
          { pass: 'matcher', armed: 'absent', reportedAt: 6 },
        ],
      },
      1,
    );
    expect(r?.rows).toEqual([{ pass: 'matcher', armed: 'unknown', reportedAt: null }]);
    expect(r?.reportedAt).toBeNull();
  });

  it('takes the top-level time from the rows kept, not from the body', () => {
    const r = parseKeeperReport({ chainId: 1, reportedAt: 999, rows: [{ pass: 'matcher', armed: 'present', reportedAt: 7 }] }, 1);
    expect(r?.reportedAt).toBe(7);
  });
});

describe('readKeeperReport', () => {
  const ok = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
  const status = (n: number) => Promise.resolve({ ok: n < 400, json: () => Promise.resolve({ error: 'unavailable' }) });

  it('is null with no indexer configured', async () => {
    expect(await readKeeperReport([], 84532, () => ok(BODY))).toBeNull();
  });

  it('asks the route for the network and reads the first good answer', async () => {
    const urls: string[] = [];
    const r = await readKeeperReport(['https://a.example', 'https://b.example'], 84532, (u) => {
      urls.push(u);
      return u.startsWith('https://a.') ? status(503) : ok(BODY);
    });
    expect(urls).toEqual(['https://a.example/health/keeper?chainId=84532', 'https://b.example/health/keeper?chainId=84532']);
    expect(r?.rows).toHaveLength(2);
  });

  it('is null when every origin fails or answers for another network', async () => {
    expect(await readKeeperReport(['https://a.example'], 84532, () => Promise.reject(new Error('down')))).toBeNull();
    expect(await readKeeperReport(['https://a.example'], 84532, () => ok({ ...BODY, chainId: 1 }))).toBeNull();
    expect(await readKeeperReport(['https://a.example'], 84532, () => status(503))).toBeNull();
  });
});

describe('withKeeperReport', () => {
  const caps: ChainCapabilities = {
    chainId: 84532,
    diamond: '0x0000000000000000000000000000000000000001',
    routedSelectors: null,
    services: { keeperHealth: 'unknown', indexer: 'unknown' },
    keeper: [],
    provenance: { buildHash: 'x', buildTime: 'x', deployCommit: null },
    expiresAt: 0,
    source: 'none',
  };

  it('lists the rows and marks the service read for this network', () => {
    const out = withKeeperReport(caps, parseKeeperReport(BODY, 84532));
    expect(out.services.keeperHealth).toBe('present');
    expect(out.services.indexer).toBe('unknown');
    expect(out.keeper.map((k) => k.pass)).toEqual(['exitRunner', 'standingInstructions']);
  });

  it('leaves everything unknown with no report or one for another network', () => {
    expect(withKeeperReport(caps, null)).toMatchObject({ keeper: [], services: { keeperHealth: 'unknown' } });
    const other = parseKeeperReport({ ...BODY, chainId: 1 }, 1);
    expect(withKeeperReport(caps, other)).toMatchObject({ keeper: [], services: { keeperHealth: 'unknown' } });
  });
});
