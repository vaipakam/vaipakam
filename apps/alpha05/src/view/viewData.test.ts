import { describe, expect, it } from 'vitest';
import type { PublicClient } from 'viem';
import type { OpenOffers, PositionBook } from '../shared/positions/reads';
import type { VaultHoldings } from '../shared/vault/holdings';
import { POSITIONS_UNREAD, readViewData, type ViewReads } from './viewData';

const C = {} as PublicClient;
const D = '0x00000000000000000000000000000000000000dd' as const;
const A = '0x00000000000000000000000000000000000000aa' as const;
const T = '0x00000000000000000000000000000000000000c1' as const;

const BOOK: PositionBook = {
  loans: { rows: [], complete: true, deadlines: {}, values: {} },
  payouts: { rows: [], complete: true, unlisted: [] },
  ended: { rows: [], complete: true },
};
const OFFERS: OpenOffers = { rows: [], complete: true };
const HOLDINGS: VaultHoldings = {
  vault: A,
  rows: [{ standard: 'erc20', asset: T, tokenId: 0n, sources: ['deposit'], inVault: 5n, listed: 0n, tracked: 5n, withdrawable: 5n, untracked: 0n }],
  collections: [],
  listComplete: true,
  positionsComplete: true,
  block: 1n,
};

function reads(over: Partial<ViewReads> = {}): ViewReads & { metaAsked: string[][] } {
  const asked: string[][] = [];
  return {
    book: async () => BOOK,
    offers: async () => OFFERS,
    holdings: async () => HOLDINGS,
    meta: async (_c, addrs) => (asked.push([...addrs]), {}),
    ...over,
    metaAsked: asked,
  };
}

describe('the read-only view’s reads', () => {
  it('reads every part, and asks for the symbols of the tokens it found', async () => {
    const r = reads();
    const d = await readViewData(C, D, A, r);
    expect(d.book.ok && d.offers.ok && d.holdings.ok).toBe(true);
    expect(r.metaAsked).toEqual([[T]]);
  });

  it('keeps a failed read as failed, never as empty', async () => {
    const d = await readViewData(C, D, A, reads({ offers: async () => Promise.reject(new Error('rpc down')) }));
    expect(d.book.ok).toBe(true);
    expect(d.offers).toEqual({ ok: false, reason: 'rpc down' });
    // The vault's assets are found from the positions and offers: it is not
    // read on half the sources, and says why.
    expect(d.holdings).toEqual({ ok: false, reason: POSITIONS_UNREAD });
  });

  it('states a vault read that failed on its own, and survives a token read that failed', async () => {
    const d = await readViewData(C, D, A, reads({ holdings: async () => Promise.reject(new Error('timeout')), meta: async () => Promise.reject(new Error('x')) }));
    expect(d.holdings).toEqual({ ok: false, reason: 'timeout' });
    expect(d.meta).toEqual({});
  });
});
