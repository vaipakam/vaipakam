/**
 * RPC read-diet PR B (Alpha02RpcReadDietDesign §4.2.1) — protocol-config
 * snapshot: refresh half + the public GET /config/:chainId route.
 *
 * Protocol config (the `getProtocolConfigBundle` tuple, which carries the
 * matching kill-switch since the range master flags were retired in #2812)
 * is chain-only for the apps today: every browser
 * re-reads it on 5–10 min caches even though it changes only on rare
 * governance action. The indexer already scans every Diamond event, so
 * it maintains ONE row per chain here and the apps' DISPLAY surfaces
 * read it with zero per-user RPC. Boundary (design §2, L51–52): pre-sign
 * paths keep reading the Diamond live — the snapshot is display-only.
 *
 * Refresh triggers, both fail-open (a refresh failure never blocks or
 * aborts ingest — the apps fall back to their chain read):
 *   - a scanned log whose event name is on the explicit governance
 *     allowlist below (a false positive costs one redundant eth_call,
 *     a miss costs only the backstop delay);
 *   - a time backstop, so a chain whose config predates this table (or
 *     a future setter missing from the allowlist) still converges.
 */

import { type Abi, type Address, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM, PriceGuardABI } from '@vaipakam/contracts/abis';
import {
  LABELLED_GETTER_HOST,
  PROTOCOL_KNOB_SETTER_EVENTS,
  abiDescribesGetterAt,
  abiOutputNames as abiOutputNamesOf,
  anyTransportFailure,
  readProtocolConfigBundle,
  readProtocolKnobGetters,
  type ProtocolBundleRead,
  type ProtocolKnobRead,
} from '@vaipakam/lib/protocolKnobs';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { MULTICALL3_ADDRESS } from '@vaipakam/lib/multicall';
import { VALUE_NOT_CARRIED_GETTER_NAMES } from './stateHistory';
import { describeFailure, redactedError } from '@vaipakam/lib/errorDescription';

/** A call that reached a Diamond without the getter: the decoded name, the
 *  raw selector, or viem's generic wording. Tested, never printed (#2759). */
const MISSING_SELECTOR =
  /function.*(does not exist|not found)|FunctionNotFound|FunctionDoesNotExist|0xa9ad62f8/i;
import { pauseLogToJson, readPauseLog } from '@vaipakam/lib/loanClock';
import type { Env } from './env';
import { jsonResponse } from './offerRoutes';
import { chainNotServed } from './servedChain';

/** Explicit allowlist of GLOBAL governance config events (Codex #1231
 *  r1: a suffix rule also matched per-loan lifecycle names like
 *  `NFTStatusUpdated` and `PrepayListingUpdated`, spending the two
 *  refresh eth_calls on ordinary market activity). Source of truth:
 *  the ConfigFacet event list + AdminFacet's protocol-global setters.
 *  Deliberately EXCLUDED: per-user/per-asset events (KYCTierUpdated,
 *  KeeperAccessUpdated, TradeAllowanceSet, AssetPauseEnabled, ...) —
 *  they never change the served bundle/flags. Over-inclusion of a
 *  rare global setter is harmless (one redundant refresh); the 6h
 *  backstop covers any future setter missing from this list. */
const CONFIG_EVENT_NAMES: ReadonlySet<string> = new Set([
  // ConfigFacet
  'TreasuryFeeBpsSet',
  'LiquidationConfigSet',
  'MaxSwapToRepaySlippageBpsSet',
  'RiskConfigSet',
  'VpfiTierThresholdsSet',
  'VpfiTierDiscountsSet',
  'FallbackSplitSet',
  // The three range master flags and their events were retired in #2812;
  // the matching kill-switch is the one flag left, and it is in the bundle.
  'PartialFillEnabledSet',
  'GraceBucketsUpdated',
  'AssetMinPartialBpsUpdated',
  // FeeLevelsFacet (#4226): the opening fee's rate and the matcher slice
  // both reach the served bundle.
  'LifMatcherFeeBpsSet',
  'LoanInitiationFeeSet',
  'PrepayListingBufferBpsSet',
  'PrepayListingEnabledSet',
  'PrepayListingDutchGraceMarginSecSet',
  'PrepayListingAutoListConduitKeySet',
  'TreasuryConvertTargetsSet',
  'TreasuryConvertThresholdsSet',
  'MaxPartialLiquidationCloseFactorBpsSet',
  'TierLtvParamsSet',
  'AutoPauseDurationSet',
  'MaxOfferDurationDaysSet',
  'NotificationFeeSet',
  'DepthTieredLtvEnabledSet',
  'LiquiditySlippageBpsSet',
  'TwapGuardSet',
  'LiquidityTierSizesSet',
  'TierMaxInitLtvBpsSet',
  'PaaAssetsSet',
  // The on-chain confidence tier's governed settings and lowerings (#4083);
  // the keeper's readings, steps and holds are not settings.
  'ConfidenceTierConfigSet',
  'ConfidenceTierLowered',
  'ConfidenceLoweringLifted',
  'RiskAccessGateEnabledSet',
  'DiscountPathEnabledSet',
  'TierLiqDiscountBpsSet',
  'TierLiquidationLtvBpsSet',
  'InternalMatchEnabledSet',
  'InternalMatchConfigSet',
  'TierTableVersionBumped',
  'TwaRecentDaysSet',
  'TwaWindowDaysSet',
  'TwaRecentWeightSet',
  'TwaMinStakedDaysSet',
  'MirrorTierMaxAgeSecSet',
  // AdminFacet / ProfileFacet protocol-globals
  'AutoExtendEnabledSet',
  'AutoRefinanceEnabledSet',
  'KYCEnforcementSet',
  'KYCThresholdsUpdated',
  'KeepersPausedSet',
  'LenderIntentEnabledSet',
  'AggregatorAdaptersPausedSet',
  'PeerLtvReadsPausedSet',
  'RateModelSet',
  'RateModelBandSet',
  'PartialLiquidationSizingSet',
  'SwapAdapterAdded',
  'SwapAdapterRemoved',
  'SwapAdapterDisabledSet',
  'SwapAdaptersReordered',
  'SushiswapV3FactorySet',
  'PancakeswapV3FactorySet',
  'ZeroExProxySet',
  'AllowanceTargetSet',
  'SanctionsOracleSet',
  // #2685 — chain-level settings, which wrote
  // silently until they gained these events. The oracle wiring moved to the
  // price guard in #3272 part 2; the guard announces its own changes, and
  // its settings are refreshed on this snapshot's schedule.
  'UniswapV3FactorySet',
  // #2071 — the setters of the single-output settings published beside the
  // bundle are NOT listed here: each `PROTOCOL_KNOB_GETTERS` entry names its
  // own setter events and they are added below (Codex #2815 r1), so a new
  // setting cannot be published without its refresh trigger.
  // Codex #2683 r5 — a cut can replace the code behind any getter the
  // snapshot shows without any setter event, so it refreshes like one; the
  // re-read then re-runs the host binding and withholds labels if it fails.
  'DiamondCut',
  ...PROTOCOL_KNOB_SETTER_EVENTS,
]);

/** #2808 — the events that change the pause-interval log the loan clock
 *  reads (`LibPausable`). Not governance config, but they refresh the same
 *  row: the log is snapshotted beside the grace schedule, at the same block,
 *  because a loan's effective deadline needs both. An auto-pause that lapses
 *  by itself emits nothing, and needs nothing: its `AutoPaused` already put
 *  the window's end on the log. */
const PAUSE_EVENT_NAMES: ReadonlySet<string> = new Set([
  'Paused',
  'Unpaused',
  'AutoPaused',
  'PauseIntervalClosed',
]);

export function isPauseEventName(name: string): boolean {
  return PAUSE_EVENT_NAMES.has(name);
}

/** Backstop refresh age: config flips are event-driven within one scan
 *  (~60s); the backstop covers bootstrap + any setter missing from the
 *  allowlist. */
const BACKSTOP_SECONDS = 6 * 3600;

/** Only refresh when the scan reached (near) the live head: during a
 *  cold backfill / stalled-cursor catch-up the scan's upper bound is
 *  historic, and stamping a fresh `updated_at` on an OLD-block read
 *  would let clients trust values that miss later governance changes
 *  (Codex #1231 r1). ~2 minutes of Base blocks. */
const NEAR_HEAD_BLOCKS = 60n;

export function isConfigEventName(name: string): boolean {
  return CONFIG_EVENT_NAMES.has(name);
}

/** Decide whether this scan needs a snapshot refresh. Pure, for tests. */
export function shouldRefreshConfig(opts: {
  sawConfigEvent: boolean;
  rowUpdatedAt: number | null; // null = no row yet
  nowSec: number;
}): boolean {
  if (opts.sawConfigEvent) return true;
  if (opts.rowUpdatedAt === null) return true;
  return opts.nowSec - opts.rowUpdatedAt > BACKSTOP_SECONDS;
}

/** Zero a row's freshness stamp so clients refuse it (their 24h
 *  freshness check fails on 0) and the next scan's backstop math
 *  retries immediately. Guarded on `source_block` so a LATE-finishing
 *  older scan can never invalidate a row a newer scan already wrote:
 *  a stored row pinned at or past `belowBlock` already reflects every
 *  event this scan saw (Codex #1231 r2). */
async function markStaleBelow(
  env: Env,
  chainId: number,
  belowBlock: bigint,
  opts?: {
    /** Codex #1298 r6 — the stale-marked scan saw `GraceBucketsUpdated`,
     *  so the stored bucket JSON is known-obsolete. Clearing it to NULL
     *  here (not just zeroing the stamp) matters because the later
     *  near-head retry no longer carries the event: if ITS grace read
     *  fails transiently, the upsert's COALESCE would resurrect the
     *  pre-change schedule as current — while NULL keeps the sweep
     *  deferred and the unpopulated-column force retrying. */
    clearGrace?: boolean;
    /** #2808 — the same, for a scan that saw a pause event: the stored
     *  pause log is known to be missing an interval, and a deadline computed
     *  from it would be early. */
    clearPauseLog?: boolean;
  },
): Promise<void> {
  // Codex #2683 r7 — also record the block of the scan that saw the event
  // (the highest, if marked more than once), so a reader can require a
  // replacement read to reach it.
  await env.DB.prepare(
    `UPDATE protocol_config SET updated_at = 0,
       stale_at_block = MAX(COALESCE(stale_at_block, 0), ?2)${
         opts?.clearGrace ? ', grace_buckets_json = NULL' : ''
       }${opts?.clearPauseLog ? ', pause_intervals_json = NULL' : ''}
     WHERE chain_id = ?1 AND source_block < ?2`,
  )
    .bind(chainId, Number(belowBlock))
    .run();
}

/** JSON-serialize a tuple with bigints as decimal strings — via a
 *  REPLACER so NESTED arrays/structs (the uint256[4] VPFI tier slots)
 *  convert too; a top-level-only map left nested BigInts for
 *  JSON.stringify to throw on, which fail-opened every refresh
 *  (Codex #1231 r1). */
export function serializeTuple(values: readonly unknown[]): string {
  return JSON.stringify(values, (_k, v: unknown) =>
    typeof v === 'bigint' ? v.toString() : v,
  );
}

/**
 * Field names for a getter's return tuple, taken from the COMPILED ABI
 * — never hand-typed. `ProjectDetailsREADME` ("Worker ABI Sync") bans
 * hand-written positional tuples precisely because an inserted or
 * renamed field breaks readers silently; a public endpoint serving an
 * unlabelled tuple exports that fragility to every consumer, so the
 * labels have to come from the same artefact the read came from.
 *
 * Returns null if the getter or any output name is missing, which
 * suppresses the labelled view rather than guessing at it. The rule lives
 * in `@vaipakam/lib/protocolKnobs`, shared with the connected app's
 * chain read of the same bundle (#2074).
 */
export function abiOutputNames(functionName: string): readonly string[] | null {
  return abiOutputNamesOf(DIAMOND_ABI_VIEM, functionName);
}

/**
 * #2073 (Codex #2653 r1) — whether this build's ABI describes the code that
 * answered `functionName` at `blockNumber`.
 *
 * The names this build decodes with are only true of the implementation the
 * build was compiled against. During an in-place facet refresh the old
 * Worker keeps running while the Diamond already routes the getter to new
 * code, so a reorder at the same arity would be stored under the old names.
 * The rule (loupe host at the capture block equals this build's artifact
 * host) lives in `@vaipakam/lib/protocolKnobs`, shared with the connected
 * app's own read of the bundle (#2074).
 */
export async function abiDescribesChainGetter(opts: {
  client: PublicClient;
  diamond: Address;
  chainId: number;
  functionName: keyof typeof LABELLED_GETTER_HOST;
  blockNumber: bigint;
}): Promise<boolean> {
  return abiDescribesGetterAt({
    client: opts.client,
    diamond: opts.diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: opts.functionName,
    expectedHost: getDeployment(opts.chainId)?.facets?.[LABELLED_GETTER_HOST[opts.functionName]],
    blockNumber: opts.blockNumber,
  });
}

/** The output names captured beside a tuple (#2073), or null when none were
 *  recorded or the column does not hold a list of non-empty names. */
function storedNames(json: string | null | undefined): readonly string[] | null {
  if (!json) return null;
  try {
    const names = JSON.parse(json) as unknown;
    return Array.isArray(names) && names.length > 0 && names.every((n) => typeof n === 'string' && n.length > 0)
      ? (names as string[])
      : null;
  } catch {
    return null;
  }
}

function isScalarKnobValue(v: unknown): boolean {
  return typeof v === 'string' || typeof v === 'boolean';
}

/** A stored value: a scalar, or (#2680) a list of records of scalars. */
function isStoredKnobValue(v: unknown): boolean {
  if (isScalarKnobValue(v)) return true;
  return (
    Array.isArray(v) &&
    v.every(
      (r) =>
        typeof r === 'object' &&
        r !== null &&
        !Array.isArray(r) &&
        Object.values(r as Record<string, unknown>).every(isScalarKnobValue),
    )
  );
}

/** The settings stored beside the tuples (#2071), or null when the column
 *  is empty or does not hold the shape the refresh writes. */
function storedKnobs(json: string | null | undefined): Pick<ProtocolKnobRead, 'values' | 'unreported'> | null {
  if (!json) return null;
  try {
    const k = JSON.parse(json) as { values?: unknown; unreported?: unknown };
    const values = k.values;
    const unreported = k.unreported;
    if (
      typeof values !== 'object' ||
      values === null ||
      Array.isArray(values) ||
      !Object.values(values).every(isStoredKnobValue) ||
      !Array.isArray(unreported) ||
      !unreported.every((u) => typeof u === 'string')
    ) {
      return null;
    }
    return { values: values as ProtocolKnobRead['values'], unreported: unreported as string[] };
  } catch {
    return null;
  }
}

/**
 * Zip a stored positional tuple with the field names captured beside it.
 *
 * The names were written in the same statement as the tuple, so they
 * match it by construction; a length mismatch can only mean a damaged
 * row, where labelling by position would attach the wrong name to a real
 * number — so it yields null and the caller omits the labelled view
 * entirely. (Equal length alone was once the whole guard, against the
 * SERVING build's names, and it could not catch a same-arity reorder —
 * #2073.) A consumer that
 * sees no labels can still read `bundle`; a consumer shown
 * `treasuryFeeBps` pointing at the wrong slot has no way to notice.
 */
function labelTuple(
  values: readonly unknown[],
  names: readonly string[] | null,
): Record<string, unknown> | null {
  if (names === null || names.length !== values.length) return null;
  return Object.fromEntries(names.map((n, i) => [n, values[i]]));
}

/**
 * Refresh the snapshot row for one chain if warranted. Called at the
 * end of a successful scan, AFTER the cursor advance — a failure here
 * logs and returns (fail-open; the row simply stays at its previous
 * state and the apps' chain fallback covers display).
 */
export async function maybeRefreshProtocolConfig(opts: {
  env: Env;
  chainId: number;
  client: PublicClient;
  diamond: Address;
  scannedEventNames: Iterable<string>;
  /** Block to pin the reads to — the scan's upper bound, so the row
   *  can never be AHEAD of what the ingest pass processed. */
  blockNumber: bigint;
  /** The chain head the scan was bounded by — refreshes are skipped
   *  while the cursor is still far behind it (see NEAR_HEAD_BLOCKS). */
  headBlock: bigint;
}): Promise<void> {
  let saw = false;
  // Tracked separately (Codex #1298 r5): when THIS scan carries
  // `GraceBucketsUpdated`, any previously-snapshotted bucket set is
  // known-obsolete — a failed grace read must not preserve it.
  let sawGraceEvent = false;
  // #2808 — and when it carries a pause event, the stored pause log is.
  let sawPauseEvent = false;
  for (const n of opts.scannedEventNames) {
    if (n === 'GraceBucketsUpdated') sawGraceEvent = true;
    if (isPauseEventName(n)) sawPauseEvent = true;
    if (isConfigEventName(n) || isPauseEventName(n)) saw = true;
  }
  try {
    // Catch-up scans read historic state — never stamp those fresh.
    // But a catch-up window can still CONTAIN a governance event, and
    // dropping that signal would let the pre-change row keep serving
    // as fresh through the whole backstop window once the cursor
    // reaches head (Codex #1231 r2): stale-mark so clients refuse the
    // row now and the first near-head scan refreshes promptly.
    if (opts.headBlock - opts.blockNumber > NEAR_HEAD_BLOCKS) {
      if (saw) {
        await markStaleBelow(opts.env, opts.chainId, opts.blockNumber, {
          clearGrace: sawGraceEvent,
          clearPauseLog: sawPauseEvent,
        });
      }
      return;
    }
    const row = await opts.env.DB.prepare(
      `SELECT updated_at, grace_buckets_json, pause_intervals_json
       FROM protocol_config WHERE chain_id = ?`,
    )
      .bind(opts.chainId)
      .first<{
        updated_at: number;
        grace_buckets_json: string | null;
        pause_intervals_json: string | null;
      }>();
    const now = Math.floor(Date.now() / 1000);
    // #1213 PR 2 (Codex #1298 r3) — a fresh pre-0039 row has
    // `grace_buckets_json IS NULL`, and the calendar sweep would fall
    // back to the DEFAULT schedule until the 6h backstop — wrong on a
    // chain where governance buckets are set. Force the read once so
    // the column is populated on the first near-head tick after the
    // migration lands (after which it is always non-null: the read
    // stores '[]' for the no-buckets state).
    const graceColumnUnpopulated = row !== null && row.grace_buckets_json === null;
    // #2808 — the same for the pause log, which the sweep likewise refuses
    // to run without (0072 lands with the column NULL on every row).
    const pauseColumnUnpopulated = row !== null && row.pause_intervals_json === null;
    if (
      !graceColumnUnpopulated &&
      !pauseColumnUnpopulated &&
      !shouldRefreshConfig({
        sawConfigEvent: saw,
        rowUpdatedAt: row?.updated_at ?? null,
        nowSec: now,
      })
    ) {
      return;
    }

    const readAt = {
      client: opts.client,
      diamond: opts.diamond,
      chainId: opts.chainId,
      blockNumber: opts.blockNumber,
    };
    const [bundle, graceBuckets, pauseLog, bundleAbiBound, knobs] = await Promise.all([
      // #2812 — decoded only when the answer has the length this build's
      // ABI describes. Any other length is other code behind the getter (a
      // ConfigFacet that predates or postdates this build), and decoding it
      // by position would store real numbers under the wrong fields; the
      // row then records why the bundle is unknown, and the rest of the
      // refresh (the grace schedule, the pause log, the settings) goes on.
      readProtocolConfigBundle({
        client: opts.client,
        diamond: opts.diamond,
        abi: DIAMOND_ABI_VIEM,
        blockNumber: opts.blockNumber,
      }) as Promise<ProtocolBundleRead>,
      // #1213 PR 2 (Codex #1298 r1) — the effective governance grace
      // buckets. Not part of the bundle tuple; the calendar sweep derives
      // grace windows from this snapshot column (empty array = the
      // compile-time default schedule, the retail deploy's state). The
      // refresh already triggers on `GraceBucketsUpdated`.
      //
      // Isolated failure handling (Codex #1298 r3): this one read must
      // never sink the bundle/flags refresh.
      //   - MISSING SELECTOR (a deployed diamond that predates the
      //     getter): the getter and setter ship in the same ConfigFacet
      //     cut, so no getter ⇒ no setter ⇒ buckets cannot be set ⇒ the
      //     empty array is DEFINITIVE, not a guess.
      //   - any other (transient) failure: `null` → the upsert PRESERVES
      //     the existing column (COALESCE below) rather than clobbering
      //     real buckets with '[]'; if the column was never populated it
      //     stays NULL and the unpopulated-column force-refresh retries
      //     next tick.
      (
        opts.client.readContract({
          address: opts.diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getGraceBuckets',
          blockNumber: opts.blockNumber,
        }) as Promise<readonly { maxDurationDays: bigint; graceSeconds: bigint }[]>
      ).catch((err: unknown) => {
        // The Diamond's fallback reverts `FunctionDoesNotExist()`
        // (selector 0xa9ad62f8) for an uncut selector — match the
        // decoded name AND the raw selector, exactly like the connected app's
        // shared `isMissingSelectorError` does, plus viem's generic
        // wordings (Codex #1298 r4: the spaced-string-only matcher
        // missed the repo's own error, so a pre-getter diamond fell
        // into the transient branch and re-forced the three config
        // reads on every near-head scan forever).
        const raw = (err as { data?: unknown })?.data;
        if (
          MISSING_SELECTOR.test(typeof raw === 'string' ? raw : '') ||
          MISSING_SELECTOR.test(String(err))
        ) {
          return [] as const; // pre-getter diamond — definitively no buckets
        }
        // eslint-disable-next-line no-console
        console.error(
          `[configSnapshot] getGraceBuckets read failed for chain ${opts.chainId} (keeping previous value)`,
          redactedError(err),
        );
        return null;
      }),
      // #2808 — the pause-interval log, at the same block as the grace
      // schedule: a loan's effective deadline is its due date moved by the
      // paused time since its start, plus that grace. Isolated like the
      // grace read. A Diamond that predates the loan clock never moves a
      // deadline, and `readPauseLog` says so with a definitive `[]`; any
      // other failure is `null`, which keeps the stored log (or, after a
      // pause event, clears it below) rather than storing "never paused".
      readPauseLog({
        client: opts.client,
        diamond: opts.diamond,
        blockNumber: opts.blockNumber,
      })
        .then((log) => JSON.stringify(pauseLogToJson(log)))
        .catch((err: unknown) => {
          // eslint-disable-next-line no-console
          // A bounded description, not the error: a transport failure
          // carries the RPC URL and any key in it (Codex #2822 r2).
          console.error(
            `[configSnapshot] getPauseIntervals read failed for chain ${opts.chainId} (keeping previous value): ${describeFailure(err)}`,
          );
          return null;
        }),
      // #2073 (Codex #2653 r1) — is this build's ABI the one the chain ran
      // at this block? Never throws; false withholds the names below.
      abiDescribesChainGetter({ ...readAt, functionName: 'getProtocolConfigBundle' }),
      // #2071 — the single-output settings the bundle does not carry, in one
      // batched call at the same block. Isolated like the grace read: a
      // failure stores NULL (the route then serves none of them, and the
      // connected app reads them from the chain), never a previous row's
      // values under this row's block.
      // #2680 — the multi-part settings in the same batch, each published
      // only when the loupe's host for its getter at this block is the
      // facet this build's deployment artifact records.
      readProtocolKnobGetters({
        client: opts.client,
        diamond: opts.diamond,
        abi: DIAMOND_ABI_VIEM,
        guardAbi: PriceGuardABI as Abi,
        blockNumber: opts.blockNumber,
        facets: getDeployment(opts.chainId)?.facets,
      }).catch((err: unknown) => {
        // eslint-disable-next-line no-console
        console.error(
          `[configSnapshot] knob read failed for chain ${opts.chainId} (stored as unknown)`,
          redactedError(err),
        );
        return null;
      }),
    ]);

    // A transient grace-read failure normally PRESERVES the existing
    // column (COALESCE) — the stored schedule is still current. But when
    // this scan SAW `GraceBucketsUpdated`, the stored schedule is
    // known-obsolete (Codex #1298 r5): force the column back to NULL —
    // the calendar sweep treats NULL as "unknown, skip" and the
    // unpopulated-column force-refresh retries next tick, so one RPC
    // hiccup can never let reminders mint off the pre-change buckets.
    const invalidateGrace = graceBuckets === null && sawGraceEvent;
    // #2808 — the same rule for the pause log.
    const invalidatePauseLog = pauseLog === null && sawPauseEvent;
    // #2073 — the output names THIS build decoded the tuples with, written
    // in the same statement as the tuples, so the route labels each value
    // with the name it was decoded under rather than with whatever the
    // serving build compiled. Stored only when the loupe shows this build's
    // ABI is the code that answered at this block (Codex #2653 r1); NULL
    // when that cannot be established or this build's ABI names none.
    const bundleNames =
      bundle.kind === 'read' && bundleAbiBound ? abiOutputNames('getProtocolConfigBundle') : null;
    if (bundle.kind === 'unreadable') {
      // eslint-disable-next-line no-console
      console.warn(`[configSnapshot] chain ${opts.chainId}: the config bundle is stored as unknown: ${bundle.reason}`);
    }
    await opts.env.DB.prepare(
      `INSERT INTO protocol_config
         (chain_id, bundle_json, grace_buckets_json, source_block, updated_at,
          bundle_names_json, knob_values_json, pause_intervals_json, bundle_unread_reason)
       VALUES (?1, ?2, ?3, ?4, ?5, ?7, ?8, ?9, ?11)
       ON CONFLICT (chain_id) DO UPDATE SET
         bundle_json = excluded.bundle_json,
         bundle_names_json = excluded.bundle_names_json,
         bundle_unread_reason = excluded.bundle_unread_reason,
         knob_values_json = excluded.knob_values_json,
         -- Codex #2822 r1 — a column a stale mark CLEARED (the scan that
         -- set the mark saw that column's own event) stays NULL until a
         -- refresh reaches the mark: a read below it predates the event, so
         -- writing it would restore the known-obsolete value as current. A
         -- column the mark left populated is not about that event, and a
         -- newer read of it is written as usual.
         grace_buckets_json = CASE WHEN ?6 = 1 THEN NULL
           WHEN protocol_config.stale_at_block > excluded.source_block
             AND protocol_config.grace_buckets_json IS NULL THEN NULL
           ELSE COALESCE(excluded.grace_buckets_json, protocol_config.grace_buckets_json) END,
         pause_intervals_json = CASE WHEN ?10 = 1 THEN NULL
           WHEN protocol_config.stale_at_block > excluded.source_block
             AND protocol_config.pause_intervals_json IS NULL THEN NULL
           ELSE COALESCE(excluded.pause_intervals_json, protocol_config.pause_intervals_json) END,
         source_block = excluded.source_block,
         -- Codex #2683 r7 — a refresh read below the block of a governance
         -- event the row was marked stale for does not include that event:
         -- the row stays stale. One that reaches it clears the mark.
         updated_at = CASE WHEN protocol_config.stale_at_block > excluded.source_block
           THEN 0 ELSE excluded.updated_at END,
         stale_at_block = CASE WHEN protocol_config.stale_at_block > excluded.source_block
           THEN protocol_config.stale_at_block ELSE NULL END
       WHERE excluded.source_block >= protocol_config.source_block`,
    )
      .bind(
        opts.chainId,
        // An unreadable bundle is stored as an empty list beside the reason
        // (?11); the route serves the reason, never the list.
        bundle.kind === 'read' ? serializeTuple(bundle.positional) : '[]',
        graceBuckets === null ? null : serializeTuple(graceBuckets),
        Number(opts.blockNumber),
        now,
        invalidateGrace ? 1 : 0,
        bundleNames === null ? null : JSON.stringify(bundleNames),
        knobs === null ? null : JSON.stringify(knobs),
        pauseLog,
        invalidatePauseLog ? 1 : 0,
        bundle.kind === 'unreadable' ? bundle.reason : null,
      )
      .run();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      `[configSnapshot] refresh failed for chain ${opts.chainId} (fail-open)`,
      redactedError(err),
    );
    // A refresh that failed ON a config event must not leave the old
    // row looking fresh for the whole backstop window (Codex #1231
    // r1): zero its stamp so (a) clients refuse it and fall back to
    // chain, and (b) the next scan's backstop check retries promptly.
    if (saw) {
      try {
        // Same r6 rationale as the catch-up path: a refresh that failed
        // ON a grace-change scan leaves known-obsolete buckets behind.
        await markStaleBelow(opts.env, opts.chainId, opts.blockNumber, {
          clearGrace: sawGraceEvent,
          clearPauseLog: sawPauseEvent,
        });
      } catch {
        /* stale-marking is best-effort */
      }
    }
  }
}

/** GET /config/:chainId — the display snapshot. `available: false` when
 *  the chain has no row yet (apps fall back to their chain read).
 *
 *  Serves the raw positional `bundle` AND a labelled `values` view of the
 *  same numbers (#1664 item 3). The labelled view exists because this
 *  endpoint is public and advertised to automated consumers in `llms.txt`
 *  — an outside reader has no decoder and cannot tell which slot is the
 *  treasury fee — and since #2812 it is also what the connected app reads.
 *  Labels are derived from the compiled ABI and omitted rather than guessed
 *  when they cannot be trusted.
 *
 *  `masterFlags` / `flags` (the `getMasterFlags` tuple) are gone with the
 *  range flags (#2812); the matching kill-switch is `partialFillEnabled` in
 *  `values`. A bundle the capturing build could not decode is not served:
 *  `bundleUnreported` says why instead. */
export async function handleConfigSnapshot(
  chainId: number,
  env: Env,
): Promise<Response> {
  // #1140 (Codex #2653 r1) — a chain this Worker no longer indexes keeps
  // its last row, which would otherwise be served as a live snapshot.
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  try {
    type Row = {
      bundle_json: string;
      source_block: number;
      updated_at: number;
      bundle_names_json?: string | null;
      knob_values_json?: string | null;
      stale_at_block?: number | null;
      bundle_unread_reason?: string | null;
    };
    // The route must tolerate the previous schema while a migration has not
    // reached the database yet: each step drops the columns the newest
    // migration added (0074, then 0070, then 0067), so a missing later
    // column never costs what an earlier one already provides. STATIC
    // statements, so the SQL-vs-schema guard prepares every one of them
    // against the migrated schema rather than skipping a built string.
    const reads: (() => Promise<Row | null>)[] = [
      () =>
        env.DB.prepare(
          `SELECT bundle_json, source_block, updated_at,
                  bundle_names_json, knob_values_json, stale_at_block,
                  bundle_unread_reason
           FROM protocol_config WHERE chain_id = ?`,
        )
          .bind(chainId)
          .first<Row>(),
      () =>
        env.DB.prepare(
          `SELECT bundle_json, source_block, updated_at,
                  bundle_names_json, knob_values_json, stale_at_block
           FROM protocol_config WHERE chain_id = ?`,
        )
          .bind(chainId)
          .first<Row>(),
      () =>
        env.DB.prepare(
          `SELECT bundle_json, source_block, updated_at, bundle_names_json
           FROM protocol_config WHERE chain_id = ?`,
        )
          .bind(chainId)
          .first<Row>(),
      () =>
        env.DB.prepare(
          `SELECT bundle_json, source_block, updated_at
           FROM protocol_config WHERE chain_id = ?`,
        )
          .bind(chainId)
          .first<Row>(),
    ];
    let row: Row | null = null;
    for (let i = 0; i < reads.length; i++) {
      try {
        row = await reads[i]();
        break;
      } catch (err) {
        if (i === reads.length - 1 || !/no such column/i.test(String(err))) throw err;
      }
    }
    if (!row) return jsonResponse({ chainId, available: false });
    // #2812 — the capturing build could not decode the bundle (the chain's
    // ConfigFacet answered a different shape from the one it was compiled
    // against), so there are no figures to serve, only the reason.
    const bundleUnreported =
      typeof row.bundle_unread_reason === 'string' && row.bundle_unread_reason.length > 0
        ? row.bundle_unread_reason
        : null;
    const bundle = bundleUnreported === null ? (JSON.parse(row.bundle_json) as unknown[]) : null;
    // #2073 — labelled ONLY with the names captured beside the tuple (the
    // names the capturing build decoded it with), never with this build's
    // ABI: across an upgrade that reorders the outputs at the same arity,
    // this build's names would attach real values to the wrong fields. A
    // row captured before the names were recorded serves no labelled view
    // until the next capture writes them.
    const bundleValues = bundle === null ? null : labelTuple(bundle, storedNames(row.bundle_names_json));
    const knobs = bundleValues ? storedKnobs(row.knob_values_json) : null;
    const values = bundleValues ? { ...bundleValues, ...(knobs?.values ?? {}) } : null;
    return jsonResponse({
      chainId,
      available: true,
      ...(bundle === null ? { bundleUnreported } : { bundle }),
      // Omitted, not empty, when the labels cannot be trusted — an
      // absent key reads as "not available here"; `{}` would read as
      // "this snapshot has no fields", which is false.
      ...(values ? { values } : {}),
      ...(knobs ? { unreported: knobs.unreported } : {}),
      sourceBlock: row.source_block,
      updatedAt: row.updated_at,
      // `markStaleBelow` zeroes `updated_at` when a catch-up scan saw a
      // governance event this row predates: the figures are known to be
      // behind, pending the next near-head refresh. The site's own
      // consumer already rejects it (a zero stamp fails its freshness
      // window), but an outside consumer reading `values` had no way to
      // tell — and this endpoint is now advertised to them, so the
      // signal has to be explicit rather than inferred from a magic
      // timestamp (Codex #1821 r1 P2).
      ...(row.updated_at === 0 ? { stale: true } : {}),
      // Codex #2683 r7 — and the block a replacement read must reach to
      // include the event it is stale for, when that is recorded.
      ...(row.updated_at === 0 && typeof row.stale_at_block === 'number'
        ? { staleAtBlock: row.stale_at_block }
        : {}),
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[configSnapshot] route failed', redactedError(err));
    return jsonResponse({ error: 'config-failed' }, 500);
  }
}

/** #3921 — the settings changes the settings history records: the config
 *  snapshot's own list and the pause events, less `DiamondCut`, which the
 *  facet history records. */
export function isSettingsHistoryEvent(name: string): boolean {
  return name !== 'DiamondCut' && (isConfigEventName(name) || isPauseEventName(name));
}

/**
 * The values the settings events that do not carry them stand for
 * (`VALUE_NOT_CARRIED_GETTERS`), read at the block in one multicall.
 * Each getter's answer is `{ value }`, or `{ notAnswered }` when the chain
 * refused it at this block (a Diamond without the getter); a node failure
 * throws, so the block is retried rather than recorded without the value.
 */
export async function readEventValueGetters(opts: {
  client: PublicClient;
  diamond: Address;
  blockNumber: bigint;
}): Promise<Record<string, { value: unknown } | { notAnswered: string }>> {
  const results = await opts.client.multicall({
    contracts: VALUE_NOT_CARRIED_GETTER_NAMES.map((functionName) => ({
      address: opts.diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName,
    })) as never,
    allowFailure: true,
    blockNumber: opts.blockNumber,
    multicallAddress: MULTICALL3_ADDRESS,
  });
  if (anyTransportFailure(results as readonly { status: string; error?: unknown }[])) {
    throw new Error('the event-value multicall failed at the node');
  }
  const out: Record<string, { value: unknown } | { notAnswered: string }> = {};
  VALUE_NOT_CARRIED_GETTER_NAMES.forEach((name, i) => {
    const r = results[i] as { status: string; result?: unknown; error?: unknown };
    out[name] = r.status === 'success' ? { value: r.result } : { notAnswered: describeFailure(r.error) };
  });
  return out;
}

/**
 * #3921 — the protocol's settings as read at the end of one block, for the
 * settings history: the config bundle (labelled with this build's output
 * names, or the reason it could not be decoded), the single-output and
 * labelled settings, the grace schedule and the pause log. Any failed read
 * throws, so the caller counts an attempt rather than storing a partial
 * answer as the block's settings. A getter the Diamond did not route at that
 * block is a definitive answer, never a failure: the grace schedule is then
 * the default (`[]`), and the knob and pause-log readers report it themselves.
 */
export async function readSettingsAt(opts: {
  client: PublicClient;
  diamond: Address;
  chainId: number;
  blockNumber: bigint;
}): Promise<Record<string, unknown>> {
  const [bundle, bundleAbiBound, knobs, eventValues, pauseLog] = await Promise.all([
    readProtocolConfigBundle({
      client: opts.client,
      diamond: opts.diamond,
      abi: DIAMOND_ABI_VIEM,
      blockNumber: opts.blockNumber,
    }) as Promise<ProtocolBundleRead>,
    abiDescribesChainGetter({ ...opts, functionName: 'getProtocolConfigBundle' }),
    readProtocolKnobGetters({
      client: opts.client,
      diamond: opts.diamond,
      abi: DIAMOND_ABI_VIEM,
      guardAbi: PriceGuardABI as Abi,
      blockNumber: opts.blockNumber,
      facets: getDeployment(opts.chainId)?.facets,
    }),
    readEventValueGetters(opts),
    readPauseLog({ client: opts.client, diamond: opts.diamond, blockNumber: opts.blockNumber }).then(pauseLogToJson),
  ]);
  // A setting the node failed to answer is not a setting the chain did not
  // have: throw, so the history retries the block rather than recording it
  // as unreported for good (Codex #4016 r1).
  if (knobs.transportFailed) throw new Error('the settings multicall failed at the node');
  return {
    // The output names only when the loupe shows this build's ABI is the
    // code that answered at this block (as the snapshot row, #2073);
    // otherwise the values by position alone.
    bundle:
      bundle.kind === 'read'
        ? bundleAbiBound
          ? { values: bundle.values }
          : { positional: bundle.positional }
        : { unreadable: bundle.reason },
    knobs: { values: knobs.values, unreported: knobs.unreported },
    eventValues,
    pauseLog,
  };
}
