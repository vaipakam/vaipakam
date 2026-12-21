import { describe, expect, it } from 'vitest';
import { graceRelayBlock, readGraceRelayPosture, readGraceSale, shownToBuyersFor } from './graceSale';
import { checkOwnOrder, localDateTimeToSeconds } from '../components/GraceSaleCard';

const HASH = '0x' + 'ab'.repeat(32);

describe('shownToBuyersFor (#3334)', () => {
  const row = (status: string | null, orderHash = HASH) => ({
    orderHash,
    poster: '0x1',
    byAnyone: false,
    endTime: 1,
    relay: status ? { status, attempts: 1, lastAttemptAt: 1, acknowledgedAt: null, lastError: 'relay_budget' } : null,
  });

  it('reads yes only for an acknowledged record of the same order', () => {
    expect(shownToBuyersFor(row('acknowledged'), HASH.toUpperCase().replace('0X', '0x')).shown).toBe('yes');
    expect(shownToBuyersFor(row('acknowledged', '0x' + 'cd'.repeat(32)), HASH).shown).toBe('unknown');
  });

  it('never reads an absent record as listed', () => {
    expect(shownToBuyersFor(row(null), HASH).shown).toBe('unknown');
    expect(shownToBuyersFor(null, HASH).shown).toBe('unknown');
    expect(shownToBuyersFor(undefined, HASH).shown).toBe('unknown');
  });

  it('carries the failure reason', () => {
    expect(shownToBuyersFor(row('failed'), HASH)).toEqual({ shown: 'failed', lastError: 'relay_budget' });
    expect(shownToBuyersFor(row('sent'), HASH).shown).toBe('notYet');
  });
});

describe('checkOwnOrder', () => {
  const base = {
    lot: '1.5', start: '100', min: '90', end: '2030-01-01T10:00', buyer: '',
    collateralDecimals: 18, principalDecimals: 6, pledged: 2n * 10n ** 18n,
    graceEnd: localDateTimeToSeconds('2030-01-02T00:00')!, now: localDateTimeToSeconds('2029-12-31T00:00')!,
  };

  it('accepts a well-formed order inside the window', () => {
    const r = checkOwnOrder(base);
    expect(r.lot).toBe(15n * 10n ** 17n);
    expect(r.start).toBe(100_000_000n);
    expect(r.min).toBe(90_000_000n);
    expect(r.end).toBe(localDateTimeToSeconds('2030-01-01T10:00'));
    expect(r.buyer).toBeNull();
  });

  it('refuses a lot above the pledge, a least above the start, an end past grace and a bad buyer', () => {
    expect(checkOwnOrder({ ...base, lot: '3' }).lot).toBeNull();
    expect(checkOwnOrder({ ...base, lot: '0' }).lot).toBeNull();
    expect(checkOwnOrder({ ...base, min: '101' }).start).toBeNull();
    expect(checkOwnOrder({ ...base, end: '2030-01-03T00:00' }).end).toBeNull();
    expect(checkOwnOrder({ ...base, end: '2029-12-30T00:00' }).end).toBeNull();
    expect(checkOwnOrder({ ...base, buyer: '0x12' }).buyer).toBe('invalid');
    expect(checkOwnOrder({ ...base, buyer: '0x' + '11'.repeat(20) }).buyer).toBe('0x' + '11'.repeat(20));
  });
});

describe('grace sale relay posture (#3334)', () => {
  const ok = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;

  it('reads a well-formed posture and refuses anything else', async () => {
    const p = { retryPassArmed: true, relayKey: true, servedChainIds: [8453] };
    expect(await readGraceRelayPosture('https://agent', ok(p))).toEqual(p);
    expect(await readGraceRelayPosture('https://agent', ok({ relayKey: true }))).toBe('unread');
    expect(await readGraceRelayPosture(null, ok(p))).toBe('absent');
    const failing = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch;
    expect(await readGraceRelayPosture('https://agent', failing)).toBe('unread');
  });

  it('names what stops the sending, and unknown when the posture is unread', () => {
    const base = { retryPassArmed: true, relayKey: true, servedChainIds: [8453] };
    expect(graceRelayBlock(base, 8453)).toBeNull();
    expect(graceRelayBlock(base, 84532)).toBe('notServed');
    expect(graceRelayBlock({ ...base, relayKey: false }, 8453)).toBe('noKey');
    expect(graceRelayBlock({ ...base, retryPassArmed: false }, 8453)).toBe('retryOff');
    expect(graceRelayBlock('unread', 8453)).toBe('unknown');
    expect(graceRelayBlock(undefined, 8453)).toBe('unknown');
  });
});

describe('readGraceSale fill verdict (#3334 Codex r2, r5)', () => {
  const view = {
    live: true, byAnyone: true, orderHash: HASH, lot: 1n, startTime: 1n, endTime: 2n, startPrice: 0n,
    minPrice: 0n, floorNow: 0n, priceNow: 0n, guardedBound: 0n, route: 2, sizing: 2,
    namedTaker: '0x0000000000000000000000000000000000000000', namedTakerRefused: false,
  };
  function ans<T>(x: T | 'fail' | undefined, d: T): T {
    if (x === 'fail') throw new Error('node');
    return x ?? d;
  }
  type Answers = { dead?: boolean | 'fail'; route?: readonly [boolean, number] | 'fail'; outageEnd?: bigint | 'fail'; sizing?: number };
  const client = (a: Answers) =>
    ({
      readContract: async ({ functionName }: { functionName: string }) => {
        switch (functionName) {
          case 'graceSaleEnabled': return true;
          case 'graceSaleWindow': return [1n, 2n, 1n, true, false, 0n];
          case 'getGraceSale': return { ...view, sizing: a.sizing ?? view.sizing };
          case 'getLoanDetails': return { borrowerTokenId: 9n };
          case 'isPositionRouteDead': return ans(a.dead, false);
          case 'graceSaleRouteNow': return ans(a.route, [true, 2] as const);
          case 'getSequencerOutageWindow': return [0n, ans(a.outageEnd, 0n)];
          default: throw new Error(functionName);
        }
      },
    }) as never;
  const diamond = '0x0000000000000000000000000000000000000001';
  const fill = async (a: Answers) => (await readGraceSale(client(a), diamond, 1n)).order?.fill;

  it('is open when every check reads clear', async () => {
    expect(await fill({})).toEqual({ blocks: [], unknownChecks: [] });
  });
  it('names a moved position, a sale route for a whole lot, and an outage', async () => {
    expect((await fill({ dead: true }))?.blocks).toEqual(['moved']);
    expect((await fill({ route: [true, 0] }))?.blocks).toEqual(['routeSale']);
    expect((await fill({ route: [false, 0] }))?.blocks).toEqual([]);
    expect((await fill({ route: [true, 0], sizing: 1 }))?.blocks).toEqual([]);
    expect((await fill({ outageEnd: 99_999_999_999n }))?.blocks).toEqual(['outage']);
  });
  it('keeps a failed read unknown, never clear', async () => {
    expect(await fill({ dead: 'fail', route: 'fail', outageEnd: 'fail' })).toEqual({
      blocks: [],
      unknownChecks: expect.arrayContaining(['moved', 'routeSale', 'outage']),
    });
  });
});
