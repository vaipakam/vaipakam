#!/usr/bin/env node
/**
 * fork-agreement.mjs — a second provider confirms what a rehearsal's forks
 * were taken from (#5225 part 5).
 *
 *   check --forks <forks.tsv> --out <file.json> [<chain>=<RPC variable>]...
 *
 * `forks.tsv` is what `lib/rehearsal-forks.sh` writes: chain, chain id, fork
 * block, the fork's loopback address. For each fork the provider it was taken
 * from (the variable's value), the fork itself, and the second provider
 * `second-providers.json` names are asked for the fork block; the hash and
 * the state root must be the same in all three, and both providers must name
 * the fork's chain id. A difference, or a second provider that does not
 * answer, ends with exit code 1: a rehearsal on a state only one provider
 * vouches for proves nothing about the real network.
 *
 * `<file.json>` gets one entry per fork: chain, block, hash, state root and
 * the second provider's operator. An address is never printed.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SECOND_PROVIDERS_FILE } from './rpc-forwarder.mjs';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** One JSON-RPC call; an error or a missing answer throws without the address. */
export async function call(url, method, params) {
  let r;
  try {
    r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error(`no answer to ${method}`);
  }
  if (!r.ok) throw new Error(`${method} answered ${r.status}`);
  const body = await r.json().catch(() => ({}));
  if (body.error || !('result' in body)) throw new Error(`${method} answered an error`);
  return body.result;
}

/** Ask until there is an answer: a provider may be a few blocks behind. */
async function patient(what, tries, wait) {
  let last;
  for (let n = 0; n < tries; n++) {
    if (n) await pause(wait);
    try {
      const v = await what();
      if (v !== null && v !== undefined) return v;
      last = new Error('it does not have the block yet');
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

/** Everything in which the sources differ on one fork, as sentences. Pure. */
export function disagreements(fork, sources) {
  const out = [];
  for (const [who, s] of Object.entries(sources)) {
    if (Number(s.chainId) !== fork.chainId) out.push(`${fork.chain}: ${who} is chain ${Number(s.chainId)}, not ${fork.chainId}`);
  }
  const [first, ...rest] = Object.entries(sources);
  for (const [who, s] of rest) {
    for (const [key, name] of [['hash', 'block hashes'], ['stateRoot', 'state roots']]) {
      if (!first[1].block[key] || s.block[key] !== first[1].block[key]) {
        out.push(`${fork.chain}: ${first[0]} and ${who} give different ${name} for block ${fork.block}`);
      }
    }
  }
  return out;
}

/** The forks a `forks.tsv` lists, the latest line of a chain winning. */
export function readForks(text) {
  const forks = new Map();
  for (const line of text.split('\n')) {
    if (!line) continue;
    const [chain, chainId, block, url] = line.split('\t');
    if (!url) throw new Error('the list of forks is not chain, chain id, block and address');
    if (![chainId, block].every((n) => /^[1-9][0-9]{0,15}$/.test(n)) || !/^http:\/\/127\.0\.0\.1:[0-9]{1,5}\/?$/.test(url)) {
      throw new Error('the list of forks names something that is not a fork on this machine');
    }
    forks.set(chain, { chain, chainId: Number(chainId), block: Number(block), url });
  }
  return [...forks.values()];
}

export async function main(argv = process.argv.slice(2), { env = process.env, second, tries = 20, wait = 3000 } = {}) {
  const option = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const forksFile = option('--forks');
  const out = option('--out');
  if (argv[0] !== 'check' || !forksFile || !out) {
    console.error('usage: fork-agreement.mjs check --forks <forks.tsv> --out <file.json> [<chain>=<RPC variable>]...');
    return 2;
  }
  const vars = Object.fromEntries(argv.filter((a) => /^[a-z0-9-]+=[A-Z0-9_]+$/.test(a)).map((a) => a.split('=')));
  const providers = (second ?? JSON.parse(readFileSync(SECOND_PROVIDERS_FILE, 'utf8'))).providers;
  const agreed = [];
  const problems = [];
  for (const fork of readForks(readFileSync(forksFile, 'utf8'))) {
    const other = providers[fork.chainId];
    if (!other) {
      problems.push(`${fork.chain}: second-providers.json names no second provider for chain ${fork.chainId}`);
      continue;
    }
    const source = env[vars[fork.chain] ?? ''];
    if (!source) {
      problems.push(`${fork.chain}: ${vars[fork.chain] ?? 'the variable with its provider'} is not set`);
      continue;
    }
    const sources = {};
    let unanswered = false;
    for (const [who, url] of [['the provider', source], ['the fork', fork.url], [`the second provider (${other.operator})`, other.url]]) {
      try {
        sources[who] = {
          chainId: await patient(() => call(url, 'eth_chainId', []), tries, wait),
          block: await patient(() => call(url, 'eth_getBlockByNumber', [`0x${fork.block.toString(16)}`, false]), tries, wait),
        };
      } catch (e) {
        problems.push(`${fork.chain}: ${who} could not be asked about block ${fork.block}: ${e.message}`);
        unanswered = true;
        break;
      }
    }
    if (unanswered) continue;
    const diffs = disagreements(fork, sources);
    problems.push(...diffs);
    if (diffs.length) continue;
    const { hash, stateRoot } = sources['the fork'].block;
    agreed.push({ chain: fork.chain, block: fork.block, hash, stateRoot, secondProvider: other.operator });
    console.log(`  ✓ ${fork.chain}: ${other.operator} agrees on block ${fork.block}`);
  }
  writeFileSync(out, `${JSON.stringify(agreed, null, 1)}\n`);
  for (const p of problems) console.error(`  ✗ ${p}`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exitCode = await main();
