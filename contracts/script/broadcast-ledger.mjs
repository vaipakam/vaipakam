#!/usr/bin/env node
/**
 * The ledger of one plan line's broadcasts, and the way on after a stop
 * (#5225 part 6, design docs/DesignsAndPlans/DeployRehearsalDesign.md
 * section 18).
 *
 * A plan line can run many `forge script --broadcast` calls, and each of them
 * sends many transactions. A run that stops in the middle (the machine is
 * switched off, the network's node goes away) leaves some of them on the
 * chain. Running the line again would send them a second time, and
 * `forge script --resume` stays refused: it sends the saved plan without
 * reading what the chain holds at each nonce.
 *
 * The `forge()` wrapper of lib/rehearsal.sh, which every broadcasting script
 * passes through, asks this module before and after each broadcast when
 * DEPLOY_LEDGER_DIR names a folder. The runner (run-deploy.mjs) names one
 * folder per plan line. Without that name nothing here runs.
 *
 *   before … -- <forge arguments>
 *       Prints one word and the call's key:
 *         run  <key>   the call was not made yet; it is recorded as begun.
 *         skip <key>   the call was made and every receipt was a success, or
 *                      it was begun, stopped, and has now been finished here.
 *       A call that was begun and never finished is one of three things:
 *         - it left no journal: forge writes the journal before it sends, so
 *           nothing was sent. The chain's records are put back as they were
 *           before the call, and it runs again. The role wallets' nonces must
 *           still be the ones it began with, or it refuses.
 *         - it left a journal: every transaction in it is looked up on the
 *           chain by sender and nonce. One that is there must be the planned
 *           one (receiver, data, value) and must have succeeded. The first
 *           one missing must be at the sender's exact next nonce; from there
 *           the rest are sent one by one, each waiting for its receipt.
 *         - anything else is refused, and says what a person has to look at.
 *   after <key>
 *       Marks the call finished, once its journal shows a successful receipt
 *       for every transaction. Otherwise it stays begun and the line stops.
 *   send --from <address> … -- <cast send arguments>
 *       One transaction from the shell (`vk_cast_send`), under the same rules:
 *       noted with its nonce, receiver, value and data before it is sent. On a
 *       repeat, one the chain holds at that nonce is checked and not sent
 *       again; one whose nonce is still free was never mined, and is sent.
 *
 * A call's key is its arguments (without the RPC address) and how many times
 * the same arguments came before in this line, so a line that decides from the
 * chain's state which calls it still needs does not shift the others.
 *
 * It reads the RPC address from the forge arguments and the signing keys from
 * the environment, prints neither, and in a rehearsal sends from the
 * impersonated addresses, like every other send there. `cast` takes a key as
 * an argument, both where this module asks for a key's address and where it
 * sends, so the key is in that process's arguments while it runs: only the
 * same account and root can read them there (ops/deploy-machine/README.md).
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { closeSync, cpSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const sha256 = (v) => createHash('sha256').update(v).digest('hex');
const isAddress = (v) => /^0x[0-9a-fA-F]{40}$/.test(v ?? '');
const lower = (v) => (v ? String(v).toLowerCase() : null);
const num = (hex) => (hex === undefined || hex === null ? 0 : Number(BigInt(hex)));
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Everything written so far to the file system that holds `path` is on the
 * disk when this returns: the files, the names they were given and the folders
 * made for them. Asked before anything is sent (here at the start of a call,
 * in run-deploy.mjs at the start of a line), so a power cut after a
 * transaction left cannot take back the note that it was about to.
 */
export function settleDisk(path, exec = execFileSync) {
  exec('sync', ['-f', path], { stdio: ['ignore', 'ignore', 'inherit'] });
}

/** Written whole or not at all, and on the disk under its name when this returns. */
export function writeDurable(file, text) {
  const fd = openSync(`${file}.new`, 'w', 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(`${file}.new`, file);
  const folder = openSync(dirname(file), 'r');
  try {
    fsyncSync(folder);
  } finally {
    closeSync(folder);
  }
}

/** The script's file name and the arguments without the RPC address. */
export function readForgeArgs(args) {
  const at = args.findIndex((a) => a === '--rpc-url' || a === '--fork-url');
  if (at === -1 || !args[at + 1]) throw new Error('a broadcasting forge script names no --rpc-url');
  if (args.includes('--resume')) throw new Error('--resume stays refused: it sends the saved plan without reading the chain');
  const target = args.find((a) => /\.sol(:|$)/.test(a));
  if (!target) throw new Error('the forge arguments name no script file');
  return { rpc: args[at + 1], script: basename(target.split(':')[0]), rest: args.filter((_, i) => i !== at && i !== at + 1) };
}

/** Every `*-latest.json` forge keeps for a script, by path under its folder. */
export function journals(broadcastRoot, script) {
  const root = join(broadcastRoot, script);
  const out = {};
  if (!existsSync(root)) return out;
  for (const chain of readdirSync(root)) {
    for (const f of readdirSync(join(root, chain))) {
      if (f.endsWith('-latest.json')) out[`${chain}/${f}`] = sha256(readFileSync(join(root, chain, f)));
    }
  }
  return out;
}

const changedJournals = (before, now) => Object.keys(now).filter((k) => before[k] !== now[k]);

/** What a finished journal must show; the empty list means every transaction landed. */
export function journalProblems(journal) {
  const sent = journal.transactions ?? [];
  const receipts = journal.receipts ?? [];
  const out = [];
  for (const [i, r] of receipts.entries()) if (num(r.status) !== 1) out.push(`transaction ${i + 1} (${r.transactionHash}) failed on the chain`);
  if (receipts.length !== sent.length) out.push(`${sent.length} transactions were planned and ${receipts.length} receipts are recorded`);
  return out;
}

/** The JSON-RPC calls this module makes, over one address it never prints. */
export function rpcReader(url, doFetch = fetch) {
  let id = 0;
  return async (method, params = []) => {
    let answer;
    try {
      // lgtm[js/file-data-in-outbound-network-request]
      // codeql[js/file-data-in-outbound-network-request]
      // Asking the deploy's own node about the sender and the transactions the
      // ledger recorded is this call's purpose; none of it is secret.
      const res = await doFetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: (id += 1), method, params }) });
      answer = await res.json();
    } catch {
      throw new Error(`the network's node did not answer ${method}`);
    }
    if (answer.error) throw new Error(`the network's node refused ${method} (code ${answer.error.code})`);
    return answer.result;
  };
}

/** The role wallets this process can send from: address → how to sign. */
export function signers(env, exec = execFileSync) {
  const out = new Map();
  for (const [name, value] of Object.entries(env)) {
    if (env.REHEARSE === '1') {
      if (/^[A-Z0-9_]+_ADDRESS$/.test(name) && /^0x[0-9a-fA-F]{40}$/.test(value)) out.set(lower(value), ['--unlocked', '--from', value]);
      continue;
    }
    if (!/^[A-Z0-9_]+_PRIVATE_KEY$/.test(name) || !value) continue;
    try {
      const address = String(exec('cast', ['wallet', 'address', '--private-key', value], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).trim();
      out.set(lower(address), ['--private-key', value]);
    } catch {
      throw new Error(`${name} is not a valid key (value withheld)`);
    }
  }
  return out;
}

const countAt = async (rpc, from, block) => num(await rpc('eth_getTransactionCount', [from, block]));

/**
 * The transaction `from` sent at `nonce`, found by the first block after which
 * its count is past that nonce. `since` is the block the call began at.
 */
export async function minedAt(rpc, from, nonce, since) {
  let lo = since;
  let hi = num(await rpc('eth_blockNumber'));
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((await countAt(rpc, from, `0x${mid.toString(16)}`)) > nonce) hi = mid;
    else lo = mid + 1;
  }
  const block = await rpc('eth_getBlockByNumber', [`0x${lo.toString(16)}`, true]);
  return (block?.transactions ?? []).find((t) => lower(t.from) === from && num(t.nonce) === nonce) ?? null;
}

/** Whether a mined transaction is the planned one. */
export function sameTransaction(planned, mined) {
  return lower(planned.to) === lower(mined.to)
    && lower(planned.input ?? planned.data ?? '0x') === lower(mined.input ?? '0x')
    && BigInt(planned.value ?? 0) === BigInt(mined.value ?? 0);
}

/** How many transactions `from` has on the chain, once none of its own is still waiting. */
async function settledCount(rpc, from, { wait, waits }) {
  for (let i = 0; ; i += 1) {
    const latest = await countAt(rpc, from, 'latest');
    if ((await countAt(rpc, from, 'pending')) === latest) return latest;
    if (i >= waits) throw new Error(`a transaction of ${from} is still waiting to be mined; nothing was sent, look at it and go on later`);
    await wait(10_000);
  }
}

/**
 * Finish a journal a stopped call left. `send(tx)` sends one planned
 * transaction and returns once it is mined. Returns the finished journal.
 */
export async function finishJournal(journal, { rpc, send, since, chainId, log = () => {}, wait = sleep, waits = 18 }) {
  const planned = (journal.transactions ?? []).map((t) => t.transaction);
  if (!planned.length) throw new Error('the journal of the stopped call holds no transactions');
  if (num(await rpc('eth_chainId')) !== chainId) throw new Error('the node is of another network than the journal');
  const next = new Map();
  for (const from of new Set(planned.map((t) => lower(t.from)))) next.set(from, await settledCount(rpc, from, { wait, waits }));
  const receipts = [];
  let firstMissing = -1;
  for (const [i, tx] of planned.entries()) {
    const from = lower(tx.from);
    const nonce = num(tx.nonce);
    const label = `transaction ${i + 1} of ${planned.length} (${from}, nonce ${nonce})`;
    if (num(tx.chainId) !== chainId) throw new Error(`${label} is for another network`);
    if (tx.authorizationList?.length) throw new Error(`${label} carries wallet authorizations, which this way on does not send`);
    let hash;
    if (nonce < next.get(from)) {
      if (firstMissing !== -1) throw new Error(`${label} is on the chain, but transaction ${firstMissing + 1} before it is not`);
      const known = journal.transactions[i].hash;
      let mined = known ? await rpc('eth_getTransactionByHash', [known]) : null;
      if (!mined?.blockNumber) mined = await minedAt(rpc, from, nonce, since);
      if (!mined) throw new Error(`${label}: that nonce was used before this call began`);
      if (lower(mined.from) !== from || num(mined.nonce) !== nonce || !sameTransaction(tx, mined)) throw new Error(`${label}: the chain holds another transaction at that nonce (${mined.hash})`);
      hash = mined.hash;
    } else {
      if (nonce !== next.get(from)) throw new Error(`${label} is not at its wallet's next nonce, which is ${next.get(from)}`);
      if (firstMissing === -1) {
        firstMissing = i;
        log(`${i} of ${planned.length} transactions are on the chain; going on at nonce ${nonce} of ${from}`);
      }
      hash = await send(tx);
      next.set(from, nonce + 1);
    }
    let receipt = await rpc('eth_getTransactionReceipt', [hash]);
    // One of a provider's nodes can be a block behind the one that sent it.
    for (let n = 0; !receipt && n < waits; n += 1) {
      await wait(3_000);
      receipt = await rpc('eth_getTransactionReceipt', [hash]);
    }
    if (!receipt) throw new Error(`${label}: no receipt for ${hash}`);
    if (num(receipt.status) !== 1) throw new Error(`${label} (${hash}) failed on the chain; nothing after it was sent`);
    receipts.push(receipt);
    journal.transactions[i].hash = hash;
  }
  if (firstMissing === -1) log(`all ${planned.length} transactions were already on the chain`);
  return { ...journal, receipts, pending: [] };
}

/** One transaction through `cast send`, at its own nonce; returns its hash. */
export function castSend(url, signing, exec = execFileSync) {
  return async (tx) => {
    const auth = signing.get(lower(tx.from));
    if (!auth) throw new Error(`no key here signs for ${tx.from}`);
    const data = tx.input ?? tx.data ?? '0x';
    const args = ['send', ...auth, '--rpc-url', url, '--nonce', String(num(tx.nonce)), ...(tx.gas ? ['--gas-limit', String(num(tx.gas))] : []), '--value', String(BigInt(tx.value ?? 0)), '--json'];
    if (tx.to) args.push(tx.to, ...(data === '0x' ? [] : [data]));
    else args.push('--create', data);
    let out;
    try {
      out = exec('cast', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
    } catch (e) {
      // cast's own words can hold the RPC address and its arguments the key.
      const said = [url, ...auth.filter((a) => !a.startsWith('--'))].reduce((s, v) => s.split(v).join('<hidden>'), String(e.stderr ?? '')).replace(/\b(https?|wss?):\/\/[^\s"')]+/g, '<url>').trim();
      throw new Error(`sending nonce ${num(tx.nonce)} of ${tx.from} failed; read the chain before going on${said ? `\n    ${said}` : ''}`);
    }
    return JSON.parse(out).transactionHash;
  };
}

/** The records folder of the line's chain, without its archive. */
const copyRecords = (from, to) => {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  for (const f of readdirSync(from)) if (f !== '.archive') cpSync(join(from, f), join(to, f), { recursive: true });
};
function restoreRecords(saved, dir) {
  for (const f of readdirSync(dir)) if (f !== '.archive') rmSync(join(dir, f), { recursive: true, force: true });
  for (const f of readdirSync(saved)) cpSync(join(saved, f), join(dir, f), { recursive: true });
}

/**
 * Forge keeps its own note of an unfinished broadcast beside its cache and
 * refuses a new one of the same script while it stands. Once this module has
 * proved what the chain holds, that note is moved aside. It stays in the cache
 * folder, because forge writes the RPC address into it.
 */
function setForgeNoteAside(cacheRoot, script, chainId, key) {
  const from = join(cacheRoot, script, String(chainId));
  if (!cacheRoot || !existsSync(from)) return;
  const to = join(cacheRoot, `${script}.stopped`, `${chainId}-${key}`);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(join(to, '..'), { recursive: true });
  renameSync(from, to);
}

/** Every entry of a line's folder: each call's own note, without `seen.json`. */
const entriesIn = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [])
  .filter((f) => f.isFile() && f.name.endsWith('.json') && f.name !== 'seen.json')
  .map((f) => ({ file: join(dir, f.name), ...readJson(join(dir, f.name)) }));

/** The nonce after the last one each sender of a finished journal used. */
export function nextNonces(journal, out = {}) {
  for (const { transaction: t } of journal.transactions ?? []) out[lower(t.from)] = Math.max(out[lower(t.from)] ?? 0, num(t.nonce) + 1);
  return out;
}

/**
 * The least count the chain must show for `from`, from what this deploy has
 * already seen mined: a provider's node that is behind would otherwise hand
 * out a nonce that is used.
 */
function knownCount(dir, chainId, from) {
  const all = basename(dirname(dir)) === 'lines' ? readdirSync(dirname(dir), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(dirname(dir), d.name)) : [dir];
  return Math.max(0, ...all.flatMap(entriesIn).filter((e) => e.chainId === chainId).map((e) => e.next?.[from] ?? 0));
}

/** The scripts of a line's folder whose broadcast was begun and not finished. */
export function unfinishedCalls(dir) {
  return entriesIn(dir).filter((e) => e.state === 'begun').map((e) => e.script);
}

/**
 * The key of a call in THIS run of the line. The count is kept in a file the
 * runner clears when it starts the line, beside the entries it keeps.
 */
function callKey(dir, name, what) {
  mkdirSync(dir, { recursive: true });
  const digest = sha256(JSON.stringify(what)).slice(0, 24);
  const seenFile = join(dir, 'seen.json');
  const seen = existsSync(seenFile) ? readJson(seenFile) : {};
  seen[digest] = (seen[digest] ?? 0) + 1;
  writeDurable(seenFile, JSON.stringify(seen));
  return `${name}-${digest}-${seen[digest]}`;
}

/** What `vk_cast_send` may be given: a receiver, a function and its arguments, --value and --rpc-url. Anything else is refused by name. */
export function readSendArgs(args) {
  const words = [];
  const opts = {};
  for (let i = 0; i < args.length; i += 1) {
    if (!args[i].startsWith('--')) words.push(args[i]);
    else if (['--rpc-url', '--value'].includes(args[i]) && args[i + 1] !== undefined) opts[args[i]] = args[(i += 1)];
    else throw new Error(`a send under the ledger cannot take ${args[i]}`);
  }
  const [to, signature, ...rest] = words;
  if (!opts['--rpc-url']) throw new Error('a send names no --rpc-url');
  if (!isAddress(to)) throw new Error('a send names no receiving address');
  if (opts['--value'] !== undefined && !/^\d+$/.test(opts['--value'])) throw new Error('the value of a send is a whole number of wei');
  return { rpc: opts['--rpc-url'], to, signature, args: rest, value: opts['--value'] ?? '0' };
}

/** One transaction from the shell, sent once however often its line is repeated. */
export async function send({ dir, from, sendArgs, env, log, fetchImpl = fetch, exec = execFileSync, wait = sleep, waits = 18, settle = settleDisk }) {
  if (!isAddress(from)) throw new Error('a send names no sending address');
  const a = readSendArgs(sendArgs);
  const name = a.signature ? a.signature.split('(')[0] : 'transfer';
  // The value of a call can be a fee quoted again on a repeat; it is still the
  // same call. A plain payment is told apart by it.
  const key = callKey(dir, 'send', [lower(from), lower(a.to), a.signature ?? '', a.args, a.signature ? '' : a.value]);
  const file = join(dir, `${key}.json`);
  const rpc = rpcReader(a.rpc, fetchImpl);
  const signing = signers(env, exec);
  if (env.REHEARSE === '1') signing.set(lower(from), ['--unlocked', '--from', from]);
  const cast = castSend(a.rpc, signing, exec);
  const finish = async (entry, note) => {
    const journal = await finishJournal({ transactions: [{ transaction: entry.tx }] }, { rpc, send: cast, since: entry.block, chainId: entry.chainId, wait, waits });
    writeDurable(file, `${JSON.stringify({ ...entry, state: 'done', next: nextNonces(journal) })}\n`);
    log(`${name}: ${note} (${journal.transactions[0].hash})`);
  };

  const left = existsSync(file) ? readJson(file) : null;
  if (left?.state === 'done') {
    log(`${name}: this transaction is on the chain; not sent again`);
    return;
  }
  const chainId = num(await rpc('eth_chainId'));
  if (left?.state === 'begun' && (await settledCount(rpc, lower(from), { wait, waits })) > num(left.tx.nonce)) {
    await finish(left, 'the stopped send is on the chain; not sent again');
    return;
  }
  // A new send follows only once this run has met every send an earlier run of
  // the line made. One it has not met was made with other words, such as a day
  // read from the chain, so this is that call again with a changed value.
  const seen = readJson(join(dir, 'seen.json'));
  const met = (at) => { const [, digest, n] = /-([0-9a-f]{24})-(\d+)\.json$/.exec(at); return Number(n) <= (seen[digest] ?? 0); };
  for (const { file: at, ...e } of entriesIn(dir).filter((x) => x.tx && !x.told && x.state !== 'dropped' && !met(x.file))) {
    if (e.state === 'begun' && (await settledCount(rpc, e.tx.from, { wait, waits })) <= num(e.tx.nonce)) {
      writeDurable(at, `${JSON.stringify({ ...e, state: 'dropped' })}\n`);
      continue;
    }
    const j = await finishJournal({ transactions: [{ transaction: e.tx }] }, { rpc, send: cast, since: e.block, chainId: e.chainId, wait, waits });
    // Said once: the person's answer to it decides, and `repeat` means go on.
    writeDurable(at, `${JSON.stringify({ ...e, state: 'done', next: nextNonces(j), told: true })}\n`);
    throw new Error(`an earlier ${e.script} of this line is on the chain (${j.transactions[0].hash}) with other values than this one; nothing more was sent. If it is right, the line is done; a repeat sends the new one`);
  }
  const data = !a.signature ? '0x' : /^0x[0-9a-fA-F]*$/.test(a.signature) ? a.signature : String(exec('cast', ['calldata', a.signature, ...a.args], { encoding: 'utf8' })).trim();
  const known = knownCount(dir, chainId, lower(from));
  let nonce = await settledCount(rpc, lower(from), { wait, waits });
  for (let i = 0; nonce < known; i += 1) {
    if (i >= waits) throw new Error(`the network's node still shows ${nonce} transactions of ${from}, and this deploy has seen ${known}; nothing was sent`);
    await wait(3_000);
    nonce = await settledCount(rpc, lower(from), { wait, waits });
  }
  const hex = (n) => `0x${BigInt(n).toString(16)}`;
  const entry = { state: 'begun', script: `cast send ${name}`, chainId, block: num(await rpc('eth_blockNumber')), tx: { from: lower(from), to: lower(a.to), value: hex(a.value), input: data, nonce: hex(nonce), chainId: hex(chainId) } };
  writeDurable(file, `${JSON.stringify(entry)}\n`);
  if (env.REHEARSE !== '1') settle(dir);
  await finish(entry, 'sent');
}

export async function before({ dir, records, broadcastRoot, cacheRoot = '', forgeArgs, env, log, fetchImpl = fetch, exec = execFileSync, wait = sleep, settle = settleDisk }) {
  const { rpc: url, script, rest } = readForgeArgs(forgeArgs);
  const key = callKey(dir, script.replace(/\.s\.sol$/, ''), rest);
  const file = join(dir, `${key}.json`);
  const rpc = rpcReader(url, fetchImpl);
  const signing = signers(env, exec);

  const begin = async () => {
    const nonces = {};
    for (const a of signing.keys()) nonces[a] = await countAt(rpc, a, 'latest');
    if (records && existsSync(records)) copyRecords(records, join(dir, `${key}.records`));
    writeDurable(file, `${JSON.stringify({ state: 'begun', script, chainId: num(await rpc('eth_chainId')), block: num(await rpc('eth_blockNumber')), nonces, journals: journals(broadcastRoot, script) })}\n`);
    // The folders above it and the copied records too, before forge may send.
    // A rehearsal's copy of a network is gone after a power cut anyway.
    if (env.REHEARSE !== '1') settle(dir);
    return { answer: 'run', key };
  };
  if (!existsSync(file)) return begin();
  const entry = readJson(file);
  if (entry.state === 'done') {
    log(`${script}: every transaction of this call is on the chain; not sent again`);
    return { answer: 'skip', key };
  }
  const changed = changedJournals(entry.journals, journals(broadcastRoot, script));
  if (changed.length > 1 || changed.some((c) => c.split('/')[0] !== String(entry.chainId))) throw new Error(`${script} left journals this way on cannot tell apart: ${changed.join(', ')}`);
  if (!changed.length) {
    for (const [a, n] of Object.entries(entry.nonces)) {
      if ((await countAt(rpc, a, 'pending')) !== n) throw new Error(`${script} left no journal, but ${a} has sent something since; a person has to read the chain`);
    }
    if (records && existsSync(join(dir, `${key}.records`))) restoreRecords(join(dir, `${key}.records`), records);
    setForgeNoteAside(cacheRoot, script, entry.chainId, key);
    log(`${script}: the stopped call had sent nothing; running it again`);
    return begin();
  }
  const journalFile = join(broadcastRoot, script, changed[0]);
  let journal;
  try {
    journal = readJson(journalFile);
  } catch {
    throw new Error(`${script}'s journal is cut off and cannot be read; a person has to read the chain`);
  }
  log(`${script}: a stopped call left its journal; reading the chain`);
  const finished = await finishJournal(journal, { rpc, send: castSend(url, signing, exec), since: entry.block, chainId: entry.chainId, log, wait });
  // The deploy script reads the journal's time to tell a broadcast of this
  // run from an older one.
  writeDurable(journalFile, `${JSON.stringify({ ...finished, timestamp: Date.now() }, null, 2)}\n`);
  setForgeNoteAside(cacheRoot, script, entry.chainId, key);
  writeDurable(file, `${JSON.stringify({ ...entry, state: 'done', wentOn: true, next: nextNonces(finished) })}\n`);
  return { answer: 'skip', key };
}

export function after({ dir, broadcastRoot, key }) {
  const file = join(dir, `${key}.json`);
  const entry = readJson(file);
  const next = {};
  for (const c of changedJournals(entry.journals, journals(broadcastRoot, entry.script))) {
    const journal = readJson(join(broadcastRoot, entry.script, c));
    const problems = journalProblems(journal);
    if (problems.length) throw new Error(`${entry.script}: ${problems.join('; ')}`);
    nextNonces(journal, next);
  }
  writeDurable(file, `${JSON.stringify({ ...entry, state: 'done', next })}\n`);
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const split = argv.indexOf('--');
  const own = split === -1 ? argv : argv.slice(0, split);
  const option = (n) => (own.includes(n) ? own[own.indexOf(n) + 1] : undefined);
  const dir = resolve(option('--dir') ?? '');
  const broadcastRoot = resolve(option('--journals') ?? '');
  try {
    if (own[0] === 'before' && split !== -1) {
      const { answer, key } = await before({ dir, records: option('--records') ? resolve(option('--records')) : '', cacheRoot: option('--cache') ? resolve(option('--cache')) : '', broadcastRoot, forgeArgs: argv.slice(split + 1), env, log: (m) => console.error(`  · ledger: ${m}`) });
      console.log(`${answer} ${key}`);
      return 0;
    }
    if (own[0] === 'send' && split !== -1) {
      await send({ dir, from: option('--from'), sendArgs: argv.slice(split + 1), env, log: (m) => console.error(`  · ledger: ${m}`) });
      return 0;
    }
    if (own[0] === 'after') {
      after({ dir, broadcastRoot, key: option('--key') });
      return 0;
    }
  } catch (e) {
    console.error(`  ✗ ledger: ${e.message}`);
    return 1;
  }
  console.error('usage: broadcast-ledger.mjs before --dir <folder> --journals <folder> [--records <folder>] [--cache <folder>] -- <forge arguments> | send --dir <folder> --from <address> -- <cast send arguments> | after --dir <folder> --journals <folder> --key <key>');
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exitCode = await main();
