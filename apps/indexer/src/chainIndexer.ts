/**
 * T-041 — unified chain indexer Worker module.
 *
 * Each cron tick performs ONE `getContractEvents` pass across the
 * full event allow-list, then dispatches the decoded logs to per-
 * domain handlers. Per-domain detail refreshes (`getOfferDetails`,
 * `getLoanDetails`, etc.) run separately, batched per tick. All
 * handlers share a single cursor (`kind='diamond'`) so a freshly
 * added domain in a later phase doesn't re-scan blocks that the
 * offer handler already paged through.
 *
 * Phase split:
 *   - Phase A (this commit): offers.
 *   - Phase B: loans + activity events. Adds `processLoanLogs`
 *              alongside `processOfferLogs`. Cross-domain reuse:
 *              loan rows JOIN to the offers table for asset
 *              metadata (lendingAsset, collateralAsset, durations)
 *              instead of re-fetching the offer struct.
 *   - Phase C: NFT lifecycle (Transfer events from VaipakamNFTFacet).
 *   - Phase D: VPFI deposit/withdraw history.
 *   - Phase E: claimables view derived from Phase B's terminal events.
 *
 * Frontend reads via `/offers/...`, `/loans/...`, `/activity`, etc.
 * REST endpoints in `index.ts`. The browser's existing
 * `lib/logIndex.ts` stays as fallback — the worker is a CACHE, not
 * an oracle.
 *
 * Per-chain scope: the worker only indexes the chain whose RPC is
 * configured. Multi-chain coverage will fan out across configured
 * RPCs in a follow-up — schema PKs already include `chain_id`.
 */

// NOTE: `createPublicClient` / `http` are deliberately NOT imported here.
// Every chain client this module builds comes from `createChainClient`, sending
// through the invocation's counted `env.fetchFn`, so a read cannot leave this
// lane uncounted — see the module header of `subrequestBudget.ts` and the guard
// in `test/meteredEgress.test.ts`.
import {
  decodeEventLog,
  toEventSignature,
  toEventSelector,
  pad,
  toHex,
  type Abi,
  type AbiEvent,
  type Address,
  type PublicClient,
  type Hex,
} from 'viem';
import type { Env, ChainConfig } from './env';
import { getChainConfigs } from './env';
import { getDeployment } from '@vaipakam/contracts/deployments';
import {
  reconcileAfterScan,
  ReconcilePartialError,
  type LoanMutableColumns,
  type ReconcileOptions,
  type ReconcileReport,
} from './loanReconcile';
import { type GraceBucket } from '@vaipakam/lib/loanClock';
import { graceBucketsToJson } from '@vaipakam/lib/loanClockSnapshot';
import { ORPHAN_MOVE_COST, orphanMoveAffords, withdrawOrphanLoan } from './loanOrphans';
// #762/#766 — the terminal end-of-block states an `InternalMatchExecuted`
// block-pinned read can land on. ONE definition, shared with the repair pass;
// see the module for why the copy it replaced was a defect (#2190 round 3).
import { LOAN_STATUS_TO_INDEXER_TERMINAL } from './loanStatusProjection';
import { recordLoanLifecycle } from './loanLifecycleGuard';
import { recordOfferRefundHolds } from './offerRefundHolds';
import {
  RENTAL_SEED_CURSOR_KIND,
  RENTAL_SEED_PASS_COST,
  RENTAL_SEED_PROGRESS_KIND,
  recordRentalRights,
  seedRentalRights,
} from './rentalRights';
import { readSeedMarks, type SeedMark } from './seedMarks';
import {
  BOOK_SEED_CURSOR_KIND,
  BOOK_SEED_PASS_COST,
  BOOK_SEED_PROGRESS_KIND,
  recordAutoLendBook,
  seedAutoLendBook,
} from './autoLendBook';
import { recordAuctionHolds } from './auctionHolds';
import {
  quarantineStatements,
  discloseQuarantineReleases,
  quarantineReleaseStatement,
  releaseTerminalQuarantine,
  reportStaleQuarantine,
  settledRows,
} from './loanQuarantine';
import { _resetQuarantineAvailability, quarantineAvailability } from './loanQuarantine';
import {
  verifyRpcChainIdentity as verifyRpcIdentityShared,
  type RpcIdentityVerdict,
} from '@vaipakam/lib/rpcIdentity';
import { chunkD1InList } from '@vaipakam/lib/d1Binds';
import { cadenceMinTermDays } from '@vaipakam/lib/cadenceTerm';
import { activityValue, collectBatch, type ActivityValueContext } from './activityValue';
import { PENDING_MAX_BLOCKS, PENDING_MAX_ROWS, writePendingLane, type PendingEventRow } from './pendingLane';
import {
  blockToNumber,
  resolveSettledHead,
  SAFE_FALLBACK_BUFFER,
  type SettledHead,
} from './settledHead';
import { DIAMOND_METRICS_ABI } from './diamondAbi';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { recordTermsLogs } from './termsStanding';
import { recordAssetPauseLogs } from './assetPauses';
import {
  DIAMOND_OFFER_DETAILS_ABI,
  DIAMOND_LOAN_DETAILS_ABI,
  DIAMOND_SIGNED_OFFER_ABI,
} from './diamondAbi';
import { ceilingOf } from './signedOfferEip712';
import { indexerPublishPrepayListing } from './openseaPublish';
import { recordPositionMove } from './positionFlowMoves';
import { isSettingsHistoryEvent, maybeRefreshProtocolConfig, readSettingsAt } from './configSnapshot';
import { refreshOutageWindow } from './outageWindowSnapshot';
import {
  collectPushHints,
  pushHintStats,
  mergeHintLoanIds,
  emptyHints,
  HINT_CAP,
  type PushHints,
} from './pushHints';
import {
  refreshMarketSummaries,
  MARKET_SWEEP_CURSOR_KIND,
  MARKET_SWEEP_CHAIN_TIME_KIND,
} from './marketSummary';
import {
  materializeLateSteps,
  materializeNotifications,
  notifiedFloor,
  notifiedFrontier,
  type NotifiedPlan,
  notificationInsertStatement,
  planNotifiedWatermark,
  planReconciledNotifications,
  replayNotificationsFromArchive,
} from './notifications';
import {
  applyRewardLoopLedger,
  ensureRewardLoopBackfill,
  INGESTED_BEFORE_TIME_KIND,
} from './rewardLoopLedger';
import {
  applyRecycleDaySeries,
  ensureRecycleSeriesBackfill,
  ensureReportedCumulativeProjection,
} from './recycleDaySeries';
import {
  sweepCalendarNotifications,
  EMPTY_SWEEP,
  type CalendarSweepResult,
} from './calendarNotifications';
import {
  createBudget,
  CURSOR_WRITE_RESERVE,
  createChainClient,
  meterD1,
  meterEnv,
  reportSpend,
  spent,
  affords,
  plus,
  holdBack,
  release,
  isRefusing,
  type Cost,
  type Spend,
  type TickBudget,
} from './subrequestBudget';
import { schemaDeclineNotice, schemaGate } from './schemaGate';
import { adoptDeployment, describeAdoption, isAdoptedEpoch, releaseReplayedRows, requestChainRebuild } from './deploymentEpoch';
import {
  anchorUpsert,
  bootstrapChainAnchor,
  checkChainAnchor,
  describeReplacedAnchor,
  readAnchorCandidate,
} from './reorgGuard';
import { chainHeadStatement, recordChainHead } from './replayState';
import { activityRefs } from '@vaipakam/lib/activityRefs';
import { activityActor } from '@vaipakam/lib/activityActor';
import { basketSettlementForm } from '@vaipakam/lib/basketSettlementKind';
import {
  ensureActivityParticipantsBackfill,
  eventParticipants,
  inlineParticipants,
  participantRows,
  participantStatements,
  writeParticipants,
  type ParticipantRow,
} from './walletActivity';
import { describeFailure, redactedError } from '@vaipakam/lib/errorDescription';
import { POSITION_NFT_EVENTS, positionNftForDiamond, readPositionHolder, scannedAddresses } from './positionNft';
import { recordVaultScanState, scanVaultEventLogs, type VaultEventLog } from './vaultEventScan';
import { GAP_BLOCK_TIMES_PER_PIECE, healVaultEventGap, openGapStatements, type BlockRange, type GapHealReport } from './vaultEventGaps';
import { PROTECTION_STEP_ROW_EVENTS } from '@vaipakam/lib/termsAlertNotifications';

/** The vault-emitted events the inbox reads (#3719, #4890): the bare role
 *  change and every protection step the one classifier names. */
const INBOX_VAULT_EVENTS: ReadonlySet<string> = new Set(['ProtectionRoleChanged', ...PROTECTION_STEP_ROW_EVENTS]);
import {
  USER_VAULT_SEED_CURSOR_KIND,
  USER_VAULT_SEED_PASS_COST,
  USER_VAULT_SEED_PROGRESS_KIND,
  VaultRecordIncomplete,
  checkVaultEmitters,
  readUserVaults,
  recordUserVaults,
  seedUserVaults,
  userVaultRows,
} from './userVaults';
import { fillSettingsHistory, historyAddresses, historyStatements, type RawLog } from './stateHistory';
import { fillStatementPrices, readPricesAt, recordBlockPrices } from './statement/prices';
import {
  LISTING_SWEEP_ROTATION_KIND,
  LOAN_HEAL_ROTATION_KIND,
  MAX_FAILED_ROWS,
  OFFER_HEAL_ROTATION_KIND,
  saveRotation,
  withRotationSave,
} from './workRotation';
import { recordBasketLegStamps, recordLegRead, refreshCollateralLegs, type CollateralLeg } from './collateralLegs';
import { LAST_EVENT_SET, UNKNOWN_POSITION, eventPosition, lastEventBinds, readPosition, type PositionedLog, type RowPosition } from './lastEvent';

/** Resolve a chain's deployBlock from the consolidated deployments
 *  JSON — the indexer's first-run fallback when no cursor exists. */
function getDeployBlock(chainId: number): number | undefined {
  return getDeployment(chainId)?.deployBlock;
}

/** Combined event allow-list — EVERY event the Diamond can emit,
 *  derived from the compiled contract ABI bundle (`DIAMOND_ABI_VIEM`)
 *  rather than hand-typed signatures.
 *
 *  Why derived, not hand-maintained: a hand-typed `parseAbi([...])`
 *  list silently drifts. As of this rewrite it was wrong for SEVEN
 *  events — `LoanRepaid` (4 args typed vs 7 emitted), `LoanDefaulted`
 *  (2 vs 3), `PartialRepaid` (3 vs 4), `OfferAccepted` (3 vs 6),
 *  `OfferMatched` (8 vs 10), `LenderFundsClaimed` / `BorrowerFundsClaimed`
 *  (4 vs 5), and the since-retired borrower LIF-rebate claim event
 *  (3 vs 4). A wrong arg count
 *  changes the keccak event signature → different topic0 → the indexer
 *  never matches the log → loans silently stay `active` forever. Same
 *  drift class the CLAUDE.md "Watcher offer-decode" incident warns
 *  about. Deriving from the compiler-emitted ABI makes it impossible.
 *
 *  Dedup: the bundle re-exports each facet verbatim from
 *  `forge inspect <Facet> abi`, so some events appear in several facets
 *  (`LoanSettlementBreakdown` in RepayFacet + PrecloseFacet, `OfferClosed`
 *  in OfferCancelFacet + OfferMatchFacet, the `SwapAdapter*` trio across
 *  three facets, `Transfer`/`Approval`/`ApprovalForAll` twice within
 *  VaipakamNFTFacet). `decodeEventLog` throws on ambiguous selectors, so
 *  dedupe by canonical event signature, keeping the first occurrence
 *  (identical signature → identical selector → harmless to drop dupes). */
const EVENT_ABI: readonly AbiEvent[] = (() => {
  const seen = new Set<string>();
  const out: AbiEvent[] = [];
  // #3205 — the PositionNFT's ERC-721 events (`Transfer`, `Approval`,
  // `ApprovalForAll`), which the generated Diamond ABI does not carry.
  for (const item of [...(DIAMOND_ABI_VIEM as Abi), ...(POSITION_NFT_EVENTS as Abi)]) {
    if (item.type !== 'event') continue;
    const ev = item as AbiEvent;
    let sig: string;
    try {
      sig = toEventSignature(ev);
    } catch {
      continue; // malformed entry — skip rather than crash the worker
    }
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(ev);
  }
  return out;
})();

const SCAN_LOOKBACK_BLOCKS = 500n;

/** #1416 — the maximum blocks one scan pass covers (the `scanTo`
 *  budget below). Exported so the ingest DO's backlog-drain check and
 *  the scan share one number. */
export const SCAN_PASS_MAX_BLOCKS = SCAN_LOOKBACK_BLOCKS * 4n;
const MAX_RANGE_PER_CALL = 5_000n;

/**
 * What the scan core leaves for the rest of its pass (#2221): the cursor write
 * and the steps that run once per scan after it — the market-summary sweep,
 * the notification insert, the protocol-config refresh, the watermark stamps.
 * Every block after the first is refused any request that would eat into it.
 *
 * A STARTING VALUE, not a sum anyone has proved. The steps after the cursor
 * are fail-open or gate themselves (the reconciliation pass and the heal
 * lanes ask `affords` per unit), so a reserve that turns out short costs a
 * deferred notification or watermark, which the archive replay already
 * recovers, never the cursor: the cursor write is the first request after the
 * scan core and the reserve always covers it. Re-tune it from the spend every
 * pass reports at its exit, not from a recount.
 *
 * #3945 — measured on the pending-lane fixture's quiet steady-state pass:
 * from the cursor write to the pending lane the pass spends 15 D1 queries and
 * no chain read, which this reserve covers exactly. The lane itself is outside
 * it (see `PENDING_LANE_COST`).
 */
export const SCAN_TAIL_RESERVE: Cost = { external: 3, d1Queries: 15 };

/** #3945 — the cursor kinds the two seed steps read, fetched in one query. */
const SEED_MARK_KINDS = [
  RENTAL_SEED_CURSOR_KIND,
  RENTAL_SEED_PROGRESS_KIND,
  BOOK_SEED_CURSOR_KIND,
  BOOK_SEED_PROGRESS_KIND,
  USER_VAULT_SEED_CURSOR_KIND,
  USER_VAULT_SEED_PROGRESS_KIND,
] as const;

/** The logs of each block that has any, in chain order, each block's logs in
 *  log order — the unit the scan core finishes or leaves for the next pass. */
export function logsByBlock<T extends { blockNumber: bigint; logIndex: number }>(
  logs: readonly T[],
): Array<{ blockNumber: bigint; logs: T[] }> {
  const byBlock = new Map<bigint, T[]>();
  for (const log of logs) {
    const list = byBlock.get(log.blockNumber);
    if (list) list.push(log);
    else byBlock.set(log.blockNumber, [log]);
  }
  return [...byBlock.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([blockNumber, list]) => ({ blockNumber, logs: list.sort((x, y) => x.logIndex - y.logIndex) }));
}

/** #2757 — a block whose chain time could not be read. The scan stops before
 *  that block (nothing of it is written) and reports an RPC error, so the
 *  ingest loop retries; a handler is never handed a block without its time. */
export class BlockTimeUnavailable extends Error {
  constructor(
    readonly blockNumber: bigint,
    cause?: unknown,
  ) {
    super(`block ${blockNumber}'s time is not in hand`, { cause });
    this.name = 'BlockTimeUnavailable';
  }
}

/** The chain time of a log's block, for any value stored as a fact about WHEN
 *  something happened (#2757). The scan reads every block's time before its
 *  handlers run, so a missing one is a caller handing in a block it did not
 *  read: refused, never dated by the indexer's own clock, which is the value
 *  the loan insert used to store as a start time. A handler that can record a
 *  time as unknown reads the map directly and stores null instead. */
export function chainTimeOf(blockTimestamps: ReadonlyMap<bigint, number>, blockNumber: bigint): number {
  const t = blockTimestamps.get(blockNumber);
  if (t === undefined) throw new BlockTimeUnavailable(blockNumber);
  return t;
}

const DETAILS_REFRESH_BATCH = 50;

/** Single shared cursor across every domain handler. Adding a new
 *  domain in Phase B+ does NOT add a new cursor row — every handler
 *  consumes the same scan window. */
export const CURSOR_KIND = 'diamond';

/** #1213 PR 2b — "notifications complete through last_block" watermark
 *  for independent writers of the notifications table (the keeper's
 *  HF-band pass). Advanced only at a CAUGHT-UP scan tail, after
 *  materializeNotifications + the calendar sweep (see the stamp sites);
 *  the main `diamond` cursor is NOT that signal — it advances before
 *  materialization. */
const NOTIFIED_CURSOR_KIND = 'notified';

/** Security review of #2489 — the PROVEN-WRITTEN frontier of the inbox rows,
 *  kept apart from `notified`: `notified` is the keeper's freshness signal and
 *  advances only at a caught-up scan tail, while this one advances on EVERY
 *  pass whose insert succeeded (and is held/lowered by the same floor rule on
 *  a failure). The replay planner starts from the HIGHER of the two, so a
 *  multi-tick catch-up whose every insert landed no longer re-derives its
 *  whole window at the head pass — a replay re-plans against the CURRENT loan
 *  state (status, position owners), so a routine replay could mint a row that
 *  was not true at the event; it is now reserved for ranges whose rows are
 *  genuinely unproven. */
const NOTIFIED_WRITTEN_CURSOR_KIND = 'notified-written';

/** The stored cursor of `kind`, or null when never stamped. */
async function readNotifiedCursor(env: Env, chainId: number, kind: string): Promise<bigint | null> {
  const row = await env.DB.prepare(`SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?`)
    .bind(chainId, kind)
    .first<{ last_block: number }>();
  return row ? BigInt(row.last_block) : null;
}

/** The highest block whose inbox rows are PROVEN written: the keeper-facing
 *  stamp or the written frontier, whichever is higher ({@link notifiedFrontier}). */
async function readNotifiedWatermark(env: Env, chainId: number): Promise<bigint | null> {
  // Both cursors in ONE read: the pass has a fixed number of D1 statements, and
  // the one saved here is what the safe-head record costs it (#3733).
  const { results } = await env.DB.prepare(
    `SELECT kind, last_block FROM indexer_cursor WHERE chain_id = ? AND kind IN (?, ?)`,
  )
    .bind(chainId, NOTIFIED_CURSOR_KIND, NOTIFIED_WRITTEN_CURSOR_KIND)
    .all<{ kind: string; last_block: number }>();
  const at = (kind: string): bigint | null => {
    const row = (results ?? []).find((r) => r.kind === kind);
    return row ? BigInt(row.last_block) : null;
  };
  const stamp = at(NOTIFIED_CURSOR_KIND);
  const written = at(NOTIFIED_WRITTEN_CURSOR_KIND);
  return notifiedFrontier(stamp, written);
}

/**
 * Advance the notified watermark to `through` — and FIRST make it true
 * (Codex #2489 r3, r4). `scanFrom` is the first block this tick scanned (null
 * on a quiet tick) and `wroteOk` whether its `materializeNotifications`
 * insert succeeded. Any archived event between the stored watermark and the
 * rows this tick wrote may have no inbox row, so its rows are re-derived from
 * `activity_events` before the stamp ({@link planNotifiedWatermark} for the
 * exact window); a replay whose own insert fails leaves the watermark where
 * it was, and the next tick tries again. Fail-open for the scan: a missed
 * stamp makes the keeper's band pass defer a tick (its staleness gate),
 * never fails a scan whose authoritative writes already landed.
 */
async function stampNotifiedWatermark(
  env: Env,
  chainId: number,
  through: bigint,
  scanFrom: bigint | null,
  wroteOk: boolean,
): Promise<void> {
  let plan: NotifiedPlan;
  try {
    plan = planNotifiedWatermark(await readNotifiedWatermark(env, chainId), through, scanFrom, wroteOk);
  } catch (err) {
    console.error('[chainIndexer] notified-watermark read failed — the watermark holds', redactedError(err));
    return;
  }
  let stampTo: bigint;
  try {
    if (plan.replayAfter !== undefined && plan.replayThrough !== undefined) {
      const n = await replayNotificationsFromArchive(
        env.DB,
        chainId,
        plan.replayAfter,
        plan.replayThrough,
        Math.floor(Date.now() / 1000),
      );
      console.warn(
        `[chainIndexer] notifications replayed from the archive on chain ${chainId}: blocks ` +
          `${plan.replayAfter + 1n}..${plan.replayThrough}, ${n} row(s) inserted`,
      );
    }
    stampTo = plan.stampTo;
  } catch (err) {
    // The watermark holds — and when this tick's own insert failed above a
    // stored stamp (or no stamp), "holds" means LOWERED to just below the
    // failed scan, or the failure leaves no record (Codex #2489 r6). Both
    // cursors, so neither can sit above an unproven range.
    console.error('[chainIndexer] notified-watermark replay failed — the watermark holds', redactedError(err));
    if (plan.holdAt !== undefined) {
      await _writeNotifiedWatermark(env, chainId, plan.holdAt);
      await _writeNotifiedCursor(env, chainId, NOTIFIED_WRITTEN_CURSOR_KIND, plan.holdAt);
    }
    return;
  }
  await _writeNotifiedWatermark(env, chainId, stampTo);
  await _writeNotifiedCursor(env, chainId, NOTIFIED_WRITTEN_CURSOR_KIND, stampTo);
}

/**
 * A catch-up pass short of the head whose insert SUCCEEDED advances the
 * written frontier to the pass's end (security review of #2489) — never the
 * keeper-facing `notified` stamp, which keeps its "current through the head"
 * meaning — so the head pass replays only what is still unproven.
 */
async function advanceNotifiedWritten(env: Env, chainId: number, through: bigint): Promise<void> {
  try {
    const written = await readNotifiedCursor(env, chainId, NOTIFIED_WRITTEN_CURSOR_KIND);
    if (written === null || written < through) {
      await _writeNotifiedCursor(env, chainId, NOTIFIED_WRITTEN_CURSOR_KIND, through);
    }
  } catch (err) {
    console.error('[chainIndexer] notified-written advance failed', redactedError(err));
  }
}

/**
 * A catch-up pass short of the head stamps nothing forward (the stamp means
 * "current through the head" to its readers), but a FAILED insert on such a
 * pass must still be remembered (Codex #2489 r6): the same floor rule as the
 * head pass pins the watermark just below the failed scan, initializing it on
 * a never-stamped chain, so the pass that reaches the head replays from there
 * instead of stamping straight through a multi-tick catch-up's lost rows.
 */
async function holdNotifiedWatermark(env: Env, chainId: number, scanFrom: bigint): Promise<void> {
  try {
    const hold = notifiedFloor(await readNotifiedWatermark(env, chainId), scanFrom, false);
    if (hold !== null) {
      await _writeNotifiedWatermark(env, chainId, hold);
      await _writeNotifiedCursor(env, chainId, NOTIFIED_WRITTEN_CURSOR_KIND, hold);
    }
  } catch (err) {
    console.error('[chainIndexer] notified-watermark hold failed', redactedError(err));
  }
}

/** The raw upsert behind {@link stampNotifiedWatermark} (the keeper-facing kind). */
async function _writeNotifiedWatermark(env: Env, chainId: number, block: bigint): Promise<void> {
  await _writeNotifiedCursor(env, chainId, NOTIFIED_CURSOR_KIND, block);
}

/** The raw upsert for either notified cursor kind. No monotonic guard on
 *  purpose: the hold/lower paths rely on writing BELOW the stored value. */
async function _writeNotifiedCursor(env: Env, chainId: number, kind: string, block: bigint): Promise<void> {
  try {
    await env.DB.prepare(
      `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(chain_id, kind) DO UPDATE SET
         last_block = excluded.last_block,
         updated_at = excluded.updated_at`,
    )
      .bind(
        chainId,
        kind,
        blockToNumber(block),
        Math.floor(Date.now() / 1000),
      )
      .run();
  } catch (err) {
    console.error(`[chainIndexer] ${kind} cursor stamp failed`, redactedError(err));
  }
}

/** #1349 M5 (loop closure) — the ingest's TIME watermark,
 *  {@link INGESTED_BEFORE_TIME_KIND}: `last_block = headTimestamp` in
 *  seconds, MONOTONIC — a regressed head never moves it back, because the
 *  time it last recorded was true when written. Stamped at the two
 *  caught-up sites beside the notified watermark (whose own stamp carries
 *  the replay planning of Codex #2489 and stays apart from this one), so a
 *  loop-closure reader can tell a complete day from one still being
 *  ingested. Fail-open: a missed stamp leaves the recorded-before moment
 *  where it was (an understatement, never an overstatement) and never fails
 *  a scan whose authoritative writes already landed. Exported for its unit
 *  test only. */
export async function _stampIngestedBeforeTime(env: Env, chainId: number, headTimestamp: bigint): Promise<void> {
  try {
    await env.DB.prepare(
      `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(chain_id, kind) DO UPDATE SET
         last_block = excluded.last_block,
         updated_at = excluded.updated_at
       WHERE excluded.last_block > indexer_cursor.last_block`,
    )
      .bind(chainId, INGESTED_BEFORE_TIME_KIND, Number(headTimestamp), Math.floor(Date.now() / 1000))
      .run();
  } catch (err) {
    console.error('[chainIndexer] ingested-before-time stamp failed', redactedError(err));
  }
}

/** Conservative reorg-horizon buffer used when an RPC doesn't support
 *  the `safe` block tag. Ethereum's exact finality is 32 blocks; L2s
 *  (Base / Arb / OP / Polygon zkEVM) settle well within ~10. 32 covers
 *  every chain we ship on with a comfortable margin. */

/** #1415 — how far the reported head may sit below the stored cursor
 *  before the caught-up path logs a loud stale/mis-pointed-RPC
 *  warning. Generously above any real safe-tag jitter. */
const HEAD_BEHIND_CURSOR_WARN = 64n;

export interface ChainIndexerResult {
  chainId?: number;
  scannedFrom: bigint;
  scannedTo: bigint;
  /**
   * Requests THE INVOCATION had issued when this pass returned, on each of
   * its three meters, MEASURED (#2221).
   *
   * The invocation is what the platform's ceiling applies to, and on the cron
   * path several passes share one tick — so the honest figure is the tick's,
   * not this pass's. Naming it for the invocation rather than the pass is the
   * point: a per-pass number would have to be a delta, and deltas are not
   * attributable while the sweep and the scan run concurrently.
   *
   * Set on EVERY exit including a throw, by the one wrapper that owns the
   * reporting (#2227 r1 `4033546273`) — the early returns below do not each
   * remember to carry it.
   */
  invocationSpend?: Spend;
  newOffers: number;
  statusUpdates: number;
  detailRefreshes: number;
  newLoans: number;
  loanStatusUpdates: number;
  /** Stub loan rows healed to canonical state this scan (`refreshStubLoans`).
   *  A heal-only pass changes existing loan metadata without a new loan or a
   *  status transition, so #757 Phase B maps this to a `loan.updated` push. */
  loanDetailRefreshes: number;
  activityEvents: number;
  /** #1131 Rate Desk phase 3 — signed-offer book rows whose status /
   *  filled_amount changed this scan (SignedOfferFilled / Matched /
   *  Cancelled / NonceBurned). Optional so the early-return paths stay
   *  untouched; the #757 invalidation mapping folds it into the coarse
   *  `offer.changed` key (the desk consumes the signed book + the
   *  signed-aware /offers/markets — see invalidationKeysFromResult). */
  signedOfferUpdates?: number;
  /** RPC read-diet PR 0 (Alpha02RpcReadDietDesign §9) — loans-row mutations
   *  that change row DATA without a status transition: partial repay,
   *  partial match / partial FallbackPending rescue (the entitlement-
   *  mutating class — e.g. a rescue parks `heldForLender` while status
   *  stays `fallback_pending`), collateral top-up, extension, periodic-
   *  interest advance, borrower-obligation migration. Folded into the
   *  coarse `loan.updated` push key: previously a scan containing ONLY
   *  such events pushed nothing but `activity.appended`, so WS clients
   *  missed entitlement changes until a poll. Optional so the early-return
   *  paths stay untouched (absent reads as 0). */
  loanEntitlementUpdates?: number;
  /** #2101 — loan rows this scan REPAIRED from the chain rather than from an
   *  event: a terminal whose announcement was missed for good. Optional so
   *  the early-return paths stay untouched (absent reads as 0).
   *
   *  It is its own field rather than folded into `loanStatusUpdates` because
   *  the two are different facts — one is "an event said so", the other is
   *  "nothing ever said so and we went and looked" — and an operator reading
   *  a metric should be able to tell a chain whose terminals arrive normally
   *  from one that is being repaired every tick. `invalidationKeysFromResult`
   *  maps both to the same coarse `loan.updated` key, which is the point of
   *  the field existing at all: without it a repair with no accompanying
   *  event corrected D1 and broadcast nothing, so every open client kept
   *  showing the ghost until its next poll (#2190 r2 `4005986348`). */
  reconciledLoans?: number;
  /** RPC read-diet PR 0 — position-NFT `Transfer` events that actually
   *  re-pointed a tracked row's `*_current_owner` column (secondary trade,
   *  claim-burn, borrower migration). Feeds the new `ownership.changed`
   *  push key so own-position / claimables views learn an ownership flip
   *  from the push rail instead of a block-driven refetch. */
  ownershipTransfers?: number;
  /** #1213 PR 2 (Codex #1298 r3) — calendar reminder rows minted this
   *  tick by the TIME-driven sweep (maturity T-7d / T-1d, grace
   *  entered). These rows have no on-chain log, so no event-derived
   *  count covers them; this field feeds the `notification.created`
   *  push key so the bell learns of a reminder from the push rail
   *  instead of the 180 s poll. Optional so error/early-return paths
   *  stay untouched (absent reads as 0). */
  calendarNotifications?: number;
  /** #3411 part 2 — the pending lane's events changed this pass (an event
   *  appeared above the safe block, became final, or was replaced). Maps to
   *  the `activity.appended` push key so an open Activity page shows a fresh
   *  action at once rather than at its next poll. Optional: absent reads as
   *  false. */
  pendingChanged?: boolean;
  /** RPC read-diet PR D (design §4.2.2) — bounded affected-id hints +
   *  causative linkage for this scan's row mutations, truncation-honest
   *  (see pushHints.ts). Optional so error/early-return paths stay
   *  untouched; an absent value broadcasts a coarse (hint-less) frame. */
  hints?: PushHints;
  /** #1416 — the SAFE head this pass scanned against, so the ingest DO
   *  can see a truncated backlog pass (scannedTo far below head) and
   *  keep the drain self-driving instead of parking until the next
   *  cron tick. Absent on paths that never learned the head. */
  headBlock?: bigint;
  skipped?: string;
  /** This pass began a new deployment epoch: the chain's client-visible rows
   *  were deleted before it scanned (deploymentEpoch.ts). The DO broadcasts
   *  the full recovery set on it, since the counters cannot say so. */
  epochReset?: boolean;
  /** #3411 — the reorg guard found an indexed block replaced and asked for the
   *  chain's rows to be rebuilt. Nothing was deleted yet: the NEXT pass's epoch
   *  check does the reset with its own budget, so the DO rearms a fresh pass
   *  on this, as it does on `epochReset`. */
  reorgRebuildRequested?: boolean;
  /** #2221 — the block this pass stopped in, having begun it: the budget
   *  refused part-way through, and the cursor records the block below. What
   *  that block had already written is committed and is NOT in any counter
   *  above, and the replay that finishes it cannot count it either, because
   *  a write that already landed changes no row the second time (a
   *  cancellation's `WHERE status = 'active'` matches nothing). So the DO
   *  broadcasts every key on it, and the hints are marked truncated: no
   *  count or id list here can say what the unfinished block changed.
   *  Absent when the pass finished its window. */
  unfinishedBlock?: bigint;
}

/**
 * Top-level entry — fans out across every configured chain in one
 * cron tick. Each chain's pass is independent (its own cursor + per-
 * chain RPC client), and a failure on one chain doesn't wedge the
 * others. Single-worker for now per the user's call; future scaling
 * = one worker per chain (no schema changes needed — `chain_id` PK
 * already keys every table).
 */
export async function runChainIndexer(
  rawEnv: Env,
  budget: TickBudget = createBudget('cron tick'),
): Promise<ChainIndexerResult[]> {
  // The round-robin pointer's own read and write are requests too, and they
  // come out of the same tick's allowance as the chain pass they schedule.
  const env: Env = meterEnv(rawEnv, budget);
  const chains = getChainConfigs(env);
  if (chains.length === 0) return [];

  // Round-robin: process exactly ONE chain per cron invocation. Free-tier
  // Workers cap at 50 subrequests per invocation; backfill on a single
  // chain can spend ~38 (events + inline-fetch + token-id refresh).
  // Processing all chains serially in one tick blew past 50 and dropped
  // events for chains 2 and 3. Pointer-stepping spreads the budget
  // across N invocations; combined with a 1-min cron the per-chain
  // refresh cadence is `len(chains) * 1min` ≈ 3 min today.
  //
  // Pointer is stored in `indexer_cursor` under
  // `(chain_id=0, kind='roundrobin')` — `chain_id=0` is a reserved
  // "meta" sentinel that doesn't collide with any real chain (EIP-155
  // chain IDs are >= 1). `last_block` is repurposed as the pointer
  // value; `updated_at` is its tick timestamp for diagnostics.
  const ROUND_ROBIN_KIND = 'roundrobin';
  const META_CHAIN_ID = 0;
  const pointerRow = await env.DB.prepare(
    `SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?`,
  )
    .bind(META_CHAIN_ID, ROUND_ROBIN_KIND)
    .first<{ last_block: number }>();
  const pointer = pointerRow?.last_block ?? 0;
  const idx = pointer % chains.length;
  const chain = chains[idx];

  const results: ChainIndexerResult[] = [];
  try {
    // LEGACY INLINE PATH — this scan shares one 50-subrequest invocation
    // with `captureBackingSnapshot` (~4) and `sweepUnpublishedListings`
    // (up to 35: 5 rows x 7 calls each) on top of its own ~38. That is ~77
    // against a cap of 50 BEFORE this pass exists, which is #2194 and not
    // something this PR created or can fix. The repair therefore takes the
    // minimum that still turns the rotation — 2 — rather than a number
    // justified by headroom, because there is none to claim.
    const r = await runChainIndexerForChain(
      env,
      chain,
      RECONCILE_BUDGET_SHARED_TICK,
      budget,
    );
    results.push(r);
  } catch (err) {
    console.error(`[chainIndexer] chain ${chain.id} failed`, redactedError(err));
    // The count belongs on the failure result too. A pass that threw still
    // spent what it spent, and the tick that went wrong is the one an
    // operator most wants the figure for.
    results.push({
      ...emptyResult('chain-error'),
      chainId: chain.id,
      invocationSpend: spent(budget),
    });
  }

  // Advance pointer regardless of pass success — sticking on a failing
  // chain would starve the others. The chain's cursor stays where it
  // was (transactional with the per-chain pass), so the next round-trip
  // retries from the same point.
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(chain_id, kind) DO UPDATE SET
       last_block = excluded.last_block,
       updated_at = excluded.updated_at`,
  )
    .bind(META_CHAIN_ID, ROUND_ROBIN_KIND, pointer + 1, now)
    .run();

  return results;
}

/**
 * T-086 step 14 round 2 — retry the OpenSea publish for
 * `prepay_listings` rows whose inline event-ingest publish failed
 * (transient OpenSea outage, RPC blip, etc.) and whose
 * `opensea_published_at` is still NULL.
 *
 * Codex round-1 P2 fix on PR #312 — without this sweep, the
 * autonomous safety-net the design depends on can get permanently
 * stuck on its first failure. The retry is intentionally narrow:
 * one batch of up to `SWEEP_BATCH` rows per scheduled tick, scoped
 * to rows whose `posted_at` is at least `SWEEP_MIN_AGE_S` old (so
 * the inline event-ingest publish gets a chance to land first).
 *
 * BUDGET (#2194): this sweep shares ONE tick's allowance with the scan and the
 * other cron passes, which is why it takes the invocation's counter rather
 * than opening its own — and it ASKS before each row. A row is eight external
 * requests (the loan's live listing hash, the transaction receipt, its block,
 * the prepay context, the executor's Seaport, the counter, the order hash,
 * then the OpenSea POST) and one D1 write. Its client does not retry, so
 * eight is a bound rather than a
 * normal figure; a row that fails is simply retried next tick, which is what
 * this sweep is for. The cron entry point runs it AFTER ingest has finished
 * (`index.ts`), so on the legacy inline path it takes what the scan left
 * rather than racing the scan for it — the condition #2194 recorded, where
 * the sweep's 35 and the scan's ~38 were drawn concurrently from one 50.
 */
/** The sweep covers every chain in one page, so its rotation pointer is keyed
 *  on no chain, as the chain round robin's is. */
const ALL_CHAINS_ID = 0;
/** One sweep row: seven chain reads (the live-listing check first, #1481) and
 *  the OpenSea POST, then the marker write. A bound, because the sweep's
 *  client does not retry. */
const SWEEP_ROW_COST: Cost = { external: 8, d1Queries: 1 };

export async function sweepUnpublishedListings(
  rawEnv: Env,
  budget: TickBudget = createBudget('listing sweep'),
): Promise<void> {
  // Metered once, shadowing, for the reason the chain pass does it — and
  // idempotently, so handing this an already-metered env (which the cron entry
  // point does) counts each call once rather than twice.
  const env: Env = meterEnv(rawEnv, budget);
  const SWEEP_BATCH = 5;
  const SWEEP_MIN_AGE_S = 60; // give the inline publish a minute.
  const cutoff = Math.floor(Date.now() / 1000) - SWEEP_MIN_AGE_S;
  // Only the supported chains: a row whose chain is no longer in the
  // operator's RPC set has no client to be read with. Asked in the selection,
  // like everything else that makes a row untryable, so no such row takes a
  // place in the page (#4944 r5).
  const chains = getChainConfigs(env);
  if (chains.length === 0) return;
  const chainById = new Map(chains.map((c) => [c.id, c]));

  // T-086 Round-5 Block B (#309) post-merge polish — Codex P2:
  // skip expired Dutch rows in the sweep. After `auctionEndTime`,
  // Seaport rejects the order as expired and OpenSea will refuse
  // the publish; without this filter the sweep keeps re-trying
  // the same dead rows on every tick, starving newer publishable
  // listings out of the `LIMIT ?` batch. Fixed-price rows have
  // `auction_mode != 1` so they're left untouched. The
  // `auction_end_time IS NULL` branch covers pre-Block-B rows
  // (migration 0018 added the column nullable).
  const nowSec = Math.floor(Date.now() / 1000);
  if (!affords(budget, { external: 0, d1Queries: 1 })) return;
  const rows = await env.DB.prepare(
    `SELECT rowid AS turn, chain_id, loan_id, order_hash, ask_price, conduit_key,
            salt, executor, tx_hash, fee_legs_json,
            end_ask_price, auction_end_time, auction_mode
       FROM prepay_listings
      WHERE opensea_published_at IS NULL
        AND posted_at <= ?
        AND (auction_mode IS NULL OR auction_mode != 1
             OR auction_end_time IS NULL OR auction_end_time > ?)
        AND chain_id IN (SELECT value FROM json_each(?))
        AND conduit_key IS NOT NULL AND salt IS NOT NULL AND executor IS NOT NULL
      ORDER BY (rowid > COALESCE((SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?), -1)) DESC, rowid ASC
      LIMIT ?`,
  )
    .bind(cutoff, nowSec, JSON.stringify([...chainById.keys()]), ALL_CHAINS_ID, LISTING_SWEEP_ROTATION_KIND, SWEEP_BATCH)
    .all<{
      turn: number;
      chain_id: number;
      loan_id: number;
      order_hash: string;
      ask_price: string;
      conduit_key: string | null;
      salt: string | null;
      executor: string | null;
      tx_hash: string;
      fee_legs_json: string | null;
      end_ask_price: string | null;
      auction_end_time: number | null;
      auction_mode: number | null;
    }>();

  if (!rows.results || rows.results.length === 0) return;

  // The rows are taken in rotation, so listings whose publish keeps failing
  // never hold the others back.
  let lastTried: number | null = null;
  try {
    for (const row of rows.results) {
      const chain = chainById.get(row.chain_id);
      // Backfill rows from before step-14 have no conduit_key / salt / executor
      // and the selection leaves them out. The proper migration window for
      // those is the original-tx redrive, which is out of scope here.
      if (!chain || !row.conduit_key || !row.salt || !row.executor) continue;
      if (!affords(budget, withRotationSave(SWEEP_ROW_COST))) {
        console.warn(
          `[chainIndexer] listing sweep stopped at loan ${row.loan_id} on chain ${row.chain_id}: ` +
            `this invocation cannot afford another row; the rest wait for the next tick`,
        );
        break;
      }
      lastTried = row.turn;
      const client = createChainClient(chain.rpc, env.fetchFn, { retryCount: 0 });
      // T-086 Round-5 Block A (#313) — decode the recorded fee
      // legs from D1 back into the shape the JS reconstruction
      // needs. Rows from before this migration have NULL
      // fee_legs_json (= treat as fee-free for sweep purposes).
      let feeLegs: { recipient: string; startAmount: bigint; endAmount: bigint }[] = [];
      if (row.fee_legs_json) {
        try {
          const parsed = JSON.parse(row.fee_legs_json) as Array<{
            recipient: string; startAmount: string; endAmount: string;
          }>;
          feeLegs = parsed.map((l) => ({
            recipient: l.recipient,
            startAmount: BigInt(l.startAmount),
            endAmount: BigInt(l.endAmount),
          }));
        } catch {
          // Malformed JSON should never happen (we wrote it), but
          // fall back to fee-free rather than crashing the sweep.
          feeLegs = [];
        }
      }
      // T-086 Round-5 Block B (#309) — Dutch params from D1. Rows
      // from before migration 0018 have NULL columns; treat them
      // as fixed-price (mode=0 sentinel) for sweep purposes.
      const dutch =
        row.auction_mode === 1 && row.end_ask_price && row.auction_end_time
          ? {
              startAskPrice: BigInt(row.ask_price),
              endAskPrice: BigInt(row.end_ask_price),
              auctionEndTime: BigInt(row.auction_end_time),
            }
          : undefined;
      const result = await indexerPublishPrepayListing(
        {
          publicClient: client,
          diamondAddress: chain.diamond as `0x${string}`,
          chainId: chain.id,
          loanId: BigInt(row.loan_id),
          txHash: row.tx_hash as `0x${string}`,
          askPrice: BigInt(row.ask_price),
          salt: BigInt(row.salt),
          conduitKey: row.conduit_key as `0x${string}`,
          executor: row.executor as `0x${string}`,
          expectedOrderHash: row.order_hash as `0x${string}`,
          feeLegs,
          dutch,
        },
        env,
      );
      if (result.published) {
        const now = Math.floor(Date.now() / 1000);
        // #757 (Codex #764) — atomic published-marker. Guard the write on the
        // SAME `order_hash` the sweep just published. If a concurrent re-price
        // (PrepayListingUpdated) rotated the row to a new order between our SELECT
        // and here — resetting `opensea_published_at` to NULL for the NEW order —
        // this UPDATE matches 0 rows, so we never falsely mark the new, still-
        // unpublished order as published; the next sweep republishes it. This
        // closes the read-modify-write race on BOTH the legacy and DO ingest
        // paths (the sweep has always run concurrently with the scan via
        // `ctx.waitUntil`), which is why the sweep no longer needs to be gated
        // off when DO ingest is enabled.
        await env.DB.prepare(
          `UPDATE prepay_listings /* last-event: unchanged — a marketplace publish stamp */
             SET opensea_published_at = ?
           WHERE chain_id = ? AND loan_id = ? AND order_hash = ?`,
        )
          .bind(now, chain.id, row.loan_id, row.order_hash)
          .run();
      } else if (result.error?.startsWith('unsupported-chain')) {
        // Terminal sentinel — chain isn't in `OPENSEA_CHAINS` (post
        // 2025-07-23 testnet sunset). Set `opensea_published_at = 0`
        // so the row stops appearing in the NULL-only sweep query
        // and doesn't starve real mainnet retries by occupying the
        // batch budget every tick (Codex P1 on PR #315).
        await env.DB.prepare(
          `UPDATE prepay_listings /* last-event: unchanged — a marketplace publish stamp */
             SET opensea_published_at = 0
           WHERE chain_id = ? AND loan_id = ?`,
        )
          .bind(chain.id, row.loan_id)
          .run();
      } else {
        // Transient publish failure on a supported chain — leave
        // NULL so the next tick retries.
        // eslint-disable-next-line no-console
        console.warn(
          `[chainIndexer] sweep retry failed loan=${row.loan_id} chain=${chain.id}: ${result.error}`,
        );
      }
    }
  } finally {
    // Also when a row threw: it has had its turn.
    if (lastTried !== null) await saveRotation(env.DB, ALL_CHAINS_ID, LISTING_SWEEP_ROTATION_KIND, lastTried);
  }
}

/**
 * #1270 — market_summary sweep (extracted so BOTH the normal scan tail
 * AND the caught-up early-return can call it; Codex #1288 r4).
 * Recompute discovery rows for every market this window's writes or
 * time-expiries touched — one atomic set-based batch, constant D1
 * cost. Fail-open: summary rows are derived data; a hiccup must never
 * fail a scan. The window watermark lives in indexer_cursor under
 * MARKET_SWEEP_CURSOR_KIND (`last_block` reused as unix seconds; 60s
 * overlap margin absorbs clock skew and the gap between a handler's
 * `now` stamp and the sweep's read) and advances ONLY after a
 * successful sweep, so a failed window is re-covered next scan.
 */
export async function sweepMarketSummaries(
  env: Env,
  chainId: number,
  nowSec: number,
): Promise<void> {
  try {
    // #4810 — the sweep's three watermarks in ONE read: the server-time
    // window, the chain-time window, and the chain's indexed time. Every
    // statement counts against the pass's D1 allowance, and a sweep that
    // spends three where one does leaves the heal lanes after it short.
    const marks = await env.DB.prepare(
      `SELECT kind, last_block FROM indexer_cursor WHERE chain_id = ? AND kind IN (?, ?, ?)`,
    )
      .bind(chainId, MARKET_SWEEP_CURSOR_KIND, MARKET_SWEEP_CHAIN_TIME_KIND, INGESTED_BEFORE_TIME_KIND)
      .all<{ kind: string; last_block: number }>();
    const markOf = (kind: string): number | null => {
      const row = (marks.results ?? []).find((r) => r.kind === kind);
      return row === undefined ? null : row.last_block;
    };
    const sweepMark = markOf(MARKET_SWEEP_CURSOR_KIND);
    // Missing watermark → sweep from 0 (Codex #1288 r6). This is the
    // CORRECTNESS backstop: a `since = 0` window's touched-set covers
    // EVERY market with any row regardless of age, so no matter how
    // the watermark came to be absent — chain empty at migration, or a
    // release that changed the counting rules (the kind names their
    // revision) — the first sweep provably
    // reflects reality and then persists the watermark. It is bounded
    // because the sweep is ONE atomic set-based batch (2 statements,
    // constant D1 cost) whatever the touched-set size (Codex #1288 r1);
    // the SQL compute is the same one-time recompute the 0037 backfill
    // already does.
    const since = sweepMark === null ? 0 : Math.max(0, sweepMark - 60);
    // #4810 — the chain-time half: a held signed order joins its market when
    // the chain's indexed time reaches its open time. Missing watermark →
    // from 0, the same backstop; no indexed time yet → an empty window.
    const chainSweepMark = markOf(MARKET_SWEEP_CHAIN_TIME_KIND);
    const chainTimeMark = markOf(INGESTED_BEFORE_TIME_KIND);
    const chainSince = chainSweepMark === null ? 0 : chainSweepMark;
    const chainNow = chainTimeMark === null ? chainSince : Math.max(chainSince, chainTimeMark);
    await refreshMarketSummaries(env.DB, chainId, since, nowSec, chainSince, chainNow);
    // Both watermarks advance in one statement, together: a sweep that moved
    // one without the other would re-cover or skip half its window.
    await env.DB.prepare(
      `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at)
       VALUES (?, ?, ?, ?), (?, ?, ?, ?)
       ON CONFLICT (chain_id, kind) DO UPDATE SET
         last_block = excluded.last_block,
         updated_at = excluded.updated_at`,
    )
      .bind(chainId, MARKET_SWEEP_CURSOR_KIND, nowSec, nowSec, chainId, MARKET_SWEEP_CHAIN_TIME_KIND, chainNow, nowSec)
      .run();
  } catch (err) {
    console.error('[chainIndexer] market_summary sweep failed', redactedError(err));
  }
}

// #757 — exported so the per-chain ingest Durable Object can drive a scan
// directly (the DO is the single serialized writer; the cron and the webhook
// both route through it). Unchanged behaviour: one cursor-derived,
// safe-head-bounded scan that advances the cursor. `scannedTo` is the new
// cursor, which the DO's catch-up loop compares against its target block.
/**
 * RPC chain-identity assertion — the rule itself now lives in
 * `@vaipakam/lib/rpcIdentity`, because the agent's reminder lane needs the
 * same precondition before it trusts a loan state (#2213 r14 `4013761179`).
 *
 * Kept as a named export here with the caller's own log prefix baked in, so
 * this Worker's call sites and their tests read exactly as before. Identity is
 * a PRECONDITION of cursor advancement, never assumed: a transport failure
 * aborts the pass as a retryable `rpc-error` and the pair stays uncached.
 */
export async function verifyRpcChainIdentity(
  client: { getChainId: () => Promise<number> },
  chainId: number,
  rpc: string,
): Promise<RpcIdentityVerdict> {
  return verifyRpcIdentityShared(client, chainId, rpc, 'chainIndexer');
}

/** The scan-skip kinds the ingest loop must treat as FAILURES (rewound
 *  cursor, bounded retry) rather than success — shared with the DO so
 *  a new failure kind can't silently read as "caught up" there. */
export function isRetryableScanSkip(skipped: string | undefined): boolean {
  // #2636 r7 — a held tick (no settled head) is a provider not answering,
  // like an RPC error: retried in the alarm loop, and no heartbeat claims a
  // live rail. Without it a cron alarm (target 0) read the hold as success.
  // #3411 — an anchor block that cannot be read consistently holds the pass
  // the same way.
  return (
    skipped === 'rpc-error' ||
    skipped === 'rpc-chain-mismatch' ||
    skipped === 'settled-head-unavailable' ||
    skipped === 'reorg-check-unavailable'
  );
}

/** The schema gate (schemaGate.ts) declined the pass. Not retryable within
 *  an alarm's budget — no retry can apply a missing migration — so the
 *  ingest DO stops its loop rather than rearming (#2409 r2). */
export function isSchemaDeclinedSkip(skipped: string | undefined): boolean {
  return skipped === 'schema-pending' || skipped === 'schema-unknown';
}

/** The pass's bundle is not the adopted deployment epoch for the chain
 *  (deploymentEpoch.ts: a stale build refused, or a claim lost to a
 *  different Diamond). Declined like a schema decline — no retry within an
 *  alarm's budget can change the bundle a build carries — so the ingest DO
 *  stops its loop rather than rearming (Codex #2545 r2 P1). */
export function isEpochDeclinedSkip(skipped: string | undefined): boolean {
  return skipped === 'epoch-not-adopted';
}

/**
 * How many rows the #2101 repair pass may examine on THIS invocation.
 *
 * It is a parameter rather than a constant because the answer depends on
 * what else shares the invocation, and only the caller knows that. The DO
 * path's scan runs inside the Durable Object's own invocation and shares it
 * with nothing else here; the legacy inline cron path shares one invocation
 * with `captureBackingSnapshot` and `sweepUnpublishedListings`.
 *
 * DO NOT READ THE TIGHT BUDGET AS "WHAT FITS". An earlier revision of this
 * comment said the legacy path had 2 subrequests of headroom, which was
 * wrong: the sweep's worst case is 5 rows x 7 subrequests = 35, not the ~6
 * that arithmetic assumed, so that invocation's worst case is already about
 * 77 against a cap of 50 WITHOUT this pass (#2194). Taking 2 instead of 6
 * is the minimum non-zero cost, not a fit — and removing those 2 would not
 * make 77 safe, so this pass neither claims to fix that nor pretends to be
 * free. `CHAIN_INGEST_VIA_DO` is "true" on the deployed config, so the
 * repair runs in the DO's invocation and is not a contributor there at all.
 *
 * The DEFAULT is the tight one on purpose. A future caller that forgets to
 * pass anything gets the budget that costs the shared invocation least, not
 * the one that costs it most.
 *
 * THE OWN-INVOCATION FIGURE CAME DOWN FROM 5 TO 3, and that is a trade
 * rather than a tightening (#2190 r5 `4007360368`). Verifying who currently
 * holds a repaired position costs two `ownerOf` reads for each loan actually
 * repaired, so the worst case is `1 + maxRows * 3`: 10 at three rows, which
 * fits the ~12 the DO invocation has beside the scan's own ~38, and 16 at
 * five, which does not. Fewer rows examined per pass and correct recipients
 * beats more rows and a terminal notice sent to somebody who exited the
 * position. The rotation still reaches every row; it takes more turns.
 */
/**
 * WHAT QUARANTINE MAINTENANCE COSTS A PASS, in D1 statements — it reads no
 * chain, so it costs nothing on the external meter (#2213 r29 `4016866252`;
 * restated for the ceiling split, #2221).
 *
 * - 1 — the `sqlite_master` probe. ONE for the whole invocation's pass, shared
 *       by the write side and the calendar sweep (`loanQuarantine.ts`'s
 *       `quarantineAvailability`). Until #2221 each lane held its own cache
 *       and a cold pass paid twice (#2213 r30 `4017166962`); the two lanes
 *       read the same fact, and the probe's three-valued answer lets each
 *       take its own reading of `'unknown'` from the one question.
 * - 2 — `releaseTerminalQuarantine`, worst case: a bounded read of the ids it
 *       is about to release, then the release itself (#2231 r8 `4036084552`:
 *       a `LIMIT` the database honours, instead of a `DELETE … RETURNING`
 *       that made D1 return every deleted id).
 * - 4 — the stale report: its count and its bounded listing, and the
 *       unreviewed withdrawals' count and listing, each pair in ONE `batch()`
 *       so the count and the page describe the same snapshot (#2231 r11
 *       `4036569628`). CONSTANT WHATEVER THE DATA SAYS, which is the point
 *       (#2231 r6 `4035682768`, r7 `4035821168`): a cost that grew with the
 *       rows held would fall hardest on the pass holding the most.
 * - 1 — the repair's own quarantine writes, when a repair happened.
 *
 * The close-out statements themselves are folded into batches that already
 * existed, so they add nothing.
 */
export const QUARANTINE_MAINTENANCE_D1_QUERIES = 1 + 2 + 4 + 1;

/**
 * What the reconciliation pass still does after an orphan move, and so must
 * still be able to afford when it starts one (#2636 r4): the pointer and
 * lap-boundary writes, the quarantine marks and releases for the rows it
 * examined (a statement each, one batch), the quarantine maintenance above,
 * whose D1 statements are its one probe, the release's read and delete, the
 * stale report's four (its count and page, and the unreviewed withdrawals'
 * count and page) and the repair's own writes, and the scan cursor.
 */
function reconcileAfterOrphanMoveReserve(opts: ReconcileOptions): Cost {
  const rows = Math.max(1, opts.maxRows ?? 5);
  return {
    // All of it is D1: nothing after an orphan move reads the chain.
    external: 0,
    d1Queries: 2 + 2 * rows + QUARANTINE_MAINTENANCE_D1_QUERIES + CURSOR_WRITE_RESERVE,
  };
}

export const RECONCILE_BUDGET_SHARED_TICK: ReconcileOptions = { maxRows: 1, minRows: 1 };
/**
 * ONE ROW, and now for a measured reason rather than an asserted one (#2221).
 *
 * The history, briefly, because a reader may remember the old note: this was
 * five, then three, then two, then one, each cut made against a worst-case sum
 * that review then showed was wrong (#2213 r29–r31). The sums were wrong
 * because nothing counted; the counter (#2227) now does, on every exit.
 *
 * What the counter shows (ingest alarms, 2026-10-15..22): the D1 query meter
 * is the one this pass presses on. Alarms exit with a median of about 36 of
 * the 50 D1 statements spent, and a repaired row costs the reconciliation
 * pass roughly nine more (pointer, lap boundary, maximum id, row selection,
 * party lookup, repair batch, cursor writes). One repaired row takes a
 * typical alarm to about 45; two would take it past 50. The chain reads (`1 + maxRows * 3`) were the
 * figure the old notes argued about, and they were never the binding cost —
 * they only looked it while D1 calls were charged to the 50-request external
 * meter, which #2221's ceiling split corrected.
 *
 * So the allowance stays at one row, the rotation still reaches every row
 * (it takes more turns), and raising it is a decision to read the alarm's
 * `d1QueriesSpent` again first, not to re-argue a sum.
 */
export const RECONCILE_BUDGET_OWN_INVOCATION: ReconcileOptions = { maxRows: 1, minRows: 1 };

/**
 * ONE reconciliation call site, used by BOTH of the scan's caught-up paths.
 *
 * It exists because #2190 r2 (`4005986356`) found the pass wired only into
 * the scanned tail: a chain producing no new safe block returns from the
 * quiet path every tick, so on a quiet chain the rotation never turned at
 * all — and the chain carrying #2101's ghost loans is exactly that. Two call
 * sites with the same body would have made the next such divergence just as
 * easy, so there is one.
 *
 * Returns the number of rows REPAIRED, which the caller folds into its
 * result so the DO's invalidation reaches subscribed clients (`4005986348`);
 * a repair with no accompanying event would otherwise correct D1 while every
 * open client kept showing the ghost until its next poll.
 *
 * Never throws: a repair failure must not wedge a scan that is otherwise
 * healthy, and the rotation returns to those rows next tick.
 */
/**
 * #3205 — the ONE SQL predicate for "this position side still has a live
 * holder": a side whose position closed (its token burned, or RETIRED by
 * `PositionRetired`) carries the zero holder and stays closed. Every
 * Transfer-driven write reads it, the owner updates and the participation
 * history alike (#3318 Codex r3), so a retired receipt moving on never
 * re-points a holder or records a participant.
 */
function liveSideSql(column: 'lender_current_owner' | 'borrower_current_owner' | 'creator_current_owner'): string {
  return `(${column} IS NULL OR ${column} != '0x0000000000000000000000000000000000000000')`;
}

/**
 * The statements that write a position token's holder on every row that records
 * the token: the lender and borrower sides of a loan, and the offer it was
 * minted for. A closed side stays closed ({@link liveSideSql}).
 */
function positionHolderStatements(
  env: Env,
  chainId: number,
  tokenId: string,
  holder: string,
  now: number,
  pos: RowPosition,
): D1PreparedStatement[] {
  return [
    env.DB.prepare(
      `UPDATE loans SET lender_current_owner = ?, updated_at = ?, ${LAST_EVENT_SET}
       WHERE chain_id = ? AND lender_token_id = ?
         AND ${liveSideSql('lender_current_owner')}`,
    ).bind(holder, now, ...lastEventBinds(pos), chainId, tokenId),
    env.DB.prepare(
      `UPDATE loans SET borrower_current_owner = ?, updated_at = ?, ${LAST_EVENT_SET}
       WHERE chain_id = ? AND borrower_token_id = ?
         AND ${liveSideSql('borrower_current_owner')}`,
    ).bind(holder, now, ...lastEventBinds(pos), chainId, tokenId),
    env.DB.prepare(
      `UPDATE offers SET creator_current_owner = ?, updated_at = ?, ${LAST_EVENT_SET}
       WHERE chain_id = ? AND position_token_id = ?
         AND ${liveSideSql('creator_current_owner')}`,
    ).bind(holder, now, ...lastEventBinds(pos), chainId, tokenId),
  ];
}

/** Run {@link positionHolderStatements}. Returns the rows written. */
async function writePositionHolder(
  env: Env,
  chainId: number,
  tokenId: string,
  holder: string,
  now: number,
  pos: RowPosition,
): Promise<number> {
  const writes = await env.DB.batch(positionHolderStatements(env, chainId, tokenId, holder, now, pos));
  return writes.reduce((n, r) => n + (r.meta?.changes ?? 0), 0);
}

/**
 * The CURRENT holder of each side of a position, read from the chain.
 *
 * The repair cannot use the index's own `*_current_owner` columns to decide
 * who to notify: the scan window that lost the terminal event could equally
 * have contained the position transfer, the borrower-obligation migration or
 * the claim burn, so those columns are stale for exactly the same reason the
 * status was (#2190 r5 `4007360368`).
 *
 * TWO answers, and deliberately so after a third was tried and removed.
 * An address is a holder this pass can address a notice to, and record.
 * `null` is anything else — unreadable, or a token that no longer exists —
 * and gets NO notice and NO write, because there is nobody substantiated.
 *
 * An earlier revision returned a third, `'burned'`, and wrote the zero
 * address into the owner column for it (#2190 r6 `4007752763`). Review
 * then narrowed the classifier: `isRevert` also catches a missing selector
 * and an empty reply, so a facet hiccup would clear a live holder and hide
 * their claim (`4008330661`). That is the #2107 shape — a failure
 * classifier narrowed round after round — and this repo's answer to it is
 * to delete the classifier rather than sharpen it.
 *
 * Deleting it took the owner write with it, and that went too far
 * (`4008463632`). The unsafe half was inferring a BURN from a failure; an
 * address `ownerOf` actually returned at the pinned safe head infers
 * nothing. So the caller records a side it got an answer for and leaves a
 * side it did not exactly as it was — an asymmetry that needs no
 * classifier, which is why it stands where the three-answer version fell.
 *
 * Telling the wrong person their position ended, while the real holder
 * hears nothing, is worse than the silence this notification exists to
 * end — which is why an unresolved side stays silent either way.
 *
 * A side this pass could not read is therefore left stale rather than
 * retried: `null` is not separable into "gone" and "unreachable", so
 * aborting the repair on it would block the ghost-row fix indefinitely on
 * a position whose token is legitimately burned. The published record is
 * corrected; that one notice is not sent. The release note says so.
 *
 * Reads are pinned to the same safe head as the rest of the repair, and are
 * made only for a loan that IS being repaired — rare by construction. Two
 * subrequests per repaired loan; the reconcile budget constants account for
 * them.
 */
async function resolveCurrentHolders(
  client: PublicClient,
  diamond: Address,
  head: bigint,
  tokenIds: { lender: string; borrower: string },
): Promise<{ lender: string | null; borrower: string | null }> {
  const one = async (tokenId: string): Promise<string | null> => {
    // '0' is the stub-row sentinel, never a real ERC721 id.
    if (!tokenId || tokenId === '0') return null;
    try {
      // #3318 r2 — a retired receipt has no live holder: 'gone' at this
      // same pinned head.
      const holder = await readPositionHolder(client, positionNftForDiamond(diamond), BigInt(tokenId), head);
      return holder === 'gone' ? null : holder.toLowerCase();
    } catch {
      // Unreadable, or gone. This pass does not need to know which: it uses
      // a holder only when it has one, and writes no owner column.
      return null;
    }
  };
  const [lender, borrower] = await Promise.all([
    one(tokenIds.lender),
    one(tokenIds.borrower),
  ]);
  return { lender, borrower };
}

/** The number of the grace schedule a loan recorded when it opened
 *  (`Loan.graceSchedule`), or null when the source does not carry one: a
 *  schedule nobody read is unknown, never number 0. */
function graceScheduleOf(d: object): number | null {
  const n = (d as { graceSchedule?: number | bigint }).graceSchedule;
  return n === undefined ? null : Number(n);
}

/**
 * The mutable columns a `getLoanDetails` post-image can correct, as
 * `column = ?` fragments plus their values.
 *
 * ONE list, used by `refreshStubLoans` (which heals a stub row) and by the
 * #2101 repair (which corrects a stale one). Both are answering the same
 * question — "what does the chain's current answer say that our row does
 * not?" — and the repair spent three review rounds having that list
 * extended a field at a time: the amounts, then the position-token ids
 * after a missed `LoanObligationTransferred` left `claimables` serving a
 * burned one, then the rate / start / duration after a missed
 * `LoanTermsChanged` left the route serving an old maturity (#2190 r6
 * `4008216425`). A column added HERE now reaches both.
 *
 * `init_*` is deliberately absent: those are the executed terms at
 * origination, immutable history the candle endpoint reads, and the stub
 * heal only ever COALESCEs them into place when they are missing.
 */
function mutableLoanColumnsFromDetail(detail: Record<string, unknown>): LoanMutableColumns {
  const d = detail as {
    assetType: number; collateralAssetType: number;
    principalAsset: string; collateralAsset: string;
    durationDays: bigint; tokenId: bigint; collateralTokenId: bigint;
    lenderTokenId: bigint; borrowerTokenId: bigint;
    principal: bigint; collateralAmount: bigint;
    interestRateBps: bigint; startTime: bigint;
    allowsPartialRepay: boolean;
    periodicInterestCadence?: bigint; lastPeriodicInterestSettledAt?: bigint;
  };
  const pairs: Array<[string, string | number]> = [
    ['asset_type', Number(d.assetType)],
    ['collateral_asset_type', Number(d.collateralAssetType)],
    ['lending_asset', d.principalAsset.toLowerCase()],
    ['collateral_asset', d.collateralAsset.toLowerCase()],
    ['duration_days', Number(d.durationDays)],
    ['token_id', d.tokenId.toString()],
    ['collateral_token_id', d.collateralTokenId.toString()],
    ['lender_token_id', d.lenderTokenId.toString()],
    ['borrower_token_id', d.borrowerTokenId.toString()],
    ['principal', d.principal.toString()],
    ['collateral_amount', d.collateralAmount.toString()],
    ['interest_rate_bps', Number(d.interestRateBps)],
    ['start_time', Number(d.startTime)],
    ['allows_partial_repay', d.allowsPartialRepay ? 1 : 0],
    ['periodic_interest_cadence', Number(d.periodicInterestCadence ?? 0)],
    ['last_period_settled_at', Number(d.lastPeriodicInterestSettledAt ?? 0n)],
  ];
  const graceSchedule = graceScheduleOf(d);
  if (graceSchedule !== null) pairs.push(['grace_schedule', graceSchedule]);
  return {
    assignments: pairs.map(([c]) => `${c} = ?`),
    values: pairs.map(([, v]) => v),
  };
}

/**
 * Turn a reconciliation report into operator output.
 *
 * ONE place does this and it is reached ONCE, from neither ending (#2203).
 * `_runLoanReconcilePass` resolves the report — returned normally, or lifted
 * off a `ReconcilePartialError` — and the two paths JOIN before anything is
 * said, so there is no reporting in the catch, and none in the success path
 * either. That is the point rather than an implementation detail: the bug
 * was a second place deciding what an operator hears, and "the catch calls
 * it too" would have restored exactly that, one review round from being
 * written differently again.
 *
 * What the catch used to do was read only `report.repaired` off the error
 * and drop everything else — so a pass that examined an orphaned row,
 * correctly identified it as unresolvable, and then failed its cursor write
 * reported nothing about it. Worse: if the pointer write succeeded and only
 * the lap-boundary write failed, the rotation had already moved past that
 * row, so it was examined, not named, and not examined again until the lap
 * wrapped.
 *
 * The diagnostics ARE the feature. `unread`, `unresolvable` and
 * `unknownStatus` each exist because a review round established that silence
 * was the defect; losing them on a late failure reaches that same silence by
 * another route. `ReconcilePartialError` already carries the whole report
 * for exactly this reason — the error was introduced (#2190 `4007262520`,
 * `4007752788`) on the rule that a failure after real work landed must not
 * discard the record of that work. Repairs were the work in view then; the
 * diagnostics are work too, and half the payload went unread.
 *
 * Copying the blocks into the catch instead would leave the next set added
 * to the report reported in one path and forgotten in the other, which is
 * the shape of the bug itself. Sharing this function and calling it from
 * both endings is better and still leaves "call it" as something an ending
 * can be written without — which is why the call sits after the join.
 */
export function _reportReconcilePass(chainId: number, report: ReconcileReport): void {
  if (report.repaired.length > 0) {
    console.warn(
      `[chainIndexer] reconciled chain ${chainId}: ` +
        report.repaired.map((r) => `loan ${r.loanId} ${r.from}->${r.to}`).join(', '),
    );
  }
  // A row whose chain read failed is NOT silently dropped. If a deployed
  // facet stops matching the compiled ABI, every read fails every pass and
  // the statuses stay stale forever while the scan looks healthy — so the
  // unread set is said out loud (#2190 r1).
  if (report.unread.length > 0) {
    console.warn(
      `[chainIndexer] reconcile could not read ${report.unread.length} loan(s) on ` +
        `chain ${chainId}: ${report.unread.join(', ')} — retried next rotation`,
    );
  }
  // A loan the chain says does NOT EXIST is an orphaned row — indexed
  // once and never substantiable again. It is reported at error level
  // because nothing in this pass will ever resolve it: the read
  // succeeded, so retrying changes nothing, and it is not counted as a
  // running loan either (#2190 r6 `4006071749`).
  //
  // #2197 — such a row is now WITHDRAWN from publication: moved out of
  // `loans` into `loan_orphans`, kept whole for an operator's restore. The
  // line says which rows moved and which are still published (a move that
  // did not land), because those are different states and the second needs
  // the next lap.
  if (report.unresolvable.length > 0) {
    const withdrawn = new Set(report.withdrawn);
    const stillPublished = report.unresolvable.filter((id) => !withdrawn.has(id));
    console.error(
      `[chainIndexer] reconcile chain ${chainId}: the chain has NO SUCH LOAN for ` +
        `indexed row(s) ${report.unresolvable.join(', ')}, orphaned rows — ` +
        (report.withdrawn.length > 0
          ? `withdrawn from publication into loan_orphans: ${report.withdrawn.join(', ')}` +
            ` (kept whole there; restore by re-inserting row_json)`
          : 'none withdrawn') +
        (stillPublished.length > 0
          ? `; STILL PUBLISHED, the move did not land: ${stillPublished.join(', ')} — retried next lap`
          : ''),
    );
  }
  // An on-chain status this build does not know. Refusing to guess is
  // right; refusing silently is how a newly-appended TERMINAL member
  // leaves rows published as active while every pass looks healthy.
  if (report.unknownStatus.length > 0) {
    console.error(
      `[chainIndexer] reconcile chain ${chainId}: unrecognised LoanStatus for ` +
        report.unknownStatus.map((u) => `loan ${u.loanId} = ${u.status}`).join(', ') +
        ` — this build cannot project it; no status written`,
    );
  }
  // A failing WRITE with a succeeding read points at D1, not the RPC, so
  // it is reported separately rather than folded into `unread`. The row
  // is untouched — the repair is one transaction — so the rotation
  // returns to it.
  if (report.writeFailed.length > 0) {
    console.error(
      `[chainIndexer] reconcile could not WRITE ${report.writeFailed.length} repair(s) ` +
        `on chain ${chainId}: ${report.writeFailed.join(', ')} — rows untouched, ` +
        `retried next rotation`,
    );
  }
  // A DISAGREEMENT NOBODY CAN REPAIR is the quietest failure this pass
  // has, and it was invisible (#2190 r2 `4006071758`). When the counts
  // differ because a `LoanInitiated` was MISSED rather than a terminal,
  // every indexed row legitimately reads Active: nothing is repaired,
  // nothing is unread, and the pass looks perfectly healthy while the
  // index stays permanently short of the chain AND spends the larger
  // mismatch budget on every tick forever. Reported once the lap has been
  // round — a mid-lap mismatch is expected, since the repairs that would
  // settle it have not been made yet.
  // `wrappedLap` OR an EMPTY EXAMINED SET (#2190 r6 `4007752774`). The
  // lap gate alone is unsatisfiable in the case that matters most: when
  // the missed event was a `LoanInitiated`, D1 can hold ZERO live rows,
  // so the pointer and the lap boundary stay at zero, no lap ever
  // completes, and the chain/index disagreement stays silent on every
  // tick forever — the exact shape this warning was added for.
  if (
    !report.agreed &&
    report.repaired.length === 0 &&
    // #2636 r3 — a withdrawal is a correction too: an orphan withdrawn this
    // pass WAS the overcount, so "repaired none" would be false.
    report.withdrawn.length === 0 &&
    (report.wrappedLap || report.examined.length === 0)
  ) {
    // A lap that left rows UNREAD or UNWRITTEN established nothing about
    // them, so it cannot rule anything out (#2190 r6 `4008330681`). An
    // earlier version said "NOT a missed terminal" over a lap whose only
    // stale row failed its read twice — a confident conclusion drawn
    // from an absence of evidence.
    //
    // `unknownStatus` belongs in the same condition and was left out of
    // that fix (#2190 r11 `4009116593`). It is the same defect one field
    // further along, and the sharpest instance of it: the logger would
    // report "this build cannot project status N" and then, in the very
    // next line, rule out a missed terminal — when an appended terminal
    // status from a newer deployment is PRECISELY what that unknown
    // would be, and precisely what would cause the mismatch being
    // diagnosed. Three ways to learn nothing about a row, one rule.
    // An orphan found but not withdrawn is an indexed OVERCOUNT, the opposite
    // of a missed `LoanInitiated`, so it rules the verdict out as well.
    const settled =
      report.unread.length === 0 &&
      report.writeFailed.length === 0 &&
      report.unknownStatus.length === 0 &&
      report.unresolvable.length === 0;
    console.warn(
      `[chainIndexer] reconcile chain ${chainId}: chain reports ` +
        `${report.chainActive} live loans, index has ${report.indexedActive}, and a ` +
        `full lap repaired none — ` +
        (settled
          ? `the difference is NOT a missed terminal (most likely a missed ` +
            `LoanInitiated, which this pass cannot repair)`
          : // Every reason is named, or the line reads as a contradiction:
            // an unknown status leaves both failure counts at zero, so
            // "0 read(s) and 0 write(s) failed, cause UNDETERMINED" would
            // send an operator looking for a fault that is not there.
            `but ${report.unread.length} read(s) failed, ` +
            `${report.writeFailed.length} write(s) failed, ` +
            `${report.unknownStatus.length} row(s) carry a status this build ` +
            `cannot project, and ${report.unresolvable.length} row(s) the chain ` +
            `has no loan for are still published, so the cause is UNDETERMINED — ` +
            `this lap ruled nothing out`),
    );
  }
}

/**
 * Every row this pass looked at and could not settle.
 *
 * The four buckets the report already keeps, read as one question: which
 * rows are still recorded active WITHOUT this tick having confirmed that
 * against the chain? `repaired` rows are not here (they are no longer
 * active) and neither are `superseded` ones (another writer terminalized
 * them, which is the better-informed write — the row is terminal either
 * way).
 *
 * `unresolvable` belongs here even though the chain DID answer, because the
 * answer was "no such loan" and the row is still published as open. It is
 * the most alarming member of the set, not an edge of it.
 */
export function _unestablishedRows(report: ReconcileReport): number[] {
  return [
    ...report.unread,
    ...report.writeFailed,
    ...report.unresolvable,
    ...report.unknownStatus.map((u) => u.loanId),
  ];
}

/**
 * Every loan whose stored row this pass CHANGED with no event behind it — the
 * repairs, and (#2197) the orphans it withdrew from publication. Each left the
 * live set, so no later pass can rediscover it to announce; both endings of
 * the pass take the ids from here, so they cannot disagree about which
 * changes are broadcast.
 */
export function _changedLoanIds(report: ReconcileReport): number[] {
  return [...report.repaired.map((r) => r.loanId), ...report.withdrawn];
}

/**
 * What a tick learned about its live loan rows — and whether it learned
 * anything at all (#2211 r1 `4011103056`).
 *
 * A bare `number[]` could not express the difference between "checked, and
 * nothing was wrong" and "could not check", so every caller read a refusal
 * as a clean bill of health. That mattered because of what runs NEXT: the
 * calendar sweep derives one-shot maturity and grace reminders from the
 * `status = 'active'` rows in D1, and those rows are exactly what a ghost
 * loan leaves behind. Never retracted, either — so an unchecked tick could
 * tell a user to prepare for the default of a loan that already ended.
 */
export type ReconcilePassOutcome =
  | {
      established: true;
      repairedLoanIds: number[];
      /**
       * Rows the pass looked at and could NOT settle — an orphan the chain
       * has never heard of, a status it could not read, a repair write that
       * failed, a status this build cannot project (#2211 r3 `4011279296`).
       *
       * A pass that returns normally has still established only the rows it
       * established. Each of these is sitting at `status = 'active'` and is
       * exactly the shape a missed terminal leaves behind, so each is
       * withheld from the reminder sweep BY ID — not by deferring the whole
       * sweep, which would punish every healthy loan on the chain for one
       * unreadable row.
       */
      unestablishedLoanIds: number[];
    }
  | { established: false; reason: string };

/**
 * Sweep the calendar ONLY on a tick that established the live set.
 *
 * ONE place decides, and it is not either call site. Both paths already
 * computed a reason they might not reconcile, and both then swept anyway —
 * including the pre-existing cursor-ahead-of-head skip, which has had this
 * exposure since it was written.
 *
 * Deferring is the established answer to this shape rather than a new
 * invention: `sweepCalendarNotifications` already defers itself when the
 * grace schedule has not been snapshotted, on the same reasoning — a
 * reminder derived from a prerequisite this tick could not establish is
 * unretractable once minted, and the reminder's own window is hours to
 * days, so waiting a tick costs nothing.
 */
export async function _sweepCalendarIfEstablished(
  env: Env,
  chainId: number,
  nowSec: number,
  headBlock: number,
  outcome: ReconcilePassOutcome,
  /** The settled head's block timestamp: lifecycle notices (grace ended)
   *  are judged on chain time, never on this Worker's clock. */
  chainNowSec: number,
): Promise<CalendarSweepResult> {
  if (!outcome.established) {
    console.warn(
      `[chainIndexer] calendar sweep DEFERRED on chain ${chainId}: the live ` +
        `loan set was not checked against the chain this tick (${outcome.reason}). ` +
        `Reminders are derived from rows recorded active and are never ` +
        `retracted, so an unchecked row could be reminded about a loan that ` +
        `has already ended. Retried next tick.`,
    );
    return EMPTY_SWEEP;
  }
  // The tick established SOME rows; the ones it did not are named and held
  // back individually (#2211 r3 `4011279296`).
  //
  // BOTH THIS AND THE QUARANTINE TABLE, and they are not redundant (#2212).
  // The table is the durable answer and covers the ticks that did not examine
  // the row — but it is written fail-open, so a tick whose quarantine write
  // failed would have nothing there. This set is what still protects THIS
  // tick in that case: it comes straight from the report in memory and needs
  // no write to have succeeded.
  //
  // THIS NARROWS THE WINDOW, IT DOES NOT CLOSE IT (#2212). The exclusion is
  // derived from THIS tick's report, and the rotation examines one or three
  // rows a turn — so on the next turn an unsettled row is simply not in the
  // report, the set is empty for its id, and the sweep can remind about it.
  // Closing it needs a quarantine that OUTLIVES the pass that found the row:
  // a persisted marker, cleared when a later pass settles it, which is a
  // table, a migration and a clearing lifecycle of its own.
  //
  // Recorded rather than quietly left: before this change the row was never
  // excluded on any tick, so nothing regresses — but a reader must not take
  // the exclusion for a guarantee. The same aliasing defeats the cruder
  // remedy too (deferring the WHOLE sweep whenever the report is dirty): the
  // next tick's report is clean because it looked at different rows.
  return sweepCalendarNotifications(
    env.DB,
    chainId,
    nowSec,
    headBlock,
    new Set(outcome.unestablishedLoanIds),
    chainNowSec,
  );
}

/**
 * Name the rows this chain has been withholding reminders for, if any.
 *
 * Its own function, called from the per-chain ENTRY POINT rather than from
 * the reconciliation pass (#2213 r3 `4011960607`). Quarantined rows suppress
 * reminders whatever else happens on a tick — including during an RPC outage,
 * when nothing is being re-examined and the suppression is therefore at its
 * most invisible. A reporter reachable only after a chain check is silent for
 * exactly as long as the chain is unreachable.
 *
 * It reads D1 and nothing else, so it has no reason to sit behind any chain
 * check at all.
 */
export async function _reportQuarantineForChain(env: Env, chainId: number): Promise<void> {
  // 'absent' AND 'unknown' both mean "do not name the table": a statement
  // naming a table that might not exist fails the whole batch, and that batch
  // advances the chain cursor. The reminder SWEEP takes the opposite reading
  // of 'unknown' for the opposite reason — see the probe's own doc.
  const reportAvailability = await quarantineAvailability()(env.DB as never);
  if (reportAvailability === 'unknown') {
    // SAID, not returned silently (#2213 r14 `4013761194`). This reporter is
    // the ONLY surface that names long-held rows, and the rows it names are
    // the ones suppressing reminders — so an operator investigating missing
    // reminders during a probe outage would find the report simply absent,
    // which reads as "nothing is held" rather than "I could not look".
    console.warn(
      `[chainIndexer] chain ${chainId}: could not establish whether ` +
        `loan_reconcile_quarantine exists, so the held-row report is ` +
        `UNAVAILABLE this tick — not empty. Rows may be held back and ` +
        `unreported until this clears.`,
    );
    return;
  }
  if (reportAvailability !== 'present') return;
  try {
    // RELEASE BEFORE REPORTING, so the report never names a row that is
    // already resolvable (#2213 r15 `4013952990`). This is also the durable
    // cleanup path for a release the close-out could not make: it keys on the
    // row's own state rather than on remembering what failed, so it runs every
    // pass until there is nothing to release.
    // SEPARATE CATCHES, because a failed CLEANUP must not silence the REPORT
    // (#2213 r26 `4015927513`). r15 put the release first so the report never
    // names an already-resolvable row, and sharing one `try` was the cost of
    // that ordering: a recurring write failure here — a transient D1 fault,
    // say — returned before the report ran, so every long-held row on every
    // tick went unnamed while the reads that would have named them were
    // perfectly healthy. Broken maintenance hiding the disclosure is the
    // worse half of the pair, because the disclosure is what tells anyone the
    // maintenance is broken.
    try {
      await releaseTerminalQuarantine(env.DB, chainId);
    } catch (err) {
      console.error(
        `[chainIndexer] quarantine RELEASE failed for chain ${chainId} — rows ` +
          `whose loan has ended stay held until a later pass releases them, ` +
          `and every held row withholds reminders from whatever loan now bears ` +
          `its id. The report below may therefore name rows that are already ` +
          `resolvable`,
        redactedError(err),
      );
    }
    await reportStaleQuarantine(
      env.DB,
      chainId,
      Math.floor(Date.now() / 1000),
      quarantineAvailability().guardColumn() === true,
    );
  } catch (err) {
    // The marks are unaffected: this is the read that NAMES long-held rows.
    // Withholding continues; what is lost is the operator being told.
    console.error(
      `[chainIndexer] quarantine STALE REPORT failed for chain ${chainId} — ` +
        `withholding is unaffected, but long-held rows are not being named`,
      redactedError(err),
    );
  }
}

/**
 * One reconciliation pass: repair what the chain disagrees with, then say
 * what happened.
 *
 * Exported for tests (#2203 r3 `4010916222`). Pinning what
 * `_reportReconcilePass` SAYS is not the same as pinning that it is REACHED:
 * with the report-side cases alone, deleting the join's single call left
 * forty tests green. The wiring needs a seam of its own, because "the
 * diagnostics reached the operator" is the whole claim this pass makes.
 */
export async function _runLoanReconcilePass(input: {
  env: Env;
  chain: ChainConfig;
  chainId: number;
  diamond: Address;
  /**
   * The head this path resolved, WITH its provenance. Every read pins to
   * its block; a head the chain did not call settled is refused here rather
   * than at the call sites (#2201).
   */
  head: SettledHead;
  /**
   * The block this tick's stored records are current through — the cursor on
   * a quiet tick, the scanned tail on a busy one.
   *
   * The pass refuses unless this EQUALS the head. Both call sites used to
   * test their own version of that (`lastBlock > head`, `scanTo === head`),
   * which is how the unsettled-head refusal ended up unreachable from one of
   * them (#2211 r2 `4011201404`): a guessed head below the cursor took the
   * cursor branch, and the operator was told the RPC head had regressed when
   * the truth was that no settled block could be read at all. One
   * precondition, checked in one order, in one place.
   */
  readThrough: bigint;
  budget: ReconcileOptions;
  /** The invocation's live meter, which an orphan move is checked against
   *  before it starts (#2636 r4). */
  tickBudget: TickBudget;
}): Promise<ReconcilePassOutcome> {
  // `head` STAYS A BLOCK NUMBER inside this function (#2211 r2
  // `4011201400`). Rebinding the name to the provenance-carrying object was
  // how `Number(head)` — correct for years — silently became `NaN` and
  // stamped every repaired terminal notification with a non-block value. The
  // typechecker caught the uses that wanted a `bigint` and could not catch
  // that one, because `Number()` accepts anything. Reverting the name to the
  // number makes the whole class impossible rather than fixing the one site;
  // anything wanting provenance names `settled` explicitly.
  const { env, chain, chainId, diamond, head: settled, readThrough, budget, tickBudget } = input;
  const head = settled.block;
  // Already reported once per chain at the entry point (#2213 r3
  // `4011960607`), which runs even when this pass is never reached.
  // BEFORE ANY REFUSAL (#2213 r2 `4011776398`). Long-held rows go on
  // suppressing reminders whatever this tick does, so naming them cannot be
  // conditional on this tick having produced a report. Placed below the
  // refusals, it never ran during a backfill, a cursor/head mismatch, or a
  // stretch with no settled head — exactly the stretches where an operator
  // most needs to know what is being withheld and why.
  //
  // Guarded on availability rather than caught: in the deploy window the read
  // would throw deterministically, and a catch there would have to say
  // something about withholding it cannot know.

  // A GUESSED HEAD BUYS NOTHING HERE, AND COSTS EVERYTHING (#2201).
  //
  // `latest - 32` is a heuristic finality margin, not the chain's statement
  // about finality, and a reorg deeper than the margin presents a terminal
  // state that later disappears. This pass selects only live rows, so a row
  // it terminalizes leaves the live set and is never examined again: a wrong
  // read publishes an OPEN position as closed, permanently, and the
  // correction that exists to end ghost rows would be minting them.
  //
  // The scan refuses a guessed head too (it holds its cursor, see
  // `runChainPass`), so this refusal is normally reached only through that
  // held tick. It stays here as this consumer's own rule: its wrong record
  // is the worse one and is the one its own mechanism cannot revisit.
  //
  // And the refusal is SAID. A chain that cannot supply a settled point has
  // NO correction running at all; an operator must learn that from the log
  // rather than from a divergence months later, because a check that quietly
  // declines to run reports perfect health while records stay wrong — the
  // whole argument of #2203.
  //
  // The MESSAGE NAMES THE PROVIDER'S OWN REASON rather than asserting one.
  // The fallback is taken on any failure of the settled read, so a timeout on
  // a provider that normally answers looks identical here to a provider that
  // cannot; telling an operator to "configure an RPC that supports `safe`"
  // when theirs does would send them to fix something that is not broken.
  if (!settled.settled) {
    console.warn(
      `[chainIndexer] reconcile NOT RUNNING on chain ${chainId}: no settled ` +
        `block could be read, so the only head available is a guess ` +
        `(latest - ${SAFE_FALLBACK_BUFFER}). A correction may not act on ` +
        `that — a row it closes is never re-examined. Loans whose terminal ` +
        `event was missed stay published as open on this chain until the ` +
        `settled read succeeds. The provider said: ` +
        `${settled.fallbackReason ?? 'no reason given'}`,
    );
    return {
      established: false,
      reason: `no settled block could be read (${settled.fallbackReason ?? 'no reason given'})`,
    };
  }
  // THE TICK'S RECORDS AND THE HEAD MUST DESCRIBE THE SAME BLOCK.
  //
  // The status read and the holder read have to agree on one block, and only
  // the head is safe for the status — so when what we have stored runs past
  // it, or has not yet reached it, there is no block that satisfies both.
  //
  // The two shapes are not the same event and must not read alike. Falling
  // short is the ordinary backfill: every catch-up tick is in that state and
  // it resolves itself, so it is not worth a line. Running PAST the head is
  // not ordinary — a provider swapped for one whose head persistently trails
  // our cursor would disable reconciliation on that chain indefinitely with
  // every tick reporting health, which is the silent-skip failure this pass
  // exists to end, pointed at the pass itself.
  if (readThrough !== head) {
    if (readThrough > head) {
      console.warn(
        `[chainIndexer] reconcile SKIPPED on chain ${chainId}: records are ` +
          `current through ${readThrough} but the head resolved to ${head}. ` +
          `No block is safe for both the status read and the holder read ` +
          `while those disagree; retried next tick. Every tick = a stuck or ` +
          `regressed RPC head.`,
      );
    }
    return {
      established: false,
      reason:
        readThrough > head
          ? `records are current through ${readThrough}, past the head ${head}`
          : `records are current through ${readThrough}, short of the head ${head}`,
    };
  }
  // Asked once per pass, before any repair builds its batch: every repair's
  // close-out statements are gated on the same answer, so a pass cannot half
  // include the release (#2213 r2 `4011776381`).
  const closeOutAvailability = await quarantineAvailability()(env.DB as never);
  const quarantineAvailable = closeOutAvailability === 'present';
  // A NON-RETRYING client, deliberately its own (#2190 r2 `4005986337`).
  // The scan's client takes viem's default `retryCount: 3`, so each of this
  // pass's "one subrequest per read" could be four, and the whole budget
  // argument the caller's constants encode would be off by that factor
  // exactly when the provider is rate-limiting — the moment it matters. A
  // read that fails is not worth retrying here anyway: the row is left
  // alone, reported in `unread`, and the rotation returns to it next tick.
  const reconcileClient = createChainClient(chain.rpc, env.fetchFn, {
    retryCount: 0,
  });
  // ONE reporting call, on ONE path, whatever happened (#2203 r1). The
  // failure path used to do its own reporting, which is how it came to
  // report only `repaired` — a second place deciding what an operator hears
  // is a second place that can decide wrongly. Resolving the report first
  // and reporting after the try/catch makes "the failure path forgot" not a
  // thing that can be written: there is no reporting in the catch to
  // forget. `ReconcilePartialError` carries the report precisely so this
  // works.
  let report: ReconcileReport | null = null;
  let failure: unknown = null;
  try {
    report = await reconcileAfterScan(
      {
        db: env.DB,
        chainId,
        diamond,
        head,
        headAt: Number(settled.timestamp),
        canAffordOrphanMove: orphanMoveAffords(tickBudget, reconcileAfterOrphanMoveReserve(budget)),
        readContract: (args) =>
          reconcileClient.readContract(args as never) as Promise<unknown>,
        metricsAbi: DIAMOND_METRICS_ABI,
        loanAbi: DIAMOND_LOAN_DETAILS_ABI,
        mutableColumns: mutableLoanColumnsFromDetail,
        // The same tables every terminal handler clears, as STATEMENTS so
        // the repair can commit them in one transaction with its status
        // write. Handed in so the repair keeps no list of its own: round 1
        // found the prepay listing missing, round 2 the swap-to-repay
        // intent, and a table added to `_closedLoanSideTableStatements`
        // reaches the repair with no change here (#2190 rounds 1-3).
        closedLoanSideTableStatements: (loanId) =>
          _closedLoanSideTableStatements(env, chainId, loanId, quarantineAvailable),
        discloseSideTableBatch: (results, wonTheCas) =>
          // `reconciled` when this pass's own write landed, NOT `closed-out`
          // (#2231 r11 `4036569613`): the repair reaches this list from a
          // safe-head chain READ that found the loan already terminal — the
          // terminal event is the thing that was MISSED, which is why the
          // repair exists.
          //
          // But only when the write landed. A compare-and-set that changed
          // nothing means another writer terminalized the row first, and on
          // this path that writer may have been the event handler — so
          // claiming no event arrived would assert the absence of the very
          // thing the race is about (#2231 r14 `4037027847`). Then the honest
          // basis is the weaker one: a chain read, nothing said about events.
          discloseQuarantineReleases(
            chainId,
            results,
            Math.floor(Date.now() / 1000),
            wonTheCas ? 'reconciled' : 'chain-read',
          ),
        // The holders of a ghost position got NO terminal inbox row: the
        // event was missed for good, so the event materializer never saw
        // one, and the correction is the only chance left to keep the
        // promise the notification surface makes. These ride the repair's
        // own transaction — written afterwards they could be lost for good,
        // since the repaired row leaves the live set the rotation selects
        // from (#2190 r4 `4007360360`).
        terminalHolderStatements: async (loanId, to, tokenIds, fingerprint) => {
          // WHO HOLDS THIS POSITION NOW, asked of the chain rather than of
          // our own `*_current_owner` columns (#2190 r5 `4007360368`). The
          // window that lost the terminal could equally have contained the
          // position transfer, the borrower-obligation migration or the
          // claim burn — the columns are stale for the same reason the
          // status was — so trusting them can send the one notice a holder
          // gets to somebody who exited, while the actual holder is told
          // nothing. Two reads, and only for a loan actually being
          // repaired, which is rare by construction; the budget constants
          // account for them.
          const holders = await resolveCurrentHolders(
            reconcileClient,
            diamond,
            head,
            tokenIds,
          );
          // OWNER WRITE, FOR A SUBSTANTIATED SIDE ONLY (#2190 r7
          // `4008463632`). An earlier revision wrote the zero address when
          // the read came back empty, which review showed could not be made
          // safe: `null` covers both "the token is gone" and "the call did
          // not answer", and a facet hiccup would have erased a live holder
          // (`4008330661`). `9e5375efc` removed the write — and removed too
          // much with it, because the two halves are not alike. An ADDRESS
          // returned by `ownerOf` at the pinned safe head is not a guess
          // about anything; writing it can only replace a stale owner with
          // a verified one. `null` is the ambiguous half, and it alone is
          // the reason the classifier had to go.
          //
          // So: an answer is recorded, a non-answer changes nothing. That
          // asymmetry is the whole rule, and it needs no classifier — which
          // is why it survives where the three-answer version did not.
          // A side the chain named is recorded; a side it did not is left
          // exactly as it was — see `_verifiedHolderStatements`.
          const statements: D1PreparedStatement[] = [
            ..._verifiedHolderStatements(env, chainId, loanId, holders, fingerprint.updatedAt, readPosition(head)),
            // #2195 — and the same verified holders into participation
            // history, which the event path alone writes and the missed
            // window may have skipped. Same transaction, same rule: only a
            // side the chain named.
            ..._verifiedParticipantStatements(env, chainId, loanId, holders, Number(settled.timestamp), readPosition(head)),
          ];
          const rows = await planReconciledNotifications(
            env.DB,
            chainId,
            [{ loanId, to }],
            blockToNumber(head),
            Math.floor(Date.now() / 1000),
            holders,
          );
          // The notices self-gate on the compare-and-set having won; the
          // owner refresh above deliberately does NOT, for the same reason
          // the side-table deletes do not — a chain-verified holder is the
          // holder whoever closed the loan, while "we found this by
          // checking" is only true if this pass was the one that did
          // (#2190 r6 `4007588180`).
          statements.push(
            ...rows.map((r) =>
              notificationInsertStatement(env.DB, r, {
                chainId,
                loanId,
                status: to,
                updatedAt: fingerprint.updatedAt,
              }),
            ),
          );
          return statements;
        },
      },
      budget,
    );
  } catch (err) {
    failure = err;
    if (err instanceof ReconcilePartialError) report = err.report;
  }

  // Everything the pass noticed reaches the operator, whether it finished or
  // died on its cursor write.
  if (report) _reportReconcilePass(chainId, report);
  // THE SAME REPORT, REMEMBERED (#2212). Reporting tells the operator; this
  // tells the NEXT tick. The rotation examines one or three rows a turn, so
  // a row this pass could not settle is absent from every later report until
  // the rotation comes round again — and a surface reading only the current
  // report would go on acting on it as though it were confirmed.
  //
  // Fail-open, deliberately. This is a withholding mechanism: if it cannot
  // write, the correct outcome is the behaviour that existed before it — not
  // a failed tick. It is loud about failing, because a quarantine that
  // silently stops recording is a surface that silently resumes reminding.
  if (report) {
    // The WRITE only. The stale-report READ moved to the top of the pass
    // (#2213 r2 `4011776398`), which also settles r1's `4011674998`: the two
    // operations no longer share a catch because they no longer share a
    // place.
    const nowSec = Math.floor(Date.now() / 1000);
    // ASKED BEFORE BUILDING THE BATCH (#2213 r19 `4014677444`). The probe is
    // memoised per isolate and the close-out path already consults it, so this
    // costs nothing and removes a guaranteed failure: with migration 0049
    // DEFINITIVELY absent, this built a `DELETE` per settled row against a
    // table that does not exist, failed every pass, and then described the
    // consequences in terms of withholding — while the calendar lane was
    // simultaneously and correctly telling the operator that nothing was being
    // withheld, because there is nowhere to withhold anything. Two lanes
    // contradicting each other about the same table is worse than either being
    // silent.
    //
    // ONLY on `absent`. `unknown` still attempts, because this is a
    // fail-open withholding mechanism and a probe that could not answer is not
    // evidence the table is missing.
    const writeAvailability = await quarantineAvailability()(env.DB as never);
    if (writeAvailability !== 'absent') {
      try {
        const writes = quarantineStatements(
          env.DB,
          chainId,
          report,
          nowSec,
          quarantineAvailability().guardColumn() === true,
        );
        if (writes.length > 0) {
          const outcome = await env.DB.batch(writes);
          // The settle path releases held markers too, including on an id
          // that has come round again, and it did so silently (#2231 r7
          // `4035821181`). The batch already carries back which rows it
          // deleted; this only decides which of them are worth a line.
          discloseQuarantineReleases(chainId, outcome, nowSec);
        }
      } catch (err) {
        // THE MESSAGE NAMES WHAT WAS IN THE BATCH (#2213 r3 `4011960578`). One
        // batch carries two opposite operations — marks that START withholding
        // and releases that STOP it — so a fixed message describes the wrong
        // one half the time, and is nonsense on a batch that carried only
        // releases. Both counts come from the report the batch was built from.
        const marks = _unestablishedRows(report).length;
        const releases = settledRows(report).length;
        // THE RELEASE HALF CANNOT NAME A STATE IT NEVER READ (#2213 r20
        // `4014807959`). `settledRows` is every row this pass settled, not
        // every row that was marked: the overwhelming majority are ordinary
        // healthy loans whose `DELETE` was a no-op against a marker that was
        // never there. Saying they "stay withheld" asserts suppression for
        // rows nothing was ever suppressing — and the batch failed, so which
        // of them had markers is exactly what this pass does not know.
        //
        // r19 hedged this on the PROBE (`present` vs `unknown`) and left the
        // `present` branch confident, which was the wrong axis. Knowing the
        // table exists says nothing about whether THESE rows had rows in it.
        // What is true in every case is that their quarantine state could not
        // be updated, and a later pass reaches them — `releaseTerminalQuarantine`
        // keys on the row's own state rather than on remembering this failure.
        const effects = [
          marks > 0
            ? // THE BOUNDARY, not just the outcome (#2213 r21 `4015014122`).
              // "NOT withheld" was true of later ticks and false of this one.
              // This tick still hands the same ids to
              // `_sweepCalendarIfEstablished` through
              // `ReconcilePassOutcome.unestablishedLoanIds`, which holds them
              // back from memory and needs no write to have succeeded — the
              // belt-and-braces this failure is exactly why the code carries.
              // Saying they are unprotected NOW would send an operator
              // hunting for reminders that cannot have escaped yet, and would
              // understate the real risk, which starts quietly on the next
              // tick.
              `${marks} row(s) this pass could not settle are still withheld ` +
              `THIS tick from the report in memory, but nothing durable ` +
              `records them — so a later tick that does not re-examine them ` +
              `can remind about them, until a pass records them or settles them`
            : null,
          releases > 0
            ? `the quarantine state of ${releases} row(s) it settled could not be ` +
              `updated — any that were withheld stay withheld until a later ` +
              `pass releases them, and the rest were never withheld at all`
            : null,
        ].filter(Boolean);
        console.error(
          `[chainIndexer] quarantine WRITE failed for chain ${chainId} — ` +
            `${effects.join('; ')}`,
          redactedError(err),
        );
      }
    }
  }

  if (failure === null) {
    // The IDS, not just a count (#2190 r5 `4007500668`). The coarse
    // `loan.updated` key is not enough on its own: `scopeInvalidationRoots`
    // drops holder-scoped refetches when the frame's hint set is complete
    // and does not mention the loan — and a repaired loan is old, so it is
    // never in `allLogs`. The holders of the position just corrected would
    // have been precisely the ones whose refetch was scoped away.
    return {
      established: true,
      repairedLoanIds: _changedLoanIds(report!),
      unestablishedLoanIds: _unestablishedRows(report!),
    };
  }

  {
    const err = failure;
    // A repair failure must not wedge the scan that found nothing wrong;
    // the rotation returns to these rows.
    //
    // REPAIRS THAT ALREADY COMMITTED ARE STILL RETURNED (#2190 r6
    // `4007752788`). Per-row isolation covers a failing write, but the
    // cursor and lap-boundary writes come AFTER the loop and can throw too
    // — and by then the repaired rows have left the live set, so no retry
    // can rediscover them. Returning an empty set there would lose their
    // `loan.updated` frame permanently: the corrections would be in D1 and
    // announced to nobody.
    const partial = report ? _changedLoanIds(report) : [];
    // ONE VARIABLE WAS ANSWERING TWO QUESTIONS, and that is the seam this
    // block kept failing at — rounds 1, 4 and 5 of #2211 are all the same
    // mistake in different clothes. `partial.length` is about REPAIRS, and
    // it was being used to decide both what the operator hears and what the
    // caller is told. Those are independent:
    //
    //   - the operator hears about the FAILURE, always. It happened.
    //   - the caller is told what was ESTABLISHED, which is whatever the
    //     carried report says, repairs or no repairs.
    //
    // Keyed on repairs, a healthy chain whose pointer write keeps failing
    // produced NOTHING: no repairs, no row anomalies, so the reporter is
    // silent, and this branch swallowed the error (#2211 r5 `4011464228`).
    // The rotation re-examines the same one or three rows every tick, later
    // loans are never reached, and every surface reports health — the exact
    // silent stall this pass exists to end.
    console.error(
      partial.length > 0
        ? `[chainIndexer] reconcile chain ${chainId} failed AFTER repairing ` +
            `loan(s) ${partial.join(', ')} — those corrections stand and are ` +
            `broadcast; the rotation pointer may not have advanced`
        : `[chainIndexer] reconcile chain ${chainId} failed. If this is the ` +
            `cursor write, the rotation pointer did not advance: the same rows ` +
            `are re-examined every tick and later loans are never reached. ` +
            `Every tick = a stalled rotation, not a passing blip`,
      // THE CAUSE, not the wrapper. `ReconcilePartialError`'s own message
      // says how many rows it repaired — which the line above already says,
      // better — while the thing an operator has to act on is what actually
      // threw underneath it.
      err instanceof ReconcilePartialError ? err.cause : err,
    );
    // A CARRIED REPORT MEANS THE ROWS WERE CHECKED, REPAIRS OR NOT (#2211 r4
    // `4011404507`). `ReconcilePartialError` carries the whole report, so a
    // pass that examined only healthy rows and then failed its cursor write
    // has established exactly as much as one that examined them and wrote
    // its cursor. Keying this on `partial.length` instead treated the common
    // case — a healthy chain, nothing to repair — as if nothing had been
    // checked, so a recurring bookkeeping-write failure would have silenced
    // that chain's reminders for as long as it lasted.
    if (report) {
      return {
        established: true,
        repairedLoanIds: partial,
        unestablishedLoanIds: _unestablishedRows(report),
      };
    }
    // No report at all: the pass threw before producing one, so nothing
    // about the live set was established.
    return { established: false, reason: 'the reconciliation pass failed' };
  }
}

/**
 * ONE exit, so the count is reported on all of them (#2227 r1
 * `4033546273` / `4033546280`).
 *
 * The pass body below has more than a dozen returns — the identity abort, the
 * caught-up quiet path, the RPC-error rewind — and r1 found the reporting
 * attached to exactly one of them: the busy path. So the common tick, the one
 * an operator would look at to learn what a quiet pass costs, reported
 * nothing, and a throw reported nothing at all. Adding the field to each
 * return is the per-path patch that stops being true at the fourteenth
 * return; a wrapper that owns entry and exit cannot miss one, and `finally`
 * covers the throw for free.
 *
 * What it cannot cover is the platform killing the invocation mid-request —
 * nothing downstream runs then, which is exactly why the CEILING is announced
 * at the meter (`spendExternal` and its siblings) rather than here.
 */
export async function runChainIndexerForChain(
  rawEnv: Env,
  chain: ChainConfig,
  reconcileBudget: ReconcileOptions = RECONCILE_BUDGET_SHARED_TICK,
  budget: TickBudget = createBudget(`chain ${chain.id} pass`),
): Promise<ChainIndexerResult> {
  try {
    // THE SCHEMA GATE, ahead of every D1 write the pass makes (see
    // schemaGate.ts). Here rather than inside `runChainPass` because it is a
    // precondition of the whole pass — including the one-time backfills that
    // pass runs before its first return — and both ingest lanes (the DO alarm
    // and the legacy inline cron) reach the pass only through this wrapper.
    // Not retryable: the cursor stays where it is and the next tick asks again.
    const schema = await schemaGate.check(meterD1(rawEnv.DB, budget));
    if (schema.state !== 'current') {
      // eslint-disable-next-line no-console
      console.warn(schemaDeclineNotice(`chain ${chain.id} pass`, schema));
      return {
        ...emptyResult(schema.state === 'pending' ? 'schema-pending' : 'schema-unknown'),
        chainId: chain.id,
        invocationSpend: spent(budget),
      };
    }
    // DEPLOYMENT EPOCH (#1566, Codex #2545 r1–r4) — after the schema gate (the
    // record table is part of the schema) and before the pass touches
    // anything. A bundle naming a different, newer Diamond than the one this
    // chain's rows were indexed from is a new epoch: the chain's chain-scoped
    // rows are reset (cursor included, so the pass reseeds from
    // `deployBlock - 1`). Only the adopted epoch scans: a pass refused as a
    // stale build, or out-raced by a different Diamond, returns here —
    // declined like a schema decline, since no retry can change the bundle a
    // build carries — so a retired or losing Diamond never repopulates rows
    // or moves the shared cursor. Steady state is one SELECT.
    const deployBlock = BigInt(getDeployBlock(chain.id) ?? 0);
    const adoption = await adoptDeployment(meterD1(rawEnv.DB, budget), {
      chainId: chain.id,
      diamond: chain.diamond,
      deployBlock,
    });
    const adoptionLine = describeAdoption(chain.id, chain.diamond, deployBlock, adoption);
    if (adoptionLine !== null) console.warn(adoptionLine);
    if (!isAdoptedEpoch(adoption)) {
      return {
        ...emptyResult('epoch-not-adopted'),
        chainId: chain.id,
        invocationSpend: spent(budget),
      };
    }
    // A reset just deleted client-visible rows (offers, loans, activity,
    // notifications) in a batch of one query per chain-scoped table — most of
    // this invocation's 50-query D1 budget (Codex #2545 r5 P1). The scan does
    // NOT follow in the same invocation: this pass returns `epoch-reset`
    // carrying `epochReset`, the DO broadcasts the full invalidation on it
    // (its counters cannot say rows were deleted, Codex r4 P2) and, being
    // neither declined nor a failure, rearms a FRESH invocation whose full
    // budget scans the new Diamond from `deployBlock - 1`; the cron path's
    // next tick does the same.
    if (adoption.outcome === 'reset' || adoption.outcome === 'reset-resumed') {
      return {
        ...emptyResult('epoch-reset'),
        epochReset: true,
        chainId: chain.id,
        invocationSpend: spent(budget),
      };
    }
    const result = await runChainPass(rawEnv, chain, reconcileBudget, budget);
    return { ...result, invocationSpend: spent(budget) };
  } finally {
    // The NORMAL figure, on every tick. A number that is only logged when it
    // is already too late tells an operator nothing about the headroom they
    // have; this is what makes the constants re-tunable from evidence instead
    // of from argument.
    //
    // NOT the last word on the invocation, and it does not claim to be: the
    // ingest DO does more work after this returns, and reports again at its
    // own exit (#2227 r2 `4033723744`). `at` is in the line precisely so two
    // readings of one counter cannot be mistaken for a disagreement.
    reportSpend(budget, `chain ${chain.id} pass exit`);
  }
}

async function runChainPass(
  rawEnv: Env,
  chain: ChainConfig,
  reconcileBudget: ReconcileOptions,
  budget: TickBudget,
): Promise<ChainIndexerResult> {
  // EVERY REQUEST THIS PASS ISSUES IS COUNTED FROM HERE (#2221), and counted
  // BECAUSE OF WHAT IT GOES THROUGH rather than because someone remembered to
  // account for it.
  //
  // `env` shadows the parameter deliberately. The body below reaches D1 as
  // `env.DB` in over two hundred places and hands `env` to the reconciliation
  // pass, the reminder sweep and the quarantine helpers, which reach it the
  // same way; metering the env once here therefore covers all of them — the
  // binding and the HTTP sender both — including code written later that has
  // never heard of this budget. The
  // alternative — a decrement beside each call — is the shape the agent lane
  // uses at fifteen sites, and at this lane's scale it would rebuild the very
  // defect #2221 was filed for: an enumeration nothing verifies, which the
  // hundred-and-twentieth site escapes in silence.
  const env: Env = meterEnv(rawEnv, budget);
  const chainId = chain.id;
  const diamond = chain.diamond as Address;
  // THE PASS BOUNDARY for the quarantine-table probe (#2213 r28
  // `4016565774`). Every close-out in this pass, and the calendar sweep
  // (#2221), share one answer, so a backfill full of terminal events costs one `sqlite_master` read rather
  // than one per event — which during the deploy-before-migration window
  // (#2214) could spend the invocation's whole subrequest allowance on
  // identical probes and abort before the cursor advanced, freezing the very
  // rollout this guard exists to survive. Drawn HERE, at the top of a chain's
  // pass, rather than threaded through the fifteen close-out call sites: the
  // rule is one rule and belongs in one place, and threading it is how the
  // fourteenth site gets missed.
  quarantineAvailability().beginPass();
  // Each chain has its own deployBlock; resolved via getChainConfigs
  // → deployments.json. We re-look it up here because ChainConfig
  // intentionally exposes only the runtime essentials.
  const deployBlock = BigInt(getDeployBlock(chainId) ?? 0);

  // METERED AT EGRESS, not at the client's methods (#2227 r1 `4033546264`).
  // viem retries a failed request up to three more times INSIDE one method
  // call, so counting method calls undercounts by a factor of four in exactly
  // the condition that matters — a provider rate-limiting this pass. The
  // transport sends through a counted `fetch`, so each attempt is one request,
  // which is what the platform also thinks.
  const client = createChainClient(chain.rpc, env.fetchFn);
  // #2476 r15 — the ledger heal's own NON-RETRYING client (see runHealLanes).
  const healClient = createChainClient(chain.rpc, env.fetchFn, { retryCount: 0 });

  // One-time activity_events backfills, run BEFORE every return out of
  // this function — including the identity aborts just below (Codex
  // #1527 r1 P2; #1507 r2 P1 established the rule for the caught-up
  // return). Both replay only D1 history and touch no RPC, so an RPC
  // outage or a mis-pointed secret is no reason to keep their metrics
  // empty when the source data is already sitting in D1.
  //
  // One call site above every return is the load-bearing shape: I
  // duplicated these per-path once and got it wrong (the recycling one
  // sat inside a helper the quiet path never reached). The structural
  // guard in oneTimeBackfillReachability.test.ts pins this ordering.
  // Cheap after the first run — one flag SELECT each, ONCE PER PASS. The
  // per-block ledger writers below (`applyRewardLoopLedger`,
  // `applyRecycleDaySeries`) rely on this block as their precondition and no
  // longer repeat the checks per event block (#2835).
  //
  // The reported-cumulative projection is the third of them, and it was the
  // same mistake a second time (Codex #2836 r1): it was reachable only from
  // inside `applyRecycleDaySeries`, so the caught-up return never ran it, and
  // once the scan went block by block (#2221) neither did a window with no
  // events in it. A stale projection version then stayed stale, and the
  // runway metric stayed unavailable, until an unrelated event arrived.
  await ensureRewardLoopBackfill(env, chainId);
  await ensureRecycleSeriesBackfill(env, chainId);
  await ensureReportedCumulativeProjection(env, chainId);
  // #3677 — the wallet filter's participant index, for history ingested
  // before it existed.
  await ensureActivityParticipantsBackfill(env, chainId);

  // WHAT IS BEING WITHHELD IS SAID BEFORE ANY RPC-DEPENDENT RETURN
  // (#2213 r3 `4011960607`). Quarantined rows go on suppressing reminders
  // during an RPC outage — the outage is precisely when nothing is being
  // re-examined — so a reporter placed after the identity check is silent for
  // exactly as long as the condition lasts. It reads D1 only and needs no
  // chain at all, so there is no reason for it to sit behind a chain check.
  //
  // Round 2 moved it above the reconcile pass's own refusals and I called it
  // unconditional; it was unconditional within that function. This is the
  // same claim tested one level up, which is where it should have been
  // tested the first time.
  await _reportQuarantineForChain(env, chainId);

  // #1415 — identity before any chain read: a wrong-network RPC must
  // fail LOUDLY here, not silently as "caught up" below. A transport
  // failure on the probe aborts too (retryable) — an UNVERIFIED
  // endpoint must never advance the cursor (Codex #1527 r1 P1).
  const identity = await verifyRpcChainIdentity(client, chainId, chain.rpc);
  if (!identity.ok) {
    return emptyResult(
      identity.reason === 'mismatch' ? 'rpc-chain-mismatch' : 'rpc-error',
    );
  }

  // Use the safe-tag head, NOT latest. Caching events from the unsafe
  // tip would mean a 1- to 32-block reorg could remove a block whose
  // OfferAccepted / LoanInitiated we already wrote to D1, and the next
  // cron run (resuming from `cursor + 1`) would skip the reorged
  // block, leaving the stale row in D1 forever. Reading at the safe
  // head keeps the cursor reorg-proof — by the time a block is
  // safe-tagged its reorg horizon is past. Falls back to
  // `latest - SAFE_FALLBACK_BUFFER` when the settled read does not answer —
  // an old node or a private RPC that lacks the tag, and equally a timeout
  // from one that has it, since the catch cannot tell those apart.
  //
  // THE FALLBACK IS NOT SAFE FOR THE SCAN EITHER, SO THE SCAN DOES NOT
  // ADVANCE ON IT (#2201). The cursor advances monotonically from
  // `lastBlock + 1`, exactly as the paragraph above says, so a block
  // scanned on a guess and then reorganised out is never revisited and its
  // rows stay wrong for good. So a tick whose settled read did not answer
  // HOLDS: it scans nothing, leaves the cursor where it is, and does only
  // the clock-driven work in its own branch below, reading nothing from the
  // chain and refreshing no freshness stamp. That is the correctness-over-liveness choice, made
  // here rather than inherited from a `catch`: a provider that never
  // answers `safe` never indexes that chain, and says so every tick (and
  // the cursor's age on `/health/ingest` grows), rather than indexing it on
  // a guess. Every chain this platform scans answers the tag (checked
  // 2026-10-22), so in practice the hold is a timeout lasting one tick.
  const settledHead = await resolveSettledHead(client);
  const head = settledHead.block;

  // Resume cursor: last block we successfully processed. On first
  // run, start from deployBlock — but cap the per-tick work at
  // SCAN_LOOKBACK_BLOCKS so a cold start doesn't blow the worker's
  // CPU budget. Subsequent ticks make progress on the backfill until
  // they catch up to `head`.
  // #3411 — the reorg guard's anchor is read in the same query, so the guard
  // costs no D1 query of its own on a steady pass.
  const cursorRow = await env.DB.prepare(
    `SELECT c.last_block, a.block_number AS anchor_block, a.block_hash AS anchor_hash
       FROM indexer_cursor c
       LEFT JOIN indexer_chain_anchor a ON a.chain_id = c.chain_id
      WHERE c.chain_id = ? AND c.kind = ?`,
  )
    .bind(chainId, CURSOR_KIND)
    .first<{ last_block: number; anchor_block: number | null; anchor_hash: string | null }>();
  const lastBlock = cursorRow ? BigInt(cursorRow.last_block) : deployBlock - 1n;
  const anchor =
    cursorRow && cursorRow.anchor_block !== null && cursorRow.anchor_hash !== null
      ? { block: BigInt(cursorRow.anchor_block), hash: cursorRow.anchor_hash }
      : null;
  const scanFrom = lastBlock + 1n;

  // #3882 — seed the rental table from the rental events already recorded
  // below the cursor (rentalRights.ts), one bounded step a pass, and only
  // when the step and the scan's tail both fit this invocation's budget.
  // Blocks above the cursor are the scan's. Until the last step writes the
  // mark the rental reads answer 503; a failed step is retried from the
  // progress the last good one recorded (Codex #3908 r2).
  //
  // #3945 — every seed's marks are read in ONE query (`readSeedMarks`), and a
  // seed whose mark is present is not called: a seeded chain pays one query
  // here per pass, not one per seed. A failed read leaves `seedMarks`
  // undefined and each seed reads its own marks, as before.
  let seedMarks: SeedMark[] | undefined;
  try {
    if (affords(budget, plus({ external: 0, d1Queries: 1 }, SCAN_TAIL_RESERVE))) {
      seedMarks = await readSeedMarks(env.DB, chainId, SEED_MARK_KINDS);
    }
  } catch (err) {
    console.warn(`[chainIndexer] chain ${chainId}: seed marks could not be read`, redactedError(err));
  }
  const seeded = (kind: string) => seedMarks?.some((m) => m.kind === kind) === true;
  try {
    if (!seeded(RENTAL_SEED_CURSOR_KIND) && affords(budget, plus(RENTAL_SEED_PASS_COST, SCAN_TAIL_RESERVE))) {
      await seedRentalRights(env.DB, chainId, Number(lastBlock), Math.floor(Date.now() / 1000), seedMarks);
    }
  } catch (err) {
    console.warn(`[chainIndexer] chain ${chainId}: rental seed failed`, redactedError(err));
  }
  // #4147 — the same bounded seed for the Auto-lend book (autoLendBook.ts):
  // until its mark is written the book's reads say it is not ready.
  try {
    if (!seeded(BOOK_SEED_CURSOR_KIND) && affords(budget, plus(BOOK_SEED_PASS_COST, SCAN_TAIL_RESERVE))) {
      await seedAutoLendBook(env.DB, chainId, Number(lastBlock), Math.floor(Date.now() / 1000), seedMarks);
    }
  } catch (err) {
    console.warn(`[chainIndexer] chain ${chainId}: Auto-lend book seed failed`, redactedError(err));
  }
  // The record of each account's vault (userVaults.ts), against which every
  // vault-emitted log is checked, is seeded from the `UserVaultCreated` rows
  // below the cursor by the same kind of bounded step, but only when the scan
  // reaches a block carrying a vault event (`scanBlock` below): a chain whose
  // windows carry none pays nothing for it. Its mark is read above with the
  // others.
  let vaultRecordComplete = seeded(USER_VAULT_SEED_CURSOR_KIND);
  const vaultSeedMarks = seedMarks;

  // #2201 — no settled head: hold the scan (see above). Said every tick,
  // with the provider's own bounded reason, because a hold that repeats is a
  // chain that is not being indexed.
  const heldOnGuess = !settledHead.settled;
  if (heldOnGuess) {
    console.warn(
      `[chainIndexer] chain ${chainId}: no settled block could be read ` +
        `(${settledHead.fallbackReason ?? 'no reason given'}); holding the scan ` +
        `at cursor ${lastBlock} instead of scanning to a guessed head ` +
        `(latest - ${SAFE_FALLBACK_BUFFER})`,
    );
  }
  // #2636 r6 — A HELD TICK DOES ONLY CLOCK WORK, in its own branch rather
  // than as a guarded pass through the caught-up one. Every other step there
  // either reads the chain or stamps something a reader takes as "current"
  // (the notified watermark, the ingest time, the protocol-config snapshot's
  // `updated_at`), and guarding them one at a time is how each new one would
  // be missed. Here nothing is read from the chain and nothing claims
  // freshness: the stored records, and every stamp of their currency, stand
  // where the last settled tick left them and age, which is what a reader
  // must see. The one step kept is the market-summary sweep, which removes
  // markets whose only order expired BY CLOCK.
  if (heldOnGuess) {
    // #3733 — the head is unknown this tick, and is recorded as unknown
    // (replayState.ts), so no lag is stated from an older reading.
    await recordChainHead(env.DB, { chainId, safeHead: null });
    await sweepMarketSummaries(env, chainId, Math.floor(Date.now() / 1000));
    return {
      ...emptyResult('settled-head-unavailable'),
      chainId,
      scannedFrom: scanFrom,
      scannedTo: scanFrom - 1n,
      // No settled head was learned, so none is reported: a guessed head
      // would read as a backlog. The hold is retried within the alarm's
      // bounded attempts like an RPC error (`isRetryableScanSkip`).
      headBlock: undefined,
    };
  }

  // #3411 — THE REORG GUARD, on every settled pass before anything is read or
  // written against this head (see reorgGuard.ts).
  //
  // First, the anchor this pass will record if it advances: the top of the
  // window it is about to scan, with that block's hash, read NOW, before the
  // check and before any log (Codex #3528 r1 P2). A hash fetched after the
  // rows could come from a fork that landed mid-pass and retire the old
  // anchor without anyone noticing; read first, any replacement after this
  // point shows up either in the check below or in the next pass's.
  const anchorWindowTo = scanFrom > head ? null : scanWindowEnd(scanFrom, head);
  let nextAnchor: { block: bigint; hash: string } | null = null;
  if (anchorWindowTo !== null) {
    const candidate = await readAnchorCandidate({
      client,
      windowTo: anchorWindowTo,
      head,
      headHash: settledHead.hash,
      describe: describeFailure,
    });
    if ('reason' in candidate) {
      return holdForReorgCheck(env, chainId, scanFrom, lastBlock, `block ${anchorWindowTo}'s hash could not be read (${candidate.reason})`);
    }
    nextAnchor = candidate.anchor;
  }

  // Then the check. The anchor is the top of the window the last advancing
  // pass scanned and its hash; a changed hash means the chain replaced a
  // block this indexer already wrote rows from, which the cursor would never
  // revisit. A replaced anchor requests a rebuild of the chain's rows
  // (finished by the next pass with its own budget) and this pass writes
  // nothing more. An anchor that cannot be read consistently holds the pass
  // like an unsettled head: rows are not built on a provider that cannot
  // answer for a block at or below its own safe head.
  const anchorCheck = await checkChainAnchor(client, anchor, head, describeFailure);
  if (anchorCheck.state === 'replaced') {
    console.error(describeReplacedAnchor(chainId, anchorCheck));
    const requested = await requestChainRebuild(env.DB, { chainId, diamond: chain.diamond });
    if (!requested) {
      console.warn(
        `[reorgGuard] chain ${chainId}: the rebuild was not newly requested (one is already pending, ` +
          `or the adopted Diamond changed); the next pass's epoch check settles it`,
      );
    }
    return {
      ...emptyResult('reorg-rebuild-requested'),
      chainId,
      scannedFrom: scanFrom,
      scannedTo: scanFrom - 1n,
      headBlock: undefined,
      reorgRebuildRequested: true,
    };
  }
  if (anchorCheck.state === 'unreadable') {
    return holdForReorgCheck(
      env,
      chainId,
      scanFrom,
      lastBlock,
      `anchor block ${anchorCheck.anchor.block} could not be read consistently (${anchorCheck.reason})`,
    );
  }
  // An anchor above this head (a lagging replica) cannot be checked, so the
  // pass scans nothing below it: rows read from a head that has not reached a
  // block the indexer already vouched for are not built on.
  if (anchorCheck.state === 'above-head' && anchorWindowTo !== null) {
    return holdForReorgCheck(
      env,
      chainId,
      scanFrom,
      lastBlock,
      `the settled head ${head} is below the anchor block ${anchorCheck.anchor.block}`,
    );
  }
  // A caught-up cursor with no anchor (a chain scanned before the guard
  // existed, or a quiet one that has not advanced since) is anchored where it
  // stands, once, so the check covers it from here on. Fail-open: an unread
  // hash leaves the chain unanchored and the next pass tries again. A pass
  // that scans records its window's anchor instead.
  if (anchorCheck.state === 'none' && cursorRow && anchorWindowTo === null && lastBlock <= head) {
    await bootstrapChainAnchor(env.DB, client, chainId, lastBlock, describeFailure);
  }

  if (scanFrom > head) {
    // #3733 — record the safe head, which ends a replay whose cursor has
    // reached it (replayState.ts).
    await recordChainHead(env.DB, { chainId, safeHead: head });
    // #1415 second guard: a head MATERIALLY below our own cursor is
    // never healthy on these chains (the safe-tag reorg horizon is far
    // smaller) — likelier a lagging replica or a mis-pointed RPC that
    // passed the identity probe. Loud once per pass; the pass still
    // no-ops below (there is nothing safe to scan against that head).
    if (lastBlock - head > HEAD_BEHIND_CURSOR_WARN) {
      console.warn(
        `[chainIndexer] chain ${chainId}: RPC head ${head} is ` +
          `${lastBlock - head} blocks BELOW the stored cursor ${lastBlock} ` +
          `— stale or mis-pointed RPC; treating as caught-up but flagging`,
      );
    }
    // Caught up — no new blocks. Still sweep market_summary (Codex
    // #1288 r4): a market whose only order expired purely BY CLOCK has
    // no on-chain event and no new block, so gating its removal on new
    // blocks would strand it on a quiet chain (or during a safe-head
    // stall) until the next real block. The expiry-window legs make
    // this a bounded index scan even when nothing expired.
    await sweepMarketSummaries(env, chainId, Math.floor(Date.now() / 1000));
    // #1213 PR 2 (Codex #1298 r4) — keep the config snapshot current on
    // quiet ticks too, BEFORE the calendar sweep derives grace windows
    // from it. A deploy landing on an already-caught-up chain sees no
    // scanned tick, so without this the pre-0039 NULL grace column (or
    // a 6h-stale row) would never heal until a new block arrives — and
    // the sweep would mint non-retractable grace reminders off the
    // default schedule on a chain whose governance buckets differ.
    // Internally gated (event/backstop/unpopulated-column checks), so a
    // quiet tick with a fresh row costs one D1 row read and no RPC.
    await maybeRefreshProtocolConfig({
      env,
      chainId,
      client,
      diamond,
      scannedEventNames: [],
      blockNumber: lastBlock,
      headBlock: head,
    });
    // #3525 — the sequencer outage window, once per pass: no event announces
    // it, so it cannot ride the event-gated refresh above.
    await refreshOutageWindow({ env, chainId, client, diamond, headBlock: head });
    // #1213 PR 2 (Codex #1298 r1) — the calendar sweep is TIME-driven
    // for the same reason: a loan enters its T-7d/T-1d/grace window by
    // clock alone, with no new block or log. This caught-up path is
    // also the CONSISTENT one (D1 reflects everything up to the safe
    // head), so the sweep always runs here; rows stamp the cursor's
    // caught-up position.
    // #2190 r2 `4005986356` — the repair runs on THIS path too, and it is
    // the path that matters most. A chain producing no new safe block
    // returns here every tick, so wiring the pass only into the scanned
    // tail meant the rotation never turned on a quiet chain — which is
    // exactly what the chain carrying #2101's three ghost loans is. The
    // pass as first placed might never have fired for the case that
    // motivated it.
    //
    // PINNED TO `head`, NOT `lastBlock`, and the difference is not
    // cosmetic (#2190 r4 `4007262512`). I wrote `lastBlock` reasoning that
    // `scanFrom > head` means the cursor has reached the safe head — but it
    // means `lastBlock >= head`, and the branch is ALSO the one the
    // `HEAD_BEHIND_CURSOR_WARN` case above lands in, where a lagging or
    // mis-pointed replica reports a head BELOW our cursor. Passing
    // `lastBlock` there asks the repair to trust a block above the
    // currently resolved safe head, which is exactly the unpinned read this
    // whole pass was restructured to avoid: a terminal at that height can
    // still be reorged away, and the live→terminal write is irreversible
    // because the rotation only ever selects live rows.
    //
    // `head` is the resolved safe head on both paths. In the ordinary quiet
    // case the two are equal and nothing changes.
    //
    // A REGRESSED HEAD SKIPS THE PASS ENTIRELY rather than reading at the
    // older block (#2190 r8 `4008583627`). Pinning the status read to `head`
    // (`9b29d525f`) fixed the direction that could invent a terminal, and
    // left a second one: `head` also drives WHO the notice goes to and where
    // the row sorts in the feed. With `lastBlock > head`, D1 already reflects
    // ownership transfers and claim burns processed through the cursor, so a
    // terminal predating `head` could be repaired correctly and its one
    // notice addressed to the holder as of the older block — the exact harm
    // `4007360368` established, reintroduced by the clock rather than by the
    // column. The two reads must agree on a block, and only `head` is safe
    // for the status, so when the cursor is ahead of it there is no block
    // that satisfies both. A regression is transient; the next tick with a
    // recovered head does the work, and the rotation loses nothing but a
    // turn.
    //
    // AND IT SAYS SO WHEN IT SKIPS. A silent skip is the failure this whole
    // pass exists to end, pointed at the pass itself: a provider swapped for
    // one whose safe head persistently trails our cursor would disable
    // reconciliation on that chain indefinitely, with every tick reporting
    // health. One transient regression is noise, so this is `warn` and names
    // both blocks — an operator seeing it every tick is seeing a stuck
    // provider, not a passing cloud.
    // No branch here any more (#2211 r2 `4011201404`). The cursor-vs-head
    // test used to live at this call site, which meant a guessed head below
    // the cursor never reached the pass and the operator was told the RPC
    // head had regressed when no settled block could be read at all. The
    // pass takes both facts and decides, in one order.
    const quietOutcome: ReconcilePassOutcome = await _runLoanReconcilePass({
      env,
      chain,
      chainId,
      diamond,
      head: settledHead,
      readThrough: lastBlock,
      budget: reconcileBudget,
      tickBudget: budget,
    });
    const quietReconciledIds = quietOutcome.established ? quietOutcome.repairedLoanIds : [];
    const quietCal = await _sweepCalendarIfEstablished(
      env,
      chainId,
      Math.floor(Date.now() / 1000),
      blockToNumber(lastBlock),
      quietOutcome,
      Number(settledHead.timestamp),
    );
    // #2201 / #2636 r5 — A HELD TICK REFRESHES NO FRESHNESS SIGNAL. Both
    // stamps below tell a reader "the records are current": the keeper reads
    // a recently refreshed notified watermark beside an unchanged cursor as
    // proof that D1 ownership is up to date, and the ingest time is a
    // recorded-before moment. While the scan is held the chain moves on and
    // the records do not, so neither may be refreshed; both stand where the
    // last settled tick left them and age, which is what a reader must see.
    // #1213 PR 2b (Codex #1300 r1) — the caught-up quiet tick is a
    // valid "notifications complete through lastBlock" point too — once any
    // gap a failed insert left below it has been replayed (#2489 r3). (A
    // held tick never reaches here: see the branch above.)
    await stampNotifiedWatermark(env, chainId, lastBlock, null, false);
    // #1349 M5 (loop closure) — every block up to `head` is ingested
    // when `lastBlock >= head`, so the head's time is a true
    // recorded-before moment, even when the head regressed below the cursor.
    if (lastBlock >= head) {
      await _stampIngestedBeforeTime(env, chainId, settledHead.timestamp);
    }
    // #2382 r6 — a caught-up tick heals too, or a backlog the scanning ticks
    // did not finish (or a soft-stopped heal) would wait for the next new
    // block. Pinned to the cursor: every event up to it is processed.
    // #2476 r11 — the ledger heal reads the chain AT the cursor, so it needs
    // that block to be settled, not merely some settled head below it (the
    // reconciliation pass refuses the same `lastBlock > settledHead.block`).
    // #3411 part 2 — every block up to the cursor is final and recorded, so the
    // blocks above it are what is pending. Before the heal lanes, which spend
    // what is left of the budget by design.
    const quietPendingChanged = await refreshPendingLane(env, client, chainId, diamond, lastBlock, budget);
    // The vault events of ranges a provider refused, before the histories: an
    // account's own protection alerts wait on them.
    const quietLate = await healVaultEventGapStep(env, budget, chainId, client, lastBlock, vaultRecordComplete, vaultSeedMarks);
    // #3921 — the settings history's values, after the pending lane (which
    // users read) and before the heal lanes (which take what is left).
    await fillSettingsHistoryStep(env, budget, chainId, client, diamond, lastBlock);
    await fillStatementPricesStep(env, budget, chainId, client, diamond, lastBlock);
    const quietHeal = await runHealLanes(
      client,
      diamond,
      chainId,
      env,
      budget,
      lastBlock,
      settledHead.settled && lastBlock <= settledHead.block,
      healClient,
    );
    // (Both one-time backfills already ran above, before this branch.)
    return {
      pendingChanged: quietPendingChanged,
      scannedFrom: scanFrom,
      scannedTo: scanFrom - 1n,
      newOffers: 0,
      statusUpdates: 0,
      detailRefreshes: quietHeal.detailRefreshes,
      newLoans: 0,
      // #2476 r4 — a ledger-settled loan IS a status change, just late.
      loanStatusUpdates: quietHeal.ledgerSettledLoanIds.length,
      loanDetailRefreshes: quietHeal.loanDetailRefreshes,
      // Vault events of an earlier range, read on this tick.
      activityEvents: quietLate.events,
      // #1213 PR 2 (Codex #1298 r3) — a reminder minted on this quiet
      // tick must still reach the bell promptly: the count maps to the
      // `notification.created` push key, and the reminded loan ids ride
      // the hints so client relevance scoping keeps the refetch on the
      // wallets that hold those loans.
      calendarNotifications: quietCal.inserted + quietLate.notifications,
      // #2101 — a quiet tick that repaired a ghost has changed loan state
      // with no event behind it, so it must broadcast like any other loan
      // change. This path used to return a hard-coded zero result, which is
      // what made the repair invisible to subscribed clients here.
      reconciledLoans: quietReconciledIds.length,
      // The repaired ids ride the hints for the same reason the calendar
      // ids do: without them the frame looks irrelevant to the holders of
      // the very position that changed, and their scoped refetch is dropped.
      // A repair additionally TRUNCATES the set — see the scanned path's
      // note: a refreshed owner is a holder whose cache cannot contain this
      // old loan, so only a coarse frame reaches them (#2190 r6).
      // A ledger-settled loan rides them the same way, truncated too: like a
      // repair it is an OLD loan whose holders the frame cannot enumerate.
      hints:
        quietCal.inserted > 0 ||
        quietReconciledIds.length > 0 ||
        quietHeal.ledgerSettledLoanIds.length > 0 ||
        quietLate.events > 0
          ? mergeHintLoanIds(
              // Late vault events name no position, so their set is truncated.
              quietReconciledIds.length > 0 || quietHeal.ledgerSettledLoanIds.length > 0 || quietLate.events > 0
                ? { ...emptyHints(), truncated: true }
                : emptyHints(),
              [...quietCal.loanIds, ...quietReconciledIds, ...quietHeal.ledgerSettledLoanIds],
            )
          : undefined,
      headBlock: head,
      skipped: 'caught-up',
    };
  }
  // The window this pass reads logs for (the one the anchor candidate above
  // tops). How far it then PROCESSES them is decided per block below (#2221),
  // so the cursor is `scanTo`, not this.
  const windowTo = scanWindowEnd(scanFrom, head);

  // Single chunked scan across the full event allow-list. Public RPCs
  // (Alchemy free tier, publicnode) reject ranges > 10k blocks, so we
  // page through MAX_RANGE_PER_CALL at a time.
  const allLogs: DecodedLog[] = [];
  // The events a protected account's own vault emits, read by topic and
  // decoded here, checked block by block below (vaultEventScan.ts).
  const vaultLogs: VaultEventLog[] = [];
  let vaultScanRefusedThrough: bigint | null = null;
  const vaultRefused: BlockRange[] = [];
  // #3921 — every log of every platform contract on the network, decoded or
  // not, for the event history (`stateHistory.ts`). The handlers still see
  // only the Diamond's and the position token's logs (`allLogs`).
  const historyLogs: RawLog[] = [];
  const scannedSet = new Set(scannedAddresses(diamond).map((a) => a.toLowerCase()));
  const historyAddrs = historyAddresses(chainId, [...scannedSet]);
  let cursor = scanFrom;
  while (cursor <= windowTo) {
    const chunkEnd =
      cursor + MAX_RANGE_PER_CALL - 1n > windowTo
        ? windowTo
        : cursor + MAX_RANGE_PER_CALL - 1n;
    try {
      // Plain address-filtered `eth_getLogs` (no topic filter), then
      // decode each log against EVENT_ABI ourselves. NOT
      // `getContractEvents({ abi: EVENT_ABI })` — that builds a topic0
      // OR-filter of every event in the ABI (~80 of them now that
      // EVENT_ABI is derived from the full Diamond ABI), and several
      // RPC providers reject `eth_getLogs` filters with that many
      // OR'd topics → the call errors → the cron bails on the same
      // window forever → Cloudflare backs the cron off entirely. An
      // unfiltered address query has no such limit; we decode + filter
      // client-side instead. Logs whose topic0 isn't in EVENT_ABI
      // (config-facet events, ERC-721 Approval, etc.) throw on decode
      // and are skipped.
      const rawLogs = await client.getLogs({
        // #3205: plus the chain's PositionNFT, whose `Transfer` events
        // keep the holder columns current. #3921: plus every other
        // platform contract, for the event history only.
        address: historyAddrs,
        fromBlock: cursor,
        toBlock: chunkEnd,
      });
      allLogs.push(...decodeScannedLogs(rawLogs.filter((l) => scannedSet.has(l.address.toLowerCase()))));
      historyLogs.push(...(rawLogs as unknown as RawLog[]));
    } catch (err) {
      console.error(
        `[chainIndexer] getLogs ${cursor}-${chunkEnd} failed`,
        redactedError(err),
      );
      // Don't advance the cursor on partial failure — the next tick
      // retries from the same `scanFrom`. Bail early so we don't
      // skip blocks.
      return {
        scannedFrom: scanFrom,
        scannedTo: cursor - 1n,
        newOffers: 0,
        statusUpdates: 0,
        detailRefreshes: 0,
        newLoans: 0,
        loanStatusUpdates: 0,
        loanDetailRefreshes: 0,
        activityEvents: 0,
        headBlock: head,
        skipped: 'rpc-error',
      };
    }
    // The vault-emitted events (#3719, VLT-600/602/641/420), read by topic
    // with no address filter. Unchecked here: each block's logs are checked
    // against the factory's record before anything is written. A refusal
    // never fails the pass: the range is written down with the cursor that
    // passes it, and read again by a later pass (`vaultEventGaps.ts`).
    const vault = await scanVaultEventLogs(client, chainId, cursor, chunkEnd);
    vaultLogs.push(...vault.logs);
    if (vault.refused) {
      vaultScanRefusedThrough = chunkEnd;
      vaultRefused.push({ from: cursor, to: chunkEnd });
    }
    cursor = chunkEnd + 1n;
  }

  // ── Per-domain dispatch, ONE BLOCK AT A TIME (#2221) ────────────
  //
  // The scan's own work used to be the one part of this pass nothing bounded:
  // every handler ran over the whole window, and a window busy enough to need
  // more requests than one invocation allows was aborted before the cursor
  // write — and then re-read, in full, by every following tick. That is a
  // frozen chain, and it would freeze on exactly the busiest day.
  //
  // Now the window is processed block by block, in chain order, and every
  // block after the first runs under a held-back floor (`holdBack`): a request
  // that would eat into what the end of the pass needs is refused before it is
  // sent, and so is every request after it. The block in which that happens is
  // not finished. The cursor is recorded just below it, and the next invocation
  // — the ingest DO rearms at once while `scannedTo` is short of its target —
  // starts there with a fresh allowance and processes that block again in
  // full, which every handler already supports (a pass that throws mid-window
  // replays the whole window today).
  //
  // WHAT AN UNFINISHED BLOCK ALREADY WROTE STAYS WRITTEN (Codex #2836 r1).
  // Its writes are not staged: like every write a pass makes, each is visible
  // as soon as it lands, so between this pass and the next a reader can see
  // part of that block's effects, which the next pass completes. That is the
  // state a reader sees during ANY pass, which writes one statement at a time
  // across its window, so the block boundary adds no new kind of partial
  // view; it only bounds how long one lasts. What the boundary does keep
  // whole is everything that acts on the scan rather than reads the tables:
  // the cursor, the notifications and the live-update hints count only
  // finished blocks. Staging a block's writes would need every handler to
  // give up reading its own earlier writes in the same block.
  //
  // THE FIRST BLOCK HAS NO FLOOR. A floor on it could only ever refuse the
  // one block a pass must finish to make progress, so a block heavier than a
  // whole allowance would hold the chain at that block forever, by our own
  // refusal. Without a floor it runs on what the invocation has; the meter
  // announces any crossing as before, and if the platform does end the
  // invocation there, nothing is lost that the refusal would have saved.
  //
  // A block is the unit because it is the smallest one the cursor can record,
  // and because it keeps together what the handlers expect to see together:
  // the events of one transaction (a `LoanInitiated` and its
  // `LoanInitiatedDetails` companion, an accept and its loan) are always in
  // one block. Across blocks the handlers now run in chain order rather than
  // handler by handler over the window, which is the order they were written
  // to assume.
  //
  // Block timestamps are read one per block, as they always were (never one
  // per log: a single LoanInitiated tx can carry 3+ events in the same block).
  //
  // #2757 — a block whose time cannot be read is NOT processed. Until #2757 a
  // failed read stamped the indexer's wall clock in its place, and every
  // handler then had to know that this one value was invented: the loan
  // insert did not, and wrote it as the loan's start and last-settled time on
  // a row nothing later healed. Now the block stops the scan before any
  // handler sees it (`BlockTimeUnavailable`, caught in the block loop below),
  // the cursor records the block below it, and the pass reports an RPC error
  // so the ingest loop retries. Every time a handler reads is chain time.
  const blockTimestamps = new Map<bigint, number>();

  const scanBlock = async (
    blockNumber: bigint,
    logs: DecodedLog[],
    raw: readonly RawLog[],
    vault: readonly VaultEventLog[],
  ) => {
    // A block carrying a vault-emitted log is checked against the record of
    // each account's vault, so it waits, untouched, until that record is
    // complete below the cursor: one bounded seed step here, when this pass
    // affords it and the scan's tail. A step that does not finish the seed
    // (or is not afforded, or fails) stops the scan before this block; the
    // next pass continues the seed from its recorded progress. Every block
    // above the cursor that this pass finished recorded its own vaults.
    if (vault.length > 0 && !vaultRecordComplete) {
      try {
        if (affords(budget, plus(USER_VAULT_SEED_PASS_COST, SCAN_TAIL_RESERVE))) {
          const step = await seedUserVaults(env.DB, chainId, Number(lastBlock), Math.floor(Date.now() / 1000), vaultSeedMarks);
          vaultRecordComplete = step.state !== 'progress';
        }
      } catch (err) {
        console.warn(`[chainIndexer] chain ${chainId}: vault record seed failed`, redactedError(err));
      }
      if (!vaultRecordComplete) throw new VaultRecordIncomplete(blockNumber);
    }
    try {
      const block = await client.getBlock({ blockNumber });
      blockTimestamps.set(blockNumber, Number(block.timestamp));
    } catch (err) {
      // A REFUSED read is the budget stop, handled as one below.
      if (isRefusing(budget)) throw err;
      throw new BlockTimeUnavailable(blockNumber, err);
    }
    // #3921 — the block's event, settings and facet history, in one batch of
    // its own before the handlers, so the block is recorded whole or not at
    // all. A block the budget stops after this is recorded again by the next
    // pass, which changes nothing: every statement is keyed, INSERT OR IGNORE.
    const history = historyStatements({
      db: env.DB,
      chainId,
      diamond,
      blockAt: blockTimestamps.get(blockNumber)!,
      logs: raw,
      isSettingsEvent: isSettingsHistoryEvent,
    });
    if (history.length > 0) await env.DB.batch(history as D1PreparedStatement[]);
    // A block that carries only other platform contracts' logs runs no
    // handler: none of them reads those contracts.
    const done = logs.length > 0 ? await handleBlock(blockNumber, logs) : EMPTY_BLOCK_RESULT;
    // The vault-emitted logs, after the handlers so a vault the factory
    // created in this block is recorded first (`recordUserVaults` in
    // handleBlock). Kept only when the emitter is the account's recorded
    // vault, created earlier in the chain than the log; the rest are counted,
    // never written. One D1 read for the block's accounts, no chain read.
    let vaultKept: VaultEventLog[] = [];
    let vaultRejected = 0;
    let vaultActivity = 0;
    if (vault.length > 0) {
      const record = await readUserVaults(env.DB, chainId, vault.map((l) => l.account));
      const checked = checkVaultEmitters(vault, record);
      vaultKept = checked.kept;
      vaultRejected = checked.rejected;
      if (vaultKept.length > 0) {
        vaultActivity = await recordActivityEvents(vaultKept, env, chainId, blockTimestamps, { vaultEmitted: true });
      }
    }
    // #4103 — the pending price rows of the block's money events, after the
    // handlers so a loan's stored opening names its assets. Keyed, so a block
    // recorded again changes nothing; read later by `fillStatementPricesStep`.
    if (logs.length > 0) {
      await recordBlockPrices({
        db: env.DB,
        chainId,
        blockNumber: Number(blockNumber),
        blockAt: blockTimestamps.get(blockNumber)!,
        logs,
      });
    }
    return { ...done, activity: done.activity + vaultActivity, vaultKept, vaultRejected };
  };

  const handleBlock = async (blockNumber: bigint, logs: DecodedLog[]) => {
    // The record of each account's vault, from the Diamond's own
    // `UserVaultCreated` (userVaults.ts), before anything in this block is
    // checked against it. Keyed, so a block recorded again changes nothing.
    await recordUserVaults(env.DB, chainId, logs);

    const offer = await processOfferLogs(
      logs,
      env,
      chainId,
      blockTimestamps,
      client,
      diamond,
    );
    const loan = await processLoanLogs(
      logs,
      env,
      chainId,
      blockTimestamps,
      client,
      diamond,
    );
    // #2337 — the independent check on every loan-status announcement in
    // this block: records any move the status diagram does not allow, for
    // /health/ingest and the ingest probe. Its own tables only; it never
    // corrects the `loans` projection above, because healing is exactly what
    // would hide the drift it reports. See loanLifecycleGuard.ts.
    await recordLoanLifecycle(env.DB, chainId, logs, blockTimestamps);
    // #3734 — the Terms record: publications, announcements, withdrawals,
    // comings-into-force and each wallet's acceptances. Its own two tables
    // only; the book's marks are folded from them at read time.
    await recordTermsLogs(env.DB, chainId, logs, blockTimestamps);
    // #3978 — the per-asset pause record: each pause, attached notice and
    // lift with its ground and notice hash. Its own table only.
    await recordAssetPauseLogs(env.DB, chainId, logs, blockTimestamps);
    // #3744 — offer amounts kept for an offer token's holder, their
    // collections, and the holder as the token moves. Its own table only.
    await recordOfferRefundHolds(env.DB, chainId, logs, blockTimestamps);
    // #3882 — the rental rights table, folded from VaultRentalUpdated alone.
    // Its own table only; a later update replaces a row, an older one never.
    await recordRentalRights(env.DB, chainId, logs, Math.floor(Date.now() / 1000));
    // #4147 — the Auto-lend book: each slot's terms, live principal and
    // instant consent, and each lender's balance and open room, folded from
    // the market ledger's own events. Its two tables only; a later event
    // replaces a group of columns, an older one never.
    await recordAutoLendBook(env.DB, chainId, logs, Math.floor(Date.now() / 1000));
    // #4987 — which vault holds what for a rate auction, from
    // AuctionFundsHeld alone. Its own table only; the first event of a hold
    // is its record.
    await recordAuctionHolds(env.DB, chainId, logs);
    // #1131 Rate Desk phase 3 — signed-offer book lifecycle. Reconciles the
    // off-chain `signed_offers` rows against the on-chain fill/cancel/nonce
    // events. Runs after the offer/loan passes; it touches only its own table.
    const signed = await processSignedOfferLogs(
      logs,
      env,
      chainId,
      blockTimestamps,
      client,
      diamond,
    );
    // Activity ledger captures EVERY decoded event in `logs`. Phase
    // A and Phase B handlers above mutate domain tables; this writer
    // appends one row per log to the unified feed for the Activity
    // page + LoanTimeline + per-wallet history surfaces.
    // RL-2 (#1303) — reward loop-closure ledger: per-user retention +
    // per-day flow components behind /metrics/loop-closure. Exactly-once
    // via the reward_loop_events dedup table, so overlapping scan ranges
    // never double-count. Runs BEFORE recordActivityEvents so its one-time
    // backfill can never consume a sentinel-stamped row this scan is about
    // to insert (Codex #1310 r2 P2). Every block reaching here carries its
    // chain time (#2757), so the ledger's own sentinel retry has nothing to
    // retry and is not wired; its refusal of a log with no time stays as the
    // guard.
    await applyRewardLoopLedger(logs, env, chainId, blockTimestamps);

    // M5 (#1218 / #1349) — recycling transparency day series behind
    // /metrics/recycling. Exactly-once via its own recycle_series_events
    // dedup table.
    //
    // Takes no timestamps, deliberately: every day index comes out of the
    // event payload, so this series has no counterpart to RL-2's
    // sentinel-timestamp recovery above and cannot fail for want of a block
    // time. The day it stores is the REWARD day the contracts key their own
    // absorption on — NOT the UTC epoch day RL-2 pins — and the two are not
    // comparable (see the 0045 migration header).
    await applyRecycleDaySeries(logs, env, chainId);

    // #1222 M3 B2-d2 (P7) — commitment reconcile rediscovery: persist every
    // Base-side CommitmentRemitEligibilityReconciled(dayId, chainId) so the
    // keeper's mirror commitment-report pass re-unions reconciled OLD days
    // that fell outside its bounded scan window. INSERT OR IGNORE keeps
    // overlapping scan ranges exactly-once.
    for (const log of logs) {
      if (log.eventName !== 'CommitmentRemitEligibilityReconciled') continue;
      const a = log.args as { dayId?: bigint; chainId?: number | bigint };
      const dayId = Number(a.dayId ?? 0n);
      const mirrorChainId = Number(a.chainId ?? 0);
      if (!Number.isFinite(dayId) || dayId <= 0) continue;
      if (!Number.isFinite(mirrorChainId) || mirrorChainId <= 0) continue;
      await env.DB.prepare(
        `INSERT OR IGNORE INTO keeper_commitment_reconciled
           (base_chain_id, base_diamond, day_id, mirror_chain_id, reconciled_at,
            last_event_block, last_event_tx_index, last_event_log_index)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          chainId,
          diamond.toLowerCase(),
          dayId,
          mirrorChainId,
          Math.floor(Date.now() / 1000),
          // #3921 B2 — the row is the reconcile event's record: it names it.
          ...lastEventBinds(eventPosition(log)),
        )
        .run();
    }

    const activity = await recordActivityEvents(logs, env, chainId, blockTimestamps);
    return { offer, loan, signed, activity };
  };
  const EMPTY_BLOCK_RESULT: Awaited<ReturnType<typeof handleBlock>> = {
    offer: { newOffers: 0, statusUpdates: 0 },
    loan: { newLoans: 0, statusUpdates: 0, entitlementUpdates: 0, ownershipTransfers: 0 },
    signed: 0,
    activity: 0,
  };

  const offerStats = { newOffers: 0, statusUpdates: 0 };
  const loanStats = { newLoans: 0, statusUpdates: 0, entitlementUpdates: 0, ownershipTransfers: 0 };
  let signedOfferUpdates = 0;
  let activityEvents = 0;
  /** The logs of the blocks this pass FINISHED — everything after the cursor
   *  write (notifications, push hints, the config refresh) reads these. */
  const scannedLogs: DecodedLog[] = [];
  // Every block with a log of any platform contract, each with the decoded
  // logs its handlers read (none for a block of other contracts' logs only).
  const decodedByBlock = new Map(logsByBlock(allLogs).map((b) => [b.blockNumber, b.logs] as const));
  const rawByBlock = new Map(logsByBlock(historyLogs).map((b) => [b.blockNumber, b.logs] as const));
  // A cheap first sift of the vault-emitted logs, so a contract that sends
  // the vault topics in many blocks cannot make the scan read a block time
  // and the record for each of them: once the record is complete, a log is a
  // CANDIDATE only when its emitter is its account's vault as recorded at the
  // start of the window (one D1 read for the window's accounts) or as created
  // in this window (the Diamond's own UserVaultCreated logs above). Every
  // other log is rejected here; a candidate is still checked exactly, order
  // included, in its block (`checkVaultEmitters`). Without the record complete
  // (or the read) every log is a candidate, and the block-level check decides.
  let vaultCandidates: VaultEventLog[] = vaultLogs;
  let presiftRejected: bigint[] = [];
  if (vaultLogs.length > 0 && vaultRecordComplete && affords(budget, plus({ external: 0, d1Queries: 1 }, SCAN_TAIL_RESERVE))) {
    try {
      const known = await readUserVaults(env.DB, chainId, vaultLogs.map((l) => l.account));
      const createdHere = new Set(userVaultRows(allLogs).map((r) => `${r.account}:${r.vault}`));
      vaultCandidates = [];
      for (const l of vaultLogs) {
        if (known.get(l.account)?.vault === l.emitter || createdHere.has(`${l.account}:${l.emitter}`)) vaultCandidates.push(l);
        else presiftRejected.push(l.blockNumber);
      }
    } catch (err) {
      console.warn(`[chainIndexer] chain ${chainId}: vault record read failed; every vault log is checked in its block`, redactedError(err));
      vaultCandidates = vaultLogs;
      presiftRejected = [];
    }
  }
  const vaultByBlock = new Map(logsByBlock(vaultCandidates).map((b) => [b.blockNumber, b.logs] as const));
  // Every block with a platform log or a vault-emitted one, in chain order.
  const blocks = [...new Set([...rawByBlock.keys(), ...vaultByBlock.keys()])]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((blockNumber) => ({
      blockNumber,
      logs: decodedByBlock.get(blockNumber) ?? [],
      raw: rawByBlock.get(blockNumber) ?? [],
      vault: vaultByBlock.get(blockNumber) ?? [],
    }));
  /** The kept vault-emitted logs of the blocks this pass finished. */
  const keptVaultLogs: VaultEventLog[] = [];
  let vaultRejected = 0;
  let lastVaultRejectedBlock: bigint | null = null;
  /** The stop was a block carrying a vault event before the vault record was
   *  complete: nothing of it was written, and the seed continues next pass. */
  let stoppedForVaultRecord = false;
  let stoppedAt: bigint | null = null;
  /** #2757 — the stop was a block whose time could not be read, not the
   *  budget: nothing of that block was written, and the pass is a failure
   *  the ingest loop retries, not progress. */
  let stoppedForBlockTime = false;
  try {
    for (const [i, { blockNumber, logs, raw, vault }] of blocks.entries()) {
      if (i === 1) holdBack(budget, SCAN_TAIL_RESERVE);
      let done: Awaited<ReturnType<typeof scanBlock>>;
      try {
        done = await scanBlock(blockNumber, logs, raw, vault);
      } catch (err) {
        if (err instanceof VaultRecordIncomplete && err.blockNumber === blockNumber) {
          console.warn(
            `[chainIndexer] chain ${chainId}: block ${blockNumber} carries a vault event and the ` +
              `vault record is not yet seeded; the scan stops before it until the seed completes`,
          );
          stoppedAt = blockNumber;
          stoppedForVaultRecord = true;
          break;
        }
        if (err instanceof BlockTimeUnavailable && err.blockNumber === blockNumber) {
          console.error(
            `[chainIndexer] chain ${chainId}: block ${blockNumber}'s time could not be read; ` +
              `the scan stops before it and the next pass retries`,
            redactedError(err.cause),
          );
          stoppedAt = blockNumber;
          stoppedForBlockTime = true;
          break;
        }
        if (!isRefusing(budget)) throw err;
        stoppedAt = blockNumber;
        break;
      }
      // A refusal a handler caught and carried on past (a fail-open read)
      // still leaves the block unfinished: what it would have written was
      // refused with it.
      if (isRefusing(budget)) {
        stoppedAt = blockNumber;
        break;
      }
      scannedLogs.push(...logs);
      offerStats.newOffers += done.offer.newOffers;
      offerStats.statusUpdates += done.offer.statusUpdates;
      loanStats.newLoans += done.loan.newLoans;
      loanStats.statusUpdates += done.loan.statusUpdates;
      loanStats.entitlementUpdates += done.loan.entitlementUpdates;
      loanStats.ownershipTransfers += done.loan.ownershipTransfers;
      signedOfferUpdates += done.signed;
      activityEvents += done.activity;
      keptVaultLogs.push(...done.vaultKept);
      if (done.vaultRejected > 0) {
        vaultRejected += done.vaultRejected;
        lastVaultRejectedBlock = blockNumber;
      }
    }
  } finally {
    release(budget);
  }
  // Every block below the one that stopped is finished, and so is every block
  // between the last finished one and it, since those carry no logs of ours.
  const scannedThrough = stoppedAt === null ? windowTo : stoppedAt - 1n;
  const scanTo = scannedThrough;
  // A log the sift rejected counts once the pass has passed its block.
  for (const b of presiftRejected) {
    if (b > scannedThrough) continue;
    vaultRejected++;
    if (lastVaultRejectedBlock === null || b > lastVaultRejectedBlock) lastVaultRejectedBlock = b;
  }
  if (vaultRejected > 0) {
    console.warn(
      `[chainIndexer] chain ${chainId}: ${vaultRejected} vault-event log(s) rejected ` +
        `(emitter not the account's recorded vault); none written`,
    );
  }
  if (stoppedAt !== null && !stoppedForBlockTime && !stoppedForVaultRecord) {
    const finished = blocks.findIndex((b) => b.blockNumber === stoppedAt);
    console.warn(
      `[chainIndexer] chain ${chainId}: scan stopped at block ${stoppedAt} to keep ` +
        `what the end of this pass needs (${finished} of ${blocks.length} event ` +
        `block(s) finished); the cursor records ${scanTo} and the next pass resumes there`,
    );
  }


  // Advance cursor only after every step succeeded — atomic from the
  // cron's perspective. #757 (Codex #764): the advance is MONOTONIC —
  // `WHERE excluded.last_block > indexer_cursor.last_block` makes a stale or
  // overlapping scan (one that read an older cursor and finished after a newer
  // scan already advanced) a no-op instead of lowering the cursor and forcing a
  // replay. With the safe-head (`blockTag:'safe'`) bound the cursor only ever
  // moves forward legitimately, so a backward write is always spurious. This
  // hardens the DO's single-writer guarantee against a rollout / migration
  // overlap window (belt-and-suspenders with the in-memory `scanRunning` flag).
  //
  // #3411 — the reorg guard's anchor (read before the check and the logs, see
  // above) is written in the SAME batch (one D1 transaction), so it moves only
  // when the rows it vouches for land. A pass that finished no block moves
  // neither (the cursor write is then a no-op, or seeds a cold start's row).
  const now = Math.floor(Date.now() / 1000);
  {
    const cursorWrite = env.DB.prepare(
      `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (chain_id, kind) DO UPDATE SET
         last_block = excluded.last_block,
         updated_at = excluded.updated_at
       WHERE excluded.last_block > indexer_cursor.last_block`,
    ).bind(chainId, CURSOR_KIND, blockToNumber(scanTo), now);
    // A rebuild's kept signed orders are listed again once the cursor reaches
    // the height they were stamped with (Codex #3528 r2), in this same write.
    await env.DB.batch([
      // The ranges below the new cursor whose vault events the provider
      // refused, in this same write: the cursor never passes a range that is
      // neither read nor written down. First, while the cursor still stands
      // where this pass found it.
      ...openGapStatements(env.DB, { chainId, cursorKind: CURSOR_KIND, refused: vaultRefused, through: scanTo, nowSec: now }),
      cursorWrite,
      ...(nextAnchor && scanTo >= scanFrom
        ? [anchorUpsert(env.DB, { chainId, block: nextAnchor.block, hash: nextAnchor.hash, nowSec: now })]
        : []),
      ...(scanTo >= scanFrom ? releaseReplayedRows(env.DB, { chainId, through: scanTo, nowSec: now }) : []),
      // #3733 — the safe head this pass scanned against, and the end of a
      // replay this cursor write catches up (replayState.ts). Last, so it
      // reads the cursor just written.
      chainHeadStatement(env.DB, { chainId, safeHead: head, nowSec: now }),
    ]);
  }

  // #1270 — market_summary sweep: recompute discovery rows for every
  // market this window's writes or time-expiries touched (see
  // marketSummary.ts — one atomic set-based batch, constant D1 cost
  // regardless of touched-set size). Runs AFTER the cursor advance and
  // fail-open — summary rows are derived data; a hiccup here must
  // never fail a scan. The window watermark lives in indexer_cursor
  // under its own kind (see sweepMarketSummaries).
  await sweepMarketSummaries(env, chainId, now);

  // #1213 / E-11 — materialize per-recipient inbox rows for the
  // notification center from this scan's loan-lifecycle events. Derived
  // data, fail-open INSIDE (see notifications.ts), after the cursor
  // advance — a hiccup here must never fail a scan whose authoritative
  // activity_events / loans writes already landed.
  // #2101 — repair loan rows whose terminal event was missed for good, and
  // do it BEFORE the two notification surfaces below (#2190 r2
  // `4006071765` / `4006071734`). Both are derived from D1 state at the
  // moment they run and neither retracts what it writes: the calendar sweep
  // would mint a non-retractable maturity or past-due reminder for a loan
  // that had already ended, and the inbox materializer would settle the
  // terminal question for this tick with the ghost still active. Ordering
  // is the whole fix for the first; the second is narrower and is answered
  // separately (see the reply on that thread).
  // Likewise unconditional: `scanTo === head` was this path's copy of the
  // same precondition, and the pass now owns it (#2211 r2 `4011201404`).
  const reconcileOutcome: ReconcilePassOutcome = await _runLoanReconcilePass({
    env,
    chain,
    chainId,
    diamond,
    head: settledHead,
    readThrough: scanTo,
    budget: reconcileBudget,
    tickBudget: budget,
  });
  const reconciledLoanIds = reconcileOutcome.established
    ? reconcileOutcome.repairedLoanIds
    : [];

  // Fail-open for the SCAN (the cursor above already advanced on the
  // authoritative writes), but remembered: a failed insert holds the
  // `notified` watermark below this scan, and the archive replays the rows
  // before it moves (#2489 r3).
  let notifiedOk = true;
  // The vault scan's refusal and last rejection, where /health/ingest reads
  // them. Never throws.
  if (vaultScanRefusedThrough !== null || lastVaultRejectedBlock !== null) {
    await recordVaultScanState(
      env.DB,
      chainId,
      { refusedThrough: vaultScanRefusedThrough, lastRejectedBlock: lastVaultRejectedBlock },
      now,
    );
  }
  // #3719 / #4890 — the kept protection steps of the blocks this pass
  // finished reach the inbox (the role change and every vault step the one
  // classifier reads); every finished block's time is already read.
  const finishedProtectionLogs = keptVaultLogs.filter((l) => INBOX_VAULT_EVENTS.has(l.eventName));
  try {
    await materializeNotifications(env.DB, chainId, [...scannedLogs, ...finishedProtectionLogs], blockTimestamps, now);
  } catch (err) {
    notifiedOk = false;
    console.error(`[notifications] insert failed on chain ${chainId} — the watermark holds, the archive replays`, redactedError(err));
  }

  // RPC read-diet PR B — keep the display config snapshot current
  // (event-triggered + slow backstop; fail-open INSIDE, so a refresh
  // hiccup can never fail a scan whose cursor already advanced).
  // Runs BEFORE the calendar sweep (Codex #1298 r2): the sweep dates
  // every loan on the snapshot's pause log, so a scan that carries a pause
  // event must land the refreshed log first, or one tick of
  // non-retractable reminders would use the obsolete one.
  await maybeRefreshProtocolConfig({
    env,
    chainId,
    client,
    diamond,
    scannedEventNames: scannedLogs.map((l) => l.eventName),
    blockNumber: scanTo,
    headBlock: head,
  });
  // #3525 — the sequencer outage window, once per pass (see the quiet path).
  await refreshOutageWindow({ env, chainId, client, diamond, headBlock: head });

  // #1213 PR 2 — the TIME-derived calendar rows (maturity T-7d / T-1d,
  // grace entered): no event fires when a due date approaches, so a
  // cron sweep over the maturity window derives them from D1 alone
  // (covers illiquid loans too — no oracle involved). Fail-open INSIDE;
  // rows are stamped with this scan's head so they sort as current in
  // the chain-ordered feed.
  //
  // FULL-CATCH-UP GATE (Codex #1298 r1 P1, tightened r2): the sweep
  // compares wall-clock windows against D1 state, so it runs ONLY when
  // this scan reached the safe head (`scanTo === head`) — even a few
  // unscanned blocks could hold the repay/extension that makes a
  // reminder wrong, and calendar rows are never retracted. A
  // chunk-capped busy scan just defers to the tick that catches up; the
  // caught-up quiet path above sweeps every tick thereafter (reminders
  // have hours-to-days of window, so a deferred tick costs nothing).
  // The full-catch-up gate is now expressed through the reconcile outcome
  // rather than re-tested here: `scanTo !== head` is one of the ways a tick
  // fails to establish the live set, and an unsettled head is another that
  // this condition could not see (#2211 r1 `4011103056`).
  const cal = await _sweepCalendarIfEstablished(
    env,
    chainId,
    now,
    blockToNumber(scanTo),
    reconcileOutcome,
    Number(settledHead.timestamp),
  );

  // #1213 PR 2b (Codex #1300 r1) — the "notifications complete" watermark
  // for OTHER writers of the notifications table (today: the keeper's
  // HF-band pass). The main `diamond` cursor advances BEFORE
  // `materializeNotifications`, so an independent writer keying on it
  // could stamp a cron-sentinel row for a block whose real event rows
  // haven't landed yet — a client opening the inbox in that interleaving
  // would set its read cursor PAST those pending rows and never count
  // them unread. This kind advances only at the scan tail, after the
  // event materializer AND the calendar sweep, and only when the scan
  // reached the safe head — so `updated_at` fresh ⇒ D1's notification
  // and ownership rows are current through `last_block`. A pass short of
  // the head whose insert FAILED still pins the watermark below the scan
  // (Codex #2489 r6) — the head pass replays from there.
  if (scanTo === head) {
    await stampNotifiedWatermark(env, chainId, scanTo, scanFrom, notifiedOk);
    // #1349 M5 — caught up to the settled head: its time is recorded as the
    // loop-closure moment (monotonic; a regressed head never moves it back).
    await _stampIngestedBeforeTime(env, chainId, settledHead.timestamp);
  } else if (!notifiedOk) {
    await holdNotifiedWatermark(env, chainId, scanFrom);
  } else {
    await advanceNotifiedWritten(env, chainId, scanTo);
  }

  // #1245 measurement rail — one structured line per scan that touched
  // anything, so `wrangler tail | grep hint-telemetry` yields the
  // per-scan touched-id distribution + truncation-cause breakdown a
  // HINT_CAP retune reads (the retune itself waits on rehearsal load —
  // this is the collection surface). Emitted only for non-trivial
  // scans to keep an idle chain's log quiet; the stub-heal override is
  // a truncation cause independent of the cap, reported separately.
  // HEAL LANES RUN LAST (#2382 r2). They re-read rows the scan or a migration
  // left incomplete — placeholder offers, offers whose collateral range or
  // fills are unread, stub loans — and every row they skip is selected again
  // next tick. So they go after the cursor write and after every step that
  // runs once per scan (notifications, reconciliation, the calendar sweep):
  // whatever they spend can then cost only heal rows, never the scan's
  // progress or a one-shot step. That placement is what makes them safe, not
  // a cost estimate — a read's real cost includes the client's retries, and
  // D1 counts queries separately from subrequests, so any fixed per-row
  // figure is a guess. A failure, including the platform refusing a request
  // past the invocation ceiling, is logged and the remaining rows wait.
  //
  // NOT AFTER A PASS THAT STOPPED INSIDE A BLOCK (#2221, Codex #2836 r5).
  // Every heal reads the chain at `scanTo`, the block the cursor records, and
  // acts on what D1 holds. After such a stop D1 also holds the rows the
  // unfinished block wrote, which are newer than that block: an offer read
  // there does not exist yet, and its heal would record a zero fill and clear
  // the only marker that would have healed it. The reconciliation pass above
  // already declines short of the head; this is the same rule for the heal
  // lanes, at the one place that knows the pass stopped early. Their rows are
  // selected again by the next pass that finishes its window, which is what
  // they are built for.
  // #3411 part 2 — the pending lane, only once this pass reached the settled
  // head with every block processed (see `refreshPendingLane`). Before the heal
  // lanes, which spend what is left of the budget by design.
  const pendingChanged =
    stoppedAt === null && scanTo === head
      ? await refreshPendingLane(env, client, chainId, diamond, scanTo, budget)
      : false;
  // The vault events of ranges a provider refused, before the histories: an
  // account's own protection alerts wait on them.
  const late = await healVaultEventGapStep(env, budget, chainId, client, scanTo, vaultRecordComplete, vaultSeedMarks);
  // #3921 — the settings history's values, read at the end of each block
  // that changed them, a few blocks a pass and only within the budget: after
  // the pending lane (which users read), before the heal lanes (which take
  // what is left).
  await fillSettingsHistoryStep(env, budget, chainId, client, diamond, scanTo);
  await fillStatementPricesStep(env, budget, chainId, client, diamond, scanTo);
  const { detailRefreshes, loanDetailRefreshes, ledgerSettledLoanIds } =
    stoppedAt === null
      ? await runHealLanes(
          client,
          diamond,
          chainId,
          env,
          budget,
          scanTo,
          settledHead.settled && scanTo <= settledHead.block,
          healClient,
        )
      : { detailRefreshes: 0, loanDetailRefreshes: 0, ledgerSettledLoanIds: [] as number[] };

  const hintStats = pushHintStats(scannedLogs);
  const stubHealForcedTruncation = detailRefreshes > 0 || loanDetailRefreshes > 0;
  // #2476 r16 — a ledger heal truncates the frame too (its loans are old and
  // their holders cannot be enumerated), so it counts here as it does there.
  const ledgerHealForcedTruncation = ledgerSettledLoanIds.length > 0;
  // Emit when the scan touched ids OR truncated for ANY reason (Codex
  // #1289 r1): a scan of only unmappable events (Transfer /
  // SignedOffer* lifecycle) or a stub-heal-only truncation carries
  // ZERO id counts but IS a non-cap truncation — the exact cause mix
  // sub-task 2 must quantify, so a counts-only guard would bias the
  // sample toward size-driven frames.
  const touched =
    hintStats.loanIdCount + hintStats.offerIdCount + hintStats.linkCount > 0;
  if (touched || hintStats.truncated || stubHealForcedTruncation || ledgerHealForcedTruncation) {
    console.log(
      `[hint-telemetry] ${JSON.stringify({
        chainId,
        blocks: [blockToNumber(scanFrom), blockToNumber(scanTo)],
        loanIdCount: hintStats.loanIdCount,
        offerIdCount: hintStats.offerIdCount,
        linkCount: hintStats.linkCount,
        cap: HINT_CAP,
        truncated: hintStats.truncated || stubHealForcedTruncation || ledgerHealForcedTruncation,
        causes: { ...hintStats.causes, stubHeal: stubHealForcedTruncation, ledgerHeal: ledgerHealForcedTruncation },
      })}`,
    );
  }

  // NOTHING IS REPORTED HERE ANY MORE (#2227 r1 `4033546273` / `4033546277`).
  // The over-ceiling warning that used to sit at this point could not fire in
  // the case it was written for: the platform kills the invocation AT the
  // request that passes the ceiling, so this line is downstream of the event
  // it was meant to announce. It now happens in the meter that crosses
  // (`spendExternal` and its siblings), before the offending request is
  // issued. The ordinary figure is reported by the
  // wrapper, on every exit including a throw.
  return {
    pendingChanged,
    scannedFrom: scanFrom,
    scannedTo: scanTo,
    headBlock: head,
    newOffers: offerStats.newOffers,
    statusUpdates: offerStats.statusUpdates,
    detailRefreshes,
    newLoans: loanStats.newLoans,
    // #2476 r4 — plus the loans the ledger heal settled: late, but status
    // changes all the same.
    loanStatusUpdates: loanStats.statusUpdates + ledgerSettledLoanIds.length,
    loanDetailRefreshes,
    activityEvents: activityEvents + late.events,
    signedOfferUpdates,
    loanEntitlementUpdates: loanStats.entitlementUpdates,
    ownershipTransfers: loanStats.ownershipTransfers,
    // #1213 PR 2 (Codex #1298 r3) — calendar rows minted at this scan's
    // tail feed the `notification.created` push key; their loan ids join
    // the hints below so client relevance scoping still applies.
    calendarNotifications: cal.inserted + late.notifications,
    reconciledLoans: reconciledLoanIds.length,
    // RPC read-diet PR D — one central pass over the SAME decoded log
    // set every handler consumed; a handler can't drift out of a list
    // it doesn't maintain (unrecognised shapes force `truncated`).
    // Stub HEALS mutate rows without a corresponding log in THIS scan
    // (refreshStubOffers/refreshStubLoans), so a heal-carrying result
    // can't claim its id list is complete (Codex #1244 r1).
    // A repaired loan is OLD, so it is never in `scannedLogs` — its id has to
    // be merged in explicitly or the hint set is "complete" while omitting
    // the one position this scan actually corrected (#2190 r5).
    //
    // And a repair also marks the set TRUNCATED (#2190 r6 `4007752754`).
    // The id alone is not enough when the missed window also carried a
    // position transfer: the repair refreshes the owner to a holder whose
    // cached `myLoanIds` cannot contain this old loan, so `pushHintScope`
    // finds neither a cached id nor a holder link and drops `myLoans`,
    // `claimables` and `notifications` from the NEW holder's refetch — the
    // one person who most needs it. Truncation makes the frame coarse,
    // which is the same answer a stub heal already takes for the same
    // reason: the scan cannot enumerate who is affected.
    // A ledger-settled loan is old for the same reason a repaired one is
    // (#2476 r4): merged in, and the set truncated.
    // A pass that stopped inside a block (#2221) cannot list what that
    // block's committed writes touched either, so its set is truncated too.
    // A block-time stop wrote nothing of its block, so it is no unfinished
    // block; it is an RPC failure, retried like any other (#2757).
    ...(stoppedAt === null || stoppedForBlockTime ? {} : { unfinishedBlock: stoppedAt }),
    ...(stoppedForBlockTime ? { skipped: 'rpc-error' } : {}),
    hints: mergeHintLoanIds(
      (stoppedAt !== null && !stoppedForBlockTime) ||
        detailRefreshes > 0 ||
        loanDetailRefreshes > 0 ||
        reconciledLoanIds.length > 0 ||
        ledgerSettledLoanIds.length > 0 ||
        late.events > 0
        ? { ...collectPushHints(scannedLogs), truncated: true }
        : collectPushHints(scannedLogs),
      [...cal.loanIds, ...reconciledLoanIds, ...ledgerSettledLoanIds],
    ),
  };
}

// ──────────────────────────────────────────────────────────────────
// Phase A — offer-domain handler.
// ──────────────────────────────────────────────────────────────────

export interface DecodedLog {
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: bigint;
  /** The block's hash, as the provider returned it with the log. Read by the
   *  pending lane (#3411); the scan keys rows on (block, position). */
  blockHash?: string | null;
  transactionHash: string;
  /** The transaction's position in its block, as the provider returned it
   *  with the log (#3921 B2: the row's last-event columns). Optional because
   *  test fixtures may not carry it; a row then records it as unknown. */
  transactionIndex?: number | null;
  logIndex: number;
}

interface CreatedFields {
  assetType: number | bigint;
  collateralAssetType: number | bigint;
  amount: bigint;
  tokenId: bigint;
  collateralAsset: Address;
  collateralAmount: bigint;
  interestRateBps: bigint;
  durationDays: bigint;
  amountMax: bigint;
  interestRateBpsMax: bigint;
  expiresAt: bigint;
  fillMode: number | bigint;
  linkKind: number | bigint;
}

/** What `OfferCreatedDetails` states of a new offer, for the row written
 *  without the offer's own read: that read may never be possible (a cancelled
 *  unfilled offer is deleted on chain), and then this is all the row will ever
 *  hold. Without the event the figures are placeholders, asset `'0x'`. */
function createdTermColumns(terms: { lendingAsset: Address; fields: CreatedFields } | undefined) {
  if (!terms) return ['0x', '0x', 0, 0, '0', '0', '0', 0, 0, '0', 0, 0, 0] as const;
  const f = terms.fields;
  return [
    terms.lendingAsset.toLowerCase(),
    f.collateralAsset.toLowerCase(),
    Number(f.assetType),
    Number(f.collateralAssetType),
    f.tokenId.toString(),
    f.amount.toString(),
    f.amountMax.toString(),
    Number(f.interestRateBps),
    Number(f.interestRateBpsMax),
    f.collateralAmount.toString(),
    // stored-term: written as stored, never read here as the term.
    Number(f.durationDays),
    Number(f.expiresAt),
    Number(f.fillMode),
  ] as const;
}

export async function processOfferLogs(
  logs: DecodedLog[],
  env: Env,
  chainId: number,
  blockTimestamps: ReadonlyMap<bigint, number>,
  client: PublicClient,
  diamond: Address,
): Promise<{ newOffers: number; statusUpdates: number }> {
  // Bucket by event name — all the OfferCreated rows first (so the
  // row exists before any later status flip in the same scan window),
  // then the terminal events.
  // #3205 — `logIndex` with `blockNumber` is the point the offer opened
  // (`offers.created_log_index`), which a position-bound offer's moved verdict
  // compares against (`positionFlowMoves.ts`).
  // #3921 B2 — every bucket entry carries its event's position (`pos`), which
  // each write records as the row's last event (src/lastEvent.ts).
  const created: { offerId: bigint; creator: Address; offerType: number; blockNumber: bigint; logIndex: number; pos: RowPosition }[] = [];
  const accepted: { offerId: bigint; loanId: bigint; pos: RowPosition }[] = [];
  const cancelled: { offerId: bigint; at: number; pos: RowPosition }[] = [];
  // T-086 Round-8 (#358) §19.7e + Codex round-3 P2 #1 — distinct bucket
  // for the no-loan parallel-sale terminal so the D1 row's status flips
  // to 'consumed_by_sale' (NOT 'cancelled'), with its own
  // `consumed_by_sale_at` timestamp. Without this distinction the
  // cancelled-offer retention prune would eventually drop sold-offer
  // history rows the user expects to keep, and the UI couldn't
  // disambiguate "Sold via OpenSea" from a borrower-initiated cancel.
  const consumedBySale: { offerId: bigint; at: number; pos: RowPosition }[] = [];
  // #2382 r2 — borrower offers a match consumed part of. Their filled amounts
  // are NOT read here: one RPC read per match inside the scan made a burst of
  // matches spend past the invocation allowance before the cursor write.
  // They are marked unread instead (one statement for the whole batch, below)
  // and the detail-refresh lane, which runs after the cursor write, re-reads
  // them; until then the card states the request's floor as "at least".
  // #3921 B2 — keyed by offer, valued by the latest match's position, which
  // the mark records as the row's last event.
  const borrowerFillsStale = new Map<number, RowPosition>();
  // Range-Orders Phase 1 — partial-fill ratchet + terminal close.
  // Both replace the prior cron-driven `OR status = 'active'` refresh
  // sweep with single-field event-driven UPDATEs.
  const matched: {
    lenderOfferId: bigint;
    matchAmount: bigint;
    lenderRemainingPostMatch: bigint;
  }[] = [];
  const closed: { offerId: bigint; reason: number; at: number; pos: RowPosition }[] = [];
  const closedInPause: { offerId: bigint; endsAt: number; pos: RowPosition }[] = [];
  // #193 / Codex round-1 P1 — OfferModified and OfferMatched MUST be
  // applied in chain log order (not bucketed by type) because
  // `OfferMatched`'s UPDATE reads `amount_max` from the row at apply
  // time, and `OfferModified` may have just rewritten it. If chain
  // order is "modify then match", the indexer must reflect the
  // post-modify amount_max when computing amount_filled; if chain
  // order is "match then modify", the amount_filled computed against
  // the pre-modify amount_max is the correct value and the
  // subsequent modify just rewrites amount_max without touching
  // amount_filled. Either way, replaying in log order gets it right.
  // Other events (Created, Accepted, Cancelled, Closed) stay bucketed
  // because they don't depend on amount_max for their UPDATE
  // semantics; bucketing them keeps the Created handler's
  // getOfferDetails read-back coalesced under one pass.
  type ModifiedOrMatched =
    | { kind: 'modified';
        offerId: bigint;
        amount: bigint;
        amountMax: bigint;
        interestRateBps: bigint;
        interestRateBpsMax: bigint;
        collateralAmount: bigint;
        // #2382 — the ceiling of a borrower offer's collateral range, raw
        // from the post-image (0 = single-value, normalised on write).
        // Persisted since migration 0054 added the column; #1149 was this
        // same write landing BEFORE the column existed, which the schema
        // gate (schemaGate.ts) now prevents for every migration.
        collateralAmountMax: bigint;
        // #4147 — the market link on the rate after the edit (0 = fixed).
        linkKind: number;
        pos: RowPosition; }
    | { kind: 'matched';
        lenderOfferId: bigint;
        // #2382 — the borrower side of the match. Under partial fills its
        // offer stays open with part of its collateral range consumed, so
        // its filled amounts are re-read block-pinned like the lender's.
        borrowerOfferId: bigint;
        // #760 — block of the OfferMatched log, for the block-pinned
        // absolute `amountFilled` read in the apply loop below.
        blockNumber: bigint;
        pos: RowPosition; }
    // #3328 — a collection offer's parent moved: one loan was filled from
    // it (its `amountFilled` grew by the per-loan amount) or its lender
    // lowered the loans left (its `amount` / `amountMax` shrank). Both are
    // re-read block-pinned, like a match, so a re-scan writes the same row.
    | { kind: 'collection';
        offerId: bigint;
        blockNumber: bigint; };
  const orderedMatchAndModify: ModifiedOrMatched[] = [];
  // #4147 — each new offer's market link, from its OfferCreatedDetails
  // companion (same transaction as OfferCreated). Written with the row; a
  // later OfferModified in the batch replays over it in log order.
  const createdLink = new Map<bigint, number>();
  // …and the terms that companion states, for an offer the chain can no longer
  // answer for (cancelled unfilled before it was indexed).
  const createdTerms = new Map<bigint, { lendingAsset: Address; fields: CreatedFields }>();
  // #4537 — a basket offer's legs, from BasketLegsOffered (same step as
  // OfferCreated, whose companions name no collateral). An offer leg's
  // opening cap is always zero (it is stamped only when a loan opens), so the
  // event states the whole record `getOfferCollateral` would answer,
  // including each leg's line bound (0 on a lender's leg).
  const basketLegsOffered: { offerId: bigint; blockNumber: bigint; legs: CollateralLeg[] }[] = [];
  for (const log of logs) {
    const a = log.args;
    if (log.eventName === 'BasketLegsOffered') {
      const assets = a.assets as readonly Address[];
      const amounts = a.amounts as readonly bigint[];
      const caps = a.lenderCapsBps as readonly (number | bigint)[];
      const lines = a.minLinesBps as readonly (number | bigint)[] | undefined;
      basketLegsOffered.push({
        offerId: a.offerId as bigint,
        blockNumber: log.blockNumber,
        legs: assets.map((asset, i) => ({
          asset: asset.toLowerCase(),
          amount: BigInt(amounts[i] ?? 0n),
          openingCapBps: 0,
          lenderCapBps: Number(caps[i] ?? 0),
          // An event without the fifth argument states no bound: unknown,
          // so the legs lane reads the offer's view again.
          minLineBps: lines?.[i] === undefined ? null : Number(lines[i]),
        })),
      });
    } else if (log.eventName === 'OfferCreatedDetails') {
      const fields = a.fields as CreatedFields;
      createdLink.set(a.offerId as bigint, Number(fields.linkKind));
      createdTerms.set(a.offerId as bigint, { lendingAsset: a.lendingAsset as Address, fields });
    } else if (log.eventName === 'OfferCreated') {
      created.push({
        offerId: a.offerId as bigint,
        creator: a.creator as Address,
        offerType: Number(a.offerType),
        blockNumber: log.blockNumber,
        logIndex: Number(log.logIndex),
        pos: eventPosition(log),
      });
    } else if (log.eventName === 'OfferAccepted') {
      accepted.push({
        offerId: a.offerId as bigint,
        pos: eventPosition(log),
        // loanId stays around for Phase B's loans-table seeding —
        // the OfferAccepted event already carries it, so Phase B's
        // loan handler doesn't need a parallel scan of this same
        // event.
        loanId: a.loanId as bigint,
      });
    } else if (log.eventName === 'OfferCanceled') {
      cancelled.push({ offerId: a.offerId as bigint, at: chainTimeOf(blockTimestamps, log.blockNumber), pos: eventPosition(log) });
    } else if (log.eventName === 'OfferConsumedBySale') {
      // T-086 Round-8 (#358) §19.7e + Codex round-3 P2 #1 — Scenario A
      // terminal (buyer-side won the race). Distinct from `cancelled`
      // so the D1 row preserves the "Sold via OpenSea" terminal
      // state + escapes the cancelled-offer retention prune.
      consumedBySale.push({ offerId: a.offerId as bigint, at: chainTimeOf(blockTimestamps, log.blockNumber), pos: eventPosition(log) });
    } else if (log.eventName === 'OfferMatched') {
      // #193 / Codex round-1 P1 — flow into the log-order pass below
      // (interleaved with OfferModified) instead of the bucketed
      // matched array. Preserves chain order for the amount_max +
      // amount_filled interdependency.
      orderedMatchAndModify.push({
        kind: 'matched',
        lenderOfferId: a.lenderOfferId as bigint,
        borrowerOfferId: a.borrowerOfferId as bigint,
        // #760 — carried so the matched apply can read the absolute
        // `amountFilled` block-pinned to THIS event (idempotent re-scan).
        blockNumber: log.blockNumber,
        pos: eventPosition(log),
      });
    } else if (log.eventName === 'CollectionOfferFilled' || log.eventName === 'CollectionOfferReduced') {
      // #3328 — the parent's amounts moved; re-read them in log order with
      // the matches and modifications.
      orderedMatchAndModify.push({
        kind: 'collection',
        offerId: a.offerId as bigint,
        blockNumber: log.blockNumber,
      });
    } else if (log.eventName === 'OfferClosed') {
      closed.push({
        offerId: a.offerId as bigint,
        reason: Number(a.reason),
        at: chainTimeOf(blockTimestamps, log.blockNumber),
        pos: eventPosition(log),
      });
    } else if (log.eventName === 'OfferClosedInPause') {
      closedInPause.push({
        offerId: a.offerId as bigint,
        endsAt: Number(a.endsAt as bigint),
        pos: eventPosition(log),
      });
    } else if (log.eventName === 'OfferModified') {
      // #193 — full post-image arrives in the event payload so we can
      // refresh the row without a follow-up getOfferDetails read.
      // Log-order pass below replays this alongside OfferMatched.
      orderedMatchAndModify.push({
        kind: 'modified',
        offerId: a.offerId as bigint,
        amount: a.amount as bigint,
        amountMax: a.amountMax as bigint,
        interestRateBps: a.interestRateBps as bigint,
        interestRateBpsMax: a.interestRateBpsMax as bigint,
        collateralAmount: a.collateralAmount as bigint,
        collateralAmountMax: a.collateralAmountMax as bigint,
        linkKind: Number(a.linkKind),
        pos: eventPosition(log),
      });
    }
  }

  const now = Math.floor(Date.now() / 1000);
  let newOffers = 0;
  for (const o of created) {
    // Try to fetch the full Offer struct inline — saves a later
    // UPDATE from `refreshStubOffers` and closes the
    // stub-row window so no downstream reader (loan handler,
    // loanRoutes API, frontend) ever sees `'0x'` placeholder
    // assets. Cost: same number of RPC calls (one per OfferCreated)
    // either way, just shifted earlier; one fewer D1 write per
    // offer (no follow-up UPDATE).
    //
    // Fail-soft: if the RPC reverts or times out, fall through to
    // the placeholder INSERT — `refreshStubOffers` retries
    // on the next cron tick. No event is dropped on the floor.
    let detail: Record<string, unknown> | null = null;
    try {
      // #763 — read at `latest`, NOT pinned to the OfferCreated block. Pinning
      // was reconsidered: (a) the row is already deterministic without it — the
      // `INSERT OR IGNORE` below no-ops a pure re-scan, and a delayed first
      // processing of a since-modified offer is corrected by the subsequent
      // `OfferModified` (event-payload post-image) / `OfferMatched` (#760
      // block-pinned) replay in the same batch; (b) pinning would add an
      // archive-node dependency this fail-soft read can't satisfy on a catch-up;
      // and (c) a block-END read of an offer created AND cancelled in the same
      // block reads the post-`delete` ZERO struct anyway. So we keep `latest`
      // and guard the zero struct directly (below).
      detail = (await client.readContract({
        address: diamond,
        abi: DIAMOND_OFFER_DETAILS_ABI,
        functionName: 'getOfferDetails',
        args: [o.offerId],
      })) as Record<string, unknown>;
      // A `getOfferDetails` for an already-DELETED offer (created then cancelled
      // — `OfferCancelFacet` emits `OfferCanceledDetails` BEFORE
      // `delete s.offers[offerId]`) returns a ZERO struct, not a revert. Writing
      // that as a real detail row persists a zero creator/assets with
      // `is_stub = 0` that the later cancel status-update can't repair. Treat a
      // zero-creator read as a miss → fall through to the stub INSERT; the
      // `OfferCanceled` handler then marks it cancelled.
      if (
        detail &&
        (detail.creator as string | undefined)?.toLowerCase() ===
          '0x0000000000000000000000000000000000000000'
      ) {
        detail = null;
      }
    } catch (err) {
      console.error(
        `[chainIndexer] inline getOfferDetails(${Number(o.offerId)}) failed; falling back to stub`,
        redactedError(err),
      );
    }

    if (detail) {
      const od = detail as {
        creator: Address;
        offerType: number;
        principalLiquidity: number;
        collateralLiquidity: number;
        accepted: boolean;
        assetType: number;
        collateralAssetType: number;
        useFullTermInterest: boolean;
        creatorRiskAndTermsConsent: boolean;
        allowsPartialRepay: boolean;
        lendingAsset: Address;
        amount: bigint;
        interestRateBps: bigint;
        collateralAsset: Address;
        collateralAmount: bigint;
        durationDays: bigint;
        tokenId: bigint;
        positionTokenId: bigint;
        quantity: bigint;
        collateralTokenId: bigint;
        collateralQuantity: bigint;
        prepayAsset: Address;
        amountMax?: bigint;
        amountFilled?: bigint;
        interestRateBpsMax?: bigint;
        // #2382 — the collateral range ceiling (0 = single-value) and the
        // portion partial matches have consumed.
        collateralAmountMax?: bigint;
        collateralAmountFilled?: bigint;
        // #164 — on-chain createdAt (uint64 unix-seconds), stamped at
        // `createOffer` and immutable thereafter. Captured here
        // explicitly instead of derived from `first_seen_at` so the
        // partial-fill cooldown predicate in `MyOffersTable` reads
        // the same wall-clock as `OfferCancelFacet.cancelOffer`. A
        // restart, cron lag, or historical backfill would otherwise
        // shift `first_seen_at` forward and leave the UI's Cancel
        // button disabled past the contract's window.
        createdAt?: bigint;
        // #195 — GTT deadline (0 = GTC). #125 — DEX-style fill-mode
        // (0 Partial / 1 AON / 2 IOC). Stamped once at createOffer.
        expiresAt?: bigint;
        fillMode?: number;
        // #2528 — the loan a refinance request is for (0 = not one).
        refinanceTargetLoanId?: bigint;
        // #4734 — a borrower request's due date (0 = names a term).
        dueBy?: bigint;
        // The interest schedule: sets the shortest term the offer is takeable at.
        periodicInterestCadence?: number;
      };
      const result = await env.DB.prepare(
        `INSERT OR IGNORE INTO offers
          (chain_id, offer_id, status, creator, offer_type,
           lending_asset, collateral_asset,
           asset_type, collateral_asset_type,
           principal_liquidity, collateral_liquidity,
           amount, amount_max, amount_filled,
           interest_rate_bps, interest_rate_bps_max,
           collateral_amount, collateral_amount_max, collateral_amount_filled,
           duration_days,
           token_id, collateral_token_id,
           quantity, collateral_quantity, position_token_id,
           prepay_asset,
           use_full_term_interest, creator_fallback_consent, allows_partial_repay,
           creator_current_owner,
           is_stub, collateral_range_stale,
           created_at, expires_at, fill_mode,
           refinance_target_loan_id, due_by, min_term_days, link_kind,
           first_seen_block, created_log_index, first_seen_at, updated_at,
           last_event_block, last_event_tx_index, last_event_log_index)
         VALUES
          (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          chainId,
          Number(o.offerId),
          od.accepted ? 'accepted' : 'active',
          od.creator.toLowerCase(),
          od.offerType,
          od.lendingAsset.toLowerCase(),
          od.collateralAsset.toLowerCase(),
          od.assetType,
          od.collateralAssetType,
          od.principalLiquidity,
          od.collateralLiquidity,
          od.amount.toString(),
          (od.amountMax ?? 0n).toString(),
          (od.amountFilled ?? 0n).toString(),
          Number(od.interestRateBps),
          Number(od.interestRateBpsMax ?? 0n),
          od.collateralAmount.toString(),
          // #2382 r6 — NOT from this read. It is taken at `latest` on purpose
          // (#763: no archive dependency on a fail-soft read), so a range it
          // returned could reflect a later, unscanned — and reorgable — amend
          // or match. The row is inserted marked `collateral_range_stale` and
          // the heal lane reads the range at the pass's settled block.
          null,
          null,
          // The row keeps the stored term beside its due_by; reads go through offerTermSql.
          // stored-term: written as stored, never read here as the term.
          Number(od.durationDays),
          od.tokenId.toString(),
          od.collateralTokenId.toString(),
          od.quantity.toString(),
          od.collateralQuantity.toString(),
          od.positionTokenId.toString(),
          od.prepayAsset.toLowerCase(),
          od.useFullTermInterest ? 1 : 0,
          od.creatorRiskAndTermsConsent ? 1 : 0,
          od.allowsPartialRepay ? 1 : 0,
          // Seed current-owner to the creator (any later Transfer
          // for this position-token overwrites via the loan-block
          // Transfer handler).
          od.creator.toLowerCase(),
          // Number() on a bigint up to 2^64-1 is safe through 2106
          // (year of the uint32-second epoch ceiling, well past
          // any reasonable createdAt/expiresAt). 0 sentinel for
          // expiresAt = GTC; 0 fallback for createdAt covers legacy
          // pre-#164 rows (rare on a mainnet deploy past #164,
          // common on a fresh testnet rehearsal that pre-dates it).
          Number(od.createdAt ?? 0n),
          Number(od.expiresAt ?? 0n),
          Number(od.fillMode ?? 0),
          refinanceTargetFromDetail(od.refinanceTargetLoanId),
          dueByFromDetail(od.dueBy),
          minTermFromDetail(od.periodicInterestCadence),
          // #4147 — from the companion event, not the unpinned read; null when
          // the batch did not carry it (read as "at least", never as fixed).
          createdLink.get(o.offerId) ?? null,
          Number(o.blockNumber),
          o.logIndex,
          now,
          now,
          // #3921 B2 — NOT the OfferCreated position: the figures above come
          // from the unpinned read (#763), which may already reflect a later
          // amend, match or acceptance, and its block cannot be named. So the
          // row's provenance is unknown until an event or a pinned read next
          // writes it (the range heal re-reads every such row at the settled
          // block, because it is inserted `collateral_range_stale`).
          ...lastEventBinds(UNKNOWN_POSITION),
        )
        .run();
      if ((result.meta?.changes ?? 0) > 0) newOffers++;
      await recordOfferPositionToken(env, chainId, Number(o.offerId), od.positionTokenId);
      continue;
    }

    // Fallback: RPC failed during the inline fetch, or the offer is already
    // deleted. Record what its creation event states, and the offer
    // as a stub (`is_stub = 1`) so `refreshStubOffers` heals
    // it on a later tick. The targeted predicate selects on this
    // boolean, not on `lending_asset` content — once
    // `refreshOfferDetails` UPDATEs canonical data + flips `is_stub`
    // to 0, the row drops out of the refresh queue forever.
    const result = await env.DB.prepare(
      `INSERT OR IGNORE INTO offers
        (chain_id, offer_id, status, creator, offer_type,
         lending_asset, collateral_asset, asset_type, collateral_asset_type,
         token_id, amount, amount_max, interest_rate_bps, interest_rate_bps_max,
         collateral_amount, duration_days, expires_at, fill_mode,
         principal_liquidity, collateral_liquidity,
         creator_current_owner,
         is_stub, link_kind,
         first_seen_block, created_log_index, first_seen_at, updated_at,
         last_event_block, last_event_tx_index, last_event_log_index)
       VALUES
        (?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        chainId,
        Number(o.offerId),
        o.creator.toLowerCase(),
        o.offerType,
        ...createdTermColumns(createdTerms.get(o.offerId)),
        // Seed current-owner = creator. Heal path doesn't touch this
        // column; subsequent Transfer events overwrite as needed.
        o.creator.toLowerCase(),
        createdLink.get(o.offerId) ?? null,
        Number(o.blockNumber),
        o.logIndex,
        now,
        now,
        ...lastEventBinds(o.pos),
      )
      .run();
    if ((result.meta?.changes ?? 0) > 0) newOffers++;
  }

  // #4537 — record each basket offer's legs at the event's block. The
  // collateral-legs lane then finds the read as current (its block is the
  // offer's last event) and makes no chain read for it. A replay of an older
  // range never overwrites legs a later read recorded.
  for (const b of basketLegsOffered) {
    await recordLegRead(env.DB, chainId, 'offer', Number(b.offerId), b.blockNumber, { kind: 'basket', legs: b.legs }, now);
  }

  let statusUpdates = 0;
  for (const a of accepted) {
    const r = await env.DB.prepare(
      `UPDATE offers SET status = 'accepted', updated_at = ?, ${LAST_EVENT_SET}
       WHERE chain_id = ? AND offer_id = ?`,
    )
      .bind(now, ...lastEventBinds(a.pos), chainId, Number(a.offerId))
      .run();
    if ((r.meta?.changes ?? 0) > 0) statusUpdates++;
  }
  for (const c of cancelled) {
    // Stamp `cancelled_at` (the block's time, the clock every reader of it
    // compares it on, #4944 r7) alongside `status` so the Dashboard
    // "Cancelled" filter can serve the row directly from D1
    // (the contract's `cancelOffer` deletes the storage slot, so
    // a re-read returns the zero creator and a follow-up
    // `getOffer(id)` can't disambiguate "cancelled" from "never
    // existed"). The retention prune in `pruneOldCancelledOffers`
    // uses this timestamp to drop rows past the operator-chosen
    // window.
    const r = await env.DB.prepare(
      `UPDATE offers SET status = 'cancelled', cancelled_at = ?, updated_at = ?, ${LAST_EVENT_SET}
       WHERE chain_id = ? AND offer_id = ?`,
    )
      .bind(c.at, now, ...lastEventBinds(c.pos), chainId, Number(c.offerId))
      .run();
    if ((r.meta?.changes ?? 0) > 0) statusUpdates++;
  }
  // T-086 Round-8 (#358) §19.7e + Codex round-3 P2 #1 — Scenario A
  // terminal. Distinct UPDATE so the row's status is
  // 'consumed_by_sale' (NOT 'cancelled'). Reuses the `cancelled_at`
  // column for the timestamp (a migration to add a dedicated
  // `consumed_by_sale_at` column is queued — for now the column name
  // is a misnomer but the timestamp semantics are the same: when did
  // the offer leave the active set). The retention prune skips
  // consumed_by_sale rows so the sold-through-OpenSea history
  // persists.
  for (const c of consumedBySale) {
    const r = await env.DB.prepare(
      `UPDATE offers SET status = 'consumed_by_sale', cancelled_at = ?, updated_at = ?, ${LAST_EVENT_SET}
       WHERE chain_id = ? AND offer_id = ?`,
    )
      .bind(c.at, now, ...lastEventBinds(c.pos), chainId, Number(c.offerId))
      .run();
    if ((r.meta?.changes ?? 0) > 0) statusUpdates++;
  }

  // #193 — OfferMatched and OfferModified are processed interleaved in
  // `orderedMatchAndModify` (their emit order). #760 made the matched
  // handler write the ABSOLUTE `amount_filled` read block-pinned to the
  // event (not the old `current amount_max - lenderRemainingPostMatch`),
  // so the row's (amount_filled / amount_max) ratio is now consistent and
  // RE-SCAN-idempotent regardless of match/modify ordering within the
  // batch — the prior log-order-dependent delta hole is gone. The
  // interleaving is retained because OfferModified still applies its own
  // post-image to amount_max.
  //
  // #2382 — the BORROWER offer's fills are re-read too. This note used to
  // say borrower partial fills were out of scope and applied the match to
  // the lender offer only; `OfferMatchFacet` has since gained borrower-side
  // partial fills (behind `partialFillEnabled`), under which the borrower
  // offer stays open with `amountFilled` / `collateralAmountFilled` grown.
  for (const ev of orderedMatchAndModify) {
    if (ev.kind === 'matched') {
      // #760 — write the ABSOLUTE `amount_filled` read block-pinned to this
      // event, instead of `amount_max - lenderRemainingPostMatch` computed
      // against the CURRENT D1 `amount_max`. The old delta was non-idempotent
      // under a partial-failure RE-SCAN: if an OfferModified changed
      // `amount_max` in the same batch, the first scan left the modified
      // value in D1, and the re-scan's match then computed `amount_filled`
      // against the wrong (post-modify) base. A block-pinned `getOfferDetails`
      // read returns the same `amountFilled` deterministically on every replay.
      // FAIL-CLOSED (Codex #761 P1): a read failure must PROPAGATE — the scan
      // aborts before `runChainIndexerForChain` advances the cursor, so this
      // event is re-processed on the next scan. Swallowing it here would let the
      // cursor advance past a never-applied update, stranding `amount_filled`
      // stale indefinitely (only stub rows get a later refresh).
      let absFilled: bigint;
      try {
        const od = (await client.readContract({
          address: diamond,
          abi: DIAMOND_OFFER_DETAILS_ABI,
          functionName: 'getOfferDetails',
          args: [ev.lenderOfferId],
          blockNumber: ev.blockNumber,
        })) as { amountFilled?: bigint };
        if (od.amountFilled === undefined) {
          throw new Error('getOfferDetails returned no amountFilled');
        }
        absFilled = BigInt(od.amountFilled);
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error(
          `[chainIndexer] #760 getOfferDetails(${Number(ev.lenderOfferId)}) for OfferMatched failed; aborting scan so the cursor doesn't advance`,
          redactedError(err),
        );
        throw err;
      }
      const r = await env.DB.prepare(
        `UPDATE offers
         SET amount_filled = ?,
             updated_at = ?,
             ${LAST_EVENT_SET}
         WHERE chain_id = ? AND offer_id = ? AND amount_max != '0'`,
      )
        .bind(absFilled.toString(), now, ...lastEventBinds(readPosition(ev.blockNumber)), chainId, Number(ev.lenderOfferId))
        .run();
      if ((r.meta?.changes ?? 0) > 0) statusUpdates++;
      // #2382 r2 — the borrower offer's fills are re-read by the refresh
      // lane (see `borrowerFillsStale`), not here.
      // Events arrive in log order here, so the last match to name an offer
      // is its latest.
      borrowerFillsStale.set(Number(ev.borrowerOfferId), ev.pos);
    } else if (ev.kind === 'collection') {
      // #3328 — the parent's post-image, block-pinned (idempotent re-scan).
      // FAIL-CLOSED like the match read above: a failed read aborts the scan
      // before the cursor advances.
      let od: { amount?: bigint; amountMax?: bigint; amountFilled?: bigint };
      try {
        od = (await client.readContract({
          address: diamond,
          abi: DIAMOND_OFFER_DETAILS_ABI,
          functionName: 'getOfferDetails',
          args: [ev.offerId],
          blockNumber: ev.blockNumber,
        })) as { amount?: bigint; amountMax?: bigint; amountFilled?: bigint };
        if (od.amount === undefined || od.amountMax === undefined || od.amountFilled === undefined) {
          throw new Error('getOfferDetails returned no amounts');
        }
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error(
          `[chainIndexer] #3328 getOfferDetails(${Number(ev.offerId)}) for a collection offer failed; aborting scan so the cursor doesn't advance`,
          redactedError(err),
        );
        throw err;
      }
      const r = await env.DB.prepare(
        `UPDATE offers
         SET amount = ?,
             amount_max = ?,
             amount_filled = ?,
             updated_at = ?,
             ${LAST_EVENT_SET}
         WHERE chain_id = ? AND offer_id = ?`,
      )
        .bind(
          BigInt(od.amount).toString(),
          BigInt(od.amountMax).toString(),
          BigInt(od.amountFilled).toString(),
          now,
          ...lastEventBinds(readPosition(ev.blockNumber)),
          chainId,
          Number(ev.offerId),
        )
        .run();
      if ((r.meta?.changes ?? 0) > 0) statusUpdates++;
    } else {
      // OfferModified — full post-image. Status stays 'active'
      // (modifications are only allowed on unaccepted offers;
      // OfferAlreadyAccepted reverts the modify call), so we don't
      // touch the status column.
      //
      // #2382 — the collateral ceiling is written too (migration 0054).
      // #1149 was this write landing before its column existed; the
      // schema gate now holds the whole pass until the migration a build
      // needs is applied, so the write ships WITH its column, not ahead.
      const r = await env.DB.prepare(
        `UPDATE offers
         SET amount = ?,
             amount_max = ?,
             interest_rate_bps = ?,
             interest_rate_bps_max = ?,
             collateral_amount = ?,
             collateral_amount_max = ?,
             link_kind = ?,
             updated_at = ?,
             ${LAST_EVENT_SET}
         WHERE chain_id = ? AND offer_id = ?`,
      )
        .bind(
          ev.amount.toString(),
          ev.amountMax.toString(),
          Number(ev.interestRateBps),
          Number(ev.interestRateBpsMax),
          ev.collateralAmount.toString(),
          effectiveCollateralMax(ev.collateralAmount, ev.collateralAmountMax),
          ev.linkKind,
          now,
          ...lastEventBinds(ev.pos),
          chainId,
          Number(ev.offerId),
        )
        .run();
      if ((r.meta?.changes ?? 0) > 0) statusUpdates++;
    }
  }

  // Range-Orders Phase 1 — terminal close. Maps the OfferCloseReason
  // enum to the indexer's status string. Mainline contract enum:
  //   0 = FullyFilled  → status 'fullyFilled'
  //   1 = Dust         → status 'fullyFilled' (dust remainder is
  //                      semantically "no more lending available";
  //                      indexers can filter via amount_filled vs
  //                      amount_max if they want the distinction)
  //   2 = Cancelled    → status 'cancelled' (also handled by the
  //                      OfferCanceled UPDATE above; idempotent)
  // An offer its holder marked closed while the platform was paused: nobody
  // can fill it any more, because its end time has passed. What it holds stays
  // where it is until it is cancelled, so the row stays active with the new
  // end time and leaves with its cancel, like any other expired offer.
  for (const cp of closedInPause) {
    const r = await env.DB.prepare(
      `UPDATE offers SET expires_at = ?, updated_at = ?, ${LAST_EVENT_SET}
       WHERE chain_id = ? AND offer_id = ? AND status = 'active'`,
    )
      .bind(cp.endsAt, now, ...lastEventBinds(cp.pos), chainId, Number(cp.offerId))
      .run();
    if ((r.meta?.changes ?? 0) > 0) statusUpdates++;
  }

  for (const cl of closed) {
    let status: string;
    if (cl.reason === 0 || cl.reason === 1) {
      status = 'fullyFilled';
    } else if (cl.reason === 2) {
      status = 'cancelled';
    } else {
      // Future-proof: unknown reason codes don't break the watcher.
      console.warn(
        `[chainIndexer] OfferClosed(${Number(cl.offerId)}) unknown reason ${cl.reason}`,
      );
      continue;
    }
    // OfferClosed reason=2 ('cancelled') also stamps `cancelled_at`
    // so the row falls under the same retention window as a row
    // that flipped status via the bare OfferCanceled event above.
    // Other reasons (fullyFilled / dust) leave cancelled_at NULL.
    if (status === 'cancelled') {
      const r = await env.DB.prepare(
        `UPDATE offers SET status = ?, cancelled_at = ?, updated_at = ?, ${LAST_EVENT_SET}
         WHERE chain_id = ? AND offer_id = ?`,
      )
        .bind(status, cl.at, now, ...lastEventBinds(cl.pos), chainId, Number(cl.offerId))
        .run();
      if ((r.meta?.changes ?? 0) > 0) statusUpdates++;
    } else {
      const r = await env.DB.prepare(
        `UPDATE offers SET status = ?, updated_at = ?, ${LAST_EVENT_SET}
         WHERE chain_id = ? AND offer_id = ?`,
      )
        .bind(status, now, ...lastEventBinds(cl.pos), chainId, Number(cl.offerId))
        .run();
      if ((r.meta?.changes ?? 0) > 0) statusUpdates++;
    }
  }

  // #2382 r2 — mark the matched borrower offers' fills unread, in one batch.
  // Last in this function, so it outranks any earlier write in the same scan
  // (an insert's '0', a modify) — those predate the match. The refresh lane
  // selects active rows with a NULL here and writes what the chain holds.
  await markBorrowerFillsUnread(env, chainId, [...borrowerFillsStale]);

  return { newOffers, statusUpdates };
}

/**
 * #2382 r2 — mark offers' collateral fills unread so the detail-refresh lane
 * re-reads them (it selects active rows with a NULL here). One `batch()`, so
 * one subrequest however many matches the scan carried, chunked under D1's
 * bind cap. Exported for its test against the real migrated schema.
 */
export async function markBorrowerFillsUnread(
  env: Env,
  chainId: number,
  /** Each offer with the position of the match that consumed part of it. */
  marks: readonly (readonly [number, RowPosition])[],
): Promise<void> {
  if (marks.length === 0) return;
  // #3921 B2 — the mark changes the figure (its fill becomes unread), so the
  // row records the match as its last event. Offers marked by the same match
  // share one statement; a block's matches are few, and each already costs a
  // statement of its own for the lender side.
  const byPosition = new Map<string, { pos: RowPosition; ids: number[] }>();
  for (const [id, pos] of marks) {
    const key = lastEventBinds(pos).join(':');
    const group = byPosition.get(key) ?? { pos, ids: [] };
    group.ids.push(id);
    byPosition.set(key, group);
  }
  const statements: D1PreparedStatement[] = [];
  for (const { pos, ids } of byPosition.values()) {
    for (const c of chunkD1InList(ids, { before: [...lastEventBinds(pos), chainId] })) {
      statements.push(
        env.DB.prepare(
          `UPDATE offers SET collateral_amount_filled = NULL, collateral_range_stale = 1, ${LAST_EVENT_SET}
            WHERE chain_id = ? AND offer_id IN (${c.placeholders})`,
        ).bind(...c.binds),
      );
    }
  }
  await env.DB.batch(statements);
}

// ──────────────────────────────────────────────────────────────────
// #1131 Rate Desk phase 3 — signed-offer book lifecycle.
// ──────────────────────────────────────────────────────────────────

/**
 * Reconcile the off-chain `signed_offers` book (migration 0033, populated by
 * `POST /signed-offers`) against the on-chain lifecycle events:
 *
 *   - `SignedOfferFilled` (SignedOfferFacet): the DIRECT accept path. One
 *     accept ends the order, also where it asked for more than the loan it
 *     opened, so the row flips to 'filled' and `filled_amount` is the
 *     principal the event states, never the order's own ceiling.
 *
 *   - `SignedOfferMatched` (SignedOfferMatchFacet, v0.6 keeper-matcher) — the
 *     PARTIAL-fill path. Each event carries this slice's `fillAmount`, and
 *     the on-chain ledger accumulates (`filledBefore + fillAmount`). Rather
 *     than accumulating in D1 (non-idempotent under a partial-failure
 *     re-scan — the same hazard #760 fixed for `OfferMatched`), we write the
 *     ABSOLUTE cumulative read block-pinned to the event via
 *     `signedOfferFilledAmount(orderHash)`: deterministic on every replay.
 *     FAIL-CLOSED like #760: a read failure propagates so the cursor doesn't
 *     advance past a never-applied update. When the cumulative reaches the
 *     ceiling the row flips to 'filled'; otherwise it stays 'active' with
 *     the ratcheted `filled_amount` (AON signed offers are single-match-only
 *     on-chain, so they always arrive here at the ceiling).
 *
 *   - `SignedOfferCancelled` — signer cancelled on-chain. Status →
 *     'cancelled'. `filled_amount` stays at what was lent under the order:
 *     the contracts mark an ended order on its own and leave the fill
 *     record at that figure too.
 *
 *   - `SignedOfferNonceBurned` — batch invalidation: EVERY still-active row
 *     for (signer, nonce) on this chain flips to 'nonce_burned' at once.
 *
 *   - `SignedOfferCancelFloorRaised` (#3327) — the signer cancelled every
 *     order with a nonce below `floor`: each still-active row of theirs on
 *     this chain whose nonce is below it flips to 'nonce_burned'. The nonce
 *     column is decimal TEXT of a uint256, so the comparison is made on
 *     BigInt here rather than by a SQLite cast, which would lose precision
 *     past 2^63.
 *
 * Only-active guards keep terminal states sticky (a cancel after a full
 * fill, or a nonce burn after a cancel, is a no-op — first terminal wins,
 * matching the on-chain reality that a consumed order can't be re-consumed).
 *
 * A missing row is an INSERT-less no-op with a debug log: the book only
 * knows offers that were POSTed to it — fills of signed offers distributed
 * out-of-band are not this table's concern (the materialized on-chain offer
 * + loan are indexed by the normal offer/loan handlers regardless).
 *
 * These events are NOT `@custom:event-category state-change/{loan,offer}-
 * mutation` annotated, so check-event-coverage does not force handlers —
 * they're handled here anyway because the `signed_offers` projection would
 * otherwise advertise consumed orders forever.
 */
export async function processSignedOfferLogs(
  logs: DecodedLog[],
  env: Env,
  chainId: number,
  blockTimestamps: ReadonlyMap<bigint, number>,
  client: PublicClient,
  diamond: Address,
): Promise<number> {
  const SIGNED_OFFER_EVENTS = new Set([
    'SignedOfferFilled',
    'SignedOfferMatched',
    'SignedOfferCancelled',
    'SignedOfferNonceBurned',
    'SignedOfferCancelFloorRaised',
    'SignedCollectionOfferFilled',
  ]);
  // Replay in chain log order (the scan already delivers logs ordered by
  // (blockNumber, logIndex)): a match ratchet followed by a cancel in the
  // same window must land as cancelled-with-partial-fill, not the reverse.
  const relevant = logs.filter((l) => SIGNED_OFFER_EVENTS.has(l.eventName));
  if (relevant.length === 0) return 0;

  const now = Math.floor(Date.now() / 1000);
  let updates = 0;

  for (const log of relevant) {
    const a = log.args;
    // `ended_at` is a fact about the chain, so it is the block's time;
    // `updated_at` stays this pass's own clock (#4944 r7).
    const blockAt = chainTimeOf(blockTimestamps, log.blockNumber);
    if (log.eventName === 'SignedOfferFilled') {
      const orderHash = (a.orderHash as string).toLowerCase();
      const r = await env.DB.prepare(
        `UPDATE signed_offers
         SET status = 'filled',
             filled_amount = ?,
             ended_at = ?, updated_at = ?, ${LAST_EVENT_SET}
         WHERE chain_id = ? AND order_hash = ? AND status = 'active'`,
      )
        .bind((a.amount as bigint).toString(), blockAt, now, ...lastEventBinds(eventPosition(log)), chainId, orderHash)
        .run();
      if ((r.meta?.changes ?? 0) > 0) {
        updates++;
      } else {
        console.log(
          `[chainIndexer] SignedOfferFilled for untracked/terminal order ${orderHash} (chain ${chainId}) — no-op`,
        );
      }
    } else if (log.eventName === 'SignedOfferMatched') {
      const orderHash = (a.orderHash as string).toLowerCase();
      // Row-existence check FIRST so an untracked order never spends the
      // block-pinned RPC read (and never trips the fail-closed abort below
      // for an order the book doesn't even carry).
// signed-offer-read: the indexer's own ingest of a chain event, never served.
      const row = await env.DB.prepare(
        `SELECT amount, amount_max, status FROM signed_offers
         WHERE chain_id = ? AND order_hash = ?`,
      )
        .bind(chainId, orderHash)
        .first<{ amount: string; amount_max: string; status: string }>();
      if (!row) {
        console.log(
          `[chainIndexer] SignedOfferMatched for untracked order ${orderHash} (chain ${chainId}) — no-op`,
        );
        continue;
      }
      // #760 pattern — absolute cumulative, block-pinned to THIS event, so a
      // partial-failure re-scan of the same window writes the same value
      // instead of double-accumulating `fillAmount`. FAIL-CLOSED: a read
      // failure propagates → the scan aborts → the cursor doesn't advance →
      // this event is re-processed next tick.
      let absFilled: bigint;
      // #3921 B2 — a read at the event's block returns its end, so the row
      // names that read, not the event.
      const filledAt: RowPosition = readPosition(log.blockNumber);
      try {
        absFilled = (await client.readContract({
          address: diamond,
          abi: DIAMOND_SIGNED_OFFER_ABI,
          functionName: 'signedOfferFilledAmount',
          args: [orderHash],
          blockNumber: log.blockNumber,
        })) as bigint;
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error(
          `[chainIndexer] signedOfferFilledAmount(${orderHash}) for SignedOfferMatched failed; aborting scan so the cursor doesn't advance`,
          redactedError(err),
        );
        throw err;
      }
      const ceiling = ceilingOf(row.amount, row.amount_max);
      const fullyFilled = absFilled >= ceiling;
      const r = await env.DB.prepare(
        fullyFilled
          ? `UPDATE signed_offers
             SET status = 'filled', filled_amount = ?, ended_at = ?, updated_at = ?, ${LAST_EVENT_SET}
             WHERE chain_id = ? AND order_hash = ? AND status = 'active'`
          : `UPDATE signed_offers
             SET filled_amount = ?, updated_at = ?, ${LAST_EVENT_SET}
             WHERE chain_id = ? AND order_hash = ? AND status = 'active'`,
      )
        .bind(absFilled.toString(), ...(fullyFilled ? [blockAt] : []), now, ...lastEventBinds(filledAt), chainId, orderHash)
        .run();
      if ((r.meta?.changes ?? 0) > 0) updates++;
    } else if (log.eventName === 'SignedCollectionOfferFilled') {
      // #3328 — one loan of a signed collection offer. The event carries the
      // loans left, so the row's status needs no ledger read; the filled
      // principal is the block-pinned ledger (each fill counts one loan's
      // amount), read only for an order the book carries. The book admits no
      // collection order today (the POST route refuses setKind != 0), so this
      // is normally a no-op; it keeps the row honest if that changes.
      const orderHash = (a.orderHash as string).toLowerCase();
      const row = await env.DB.prepare(
        // signed-offer-read: the indexer's own ingest of a chain event, never served.
        `SELECT status FROM signed_offers WHERE chain_id = ? AND order_hash = ?`,
      )
        .bind(chainId, orderHash)
        .first<{ status: string }>();
      if (!row) {
        console.log(
          `[chainIndexer] SignedCollectionOfferFilled for untracked order ${orderHash} (chain ${chainId}) — no-op`,
        );
        continue;
      }
      let absFilled: bigint;
      try {
        absFilled = (await client.readContract({
          address: diamond,
          abi: DIAMOND_SIGNED_OFFER_ABI,
          functionName: 'signedOfferFilledAmount',
          args: [orderHash],
          blockNumber: log.blockNumber,
        })) as bigint;
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error(
          `[chainIndexer] signedOfferFilledAmount(${orderHash}) for SignedCollectionOfferFilled failed; aborting scan so the cursor doesn't advance`,
          redactedError(err),
        );
        throw err;
      }
      const done = Number(a.loansLeft) === 0;
      const r = await env.DB.prepare(
        done
          ? `UPDATE signed_offers SET status = 'filled', filled_amount = ?, ended_at = ?, updated_at = ?, ${LAST_EVENT_SET}
             WHERE chain_id = ? AND order_hash = ? AND status = 'active'`
          : `UPDATE signed_offers SET filled_amount = ?, updated_at = ?, ${LAST_EVENT_SET}
             WHERE chain_id = ? AND order_hash = ? AND status = 'active'`,
      )
        // #3921 B2 — the filled amount is read at the event's block (its
        // end), so the row names that read.
        .bind(absFilled.toString(), ...(done ? [blockAt] : []), now, ...lastEventBinds(readPosition(log.blockNumber)), chainId, orderHash)
        .run();
      if ((r.meta?.changes ?? 0) > 0) updates++;
    } else if (log.eventName === 'SignedOfferCancelled') {
      const orderHash = (a.orderHash as string).toLowerCase();
      const r = await env.DB.prepare(
        `UPDATE signed_offers SET status = 'cancelled', ended_at = ?, updated_at = ?, ${LAST_EVENT_SET}
         WHERE chain_id = ? AND order_hash = ? AND status = 'active'`,
      )
        .bind(blockAt, now, ...lastEventBinds(eventPosition(log)), chainId, orderHash)
        .run();
      if ((r.meta?.changes ?? 0) > 0) {
        updates++;
      } else {
        console.log(
          `[chainIndexer] SignedOfferCancelled for untracked/terminal order ${orderHash} (chain ${chainId}) — no-op`,
        );
      }
    } else if (log.eventName === 'SignedOfferNonceBurned') {
      const signer = (a.signer as string).toLowerCase();
      const nonce = (a.nonce as bigint).toString();
      const r = await env.DB.prepare(
        `UPDATE signed_offers SET status = 'nonce_burned', ended_at = ?, updated_at = ?, ${LAST_EVENT_SET}
         WHERE chain_id = ? AND signer = ? AND nonce = ? AND status = 'active'`,
      )
        .bind(blockAt, now, ...lastEventBinds(eventPosition(log)), chainId, signer, nonce)
        .run();
      const changed = r.meta?.changes ?? 0;
      if (changed > 0) {
        updates += changed;
      } else {
        console.log(
          `[chainIndexer] SignedOfferNonceBurned(${signer}, ${nonce}) matched no active rows (chain ${chainId}) — no-op`,
        );
      }
    } else if (log.eventName === 'SignedOfferCancelFloorRaised') {
      const signer = (a.signer as string).toLowerCase();
      const floor = a.floor as bigint;
      const rows = await env.DB.prepare(
        // signed-offer-read: the indexer's own ingest of a chain event, never served.
        // takeable-term: the event ends every order it names, takeable or not.
        `SELECT order_hash, nonce FROM signed_offers
         WHERE chain_id = ? AND signer = ? AND status = 'active'`,
      )
        .bind(chainId, signer)
        .all<{ order_hash: string; nonce: string }>();
      const below = (rows.results ?? []).filter((r) => BigInt(r.nonce) < floor);
      if (below.length > 0) {
        const stmt = env.DB.prepare(
          `UPDATE signed_offers SET status = 'nonce_burned', ended_at = ?, updated_at = ?, ${LAST_EVENT_SET}
           WHERE chain_id = ? AND order_hash = ? AND status = 'active'`,
        );
        const at = lastEventBinds(eventPosition(log));
        const results = await env.DB.batch(below.map((r) => stmt.bind(blockAt, now, ...at, chainId, r.order_hash)));
        for (const r of results) updates += r.meta?.changes ?? 0;
      } else {
        console.log(
          `[chainIndexer] SignedOfferCancelFloorRaised(${signer}, ${floor}) matched no active rows (chain ${chainId}) — no-op`,
        );
      }
    }
  }

  return updates;
}

/**
 * The heal lanes, run LAST on every pass — scanning or caught-up (#2382
 * r2/r6). They re-read rows the scan or a migration left incomplete, and
 * every row they skip is selected again next tick, so they go after the
 * cursor write and every once-per-scan step: whatever they spend can cost
 * only heal rows. A failure — including the platform refusing a request past
 * the invocation ceiling — is logged and the remaining rows wait.
 * `atBlock` is the block every read is pinned to: everything up to it has
 * been processed.
 */
export async function runHealLanes(
  client: PublicClient,
  diamond: Address,
  chainId: number,
  env: Env,
  budget: TickBudget,
  atBlock: bigint,
  /** #2476 r9/r11 — whether `atBlock` is AT OR BELOW a block the chain itself
   *  called settled (`SettledHead.settled`), rather than the `latest - N`
   *  guess or a block above a settled head that regressed. */
  headSettled: boolean,
  /** #2476 r15 — a NON-RETRYING client for the ledger heal, for the reason
   *  the reconciliation pass has its own (`reconcileClient`): its per-row
   *  cost is then a bound, not a figure a retrying read can exceed. */
  settleClient: PublicClient,
): Promise<{ detailRefreshes: number; loanDetailRefreshes: number; ledgerSettledLoanIds: number[] }> {
  let detailRefreshes = 0;
  let loanDetailRefreshes = 0;
  // #2464 / #2476 r3-r4 — FIRST, and in its own try: a loan the ledger proves
  // settled but the projection does not is a wrong lifecycle state on screen,
  // which outranks the metadata heals below. Run after them, a deep stub
  // backlog could spend the budget every tick and leave it unhealed for good.
  // Every tick, not a one-shot migration: an older Worker can ledger the
  // event without settling the row at any time it is still serving.
  // Only on a settled head, for the reason the reconciliation pass gives
  // (`_runLoanReconcilePass`): a row this lane settles is never re-examined,
  // so it may not act on a guessed block a reorg could take back.
  let ledgerSettledLoanIds: number[] = [];
  try {
    if (headSettled) {
      ledgerSettledLoanIds = await settleFromLedger(settleClient, diamond, env, chainId, budget, atBlock);
    } else {
      console.warn(`[chainIndexer] ledger settlement heal NOT RUNNING on chain ${chainId}: the head is a guess, not a settled block`);
    }
  } catch (err) {
    console.warn(`[chainIndexer] ledger settlement heal stopped on chain ${chainId}; retried next tick`, redactedError(err));
  }
  // #2636 r4/r7 — SECOND, beside the ledger heal and before the early return
  // below: settled rows the chain has no loan for. It is placed with the
  // ledger heal rather than after the retrying lanes because both are
  // bounded, non-retrying, irreversible lanes whose ids ride the same return;
  // placed after that return, a ledger heal that repairs a row every tick
  // would starve it for good (#2636 r7). Its rotation is a fixed small page,
  // so it cannot starve the lanes below in turn.
  if (headSettled) {
    try {
      const withdrawn = await sweepSettledExistence(settleClient, diamond, env, chainId, budget, atBlock);
      ledgerSettledLoanIds = [...ledgerSettledLoanIds, ...withdrawn];
    } catch (err) {
      console.warn(`[chainIndexer] settled-row existence sweep stopped on chain ${chainId}; retried next tick`, redactedError(err));
    }
  }
  // #2476 r18 — a row settled above is never selected again, so this return
  // is its only report. The lanes below use the RETRYING client, whose cost
  // no reservation bounds, so after an irreversible heal they wait for the
  // next tick rather than risk the ceiling before the ids are reported.
  if (ledgerSettledLoanIds.length > 0) return { detailRefreshes, loanDetailRefreshes, ledgerSettledLoanIds };
  try {
    // #2201 — the stub lanes write what they read and then stop selecting the
    // row, exactly like the ledger heal, so they wait for a settled block on
    // the same terms: a guessed block a reorg takes back would leave its
    // values published with nothing scheduled to look again. The D1-only
    // re-verification below still runs.
    if (headSettled) {
      detailRefreshes = await refreshStubOffers(client, diamond, chainId, env, budget, atBlock);
      // Bootstrap loan position-NFT token IDs (lender_token_id /
      // borrower_token_id) for any newly-inserted loan rows. One
      // getLoanDetails call per loan, batched per tick. After bootstrap
      // the values are immutable for the loan's lifetime; the next tick
      // skips them via the `lender_token_id = '0'` predicate.
      loanDetailRefreshes = await refreshStubLoans(client, diamond, chainId, env, budget, atBlock);
      // #4537 part E — the legs of basket loans and offers an event has
      // touched since their last read, at the same settled block. After the
      // stub heals, because a stub's empty collateral is a placeholder, not a
      // basket. See collateralLegs.ts.
      // A leg read changes what the loan and offer routes serve, so it counts
      // as a detail refresh: the push frame then carries the coarse
      // `offer.changed` / `loan.changed` keys, truncated like a stub heal
      // (the holders are not enumerated), and clients refetch.
      const legReads = await refreshCollateralLegs(client, diamond, chainId, env, budget, atBlock);
      detailRefreshes += legReads.offers;
      loanDetailRefreshes += legReads.loans;
    } else {
      console.warn(`[chainIndexer] stub heals NOT RUNNING on chain ${chainId}: the head is a guess, not a settled block`);
    }
    // #2461 r4 — provenance of `init_principal` is DERIVED from the
    // LoanInitiated ledger, not trusted from whoever wrote the row: clear
    // the flag wherever the ledger now confirms the value. D1 only, no RPC.
    // #2476 r13 — one D1 query each, and only while the budget still has
    // them: the ledger heal above may have committed rows whose report rides
    // this function's return, and a query past the ceiling could end the
    // invocation before it. Skipped work just runs next tick.
    if (affords(budget, { external: 0, d1Queries: 3 })) {
      await reverifyInitPrincipal(env, chainId);
      await reverifyInitTerms(env, chainId);
      await repairOpeningParties(env, chainId);
    }
  } catch (err) {
    console.warn(`[chainIndexer] heal lanes stopped on chain ${chainId}; remaining rows wait for the next tick`, redactedError(err));
  }
  return { detailRefreshes, loanDetailRefreshes, ledgerSettledLoanIds };
}

/** What one `refreshOfferDetails` normally spends: the details read and the
 *  position-NFT `ownerOf` read on the chain, and in D1 the row UPDATE and the
 *  three holder writes. A
 *  NORMAL figure for a soft stop, not a bound: a retried read costs more.
 *  Correctness comes from where the lanes run (see `runChainPass`). */
const OFFER_DETAIL_REFRESH_COST: Cost = { external: 3, d1Queries: 6 };
/** The same for one `refreshStubLoans` row: the read and the UPDATE. */
const LOAN_DETAIL_REFRESH_COST: Cost = { external: 1, d1Queries: 1 };
/** A stub lane's own selection: one D1 read, no chain read. */
const STUB_SELECTION_COST: Cost = { external: 0, d1Queries: 1 };

/** Whether a heal row is worth STARTING: the meters still hold its normal
 *  cost. A soft stop that avoids walking into the platform ceiling on a long
 *  backlog; the heal lanes are placed so that overshooting it loses nothing
 *  but the row. */
function healRowAffordable(budget: TickBudget, cost: Cost): boolean {
  return affords(budget, cost);
}

/**
 * Refresh `getOfferDetails` for every offer whose row was inserted as
 * a placeholder OR whose status flipped (in case a partial-fill
 * ratcheted `amountFilled`). Bound by DETAILS_REFRESH_BATCH per tick.
 *
 * And by what the invocation has left (#2382 r1/r2). This lane runs LAST in
 * the pass — after the cursor write — so running out can no longer freeze a
 * chain; the soft stop just avoids spending a backlog's worth of requests
 * into the ceiling. A migration that newly qualifies every active offer (0054
 * did) is that backlog for a while; the rest wait for later ticks, in
 * rotation, so an offer whose read keeps failing never holds the others back
 * (`workRotation.ts`).
 */
export async function refreshStubOffers(
  client: PublicClient,
  diamond: Address,
  chainId: number,
  env: Env,
  budget: TickBudget,
  /** The block every read is pinned to — the pass's settled `scanTo`
   *  (#2382 r5). See `refreshOfferDetails`. */
  atBlock: bigint,
): Promise<number> {
  if (!healRowAffordable(budget, STUB_SELECTION_COST)) return 0;
  // Targeted refresh: only rows actually flagged as stub. Every row
  // INSERTed via the inline-success path lands with `is_stub = 0`, and
  // `refreshOfferDetails` flips the flag back to 0 once it writes
  // canonical data. Active-offer churn is handled event-driven via the
  // `OfferMatched` / `OfferClosed` handlers in `processOfferLogs`, so
  // no `OR status = 'active'` clause is needed here. Cheap on free
  // tier — `idx_offers_chain_is_stub` keeps the lookup index-only.
  // NB (#763 / Codex #767): we do NOT exclude terminal offers here. A
  // 'cancelled' offer with a PARTIAL fill, and every 'consumed_by_sale' offer,
  // still have their `s.offers[offerId]` struct on-chain (cancel only
  // `delete`s on a zero-fill; `markOfferConsumedBySale` clears only listing
  // metadata) — so they're still healable by `getOfferDetails` and must stay in
  // the refresh set. Genuinely-deleted offers (zero-fill cancels) are handled in
  // `refreshOfferDetails`, which clears `is_stub` on a zero read so the dead row
  // drops out of this queue instead of starving real stubs.
  // The same marker (`collateral_range_stale`) also stands for a holder that
  // could not be read: the row is read again until that read answers.
  // #2382 r6 — the range is re-read on an EXPLICIT marker, set by every path
  // that can change it (migration 0054's backfill of active rows, an insert,
  // a match) and cleared only by a completed read. Earlier revisions inferred
  // "needs a read" from combinations of NULLs and statuses, and each round of
  // review found a row that inference missed (a pre-0054 offer closed by a
  // match, a terminal row a match both marked and closed). The marker names
  // the state instead of guessing it.
  // #2528 (Codex #2661 r1) — and an ACTIVE offer whose refinance tag is still
  // unread. Migration 0068's backfill runs while the previous build is still
  // serving, and that build can insert or heal an offer without writing the
  // tag, clearing both markers above as it goes. NULL is a state no earlier
  // build can clear, so it is the marker: the next read writes the tag (or 0)
  // and the row leaves the set. Active only, because the tag is what the Offer
  // Book shows; a terminal row with an unread tag stays NULL, which the API
  // serves as unknown. A deleted offer never reaches this clause: its cancel
  // takes it out of 'active'.
  // #4734 — and an ACTIVE offer whose due date or shortest term is unread
  // (migrations 0163 and 0165 add both as NULL), by the same rule: until both
  // are read, the discovery reads can't tell when a dated request stops being
  // takeable. The next read writes both and the row leaves the set.
  const stale = await env.DB.prepare(
    `SELECT offer_id FROM offers
     WHERE chain_id = ? AND (is_stub = 1 OR collateral_range_stale = 1
            OR (status = 'active' AND (refinance_target_loan_id IS NULL OR due_by IS NULL OR min_term_days IS NULL)))
     ORDER BY (offer_id > COALESCE((SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?), -1)) DESC, offer_id ASC
     LIMIT ?`,
  )
    .bind(chainId, chainId, OFFER_HEAL_ROTATION_KIND, DETAILS_REFRESH_BATCH)
    .all<{ offer_id: number }>();
  let refreshed = 0;
  let failed = 0;
  let lastTried: number | null = null;
  for (const row of stale.results ?? []) {
    if (failed >= MAX_FAILED_ROWS || !healRowAffordable(budget, withRotationSave(OFFER_DETAIL_REFRESH_COST))) break;
    lastTried = row.offer_id;
    // A write that throws is this row's failure too: the lane goes on, and
    // still says how far it got.
    const outcome = await refreshOfferDetails(client, diamond, chainId, row.offer_id, env, atBlock).catch((err: unknown) => {
      console.error(`[chainIndexer] offer ${row.offer_id} heal on chain ${chainId} failed`, redactedError(err));
      return 'failed' as const;
    });
    if (outcome === 'healed') refreshed++;
    else if (outcome === 'failed') failed++;
  }
  if (lastTried !== null) await saveRotation(env.DB, chainId, OFFER_HEAL_ROTATION_KIND, lastTried);
  return refreshed;
}

/**
 * The participation rows a repaired holder is owed (#763). The Transfer
 * handler records each holder in history; the offer repair learns one the
 * handler missed, so it records it too, under the same rule as the status
 * repair ({@link _verifiedParticipantStatements}): an existing row keeps its
 * time, and a new one is dated by the chain's block time. A row wrongly seeded
 * for the creator earlier stays, since history is only added to. Null when a
 * loan needs a row and the block time could not be read.
 */
async function repairedParticipantStatements(
  client: PublicClient,
  env: Env,
  chainId: number,
  offer: { positionTokenId: bigint },
  holder: string,
  atBlock: bigint,
): Promise<D1PreparedStatement[] | null> {
  const token = offer.positionTokenId.toString();
  const loans = await env.DB.prepare(
    `SELECT loan_id, lender_token_id, borrower_token_id FROM loans
      WHERE chain_id = ? AND (lender_token_id = ? OR borrower_token_id = ?)`,
  )
    .bind(chainId, token, token)
    .all<{ loan_id: number; lender_token_id: string; borrower_token_id: string }>();
  if (loans.results.length === 0) return [];
  let observedAt: number;
  try {
    observedAt = Number((await client.getBlock({ blockNumber: atBlock })).timestamp);
  } catch {
    return null;
  }
  return loans.results.flatMap((l) =>
    _verifiedParticipantStatements(
      env,
      chainId,
      l.loan_id,
      {
        lender: l.lender_token_id === token ? holder : null,
        borrower: l.borrower_token_id === token ? holder : null,
      },
      observedAt,
      readPosition(atBlock),
    ),
  );
}

/**
 * Pull `getOfferDetails(offerId)` from the Diamond and persist every
 * field into the offer row. Soft-skip on read failure (e.g. the
 * chain returns a struct shape that doesn't match what we expect —
 * shouldn't happen if ABIs are in sync, but if it does, leave the
 * placeholder row in place rather than blank-out a partially-good
 * row).
 */
async function refreshOfferDetails(
  client: PublicClient,
  diamond: Address,
  chainId: number,
  offerId: number,
  env: Env,
  /** PINNED to the pass's settled `scanTo` (#2382 r5). An unpinned read
   *  returns the unsafe tip: a match, amend or transfer the scan has not
   *  reached yet — and which may be reorged away — would be written here, the
   *  row would leave the heal queue with both range columns set, and the
   *  canonical scan would never see the vanished event to correct it. At
   *  `scanTo` the row reflects exactly the events this pass processed; a
   *  later event updates it when the scan reaches it. */
  atBlock: bigint,
): Promise<'healed' | 'gone' | 'failed'> {
  let detail: Record<string, unknown> | null = null;
  try {
    detail = (await client.readContract({
      address: diamond,
      abi: DIAMOND_OFFER_DETAILS_ABI,
      functionName: 'getOfferDetails',
      args: [BigInt(offerId)],
      blockNumber: atBlock,
    })) as Record<string, unknown>;
  } catch (err) {
    console.error(`[chainIndexer] getOfferDetails(${offerId}) failed`, redactedError(err));
    return 'failed';
  }
  if (!detail) return 'failed';
  const now = Math.floor(Date.now() / 1000);
  // #763 (Codex #767) — a GENUINELY-DELETED offer (a zero-fill cancel runs
  // `delete s.offers[offerId]`) returns a ZERO struct, not a revert. Don't
  // overwrite the row with a zero creator/assets — that would blank out the
  // event-derived creator on the cancelled row. Instead clear `is_stub` so this
  // permanently-unhealable row drops OUT of the `refreshStubOffers` queue
  // instead of taking a turn in it for good. Terminal offers that still HAVE storage
  // (partial-fill cancels, `consumed_by_sale`) read real data and fall through
  // to the normal heal below. Shares the inline OfferCreated-path guard.
  if (
    (detail.creator as string | undefined)?.toLowerCase() ===
    '0x0000000000000000000000000000000000000000'
  ) {
    // #2382 r4 — and a fill of 0 where none is recorded: the protocol deletes
    // an offer's struct only on a ZERO-fill cancel, so 0 is what it consumed,
    // and recording it keeps the row from being re-selected for an unread fill.
    // #4944 r5 — and for a row still marked active, the refinance tag, the due
    // date and the shortest term: an offer the chain does not have targets no
    // loan and names no date, and a NULL in any of them would re-select it
    // every turn and take the budget the loans behind this lane need.
    await env.DB.prepare(
      `UPDATE offers SET is_stub = 0,
              collateral_amount_filled = COALESCE(collateral_amount_filled, '0'),
              collateral_range_stale = 0,
              refinance_target_loan_id = CASE WHEN status = 'active' THEN COALESCE(refinance_target_loan_id, 0) ELSE refinance_target_loan_id END,
              due_by = CASE WHEN status = 'active' THEN COALESCE(due_by, 0) ELSE due_by END,
              min_term_days = CASE WHEN status = 'active' THEN COALESCE(min_term_days, 1) ELSE min_term_days END,
              updated_at = ?,
              ${LAST_EVENT_SET}
       WHERE chain_id = ? AND offer_id = ?`,
    )
      .bind(now, ...lastEventBinds(readPosition(atBlock)), chainId, offerId)
      .run();
    return 'gone';
  }
  const o = detail as {
    creator: Address;
    offerType: number;
    principalLiquidity: number;
    collateralLiquidity: number;
    accepted: boolean;
    assetType: number;
    collateralAssetType: number;
    useFullTermInterest: boolean;
    creatorRiskAndTermsConsent: boolean;
    allowsPartialRepay: boolean;
    lendingAsset: Address;
    amount: bigint;
    interestRateBps: bigint;
    collateralAsset: Address;
    collateralAmount: bigint;
    durationDays: bigint;
    tokenId: bigint;
    positionTokenId: bigint;
    quantity: bigint;
    collateralTokenId: bigint;
    collateralQuantity: bigint;
    prepayAsset: Address;
    amountMax?: bigint;
    amountFilled?: bigint;
    interestRateBpsMax?: bigint;
    collateralAmountMax?: bigint;
    collateralAmountFilled?: bigint;
    // See parallel definition above — #164 createdAt + #195 GTT +
    // #125 fill-mode.
    createdAt?: bigint;
    expiresAt?: bigint;
    fillMode?: number;
    refinanceTargetLoanId?: bigint;
    // #4734 — a borrower request's due date (0 = names a term).
    dueBy?: bigint;
    // The interest schedule: sets the shortest term the offer is takeable at.
    periodicInterestCadence?: number;
  };
  // #749 (Codex #768) — re-derive the offer's CURRENT position-NFT holder
  // authoritatively. A stub offer was inserted with `position_token_id = '0'`
  // (its inline `getOfferDetails` read had failed), so any ERC721 `Transfer` of
  // the offer NFT BEFORE this heal couldn't match (`WHERE position_token_id = ?`)
  // and was missed — `creator_current_owner` is stuck at the OfferCreated seed.
  // Now that we know the real `positionTokenId`, read its owner ONCE so the
  // D1-only wallet routes (and the LoanInitiated creator-side seed that copies
  // this column) see the true holder. One bounded RPC per heal (cron pass, not
  // the hot read path).
  //
  // A FAILED read changes nothing (#2382 r3). This lane no longer heals only
  // stubs: migration 0054 sends every active offer through it, including ones
  // whose holder the Transfer handler already recorded. Writing the creator
  // whenever `ownerOf` did not answer — a revert, or just a dropped request —
  // would hand a transferred offer back to its creator and drop it from the
  // holder's `/offers/by-owner`. So an unanswered read keeps what is stored,
  // and only a row with NOTHING stored (a stub's empty seed) falls back to
  // the creator, the old no-transfer default.
  //
  // An unanswered read also leaves the row marked (`collateral_range_stale`),
  // so the holder is read again. `'gone'` is an answer; a token id of 0 has
  // nothing to read.
  await recordOfferPositionToken(env, chainId, offerId, o.positionTokenId);
  let observedOwner: string | null = null;
  let holderAnswered = o.positionTokenId <= 0n;
  if (o.positionTokenId > 0n) {
    try {
      const holder = await readPositionHolder(client, positionNftForDiamond(diamond), o.positionTokenId, atBlock);
      holderAnswered = true;
      if (holder !== 'gone') observedOwner = holder.toLowerCase();
    } catch {
      // unanswered — keep the stored holder (see above).
    }
  }
  // Null: a row is undated; keep it queued.
  const participants =
    observedOwner === null ? [] : await repairedParticipantStatements(client, env, chainId, o, observedOwner, atBlock);
  const rowDone = holderAnswered && participants !== null;
  const details = env.DB.prepare(
    `UPDATE offers SET
       creator = ?, offer_type = ?, lending_asset = ?, collateral_asset = ?,
       asset_type = ?, collateral_asset_type = ?,
       principal_liquidity = ?, collateral_liquidity = ?, token_id = ?,
       collateral_token_id = ?, quantity = ?, collateral_quantity = ?,
       amount = ?, amount_max = ?, amount_filled = ?,
       interest_rate_bps = ?, interest_rate_bps_max = ?,
       collateral_amount = ?, collateral_amount_max = ?, collateral_amount_filled = ?,
       duration_days = ?, position_token_id = ?,
       prepay_asset = ?, use_full_term_interest = ?,
       creator_fallback_consent = ?, allows_partial_repay = ?,
       created_at = ?, expires_at = ?, fill_mode = ?,
       refinance_target_loan_id = COALESCE(?, refinance_target_loan_id),
       due_by = COALESCE(?, due_by),
       min_term_days = COALESCE(?, min_term_days),
       creator_current_owner = COALESCE(?, NULLIF(creator_current_owner, ''), ?),
       is_stub = 0,
       collateral_range_stale = ?,
       updated_at = ?,
       ${LAST_EVENT_SET}
     WHERE chain_id = ? AND offer_id = ?`,
  )
    .bind(
      o.creator.toLowerCase(),
      o.offerType,
      o.lendingAsset.toLowerCase(),
      o.collateralAsset.toLowerCase(),
      o.assetType,
      o.collateralAssetType,
      o.principalLiquidity,
      o.collateralLiquidity,
      o.tokenId.toString(),
      o.collateralTokenId.toString(),
      o.quantity.toString(),
      o.collateralQuantity.toString(),
      o.amount.toString(),
      (o.amountMax ?? 0n).toString(),
      (o.amountFilled ?? 0n).toString(),
      Number(o.interestRateBps),
      Number(o.interestRateBpsMax ?? 0n),
      o.collateralAmount.toString(),
      effectiveCollateralMax(o.collateralAmount, o.collateralAmountMax),
      o.collateralAmountFilled === undefined ? null : o.collateralAmountFilled.toString(),
      // The row keeps the stored term beside its due_by; reads go through offerTermSql.
      // stored-term: written as stored, never read here as the term.
      Number(o.durationDays),
      o.positionTokenId.toString(),
      o.prepayAsset.toLowerCase(),
      o.useFullTermInterest ? 1 : 0,
      o.creatorRiskAndTermsConsent ? 1 : 0,
      o.allowsPartialRepay ? 1 : 0,
      Number(o.createdAt ?? 0n),
      Number(o.expiresAt ?? 0n),
      Number(o.fillMode ?? 0),
      refinanceTargetFromDetail(o.refinanceTargetLoanId),
      dueByFromDetail(o.dueBy),
      minTermFromDetail(o.periodicInterestCadence),
      observedOwner,
      o.creator.toLowerCase(),
      rowDone ? 0 : 1,
      now,
      // #3921 B2 — a read pinned at the pass's settled block: the row now
      // reflects every event up to the end of it.
      ...lastEventBinds(readPosition(atBlock)),
      chainId,
      offerId,
    );
  // A loan opened meanwhile copied the unconfirmed holder from this offer. One
  // batch: the row leaves the queue only if that copy is corrected too.
  await env.DB.batch([
    details,
    ...(observedOwner === null
      ? []
      : positionHolderStatements(env, chainId, o.positionTokenId.toString(), observedOwner, now, readPosition(atBlock))),
    ...(participants ?? []),
  ]);
  return rowDone ? 'healed' : 'failed';
}

// ──────────────────────────────────────────────────────────────────
// Loan position-NFT token-ID bootstrap.
// ──────────────────────────────────────────────────────────────────

const LOAN_TOKEN_ID_BATCH = 50;

/**
 * Heal lane for stub loan rows. Any loan row flagged `is_stub = 1`
 * (created by the `LoanInitiated` insert path's fail-soft fallback when
 * a companion-event payload was unavailable / a read-back failed) gets
 * its FULL canonical state re-fetched here via `getLoanDetails(loanId)`
 * — asset metadata (asset_type, collateral_asset_type, lending_asset,
 * collateral_asset, duration_days, token_id, collateral_token_id), the
 * position-NFT IDs (lender_token_id, borrower_token_id — needed by the
 * by-lender / by-borrower / claimables endpoints' `ownerOf` multicall
 * and the Transfer handler's WHERE clause), principal, collateral, the
 * periodic-interest fields — then `is_stub` flips to 0 and the row
 * drops out of this predicate forever.
 *
 * `is_stub` mirrors the offers-side flag (migration 0008) and is the
 * authoritative staleness signal — `lender_token_id != '0'` could in
 * principle be legit-but-incomplete, so the explicit boolean is less
 * ambiguous. In steady state this lane rarely fires: the insert path
 * builds the row from the `LoanInitiatedDetails` companion event, so a
 * stub only happens if that event was somehow absent in the scan
 * window — vanishingly rare belt-and-suspenders coverage.
 */
/**
 * #2464 — THE write that settles a loan row from a `LoanSettled` event, for
 * both callers: the event handler during a scan, and the `settleFromLedger`
 * heal for an event the projection missed. One writer, so the two cannot
 * disagree about what a settled row records.
 *
 * - `block` is the event's block. The ledger heal may pass NULL when no
 *   ledgered event is confirmed (#2476 r11). Telling these writes apart from
 *   the reconciliation repair's is NOT left to that shape any more: the
 *   repair stamps an explicit `terminal_by_repair = 1` and its notice
 *   requires it (#2476 r12), because a heal can produce the same null shape
 *   in the same second.
 * - `at` is that block's chain time, or NULL when it is not known — never
 *   the time of the write.
 * - `at`, when given, is the chain's own time for `block` — never a scan
 *   clock — and the write records that as `terminal_at_verified = 1`
 *   (migration 0060). That marker, not the row's shape, is what says a
 *   settlement time is known (#2476 r15).
 * - A row already settled is left alone, EXCEPT where this write knows more
 *   (#2476 r3, r12, r15): a supplied block replaces a missing or DIFFERENT
 *   one (the supplied block is the confirmed canonical event), with its time
 *   or with the time unknown; and on the same block, a verified time
 *   replaces an unverified one (NULL, or a previous Worker's scan clock).
 *   A verified time is never overwritten. Idempotent either way.
 * - ONLY FROM A TERMINAL STATUS (#2476 r12). A row still `active` or
 *   `fallback_pending` that meets `LoanSettled` missed its whole terminal
 *   transition: its amounts and side tables are as stale as its status, and
 *   a status-only write would publish a settled loan still advertising its
 *   listings. The reconciliation repair, which re-reads the loan and clears
 *   the side tables in one batch, owns those rows.
 * - It clears `terminal_by_repair`: the row's terminal state now comes from
 *   the chain's event, not from a repair (see notifications.ts).
 *
 * Returns whether the row changed.
 */
export async function settleLoanRow(
  env: Env,
  chainId: number,
  loanId: number,
  block: number | null,
  at: number | null,
  /** #3921 B2 — what this write is: the LoanSettled event's position, or a
   *  read of the loan's status pinned at the heal's settled block. */
  pos: RowPosition,
): Promise<boolean> {
  // SET expressions read the row as it WAS, so `status` in each CASE is the
  // prior status. The last-event assignment's plain `?`s take the numbers
  // after the highest one before them (?4–?6), so the WHERE clause names its
  // binds ?7 and ?8.
  // `fresh` = this write supplies a block the row does not already name
  // (none recorded, or a different one: the supplied block is the confirmed
  // canonical event, so it replaces an unconfirmed one — #2476 r15).
  const r = await env.DB.prepare(
    `UPDATE loans
        SET terminal_block = CASE WHEN status <> 'settled' OR ?1 IS NOT NULL THEN ?1 ELSE terminal_block END,
            terminal_at = CASE
              WHEN status <> 'settled' THEN ?2
              WHEN ?1 IS NOT NULL AND (terminal_block IS NULL OR terminal_block <> ?1) THEN ?2
              WHEN terminal_at_verified = 0 AND ?2 IS NOT NULL THEN ?2
              ELSE terminal_at
            END,
            terminal_at_verified = CASE
              WHEN status <> 'settled' THEN (?2 IS NOT NULL)
              WHEN ?1 IS NOT NULL AND (terminal_block IS NULL OR terminal_block <> ?1) THEN (?2 IS NOT NULL)
              WHEN terminal_at_verified = 0 AND ?2 IS NOT NULL THEN 1
              ELSE terminal_at_verified
            END,
            status = 'settled', terminal_by_repair = 0, updated_at = ?3,
            ${LAST_EVENT_SET}
      WHERE chain_id = ?7 AND loan_id = ?8
        AND status NOT IN ('active', 'fallback_pending')
        AND (
          status <> 'settled'
          OR (?1 IS NOT NULL AND (terminal_block IS NULL OR terminal_block <> ?1))
          OR (?1 IS NOT NULL AND terminal_block = ?1 AND terminal_at_verified = 0 AND ?2 IS NOT NULL)
        )`,
  )
    .bind(block, at, Math.floor(Date.now() / 1000), ...lastEventBinds(pos), chainId, loanId)
    .run();
  return (r.meta?.changes ?? 0) > 0;
}

/** Rows `settleFromLedger` takes per tick; the rest wait for the next. */
const SETTLE_HEAL_BATCH = 20;
/** Chain reads per healed row: the canonical status read, the event's
 *  receipt, the block read. (Its event lookup and settle write are D1, in
 *  `SETTLE_HEAL_D1_QUERIES`.) */
const SETTLE_HEAL_EXTERNAL = 3;
/** D1 queries the rotation write at the end of a tick costs: the pointer
 *  and the lap's high-water mark, one batch (one subrequest). */
const SETTLE_HEAL_POINTER_D1_QUERIES = 2;
/** D1 queries per healed row (event lookup, settle write), plus the
 *  rotation write the loop reserves. */
const SETTLE_HEAL_D1_QUERIES = 2 + SETTLE_HEAL_POINTER_D1_QUERIES;

/** Whether a heal row may START: its own reads and writes, and still the
 *  rotation-pointer write after it, in both meters. */
function settleRowAffordable(budget: TickBudget): boolean {
  return affords(budget, { external: SETTLE_HEAL_EXTERNAL, d1Queries: SETTLE_HEAL_D1_QUERIES });
}
/** `indexer_cursor.kind` of the heal's rotation pointer (a loan id). */
export const SETTLE_HEAL_CURSOR_KIND = 'settle_heal_rotation';
/** `indexer_cursor.kind` of the current lap's high-water loan id (#2636 r3):
 *  fixed when a lap starts, so loans that end during the lap cannot keep the
 *  walk from ever wrapping back to rows it passed over. 0 = not yet fixed. */
export const SETTLE_HEAL_LAP_END_KIND = 'settle_heal_lap_end';
/** The chain's `LoanStatus.Settled` (see loanStatusProjection.ts). */
const CHAIN_STATUS_SETTLED = 3;

/**
 * #2464 / #2476 r6 — finish the ONE edge #2464 was about: a row the chain has
 * moved from a terminal status to Settled, where the projection still shows
 * the terminal status because the `LoanSettled` handler used to accept only a
 * hand-listed set of prior statuses (and an older Worker still serving
 * through a deploy keeps that behaviour).
 *
 * #2192 — and the edge the scan MISSED ENTIRELY: a `LoanSettled` absent from
 * the ledger too. The chain's own status decides, so the ledger is not a
 * filter on which rows are read; it only dates a confirmed settlement.
 *
 * SCOPE, deliberately narrow. Only rows already in a terminal, unsettled
 * status — repaid, defaulted, liquidated, internal_matched — and only to
 * `settled`, only when the chain reads Settled. Every other terminal→terminal
 * edge stays refused (the chain has no `Liquidated` member, so reading it
 * back could only lose detail). Like the event path's promotion, `settled`
 * does not record how the loan ended; nothing is lost that the event path
 * would have kept. A row ALREADY settled is never
 * revisited, whatever its provenance (#2476 r18, root fix): re-dating settled
 * rows was a second job on this lane, and every review round from r13 to r18
 * found another edge of it (quota starvation, orphaned blocks, rotation). A
 * settlement whose time could not be verified stays UNKNOWN, which is what
 * the routes serve, and a replayed `LoanSettled` still fills it through
 * `settleLoanRow`. For these the terminal
 * handler has already done everything a close does (amounts, side tables;
 * calendar reminders only ever read `active` rows), so settling is a status
 * and date change and nothing more. An ACTIVE row with a ledgered
 * `LoanSettled` is not this lane's: it missed its whole terminal, and the
 * reconciliation repair, which re-reads the full loan and clears side
 * tables, owns that (an earlier revision took those rows too and inherited
 * every duty the repair already has, one review round at a time).
 *
 * CANONICAL, not just ledgered. The ledger is append-only, so an event from
 * a block later reorganised away stays in it. Two checks, both against the
 * chain: `getLoanDetails` at the pass's settled block must say Settled, and
 * the `LoanSettled` whose block becomes `terminal_block` must be one whose
 * transaction receipt the node returns AT that block (#2476 r7) — so a
 * discarded event can supply neither the status nor the provenance. The
 * ledger's candidates are tried newest first; a candidate that could not be
 * READ leaves the row exactly as it is for the next lap, and when every
 * candidate was read and none is confirmed (or there is none) the status
 * lands with its block and time unknown.
 *
 * DATED by a fresh read of that event's block, never by the ledger's
 * `block_at`, which holds the scan's wall-clock sentinel when the original
 * read failed. A failed read settles it with the time unknown — the chain
 * has confirmed the event, and unknown is the honest date.
 *
 * BUDGET: the reservations here are normal figures for a SOFT stop, as for
 * the other heal lanes (`healRowAffordable`) — a read the client retries
 * costs more than any fixed figure says. What is guaranteed is narrower and
 * is what matters: the settle write, after which the row is never selected
 * again, is issued only while the live budget still covers it and the
 * pointer write, so a settled row is not left unreported by this lane's own
 * spending (#2476 r8–r10).
 *
 * ROTATING, so no set of rows can hold the batch: a pointer in
 * `indexer_cursor` walks the candidates by loan id and wraps, so a row the
 * chain does not confirm, or whose read keeps failing, is revisited only
 * once per lap. Each row is its own try, so ids already settled are
 * reported even when a later row throws.
 *
 * ORPHANS (#2636 r1). A row whose read answers the zero struct is a loan the
 * chain does not have; it is withdrawn into `loan_orphans` by the same move
 * the reconciliation pass makes for live rows (`withdrawOrphanLoan`).
 *
 * Returns the ids it settled or withdrew: the caller reports them as status
 * updates and hints them (#2476 r4), or connected holders would keep the
 * stale status until a poll.
 */
export async function settleFromLedger(
  client: PublicClient,
  diamond: Address,
  env: Env,
  chainId: number,
  budget: TickBudget,
  /** The pass's settled block — the canonical state every read is pinned to. */
  atBlock: bigint,
): Promise<number[]> {
  // #2476 r10 — the setup itself: the rotation read (pointer, lap end and the
  // chain's highest loan id, one batch), the page read, and the rotation
  // write an empty page can require.
  if (!affords(budget, { external: 0, d1Queries: 4 + SETTLE_HEAL_POINTER_D1_QUERIES })) return [];
  const [pointerRes, lapEndRes, maxRes] = await env.DB.batch([
    env.DB.prepare(`SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?`).bind(
      chainId,
      SETTLE_HEAL_CURSOR_KIND,
    ),
    env.DB.prepare(`SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?`).bind(
      chainId,
      SETTLE_HEAL_LAP_END_KIND,
    ),
    env.DB.prepare(`SELECT MAX(loan_id) AS m FROM loans WHERE chain_id = ?`).bind(chainId),
  ]);
  const pointer = Number((pointerRes?.results?.[0] as { last_block?: number } | undefined)?.last_block ?? 0);
  const storedLapEnd = Number((lapEndRes?.results?.[0] as { last_block?: number } | undefined)?.last_block ?? 0);
  // #2636 r3 — A LAP HAS A FIXED END. It is set from the chain's highest
  // indexed loan id when a lap starts and kept until the walk wraps, so rows
  // that end during the lap (all at higher ids) wait for the next lap instead
  // of extending this one forever and starving the lower ids it passed over.
  const lapEnd =
    pointer > 0 && storedLapEnd > 0
      ? storedLapEnd
      : Number((maxRes?.results?.[0] as { m?: number | null } | undefined)?.m ?? 0);
  // Each status branch is driven by the status index from the pointer, so a
  // tick costs one page of CANDIDATES, never a walk over every loan on the
  // chain (#2476 r13). INDEXED BY pins the plan: on a database without
  // ANALYZE statistics SQLite would otherwise range-scan the primary key
  // from the pointer.
  //
  // #2192 — NO LEDGER PREFILTER. This page used to take only rows whose
  // ledger holds a `LoanSettled`, which healed a settlement the projection
  // had dropped and left one the scan MISSED ENTIRELY (absent from the
  // ledger too) reading repaid / defaulted / liquidated forever, claims
  // outstanding on a loan the chain calls Settled. The chain read below is
  // what decides, so every terminal-unsettled row is a candidate; the
  // ledger is consulted only to DATE a confirmed settlement, and a
  // settlement with no confirmed event lands with its block and time
  // unknown (`canonicalSettlementBlock` answers 'unconfirmed'). A row the
  // chain still calls terminal costs its one status read and is passed
  // over until the next lap.
  //
  // #2636 r1 — ONE BOUNDED PAGE PER STATUS, merged. With no prefilter the
  // candidate set is every ended-but-unsettled loan (long-lived unclaimed
  // ones included), and an `IN (...)` over the status index ordered by
  // `loan_id` alone has SQLite collect and sort ALL of it before the LIMIT.
  // Each branch below walks its own status's index range in `loan_id`
  // order and stops at the page size, so the outer sort only ever sees
  // four pages: the cost of a lap is a page, whatever the backlog.
  const res = await env.DB.prepare(
    `SELECT loan_id, status FROM (
        SELECT * FROM (SELECT loan_id, status FROM loans INDEXED BY idx_loans_chain_status_loan
                        WHERE chain_id = ?1 AND status = 'repaid' AND loan_id > ?2 AND loan_id <= ?4 ORDER BY loan_id LIMIT ?3)
        UNION ALL
        SELECT * FROM (SELECT loan_id, status FROM loans INDEXED BY idx_loans_chain_status_loan
                        WHERE chain_id = ?1 AND status = 'defaulted' AND loan_id > ?2 AND loan_id <= ?4 ORDER BY loan_id LIMIT ?3)
        UNION ALL
        SELECT * FROM (SELECT loan_id, status FROM loans INDEXED BY idx_loans_chain_status_loan
                        WHERE chain_id = ?1 AND status = 'liquidated' AND loan_id > ?2 AND loan_id <= ?4 ORDER BY loan_id LIMIT ?3)
        UNION ALL
        SELECT * FROM (SELECT loan_id, status FROM loans INDEXED BY idx_loans_chain_status_loan
                        WHERE chain_id = ?1 AND status = 'internal_matched' AND loan_id > ?2 AND loan_id <= ?4 ORDER BY loan_id LIMIT ?3)
      )
      ORDER BY loan_id
      LIMIT ?3`,
  )
    .bind(chainId, pointer, SETTLE_HEAL_BATCH, lapEnd)
    .all<{ loan_id: number; status: string }>();
  const rows = res.results ?? [];
  const healed: number[] = [];
  const undated: number[] = [];
  const withdrawn: number[] = [];
  let reached = pointer;
  for (const row of rows) {
    // #2476 r8 — the row AND the pointer write after the loop. Running out of
    // budget at that write could end the invocation before this returns, and
    // a row settled here is never selected again, so its report would be lost.
    if (!settleRowAffordable(budget)) break;
    const before = reached;
    reached = row.loan_id;
    try {
      const detail = (await client.readContract({
        address: diamond,
        abi: DIAMOND_LOAN_DETAILS_ABI,
        functionName: 'getLoanDetails',
        args: [BigInt(row.loan_id)],
        blockNumber: atBlock,
      })) as { id?: number | bigint; status: number | bigint };
      // #2636 r1 — the zero struct: the chain has NO loan with this id at
      // the settled block (the reconciliation pass's own existence test).
      // Its status field reads 0 (Active), so without this check the row
      // was simply passed over, and a phantom already published as ended
      // stayed published for good: the existence-checking rotation only
      // walks live rows. It is withdrawn by the same move that rotation
      // makes (`loanOrphans.ts`), under the same live-budget check as a
      // settle write, and reported the same way.
      if (Number(detail.id ?? 0) === 0) {
        // #2636 r3 — the move's whole cost (both of its batches, every
        // statement in them) and still the rotation write after it.
        const canAfford = orphanMoveAffords(budget, { external: 0, d1Queries: SETTLE_HEAL_POINTER_D1_QUERIES });
        if (!canAfford(ORPHAN_MOVE_COST)) {
          reached = before;
          break;
        }
        if (await withdrawOrphanLoan(env.DB, chainId, diamond, row.loan_id, row.status, atBlock, Math.floor(Date.now() / 1000), canAfford)) {
          withdrawn.push(row.loan_id);
        }
        continue;
      }
      if (Number(detail.status) !== CHAIN_STATUS_SETTLED) continue;
      const provenance = await canonicalSettlementBlock(client, diamond, env, chainId, row.loan_id, budget);
      if (provenance === null) continue; // a candidate could not be read — next lap
      // #2476 r11 — every candidate was read and none is confirmed (the node
      // prunes old receipts, or the ledgered event was reorganised away and
      // its replacement is not ledgered yet). The STATUS is still what the
      // chain says at the settled head, so it lands; the block and time stay
      // unknown rather than taken from an unconfirmed event, and a later
      // replay of a confirmed LoanSettled fills them (settleLoanRow).
      const block = provenance === 'unconfirmed' ? null : provenance;
      let at: number | null = null;
      if (block !== null) {
        try {
          at = Number((await client.getBlock({ blockNumber: BigInt(block) })).timestamp);
        } catch {
          at = null;
        }
      }
      // #2476 r10 — re-check the LIVE budget before the one write that takes
      // the row out of this selection for good. The row's reservation is a
      // normal figure, not a bound (the client retries a failed read), so if
      // the reads ran over, stop here: the row stays unsettled, the pointer
      // stays before it, and the next lap does it with room to report it.
      if (!affords(budget, { external: 0, d1Queries: 1 + SETTLE_HEAL_POINTER_D1_QUERIES })) {
        reached = before;
        break;
      }
      // The status is the chain's, read at the settled block; the ledger only
      // dates it.
      if (await settleLoanRow(env, chainId, row.loan_id, block, at, readPosition(atBlock))) {
        healed.push(row.loan_id);
        if (block === null) undated.push(row.loan_id);
      }
    } catch (err) {
      console.warn(`[chainIndexer] ledger settlement heal: loan ${row.loan_id} on chain ${chainId} retried next lap`, redactedError(err));
    }
  }
  // A short page means the walk reached the end: wrap. Otherwise resume after
  // the last row this tick reached.
  const next = rows.length < SETTLE_HEAL_BATCH && reached === (rows.at(-1)?.loan_id ?? pointer) ? 0 : reached;
  // #2476 r12 — and only while the LIVE budget still covers it: a read that
  // failed after retries can have spent the reserve, and a write past the
  // ceiling could end the invocation before the ids above are returned. A
  // skipped write only repeats a page next tick.
  if (
    next !== pointer &&
    affords(budget, { external: 0, d1Queries: SETTLE_HEAL_POINTER_D1_QUERIES })
  ) {
    // #2476 r7 — a failed pointer write must not lose the ids above: those
    // rows are settled and will never be selected again, so this return is
    // the only report they get. The walk merely repeats a page next tick.
    try {
      const t = Math.floor(Date.now() / 1000);
      // The pointer and the lap end together: a wrap clears the end (0), so
      // the next lap fixes a fresh one.
      const upsert = `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(chain_id, kind) DO UPDATE SET last_block = excluded.last_block, updated_at = excluded.updated_at`;
      await env.DB.batch([
        env.DB.prepare(upsert).bind(chainId, SETTLE_HEAL_CURSOR_KIND, next, t),
        env.DB.prepare(upsert).bind(chainId, SETTLE_HEAL_LAP_END_KIND, next === 0 ? 0 : lapEnd, t),
      ]);
    } catch (err) {
      console.warn(`[chainIndexer] ledger settlement heal: rotation pointer not saved on chain ${chainId}`, redactedError(err));
    }
  }
  // #2636 r1 — the report says what each settlement rests on: every one is
  // the chain's own status at the settled head; only some are also dated by
  // a confirmed `LoanSettled`, and the rest land with block and time unknown.
  if (healed.length > 0) {
    console.log(
      `[chainIndexer] settled ${healed.length} loan(s) on chain ${chainId} from the chain's status at block ${atBlock}: ` +
        `${healed.length - undated.length} dated by a confirmed LoanSettled, ` +
        `${undated.length} with block and time unknown${undated.length > 0 ? ` (${undated.join(', ')})` : ''}`,
    );
  }
  if (withdrawn.length > 0) {
    console.warn(
      `[chainIndexer] withdrew ${withdrawn.length} ended loan row(s) on chain ${chainId} that the chain has no loan for ` +
        `at block ${atBlock}, into loan_orphans (kept whole there; restore by re-inserting row_json): ${withdrawn.join(', ')}`,
    );
  }
  return [...healed, ...withdrawn];
}

/** Settled rows the existence sweep reads per tick, budget permitting. */
const SETTLED_EXISTENCE_BATCH = 5;
/** `indexer_cursor.kind` of the settled-row existence sweep's pointer and of
 *  its lap's high-water loan id (#2636 r4). */
export const SETTLED_EXISTENCE_CURSOR_KIND = 'settled_existence_rotation';
export const SETTLED_EXISTENCE_LAP_END_KIND = 'settled_existence_lap_end';
/** The sweep's rotation write: pointer and lap end, one batch. */
const SETTLED_EXISTENCE_POINTER_D1_QUERIES = 2;

/**
 * #2636 r4 — existence only, for rows already SETTLED.
 *
 * The reconciliation pass existence-checks live rows and the settlement heal
 * ended-but-unsettled ones; a settled row is read by neither, so a phantom
 * that was indexed as initiated AND settled from a stretch later reorganised
 * away (possible while the scan read up to a guessed head, before #2201)
 * stayed published for good. This rotation reads each settled row at the
 * settled head and withdraws one the chain has no loan for, by the same move
 * (`loanOrphans.ts`). It never writes a healthy settled row: a settlement's
 * recorded block and time are left exactly as they are.
 *
 * Last of the heal lanes and small (`SETTLED_EXISTENCE_BATCH` reads), so it
 * spends what the tick has left rather than competing with the heals that
 * correct a status. A lap has a fixed end, as the settlement heal's does.
 * A read that fails stops the page there, and the next page starts after that
 * row: a row that keeps failing costs its turn once a lap, and the rows behind
 * it are still read (#4944 r5).
 *
 * Returns the ids it withdrew, for the caller to report and hint.
 */
export async function sweepSettledExistence(
  client: PublicClient,
  diamond: Address,
  env: Env,
  chainId: number,
  budget: TickBudget,
  /** The pass's settled block. */
  atBlock: bigint,
): Promise<number[]> {
  // The rotation read, the page read, one row's read (the only chain read),
  // and the rotation write.
  if (!affords(budget, { external: 1, d1Queries: 4 + 1 + SETTLED_EXISTENCE_POINTER_D1_QUERIES })) return [];
  const [pointerRes, lapEndRes, maxRes] = await env.DB.batch([
    env.DB.prepare(`SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?`).bind(
      chainId,
      SETTLED_EXISTENCE_CURSOR_KIND,
    ),
    env.DB.prepare(`SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?`).bind(
      chainId,
      SETTLED_EXISTENCE_LAP_END_KIND,
    ),
    env.DB.prepare(
      `SELECT MAX(loan_id) AS m FROM loans INDEXED BY idx_loans_chain_status_loan WHERE chain_id = ? AND status = 'settled'`,
    ).bind(chainId),
  ]);
  const pointer = Number((pointerRes?.results?.[0] as { last_block?: number } | undefined)?.last_block ?? 0);
  const storedLapEnd = Number((lapEndRes?.results?.[0] as { last_block?: number } | undefined)?.last_block ?? 0);
  const lapEnd =
    pointer > 0 && storedLapEnd > 0
      ? storedLapEnd
      : Number((maxRes?.results?.[0] as { m?: number | null } | undefined)?.m ?? 0);
  const res = await env.DB.prepare(
    `SELECT loan_id FROM loans INDEXED BY idx_loans_chain_status_loan
      WHERE chain_id = ? AND status = 'settled' AND loan_id > ? AND loan_id <= ?
      ORDER BY loan_id
      LIMIT ?`,
  )
    .bind(chainId, pointer, lapEnd, SETTLED_EXISTENCE_BATCH)
    .all<{ loan_id: number }>();
  const rows = res.results ?? [];
  const withdrawn: number[] = [];
  let reached = pointer;
  for (const row of rows) {
    // The row's read, and still the rotation write after it.
    if (!affords(budget, { external: 1, d1Queries: SETTLED_EXISTENCE_POINTER_D1_QUERIES })) break;
    let detail: { id?: number | bigint };
    try {
      detail = (await client.readContract({
        address: diamond,
        abi: DIAMOND_LOAN_DETAILS_ABI,
        functionName: 'getLoanDetails',
        args: [BigInt(row.loan_id)],
        blockNumber: atBlock,
      })) as { id?: number | bigint };
    } catch (err) {
      console.warn(`[chainIndexer] settled-row existence sweep: loan ${row.loan_id} on chain ${chainId} unread; retried next lap`, redactedError(err));
      reached = row.loan_id;
      break;
    }
    if (Number(detail.id ?? 0) === 0) {
      const canAfford = orphanMoveAffords(budget, { external: 0, d1Queries: SETTLED_EXISTENCE_POINTER_D1_QUERIES });
      if (!canAfford(ORPHAN_MOVE_COST)) break;
      try {
        if (await withdrawOrphanLoan(env.DB, chainId, diamond, row.loan_id, 'settled', atBlock, Math.floor(Date.now() / 1000), canAfford)) {
          withdrawn.push(row.loan_id);
        }
      } catch (err) {
        console.warn(`[chainIndexer] settled-row existence sweep: loan ${row.loan_id} on chain ${chainId} not withdrawn; retried next lap`, redactedError(err));
        reached = row.loan_id;
        break;
      }
    }
    reached = row.loan_id;
  }
  const next = rows.length < SETTLED_EXISTENCE_BATCH && reached === (rows.at(-1)?.loan_id ?? pointer) ? 0 : reached;
  if (next !== pointer && affords(budget, { external: 0, d1Queries: SETTLED_EXISTENCE_POINTER_D1_QUERIES })) {
    try {
      const t = Math.floor(Date.now() / 1000);
      const upsert = `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(chain_id, kind) DO UPDATE SET last_block = excluded.last_block, updated_at = excluded.updated_at`;
      await env.DB.batch([
        env.DB.prepare(upsert).bind(chainId, SETTLED_EXISTENCE_CURSOR_KIND, next, t),
        env.DB.prepare(upsert).bind(chainId, SETTLED_EXISTENCE_LAP_END_KIND, next === 0 ? 0 : lapEnd, t),
      ]);
    } catch (err) {
      console.warn(`[chainIndexer] settled-row existence sweep: rotation pointer not saved on chain ${chainId}`, redactedError(err));
    }
  }
  if (withdrawn.length > 0) {
    console.warn(
      `[chainIndexer] withdrew ${withdrawn.length} SETTLED loan row(s) on chain ${chainId} that the chain has no loan for ` +
        `at block ${atBlock}, into loan_orphans (kept whole there; restore by re-inserting row_json): ${withdrawn.join(', ')}`,
    );
  }
  return withdrawn;
}

/** topic0 of `LoanSettled(uint256 indexed loanId)`, from the compiled ABI. */
const LOAN_SETTLED_TOPIC = toEventSelector(
  EVENT_ABI.find((e) => e.name === 'LoanSettled') as AbiEvent,
);

/**
 * The block of a ledgered `LoanSettled` for `loanId` that the chain confirms:
 * its transaction's receipt, as the node returns it now, is successful, in
 * that same block, and CARRIES the event — a log from this Diamond with the
 * `LoanSettled` topic and this loan id (#2476 r9). A transaction re-included
 * at the same height against different state need not emit it any more.
 * Newest first, because a replacement after a reorg is the later row.
 *
 * Three answers (#2476 r11): the confirmed block; `'unconfirmed'` when every
 * candidate was READ and none is confirmed (receipt not found, or found
 * without the event) — the caller then settles with the provenance unknown;
 * and `null` when a candidate could not be read at all (a transport error, or
 * the budget ran out first) — the caller then writes nothing this lap.
 *
 * The first receipt is in the row's reserved cost. Each further candidate
 * is tried only while the budget still covers it AND the rest of the row
 * (block read, settle write, the rotation-pointer write) — so a loan with
 * several ledgered candidates cannot push that pointer write past the
 * ceiling (#2476 r9).
 */
async function canonicalSettlementBlock(
  client: PublicClient,
  diamond: Address,
  env: Env,
  chainId: number,
  loanId: number,
  budget: TickBudget,
): Promise<number | 'unconfirmed' | null> {
  const candidates = await env.DB.prepare(
    `SELECT block_number, tx_hash FROM activity_events
      WHERE chain_id = ? AND loan_id = ? AND kind = 'LoanSettled'
      ORDER BY block_number DESC, log_index DESC`,
  )
    .bind(chainId, loanId)
    .all<{ block_number: number; tx_hash: string }>();
  const loanTopic = pad(toHex(BigInt(loanId)), { size: 32 }).toLowerCase();
  let first = true;
  for (const c of candidates.results ?? []) {
    // receipt + block read on the chain, settle write + pointer write in D1
    if (!first && !affords(budget, { external: 2, d1Queries: 1 + SETTLE_HEAL_POINTER_D1_QUERIES })) return null;
    first = false;
    let receipt;
    try {
      receipt = await client.getTransactionReceipt({ hash: c.tx_hash as `0x${string}` });
    } catch (err) {
      // Not found is an ANSWER (reorganised away, or pruned); anything else is
      // a read that failed, which decides nothing.
      if ((err as { name?: string })?.name === 'TransactionReceiptNotFoundError') continue;
      return null;
    }
    if (receipt.status !== 'success' || Number(receipt.blockNumber) !== c.block_number) continue;
    const carries = receipt.logs.some(
      (log) =>
        log.address.toLowerCase() === diamond.toLowerCase() &&
        log.topics[0]?.toLowerCase() === LOAN_SETTLED_TOPIC.toLowerCase() &&
        log.topics[1]?.toLowerCase() === loanTopic,
    );
    if (carries) return c.block_number;
  }
  return 'unconfirmed';
}

/**
 * #3879 — fill a loan's opening parties (`init_lender` / `init_borrower`,
 * migration 0118) from its own `LoanInitiated` record in the activity
 * ledger, wherever they are still unknown. Every insert path writes them, so
 * this finds rows only where something older wrote the loan: the previous
 * Worker, still serving between the migration and the new publish. It
 * writes once per row (`init_lender IS NULL`) and never changes a value
 * already there, so the parties stay the opening event's whatever a later
 * sale does. A row with no ledger record stays unknown, and an unknown loan
 * is not left out of rate figures. D1 only, no RPC.
 */
export async function repairOpeningParties(env: Env, chainId: number): Promise<number> {
  const res = await env.DB.prepare(
    `UPDATE loans /* last-event: unchanged — fills the opening parties from the loan's own LoanInitiated record, which is older than any later event the row names */
        SET init_lender = (
              SELECT LOWER(json_extract(ae.args_json, '$.lender'))
                FROM activity_events ae
               WHERE ae.chain_id = loans.chain_id AND ae.loan_id = loans.loan_id
                 AND ae.kind = 'LoanInitiated'
               ORDER BY ae.block_number, ae.log_index LIMIT 1),
            init_borrower = (
              SELECT LOWER(json_extract(ae.args_json, '$.borrower'))
                FROM activity_events ae
               WHERE ae.chain_id = loans.chain_id AND ae.loan_id = loans.loan_id
                 AND ae.kind = 'LoanInitiated'
               ORDER BY ae.block_number, ae.log_index LIMIT 1)
      WHERE chain_id = ?
        AND init_lender IS NULL
        AND EXISTS (
          SELECT 1 FROM activity_events ae
           WHERE ae.chain_id = loans.chain_id AND ae.loan_id = loans.loan_id
             AND ae.kind = 'LoanInitiated'
             AND json_extract(ae.args_json, '$.lender') IS NOT NULL
        )`,
  )
    .bind(chainId)
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * #2461 r4 — clear `init_principal_unbacked` on every row of `chainId` whose
 * `init_principal` the append-only `LoanInitiated` ledger now confirms.
 *
 * Why derived and re-run rather than stamped once: migration 0056 defaults
 * the flag to 1 (unbacked) so that a row written by ANY code path that does
 * not vouch for its value — including the previous Worker, which keeps
 * serving between 0056's apply and this Worker's publish — starts out
 * withheld from readers. The insert paths in this file stamp 0 because they
 * take the value from the event itself; everything else converges here as
 * soon as its ledger row exists (a loan row can land a moment before its
 * ledger row). The update can only ever CLEAR the flag, and only to a value
 * the chain's own initiation event carries, so a reduced principal written
 * from a chain-head read never becomes "backed". Bounded by the partial
 * index on flagged rows, so a tick with nothing flagged costs one index
 * probe.
 */
export async function reverifyInitPrincipal(env: Env, chainId: number): Promise<number> {
  const res = await env.DB.prepare(
    `UPDATE loans /* last-event: unchanged — clears a review flag once the LoanInitiated record confirms the stored value; no figure changes */
        SET init_principal_unbacked = 0
      WHERE chain_id = ?
        AND init_principal_unbacked = 1
        AND init_principal IS NOT NULL
        AND EXISTS (
          SELECT 1
            FROM activity_events ae
           WHERE ae.chain_id = loans.chain_id
             AND ae.loan_id  = loans.loan_id
             AND ae.kind = 'LoanInitiated'
             AND json_extract(ae.args_json, '$.principal') = loans.init_principal
        )`,
  )
    .bind(chainId)
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * #2467 — clear `init_terms_unbacked` on every row of `chainId` whose
 * `init_rate_bps` AND `init_duration_days` the ledger's
 * `LoanInitiatedDetails` for that loan now carries. The rate/duration twin
 * of {@link reverifyInitPrincipal}: it can only CLEAR the flag, and only to
 * values the chain's own initiation event carries, so a value stamped from a
 * chain-head read after an extension never becomes "backed". The details
 * rows carry the loan id inside `args_json` (no `loan_id` ref), the shape
 * 0032 reads. Bounded by the partial index on flagged rows; each flagged row
 * is one probe of `idx_activity_initiated_details_loan` (0058), whose
 * expression the loan-id comparison below must keep matching exactly.
 */
export async function reverifyInitTerms(env: Env, chainId: number): Promise<number> {
  const res = await env.DB.prepare(
    `UPDATE loans /* last-event: unchanged — clears a review flag once the LoanInitiatedDetails record confirms the stored terms; no figure changes */
        SET init_terms_unbacked = 0
      WHERE chain_id = ?
        AND init_terms_unbacked = 1
        AND init_rate_bps IS NOT NULL
        AND init_duration_days IS NOT NULL
        AND EXISTS (
          SELECT 1
            FROM activity_events ae
           WHERE ae.chain_id = loans.chain_id
             AND ae.kind = 'LoanInitiatedDetails'
             AND CAST(json_extract(ae.args_json, '$.loanId') AS INTEGER) = loans.loan_id
             AND CAST(json_extract(ae.args_json, '$.details.interestRateBps') AS INTEGER) = loans.init_rate_bps
             AND CAST(json_extract(ae.args_json, '$.details.durationDays') AS INTEGER) = loans.init_duration_days
        )`,
  )
    .bind(chainId)
    .run();
  return res.meta?.changes ?? 0;
}

async function refreshStubLoans(
  client: PublicClient,
  diamond: Address,
  chainId: number,
  env: Env,
  budget: TickBudget,
  /** #2201 — the settled block the heal reads at, never the moving tip. */
  atBlock: bigint,
): Promise<number> {
  let healed = 0;
  // The same soft stop as `refreshStubOffers`, and run last for the same reason.
  if (!healRowAffordable(budget, STUB_SELECTION_COST)) return 0;
  const stale = await env.DB.prepare(
    `SELECT loan_id FROM loans
     WHERE chain_id = ? AND is_stub = 1
     ORDER BY (loan_id > COALESCE((SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?), -1)) DESC, loan_id ASC
     LIMIT ?`,
  )
    .bind(chainId, chainId, LOAN_HEAL_ROTATION_KIND, LOAN_TOKEN_ID_BATCH)
    .all<{ loan_id: number }>();
  let failed = 0;
  let lastTried: number | null = null;
  for (const row of stale.results ?? []) {
    if (failed >= MAX_FAILED_ROWS || !healRowAffordable(budget, withRotationSave(LOAN_DETAIL_REFRESH_COST))) break;
    lastTried = row.loan_id;
    try {
      const detail = (await client.readContract({
        address: diamond,
        abi: DIAMOND_LOAN_DETAILS_ABI,
        functionName: 'getLoanDetails',
        args: [BigInt(row.loan_id)],
        blockNumber: atBlock,
      })) as {
        assetType: number;
        collateralAssetType: number;
        principalAsset: Address;
        collateralAsset: Address;
        durationDays: bigint;
        tokenId: bigint;
        collateralTokenId: bigint;
        lenderTokenId: bigint;
        borrowerTokenId: bigint;
        principal: bigint;
        collateralAmount: bigint;
        interestRateBps: bigint;
        startTime: bigint;
        allowsPartialRepay: boolean;
        periodicInterestCadence: number;
        lastPeriodicInterestSettledAt: bigint;
      };
      // T-034 — capture the Periodic Interest Payment fields at the
      // same getLoanDetails bootstrap so the pre-notify cron lane
      // can filter by cadence + compute the next checkpoint without
      // re-fetching the loan struct on every pass.
      //
      // Also heal asset fields (asset_type, lending_asset, etc.) in
      // case the row was inserted via the stub-fallback path with
      // is_stub = 1 and zero/placeholder asset metadata. The
      // `getLoanDetails` return now carries everything, so a single
      // RPC + UPDATE restores the row to canonical state and flips
      // is_stub back to 0.
      // init_* snapshot heal: COALESCE never overwrites a snapshot the
      // insert path already stamped (the stub path stamps init_principal
      // from the event), and only fills the still-NULL rate/duration a
      // stub insert couldn't know. BEST-EFFORT: this read is CURRENT
      // state, not init-block-pinned — a stub loan mutated (extended /
      // partial-repaid) before this heal lane reaches it would stamp
      // post-mutation terms. Acceptable: stubs are vanishingly rare
      // (companion event in the same tx), heal runs on the next tick,
      // and mutations inside that window are rarer still.
      // THE SAME mutable set the #2101 repair writes — one builder, so
      // "which columns does a chain post-image correct?" is answered once
      // (#2190 r6). `init_*` stays COALESCE-only here: the executed terms
      // at origination are immutable history, filled in when missing and
      // never overwritten.
      const mutable = mutableLoanColumnsFromDetail(detail as Record<string, unknown>);
      const updated = await env.DB.prepare(
        `UPDATE loans SET ${mutable.assignments.join(', ')},
                          init_principal = COALESCE(init_principal, ?),
                          init_rate_bps = COALESCE(init_rate_bps, ?),
                          init_duration_days = COALESCE(init_duration_days, ?),
                          is_stub = 0,
                          updated_at = ?,
                          ${LAST_EVENT_SET}
         WHERE chain_id = ? AND loan_id = ?`,
      )
        .bind(
          ...mutable.values,
          detail.principal.toString(),
          Number(detail.interestRateBps),
          Number(detail.durationDays),
          Math.floor(Date.now() / 1000),
          // #3921 B2 — the read is pinned at the pass's settled block.
          ...lastEventBinds(readPosition(atBlock)),
          chainId,
          row.loan_id,
        )
        .run();
      if ((updated.meta?.changes ?? 0) > 0) healed++;
    } catch (err) {
      console.error(`[chainIndexer] getLoanDetails(${row.loan_id}) failed`, redactedError(err));
      // Soft-skip: leave row at is_stub = 1, retried on its next turn.
      failed++;
    }
  }
  if (lastTried !== null) await saveRotation(env.DB, chainId, LOAN_HEAL_ROTATION_KIND, lastTried);
  return healed;
}

// ──────────────────────────────────────────────────────────────────
// Phase B — loan-domain handler.
// ──────────────────────────────────────────────────────────────────

/**
 * Rate Desk phase 2 (#1130) — append ONE participation row (append-only
 * history; never updated, never deleted). Called from every site where a
 * wallet becomes the holder of a loan position:
 *   - LoanInitiated (all three insert paths) — both parties from the
 *     current-owner projection at that moment (a pre-accept offer-NFT buyer
 *     is the participant, not the exited creator);
 *   - the position-NFT Transfer handler — the recipient of a live transfer;
 *   - LoanSold / LoanSaleCompleted / LoanObligationTransferred — token-id
 *     MIGRATIONS (burn old + mint fresh): the plain Transfer handler can't
 *     attribute the fresh token to the loan before the row's token-id column
 *     is repointed, so these handlers append the new party themselves.
 *
 * INSERT OR IGNORE onto PK (chain_id, loan_id, wallet, role, from_at) makes
 * re-scans / webhook replays / the 0032 backfill idempotent (the same event
 * re-observed carries the same block timestamp → same from_at → no-op),
 * while a wallet RE-acquiring a role it previously held appends a fresh row
 * at the new timestamp — Codex #1139 round-4: with from_at outside the PK
 * the reacquisition was silently dropped, so the by-participant route's
 * MAX(from_at) ordering never surfaced it. The zero address (burns) is
 * never a participant. Wallets stored lowercase (repo convention).
 */
/** A wallet as `loan_participants` stores it — lowercase 0x-40-hex — or
 *  null for anything that is not a holder (malformed, or the zero address a
 *  burn transfers to). One rule for both writers of the table. */
function participantWallet(wallet: string | null | undefined): string | null {
  const w = (wallet || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(w)) return null;
  if (w === '0x0000000000000000000000000000000000000000') return null;
  return w;
}

/**
 * #4145 part 2b — an offer's position token id, kept after the offer's row is
 * pruned (`offer_position_token`): the statement's lender share follows the
 * token's transfers to say who held the offer's money. Fixed at creation, so
 * written once; an unknown id (0) writes nothing.
 */
async function recordOfferPositionToken(env: Env, chainId: number, offerId: number, tokenId: bigint): Promise<void> {
  if (tokenId <= 0n) return;
  await env.DB.prepare(
    `INSERT OR IGNORE INTO offer_position_token (chain_id, offer_id, token_id) VALUES (?, ?, ?)`,
  )
    .bind(chainId, offerId, tokenId.toString())
    .run();
}

async function recordLoanParticipant(
  env: Env,
  chainId: number,
  loanId: number,
  wallet: string,
  role: 'lender' | 'borrower',
  fromAt: number,
  pos: RowPosition,
): Promise<void> {
  const w = participantWallet(wallet);
  if (w === null) return;
  // #3921 B2 — a participation row is written once, by the event that made
  // the wallet a holder, and never changes: it names that event.
  await env.DB.prepare(
    `INSERT OR IGNORE INTO loan_participants
       (chain_id, loan_id, wallet, role, from_at,
        last_event_block, last_event_tx_index, last_event_log_index)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(chainId, loanId, w, role, fromAt, ...lastEventBinds(pos))
    .run();
}

/**
 * The ONE rule for a new loan row's initial position holders (both insert
 * paths). In order, per side:
 *   1. the recipient of that token's mint in this batch (`NFTMinted`, the
 *      loan's own transaction): authoritative, and the only source for a
 *      match slice's fresh tokens (#3205, #3318 Codex r4), which never equal
 *      the offer's token;
 *   2. a token REUSED from the creator's offer (a direct accept): the offer's
 *      current holder (#749), since its NFT may have moved before the accept;
 *   3. the event's origination party.
 */
async function seedPositionOwners(
  env: Env,
  chainId: number,
  offerId: number,
  mintedTo: ReadonlyMap<string, string>,
  sides: { lenderTok: string; borrowerTok: string; lender: string; borrower: string },
): Promise<{ lenderOwner: string; borrowerOwner: string }> {
  let lenderOwner = mintedTo.get(sides.lenderTok) ?? sides.lender;
  let borrowerOwner = mintedTo.get(sides.borrowerTok) ?? sides.borrower;
  const lenderMinted = mintedTo.has(sides.lenderTok);
  const borrowerMinted = mintedTo.has(sides.borrowerTok);
  if (lenderMinted && borrowerMinted) return { lenderOwner, borrowerOwner };
  const offerRow = await env.DB.prepare(
    `SELECT position_token_id, creator_current_owner FROM offers
      WHERE chain_id = ? AND offer_id = ?`,
  )
    .bind(chainId, offerId)
    .first<{ position_token_id: string; creator_current_owner: string }>();
  if (offerRow?.creator_current_owner) {
    const creatorTok = String(offerRow.position_token_id);
    if (creatorTok !== '0' && creatorTok === sides.lenderTok && !lenderMinted) {
      lenderOwner = offerRow.creator_current_owner;
    } else if (creatorTok !== '0' && creatorTok === sides.borrowerTok && !borrowerMinted) {
      borrowerOwner = offerRow.creator_current_owner;
    }
  }
  return { lenderOwner, borrowerOwner };
}

/**
 * Insert a `LoanInitiated` row and seed its initiation participants in ONE
 * D1 batch, so the two land together or not at all (#2221, Codex #2836 r6).
 *
 * The seeds may be written only by the pass that writes the row: a replay
 * recomputes the holders from the MUTABLE offers projection, which a later
 * Transfer may have advanced, and seeding then would backdate the later
 * holder to the loan's start (Codex #1139 round-5 P2). That rule used to be
 * "seed when this INSERT changed a row", checked after the insert committed,
 * so anything that stopped the handler between the insert and the seeds (a
 * request refused for want of allowance, a failed statement) left a loan
 * whose replay could never seed it: its INSERT OR IGNORE then changes
 * nothing. The batch removes the window. Each seed carries the same rule in
 * SQL, `WHERE NOT EXISTS` the loan row, and runs BEFORE the insert inside the
 * transaction, so a first pass seeds and a replay of a committed row does not.
 * A batch is charged and refused whole (`subrequestBudget.ts`), so a refusal
 * cannot land between its statements either.
 *
 * Returns whether the row was new.
 */
async function insertInitiatedLoan(
  env: Env,
  chainId: number,
  loanId: number,
  insert: D1PreparedStatement,
  participants: readonly { wallet: string | null | undefined; role: 'lender' | 'borrower' }[],
  fromAt: number,
  pos: RowPosition,
): Promise<boolean> {
  const seeds: D1PreparedStatement[] = [];
  for (const { wallet, role } of participants) {
    const w = participantWallet(wallet);
    if (w === null) continue;
    seeds.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO loan_participants
           (chain_id, loan_id, wallet, role, from_at,
            last_event_block, last_event_tx_index, last_event_log_index)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
          WHERE NOT EXISTS (SELECT 1 FROM loans WHERE chain_id = ? AND loan_id = ?)`,
      ).bind(chainId, loanId, w, role, fromAt, ...lastEventBinds(pos), chainId, loanId),
    );
  }
  const results = await env.DB.batch([...seeds, insert]);
  return (results[results.length - 1]?.meta?.changes ?? 0) > 0;
}

// Exported for the loan-status-projection unit test (#1293): the HF
// terminal branches flip `loans.status` off the event alone (no RPC), so a
// focused test can drive them with a stub client over the sqlite D1 shim.
export async function processLoanLogs(
  logs: DecodedLog[],
  env: Env,
  chainId: number,
  blockTimestamps: Map<bigint, number>,
  client: PublicClient,
  diamond: Address,
): Promise<{
  newLoans: number;
  statusUpdates: number;
  entitlementUpdates: number;
  ownershipTransfers: number;
}> {
  // Walk in scan order so a LoanInitiated and a LoanRepaid in the
  // same window (cron caught up after a stretch of downtime) write
  // the row first then flip status second.
  let newLoans = 0;
  let statusUpdates = 0;
  // RPC read-diet PR 0 — see the ChainIndexerResult field docs. Data-only
  // row mutations and current-owner re-points each get a counter so a scan
  // containing ONLY such events still broadcasts a push key.
  let entitlementUpdates = 0;
  let ownershipTransfers = 0;
  const now = Math.floor(Date.now() / 1000);

  // Pre-index the `LoanInitiatedDetails` companions by loanId. Every
  // `LoanInitiated` is emitted alongside a `LoanInitiatedDetails` in
  // the same tx (so always in the same scan window) — its `details`
  // tuple is the self-sufficient row payload (asset metadata, rates,
  // token ids, …), so the `LoanInitiated` handler can build the whole
  // row from the event without a `getLoanDetails` RPC read-back (which
  // is what produces stub rows when it rate-limits). Pre-computing the
  // map here means the lookup works regardless of the relative log
  // order of the two events within the tx.
  const loanDetailsByLoanId = new Map<number, Record<string, unknown>>();
  // #3205 (#3318 Codex r4) — who each position token minted in this batch was
  // minted to, from the Diamond's own `NFTMinted` (emitted in the loan's own
  // transaction). The loan seeding reads
  // it first, so a fresh token's holder comes from the mint, never from
  // token-id reuse.
  const mintedTo = new Map<string, string>();
  // #4537 — a basket loan's legs, from BasketLegsOpened (emitted with its
  // LoanInitiated, which names collateral 0 for a basket, while
  // LoanInitiatedDetails leaves the single collateral fields empty). The
  // event is the basket loan's collateral statement: every leg with the
  // opening cap it opened under and the lender's stated cap. It does not
  // carry the borrower's line bound, so each leg's bound is written unknown
  // and the legs lane reads it from `getLoanCollateral` (collateralLegs.ts).
  const basketLegsOpened: { loanId: bigint; blockNumber: bigint; legs: CollateralLeg[] }[] = [];
  // #4537 part E — each basket loan leg's tier and line at opening, from
  // BasketLegsStamped (the same step). Written once; never changes after.
  const basketLegsStamped: { loanId: number; pos: RowPosition; tiers: number[]; lines: number[] }[] = [];
  for (const log of logs) {
    if (log.eventName === 'BasketLegsStamped') {
      const sa = log.args as Record<string, unknown>;
      basketLegsStamped.push({
        loanId: Number(sa.loanId as bigint),
        pos: eventPosition(log),
        tiers: (sa.tiers as readonly (number | bigint)[]).map(Number),
        lines: (sa.linesBps as readonly (number | bigint)[]).map(Number),
      });
    } else if (log.eventName === 'BasketLegsOpened') {
      const ba = log.args as Record<string, unknown>;
      const assets = ba.assets as readonly Address[];
      const amounts = ba.amounts as readonly bigint[];
      const opening = ba.openingCapsBps as readonly (number | bigint)[];
      const lender = ba.lenderCapsBps as readonly (number | bigint)[];
      basketLegsOpened.push({
        loanId: ba.loanId as bigint,
        blockNumber: log.blockNumber,
        legs: assets.map((asset, i) => ({
          asset: asset.toLowerCase(),
          amount: BigInt(amounts[i] ?? 0n),
          openingCapBps: Number(opening[i] ?? 0),
          lenderCapBps: Number(lender[i] ?? 0),
          minLineBps: null,
        })),
      });
    } else if (log.eventName === 'LoanInitiatedDetails') {
      const la = log.args as Record<string, unknown>;
      const det = la.details as Record<string, unknown> | undefined;
      if (det) loanDetailsByLoanId.set(Number(la.loanId as bigint), det);
    } else if (log.eventName === 'NFTMinted') {
      const ma = log.args as Record<string, unknown>;
      mintedTo.set(String(ma.tokenId as bigint), String(ma.owner as string).toLowerCase());
    }
  }

  // Rate Desk (#1129) — (loanId, offerId) pairs initiated in this batch.
  // After the log loop, each is checked against the initiating offer's
  // `is_sale_vehicle` flag and the loans row marked to match, covering all
  // three LoanInitiated insert paths (companion / read-back / stub) with one
  // idempotent correlated UPDATE.
  //
  // Since #1503 item 26 the sale vehicle emits no `LoanInitiated`, so no row
  // is created for it and this correlation finds nothing to mark on new
  // sales. It is retained for the rows created BEFORE that change, which
  // still need the flag for the tape/candle exclusion.
  //
  // The vehicle's id is not published anywhere else either (Codex #1825 r1):
  // `OfferAccepted` on a sale accept now carries the REAL loan id, so the
  // activity reference this indexer stores from that event resolves to a loan
  // row that exists. Before that it carried the vehicle's own id, which no
  // `loans` row ever matched.
  const initiatedPairs: Array<{ loanId: number; offerId: number }> = [];

  // #1782 — safety-net status edges, DEFERRED to after the log loop.
  //
  // Applying them inline was a P1 (Codex round 1). `LibLifecycle.transition`
  // emits `LoanStatusChanged` from inside `EncumbranceMutateFacet.terminalize*`,
  // so on an internal match it carries a LOWER log index than the outer
  // `InternalMatchExecuted` and is therefore processed FIRST. Its guarded
  // UPDATE and `applyMatch`'s share the same `status IN
  // ('active','fallback_pending')` predicate, so writing here first consumed
  // the guard and `applyMatch`'s write — the one that also refreshes the
  // absolute `principal`/`collateral_amount` from a block-pinned read — matched
  // zero rows and silently did nothing.
  //
  // Deferring makes this what a safety net is by definition: it acts only where
  // no specific handler did. Every specific handler runs first, and the guard
  // below then no-ops on any row they already terminalized.
  //
  // LAST edge per loan wins, which is load-bearing rather than incidental. For
  // a claim-time match settling in one block (Active → InternalMatched →
  // Settled) the last edge is `settled`, which is the chain's end-of-block
  // truth and matches what `applyMatch`'s block-pinned read projects. Taking
  // the FIRST edge would strand the row at `internal_matched`, since
  // `LoanSettled` only promotes an already-terminal row and would not correct
  // it — that is the #762 / #766 behaviour this must not regress.
  const deferredStatusEdges = new Map<
    number,
    { terminal: string; blockNumber: bigint; pos: RowPosition }
  >();
  // #2476 r18 — loans whose `LoanSettled` is in THIS scan. The settlement
  // handler owns their Settled edge: it settles a terminal row and leaves an
  // active one to the reconciliation repair, which re-reads the whole loan.
  // The safety net must not then promote that active row to settled behind
  // the handler's back, or the repair never selects it and its amounts stay
  // stale.
  const loanSettledInScan = new Set<number>();

  for (const log of logs) {
    const a = log.args;
    if (log.eventName === 'LoanInitiated') {
      const loanId = Number(a.loanId as bigint);
      const offerId = Number(a.offerId as bigint);
      initiatedPairs.push({ loanId, offerId });
      const blockAt = chainTimeOf(blockTimestamps, log.blockNumber);
      const lender = (a.lender as string).toLowerCase();
      const borrower = (a.borrower as string).toLowerCase();
      // Bare LoanInitiated carries (loanId, offerId, lender, borrower,
      // principal, collateralAmount); the LoanInitiatedDetails companion
      // (pre-indexed above) carries the rest of the row.
      const principal = (a.principal as bigint).toString();
      const collateralAmount = (a.collateralAmount as bigint).toString();

      // ── Primary path: build the whole row from the companion event ──
      // No `getLoanDetails` RPC at insert time → no stub-on-rate-limit.
      // `lenderTokenId` / `borrowerTokenId` are present once the contract
      // change carrying them (commit 8376a69) is deployed; until then
      // they're undefined → insert '0' + is_stub=1 and let
      // `refreshStubLoans` backfill just those two fields on a later
      // tick. `startTime` / `lastPeriodicInterestSettledAt` aren't in the
      // event (block.timestamp lives in the log envelope) — at loan
      // creation both equal block.timestamp, so use `blockAt`.
      const det = loanDetailsByLoanId.get(loanId);
      if (det) {
        const lenderTok =
          det.lenderTokenId !== undefined ? String(det.lenderTokenId as bigint) : '0';
        const borrowerTok =
          det.borrowerTokenId !== undefined ? String(det.borrowerTokenId as bigint) : '0';
        const isStub =
          det.lenderTokenId !== undefined && det.borrowerTokenId !== undefined ? 0 : 1;
        // #749 — seed the CREATOR side's current-owner from the offer, not the
        // event. `LoanFacet._mintCounterpartyPosition` REUSES the creator's
        // offer-position NFT as one loan side's token (and mints a fresh token
        // for the acceptor); the event's `lender`/`borrower` is the origination
        // record (`loan.lender = offer.creator`), so if that offer NFT was
        // transferred on the secondary market BEFORE accept, its true holder is
        // `offers.creator_current_owner`. The creator side is whichever loan
        // token equals the offer's `position_token_id`; the acceptor side keeps
        // the event party (a fresh mint to them — also re-set by its mint
        // Transfer). Falls back to the event party when the offer row isn't
        // resolvable yet (no-transfer case is identical anyway). The frontend's
        // on-chain verify is the authoritative backstop for the residual stub /
        // same-batch race.
        const { lenderOwner, borrowerOwner } = await seedPositionOwners(env, chainId, offerId, mintedTo, {
          lenderTok,
          borrowerTok,
          lender,
          borrower,
        });
        // #2467 — `init_terms_unbacked = 0`: this path takes the rate and
        // duration from the `LoanInitiatedDetails` event itself, so the
        // initiation terms are backed. The other insert paths leave the
        // DEFAULT 1 for `reverifyInitTerms` to clear against the ledger.
        const insert = env.DB.prepare(
          `INSERT OR IGNORE INTO loans
            (chain_id, loan_id, offer_id, status, lender, borrower,
             principal, collateral_amount,
             asset_type, collateral_asset_type, lending_asset, collateral_asset,
             duration_days, token_id, collateral_token_id,
             lender_token_id, borrower_token_id,
             interest_rate_bps, start_time, allows_partial_repay,
             periodic_interest_cadence, last_period_settled_at,
             lender_current_owner, borrower_current_owner,
             is_stub,
             init_principal, init_rate_bps, init_duration_days,
             start_block, start_at, updated_at, init_principal_unbacked, init_terms_unbacked,
             init_lender, init_borrower,
             last_event_block, last_event_tx_index, last_event_log_index,
             grace_schedule)
           VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            chainId,
            loanId,
            offerId,
            lender,
            borrower,
            principal,
            collateralAmount,
            Number(det.assetType ?? 0),
            Number(det.collateralAssetType ?? 0),
            String((det.principalAsset as string | undefined) ?? '0x0000000000000000000000000000000000000000').toLowerCase(),
            String((det.collateralAsset as string | undefined) ?? '0x0000000000000000000000000000000000000000').toLowerCase(),
            // stored-term: a loan's own term, not an offer's.
            Number(det.durationDays ?? 0n),
            String((det.tokenId as bigint | undefined) ?? 0n),
            String((det.collateralTokenId as bigint | undefined) ?? 0n),
            lenderTok,
            borrowerTok,
            Number(det.interestRateBps ?? 0n),
            blockAt,
            det.allowsPartialRepay ? 1 : 0,
            Number(det.periodicInterestCadence ?? 0),
            blockAt,
            // Creator side from the offer's current holder, acceptor side from
            // the event party (see the #749 note above). A later Transfer for
            // these tokenIds still overwrites.
            lenderOwner,
            borrowerOwner,
            isStub,
            // Immutable initiation-term snapshot (Codex #1139 round-5 P2):
            // same values as the mutable columns AT INSERT TIME. The
            // candle endpoint reads these; no mutation handler (PartialRepaid /
            // SwapToRepayPartialExecuted / InternalMatchExecuted /
            // LoanTermsChanged) may ever touch them — a fill's executed terms
            // are history, not state.
            principal,
            Number(det.interestRateBps ?? 0n),
            // stored-term: a loan's own term, not an offer's.
            Number(det.durationDays ?? 0n),
            Number(log.blockNumber),
            blockAt,
            now,
            // #3879 — the opening event's two parties, written once (0118).
            lender,
            borrower,
            ...lastEventBinds(eventPosition(log)),
            // The schedule every date of this loan is looked up in, for its life.
            graceScheduleOf(det),
          );
        // #1130 — seed participation from the current-owner projection at
        // init (lenderOwner/borrowerOwner already resolve a pre-accept
        // offer-NFT buyer above), in the same batch as the row and only by
        // the pass that writes it (see insertInitiatedLoan): on a REPLAY the
        // projection may already point at a later holder, and seeding would
        // backdate them to the loan's original blockAt. The original pass
        // recorded the true init participants; the Transfer handler records
        // later holders at their own timestamps.
        const freshInsert = await insertInitiatedLoan(
          env,
          chainId,
          loanId,
          insert,
          [
            { wallet: lenderOwner, role: 'lender' },
            { wallet: borrowerOwner, role: 'borrower' },
          ],
          blockAt,
          eventPosition(log),
        );
        if (freshInsert) newLoans++;
        continue;
      }

      // ── Fallback A: companion event absent (shouldn't happen — it's
      //    emitted in the same tx) — fall back to the getLoanDetails
      //    read-back. ──
      type LoanDetail = {
        lender: Address;
        borrower: Address;
        assetType: number;
        collateralAssetType: number;
        principalAsset: Address;
        collateralAsset: Address;
        durationDays: bigint;
        tokenId: bigint;
        collateralTokenId: bigint;
        lenderTokenId: bigint;
        borrowerTokenId: bigint;
        principal: bigint;
        collateralAmount: bigint;
        interestRateBps: bigint;
        startTime: bigint;
        allowsPartialRepay: boolean;
        periodicInterestCadence: number;
        lastPeriodicInterestSettledAt: bigint;
      };
      let loanDetail: LoanDetail | null = null;
      try {
        loanDetail = (await client.readContract({
          address: diamond,
          abi: DIAMOND_LOAN_DETAILS_ABI,
          functionName: 'getLoanDetails',
          args: [BigInt(loanId)],
        })) as LoanDetail;
      } catch (err) {
        console.error(
          `[chainIndexer] LoanInitiatedDetails missing for loan ${loanId} AND getLoanDetails read-back failed; stub INSERT`,
          redactedError(err),
        );
      }
      if (loanDetail) {
        // #749 mirror (Codex #1139 round-5 P3) — resolve the CREATOR
        // side's current owner from the offers-table projection, exactly
        // like the primary path above: the creator's offer-position NFT
        // is REUSED as one loan side's token, so if it was sold on the
        // secondary market BEFORE accept, getLoanDetails' origination
        // parties name the EXITED creator, not the actual holder — and
        // refreshStubLoans later only heals metadata, never participants
        // or owners. The creator side is whichever loan token equals the
        // offer's position_token_id; falls back to the read-back parties
        // when the offer row isn't resolvable (identical in the
        // no-pre-accept-transfer common case).
        const { lenderOwner, borrowerOwner } = await seedPositionOwners(env, chainId, offerId, mintedTo, {
          lenderTok: loanDetail.lenderTokenId.toString(),
          borrowerTok: loanDetail.borrowerTokenId.toString(),
          lender: loanDetail.lender.toLowerCase(),
          borrower: loanDetail.borrower.toLowerCase(),
        });
        const insert = env.DB.prepare(
          `INSERT OR IGNORE INTO loans
            (chain_id, loan_id, offer_id, status, lender, borrower,
             principal, collateral_amount,
             asset_type, collateral_asset_type, lending_asset, collateral_asset,
             duration_days, token_id, collateral_token_id,
             lender_token_id, borrower_token_id,
             interest_rate_bps, start_time, allows_partial_repay,
             periodic_interest_cadence, last_period_settled_at,
             lender_current_owner, borrower_current_owner,
             is_stub,
             init_principal, init_rate_bps, init_duration_days,
             start_block, start_at, updated_at, init_principal_unbacked,
             init_lender, init_borrower,
             last_event_block, last_event_tx_index, last_event_log_index,
             grace_schedule)
           VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            chainId,
            loanId,
            offerId,
            loanDetail.lender.toLowerCase(),
            loanDetail.borrower.toLowerCase(),
            loanDetail.principal.toString(),
            loanDetail.collateralAmount.toString(),
            loanDetail.assetType,
            loanDetail.collateralAssetType,
            loanDetail.principalAsset.toLowerCase(),
            loanDetail.collateralAsset.toLowerCase(),
            Number(loanDetail.durationDays),
            loanDetail.tokenId.toString(),
            loanDetail.collateralTokenId.toString(),
            loanDetail.lenderTokenId.toString(),
            loanDetail.borrowerTokenId.toString(),
            Number(loanDetail.interestRateBps),
            Number(loanDetail.startTime),
            loanDetail.allowsPartialRepay ? 1 : 0,
            Number(loanDetail.periodicInterestCadence ?? 0),
            Number(loanDetail.lastPeriodicInterestSettledAt ?? 0n),
            // Creator side from the offer's current holder (see the #749
            // mirror note above), acceptor side from the read-back party.
            lenderOwner,
            borrowerOwner,
            // Immutable initiation-term snapshot. The principal comes from
            // the bare LoanInitiated itself, as on every other insert path
            // (#2461 r3): this read-back is UNPINNED (chain head), so when
            // the indexer is catching up a partial repayment or a match may
            // already have reduced `loanDetail.principal`, and stamping that
            // would serve the remainder as what the loan started with. The
            // rate and duration below still come from the read-back — the
            // event does not carry them — with the same catch-up caveat the
            // stub heal states for an extension.
            principal,
            Number(loanDetail.interestRateBps),
            Number(loanDetail.durationDays),
            Number(log.blockNumber),
            blockAt,
            now,
            // #3879 — the opening EVENT's parties, not the read-back's: the
            // read-back is unpinned, and a sale may already have moved a side.
            lender,
            borrower,
            // #3921 B2 — the figures come from that unpinned read-back, whose
            // block cannot be named, so the row's provenance is unknown until
            // an event or a pinned read next writes it.
            ...lastEventBinds(UNKNOWN_POSITION),
            graceScheduleOf(loanDetail),
          );
        // #1130 — participation seed via the offer-projection resolution
        // above, written with the row by the pass that writes it, for the
        // same replay reason as the primary path (insertInitiatedLoan).
        const freshInsert = await insertInitiatedLoan(
          env,
          chainId,
          loanId,
          insert,
          [
            { wallet: lenderOwner, role: 'lender' },
            { wallet: borrowerOwner, role: 'borrower' },
          ],
          blockAt,
          eventPosition(log),
        );
        if (freshInsert) newLoans++;
        continue;
      }

      // ── Fallback B: stub INSERT (is_stub=1) — refreshStubLoans heals. ──
      // init_principal comes from the event (immutable snapshot — the bare
      // LoanInitiated carries it); init_rate_bps / init_duration_days stay
      // NULL here (the event doesn't carry them) and refreshStubLoans
      // COALESCE-stamps them on heal.
      const insert = env.DB.prepare(
        `INSERT OR IGNORE INTO loans
          (chain_id, loan_id, offer_id, status, lender, borrower,
           principal, collateral_amount,
           asset_type, collateral_asset_type, lending_asset, collateral_asset,
           duration_days, token_id, collateral_token_id,
           lender_current_owner, borrower_current_owner,
           is_stub, init_principal,
           start_block, start_at, updated_at, init_principal_unbacked,
           init_lender, init_borrower,
           last_event_block, last_event_tx_index, last_event_log_index)
         VALUES (?, ?, ?, 'active', ?, ?, ?, ?, 0, 0, '0x', '0x', 0, '0', '0', ?, ?, 1, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      )
        .bind(
          chainId,
          loanId,
          offerId,
          lender,
          borrower,
          principal,
          collateralAmount,
          lender,
          borrower,
          principal,
          Number(log.blockNumber),
          blockAt,
          now,
          lender,
          borrower,
          ...lastEventBinds(eventPosition(log)),
        );
      // #1130 — participation seed from the event parties (all the stub
      // path has). Same-tx mint Transfers can't attribute these (the stub
      // row's token ids are '0'), so this write is the only seed here. The
      // event parties themselves are replay-stable, but the stub path takes
      // the same one route as the other two (insertInitiatedLoan): init
      // participants are seeded exactly once, with the row, by the pass
      // that writes it.
      const freshInsert = await insertInitiatedLoan(
        env,
        chainId,
        loanId,
        insert,
        [
          { wallet: lender, role: 'lender' },
          { wallet: borrower, role: 'borrower' },
        ],
        blockAt,
        eventPosition(log),
      );
      if (freshInsert) newLoans++;
    } else if (log.eventName === 'LoanRepaid') {
      // Full repay (or a FallbackPending-cure repay). On-chain this is
      // a transition to Repaid; the indexer's `status = 'active'` guard
      // in flipLoanStatus is fine — through any fallback episode the D1
      // status stays 'active' (we don't mirror FallbackPending), so the
      // terminal Repaid still applies.
      const r = await flipLoanStatus(env, chainId, a, log, 'repaid');
      if (r) statusUpdates++;
      // T-086 step 12 — clear any live prepay-listing row.
      await _clearClosedLoanSideTables(env, chainId, Number(a.loanId as bigint));
    } else if (log.eventName === 'SwapToRepayExecuted') {
      // T-090 Sub 2 — borrower swap-to-repay full close. The contract
      // path transitions Active→Repaid (same status flip as `LoanRepaid`)
      // and atomically calls `LibPrepayCleanup.clearActiveListing`. Mirror
      // the LoanRepaid handler exactly.
      const r = await flipLoanStatus(env, chainId, a, log, 'repaid');
      if (r) statusUpdates++;
      await _clearClosedLoanSideTables(env, chainId, Number(a.loanId as bigint));
    } else if (log.eventName === 'SwapToRepayIntentCommitted') {
      // T-090 v1.1 (#389) Sub 2 (#417) — intent-based commit. INSERT
      // a `swap_to_repay_intents` row keyed by (chain_id, loan_id);
      // the loan stays Active in `loans`. At most one live commit
      // per loan is enforced on-chain by `IntentAlreadyCommitted`,
      // so `INSERT OR REPLACE` is safe — a "replace" can only occur
      // through a fill / cancel that the dispatcher would have
      // processed earlier in the same batch, OR through a stale
      // reorg replay (in which case the row content is identical).
      // Stamp `committed_at` with the block timestamp (Codex round-1
      // PR #421 P2 — on a cold-start backfill the worker's `now` is
      // far ahead of the actual on-chain commit time and would make
      // backfilled pending intents look newly committed).
      const blockAt = chainTimeOf(blockTimestamps, log.blockNumber);
      await env.DB.prepare(
        `INSERT OR REPLACE INTO swap_to_repay_intents
           (chain_id, loan_id, order_hash, committed_by,
            maker_amount, taker_amount, deadline,
            committed_at, committed_tx_hash,
            committed_block, committed_log_index,
            last_event_block, last_event_tx_index, last_event_log_index)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          chainId,
          Number(a.loanId as bigint),
          (a.orderHash as string).toLowerCase(),
          (a.committedBy as string).toLowerCase(),
          String(a.makerAmount as bigint),
          String(a.takerAmount as bigint),
          Number(a.deadline as bigint),
          blockAt,
          log.transactionHash,
          // #3205 — the point the intent opened, for its moved verdict.
          Number(log.blockNumber),
          Number(log.logIndex),
          // #3921 B2 — the row is the commit and is replaced whole, so it
          // names the commit (never a forward-only merge: the figures and
          // the position must come from the same event).
          ...lastEventBinds(eventPosition(log)),
        )
        .run();
    } else if (log.eventName === 'SwapToRepayIntentFilled') {
      // T-090 v1.1 Sub 2 — Fusion solver filled the intent; the
      // diamond's postInteraction ran the canonical settlement
      // waterfall atomically. Loan transitions Active→Repaid, the
      // active prepay-listing (if any) is cleared, and the intent
      // row is deleted. Mirrors `SwapToRepayExecuted` exactly for
      // the loan-side state machine, plus the intent-row cleanup.
      const loanId = Number(a.loanId as bigint);
      // Codex round-1 PR #421 P2 — look up the originating
      // `committed_by` from the intent row BEFORE we delete it so
      // the participants resolver can attribute the successful fill
      // to the borrower's activity feed (Fusion's solver is the
      // tx-side caller but the borrower owns the close-out
      // semantically).
      const intentRow = await env.DB.prepare(
        `SELECT committed_by FROM swap_to_repay_intents
         WHERE chain_id = ? AND loan_id = ?`,
      )
        .bind(chainId, loanId)
        .first<{ committed_by: string } | null>();
      if (intentRow?.committed_by) {
        // Stash on the args object so the participants resolver
        // (Phase C) can read it without a second SQL round-trip.
        (a as Record<string, unknown>).committedBy = intentRow.committed_by;
      }
      const r = await flipLoanStatus(env, chainId, a, log, 'repaid');
      if (r) statusUpdates++;
      // The loan CLOSED here, so the shared close-out cleanup covers both
      // the prepay listing and this fill's own intent row — the separate
      // intent DELETE this branch used to carry is inside it. The
      // `committed_by` read above still happens first, which is the one
      // ordering constraint `_clearClosedLoanSideTables` documents.
      // #3334 — a grace-period sale order fills through the same route, so
      // name its end before the close-out's catch-all would call it closed.
      await _endGraceSaleOrder(env, chainId, a.orderHash as string, 'filled', null, log, blockTimestamps);
      await _clearClosedLoanSideTables(env, chainId, loanId);
    } else if (log.eventName === 'SwapToRepayIntentCancelled') {
      // T-090 v1.1 Sub 2 — borrower cancel OR permissionless
      // `cancelExpired` poke. Loan stays Active (the cancel only
      // tears down the v1.1 commit; since #1566 slice 3 no collateral
      // moves, the lot never left the borrower vault). Delete the intent row — and ONLY that: this is
      // not a close, so the loan's prepay listing survives it.
      await _deleteSwapToRepayIntent(env, chainId, Number(a.loanId as bigint));
      // #3334 — an expired grace-period sale order is torn down by the same
      // permissionless cancel; only a row with this order hash is touched.
      await _endGraceSaleOrder(env, chainId, a.orderHash as string, 'cancelled', a.cancelledBy as string, log, blockTimestamps);
    } else if (log.eventName === 'SwapToRepayIntentForceCancelled') {
      // T-090 v1.1 Sub 2 — HF-liquidation OR time-default path
      // force-cancelled the intent. The lender-protection action
      // proceeds in the same tx via downstream events
      // (HFLiquidationTriggered / LoanDefaulted etc.) — those handlers do
      // the loan-side flip and its cleanup. Here we just delete the
      // intent row.
      await _deleteSwapToRepayIntent(env, chainId, Number(a.loanId as bigint));
      // #3334 — the default at grace end force-cancels a grace-period sale
      // order the same way.
      await _endGraceSaleOrder(env, chainId, a.orderHash as string, 'force_cancelled', null, log, blockTimestamps);
    } else if (log.eventName === 'GraceSaleOrderPosted') {
      // #3334 — a grace-period sale order: the holder's own, or the one
      // anyone may post inside grace. Nothing about the loan changes until a
      // fill, which closes it through SwapToRepayIntentFilled. One row per
      // order hash, written whole from its posting. An ended order stays
      // ended when an earlier posting is read again: only a posting later
      // than the row's last event opens it. A rebuild clears the rows first.
      const namedTaker = (a.namedTaker as string).toLowerCase();
      await env.DB.prepare(
        `INSERT OR REPLACE INTO grace_sale_orders
           (chain_id, order_hash, loan_id, poster, lot, start_price,
            min_price, start_time, end_time, named_taker, by_anyone, route,
            sizing, posted_tx_hash, posted_block, posted_log_index,
            ended_at, end_reason, ended_by, ended_tx_hash,
            last_event_block, last_event_tx_index, last_event_log_index)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                NULL, NULL, NULL, NULL, ?, ?, ?
          WHERE NOT EXISTS (
            SELECT 1 FROM grace_sale_orders g
             WHERE g.chain_id = ? AND g.order_hash = ? AND g.ended_at IS NOT NULL
               AND (g.last_event_block, g.last_event_log_index) >= (?, ?))`,
      )
        .bind(
          chainId,
          (a.orderHash as string).toLowerCase(),
          Number(a.loanId as bigint),
          (a.poster as string).toLowerCase(),
          String(a.lot as bigint),
          String(a.startPrice as bigint),
          String(a.minPrice as bigint),
          Number(a.startTime as bigint),
          Number(a.endTime as bigint),
          /^0x0{40}$/.test(namedTaker) ? null : namedTaker,
          (a.byAnyone as boolean) ? 1 : 0,
          Number(a.route),
          Number(a.sizing),
          log.transactionHash,
          Number(log.blockNumber),
          Number(log.logIndex),
          ...lastEventBinds(eventPosition(log)),
          chainId,
          (a.orderHash as string).toLowerCase(),
          Number(log.blockNumber),
          Number(log.logIndex),
        )
        .run();
    } else if (log.eventName === 'GraceSaleOrderEnded') {
      // #3334 — the order was taken down without a fill: by the holder, or
      // by another step on the loan that it gave way to. The row names which.
      // The loan does not change here; the step has its own event.
      await _endGraceSaleOrder(env, chainId, a.orderHash as string, graceSaleEndReason(Number(a.reason)), a.by as string, log, blockTimestamps);
    } else if (log.eventName === 'SwapToRepayIntentEndedByStep') {
      // A standing swap-to-repay order gave way to another step on the loan.
      // Only the order ends; the step states what it did in its own event,
      // so any collateral listing of the loan is left to that event.
      await _deleteSwapToRepayIntent(env, chainId, Number(a.loanId as bigint));
    } else if (log.eventName === 'LoanPreclosedDirect') {
      // Preclose Option 1 — borrower closes early. Transition Active→Repaid.
      const r = await flipLoanStatus(env, chainId, a, log, 'repaid');
      if (r) statusUpdates++;
      await _clearClosedLoanSideTables(env, chainId, Number(a.loanId as bigint));
    } else if (log.eventName === 'OffsetCompleted') {
      // Preclose Option 3 — offsetWithNewOffer + completeOffset. The
      // *original* loan transitions Active→Repaid (the new loan emits
      // its own LoanInitiated). Keyed by `originalLoanId`, not `loanId`.
      const origLoanId = Number(a.originalLoanId as bigint);
      const r = await flipLoanStatus(
        env,
        chainId,
        a,
        log,
        'repaid',
        origLoanId,
      );
      if (r) statusUpdates++;
      await _clearClosedLoanSideTables(env, chainId, origLoanId);
    } else if (log.eventName === 'LoanRefinanced') {
      // Refinance — the *old* loan transitions Active→Repaid (the new
      // loan emits its own LoanInitiated). Keyed by `oldLoanId`.
      const oldLoanId = Number(a.oldLoanId as bigint);
      const r = await flipLoanStatus(
        env,
        chainId,
        a,
        log,
        'repaid',
        oldLoanId,
      );
      if (r) statusUpdates++;
      await _clearClosedLoanSideTables(env, chainId, oldLoanId);
    } else if (log.eventName === 'GraceScheduleSet') {
      // A numbered grace schedule. Number 0 is the one built into the
      // contracts and is announced when it is put back in force; the code
      // knows it, so it is not stored. No other number is ever set twice.
      const number = Number(a.number as bigint | number);
      if (number !== 0) {
        await env.DB.prepare(
          `INSERT INTO grace_schedules (chain_id, number, rows_json) VALUES (?, ?, ?)
           ON CONFLICT (chain_id, number) DO UPDATE SET rows_json = excluded.rows_json`,
        )
          .bind(chainId, number, graceBucketsToJson(a.rows as readonly GraceBucket[]))
          .run();
      }
    } else if (log.eventName === 'LoanTermsChanged') {
      // #4192 — an open loan has new terms: an extension within both sides'
      // limits, or a change both sides agreed. Rate, start and days change
      // in place; no NFT or status change. The event carries the post-state
      // values for all three so we can update the row without a follow-up
      // `getLoanDetails` read.
      // NEVER touch init_rate_bps / init_duration_days here — the
      // executed fill's terms are immutable history the candle
      // endpoint reads (Codex #1139 round-5 P2; migration 0032 §2).
      const loanId = Number(a.loanId as bigint);
      const changed = await env.DB.prepare(
        `UPDATE loans
            SET interest_rate_bps = ?,
                start_time = ?,
                duration_days = ?,
                updated_at = ?,
                ${LAST_EVENT_SET}
          WHERE chain_id = ? AND loan_id = ?`,
      )
        .bind(
          Number(a.newRateBps as bigint),
          Number(a.newStartTime as bigint),
          Number(a.newDurationDays as bigint),
          Math.floor(Date.now() / 1000),
          ...lastEventBinds(eventPosition(log)),
          chainId,
          loanId,
        )
        .run();
      // RPC read-diet PR 0 — data-only mutation must still broadcast
      // `loan.updated` (no status transition counts it otherwise).
      if ((changed.meta?.changes ?? 0) > 0) entitlementUpdates++;
      // Codex round-3 P2 — the contract calls
      // `LibPrepayCleanup.clearActiveListing` before new terms, but that
      // helper does NOT emit `PrepayListingCanceled`, so this branch
      // is the only place the projection learns the listing is dead.
      // Without this, `/loans/:id/prepayListing` would keep serving
      // a stale listing row after the change.
      await _deletePrepayListing(env, chainId, loanId);
    } else if (log.eventName === 'PartialRepaid') {
      // Partial repayment — loan stays Active, but `principal` shrinks.
      // The event carries the post-state `newPrincipal`, so mirror it.
      // NEVER touch init_principal here — the executed fill's principal
      // is immutable history the candle endpoint reads (0032 §2).
      const loanId = Number(a.loanId as bigint);
      const partialRepaid = await env.DB.prepare(
        `UPDATE loans SET principal = ?, updated_at = ?, ${LAST_EVENT_SET}
         WHERE chain_id = ? AND loan_id = ?`,
      )
        .bind(
          String(a.newPrincipal as bigint),
          Math.floor(Date.now() / 1000),
          ...lastEventBinds(eventPosition(log)),
          chainId,
          loanId,
        )
        .run();
      // RPC read-diet PR 0 — principal shrank without a status flip.
      if ((partialRepaid.meta?.changes ?? 0) > 0) entitlementUpdates++;
      // T-086 step 12 — refresh `prepay_listings.grace_period_end`
      // if the loan has a live listing. Partial repayment can
      // reset `startTime` (ERC20 loans) or reduce `durationDays`
      // (NFT rentals), both of which move the grace boundary.
      // Skip the RPC read when there's no live listing to refresh
      // (most loans aren't listed). Codex P2 round-3 on PR #304.
      const hasListing = await env.DB.prepare(
        `SELECT 1 FROM prepay_listings WHERE chain_id = ? AND loan_id = ?`,
      )
        .bind(chainId, loanId)
        .first<{ '1': number } | null>();
      if (hasListing) {
        const refreshed = await _resolveGraceEnd(
          client,
          diamond,
          loanId,
          log.blockNumber, // #763 — pin to this event's block
        );
        await env.DB.prepare(
          `UPDATE prepay_listings
             SET grace_period_end = ?, updated_at = ?, ${LAST_EVENT_SET}
           WHERE chain_id = ? AND loan_id = ?`,
        )
          // #3921 B2 — the grace end is read at the event's block (its end),
          // so the row names that read, not the event (or nothing, when the
          // pinned read fell back to the head).
          .bind(refreshed.graceEnd, now, ...lastEventBinds(refreshed.at), chainId, loanId)
          .run();
      }
    } else if (log.eventName === 'SwapToRepayPartialExecuted') {
      // T-090 Sub 2 — borrower swap-to-repay partial. The contract path
      // reduces `loan.principal` (by `partialPrincipal`), reduces
      // `loan.collateralAmount` (by `collateralIn` =
      // `actualCollateralConsumed`; partial-fill leftover refunded to
      // borrower vault), and resets `loan.startTime = block.timestamp`
      // (RepayFacet.repayPartial:663 pattern). The loan stays Active.
      //
      // Idempotency via canonical chain read (Codex round-2 P1 on
      // PR #391): a delta-based UPDATE (`principal -= partialPrincipal`)
      // would double-subtract if the cron pass retries this block range
      // after the UPDATE landed but before `indexer_cursor` advances
      // (recordActivityEvents / refreshStubLoans / cursor-write failure
      // cases). Instead read the canonical post-state via
      // `getLoanDetails(loanId)` and write absolute values — the same
      // RPC quota the existing stub-loan refresh path spends, and
      // identical reruns produce identical writes.
      const loanId = Number(a.loanId as bigint);
      // Codex round-3 P2 #1 — pin the read to the event's block so a
      // later partial swap past `scanTo` can't bleed through and write
      // unfinalized state for the older safe log we're handling now.
      // Pass through any RPC error so the cron pass aborts and retries
      // (Codex round-3 P1) — `refreshStubLoans` only heals `is_stub =
      // 1` rows, so swallowing here would leave principal /
      // collateral_amount / start_time stale on this normal Active row
      // until some unrelated terminal event touches the loan.
      const detail = (await client.readContract({
        address: diamond,
        abi: DIAMOND_LOAN_DETAILS_ABI,
        functionName: 'getLoanDetails',
        args: [BigInt(loanId)],
        blockNumber: log.blockNumber,
      })) as {
        principal: bigint;
        collateralAmount: bigint;
        durationDays: bigint;
        startTime: bigint;
      };
      const swapPartial = await env.DB.prepare(
        `UPDATE loans
           SET principal = ?,
               collateral_amount = ?,
               start_time = ?,
               updated_at = ?,
               ${LAST_EVENT_SET}
         WHERE chain_id = ? AND loan_id = ?`,
      )
        .bind(
          detail.principal.toString(),
          detail.collateralAmount.toString(),
          Number(detail.startTime),
          now,
          ...lastEventBinds(readPosition(log.blockNumber)),
          chainId,
          loanId,
        )
        .run();
      // RPC read-diet PR 0 — same data-only entitlement class as
      // PartialRepaid: principal/collateral/startTime moved with no
      // status flip, so it must still broadcast `loan.updated`.
      if ((swapPartial.meta?.changes ?? 0) > 0) entitlementUpdates++;
      // Mirror PartialRepaid's grace-end refresh — the contract resets
      // `loan.startTime` on partial swap-to-repay too (RepayFacet:663
      // pattern), which moves the grace boundary for any live listing.
      const hasListing2 = await env.DB.prepare(
        `SELECT 1 FROM prepay_listings WHERE chain_id = ? AND loan_id = ?`,
      )
        .bind(chainId, loanId)
        .first<{ '1': number } | null>();
      if (hasListing2) {
        // Codex round-4 P2 — anchor the grace refresh to the SAME event
        // block as the loan read above, so it never contradicts the
        // principal / collateral_amount just written at log.blockNumber.
        // #2808 — read from the contract's own listing context rather than
        // recomputed from the loan fields: the D2 loan clock moves it.
        const refreshed = await _resolveGraceEnd(
          client,
          diamond,
          loanId,
          log.blockNumber,
        );
        await env.DB.prepare(
          `UPDATE prepay_listings
             SET grace_period_end = ?, updated_at = ?, ${LAST_EVENT_SET}
           WHERE chain_id = ? AND loan_id = ?`,
        )
          // #3921 B2 — the grace end is read at the event's block (its end),
          // so the row names that read, not the event (or nothing, when the
          // pinned read fell back to the head).
          .bind(refreshed.graceEnd, now, ...lastEventBinds(refreshed.at), chainId, loanId)
          .run();
      }
    } else if (log.eventName === 'CollateralAdded' || log.eventName === 'CollateralTopUpRun') {
      // Borrower topped up collateral (directly, or by the #3681 standing
      // instruction drawing the collateral reserve) — loan stays Active, but
      // `collateral_amount` grows. Both events carry `newCollateralAmount`.
      const collateralAdded = await env.DB.prepare(
        `UPDATE loans SET collateral_amount = ?, updated_at = ?, ${LAST_EVENT_SET}
         WHERE chain_id = ? AND loan_id = ?`,
      )
        .bind(
          String(a.newCollateralAmount as bigint),
          Math.floor(Date.now() / 1000),
          ...lastEventBinds(eventPosition(log)),
          chainId,
          Number(a.loanId as bigint),
        )
        .run();
      // RPC read-diet PR 0 — collateral grew without a status flip.
      if ((collateralAdded.meta?.changes ?? 0) > 0) entitlementUpdates++;
    } else if (log.eventName === 'SharedTopUpMoved') {
      // #4534 — the owner's shared top-up moved spare collateral from one of
      // their loans to another in the same borrowing. Both loans stay
      // Active; each one's collateral is the figure the event states after
      // the move (never derived here from the amount).
      const at = Math.floor(Date.now() / 1000);
      const moveBinds = lastEventBinds(eventPosition(log));
      const legs: Array<[bigint, bigint]> = [
        [a.fromLoanId as bigint, a.fromCollateralAfter as bigint],
        [a.toLoanId as bigint, a.toCollateralAfter as bigint],
      ];
      for (const [legLoanId, collateralAfter] of legs) {
        const moved = await env.DB.prepare(
          `UPDATE loans SET collateral_amount = ?, updated_at = ?, ${LAST_EVENT_SET}
           WHERE chain_id = ? AND loan_id = ?`,
        )
          .bind(String(collateralAfter), at, ...moveBinds, chainId, Number(legLoanId))
          .run();
        if ((moved.meta?.changes ?? 0) > 0) entitlementUpdates++;
      }
    } else if (
      log.eventName === 'BasketLegTopUpRun' ||
      log.eventName === 'BasketCollateralAdded' ||
      log.eventName === 'BasketCollateralWithdrawn'
    ) {
      // #4537 A4 — the standing top-up on a basket loan moved collateral
      // from the borrowing's collateral reserve into one leg, in the same
      // vault; or the holder added to a leg, or released part of one into
      // their vault. A basket loan's single-collateral columns stay empty, and its
      // legs are read from the chain by the legs lane (collateralLegs.ts),
      // which reads a loan again once its last event passes its last read.
      // So the only write is the last event: the lane then reads the changed
      // leg at a settled block, and until it has the routes serve the legs as
      // not read rather than an old figure. The amounts are the event's own and stay in
      // the activity ledger; nothing here guesses a leg figure.
      const legTouched = await env.DB.prepare(
        `UPDATE loans SET updated_at = ?, ${LAST_EVENT_SET}
         WHERE chain_id = ? AND loan_id = ?`,
      )
        .bind(Math.floor(Date.now() / 1000), ...lastEventBinds(eventPosition(log)), chainId, Number(a.loanId as bigint))
        .run();
      if ((legTouched.meta?.changes ?? 0) > 0) entitlementUpdates++;
    } else if (log.eventName === 'CollateralSwapped') {
      // #4191 — the loan's whole collateral was swapped for another asset;
      // the loan stays Active on the same record. The event carries the new
      // asset and the amount that reached the vault, which are the loan's
      // collateral from now on.
      const swapped = await env.DB.prepare(
        `UPDATE loans SET collateral_asset = ?, collateral_amount = ?, updated_at = ?, ${LAST_EVENT_SET}
         WHERE chain_id = ? AND loan_id = ?`,
      )
        .bind(
          (a.newAsset as string).toLowerCase(),
          String(a.newAmount as bigint),
          Math.floor(Date.now() / 1000),
          ...lastEventBinds(eventPosition(log)),
          chainId,
          Number(a.loanId as bigint),
        )
        .run();
      if ((swapped.meta?.changes ?? 0) > 0) entitlementUpdates++;
    } else if (log.eventName === 'LoanObligationTransferred') {
      // Preclose Option 2 — the borrower obligation moves to a new borrower;
      // the loan stays Active. #749: this BURNS the old borrower position NFT
      // and MINTS a FRESH `newBorrowerTokenId` (LibLoan.migrateBorrowerPosition),
      // so the plain Transfer handler — which matches `WHERE borrower_token_id =
      // ?` against the row's OLD id — can't follow the migration. Update the
      // canonical `borrower`, the immutable position-token id, AND the
      // current-owner together so the read routes attribute the loan to the new
      // borrower (and not the exited one). The mint Transfer for the new id is a
      // no-op until this write lands; this write is the authoritative one.
      //
      // #2808 (Codex #2822 r3 P1) — the handover also RE-ORIGINATES the
      // term: `PrecloseFacet` sets the incoming borrower's collateral amount
      // and token id, rate, duration and `startTime = block.timestamp`. The
      // row's term is what the loan routes date the loan by (start + duration
      // + pause credit since start), so leaving the exiting borrower's term
      // here served a wrong due date as `available` and credited pauses from
      // before the new term began. The event carries no start time and a
      // block timestamp here may be the wall-clock sentinel, so the term is
      // read from the chain, pinned to the event's block — the same
      // absolute-value read `SwapToRepayPartialExecuted` makes, so a re-scan
      // writes the same values. Any RPC error passes through and the pass
      // retries: nothing else repairs an Active row's term.
      const transferredLoanId = Number(a.loanId as bigint);
      const term = (await client.readContract({
        address: diamond,
        abi: DIAMOND_LOAN_DETAILS_ABI,
        functionName: 'getLoanDetails',
        args: [BigInt(transferredLoanId)],
        blockNumber: log.blockNumber,
      })) as {
        collateralAmount: bigint;
        collateralTokenId: bigint;
        interestRateBps: bigint;
        durationDays: bigint;
        startTime: bigint;
      };
      const obligationMoved = await env.DB.prepare(
        `UPDATE loans
            SET borrower = ?, borrower_token_id = ?, borrower_current_owner = ?,
                collateral_amount = ?, collateral_token_id = ?,
                interest_rate_bps = ?, duration_days = ?, start_time = ?,
                updated_at = ?,
                ${LAST_EVENT_SET}
          WHERE chain_id = ? AND loan_id = ?`,
      )
        .bind(
          String(a.newBorrower as string).toLowerCase(),
          String(a.newBorrowerTokenId as bigint),
          String(a.newBorrower as string).toLowerCase(),
          term.collateralAmount.toString(),
          term.collateralTokenId.toString(),
          Number(term.interestRateBps),
          Number(term.durationDays),
          Number(term.startTime),
          Math.floor(Date.now() / 1000),
          ...lastEventBinds(readPosition(log.blockNumber)),
          chainId,
          transferredLoanId,
        )
        .run();
      // RPC read-diet PR 0 — the borrower side changed hands (burn +
      // fresh mint the plain Transfer handler can't attribute), so this
      // write is also the ownership signal for the push rail.
      if ((obligationMoved.meta?.changes ?? 0) > 0) ownershipTransfers++;
      // #1130 — the new obligor is a participant. The token-id migration
      // (burn + fresh mint) means the plain Transfer handler can't attribute
      // the mint (the row still carried the OLD id at that log), so this
      // handler appends the participation itself.
      await recordLoanParticipant(
        env,
        chainId,
        transferredLoanId,
        String(a.newBorrower as string),
        'borrower',
        chainTimeOf(blockTimestamps, log.blockNumber),
        eventPosition(log),
      );
    } else if (log.eventName === 'LoanSaleOfferLinked') {
      // Rate Desk (#1129) — mark the borrower-style SALE offer so the temp
      // bookkeeping loan it later initiates can be excluded from the desk's
      // tape/candles (ProRateTerminalDesign.md §7: "a secondary sale is not a
      // fresh rate print"). createLoanSaleOffer emits OfferCreated +
      // LoanSaleOfferLinked in the same tx and processOfferLogs runs before
      // processLoanLogs, so the offers row exists here; a zero-change UPDATE
      // means ingest raced ahead of the offer row — log it loudly, the desk
      // routes fail open (row shows) rather than dropping real fills.
      const saleOfferId = Number(a.saleOfferId as bigint);
      const marked = await env.DB.prepare(
        // #3205 — `vehicle_loan_id` binds the sale to the loan's LENDER side,
        // whose moves end it (`positionFlowMoves.ts`).
        `UPDATE offers SET is_sale_vehicle = 1, vehicle_loan_id = ?, updated_at = ?, ${LAST_EVENT_SET}
          WHERE chain_id = ? AND offer_id = ?`,
      )
        .bind(Number(a.loanId as bigint), Math.floor(Date.now() / 1000), ...lastEventBinds(eventPosition(log)), chainId, saleOfferId)
        .run();
      if ((marked.meta?.changes ?? 0) === 0) {
        console.error(
          `[chainIndexer] LoanSaleOfferLinked: sale offer ${saleOfferId} row missing — is_sale_vehicle not set (chain ${chainId})`,
        );
      }
    } else if (log.eventName === 'OffsetOfferCreated') {
      // Rate Desk (Codex #1134 round-5 P2) — mark the lender-style OFFSET
      // vehicle a Preclose Option-3 `offsetWithNewOffer` posts. It rides the
      // normal createOfferInternal path, so it lands in `offers` as a live
      // ERC20/ERC20 lender row, but its terms are pinned to the original loan
      // — bookkeeping, never quotable market liquidity. Without the flag a
      // market whose only row is an offset vehicle gets advertised by
      // /offers/markets and auto-selected, then the book (correctly) renders
      // empty. Same ordering guarantee as LoanSaleOfferLinked above:
      // offsetWithNewOffer emits OfferCreated (via _submitOffsetOffer →
      // createOfferInternal) BEFORE _finalizeOffsetLink emits
      // OffsetOfferCreated in the same tx, and processOfferLogs runs before
      // processLoanLogs, so the offers row exists here. A zero-change UPDATE
      // means ingest raced ahead — log it loudly; the desk routes fail open
      // (row shows) rather than dropping real liquidity.
      const offsetOfferId = Number(a.newOfferId as bigint);
      const marked = await env.DB.prepare(
        // #3205 — `vehicle_loan_id` binds the offset to the loan's BORROWER
        // side, whose moves end it (`positionFlowMoves.ts`).
        `UPDATE offers SET is_offset_vehicle = 1, vehicle_loan_id = ?, updated_at = ?, ${LAST_EVENT_SET}
          WHERE chain_id = ? AND offer_id = ?`,
      )
        .bind(Number(a.originalLoanId as bigint), Math.floor(Date.now() / 1000), ...lastEventBinds(eventPosition(log)), chainId, offsetOfferId)
        .run();
      if ((marked.meta?.changes ?? 0) === 0) {
        console.error(
          `[chainIndexer] OffsetOfferCreated: offset offer ${offsetOfferId} row missing — is_offset_vehicle not set (chain ${chainId})`,
        );
      }
    } else if (log.eventName === 'TakeoverOfferPosted') {
      // #3845 — a borrower offer posted for ONE named Active loan (#3844).
      // Only that loan's obligation handover consumes it; accept and match
      // refuse it, so it is never quotable borrow demand and the book routes
      // leave it out. Same ordering guarantee as OffsetOfferCreated above:
      // createTakeoverOffer emits OfferCreated (through the offer book)
      // BEFORE TakeoverOfferPosted in the same tx, and processOfferLogs runs
      // before processLoanLogs, so the offers row exists here. A zero-change
      // UPDATE means ingest raced ahead: logged loudly, and the row stays an
      // ordinary offer until a re-scan marks it.
      const takeoverOfferId = Number(a.offerId as bigint);
      const marked = await env.DB.prepare(
        `UPDATE offers SET takeover_loan_id = ?, updated_at = ?, ${LAST_EVENT_SET}
          WHERE chain_id = ? AND offer_id = ?`,
      )
        .bind(Number(a.loanId as bigint), Math.floor(Date.now() / 1000), ...lastEventBinds(eventPosition(log)), chainId, takeoverOfferId)
        .run();
      if ((marked.meta?.changes ?? 0) === 0) {
        console.error(
          `[chainIndexer] TakeoverOfferPosted: offer ${takeoverOfferId} row missing — takeover_loan_id not set (chain ${chainId})`,
        );
      }
    } else if (log.eventName === 'LoanSold') {
      // EarlyWithdrawal — the lender position is sold to a new lender; the loan
      // stays Active. #749: like the obligation transfer, this BURNS the old
      // lender position NFT and MINTS a FRESH `newLenderTokenId`
      // (LibLoan.migrateLenderPosition), so the Transfer handler can't follow it.
      // Update `lender`, the position-token id, AND the current-owner together so
      // the read routes attribute the loan to the new lender. (Previously
      // allowlisted as "covered by the Transfer handler" — it was NOT, since the
      // token id migrates.)
      const lenderSold = await env.DB.prepare(
        `UPDATE loans
            SET lender = ?, lender_token_id = ?, lender_current_owner = ?,
                updated_at = ?,
                ${LAST_EVENT_SET}
          WHERE chain_id = ? AND loan_id = ?`,
      )
        .bind(
          String(a.newLender as string).toLowerCase(),
          String(a.newLenderTokenId as bigint),
          String(a.newLender as string).toLowerCase(),
          Math.floor(Date.now() / 1000),
          ...lastEventBinds(eventPosition(log)),
          chainId,
          Number(a.loanId as bigint),
        )
        .run();
      // RPC read-diet PR 0 — the lender side changed hands via burn +
      // fresh mint (the plain Transfer handler can't attribute it), so
      // this write is the ownership signal for the push rail.
      if ((lenderSold.meta?.changes ?? 0) > 0) ownershipTransfers++;
      // #1130 — the buying lender is a participant (token-id migration; see
      // the LoanObligationTransferred note).
      await recordLoanParticipant(
        env,
        chainId,
        Number(a.loanId as bigint),
        String(a.newLender as string),
        'lender',
        chainTimeOf(blockTimestamps, log.blockNumber),
        eventPosition(log),
      );
    } else if (
      log.eventName === 'LoanSaleCompleted' ||
      log.eventName === 'InstantTakenOver' ||
      log.eventName === 'LoanSoldToSlot'
    ) {
      // #3667 Part B — the sale to a buying slot is the takeover with a price,
      // the same position move and the same block-pinned read.
      // #3656 — an instant-market takeover moves the lender position the same
      // way (`LibLoan.migrateLenderPosition`, burn + fresh mint) and its event
      // carries no new token id either, so it shares this block-pinned read.
      // EarlyWithdrawal TWO-STEP sale-offer flow (`completeLoanSale`): like the
      // direct `sellLoanViaBuyOffer`→`LoanSold` path, it migrates the ORIGINAL
      // loan's lender position (LibLoan.migrateLenderPosition burns the old token
      // + mints a fresh one) — but this event carries ONLY
      // (loanId, originalLender, newLender), NOT the new token id. So read the
      // migrated `lender` + `lenderTokenId` on-chain, block-pinned to THIS event
      // (idempotent re-scan, #760), and repoint
      // lender/lender_token_id/lender_current_owner. Without this the pure-D1
      // wallet routes (#749) would never attribute the loan to a buyer who went
      // through the sale-offer flow. FAIL-CLOSED: a read failure re-throws so the
      // scan aborts before the cursor advances and this event re-processes.
      const loanId = Number(a.loanId as bigint);
      let d: { lender: string; lenderTokenId: bigint };
      try {
        d = (await client.readContract({
          address: diamond,
          abi: DIAMOND_LOAN_DETAILS_ABI,
          functionName: 'getLoanDetails',
          args: [BigInt(loanId)],
          blockNumber: log.blockNumber,
        })) as { lender: string; lenderTokenId: bigint };
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error(
          `[chainIndexer] #749 getLoanDetails(${loanId}) for ${log.eventName} failed; aborting scan so the cursor doesn't advance`,
          redactedError(err),
        );
        throw err;
      }
      const newLender = String(d.lender).toLowerCase();
      const saleCompleted = await env.DB.prepare(
        `UPDATE loans
            SET lender = ?, lender_token_id = ?, lender_current_owner = ?,
                updated_at = ?,
                ${LAST_EVENT_SET}
          WHERE chain_id = ? AND loan_id = ?`,
      )
        .bind(
          newLender,
          String(d.lenderTokenId),
          newLender,
          Math.floor(Date.now() / 1000),
          ...lastEventBinds(readPosition(log.blockNumber)),
          chainId,
          loanId,
        )
        .run();
      // RPC read-diet PR 0 — same burn+remint lender migration as
      // LoanSold: this write is the ownership signal for the push rail.
      if ((saleCompleted.meta?.changes ?? 0) > 0) ownershipTransfers++;
      // #1130 — the sale-offer buyer is a participant (token-id migration;
      // see the LoanObligationTransferred note).
      await recordLoanParticipant(
        env,
        chainId,
        loanId,
        newLender,
        'lender',
        chainTimeOf(blockTimestamps, log.blockNumber),
        eventPosition(log),
      );
    } else if (log.eventName === 'LoanDefaulted') {
      const r = await flipLoanStatus(env, chainId, a, log, 'defaulted');
      if (r) statusUpdates++;
      await _clearClosedLoanSideTables(env, chainId, Number(a.loanId as bigint));
    } else if (log.eventName === 'LoanStatusChanged') {
      // #1782 — the SAFETY NET, not a replacement for the specific terminal
      // handlers above. `LibLifecycle.transition` is the one primitive every
      // status write is required to route through, and it now emits on every
      // edge, so a transition that is invisible here is no longer
      // constructible. The handlers above still carry the work this one cannot
      // know about (clearing a prepay listing, keying off a non-`loanId` arg on
      // offset/refinance); this branch only guarantees a loan never sits
      // `active` in D1 while the chain says otherwise.
      //
      // That class had already been hand-patched twice — `HFLiquidationTriggered`
      // (#1293) and the sale-vehicle temp loan (#971) — each time because a
      // caller emitted nothing, or named a different loan than the one it
      // transitioned. Both remain handled explicitly; this makes the next one a
      // non-event.
      //
      // Reuses LOAN_STATUS_TO_INDEXER_TERMINAL, so Active(0), FallbackPending(4)
      // and any future enum value map to `undefined` and are skipped — a
      // FallbackPending cure back to Active must NOT overwrite a status, and we
      // never write a guessed one. It deliberately does NOT promote an
      // already-terminal row (Repaid→Settled lands on a 'repaid' row and is
      // skipped) — that edge belongs to the claim handlers, which know whether
      // both sides have claimed.
      //
      // NOTHING IS WRITTEN HERE. The edge is recorded and applied after the log
      // loop; see `deferredStatusEdges` for why inline application was a P1.
      const to = Number(a.to as number | bigint);
      const terminal = LOAN_STATUS_TO_INDEXER_TERMINAL[to];
      if (terminal !== undefined) {
        deferredStatusEdges.set(Number(a.loanId as bigint), {
          terminal,
          blockNumber: log.blockNumber,
          pos: eventPosition(log),
        });
      }
    } else if (log.eventName === 'HFLiquidationTriggered') {
      // #1293 — HF-based liquidation terminalizes the loan Active→Defaulted
      // through `EncumbranceMutateFacet.terminalize` (RiskFacet.sol:930 full
      // close, RiskSplitLiquidationFacet.sol:368 split terminal) and emits
      // ONLY this event — `terminalize` itself emits nothing and there is NO
      // `LoanDefaulted` companion. Without this branch an HF-liquidated loan
      // is stranded `active` in D1 forever (the "loan stuck active" class).
      // The PARTIAL HF path is a SEPARATE event (`LoanPartiallyLiquidated`,
      // allowlisted) that leaves the loan active — deliberately not handled
      // here. `flipLoanStatus` is guarded on `status = 'active'`, so it's an
      // idempotent no-op on re-scan.
      const r = await flipLoanStatus(env, chainId, a, log, 'defaulted');
      if (r) statusUpdates++;
      await _clearClosedLoanSideTables(env, chainId, Number(a.loanId as bigint));
    } else if (log.eventName === 'LiquidationDiscounted') {
      // #1293 — the flash-loan discount liquidation (RiskFacet.sol:1665) is the
      // same Active→Defaulted terminalize and likewise emits ONLY its own
      // event. The discount path is governance-gated (`discountPathEnabled`
      // ships off), but project the flip so an enabled deploy doesn't strand
      // the loan `active`.
      const r = await flipLoanStatus(env, chainId, a, log, 'defaulted');
      if (r) statusUpdates++;
      await _clearClosedLoanSideTables(env, chainId, Number(a.loanId as bigint));
    } else if (log.eventName === 'BasketLiquidated' || log.eventName === 'BasketDefaulted') {
      // #4537 part E — a basket loan closed by the basket liquidation entry
      // (either form) or by the basket default after
      // grace. Both terminalize Active → Defaulted through
      // `EncumbranceMutateFacet.terminalize` and emit only their own event
      // (no LoanDefaulted, no HFLiquidationTriggered), so without this branch
      // the loan would sit `active`. The sale's figures are BasketLegSold and
      // BasketSaleSettled in the same transaction, recorded by the activity
      // ledger; the legs left over went back in kind (BasketLegReturned).
      // `flipLoanStatus` is guarded on `status = 'active'`, so a re-scan is a
      // no-op.
      const r = await flipLoanStatus(env, chainId, a, log, 'defaulted');
      if (r) statusUpdates++;
      await _clearClosedLoanSideTables(env, chainId, Number(a.loanId as bigint));
    } else if (log.eventName === 'LastSaleBought') {
      // #3640 — a buyer took the whole collateral in the loan's last sale. It
      // closes the loan Active → Defaulted like every other forced sale and
      // emits only its own event (no LoanDefaulted, no HFLiquidationTriggered).
      // Its figures are its own arguments, recorded by the activity ledger;
      // the borrower's part waits for the borrower's claim. `flipLoanStatus`
      // is guarded on `status = 'active'`, so a re-scan is a no-op.
      const r = await flipLoanStatus(env, chainId, a, log, 'defaulted');
      if (r) statusUpdates++;
      await _clearClosedLoanSideTables(env, chainId, Number(a.loanId as bigint));
    } else if (log.eventName === 'LastSaleStarted') {
      // #3640 — the last sale opened: the loan stays Active and nothing moved,
      // but `startLastSale` ends a live collateral listing through
      // `LibPrepayCleanup.clearActiveListing`, which emits no event of its
      // own, so the listing's row goes here. The sale's price moves with time:
      // it is read from the chain (`lastSale`), never kept as a row.
      const loanId = Number(a.loanId as bigint);
      await touchLoanLastEvent(env, chainId, loanId, log);
      await _deletePrepayListing(env, chainId, loanId);
      entitlementUpdates++;
    } else if (log.eventName === 'LastResortInKind') {
      // #3640 — nobody bought: the default of the same transaction hands the
      // whole collateral to the lender's side, and its own LoanDefaulted
      // closes the loan. Nothing to flip here.
      await touchLoanLastEvent(env, chainId, Number(a.loanId as bigint), log);
    } else if (log.eventName === 'BasketLegMoved') {
      // #4537 part B — one leg of a basket loan's collateral moved between
      // vaults, measured (`asked`, `arrived`). Reason 15 (consolidation): the
      // loan is open and its legs followed the borrower position to its new
      // holder's vault, still under the loan's lien. Reason 7 (collateral
      // release): the loan has closed and the rest of the leg went free to
      // the borrower position holder. Neither changes the loan's status or
      // principal; the amounts are the event's own, recorded by the activity
      // ledger. Moving the row's last event makes the legs lane read the leg
      // record again at this block.
      await touchLoanLastEvent(env, chainId, Number(a.loanId as bigint), log);
    } else if (log.eventName === 'BasketInKindSplit') {
      // #4537 C4 — a basket loan closed out in kind: one leg found no sale
      // route on a liquidation or a default, nothing more was sold, and the
      // rest of the debt was split over what is left of every leg. The loan
      // ends Defaulted, and the same transaction's BasketLiquidated or
      // BasketDefaulted flips it too; this branch flips it on its own as well
      // (guarded on `status = 'active'`, so whichever comes first wins and a
      // re-scan is a no-op), so the close never rests on the companion alone.
      //
      // THE SPLIT IS NOT RECORDED HERE. Each leg's three parts are
      // BasketLegSplit's arguments, recorded by the activity ledger; the
      // treasury share and the borrower's rest left the leg record in the same
      // call (BasketTreasuryShareTaken, BasketLegReturned). What stays in the
      // leg record is the lender's side's slices, under the lien until the
      // lender's claim. The row's last event moves to this block in any case,
      // so the legs lane reads the leg record again: on a Defaulted basket loan
      // a leg with an amount left is a slice owed to the lender's side, waiting
      // for their claim, never the borrower's collateral.
      const loanId = Number(a.loanId as bigint);
      const r = await flipLoanStatus(env, chainId, a, log, 'defaulted');
      if (r) statusUpdates++;
      else await touchLoanLastEvent(env, chainId, loanId, log);
      await _clearClosedLoanSideTables(env, chainId, loanId);
    } else if (log.eventName === 'BasketSliceHandedOver') {
      // #4537 C4 — one lender slice of a basket closed in kind left the stored
      // borrower's vault for the lender position holder's vault, at the
      // lender's claim or a later `claimBasketSlices`. The loan is already
      // Defaulted; only its leg record changed (that leg is now empty). The
      // amounts are the event's own, recorded by the activity ledger. Moving
      // the row's last event makes the legs lane read the leg record again, so
      // the slice no longer shows as waiting for the claim.
      await touchLoanLastEvent(env, chainId, Number(a.loanId as bigint), log);
    } else if (log.eventName === 'BasketRestHeld' || log.eventName === 'BasketRestReleased') {
      // #4537 C4 round 2 — a borrower rest of a basket closed in kind, held
      // under the lien because the borrower position's holder was flagged at
      // the close-out (BasketRestHeld, in the split's transaction), then
      // released at the holder's borrower claim, `claimAsBorrower` (BasketRestReleased). The
      // loan is already Defaulted; only its leg record changed (a held rest
      // stays in the leg record until it is claimed). The amounts are the
      // events' own, recorded by the activity ledger. Moving the row's last
      // event makes the legs lane read the leg record again.
      await touchLoanLastEvent(env, chainId, Number(a.loanId as bigint), log);
    } else if (log.eventName === 'BasketRepaySettled' && basketSettlementForm(a.kind) === 'close') {
      // #4537 C3b — the holder's full swap-to-repay on a basket loan
      // (`BasketHolderStepFacet.swapToRepayBasketFull`, kind 4), and (C3c) the
      // exit instruction's close run for the holder (`runBasketExit`, kind 6;
      // its run record is BasketExitRun). The settlement moves
      // the loan Active → Repaid through `EncumbranceMutateFacet.terminalize`
      // and emits neither LoanRepaid nor SwapToRepayExecuted, so without this
      // branch the loan would sit `active`. The division (lender, treasury,
      // borrower) is this event's own arguments, recorded by the activity
      // ledger; the sale figures are the BasketLegSold rows and the unsold
      // legs went back in kind (BasketLegReturned). The flip is guarded on
      // `status = 'active'`, so a re-scan is a no-op.
      const r = await flipLoanStatus(env, chainId, a, log, 'repaid');
      if (r) statusUpdates++;
      await _clearClosedLoanSideTables(env, chainId, Number(a.loanId as bigint));
    } else if (
      log.eventName === 'BasketReduced' ||
      (log.eventName === 'BasketRepaySettled' && basketSettlementForm(a.kind) === 'partial')
    ) {
      // #4537 part E — the reducing form left the basket loan open with a
      // lower principal and lower legs, and restarted its accrual. Like the
      // partial swap-to-repay, the post-state is read from the chain at the
      // event's block and written as absolute values, so a retried range
      // writes the same figures. The row's last event moves to this block,
      // which makes the legs lane read the lowered legs again.
      //
      // #4537 C3b — the holder's partial swap-to-repay on a basket loan
      // (`swapToRepayBasketPartial`, BasketRepaySettled kind 5) has the same
      // shape: the loan stays open with a lower principal, lower legs and a
      // restarted accrual, and no SwapToRepayPartialExecuted is emitted. So
      // it takes this same read, and so does the exit instruction's reduce
      // (C3c, kind 7). Which kinds close and which reduce is read in one place,
      // `basketSettlementForm`; any other kind falls through to no loan change.
      //
      // Block-order guard (Codex #4563): a replay of this event after the row
      // has recorded a LATER block must not write this older read over the
      // newer principal. The write applies only while the row's last event is
      // at or before this block (or unknown); a re-scan of the same block
      // writes the same read again.
      const loanId = Number(a.loanId as bigint);
      const detail = (await client.readContract({
        address: diamond,
        abi: DIAMOND_LOAN_DETAILS_ABI,
        functionName: 'getLoanDetails',
        args: [BigInt(loanId)],
        blockNumber: log.blockNumber,
      })) as { principal: bigint; startTime: bigint };
      const reduced = await env.DB.prepare(
        `UPDATE loans
           SET principal = ?,
               start_time = ?,
               updated_at = ?,
               ${LAST_EVENT_SET}
         WHERE chain_id = ? AND loan_id = ?
           AND (last_event_block IS NULL OR last_event_block <= ?)`,
      )
        .bind(
          detail.principal.toString(),
          Number(detail.startTime),
          now,
          ...lastEventBinds(readPosition(log.blockNumber)),
          chainId,
          loanId,
          Number(log.blockNumber),
        )
        .run();
      if ((reduced.meta?.changes ?? 0) > 0) entitlementUpdates++;
    } else if (log.eventName === 'FallbackFinishedInKind') {
      // #3865 — a loan left in the fallback state past its dated end was
      // finished in kind by anyone (`FallbackCustodyFacet.finishFallbackInKind`).
      // The recorded split was applied as it stood and the loan went
      // FallbackPending → Defaulted through `terminalizeFromAny`; each side then
      // collects with its ordinary claim. The status stays `active` in D1
      // through a fallback episode, so the ordinary terminal flip applies, and
      // the closed-loan side tables (prepay listing, swap actions, quarantine)
      // are cleared exactly as for the other Defaulted terminals.
      //
      // THE THREE PARTS ARE RECORDED BY THE ACTIVITY LEDGER, not here:
      // `recordActivityEvents` writes this log with its arguments (lenderPart,
      // treasuryPart, borrowerPart, caller), and that row is the record the
      // app's Activity feed reads. No loans-row field holds a fallback amount,
      // so nothing else is owed. A co-emitted `LoanSettled` would settle the
      // row through the handler below; the finish itself pays no one, so it
      // normally leaves the row `defaulted` until the claims run.
      const r = await flipLoanStatus(env, chainId, a, log, 'defaulted');
      if (r) statusUpdates++;
      await _clearClosedLoanSideTables(env, chainId, Number(a.loanId as bigint));
    } else if (log.eventName === 'LoanSettled') {
      // LoanSettled fires when both sides have claimed and the loan
      // is fully wound down. We re-flip whatever the prior terminal
      // status was to 'settled' to mark "all claims resolved", so
      // querying for "is anything left to claim" becomes
      // `status != 'settled'` instead of joining activity_events.
      //
      // #2464 — the event is AUTHORITATIVE, so it settles any row that
      // is not settled already. This used to name the prior statuses by
      // hand (`repaid`, `defaulted`, `liquidated`) and left out
      // `internal_matched`: an internally matched loan's claims settle it
      // on chain, and the `LoanStatusChanged` edge handler deliberately
      // leaves terminal → Settled to this one ("the claim handlers own
      // this edge"), so the row stayed `internal_matched` for good. The
      // contract emits `LoanSettled` only where it moves the loan to
      // Settled, some of them via `transitionFromAny`, so a hand list of
      // prior states is a second copy of the contract's rules that can only
      // drift. Rows the ledger shows settled but the projection does not —
      // indexed before this, or by an older Worker — are settled by the
      // `settleFromLedger` heal lane through the same writer.
      loanSettledInScan.add(Number(a.loanId as bigint));
      const settled = await settleLoanRow(
        env,
        chainId,
        Number(a.loanId as bigint),
        Number(log.blockNumber),
        // #2476 r1 — WHEN it settled is the event's block time, not the
        // scan's (a catch-up after downtime would otherwise date the
        // settlement by when the indexer noticed it). Null when the block
        // time is not in hand: unknown, never a guess. (The scan never hands
        // in a block without its time, #2757.)
        blockTimestamps.get(log.blockNumber) ?? null,
        eventPosition(log),
      );
      if (settled) statusUpdates++;
    } else if (
      log.eventName === 'PeriodicInterestSettled' ||
      log.eventName === 'PeriodicInterestAutoLiquidated' ||
      log.eventName === 'RepayPartialPeriodAdvanced' ||
      // #4537 C3a — a basket loan's periodic-interest sale closes one period
      // the same way (the loan stays open); its sale figures are stated by
      // BasketLegSold and BasketSaleSettled (kind PeriodicSettlement).
      log.eventName === 'BasketPeriodicInterestSettled'
    ) {
      // T-034 PR2 — advance the mirrored `last_period_settled_at` to
      // match the on-chain advance. The on-chain advance is exactly
      // one cadence interval per event; we mirror that by walking
      // `last_period_settled_at` forward by `intervalDays(cadence) ×
      // 1 day`. Doing the increment in SQL keeps it cheap and avoids a
      // round-trip read of the full loan struct.
      const loanId = Number(a.loanId as bigint);
      // periodEndAt is the BOUNDARY that just closed — the new
      // `last_period_settled_at` lands exactly there. Both PR2
      // settle events carry it as the second arg (`periodEndAt`),
      // matching the inline-fold event's shape.
      const periodEndAt = Number(a.periodEndAt as bigint);
      const periodAdvanced = await env.DB.prepare(
        `UPDATE loans SET last_period_settled_at = ?, updated_at = ?, ${LAST_EVENT_SET}
         WHERE chain_id = ? AND loan_id = ?`,
      )
        .bind(periodEndAt, now, ...lastEventBinds(eventPosition(log)), chainId, loanId)
        .run();
      // PeriodicInterestSettled / AutoLiquidated do NOT flip terminal
      // status — the loan stays active across periodic checkpoints.
      // No statusUpdates increment. RPC read-diet PR 0: the checkpoint
      // still moved interest (lender vault balance + loan row data), so
      // it must broadcast `loan.updated`.
      if ((periodAdvanced.meta?.changes ?? 0) > 0) entitlementUpdates++;
    } else if (log.eventName === 'InternalMatchExecuted') {
      // PR3-PR5 of internal-match work (B.2). Two or three loans
      // partial-match across each other; each loan's principal is
      // cleared by ITS leg's notional, each loan's collateral is
      // consumed by the NEXT loan's leg notional.
      //
      // 2-way (loanIdC == 0):
      //   A.principal     -= notionalA  (movedX)
      //   A.collateral    -= notionalB  (movedY)
      //   B.principal     -= notionalB  (movedY)
      //   B.collateral    -= notionalA  (movedX)
      //
      // 3-way A→B→C→A (loanIdC != 0):
      //   A.principal     -= notionalA
      //   A.collateral    -= notionalC
      //   B.principal     -= notionalB
      //   B.collateral    -= notionalA
      //   C.principal     -= notionalC
      //   C.collateral    -= notionalB
      //
      // When a loan's principal hits zero the indexer flips its
      // status to 'internal_matched'. Partial matches leave the
      // loan in 'active' with reduced principal/collateral —
      // a subsequent block's match attempt may close it, or it
      // falls through to external liquidation once LTV crosses
      // the priority-window ceiling.
      const loanIdA = Number(a.loanIdA as bigint);
      const loanIdB = Number(a.loanIdB as bigint);
      const loanIdC = Number(a.loanIdC as bigint);

      // #760 — write each touched loan's ABSOLUTE principal/collateral read
      // block-pinned to THIS event, instead of reading the current D1 row and
      // SUBTRACTING the event notionals. The old read-modify-write delta was
      // non-idempotent under a partial-failure RE-SCAN: the second pass read an
      // already-decremented D1 row and subtracted the same notionals again,
      // corrupting principal/collateral. A `getLoanDetails` pinned to the
      // event's block returns the same post-image on every replay, so the
      // per-leg notionals are no longer needed (the contract's post-image is
      // the source of truth). FAIL-CLOSED (Codex #761 P1): a read failure
      // PROPAGATES so the scan aborts before the cursor advances and this event
      // is re-processed next scan — not swallowed (which would strand the loan).
      async function applyMatch(loanId: number) {
        if (loanId === 0) return; // C is 0 for a 2-way match
        let absPrincipal: bigint;
        let absCollateral: bigint;
        let onchainStatus: number;
        try {
          const d = (await client.readContract({
            address: diamond,
            abi: DIAMOND_LOAN_DETAILS_ABI,
            functionName: 'getLoanDetails',
            args: [BigInt(loanId)],
            blockNumber: log.blockNumber,
          })) as {
            principal: bigint;
            collateralAmount: bigint;
            status: number;
          };
          absPrincipal = BigInt(d.principal);
          absCollateral = BigInt(d.collateralAmount);
          onchainStatus = Number(d.status);
        } catch (err) {
          // eslint-disable-next-line no-console
          console.error(
            `[chainIndexer] #760 getLoanDetails(${loanId}) for InternalMatchExecuted failed; aborting scan so the cursor doesn't advance`,
            redactedError(err),
          );
          throw err;
        }
        // #4145 part 2b — keep the principal this read found, keyed by the
        // match event: no event states a part leg's principal part, and the
        // statement's lender share reads the principal on later days from
        // here. Idempotent: a re-scan writes the same row.
        await env.DB.prepare(
          `INSERT OR REPLACE INTO loan_principal_at_match (chain_id, loan_id, block_number, log_index, principal)
           VALUES (?, ?, ?, ?, ?)`,
        )
          .bind(chainId, loanId, Number(log.blockNumber), Number(log.logIndex), absPrincipal.toString())
          .run();
        // #762 — decide the terminal status from the loan's ACTUAL on-chain
        // end-of-block status (this same block-pinned read returns the full
        // `Loan`, status included), NOT from the `principal == 0` heuristic. The
        // old heuristic mis-stamped `internal_matched` whenever a loan's
        // principal reached 0 for ANY same-block reason — e.g. a loan PARTIALLY
        // internal-matched then fully repaid/swap-repaid later in the block, or a
        // claim-time match that the lender claim SETTLES in the same block (#766
        // P1). We instead PROJECT the chain's exact terminal status:
        //   InternalMatched(5)→internal_matched, Repaid(1)→repaid, Settled(3)→
        //   settled, Defaulted(2)→defaulted.
        // We do NOT rely on a later same-block handler to flip the row, because
        // not all of them flip an `active` row (e.g. `LoanSettled` only promotes
        // an already-terminal row → settled), which would otherwise strand a
        // settled loan as `active`. Active(0)/FallbackPending(4)/unknown map to
        // `undefined` → a numbers-only refresh that never overwrites status (a
        // partial match stays `active`; a partial rescue stays `fallback_pending`).
        const terminalStatus = LOAN_STATUS_TO_INDEXER_TERMINAL[onchainStatus];
        if (terminalStatus !== undefined) {
          await env.DB.prepare(
            // Guarded to `active`/`fallback_pending` so it's a no-op on re-scan
            // (the row is already terminal) and so #630 holds: the backstop
            // keeper's claim-time auto-dispatch can FULLY rescue a
            // `fallback_pending` loan straight to `internal_matched` with no
            // later claim event, so that row must be promotable here too.
            `UPDATE loans SET principal = ?, collateral_amount = ?, status = ?, terminal_block = ?, terminal_at = ?, terminal_by_repair = 0, updated_at = ?, ${LAST_EVENT_SET} WHERE chain_id = ? AND loan_id = ? AND status IN ('active', 'fallback_pending')`,
          )
            .bind(
              absPrincipal.toString(),
              absCollateral.toString(),
              terminalStatus,
              Number(log.blockNumber),
              now,
              now,
              ...lastEventBinds(readPosition(log.blockNumber)),
              chainId,
              loanId,
            )
            .run();
          statusUpdates++;
          // T-086 step 12 / Codex P2 round-5 — a terminal loan also clears its
          // prepay listing. The on-chain loan is no longer Active so any
          // subsequent Seaport fill would revert at the executor's
          // `getPrepayContext` check, but the indexed projection needs to mirror
          // the terminal state immediately. (A superseded loan's own terminal
          // handler — LoanRepaid/SwapToRepayExecuted — also runs this cleanup;
          // both are idempotent.) The loan CLOSED, so the shared close-out
          // cleanup applies: a matched-out loan holding a committed
          // swap-to-repay intent would otherwise keep publishing it.
          await _clearClosedLoanSideTables(env, chainId, loanId);
        } else {
          // Non-terminal-from-a-match: a genuine PARTIAL match (chain status
          // still `Active`, principal > 0) or a partial rescue of a
          // `fallback_pending` loan. Refresh the absolute principal/collateral
          // and DON'T touch status.
          const numbersOnly = await env.DB.prepare(
            `UPDATE loans SET principal = ?, collateral_amount = ?, updated_at = ?, ${LAST_EVENT_SET} WHERE chain_id = ? AND loan_id = ?`,
          )
            .bind(
              absPrincipal.toString(),
              absCollateral.toString(),
              now,
              ...lastEventBinds(readPosition(log.blockNumber)),
              chainId,
              loanId,
            )
            .run();
          // RPC read-diet PR 0 — THE rescue-path audit case (design §1.5):
          // a partial rescue parks `heldForLender` while status stays
          // `fallback_pending`, so this numbers-only refresh is exactly the
          // entitlement-mutating class that must still push `loan.updated`.
          if ((numbersOnly.meta?.changes ?? 0) > 0) entitlementUpdates++;
        }
      }

      await applyMatch(loanIdA);
      await applyMatch(loanIdB);
      await applyMatch(loanIdC);
    } else if (log.eventName === 'PrepayListingPosted') {
      // T-086 step 12 — Seaport prepay-listing INSERT.
      // T-086 step 14 — also persist `conduitKey` + `salt` (event
      // grew two args) and trigger the autonomous OpenSea
      // republish.
      const loanId = Number(a.loanId as bigint);
      const orderHash = String(a.orderHash as `0x${string}`).toLowerCase();
      const askPrice = String(a.askPrice as bigint);
      const conduit = String(a.conduit as Address).toLowerCase();
      const lister = String(a.lister as Address).toLowerCase();
      const conduitKey = String(a.conduitKey as `0x${string}`).toLowerCase();
      const salt = String(a.salt as bigint);
      const pinnedExecutor = String(a.executor as Address).toLowerCase();
      // T-086 Round-5 Block A (#313) — the event now carries the
      // full `FeeLeg[]` as data per §14.6. Decode + persist the
      // schedule + the derived borrower remainder for analytics.
      // For fee-free posts the array is length 0; we still write
      // '[]' (not NULL) so downstream tools can distinguish
      // "fee-free collection" from "haven't decoded yet."
      const feeLegsRaw = (a.feeLegs ?? []) as ReadonlyArray<{
        recipient: Address; startAmount: bigint; endAmount: bigint;
      }>;
      const feeLegsJson = JSON.stringify(
        feeLegsRaw.map(l => ({
          recipient: String(l.recipient).toLowerCase(),
          startAmount: String(l.startAmount),
          endAmount: String(l.endAmount),
        })),
      );
      // T-086 Round-5 Block B (#309) — Dutch-decay fields. The
      // event always carries them (mode=0 stub on fixed-price
      // posts); the `auction_mode` D1 column is the single
      // discriminator the dapp + the cancel-time reconstruction
      // dispatch on.
      const endAskPrice = String(a.endAskPrice as bigint);
      const auctionEndTime = Number(a.auctionEndTime as bigint);
      const auctionMode = Number(a.mode as number);
      // T-086 Round-5 Block A (#313) — the `borrower_remainder`
      // column was intentionally NOT added in migration 0017 (see
      // its NOTE block). Computing it correctly needs an extra
      // `getPrepayContext` RPC for lender/treasury legs the event
      // doesn't carry; rather than persist a wrong value (PR #324
      // Codex + Raja review both flagged this as blocking), we
      // skip the write until a follow-up does the proper math.
      // Resolve `grace_period_end` via a fresh RPC read of
      // `getLoanDetails(loanId)`. The on-chain start_time +
      // durationDays are mutated by RepayFacet.repayPartial
      // (ERC20 rate-reset) and the auto-deduct path; the
      // indexer's `loans` row currently only mirrors `principal`
      // on PartialRepaid so a SQL read could surface stale
      // boundaries. The RPC read is fine on this rare hot-path
      // event. Codex P2 round-2 on PR #304.
      const grace = await _resolveGraceEnd(
        client,
        diamond,
        loanId,
        log.blockNumber, // #763 — pin to the PrepayListingPosted block
      );
      // Use the log's block timestamp (chain-time) for posted_at /
      // updated_at — backfills processed minutes later still
      // anchor to when the listing actually went on-chain. Codex
      // P3 round-1 on PR #304.
      const blockAt = chainTimeOf(blockTimestamps, log.blockNumber);
      // T-086 step 14 — try the autonomous OpenSea publish BEFORE
      // the INSERT so the `opensea_published_at` flag can be set
      // in the same row write. The publish call is best-effort —
      // a transient failure populates the row with NULL
      // `opensea_published_at`, which a future cron tick (the
      // sweep) retries. The `unsupported-chain` branch is
      // terminal — we set `0` instead of NULL so the sweep skips
      // the row forever (no quota burn after the 2025-07-23
      // OpenSea testnet sunset). Codex P1 on PR #315.
      const publishResult = await _maybePublishToOpenSea(
        env,
        client,
        diamond,
        chainId,
        loanId,
        String(log.transactionHash as `0x${string}`).toLowerCase() as `0x${string}`,
        BigInt(askPrice),
        BigInt(salt),
        conduitKey as `0x${string}`,
        pinnedExecutor as `0x${string}`,
        orderHash as `0x${string}`,
        // T-086 Round-5 Block A (#313) — Codex P1 (PR #324 review):
        // thread feeLegs through to the JS reconstruction.
        feeLegsRaw.map(l => ({
          recipient: String(l.recipient),
          startAmount: BigInt(l.startAmount),
          endAmount: BigInt(l.endAmount),
        })),
        // T-086 Round-5 Block B (#309) — Dutch params on the
        // posted path. `mode == 0` skips this (publisher takes
        // fixed-price branch).
        auctionMode === 1
          ? {
              startAskPrice: BigInt(askPrice),
              endAskPrice: BigInt(endAskPrice),
              auctionEndTime: BigInt(auctionEndTime),
            }
          : undefined,
      );
      const publishedAt = publishResult.published
        ? blockAt
        : publishResult.unsupportedChain
          ? 0
          : null;
      await env.DB.prepare(
        `INSERT OR REPLACE INTO prepay_listings
           (chain_id, loan_id, order_hash, ask_price, conduit,
            lister, posted_at, updated_at, grace_period_end,
            block_number, tx_hash, log_index,
            conduit_key, salt, opensea_published_at, executor,
            fee_legs_json, end_ask_price, auction_end_time, auction_mode,
            last_event_block, last_event_tx_index, last_event_log_index)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          chainId,
          loanId,
          orderHash,
          askPrice,
          conduit,
          lister,
          blockAt,
          blockAt,
          grace.graceEnd,
          Number(log.blockNumber),
          String(log.transactionHash as `0x${string}`).toLowerCase(),
          Number(log.logIndex),
          conduitKey,
          salt,
          publishedAt,
          pinnedExecutor,
          feeLegsJson,
          endAskPrice,
          auctionEndTime,
          auctionMode,
          // #3921 B2 — the grace end is read at the posting's block (its
          // end), so the row names that read (or nothing, when the pinned
          // read fell back to the head); the posting itself stays in
          // block_number / tx_hash / log_index. Replaced whole, so the
          // position is bound, never merged.
          ...lastEventBinds(grace.at),
        )
        .run();
    } else if (log.eventName === 'PrepayListingUpdated') {
      // Update is a re-sign. UPSERT (not UPDATE) so a re-sign
      // observed AFTER an indexer-rollout boundary — where the
      // original `PrepayListingPosted` was missed — still
      // materialises the row from the event payload. Codex P2
      // round-1 on PR #304.
      // T-086 step 14 — also persist the fresh `newConduitKey` +
      // `newSalt` (event grew two args) and re-run the
      // autonomous OpenSea publish; reset `opensea_published_at`
      // to NULL since the orderHash rotated.
      const loanId = Number(a.loanId as bigint);
      const newOrderHash = String(a.newOrderHash as `0x${string}`).toLowerCase();
      const newAskPrice = String(a.newAskPrice as bigint);
      const conduit = String(a.conduit as Address).toLowerCase();
      const lister = String(a.lister as Address).toLowerCase();
      const newConduitKey = String(a.newConduitKey as `0x${string}`).toLowerCase();
      const newSalt = String(a.newSalt as bigint);
      const newPinnedExecutor = String(a.executor as Address).toLowerCase();
      const blockAt = chainTimeOf(blockTimestamps, log.blockNumber);
      // T-086 Round-5 Block A (#313) — decode the new fee legs +
      // re-derive borrower remainder (same shape as the Posted
      // handler above; the update path re-signs the order with a
      // potentially-changed fee schedule per §15.3 step 5 + Round-
      // 5.1 errata's English re-derivation rule).
      const feeLegsRaw = (a.feeLegs ?? []) as ReadonlyArray<{
        recipient: Address; startAmount: bigint; endAmount: bigint;
      }>;
      const feeLegsJson = JSON.stringify(
        feeLegsRaw.map(l => ({
          recipient: String(l.recipient).toLowerCase(),
          startAmount: String(l.startAmount),
          endAmount: String(l.endAmount),
        })),
      );
      // T-086 Round-5 Block B (#309) — Dutch-decay fields. The
      // update event uses `newEndAskPrice` / `newAuctionEndTime`
      // for the rotated stamps; the mode tag is still `mode` (no
      // prefix). For fixed-price updates `mode==0` and
      // `newAuctionEndTime==0`; for Dutch updates the values are
      // the freshly-signed Dutch params.
      const endAskPrice = String(a.newEndAskPrice as bigint);
      const auctionEndTime = Number(a.newAuctionEndTime as bigint);
      const auctionMode = Number(a.mode as number);
      // T-086 Round-5 Block A (#313) — see Posted-handler note;
      // the borrower_remainder column is intentionally NOT
      // written here either.
      // RPC-resolve fresh grace_period_end for the
      // backfill-INSERT case. Same reasoning as the Posted
      // handler — start_time + duration_days can drift after
      // partial repayment / auto-deduct.
      const grace = await _resolveGraceEnd(
        client,
        diamond,
        loanId,
        log.blockNumber, // #763 — pin to the PrepayListingUpdated block
      );
      // T-086 step 14 — try the autonomous publish for the
      // rotated orderHash. Transient failure stays NULL (sweep
      // retries); unsupported-chain is terminal so we set 0 to
      // skip the sweep. Codex P1 on PR #315.
      const publishResult = await _maybePublishToOpenSea(
        env,
        client,
        diamond,
        chainId,
        loanId,
        String(log.transactionHash as `0x${string}`).toLowerCase() as `0x${string}`,
        BigInt(newAskPrice),
        BigInt(newSalt),
        newConduitKey as `0x${string}`,
        newPinnedExecutor as `0x${string}`,
        newOrderHash as `0x${string}`,
        // T-086 Round-5 Block A (#313) — same feeLegs threading
        // as the Posted handler. The update path's fee schedule
        // can differ from the original post's (per §15.3 errata's
        // re-fetch rule on fee-enforced collections).
        feeLegsRaw.map(l => ({
          recipient: String(l.recipient),
          startAmount: BigInt(l.startAmount),
          endAmount: BigInt(l.endAmount),
        })),
        // T-086 Round-5 Block B (#309) — Dutch params on the
        // update path. Mirror of the Posted handler.
        auctionMode === 1
          ? {
              startAskPrice: BigInt(newAskPrice),
              endAskPrice: BigInt(endAskPrice),
              auctionEndTime: BigInt(auctionEndTime),
            }
          : undefined,
      );
      const publishedAt = publishResult.published
        ? blockAt
        : publishResult.unsupportedChain
          ? 0
          : null;
      // Try a `posted_at`-preserving UPDATE first (the common
      // case — the row exists from a prior Posted event); fall
      // back to an INSERT when no row exists (the rollout-
      // backfill case).
      // Updated path now ALSO refreshes `grace_period_end` (Codex
      // P2 round-3): a re-sign typically follows a partial
      // repayment that mutated startTime / durationDays, so the
      // grace boundary moved. Include the freshly RPC-resolved
      // value in the UPDATE.
      const upd = await env.DB.prepare(
        `UPDATE prepay_listings
           SET order_hash = ?, ask_price = ?, conduit = ?, lister = ?,
               updated_at = ?, grace_period_end = ?,
               block_number = ?, tx_hash = ?, log_index = ?,
               conduit_key = ?, salt = ?, opensea_published_at = ?,
               executor = ?, fee_legs_json = ?,
               end_ask_price = ?, auction_end_time = ?, auction_mode = ?,
               ${LAST_EVENT_SET}
         WHERE chain_id = ? AND loan_id = ?`,
      )
        .bind(
          newOrderHash,
          newAskPrice,
          conduit,
          lister,
          blockAt,
          grace.graceEnd,
          Number(log.blockNumber),
          String(log.transactionHash as `0x${string}`).toLowerCase(),
          Number(log.logIndex),
          newConduitKey,
          newSalt,
          publishedAt,
          newPinnedExecutor,
          feeLegsJson,
          endAskPrice,
          auctionEndTime,
          auctionMode,
          // #3921 B2 — as at posting: the row names the grace-end read.
          ...lastEventBinds(grace.at),
          chainId,
          loanId,
        )
        .run();
      if ((upd.meta?.changes ?? 0) === 0) {
        // No row to update — the Posted event must have been
        // missed (rollout window). Materialise from the Updated
        // payload, anchoring `posted_at` to the current event's
        // blockAt as a best-effort proxy (the true post time
        // isn't recoverable without an RPC scan).
        await env.DB.prepare(
          `INSERT OR REPLACE INTO prepay_listings
             (chain_id, loan_id, order_hash, ask_price, conduit,
              lister, posted_at, updated_at, grace_period_end,
              block_number, tx_hash, log_index,
              conduit_key, salt, opensea_published_at, executor,
              fee_legs_json, end_ask_price, auction_end_time, auction_mode,
              last_event_block, last_event_tx_index, last_event_log_index)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            chainId,
            loanId,
            newOrderHash,
            newAskPrice,
            conduit,
            lister,
            blockAt,
            blockAt,
            grace.graceEnd,
            Number(log.blockNumber),
            String(log.transactionHash as `0x${string}`).toLowerCase(),
            Number(log.logIndex),
            newConduitKey,
            newSalt,
            publishedAt,
            newPinnedExecutor,
            feeLegsJson,
            endAskPrice,
            auctionEndTime,
            auctionMode,
            ...lastEventBinds(grace.at),
          )
          .run();
      }
    } else if (log.eventName === 'PrepayListingCanceled') {
      // Cancel (borrower / grace-expired) terminates the listing
      // WITHOUT closing the loan — loan stays Active until a
      // separate terminal (repay / default / liquidation) fires. LISTING
      // ONLY, therefore — a committed swap-to-repay intent on a loan that
      // is still running must survive this.
      const loanId = Number(a.loanId as bigint);
      await _deletePrepayListing(env, chainId, loanId);
    } else if (log.eventName === 'NftSaleStarted') {
      // #3334 — the sale of an overdue loan's NFT collateral began: the loan
      // stays Active and nothing moved. Its price moves with time, so it is
      // read from the chain (`nftSale`), never kept as a row; a marketplace
      // order made with it carries its own listing event.
      await touchLoanLastEvent(env, chainId, Number(a.loanId as bigint), log);
    } else if (log.eventName === 'PrepayCollateralSaleSettled' || log.eventName === 'NftSaleBought') {
      // #3334 — an NFT bought at the Diamond runs the same settlement as a
      // filled listing (`PrepayListingFacet._settleSale`, Active → Repaid) and
      // emits only `NftSaleBought` for the close.
      // Successful collateral-sale fill. Since #2876 the sale closes the
      // loan as a REPAYMENT funded by the proceeds (Active → Repaid in
      // `PrepayListingFacet._settleSale`): the lender's due waits in the
      // stored lender's vault for `claimAsLender`, and the borrower's
      // remainder is paid to the holder's wallet or held for their claim.
      // So the row flips to `repaid` (claimable) here, and the claim's
      // `LoanSettled` settles it later through `settleLoanRow`, as after
      // any repayment. (Before #2876 the sale went straight to Settled with
      // no claim step, which is why this handler used to write `settled`.)
      const loanId = Number(a.loanId as bigint);
      // A CLOSE, not a listing end, so the shared close-out cleanup applies.
      await _clearClosedLoanSideTables(env, chainId, loanId);
      // #2476 r16 — the event block's chain time, VERIFIED (0060), or unknown
      // when it is not in hand — never the scan's clock. This is the time
      // the loan closed; the later settlement is dated by its own event.
      const blockAt = blockTimestamps.get(log.blockNumber) ?? null;
      const r = await env.DB.prepare(
        `UPDATE loans
           SET status = 'repaid', terminal_block = ?, terminal_at = ?, terminal_at_verified = ?,
               terminal_by_repair = 0, updated_at = ?,
               ${LAST_EVENT_SET}
         WHERE chain_id = ? AND loan_id = ? AND status = 'active'`,
      )
        .bind(
          Number(log.blockNumber),
          blockAt,
          blockAt === null ? 0 : 1,
          now,
          ...lastEventBinds(eventPosition(log)),
          chainId,
          loanId,
        )
        .run();
      if ((r.meta?.changes ?? 0) > 0) statusUpdates++;
    } else if (log.eventName === 'PrepayListingMatched') {
      // T-086 Round-6 / Block D (#345) — atomic match-rotation
      // settlement breadcrumb. The on-chain
      // `NFTPrepayListingAtomicFacet.matchOpenSeaOffer` emits this
      // alongside the standard `PrepayCollateralSaleSettled` in the
      // SAME tx (the atomic match settles via
      // `Seaport.matchAdvancedOrders` which fires the executor's
      // zone callback → `executorFinalizePrepaySale` → loan flip).
      // We write to `prepay_listing_match_breadcrumbs` with
      // `match_mode = 'atomic'`, NOT to `prepay_listings.matched_via`,
      // because the same-tx `PrepayCollateralSaleSettled` handler
      // above deletes the `prepay_listings` row before any
      // downstream reader sees it (Round-6 design doc §17.18 D.3 +
      // Codex round-9 P3 #344 durability fix).
      //
      // This handler is the SOLE writer of the breadcrumbs table: the
      // #335 dapp-side POST that wrote 'v1-twostep' rows, unauthenticated
      // and overwritable by anyone, was retired in #2757.
      //
      // The bidder's per-fee-recipient breakdown comes from
      // Seaport's canonical `OrderFulfilled(bidderOrderHash, ...)`
      // event in the same tx; the bidder field on this event is the
      // gross bidder identity (Seaport `offerer`).
      const loanId = Number(a.loanId as bigint);
      const bidderOrderHash = (a.bidderOrderHash as string).toLowerCase();
      const bidder = (a.bidder as string).toLowerCase();
      const matchedAt = chainTimeOf(blockTimestamps, log.blockNumber);
      await env.DB.prepare(
        `INSERT INTO prepay_listing_match_breadcrumbs
            (chain_id, tx_hash, loan_id, order_hash, bidder, matched_at, match_mode)
         VALUES (?, ?, ?, ?, ?, ?, 'atomic')
         ON CONFLICT(chain_id, tx_hash) DO UPDATE SET
            match_mode = excluded.match_mode,
            order_hash = excluded.order_hash,
            bidder     = excluded.bidder,
            loan_id    = excluded.loan_id,
            matched_at = excluded.matched_at`,
      )
        .bind(
          chainId,
          log.transactionHash,
          loanId,
          bidderOrderHash,
          bidder,
          matchedAt,
        )
        .run();
    }
    // Notes on events deliberately not state-mutating here:
    //  - LoanSettlementBreakdown / ForcedSaleSettled / BorrowerHeldExtraPaid /
    //    SwapAdapter* — informational only; surfaced via activity_events
    //    for the LoanTimeline, no `loans` row change.
    //  - LoanFallbackPending / LoanCuredFromFallback — the FallbackPending
    //    state is transient (cured → Active, or lender-claim → Defaulted);
    //    the indexer keeps `loans.status = 'active'` through the episode
    //    and the eventual terminal event (LoanRepaid / LoanDefaulted)
    //    still applies correctly.
    //  - LoanSaleCompleted (EarlyWithdrawal) — the *original* loan stays
    //    Active with a new lender (LoanSold has its own handler above;
    //    LoanSaleOfferLinked now marks the sale offer's is_sale_vehicle
    //    flag for the Rate Desk tape/candle exclusion, #1129).
    //    The internal "temp loan" the sale spins up needs no mirroring at
    //    all since #1503 item 26: it emits neither `LoanInitiated` nor a
    //    status edge, so no row is ever created for it and there is
    //    nothing here to terminalize. That is the resolution of the
    //    payload-completeness gap this note used to point at — the earlier
    //    fix (#1782) gave the vehicle a terminal event, and item 26 then
    //    removed its creation event instead, which is the stronger half:
    //    a row that never exists cannot be stuck. Vehicles created BEFORE
    //    item 26 do have rows, and they still terminalize through the
    //    #1782 safety-net branch above, which is why that branch stays.
    //  - LoanKeeperEnabled / OfferKeeperEnabled / *Details companions —
    //    not modelled in the indexer schema. (OffsetOfferCreated IS
    //    handled above — it marks the offer row's is_offset_vehicle
    //    flag for the desk's market-discovery exclusion, #1134 r5.)
    //
    // ─── Position-NFT Transfer: maintain current_owner columns ───
    // ERC721 Transfer events (mint = from 0x0, trade between holders,
    // burn = to 0x0) are projected into the loans/offers tables'
    // `*_current_owner` columns so the by-current-holder routes
    // can resolve in O(log N) without a per-request `ownerOf` RPC.
    //
    // The same tokenId can sit on either a loan position or an
    // offer position at any moment (not both — the offer's tokenId
    // transitions to a loan's lender/borrower-tokenId at offer
    // accept). We fire all 3 UPDATEs blindly; only the matching
    // row gets touched, the others no-op.
    // #3205 — the PositionNFT retires a closed position's token instead of
    // burning it (no `Transfer` to 0x0), so the retirement clears the holder
    // exactly as a burn did (#749): the position drops out of the
    // by-holder routes and the claimables.
    else if (log.eventName === 'PositionRetired') {
      const tokenId = String(a.tokenId as bigint);
      if (tokenId !== '0') {
        const writes = await env.DB.batch([
          env.DB.prepare(
            `UPDATE loans SET lender_current_owner = ?, updated_at = ?, ${LAST_EVENT_SET}
             WHERE chain_id = ? AND lender_token_id = ?`,
          ).bind('0x0000000000000000000000000000000000000000', now, ...lastEventBinds(eventPosition(log)), chainId, tokenId),
          env.DB.prepare(
            `UPDATE loans SET borrower_current_owner = ?, updated_at = ?, ${LAST_EVENT_SET}
             WHERE chain_id = ? AND borrower_token_id = ?`,
          ).bind('0x0000000000000000000000000000000000000000', now, ...lastEventBinds(eventPosition(log)), chainId, tokenId),
          env.DB.prepare(
            `UPDATE offers SET creator_current_owner = ?, updated_at = ?, ${LAST_EVENT_SET}
             WHERE chain_id = ? AND position_token_id = ?`,
          ).bind('0x0000000000000000000000000000000000000000', now, ...lastEventBinds(eventPosition(log)), chainId, tokenId),
        ]);
        if (writes.reduce((n, r) => n + (r.meta?.changes ?? 0), 0) > 0) ownershipTransfers++;
      }
    }
    else if (log.eventName === 'Transfer') {
      const tokenId = String(a.tokenId as bigint);
      const to = String(a.to as string).toLowerCase();
      // #749 — apply EVERY Transfer, INCLUDING burns (`to = 0x0`). A position
      // NFT is burned when its side claims (ClaimFacet) — writing `to` (the
      // zero address) into `*_current_owner` makes a burned position stop
      // matching the `WHERE *_current_owner = <wallet>` read predicate (a real
      // wallet is never `0x0`), so the claimed/closed position correctly drops
      // out of /loans/by-lender|by-borrower and /claimables. (Previously burns
      // were skipped, leaving the last live holder — they'd keep showing the
      // claimed position as still held.) The same tokenId sits on at most one
      // of the three rows; the others no-op.
      // #3205 — a token whose position closed (burned, or RETIRED by
      // `PositionRetired` below) keeps the zero holder: a standalone-mode
      // retired token can still move as a receipt, and that move must not
      // put a closed position back into anyone's holdings.
      // #3205 — record the move FIRST: a position-bound flow opened before
      // it can never complete (`positionFlowMoves.ts`). First because a burn
      // writes the zero holder below, after which the live-side predicate no
      // longer finds the side it burned. A mint (`from` = 0x0) records nothing.
      await recordPositionMove(
        env,
        chainId,
        {
          tokenId,
          from: String(a.from as string),
          block: Number(log.blockNumber),
          logIndex: Number(log.logIndex),
          txHash: String(log.transactionHash),
          movedAt: chainTimeOf(blockTimestamps, log.blockNumber),
        },
        liveSideSql,
      );
      // RPC read-diet PR 0 — count only Transfers that re-pointed a TRACKED
      // row (mint-before-insert Transfers match nothing and are seeded by
      // the LoanInitiated/OfferCreated handlers, whose own keys fire in the
      // same scan). Trades AND claim-burns both count: each changes who the
      // holder is, which is what claimables/own-position views key on.
      const ownerRowsTouched = await writePositionHolder(env, chainId, tokenId, to, now, eventPosition(log));
      if (ownerRowsTouched > 0) ownershipTransfers++;
      // #1130 — append-only participation history: the transfer RECIPIENT
      // becomes a participant of whichever loan side this tokenId sits on.
      // Burns (to = 0x0) append nothing — leaving the previous holder's row
      // in place is exactly the "history, not a pointer" property the
      // History tab needs. tokenId '0' is the stub-row sentinel (matches
      // every unhealed stub via lender_token_id = '0'), never a real ERC721
      // id — skip it. Mint Transfers for a loan initiated in this same
      // batch usually precede the loans-row INSERT within the tx, so the
      // SELECT finds nothing — the LoanInitiated handler is the seed there;
      // this path covers post-init secondary transfers.
      if (
        tokenId !== '0' &&
        to !== '0x0000000000000000000000000000000000000000'
      ) {
        const sideMatches = (
          await env.DB.prepare(
            // #3318 Codex r3 — the same live-side predicate as the owner
            // updates above: a retired (or burned) side records no
            // participant, so a receipt bought after its position closed is
            // never history of that loan.
            `SELECT loan_id, 'lender' AS role FROM loans
              WHERE chain_id = ?1 AND lender_token_id = ?2 AND ${liveSideSql('lender_current_owner')}
             UNION ALL
             SELECT loan_id, 'borrower' AS role FROM loans
              WHERE chain_id = ?1 AND borrower_token_id = ?2 AND ${liveSideSql('borrower_current_owner')}`,
          )
            .bind(chainId, tokenId)
            .all<{ loan_id: number; role: 'lender' | 'borrower' }>()
        ).results ?? [];
        const transferAt = chainTimeOf(blockTimestamps, log.blockNumber);
        for (const m of sideMatches) {
          await recordLoanParticipant(env, chainId, m.loan_id, to, m.role, transferAt, eventPosition(log));
        }
      }
    }
  }

  // #1782 — apply the deferred safety-net status edges, now that every specific
  // handler in the loop above has had its turn. The guard is what makes this
  // safe to run unconditionally: a row a specific handler already terminalized
  // no longer matches `status IN ('active','fallback_pending')`, so this is a
  // no-op there and only fills a genuine gap. Same predicate as before, moved;
  // see `deferredStatusEdges` for why the move was required.
  for (const [loanId, { terminal, blockNumber, pos }] of deferredStatusEdges) {
    if (terminal === 'settled' && loanSettledInScan.has(loanId)) continue;
    const r = await env.DB.prepare(
      `UPDATE loans SET status = ?, terminal_block = ?, terminal_at = ?, terminal_by_repair = 0, updated_at = ?, ${LAST_EVENT_SET}
       WHERE chain_id = ? AND loan_id = ? AND status IN ('active', 'fallback_pending')`,
    )
      .bind(terminal, blockToNumber(blockNumber), now, now, ...lastEventBinds(pos), chainId, loanId)
      .run();
    if ((r.meta?.changes ?? 0) > 0) statusUpdates++;
    // CLEANUP RUNS WHETHER OR NOT THE UPDATE CHANGED A ROW (#2190 r4
    // `4007191882`). Guarding it on `changes > 0` made it unreachable on a
    // REPLAY: an isolate that dies after this UPDATE commits but before the
    // cleanup leaves the cursor unadvanced, so the event is re-processed —
    // and the re-processed UPDATE matches zero rows, because the row is
    // already terminal, so the guard skipped the cleanup permanently and
    // the closed loan kept publishing a stale listing or swap action.
    //
    // Unconditional is also the rule the repair path settled on for the
    // same reason: what licenses clearing the side tables is the loan being
    // closed, not this particular writer having been the one to close it.
    // The deletes are idempotent.
    await _clearClosedLoanSideTables(env, chainId, loanId);
  }

  // Rate Desk (#1129) — propagate the sale-vehicle flag from the initiating
  // offer onto the freshly-inserted loan row. The temp bookkeeping loan a
  // lender-sale vehicle initiates must never print on the desk's tape/candles
  // as a market fill. Idempotent (flag-only UPDATE gated on the offer flag);
  // runs after the log loop so it covers every insert path, and after the
  // same-batch LoanSaleOfferLinked handler above has marked the offer.
  for (const { loanId, offerId } of initiatedPairs) {
    await env.DB.prepare(
      `UPDATE loans /* last-event: unchanged — copies the sale-vehicle mark the initiating offer carries; the row's own LoanInitiated insert in this block already names its event */ SET is_sale_vehicle = 1
        WHERE chain_id = ?1 AND loan_id = ?2
          AND EXISTS (SELECT 1 FROM offers o
                       WHERE o.chain_id = ?1 AND o.offer_id = ?3
                         AND o.is_sale_vehicle = 1)`,
    )
      .bind(chainId, loanId, offerId)
      .run();
  }

  // #4537 — record each basket loan's legs at the event's block, after the
  // loan rows are written. The collateral-legs lane then finds the read as
  // current (its block is the loan's opening event) and makes no chain read
  // for it; a later leg change moves the loan's last event past this block
  // and the lane reads the legs again. A replay of an older range never
  // overwrites legs a later read recorded.
  for (const b of basketLegsOpened) {
    await recordLegRead(env.DB, chainId, 'loan', Number(b.loanId), b.blockNumber, { kind: 'basket', legs: b.legs }, now);
  }
  for (const st of basketLegsStamped) await recordBasketLegStamps(env.DB, chainId, st.loanId, st.tiers, st.lines, st.pos);

  return { newLoans, statusUpdates, entitlementUpdates, ownershipTransfers };
}


async function flipLoanStatus(
  env: Env,
  chainId: number,
  args: Record<string, unknown>,
  log: DecodedLog,
  status: 'repaid' | 'defaulted' | 'liquidated' | 'settled',
  /** Some terminal events key the loan by a non-`loanId` arg —
   *  `OffsetCompleted.originalLoanId`, `LoanRefinanced.oldLoanId`. Pass
   *  that loanId here; defaults to `args.loanId` otherwise. */
  loanIdOverride?: number,
): Promise<boolean> {
  const loanId = loanIdOverride ?? Number(args.loanId as bigint);
  const now = Math.floor(Date.now() / 1000);
  const r = await env.DB.prepare(
    `UPDATE loans SET status = ?, terminal_block = ?, terminal_at = ?, terminal_by_repair = 0, updated_at = ?, ${LAST_EVENT_SET}
     WHERE chain_id = ? AND loan_id = ? AND status = 'active'`,
  )
    .bind(status, Number(log.blockNumber), now, now, ...lastEventBinds(eventPosition(log)), chainId, loanId)
    .run();
  return (r.meta?.changes ?? 0) > 0;
}

// ──────────────────────────────────────────────────────────────────
// Unified activity event ledger.
// ──────────────────────────────────────────────────────────────────

// Exported for test/activityLedger.test.ts, which EXECUTES it against a
// recording DB stub — the behavioral half of the #1794 coverage guardrail
// (one insert per decoded log, references bound, count returned).
export async function recordActivityEvents(
  logs: DecodedLog[],
  env: Env,
  chainId: number,
  blockTimestamps: Map<bigint, number>,
  /** The logs were emitted by accounts' vaults, each checked against the
   *  factory's record (`userVaults.checkVaultEmitters`): their rows carry the
   *  emitter in `vault_emitter`. A Diamond row leaves it null. */
  opts: { vaultEmitted?: boolean } = {},
): Promise<number> {
  const { events, participants } = await activityRows(logs, env, chainId, blockTimestamps, opts);
  let inserted = 0;
  for (const row of events) {
    const result = await env.DB.prepare(
      `INSERT OR IGNORE INTO activity_events
        (chain_id, block_number, log_index, tx_hash, kind,
         loan_id, offer_id, actor, args_json, block_at,
         asset, asset_type, amount, amount_max, token_id, quantity, vault_emitter)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(...row)
      .run();
    if ((result.meta?.changes ?? 0) > 0) inserted++;
  }
  await writeParticipants(env.DB, chainId, participants);
  return inserted;
}

/** One `activity_events` row, in the insert's column order. */
type ActivityRow = (string | number | null)[];

/** Rows in one bulk insert: a few hundred bytes each, so the bound JSON stays
 *  well inside D1's 2 MB value ceiling. */
const ACTIVITY_ROWS_PER_STATEMENT = 250;

/**
 * The statements that insert `rows`, many rows to a statement, for a batch
 * whose size must not follow the number of events it records: D1 counts every
 * statement of a batch against the invocation's allowance.
 */
function activityInsertStatements(db: D1Database, rows: readonly ActivityRow[]): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += ACTIVITY_ROWS_PER_STATEMENT) {
    out.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO activity_events
            (chain_id, block_number, log_index, tx_hash, kind,
             loan_id, offer_id, actor, args_json, block_at,
             asset, asset_type, amount, amount_max, token_id, quantity, vault_emitter)
           SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
                  json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]'),
                  json_extract(value, '$[6]'), json_extract(value, '$[7]'), json_extract(value, '$[8]'),
                  json_extract(value, '$[9]'), json_extract(value, '$[10]'), json_extract(value, '$[11]'),
                  json_extract(value, '$[12]'), json_extract(value, '$[13]'), json_extract(value, '$[14]'),
                  json_extract(value, '$[15]'), json_extract(value, '$[16]')
             FROM json_each(?)`,
        )
        .bind(JSON.stringify(rows.slice(i, i + ACTIVITY_ROWS_PER_STATEMENT))),
    );
  }
  return out;
}

/**
 * The ledger rows of `logs`, one per log, and the wallets each one names.
 * {@link recordActivityEvents} inserts them as the scan goes; a range read
 * late puts them in the one batch that says the range was read
 * (`vaultEventGaps.ts`). Both write the same rows.
 */
async function activityRows(
  logs: readonly DecodedLog[],
  env: Env,
  chainId: number,
  blockTimestamps: Map<bigint, number>,
  opts: { vaultEmitted?: boolean },
): Promise<{ events: ActivityRow[]; participants: ParticipantRow[] }> {
  // T-086 Round-8 §19.7e + Codex round-16 P2 #2 — `OfferConsumedBySale`
  // events carry only (offerId, executor) in args. The executor is the
  // protocol's CollateralListingExecutor singleton — never the
  // borrower (the offer creator who SHOULD see the row in their
  // Activity feed). The dapp's `indexedToActivityEvent` derives
  // participants from `args` + the indexer's `actor`; without an
  // enriched args bag the borrower's wallet never lands in
  // participants and the Activity feed silently hides the sold-row
  // from the borrower. Pre-fetch the creator from the `offers` table
  // in one batched lookup before the row INSERTs so the per-row D1
  // round-trips stay bounded. Same-batch races (OfferCreated +
  // OfferConsumedBySale in the same indexer batch) leave creator
  // null and the borrower hidden — matches the pre-fix behaviour,
  // not a new degradation.
  const creatorByOfferId = await loadSaleCreators(env, chainId, [...logs]);

  // #2383 — the asset/amount each row moved or offered, fixed here where the
  // sibling events and the loan/offer records are at hand (see
  // activityValue.ts for why not in the client).
  const valueCtx = await loadActivityValueContext(env, chainId, [...logs]);

  const events: ActivityRow[] = [];
  // #3677 — each event's participants, written beside it so `/activity?wallet=`
  // can answer for a wallet.
  const participantWrites: ParticipantRow[] = [];
  for (const log of logs) {
    const args = withSaleCreator(log, creatorByOfferId);
    const { actor, loanId, offerId } = pluckActivityRefs(log.eventName, args);
    participantWrites.push(
      ...participantRows(
        Number(log.blockNumber),
        log.logIndex,
        eventParticipants(log.eventName, args as Record<string, unknown>, actor),
      ),
    );
    const v = activityValue(log.eventName, args as Record<string, unknown>, valueCtx);
    const argsJson = serializeArgs(args);
    const blockAt = chainTimeOf(blockTimestamps, log.blockNumber);
    events.push([
      chainId,
      Number(log.blockNumber),
      log.logIndex,
      log.transactionHash.toLowerCase(),
      log.eventName,
      loanId,
      offerId,
      actor,
      argsJson,
      blockAt,
      v.asset,
      v.assetType,
      v.amount,
      v.amountMax,
      v.tokenId,
      v.quantity,
      opts.vaultEmitted ? ((log as { emitter?: string }).emitter ?? null) : null,
    ]);
  }
  return { events, participants: participantWrites };
}

/**
 * The creator of every offer an `OfferConsumedBySale` in `logs` consumed, read
 * from `offers` in one chunked batch. Shared by the final feed and the pending
 * lane (#3411, Codex #3557 r2), so both file a sale row under the same wallet.
 */
async function loadSaleCreators(env: Env, chainId: number, logs: DecodedLog[]): Promise<Map<number, string>> {
  const consumedOfferIds = new Set<number>();
  for (const log of logs) {
    if (log.eventName === 'OfferConsumedBySale') {
      const id = Number((log.args as Record<string, unknown>).offerId as bigint);
      if (Number.isFinite(id)) consumedOfferIds.add(id);
    }
  }
  const creatorByOfferId = new Map<number, string>();
  if (consumedOfferIds.size > 0) {
    // CHUNKED (#2234). The comment above says "one batched lookup … so the
    // per-row D1 round-trips stay bounded", and that was true of the
    // round-trips and not of the BINDS: this set is as large as the number of
    // `OfferConsumedBySale` events in the ingest batch, which nothing here
    // caps, and D1 refuses a statement carrying more than 100 bound
    // parameters. A busy range would have thrown, and — this being inside the
    // batch that writes the activity rows — taken the whole batch with it.
    //
    // Still one subrequest: `batch()` costs one however many statements it
    // carries, so the "one batched lookup" the comment promises survives
    // becoming several statements.
    const chunks = chunkD1InList(Array.from(consumedOfferIds), {
      before: [chainId],
    });
    const parts = await env.DB.batch<{ offer_id: number; creator: string }>(
      chunks.map((c) =>
        env.DB.prepare(
          `SELECT offer_id, creator FROM offers
        WHERE chain_id = ? AND offer_id IN (${c.placeholders})`,
        ).bind(...c.binds),
      ),
    );
    for (const part of parts) {
      for (const r of part.results ?? []) {
        creatorByOfferId.set(r.offer_id, r.creator);
      }
    }
  }

  return creatorByOfferId;
}

/** A log's args, with `creator` added to an `OfferConsumedBySale` whose offer
 *  creator is known (see `loadSaleCreators`). */
function withSaleCreator(log: DecodedLog, creatorByOfferId: ReadonlyMap<number, string>): Record<string, unknown> {
  const args = log.args as Record<string, unknown>;
  if (log.eventName !== 'OfferConsumedBySale') return args;
  const creator = creatorByOfferId.get(Number(args.offerId as bigint));
  // Add `creator` so the actor rule files the row under the borrower, who is
  // then its participant on the Activity page
  // (`@vaipakam/lib/activityParticipants`, #2703).
  return creator ? { ...args, creator } : args;
}

/**
 * #2383 — the sibling maps and the loan/offer records this batch's activity
 * values need. The records are read AFTER the batch's own offer and loan writes
 * (runChainPass orders them so), so a loan or offer created in this batch is
 * found. One `batch()` round trip, chunked under D1's bind cap.
 */
async function loadActivityValueContext(
  env: Env,
  chainId: number,
  logs: DecodedLog[],
): Promise<ActivityValueContext> {
  const { ctx, loanIds, offerIds } = collectBatch(logs);
  const loanChunks = chunkD1InList(loanIds, { before: [chainId] });
  const offerChunks = chunkD1InList(offerIds, { before: [chainId] });
  if (loanChunks.length + offerChunks.length === 0) return ctx;
  const statements = [
    ...loanChunks.map((c) =>
      env.DB.prepare(
        `SELECT 'loan' AS k, l.loan_id AS id, l.lending_asset, l.asset_type, l.token_id,
                l.collateral_asset, l.collateral_asset_type, l.collateral_token_id,
                o.prepay_asset, o.quantity, o.collateral_quantity
           FROM loans l
           LEFT JOIN offers o ON o.chain_id = l.chain_id AND o.offer_id = l.offer_id
          WHERE l.chain_id = ? AND l.loan_id IN (${c.placeholders})`,
      ).bind(...c.binds),
    ),
    ...offerChunks.map((c) =>
      env.DB.prepare(
        `SELECT 'offer' AS k, offer_id AS id, lending_asset, asset_type, token_id, quantity
           FROM offers WHERE chain_id = ? AND offer_id IN (${c.placeholders})`,
      ).bind(...c.binds),
    ),
  ];
  type Row = {
    k: 'loan' | 'offer';
    id: number;
    lending_asset: string;
    asset_type: number;
    token_id: string;
    collateral_asset?: string;
    collateral_asset_type?: number;
    collateral_token_id?: string;
    prepay_asset?: string | null;
    quantity?: string | null;
    collateral_quantity?: string | null;
  };
  const parts = await env.DB.batch<Row>(statements);
  for (const part of parts) {
    for (const r of part.results ?? []) {
      if (r.k === 'loan') {
        ctx.loans.set(r.id, {
          lendingAsset: r.lending_asset,
          assetType: r.asset_type,
          tokenId: r.token_id,
          collateralAsset: r.collateral_asset ?? '',
          collateralAssetType: r.collateral_asset_type ?? 0,
          collateralTokenId: r.collateral_token_id ?? '0',
          // An all-zero prepay asset is "none", not the zero-address token.
          prepayAsset:
            r.prepay_asset && !/^0x0{40}$/i.test(r.prepay_asset) ? r.prepay_asset.toLowerCase() : null,
          quantity: r.quantity ?? null,
          collateralQuantity: r.collateral_quantity ?? null,
        });
      } else {
        ctx.offers.set(r.id, {
          lendingAsset: r.lending_asset,
          assetType: r.asset_type,
          tokenId: r.token_id,
          quantity: r.quantity ?? null,
        });
      }
    }
  }
  return ctx;
}

/** Map a decoded event to the cross-domain reference columns the
 *  activity_events ledger denormalizes for fast filtering. The full
 *  args bag is preserved separately in `args_json`. */
/// @dev The grace end the CONTRACT holds the loan's listing to, read from
///      `getPrepayContext(loanId, asOf).graceEnd` — the value the Diamond's
///      own listing builder uses for the order. Read from the contract rather
///      than recomputed as `startTime + durationDays + grace` (#2808): since
///      the D2 loan clock (#668 / #935) the grace end is the original one
///      moved by the protocol's paused time since the loan's start, and a
///      second copy of that rule here would drift from the one the order was
///      built with. On a Diamond that predates the loan clock the same read
///      returns that Diamond's own unmoved value, so no branch is needed.
///      `asOf` only prices the context's settlement legs, which this caller
///      does not use.
///      Falls back to `0` (sentinel) on RPC failure, with a console.error.
async function _resolveGraceEnd(
  client: PublicClient,
  diamond: Address,
  loanId: number,
  /** #763 — pin the read to the triggering event's block so a
   *  partial-failure re-scan (or a cron catch-up that runs an old block range
   *  after later blocks were seen) reads the grace boundary as it stood AT
   *  that event, not a post-`scanTo` `latest` that a later partial repay
   *  or a pause could have moved. Omit (undefined) to read `latest` — viem treats an absent `blockNumber` as
   *  the latest head. */
  blockNumber?: bigint,
): Promise<{ graceEnd: number; at: RowPosition }> {
  try {
    const ctx = (await client.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getPrepayContext',
      args: [BigInt(loanId), BigInt(Math.floor(Date.now() / 1000))],
      blockNumber,
    })) as { graceEnd: bigint };
    // #3921 B2 — where the figure came from: the pinned block, or (the
    // `latest` fallback) a block this read cannot name.
    return {
      graceEnd: Number(ctx.graceEnd),
      at: blockNumber === undefined ? UNKNOWN_POSITION : readPosition(blockNumber),
    };
  } catch (err) {
    // #763 (Codex #767 P2) — a block-pinned read can fail when the RPC can't
    // serve HISTORICAL state for `blockNumber` on a catch-up (non-archive /
    // transient). Do NOT persist the `0` sentinel for that — it'd advance the
    // cursor with a permanently-wrong "unknown grace end". Fall back to a
    // `latest` read (the pre-#763 behaviour: a possibly-slightly-stale but
    // PRESENT boundary); only a total RPC failure reaches the `0` sentinel.
    if (blockNumber !== undefined) {
      console.warn(
        `[chainIndexer] _resolveGraceEnd(${loanId}) block-pinned read failed; retrying at latest`,
        redactedError(err),
      );
      return _resolveGraceEnd(client, diamond, loanId);
    }
    console.error(`[chainIndexer] _resolveGraceEnd(${loanId}) failed`, redactedError(err));
    // Sentinel — the frontend treats 0 as "unknown grace end".
    return { graceEnd: 0, at: UNKNOWN_POSITION };
  }
}

/// @dev T-086 step 14 — best-effort autonomous OpenSea republish
///      called from the `PrepayListingPosted` and
///      `PrepayListingUpdated` handlers. Never throws — failures
///      land in console.error and leave `opensea_published_at`
///      NULL on the prepay_listings row so a future cron tick can
///      retry (#311 covers the explicit retry loop). Returns
///      `{ published: true }` when OpenSea returned 2xx so the
///      handler can flip the persisted flag.
async function _maybePublishToOpenSea(
  env: Env,
  client: PublicClient,
  diamond: Address,
  chainId: number,
  loanId: number,
  txHash: `0x${string}`,
  askPrice: bigint,
  salt: bigint,
  conduitKey: `0x${string}`,
  executor: `0x${string}`,
  expectedOrderHash: `0x${string}`,
  // T-086 Round-5 Block A (#313) — pass the recorded fee legs
  // through so the autonomous-publish JS reconstruction matches
  // the on-chain hash on fee-enforced collections. Empty for
  // fee-free posts.
  feeLegs: ReadonlyArray<{ recipient: string; startAmount: bigint; endAmount: bigint }>,
  // T-086 Round-5 Block B (#309) — Dutch params. Undefined for
  // fixed-price posts (the publish helper falls back to the
  // Round-4 fixed-price shape verbatim). Defined when the event's
  // `mode == PREPAY_MODE_DUTCH (1)`. Since #2876 the order hashes
  // no protocol leg, so these three event-derived values are all
  // the Dutch shape needs.
  dutch?: { startAskPrice: bigint; endAskPrice: bigint; auctionEndTime: bigint },
): Promise<{ published: boolean; unsupportedChain: boolean }> {
  try {
    const result = await indexerPublishPrepayListing(
      {
        publicClient: client,
        diamondAddress: diamond as `0x${string}`,
        chainId,
        loanId: BigInt(loanId),
        txHash,
        askPrice,
        salt,
        conduitKey,
        executor,
        expectedOrderHash,
        feeLegs,
        dutch: dutch
          ? {
              startAskPrice: dutch.startAskPrice,
              endAskPrice: dutch.endAskPrice,
              auctionEndTime: dutch.auctionEndTime,
            }
          : undefined,
      },
      env,
    );
    if (!result.published) {
      console.warn(
        `[chainIndexer] OpenSea publish failed loan=${loanId} chain=${chainId}: ${result.error}`,
      );
    }
    // Surface the unsupported-chain case to the handler so it can
    // mark the row terminal (`opensea_published_at = 0`) and stop
    // the sweep from re-trying it forever (Codex P1 on PR #315).
    const unsupportedChain =
      !result.published &&
      (result.error?.startsWith('unsupported-chain') ?? false);
    return { published: result.published, unsupportedChain };
  } catch (err) {
    console.error(
      `[chainIndexer] _maybePublishToOpenSea(${loanId}) threw`,
      redactedError(err),
    );
    return { published: false, unsupportedChain: false };
  }
}

/// @dev T-086 step 12 / Codex P2 round-2: delete any live
///      prepay-listing row for `loanId` on EVERY terminal-event
///      handler that closes the loan (LoanRepaid /
///      LoanPreclosedDirect / OffsetCompleted / LoanRefinanced /
///      LoanDefaulted / HFLiquidationTriggered). The Seaport executor's
///      zone callback already gates on `loan.status == Active`,
///      so a later fill against the stale orderHash would revert
///      on-chain — but the indexer's `prepay_listings` row
///      would still show the listing as live to the frontend
///      until someone explicitly cancelled. This cleanup keeps
///      the indexed projection consistent with the on-chain
///      truth as soon as the closing event lands.
async function _deletePrepayListing(
  env: Env,
  chainId: number,
  loanId: number,
): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM prepay_listings WHERE chain_id = ? AND loan_id = ?`,
  )
    .bind(chainId, loanId)
    .run();
}

/// @dev T-090 v1.1 Sub 2 — drop a loan's committed swap-to-repay intent.
///      Extracted from the three intent handlers that each carried this
///      DELETE inline, so the close-out helper below can reuse it rather
///      than growing a fourth copy.
/**
 * How a grace-period sale order ended without a fill, in the order of the
 * contracts' `LibLiveOrder.OrderEnd`: the holder's own cancel, or the step on
 * the loan it gave way to. A test compares this list with that enum.
 */
export const GRACE_SALE_END_REASONS = [
  'holder_cancelled',
  'repaid_in_full',
  'repaid_in_part',
  'interest_paid',
  'collateral_added',
  'extended',
  'refinanced',
  'sold_and_repaid',
  'sold_and_reduced',
  'repaid_from_collateral',
  'collateral_withdrawn',
  'collateral_swapped',
  'terms_changed',
  'closed_early',
  'offset_used',
  'handed_over',
] as const;

/** The stored word for an order's end. A step this build does not know is
 *  stored as `ended_by_step`: the order is over either way. */
export function graceSaleEndReason(reason: number): string {
  return GRACE_SALE_END_REASONS[reason] ?? 'ended_by_step';
}

/// @dev #3334 — the end of a grace-period sale order, named by the event
///      that ended it. Keyed by ORDER HASH, never by loan: an intent event
///      for a swap-to-repay commit carries a hash no grace row has, so it
///      touches nothing here. A row already ended keeps its first end (a
///      replay of the same events writes the same one), and an ending read
///      again never ends a later posting of the same hash.
async function _endGraceSaleOrder(
  env: Env,
  chainId: number,
  orderHash: string,
  reason: string,
  by: string | null,
  log: PositionedLog & { blockNumber: bigint; transactionHash: string },
  blockTimestamps: ReadonlyMap<bigint, number>,
): Promise<void> {
  // Every ending event indexes its order hash; a log without one names no
  // order, so there is nothing to end.
  if (typeof orderHash !== 'string') return;
  await env.DB.prepare(
    `UPDATE grace_sale_orders
        SET ended_at = ?, end_reason = ?, ended_by = ?, ended_tx_hash = ?,
            ${LAST_EVENT_SET}
      WHERE chain_id = ? AND order_hash = ? AND ended_at IS NULL
        AND (posted_block, posted_log_index) <= (?, ?)`,
  )
    .bind(
      chainTimeOf(blockTimestamps, log.blockNumber),
      reason,
      by ? by.toLowerCase() : null,
      log.transactionHash,
      ...lastEventBinds(eventPosition(log)),
      chainId,
      orderHash.toLowerCase(),
      Number(log.blockNumber),
      Number(log.logIndex),
    )
    .run();
}

async function _deleteSwapToRepayIntent(
  env: Env,
  chainId: number,
  loanId: number,
): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM swap_to_repay_intents WHERE chain_id = ? AND loan_id = ?`,
  )
    .bind(chainId, loanId)
    .run();
}

/// @dev EVERY side-table row that represents a LIVE ACTION on a loan and
///      must not outlive it. Call this wherever a loan CLOSES — not
///      wherever a listing happens to end.
///
///      This exists because #2190 found the same gap twice in consecutive
///      review rounds: the #2101 reconciliation pass repaired a loan row
///      to terminal and left first a live prepay listing and then a live
///      swap-to-repay intent behind it, each of which the app goes on
///      publishing with an action attached (`/loans/:id/prepayListing`,
///      and `handleLoanById`'s `swapToRepayIntent` block). Patching the
///      second table the way the first was patched would have left the
///      third to be found the same way, so the repair no longer keeps its
///      own list of tables: it calls THIS, and a table added here reaches
///      it with no change on that side.
///
///      The distinction it encodes is real and not cosmetic —
///      `LoanTermsChanged` and `PrepayListingCanceled` end a LISTING without
///      closing the loan, so they keep calling `_deletePrepayListing`
///      alone and must not acquire the intent delete.
///
///      Idempotent, and deliberately safe to run more than once per loan:
///      a close-out tx normally also emits the intent's own
///      `SwapToRepayIntentFilled` / `ForceCancelled`, whose handlers delete
///      the same row. One caution for a future editor — the
///      `SwapToRepayIntentFilled` handler reads `committed_by` off that row
///      BEFORE deleting it (the #421 attribution), so this helper must
///      never be moved ahead of that read. Today no contract path emits a
///      loan-terminal event in the same tx as an intent fill (the fill's
///      own transition surfaces as `LoanStatusChanged`, which is applied
///      after the log loop), so the order cannot arise; if one ever does,
///      pre-index the lookup the way `loanDetailsByLoanId` is pre-indexed
///      rather than reordering the cleanup.
///      The LIST is exposed separately from the EXECUTION
///      (`_closedLoanSideTableStatements`) so a caller that must close the
///      loan and clear its side tables ATOMICALLY can fold these statements
///      into its own `batch` instead of running them afterwards. The
///      reconciliation pass does exactly that (#2190 round 3): a repair that
///      committed the status and then died would leave a row that is no
///      longer live, so nothing would ever re-examine it, and the listing or
///      intent would stay published forever. Keeping the list here and the
///      transaction at the call site is what lets both be true — one place
///      names the tables, and each caller decides what it must be atomic
///      with.
export function _closedLoanSideTableStatements(
  env: Env,
  chainId: number,
  loanId: number,
  /**
   * Whether `loan_reconcile_quarantine` exists on this database.
   *
   * REQUIRED, not defaulted (#2213 r2 `4011776381`). These statements go into
   * a D1 batch, and D1 rejects the WHOLE batch if one names a missing table —
   * which during the deploy window (#2214) would throw out of
   * `processLoanLogs` and stop the chain cursor advancing, so the chain would
   * index nothing until the migration landed. That is far worse than the
   * defect the quarantine fixes, and it is what my own round-1 fix introduced
   * by adding an unguarded reference to a shared batch.
   *
   * A default of `true` would put the hazard one forgotten argument away; a
   * default of `false` would silently skip the release. Making it explicit
   * costs each caller one word and makes neither possible.
   */
  quarantineAvailable: boolean,
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = _loanSideTableStatements(env, chainId, loanId);
  // THE QUARANTINE MARK, RELEASED BY THE CLOSE-OUT (#2213 r1 `4011674986`).
  //
  // Without this the release could only ever come from the reconciliation
  // pass's own report — and a loan quarantined after a transient read, whose
  // ordinary terminal event then arrives before the rotation revisits it,
  // leaves the live set for good. The pass never selects it again, so no
  // report can name it, and the mark sits there being reported stale forever.
  // A mark that cannot be released is the mirror image of the defect the
  // quarantine fixes.
  //
  // Here rather than in the pass because this is the list every close-out
  // already shares — which is exactly why the list exists.
  //
  // Omitted entirely when the table is absent, rather than added and allowed
  // to fail: there is no mark to release on a database that has no memory,
  // and a batch naming a missing table takes the close-out down with it.
  if (quarantineAvailable) {
    // THROUGH THE SHARED BUILDER, so this release is disclosed like every
    // other (#2231 r9 `4036242408`). It was a hand-written DELETE, and that
    // is exactly how it came to be the one release path nothing announced:
    // disclosure was added to the sweep and to the settle path as each was
    // noticed, and nothing made a third site inherit it.
    statements.push(quarantineReleaseStatement(env.DB, chainId, loanId));
  }
  return statements;
}

/**
 * THE LIST of a loan's side tables — the rows that exist only while the loan
 * is running and publish an action against it (a live prepay listing, a
 * pending swap-to-repay intent). `_closedLoanSideTableStatements` adds the
 * close-out's quarantine release to it; the orphan withdrawal (#2197) clears
 * these tables and every other one that names the loan, under its own move
 * guard (`LOAN_TABLES` in `loanOrphans.ts`, which a test holds against the
 * migrated schema).
 */
export function _loanSideTableStatements(
  env: Env,
  chainId: number,
  loanId: number,
): D1PreparedStatement[] {
  return [
    env.DB.prepare(
      `DELETE FROM prepay_listings WHERE chain_id = ? AND loan_id = ?`,
    ).bind(chainId, loanId),
    env.DB.prepare(
      `DELETE FROM swap_to_repay_intents WHERE chain_id = ? AND loan_id = ?`,
    ).bind(chainId, loanId),
    // #3334 — a grace-period sale order still open on a closed loan is not
    // live. Every route that ends one names its own end first (the fill, the
    // cancels, GraceSaleOrderEnded); this is the catch-all for a close by
    // any other route, so the app never offers a dead order as live. Kept as
    // a row, not deleted: the relay pass reads the end to stop retrying.
    env.DB.prepare(
      `UPDATE grace_sale_orders
          SET ended_at = CAST(strftime('%s', 'now') AS INTEGER), end_reason = 'loan_closed'
        WHERE chain_id = ? AND loan_id = ? AND ended_at IS NULL
        /* last-event: unchanged — the loan's own closing event is the record; this marks only that the order stopped with it */`,
    ).bind(chainId, loanId),
  ];
}

/**
 * Test seam — kept under its old name for the suites that call it; it resets
 * the ONE probe both lanes now share (`loanQuarantine.ts`, #2221).
 */
export function _resetQuarantineWriteProbe(): void {
  _resetQuarantineAvailability();
}

/**
 * #4537 C4 — move a loan row's last event to `log` and change nothing else.
 * For an event that changes only what a lane reads from the chain (a basket
 * loan's leg record after its in-kind close-out or a slice hand-over): the
 * legs lane reads a row again once its last event is past its last read.
 * {@link LAST_EVENT_SET} keeps the later position, so a replay of an older
 * event never moves the row backwards.
 */
async function touchLoanLastEvent(env: Env, chainId: number, loanId: number, log: DecodedLog): Promise<void> {
  await env.DB.prepare(
    `UPDATE loans SET updated_at = ?, ${LAST_EVENT_SET}
      WHERE chain_id = ? AND loan_id = ?`,
  )
    .bind(Math.floor(Date.now() / 1000), ...lastEventBinds(eventPosition(log)), chainId, loanId)
    .run();
}

async function _clearClosedLoanSideTables(
  env: Env,
  chainId: number,
  loanId: number,
): Promise<void> {
  const availability = await quarantineAvailability()(env.DB as never);
  const outcome = await env.DB.batch(
    _closedLoanSideTableStatements(env, chainId, loanId, availability === 'present'),
  );
  // This batch can carry a quarantine release, so it reports one (#2231 r9
  // `4036242408`). Nothing else observes it: the terminal sweep runs later
  // and finds the marker already gone, and the settle path never sees this
  // loan again because it has left the set the rotation selects from.
  discloseQuarantineReleases(chainId, outcome, Math.floor(Date.now() / 1000), 'closed-out');
  // NO FOLLOW-UP DELETE HERE, deliberately (#2213 r15 `4013952990`).
  //
  // r14 added one for the `'unknown'` case, and a single attempt in the same
  // invocation is not a retry path: if it failed too, this loan was terminal
  // by then and had left the set the reconciliation rotation selects from, so
  // its row was held and reported stale forever. `releaseTerminalQuarantine`
  // sweeps every held row whose loan is no longer live, on every pass, so a
  // release missed for ANY reason is picked up — which covers this case
  // without a second code path that has to be right.
}

/// The `*_current_owner` refresh a repair may fold into its own batch, for
/// the sides whose holder the chain actually named (#2190 r7 `4008463632`).
///
/// AN ANSWER IS RECORDED; A NON-ANSWER CHANGES NOTHING. `resolveCurrentHolders`
/// returns `null` both for a token that no longer exists and for a read that
/// did not complete, and those two are not separable — the classifier that
/// tried was deleted as a #2107 shape (`4008330661`). But only the ABSENCE was
/// ever ambiguous: an address `ownerOf` returned at the pinned safe head
/// infers nothing and can only replace a stale owner with a verified one.
/// `9e5375efc` removed the whole write when it removed the classifier, which
/// took the safe half with the unsafe one.
///
/// TWO LITERAL STATEMENTS rather than one interpolated on the side name. A
/// `${side}_current_owner` template would be the third time dynamic SQL in
/// this PR slipped past the `#1149` schema guard, which can only check column
/// names it can read; raising that guard's skip pin to accommodate string
/// building is how it stops checking anything.
///
/// Deliberately NOT gated on the repair's compare-and-set, for the same reason
/// the side-table deletes are not: a chain-verified holder is the holder
/// whoever closed the loan, whereas "we found this by checking" is true only if
/// this pass was the one that did.
export function _verifiedHolderStatements(
  env: Env,
  chainId: number,
  loanId: number,
  holders: { lender: string | null; borrower: string | null },
  updatedAt: number,
  /** #3921 B2 — the holders were read at this block (`ownerOf`, pinned). */
  readAt: RowPosition,
): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  if (holders.lender) {
    out.push(
      env.DB.prepare(
        `UPDATE loans SET lender_current_owner = ?, updated_at = ?, ${LAST_EVENT_SET}
          WHERE chain_id = ? AND loan_id = ?`,
      ).bind(holders.lender, updatedAt, ...lastEventBinds(readAt), chainId, loanId),
    );
  }
  if (holders.borrower) {
    out.push(
      env.DB.prepare(
        `UPDATE loans SET borrower_current_owner = ?, updated_at = ?, ${LAST_EVENT_SET}
          WHERE chain_id = ? AND loan_id = ?`,
      ).bind(holders.borrower, updatedAt, ...lastEventBinds(readAt), chainId, loanId),
    );
  }
  return out;
}

/**
 * #2195 — participation history for a holder the reconciliation repair
 * VERIFIED on chain, as statements for the repair's own transaction.
 *
 * The event path appends a `loan_participants` row on every position-NFT
 * transfer. A repaired loan's missed window can have held such a transfer, so
 * the holder the repair just read from the chain may have no row at all —
 * and `/loans/by-participant` and the Activity ownership filter, which read
 * this table, then leave that holder out of the loan's history for good.
 *
 * Two rules, both from what the repair can and cannot know:
 *  - ONLY A SUBSTANTIATED HOLDER. A side the chain did not name (`null`:
 *    gone, or a read that did not answer) writes nothing, exactly as
 *    `_verifiedHolderStatements` does.
 *  - ONLY TO FILL A GAP. `from_at` is when the participation was observed,
 *    and the repair did not observe the acquisition: it observed the holder
 *    AT the settled head. A wallet that already has a row for this loan and
 *    side keeps it untouched, so a repaired old loan does not jump to the top
 *    of the wallet's history by a time that is not its acquisition. Where
 *    there is no row, the head block's chain time is the one honest time
 *    available: the holder was confirmed holding then.
 *  - ONLY WHILE THE LOAN ROW STANDS (#2636 r7). The insert is gated on the
 *    loan row carrying, for that side, the holder the same transaction's
 *    `_verifiedHolderStatements` UPDATE just wrote. A row withdrawn as an
 *    orphan between the read and this batch has no row to update, so no
 *    participation is written for it either — the archive move's own
 *    related-set check cannot see a write that lands after it.
 */
export function _verifiedParticipantStatements(
  env: Env,
  chainId: number,
  loanId: number,
  holders: { lender: string | null; borrower: string | null },
  observedAt: number,
  readAt: RowPosition,
): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  for (const [role, raw] of [
    ['lender', holders.lender],
    ['borrower', holders.borrower],
  ] as const) {
    const w = participantWallet(raw);
    if (w === null) continue;
    // Both forms static, for `sqlSchemaGuard` (see `notificationInsertStatement`).
    const sql =
      role === 'lender'
        ? `INSERT OR IGNORE INTO loan_participants (chain_id, loan_id, wallet, role, from_at,
           last_event_block, last_event_tx_index, last_event_log_index)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
          WHERE NOT EXISTS (
            SELECT 1 FROM loan_participants
             WHERE chain_id = ?1 AND loan_id = ?2 AND wallet = ?3 AND role = ?4
          )
            AND EXISTS (
            SELECT 1 FROM loans
             WHERE chain_id = ?1 AND loan_id = ?2 AND LOWER(lender_current_owner) = ?3
          )`
        : `INSERT OR IGNORE INTO loan_participants (chain_id, loan_id, wallet, role, from_at,
           last_event_block, last_event_tx_index, last_event_log_index)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
          WHERE NOT EXISTS (
            SELECT 1 FROM loan_participants
             WHERE chain_id = ?1 AND loan_id = ?2 AND wallet = ?3 AND role = ?4
          )
            AND EXISTS (
            SELECT 1 FROM loans
             WHERE chain_id = ?1 AND loan_id = ?2 AND LOWER(borrower_current_owner) = ?3
          )`;
    out.push(env.DB.prepare(sql).bind(chainId, loanId, w, role, observedAt, ...lastEventBinds(readAt)));
  }
  return out;
}

/// The activity row's actor, loan and offer for one decoded event. Exported
/// for the activity-refs tests, which execute it for every compiled event.
/// The loan and offer come from the event's ABI by one rule (#1794,
/// `@vaipakam/lib/activityRefs`), so a new event with a `loanId` is filed
/// under its loan without anyone remembering to add a case; only the actor is
/// per-event (`@vaipakam/lib/activityActor`). Both live in the shared library
/// (#2658) because the app's Activity labels must cover what they file.
export function pluckActivityRefs(
  eventName: string,
  args: Record<string, unknown>,
): { actor: string | null; loanId: number | null; offerId: number | null } {
  return { actor: activityActor(eventName, args), ...activityRefs(eventName, args) };
}

/** JSON-serialize an event's args bag, coercing bigints to strings.
 *  Browsers and SQLite both choke on `JSON.stringify` of native
 *  bigint — the replacer normalises to TEXT. */
function serializeArgs(args: Record<string, unknown>): string {
  return JSON.stringify(args, (_k, v) =>
    typeof v === 'bigint' ? v.toString() : v,
  );
}

/**
 * #2382 — a borrower offer's EFFECTIVE collateral ceiling, as stored in
 * `offers.collateral_amount_max`. The chain stores 0 for a single-value offer
 * (it means "the floor"), so the row never carries that sentinel. `undefined`
 * — a detail read that did not decode the field — writes NULL (not yet read),
 * never the floor: claiming "exactly this much" on a failed decode would state
 * a figure the indexer does not have.
 */
export function effectiveCollateralMax(
  floor: bigint,
  max: bigint | undefined,
): string | null {
  if (max === undefined) return null;
  return (max === 0n ? floor : max).toString();
}

/**
 * #2528 — `offers.refinance_target_loan_id` from a detail read: the loan a
 * refinance request is for, 0 when the offer is not one. `undefined` (a read
 * that did not decode the field) and a value past the safe-integer range write
 * NULL, which the column defines as UNKNOWN — never 0, which would claim the
 * offer is not a refinance request without having read it. The tag is fixed at
 * creation, so a read at any block after it gives the same answer.
 */
export function refinanceTargetFromDetail(v: bigint | undefined): number | null {
  if (v === undefined) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/**
 * #4734 — `offers.due_by` from a detail read: a borrower request's due date
 * (unix seconds), 0 when the offer names a term. `undefined` (a read that did
 * not decode the field) writes NULL, which the column defines as UNKNOWN,
 * never 0. The date is fixed at creation, so a read at any block after it
 * gives the same answer.
 */
export function dueByFromDetail(v: bigint | undefined): number | null {
  if (v === undefined) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/**
 * `offers.min_term_days` from a detail read: the shortest term the offer's
 * interest schedule admits. A schedule the read did not decode, or one this
 * build does not know, writes NULL, which the column defines as UNKNOWN. The
 * schedule is fixed at creation.
 */
export function minTermFromDetail(cadence: number | undefined): number | null {
  return cadence === undefined ? null : cadenceMinTermDays(cadence);
}

/**
 * Decode an address-filtered `eth_getLogs` answer against EVENT_ABI. A log
 * whose topic0 is not in EVENT_ABI (config-facet events, ERC-721 Approval,
 * and so on) throws on decode and is skipped: it is not one of ours. Shared by
 * the scan and the pending lane (#3411), so the two can never decode the same
 * log differently.
 */
function decodeScannedLogs(
  rawLogs: readonly { topics: readonly Hex[]; data: Hex }[],
): DecodedLog[] {
  const out: DecodedLog[] = [];
  for (const raw of rawLogs) {
    let decoded: { eventName: string; args: Record<string, unknown> };
    try {
      decoded = decodeEventLog({
        abi: EVENT_ABI,
        topics: raw.topics as [Hex, ...Hex[]],
        data: raw.data,
      }) as { eventName: string; args: Record<string, unknown> };
    } catch {
      continue; // event not in EVENT_ABI — not ours, skip
    }
    out.push({ ...raw, eventName: decoded.eventName, args: decoded.args } as unknown as DecodedLog);
  }
  return out;
}

/** #3921 — what reading the settings at one block costs: the bundle, the
 *  loupe check on its host, the settings multicall, the grace schedule and
 *  the pause log (external), and the row update (D1). Generous on purpose:
 *  it gates a backlog that waits for the next pass at no harm. */
const SETTINGS_READ_COST: Cost = { external: 6, d1Queries: 1 };
/** Blocks of settings changes read per pass at most. */
const SETTINGS_FILL_BLOCKS_PER_PASS = 4;

/**
 * #3921 — fill the settings history's pending rows at or below `through`
 * (`stateHistory.fillSettingsHistory`), each read pinned to its block, while
 * this pass affords another read and the scan's tail. Fail-open: the history
 * is not what the cursor or any route depends on, and a row not read now is
 * read by a later pass.
 */
async function fillSettingsHistoryStep(
  env: Env,
  budget: TickBudget,
  chainId: number,
  client: PublicClient,
  diamond: Address,
  through: bigint,
): Promise<void> {
  try {
    if (!affords(budget, plus({ external: 0, d1Queries: 1 }, SCAN_TAIL_RESERVE))) return;
    await fillSettingsHistory({
      db: env.DB,
      chainId,
      throughBlock: Number(through),
      maxBlocks: SETTINGS_FILL_BLOCKS_PER_PASS,
      canRead: () => affords(budget, plus(SETTINGS_READ_COST, SCAN_TAIL_RESERVE)),
      read: (blockNumber) => readSettingsAt({ client, diamond, chainId, blockNumber }),
    });
  } catch (err) {
    console.warn(`[chainIndexer] chain ${chainId}: settings history fill failed`, redactedError(err));
  }
}

/** #4103 — what one block's price read costs: the batched multicall
 *  (external) and the row update (D1). */
const PRICE_READ_COST: Cost = { external: 1, d1Queries: 1 };
/** Blocks of statement prices read per pass at most. */
const PRICE_FILL_BLOCKS_PER_PASS = 8;

/**
 * #4103 — read the statement's pending prices at or below `through`
 * (`statement/prices.fillStatementPrices`), one batched read per block, while
 * this pass affords another read and the scan's tail. Fail-open like the
 * settings history: no cursor or route waits on it, and a block not read now
 * is read by a later pass (the statement says "pending" meanwhile).
 */
async function fillStatementPricesStep(
  env: Env,
  budget: TickBudget,
  chainId: number,
  client: PublicClient,
  diamond: Address,
  through: bigint,
): Promise<void> {
  try {
    if (!affords(budget, plus({ external: 0, d1Queries: 1 }, SCAN_TAIL_RESERVE))) return;
    await fillStatementPrices({
      db: env.DB,
      chainId,
      throughBlock: Number(through),
      maxBlocks: PRICE_FILL_BLOCKS_PER_PASS,
      canRead: () => affords(budget, plus(PRICE_READ_COST, SCAN_TAIL_RESERVE)),
      read: (blockNumber, assets) => readPricesAt({ client, diamond, blockNumber, assets }),
    });
  } catch (err) {
    console.warn(`[chainIndexer] chain ${chainId}: statement price fill failed`, redactedError(err));
  }
}

/** What reading one piece of a late vault-event range costs: its log read and
 *  its blocks' times (external); the range, the vault record, the block's
 *  stored events, the inbox insert, two value reads, and the batch of six:
 *  the rows, their wallets and the range's own four (D1). The inserts carry
 *  many rows each, so this holds however many events a block has. */
const GAP_PIECE_COST: Cost = { external: 1 + GAP_BLOCK_TIMES_PER_PIECE, d1Queries: 12 };

/**
 * Read some of the ranges whose vault events a provider refused
 * (`vaultEventGaps.healVaultEventGap`), while this pass affords another piece
 * and the scan's tail. Needs the vault record complete below the cursor, so
 * it may take one seed step first. Fail-open: a range not read now stays open
 * for a later pass, and `/health/ingest` states it.
 */
async function healVaultEventGapStep(
  env: Env,
  budget: TickBudget,
  chainId: number,
  client: PublicClient,
  through: bigint,
  recordComplete: boolean,
  seedMarks: Parameters<typeof seedUserVaults>[4],
): Promise<GapHealReport> {
  try {
    if (!affords(budget, plus({ external: 0, d1Queries: 1 }, SCAN_TAIL_RESERVE))) return { events: 0, notifications: 0 };
    const nowSec = Math.floor(Date.now() / 1000);
    let complete = recordComplete;
    let seedTried = false;
    return await healVaultEventGap({
      db: env.DB,
      chainId,
      nowSec,
      canRead: () => affords(budget, plus(GAP_PIECE_COST, SCAN_TAIL_RESERVE)),
      recordComplete: async () => {
        if (!complete && !seedTried && affords(budget, plus(plus(USER_VAULT_SEED_PASS_COST, GAP_PIECE_COST), SCAN_TAIL_RESERVE))) {
          seedTried = true;
          complete = (await seedUserVaults(env.DB, chainId, Number(through), nowSec, seedMarks)).state !== 'progress';
        }
        return complete;
      },
      readLogs: ({ from, to }) => scanVaultEventLogs(client, chainId, from, to),
      blockTime: async (blockNumber) => Number((await client.getBlock({ blockNumber })).timestamp),
      notify: (logs, times) =>
        materializeLateSteps(
          env.DB,
          chainId,
          logs.filter((l) => INBOX_VAULT_EVENTS.has(l.eventName)),
          times,
          through,
          nowSec,
        ),
      recordStatements: async (logs, times) => {
        const rows = await activityRows(logs, env, chainId, times, { vaultEmitted: true });
        return [...activityInsertStatements(env.DB, rows.events), ...participantStatements(env.DB, chainId, rows.participants)];
      },
    });
  } catch (err) {
    console.warn(`[chainIndexer] chain ${chainId}: late vault-event read failed`, redactedError(err));
    return { events: 0, notifications: 0 };
  }
}

/** The last block a pass starting at `scanFrom` reads logs for, given a settled `head` at or above it. */
function scanWindowEnd(scanFrom: bigint, head: bigint): bigint {
  return scanFrom + SCAN_PASS_MAX_BLOCKS > head ? head : scanFrom + SCAN_PASS_MAX_BLOCKS;
}

/** #3411 — what one pending-lane refresh costs: the latest block number and
 *  one `eth_getLogs` (external), and the value and sale-creator reads plus the
 *  replacing batch (D1: up to two statements each for the reads, four for the
 *  write).
 *
 *  #3945 — the lane holds NO floor in the scan. A scan whose window reaches
 *  the head could keep this cost back, but on a busy block range that stops
 *  the final feed short to protect a best-effort lane, which is the wrong
 *  priority: the scan wins, the lane is skipped on that pass with a log, and
 *  an unrefreshed lane is served as unknown once stale (`PENDING_STALE_SEC`).
 *  What is pinned instead is the QUIET steady-state pass: `pendingLane.test.ts`
 *  requires the lane to refresh with this whole cost taken off the ceiling, so
 *  a new read ahead of the lane fails a test rather than starving the lane on
 *  every pass. */
export const PENDING_LANE_COST: Cost = { external: 2, d1Queries: 8 };

/**
 * #3411 part 2 — refresh the pending lane (`pendingLane.ts`): read the blocks
 * above `finalThrough` up to the chain's latest block and replace this chain's
 * pending rows with the events found there.
 *
 * Called only by a pass that has CAUGHT UP — every block up to `finalThrough`
 * is in the final feed — and passed the reorg check. A pass that is behind
 * leaves the lane alone, and the lane ages out of service on its own
 * (`PENDING_STALE_SEC`); listing pending events across a backlog would show
 * old events as new.
 *
 * Best effort by design: the final feed does not depend on it. A refresh the
 * budget cannot afford, or one whose read fails, is logged and skipped, and
 * the previous lane keeps its own read time, so the API stops serving it once
 * it is stale rather than serving it as current. Returns whether the lane's
 * events changed, so the pass can announce it.
 */
async function refreshPendingLane(
  env: Env,
  client: PublicClient,
  chainId: number,
  diamond: Address,
  finalThrough: bigint,
  budget: TickBudget,
): Promise<boolean> {
  if (!affords(budget, PENDING_LANE_COST)) {
    console.warn(`[pendingLane] chain ${chainId}: budget spent; the pending lane is not refreshed this pass`);
    return false;
  }
  try {
    const latest = await client.getBlockNumber();
    const from = finalThrough + 1n;
    let through = latest;
    let logs: DecodedLog[] = [];
    if (latest >= from) {
      if (through - from + 1n > PENDING_MAX_BLOCKS) through = from + PENDING_MAX_BLOCKS - 1n;
      const raw = await client.getLogs({ address: scannedAddresses(diamond), fromBlock: from, toBlock: through });
      logs = decodeScannedLogs(raw).sort(
        (a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex,
      );
    } else if (latest === finalThrough) {
      // The latest block IS the recorded one: nothing is pending.
      through = finalThrough;
    } else {
      // A latest block BELOW the cursor is a provider behind the one the scan
      // read (Codex #3557 r2). Its answer cannot say what is pending, so the
      // lane is left as it was and ages out of service on its own.
      console.warn(
        `[pendingLane] chain ${chainId}: latest block ${latest} is below the recorded ${finalThrough}; the pending lane is not refreshed this pass`,
      );
      return false;
    }
    const kept = logs.slice(0, PENDING_MAX_ROWS);
    const valueCtx = kept.length > 0 ? await loadActivityValueContext(env, chainId, kept) : null;
    const creators = kept.some((l) => l.eventName === 'OfferConsumedBySale')
      ? await loadSaleCreators(env, chainId, kept)
      : new Map<number, string>();
    const rows: PendingEventRow[] = [];
    for (const log of kept) {
      if (!log.blockHash) continue; // a log without its block's hash cannot be told apart from a replacement
      const args = withSaleCreator(log, creators);
      const { actor, loanId, offerId } = pluckActivityRefs(log.eventName, args);
      const v = activityValue(log.eventName, args, valueCtx!);
      rows.push({
        blockNumber: blockToNumber(log.blockNumber),
        logIndex: log.logIndex,
        blockHash: log.blockHash.toLowerCase(),
        txHash: log.transactionHash.toLowerCase(),
        kind: log.eventName,
        loanId,
        offerId,
        actor,
        argsJson: serializeArgs(args),
        participants: inlineParticipants(eventParticipants(log.eventName, args as Record<string, unknown>, actor)),
        asset: v.asset,
        assetType: v.assetType,
        amount: v.amount,
        amountMax: v.amountMax,
        tokenId: v.tokenId,
        quantity: v.quantity,
      });
    }
    const { changed } = await writePendingLane(
      env.DB,
      chainId,
      rows,
      {
        finalThrough: blockToNumber(finalThrough),
        throughBlock: blockToNumber(through),
        latestBlock: blockToNumber(latest),
        truncated: through < latest || logs.length > kept.length || rows.length < kept.length,
      },
      Math.floor(Date.now() / 1000),
    );
    return changed;
  } catch (err) {
    console.warn(`[pendingLane] chain ${chainId}: refresh failed; the lane keeps its previous read time`, redactedError(err));
    return false;
  }
}

/**
 * #3411 — a pass the reorg guard holds: nothing is read from the chain past
 * this point and nothing is written that claims the chain's state, exactly as
 * a pass held on an unsettled head (`settled-head-unavailable`). The one step
 * kept is the market-summary sweep, which removes markets whose only order
 * expired BY CLOCK. Retried within the alarm's bounded attempts
 * (`isRetryableScanSkip`).
 */
async function holdForReorgCheck(
  env: Env,
  chainId: number,
  scanFrom: bigint,
  lastBlock: bigint,
  why: string,
): Promise<ChainIndexerResult> {
  console.warn(`[reorgGuard] chain ${chainId}: ${why}; holding the scan at cursor ${lastBlock} this pass`);
  await sweepMarketSummaries(env, chainId, Math.floor(Date.now() / 1000));
  return {
    ...emptyResult('reorg-check-unavailable'),
    chainId,
    scannedFrom: scanFrom,
    scannedTo: scanFrom - 1n,
    headBlock: undefined,
  };
}

function emptyResult(skipped: string): ChainIndexerResult {
  return {
    scannedFrom: 0n,
    scannedTo: 0n,
    newOffers: 0,
    statusUpdates: 0,
    detailRefreshes: 0,
    newLoans: 0,
    loanStatusUpdates: 0,
    loanDetailRefreshes: 0,
    activityEvents: 0,
    skipped,
  };
}
