/**
 * #2071 / #2074 — the protocol-wide settings the Protocol Console reports
 * beyond `getProtocolConfigBundle`, and the ONE reader both of its sources
 * use.
 *
 * Two places read these values: the indexer, which publishes them in its
 * `/config/:chainId` snapshot, and the connected app, which reads them from
 * the Diamond itself whenever that snapshot is missing, out of date or
 * incomplete. Both go through {@link readProtocolKnobGetters}, so the two
 * sources can never disagree about which getter backs which name.
 *
 * TWO KINDS OF GETTER, EACH NAMED SAFELY.
 *
 * - {@link PROTOCOL_KNOB_GETTERS}: a no-argument view that returns exactly
 *   one value, so the value is the getter's whole answer and there is no
 *   position inside a tuple to get wrong.
 * - {@link LABELLED_KNOB_GETTERS} (#2680): a no-argument view whose answer
 *   has several named parts (a tuple, or a list of structs). A part's name
 *   is only true of the code it was compiled from, so each one is read with
 *   the capture-time binding `getProtocolConfigBundle` carries (#2073): the
 *   Diamond loupe's host for the getter AT THE READ BLOCK must be the host
 *   the caller's deployment artifact records. When it is not, or cannot be
 *   shown, every part of that getter is reported as unreported rather than
 *   named by position.
 *
 * The package test pins every entry to its shape in the compiled ABI.
 *
 * SETTINGS AND RECORDED FACTS, NOT LIVE STATE. Each value here changes
 * only in a transaction that announces the change (or, for an `eventless`
 * entry, says it does not), so a snapshot of it is true as of the block it
 * was read at. Most are settings governance sets. A few are facts the
 * protocol records and that only an announced transaction moves, such as
 * when the auto-pause cooldown ends (#2843): a stored timestamp, compared
 * with the clock by whoever reads it. A value that moves with the clock
 * itself (the global pause, whose auto-pause window lapses without any
 * event) is not listed: a snapshot would keep reporting it after it had
 * changed.
 *
 * The ABI is a parameter rather than an import so this package keeps no
 * runtime dependency on `@vaipakam/contracts`; both callers pass the
 * Diamond ABI they already compile against.
 */
import {
  AbiDecodingZeroDataError,
  BaseError,
  ContractFunctionRevertedError,
  getAbiItem,
  toFunctionSelector,
  type Abi,
  type Address,
  type PublicClient,
} from 'viem';
import type { DeploymentFacets } from '@vaipakam/contracts/deployments';
import { MULTICALL3_ADDRESS } from './multicall.js';
import { describeShapeMismatch, readStaticReturn } from './staticReturn.js';

interface ProtocolKnobGetterBase {
  /** The name the value is published and displayed under. */
  readonly key: string;
  /** The Diamond view that answers it: no arguments, one output. */
  readonly getter: string;
  /** Codex #2815 r1 — every event emitted by a transaction that changes
   *  this value: its setters' events and, for a recorded fact (#2843), the
   *  event of the transaction that records it. The indexer refreshes its
   *  snapshot on exactly these (plus its own list of bundle setters), so a
   *  value added here cannot be published without naming what announces
   *  its change. The package test pins each name to an event the Diamond
   *  ABI declares. */
  readonly setterEvents: readonly string[];
}

/**
 * One published setting. Either every setter announces its change
 * (`setterEvents` names them), or at least one does not, and the entry says
 * so with `eventless`.
 *
 * `eventless` (Codex #2683 r3): some way of changing the value emits no
 * event, so nothing on chain says when it changed. A snapshot of it is
 * refreshed on the indexer's schedule as well as on any listed event, and
 * can show the previous value until then; every surface that shows a
 * snapshot of it says so. The contract-side fix (an event) is #2685.
 */
export type ProtocolKnobGetter =
  | (ProtocolKnobGetterBase & { readonly eventless?: undefined; readonly setterEvents: readonly [string, ...string[]] })
  | (ProtocolKnobGetterBase & { readonly eventless: true });

/**
 * The settings, by the name the console and `/config` use. Where the
 * reference doc renamed a storage slot and the getter kept its old name
 * (`pythCrossCheck*` versus `getPythNumeraire*`), the key follows the doc,
 * which is what a reader cross-checks against.
 */
export const PROTOCOL_KNOB_GETTERS = [
  // Risk
  { key: 'minHealthFactor', getter: 'getMinHealthFactor', setterEvents: ['MinHealthFactorSet'] },
  { key: 'maxSwapToRepaySlippageBps', getter: 'getMaxSwapToRepaySlippageBps', setterEvents: ['MaxSwapToRepaySlippageBpsSet'] },
  { key: 'rateModel', getter: 'getRateModel', setterEvents: ['RateModelSet'] },
  { key: 'rateModelMaxDeviationBps', getter: 'getRateModelMaxDeviationBps', setterEvents: ['RateModelBandSet'] },
  { key: 'rateModelRelativeDeviationBps', getter: 'getRateModelRelativeDeviationBps', setterEvents: ['RateModelBandSet'] },
  { key: 'rateModelMinDeviationBps', getter: 'getRateModelMinDeviationBps', setterEvents: ['RateModelBandSet'] },
  // #3272 part 2 — the price guard the Diamond reads every price from, and
  // the registry that names it. The Diamond records the registry once, with
  // the guard's numeraire. Which guard the registry names is the registry's
  // own delayed entry, announced by the registry contract rather than the
  // Diamond, so the snapshot cannot hear it change. The guard's settings are
  // read from the guard itself: see PRICE_GUARD_KNOB_GETTERS.
  { key: 'protocolRegistry', getter: 'getProtocolRegistry', setterEvents: ['ProtocolRegistrySet'] },
  { key: 'priceGuard', getter: 'getPriceGuard', setterEvents: ['ProtocolRegistrySet'], eventless: true },
  // Cross-chain reward reporting
  { key: 'rewardGraceSeconds', getter: 'getRewardGraceSeconds', setterEvents: ['RewardReporterConfigUpdated'] },
  // Periodic interest and the numeraire. The numeraire is the price guard's,
  // recorded with the registry (#3272 part 2); nothing changes it after.
  { key: 'periodicInterestEnabled', getter: 'getPeriodicInterestEnabled', setterEvents: ['PeriodicInterestEnabledSet'] },
  { key: 'numeraireSymbol', getter: 'getNumeraireSymbol', setterEvents: ['ProtocolRegistrySet'] },
  { key: 'minPrincipalForFinerCadence', getter: 'getMinPrincipalForFinerCadence', setterEvents: ['MinPrincipalForFinerCadenceSet'] },
  { key: 'preNotifyDays', getter: 'getPreNotifyDays', setterEvents: ['PreNotifyDaysSet'] },
  // Automation and pauses
  { key: 'autoRefinanceEnabled', getter: 'getAutoRefinanceEnabled', setterEvents: ['AutoRefinanceEnabledSet'] },
  { key: 'autoExtendEnabled', getter: 'getAutoExtendEnabled', setterEvents: ['AutoExtendEnabledSet'] },
  { key: 'keepersPaused', getter: 'keepersPaused', setterEvents: ['KeepersPausedSet'] },
  // #2843 — the gap after an auto-pause window that froze a live protocol
  // before the watcher may open the next one (the effective value: the
  // default when governance has set none).
  { key: 'autoPauseCooldownSeconds', getter: 'autoPauseCooldownSeconds', setterEvents: ['AutoPauseCooldownSet'] },
  // #2843 — a recorded fact, not a setting: when that cooldown ends (zero
  // while no window has ever frozen a live protocol). A window that freezes
  // one moves it (`AutoPaused`), and so does a new cooldown, which applies
  // to the one already running. Nothing else does: it is the stored end of
  // the last such window plus the cooldown, never a reading of the clock.
  {
    key: 'autoPauseAvailableAt',
    getter: 'autoPauseAvailableAt',
    setterEvents: ['AutoPaused', 'AutoPauseCooldownSet'],
  },
  { key: 'lenderIntentEnabled', getter: 'isLenderIntentEnabled', setterEvents: ['LenderIntentEnabledSet'] },
  // #2760 — the effective value: the default when governance has set none.
  { key: 'minIntentFillNumeraire', getter: 'getMinIntentFillNumeraire', setterEvents: ['MinIntentFillNumeraireSet'] },
  // #3242 — the offer-book bounds, each the effective value (the default
  // when governance has set none).
  { key: 'minOfferValueNumeraire', getter: 'getMinOfferValueNumeraire', setterEvents: ['MinOfferValueNumeraireSet'] },
  { key: 'maxOpenOffersPerWallet', getter: 'getMaxOpenOffersPerWallet', setterEvents: ['MaxOpenOffersPerWalletSet'] },
  // #3606 — the remaining switches the Console reports (RB-SWITCH), each
  // a single value with its own setter event.
  { key: 'riskAccessGateEnabled', getter: 'getRiskAccessGateEnabled', setterEvents: ['RiskAccessGateEnabledSet'] },
  { key: 'serviceCapacityEnabled', getter: 'isServiceCapacityEnabled', setterEvents: ['ServiceCapacityEnabledSet'] },
  { key: 'keeperRewardEnabled', getter: 'getKeeperRewardEnabled', setterEvents: ['KeeperRewardEnabledSet'] },
  { key: 'prepayListingEnabled', getter: 'getPrepayListingEnabled', setterEvents: ['PrepayListingEnabledSet'] },
  { key: 'prepayListingBufferBps', getter: 'getPrepayListingBufferBps', setterEvents: ['PrepayListingBufferBpsSet'] },
  // #4736 — whether a side's holder may allow anyone to run that side's
  // collection into the holder's own vault after repayment (VLT-036).
  { key: 'claimRunEnabled', getter: 'claimRunEnabled', setterEvents: ['ClaimRunEnabledSet'] },
  // #4537 — the basket-collateral switch (loans with 2-3 collateral
  // legs). Ships off; turned on by the admin through the timelock, off at
  // once by the pauser. Published so a reader can say whether a basket
  // offer may be posted now.
  { key: 'basketsEnabled', getter: 'basketsEnabled', setterEvents: ['BasketsEnabledSet'] },
  // #4829 (PRM-133) — the lowest liquidity tier an asset may have to be
  // named in a basket, 1 (thinnest) to 3 (deepest). Unset reads 3; the admin
  // widens it through the timelock, the admin or pauser narrows it at once.
  { key: 'basketLowestTier', getter: 'getBasketLowestTier', setterEvents: ['BasketLowestTierSet'] },
  // #3606 — rewards and recycling. `getRecycleConfig` answers the margin
  // alone (#1956 removed the older ETH-day schedule).
  { key: 'recycleMarginBps', getter: 'getRecycleConfig', setterEvents: ['RecycleMarginBpsSet'] },
  // Zero is the deploy default: no claim clock runs and nothing expires.
  { key: 'rewardClaimHorizonDays', getter: 'getRewardClaimHorizonDays', setterEvents: ['RewardClaimHorizonDaysSet'] },
  // The version of the zeroed-day lapse schedule a day finalized now would
  // keep (zero: none set). The window and gap of a version need the version
  // as an argument, so they are not published here.
  { key: 'lapseScheduleVersion', getter: 'getCurrentLapseScheduleVersion', setterEvents: ['LapseScheduleVersionSet'] },
  // Treasury. #3569 — the vault code's immutable TREASURY, read through the
  // vault beacon: it moves when the beacon's current version moves, which
  // the beacon (not the Diamond) announces, so it is eventless here.
  { key: 'treasury', getter: 'getTreasury', setterEvents: ['VaultBeaconSet'], eventless: true },
  // #2680 — the swap venues' factories that have a getter. (The 0x proxy
  // and the Uniswap V3 factory have none; the console says so.)
  { key: 'pancakeswapV3Factory', getter: 'getPancakeswapV3Factory', setterEvents: ['PancakeswapV3FactorySet'] },
  { key: 'sushiswapV3Factory', getter: 'getSushiswapV3Factory', setterEvents: ['SushiswapV3FactorySet'] },
] as const satisfies readonly ProtocolKnobGetter[];

/**
 * #3272 part 2 — the pricing settings. They live in the price guard the
 * Diamond names ({@link PROTOCOL_KNOB_GETTERS}' `priceGuard`), not in the
 * Diamond, so each is read from the guard, at the same block as the rest.
 * Every getter is a no-argument view with one output, so the value is the
 * getter's whole answer (the guard is not a Diamond, and there is no facet
 * to bind a part name to).
 *
 * The guard announces each change with its own `ConfigSet` event, from its
 * own address. The snapshot hears only the Diamond's events, so every entry
 * here is eventless from its point of view: refreshed on the indexer's
 * schedule, and the console says so on each row. A change to one of them
 * waits the guard's delay after it is proposed (zero on a test network), so
 * the pending window is longer than that schedule on a production chain.
 *
 * Where a setting kept its meaning when it moved off the Diamond, it keeps
 * the key the console and `/config` published it under.
 */
export const PRICE_GUARD_KNOB_GETTERS = [
  // The guard's own governance.
  { key: 'priceGuardOwner', getter: 'owner' },
  { key: 'priceGuardGuardian', getter: 'guardian' },
  { key: 'priceGuardDelaySeconds', getter: 'delay' },
  // The numeraire identity, fixed when the guard was built.
  { key: 'numeraireDenominator', getter: 'NUMERAIRE_DENOMINATOR' },
  { key: 'feedRegistryPrimaryKey', getter: 'PAD_DENOMINATOR' },
  { key: 'feedRegistryEthKey', getter: 'ETH_DENOMINATOR' },
  // The chain wiring.
  { key: 'feedRegistry', getter: 'feedRegistry' },
  { key: 'wethContract', getter: 'weth' },
  { key: 'ethNumeraireFeed', getter: 'ethNumeraireFeed' },
  { key: 'ethPadFeed', getter: 'ethPadFeed' },
  { key: 'padNumeraireRateFeed', getter: 'padNumeraireRateFeed' },
  { key: 'sequencerUptimeFeed', getter: 'sequencerFeed' },
  // The cross-checks.
  { key: 'pythOracle', getter: 'pythOracle' },
  { key: 'pythCrossCheckFeedId', getter: 'pythFeedId' },
  { key: 'pythMaxStalenessSeconds', getter: 'pythMaxStaleness' },
  { key: 'pythCrossCheckMaxDeviationBps', getter: 'pythMaxDeviationBps' },
  { key: 'pythConfidenceMaxBps', getter: 'pythConfidenceMaxBps' },
  { key: 'secondaryOracleMaxDeviationBps', getter: 'secondaryMaxDeviationBps' },
  { key: 'secondaryOracleMaxStalenessSeconds', getter: 'secondaryMaxStaleness' },
] as const satisfies readonly { readonly key: string; readonly getter: string }[];

/** The settings that can change without announcing it on chain where the
 *  snapshot listens (see {@link ProtocolKnobGetter}), the price guard's
 *  included. */
export const EVENTLESS_PROTOCOL_KNOBS: ReadonlySet<string> = new Set([
  ...PROTOCOL_KNOB_GETTERS.filter((k): boolean => 'eventless' in k && k.eventless === true).map((k) => k.key),
  ...PRICE_GUARD_KNOB_GETTERS.map((k) => k.key),
]);

/**
 * #2680 — a setting readable only as part of a multi-part answer.
 *
 * `host` is the deployment-artifact facet key of the facet that serves the
 * getter; the read binds the part names to that code (see the module note).
 */
export type LabelledKnobGetter =
  /** A tuple answer. `fields` maps each PUBLISHED output (by its ABI name)
   *  to the key it is published under. An output left out is not a setting
   *  and is never published; `notPublished` says why, so leaving it out is
   *  a decision on record rather than an oversight. */
  | {
      readonly kind: 'tuple';
      readonly getter: string;
      readonly host: keyof DeploymentFacets;
      readonly fields: Readonly<Record<string, string>>;
      readonly notPublished?: Readonly<Record<string, string>>;
      readonly setterEvents: readonly [string, ...string[]];
    }
  /** A single output that is a list of structs, published under `key` as
   *  a list of objects keyed by the struct's own field names. */
  | {
      readonly kind: 'structList';
      readonly getter: string;
      readonly host: keyof DeploymentFacets;
      readonly key: string;
      readonly setterEvents: readonly [string, ...string[]];
    }
  /** `getFeeLevels`: every fee with any announced rise. Published under
   *  `key` as one record for each part of each WAITING rise (fee, part, the
   *  figure in force, the announced one, and when it applies); an empty list
   *  means no rise waits. The figures in force are published by name
   *  elsewhere. */
  | {
      readonly kind: 'feeRises';
      readonly getter: string;
      readonly host: keyof DeploymentFacets;
      readonly key: string;
      readonly setterEvents: readonly [string, ...string[]];
    };

/** The events that change a fee figure, or the change waiting on it. A rise
 *  applies on its announced date and nothing is written on that day, so a
 *  reader that keeps a copy also asks {@link nextFeeRiseAt}. */
export const FEE_LEVEL_EVENTS = ['FeeLevelChanged', 'FeeRiseAnnounced', 'FeeRiseDropped'] as const;

/** The fees `getFeeLevels` reports, in the contract's own order
 *  (`LibFeeLevels.Fee`), each with the name of its parts. The enum's last
 *  member, an asset's own limit on the caller's reward, is per asset and is
 *  not in that list. */
export const FEE_LEVELS = [
  { fee: 'OpeningFee', parts: ['firstPeriodBps', 'firstPeriodDays', 'yearlyBps', 'yearlyLimitBps'] },
  { fee: 'InterestShare', parts: ['shareBps'] },
  { fee: 'HandlingFee', parts: ['feeBps'] },
  { fee: 'CallerReward', parts: ['baseBps', 'mostBps'] },
  { fee: 'FallbackSplit', parts: ['lenderBps', 'treasuryBps'] },
  { fee: 'MatchFee', parts: ['feeBps'] },
  { fee: 'NotificationFee', parts: ['vpfi'] },
  {
    fee: 'DiscountTable',
    parts: [
      'tier1DiscountBps',
      'tier2DiscountBps',
      'tier3DiscountBps',
      'tier4DiscountBps',
      'tier1Vpfi',
      'tier2Vpfi',
      'tier3Vpfi',
      'tier4Vpfi',
    ],
  },
  { fee: 'InvitedReduction', parts: ['reductionBps'] },
  { fee: 'FlashPlatformShare', parts: ['shareBps'] },
] as const satisfies readonly { readonly fee: string; readonly parts: readonly string[] }[];

export const LABELLED_KNOB_GETTERS = [
  // The loan figures beside the per-tier table: the least margin between a
  // cap and its line, the least cap, the lending limit, and how a
  // liquidation closes a loan opened now.
  {
    kind: 'tuple',
    getter: 'getLoanFigureSettings',
    host: 'loanFiguresFacet',
    fields: {
      capLineMarginBps: 'capLineMarginBps',
      leastCapBps: 'leastCapBps',
      lendingLimitX100: 'lendingLimitX100',
      closingLineBps: 'closingLineBps',
      closingTargetBps: 'closingTargetBps',
      verySmallDebt: 'verySmallDebt',
    },
    setterEvents: ['CapLimitsSet', 'LendingLimitSet', 'ClosingFiguresSet'],
  },
  // Each tier's liquidation line.
  {
    kind: 'tuple',
    getter: 'getTierLiquidationLtvBps',
    host: 'loanFiguresFacet',
    fields: {
      tier1: 'tier1LiquidationLtvBps',
      tier2: 'tier2LiquidationLtvBps',
      tier3: 'tier3LiquidationLtvBps',
    },
    setterEvents: ['TierLiquidationLtvBpsSet'],
  },
  // The per-tier liquidator discount, effective values.
  {
    kind: 'tuple',
    getter: 'getTierLiqDiscountBps',
    host: 'configFacet',
    fields: {
      tier1Bps: 'tier1LiqDiscountBps',
      tier2Bps: 'tier2LiqDiscountBps',
      tier3Bps: 'tier3LiqDiscountBps',
    },
    setterEvents: ['TierLiqDiscountBpsSet'],
  },
  // The notification fee per loan side, effective value. `feesAccrued` is a
  // running total of fees billed, not a setting: it moves on every bill.
  {
    kind: 'tuple',
    getter: 'getNotificationFeeConfig',
    host: 'configFacet',
    fields: { feeVpfi1e18: 'notificationFeeVpfi' },
    notPublished: { feesAccrued: 'a running total of fees billed, not a setting' },
    setterEvents: [...FEE_LEVEL_EVENTS],
  },
  // #4226 — the opening fee's settings, effective values (the defaults
  // when governance has set none): a loan up to `firstPeriodDays` pays the
  // first-period rate by the day; a longer one pays it plus `yearlyBps` a
  // year by the day after the first period, and never more than
  // `yearlyLimitBps` for each year of the term. Published so a reader can state
  // the fee for any term, not only the first-period rate.
  {
    kind: 'tuple',
    getter: 'getLoanInitiationFee',
    host: 'feeLevelsFacet',
    fields: {
      firstPeriodDays: 'lifFirstPeriodDays',
      yearlyBps: 'lifYearlyBps',
      yearlyLimitBps: 'lifYearlyLimitBps',
    },
    notPublished: {
      firstPeriodBps: 'the first-period rate, already published as the config bundle\'s loanInitiationFeeBps',
      maxFirstPeriodBps: 'a bound fixed in code, not a setting',
      minFirstPeriodDays: 'a bound fixed in code, not a setting',
      maxFirstPeriodDays: 'a bound fixed in code, not a setting',
      maxYearlyBps: 'a bound fixed in code, not a setting',
      maxYearlyLimitBps: 'a bound fixed in code, not a setting',
    },
    setterEvents: [...FEE_LEVEL_EVENTS],
  },
  // Every announced rise of a fee that has not applied yet, with its date.
  {
    kind: 'feeRises',
    getter: 'getFeeLevels',
    host: 'feeLevelsFacet',
    key: 'waitingFeeRises',
    setterEvents: [...FEE_LEVEL_EVENTS],
  },
  // #3606 — the full fee tariff. `enabled` is the switch AS IT ACTS: on
  // only while the stored switch is on AND this is the canonical VPFI chain,
  // so it moves with either setter.
  {
    kind: 'tuple',
    getter: 'getFeeEntitlementConfig',
    host: 'configFacet',
    fields: {
      enabled: 'feeEntitlementActive',
      kPerLifYear: 'tariffKPerLifYear',
      rewardHaircutBps: 'rewardHaircutBps',
    },
    setterEvents: ['FeeEntitlementEnabledSet', 'CanonicalVPFIChainSet', 'TariffKPerLifYearSet', 'RewardHaircutBpsSet'],
  },
  // #3606 — internal-match liquidation. `internalMatchIncentiveSet` says
  // whether governance set the per-leg incentive or the default applies.
  {
    kind: 'tuple',
    getter: 'getInternalMatchConfigBundle',
    host: 'configFacet',
    fields: {
      enabled: 'internalMatchEnabled',
      internalMatchIncentivePerLegBps: 'internalMatchIncentivePerLegBps',
      internalMatchIncentiveSet: 'internalMatchIncentiveSet',
    },
    setterEvents: ['InternalMatchEnabledSet', ...FEE_LEVEL_EVENTS],
  },
  // #3606 — the depth-tiered loan-to-value rule: its switch, the liquidity
  // probe's slippage, the TWAP guard, the trade sizes each tier is measured
  // at (in the PAD) and each tier's initial loan-to-value ceiling.
  {
    kind: 'tuple',
    getter: 'getDepthTierConfigBundle',
    host: 'configFacet',
    fields: {
      depthTieredLtvEnabled: 'depthTieredLtvEnabled',
      liquiditySlippageBps: 'liquiditySlippageBps',
      twapWindowSec: 'twapWindowSeconds',
      twapConsistencyBps: 'twapConsistencyBps',
      floorSizePad: 'liquidityFloorSizePad',
      tier1SizePad: 'liquidityTier1SizePad',
      tier2SizePad: 'liquidityTier2SizePad',
      tier3SizePad: 'liquidityTier3SizePad',
      tier1MaxInitLtvBps: 'tier1MaxInitLtvBps',
      tier2MaxInitLtvBps: 'tier2MaxInitLtvBps',
      tier3MaxInitLtvBps: 'tier3MaxInitLtvBps',
    },
    setterEvents: [
      'DepthTieredLtvEnabledSet',
      'LiquiditySlippageBpsSet',
      'TwapGuardSet',
      'LiquidityTierSizesSet',
      'TierMaxInitLtvBpsSet',
    ],
  },
  // #3606 — the cross-chain reward reporter.
  {
    kind: 'tuple',
    getter: 'getRewardReporterConfig',
    host: 'rewardReporterFacet',
    fields: {
      rewardMessenger: 'rewardMessenger',
      baseChainId: 'rewardBaseChainId',
      isCanonicalRewardChain: 'isCanonicalRewardChain',
    },
    notPublished: {
      localChainId: "this chain's own id (block.chainid), not a setting",
      rewardGraceSeconds: 'already published on its own as rewardGraceSeconds',
    },
    setterEvents: ['RewardReporterConfigUpdated'],
  },
  // The grace schedule a loan opened now gets. Each loan keeps the schedule
  // it opened with, so this is never a statement about an open loan. An
  // empty list means none is set and the built-in schedule applies.
  {
    kind: 'structList',
    getter: 'getGraceBuckets',
    host: 'configFacet',
    key: 'graceBuckets',
    setterEvents: ['GraceScheduleSet'],
  },
] as const satisfies readonly LabelledKnobGetter[];

/** Every key a labelled getter publishes. */
export const LABELLED_KNOB_KEYS: readonly string[] = LABELLED_KNOB_GETTERS.flatMap(
  (g): readonly string[] => (g.kind === 'tuple' ? Object.values(g.fields) : [g.key]),
);

/** Codex #2815 r1 — every event that announces a change to a published
 *  value. The indexer's snapshot refreshes on each of these. */
export const PROTOCOL_KNOB_SETTER_EVENTS: ReadonlySet<string> = new Set([
  ...PROTOCOL_KNOB_GETTERS.flatMap((k): readonly string[] => k.setterEvents),
  ...LABELLED_KNOB_GETTERS.flatMap((k): readonly string[] => k.setterEvents),
]);

type FieldKeys<G> = G extends { readonly fields: infer F } ? F[keyof F] : never;
type LabelledTupleKey = FieldKeys<(typeof LABELLED_KNOB_GETTERS)[number]>;
type LabelledListKey = Extract<(typeof LABELLED_KNOB_GETTERS)[number], { kind: 'structList' | 'feeRises' }>['key'];

/** Every published setting's name, as a type, so a consumer can prove at
 *  compile time that it declares each one. */
export type ProtocolKnobKey =
  | (typeof PROTOCOL_KNOB_GETTERS)[number]['key']
  | (typeof PRICE_GUARD_KNOB_GETTERS)[number]['key']
  | LabelledTupleKey
  | LabelledListKey;

/** A published value: integers as decimal strings (a `uint256` does not
 *  survive a JSON number), flags as booleans, addresses and 32-byte ids as
 *  their hex text. */
export type ProtocolKnobValue = string | boolean;

/** One struct of a published list (#2680), by its fields' own names. */
export type ProtocolKnobRecord = Record<string, ProtocolKnobValue>;

/** What a setting is published as: a value, or a list of structs. */
export type ProtocolKnobPublished = ProtocolKnobValue | ProtocolKnobRecord[];

export interface ProtocolKnobRead {
  /** Every setting the chain answered, by key. */
  values: Record<string, ProtocolKnobPublished>;
  /** Every listed setting the chain did NOT answer (a Diamond without that
   *  getter, a call that reverted, or, for a price-guard setting, a Diamond
   *  that names no guard). Stated, never left implicit: a key in neither
   *  list means the reader did not ask for it. */
  unreported: string[];
  /** #3921 — whether any setting went unreported because the request itself
   *  failed (the node or the transport), not because the chain answered with
   *  a revert or no code. `allowFailure` turns a failed request into failure
   *  results like any revert; a reader that must not record a passing outage
   *  as "not reported" (the settings history) retries on this instead. */
  transportFailed: boolean;
}

/** A failure result that is the chain's own answer (a revert, or no code at
 *  the address), as opposed to a request that never got one. */
function isChainAnswer(error: unknown): boolean {
  if (!(error instanceof BaseError)) return false;
  return (
    error.walk((e) => e instanceof ContractFunctionRevertedError || e instanceof AbiDecodingZeroDataError) !== null
  );
}

/** Whether any multicall result failed for a reason other than the chain's answer. */
export function anyTransportFailure(results: readonly { status: string; error?: unknown }[]): boolean {
  return results.some((r) => r.status === 'failure' && !isChainAnswer(r.error));
}

function toKnobValue(v: unknown): ProtocolKnobValue | null {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number' && Number.isSafeInteger(v)) return String(v);
  if (typeof v === 'string' && /^0x[0-9a-fA-F]*$/.test(v)) return v;
  return null;
}

/**
 * Read every listed setting in ONE `eth_call` (Multicall3 `aggregate3`,
 * failures allowed per call) at `blockNumber`, so all of them describe the
 * same block. A setting whose call fails is listed in `unreported`; a
 * failure of the batch itself (the RPC is down) throws, and the caller
 * decides what that means for its own source.
 *
 * #2680 — the same batch carries each labelled getter and the loupe's host
 * for it, so the binding is judged at the very block the parts were read
 * at. A labelled getter is published only when that host is the one
 * `facets` (the caller's deployment artifact) records for it; otherwise
 * every key it would publish is unreported.
 *
 * #3272 part 2 — the price guard's settings are a second batch, to the
 * guard the first batch's `getPriceGuard` named, at the same block.
 */
export async function readProtocolKnobGetters(opts: {
  client: PublicClient;
  diamond: Address;
  abi: Abi;
  /** The price guard's ABI (`PriceGuardABI`), for its settings. */
  guardAbi: Abi;
  blockNumber: bigint;
  /** The caller's deployment-artifact facet addresses, by facet key.
   *  `undefined` (no artifact for the chain) leaves every labelled getter
   *  unreported. */
  facets: DeploymentFacets | undefined;
}): Promise<ProtocolKnobRead> {
  const call = (functionName: string, args?: readonly unknown[]) => ({
    address: opts.diamond,
    abi: opts.abi,
    functionName,
    ...(args ? { args } : {}),
  });
  // A labelled getter this build's ABI does not carry cannot be bound or
  // decoded; it is asked nothing and reported unreported.
  const labelled = LABELLED_KNOB_GETTERS.map((g) => ({ g, selector: selectorOf(opts.abi, g.getter) }));
  const contracts = [
    ...PROTOCOL_KNOB_GETTERS.map((k) => call(k.getter)),
    ...labelled.flatMap(({ g, selector }) =>
      selector === null ? [] : [call('facetAddress', [selector]), call(g.getter)],
    ),
  ];
  const results = await opts.client.multicall({
    contracts,
    allowFailure: true,
    blockNumber: opts.blockNumber,
    multicallAddress: MULTICALL3_ADDRESS,
  });
  const values: Record<string, ProtocolKnobPublished> = {};
  const unreported: string[] = [];
  let transportFailed = anyTransportFailure(results as readonly { status: string; error?: unknown }[]);
  PROTOCOL_KNOB_GETTERS.forEach((k, i) => {
    const r = results[i];
    const v = r && r.status === 'success' ? toKnobValue(r.result) : null;
    if (v === null) unreported.push(k.key);
    else values[k.key] = v;
  });
  let at = PROTOCOL_KNOB_GETTERS.length;
  for (const { g, selector } of labelled) {
    let published: Record<string, ProtocolKnobPublished> | null = null;
    if (selector !== null) {
      const host = results[at];
      const answer = results[at + 1];
      at += 2;
      const expected = opts.facets?.[g.host];
      const bound =
        typeof expected === 'string' &&
        host?.status === 'success' &&
        typeof host.result === 'string' &&
        host.result.toLowerCase() === expected.toLowerCase();
      if (bound && answer?.status === 'success') published = publishLabelled(opts.abi, g, answer.result);
    }
    if (published === null) unreported.push(...labelledKeys(g));
    else Object.assign(values, published);
  }
  const guard = values.priceGuard;
  if (typeof guard === 'string' && /^0x[0-9a-fA-F]{40}$/.test(guard) && BigInt(guard) !== 0n) {
    const answers = await opts.client.multicall({
      contracts: PRICE_GUARD_KNOB_GETTERS.map((k) => ({
        address: guard as Address,
        abi: opts.guardAbi,
        functionName: k.getter,
      })),
      allowFailure: true,
      blockNumber: opts.blockNumber,
      multicallAddress: MULTICALL3_ADDRESS,
    });
    if (anyTransportFailure(answers as readonly { status: string; error?: unknown }[])) transportFailed = true;
    PRICE_GUARD_KNOB_GETTERS.forEach((k, i) => {
      const r = answers[i];
      const v = r && r.status === 'success' ? toKnobValue(r.result) : null;
      if (v === null) unreported.push(k.key);
      else values[k.key] = v;
    });
  } else {
    unreported.push(...PRICE_GUARD_KNOB_GETTERS.map((k) => k.key));
  }
  return { values, unreported, transportFailed };
}

function labelledKeys(g: LabelledKnobGetter): readonly string[] {
  return g.kind === 'tuple' ? Object.values(g.fields) : [g.key];
}

function selectorOf(abi: Abi, name: string): `0x${string}` | null {
  try {
    const item = getAbiItem({ abi, name });
    return item && item.type === 'function' ? toFunctionSelector(item) : null;
  } catch {
    return null;
  }
}

/**
 * A bound labelled answer as published values, or `null` when any part
 * cannot be published as its name says: the ABI names a part the registry
 * maps and the answer does not carry, or a part is of a kind this reader
 * does not publish. All or nothing, so a getter is never half-reported.
 */
function publishLabelled(
  abi: Abi,
  g: LabelledKnobGetter,
  answer: unknown,
): Record<string, ProtocolKnobPublished> | null {
  if (g.kind === 'tuple') {
    const names = abiOutputNames(abi, g.getter);
    if (names === null || !Array.isArray(answer) || answer.length !== names.length) return null;
    const out: Record<string, ProtocolKnobPublished> = {};
    for (const [abiName, key] of Object.entries(g.fields)) {
      const i = names.indexOf(abiName);
      const v = i < 0 ? null : toKnobValue(answer[i]);
      if (v === null) return null;
      out[key] = v;
    }
    return out;
  }
  if (g.kind === 'feeRises') {
    const rises = waitingFeeRises(answer);
    return rises === null ? null : { [g.key]: rises };
  }
  const fields = structListFieldNames(abi, g.getter);
  if (fields === null || !Array.isArray(answer)) return null;
  const list: ProtocolKnobRecord[] = [];
  for (const item of answer) {
    if (typeof item !== 'object' || item === null) return null;
    const record: ProtocolKnobRecord = {};
    for (const f of fields) {
      const v = toKnobValue((item as Record<string, unknown>)[f]);
      if (v === null) return null;
      record[f] = v;
    }
    list.push(record);
  }
  return { [g.key]: list };
}

/** `getFeeLevels`' answer as one record per part of each waiting rise, or
 *  `null` when it is not of the shape {@link FEE_LEVELS} describes (a fee or
 *  a part this build does not know), so a figure is never put under another
 *  fee's name. */
function waitingFeeRises(answer: unknown): ProtocolKnobRecord[] | null {
  if (!Array.isArray(answer) || answer.length !== FEE_LEVELS.length) return null;
  const out: ProtocolKnobRecord[] = [];
  for (const [i, { fee, parts }] of FEE_LEVELS.entries()) {
    const v = answer[i] as { fee?: unknown; inForce?: unknown; waiting?: unknown; effectiveAt?: unknown };
    const at = toKnobValue(v?.effectiveAt);
    if (Number(v?.fee) !== i || at === null || !Array.isArray(v.inForce) || !Array.isArray(v.waiting)) return null;
    if (v.inForce.length !== parts.length) return null;
    if (at === '0') continue;
    if (v.waiting.length !== parts.length) return null;
    for (const [p, part] of parts.entries()) {
      const inForce = toKnobValue(v.inForce[p]);
      const announced = toKnobValue(v.waiting[p]);
      if (inForce === null || announced === null) return null;
      out.push({ fee, part, inForce, announced, effectiveAt: at });
    }
  }
  return out;
}

/**
 * When the earliest announced fee rise in a stored copy of the settings
 * applies (unix seconds), or `null` when none waits or the copy does not
 * say. From that moment the copy's fee figures are out of date although no
 * event was emitted, so its keeper must read again and must not serve it as
 * current.
 */
export function nextFeeRiseAt(values: Readonly<Record<string, unknown>> | null | undefined): number | null {
  const rises = values?.waitingFeeRises;
  if (!Array.isArray(rises)) return null;
  const at = rises
    .map((x) => Number((x as { effectiveAt?: unknown } | null)?.effectiveAt))
    .filter((n) => Number.isSafeInteger(n) && n > 0);
  return at.length === 0 ? null : Math.min(...at);
}

/** The field names of a getter's single list-of-structs output, from the
 *  compiled ABI, or `null` when the getter is not of that shape. */
export function structListFieldNames(abi: Abi, functionName: string): readonly string[] | null {
  const entry = (abi as readonly unknown[]).find(
    (e): e is { type: string; name: string; outputs?: readonly { type?: string; components?: readonly { name?: string }[] }[] } =>
      typeof e === 'object' &&
      e !== null &&
      (e as { type?: string }).type === 'function' &&
      (e as { name?: string }).name === functionName,
  );
  const out = entry?.outputs;
  if (!out || out.length !== 1 || out[0].type !== 'tuple[]' || !out[0].components) return null;
  const names = out[0].components.map((c) => c.name ?? '');
  return names.length > 0 && names.every((n) => n.length > 0) ? names : null;
}

/**
 * Field names for a getter's return tuple, taken from the COMPILED ABI —
 * never hand-typed (a hand-typed positional tuple is how a parameter once
 * shifted under the wrong label). Null if the getter or any output name is
 * missing, which suppresses a labelled view rather than guessing at it.
 */
export function abiOutputNames(abi: Abi, functionName: string): readonly string[] | null {
  const entry = (abi as readonly unknown[]).find(
    (e): e is { type: string; name: string; outputs?: readonly { name?: string }[] } =>
      typeof e === 'object' &&
      e !== null &&
      (e as { type?: string }).type === 'function' &&
      (e as { name?: string }).name === functionName,
  );
  const outputs = entry?.outputs;
  if (!outputs || outputs.length === 0) return null;
  const names = outputs.map((o) => o.name ?? '');
  return names.every((n) => n.length > 0) ? names : null;
}

/** The deployment-artifact facet key that hosts each labelled getter; read
 *  by every caller of {@link abiDescribesGetterAt} so the indexer and the
 *  app look the host up under the same key. (`getMasterFlags` was the
 *  second entry until #2812 retired it with the range flags.) */
export const LABELLED_GETTER_HOST = {
  getProtocolConfigBundle: 'configFacet',
} as const;

/** A value of the config bundle as it is published: integers as decimal
 *  strings, flags as booleans, the fixed tier arrays as lists of those. */
export type ProtocolBundleValue = ProtocolKnobValue | ProtocolKnobValue[];

export type ProtocolBundleRead =
  | {
      kind: 'read';
      /** The bundle in output order, as published in `/config` `bundle`. */
      positional: ProtocolBundleValue[];
      /** The same values under this build's output names. Whether those
       *  names may be PUBLISHED is the separate host binding
       *  ({@link abiDescribesGetterAt}); a caller that cannot establish it
       *  withholds them. */
      values: Record<string, ProtocolBundleValue>;
    }
  /** Nothing was decoded, and why, in words. */
  | { kind: 'unreadable'; reason: string };

function toBundleValue(v: unknown): ProtocolBundleValue | null {
  if (Array.isArray(v)) {
    const items = v.map(toKnobValue);
    return items.every((x): x is ProtocolKnobValue => x !== null) ? items : null;
  }
  return toKnobValue(v);
}

/**
 * #2812 — THE read of `getProtocolConfigBundle`, for the indexer's snapshot
 * and for every chain read in the connected app.
 *
 * The answer is decoded only when its length is the one this build's ABI
 * describes ({@link readStaticReturn}). An answer of another length comes
 * from other code (a Diamond whose ConfigFacet predates or postdates this
 * build), and decoding it by position would put real numbers under the
 * wrong names, so it is reported as `unreadable` and its fields are unknown.
 * A revert or a transport failure throws.
 */
export async function readProtocolConfigBundle(opts: {
  client: PublicClient;
  diamond: Address;
  abi: Abi;
  blockNumber?: bigint;
}): Promise<ProtocolBundleRead> {
  const names = abiOutputNames(opts.abi, 'getProtocolConfigBundle');
  if (names === null) {
    return { kind: 'unreadable', reason: "this build's ABI names no output of getProtocolConfigBundle" };
  }
  const r = await readStaticReturn({
    client: opts.client,
    address: opts.diamond,
    abi: opts.abi,
    functionName: 'getProtocolConfigBundle',
    blockNumber: opts.blockNumber,
  });
  if (r.kind === 'shape-mismatch') {
    return { kind: 'unreadable', reason: describeShapeMismatch('getProtocolConfigBundle', r) };
  }
  const positional = r.outputs.map(toBundleValue);
  if (!positional.every((v): v is ProtocolBundleValue => v !== null)) {
    return { kind: 'unreadable', reason: 'getProtocolConfigBundle answered a value of a kind this reader does not publish' };
  }
  return { kind: 'read', positional, values: Object.fromEntries(names.map((n, i) => [n, positional[i]])) };
}

/**
 * #2073 / #2074 — whether `abi` describes the code that answered
 * `functionName` at `blockNumber`: the Diamond loupe's
 * `facetAddress(selector)` AT THAT BLOCK equals `expectedHost`, the host the
 * caller's deployment artifact records for the getter.
 *
 * Output NAMES are only true of the implementation they were compiled
 * from. An in-place facet refresh that reorders same-typed outputs keeps
 * the tuple's arity, so a length check alone would put a real value under
 * the wrong name. The artifact and the ABI ship together, and a facet
 * address cannot change its code, so a match ties the names to the code
 * that ran. Anything else (no expected host, a different host, a failed
 * loupe read) is "cannot establish", and the caller withholds the names.
 *
 * ONE rule for both readers of the labelled bundle: the indexer before it
 * stores names beside a captured tuple, and the connected app before it
 * labels a bundle it read from the chain itself.
 */
export async function abiDescribesGetterAt(opts: {
  client: PublicClient;
  diamond: Address;
  abi: Abi;
  functionName: string;
  /** The getter's host in the caller's deployment artifact. */
  expectedHost: string | undefined;
  blockNumber: bigint;
}): Promise<boolean> {
  if (!opts.expectedHost) return false;
  try {
    const item = getAbiItem({ abi: opts.abi, name: opts.functionName });
    if (!item || item.type !== 'function') return false;
    const host = (await opts.client.readContract({
      address: opts.diamond,
      abi: opts.abi,
      functionName: 'facetAddress',
      args: [toFunctionSelector(item)],
      blockNumber: opts.blockNumber,
    })) as string;
    return host.toLowerCase() === opts.expectedHost.toLowerCase();
  } catch {
    return false;
  }
}
