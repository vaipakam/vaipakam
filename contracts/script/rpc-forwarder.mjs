#!/usr/bin/env node
/**
 * rpc-forwarder.mjs — read-only access to a network for code that must not
 * hold the provider's address (#5225 part 5).
 *
 *   printf '%s\n' "BASE_SEPOLIA_RPC_URL=$VALUE" ... \
 *     | node script/rpc-forwarder.mjs serve --names-file <file>
 *
 * (Not `--env-file`: Node takes that option for itself wherever it stands.)
 *
 * One listener per name, on 127.0.0.1 only. `<file>` gets one
 * `NAME=http://127.0.0.1:<port>` line per name, which the rehearsal reads as
 * its `.env`; the real addresses stay in this process. They come on standard
 * input, not as arguments or environment, because both of those can be read
 * from the process list by anything running as the same user.
 *
 * It lets the methods of {@link READS} through and answers every other one
 * with an error, so nothing behind it can send a transaction to a real
 * network, even by mistake. A batch with one refused method is refused whole.
 *
 * What it does not do: stop a process that has administrator rights on the
 * same machine from reading this one's memory. The address is therefore a key
 * made for rehearsals only, with a daily limit.
 *
 * An address whose operator is also the second provider
 * (`second-providers.json`) is refused at the start: the two would agree
 * because they are one.
 */
import { createServer } from 'node:http';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SECOND_PROVIDERS_FILE = fileURLToPath(new URL('second-providers.json', import.meta.url));

/** The methods let through. Every one reads; none can change a chain. */
export const READS = new Set([
  'eth_blockNumber',
  'eth_call',
  'eth_chainId',
  'eth_createAccessList',
  'eth_estimateGas',
  'eth_feeHistory',
  'eth_gasPrice',
  'eth_getAccount',
  'eth_getAccountInfo',
  'eth_getBalance',
  'eth_getBlockByHash',
  'eth_getBlockByNumber',
  'eth_getBlockReceipts',
  'eth_getBlockTransactionCountByHash',
  'eth_getBlockTransactionCountByNumber',
  'eth_getCode',
  'eth_getLogs',
  'eth_getProof',
  'eth_getStorageAt',
  'eth_getTransactionByBlockHashAndIndex',
  'eth_getTransactionByBlockNumberAndIndex',
  'eth_getTransactionByHash',
  'eth_getTransactionCount',
  'eth_getTransactionReceipt',
  'eth_maxPriorityFeePerGas',
  'eth_syncing',
  'net_version',
  'web3_clientVersion',
]);

const MAX_BODY = 10 * 1024 * 1024;
const TRIES = 5;
const WAIT_MS = 60_000;

/** A JSON-RPC error answer. */
const failure = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

/**
 * What to do with a request body: `{ forward }`, the text to send on, or
 * `{ refuse, methods }`, the answer to give and the methods it names. Pure.
 */
export function judge(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return { refuse: failure(null, -32700, 'not JSON'), methods: [] };
  }
  const calls = Array.isArray(body) ? body : [body];
  const wrong = (c) => c === null || typeof c !== 'object' || Array.isArray(c) || typeof c.method !== 'string';
  if (!calls.length || calls.some(wrong)) return { refuse: failure(null, -32600, 'not a JSON-RPC request'), methods: [] };
  const refused = calls.filter((c) => !READS.has(c.method));
  if (refused.length) {
    const methods = [...new Set(refused.map((c) => c.method))];
    const answer = (c) => failure(c.id, -32601, `refused: this forwarder only reads, and lets ${JSON.stringify(methods.join(', '))} through to no network`);
    return { refuse: Array.isArray(body) ? calls.map(answer) : answer(body), methods };
  }
  // Written out again from the parsed call, so what is judged is what is sent
  // (a duplicate "method" key reads differently in different parsers).
  const plain = calls.map(({ jsonrpc, id, method, params }) => ({ jsonrpc, id, method, params }));
  return { forward: JSON.stringify(Array.isArray(body) ? plain : plain[0]) };
}

/** The last two labels of a host name: whose service it is, near enough. */
const owner = (host) => host.toLowerCase().split('.').slice(-2).join('.');

/** `NAME=url` lines to `[name, URL]`, refusing anything else without printing it. */
export function readAddresses(text, second) {
  const out = [];
  const seconds = new Set(Object.values(second.providers).map((p) => owner(new URL(p.url).hostname)));
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const m = /^([A-Z][A-Z0-9_]*_RPC_URL)=(.*)$/.exec(line.trim());
    if (!m) throw new Error('standard input takes one <NETWORK>_RPC_URL=<address> per line');
    if (!m[2]) throw new Error(`${m[1]} is empty`);
    let url;
    try {
      url = new URL(m[2]);
    } catch {
      throw new Error(`${m[1]} is not an address`);
    }
    if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1') throw new Error(`${m[1]} is not an https address`);
    if (seconds.has(owner(url.hostname))) {
      throw new Error(`${m[1]} belongs to the operator second-providers.json names as the second provider; the two must differ`);
    }
    if (out.some(([n]) => n === m[1])) throw new Error(`${m[1]} is given twice`);
    out.push([m[1], url]);
  }
  if (!out.length) throw new Error('no address on standard input');
  return out;
}

/** Every part of an address that could be its key, longest first. */
const tellingParts = (url) =>
  [url.href, url.hostname, url.username, url.password, ...url.pathname.split('/'), ...url.searchParams.values()]
    .filter((p) => p.length >= 8)
    .sort((a, b) => b.length - a.length);

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * What a provider says, with status 200, when it could not serve the call just
 * now: a limit, or a node behind its address that lacks the block's state.
 * A provider with several nodes answers the same call when it lands on another.
 */
const NOT_NOW = /rate limit|limit exceeded|too many requests|please retry|temporar|historical state|missing trie node|header not found|state .*not available/i;

/**
 * Whether an answer says {@link NOT_NOW}. An execution's own error (code 3, or
 * one that carries its revert data) is the answer, whatever its text. Pure.
 */
export function notNow(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return false;
  }
  return (Array.isArray(body) ? body : [body]).some((a) => {
    const e = a?.error;
    return e && e.code !== 3 && typeof e.data !== 'string' && !/revert/i.test(e.message) && NOT_NOW.test(e.message);
  });
}

/** Ask the provider, again when it is busy or did not answer. The last answer stands. */
async function ask(url, body, wait) {
  let status = 0;
  let last;
  for (let n = 0; n < TRIES; n++) {
    if (n) await pause(wait * 2 ** (n - 1));
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(WAIT_MS),
      });
      status = r.status;
      const text = await r.text();
      if (r.ok) {
        last = text;
        if (notNow(text)) continue;
        return { text };
      }
      if (status !== 429 && status < 500) break;
    } catch {
      status = 0;
    }
  }
  return last === undefined ? { status } : { text: last };
}

/** One listener for one address; resolves with its port. */
export function listen(name, url, { log = console.error, wait = 500 } = {}) {
  const parts = tellingParts(url);
  const clean = (text) => parts.reduce((t, p) => t.replaceAll(p, `\${${name}}`), text);
  const said = new Set();
  const server = createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    if (req.method !== 'POST') return reply(405, failure(null, -32600, 'POST only'));
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) return reply(413, failure(null, -32600, 'request too large'));
      chunks.push(c);
    }
    const verdict = judge(Buffer.concat(chunks).toString('utf8'));
    if (verdict.refuse) {
      for (const m of verdict.methods) {
        if (!said.has(m)) log(`${name}: refused ${JSON.stringify(m)}`);
        said.add(m);
      }
      return reply(200, verdict.refuse);
    }
    const got = await ask(url, verdict.forward, wait);
    if (got.text === undefined) {
      log(`${name}: the provider ${got.status ? `answered ${got.status}` : 'did not answer'}`);
      return reply(502, failure(null, -32603, got.status ? `the provider answered ${got.status}` : 'the provider did not answer'));
    }
    return reply(200, clean(got.text));
  });
  return new Promise((ok, no) => {
    server.once('error', no);
    server.listen(0, '127.0.0.1', () => ok(server));
  });
}

export async function main(argv = process.argv.slice(2), stdin = () => readFileSync(0, 'utf8')) {
  const at = argv.indexOf('--names-file');
  const file = at >= 0 ? argv[at + 1] : undefined;
  if (argv[0] !== 'serve' || !file) {
    console.error('usage: rpc-forwarder.mjs serve --names-file <file>   (NAME=address lines on standard input)');
    return 2;
  }
  let addresses;
  try {
    addresses = readAddresses(stdin(), JSON.parse(readFileSync(SECOND_PROVIDERS_FILE, 'utf8')));
  } catch (e) {
    console.error(`  ✗ forwarder: ${e.message}`);
    return 1;
  }
  const lines = [];
  for (const [name, url] of addresses) {
    const server = await listen(name, url);
    lines.push(`${name}=http://127.0.0.1:${server.address().port}\n`);
  }
  // In one step, so whoever waits for the file reads all of it.
  writeFileSync(`${file}.new`, lines.join(''), { mode: 0o600 });
  renameSync(`${file}.new`, file);
  console.error(`  ✓ forwarding reads for ${addresses.map(([n]) => n).join(', ')}`);
  return undefined; // keeps serving
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const rc = await main();
  if (rc !== undefined) process.exit(rc);
}
