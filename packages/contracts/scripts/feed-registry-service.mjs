#!/usr/bin/env node
/**
 * #4228 — the FEED REGISTRY SERVICE: one unattended run that keeps each
 * chain's `VaipakamFeedRegistry` in step with the chain's reviewed bindings
 * file, signed by a key that can only PROPOSE.
 *
 * The registry splits its signers (#2880): a proposer may propose low- and
 * medium-category price entries; every proposal waits the registry's delay
 * (7 to 14 days on a production chain) and the guardian, the Pauser Safe,
 * may veto it in that time; the owner alone proposes anything else. This
 * runner is the proposer half, run once a day by a systemd timer on an
 * always-on machine beside the keeper (ops/feed-registry/). For every
 * configured chain, independently, each run:
 *
 *   1. refuses the chain unless the key is a proposer of the registry and
 *      nothing more (not its owner, pending owner or guardian), the registry
 *      is the one the chain's price guard reads, and no proposal is still
 *      short of the finalized block;
 *   2. fetches Chainlink's directory for the chain once and keeps it on disk,
 *      named by date and hash, as the record of what the run checked against;
 *   3. reads, at the finalized block, the registry's entries, every pending
 *      proposal (its changes from the registry's own events, checked against
 *      the hash the registry stored) and the open loans of every token the
 *      plan may touch, and plans with `feed-registry-diff.mjs`;
 *   4. sets aside every pending proposal whose proposer no longer holds the
 *      authority it proposed under (removed as a proposer, ownership moved,
 *      or removed and appointed again, which starts a new generation): the
 *      registry will never execute it, so it covers nothing. Its own such
 *      proposals it withdraws; another proposer's it reports and leaves;
 *      then it WITHDRAWS each of its own pending proposals the plan no longer makes
 *      exactly as proposed (the bindings file changed, the directory moved,
 *      the entry it expected was replaced, or the token has open loans now),
 *      EXECUTES each of its own the delay has passed for, and PROPOSES the
 *      rest of the plan, at most 64 changes a proposal. A change the registry
 *      refuses on its own checks (a feed not live, a description that does
 *      not match) is dropped from the batch, named in the report, and the
 *      batch is proposed without it;
 *   5. reports once: the journal always, the ops Telegram chat when anything
 *      was sent, failed, refused, is held for a person, or a bound feed has a
 *      shutdown date, and last-run.json.
 *
 * It never proposes anything the merged bindings file does not ask for, never
 * proposes for a chain without one, never touches a rate entry, never
 * executes or withdraws another proposer's proposal, and leaves a change or
 * removal of a token with open loans to the multisig (feed-registry-diff.mjs
 * says how that is read).
 *
 * Which chains run: every chain in {@link FEED_CHAINS} whose RPC is set, that
 * this release's deployments.json records a `feedRegistry`, `diamond` and
 * `priceGuard` for, and that has a bindings file in this release. A chain
 * missing any of them is reported as skipped.
 *
 * Configuration is environment only, one file for every chain
 * (ops/feed-registry/feed-registry.env.example):
 *   FEED_REGISTRY_PROPOSER_PRIVATE_KEY  the proposer key; nothing else may hold it
 *   RPC_<CHAIN>                         one per chain (carries an API key)
 *   FEED_REGISTRY_STATE_DIR             default: $STATE_DIRECTORY (systemd)
 *   FEED_REGISTRY_KEEP_FILES            directory files kept per chain (default 14)
 *   FEED_REGISTRY_MAX_REMOVE            removals a run may propose per chain (default 3)
 *   FEED_REGISTRY_LOG_CHUNK             blocks per event read (default 5000)
 *   TG_OPS_BOT_TOKEN, TG_OPS_CHAT_ID    the ops-internal bot; optional
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BaseError, ContractFunctionRevertedError, encodeAbiParameters, encodeFunctionData, getAddress, keccak256, parseEventLogs } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS } from './chainlink-feed-bindings.mjs';
import { isEntryPoint } from './entry-point.mjs';
import {
  KIND,
  MAX_CHANGES,
  DEFAULT_MAX_REMOVE,
  batches,
  bindingsPath,
  changeLabel,
  checkAgainstDirectory,
  encodable,
  loadAbis,
  pairKey,
  planFeedUpdate,
  readEntries,
  readExposure,
  sha256,
  todayUtc,
  tokensToRead,
  wantedEntries,
} from './feed-registry-diff.mjs';
import { chainClients, loadDeployments, notifyOps, privateKeySecret, readPrivateKey, redact, sendTransaction, writeStateFile } from './sanctions-service.mjs';

/**
 * The chains the service may propose on: the chains a bindings file is
 * drafted for (chainlink-feed-bindings.mjs CHAINS), with the keeper's RPC
 * names where it has one. Polygon has no keeper RPC; its name is new.
 */
export const FEED_CHAINS = Object.freeze(
  [
    ['ethereum', 'Ethereum', 'RPC_ETH'],
    ['base', 'Base', 'RPC_BASE'],
    ['optimism', 'Optimism', 'RPC_OP'],
    ['arbitrum', 'Arbitrum', 'RPC_ARB'],
    ['polygon', 'Polygon', 'RPC_POLYGON'],
  ].map(([slug, name, rpcEnv]) => ({ slug, name, rpcEnv, id: CHAINS[slug].chainId, directoryUrl: CHAINS[slug].directory })),
);

export const DEFAULT_KEEP_FILES = 14;
export const DEFAULT_LOG_CHUNK = 5000n;
/** How many changes the registry may refuse in one batch before the batch
 *  is given up for the run. */
export const MAX_DROPS = 16;

const lower = (s) => String(s).toLowerCase();

/** `VaipakamFeedRegistry.State`. */
const STATE = Object.freeze({ Pending: 1, Vetoed: 3 });

// ---------------------------------------------------------------- proposals

/** The registry's `Change[]` parameter type, from its ABI. */
function changesParam(abi) {
  const propose = abi.find((e) => e.type === 'function' && e.name === 'propose');
  return propose.inputs[0];
}

/** keccak256 of the ABI-encoded change list, as `Proposal.changesHash`. */
export function changesHash(abi, changes) {
  return keccak256(encodeAbiParameters([changesParam(abi)], [changes.map(encodable)]));
}

/**
 * Bring the run's record of proposed change lists up to `toBlock`, reading
 * the registry's `ChangesProposed` events in chunks. The record is the
 * service's own cache of what the registry's events say, never a source of
 * truth: every pending proposal's list is checked against the hash the
 * registry stored before it is used.
 */
export async function scanProposals({ getLogs, cache, fromBlock, toBlock, chunk = DEFAULT_LOG_CHUNK }) {
  const proposals = { ...(cache?.proposals ?? {}) };
  let start = cache?.scannedTo != null ? BigInt(cache.scannedTo) + 1n : BigInt(fromBlock);
  while (start <= toBlock) {
    const end = start + chunk - 1n < toBlock ? start + chunk - 1n : toBlock;
    for (const log of await getLogs(start, end)) {
      proposals[String(log.args.id)] = {
        proposer: getAddress(log.args.proposer),
        block: String(log.blockNumber),
        changes: log.args.changes.map((c) => ({
          base: getAddress(c.base),
          quote: getAddress(c.quote),
          kind: Number(c.kind),
          expectedFeed: getAddress(c.expectedFeed),
          feed: getAddress(c.feed),
          feedDecimals: Number(c.feedDecimals),
          category: Number(c.category),
          heartbeat: Number(c.heartbeat),
          pair: c.pair,
        })),
      };
    }
    start = end + 1n;
  }
  return { scannedTo: String(toBlock), proposals };
}

/**
 * The pending proposals at the finalized block, each with its change list.
 * Throws when a pending proposal's list is missing from the events read or
 * does not hash to what the registry stored: the run then cannot know what
 * is already proposed, and proposes nothing on that chain.
 */
export function pendingFrom({ onChain, cache, abi }) {
  const out = [];
  for (const p of onChain) {
    if (p.state !== STATE.Pending) continue;
    const seen = cache.proposals[String(p.id)];
    if (!seen) throw new Error(`proposal ${p.id} is pending but its ChangesProposed event was not found from the scan's first block; nothing is proposed on this chain until it is`);
    if (changesHash(abi, seen.changes) !== lower(p.changesHash)) throw new Error(`proposal ${p.id}'s event does not hash to the registry's stored list; nothing is proposed on this chain`);
    out.push({ id: p.id, proposer: getAddress(p.proposer), executableAt: p.executableAt, changes: seen.changes });
  }
  return out;
}

/**
 * Every change a vetoed proposal carried, with the proposal's id. The Safe's
 * veto is its decision on exactly that change: the run never proposes it
 * again. A different change for the same pair (the bindings file moved on,
 * or the entry it would replace changed) is a new decision and is proposed.
 * Throws, like {@link pendingFrom}, when a vetoed proposal's list cannot be
 * read, since the run could otherwise put a vetoed change back.
 */
export function vetoedFrom({ onChain, cache, abi }) {
  const out = [];
  for (const p of onChain) {
    if (p.state !== STATE.Vetoed) continue;
    const seen = cache.proposals[String(p.id)];
    if (!seen || changesHash(abi, seen.changes) !== lower(p.changesHash)) {
      throw new Error(`proposal ${p.id} was vetoed but its change list could not be read from the registry's events; nothing is proposed on this chain, so no vetoed change is put back`);
    }
    for (const c of seen.changes) out.push({ id: p.id, change: c });
  }
  return out;
}

/**
 * Whether a pending proposal can still execute: the registry executes it only
 * while its proposer holds the role it proposed under (the owner for an owner
 * proposal, a proposer otherwise) AND the proposer's authority generation is
 * the one recorded with it. Removing a proposer or moving ownership away
 * raises the generation, so a lapse is permanent, even if the same key is
 * appointed again. `auth` maps each lower-cased proposer to
 * `{ isOwner, isProposer, generation }`, read at the same block. A proposer
 * missing from `auth` throws: the run cannot judge what it did not read.
 */
export function proposalLapsed(p, auth) {
  const a = auth.get(lower(p.proposer));
  if (!a) throw new Error(`the authority of proposal ${p.id}'s proposer ${p.proposer} was not read; nothing is proposed on this chain`);
  const held = p.byOwner ? a.isOwner : a.isProposer;
  return !held || BigInt(p.generation) !== BigInt(a.generation);
}

/**
 * Split the proposals read at the finalized block into those that still
 * count and the pending ones whose authority lapsed. A lapsed proposal stays
 * Pending on chain but can never execute, so it must neither cover a pair
 * nor be executed: `live` keeps every non-pending proposal (vetoes still
 * bind) and every pending one that can still execute.
 */
export function splitLapsed(onChain, auth) {
  const live = [];
  const lapsed = [];
  for (const p of onChain) {
    if (p.state === STATE.Pending && proposalLapsed(p, auth)) lapsed.push({ id: p.id, proposer: getAddress(p.proposer), byOwner: p.byOwner });
    else live.push(p);
  }
  return { live, lapsed };
}

/** Same change, field by field (report-only fields aside). */
function sameChange(a, b) {
  return (
    lower(a.base) === lower(b.base) &&
    lower(a.quote) === lower(b.quote) &&
    a.kind === b.kind &&
    lower(a.expectedFeed) === lower(b.expectedFeed) &&
    lower(a.feed) === lower(b.feed) &&
    a.feedDecimals === b.feedDecimals &&
    a.category === b.category &&
    a.heartbeat === b.heartbeat &&
    a.pair === b.pair
  );
}

/**
 * Split this key's pending proposals by whether the plan still makes every
 * change in them exactly as proposed. `plan` must be made with the OTHER
 * proposers' pending proposals only, so the key's own do not cover the pairs
 * they are judged against.
 */
export function judgeOwn(own, plan) {
  const planned = new Map(plan.changes.map((c) => [pairKey(c.base, c.quote), c]));
  const keep = [];
  const withdraw = [];
  for (const p of own) {
    const off = p.changes.filter((c) => {
      const now = planned.get(pairKey(c.base, c.quote));
      return !now || !sameChange(now, c);
    });
    if (off.length) withdraw.push({ ...p, why: `the plan no longer makes ${off.map(changeLabel).join(', ')} as proposed` });
    else keep.push(p);
  }
  return { keep, withdraw };
}

/** The changes still to propose: the plan less every pair a kept proposal of this key covers. */
export function stillToPropose(plan, keep) {
  const covered = new Set(keep.flatMap((p) => p.changes.map((c) => pairKey(c.base, c.quote))));
  return plan.changes.filter((c) => !covered.has(pairKey(c.base, c.quote)));
}

/** The index a registry refusal names, when it names one. */
export function refusedIndex(error, abi) {
  const revert = error instanceof BaseError ? error.walk((e) => e instanceof ContractFunctionRevertedError) : null;
  const data = revert?.data;
  if (!data?.errorName) return null;
  const input = abi.find((e) => e.type === 'error' && e.name === data.errorName)?.inputs?.[0];
  if (input?.name !== 'index') return null;
  return { index: Number(data.args[0]), error: data.errorName };
}

// ---------------------------------------------------------------- one chain

/**
 * One chain's run, every effect injected so the rule is testable:
 *   chainId()            → the RPC's chain id
 *   finalized()          → { number, timestamp } of the finalized block
 *   latestTime()         → the latest block's timestamp
 *   proposalCount(tag)   → `proposalCount` at 'finalized' or 'latest'
 *   roles()              → { proposer, owner, pendingOwner, guardian } (booleans)
 *   registryInUse()      → the price guard's `feedRegistry()` at the finalized block
 *   directory()          → { bytes } of Chainlink's directory file
 *   bindings()           → the parsed bindings file
 *   entries(block)       → the registry's live entries
 *   proposals(block)     → [{ id, state, proposer, executableAt, changesHash, byOwner, generation }]
 *   authority(addrs, b)  → Map of lower-cased proposer → { isOwner, isProposer, generation }
 *   scan(toBlock)        → the proposal cache brought up to `toBlock`
 *   exposure(tokens, b)  → Map of open loans per token
 *   simulatePropose(changes, dir) → resolves, or throws the registry's refusal
 *   send(kind, args)     → kind 'propose' | 'execute' | 'withdraw'; { hash, logs }
 */
export async function runChain({ chain, account, abi, maxRemove = DEFAULT_MAX_REMOVE, effects }) {
  const e = effects;
  const r = { status: 'up-to-date', sent: [], withdrawn: [], lapsed: [], executed: [], proposed: [], refused: [], vetoed: [], held: [], covered: [], stale: [], notices: [] };
  if ((await e.chainId()) !== chain.id) throw new Error(`the RPC does not serve ${chain.name} (${chain.id})`);
  const roles = await e.roles();
  if (!roles.proposer) throw new Error('the key is not a proposer of this registry — the owner appoints it with setProposer');
  const extra = [roles.owner && 'owner', roles.pendingOwner && 'pending owner', roles.guardian && 'guardian'].filter(Boolean);
  if (extra.length) throw new Error(`the key is also the registry's ${extra.join(' and ')} — an unattended key must be a proposer alone`);
  const fin = await e.finalized();
  if (lower(await e.registryInUse(fin.number)) !== lower(chain.registry)) {
    throw new Error(`the price guard does not read the recorded registry ${chain.registry}; nothing is proposed into a registry the Diamond does not price from`);
  }
  const [countFin, countLatest] = [await e.proposalCount('finalized'), await e.proposalCount('latest')];
  if (countFin !== countLatest) throw new Error(`the registry has ${countLatest} proposals at the latest block but ${countFin} at the finalized block; the next run retries once they are final`);

  const { bytes } = await e.directory();
  // The file's date is the day it was fetched: Chainlink publishes no date
  // inside it, and the registry records the date beside the hash.
  const dir = { sha256: sha256(bytes), date: todayUtc() };
  r.directory = dir;
  const wanted = checkAgainstDirectory(wantedEntries(await e.bindings()), JSON.parse(Buffer.from(bytes).toString('utf8')));
  const entries = await e.entries(fin.number);
  const cache = await e.scan(fin.number);
  const onChain = await e.proposals(fin.number);
  const proposers = [...new Set(onChain.filter((p) => p.state === STATE.Pending).map((p) => getAddress(p.proposer)))];
  const { live, lapsed } = splitLapsed(onChain, await e.authority(proposers, fin.number));
  const lapsedOwn = lapsed.filter((p) => lower(p.proposer) === lower(account));
  r.lapsed = lapsed.filter((p) => lower(p.proposer) !== lower(account)).map((p) => ({ id: String(p.id), proposer: p.proposer }));
  const pending = pendingFrom({ onChain: live, cache, abi });
  const vetoed = vetoedFrom({ onChain, cache, abi });
  const own = pending.filter((p) => lower(p.proposer) === lower(account));
  const others = pending.filter((p) => lower(p.proposer) !== lower(account));
  const exposure = await e.exposure(tokensToRead(entries, wanted), fin.number);
  const plan = planFeedUpdate({ wanted, entries, pending: others, exposure, maxRemove });
  Object.assign(r, { held: plan.held, covered: plan.covered, stale: plan.stale, notices: plan.notices, unchanged: plan.unchanged, ratesLeft: plan.ratesLeft });
  r.pending = pending.map((p) => ({ id: String(p.id), proposer: p.proposer, executableAt: String(p.executableAt), changes: p.changes.map(changeLabel) }));

  const { keep, withdraw } = judgeOwn(own, plan);
  // Every send is sequential, and an outcome unknown stops the rest: another
  // send could take its nonce.
  const send = async (kind, args, label) => {
    const out = await e.send(kind, args, label);
    r.sent.push({ kind, label, tx: out.hash });
    return out;
  };
  try {
    // A lapsed proposal of this key first: it can never execute, and leaving
    // it Pending would only clutter the registry's open list.
    for (const p of lapsedOwn) {
      await send('withdraw', [p.id], `withdraw proposal ${p.id}`);
      r.withdrawn.push({ id: String(p.id), why: 'this key lost the authority it was proposed under (removed or appointed again since), so the registry will never execute it' });
    }
    for (const p of withdraw) {
      await send('withdraw', [p.id], `withdraw proposal ${p.id}`);
      r.withdrawn.push({ id: String(p.id), why: p.why });
    }
    const now = await e.latestTime();
    for (const p of keep) {
      if (BigInt(p.executableAt) > now) continue;
      await send('execute', [p.id, p.changes.map(encodable)], `execute proposal ${p.id}`);
      r.executed.push({ id: String(p.id), changes: p.changes.map(changeLabel) });
    }
    const toPropose = stillToPropose(plan, keep).filter((c) => {
      const v = vetoed.find((x) => sameChange(x.change, c));
      if (v) r.vetoed.push({ pair: changeLabel(c), proposal: String(v.id) });
      return !v;
    });
    for (let batch of batches(toPropose, MAX_CHANGES)) {
      for (let drops = 0; batch.length; drops++) {
        try {
          await e.simulatePropose(batch.map(encodable), dir);
          break;
        } catch (err) {
          const hit = refusedIndex(err, abi);
          if (!hit || drops >= MAX_DROPS || hit.index >= batch.length) throw err;
          r.refused.push({ pair: changeLabel(batch[hit.index]), error: hit.error });
          batch = batch.filter((_, i) => i !== hit.index);
        }
      }
      if (!batch.length) continue;
      const out = await send('propose', [batch.map(encodable), dir.sha256, dir.date], `propose ${batch.length} change(s)`);
      r.proposed.push({ id: out.proposalId ?? null, tx: out.hash, changes: batch.map(changeLabel) });
    }
  } catch (err) {
    r.status = 'failed';
    r.error = String(err?.shortMessage ?? err?.message ?? err);
    return r;
  }
  if (r.sent.length) r.status = 'sent';
  return r;
}

// ---------------------------------------------------------------- report

/** Whether a report should reach the ops chat. */
export function needsAlert(report) {
  return Object.values(report.chains).some(
    (c) => c.status === 'failed' || c.status === 'refused' || c.status === 'sent' || c.held?.length || c.refused?.length || c.vetoed?.length || c.notices?.length || c.stale?.some((s) => s.inRegistry),
  );
}

/** One chain's lines. */
export function summarizeChain(c) {
  if (c.status === 'skipped') return [`skipped: ${c.reason}`];
  if (c.status === 'refused') return [`REFUSED, nothing sent: ${c.error}`];
  const lines = [];
  if (c.directory) lines.push(`directory ${c.directory.date} (sha256 ${c.directory.sha256.slice(0, 18)}…); ${c.unchanged ?? 0} entries current${c.ratesLeft ? `, ${c.ratesLeft} rate entr${c.ratesLeft === 1 ? 'y' : 'ies'} left to the owner` : ''}`);
  for (const w of c.withdrawn) lines.push(`withdrew proposal ${w.id}: ${w.why}`);
  for (const l of c.lapsed ?? []) lines.push(`set aside proposal ${l.id} by ${l.proposer}: its proposer lost the authority it was proposed under, so it can never execute and covers nothing; only that proposer can withdraw it`);
  for (const x of c.executed) lines.push(`executed proposal ${x.id}: ${x.changes.join(', ')}`);
  for (const p of c.proposed) lines.push(`proposed${p.id ? ` ${p.id}` : ''} (${p.tx}): ${p.changes.join(', ')}; the Pauser Safe may veto it until its delay ends`);
  for (const v of c.vetoed) lines.push(`vetoed by the Safe in proposal ${v.proposal}, not proposed again: ${v.pair}; change or remove its binding`);
  for (const x of c.refused) lines.push(`the registry refused ${x.pair} (${x.error}); not proposed`);
  for (const h of c.held) lines.push(`for the ${h.for}: ${h.pair} — ${h.why}`);
  for (const s of c.stale) lines.push(`re-draft the bindings file: ${s.pair} — ${s.problems.join('; ')}${s.inRegistry ? ' (the registry keeps its current entry)' : ''}`);
  for (const n of c.notices) lines.push(`SHUTDOWN ${n.shutdownDate}: ${n.pair} (${n.feed}); bind its replacement before then`);
  if (c.covered.length) lines.push(`left to pending proposals: ${c.covered.map((x) => `${x.pair} (#${x.proposal})`).join(', ')}`);
  if (c.status === 'failed') lines.push(`STOPPED: ${c.error}`);
  if (lines.length === 1 && !c.covered.length) lines.push('nothing to propose');
  return lines;
}

export function summarize(report) {
  return Object.entries(report.chains)
    .map(([slug, c]) => `${c.name ?? slug}:\n  ${summarizeChain(c).join('\n  ')}`)
    .join('\n');
}

// ---------------------------------------------------------------- config

export function readConfig(env) {
  const missing = [];
  if (!env.FEED_REGISTRY_PROPOSER_PRIVATE_KEY) missing.push('FEED_REGISTRY_PROPOSER_PRIVATE_KEY');
  const chains = FEED_CHAINS.filter((c) => env[c.rpcEnv]).map((c) => ({ ...c, rpc: env[c.rpcEnv] }));
  if (chains.length === 0) missing.push(`an RPC for at least one chain (${FEED_CHAINS.map((c) => c.rpcEnv).join(', ')})`);
  const stateDir = env.FEED_REGISTRY_STATE_DIR || env.STATE_DIRECTORY;
  if (!stateDir) missing.push('FEED_REGISTRY_STATE_DIR (or systemd StateDirectory=)');
  if (missing.length) throw new Error(`not configured: ${missing.join(', ')}`);
  const whole = (name, fallback, min, max) => {
    if (!env[name]) return fallback;
    if (!/^\d+$/.test(env[name]) || Number(env[name]) < min || Number(env[name]) > max) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
    return Number(env[name]);
  };
  return {
    chains,
    privateKey: readPrivateKey('FEED_REGISTRY_PROPOSER_PRIVATE_KEY', env.FEED_REGISTRY_PROPOSER_PRIVATE_KEY),
    stateDir: stateDir.split(':')[0],
    keepFiles: whole('FEED_REGISTRY_KEEP_FILES', DEFAULT_KEEP_FILES, 1, 1000),
    maxRemove: whole('FEED_REGISTRY_MAX_REMOVE', DEFAULT_MAX_REMOVE, 0, MAX_CHANGES),
    logChunk: BigInt(whole('FEED_REGISTRY_LOG_CHUNK', Number(DEFAULT_LOG_CHUNK), 100, 1_000_000)),
    tgToken: env.TG_OPS_BOT_TOKEN || '',
    tgChatId: env.TG_OPS_CHAT_ID || '',
  };
}

/** Each configured chain with what this release records for it, or why it is skipped. */
export function planChains(chains, deployments, hasBindings = (slug) => existsSync(bindingsPath(slug))) {
  return chains.map((c) => {
    const d = deployments[String(c.id)] ?? {};
    const missing = ['feedRegistry', 'diamond', 'priceGuard'].filter((k) => !d[k]);
    if (missing.length) return { ...c, skipped: `this release's deployments.json records no ${missing.join(', ')} for chain ${c.id}` };
    if (!hasBindings(c.slug)) return { ...c, skipped: `this release has no reviewed bindings file for ${c.slug} (contracts/deployments/${c.slug}/feed-bindings.json)` };
    return { ...c, registry: getAddress(d.feedRegistry), diamond: getAddress(d.diamond), priceGuard: getAddress(d.priceGuard), deployBlock: BigInt(d.deployBlock ?? 0) };
  });
}

// ---------------------------------------------------------------- effects

/**
 * Keep a fetched directory file as `directory-<slug>-<YYYYMMDD>-<first 12 hex
 * of its sha256>.json`, the record of what a run checked against, and prune
 * that chain's oldest so at most `keep` stay.
 */
export function keepDirectoryFile(dir, slug, bytes, keep, today = todayUtc()) {
  const name = `directory-${slug}-${today}-${sha256(bytes).slice(2, 14)}.json`;
  writeFileSync(join(dir, name), bytes);
  const mine = new RegExp(`^directory-${slug}-\\d{8}-[0-9a-f]{12}\\.json$`);
  // Newest first by the date in the name, then by when it was written.
  const files = readdirSync(dir)
    .filter((f) => mine.test(f))
    .map((f) => ({ f, d: f.slice(`directory-${slug}-`.length, `directory-${slug}-`.length + 8), t: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.d.localeCompare(a.d) || b.t - a.t);
  for (const { f } of files.slice(keep)) if (f !== name) rmSync(join(dir, f), { force: true });
  return name;
}

function chainEffects(c, account, abis, cfg) {
  const { client, wallet } = chainClients(c, account);
  const reg = { address: c.registry, abi: abis.registry };
  const proposedEvent = abis.registry.find((x) => x.type === 'event' && x.name === 'ChangesProposed');
  const cacheName = `proposals-${c.slug}.json`;
  return {
    chainId: () => client.getChainId(),
    finalized: () => client.getBlock({ blockTag: 'finalized' }),
    latestTime: async () => (await client.getBlock({ blockTag: 'latest' })).timestamp,
    proposalCount: (blockTag) => client.readContract({ ...reg, functionName: 'proposalCount', blockTag }),
    roles: async () => {
      const [proposer, owner, pendingOwner, guardian] = await Promise.all([
        client.readContract({ ...reg, functionName: 'isProposer', args: [account.address] }),
        client.readContract({ ...reg, functionName: 'owner' }),
        client.readContract({ ...reg, functionName: 'pendingOwner' }),
        client.readContract({ ...reg, functionName: 'guardian' }),
      ]);
      const me = (a) => lower(a) === lower(account.address);
      return { proposer, owner: me(owner), pendingOwner: me(pendingOwner), guardian: me(guardian) };
    },
    registryInUse: (blockNumber) => client.readContract({ address: c.priceGuard, abi: abis.priceGuard, functionName: 'feedRegistry', blockNumber }),
    directory: async () => {
      const res = await fetch(c.directoryUrl, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`the directory answered HTTP ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      keepDirectoryFile(cfg.stateDir, c.slug, bytes, cfg.keepFiles);
      return { bytes };
    },
    bindings: () => JSON.parse(readFileSync(bindingsPath(c.slug), 'utf8')),
    entries: (blockNumber) => readEntries(client, c.registry, abis.registry, blockNumber),
    proposals: async (blockNumber) => {
      const n = await client.readContract({ ...reg, functionName: 'proposalCount', blockNumber });
      const out = [];
      for (let id = 1n; id <= n; id++) {
        const [changesHashOnChain, , , executableAt, proposer, state, byOwner, generation] = await client.readContract({ ...reg, functionName: 'proposals', args: [id], blockNumber });
        out.push({ id, state: Number(state), proposer, executableAt, changesHash: changesHashOnChain, byOwner, generation });
      }
      return out;
    },
    authority: async (proposers, blockNumber) => {
      const owner = await client.readContract({ ...reg, functionName: 'owner', blockNumber });
      const out = new Map();
      for (const a of proposers) {
        const [isProposer, generation] = await Promise.all([
          client.readContract({ ...reg, functionName: 'isProposer', args: [a], blockNumber }),
          client.readContract({ ...reg, functionName: 'authGeneration', args: [a], blockNumber }),
        ]);
        out.set(lower(a), { isOwner: lower(a) === lower(owner), isProposer, generation });
      }
      return out;
    },
    scan: async (toBlock) => {
      let cache = null;
      try {
        const saved = JSON.parse(readFileSync(join(cfg.stateDir, cacheName), 'utf8'));
        if (lower(saved.registry) === lower(c.registry)) cache = saved;
      } catch {}
      const next = await scanProposals({
        cache,
        fromBlock: c.deployBlock,
        toBlock,
        chunk: cfg.logChunk,
        getLogs: async (fromBlock, to) =>
          parseEventLogs({ abi: [proposedEvent], logs: await client.getLogs({ address: c.registry, event: proposedEvent, fromBlock, toBlock: to }) }),
      });
      // A cache that cannot be written costs a rescan next run, never a decision.
      writeStateFile(cfg.stateDir, cacheName, { registry: c.registry, ...next });
      return next;
    },
    exposure: (tokens, blockNumber) => readExposure(client, c.diamond, abis, tokens, blockNumber),
    simulatePropose: (changes, dir) => client.simulateContract({ ...reg, account, functionName: 'propose', args: [changes, dir.sha256, dir.date] }),
    send: async (kind, args, label) => {
      const data = encodeFunctionData({ abi: abis.registry, functionName: kind, args });
      const out = await sendTransaction({ client, wallet, account, to: c.registry, data, label });
      if (kind === 'propose') {
        const ev = parseEventLogs({ abi: [proposedEvent], logs: out.logs }).find((l) => lower(l.address) === lower(c.registry));
        out.proposalId = ev ? String(ev.args.id) : null;
      }
      console.log(`${c.name}: ${label}: included in ${out.hash} (block ${out.blockNumber})`);
      return out;
    },
  };
}

/**
 * `--check`: prove an installed release can run, without configuration or
 * network: its modules load, the registry ABI has what the run calls, and
 * every bindings file in the release parses into entries.
 */
function check() {
  const abis = loadAbis();
  for (const fn of ['propose', 'execute', 'withdraw', 'entriesPage', 'proposals', 'isProposer', 'authGeneration', 'owner']) {
    if (!abis.registry.some((x) => x.type === 'function' && x.name === fn)) throw new Error(`the registry ABI has no ${fn}`);
  }
  const files = FEED_CHAINS.filter((c) => existsSync(bindingsPath(c.slug))).map((c) => `${c.slug} ${wantedEntries(JSON.parse(readFileSync(bindingsPath(c.slug), 'utf8'))).length}`);
  console.log(`feed-registry: release ok (bindings: ${files.join(', ') || 'none'})`);
}

async function main() {
  if (process.argv.includes('--check')) return check();
  const cfg = readConfig(process.env);
  const secrets = [...cfg.chains.map((c) => c.rpc), privateKeySecret(cfg.privateKey), cfg.tgToken];
  const clean = (m) => redact(m, secrets);
  if (!cfg.tgToken || !cfg.tgChatId) console.log('TG_OPS_BOT_TOKEN / TG_OPS_CHAT_ID unset: this run reports to the journal only.');
  mkdirSync(cfg.stateDir, { recursive: true });
  const abis = loadAbis();
  const account = privateKeyToAccount(cfg.privateKey);
  const report = { at: new Date().toISOString(), proposer: account.address, chains: {} };
  // Chains run one after another: they share nothing, and a daily run has time.
  for (const c of planChains(cfg.chains, loadDeployments())) {
    const head = { name: c.name, chainId: c.id, registry: c.registry ?? null };
    if (c.skipped) {
      report.chains[c.slug] = { ...head, status: 'skipped', reason: c.skipped };
      continue;
    }
    try {
      const r = await runChain({ chain: c, account: account.address, abi: abis.registry, maxRemove: cfg.maxRemove, effects: chainEffects(c, account, abis, cfg) });
      if (r.error) r.error = clean(r.error);
      report.chains[c.slug] = { ...head, ...r };
    } catch (e) {
      report.chains[c.slug] = { ...head, status: 'refused', error: clean(e?.shortMessage ?? e?.message ?? e) };
    }
  }
  const text = summarize(report);
  console.log(text);
  const delivery = needsAlert(report) ? await notifyOps({ label: 'feed registry', token: cfg.tgToken, chatId: cfg.tgChatId, text }) : { skipped: true, reason: 'nothing to alert' };
  const unsaved = writeStateFile(cfg.stateDir, 'last-run.json', { ...report, alert: delivery });
  const problems = [];
  const bad = Object.entries(report.chains).filter(([, c]) => c.status === 'failed' || c.status === 'refused');
  if (bad.length) problems.push(`${bad.map(([s]) => s).join(', ')} did not finish`);
  if (delivery.delivered === false) problems.push(`its ops alert was not delivered: ${delivery.reason}`);
  if (unsaved) problems.push(`last-run.json was not written: ${clean(unsaved)}`);
  if (problems.length) throw new Error(problems.join('; '));
}

if (isEntryPoint(import.meta)) {
  main().catch((e) => {
    console.error(`feed-registry: ${redact(e.message, [...FEED_CHAINS.map((c) => process.env[c.rpcEnv]), privateKeySecret(process.env.FEED_REGISTRY_PROPOSER_PRIVATE_KEY), process.env.TG_OPS_BOT_TOKEN])}`);
    process.exit(1);
  });
}
