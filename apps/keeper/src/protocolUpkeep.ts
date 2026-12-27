// apps/keeper/src/protocolUpkeep.ts
//
// #2984 — the PROTOCOL UPKEEP pass: permissionless housekeeping outside the
// reward system that nothing else calls on a schedule. Each step is open to
// anyone; without a keeper it waits for someone to make the call by hand.
//
// Per chain, per run (every hour), in this order:
//
//   1. BUYBACK EXPIRY — roll back every buyback intent past its expiry that is
//      still pending (`TreasuryFacet.expireBuybackIntent`). Until it is rolled
//      back, the unfilled part of its reservation stays out of the spendable
//      buyback budget, its allowance to the limit-order protocol stays live,
//      and it holds one of the intent dispatcher's live-commit slots. No view
//      lists the intents, so the indexer's ledger of `BuybackIntentCommitted`
//      nominates them: a page a run, from where the last run stopped and
//      wrapping round, above a stored floor every row before which names an
//      intent no longer pending (the Codex #2993 r2 rule). That floor moves
//      only on what the chain's finalized block shows (r4). Every decision is
//      the order's own record (`getBuybackOrder`), against the chain's own
//      clock.
//   2. TIER LTV REFRESH — refresh the per-tier LTV cache from the peer
//      protocols (`OracleFacet.refreshTierLtvCache`). A cached tier is used
//      only while it is under 14 days old, so a cache nobody refreshes falls
//      back to the governance tier caps. The call is simulated with its logs
//      first (`eth_simulateV1`) and sent only when it would write a tier: one
//      whose value would change, or one cached longer ago than
//      `TIER_LTV_REFRESH_AFTER_SEC` (default 7 days). A refresh that would
//      write nothing, on a chain whose peers give no reading, costs nothing.
//      The run's line names each tier the refresh rejects, with the
//      contract's reason. Skipped while peer LTV reads are paused.
//   3. PREPAY-SALE SANCTIONS SYNC — the two permissionless syncs that commit
//      a flagged sale recipient to the fail-closed registry and cancel its
//      listing (`prepaySaleSanctions.ts`). Off unless
//      PREPAY_SALE_SANCTIONS_SYNC_ENABLED is also set.
//   4. TIER-PUSH RETRY — deliver a tier push a broadcast lane is still owed,
//      when the protocol budget can pay it (`tierPushRetry.ts`). Off unless
//      TIER_PUSH_RETRY_ENABLED is also set.
//   5. TIER-EXCLUSION REFRESH — re-derive the VPFI fee-tier exclusion of the
//      loans whose record a simulated refresh shows would change
//      (`tierExclusionRefresh.ts`). Off unless TIER_EXCLUSION_REFRESH_ENABLED
//      is also set.
//   6. REWARD-ENTRY INDEX COMPACTION — retire settled entries from a loan
//      party's reward-entry index when a preview of the call shows it would
//      retire any (`rewardIndexCompact.ts`). Off unless
//      REWARD_INDEX_COMPACT_ENABLED is also set.
//   7. SANCTIONS-FLAG REFRESH — bring the fail-closed sanctions registry in
//      step with the oracle for each wallet the chain's events name whose
//      entry disagrees with the oracle's authoritative read
//      (`sanctionsFlagRefresh.ts`). Off unless SANCTIONS_FLAG_REFRESH_ENABLED
//      is also set.
//   8. PLEDGE RECORD — the short-total alert and the count of the live liens
//      that corrects an asset's pledged total (`pledgeRecordUpkeep.ts`,
//      #4399). The alert is off unless PLEDGE_SHORT_ALERT_ENABLED is also
//      set, the count unless PLEDGE_COUNT_ENABLED is.
//   9. COLLECTION RUN — run a repaid loan's side collection that its holder
//      allowed anyone to run, into the holder's own vault, paying the keeper
//      nothing (`claimRunUpkeep.ts`, #4738). Off unless CLAIM_RUN_ENABLED is
//      also set.
//  10. POSITION LOCK — apply each position-token unlock, and each shorter
//      waiting time, that its holder asked for once its wait is over
//      (`positionLockUpkeep.ts`, #5066). Off unless POSITION_UNLOCK_ENABLED is
//      also set.
//
// Every call is simulated on the current state first and waits for its
// receipt before the next (`stepSender.ts`). None carries value from the
// keeper, and none moves value to it; step 4's lane fees are the protocol
// budget's, under the facet's own rule.
//
// Gated by KEEPER_ENABLED + PROTOCOL_UPKEEP_ENABLED (step 3 also by
// PREPAY_SALE_SANCTIONS_SYNC_ENABLED, step 4 by TIER_PUSH_RETRY_ENABLED, step 5
// by TIER_EXCLUSION_REFRESH_ENABLED, step 6 by REWARD_INDEX_COMPACT_ENABLED,
// step 7 by SANCTIONS_FLAG_REFRESH_ENABLED, step 8 by PLEDGE_SHORT_ALERT_ENABLED
// and PLEDGE_COUNT_ENABLED, step 9 by CLAIM_RUN_ENABLED, step 10 by
// POSITION_UNLOCK_ENABLED). No sub-step has a cadence of its
// own, and every one shares the pass's sends. Ships disarmed.

import { decodeEventLog, encodeFunctionData, type Abi, type Address, type Hex, type PublicClient } from 'viem';
import { AdminFacetABI, OracleFacetABI, TreasuryFacetABI, VaipakamDiamondABI } from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, resolveKeeperAccount, subStepArmed, type KeeperContext } from './keeper';
import type { PassTick } from './passSchedule';
import { deadlineClient, PastRunDeadline } from './batchRead';
import { shortErr } from './callErrors';
import { d1EventLedger, type EventLedger } from './eventLedger';
import { attemptOrder, readLedgerRotation } from './ledgerRotation';
import { d1ScanCursors, type ScanCursors } from './scanCursors';
import { PassReader } from './passReader';
import { StepSender } from './stepSender';
import { describeSales, emptySalesReport, SALE_RACES, SALES_ABI, syncSaleListings, type SalesSyncReport } from './prepaySaleSanctions';
import { describeTierPush, emptyTierPushReport, retryTierPushes, TIER_PUSH_ABI, type TierPushReport } from './tierPushRetry';
import { describeTierExclusion, emptyTierExclusionReport, refreshTierExclusions, TIER_EXCLUSION_ABI, type TierExclusionReport } from './tierExclusionRefresh';
import { compactRewardIndexes, describeRewardIndex, emptyRewardIndexReport, REWARD_INDEX_ABI, type RewardIndexReport } from './rewardIndexCompact';
import { describeSanctionsFlags, emptySanctionsFlagReport, refreshSanctionsFlags, type SanctionsFlagReport } from './sanctionsFlagRefresh';
import { describePledgeRecord, emptyPledgeRecordReport, PLEDGE_ABI, SHORT_ALERT_INTERVAL_SEC, shortAlertText, upkeepPledgeRecords, type PledgeRecordReport, type PledgeState } from './pledgeRecordUpkeep';
import { CLAIM_RUN_ABI, CLAIM_RUN_RACES, describeClaimRun, emptyClaimRunReport, runClaimRuns, type ClaimRunReport } from './claimRunUpkeep';
import { applyPositionLocks, describePositionLock, emptyPositionLockReport, POSITION_LOCK_ABI, POSITION_LOCK_RACES, type PositionLockReport } from './positionLockUpkeep';
import { positionNftForDiamond } from './positionNft';
import { resolveOpsAlert, sendOpsAlert } from './opsAlert';
import { listLoanPartiesAfter } from './db';
import { runIndex } from './runWindow';
import { readClient } from './providers';

export const ABI = [
  ...(AdminFacetABI as Abi),
  ...(OracleFacetABI as Abi),
  ...(TreasuryFacetABI as Abi),
  ...SALES_ABI,
  ...TIER_PUSH_ABI,
  ...TIER_EXCLUSION_ABI,
  ...REWARD_INDEX_ABI,
  ...PLEDGE_ABI,
  ...CLAIM_RUN_ABI,
  ...POSITION_LOCK_ABI,
  ...(VaipakamDiamondABI as Abi).filter((x) => x.type === 'error'),
] as Abi;

/** The pass's cadence, in seconds; the scheduler reads it from here. Neither
 *  step is time-critical to the minute. */
export const PASS_CADENCE_SEC = 60 * 60;
/**
 * Sends per step per run (#3093). Each step keeps its own share, so a long
 * queue in an early step (a backlog of expirable buyback intents, say) cannot
 * hold the later steps back run after run: a step that reaches its share is
 * skipped for the rest of the run while the others go on
 * (`StepSender.stepBudgets`). The tier LTV refresh and the tier-exclusion
 * refresh are one call a run each.
 */
export const STEP_SENDS = {
  expire: 3,
  refresh: 1,
  'sanctions-sync': 2,
  'tier-push': 2,
  'tier-exclusion': 1,
  'reward-index': 2,
  'sanctions-flag': 2,
  'pledge-count': 3,
  'claim-run': 3,
  'position-unlock': 5,
  'position-delay': 3,
} as const satisfies Record<string, number>;
/** Sends per chain per run: the steps' shares together. */
export const MAX_SENDS_PER_RUN = Object.values(STEP_SENDS).reduce((a, b) => a + b, 0);
export const RECEIPT_TIMEOUT_MS = 30_000;
/** Commit rows read per run from the ledger, rotating above the expiry floor. */
export const BUYBACK_PAGE = 200;
export const BUYBACK_FLOOR_ITEM = 'buyback-floor';
export const BUYBACK_NEXT_ITEM = 'buyback-next';
const COMMIT_EVENT = 'BuybackIntentCommitted';
const STATUS_PENDING = 1;
/** The order's ended statuses (`LibVaipakam.BUYBACK_ORDER_STATUS_FILLED` /
 *  `_EXPIRED`); NONE (0) is an order never made, which ends nothing. */
const STATUS_ENDED: ReadonlySet<number> = new Set([2, 3]);
/** A cached tier older than this is refreshed even when its value would not
 *  change, unless `TIER_LTV_REFRESH_AFTER_SEC` says otherwise. Half the
 *  contract's 14-day validity, so one failed day never lets it lapse. */
export const DEFAULT_REFRESH_AFTER_SEC = 7 * 24 * 60 * 60;
/** Tiers the cache holds (`LibVaipakam.MAX_LIQUIDITY_TIER`). */
export const TIERS = [1, 2, 3] as const;

/** Refusals that mean another caller got there first. */
export const RACES = new Set(['BuybackOrderNotPending', ...SALE_RACES, ...CLAIM_RUN_RACES, ...POSITION_LOCK_RACES]);
export const PAUSED_REFUSAL = 'EnforcedPause';

/** What one chain's run reads and signs with. Injected so a run is testable. */
export interface UpkeepDeps {
  /** Deadline-bound client: single reads, simulations and the log preview. */
  client: PublicClient;
  /** Plain client for the batched reads, which carry the deadline themselves. */
  readClient: PublicClient;
  context: () => KeeperContext | null;
  /** The keeper's address, or null when the key is unset or malformed. */
  keeper: Address | null;
  sendDeadline: number;
  refreshAfterSec: number;
  cursors: ScanCursors;
  ledger: EventLedger;
  /** Step 3, the prepay-sale sanctions sync (PREPAY_SALE_SANCTIONS_SYNC_ENABLED). Off when absent. */
  salesSync?: boolean;
  /** Step 4, the tier-push retry (TIER_PUSH_RETRY_ENABLED). Off when absent. */
  tierPush?: boolean;
  /** Step 5, the tier-exclusion refresh (TIER_EXCLUSION_REFRESH_ENABLED). Off when absent. */
  tierExclusion?: boolean;
  /** Step 6, the reward-entry index compaction (REWARD_INDEX_COMPACT_ENABLED). Off when absent. */
  rewardIndex?: boolean;
  /** Step 7, the sanctions-flag refresh (SANCTIONS_FLAG_REFRESH_ENABLED). Off when absent. */
  sanctionsFlags?: boolean;
  /** Step 8 (#4399): the short-total alert (PLEDGE_SHORT_ALERT_ENABLED) and
   *  the count (PLEDGE_COUNT_ENABLED). Off when absent. */
  pledgeAlert?: boolean;
  pledgeCount?: boolean;
  /** Step 9, the collection run (CLAIM_RUN_ENABLED, #4738). Off when absent. */
  claimRun?: boolean;
  /** Step 10, the position lock (POSITION_UNLOCK_ENABLED, #5066). Off when absent. */
  positionLock?: boolean;
  /** Step 10's contract: the chain's PositionNFT. Required while it is on. */
  positionNft?: () => Address;
  /** Step 8's assets: the chain's ERC-20 collateral assets the indexer has
   *  seen. Required while step 8 is on. */
  collateralAssets?: () => Promise<readonly string[]>;
  /** Step 8's alert delivery; required while its alert is on. */
  pledgeAlertSend?: (asset: Address, state: PledgeState) => Promise<void>;
  pledgeAlertClear?: (asset: Address) => Promise<void>;
  /** Step 6's universe: the chain's loan parties after `after`, at most
   *  `limit` (`db.ts` `listLoanPartiesAfter`). Required while step 6 is on. */
  loanParties?: (after: string, limit: number) => Promise<string[]>;
  /** Which run this is (`runIndex`), for the rotated reads of steps 3 to 10. */
  visit?: number;
}

/** What a run did on one chain: its log line's figures, and what tests read. */
export interface UpkeepReport {
  chainId: number;
  skipped?: string;
  /** Buyback intents rolled back this run. */
  expired: string[];
  /** Whether the tier cache was refreshed, and the tiers it wrote. */
  refreshed: number[] | null;
  /** Tiers the refresh (or its preview) rejected, with the contract's reason. */
  tiersRejected: string[];
  /** Why the refresh was not sent, when the preview showed nothing to write. */
  refreshIdle: string | null;
  /** Step 3's figures; null when the step is off. */
  sales: SalesSyncReport | null;
  /** Step 4's figures; null when the step is off. */
  tierPush: TierPushReport | null;
  /** Steps 5, 6 and 7's figures; null when the step is off. */
  tierExclusion: TierExclusionReport | null;
  rewardIndex: RewardIndexReport | null;
  sanctionsFlags: SanctionsFlagReport | null;
  /** Step 8's figures; null when both halves are off. */
  pledgeRecord: PledgeRecordReport | null;
  /** Step 9's figures; null when the step is off. */
  claimRun: ClaimRunReport | null;
  /** Step 10's figures; null when the step is off. */
  positionLock: PositionLockReport | null;
  refused: Map<string, string>;
  unread: Map<string, string>;
  stopped: string | null;
  /** Steps that used their whole share this run (`STEP_SENDS`). */
  budgetReached: Set<string>;
}

export async function runProtocolUpkeep(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'protocolUpkeep', 'PROTOCOL_UPKEEP_ENABLED')) return;
  const sendDeadline = tick.deadlineMs;
  const refreshAfterSec = readPositive(env.TIER_LTV_REFRESH_AFTER_SEC, DEFAULT_REFRESH_AFTER_SEC);
  const salesSync = subStepArmed(env, 'protocolUpkeep', 'step 3 (prepay-sale sanctions sync)', 'PREPAY_SALE_SANCTIONS_SYNC_ENABLED');
  const tierPush = subStepArmed(env, 'protocolUpkeep', 'step 4 (tier-push retry)', 'TIER_PUSH_RETRY_ENABLED');
  const tierExclusion = subStepArmed(env, 'protocolUpkeep', 'step 5 (tier-exclusion refresh)', 'TIER_EXCLUSION_REFRESH_ENABLED');
  const rewardIndex = subStepArmed(env, 'protocolUpkeep', 'step 6 (reward-entry index compaction)', 'REWARD_INDEX_COMPACT_ENABLED');
  const sanctionsFlags = subStepArmed(env, 'protocolUpkeep', 'step 7 (sanctions-flag refresh)', 'SANCTIONS_FLAG_REFRESH_ENABLED');
  const pledgeAlert = subStepArmed(env, 'protocolUpkeep', 'step 8 (pledge record alert)', 'PLEDGE_SHORT_ALERT_ENABLED');
  const pledgeCount = subStepArmed(env, 'protocolUpkeep', 'step 8 (pledge record count)', 'PLEDGE_COUNT_ENABLED');
  const claimRun = subStepArmed(env, 'protocolUpkeep', 'step 9 (collection run)', 'CLAIM_RUN_ENABLED');
  const positionLock = subStepArmed(env, 'protocolUpkeep', 'step 10 (position lock)', 'POSITION_UNLOCK_ENABLED');
  const visit = runIndex(tick, PASS_CADENCE_SEC * 1000);
  const resolved = env.KEEPER_PRIVATE_KEY ? resolveKeeperAccount(env.KEEPER_PRIVATE_KEY) : null;
  const keeper = resolved && 'account' in resolved ? resolved.account.address : null;
  const ledger = d1EventLedger(env.DB);
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  // Chains side by side (runWindow.ts, rule 1): each has its own nonce lane.
  await Promise.all(
    chains.map(async (chain: ChainConfig) => {
      try {
        const plain = readClient(chain.providers);
        const client = deadlineClient(plain, sendDeadline);
        const report = await upkeepOnce(chain.id, chain.diamond as Address, {
          client,
          readClient: plain,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          keeper,
          sendDeadline,
          refreshAfterSec,
          cursors: d1ScanCursors(env.KEEPER_DB, chain.id, chain.diamond as string, 'protocolUpkeep'),
          ledger,
          salesSync,
          tierPush,
          tierExclusion,
          rewardIndex,
          sanctionsFlags,
          pledgeAlert,
          pledgeCount,
          claimRun,
          positionLock,
          positionNft: () => positionNftForDiamond(chain.diamond as Address).nft,
          collateralAssets: () => listCollateralAssets(env, chain.id),
          pledgeAlertSend: async (asset, state) => {
            await sendOpsAlert(env, pledgeAlertKey(chain.id, asset), shortAlertText(chain.id, asset, state), SHORT_ALERT_INTERVAL_SEC, undefined, chain.id);
          },
          pledgeAlertClear: (asset) => resolveOpsAlert(env, pledgeAlertKey(chain.id, asset)),
          loanParties: (after, limit) => listLoanPartiesAfter(env.DB, chain.id, after, limit),
          visit,
        });
        console.log(describeReport(report));
      } catch (err) {
        console.error(`[keeper] protocolUpkeep chain=${chain.id} failed: ${shortErr(err)}`);
      }
    }),
  );
}

/** The ops alert key of a short asset on a chain. */
export function pledgeAlertKey(chainId: number, asset: string): string {
  return `pledge-short:${chainId}:${asset.toLowerCase()}`;
}

/** Every ERC-20 collateral asset the shared indexer has seen on a loan on
 *  `chainId`, whatever the loan's status: an asset can be short with no loan
 *  open (#4399). */
export async function listCollateralAssets(env: Env, chainId: number): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT DISTINCT collateral_asset AS asset FROM loans WHERE chain_id = ?1 AND collateral_asset_type = 0`,
  )
    .bind(chainId)
    .all<{ asset: string }>();
  return (rows.results ?? []).map((r) => r.asset);
}

function readPositive(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

/** The run's one line for a chain. */
export function describeReport(r: UpkeepReport): string {
  if (r.skipped) return `[keeper] protocolUpkeep chain=${r.chainId}: not worked this run: ${r.skipped}`;
  const parts = [
    `[keeper] protocolUpkeep chain=${r.chainId}`,
    `buybacks-expired=${r.expired.map((h) => h.slice(0, 10)).join(',') || 'none'}`,
    `tier-ltv-refreshed=${r.refreshed === null ? 'no' : `tiers ${r.refreshed.join(',') || 'none'}`}`,
    ...(r.refreshIdle ? [`tier-ltv-idle=${r.refreshIdle}`] : []),
    ...(r.tiersRejected.length > 0 ? [`tiers-rejected=${r.tiersRejected.join('; ')}`] : []),
    ...describeSales(r.sales),
    ...describeTierPush(r.tierPush),
    ...describeTierExclusion(r.tierExclusion),
    ...describeRewardIndex(r.rewardIndex),
    ...describeSanctionsFlags(r.sanctionsFlags),
    ...describePledgeRecord(r.pledgeRecord),
    ...describeClaimRun(r.claimRun),
    ...describePositionLock(r.positionLock),
    ...(r.refused.size > 0 ? [`refused=${[...r.refused].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(r.unread.size > 0 ? [`unread=${[...r.unread].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(r.stopped ? [`stopped=${r.stopped}`] : []),
    ...(r.budgetReached.size > 0 ? [`step-budget-reached=${[...r.budgetReached].join(',')} (the rest waits for the next run)`] : []),
  ];
  return parts.join(' ');
}

/** One chain's run. Exported for tests. */
export async function upkeepOnce(chainId: number, diamond: Address, deps: UpkeepDeps): Promise<UpkeepReport> {
  const sender = new StepSender(
    {
      pass: 'protocolUpkeep',
      abi: ABI,
      maxSends: MAX_SENDS_PER_RUN,
      stepBudgets: STEP_SENDS,
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: RACES,
      pausedRefusal: PAUSED_REFUSAL,
      describe: (s) => String(s),
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const report: UpkeepReport = {
    chainId,
    expired: [],
    refreshed: null,
    tiersRejected: [],
    refreshIdle: null,
    // An armed step reads as armed from the start: a run that ends before it
    // is reached says so, never that the step is off.
    sales: deps.salesSync === true ? { ...emptySalesReport(), off: 'not reached this run' } : null,
    tierPush: deps.tierPush === true ? { ...emptyTierPushReport(), off: 'not reached this run' } : null,
    tierExclusion: deps.tierExclusion === true ? { ...emptyTierExclusionReport(), off: 'not reached this run' } : null,
    rewardIndex: deps.rewardIndex === true ? { ...emptyRewardIndexReport(), off: 'not reached this run' } : null,
    sanctionsFlags: deps.sanctionsFlags === true ? { ...emptySanctionsFlagReport(), off: 'not reached this run' } : null,
    pledgeRecord: deps.pledgeAlert === true || deps.pledgeCount === true ? { ...emptyPledgeRecordReport(), off: 'not reached this run' } : null,
    claimRun: deps.claimRun === true ? { ...emptyClaimRunReport(), off: 'not reached this run' } : null,
    positionLock: deps.positionLock === true ? { ...emptyPositionLockReport(), off: 'not reached this run' } : null,
    refused: sender.refused,
    unread: sender.unread,
    stopped: null,
    budgetReached: sender.budgetReached,
  };
  const r = new Reader(deps, diamond);
  try {
    // The RPC must answer for this chain: a deterministic deployment can put
    // a Diamond at the same address on another chain.
    let served: number;
    try {
      served = await r.call('the chain id', (c) => c.getChainId());
    } catch (err) {
      if (err instanceof PastRunDeadline) throw err;
      return { ...report, skipped: `the RPC's chain id could not be read (${shortErr(err)})` };
    }
    if (served !== chainId) return { ...report, skipped: `the RPC configured for chain ${chainId} serves chain ${served}` };
    await expireBuybacks(r, sender, report, chainId, deps);
    await refreshTierLtv(r, sender, report, deps);
    if (deps.salesSync === true) {
      report.sales = await syncSaleListings(chainId, diamond, sender, {
        readClient: deps.readClient,
        sendDeadline: deps.sendDeadline,
        visit: deps.visit ?? 0,
        cursors: deps.cursors,
        ledger: deps.ledger,
        finalized: r.finalized,
      });
    }
    if (deps.tierPush === true) {
      report.tierPush = await retryTierPushes(chainId, diamond, sender, {
        readClient: deps.readClient,
        sendDeadline: deps.sendDeadline,
        visit: deps.visit ?? 0,
        cursors: deps.cursors,
        ledger: deps.ledger,
        finalized: r.finalized,
      });
    }
    if (deps.tierExclusion === true) {
      report.tierExclusion = await refreshTierExclusions(diamond, sender, {
        readClient: deps.readClient,
        keeper: deps.keeper,
        sendDeadline: deps.sendDeadline,
        cursors: deps.cursors,
      });
    }
    if (deps.rewardIndex === true) {
      const parties = deps.loanParties;
      report.rewardIndex = parties === undefined
        ? { ...emptyRewardIndexReport(), off: 'no source of loan parties was given' }
        : await compactRewardIndexes(diamond, sender, {
            readClient: deps.readClient,
            sendDeadline: deps.sendDeadline,
            visit: deps.visit ?? 0,
            cursors: deps.cursors,
            parties,
          });
    }
    if (deps.sanctionsFlags === true) {
      report.sanctionsFlags = await refreshSanctionsFlags(chainId, diamond, sender, {
        readClient: deps.readClient,
        sendDeadline: deps.sendDeadline,
        visit: deps.visit ?? 0,
        cursors: deps.cursors,
        ledger: deps.ledger,
      });
    }
    if (deps.pledgeAlert === true || deps.pledgeCount === true) {
      const assets = deps.collateralAssets;
      report.pledgeRecord = assets === undefined
        ? { ...emptyPledgeRecordReport(), off: 'no source of collateral assets was given' }
        : await upkeepPledgeRecords(chainId, diamond, sender, {
            readClient: deps.readClient,
            sendDeadline: deps.sendDeadline,
            visit: deps.visit ?? 0,
            assets,
            alert: deps.pledgeAlert === true ? deps.pledgeAlertSend : undefined,
            clear: deps.pledgeAlert === true ? deps.pledgeAlertClear : undefined,
            count: deps.pledgeCount === true,
          });
    }
    if (deps.claimRun === true) {
      report.claimRun = await runClaimRuns(chainId, diamond, sender, {
        readClient: deps.readClient,
        sendDeadline: deps.sendDeadline,
        visit: deps.visit ?? 0,
        cursors: deps.cursors,
        ledger: deps.ledger,
        finalized: r.finalized,
      });
    }
    if (deps.positionLock === true) {
      let nft: Address | null = null;
      try {
        nft = deps.positionNft?.() ?? null;
      } catch (err) {
        sender.noteUnread('position-unlock', shortErr(err));
      }
      report.positionLock = nft === null
        ? { ...emptyPositionLockReport(), off: 'the position NFT of this chain is not known' }
        : await applyPositionLocks(nft, sender, { diamond, readClient: deps.readClient, sendDeadline: deps.sendDeadline, visit: deps.visit ?? 0 });
    }
  } catch (err) {
    if (!(err instanceof PastRunDeadline)) throw err;
    sender.noteUnread('run', 'the run deadline passed during its reads');
  }
  report.stopped = sender.stopped ? sender.stopReason : null;
  return report;
}

/** The pass's reads, each stopped at the run's read cutoff (`passReader.ts`). */
class Reader extends PassReader {
  constructor(deps: UpkeepDeps, diamond: Address) {
    super(deps, deps.sendDeadline, diamond, ABI, 'protocolUpkeep');
  }
}

// ─── 1. Buyback expiry ──────────────────────────────────────────────────────

interface BuybackOrder {
  token: Address;
  amountIn: bigint;
  minVpfiOut: bigint;
  expiresAt: bigint;
  status: number;
}

async function expireBuybacks(r: Reader, sender: StepSender, report: UpkeepReport, chainId: number, deps: UpkeepDeps): Promise<void> {
  // The order each row names; a row that names none nominates nothing.
  const page = await readLedgerRotation<Hex>({
    ledger: deps.ledger,
    cursors: deps.cursors,
    chainId,
    kinds: [COMMIT_EVENT],
    floorItem: BUYBACK_FLOOR_ITEM,
    nextItem: BUYBACK_NEXT_ITEM,
    limit: BUYBACK_PAGE,
    cutoff: r.cutoff,
    nominee: (row) => {
      const h = String(row.args.orderHash ?? '').toLowerCase();
      return /^0x[0-9a-f]{64}$/.test(h) ? (h as Hex) : null;
    },
    id: (h) => h,
  });
  if (page === null) {
    sender.noteUnread('buyback', 'the event ledger of buyback commits');
    return;
  }
  const orders = page.nominees;
  const readOrders = (hs: readonly Hex[], label: string, blockNumber?: bigint) =>
    r.many(hs.map((h) => ({ functionName: 'getBuybackOrder', args: [h] })), label, blockNumber);
  const settled = new Set<Hex>();
  if (orders.length > 0) {
    let now: bigint;
    try {
      now = (await r.call("the chain's clock", (c) => c.getBlock())).timestamp;
    } catch (err) {
      if (err instanceof PastRunDeadline) throw err;
      sender.noteUnread('buyback', `the chain's clock (${shortErr(err)})`);
      return;
    }
    const recs = await readOrders(orders, 'buyback orders');
    // Each run starts elsewhere on the page (`attemptOrder`), so orders
    // refused in simulation at the top cannot starve the ones below them.
    // Every order is still read for the floor once the step's share is used:
    // the call is then skipped without a simulation.
    for (const i of attemptOrder(orders.length, deps.visit ?? 0)) {
      const h = orders[i];
      const rec = recs[i] as BuybackOrder | undefined;
      if (rec === undefined) {
        sender.noteUnread(`expire:${h.slice(0, 10)}`, 'its buyback order record');
        continue;
      }
      if (Number(rec.status) !== STATUS_PENDING) {
        settled.add(h);
        continue;
      }
      if (rec.expiresAt > now) continue;
      // eslint-disable-next-line no-await-in-loop
      const res = await sender.call('expire', h.slice(0, 10), 'expireBuybackIntent', [h]);
      if (res === 'landed') {
        report.expired.push(h);
        settled.add(h);
      }
    }
  }
  // A row is finished when its order is no longer pending (`ledgerRotation.ts`):
  // an expiry a reorg undoes leaves its row above the floor, to be sent again.
  // At the finalized block the order must show filled or expired: below the
  // commit it reads as never made (status 0), which is not an ended order.
  await page.liftFloor(r.finalized, (h) => settled.has(h), async (hs, block) => {
    const at = await readOrders(hs, 'buyback-final', block.number);
    const done = new Set(hs.filter((_, j) => {
      const rec = at[j] as BuybackOrder | undefined;
      return rec !== undefined && STATUS_ENDED.has(Number(rec.status));
    }));
    return (h) => done.has(h);
  });
}

// ─── 2. Tier LTV refresh ────────────────────────────────────────────────────

/** What the refresh would write, from its simulated logs. */
export interface RefreshPreview {
  /** tier → [new value, old value]. */
  updated: Map<number, [number, number]>;
  /** tier → the contract's rejection reason. */
  rejected: Map<number, string>;
}

/** Decode a refresh's logs from the Diamond. Exported for tests. */
export function readRefreshLogs(diamond: Address, logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[]): RefreshPreview {
  const out: RefreshPreview = { updated: new Map(), rejected: new Map() };
  for (const log of logs) {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) continue;
    let ev;
    try {
      ev = decodeEventLog({ abi: OracleFacetABI as Abi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    } catch {
      continue;
    }
    const a = ev.args as unknown as Record<string, unknown>;
    if (ev.eventName === 'TierLtvCacheUpdated') out.updated.set(Number(a.tier), [Number(a.newLtvBps), Number(a.oldLtvBps)]);
    else if (ev.eventName === 'TierLtvCacheRefreshRejected') out.rejected.set(Number(a.tier), `${String(a.reason)}${Number(a.candidateLtvBps) > 0 ? ` (candidate ${Number(a.candidateLtvBps)} bps)` : ''}`);
  }
  return out;
}

async function refreshTierLtv(r: Reader, sender: StepSender, report: UpkeepReport, deps: UpkeepDeps): Promise<void> {
  if (sender.stopped) return;
  const [paused, ...entries] = await r.many(
    [{ functionName: 'peerLtvReadsPaused', args: [] }, ...TIERS.map((t) => ({ functionName: 'getTierLtvCacheEntry', args: [t] }))],
    'tier-ltv',
  );
  if (paused === undefined || entries.some((e) => e === undefined)) {
    sender.noteUnread('tier-ltv', 'the tier LTV cache or whether peer reads are paused');
    return;
  }
  if (paused === true) {
    report.refreshIdle = 'peer LTV reads are paused';
    return;
  }
  if (deps.keeper === null) {
    sender.noteUnread('tier-ltv', 'the keeper key (no account to preview the refresh from)');
    return;
  }
  let now: bigint;
  let results;
  try {
    now = (await r.call("the chain's clock", (c) => c.getBlock())).timestamp;
    const keeper = deps.keeper;
    ({ results } = await r.call("the refresh's preview", (c) =>
      c.simulateCalls({
        account: keeper,
        calls: [{ to: r.diamond, data: encodeFunctionData({ abi: ABI, functionName: 'refreshTierLtvCache', args: [] }) }],
      }),
    ));
  } catch (err) {
    if (err instanceof PastRunDeadline) throw err;
    sender.noteUnread('tier-ltv', `the refresh's preview (eth_simulateV1: ${shortErr(err)})`);
    return;
  }
  const res = results[0];
  if (!res || res.status !== 'success' || res.logs === undefined) {
    // A failed preview is the simulation StepSender would refuse anyway; a
    // preview without logs has not shown what the refresh writes.
    sender.noteUnread('tier-ltv', res?.status === 'success' ? 'the refresh preview reported no logs' : 'the refresh preview reverted');
    return;
  }
  const preview = readRefreshLogs(r.diamond, res.logs as never);
  for (const [t, why] of preview.rejected) report.tiersRejected.push(`tier ${t}: ${why}`);
  // A tier is worth writing when its value would change or its entry is old.
  const worth = TIERS.filter((t, i) => {
    const u = preview.updated.get(t);
    if (u === undefined) return false;
    const [cached, at] = entries[i] as readonly [number, bigint];
    return u[0] !== Number(cached) || now - BigInt(at) >= BigInt(deps.refreshAfterSec);
  });
  if (worth.length === 0) {
    report.refreshIdle = preview.updated.size === 0 ? 'the refresh would write no tier' : `every tier it would write is unchanged and cached under ${deps.refreshAfterSec} s ago`;
    return;
  }
  const sent = await sender.call('refresh', 'tier LTV cache', 'refreshTierLtvCache', []);
  if (sent !== 'landed') return;
  const landed = sender.receipt ? readRefreshLogs(r.diamond, sender.receipt.logs as never) : preview;
  report.refreshed = [...landed.updated.keys()].sort();
  // The receipt is the record of what the refresh rejected.
  report.tiersRejected = [...landed.rejected].map(([t, why]) => `tier ${t}: ${why}`);
}
