/**
 * loanAssetList.ts: after the first read only new loans are read, and nothing
 * unread is taken as read.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FULL_READ_MS, loanAssetsNow, resetLoanAssetLists } from '../src/loanAssetList';

const asset = (n: number): string => `0x${n.toString(16).padStart(40, '0')}`;
const CHAIN = 84532;
const DIAMOND = asset(99) as `0x${string}`;

interface Loan {
  lent: number;
  lentType?: number;
  pledged: number; // 0 = a basket: its legs are `legs`
  pledgedType?: number;
  legs?: number[];
  closed?: boolean;
  silent?: boolean;
}

/** Loans by id, from 1. */
function world(book: Loan[]) {
  const read: number[] = [];
  const asked: string[] = [];
  const w = { book, read, asked, failCounts: false, failPage: false };
  const active = () => w.book.map((l, i) => ({ l, id: BigInt(i + 1) })).filter(({ l }) => !l.closed);
  const client = {
    readContract: async ({ functionName, args = [] }: { functionName: string; args?: readonly bigint[] }) => {
      asked.push(functionName);
      if (functionName === 'getGlobalCounts') {
        if (w.failCounts) throw new Error('no answer');
        return [BigInt(w.book.length), 0n];
      }
      if (functionName === 'getActiveLoansCount') return BigInt(active().length);
      if (w.failPage) throw new Error('no answer');
      return active().slice(Number(args[0]), Number(args[0] + args[1])).map(({ id }) => id);
    },
    multicall: async ({ contracts }: { contracts: { functionName: string; args: readonly [bigint] }[] }) =>
      contracts.map(({ functionName, args: [id] }) => {
        const l = w.book[Number(id) - 1];
        if (functionName === 'getLoanCollateral') return { status: 'success', result: [1, (l.legs ?? []).map((n) => ({ asset: asset(n) }))] };
        read.push(Number(id));
        if (l.silent) return { status: 'failure', error: new Error('no answer') };
        return {
          status: 'success',
          result: {
            principalAsset: asset(l.lent),
            assetType: l.lentType ?? 0,
            collateralAsset: asset(l.pledged),
            collateralAssetType: l.pledgedType ?? 0,
            status: l.closed ? 1 : 0,
          },
        };
      }),
  };
  return Object.assign(w, {
    now: async (stopAtMs?: number, diamond = DIAMOND) => {
      read.length = 0;
      asked.length = 0;
      const out = await loanAssetsNow(client as never, CHAIN, diamond, 0, stopAtMs);
      return { ...out, assets: out.assets.map((a) => Number(a)) };
    },
  });
}

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeEach(() => {
  resetLoanAssetLists();
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => vi.useRealTimers());

describe('loanAssetsNow', () => {
  it('takes both ERC-20 sides of an active loan once each, and a basket loan by its legs', async () => {
    const w = world([
      { lent: 1, pledged: 2 },
      { lent: 1, pledged: 3, pledgedType: 1 }, // NFT collateral: only the lent side
      { lent: 4, lentType: 1, pledged: 5 }, // NFT rental: only the ERC-20 side
      { lent: 6, pledged: 0, legs: [9, 2] },
      { lent: 7, pledged: 8, closed: true },
      { lent: 10, pledged: 11, silent: true },
    ]);
    expect(await w.now()).toEqual({ assets: [1, 2, 5, 6, 9], cutShort: false, unread: 1 });
  });

  it('reads only the new loans after that, and the whole book again when it is due', async () => {
    const w = world([{ lent: 1, pledged: 2 }, { lent: 1, pledged: 3 }]);
    await w.now();
    expect((await w.now()).assets).toEqual([1, 2, 3]);
    expect(w.asked).toEqual(['getGlobalCounts']);
    expect(w.read).toEqual([]);

    w.book.push({ lent: 4, pledged: 2 });
    expect((await w.now()).assets).toEqual([1, 2, 3, 4]);
    expect(w.read).toEqual([3]);

    // A closed loan's asset leaves only with the whole read.
    w.book[1].closed = true;
    expect((await w.now()).assets).toEqual([1, 2, 3, 4]);
    later(FULL_READ_MS);
    expect((await w.now()).assets).toEqual([1, 2, 4]);
    expect(w.read).toEqual([1, 3]);
  });

  it('asks a loan that did not answer again on the next run', async () => {
    const w = world([{ lent: 1, pledged: 2 }]);
    await w.now();
    w.book.push({ lent: 1, pledged: 3, silent: true });
    expect(await w.now()).toMatchObject({ assets: [1, 2], unread: 1 });
    w.book[1].silent = false;
    expect((await w.now()).assets).toEqual([1, 2, 3]);
    expect(w.read).toEqual([2]);
  });

  it('keeps what it knew when the whole read leaves a loan unanswered or a page unread', async () => {
    const w = world([{ lent: 1, pledged: 2 }]);
    await w.now();
    w.book[0].silent = true;
    later(FULL_READ_MS);
    expect(await w.now()).toMatchObject({ assets: [1, 2], unread: 1 });
    later(FULL_READ_MS);
    w.failPage = true;
    expect((await w.now()).assets).toEqual([1, 2]);
    // An unfinished read is made again on the next run, not when next due.
    w.failPage = false;
    w.book[0].silent = false;
    await w.now();
    expect(w.read).toEqual([1]);
  });

  it('leaves out nothing for good when the run stops it', async () => {
    const w = world([{ lent: 1, pledged: 2 }]);
    expect(await w.now(Date.now() - 1)).toEqual({ assets: [], cutShort: true, unread: 0 });
    expect(w.read).toEqual([]);
    expect((await w.now()).assets).toEqual([1, 2]);
    w.book.push({ lent: 1, pledged: 3 });
    expect((await w.now(Date.now() - 1)).cutShort).toBe(true);
    expect((await w.now()).assets).toEqual([1, 2, 3]);
  });

  it('reads the book when the highest id did not answer, and starts over on a lower id or a new Diamond', async () => {
    const w = world([{ lent: 1, pledged: 2 }, { lent: 3, pledged: 4 }]);
    w.failCounts = true;
    expect((await w.now()).assets).toEqual([1, 2, 3, 4]);
    w.failCounts = false;
    await w.now();
    w.book = [{ lent: 5, pledged: 6 }];
    expect((await w.now()).assets).toEqual([5, 6]);
    w.book = [{ lent: 7, pledged: 8 }];
    expect((await w.now(undefined, asset(98) as `0x${string}`)).assets).toEqual([7, 8]);
  });
});

it('only the confidence pass reads this list: no close-out may rest on remembered loans', () => {
  const dir = new URL('../src/', import.meta.url);
  const users = readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith('.ts') && readFileSync(new URL(f, dir), 'utf8').includes("/loanAssetList'"));
  expect(users).toEqual(['liquidityConfidence.ts']);
});
