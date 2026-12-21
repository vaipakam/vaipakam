/**
 * A JSON-RPC endpoint that answers like an empty, live network: a chain id,
 * a block, no logs, and every contract read reverting. Enough for a pass to
 * get past its first chain reads to whatever it needs next, which is what
 * the chain-only pass tests (#4850) look at.
 */
type Req = { id: number | string; method: string; params?: unknown[] };

const BLOCK = {
  number: '0x1000',
  hash: `0x${'ab'.repeat(32)}`,
  parentHash: `0x${'cd'.repeat(32)}`,
  timestamp: '0x6760d000',
  baseFeePerGas: '0x3b9aca00',
  gasLimit: '0x1c9c380',
  gasUsed: '0x0',
  miner: `0x${'00'.repeat(20)}`,
  transactions: [],
  logsBloom: `0x${'00'.repeat(256)}`,
  difficulty: '0x0',
  extraData: '0x',
  nonce: '0x0000000000000000',
  sha3Uncles: `0x${'00'.repeat(32)}`,
  stateRoot: `0x${'00'.repeat(32)}`,
  receiptsRoot: `0x${'00'.repeat(32)}`,
  transactionsRoot: `0x${'00'.repeat(32)}`,
  size: '0x1',
  uncles: [],
  mixHash: `0x${'00'.repeat(32)}`,
};

function answer(chainId: number, r: Req): object {
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id: r.id, result });
  switch (r.method) {
    case 'eth_chainId':
      return ok(`0x${chainId.toString(16)}`);
    case 'eth_blockNumber':
      return ok(BLOCK.number);
    case 'eth_getBlockByNumber':
    case 'eth_getBlockByHash':
      return ok(BLOCK);
    case 'eth_getLogs':
      return ok([]);
    case 'eth_gasPrice':
    case 'eth_maxPriorityFeePerGas':
      return ok('0x1');
    case 'eth_getTransactionCount':
    case 'eth_getBalance':
      return ok('0x0');
    case 'eth_getCode':
      return ok('0x');
    case 'eth_call':
    case 'eth_estimateGas':
      return { jsonrpc: '2.0', id: r.id, error: { code: 3, message: 'execution reverted', data: '0x' } };
    default:
      return { jsonrpc: '2.0', id: r.id, error: { code: -32601, message: `method ${r.method} not supported` } };
  }
}

/** A `fetch` that serves `rpcUrl` as above and refuses everything else. */
export function fakeRpcFetch(rpcUrl: string, chainId: number, seen: { rpc: number; other: number }): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(rpcUrl)) {
      seen.other += 1;
      throw new TypeError('fetch failed');
    }
    seen.rpc += 1;
    const body = JSON.parse(String(init?.body ?? 'null')) as Req | Req[];
    const out = Array.isArray(body) ? body.map((r) => answer(chainId, r)) : answer(chainId, body);
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}
