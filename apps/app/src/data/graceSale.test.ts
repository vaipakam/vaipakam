import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { GRACE_RELAY_STATUSES, gracePostureBlock, graceWillRetry } from '@vaipakam/lib/graceRelay';
import { copy } from '../content/copy';
import { renderMarkup } from '../components/analytics/staticMarkup';
import { DEFAULT_ROUTE, graceOrderExpired, gracePostingOpen, graceOrderSending, graceRelayBlock, readGraceRelayPosture, readGraceSale, shownToBuyersFor, type GraceFillBlock, type GraceOrderSending, type GraceSaleOrder } from './graceSale';
import { LiveOrder, relayBlockLine, checkOwnOrder, localDateTimeToSeconds, ownOrderReceipt, reviewStands, anyoneOrderReceipt } from '../components/GraceSaleCard';

const HASH = '0x' + 'ab'.repeat(32);

describe('DEFAULT_ROUTE (#5020)', () => {
  it('numbers the default’s routes as the contract lists them', () => {
    const src = readFileSync(new URL('../../../../contracts/src/libraries/LibDefaultRoute.sol', import.meta.url), 'utf8');
    const names = /enum Route \{([^}]*)\}/.exec(src)![1].split(',').map((n) => n.trim());
    expect(DEFAULT_ROUTE).toEqual(Object.fromEntries(names.map((n, i) => [n, i])));
  });
});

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
    const p = { retryPassArmed: true, chains: [{ chainId: 8453, block: null }] };
    expect(await readGraceRelayPosture('https://agent', ok(p))).toEqual(p);
    expect(await readGraceRelayPosture('https://agent', ok({ retryPassArmed: true }))).toBe('unread');
    expect(await readGraceRelayPosture(null, ok(p))).toBe('absent');
    const failing = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch;
    expect(await readGraceRelayPosture('https://agent', failing)).toBe('unread');
  });

  const base = { retryPassArmed: true, chains: [{ chainId: 8453, block: null }, { chainId: 1, block: 'not_set_up_here' as const }] };
  it('names what stops the sending, and unknown when the posture is unread', () => {
    expect(graceRelayBlock(base, 8453)).toBeNull();
    expect(graceRelayBlock(base, 1)).toBe('not_set_up_here');
    expect(graceRelayBlock(base, 84532)).toBe('network_not_served');
    expect(graceRelayBlock({ ...base, retryPassArmed: false }, 8453)).toBe('retry_off');
    expect(graceRelayBlock('unread', 8453)).toBe('unknown');
    expect(graceRelayBlock(undefined, 8453)).toBe('unknown');
  });

  it('gives every reason its own line, and none when nothing stops it', () => {
    expect(relayBlockLine(null)).toBeNull();
    for (const b of ['network_not_served', 'not_set_up_here', 'retry_off', 'unknown'] as const) {
      expect(relayBlockLine(b), b).toBeTruthy();
    }
  });

  it('promises another try only while one will come', () => {
    const row = (status: string) => ({
      orderHash: HASH, poster: '0x1', byAnyone: false, endTime: 1,
      relay: { status, attempts: 1, lastAttemptAt: 1, acknowledgedAt: null, lastError: 'relay_budget' },
    });
    const of = (status: string, posture: Parameters<typeof graceOrderSending>[2] = base) =>
      graceOrderSending(row(status), HASH, posture, 8453);
    expect(of('failed')).toEqual({ shown: 'failed', lastError: 'relay_budget', block: null, retried: true });
    expect(of('failed', { ...base, retryPassArmed: false })).toMatchObject({ block: 'retry_off', retried: false });
    expect(of('sent', 'unread')).toMatchObject({ block: 'unknown', retried: false });
    expect(of('acknowledged', 'unread')).toMatchObject({ shown: 'yes', block: null, retried: false });
    expect(of('ended')).toMatchObject({ block: null, retried: false });
    expect(graceOrderSending(null, HASH, base, 8453)).toMatchObject({ shown: 'unknown', retried: true });
    for (const status of [...GRACE_RELAY_STATUSES, null]) {
      for (const posture of [base, { ...base, retryPassArmed: false }]) {
        expect(graceOrderSending(status ? row(status) : null, HASH, posture, 8453).retried).toBe(
          graceWillRetry(status, posture.retryPassArmed, gracePostureBlock(posture, 8453) !== null),
        );
      }
    }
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
  type Answers = { dead?: boolean | 'fail'; route?: readonly [boolean, number] | 'fail'; outageEnd?: bigint | 'fail'; sizing?: number; own?: boolean; opensAt?: bigint; waits?: boolean; exit?: number | 'fail' };
  const client = (a: Answers) =>
    ({
      readContract: async ({ address, functionName, args }: { address: string; functionName: string; args?: readonly unknown[] }) => {
        switch (functionName) {
          case 'graceSaleEnabled': return true;
          case 'graceSaleWindow': return [1n, 2n, 1n, true, false, 0n, a.opensAt ?? 0n];
          case 'getGraceSale': return { ...view, sizing: a.sizing ?? view.sizing, byAnyone: !a.own, priceWaits: a.waits ?? false };
          case 'getLoanDetails': return { borrowerTokenId: 9n };
          case 'isPositionRouteDead': return ans(a.dead, false);
          case 'holderOf':
            if (address === diamond) throw new Error('the Diamond serves no holderOf');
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
  it('names an outage for the holder’s own order too, and a price the network does not vouch for', async () => {
    expect((await fill({ own: true, outageEnd: 99_999_999_999n }))?.blocks).toEqual(['outage']);
    expect((await fill({ waits: true }))?.blocks).toEqual(['priceWaits']);
  });
  it('reads when the holder may post, and a locked account by name', async () => {
    const at = async (opensAt: bigint) => (await readGraceSale(client({ opensAt }), diamond, 1n)).holderOpensAt;
    expect(await at(5n)).toBe(5);
    expect(await at(2n ** 256n - 1n)).toBe('locked');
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
  const confirmed: GraceOrderSending = { shown: 'yes', lastError: null, block: null, retried: false };
  const card = (blocks: GraceFillBlock[], sending = confirmed) =>
    renderMarkup(
      createElement(LiveOrder, {
        order: order(blocks), mine: true, poster: null, viewer: null, sending,
        now: 10, principalMeta: meta, collateralMeta: meta,
      }),
    );

  it('does not call it open or offer it to any buyer, and says why', () => {
    const r = card(['locked']);
    expect(r.text).toContain(copy.graceSale.pausedTitle);
    expect(r.textOf('grace-sale-paused')).toBe(copy.graceSale.pausedLocked);
    expect(r.text).not.toContain(copy.graceSale.liveTitle);
    expect(r.text).not.toContain(copy.graceSale.anyBuyerLine);
  });

  it('says what a recorded order means for a repayment, also once no buyer can fill it', () => {
    const at = (o: Partial<GraceSaleOrder>, now: number) =>
      renderMarkup(
        createElement(LiveOrder, {
          order: { ...order([]), ...o }, mine: false, poster: null, viewer: null, sending: confirmed,
          now, principalMeta: meta, collateralMeta: meta,
        }),
      ).textOf('grace-sale-cure');
    const moved = { fill: { blocks: ['moved' as const], unknownChecks: [] } };
    for (const [o, now] of [[{}, 10], [{}, 200], [moved, 10]] as const) {
      // The holder's own order gives way to a repayment once its end passed.
      expect(at(o, now)).toBe(now > 100 ? copy.graceSale.clearedByRepay : copy.graceSale.repayHeld);
      expect(at({ ...o, byAnyone: true }, now)).toBe(copy.graceSale.clearedByRepay);
    }
  });

  it('shows no price while the network does not vouch for it', () => {
    const r = card(['priceWaits']);
    expect(r.textOf('grace-sale-paused')).toBe(copy.graceSale.pausedPriceWaits);
    expect(r.text).toContain(copy.graceSale.priceWaitsLine);
    expect(r.text).not.toContain('5 T');
  });

  it('still reads as open to any buyer with no block', () => {
    const r = card([]);
    expect(r.text).toContain(copy.graceSale.liveTitle);
    expect(r.text).toContain(copy.graceSale.anyBuyerLine);
  });

  it('says beside a failed sending whether it is tried again', () => {
    const failed: GraceOrderSending = { shown: 'failed', lastError: 'relay_budget', block: null, retried: true };
    expect(card([], failed).textOf('grace-sale-relay-block')).toBe(copy.graceSale.shownRetried);
    const off = card([], { ...failed, block: 'retry_off', retried: false });
    expect(off.textOf('grace-sale-relay-block')).toBe(copy.graceSale.relayRetryOff);
    expect(off.text).not.toContain(copy.graceSale.shownRetried);
  });
});

describe('anyoneOrderReceipt: who reviews the order anyone may post', () => {
  const p = { decimals: 0, symbol: 'P' };
  const c = { decimals: 0, symbol: 'C' };
  const of = (viewer: 'holder' | 'other' | 'unknown', startPrice = 0n) =>
    anyoneOrderReceipt(viewer, { lot: 70n, startPrice }, 1_800_000_000, p as never, c as never);

  it('says only the gas is at risk to a wallet known not to hold the position', () => {
    expect(of('other').youCanLose).toBe(copy.graceSale.anyoneReceipt.youCanLose);
    for (const v of ['holder', 'unknown'] as const) {
      expect(of(v).youCanLose).not.toContain(copy.graceSale.anyoneReceipt.youCanLose);
      expect(of(v).youLock).toContain('70 C');
      expect(of(v).youCanLose).toContain(copy.graceSale.planStartFloor);
      expect(of(v).youCanLose).toContain(copy.graceSale.atDefault);
      expect(of(v, 90n).youCanLose).toContain(copy.graceSale.planStart('90 P'));
    }
  });
});

describe('the grace sale’s exact times', () => {
  const dueAt = 1_000;
  const graceEnd = 2_000;

  it('opens posting by anyone only after the due second and before the grace end', () => {
    expect(gracePostingOpen(dueAt, graceEnd, dueAt)).toBe(false);
    expect(gracePostingOpen(dueAt, graceEnd, dueAt + 1)).toBe(true);
    expect(gracePostingOpen(dueAt, graceEnd, graceEnd - 1)).toBe(true);
    expect(gracePostingOpen(dueAt, graceEnd, graceEnd)).toBe(false);
  });

  it('keeps an order valid in its end second', () => {
    expect(graceOrderExpired(1_500, 1_500)).toBe(false);
    expect(graceOrderExpired(1_500, 1_501)).toBe(true);
  });
});
