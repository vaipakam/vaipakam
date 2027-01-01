import { beforeEach, describe, expect, it, vi } from 'vitest';

const pages = vi.hoisted(() => ({ by: {} as Record<string, unknown>, asked: [] as string[] }));
vi.mock('./indexer', () => ({
  indexerConfigured: () => true,
  fetchNotifications: async (_chain: number, addr: string) => {
    pages.asked.push(addr);
    return pages.by[addr.toLowerCase()] ?? null;
  },
}));
vi.mock('./protectedAccount', () => ({ useRetiredAccountsOf: () => ({}) }));

import { readBell } from './notifications';

const ME = `0x${'aa'.repeat(20)}` as const;
const OLD = `0x${'b1'.repeat(20)}` as const;
const OTHER = `0x${'c2'.repeat(20)}` as const;
const row = (id: number, blockNumber: number | null, logIndex = 0) => ({ id, blockNumber, logIndex, kind: 'maturity_1d' });
const page = (address: string, rows: unknown[], chainId = 1) => ({ chainId, address, notifications: rows, nextBefore: null });

beforeEach(() => {
  pages.by = { [ME]: page(ME, [row(5, 90), row(1, 10)]), [OLD]: page(OLD, [row(4, 90, 3), row(2, 50)]) };
  pages.asked = [];
});

describe('readBell (#5123)', () => {
  it('joins the rows of a managed account to the wallet’s own, newest first, each with its account', async () => {
    const bell = await readBell(1, ME, [OLD]);
    expect(bell!.notifications.map((r) => [r.id, r.account])).toEqual([
      [4, OLD],
      [5, null],
      [2, OLD],
      [1, null],
    ]);
    expect(bell!.incomplete).toBe(false);
  });

  it('asks only its own inbox for a wallet that manages no other account', async () => {
    expect((await readBell(1, ME, []))!.incomplete).toBe(false);
    expect((await readBell(1, ME, [ME]))!.notifications.map((r) => r.id)).toEqual([5, 1]);
    expect(pages.asked).toEqual([ME, ME]);
  });

  it('says rows may be missing when an account’s inbox, or the list of accounts, was not read', async () => {
    const one = await readBell(1, ME, [OLD, OTHER]);
    expect(one!.incomplete).toBe(true);
    expect(one!.notifications).toHaveLength(4);
    expect((await readBell(1, ME, null))!.incomplete).toBe(true);
  });

  it('never shows a page that answers for another wallet or chain', async () => {
    pages.by[OLD] = page(OTHER, [row(9, 99)]);
    expect((await readBell(1, ME, [OLD]))!.notifications.map((r) => r.id)).toEqual([5, 1]);
    pages.by[ME] = page(ME, [row(9, 99)], 2);
    expect(await readBell(1, ME, [])).toBeNull();
  });
});
