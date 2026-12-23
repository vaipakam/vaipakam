import { describe, expect, it } from 'vitest';
import { indexApi } from '../src/indexApi';
import { cleanMessage, jsonRpc, RpcFailure, stateGone } from '../src/rpc';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the node client', () => {
  it('never keeps a URL from a node message', async () => {
    expect(cleanMessage('bad key for https://node.example/v2/SECRET')).toBe('bad key for <url>');
    const rpc = jsonRpc('https://node.example/v2/SECRET', { fetch: async () => json({ error: { code: -32000, message: 'denied at https://node.example/v2/SECRET' } }) });
    const e = await rpc.call('eth_call', []).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RpcFailure);
    expect(String((e as Error).message)).not.toMatch(/SECRET/);
  });

  it('tells a pruned block from other refusals', async () => {
    const rpc = jsonRpc('https://n', { fetch: async () => json({ error: { code: -32000, message: 'missing trie node abc' } }) });
    expect(stateGone(await rpc.call('eth_call', []).catch((x: unknown) => x))).toBe(true);
    expect(stateGone(new RpcFailure('refused', 3, 'eth_call: execution reverted'))).toBe(false);
  });
});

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

  it('reads a missing loan as none, and a missing lend book route as not served', async () => {
    const api = indexApi('https://indexer.example', { fetch: async () => new Response('Not found', { status: 404 }) });
    expect(await api.loan(1, 5)).toBeNull();
    expect(await api.lendBook(1, '0xa', '0xb')).toBe('not-served');
  });
});
