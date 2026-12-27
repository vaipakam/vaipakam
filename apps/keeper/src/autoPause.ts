/**
 * #4190 — the auto-pause watcher's rule.
 *
 * A separate service beside the keeper (`keeper-host.mjs --auto-pause`, its
 * own unit, env file, key and lease; `host/autoPauseHost.ts`). It watches four
 * signals, each a rule with numbers, and may open the platform's bounded pause
 * window, `AdminFacet.autoPause(reason)`, for the ones the design allows to.
 * Its key holds WATCHER_ROLE and no other role: it can open a window, never
 * extend one, never unpause, and the chain refuses a new window until the
 * cooldown after the last one has passed.
 *
 *   1. price: the price guard's own status for an asset reads distrusted
 *      (`getAssetPriceStatus` = Divergent, read from the guard, never
 *      recomputed) on every read for AUTO_PAUSE_PRICE_HOLD_SEC (default
 *      15 minutes) and at least AUTO_PAUSE_PRICE_MIN_READS reads (default 3).
 *   2. room: an asset's withdrawal limit has less than
 *      AUTO_PAUSE_ROOM_FLOOR_BPS of its capacity left (default 5%) on every
 *      read for AUTO_PAUSE_ROOM_HOLD_SEC (default 30 minutes). The waiting
 *      queue half follows the queue (#4230).
 *   Signals 1 and 2 are about one asset, and the platform window would stop
 *   every asset, so they ALERT ONLY until the per-asset pause entry (#4498)
 *   is on chain. That is this module's rule (`ALERT_ONLY`), not a setting.
 *   3. code: the code the Diamond runs differs from the network's recorded
 *      anchor (`autoPauseCode.ts`). A change whose owner-only step was taken
 *      by the RECORDED owner (the bundle's Timelock executing a call to the
 *      changed contract, or before handover the recorded admin's own
 *      transaction; for the vault beacon, whose executions are open after a
 *      wait, the proposal it took, and a guardian revoke onto a registered
 *      successor) is EXPLAINED: it alerts "record update owed" until the
 *      bundle's anchor matches, and never pauses. An UNEXPLAINED change
 *      pauses once a read in a later block confirms it and, on a network with
 *      two different providers, both read the same code at one block. With no
 *      anchor the signal reports "no record" and never pauses.
 *   4. ledger: an ERC-20 holding whose own record says more is liened and
 *      held than the holder has (`liened + held > balanceOf`), in a user
 *      vault, or the treasury record against the Diamond's balance where the
 *      Diamond is the treasury. It pauses once two reads at least
 *      AUTO_PAUSE_LEDGER_CONFIRM_SEC apart (default 5 minutes), in different
 *      blocks, both show it. An asset named in AUTO_PAUSE_ALERT_ONLY_ASSETS
 *      (one that rebases or takes a fee in transfer) alerts only.
 *
 * Two alerts stand beside the signals and never pause: any move of who owns
 * a watched contract (an ownership transfer or one started, or a grant or
 * revoke of an owner role), and a gap in the watcher's own runs.
 *
 * Every signal that starts, trips or clears is posted to the operator chat,
 * armed or not. Disarmed (AUTO_PAUSE_ENABLED unset) it reads, keeps its
 * timers and alerts, and never sends. The on-chain reason has one short form
 * (`pauseReason`), so every automatic pause says which signal fired.
 *
 * This module holds the rules and the run; the reads and the one send are the
 * chain adapter's (`host/autoPauseChain.ts`), the stores the host's.
 */
import type { Address, Hex } from 'viem';
import { summarizeFailure } from '@vaipakam/lib/errorDescription';
import { MAX_SCAN_BLOCKS, PLACEMENT_MARKS, placeCodeChange, readBoundCursor, writeBoundCursor, type ChangeTx, type CodeCheck, type Explanation, type OwnershipChange } from './autoPauseCode';
import { planLedgerReads, type VaultSource } from './autoPauseLedger';

export type SignalId = 'price' | 'room' | 'code' | 'vault-ledger' | 'treasury-ledger';

/** The signal's number on the card, as the on-chain reason states it. */
export const SIGNAL_NUMBER: Record<SignalId, number> = {
  price: 1,
  room: 2,
  code: 3,
  'vault-ledger': 4,
  'treasury-ledger': 4,
};

/**
 * The signals that never open the platform window, and why. Signals 1 and 2
 * concern one asset; stopping the whole platform for them is outside the
 * design until the per-asset entry exists.
 */
export const ALERT_ONLY: Partial<Record<SignalId, string>> = {
  price: 'one asset only; the per-asset pause entry is not on chain yet (#4498), so this alerts only',
  room: 'one asset only; the per-asset pause entry is not on chain yet (#4498), so this alerts only',
};

export interface AutoPauseSettings {
  priceHoldSec: number;
  priceMinReads: number;
  roomHoldSec: number;
  /** Room left below this share of capacity, in basis points, counts. */
  roomFloorBps: number;
  ledgerConfirmSec: number;
  /** `chainId:asset` (lowercase) of assets whose ledger signal alerts only. */
  alertOnlyAssets: string[];
  /**
   * `chainId:asset` (lowercase) of assets the ledger signal reads beside the
   * ones the indexer's books name: a treasury conversion output, or any asset
   * a record can carry that no loan, offer or Auto-lend slot names.
   */
  ledgerExtraAssets: string[];
}

export const AUTO_PAUSE_DEFAULTS: AutoPauseSettings = {
  priceHoldSec: 15 * 60,
  priceMinReads: 3,
  roomHoldSec: 30 * 60,
  roomFloorBps: 500,
  ledgerConfirmSec: 5 * 60,
  alertOnlyAssets: [],
  ledgerExtraAssets: [],
};

type ListSetting = 'alertOnlyAssets' | 'ledgerExtraAssets';
type NumericSetting = Exclude<keyof AutoPauseSettings, ListSetting>;

/** The bounds each number is held inside; a value outside is refused, not clamped. */
export const SETTING_BOUNDS: Record<NumericSetting, [number, number]> = {
  priceHoldSec: [5 * 60, 6 * 3600],
  priceMinReads: [3, 60],
  roomHoldSec: [5 * 60, 6 * 3600],
  roomFloorBps: [1, 5000],
  ledgerConfirmSec: [5 * 60, 3600],
};

export const SETTING_ENV: Record<keyof AutoPauseSettings, string> = {
  priceHoldSec: 'AUTO_PAUSE_PRICE_HOLD_SEC',
  priceMinReads: 'AUTO_PAUSE_PRICE_MIN_READS',
  roomHoldSec: 'AUTO_PAUSE_ROOM_HOLD_SEC',
  roomFloorBps: 'AUTO_PAUSE_ROOM_FLOOR_BPS',
  ledgerConfirmSec: 'AUTO_PAUSE_LEDGER_CONFIRM_SEC',
  alertOnlyAssets: 'AUTO_PAUSE_ALERT_ONLY_ASSETS',
  ledgerExtraAssets: 'AUTO_PAUSE_LEDGER_EXTRA_ASSETS',
};

/**
 * The settings from the environment. A value that is not a whole number, is
 * outside its bounds, or (for the asset list) is not `chainId:0xaddress`, is
 * refused by name, and the service then does not start: a watcher running on
 * a setting nobody meant is worse than none.
 */
export function readAutoPauseSettings(vars: Record<string, string | undefined>): { settings: AutoPauseSettings; refused: string[] } {
  const settings: AutoPauseSettings = { ...AUTO_PAUSE_DEFAULTS, alertOnlyAssets: [], ledgerExtraAssets: [] };
  const refused: string[] = [];
  for (const key of Object.keys(SETTING_BOUNDS) as NumericSetting[]) {
    const raw = vars[SETTING_ENV[key]]?.trim();
    if (raw === undefined || raw === '') continue;
    if (!/^\d+$/.test(raw)) {
      refused.push(`${SETTING_ENV[key]} is not a whole number`);
      continue;
    }
    const n = Number(raw);
    const [lo, hi] = SETTING_BOUNDS[key];
    if (n < lo || n > hi) {
      refused.push(`${SETTING_ENV[key]} must be from ${lo} to ${hi}`);
      continue;
    }
    settings[key] = n;
  }
  for (const name of ['alertOnlyAssets', 'ledgerExtraAssets'] as const) {
    const list = vars[SETTING_ENV[name]]?.trim();
    if (!list) continue;
    for (const entry of list.split(',').map((e) => e.trim()).filter(Boolean)) {
      if (!/^\d+:0x[0-9a-fA-F]{40}$/.test(entry)) {
        refused.push(`${SETTING_ENV[name]} entry "${entry}" is not chainId:0xaddress`);
        continue;
      }
      settings[name].push(entry.toLowerCase());
    }
    settings[name] = [...new Set(settings[name])].sort();
  }
  return { settings, refused };
}

/** The settings as one line, printed at start-up and compared each run. */
export function settingsLine(s: AutoPauseSettings): string {
  return [
    `price distrusted for ${s.priceHoldSec}s over at least ${s.priceMinReads} reads (alert only until #4498)`,
    `room below ${s.roomFloorBps} bps for ${s.roomHoldSec}s (alert only until #4498)`,
    'code: an unexplained change pauses once a later block confirms it',
    `ledger: pauses once confirmed ${s.ledgerConfirmSec}s later in a later block`,
    `ledger alert-only assets: ${s.alertOnlyAssets.length ? s.alertOnlyAssets.join(', ') : 'none'}`,
    `ledger extra assets: ${s.ledgerExtraAssets.length ? s.ledgerExtraAssets.join(', ') : 'none'}`,
  ].join('; ');
}

/**
 * Signal 2's test: room left below the floor share of capacity. A limit that
 * is not set (capacity 0) never holds.
 */
export function roomBelowFloor(capacity: bigint, roomNow: bigint, floorBps: number): boolean {
  if (capacity === 0n) return false;
  return roomNow * 10_000n < capacity * BigInt(floorBps);
}

/** Signal 4's test: the record says more is spoken for than the holder has. */
export function ledgerShort(liened: bigint, held: bigint, balance: bigint): boolean {
  return liened + held > balance;
}

/** One signal's reading on one run. `holding` false clears its row. */
export interface Observation {
  signal: SignalId;
  /** What the signal is about: an asset, `holder:asset`, or the Diamond (lowercase). */
  subject: string;
  /** The asset for the on-chain reason, or null for a platform-wide signal. */
  asset: Address | null;
  holding: boolean;
  /** The figures, short: they go into the on-chain reason. */
  figures: string;
  /** More for the operators, when there is more to say. */
  detail?: string;
  /** The block this reading was taken at. */
  block: bigint;
  /** Why this reading alerts but never pauses, when it does. */
  withheld?: string;
}

/** A signal that could not be read this run. Never counted either way. */
export interface Unreadable {
  signal: SignalId;
  subject: string;
  why: string;
}

export type Reading = Observation | Unreadable;

export const isObservation = (r: Reading): r is Observation => 'holding' in r;

/** Where the platform's pause stands, read in one block. */
export interface PauseStatus {
  block: bigint;
  /** The chain's time at that block. */
  chainTime: number;
  paused: boolean;
  /** Unix seconds an auto-pause window ends, 0 when none is open. */
  pausedUntil: number;
  /** The first time a new window may open, 0 when none ever has. */
  availableAt: number;
}

/** What the watcher's key holds on a network. */
export interface RoleCheck {
  watcher: boolean;
  /** Every other Diamond role the key holds, by name. */
  others: string[];
}

export function roleRefusal(r: RoleCheck): string | null {
  if (r.others.length > 0) return `the watcher key holds ${r.others.join(', ')}; it may hold WATCHER_ROLE and nothing else`;
  if (!r.watcher) return 'the watcher key does not hold WATCHER_ROLE';
  return null;
}

export type SendOutcome =
  | { kind: 'sent'; hash: Hex; status: 'success' | 'reverted' | 'pending' }
  | { kind: 'refused'; reason: string };

/** One ledger read: a holder, an asset, the record and the balance. */
export interface LedgerFigures {
  holder: Address;
  asset: Address;
  liened: bigint;
  held: bigint;
  balance: bigint;
}

/** A ledger read that failed, by holder and asset. */
export interface LedgerUnread {
  holder: Address;
  asset: Address;
  why: string;
}

/** One network as the watcher sees it: reads and the one send. */
export interface AutoPauseChain {
  chainId: number;
  name: string;
  diamond: Address;
  watcher: Address;
  roles(): Promise<RoleCheck>;
  status(): Promise<PauseStatus>;
  /** Signals 1 and 2 for the open pairs' assets, at `block`. */
  observeAssets(settings: AutoPauseSettings, block: bigint): Promise<Reading[]>;
  /** Signal 3's comparison at `block`, from the provider the run reads on. */
  checkCode(block: bigint): Promise<CodeCheck>;
  /**
   * The same comparison from two different providers at one block (a confirm
   * read, `providers.ts`), or null when the network has only one provider.
   */
  confirmCode(): Promise<readonly [CodeCheck, CodeCheck] | null>;
  /** The code-change transactions in `[from, to]`. */
  codeChanges(from: bigint, to: bigint): Promise<ChangeTx[]>;
  /** Whether a change transaction carries the recorded owner's execution. */
  explainChange(tx: ChangeTx): Promise<Explanation>;
  /** The canonical block hash at a height. */
  blockHash(block: bigint): Promise<string>;
  /** Every move of who owns a watched contract in `[from, to]`. */
  ownershipChanges(from: bigint, to: bigint): Promise<OwnershipChange[]>;
  /** The ERC-20 assets a vault record can hold a lien or a held amount in. */
  ledgerAssets(): Promise<Address[]>;
  /** Each vault's record and balance for each asset, at `block`. */
  vaultLedgers(vaults: Address[], assets: Address[], block: bigint): Promise<(LedgerFigures | LedgerUnread)[]>;
  /**
   * The treasury record against the Diamond's balance for each asset at
   * `block`, or why it does not apply (the Diamond is not the treasury).
   */
  treasuryLedgers(assets: Address[], block: bigint): Promise<(LedgerFigures | LedgerUnread)[] | { notApplicable: string }>;
  /** Simulate, then send `autoPause(reason)` from the watcher key. */
  autoPause(reason: string): Promise<SendOutcome>;
}

/** One open signal's stored state. */
export interface SignalRow {
  since: number;
  lastSeen: number;
  reads: number;
  firstBlock: bigint;
}

/** The watcher's signal rows (keeper private database, migration 0022). */
export interface SignalStore {
  open(chainId: number): Promise<Map<string, SignalRow>>;
  upsert(chainId: number, signal: SignalId, subject: string, row: SignalRow): Promise<void>;
  clear(chainId: number, signal: SignalId, subject: string): Promise<void>;
  recordSend(row: SendRecord): Promise<void>;
  /** Delete every signal row of a network (its Diamond changed under this run). */
  clearChain(chainId: number): Promise<void>;
}

/** One pause the watcher sent or the chain refused, as the audit table keeps it. */
export interface SendRecord {
  chainId: number;
  diamond: Address;
  at: number;
  signal: SignalId;
  subject: string;
  reason: string;
  hash: string | null;
  outcome: string;
}

/** Named marks per network (chain 0 for the service's own). */
export interface MarkStore {
  get(chainId: number, name: string): Promise<string | null>;
  set(chainId: number, name: string, value: string): Promise<void>;
  remove(chainId: number, name: string): Promise<void>;
  /** Delete every mark of a network. */
  clearChain(chainId: number): Promise<void>;
}

export const storeKey = (signal: SignalId, subject: string) => `${signal}|${subject.toLowerCase()}`;

/**
 * A gap between reads longer than this restarts a signal's count: a condition
 * nobody read for that long is not known to have held through it.
 */
export const MAX_SEEN_GAP_SEC = 10 * 60;

/** What it takes for a holding reading to trip. */
export function tripRule(signal: SignalId, s: AutoPauseSettings): { holdSec: number; minReads: number; laterBlock: boolean } {
  switch (signal) {
    case 'price':
      return { holdSec: s.priceHoldSec, minReads: s.priceMinReads, laterBlock: false };
    case 'room':
      return { holdSec: s.roomHoldSec, minReads: 1, laterBlock: false };
    case 'code':
      return { holdSec: 0, minReads: 2, laterBlock: true };
    default:
      return { holdSec: s.ledgerConfirmSec, minReads: 2, laterBlock: true };
  }
}

/** The decision for one observation, with the row to store. */
export type Verdict =
  | { kind: 'clear' }
  | { kind: 'watching'; row: SignalRow; started: boolean }
  | { kind: 'tripped'; row: SignalRow; heldSec: number; withheld?: string };

export function judge(obs: Observation, prior: SignalRow | undefined, nowSec: number, settings: AutoPauseSettings): Verdict {
  if (!obs.holding) return { kind: 'clear' };
  const fresh = prior === undefined || nowSec - prior.lastSeen > MAX_SEEN_GAP_SEC;
  const row: SignalRow = fresh
    ? { since: nowSec, lastSeen: nowSec, reads: 1, firstBlock: obs.block }
    : { since: prior.since, lastSeen: nowSec, reads: prior.reads + 1, firstBlock: prior.firstBlock };
  const rule = tripRule(obs.signal, settings);
  const heldSec = nowSec - row.since;
  const met = heldSec >= rule.holdSec && row.reads >= rule.minReads && (!rule.laterBlock || obs.block > row.firstBlock);
  if (!met) return { kind: 'watching', row, started: fresh };
  return { kind: 'tripped', row, heldSec, withheld: ALERT_ONLY[obs.signal] ?? obs.withheld };
}

/** The on-chain reason's byte limit. */
export const REASON_MAX_BYTES = 160;

/**
 * The on-chain reason, one fixed form: `auto-pause s<n> <asset|-> <figures>
 * b<block>`, at most 160 bytes, printable ASCII only. The figures are cut,
 * never the rest.
 */
export function pauseReason(obs: Observation, block: bigint): string {
  const head = `auto-pause s${SIGNAL_NUMBER[obs.signal]} ${obs.asset ? obs.asset.toLowerCase() : '-'} `;
  const tail = ` b${block}`;
  const room = REASON_MAX_BYTES - head.length - tail.length;
  let figures = obs.figures.replace(/[^\x20-\x7e]/g, '?');
  if (figures.length > room) figures = `${figures.slice(0, Math.max(0, room - 1))}~`;
  return head + figures + tail;
}

export interface RunDeps {
  chains: AutoPauseChain[];
  store: SignalStore;
  marks: MarkStore;
  vaults: VaultSource;
  settings: AutoPauseSettings;
  armed: boolean;
  /**
   * The Diamond the keeper has adopted for a network (keeper_deployment), or
   * null when it has recorded none. The watcher writes a network's private
   * rows only once this equals its own configured Diamond: the keeper's
   * adoption refuses private rows written before its record, and owns the
   * reset when the Diamond changes.
   */
  adopted: (chainId: number) => Promise<string | null>;
  /** Renew the lease; false stops the run before any send. */
  holdLease: () => Promise<boolean>;
  /**
   * Post to the operator chat under a key, re-sent at most every interval.
   * Resolves false when the post neither went out now nor had gone out under
   * that key before (no channel, a failed post, a fenced chain). The run
   * keeps such a notice in its outbox and posts it again on later runs.
   */
  alert: (chainId: number | null, key: string, text: string, minIntervalSec: number) => Promise<boolean | void>;
  nowSec: () => number;
  log: (line: string) => void;
}

/** Re-post a standing condition at most this often. */
export const REALERT_SEC = 6 * 3600;
/** The full vault sweep must finish within this; older, the operators hear. */
export const SWEEP_MAX_AGE_SEC = 24 * 3600;

/** A failure as one short line with every URL and credential removed (#2759): RPC errors carry the endpoint. */
const shortError = (err: unknown) => summarizeFailure(err);

/** One run over every network. One network's failure never stops another's. */
export async function runAutoPause(raw: RunDeps): Promise<void> {
  const deps = withOutbox(raw);
  await flushOutbox(raw, 0);
  await noteSettings(deps);
  for (const chain of deps.chains) {
    try {
      await flushOutbox(raw, chain.chainId);
      await runChain(chain, deps);
    } catch (err) {
      deps.log(`[auto-pause] ${chain.name}: run failed: ${shortError(err)}`);
    }
  }
}

/** The most undelivered notices kept per network; older ones are dropped, and the drop logged. */
const OUTBOX_MAX = 50;

interface PendingNotice {
  chainId: number | null;
  key: string;
  text: string;
  interval: number;
}

const readOutbox = (raw: string | null): PendingNotice[] => {
  if (raw === null) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? (v as PendingNotice[]) : [];
  } catch {
    return [];
  }
};

/**
 * Every notice the watcher posts exists only in the post, so one that could
 * not go out (no channel, a failed post, a fenced chain) is kept in the
 * network's `outbox` mark and posted again at the start of later runs until
 * it goes out. The wrapped `alert` resolves true once a notice is delivered
 * or kept; a failure to keep it throws, and the run stops there.
 */
function withOutbox(deps: RunDeps): RunDeps {
  return {
    ...deps,
    alert: async (chainId, key, text, interval) => {
      if ((await deps.alert(chainId, key, text, interval)) !== false) return true;
      const slot = chainId ?? 0;
      const kept = readOutbox(await deps.marks.get(slot, 'outbox')).filter((p) => p.key !== key);
      kept.push({ chainId, key, text, interval });
      const dropped = kept.length - OUTBOX_MAX;
      if (dropped > 0) deps.log(`[auto-pause] outbox ${slot}: ${dropped} undelivered notice(s) dropped (more than ${OUTBOX_MAX} kept)`);
      await deps.marks.set(slot, 'outbox', JSON.stringify(kept.slice(-OUTBOX_MAX)));
      return true;
    },
  };
}

/** Post the notices kept for `slot` again; those that still do not go out stay kept. */
async function flushOutbox(deps: RunDeps, slot: number): Promise<void> {
  const list = readOutbox(await deps.marks.get(slot, 'outbox'));
  if (list.length === 0) return;
  const still: PendingNotice[] = [];
  for (const p of list) if ((await deps.alert(p.chainId, p.key, p.text, p.interval)) === false) still.push(p);
  if (still.length === list.length) return;
  if (still.length === 0) await deps.marks.remove(slot, 'outbox');
  else await deps.marks.set(slot, 'outbox', JSON.stringify(still));
}

/** Post the settings to the operator chat whenever they differ from the last run's. */
async function noteSettings(deps: RunDeps): Promise<void> {
  const line = settingsLine(deps.settings);
  const last = await deps.marks.get(0, 'settings');
  if (last === line) return;
  await deps.alert(null, `auto-pause:settings:${fnv1a(line)}`, `Auto-pause watcher settings ${last === null ? 'in force' : 'changed'}: ${line}.${last === null ? '' : ` Before: ${last}.`}`, 0);
  await deps.marks.set(0, 'settings', line);
}

async function runChain(chain: AutoPauseChain, deps: RunDeps): Promise<void> {
  const now = deps.nowSec();
  const tag = `[auto-pause] ${chain.name}`;
  const diamond = chain.diamond.toLowerCase();
  const adopted = await deps.adopted(chain.chainId);
  if (adopted !== diamond) {
    const why = `the keeper has ${adopted === null ? 'not yet adopted any Diamond' : `adopted ${adopted}, not ${diamond}`} for this network`;
    deps.log(`${tag}: not read this run: ${why}`);
    // Keyed to no chain: a chain-scoped alert row is itself a private row
    // the keeper's adoption would refuse.
    await deps.alert(null, `auto-pause:adoption:${chain.chainId}:${adopted ?? 'none'}:${diamond}`, `Auto-pause watcher on ${chain.name} is NOT watching: ${why}. It starts once the keeper has adopted the configured Diamond ${diamond}; until then nothing on this network can pause automatically.`, REALERT_SEC);
    return;
  }
  await retryPendingSend(chain, deps);
  // The watcher's own epoch: rows written for another Diamond (a run that
  // overlapped the keeper's reset) are dropped before anything reads them.
  const mine = await deps.marks.get(chain.chainId, 'diamond');
  if (mine !== diamond) {
    if (mine !== null) {
      await deps.store.clearChain(chain.chainId);
      await deps.marks.clearChain(chain.chainId);
      deps.log(`${tag}: cleared the rows written for ${mine}; watching ${diamond}`);
    }
    await deps.marks.set(chain.chainId, 'diamond', diamond);
  }
  const roles = await chain.roles();
  const keyRefused = roleRefusal(roles);
  if (keyRefused !== null) {
    deps.log(`${tag}: ${keyRefused}; reading only`);
    await deps.alert(chain.chainId, `auto-pause:key:${chain.chainId}`, `Auto-pause watcher on ${chain.name}: ${keyRefused}. It reads and alerts but sends nothing until the key holds WATCHER_ROLE alone.`, REALERT_SEC);
  }
  const at = await chain.status();
  const open = await deps.store.open(chain.chainId);
  await noteDowntime(chain, deps, now);
  await ownershipReading(chain, deps, at.block);

  // Each step reads its own signals; a step that fails as a whole reports
  // one unreadable line and keeps every row of its signals as it was.
  const readings: Reading[] = [];
  const failed = new Set<SignalId>();
  const step = async (signals: SignalId[], read: () => Promise<Reading[]>) => {
    try {
      readings.push(...(await read()));
    } catch (err) {
      for (const s of signals) failed.add(s);
      readings.push({ signal: signals[0], subject: '*', why: shortError(err) });
    }
  };
  await step(['price', 'room'], () => chain.observeAssets(deps.settings, at.block));
  await step(['code'], () => codeReading(chain, deps, open, at.block));
  await step(['vault-ledger', 'treasury-ledger'], () => ledgerReadings(chain, deps, open, at.block, now));

  const seen = new Set<string>();
  const tripped: { obs: Observation; heldSec: number }[] = [];
  for (const r of readings) {
    const key = storeKey(r.signal, r.subject);
    seen.add(key);
    if (!isObservation(r)) {
      // Unreadable: the row stays as it was, neither counted nor cleared. A
      // signal unread as a whole (the code comparison, or a step's '*') keeps
      // every row of that signal, whatever its subject.
      if (r.signal === 'code' || r.subject === '*') failed.add(r.signal);
      deps.log(`${tag}: ${r.signal} ${r.subject} unreadable: ${r.why}`);
      await deps.alert(chain.chainId, `auto-pause:unreadable:${chain.chainId}:${key}`, `Auto-pause watcher on ${chain.name}: signal ${SIGNAL_NUMBER[r.signal]} (${r.signal}) for ${r.subject} could not be read: ${r.why}. It is not counted while it cannot be read.`, REALERT_SEC);
      continue;
    }
    const prior = open.get(key);
    const v = judge(r, prior, now, deps.settings);
    if (v.kind === 'clear') {
      if (prior) {
        await deps.store.clear(chain.chainId, r.signal, r.subject);
        await deps.alert(chain.chainId, `auto-pause:clear:${chain.chainId}:${key}:${prior.since}`, `Auto-pause watcher on ${chain.name}: ${r.signal} for ${r.subject} has cleared (${r.figures}).`, REALERT_SEC);
      }
      continue;
    }
    await deps.store.upsert(chain.chainId, r.signal, r.subject, v.row);
    const more = r.detail ? ` ${r.detail}` : '';
    if (v.kind === 'watching') {
      if (v.started) {
        const rule = tripRule(r.signal, deps.settings);
        const until = ALERT_ONLY[r.signal] ?? r.withheld;
        await deps.alert(chain.chainId, `auto-pause:start:${chain.chainId}:${key}:${v.row.since}`, `Auto-pause watcher on ${chain.name}: signal ${SIGNAL_NUMBER[r.signal]} (${r.signal}) for ${r.subject} is holding: ${r.figures}.${more} It trips after ${rule.holdSec}s and ${rule.minReads} reads${rule.laterBlock ? ' in a later block' : ''}${until ? `; ${until}` : ''}.`, REALERT_SEC);
      }
      continue;
    }
    if (v.withheld) {
      await deps.alert(chain.chainId, `auto-pause:withheld:${chain.chainId}:${key}:${v.row.since}`, `Auto-pause watcher on ${chain.name}: signal ${SIGNAL_NUMBER[r.signal]} (${r.signal}) for ${r.subject} has held ${v.heldSec}s: ${r.figures}.${more} No pause: ${v.withheld}.`, REALERT_SEC);
      continue;
    }
    tripped.push({ obs: r, heldSec: v.heldSec });
  }

  // A row no longer reported (an asset or vault that left the read set) is
  // cleared, so a later return starts its count again; the rows of a step
  // that failed as a whole stay. Open ledger rows are read every run
  // (`planLedgerReads`), so one missing here was read and found gone.
  for (const key of open.keys()) {
    if (seen.has(key)) continue;
    const i = key.indexOf('|');
    const signal = key.slice(0, i) as SignalId;
    if (failed.has(signal)) continue;
    await deps.store.clear(chain.chainId, signal, key.slice(i + 1));
  }

  if (tripped.length > 0) await sendPause(chain, deps, tripped, keyRefused, now);
  await deps.marks.set(chain.chainId, 'last-run', String(now));
}

/**
 * A gap since the last completed run longer than a signal's gap limit is
 * downtime: nothing was read on this network, and every count restarts.
 */
async function noteDowntime(chain: AutoPauseChain, deps: RunDeps, now: number): Promise<void> {
  const last = await deps.marks.get(chain.chainId, 'last-run');
  if (last === null) return;
  const since = Number(last);
  if (now - since <= MAX_SEEN_GAP_SEC) return;
  await deps.alert(
    chain.chainId,
    `auto-pause:down:${chain.chainId}:${since}`,
    `Auto-pause watcher on ${chain.name} read nothing from ${isoTime(since)} to ${isoTime(now)} (${Math.floor((now - since) / 60)} min). Every signal's count starts again; ownership and code changes in that time are still scanned.`,
    REALERT_SEC,
  );
}

/**
 * Any move of who owns a watched contract alerts at once, never pauses. The
 * scan starts at the first run's block and moves only after a clean read.
 */
async function ownershipReading(chain: AutoPauseChain, deps: RunDeps, block: bigint): Promise<void> {
  // A bound cursor (autoPauseCode.ts): a reorg that replaces a block already
  // scanned steps it back, so an ownership move the new chain carries in that
  // range is read and posted. A notice already posted for the old chain is
  // posted again only if its interval has passed.
  const cursor = await readBoundCursor(deps.marks, chain.chainId, 'owner-scan', (b) => chain.blockHash(b));
  if (cursor === null) {
    await writeBoundCursor(deps.marks, chain.chainId, 'owner-scan', block, await chain.blockHash(block));
    return;
  }
  const from = cursor.block + 1n;
  if (from > block) return;
  const to = from + MAX_SCAN_BLOCKS - 1n < block ? from + MAX_SCAN_BLOCKS - 1n : block;
  let moves: OwnershipChange[];
  let before: string;
  try {
    before = await chain.blockHash(to);
    moves = await chain.ownershipChanges(from, to);
  } catch (err) {
    await deps.alert(chain.chainId, `auto-pause:owner-unreadable:${chain.chainId}`, `Auto-pause watcher on ${chain.name}: ownership changes from block ${from} could not be read: ${shortError(err)}. It reads them again next run.`, REALERT_SEC);
    return;
  }
  // The ownership notice exists only in the post, so the cursor moves past a
  // range only once every notice in it went out (an earlier one, already
  // posted under its key, is not posted twice within the interval).
  let undelivered = 0;
  for (const m of moves) {
    const delivered = await deps.alert(
      chain.chainId,
      `auto-pause:owner:${chain.chainId}:${m.hash}:${m.emitter.toLowerCase()}:${m.event}:${fnv1a(m.detail)}`,
      `OWNERSHIP on ${chain.name}: ${m.event} on ${m.emitter} at block ${m.block}: ${m.detail} (tx ${m.hash}). Confirm it was meant; a change the record does not name means the watcher's explained rule no longer holds.`,
      REALERT_SEC,
    );
    if (delivered === false) undelivered += 1;
  }
  if (undelivered > 0) {
    deps.log(`[auto-pause] ${chain.name}: ${undelivered} ownership notice(s) from blocks ${from}-${to} not delivered; read again next run`);
    return;
  }
  // A reorg while the range was read moves nothing: the next run reads it again.
  if ((await chain.blockHash(to)).toLowerCase() !== before.toLowerCase()) {
    deps.log(`[auto-pause] ${chain.name}: block ${to} was replaced while ownership changes were read; read again next run`);
    return;
  }
  await writeBoundCursor(deps.marks, chain.chainId, 'owner-scan', to, before);
}

/** Signal 3: the comparison, confirmed by two different providers, and placed. */
async function codeReading(chain: AutoPauseChain, deps: RunDeps, open: Map<string, SignalRow>, block: bigint): Promise<Reading[]> {
  const subject = chain.diamond.toLowerCase();
  const c = await chain.checkCode(block);
  if (c.state === 'no-record') return [{ signal: 'code', subject, why: `no record: ${c.why}; this signal never pauses without one` }];
  if (c.state === 'match') {
    await writeBoundCursor(deps.marks, chain.chainId, 'code-match', block, await chain.blockHash(block));
    await deps.marks.set(chain.chainId, 'code-match-fp', c.fingerprint);
    for (const m of PLACEMENT_MARKS) await deps.marks.remove(chain.chainId, m);
    // One cleared reading per open code row (and per placement), so whichever
    // row is open is closed with its notice.
    const subjects = new Set<string>(CODE_PLACEMENTS.map((kind) => `${subject}:${kind}`));
    for (const key of open.keys()) if (key.startsWith('code|')) subjects.add(key.slice('code|'.length));
    return [...subjects].map((s) => ({ signal: 'code' as const, subject: s, asset: null, holding: false, figures: 'matches the recorded anchor', block }));
  }
  // A provider that does not answer throws here: the change is then unread,
  // reported and not counted, like any other failed read.
  const pair = await chain.confirmCode();
  const other = pair?.find((p) => p.state !== 'mismatch' || p.fingerprint.toLowerCase() !== c.fingerprint.toLowerCase());
  if (other) {
    const reads = other.state === 'mismatch' ? `different code (${other.moved.join('; ')})` : other.state;
    return [{ signal: 'code', subject, why: `this run reads a change (${c.moved.join('; ')}) and a provider asked to confirm it reads ${reads}; not counted until two providers read the same code` }];
  }
  const placed = await placeCodeChange({
    chainId: chain.chainId,
    block,
    marks: deps.marks,
    changes: (f, t) => chain.codeChanges(f, t),
    explain: (tx) => chain.explainChange(tx),
    blockHash: (b) => chain.blockHash(b),
  });
  if (placed.kind === 'placing') return [{ signal: 'code', subject, why: placed.why }];
  // The row is keyed by how the change is placed, so a change first read as
  // explained (or unplaceable) and later found unexplained starts its own
  // count: the later-block confirmation is of the unexplained reading. An
  // unexplained row is keyed by its transaction too, so a change a reorg
  // replaced is confirmed afresh, never on the dropped one's count.
  const obs: Observation = {
    signal: 'code',
    subject: placed.kind === 'unexplained' && placed.tx ? `${subject}:unexplained:${placed.tx.toLowerCase()}` : `${subject}:${placed.kind}`,
    asset: null,
    holding: true,
    figures: placed.figures,
    detail: `Moved: ${c.moved.join('; ')}. ${placed.detail}`,
    block,
  };
  if (placed.kind !== 'unexplained') obs.withheld = placed.detail;
  return [obs];
}

/** How a code change can be placed, each its own row (see `codeReading`). */
const CODE_PLACEMENTS = ['explained', 'unplaceable', 'unexplained'] as const;

/** Signal 4: the vaults due a read this run, and the treasury record. */
async function ledgerReadings(chain: AutoPauseChain, deps: RunDeps, open: Map<string, SignalRow>, block: bigint, now: number): Promise<Reading[]> {
  const out: Reading[] = [];
  const assets = await chain.ledgerAssets();
  const openVaults = [...open.keys()]
    .filter((k) => k.startsWith('vault-ledger|'))
    .map((k) => k.slice('vault-ledger|'.length).split(':')[0] as Address);
  const plan = await planLedgerReads({ chainId: chain.chainId, marks: deps.marks, source: deps.vaults, openVaults, nowSec: now });
  if (plan.sweepAgeSec > SWEEP_MAX_AGE_SEC) {
    await deps.alert(chain.chainId, `auto-pause:sweep:${chain.chainId}`, `Auto-pause watcher on ${chain.name}: the sweep of every vault's record has gone ${Math.floor(plan.sweepAgeSec / 3600)} h without completing (${plan.vaultCount} vaults); signal 4 is reading late.`, REALERT_SEC);
  }
  deps.log(`[auto-pause] ${chain.name}: ledger reads ${plan.vaults.length} of ${plan.vaultCount} vaults x ${assets.length} assets; sweep age ${plan.sweepAgeSec}s`);
  const alertOnly = new Set(deps.settings.alertOnlyAssets);
  const toReading = (signal: SignalId, f: LedgerFigures | LedgerUnread): Reading => {
    const subject = `${f.holder}:${f.asset}`.toLowerCase();
    if ('why' in f) return { signal, subject, why: f.why };
    const obs: Observation = {
      signal,
      subject,
      asset: f.asset,
      holding: ledgerShort(f.liened, f.held, f.balance),
      figures: `${signal === 'treasury-ledger' ? 'treasury' : `vault ${f.holder.toLowerCase()}`} liened ${f.liened} held ${f.held} bal ${f.balance}`,
      block,
    };
    if (alertOnly.has(`${chain.chainId}:${f.asset.toLowerCase()}`)) obs.withheld = 'the asset is on the alert-only list (it rebases or takes a fee in transfer)';
    return obs;
  };
  if (plan.vaults.length > 0 && assets.length > 0) {
    for (const f of await chain.vaultLedgers(plan.vaults, assets, block)) out.push(toReading('vault-ledger', f));
  }
  await plan.commit();
  // The treasury read is its own failure: the vault readings above are kept
  // (their cursors have moved) whatever happens here.
  try {
    const t = await chain.treasuryLedgers(assets, block);
    if (Array.isArray(t)) for (const f of t) out.push(toReading('treasury-ledger', f));
  } catch (err) {
    out.push({ signal: 'treasury-ledger', subject: '*', why: shortError(err) });
  }
  return out;
}

async function sendPause(chain: AutoPauseChain, deps: RunDeps, tripped: { obs: Observation; heldSec: number }[], keyRefused: string | null, now: number): Promise<void> {
  const first = tripped[0];
  const status = await chain.status();
  const reason = pauseReason(first.obs, first.obs.block);
  const others = tripped.length > 1 ? ` Also tripped: ${tripped.slice(1).map((t) => `${t.obs.signal} ${t.obs.subject}`).join(', ')}.` : '';
  const key = storeKey(first.obs.signal, first.obs.subject);
  const detail = first.obs.detail ? ` ${first.obs.detail}` : '';
  const hold = async (why: string): Promise<void> => {
    await deps.alert(chain.chainId, `auto-pause:trip:${chain.chainId}:${key}:${why.slice(0, 24)}`, `Auto-pause watcher on ${chain.name}: TRIPPED ${reason}.${detail}${others} Not sent: ${why}.`, REALERT_SEC);
  };

  if (status.paused) return hold('the platform is already paused');
  if (status.pausedUntil > status.chainTime) return hold(`an automatic window is already open until ${isoTime(status.pausedUntil)}`);
  if (status.availableAt > status.chainTime) return hold(`the on-chain cooldown runs until ${isoTime(status.availableAt)}; the Pauser Safe can pause by hand`);
  if (keyRefused !== null) return hold(keyRefused);
  if (!deps.armed) return hold('the watcher is not armed (AUTO_PAUSE_ENABLED unset)');
  if (!(await deps.holdLease())) return hold('this copy does not hold the auto-pause lease');

  const out = await chain.autoPause(reason);
  const record: SendRecord = {
    chainId: chain.chainId,
    diamond: chain.diamond,
    at: now,
    signal: first.obs.signal,
    subject: first.obs.subject,
    reason,
    hash: out.kind === 'sent' ? out.hash : null,
    outcome: out.kind === 'sent' ? out.status : `refused: ${out.reason}`,
  };
  // The send has happened: the operators hear of it whatever the audit write
  // does. A failed write is kept as a mark and written by a later run.
  let audit = '';
  try {
    await deps.store.recordSend(record);
  } catch (err) {
    audit = ` The audit record could not be written (${shortError(err)}); a later run writes it.`;
    try {
      await deps.marks.set(chain.chainId, 'send-pending', JSON.stringify(record));
    } catch (err2) {
      audit = ` The audit record could not be written, nor kept for a later run (${shortError(err2)}): this alert is the only record.`;
    }
  }
  let said: string;
  if (out.kind === 'sent') {
    let windowEnd = 'unknown (the window could not be read after the send)';
    try {
      const after = await chain.status();
      if (after.pausedUntil > 0) windowEnd = isoTime(after.pausedUntil);
    } catch {
      // stated as unknown above
    }
    said = `AUTO-PAUSE SENT on ${chain.name} (${out.status}), tx ${out.hash}. Reason on chain: ${reason}.${detail}${others} The window ends by itself at ${windowEnd}. If this is a real fault, the Pauser Safe must put a standing pause in place before then.${audit}`;
  } else {
    said = `Auto-pause on ${chain.name} NOT sent: the chain refused it in simulation (${out.reason}). Reason it would have carried: ${reason}.${others} The Pauser Safe can pause by hand.${audit}`;
  }
  deps.log(`[auto-pause] ${chain.name}: ${said}`);
  await deps.alert(chain.chainId, `auto-pause:send:${chain.chainId}:${now}`, said, 0);
}

/** Write a send's audit record that an earlier run could not write. */
async function retryPendingSend(chain: AutoPauseChain, deps: RunDeps): Promise<void> {
  const pending = await deps.marks.get(chain.chainId, 'send-pending');
  if (pending === null) return;
  try {
    await deps.store.recordSend(JSON.parse(pending) as SendRecord);
    await deps.marks.remove(chain.chainId, 'send-pending');
  } catch (err) {
    deps.log(`[auto-pause] ${chain.name}: the pending audit record is still not written: ${shortError(err)}`);
  }
}

/** A short stable tag for an alert key (FNV-1a, 32 bits). */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

const isoTime = (sec: number) => `${new Date(sec * 1000).toISOString().replace('.000', '')} (${sec})`;
