import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { copy } from '../content/copy';
import { renderMarkup } from '../components/analytics/staticMarkup';
import { graceRelayBlock, readGraceRelayPosture, readGraceSale, shownToBuyersFor, type GraceFillBlock, type GraceSaleOrder } from './graceSale';
import { LiveOrder, checkOwnOrder, localDateTimeToSeconds, ownOrderReceipt, reviewStands } from '../components/GraceSaleCard';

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

describe('the review of the holder\'s own order (#4944 r6)', () => {
  const buyer = '0x' + '11'.repeat(20);
  const form = { chainId: 84532, loanId: 7, lot: '1.5', start: '100', min: '90', end: '2030-01-01T10:00', buyer };

  it('takes an empty buyer as anyone, and refuses the zero address the contract would read that way', () => {
    const base = {
      ...form, collateralDecimals: 18, principalDecimals: 6, pledged: 2n * 10n ** 18n,
      graceEnd: localDateTimeToSeconds('2030-01-02T00:00')!, now: localDateTimeToSeconds('2029-12-31T00:00')!,
    };
    expect(checkOwnOrder({ ...base, buyer: '  ' }).buyer).toBeNull();
    expect(checkOwnOrder({ ...base, buyer: '0x' + '0'.repeat(40) }).buyer).toBe('invalid');
    expect(checkOwnOrder({ ...base, buyer: ' 0x' + '0'.repeat(40) + ' ' }).buyer).toBe('invalid');
  });

  it('stands only while the form says what was reviewed, for the same loan', () => {
    expect(reviewStands(null, form)).toBe(false);
    expect(reviewStands(form, { ...form })).toBe(true);
    for (const edit of [
      { buyer: '' }, { buyer: '0x' + '22'.repeat(20) }, { lot: '1' }, { start: '99' }, { min: '1' },
      { end: '2030-01-01T11:00' }, { loanId: 8 }, { chainId: 1 },
    ]) {
      expect(reviewStands(form, { ...form, ...edit })).toBe(false);
    }
  });

  it('names the whole buyer address, or anyone, and both prices', () => {
    const o = { lot: 15n * 10n ** 17n, start: 100_000_000n, min: 90_000_000n, end: 1_900_000_000, buyer: buyer as `0x${string}` };
    const usd = { decimals: 6, symbol: 'USDC' };
    const eth = { decimals: 18, symbol: 'WETH' };
    const named = ownOrderReceipt(o, usd, eth);
    for (const part of [buyer, '100 USDC', '90 USDC']) expect(named.youReceive).toContain(part);
    expect(named.youLock).toContain('1.5 WETH');
    const open = ownOrderReceipt({ ...o, buyer: null }, usd, eth);
    expect(open.youReceive).toContain('Anyone may buy');
    for (const part of ['100 USDC', '90 USDC']) expect(open.youReceive).toContain(part);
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
  const HOLDER = '0x' + '22'.repeat(20);
  function ans<T>(x: T | 'fail' | undefined, d: T): T {
    if (x === 'fail') throw new Error('node');
    return x ?? d;
  }
  type Answers = { dead?: boolean | 'fail'; route?: readonly [boolean, number] | 'fail'; outageEnd?: bigint | 'fail'; sizing?: number; own?: boolean; exit?: number | 'fail' };
  const client = (a: Answers) =>
    ({
      readContract: async ({ address, functionName, args }: { address: string; functionName: string; args?: readonly unknown[] }) => {
        switch (functionName) {
          case 'graceSaleEnabled': return true;
          case 'graceSaleWindow': return [1n, 2n, 1n, true, false, 0n];
          case 'getGraceSale': return { ...view, sizing: a.sizing ?? view.sizing, byAnyone: !a.own };
          case 'getLoanDetails': return { borrowerTokenId: 9n };
          case 'isPositionRouteDead': return ans(a.dead, false);
          case 'ownerOf':
            if (address === diamond) throw new Error('the Diamond serves no ownerOf');
            return HOLDER;
          case 'isPositionRetired': return false;
          case 'positionExitOf': {
            if (args?.[0] !== HOLDER) throw new Error('not the holder');
            return ans(a.exit, 0);
          }
          case 'graceSaleRouteNow': return ans(a.route, [true, 2] as const);
          case 'getSequencerOutageWindow': return [0n, ans(a.outageEnd, 0n)];
          default: throw new Error(functionName);
        }
      },
    }) as never;
  // A recorded Diamond: the holder is read from the PositionNFT its record names.
  const diamond = getDeployment(84532)!.diamond as `0x${string}`;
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
  it('stops the holder’s own order while their positions are locked, and never an order by anyone', async () => {
    expect(await fill({ own: true, exit: 2 })).toEqual({ blocks: ['locked'], unknownChecks: [] });
    // Under the payout delay the fill still goes through.
    expect(await fill({ own: true, exit: 1 })).toEqual({ blocks: [], unknownChecks: [] });
    expect(await fill({ own: true, exit: 'fail' })).toEqual({ blocks: [], unknownChecks: ['locked'] });
    expect(await fill({ exit: 2 })).toEqual({ blocks: [], unknownChecks: [] });
  });
  it('keeps a failed read unknown, never clear', async () => {
    expect(await fill({ dead: 'fail', route: 'fail', outageEnd: 'fail' })).toEqual({
      blocks: [],
      unknownChecks: expect.arrayContaining(['moved', 'routeSale', 'outage']),
    });
  });
});

describe('LiveOrder: what the card says about a locked holder’s order', () => {
  const order = (blocks: GraceFillBlock[]): GraceSaleOrder => ({
    byAnyone: false, orderHash: `0x${'ab'.repeat(32)}`, lot: 1n, startTime: 1, endTime: 100, startPrice: 5n, minPrice: 4n,
    floorNow: 4n, priceNow: 5n, guardedBound: 0n, route: 255, sizing: 0, namedTaker: null, namedTakerRefused: false,
    fill: { blocks, unknownChecks: [] },
  });
  const meta = { decimals: 0, symbol: 'T' } as never;
  const card = (blocks: GraceFillBlock[]) =>
    renderMarkup(
      createElement(LiveOrder, {
        order: order(blocks), mine: true, poster: null, viewer: null, relayShown: { shown: 'yes', lastError: null },
        relayBlock: null, now: 10, principalMeta: meta, collateralMeta: meta,
      }),
    );

  it('does not call it open or offer it to any buyer, and says why', () => {
    const r = card(['locked']);
    expect(r.text).toContain(copy.graceSale.pausedTitle);
    expect(r.textOf('grace-sale-paused')).toBe(copy.graceSale.pausedLocked);
    expect(r.text).not.toContain(copy.graceSale.liveTitle);
    expect(r.text).not.toContain(copy.graceSale.anyBuyerLine);
  });

  it('still reads as open to any buyer with no block', () => {
    const r = card([]);
    expect(r.text).toContain(copy.graceSale.liveTitle);
    expect(r.text).toContain(copy.graceSale.anyBuyerLine);
  });
});
