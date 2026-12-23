import { describe, expect, it } from 'vitest';
import { indexApi } from '../src/indexApi';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the index client', () => {
  it('follows nextBefore through every page of the active loans', async () => {
    const pages: Record<string, unknown> = {
      '': { loans: [{ loanId: 9 }, { loanId: 8 }], nextBefore: 8 },
      '8': { loans: [{ loanId: 3 }], nextBefore: null },
    };
    const api = indexApi('https://indexer.example', {
      fetch: async (u) => json(pages[new URL(String(u)).searchParams.get('before') ?? ''] ?? { loans: [], nextBefore: null }),
    });
    expect((await api.activeLoans(1)).map((l) => l.loanId)).toEqual([9, 8, 3]);
  });

  it('reads a negative or missing age as unknown', async () => {
    const chains = [{ chainId: 1, lastBlock: 5, ageSeconds: -3 }, { chainId: 2, lastBlock: 5 }, { chainId: 3, lastBlock: 5, ageSeconds: 0 }];
    const api = indexApi('https://indexer.example', { fetch: async () => json({ chains }) });
    expect((await api.health()).map((h) => h.ageSeconds)).toEqual([null, null, 0]);
  });

  it('reads a missing loan as none, and a missing lend book route as not served', async () => {
    const api = indexApi('https://indexer.example', { fetch: async () => new Response('Not found', { status: 404 }) });
    expect(await api.loan(1, 5)).toBeNull();
    expect(await api.lendBook(1, '0xa', '0xb')).toBe('not-served');
  });
});
