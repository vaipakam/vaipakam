#!/usr/bin/env node
/**
 * The code a deploy left, address by address (#5225 part 6, design
 * docs/DesignsAndPlans/DeployRehearsalDesign.md section 18).
 *
 *   collect --records <run folder> --out <file> --rpc <slug>=<url>...
 *       After a rehearsal's readback: the hash of the running code at every
 *       address the deploy made or its records name, on every network. The
 *       file is part of the signed result.
 *
 * `compareLive` is the other half. After the real deploy the sending program
 * (run-deploy.mjs) reads the same addresses on the live networks. The hashes
 * must be equal: the sending key does nothing else between the forks and the
 * deploy, so the addresses come out equal, and code that differs is not the
 * code that was rehearsed. Code that cannot be equal, because it holds a value
 * of that moment, is named in deployments/live-code-differences.json with its
 * reason. A contract that was made live and that no rehearsal made fails too.
 *
 * A price feed whose code the rehearsal replaced to move its time (feeds.tsv) is
 * no code of the deploy: a feed that was there before is left out, and one the
 * deploy made fails the collection, because its code could no longer be proven.
 *
 * The hash is SHA-256 over the hex text `cast code` prints.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CHAINS, CONTRACTS_DIR } from './deploy-plan.mjs';
import { addressesIn, createdAddresses } from './readback.mjs';

export const KIND = 'vaipakam-rehearsed-code';
export const DIFFERENCES = join(CONTRACTS_DIR, 'deployments', 'live-code-differences.json');
const PLAN = join(CONTRACTS_DIR, 'deployments', 'address-plan.json');
const NONE = '0x';
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
/** A wallet that signed an EIP-7702 delegation answers with this and is no contract of ours. */
const isWallet = (code) => code.startsWith('0xef0100');

const parse = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** The feeds whose code the rehearsal itself replaced on `chain`, from its feeds.tsv. */
export function replacedFeeds(chain, records) {
  const file = join(records, 'feeds.tsv');
  if (!existsSync(file)) return new Set();
  const rows = readFileSync(file, 'utf8').split('\n').map((l) => l.split('\t'));
  return new Set(rows.filter((r) => r[0] === chain && r[3] === 'replaced').map((r) => r[1].toLowerCase()));
}

/** Each address to look at on `chain`, with the best name known for it. */
export function addressesOf(chain, { records, broadcast, planFile = PLAN }) {
  const out = new Map();
  const add = (address, name) => {
    const a = address.toLowerCase();
    if (!out.get(a)) out.set(a, name);
  };
  const replaced = replacedFeeds(chain, records);
  for (const c of createdAddresses(broadcast).get(CHAINS[chain].chainId) ?? []) {
    if (replaced.has(c.address.toLowerCase())) throw new Error(`the rehearsal replaced the code of ${c.address} (${c.name || 'unnamed'}), which the deploy made on ${chain}`);
    add(c.address, c.name);
  }
  const dir = join(records, chain);
  for (const f of existsSync(dir) ? readdirSync(dir).filter((x) => x.endsWith('.json')).sort() : []) {
    for (const a of addressesIn(parse(join(dir, f)))) add(a, '');
  }
  if (existsSync(planFile)) for (const a of addressesIn(parse(planFile))) add(a, '');
  for (const a of replaced) out.delete(a);
  return out;
}

/** `{ address: { name, sha256 } }` for the ones of `addresses` that hold code. */
export async function hashesOf(addresses, code, { width = 8 } = {}) {
  const todo = [...addresses].sort(([a], [b]) => (a < b ? -1 : 1));
  const found = new Array(todo.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < todo.length; i = next++) {
      const [address, name] = todo[i];
      const text = (await code(address)).trim().toLowerCase();
      if (!/^0x([0-9a-f]{2})*$/.test(text)) throw new Error(`the code at ${address} could not be read`);
      if (text !== NONE && !isWallet(text)) found[i] = [address, { name, sha256: sha256(text) }];
    }
  };
  await Promise.all(Array.from({ length: width }, worker));
  return Object.fromEntries(found.filter(Boolean));
}

/** The committed list of code that may differ: `{ contracts: { <name>: <reason> } }`. */
export function readDifferences(file = DIFFERENCES) {
  const { contracts } = parse(file);
  for (const [name, reason] of Object.entries(contracts)) {
    if (typeof reason !== 'string' || reason.trim().length < 20) throw new Error(`${name} is on the list of code that may differ without a reason`);
  }
  return contracts;
}

/**
 * What differs on one network. `expected` is the rehearsal's part for it,
 * `found` maps address to the live hash ('' = no code there), `made` is what
 * the live journals say was created.
 */
export function compareChain(expected, found, made, allowed) {
  const wrong = [];
  const excused = [];
  let equal = 0;
  for (const [address, { name, sha256: want }] of Object.entries(expected)) {
    const got = found.get(address);
    const label = `${address} (${name || 'named by the records'})`;
    if (got === want) equal += 1;
    else if (got === undefined) wrong.push(`${label} could not be read`);
    else if (got === '') wrong.push(`${label} has no code`);
    else if (name && Object.hasOwn(allowed, name)) excused.push(`${label}: ${allowed[name]}`);
    else wrong.push(`${label} holds other code than the rehearsal's`);
  }
  for (const { address, name } of made) {
    if (!Object.hasOwn(expected, address.toLowerCase())) wrong.push(`${address} (${name || 'unnamed'}) was made and no rehearsal made it`);
  }
  return { equal, wrong, excused };
}

/** Reads the live networks through `world` (run-deploy.mjs) and compares. Returns 0 or 1. */
export async function compareLive({ expectedFile, chains, world, dir, out, since, broadcast = join(CONTRACTS_DIR, 'broadcast'), allowed = readDifferences(), say = console.log }) {
  const expected = parse(expectedFile);
  if (expected.kind !== KIND) throw new Error('the signed result holds no list of the rehearsed code');
  const made = createdAddresses(broadcast, since);
  const results = {};
  for (const chain of chains) {
    const want = expected.chains[chain];
    if (!want || !Object.keys(want).length) throw new Error(`the rehearsal recorded no code on ${chain}`);
    const list = join(dir, `${chain}.addresses`);
    writeFileSync(list, `${Object.keys(want).join('\n')}\n`);
    let answer = null;
    // A provider that fails once is asked again; an address left unread fails.
    for (let i = 0; i < 3 && answer === null; i++) answer = await world.codeHashes(chain, list, { dir, log: join(dir, 'output.log') });
    const found = new Map((answer ?? '').split('\n').filter(Boolean).map((l) => l.split(' ')).map(([a, h]) => [a, h === 'none' ? '' : h]));
    const r = compareChain(want, found, made.get(CHAINS[chain].chainId) ?? [], allowed);
    results[chain] = r;
    say(`${r.wrong.length ? '✗' : '✓'} ${chain}: ${r.equal} addresses hold the rehearsed code, ${r.excused.length} differ for a listed reason, ${r.wrong.length} are wrong`);
    for (const w of r.wrong) say(`   ${w}`);
  }
  writeFileSync(out, `${JSON.stringify(results, null, 1)}\n`);
  return Object.values(results).some((r) => r.wrong.length) ? 1 : 0;
}

async function collect(args) {
  const option = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const records = resolve(option('--records'));
  const chains = {};
  const run = promisify(execFile);
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== '--rpc') continue;
    const [, chain, url] = /^([a-z0-9-]+)=(.+)$/.exec(args[i + 1]) ?? [];
    if (!CHAINS[chain]) throw new Error('--rpc names no network of the plan');
    const code = async (a) => (await run('cast', ['code', a, '--rpc-url', url], { maxBuffer: 1 << 24 })).stdout;
    chains[chain] = await hashesOf(addressesOf(chain, { records, broadcast: join(records, '.forge', 'broadcast') }), code);
    if (!Object.keys(chains[chain]).length) throw new Error(`no code was found on ${chain}`);
  }
  writeFileSync(option('--out'), `${JSON.stringify({ kind: KIND, chains }, null, 1)}\n`);
  console.log(Object.entries(chains).map(([c, v]) => `${c}: ${Object.keys(v).length}`).join(', '));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd !== 'collect') {
    console.error('usage: live-code.mjs collect --records <run folder> --out <file> --rpc <slug>=<url>...');
    process.exitCode = 2;
  } else {
    await collect(args).catch((e) => {
      console.error(`✗ ${e.message.replace(/\bhttps?:\/\/\S+/g, '<url>')}`);
      process.exitCode = 1;
    });
  }
}
