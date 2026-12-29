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
 * Three alerts stand beside the signals and never pause: any move of who owns
 * a watched contract (an ownership transfer or one started, or a grant or
 * revoke of an owner role), collateral that left for a buyer without the
 * buyer's payment before it (`autoPauseBuyers.ts`), and a gap in the watcher's
 * own runs.
 *
 * Every signal that starts, trips or clears is posted to the operator chat,
 * armed or not. Disarmed (AUTO_PAUSE_ENABLED unset) it reads, keeps its
 * timers and alerts, and never sends. The on-chain reason has one short form
 * (`pauseReason`), so every automatic pause says which signal fired.
 *
 * THREE PASSES, each on its own clock, so none waits for another: the code
 * pass here (`runAutoPause`), the asset pass for signals 1 and 2 (`runAssetWatch`,
 * here) and the vault pass for signal 4 (`runVaultWatch`, autoPauseVaults.ts).
 * How many assets and vaults there are to read is up to users; how soon a code
 * change is read must not be. Each pass works every network at once, keeps its
 * own last-run mark and outbox, and acts on what it reads as it reads it. They
 * share the signal rows (each touches only its own signals) and send one pause
 * at a time per network (`oneSend`).
 *
 * This module holds the rules and the run; the reads and the one send are the
 * chain adapter's (`host/autoPauseChain.ts`), the stores the host's.
 */
import type { Address, Hex } from 'viem';
import { summarizeFailure } from '@vaipakam/lib/errorDescription';
import { buyerLines, purchases, unpaidNotice, type BuyerMovement } from './autoPauseBuyers';
import { MAX_SCAN_BLOCKS, PLACEMENT_MARKS, placeCodeChange, readBoundCursor, writeBoundCursor, type ChangeTx, type CodeCheck, type Explanation, type OwnershipChange } from './autoPauseCode';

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

/** `LibOutflowRule.RoomState.None`: no withdrawal room applies to the asset. */
export const ROOM_STATE_NONE = 1;

/**
 * Signal 2 for one asset, from `withdrawRoom`: whether it holds, and the
 * figures an alert states. Where no room applies the contract answers three
 * zeros, which say nothing about the asset and are never read as a room run
 * dry. In every other state the figures state the room as it stands.
 */
export function roomReading(
  capacity: bigint,
  roomNow: bigint,
  state: number,
  floorBps: number,
): { holding: boolean; figures: string } {
  if (state === ROOM_STATE_NONE) return { holding: false, figures: 'no withdrawal room applies to the asset' };
  return {
    holding: roomBelowFloor(capacity, roomNow, floorBps),
    figures: `room ${roomNow} of ${capacity}, floor ${floorBps} bps`,
  };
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
/** One vault's holding of one asset. */
export interface LedgerPair {
  vault: Address;
  asset: Address;
}

export interface LedgerUnread {
  holder: Address;
  asset: Address;
  why: string;
}

/** One payment past all vaults' room for its asset, in the asset's base units. */
export interface UnitRoomCrossing {
  hash: Hex;
  block: bigint;
  logIndex: number;
  account: Address;
  asset: Address;
  amount: bigint;
  /** What all vaults together had left of it before the payment. */
  roomLeft: bigint;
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
  /**
   * Every payment by a buyer of collateral and every movement of collateral
   * to one in `[from, to]`, or null when this build's contracts record no
   * such payment (then nothing can be set beside the collateral).
   */
  buyerMovements(from: bigint, to: bigint): Promise<BuyerMovement[] | null>;
  /** Every payment to a wallet in `[from, to]` that took more of an asset than all vaults together had left. */
  unitRoomCrossings(from: bigint, to: bigint): Promise<UnitRoomCrossing[]>;
  /**
   * Whether the price guard has a view of each asset at `block`: any status but
   * Unavailable. Null for one that could not be read.
   */
  hasPriceView(assets: readonly Address[], block: bigint): Promise<(boolean | null)[]>;
  /** The ERC-20 assets the treasury record can hold a fee in. */
  treasuryAssets(): Promise<Address[]>;
  /** The assets read in every vault, whatever its account's rows name. */
  everyVaultAssets: readonly Address[];
  /** The record and balance of each vault and asset pair, at `block`. */
  vaultLedgers(pairs: LedgerPair[], block: bigint): Promise<(LedgerFigures | LedgerUnread)[]>;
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
export const shortError = (err: unknown) => summarizeFailure(err);

/** What sets one pass apart: its own outbox and last-run marks. */
export interface PassMarks {
  outbox: string;
  lastRun: string;
  /** What the pass reads, for its downtime notice. */
  reads: string;
}

const CODE_PASS: PassMarks = { outbox: 'outbox', lastRun: 'last-run', reads: 'the code' };
const ASSET_PASS: PassMarks = { outbox: 'outbox-assets', lastRun: 'last-run-assets', reads: 'prices and withdrawal room' };

/**
 * One pass over every network at once, so a slow network holds back no other.
 * One network's failure never stops another's, and the operators hear of it.
 */
export async function eachNetwork(raw: RunDeps, pass: PassMarks, run: (chain: AutoPauseChain, deps: RunDeps) => Promise<void>): Promise<void> {
  const deps = withOutbox(raw, pass.outbox);
  await Promise.all(
    raw.chains.map(async (chain) => {
      await step(chain, deps, 'the kept notices', () => flushOutbox(raw, pass.outbox, chain.chainId));
      await step(chain, deps, `the run that reads ${pass.reads}`, () => run(chain, deps));
    }),
  );
}

/**
 * Run one step of a network's run. A step that throws is logged and posted, and
 * the steps after it still run.
 */
export async function step(chain: AutoPauseChain, deps: RunDeps, name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    deps.log(`[auto-pause] ${chain.name}: ${name} failed: ${shortError(err)}`);
    try {
      await deps.alert(chain.chainId, `auto-pause:step:${chain.chainId}:${fnv1a(name)}`, `Auto-pause watcher on ${chain.name}: ${name} failed: ${shortError(err)}. The other steps still run; this one is tried again next run.`, REALERT_SEC);
    } catch (err2) {
      deps.log(`[auto-pause] ${chain.name}: that failure could not be posted: ${shortError(err2)}`);
    }
  }
}

/** The code pass: who owns the watched contracts, and signal 3. */
export async function runAutoPause(raw: RunDeps): Promise<void> {
  const deps = withOutbox(raw, CODE_PASS.outbox);
  try {
    await flushOutbox(raw, CODE_PASS.outbox, 0);
    await noteSettings(deps);
  } catch (err) {
    deps.log(`[auto-pause] the settings notice failed: ${shortError(err)}`);
  }
  await eachNetwork(raw, CODE_PASS, runChain);
}

/** The asset pass: signals 1 and 2 for the open pairs' assets, and the check of collateral sold to buyers. */
export async function runAssetWatch(raw: RunDeps): Promise<void> {
  await eachNetwork(raw, ASSET_PASS, async (chain, deps) => {
    const run = await openRun(chain, deps, ASSET_PASS);
    if (run === null) return;
    const block = (await chain.status()).block;
    // One failing never skips the other.
    await step(chain, deps, 'the price and room signals', () => signalStep(run, ['price', 'room'], () => chain.observeAssets(deps.settings, block)));
    await step(chain, deps, 'the check of collateral sold to buyers', () => buyerReading(chain, deps, block));
    await step(chain, deps, 'the check of payments past the platform room', () => unitRoomReading(chain, deps, block));
    await deps.marks.set(chain.chainId, ASSET_PASS.lastRun, String(run.now));
  });
}

/**
 * Open a run of a pass other than the code pass, or null when this network is
 * not watched yet: the code pass owns the network's epoch (it posts why a
 * network is not read, and clears the rows of another Diamond), so the others
 * read only once it has recorded the configured Diamond.
 */
export async function openRun(chain: AutoPauseChain, deps: RunDeps, pass: PassMarks): Promise<ChainRun | null> {
  const diamond = chain.diamond.toLowerCase();
  if ((await deps.adopted(chain.chainId)) !== diamond || (await deps.marks.get(chain.chainId, 'diamond')) !== diamond) {
    deps.log(`[auto-pause] ${chain.name}: ${pass.reads} not read this run: the code pass has not opened this network for ${diamond}`);
    return null;
  }
  const now = deps.nowSec();
  await step(chain, deps, 'the downtime check', () => noteDowntime(chain, deps, now, pass));
  // The code pass posts a key that may not send; here it only holds a pause back.
  return { chain, deps, open: await deps.store.open(chain.chainId), keyRefused: roleRefusal(await chain.roles()), now, tag: `[auto-pause] ${chain.name}` };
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
 * network's outbox mark (one per pass) and posted again at the start of later runs until
 * it goes out. The wrapped `alert` resolves true once a notice is delivered
 * or kept; a failure to keep it throws, and the run stops there.
 */
function withOutbox(deps: RunDeps, box: string): RunDeps {
  return {
    ...deps,
    alert: async (chainId, key, text, interval) => {
      if ((await deps.alert(chainId, key, text, interval)) !== false) return true;
      const slot = chainId ?? 0;
      const kept = readOutbox(await deps.marks.get(slot, box)).filter((p) => p.key !== key);
      kept.push({ chainId, key, text, interval });
      const dropped = kept.length - OUTBOX_MAX;
      if (dropped > 0) deps.log(`[auto-pause] ${box} ${slot}: ${dropped} undelivered notice(s) dropped (more than ${OUTBOX_MAX} kept)`);
      await deps.marks.set(slot, box, JSON.stringify(kept.slice(-OUTBOX_MAX)));
      return true;
    },
  };
}

/** Post the notices kept for `slot` again; those that still do not go out stay kept. */
async function flushOutbox(deps: RunDeps, box: string, slot: number): Promise<void> {
  const list = readOutbox(await deps.marks.get(slot, box));
  if (list.length === 0) return;
  const still: PendingNotice[] = [];
  for (const p of list) if ((await deps.alert(p.chainId, p.key, p.text, p.interval)) === false) still.push(p);
  if (still.length === list.length) return;
  if (still.length === 0) await deps.marks.remove(slot, box);
  else await deps.marks.set(slot, box, JSON.stringify(still));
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
    await step(chain, deps, 'the notice of a key that may not send', async () => {
      await deps.alert(chain.chainId, `auto-pause:key:${chain.chainId}`, `Auto-pause watcher on ${chain.name}: ${keyRefused}. It reads and alerts but sends nothing until the key holds WATCHER_ROLE alone.`, REALERT_SEC);
    });
  }
  const at = await chain.status();
  const open = await deps.store.open(chain.chainId);
  // One step failing never skips the next.
  await step(chain, deps, 'the downtime check', () => noteDowntime(chain, deps, now, CODE_PASS));
  await step(chain, deps, 'the ownership scan', () => ownershipReading(chain, deps, at.block));
  await step(chain, deps, 'the code signal', () => signalStep({ chain, deps, open, keyRefused, now, tag }, ['code'], () => codeReading(chain, deps, open, at.block)));
  await step(chain, deps, 'the pending audit record', () => oneSend(chain.chainId, () => retryPendingSend(chain, deps)));
  await deps.marks.set(chain.chainId, CODE_PASS.lastRun, String(now));
}

/** What every step of one network's run shares. */
export interface ChainRun {
  chain: AutoPauseChain;
  deps: RunDeps;
  /** The signal rows open when the run started. */
  open: Map<string, SignalRow>;
  keyRefused: string | null;
  now: number;
  tag: string;
}

/**
 * Read one step's signals, judge them, and pause if one tripped. A step that
 * fails as a whole reports one unreadable line and keeps every row of its
 * signals as it was. One reading that cannot be recorded or posted holds back
 * neither the readings after it nor a pause; the step then fails at its end.
 *
 * `absent` says what a row of these signals with no reading means: gone, when
 * the step reads every subject there is, or simply not read this time.
 */
export async function signalStep(run: ChainRun, signals: SignalId[], read: () => Promise<Reading[]>, absent: 'gone' | 'not-read' = 'gone'): Promise<void> {
  const { chain, deps, open, keyRefused, now, tag } = run;
  const failed = new Set<SignalId>();
  let readings: Reading[];
  try {
    readings = await read();
  } catch (err) {
    for (const s of signals) failed.add(s);
    readings = [{ signal: signals[0], subject: '*', why: shortError(err) }];
  }

  const seen = new Set<string>();
  const tripped: { obs: Observation; heldSec: number }[] = [];
  const errors: unknown[] = [];
  const record = async (r: Reading): Promise<void> => {
    const key = storeKey(r.signal, r.subject);
    seen.add(key);
    if (!isObservation(r)) {
      // Unreadable: the row stays as it was, neither counted nor cleared. A
      // signal unread as a whole (the code comparison, or a step's '*') keeps
      // every row of that signal, whatever its subject.
      if (r.signal === 'code' || r.subject === '*') failed.add(r.signal);
      deps.log(`${tag}: ${r.signal} ${r.subject} unreadable: ${r.why}`);
      await deps.alert(chain.chainId, `auto-pause:unreadable:${chain.chainId}:${key}`, `Auto-pause watcher on ${chain.name}: signal ${SIGNAL_NUMBER[r.signal]} (${r.signal}) for ${r.subject} could not be read: ${r.why}. It is not counted while it cannot be read.`, REALERT_SEC);
      return;
    }
    const prior = open.get(key);
    const v = judge(r, prior, now, deps.settings);
    if (v.kind === 'clear') {
      if (prior) {
        await deps.store.clear(chain.chainId, r.signal, r.subject);
        await deps.alert(chain.chainId, `auto-pause:clear:${chain.chainId}:${key}:${prior.since}`, `Auto-pause watcher on ${chain.name}: ${r.signal} for ${r.subject} has cleared (${r.figures}).`, REALERT_SEC);
      }
      return;
    }
    if (v.kind === 'tripped' && !v.withheld) tripped.push({ obs: r, heldSec: v.heldSec });
    await deps.store.upsert(chain.chainId, r.signal, r.subject, v.row);
    const more = r.detail ? ` ${r.detail}` : '';
    if (v.kind === 'watching') {
      if (v.started) {
        const rule = tripRule(r.signal, deps.settings);
        const until = ALERT_ONLY[r.signal] ?? r.withheld;
        await deps.alert(chain.chainId, `auto-pause:start:${chain.chainId}:${key}:${v.row.since}`, `Auto-pause watcher on ${chain.name}: signal ${SIGNAL_NUMBER[r.signal]} (${r.signal}) for ${r.subject} is holding: ${r.figures}.${more} It trips after ${rule.holdSec}s and ${rule.minReads} reads${rule.laterBlock ? ' in a later block' : ''}${until ? `; ${until}` : ''}.`, REALERT_SEC);
      }
      return;
    }
    if (v.withheld) {
      await deps.alert(chain.chainId, `auto-pause:withheld:${chain.chainId}:${key}:${v.row.since}`, `Auto-pause watcher on ${chain.name}: signal ${SIGNAL_NUMBER[r.signal]} (${r.signal}) for ${r.subject} has held ${v.heldSec}s: ${r.figures}.${more} No pause: ${v.withheld}.`, REALERT_SEC);
    }
  };
  for (const r of readings) {
    try {
      await record(r);
    } catch (err) {
      errors.push(err);
    }
  }

  // A row no longer reported (an asset or vault that left the read set) is
  // cleared, so a later return starts its count again; the rows of a step
  // that failed as a whole stay.
  for (const key of absent === 'gone' ? open.keys() : []) {
    if (seen.has(key)) continue;
    const i = key.indexOf('|');
    const signal = key.slice(0, i) as SignalId;
    if (!signals.includes(signal) || failed.has(signal)) continue;
    try {
      await deps.store.clear(chain.chainId, signal, key.slice(i + 1));
    } catch (err) {
      errors.push(err);
    }
  }

  if (tripped.length > 0) await oneSend(chain.chainId, () => sendPause(chain, deps, tripped, keyRefused, now));
  if (errors.length > 0) throw errors[0];
}

const sending = new Map<number, Promise<unknown>>();

/** One pause at a time per network, whichever pass asks: the second then finds the first's window open. */
function oneSend<T>(chainId: number, send: () => Promise<T>): Promise<T> {
  const mine = (sending.get(chainId) ?? Promise.resolve()).then(send);
  sending.set(chainId, mine.catch(() => {}));
  return mine;
}

/**
 * A gap since a pass's last completed run longer than a signal's gap limit is
 * downtime: the pass read nothing on this network, and its counts restart.
 */
async function noteDowntime(chain: AutoPauseChain, deps: RunDeps, now: number, pass: PassMarks): Promise<void> {
  const last = await deps.marks.get(chain.chainId, pass.lastRun);
  if (last === null) return;
  const since = Number(last);
  if (now - since <= MAX_SEEN_GAP_SEC) return;
  await deps.alert(
    chain.chainId,
    `auto-pause:down:${pass.lastRun}:${chain.chainId}:${since}`,
    `Auto-pause watcher on ${chain.name} did not finish a run that reads ${pass.reads} from ${isoTime(since)} to ${isoTime(now)} (${Math.floor((now - since) / 60)} min). The counts of what it reads start again; ownership and code changes in that time are still scanned.`,
    REALERT_SEC,
  );
}

/** One notice a scan found, under the key it is posted at most once per interval. */
interface ScanNotice {
  key: string;
  text: string;
}

/** What one scan of past blocks reads. */
interface Scan {
  /** The mark that holds the last block read. */
  mark: string;
  /** What is read, for the notice when it can't be. */
  what: string;
  /** The key of that notice. */
  unreadable: string;
  read(from: bigint, to: bigint): Promise<ScanNotice[]>;
}

/**
 * Read the blocks after a scan's mark and post what they carry. The scan
 * starts at the first run's block, and its mark moves only after a clean read
 * whose every notice went out: blocks that could not be read are said and read
 * again, never skipped. The mark is a bound cursor (autoPauseCode.ts): a reorg
 * that replaces a block already scanned steps it back, so what the new chain
 * carries in that range is read and posted.
 */
async function scanBlocks(chain: AutoPauseChain, deps: RunDeps, block: bigint, scan: Scan): Promise<void> {
  const cursor = await readBoundCursor(deps.marks, chain.chainId, scan.mark, (b) => chain.blockHash(b));
  if (cursor === null) {
    await writeBoundCursor(deps.marks, chain.chainId, scan.mark, block, await chain.blockHash(block));
    return;
  }
  const from = cursor.block + 1n;
  if (from > block) return;
  const to = from + MAX_SCAN_BLOCKS - 1n < block ? from + MAX_SCAN_BLOCKS - 1n : block;
  let notices: ScanNotice[];
  let before: string;
  try {
    before = await chain.blockHash(to);
    notices = await scan.read(from, to);
  } catch (err) {
    await deps.alert(chain.chainId, scan.unreadable, `Auto-pause watcher on ${chain.name}: ${scan.what} from block ${from} could not be read: ${shortError(err)}. It reads them again next run.`, REALERT_SEC);
    return;
  }
  // A notice exists only in the post, so the mark moves past a range only once
  // every notice in it went out (an earlier one, already posted under its key,
  // is not posted twice within the interval).
  let undelivered = 0;
  for (const n of notices) if ((await deps.alert(chain.chainId, n.key, n.text, REALERT_SEC)) === false) undelivered += 1;
  if (undelivered > 0) {
    deps.log(`[auto-pause] ${chain.name}: ${undelivered} notice(s) of ${scan.what} from blocks ${from}-${to} not delivered; read again next run`);
    return;
  }
  // A reorg while the range was read moves nothing: the next run reads it again.
  if ((await chain.blockHash(to)).toLowerCase() !== before.toLowerCase()) {
    deps.log(`[auto-pause] ${chain.name}: block ${to} was replaced while ${scan.what} were read; read again next run`);
    return;
  }
  await writeBoundCursor(deps.marks, chain.chainId, scan.mark, to, before);
}

/** Any move of who owns a watched contract alerts at once, never pauses. */
async function ownershipReading(chain: AutoPauseChain, deps: RunDeps, block: bigint): Promise<void> {
  await scanBlocks(chain, deps, block, {
    mark: 'owner-scan',
    what: 'ownership changes',
    unreadable: `auto-pause:owner-unreadable:${chain.chainId}`,
    read: async (from, to) =>
      (await chain.ownershipChanges(from, to)).map((m) => ({
        key: `auto-pause:owner:${chain.chainId}:${m.hash}:${m.emitter.toLowerCase()}:${m.event}:${fnv1a(m.detail)}`,
        text: `OWNERSHIP on ${chain.name}: ${m.event} on ${m.emitter} at block ${m.block}: ${m.detail} (tx ${m.hash}). Confirm it was meant; a change the record does not name means the watcher's explained rule no longer holds.`,
      })),
  });
}

/**
 * Collateral that left for a buyer beside the payments received for it, one
 * line per asset in the log. Collateral with no payment before it alerts at
 * once; it never pauses.
 */
async function buyerReading(chain: AutoPauseChain, deps: RunDeps, block: bigint): Promise<void> {
  await scanBlocks(chain, deps, block, {
    mark: 'buyer-scan',
    what: "buyers' payments and the collateral they bought",
    unreadable: `auto-pause:buyer-unreadable:${chain.chainId}`,
    read: async (from, to) => {
      const moves = await chain.buyerMovements(from, to);
      if (moves === null) {
        deps.log(`[auto-pause] ${chain.name}: collateral sold to buyers is not checked: this build's contracts record no buyer's payment`);
        return [];
      }
      const list = purchases(moves);
      for (const line of buyerLines(list)) deps.log(`[auto-pause] ${chain.name}: blocks ${from}-${to}, ${line}`);
      return list.filter((p) => p.unpaid.length > 0).map((p) => ({ key: `auto-pause:buyer:${chain.chainId}:${p.hash}:${p.loanId}`, text: unpaidNotice(chain.name, p) }));
    },
  });
}

/**
 * Payments that took more of an asset than every vault together had left of
 * it, counted in the asset's own units: one post per asset and range read, so
 * a busy hour is not a flood. The contracts let three such payments through on
 * purpose, so this alerts and never pauses.
 */
async function unitRoomReading(chain: AutoPauseChain, deps: RunDeps, block: bigint): Promise<void> {
  await scanBlocks(chain, deps, block, {
    mark: 'unit-room-scan',
    what: "payments past the platform's room for an asset",
    unreadable: `auto-pause:unit-room-unreadable:${chain.chainId}`,
    read: async (from, to) => {
      const byAsset = new Map<string, UnitRoomCrossing[]>();
      for (const c of await chain.unitRoomCrossings(from, to)) {
        const key = c.asset.toLowerCase();
        byAsset.set(key, [...(byAsset.get(key) ?? []), c]);
      }
      return [...byAsset].map(([asset, list]) => {
        // Keyed by the last payment: a range read again with more in it is a new post.
        const last = list[list.length - 1]!;
        return { key: `auto-pause:unit-room:${chain.chainId}:${asset}:${last.hash}:${last.logIndex}`, text: unitRoomNotice(chain.name, list) };
      });
    },
  });
}

/** Payments named one by one in a post; the rest are in its count and total. */
const CROSSINGS_NAMED = 3;

/** What one asset's payments past the room say; the largest are named. */
function unitRoomNotice(network: string, list: readonly UnitRoomCrossing[]): string {
  const total = list.reduce((sum, c) => sum + c.amount, 0n);
  const largest = [...list].sort((a, b) => (a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1)).slice(0, CROSSINGS_NAMED);
  const named = largest.map((c) => `${c.amount} to account ${c.account} with ${c.roomLeft} left, at block ${c.block} (tx ${c.hash})`).join('; ');
  const count = list.length === 1 ? '1 payment' : `${list.length} payments`;
  const which = list.length > CROSSINGS_NAMED ? `The ${CROSSINGS_NAMED} largest` : 'In base units';
  return `PAST THE PLATFORM'S ROOM on ${network}: ${count} of ${list[0]!.asset}, ${total} base units in all, took more than all vaults together had left of it for now (${list[0]!.roomLeft} before the first). ${which}: ${named}. The contracts allow this for a payout on its last date, an asset whose price source ended, or the emergency exit that opens in a long platform pause. Check that it was one of these. Nothing was paused.`;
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
