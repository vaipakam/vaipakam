#!/usr/bin/env node
/**
 * Does each aggregator adapter a Diamond has registered call the contract its
 * venue's live quotes name?
 *
 * An adapter approves and calls one fixed contract, `VENUE()`. A quote that
 * names any other is refused by it, so a venue that moved, or an adapter
 * deployed with a wrong address, is a dead route: every sale through it fails
 * over to the next one. No test with a stand-in can see that; only a live
 * quote can. Run it after the swap adapters are registered, before launch and
 * whenever a venue's route goes quiet (docs/ops/DeploymentRunbook.md).
 *
 *   node contracts/script/check-aggregator-targets.mjs \
 *     --rpc <url> --diamond 0x… --sell 0x… --buy 0x… --amount <units> \
 *     [--tx-origin 0x…]
 *
 * Keys come from the environment (ZEROEX_API_KEY, ONEINCH_API_KEY) and are
 * never printed. Reads only: it signs and sends nothing.
 *
 * Exit 0: every registered aggregator adapter agrees with a live quote.
 * Exit 1: one differs. Exit 2: one could not be checked, or none is
 * registered; nothing is known then, and it says which.
 */
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const SEL = { getSwapAdapters: '0x512c87c8', adapterName: '0xba286578', VENUE: '0xe79f5466' };
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const TIMEOUT_MS = 20_000;

const word = (hex, i) => hex.slice(2 + i * 64, 2 + (i + 1) * 64);
const addressAt = (hex, i) => {
  const w = word(hex, i);
  if (!/^0{24}[0-9a-fA-F]{40}$/.test(w)) throw new Error('the answer is not an address');
  return `0x${w.slice(24)}`.toLowerCase();
};

/** One JSON-RPC client over `fetchFn`. Errors never carry the URL: it may hold a key. */
export function rpcClient(url, fetchFn) {
  const send = async (method, params) => {
    let body;
    try {
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      body = await res.json();
    } catch {
      throw new Error(`${method}: the network could not be read`);
    }
    if (typeof body?.result !== 'string') throw new Error(`${method}: refused`);
    return body.result;
  };
  return {
    chainId: async () => Number(BigInt(await send('eth_chainId', []))),
    call: (to, data) => send('eth_call', [{ to, data }, 'latest']),
  };
}

/** The quote each venue is asked for, as the keeper asks for it, and what its answer names. */
const VENUES = {
  ZeroEx: {
    key: 'ZEROEX_API_KEY',
    request: (q, key) => {
      const url = new URL('https://api.0x.org/swap/allowance-holder/quote');
      for (const [k, v] of Object.entries({ chainId: q.chainId, sellToken: q.sell, buyToken: q.buy, sellAmount: q.amount, taker: q.taker, ...(q.txOrigin ? { txOrigin: q.txOrigin } : {}) })) url.searchParams.set(k, String(v));
      return [url, { '0x-api-key': key, '0x-version': 'v2' }];
    },
    // Both roles must be the venue: whom it asks to be approved, and whom to call.
    named: (b) => ({ target: b?.transaction?.to, spender: b?.allowanceTarget }),
  },
  OneInch: {
    key: 'ONEINCH_API_KEY',
    request: (q, key) => {
      const url = new URL(`https://api.1inch.dev/swap/v6.0/${q.chainId}/swap`);
      for (const [k, v] of Object.entries({ src: q.sell, dst: q.buy, amount: q.amount, from: q.taker, ...(q.txOrigin ? { origin: q.txOrigin } : {}), slippage: 1, disableEstimate: true })) url.searchParams.set(k, String(v));
      return [url, { Authorization: `Bearer ${key}` }];
    },
    // The response names no spender; its docs give the router both roles.
    named: (b) => ({ target: b?.tx?.to }),
  },
};

async function checkOne(adapter, name, client, q, env, fetchFn) {
  const venue = VENUES[name];
  const fixed = addressAt(await client.call(adapter, SEL.VENUE), 0);
  const key = env[venue.key];
  if (!key) throw new Error(`${venue.key} is not set`);
  const [url, headers] = venue.request({ ...q, taker: adapter }, key);
  let res;
  let body;
  try {
    res = await fetchFn(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    body = await res.json();
  } catch {
    throw new Error('the venue gave no readable answer');
  }
  if (!res.ok) throw new Error(`the venue refused the quote (HTTP ${res.status})`);
  const named = venue.named(body);
  if (!ADDRESS.test(named.target ?? '')) throw new Error('the quote names no call target');
  const differs = [];
  for (const [role, a] of Object.entries(named)) {
    if (a === undefined || a === null) {
      if (role === 'spender') throw new Error('the quote names no allowance target');
      continue;
    }
    if (String(a).toLowerCase() !== fixed) differs.push(`its live quote's ${role === 'target' ? 'call' : 'allowance'} target is ${a}`);
  }
  return { fixed, differs };
}

/** Every registered aggregator adapter's verdict: `[{ adapter, name, state: 'agrees' | 'differs' | 'unknown', detail }]`. */
export async function checkTargets({ rpc, diamond, sell, buy, amount, txOrigin }, env, fetchFn = fetch) {
  const client = rpcClient(rpc, fetchFn);
  const chainId = await client.chainId();
  const list = await client.call(diamond, SEL.getSwapAdapters);
  const count = Number(BigInt(`0x${word(list, 1) || '0'}`));
  const out = [];
  for (let i = 0; i < count; i++) {
    const adapter = addressAt(list, 2 + i);
    let name;
    try {
      const raw = await client.call(adapter, SEL.adapterName);
      const len = Number(BigInt(`0x${word(raw, 1)}`));
      name = Buffer.from(raw.slice(2 + 128, 2 + 128 + len * 2), 'hex').toString('utf8');
    } catch {
      out.push({ adapter, name: '?', state: 'unknown', detail: 'its name could not be read' });
      continue;
    }
    if (!Object.hasOwn(VENUES, name)) continue; // an on-chain venue: it takes no quote
    try {
      const { fixed, differs } = await checkOne(adapter, name, client, { chainId, sell, buy, amount, txOrigin }, env, fetchFn);
      out.push({ adapter, name, state: differs.length ? 'differs' : 'agrees', detail: `its venue is ${fixed}${differs.length ? `, but ${differs.join(' and ')}` : ', and its live quote names it'}` });
    } catch (e) {
      out.push({ adapter, name, state: 'unknown', detail: e.message });
    }
  }
  return out;
}

export const exitCode = (rows) => (rows.some((r) => r.state === 'differs') ? 1 : rows.length === 0 || rows.some((r) => r.state === 'unknown') ? 2 : 0);

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values } = parseArgs({
    options: Object.fromEntries(['rpc', 'diamond', 'sell', 'buy', 'amount', 'tx-origin'].map((k) => [k, { type: 'string' }])),
  });
  const bad = ['diamond', 'sell', 'buy'].filter((k) => !ADDRESS.test(values[k] ?? ''));
  if (!values.rpc) bad.push('rpc');
  if (!/^[1-9][0-9]*$/.test(values.amount ?? '')) bad.push('amount');
  if (values['tx-origin'] !== undefined && !ADDRESS.test(values['tx-origin'])) bad.push('tx-origin');
  if (bad.length) {
    console.error(`check-aggregator-targets: missing or malformed --${bad.join(', --')}`);
    process.exit(2);
  }
  try {
    const rows = await checkTargets({ ...values, txOrigin: values['tx-origin'] }, process.env);
    if (rows.length === 0) console.log('? no aggregator adapter is registered on this Diamond');
    for (const r of rows) console.log(`${{ agrees: '✓', differs: '✗', unknown: '?' }[r.state]} ${r.name} ${r.adapter}: ${r.detail}`);
    process.exit(exitCode(rows));
  } catch (e) {
    console.error(`check-aggregator-targets: ${e.message}`);
    process.exit(2);
  }
}
