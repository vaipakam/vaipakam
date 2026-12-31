/**
 * offerBook.ts: a small book is read whole; a larger one follows the log, and
 * nothing that went wrong with a read leaves an offer out for good.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FULL_READ_MS, OFFER_EVENTS, offersNamed, readOfferBook, resetOfferBooks, SMALL_BOOK } from '../src/offerBook';

const DIAMOND = `0x${'9'.repeat(40)}` as `0x${string}`;
const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;

interface Entry { amountFilled: bigint; state: number }

function world(n: number) {
  const book = new Map<bigint, Entry>();
  for (let i = 1; i <= n; i += 1) book.set(BigInt(i), { amountFilled: 0n, state: 0 });
  const events: { block: bigint; id: bigint }[] = [];
  const asked: string[] = [];
  const w = {
    book, events, asked, head: 1000n, requests: 0, silent: new Set<bigint>(), failLogs: false, failPages: false, failBlock: false,
    /** Something happens to an offer, in a new block. */
    happen(id: bigint, e: Partial<Entry> = {}, seen = true) {
      w.head += 1n;
      book.set(id, { ...(book.get(id) ?? { amountFilled: 0n, state: 0 }), ...e });
      if (seen) events.push({ block: w.head, id });
    },
  };
  const open = () => [...book].filter(([, e]) => e.state === 0 || e.state === 4).map(([id]) => id);
  const raw = (id: bigint) => ({
    id, creator: A(Number(id)), offerType: Number(id % 2n), accepted: book.get(id)!.state === 1, assetType: 0, collateralAssetType: 0,
    lendingAsset: A(1), collateralAsset: A(2), durationDays: 30n, amount: 1n, amountMax: 10n, amountFilled: book.get(id)!.amountFilled,
    interestRateBpsMax: 5n, fillMode: 0, useFullTermInterest: false, allowsPartialRepay: false,
  });
  const client = {
    getBlockNumber: async () => {
      w.requests += 1;
      if (w.failBlock) throw new Error('no answer');
      return w.head;
    },
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      w.requests += 1;
      asked.push(`logs ${fromBlock}-${toBlock}`);
      if (w.failLogs) throw new Error('no answer');
      return events.filter((e) => e.block >= fromBlock && e.block <= toBlock).map((e) => ({ args: { offerId: e.id } }));
    },
    readContract: async ({ functionName, args = [] }: { functionName: string; args?: readonly bigint[] }) => {
      w.requests += 1;
      if (functionName === 'getActiveOffersCount') return BigInt(open().length);
      if (w.failPages) throw new Error('no answer');
      return open().slice(Number(args[0]), Number(args[0] + args[1]));
    },
    multicall: async ({ contracts }: { contracts: { functionName: string; args: readonly [bigint] }[] }) => {
      w.requests += 1;
      return contracts.map(({ functionName, args }) => {
        if (functionName === 'getActiveOffersCount') return { status: 'success', result: BigInt(open().length) };
        const id = args[0];
        asked.push(`${functionName} ${id}`);
        if (w.silent.has(id)) return { status: 'failure', error: new Error(`no answer ${id} ${functionName}`) };
        return { status: 'success', result: functionName === 'getOfferState' ? book.get(id)!.state : raw(id) };
      });
    },
  };
  const read = async (diamond = DIAMOND, stop = () => false) => {
    asked.length = 0;
    w.requests = 0;
    vi.setSystemTime(Date.now() + 60_000);
    return readOfferBook({ client, diamond, chainId: 84532 } as never, 0, stop);
  };
  return Object.assign(w, {
    read,
    /** Two reads of a large book bring it to following the log. */
    settle: async () => {
      await read();
      await read();
    },
    hydrated: () => asked.filter((a) => a.startsWith('getOffer ')).map((a) => Number(a.slice(9))),
  });
}

const ids = (r: { offers: { id: bigint }[] }) => r.offers.map((o) => Number(o.id)).sort((a, b) => a - b);
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(1_800_000_000_000);
  resetOfferBooks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a small book', () => {
  it('is read whole every run, in three requests, with no log', async () => {
    const w = world(SMALL_BOOK);
    for (let i = 0; i < 3; i += 1) {
      const r = await w.read();
      expect(ids(r)).toEqual(upTo(SMALL_BOOK));
      expect(w.requests).toBe(3);
      expect(w.asked.some((a) => a.startsWith('logs'))).toBe(false);
    }
  });
  it('gives an offer a new number only when it changed', async () => {
    const w = world(3);
    const a = await w.read();
    w.happen(2n, { amountFilled: 4n });
    const b = await w.read();
    const rev = (r: typeof a, id: bigint) => r.offers.find((o) => o.id === id)!.rev;
    expect(rev(b, 1n)).toBe(rev(a, 1n));
    expect(rev(b, 2n)).not.toBe(rev(a, 2n));
  });
  it('is empty when the network says so', async () => {
    expect(await world(0).read()).toEqual({ offers: [], listed: 0 });
  });
});

describe('a large book', () => {
  it('reads nothing but the block, the log and the count while nothing happens', async () => {
    const w = world(100);
    await w.settle();
    w.head += 5n;
    const r = await w.read();
    expect(ids(r)).toEqual(upTo(100));
    expect(w.requests).toBe(3);
    expect(w.hydrated()).toEqual([]);
  });
  it('reads a new, a changed and a closed offer, twice each', async () => {
    const w = world(100);
    await w.settle();
    w.happen(101n);
    w.happen(7n, { amountFilled: 4n });
    w.happen(8n, { state: 2 });
    w.happen(9n, { state: 1 });
    let r = await w.read();
    expect(w.hydrated()).toEqual([101, 7, 8, 9]);
    expect(ids(r)).toEqual(upTo(101).filter((i) => i !== 8 && i !== 9));
    expect(r.offers.find((o) => o.id === 7n)!.amountFilled).toBe(4n);
    w.head += 5n;
    await w.read();
    expect(w.hydrated(), 'the second look').toEqual([101, 7, 8, 9]);
    w.head += 5n;
    r = await w.read();
    expect(w.hydrated()).toEqual([]);
    expect(r.offers).toHaveLength(99);
  });
  it('puts a replaced block right on the second look', async () => {
    const w = world(100);
    await w.settle();
    w.happen(7n, { state: 2 });
    expect(ids(await w.read())).not.toContain(7);
    // The block that closed offer 7 is gone; another one filled it in part.
    w.events.length = 0;
    w.events.push({ block: w.head, id: 7n });
    w.book.set(7n, { state: 0, amountFilled: 2n });
    w.head += 1n;
    expect((await w.read()).offers.find((o) => o.id === 7n)?.amountFilled).toBe(2n);
  });
  it('covers the blocks of a log read that failed, and keeps the book meanwhile', async () => {
    const w = world(100);
    await w.settle();
    w.happen(101n);
    w.failLogs = true;
    expect(ids(await w.read())).toEqual(upTo(100));
    w.failLogs = false;
    w.head += 5n;
    expect(ids(await w.read())).toEqual(upTo(101));
    w.failBlock = true;
    expect(ids(await w.read())).toEqual(upTo(101));
  });
  it('reads the book whole when its log could not be read twice in a row', async () => {
    const w = world(100);
    await w.settle();
    w.happen(101n);
    w.failLogs = true;
    expect(ids(await w.read())).toEqual(upTo(100));
    expect(ids(await w.read())).toEqual(upTo(101));
    // From there it is one missed read again.
    w.happen(102n);
    expect(ids(await w.read())).toEqual(upTo(101));
  });
  it('asks an offer that did not answer again', async () => {
    const w = world(100);
    await w.settle();
    w.happen(101n);
    w.silent.add(101n);
    expect(ids(await w.read())).toEqual(upTo(100));
    for (let i = 0; i < 3; i += 1) {
      w.head += 5n;
      await w.read();
    }
    w.silent.clear();
    w.head += 5n;
    expect(ids(await w.read())).toEqual(upTo(101));
  });
  it('reads the whole book when the count does not agree', async () => {
    const w = world(100);
    await w.settle();
    w.happen(101n, {}, false);
    // Not within three minutes of the last whole read.
    for (let i = 0; i < 4 && w.hydrated().length !== 101; i += 1) {
      w.head += 1n;
      await w.read();
    }
    expect(ids(await w.read())).toEqual(upTo(101));
  });
  it('reads the whole book when it is due, far behind, or for a new Diamond', async () => {
    const w = world(100);
    await w.settle();
    vi.setSystemTime(Date.now() + FULL_READ_MS);
    await w.read();
    expect(w.hydrated()).toHaveLength(100);
    w.head += 6_000n;
    await w.read();
    expect(w.hydrated()).toHaveLength(100);
    await w.read(A(5) as `0x${string}`);
    expect(w.hydrated()).toHaveLength(100);
  });
  it('reads an event from just before the whole read, which a slow node can miss', async () => {
    const w = world(100);
    await w.settle();
    w.book.set(7n, { state: 0, amountFilled: 3n });
    w.events.push({ block: w.head - 2n, id: 7n });
    w.head += 1n;
    expect((await w.read()).offers.find((o) => o.id === 7n)?.amountFilled).toBe(3n);
  });
  it('repeats a whole read that did not finish, using what is kept', async () => {
    const w = world(100);
    await w.settle();
    vi.setSystemTime(Date.now() + FULL_READ_MS);
    w.failPages = true;
    expect(ids(await w.read())).toEqual(upTo(100));
    w.failPages = false;
    await w.read();
    expect(w.hydrated()).toHaveLength(100);
  });
  it('hands out offers a run may write into', async () => {
    const w = world(100);
    await w.settle();
    (await w.read()).offers[0].amountFilled = 9n;
    w.head += 1n;
    expect((await w.read()).offers[0].amountFilled).toBe(0n);
  });
});

describe('the events', () => {
  it('covers every way the book moves', () => {
    const names = OFFER_EVENTS.map((e) => e.name);
    for (const n of ['OfferCreated', 'OfferAccepted', 'OfferCanceled', 'OfferClosed', 'OfferMatched']) expect(names).toContain(n);
  });
  it('takes each offer an event names, once', () => {
    expect(offersNamed([{ args: { offerId: 1n, loanId: 5n } }, { args: { lenderOfferId: 1n, borrowerOfferId: 2n } }, { args: { offerIds: [3n] } }, {}])).toEqual([1n, 2n, 3n]);
  });
});

describe('what is remembered', () => {
  it('reaches the matcher alone', () => {
    const dir = new URL('../src/', import.meta.url);
    const users = (module: string) =>
      readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((f) => f.endsWith('.ts') && new RegExp(`from '\\.{1,2}/${module}'`).test(readFileSync(new URL(f, dir), 'utf8')))
        .sort();
    expect(users('pairMemory')).toEqual(['matcher.ts']);
    // The check borrows only the way an offer is lifted from its reading.
    expect(users('offerBook')).toEqual(['matcher.ts', 'pairRuleCheck.ts']);
    expect(users('pairRuleCheck')).toEqual(['matcher.ts']);
  });
});
