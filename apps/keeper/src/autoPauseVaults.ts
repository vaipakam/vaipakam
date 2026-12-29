/**
 * #4190 signal 4 — the auto-pause watcher's vault pass.
 *
 * Its own pass, on its own clock (`autoPause.ts`): how many vaults and assets
 * there are to read is up to users, so nothing here holds back the reading of
 * the code or of prices.
 *
 * Which shortfall can pause the platform is a question of the asset. A token
 * anyone can write may say what it likes of a balance, so only these can:
 *
 *   - an asset the price guard has a view of: its status is anything but
 *     Unavailable, a distrusted price included. A status that cannot be read
 *     leaves the last answer standing (the mark `pausing-assets`), and an asset
 *     never answered for cannot pause;
 *   - VPFI and the operators' list (`everyVaultAssets`);
 *   - never one on the alert-only list.
 *
 * Only these open a signal row. A shortfall in any other asset is told to the
 * operators in one notice a run, and keeps no row: so no number of such
 * holdings, answering or not, stands between the pass and a real shortfall.
 *
 * The assets on the alert-only list are the operators' own choice, so they are
 * read together with those that can pause, and each has a notice of its own.
 *
 * Each run has `RUN_BUDGET_MS` of time, and its steps are, in this order:
 *
 *   1. the price status of the assets known to pause;
 *   2. every holding with an open row, the longest untried first (the mark
 *      `open-tries`), so one that does not answer goes behind the others;
 *   3. the treasury record of the assets read first (those that can pause and
 *      the alert-only ones);
 *   4. the price status of the other assets the books name, in turn;
 *   5. the vaults that are due (`autoPauseLedger.ts`), each for the assets its
 *      own account's rows name that are read first;
 *   6. with the time left, a share of the other assets: in the treasury
 *      record, then vault by vault.
 *
 * No vault takes more than its share: a visit reads at most `ASSETS_PER_VISIT`
 * assets and starts nothing new after `VISIT_BUDGET_MS`. What it did not reach
 * is kept as a place in the vault's list, and the vault's next visit goes on
 * from there. Every other list is walked the same way. The places are marks:
 * `known-at`, `class-at`, `treasury-at`, `treasury-rest-at`, `rest-offset`,
 * `vault-at:<vault>` and `vault-rest-at:<vault>`.
 *
 * Every few reads are judged, and acted on, before the next are asked for.
 */
import type { Address } from 'viem';
import {
  eachNetwork,
  ledgerShort,
  MAX_SEEN_GAP_SEC,
  openRun,
  REALERT_SEC,
  signalStep,
  step,
  SWEEP_MAX_AGE_SEC,
  type AutoPauseChain,
  type ChainRun,
  type LedgerFigures,
  type LedgerPair,
  type LedgerUnread,
  type PassMarks,
  type Reading,
  type RunDeps,
  type SignalId,
  storeKey,
} from './autoPause';
import { openLedgerQueue, sweepBudget, type VaultSource } from './autoPauseLedger';

export interface VaultRunDeps extends RunDeps {
  vaults: VaultSource;
  /** A clock for the time budget, in milliseconds. */
  clockMs: () => number;
}

const VAULT_PASS: PassMarks = { outbox: 'outbox-vaults', lastRun: 'last-run-vaults', reads: 'the vault records' };

/** The time one network's run has. Open rows are read at its start, so they are read again well inside `MAX_SEEN_GAP_SEC`. */
export const RUN_BUDGET_MS = 4 * 60_000;
/** What each step may take of it; the due vaults have what is left. */
const KNOWN_BUDGET_MS = 15_000;
const OPEN_BUDGET_MS = 60_000;
const TREASURY_BUDGET_MS = 20_000;
const CLASS_BUDGET_MS = 20_000;
const REST_BUDGET_MS = 45_000;
/** One vault's share of a run. */
export const ASSETS_PER_VISIT = 100;
export const VISIT_BUDGET_MS = 20_000;
/** Holdings asked for before the time is looked at again. */
export const PAIRS_PER_READ = 8;
/** How long one head block serves the reads: a node keeps the state of recent blocks only. */
const HEAD_MAX_AGE_MS = 15_000;

export async function runVaultWatch(raw: VaultRunDeps): Promise<void> {
  await eachNetwork(raw, VAULT_PASS, (chain, deps) => runVaults(chain, { ...deps, vaults: raw.vaults, clockMs: raw.clockMs }));
}

const pairKey = (vault: string, asset: string) => `${vault}:${asset}`.toLowerCase();

/** `all` in a fixed order, starting after `at`. */
function goOnFrom(all: readonly Address[], at: string | null): Address[] {
  const sorted = [...new Set(all.map((a) => a.toLowerCase() as Address))].sort();
  const i = at === null ? 0 : sorted.findIndex((a) => a > at);
  return i <= 0 ? sorted : [...sorted.slice(i), ...sorted.slice(0, i)];
}

type Ledgers = (LedgerFigures | LedgerUnread)[];

async function runVaults(chain: AutoPauseChain, deps: VaultRunDeps): Promise<void> {
  const lastRun = await deps.marks.get(chain.chainId, VAULT_PASS.lastRun);
  const opened = await openRun(chain, deps, VAULT_PASS);
  if (opened === null) return;
  const run: ChainRun = opened;
  const began = deps.clockMs();
  const until = (ms: number) => Math.min(began + RUN_BUDGET_MS, deps.clockMs() + ms);
  const mark = (name: string) => deps.marks.get(chain.chainId, name);

  let head: { block: bigint; at: number } | null = null;
  const block = async (): Promise<bigint> => {
    if (head === null || deps.clockMs() - head.at > HEAD_MAX_AGE_MS) head = { block: (await chain.status()).block, at: deps.clockMs() };
    return head.block;
  };

  // The assets whose shortfall can pause.
  const alertOnly = new Set(deps.settings.alertOnlyAssets.filter((e) => e.startsWith(`${chain.chainId}:`)).map((e) => e.slice(e.indexOf(':') + 1)));
  const always = new Set(chain.everyVaultAssets.map((a) => a.toLowerCase()));
  const viewed = new Set(((await mark('pausing-assets')) ?? '').split(',').filter((a) => a !== ''));
  const canPause = (asset: string): boolean => !alertOnly.has(asset.toLowerCase()) && (always.has(asset.toLowerCase()) || viewed.has(asset.toLowerCase()));

  /** Read before the rest: what can pause, and what the operators asked to hear of. */
  const readFirst = (asset: string): boolean => alertOnly.has(asset.toLowerCase()) || canPause(asset);

  /**
   * Read `assets` a few at a time from the place kept under `at`, until `end`,
   * and keep the place reached. A step's list goes round: one that does not fit
   * a run is read over several.
   */
  const inTurn = async (at: string, assets: readonly Address[], end: number, read: (some: Address[]) => Promise<void>): Promise<void> => {
    const list = goOnFrom(assets, await mark(at));
    let last: Address | null = null;
    try {
      for (let i = 0; i < list.length && deps.clockMs() < end; i += PAIRS_PER_READ) {
        const some = list.slice(i, i + PAIRS_PER_READ);
        last = some[some.length - 1];
        await read(some);
      }
    } finally {
      if (last !== null) await deps.marks.set(chain.chainId, at, last);
    }
  };

  /** Ask the price guard about assets, and keep the answers. */
  const classify = async (at: string, assets: readonly Address[], ms: number): Promise<void> => {
    const before = [...viewed].sort().join(',');
    try {
      await inTurn(at, assets, until(ms), async (some) => {
        const answers = await chain.hasPriceView(some, await block());
        some.forEach((asset, i) => {
          if (answers[i] === true) viewed.add(asset);
          if (answers[i] === false) viewed.delete(asset);
        });
      });
    } finally {
      const after = [...viewed].sort().join(',');
      if (after !== before) await deps.marks.set(chain.chainId, 'pausing-assets', after);
    }
  };

  // Holdings read this run: none is judged twice against the row it had at the start.
  const read = new Set<string>();
  // Told together, once for the run: what could not be read, and what the
  // assets that cannot pause read.
  const unread: string[] = [];
  const restUnread: string[] = [];
  const restShort: string[] = [];
  const alertOnlyShort = new Map<string, string[]>();
  const judge = async (signal: SignalId, ask: (at: bigint) => Promise<Ledgers>): Promise<void> => {
    const at = await block();
    const known: Reading[] = [];
    for (const f of await ask(at)) {
      const subject = pairKey(f.holder, f.asset);
      const holder = signal === 'treasury-ledger' ? 'treasury' : `vault ${f.holder.toLowerCase()}`;
      const pausing = canPause(f.asset);
      if ('why' in f) {
        if (!readFirst(f.asset)) restUnread.push(`${signal} ${subject}: ${f.why}`);
        else if (run.open.has(storeKey(signal, subject))) known.push({ signal, subject, why: f.why });
        else unread.push(`${signal} ${subject}: ${f.why}`);
        continue;
      }
      const holding = ledgerShort(f.liened, f.held, f.balance);
      const figures = `${holder} liened ${f.liened} held ${f.held} bal ${f.balance}`;
      if (pausing) known.push({ signal, subject, asset: f.asset, holding, figures, block: at });
      else if (holding) {
        const asset = f.asset.toLowerCase();
        if (alertOnly.has(asset)) alertOnlyShort.set(asset, [...(alertOnlyShort.get(asset) ?? []), figures]);
        else restShort.push(`${asset} ${figures}`);
      }
    }
    if (known.length > 0) await signalStep({ ...run, now: deps.nowSec() }, [signal], async () => known, 'not-read');
  };

  /** Read pairs, a few at a time, until `end`; the number read. */
  const readPairs = async (pairs: LedgerPair[], end: number): Promise<number> => {
    let i = 0;
    while (i < pairs.length && deps.clockMs() < end) {
      const some = pairs.slice(i, i + PAIRS_PER_READ);
      i += some.length;
      const fresh = some.filter((p) => !read.has(pairKey(p.vault, p.asset)));
      for (const p of fresh) read.add(pairKey(p.vault, p.asset));
      if (fresh.length > 0) await judge('vault-ledger', (at) => chain.vaultLedgers(fresh, at));
    }
    return i;
  };

  /** Read one vault's holdings from where its last visit stopped; whether all of them were read. */
  const visit = async (vault: Address, assets: readonly Address[], place: string): Promise<boolean> => {
    const at = await mark(`${place}:${vault}`);
    const list = goOnFrom(assets, at);
    const n = await readPairs(list.slice(0, ASSETS_PER_VISIT).map((asset) => ({ vault, asset })), until(VISIT_BUDGET_MS));
    if (n >= list.length) {
      if (at !== null) await deps.marks.remove(chain.chainId, `${place}:${vault}`);
      return true;
    }
    if (n > 0) await deps.marks.set(chain.chainId, `${place}:${vault}`, list[n - 1]);
    return false;
  };

  /** The treasury record of some assets. */
  const readTreasury = async (assets: Address[]): Promise<void> => {
    const fresh = assets.filter((a) => !read.has(pairKey(chain.diamond, a)));
    for (const a of fresh) read.add(pairKey(chain.diamond, a));
    if (fresh.length === 0) return;
    await judge('treasury-ledger', async (at) => {
      const t = await chain.treasuryLedgers(fresh, at);
      if (Array.isArray(t)) return t;
      // The Diamond is not the treasury: its record says nothing of a balance.
      for (const key of run.open.keys()) if (key.startsWith('treasury-ledger|')) await deps.store.clear(chain.chainId, 'treasury-ledger', key.slice('treasury-ledger|'.length));
      return [];
    });
  };

  await step(chain, deps, 'the price status of the assets that can pause', () => classify('known-at', [...viewed] as Address[], KNOWN_BUDGET_MS));

  await step(chain, deps, 'the holdings with an open signal', () => readOpen(chain, deps, run, canPause, until(OPEN_BUDGET_MS), readPairs, readTreasury));

  let named: Address[] = [];
  await step(chain, deps, 'the treasury record', async () => {
    named = await chain.treasuryAssets();
    await inTurn('treasury-at', named.filter(readFirst), until(TREASURY_BUDGET_MS), readTreasury);
  });

  await step(chain, deps, 'the price status of the other assets', () => classify('class-at', named.filter((a) => !readFirst(a)), CLASS_BUDGET_MS));

  await step(chain, deps, 'the vaults due a read', async () => {
    const sinceLastRunSec = lastRun === null ? 60 : run.now - Number(lastRun);
    const queue = await openLedgerQueue({ chainId: chain.chainId, marks: deps.marks, source: deps.vaults, nowSec: run.now, sinceLastRunSec });
    let visits = 0;
    let cut = 0;
    try {
      for (let vault = queue.next(); vault !== null && deps.clockMs() < began + RUN_BUDGET_MS; vault = queue.next()) {
        const own = [...(await deps.vaults.vaultAssets(chain.chainId, vault)), ...chain.everyVaultAssets];
        if (!(await visit(vault, own.filter(readFirst), 'vault-at'))) cut += 1;
        queue.done();
        visits += 1;
      }
    } finally {
      await queue.save(deps.nowSec());
    }
    deps.log(`${run.tag}: read ${visits} vaults of ${queue.vaultCount}, ${cut} of them in part; sweep age ${queue.sweepAgeSec}s`);
    if (queue.sweepAgeSec > SWEEP_MAX_AGE_SEC) {
      await deps.alert(chain.chainId, `auto-pause:sweep:${chain.chainId}`, `Auto-pause watcher on ${chain.name}: the sweep of every vault's record has gone ${Math.floor(queue.sweepAgeSec / 3600)} h without completing (${queue.vaultCount} vaults); signal 4 is reading late.`, REALERT_SEC);
    }
  });

  await step(chain, deps, 'the other assets', async () => {
    const end = until(REST_BUDGET_MS);
    const other = (a: Address) => !readFirst(a);
    await inTurn('treasury-rest-at', named.filter(other), Math.min(end, until(REST_BUDGET_MS / 3)), readTreasury);
    const count = await deps.vaults.vaultCount(chain.chainId);
    const offset = Number((await mark('rest-offset')) ?? '0');
    const from = offset < count ? offset : 0;
    let done = 0;
    for (const vault of count === 0 ? [] : await deps.vaults.vaultsPage(chain.chainId, from, sweepBudget(count))) {
      if (deps.clockMs() >= end) break;
      const own = [...(await deps.vaults.vaultAssets(chain.chainId, vault)), ...chain.everyVaultAssets];
      done += 1;
      await deps.marks.set(chain.chainId, 'rest-offset', String((from + done) % count));
      await visit(vault, own.filter(other), 'vault-rest-at');
    }
  });

  await step(chain, deps, 'the notice of unread holdings', async () => {
    if (unread.length === 0) return;
    deps.log(`${run.tag}: ${unread.length} holdings could not be read: ${unread.slice(0, 5).join('; ')}`);
    await deps.alert(chain.chainId, `auto-pause:unread-holdings:${chain.chainId}`, `Auto-pause watcher on ${chain.name}: signal 4 could not read ${unread.length} holdings this run, the first ${unread[0]}. A holding is not counted while it cannot be read.`, REALERT_SEC);
  });
  // One key an asset: a shortfall in one is told whatever another said lately.
  for (const [asset, shorts] of alertOnlyShort) {
    await step(chain, deps, `the notice of alert-only asset ${asset}`, async () => {
      deps.log(`${run.tag}: alert-only asset ${asset}: ${shorts.length} holdings short: ${shorts.slice(0, 5).join('; ')}`);
      await deps.alert(chain.chainId, `auto-pause:alert-only:${chain.chainId}:${asset}`, `Auto-pause watcher on ${chain.name}: ${shorts.length} holdings of ${asset} read short, the first ${shorts.slice(0, 3).join('; ')}. It is on the alert-only list, so this never pauses the platform.`, REALERT_SEC);
    });
  }
  await step(chain, deps, 'the notice of the other assets', async () => {
    if (restShort.length + restUnread.length === 0) return;
    deps.log(`${run.tag}: assets with no price source: ${restShort.length} holdings short, ${restUnread.length} not read: ${[...restShort.slice(0, 5), ...restUnread.slice(0, 5)].join('; ')}`);
    const parts = [
      ...(restShort.length > 0 ? [`${restShort.length} read short, the first ${restShort.slice(0, 3).join('; ')}`] : []),
      ...(restUnread.length > 0 ? [`${restUnread.length} could not be read, the first ${restUnread[0]}`] : []),
    ];
    await deps.alert(chain.chainId, `auto-pause:cannot-pause:${chain.chainId}`, `Auto-pause watcher on ${chain.name}: holdings in assets that never pause the platform (no price source known on the guard): ${parts.join('. ')}.`, REALERT_SEC);
  });
  await deps.marks.set(chain.chainId, VAULT_PASS.lastRun, String(deps.nowSec()));
}

/**
 * Read the holdings with an open row, the longest untried first. When each was
 * last tried is kept apart from when it last answered, so one that stops
 * answering takes its turn like any other. A row whose asset can no longer
 * pause is not read; past the gap limit, when its count would start again
 * anyway, it is dropped.
 */
async function readOpen(
  chain: AutoPauseChain,
  deps: VaultRunDeps,
  run: ChainRun,
  canPause: (asset: string) => boolean,
  end: number,
  readPairs: (pairs: LedgerPair[], end: number) => Promise<number>,
  readTreasury: (assets: Address[]) => Promise<void>,
): Promise<void> {
  const tries = parseTries(await deps.marks.get(chain.chainId, 'open-tries'));
  const rows: { key: string; signal: SignalId; holder: Address; asset: Address; tried: number }[] = [];
  for (const [key, row] of run.open) {
    const [signal, subject] = key.split('|') as [SignalId, string];
    if (signal !== 'vault-ledger' && signal !== 'treasury-ledger') continue;
    const [holder, asset] = subject.split(':') as [Address, Address];
    if (canPause(asset)) rows.push({ key, signal, holder, asset, tried: tries.get(key) ?? row.lastSeen });
    else if (run.now - row.lastSeen > MAX_SEEN_GAP_SEC) {
      deps.log(`${run.tag}: ${key} dropped: its asset can no longer pause`);
      await deps.store.clear(chain.chainId, signal, subject);
    }
  }
  rows.sort((a, b) => a.tried - b.tried);
  const errors: unknown[] = [];
  let n = 0;
  while (n < rows.length && deps.clockMs() < end) {
    const some = rows.slice(n, n + PAIRS_PER_READ);
    n += some.length;
    for (const r of some) r.tried = deps.nowSec();
    // One group that fails holds back none after it.
    try {
      await readPairs(some.filter((r) => r.signal === 'vault-ledger').map((r) => ({ vault: r.holder, asset: r.asset })), Infinity);
    } catch (err) {
      errors.push(err);
    }
    try {
      await readTreasury(some.filter((r) => r.signal === 'treasury-ledger').map((r) => r.asset));
    } catch (err) {
      errors.push(err);
    }
  }
  if (rows.length > 0) await deps.marks.set(chain.chainId, 'open-tries', JSON.stringify(Object.fromEntries(rows.map((r) => [r.key, r.tried]))));
  else if (tries.size > 0) await deps.marks.remove(chain.chainId, 'open-tries');
  if (n < rows.length) deps.log(`${run.tag}: ${rows.length - n} of ${rows.length} open rows not read this run`);
  if (errors.length > 0) throw errors[0];
}

function parseTries(raw: string | null): Map<string, number> {
  try {
    return new Map(Object.entries(JSON.parse(raw ?? '{}') as Record<string, number>));
  } catch {
    return new Map();
  }
}
