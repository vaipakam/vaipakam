#!/usr/bin/env node
/**
 * #4228 — the FEED REGISTRY DIFF: what a chain's `VaipakamFeedRegistry` must
 * be told to match the chain's reviewed bindings file
 * (`contracts/deployments/<slug>/feed-bindings.json`, drafted by
 * `chainlink-feed-bindings.mjs` and merged by pull-request review), checked
 * against Chainlink's official directory as it stands today.
 *
 * It signs nothing and sends nothing. The feed service
 * (`feed-registry-service.mjs`, ops/feed-registry/) runs it once a day with
 * its proposer key and proposes what it returns; anyone can run it by hand to
 * see the same answer (`--chain`, below).
 *
 * WHAT IT DECIDES, per (token, quote) of the price entries:
 *
 *   - a binding the registry lacks        → an ADD (`expectedFeed` zero);
 *   - a binding the registry holds with a different feed, decimals,
 *     category, heartbeat or pair name    → a CHANGE (`expectedFeed` is the
 *                                            feed it replaces);
 *   - a registry entry no binding names   → a REMOVAL (`feed` zero).
 *
 * Every binding is checked against today's directory first: it must still be
 * listed at its `directoryPath`, with the same proxy, decimals, heartbeat and
 * category, no shutdown date and not hidden. A binding the directory no
 * longer agrees with is never proposed: it is reported for a re-draft of the
 * bindings file, and the registry entry it would have replaced or removed is
 * left as it is. A shutdown date on a binding the registry already holds is
 * reported every run, so the file gets its replacement before the feed stops.
 *
 * WHAT IT LEAVES FOR A PERSON (`held`), never proposed:
 *
 *   - for the OWNER: anything outside a proposer's scope — a high, new or
 *     custom category, written or replaced — and every rate entry (the
 *     registry refuses both from a proposer; rate entries are not in a
 *     bindings file at all and are left out of the diff);
 *   - for the MULTISIG: a change or removal of a token with open loans. The
 *     registry would accept it from a proposer, but a token that prices an
 *     open loan is repriced only by the Safe's own decision (#4228). "Open"
 *     is read from the Diamond: collateral pledged under live liens
 *     (`getConcentration(token).pledged`) or open principal lent in it
 *     (`getMarketLedger(token).lent`). A token whose figures could not be
 *     read counts as having open loans;
 *   - every removal, when a run would propose more than `maxRemove` of them:
 *     a bindings file that lost that many entries at once is a mistake until
 *     a person says otherwise.
 *
 * A pair a pending proposal already covers (anyone's) is left to that
 * proposal and reported as `covered`.
 *
 * Usage (read-only):
 *   node feed-registry-diff.mjs --chain base --rpc <url> [--directory <file>] [--date YYYYMMDD]
 * prints the plan as JSON. Without --directory it fetches the chain's
 * directory; the RPC URL is never printed.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, getAddress, http, isAddress } from 'viem';
import { CHAINS } from './chainlink-feed-bindings.mjs';
import { isEntryPoint } from './entry-point.mjs';
import { readComposedAbi } from './build-diamond-abi.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** `VaipakamFeedRegistry.Category`, in enum order. */
export const CATEGORY = Object.freeze(['low', 'medium', 'high', 'new', 'custom']);
/** `VaipakamFeedRegistry.EntryKind`. */
export const KIND = Object.freeze({ Price: 0, Rate: 1 });
/** Categories a proposer may write or touch. */
const PROPOSER_SCOPE = new Set(['low', 'medium']);
/** `VaipakamFeedRegistry.MAX_CHANGES`: the most changes one proposal carries. */
export const MAX_CHANGES = 64;
/** Removals one run may propose before every removal waits for a person. */
export const DEFAULT_MAX_REMOVE = 3;

const ZERO = '0x0000000000000000000000000000000000000000';
const lower = (s) => String(s).toLowerCase();
/** The key the registry files a price entry under, as text. */
export const pairKey = (base, quote) => `${lower(base)}|${lower(quote)}`;

export const sha256 = (bytes) => `0x${createHash('sha256').update(bytes).digest('hex')}`;
export const todayUtc = (now = new Date()) => Number(now.toISOString().slice(0, 10).replace(/-/g, ''));

/** The path of a chain's reviewed bindings file in this checkout. */
export function bindingsPath(slug) {
  return join(REPO, 'contracts', 'deployments', slug, 'feed-bindings.json');
}

/**
 * The entries a bindings file asks the registry to hold: its drafted
 * `bindings` and its hand-written `manual` entries, each as the registry's
 * own fields. Throws on a file the registry could not take as written (two
 * entries for one pair, a quote the registry does not key, a category it
 * does not know), so a malformed file stops the run instead of being half
 * applied.
 */
export function wantedEntries(file) {
  if (!file || file.schema !== 1) throw new Error('the bindings file is not schema 1');
  const out = [];
  const seen = new Set();
  const take = (b, origin, where) => {
    if (!isAddress(b.token ?? '') || !isAddress(b.feed ?? '') || !isAddress(b.quoteAddress ?? quoteAddressOf(b.quote) ?? '')) {
      throw new Error(`${where}: token, feed and quote must be addresses`);
    }
    const quote = getAddress(b.quoteAddress ?? quoteAddressOf(b.quote));
    if (!CATEGORY.includes(b.category)) throw new Error(`${where}: unknown category ${b.category}`);
    if (!Number.isInteger(b.feedDecimals) || !Number.isInteger(b.heartbeat) || b.heartbeat <= 0) {
      throw new Error(`${where}: feedDecimals and heartbeat must be whole numbers`);
    }
    if (typeof b.pair !== 'string' || !b.pair.includes(' / ')) throw new Error(`${where}: pair must be the feed's description`);
    const k = pairKey(b.token, quote);
    if (seen.has(k)) throw new Error(`${where}: ${b.pair} for ${b.token} is bound twice`);
    seen.add(k);
    out.push({
      base: getAddress(b.token),
      quote,
      feed: getAddress(b.feed),
      feedDecimals: b.feedDecimals,
      category: b.category,
      heartbeat: b.heartbeat,
      pair: b.pair,
      directoryPath: b.directoryPath ?? null,
      origin,
    });
  };
  (file.bindings ?? []).forEach((b, i) => take(b, 'binding', `bindings[${i}]`));
  (file.manual ?? []).forEach((m, i) => take(m, 'manual', `manual[${i}]`));
  return out;
}

function quoteAddressOf(q) {
  return q === 'USD' ? '0x0000000000000000000000000000000000000348' : q === 'ETH' ? '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE' : null;
}

/**
 * Each wanted entry against today's directory. `ok` holds the ones that
 * still agree with it (and the manual entries that name no directory path:
 * their source is the owner's, stated in the file). `stale` holds the rest,
 * each with what changed. `notices` names every wanted feed with a shutdown
 * date, whether or not it is otherwise current.
 */
export function checkAgainstDirectory(wanted, directory) {
  const byPath = new Map();
  for (const f of directory) if (f?.path) byPath.set(f.path, f);
  const ok = [];
  const stale = [];
  const notices = [];
  for (const w of wanted) {
    if (!w.directoryPath) {
      ok.push(w);
      continue;
    }
    const f = byPath.get(w.directoryPath);
    if (!f) {
      stale.push({ ...w, problems: [`no longer in the directory at ${w.directoryPath}`] });
      continue;
    }
    const docs = f.docs ?? {};
    const problems = [];
    if (!isAddress(f.proxyAddress ?? '') || lower(f.proxyAddress) !== lower(w.feed)) {
      problems.push(`the directory's proxy is now ${f.proxyAddress ?? 'none'}`);
    }
    if (f.decimals !== w.feedDecimals) problems.push(`the directory says ${f.decimals} decimals`);
    if (f.heartbeat !== w.heartbeat) problems.push(`the directory says a ${f.heartbeat}s heartbeat`);
    if (f.feedCategory !== w.category) problems.push(`the directory says category ${f.feedCategory || 'unset'}`);
    if (docs.hidden) problems.push('hidden in the directory');
    if (docs.shutdownDate) {
      problems.push(`shutdown date ${docs.shutdownDate}`);
      notices.push({ pair: w.pair, base: w.base, feed: w.feed, shutdownDate: docs.shutdownDate });
    }
    if (problems.length) stale.push({ ...w, problems });
    else ok.push(w);
  }
  return { ok, stale, notices };
}

/** An entry as the plan compares it: the fields a change writes. */
function sameEntry(e, w) {
  return (
    lower(e.feed) === lower(w.feed) &&
    e.feedDecimals === w.feedDecimals &&
    e.category === w.category &&
    e.heartbeat === w.heartbeat &&
    e.pair === w.pair
  );
}

/** What a token's open loans are, as a reason, or null when it has none. */
function openLoans(exposure, base) {
  const x = exposure.get(lower(base));
  if (!x) return 'its open loans could not be read';
  if (x.pledged > 0n || x.lent > 0n) return `it has open loans (${x.pledged} pledged as collateral, ${x.lent} lent)`;
  return null;
}

/**
 * The plan for one chain. Pure.
 *
 * @param wanted     {@link checkAgainstDirectory}'s result for the chain.
 * @param entries    the registry's live entries at the finalized block:
 *                   `{ base, quote, kind (0|1), feed, feedDecimals,
 *                   category (name), heartbeat, pair }`.
 * @param pending    pending proposals: `{ id, proposer, changes: [{ base,
 *                   quote, kind }] }`.
 * @param exposure   Map of lower-case token → `{ pledged, lent }` (bigints),
 *                   for every token the plan may change or remove; a token
 *                   missing from it counts as having open loans.
 * @returns `{ changes, held, covered, stale, notices, unchanged, ratesLeft }`.
 *          `changes` are the registry's `Change` structs, in a stable order
 *          (adds, then changes, then removals, each by pair name).
 */
export function planFeedUpdate({ wanted, entries, pending = [], exposure = new Map(), maxRemove = DEFAULT_MAX_REMOVE }) {
  const live = new Map();
  // The tokens with an entry only the owner may set, in any quote: the registry
  // takes no change of such a token from a proposer.
  const ownersToken = new Map();
  let ratesLeft = 0;
  for (const e of entries) {
    if (e.kind === KIND.Rate) ownersToken.set(lower(e.base), 'a rate entry');
    else if (!PROPOSER_SCOPE.has(e.category)) ownersToken.set(lower(e.base), `a category ${e.category} entry (${e.pair})`);
    if (e.kind === KIND.Rate) {
      ratesLeft += 1;
      continue;
    }
    live.set(pairKey(e.base, e.quote), e);
  }
  const coveredBy = new Map();
  for (const p of pending) {
    for (const c of p.changes) if (c.kind === KIND.Price) coveredBy.set(pairKey(c.base, c.quote), p);
  }
  const staleKeys = new Set(wanted.stale.map((w) => pairKey(w.base, w.quote)));

  const adds = [];
  const changes = [];
  let removals = [];
  const held = [];
  const covered = [];
  let unchanged = 0;

  const coveredOr = (k, pair, then) => {
    const p = coveredBy.get(k);
    if (p) covered.push({ pair, proposal: p.id, proposer: p.proposer });
    else then();
  };

  for (const w of wanted.ok) {
    const k = pairKey(w.base, w.quote);
    const e = live.get(k);
    if (e && sameEntry(e, w)) {
      unchanged += 1;
      continue;
    }
    coveredOr(k, w.pair, () => {
      if (!PROPOSER_SCOPE.has(w.category)) {
        held.push({ pair: w.pair, base: w.base, for: 'owner', why: `category ${w.category} is outside a proposer's scope` });
        return;
      }
      const owners = ownersToken.get(lower(w.base));
      if (owners) {
        held.push({ pair: w.pair, base: w.base, for: 'owner', why: `the registry has ${owners} for this token, so every change of it is the owner's` });
        return;
      }
      if (!e) {
        adds.push(change(w, ZERO));
        return;
      }
      if (e.pair !== w.pair) {
        held.push({ pair: w.pair, base: w.base, for: 'owner', why: `it renames the entry ${e.pair}, and a new pair name is the owner's` });
        return;
      }
      const loans = openLoans(exposure, w.base);
      if (loans) {
        held.push({ pair: w.pair, base: w.base, for: 'multisig', why: `a change of ${e.feed} to ${w.feed}: ${loans}` });
        return;
      }
      changes.push(change(w, e.feed));
    });
  }

  const wantedKeys = new Set(wanted.ok.map((w) => pairKey(w.base, w.quote)));
  for (const [k, e] of live) {
    if (wantedKeys.has(k) || staleKeys.has(k)) continue;
    coveredOr(k, e.pair, () => {
      const owners = ownersToken.get(lower(e.base));
      if (owners) {
        held.push({ pair: e.pair, base: e.base, for: 'owner', why: `no binding names it, and the registry has ${owners} for this token, so its removal is the owner's` });
        return;
      }
      const loans = openLoans(exposure, e.base);
      if (loans) {
        held.push({ pair: e.pair, base: e.base, for: 'multisig', why: `no binding names it: ${loans}` });
        return;
      }
      removals.push({
        base: getAddress(e.base),
        quote: getAddress(e.quote),
        kind: KIND.Price,
        expectedFeed: getAddress(e.feed),
        feed: ZERO,
        feedDecimals: 0,
        category: 0,
        heartbeat: 0,
        pair: '',
        // Kept for the report only; dropped before encoding.
        label: e.pair,
      });
    });
  }
  if (removals.length > maxRemove) {
    for (const r of removals) {
      held.push({ pair: r.label, base: r.base, for: 'multisig', why: `one of ${removals.length} removals, more than the ${maxRemove} a run may propose` });
    }
    removals = [];
  }

  const byPair = (a, b) => (a.pair || a.label).localeCompare(b.pair || b.label) || lower(a.base).localeCompare(lower(b.base));
  return {
    changes: [...adds.sort(byPair), ...changes.sort(byPair), ...removals.sort(byPair)],
    held,
    covered,
    stale: wanted.stale.map((w) => ({ pair: w.pair, base: w.base, inRegistry: live.has(pairKey(w.base, w.quote)), problems: w.problems })),
    notices: wanted.notices,
    unchanged,
    ratesLeft,
  };
}

function change(w, expectedFeed) {
  return {
    base: w.base,
    quote: w.quote,
    kind: KIND.Price,
    expectedFeed: getAddress(expectedFeed),
    feed: w.feed,
    feedDecimals: w.feedDecimals,
    category: CATEGORY.indexOf(w.category),
    heartbeat: w.heartbeat,
    pair: w.pair,
  };
}

/** A change as the registry's ABI encodes it (no report-only fields). */
export function encodable(c) {
  const { label, ...rest } = c;
  return rest;
}

/** A change's pair name for a report: its own, or the removed entry's. */
export const changeLabel = (c) => c.pair || c.label || `${c.base} / ${c.quote}`;

/** Split changes into proposals the registry takes (at most {@link MAX_CHANGES} each). */
export function batches(changes, size = MAX_CHANGES) {
  const out = [];
  for (let i = 0; i < changes.length; i += size) out.push(changes.slice(i, i + size));
  return out;
}

// ---------------------------------------------------------------- reads

/** The registry's live entries, paged, at block `blockNumber`. */
export async function readEntries(client, registry, abi, blockNumber, pageSize = 100n) {
  const count = await client.readContract({ address: registry, abi, functionName: 'entryCount', blockNumber });
  const out = [];
  for (let offset = 0n; offset < count; offset += pageSize) {
    const [bases, quotes, kinds, entries] = await client.readContract({
      address: registry,
      abi,
      functionName: 'entriesPage',
      args: [offset, pageSize],
      blockNumber,
    });
    for (let i = 0; i < bases.length; i++) {
      const e = entries[i];
      out.push({
        base: bases[i],
        quote: quotes[i],
        kind: Number(kinds[i]),
        feed: e.feed,
        feedDecimals: Number(e.feedDecimals),
        category: CATEGORY[Number(e.category)],
        heartbeat: Number(e.heartbeat),
        pair: e.pair,
      });
    }
  }
  return out;
}

/**
 * Open loans per token, from the Diamond at block `blockNumber`. A token
 * whose read fails is left out, which the plan reads as open loans.
 */
export async function readExposure(client, diamond, abis, tokens, blockNumber) {
  const out = new Map();
  for (const t of new Set(tokens.map(lower))) {
    try {
      const c = await client.readContract({ address: diamond, abi: abis.concentration, functionName: 'getConcentration', args: [t], blockNumber });
      const m = await client.readContract({ address: diamond, abi: abis.marketLedger, functionName: 'getMarketLedger', args: [t], blockNumber });
      out.set(t, { pledged: BigInt(c.pledged), lent: BigInt(m[2]) });
    } catch {}
  }
  return out;
}

/** Tokens whose open loans the plan may need: every live and wanted price base. */
export function tokensToRead(entries, wanted) {
  return [...entries.filter((e) => e.kind === KIND.Price).map((e) => e.base), ...wanted.ok.map((w) => w.base)];
}

/** The ABIs the reads use, from this release's exports. */
export function loadAbis() {
  // A facet's whole ABI is its file plus the shared errors and events (#4443).
  const read = (name) => readComposedAbi(name);
  return {
    registry: read('VaipakamFeedRegistry'),
    concentration: read('CollateralConcentrationFacet'),
    marketLedger: read('MarketLedgerFacet'),
    priceGuard: read('PriceGuard'),
  };
}

// ---------------------------------------------------------------- CLI

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    if (!['--chain', '--rpc', '--directory', '--date', '--pending'].includes(flag)) throw new Error(`unknown flag ${flag}`);
    if (argv[i + 1] === undefined) throw new Error(`${flag} needs a value`);
    args[flag.slice(2)] = argv[i + 1];
  }
  if (!args.chain || !CHAINS[args.chain]) throw new Error(`--chain must be one of ${Object.keys(CHAINS).join(', ')}`);
  if (!args.rpc) throw new Error('--rpc is required');
  return args;
}

async function main(argv) {
  const args = parseArgs(argv);
  const chain = CHAINS[args.chain];
  const deployment = JSON.parse(readFileSync(new URL('../src/deployments.json', import.meta.url), 'utf8'))[String(chain.chainId)];
  if (!deployment?.feedRegistry) throw new Error(`no feedRegistry recorded for ${args.chain} in this release's deployments.json`);
  const file = JSON.parse(readFileSync(bindingsPath(args.chain), 'utf8'));
  const dirBytes = args.directory ? readFileSync(args.directory) : Buffer.from(await (await fetch(chain.directory)).arrayBuffer());
  const directory = JSON.parse(dirBytes.toString('utf8'));
  const wanted = checkAgainstDirectory(wantedEntries(file), directory);
  const client = createPublicClient({ transport: http(args.rpc) });
  if ((await client.getChainId()) !== chain.chainId) throw new Error(`--rpc does not serve ${args.chain}`);
  const block = await client.getBlock({ blockTag: 'finalized' });
  const abis = loadAbis();
  const entries = await readEntries(client, deployment.feedRegistry, abis.registry, block.number);
  const exposure = deployment.diamond ? await readExposure(client, deployment.diamond, abis, tokensToRead(entries, wanted), block.number) : new Map();
  const pending = args.pending ? JSON.parse(readFileSync(args.pending, 'utf8')) : [];
  const plan = planFeedUpdate({ wanted, entries, pending, exposure });
  const out = {
    chain: args.chain,
    registry: deployment.feedRegistry,
    finalizedBlock: Number(block.number),
    directory: { sha256: sha256(dirBytes), date: Number(args.date ?? todayUtc()) },
    pendingRead: Boolean(args.pending),
    ...plan,
    changes: plan.changes.map((c) => ({ ...c, pair: changeLabel(c) })),
  };
  console.log(JSON.stringify(out, null, 2));
  if (!args.pending) console.error('note: no --pending file given, so pairs a pending proposal covers are not marked; the service reads them itself');
}

if (isEntryPoint(import.meta)) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`feed-registry-diff: ${err.message}`);
    process.exit(1);
  });
}
