/**
 * Event alerts — the ops page for sanctions-list changes and governance
 * timelock operations (#3239 item 3, #3237).
 *
 * WHY. Everything else this Worker checks is a ledger RELATION: a figure
 * that should equal or bound another. These are not relations, they are
 * EVENTS an operator must hear about while they can still act:
 *
 * - A sanctions listing blocks a wallet's new positions and some of its
 *   claims and withdrawals. The automated adder key can apply one without
 *   a human, so a bad listing must be noticed in minutes, with its address
 *   count and source hash (#3239).
 * - A delisting proposal waits in `SanctionsDelistingTimelock` so the Safe
 *   can veto it; the wait is only useful if somebody is told it started.
 * - At mainnet every admin change waits in the governance timelock. That
 *   window is the main protection if the governance Safe is compromised,
 *   and until now nothing announced a queued operation (#3237).
 * - One network or one channel can be closed between networks while the rest
 *   goes on. Whoever reads a later "nothing arrived" finding has to know that
 *   the closing is why, and when it ended.
 *
 * ONE GENERIC STEP. Each watched contract is a row of {@link WATCHED}: the
 * deployment key that names its address, the compiled ABI it decodes with,
 * and per event a severity, a title and the exact input shape the rule
 * was written against. The scan, the position bookkeeping and the
 * rendering are shared, so a new watched event is one row, not a new pass.
 *
 * HOW A TICK SCANS. Only the chain the rotation observes this tick, from
 * its stored position to the chain's FINALIZED block (a reorg can then
 * never alert an event that did not happen, or drop one that did), at most
 * {@link EventScanInput.logRange} blocks per contract. A contract scanned
 * for the first time starts {@link EventScanInput.initialLookback} blocks
 * back (never before the deploy block) and sends one advisory naming that
 * start, so nobody reads silence about earlier blocks as "nothing
 * happened".
 *
 * NOTHING IS SKIPPED. The position moves only past events whose alert was
 * delivered (see `deliver.ts` `delivered`). An alert Telegram refused is
 * read and sent again on the next tick of that chain. With no destination
 * configured nothing advances at all.
 *
 * READ-ONLY. The pass reads logs and two views. It sends no transaction.
 */

import type { Abi, AbiEvent, AbiFunction, Address, Hex, PublicClient } from 'viem';
// THE SHARED DECODER (#3237), reached by relative path like `store.ts`'s
// chunker: this Worker is outside the pnpm workspace. The public "queued
// changes" page reads the same module, so an alert and the page describe a
// queued call in the same words. `viem` inside it resolves to this Worker's
// own copy (the `paths` entry in tsconfig.json, `alias` in wrangler.jsonc and
// vitest.config.ts), so the bundle carries one viem.
import {
  describeGovernanceCall,
  englishSummary,
  roleName,
  type GovernanceTarget,
} from '../../../packages/lib/src/governanceQueue';
import abiSubset from './abiSubset.json';
import type { CoverageGap } from './chains';
import { classify, describeFailure } from './errors';
import { makeFinding, type Finding, type Severity } from './finding';
import { MULTICALL3 } from './mesh';
import type { StoreOp } from './store';

/**
 * The codes of this pass's findings. Their alert records are kept through
 * the ordinary not-firing-any-more sweep and removed only once the scan
 * position has passed the event (`eventCursorWrites`).
 */
export const EVENT_ALERT_CODES: readonly string[] = ['event-alert', 'event-alert-start'];

/** The deployment keys of the watched contracts — also their cursor ids. */
export type WatchedContractId =
  | 'sanctionsList'
  | 'sanctionsDelistingTimelock'
  | 'timelock'
  | 'priceGuard'
  | 'feedRegistry'
  | 'rateReference'
  | 'ccipMessenger'
  | 'vpfiPoolRateGovernor'
  | 'protocolRegistry'
  | 'outflowLimitConfig'
  | 'vaultBeacon'
  | 'positionNFT';

interface EventRule {
  severity: Severity;
  title: string;
  /**
   * `name:type[:indexed]` per input, in order. Checked against the compiled
   * ABI by {@link eventAbiProblems}, so a contract change that alters what
   * an event means fails CI and the first tick instead of being alerted
   * under a stale title.
   */
  shape: readonly string[];
  /** What the numbers of a field mean, for a field that carries a choice. */
  names?: Readonly<Record<string, readonly string[]>>;
}

interface WatchedContract {
  id: WatchedContractId;
  /** Plain-words name for the alert. */
  label: string;
  /** Its compiled ABI file — and its key in `abiSubset.json`. */
  abiFile:
    | 'SanctionsList'
    | 'SanctionsDelistingTimelock'
    | 'VaipakamTimelock'
    | 'PriceGuard'
    | 'VaipakamFeedRegistry'
    | 'RateReference'
    | 'CcipMessenger'
    | 'VpfiPoolRateGovernor'
    | 'ProtocolRegistry'
    | 'OutflowLimitConfig'
    | 'VaultBeacon'
    | 'PositionNFT';
  events: Readonly<Record<string, EventRule>>;
}

const OWNERSHIP_EVENTS = {
  OwnershipTransferStarted: {
    severity: 'critical',
    title: 'ownership transfer started',
    shape: ['previousOwner:address:indexed', 'newOwner:address:indexed'],
  },
  OwnershipTransferred: {
    severity: 'critical',
    title: 'ownership transferred',
    shape: ['previousOwner:address:indexed', 'newOwner:address:indexed'],
  },
} as const satisfies Record<string, EventRule>;

/** The settings a waiting change of the price guard may carry (`PriceGuardState.Kind`). */
export const PRICE_GUARD_KINDS: readonly string[] = [
  'FeedRegistry',
  'Weth',
  'EthNumeraireFeed',
  'EthPadFeed',
  'PadNumeraireRateFeed',
  'SequencerFeed',
  'PythOracle',
  'PythFeedId',
  'PythMaxStaleness',
  'PythMaxDeviationBps',
  'PythConfidenceMaxBps',
  'SecondarySource',
  'SecondaryMaxDeviationBps',
  'SecondaryMaxStaleness',
  'FeedMaxStaleness',
  'FeedMinAnswer',
  'StableRef',
  'AssetDirectFeed',
  'SecondaryEnabled',
  'Delay',
  'RateBinding',
  'RateObservation',
  'RateSourceEnabled',
  'PriceFloor',
  'SequencerUnknownCap',
  'CrossCheckFeed',
  'CrossCheckReadingMaxAge',
  'CrossCheckNeedAfter',
  'CrossCheckWaitCap',
  'CrossCheckEnabled',
  'LastResortWait',
  'LastSaleLength',
  'LastSaleHalvings',
  'LongWait',
];

/** The price guard's second price sources (`PriceGuardState.Source`). */
export const SECOND_SOURCES: readonly string[] = [
  'Tellor',
  'Api3',
  'Dia',
];

/** The settings a waiting change of the rate reference may carry. */
export const RATE_REFERENCE_KINDS: readonly string[] = [
  'Delay',
  'StalenessIntervals',
  'ShortWindow',
  'MediumWindow',
  'LongWindow',
  'UnusualDistanceBps',
  'WeightTable',
  'BandAboveBps',
  'BandBelowBps',
  'BandMinDistanceBps',
  'OpenSeries',
  'Unmute',
];

/** The settings of the withdrawal limit (`LibOutflowLimitBounds.Param`). */
export const OUTFLOW_LIMITS: readonly string[] = [
  'Threshold',
  'Delay',
  'VaultRoom',
  'PlatformRoom',
  'NftRoom',
  'TrustedMost',
  'LastWait',
];

/**
 * What is watched, and how loudly.
 *
 * `critical` notifies: every listing update, every role or ownership
 * change, every delisting proposal, every newly queued timelock operation
 * and every proposed change of what prices or reference rates are read
 * from, since each is a change an operator may need to stop.
 * `advisory` arrives silently: the outcomes of something already paged
 * (executed, cancelled) and routine tuning. Routine traffic the watcher
 * has no use for (clearance requests and answers, call salts) is not
 * read at all.
 */
export const WATCHED: readonly WatchedContract[] = [
  {
    id: 'sanctionsList',
    label: 'Sanctions list',
    abiFile: 'SanctionsList',
    events: {
      ListUpdated: {
        severity: 'critical',
        title: 'Sanctions list updated',
        shape: [
          'version:uint64:indexed',
          'sourceHash:bytes32:indexed',
          'sourcePublicationDate:uint32',
          'added:uint256',
          'removed:uint256',
          'listedCount:uint256',
          'updater:address:indexed',
        ],
      },
      AdderSet: {
        severity: 'critical',
        title: 'Sanctions list adder key changed',
        shape: ['account:address:indexed', 'enabled:bool'],
      },
      RemoverSet: {
        severity: 'critical',
        title: 'Sanctions list remover changed',
        shape: ['account:address:indexed', 'enabled:bool'],
      },
      AdderDailyAdditionCapSet: {
        severity: 'advisory',
        title: 'Sanctions list daily addition cap changed',
        shape: ['cap:uint32'],
      },
      AdderDeclaredDelistingCapSet: {
        severity: 'advisory',
        title: 'Sanctions list cap on delistings an adder may declare changed',
        shape: ['cap:uint32'],
      },
      AdderStopped: {
        severity: 'critical',
        title: 'Sanctions list adder switched off',
        shape: ['account:address:indexed', 'by:address:indexed'],
      },
      PublicationRollbackAuthorized: {
        severity: 'critical',
        title: 'Sanctions list publication rollback authorized',
        shape: [
          'version:uint64:indexed',
          'publicationDate:uint32',
          'sourceHash:bytes32',
          'recordedDate:uint32',
          'recordedHash:bytes32',
        ],
      },
      PublicationRollbackApplied: {
        severity: 'critical',
        title: 'Sanctions list publication rolled back',
        shape: [
          'version:uint64:indexed',
          'fromDate:uint32',
          'fromHash:bytes32',
          'toDate:uint32',
          'toHash:bytes32',
        ],
      },
      PublicationRollbackCleared: {
        severity: 'advisory',
        title: 'Sanctions list rollback authorization cleared',
        shape: ['version:uint64:indexed', 'authorizedDate:uint32', 'authorizedHash:bytes32'],
      },
      OwnershipTransferStarted: { ...OWNERSHIP_EVENTS.OwnershipTransferStarted, title: 'Sanctions list ownership transfer started' },
      OwnershipTransferred: { ...OWNERSHIP_EVENTS.OwnershipTransferred, title: 'Sanctions list ownership transferred' },
    },
  },
  {
    id: 'sanctionsDelistingTimelock',
    label: 'Sanctions delisting timelock',
    abiFile: 'SanctionsDelistingTimelock',
    events: {
      DelistingProposed: {
        severity: 'critical',
        title: 'Sanctions delisting proposed (the Safe may veto before it executes)',
        shape: [
          'id:uint256:indexed',
          'proposer:address:indexed',
          'accounts:address[]',
          'sourceHash:bytes32',
          'publicationDate:uint32',
          'eta:uint64',
        ],
      },
      DelistingReconfirmed: {
        severity: 'advisory',
        title: 'Sanctions delisting proposal reconfirmed',
        shape: [
          'id:uint256:indexed',
          'previousSourceHash:bytes32',
          'previousPublicationDate:uint32',
          'sourceHash:bytes32',
          'publicationDate:uint32',
        ],
      },
      DelistingExecuted: {
        severity: 'advisory',
        title: 'Sanctions delisting executed',
        shape: ['id:uint256:indexed', 'by:address:indexed', 'route:uint8', 'listVersion:uint64'],
      },
      DelistingCancelled: {
        severity: 'advisory',
        title: 'Sanctions delisting cancelled',
        shape: ['id:uint256:indexed', 'by:address:indexed'],
      },
      DelistingDiscarded: {
        severity: 'advisory',
        title: 'Sanctions delisting discarded',
        shape: ['id:uint256:indexed', 'proposer:address:indexed', 'by:address:indexed'],
      },
      VetoSet: {
        severity: 'advisory',
        title: 'Sanctions delisting veto changed',
        shape: ['account:address:indexed', 'vetoed:bool', 'by:address:indexed'],
      },
      ProposerSet: {
        severity: 'critical',
        title: 'Sanctions delisting proposer changed',
        shape: ['account:address:indexed', 'enabled:bool'],
      },
      ProposerStopped: {
        severity: 'critical',
        title: 'Sanctions delisting proposer switched off',
        shape: ['account:address:indexed', 'by:address:indexed'],
      },
      DailyProposalCapSet: {
        severity: 'advisory',
        title: 'Sanctions delisting daily proposal cap changed',
        shape: ['previousCap:uint32', 'newCap:uint32'],
      },
      DelaySet: {
        severity: 'critical',
        title: 'Sanctions delisting delay changed',
        shape: ['previousDelay:uint32', 'newDelay:uint32'],
      },
      ClearanceSourceSet: {
        severity: 'critical',
        title: 'Sanctions delisting clearance source changed',
        shape: [
          'epoch:uint32:indexed',
          'messenger:address:indexed',
          'sourceChainId:uint256',
          'attestor:address:indexed',
        ],
      },
      OwnershipTransferStarted: { ...OWNERSHIP_EVENTS.OwnershipTransferStarted, title: 'Sanctions delisting timelock ownership transfer started' },
      OwnershipTransferred: { ...OWNERSHIP_EVENTS.OwnershipTransferred, title: 'Sanctions delisting timelock ownership transferred' },
    },
  },
  {
    id: 'timelock',
    label: 'Governance timelock',
    abiFile: 'VaipakamTimelock',
    events: {
      CallScheduled: {
        severity: 'critical',
        title: 'Governance change queued in the timelock',
        shape: [
          'id:bytes32:indexed',
          'index:uint256:indexed',
          'target:address',
          'value:uint256',
          'data:bytes',
          'predecessor:bytes32',
          'delay:uint256',
        ],
      },
      CallExecuted: {
        severity: 'advisory',
        title: 'Governance change executed from the timelock',
        shape: ['id:bytes32:indexed', 'index:uint256:indexed', 'target:address', 'value:uint256', 'data:bytes'],
      },
      Cancelled: {
        severity: 'advisory',
        title: 'Queued governance change cancelled',
        shape: ['id:bytes32:indexed'],
      },
      VoidOperationCleared: {
        severity: 'advisory',
        title: 'Void governance change taken off the waiting list',
        shape: ['id:bytes32:indexed', 'proposer:address:indexed'],
      },
      MinDelayChange: {
        severity: 'critical',
        title: 'Governance timelock delay changed',
        shape: ['oldDuration:uint256', 'newDuration:uint256'],
      },
      StandardDelayChange: {
        severity: 'critical',
        title: 'Governance timelock standard wait changed',
        shape: ['oldDuration:uint256', 'newDuration:uint256'],
      },
      UrgentApproved: {
        severity: 'critical',
        title: 'Urgent governance change approved for the short wait',
        shape: ['id:bytes32:indexed', 'approver:address:indexed', 'predecessor:bytes32', 'salt:bytes32'],
      },
      UrgentCallApproved: {
        severity: 'critical',
        title: 'Call of an approved urgent governance change',
        shape: ['id:bytes32:indexed', 'index:uint256:indexed', 'target:address', 'value:uint256', 'data:bytes'],
      },
      RoleGranted: {
        severity: 'critical',
        title: 'Governance timelock role granted',
        shape: ['role:bytes32:indexed', 'account:address:indexed', 'sender:address:indexed'],
      },
      RoleRevoked: {
        severity: 'critical',
        title: 'Governance timelock role revoked',
        shape: ['role:bytes32:indexed', 'account:address:indexed', 'sender:address:indexed'],
      },
      RoleAdminChanged: {
        severity: 'critical',
        title: 'Governance timelock role admin changed',
        shape: [
          'role:bytes32:indexed',
          'previousAdminRole:bytes32:indexed',
          'newAdminRole:bytes32:indexed',
        ],
      },
    },
  },
  {
    id: 'priceGuard',
    label: 'Price guard',
    abiFile: 'PriceGuard',
    events: {
      ChangeProposed: {
        severity: 'critical',
        title: 'Price guard: setting change proposed (the guardian may cancel it)',
        shape: ['kind:uint8:indexed', 'subject:bytes32:indexed', 'value:bytes32', 'executableAt:uint256'],
        names: { kind: PRICE_GUARD_KINDS },
      },
      ConfigSet: {
        severity: 'advisory',
        title: 'Price guard: setting changed',
        shape: ['kind:uint8:indexed', 'subject:bytes32:indexed', 'value:bytes32'],
        names: { kind: PRICE_GUARD_KINDS },
      },
      ChangeCancelled: {
        severity: 'advisory',
        title: 'Price guard: setting change cancelled',
        shape: ['kind:uint8:indexed', 'subject:bytes32:indexed', 'by:address:indexed'],
        names: { kind: PRICE_GUARD_KINDS },
      },
      SecondaryRemovalProposed: {
        severity: 'critical',
        title: 'Price guard: second price source: removal proposed (the guardian may cancel it)',
        shape: ['source:uint8:indexed', 'by:address:indexed', 'executableAt:uint256'],
        names: { source: SECOND_SOURCES },
      },
      SecondaryRemovalCancelled: {
        severity: 'advisory',
        title: 'Price guard: second price source: removal cancelled',
        shape: ['source:uint8:indexed', 'by:address:indexed'],
        names: { source: SECOND_SOURCES },
      },
      SecondaryRemoved: {
        severity: 'critical',
        title: 'Price guard: second price source removed',
        shape: ['source:uint8:indexed'],
        names: { source: SECOND_SOURCES },
      },
      SecondaryMuted: {
        severity: 'critical',
        title: 'Price guard: second price source muted',
        shape: ['source:uint8:indexed', 'by:address:indexed'],
        names: { source: SECOND_SOURCES },
      },
      CrossCheckMuted: {
        severity: 'critical',
        title: 'Price guard: cross-check of an asset muted',
        shape: ['asset:address:indexed', 'by:address:indexed'],
      },
      RateSourceMuted: {
        severity: 'critical',
        title: 'Price guard: rate source of a token muted',
        shape: ['token:address:indexed', 'by:address:indexed'],
      },
      RateDistrusted: {
        severity: 'critical',
        title: 'Price guard: reported rate of a token fell and is not trusted',
        shape: ['token:address:indexed', 'hash:bytes32:indexed', 'preFall:uint256', 'reported:uint256'],
      },
      DelaySet: {
        severity: 'critical',
        title: 'Price guard: waiting time of changes changed',
        shape: ['oldDelay:uint256', 'newDelay:uint256'],
      },
      GuardianSet: {
        severity: 'critical',
        title: 'Price guard: guardian changed',
        shape: ['previous:address:indexed', 'next:address:indexed'],
      },
      OwnerTermEnded: {
        severity: 'critical',
        title: 'Price guard: owner changed: its waiting changes ended',
        shape: ['epoch:uint64:indexed', 'owner:address:indexed', 'voided:uint64'],
      },
      OwnershipTransferStarted: {
        severity: 'critical',
        title: 'Price guard: ownership transfer started',
        shape: ['previousOwner:address:indexed', 'newOwner:address:indexed'],
      },
      OwnershipTransferred: {
        severity: 'critical',
        title: 'Price guard: ownership transferred',
        shape: ['previousOwner:address:indexed', 'newOwner:address:indexed'],
      },
    },
  },
  {
    id: 'feedRegistry',
    label: 'Feed registry',
    abiFile: 'VaipakamFeedRegistry',
    events: {
      ChangesProposed: {
        severity: 'critical',
        title: 'Feed registry: feed changes proposed (the guardian may veto them)',
        shape: ['id:uint256:indexed', 'proposer:address:indexed', 'executableAt:uint64', 'directorySha256:bytes32', 'directoryDate:uint32', 'changes:tuple[]'],
      },
      ProposalExecuted: {
        severity: 'critical',
        title: 'Feed registry: feed changes applied',
        shape: ['id:uint256:indexed', 'by:address:indexed'],
      },
      ProposalVetoed: {
        severity: 'advisory',
        title: 'Feed registry: feed changes vetoed',
        shape: ['id:uint256:indexed', 'by:address:indexed'],
      },
      ProposalWithdrawn: {
        severity: 'advisory',
        title: 'Feed registry: feed changes withdrawn',
        shape: ['id:uint256:indexed'],
      },
      ProposerSet: {
        severity: 'critical',
        title: 'Feed registry: proposer changed',
        shape: ['account:address:indexed', 'enabled:bool'],
      },
      ProposerStopped: {
        severity: 'critical',
        title: 'Feed registry: proposer switched off',
        shape: ['account:address:indexed', 'by:address:indexed'],
      },
      AuthorityLapsed: {
        severity: 'critical',
        title: 'Feed registry: an account lost its right to propose',
        shape: ['account:address:indexed', 'generation:uint64'],
      },
      QuoteSymbolSet: {
        severity: 'critical',
        title: 'Feed registry: currency symbol set',
        shape: ['quote:address:indexed', 'symbol:string'],
      },
      DelaySet: {
        severity: 'critical',
        title: 'Feed registry: waiting time of proposals changed',
        shape: ['delay:uint64'],
      },
      GuardianSet: {
        severity: 'critical',
        title: 'Feed registry: guardian changed',
        shape: ['guardian:address:indexed'],
      },
      OwnershipTransferStarted: {
        severity: 'critical',
        title: 'Feed registry: ownership transfer started',
        shape: ['previousOwner:address:indexed', 'newOwner:address:indexed'],
      },
      OwnershipTransferred: {
        severity: 'critical',
        title: 'Feed registry: ownership transferred',
        shape: ['previousOwner:address:indexed', 'newOwner:address:indexed'],
      },
    },
  },
  {
    id: 'rateReference',
    label: 'Rate reference',
    abiFile: 'RateReference',
    events: {
      ChangeProposed: {
        severity: 'critical',
        title: 'Rate reference: setting change proposed (the guardian may cancel it)',
        shape: ['kind:uint8:indexed', 'subject:bytes32:indexed', 'value:bytes32', 'executableAt:uint64'],
        names: { kind: RATE_REFERENCE_KINDS },
      },
      ChangeExecuted: {
        severity: 'advisory',
        title: 'Rate reference: setting changed',
        shape: ['kind:uint8:indexed', 'subject:bytes32:indexed', 'value:bytes32'],
        names: { kind: RATE_REFERENCE_KINDS },
      },
      ChangeCancelled: {
        severity: 'advisory',
        title: 'Rate reference: setting change cancelled',
        shape: ['kind:uint8:indexed', 'subject:bytes32:indexed', 'by:address'],
        names: { kind: RATE_REFERENCE_KINDS },
      },
      SeriesProposed: {
        severity: 'critical',
        title: 'Rate reference: rate series proposed (the guardian may cancel it)',
        shape: ['asset:address:indexed', 'seriesId:uint32:indexed', 'config:tuple', 'executableAt:uint64'],
      },
      SeriesOpened: {
        severity: 'critical',
        title: 'Rate reference: rate series opened',
        shape: ['asset:address:indexed', 'seriesId:uint32:indexed', 'prev:uint32'],
      },
      SeriesCancelled: {
        severity: 'advisory',
        title: 'Rate reference: rate series cancelled',
        shape: ['asset:address:indexed', 'seriesId:uint32:indexed'],
      },
      SeriesRetired: {
        severity: 'critical',
        title: 'Rate reference: rate series retired',
        shape: ['asset:address:indexed', 'seriesId:uint32:indexed'],
      },
      SourceMuted: {
        severity: 'critical',
        title: 'Rate reference: rate source muted',
        shape: ['asset:address:indexed', 'sourceKey:bytes32:indexed', 'by:address'],
      },
      SourceUnmuted: {
        severity: 'advisory',
        title: 'Rate reference: rate source in use again',
        shape: ['asset:address:indexed', 'sourceKey:bytes32:indexed'],
      },
      DelaySet: {
        severity: 'critical',
        title: 'Rate reference: waiting time of changes changed',
        shape: ['previous:uint64', 'next:uint64'],
      },
      GuardianSet: {
        severity: 'critical',
        title: 'Rate reference: guardian changed',
        shape: ['previous:address', 'next:address'],
      },
      OwnerTermEnded: {
        severity: 'critical',
        title: 'Rate reference: owner changed: its waiting changes ended',
        shape: ['epoch:uint64:indexed', 'owner:address:indexed', 'voided:uint64'],
      },
      OwnershipTransferStarted: {
        severity: 'critical',
        title: 'Rate reference: ownership transfer started',
        shape: ['previousOwner:address:indexed', 'newOwner:address:indexed'],
      },
      OwnershipTransferred: {
        severity: 'critical',
        title: 'Rate reference: ownership transferred',
        shape: ['previousOwner:address:indexed', 'newOwner:address:indexed'],
      },
    },
  },
  {
    id: 'ccipMessenger',
    label: 'Cross-chain messenger',
    abiFile: 'CcipMessenger',
    events: {
      LaneClosedOff: {
        severity: 'critical',
        title: 'Messages to and from one network closed',
        shape: ['chainId:uint256:indexed', 'count:uint64:indexed', 'by:address:indexed'],
      },
      LaneOpened: {
        severity: 'critical',
        title: 'Messages to and from one network open again',
        shape: ['chainId:uint256:indexed', 'count:uint64:indexed'],
      },
      ChannelClosedOff: {
        severity: 'critical',
        title: 'One message channel closed on every network',
        shape: ['channelId:bytes32:indexed', 'count:uint64:indexed', 'by:address:indexed'],
      },
      ChannelOpened: {
        severity: 'critical',
        title: 'One message channel open again',
        shape: ['channelId:bytes32:indexed', 'count:uint64:indexed'],
      },
      PauseCounted: {
        severity: 'critical',
        title: 'Cross-chain messenger paused',
        shape: ['count:uint64:indexed', 'by:address:indexed'],
      },
      Unpaused: {
        severity: 'critical',
        title: 'Cross-chain messenger unpaused',
        shape: ['account:address'],
      },
      GuardianUpdated: {
        severity: 'critical',
        title: 'Cross-chain messenger guardian changed',
        shape: ['previousGuardian:address:indexed', 'newGuardian:address:indexed'],
      },
      OwnershipTransferStarted: { ...OWNERSHIP_EVENTS.OwnershipTransferStarted, title: 'Cross-chain messenger ownership transfer started' },
      OwnershipTransferred: { ...OWNERSHIP_EVENTS.OwnershipTransferred, title: 'Cross-chain messenger ownership transferred' },
    },
  },
  {
    id: 'vpfiPoolRateGovernor',
    label: 'VPFI pool rate governor',
    abiFile: 'VpfiPoolRateGovernor',
    events: {
      TokenLaneClosedOff: {
        severity: 'critical',
        title: 'VPFI moves to and from one network closed',
        shape: ['remoteChainSelector:uint64:indexed', 'count:uint64:indexed', 'by:address:indexed'],
      },
      TokenLaneOpened: {
        severity: 'critical',
        title: 'VPFI moves to and from one network open again',
        shape: ['remoteChainSelector:uint64:indexed', 'count:uint64:indexed'],
      },
      TokenLaneDropped: {
        severity: 'critical',
        title: 'A closed VPFI lane its pool no longer has was taken off the list',
        shape: ['remoteChainSelector:uint64:indexed', 'count:uint64:indexed'],
      },
      GuardianUpdated: {
        severity: 'critical',
        title: 'VPFI pool rate governor guardian changed',
        shape: ['previousGuardian:address:indexed', 'newGuardian:address:indexed'],
      },
      OwnershipTransferStarted: { ...OWNERSHIP_EVENTS.OwnershipTransferStarted, title: 'VPFI pool rate governor ownership transfer started' },
      OwnershipTransferred: { ...OWNERSHIP_EVENTS.OwnershipTransferred, title: 'VPFI pool rate governor ownership transferred' },
    },
  },
  {
    id: 'protocolRegistry',
    label: 'Protocol registry',
    abiFile: 'ProtocolRegistry',
    events: {
      PointerProposed: {
        severity: 'critical',
        title: 'Protocol registry entry change proposed (the guardian may cancel it)',
        shape: [
          'key:bytes32:indexed',
          'current:address:indexed',
          'next:address:indexed',
          'executableAt:uint256',
        ],
      },
      PointerSet: {
        severity: 'critical',
        title: 'Protocol registry entry set',
        shape: ['key:bytes32:indexed', 'oldValue:address:indexed', 'newValue:address:indexed'],
      },
      PointerCancelled: {
        severity: 'advisory',
        title: 'Protocol registry entry change cancelled',
        shape: ['key:bytes32:indexed', 'next:address:indexed', 'by:address:indexed'],
      },
      DelayProposed: {
        severity: 'critical',
        title: 'Protocol registry wait change proposed',
        shape: ['oldDelay:uint256', 'newDelay:uint256', 'executableAt:uint256'],
      },
      DelaySet: {
        severity: 'critical',
        title: 'Protocol registry wait changed',
        shape: ['oldDelay:uint256', 'newDelay:uint256'],
      },
      DelayCancelled: {
        severity: 'advisory',
        title: 'Protocol registry wait change cancelled',
        shape: ['newDelay:uint256', 'by:address:indexed'],
      },
      GuardianSet: {
        severity: 'critical',
        title: 'Protocol registry guardian changed',
        shape: ['oldGuardian:address:indexed', 'newGuardian:address:indexed'],
      },
      OwnerTermEnded: {
        severity: 'critical',
        title: 'Protocol registry owner changed: what the old owner still had waiting is void',
        shape: ['epoch:uint64:indexed', 'owner:address:indexed', 'voided:uint64'],
      },
      OwnershipTransferStarted: { ...OWNERSHIP_EVENTS.OwnershipTransferStarted, title: 'Protocol registry ownership transfer started' },
      OwnershipTransferred: { ...OWNERSHIP_EVENTS.OwnershipTransferred, title: 'Protocol registry ownership transferred' },
    },
  },
  {
    id: 'outflowLimitConfig',
    label: 'Withdrawal limit settings',
    abiFile: 'OutflowLimitConfig',
    events: {
      LimitChangeProposed: {
        severity: 'critical',
        title: 'Looser withdrawal limit proposed (the guardian may cancel it)',
        shape: ['param:uint8:indexed', 'a:uint256', 'b:uint256', 'executableAt:uint256'],
        names: { param: OUTFLOW_LIMITS },
      },
      LimitChangeExecuted: {
        severity: 'critical',
        title: 'Withdrawal limit changed',
        shape: ['param:uint8:indexed', 'oldA:uint256', 'oldB:uint256', 'a:uint256', 'b:uint256'],
        names: { param: OUTFLOW_LIMITS },
      },
      LimitChangeCancelled: {
        severity: 'advisory',
        title: 'Withdrawal limit change cancelled',
        shape: ['param:uint8:indexed', 'by:address:indexed'],
        names: { param: OUTFLOW_LIMITS },
      },
      UnitRoomChangeProposed: {
        severity: 'critical',
        title: 'Looser withdrawal room of one token proposed (the guardian may cancel it)',
        shape: ['asset:address:indexed', 'vaultCap:uint128', 'vaultRefill:uint64', 'platformCap:uint128', 'platformRefill:uint64', 'executableAt:uint256'],
      },
      UnitRoomChanged: {
        severity: 'critical',
        title: 'Withdrawal room of one token changed',
        shape: ['asset:address:indexed', 'vaultCap:uint128', 'vaultRefill:uint64', 'platformCap:uint128', 'platformRefill:uint64'],
      },
      UnitRoomChangeCancelled: {
        severity: 'advisory',
        title: 'Withdrawal room change of one token cancelled',
        shape: ['asset:address:indexed', 'by:address:indexed'],
      },
      GuardianSet: {
        severity: 'critical',
        title: 'Withdrawal limit settings guardian changed',
        shape: ['oldGuardian:address:indexed', 'newGuardian:address:indexed'],
      },
      OwnerTermEnded: {
        severity: 'critical',
        title: 'Withdrawal limit settings owner changed: what the old owner still had waiting is void',
        shape: ['epoch:uint64:indexed', 'owner:address:indexed', 'voided:uint64'],
      },
      OwnershipTransferStarted: { ...OWNERSHIP_EVENTS.OwnershipTransferStarted, title: 'Withdrawal limit settings ownership transfer started' },
      OwnershipTransferred: { ...OWNERSHIP_EVENTS.OwnershipTransferred, title: 'Withdrawal limit settings ownership transferred' },
    },
  },
  {
    id: 'vaultBeacon',
    label: 'Vault code beacon',
    abiFile: 'VaultBeacon',
    events: {
      CurrentVaultVersionProposed: {
        severity: 'critical',
        title: 'New vault code proposed (the guardian may cancel it)',
        shape: [
          'id:uint256:indexed',
          'executableAt:uint256',
          'class_:uint8',
          'patches:uint256',
          'reviewNote:bytes32',
        ],
      },
      CurrentVaultVersionSet: {
        severity: 'critical',
        title: 'Vault code changed',
        shape: ['oldId:uint256:indexed', 'newId:uint256:indexed'],
      },
      VaultRevokeProposed: {
        severity: 'critical',
        title: 'Withdrawal of a vault code version proposed',
        shape: [
          'id:uint256:indexed',
          'successorId:uint256:indexed',
          'executableAt:uint256',
          'successorClass:uint8',
          'successorPatches:uint256',
          'successorReviewNote:bytes32',
        ],
      },
      VaultCodeProposalCancelled: {
        severity: 'advisory',
        title: 'Vault code proposal cancelled',
        shape: ['kind:uint8:indexed', 'id:uint256:indexed', 'by:address:indexed'],
      },
      VaultVersionRevoked: {
        severity: 'critical',
        title: 'Vault code version withdrawn',
        shape: ['id:uint256:indexed', 'successorId:uint256:indexed', 'byGuardian:bool'],
      },
      GuardianSet: {
        severity: 'critical',
        title: 'Vault code beacon guardian changed',
        shape: ['oldGuardian:address:indexed', 'newGuardian:address:indexed'],
      },
      OwnerTermEnded: {
        severity: 'critical',
        title: 'Vault code beacon owner changed: what the old owner still had waiting is void',
        shape: ['epoch:uint64:indexed', 'owner:address:indexed', 'voided:uint64'],
      },
      OwnershipTransferStarted: { ...OWNERSHIP_EVENTS.OwnershipTransferStarted, title: 'Vault code beacon ownership transfer started' },
      OwnershipTransferred: { ...OWNERSHIP_EVENTS.OwnershipTransferred, title: 'Vault code beacon ownership transferred' },
    },
  },
  {
    id: 'positionNFT',
    label: 'Position tokens',
    abiFile: 'PositionNFT',
    events: {
      ComponentProposed: {
        severity: 'critical',
        title: 'Change of a position token part proposed (the guardian may cancel it)',
        shape: ['kind:uint8:indexed', 'target:address:indexed', 'executableAt:uint256'],
      },
      ComponentSet: {
        severity: 'critical',
        title: 'Position token part changed',
        shape: ['kind:uint8:indexed', 'oldTarget:address:indexed', 'newTarget:address:indexed'],
      },
      ComponentProposalCancelled: {
        severity: 'advisory',
        title: 'Change of a position token part cancelled',
        shape: ['kind:uint8:indexed', 'target:address:indexed', 'by:address'],
      },
      GuardianSet: {
        severity: 'critical',
        title: 'Position tokens guardian changed',
        shape: ['oldGuardian:address:indexed', 'newGuardian:address:indexed'],
      },
      OwnerTermEnded: {
        severity: 'critical',
        title: 'Position tokens owner changed: what the old owner still had waiting is void',
        shape: ['epoch:uint64:indexed', 'owner:address:indexed', 'voided:uint64'],
      },
      OwnershipTransferStarted: { ...OWNERSHIP_EVENTS.OwnershipTransferStarted, title: 'Position tokens ownership transfer started' },
      OwnershipTransferred: { ...OWNERSHIP_EVENTS.OwnershipTransferred, title: 'Position tokens ownership transferred' },
    },
  },
];

/** The views the pass reads: when an operation is ready, and when it lapses. */
const TIMELOCK_VIEWS = ['getTimestamp', 'lapsesAt'] as const;

type SubsetEntry = { type: string; name?: string; inputs?: { name: string; type: string; indexed?: boolean }[] };
const SUBSET = abiSubset as unknown as Record<string, SubsetEntry[]>;

/**
 * The calls a queued governance operation is decoded against, per
 * deployment key of its target: each contract's state-changing surface that
 * governance is expected to drive. A call to anything else, or to a function
 * not listed, is still alerted, named by its four-byte selector with the
 * whole call data, never guessed (`englishSummary`'s undecoded line). The
 * entries are copied verbatim from the compiled ABIs like every other subset
 * entry, so a changed signature fails `abi:check` before a deploy.
 */
const GOVERNANCE_CALLS: Readonly<Record<string, ReadonlyArray<{ abiFile: string; names: readonly string[] }>>> = {
  diamond: [
    { abiFile: 'DiamondCutFacet', names: ['diamondCut'] },
    {
      abiFile: 'AccessControlFacet',
      names: ['grantRole', 'revokeRole', 'renounceRole', 'emergencyRevokeRole', 'transferAdmin'],
    },
    { abiFile: 'OwnershipFacet', names: ['transferOwnership'] },
    {
      abiFile: 'AdminFacet',
      names: ['pause', 'unpause', 'unpauseIfPauseEpoch', 'unpauseAsset', 'unpauseAssetIfPauseCount', 'restartFeature'],
    },
    { abiFile: 'LegalFacet', names: ['reopenNetworkIfClosingCount'] },
  ],
  timelock: [{ abiFile: 'VaipakamTimelock', names: ['grantRole', 'revokeRole', 'renounceRole', 'updateDelay', 'updateStandardDelay'] }],
  sanctionsList: [
    {
      abiFile: 'SanctionsList',
      names: [
        'acceptOwnership',
        'transferOwnership',
        'applyUpdate',
        'authorizePublicationRollback',
        'setAdder',
        'setAdderDailyAdditionCap',
        'setAdderDeclaredDelistingCap',
        'setRemover',
        'stopAdder',
      ],
    },
  ],
  sanctionsDelistingTimelock: [
    {
      abiFile: 'SanctionsDelistingTimelock',
      names: [
        'acceptOwnership',
        'transferOwnership',
        'cancel',
        'discard',
        'setClearanceMaxAge',
        'setClearanceSource',
        'setDailyProposalCap',
        'setDelay',
        'setOracleMaxAge',
        'setProposer',
        'setVetoed',
        'stopProposer',
      ],
    },
  ],
  ccipMessenger: [
    {
      abiFile: 'CcipMessenger',
      names: [
        'acceptOwnership',
        'transferOwnership',
        'openLane',
        'openChannel',
        'registerChannel',
        'setChainSelector',
        'setChannelPeer',
        'setGuardian',
        'setRemoteMessenger',
        'unpause',
        'unpauseIfPauseCount',
        'upgradeToAndCall',
      ],
    },
  ],
  priceGuard: [
    {
      abiFile: 'PriceGuard',
      names: [
        'acceptOwnership',
        'transferOwnership',
        'proposeChange',
        'proposeRateBinding',
        'executeChange',
        'cancelChange',
        'confirmRate',
        'proposeSecondaryRemoval',
        'executeSecondaryRemoval',
        'cancelSecondaryRemoval',
        'muteSecondary',
        'muteCrossCheck',
        'muteRateSource',
        'raiseDelay',
        'setGuardian',
      ],
    },
  ],
  feedRegistry: [
    {
      abiFile: 'VaipakamFeedRegistry',
      names: [
        'acceptOwnership',
        'transferOwnership',
        'propose',
        'execute',
        'withdraw',
        'veto',
        'vetoMany',
        'setProposer',
        'stopProposer',
        'setQuoteSymbol',
        'setDelay',
        'setGuardian',
      ],
    },
  ],
  rateReference: [
    {
      abiFile: 'RateReference',
      names: [
        'acceptOwnership',
        'transferOwnership',
        'proposeChange',
        'proposeSeries',
        'proposeUnmute',
        'executeChange',
        'cancelChange',
        'mute',
        'raiseDelay',
        'setGuardian',
      ],
    },
  ],
  vpfiPoolRateGovernor: [
    {
      abiFile: 'VpfiPoolRateGovernor',
      names: ['acceptOwnership', 'transferOwnership', 'dropLane', 'openLane', 'setGuardian', 'setLaneRateLimits', 'setPool', 'upgradeToAndCall'],
    },
  ],
  protocolRegistry: [
    {
      abiFile: 'ProtocolRegistry',
      names: [
        'acceptOwnership',
        'transferOwnership',
        'proposePointer',
        'executePointer',
        'cancelPointer',
        'proposeDelay',
        'executeDelay',
        'cancelDelay',
        'setGuardian',
      ],
    },
  ],
  outflowLimitConfig: [
    {
      abiFile: 'OutflowLimitConfig',
      names: [
        'acceptOwnership',
        'transferOwnership',
        'propose',
        'execute',
        'cancel',
        'proposeUnitRoom',
        'executeUnitRoom',
        'cancelUnitRoom',
        'setGuardian',
      ],
    },
  ],
  vaultBeacon: [
    {
      abiFile: 'VaultBeacon',
      names: [
        'acceptOwnership',
        'transferOwnership',
        'registerVersion',
        'proposeCurrentVersion',
        'executeCurrentVersion',
        'proposeRevoke',
        'executeRevoke',
        'cancelProposal',
        'setGuardian',
      ],
    },
  ],
  positionNFT: [
    {
      abiFile: 'PositionNFT',
      names: ['acceptOwnership', 'transferOwnership', 'proposeComponent', 'executeComponent', 'cancelComponent', 'setGuardian'],
    },
  ],
};

/** Every subset entry the event pass needs — what `abiSubset.json` must carry for it. */
export const WATCHED_EVENT_ENTRIES: ReadonlyArray<{ facetFile: string; type: 'event' | 'function'; name: string }> = [
  ...WATCHED.flatMap((c) =>
    Object.keys(c.events).map((name) => ({ facetFile: c.abiFile, type: 'event' as const, name })),
  ),
  ...TIMELOCK_VIEWS.map((name) => ({ facetFile: 'VaipakamTimelock', type: 'function' as const, name })),
  ...Object.values(GOVERNANCE_CALLS).flatMap((groups) =>
    groups.flatMap((g) => g.names.map((name) => ({ facetFile: g.abiFile, type: 'function' as const, name }))),
  ),
];

/** The decode ABI for calls to a deployment key, or null when none is carried. */
function governanceAbi(key: string): Abi | null {
  const groups = GOVERNANCE_CALLS[key];
  if (!groups) return null;
  return groups.flatMap((g) =>
    (SUBSET[g.abiFile] ?? []).filter((e) => e.type === 'function' && g.names.includes(e.name ?? '')),
  ) as unknown as Abi;
}

/** Every address the deployment records, as a target the decoder may name. */
export function governanceTargets(labels: ReadonlyMap<string, string>): GovernanceTarget[] {
  return [...labels].map(([address, key]) => ({ key, address: address as Address, abi: governanceAbi(key) }));
}

/** One queued or executed call in plain words, from the shared decoder. */
function callAction(args: Record<string, unknown>, targets: readonly GovernanceTarget[]): string | null {
  const { target, value, data } = args;
  if (typeof target !== 'string' || typeof value !== 'bigint' || typeof data !== 'string') return null;
  return englishSummary(describeGovernanceCall({ target: target as Address, value, data: data as Hex }, targets));
}

function abiOf(contract: WatchedContract): Abi {
  return (SUBSET[contract.abiFile] ?? []) as unknown as Abi;
}

/** The timelock events that carry one call, stated in plain words. */
const TIMELOCK_CALL_EVENTS: ReadonlySet<string> = new Set(['CallScheduled', 'CallExecuted', 'UrgentCallApproved']);

const TIMELOCK_ABI = (SUBSET.VaipakamTimelock ?? []) as unknown as Abi;

/**
 * Every way the compiled ABI differs from what the rules assume. Empty
 * when they agree. `runTick` throws on a non-empty result before any read,
 * exactly as it does for the ledger views (`abi.ts` `assertAbiShape`).
 */
export function eventAbiProblems(subset: Record<string, SubsetEntry[]> = SUBSET): string[] {
  const problems: string[] = [];
  for (const contract of WATCHED) {
    const entries = subset[contract.abiFile] ?? [];
    for (const [name, rule] of Object.entries(contract.events)) {
      const matches = entries.filter((e) => e.type === 'event' && e.name === name);
      if (matches.length !== 1) {
        problems.push(`${contract.abiFile}.${name}: ${matches.length} event entries, expected exactly 1`);
        continue;
      }
      const actual = (matches[0]!.inputs ?? []).map(
        (i) => `${i.name}:${i.type}${i.indexed ? ':indexed' : ''}`,
      );
      if (actual.join(',') !== rule.shape.join(',')) {
        problems.push(
          `${contract.abiFile}.${name}: inputs are (${actual.join(', ')}), the rule expects (${rule.shape.join(', ')})`,
        );
      }
    }
  }
  for (const name of TIMELOCK_VIEWS) {
    const view = (subset.VaipakamTimelock ?? []).filter((e) => e.type === 'function' && e.name === name) as unknown as AbiFunction[];
    const shape =
      view.length === 1
        ? `${view[0]!.inputs.map((i) => i.type).join(',')}->${view[0]!.outputs.map((o) => o.type).join(',')}`
        : `${view.length} entries`;
    if (shape !== 'bytes32->uint256') {
      problems.push(`VaipakamTimelock.${name}: is ${shape}, expected bytes32->uint256`);
    }
  }
  return problems;
}

/** Throw on any {@link eventAbiProblems}. */
export function assertEventAbiShape(): void {
  const problems = eventAbiProblems();
  if (problems.length > 0) {
    throw new Error(
      `mesh-watcher event ABI drift — re-check the rules in src/eventAlerts.ts against the contracts before deploying:\n  ${problems.join('\n  ')}`,
    );
  }
}

// ── Scan ────────────────────────────────────────────────────────────────

/** The client surface the scan uses. `PublicClient` satisfies it. */
export type EventClient = Pick<PublicClient, 'getBlock' | 'getLogs' | 'multicall'>;

export interface EventScanInput {
  client: EventClient;
  chainId: number;
  /** Watched contracts present on this chain, by deployment key. */
  addresses: Partial<Record<WatchedContractId, Address>>;
  /** The deployment's deploy block — the floor of a first scan. */
  deployBlock: bigint | null;
  /** Stored next-block per contract (`event_cursor`). */
  cursors: ReadonlyMap<string, EventCursor>;
  logRange: bigint;
  initialLookback: bigint;
  /** Address → deployment key, for plain-words targets. */
  labels: ReadonlyMap<string, string>;
}

/**
 * A contract's stored scan position. `notified` is whether its first-scan
 * notice has reached the operator: until it has, the notice is sent again
 * on every scan, while the position itself is already fixed, so a retry
 * can never start later than the first attempt did.
 */
export interface EventCursor {
  nextBlock: bigint;
  notified: boolean;
  /** Absent on a position stored before the address was recorded. */
  address?: string | null;
  /** The address this position replaced, if the contract moved. */
  previousAddress?: string | null;
}

/** One alerted event, with where it sits so the position can follow it. */
interface ScannedEvent {
  key: string;
  block: bigint;
}

export interface ContractScan {
  contract: WatchedContractId;
  address: Address;
  from: bigint;
  to: bigint;
  /** Set on a first scan: the key of the advisory naming where it started. */
  startNoticeKey: string | null;
  events: ScannedEvent[];
}

export interface EventScan {
  findings: Finding[];
  scans: ContractScan[];
  /** At most one per chain per tick; reported like any coverage gap. */
  gap: CoverageGap | null;
  /** Finalized blocks not yet read, summed over the contracts. */
  backlogBlocks: bigint;
  /** Contracts with no position for their address: the first block to store. */
  starts: { contract: WatchedContractId; address: Address; nextBlock: bigint }[];
}

const DURATION_FIELDS = new Set([
  'delay',
  'previousDelay',
  'oldDelay',
  'newDelay',
  'oldDuration',
  'newDuration',
  'previous',
  'next',
]);
const TIME_FIELDS = new Set(['eta', 'executableAt']);
/** How many entries of an address list one alert prints before summarising. */
const LIST_LIMIT = 20;
/** How many entries of a list of records one alert prints before summarising. */
const RECORD_LIMIT = 6;

function iso(seconds: bigint): string {
  const ms = Number(seconds) * 1000;
  return Number.isFinite(ms) && ms < 8.64e15 ? new Date(ms).toISOString() : `${seconds} (unix s)`;
}

/** A record's fields on one line, an address with its deployment name. */
function recordText(value: unknown, labels: ReadonlyMap<string, string>): string {
  if (typeof value !== 'object' || value === null) return String(value);
  if (Array.isArray(value)) return `[${value.map((v) => recordText(v, labels)).join('; ')}]`;
  return Object.entries(value)
    .map(([k, v]) => {
      if (typeof v === 'object' && v !== null) return `${k} (${recordText(v, labels)})`;
      const label = typeof v === 'string' ? labels.get(v.toLowerCase()) : undefined;
      return `${k} ${String(v)}${label ? ` (${label})` : ''}`;
    })
    .join(', ');
}

function renderValue(
  field: string,
  type: string,
  value: unknown,
  labels: ReadonlyMap<string, string>,
  names?: readonly string[],
): string {
  if (value === undefined) return '(could not be decoded)';
  if (names !== undefined) return `${names[Number(value)] ?? 'NOT KNOWN to this watcher'} (${String(value)})`;
  if (type === 'tuple[]' && Array.isArray(value)) {
    const shown = value.slice(0, RECORD_LIMIT).map((v) => `\n    - ${recordText(v, labels)}`);
    const more = value.length > RECORD_LIMIT ? `\n    - and ${value.length - RECORD_LIMIT} more, in the transaction on chain` : '';
    return `${value.length} in all:${shown.join('')}${more}`;
  }
  if (type === 'tuple') return recordText(value, labels);
  if (type === 'address' && typeof value === 'string') {
    const label = labels.get(value.toLowerCase());
    return label ? `${value} (${label})` : value;
  }
  if (type === 'address[]' && Array.isArray(value)) {
    const shown = value.slice(0, LIST_LIMIT).map((v) => renderValue(field, 'address', v, labels));
    const more = value.length > LIST_LIMIT ? `, and ${value.length - LIST_LIMIT} more` : '';
    return `${value.length} address(es): ${shown.join(', ')}${more}`;
  }
  if (type === 'bytes' && typeof value === 'string') {
    const bytes = (value.length - 2) / 2;
    // The function a call runs is its first four bytes. The call in plain
    // words is the alert's `action` line (`callAction`).
    return bytes >= 4 ? `function selector ${value.slice(0, 10)}, ${bytes} bytes of calldata` : `${bytes} bytes`;
  }
  if (type === 'bytes32' && typeof value === 'string' && field.toLowerCase().includes('role')) {
    const name = roleName(value as Hex);
    return name ? `${name} (${value})` : value;
  }
  if (typeof value === 'bigint') {
    if (DURATION_FIELDS.has(field)) return `${value} s (${(Number(value) / 3600).toFixed(1)} h)`;
    if (TIME_FIELDS.has(field)) return `${iso(value)} (${value})`;
    return value.toString();
  }
  if (typeof value === 'number' && DURATION_FIELDS.has(field)) {
    return `${value} s (${(value / 3600).toFixed(1)} h)`;
  }
  return String(value);
}

/**
 * The timelock's ready time for an operation, in words. `getTimestamp` is
 * 0 for an operation that is unset or cancelled, 1 once it has executed,
 * and otherwise the earliest time it may execute. After `lapsesAt` the
 * timelock refuses to run it.
 */
function readyText(ts: bigint | null, lapses: bigint | null): string {
  if (ts === null) return 'executable from: UNKNOWN — the timelock read failed; check the operation on chain';
  if (ts === 0n) return 'executable from: not pending any more (cancelled, or not found at the head block)';
  if (ts === 1n) return 'executable from: already executed';
  return `executable from: ${iso(ts)}, ${lapses === null || lapses === 0n ? 'lapse time UNKNOWN' : `lapses after ${iso(lapses)}`}`;
}

/**
 * The most an event alert's detail may carry. Telegram cuts a message at
 * 4,096 characters, and the alert's header and title come on top of this,
 * so the detail stays well inside it. A cut message is still recorded as
 * delivered, so anything past the cut would be lost for good.
 */
export const EVENT_DETAIL_MAX_CHARS = 3_600;

/**
 * An alert's detail, guaranteed to fit. `essential` (the event's fields, its
 * block and transaction, and when a queued call can execute) comes first and
 * is never cut while it fits on its own. `tail` (the call in plain words,
 * which can carry kilobytes of call data or a long argument list) comes last
 * and is the part cut when the whole would not fit; the cut is SAID, and it
 * names the transaction, where the full call is on chain.
 */
export function fitDetail(essential: string, tail: string | null, tx: string): string {
  const note = (what: string) => `… (${what} cut to fit the alert; the full call is in tx ${tx} on chain)`;
  if (essential.length > EVENT_DETAIL_MAX_CHARS) {
    const n = note('the event');
    return `${essential.slice(0, EVENT_DETAIL_MAX_CHARS - n.length - 1)}\n${n}`;
  }
  if (tail === null) return essential;
  const whole = `${essential}\n${tail}`;
  if (whole.length <= EVENT_DETAIL_MAX_CHARS) return whole;
  const n = note('the action');
  const room = EVENT_DETAIL_MAX_CHARS - essential.length - n.length - 2;
  return room > 0 ? `${essential}\n${tail.slice(0, room)}\n${n}` : `${essential}\n${n}`;
}

function gapOf(chainId: number, detail: string, mark: string): CoverageGap {
  return { chainId, reason: 'no-rpc', source: 'event-logs', detail, mark };
}

/**
 * Whether a stored position belongs to this address. One stored without an
 * address is taken only if it lies at or after this deployment's block.
 */
function positionIsFor(row: EventCursor, address: string, deployBlock: bigint | null): boolean {
  if (row.address) return row.address.toLowerCase() === address.toLowerCase();
  return deployBlock === null || row.nextBlock >= deployBlock;
}

interface DecodedLog {
  eventName?: string;
  args?: Record<string, unknown> | readonly unknown[];
  blockNumber: bigint | null;
  transactionHash: Hex | null;
  logIndex: number | null;
}

/**
 * Read and render the watched events on one chain.
 *
 * Never throws: a read that fails becomes the chain's one `event-logs`
 * coverage gap, which keeps the tick from reporting itself healthy, and
 * that contract's position does not move.
 */
export async function scanEvents(input: EventScanInput): Promise<EventScan> {
  const out: EventScan = { findings: [], scans: [], starts: [], gap: null, backlogBlocks: 0n };
  const failures: string[] = [];
  const marks: string[] = [];
  /** Built on the first timelock call this tick: most ticks have none. */
  let targets: GovernanceTarget[] | undefined;

  const present = WATCHED.filter((c) => input.addresses[c.id] !== undefined);
  if (present.length === 0) return out;

  let finalized: bigint;
  try {
    const block = await input.client.getBlock({ blockTag: 'finalized' });
    if (block.number === null) throw new Error('the finalized block has no number');
    finalized = block.number;
  } catch (err) {
    const failure = classify(err, `finalized block on chain ${input.chainId}`);
    out.gap = gapOf(
      input.chainId,
      `event alerts not read this tick — ${describeFailure(failure)}`,
      `finalized-block:${failure.kind}`,
    );
    return out;
  }

  const scheduled: { finding: number; id: Hex; base: string; action: string | null; tx: Hex }[] = [];

  for (const contract of present) {
    const address = input.addresses[contract.id]!;
    const row = input.cursors.get(contract.id);
    const stored = row && positionIsFor(row, address, input.deployBlock) ? row : undefined;
    const movedFrom =
      stored === undefined ? (row?.address ?? undefined) : (stored.previousAddress ?? undefined);
    const floor = input.deployBlock ?? 0n;
    const lookbackStart = finalized > input.initialLookback ? finalized - input.initialLookback : 0n;
    const from = stored?.nextBlock ?? (floor > lookbackStart ? floor : lookbackStart);
    if (from > finalized) continue; // nothing finalized past the position yet
    const to = from + input.logRange - 1n < finalized ? from + input.logRange - 1n : finalized;
    out.backlogBlocks += finalized - to;
    // Listed before the read: a refused first read must still fix the block,
    // or each retry would start later and the events between go unread.
    if (stored === undefined) out.starts.push({ contract: contract.id, address, nextBlock: from });

    const scan: ContractScan = { contract: contract.id, address, from, to, startNoticeKey: null, events: [] };

    let logs: DecodedLog[];
    try {
      const abiEvents = abiOf(contract).filter(
        (e): e is AbiEvent => e.type === 'event' && e.name in contract.events,
      );
      logs = (await input.client.getLogs({
        address,
        events: abiEvents,
        fromBlock: from,
        toBlock: to,
        strict: false,
      })) as unknown as DecodedLog[];
    } catch (err) {
      const failure = classify(err, `event logs of ${contract.id} on chain ${input.chainId}`);
      failures.push(`${contract.label}: ${describeFailure(failure)}`);
      marks.push(`${contract.id}:${failure.kind}`);
      continue;
    }

    if (stored === undefined || !stored.notified) {
      const notice = makeFinding({
        code: 'event-alert-start',
        once: true,
        variant: contract.id,
        severity: 'advisory',
        chainId: input.chainId,
        title: `${contract.label}: event alerts started`,
        identity: [contract.id, from.toString(), address.toLowerCase()],
        detail:
          (movedFrom && movedFrom.toLowerCase() !== address.toLowerCase()
            ? `The watched address changed (it was ${movedFrom}). `
            : '') +
          `First scan of ${contract.label} (${address}). Reading from block ${from}` +
          (input.deployBlock !== null && from === input.deployBlock
            ? ', the deploy block, so every event since deployment is covered.'
            : `, ${input.initialLookback} finalized blocks back. Events BEFORE block ${from} are NOT reported by this watcher; read them on chain if they matter.`),
      });
      scan.startNoticeKey = notice.key;
      out.findings.push(notice);
    }

    for (const log of logs) {
      const rule = log.eventName ? contract.events[log.eventName] : undefined;
      const tx = log.transactionHash ?? '0x';
      const logIndex = log.logIndex ?? -1;
      const block = log.blockNumber ?? from;
      const args = (log.args ?? {}) as Record<string, unknown>;
      const lines = (rule?.shape ?? []).map((s) => {
        const [name, type] = s.split(':') as [string, string];
        return `  ${name} = ${renderValue(name, type, args[name], input.labels, rule?.names?.[name])}`;
      });
      let action: string | null = null;
      if (contract.id === 'timelock' && TIMELOCK_CALL_EVENTS.has(log.eventName ?? '')) {
        targets ??= governanceTargets(input.labels);
        action = `action: ${callAction(args, targets) ?? '(could not be described: the call did not decode)'}`;
      }
      const base =
        `${contract.label} ${address}\n` +
        `event: ${log.eventName ?? 'UNDECODABLE (a watched topic whose data did not decode)'}\n` +
        lines.join('\n') +
        `\nblock ${block} · tx ${tx}`;
      const finding = makeFinding({
        code: 'event-alert',
        once: true,
        variant: `${contract.id}.${log.eventName ?? 'undecodable'}@${tx}#${logIndex}`,
        // The event's own position: one alert per event, and a repeat of
        // the same event is the same alert.
        identity: [tx, logIndex],
        // A log that did not decode pages: it is a watched topic, and the
        // operator cannot tell from here which one.
        severity: rule?.severity ?? 'critical',
        chainId: input.chainId,
        title: rule?.title ?? `${contract.label}: watched event did not decode`,
        detail: fitDetail(base, action, tx),
      });
      if (contract.id === 'timelock' && log.eventName === 'CallScheduled' && typeof args.id === 'string') {
        scheduled.push({ finding: out.findings.length, id: args.id as Hex, base, action, tx });
      }
      out.findings.push(finding);
      scan.events.push({ key: finding.key, block });
    }
    out.scans.push(scan);
  }

  // When each queued operation may execute, from the timelock itself. One
  // request for all of them; a failed read is SAID, never left blank.
  const timelock = input.addresses.timelock;
  if (scheduled.length > 0 && timelock) {
    // Every ready time first, then every lapse time, in the same order.
    let answers: (bigint | null)[] = [];
    try {
      const results = await input.client.multicall({
        contracts: TIMELOCK_VIEWS.flatMap((functionName) =>
          scheduled.map((s) => ({ address: timelock, abi: TIMELOCK_ABI, functionName, args: [s.id] as never })),
        ),
        allowFailure: true,
        multicallAddress: MULTICALL3,
        batchSize: 0,
      });
      answers = results.map((r) => (r.status === 'success' ? (r.result as bigint) : null));
    } catch {
      // Left UNKNOWN per operation; `readyText` says so in the alert.
    }
    scheduled.forEach((s, i) => {
      const f = out.findings[s.finding]!;
      out.findings[s.finding] = { ...f, detail: fitDetail(`${s.base}\n${readyText(answers[i] ?? null, answers[scheduled.length + i] ?? null)}`, s.action, s.tx) };
    });
  }

  if (failures.length > 0) {
    out.gap = gapOf(
      input.chainId,
      `event alerts not read this tick for: ${failures.join('; ')}`,
      marks.sort().join(','),
    );
  }
  return out;
}

/**
 * The first block of each contract read for the first time, stored once, so
 * a later attempt cannot start past it. Written on every run, manual ones
 * too; it moves no position already stored for the address.
 */
export function eventStartWrites(chainId: number, scan: EventScan, at: number): StoreOp[] {
  return scan.starts.map((s) => ({ kind: 'startEventCursor', chainId, ...s, at }));
}

/**
 * The position writes after delivery.
 *
 * Each scanned contract moves to the block of its EARLIEST undelivered
 * event, or past the scanned range when every event was delivered — so an
 * event whose alert did not reach the operator is read again next time,
 * and one that did is never sent twice.
 *
 * A first scan's start notice that was not delivered pins the position at
 * the scan's START and records the notice as owed (Codex #3301 r1 P1).
 * Writing nothing instead would let the next tick recompute the look-back
 * from a later finalized block and start past events this scan read but
 * could not deliver.
 */
export function eventCursorWrites(
  chainId: number,
  scan: EventScan,
  delivered: ReadonlySet<string>,
  at: number,
): StoreOp[] {
  const ops: StoreOp[] = [];
  for (const s of scan.scans) {
    const notified = s.startNoticeKey === null || delivered.has(s.startNoticeKey);
    const pending = s.events.filter((e) => !delivered.has(e.key)).map((e) => e.block);
    if (!notified) pending.push(s.from);
    const next = pending.length > 0 ? pending.reduce((a, b) => (b < a ? b : a)) : s.to + 1n;
    ops.push({ kind: 'setEventCursor', chainId, contract: s.contract, nextBlock: next, notified, address: s.address, at });
    // Records the position has now passed are never read again, so their
    // acknowledgements can go. Anything at or after the new position keeps
    // its record, whatever happens to the next read (Codex #3301 r3).
    const passed = s.events.filter((e) => e.block < next).map((e) => e.key);
    if (notified && s.startNoticeKey !== null) passed.push(s.startNoticeKey);
    if (passed.length > 0) ops.push({ kind: 'forgetAlerts', keys: passed });
  }
  return ops;
}
