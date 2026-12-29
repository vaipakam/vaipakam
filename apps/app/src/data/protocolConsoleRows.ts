/**
 * #2071 — what the Protocol Console renders, as data.
 *
 * One list of sections and rows, so the page renders exactly these and the
 * coverage check (`protocolConsoleDocCoverage.ts`) can hold them against the
 * canonical knob reference. A row names its value by KEY, never by position
 * (the console's founding rule), and says how the value is written.
 */
import type { copy } from '../content/copy';
import type { ProtocolKnobValues } from './indexer';

type ConsoleCopy = (typeof copy)['protocolConsole'];
/** A `copy.protocolConsole` entry that is a plain string. */
export type ConsoleCopyKey = {
  [K in keyof ConsoleCopy]: ConsoleCopy[K] extends string ? K : never;
}[keyof ConsoleCopy];

export type RowFormat =
  /** Basis points, shown as a percent with the raw bps beside it. */
  | 'bps'
  /** A duration in seconds. */
  | 'seconds'
  /** A duration in seconds where zero means "unset, the documented
   *  default applies" (#2681); the row names that default. */
  | 'secondsOrDefault'
  /** A whole number of days. */
  | 'days'
  /** An on/off switch. */
  | 'flag'
  /** A pause switch: paused / running. */
  | 'pause'
  /** An address; the zero address reads as "not set". */
  | 'address'
  /** A 32-byte id; all zeros reads as "not set". */
  | 'bytes32'
  /** A short symbol packed into 32 bytes. */
  | 'symbol'
  /** An 18-decimal ratio (a health factor). */
  | 'wad'
  /** An 18-decimal amount in the protocol's numeraire. */
  | 'numeraireAmount'
  /** An 18-decimal VPFI amount. */
  | 'vpfiAmount'
  /** A health factor in basis points of the HF scale (10000 = 1.0). */
  | 'hfBps'
  /** A unix time from which something may happen (#2843): said as now
   *  once it has passed, as the time and how long until it otherwise. Zero
   *  means the row's own `zeroMeans`. */
  | 'notBefore'
  /** A whole number of things, shown as the number (#3242). */
  | 'count'
  /** #3606 — a yes or no fact (not an on/off switch). */
  | 'yesNo'
  /** #3606 — a trade size in the pricing anchor, PAD units times 1e6. */
  | 'padSize'
  /** A multiple in hundredths (500 = 5 times). */
  | 'timesX100';

/** The values with a row of their own; the tier table, the grace
 *  schedule and the waiting fee rises are lists, rendered on their own after the sections. */
export type ConsoleValueKey = Exclude<
  keyof ProtocolKnobValues,
  'tierThresholds' | 'tierDiscountBps' | 'graceBuckets' | 'waitingFeeRises'
>;

export interface ConsoleRow {
  key: ConsoleValueKey;
  label: ConsoleCopyKey;
  hint?: ConsoleCopyKey;
  format: RowFormat;
  /** For `secondsOrDefault`: the documented default that applies while the
   *  setting is unset, in seconds. */
  documentedDefaultSeconds?: number;
  /** What a zero value means on this row, in words, when it means more
   *  than "not set": for `notBefore` a zero time, for `address`,
   *  and `numeraireAmount` the zero value. */
  zeroMeans?: ConsoleCopyKey;
}

export interface ConsoleSection {
  id: string;
  heading: ConsoleCopyKey;
  rows: readonly ConsoleRow[];
}

/** Every section of value rows, in page order. The VPFI tier table is
 *  rendered on its own after these (two parallel arrays, keyed by tier). */
/**
 * Codex #2683 r3 — the day-close grace window that applies while governance
 * never set one. Source: the parameter reference
 * (`docs/ops/AdminConfigurableKnobsAndSwitches.md`, "Reward grace seconds":
 * "Default is 4 hours"). The app states it because the contract's getter
 * returns the raw zero instead of the window in force (#2681); once #2681
 * lands the getter answers the effective value and this constant goes.
 */
export const REWARD_GRACE_DOCUMENTED_DEFAULT_SECONDS = 4 * 3600;

/** One row of the loan-default grace schedule: loans shorter than
 *  `maxDurationDays` (0 marks the catch-all last row) get `graceSeconds`. */
export interface GraceScheduleRow {
  maxDurationDays: number;
  graceSeconds: number;
}

/**
 * #2680 — the grace schedule that applies while governance never set one.
 * Source: the parameter reference (`docs/ops/AdminConfigurableKnobsAndSwitches.md`,
 * "Loan-default grace buckets", "Default schedule"). The getter answers an
 * empty list in that case, not the schedule in force, so the page states the
 * documented one and marks it as the default. A test holds this against the
 * document's table.
 */
export const GRACE_DOCUMENTED_DEFAULT_SCHEDULE: readonly GraceScheduleRow[] = [
  { maxDurationDays: 7, graceSeconds: 3600 },
  { maxDurationDays: 30, graceSeconds: 86_400 },
  { maxDurationDays: 90, graceSeconds: 3 * 86_400 },
  { maxDurationDays: 180, graceSeconds: 7 * 86_400 },
  { maxDurationDays: 365, graceSeconds: 14 * 86_400 },
  { maxDurationDays: 0, graceSeconds: 30 * 86_400 },
];

/** The grace schedule a source published: `unset` for the empty list
 *  (the documented default applies), `null` when it is absent or not the
 *  shape the reader publishes, which the page shows as not reported. */
export function readGraceSchedule(v: unknown): readonly GraceScheduleRow[] | 'unset' | null {
  if (!Array.isArray(v)) return null;
  if (v.length === 0) return 'unset';
  const rows: GraceScheduleRow[] = [];
  for (const r of v as unknown[]) {
    if (typeof r !== 'object' || r === null) return null;
    const { maxDurationDays, graceSeconds } = r as Record<string, unknown>;
    if (typeof maxDurationDays !== 'string' || typeof graceSeconds !== 'string') return null;
    if (!/^\d+$/.test(maxDurationDays) || !/^\d+$/.test(graceSeconds)) return null;
    const d = Number(maxDurationDays);
    const g = Number(graceSeconds);
    if (!Number.isSafeInteger(d) || !Number.isSafeInteger(g)) return null;
    rows.push({ maxDurationDays: d, graceSeconds: g });
  }
  return rows;
}

export const CONSOLE_SECTIONS: readonly ConsoleSection[] = [
  {
    id: 'pc-fees',
    heading: 'feesHeading',
    rows: [
      { key: 'treasuryFeeBps', label: 'treasuryFee', hint: 'treasuryFeeHint', format: 'bps' },
      { key: 'loanInitiationFeeBps', label: 'loanInitiationFee', hint: 'loanInitiationFeeHint', format: 'bps' },
      // #4226 — the opening fee's other two settings, effective values.
      { key: 'lifFirstPeriodDays', label: 'lifFirstPeriod', hint: 'lifFirstPeriodHint', format: 'days' },
      { key: 'lifYearlyBps', label: 'lifYearlyRate', hint: 'lifYearlyRateHint', format: 'bps' },
      { key: 'lifYearlyLimitBps', label: 'lifYearlyLimit', hint: 'lifYearlyLimitHint', format: 'bps' },
      { key: 'liquidationHandlingFeeBps', label: 'liquidationHandlingFee', format: 'bps' },
      { key: 'lifMatcherFeeBps', label: 'matcherFee', hint: 'matcherFeeHint', format: 'bps' },
      { key: 'notificationFeeVpfi', label: 'notificationFee', hint: 'notificationFeeHint', format: 'vpfiAmount' },
    ],
  },
  {
    id: 'pc-risk',
    heading: 'riskHeading',
    rows: [
      { key: 'minHealthFactor', label: 'minHealthFactor', hint: 'minHealthFactorHint', format: 'wad' },
      { key: 'maxLiquidationSlippageBps', label: 'maxSlippage', format: 'bps' },
      { key: 'maxLiquidatorIncentiveBps', label: 'maxIncentive', format: 'bps' },
      { key: 'volatilityLtvThresholdBps', label: 'volatilityLtv', hint: 'volatilityLtvHint', format: 'bps' },
      { key: 'rentalBufferBps', label: 'rentalBuffer', format: 'bps' },
      { key: 'maxSwapToRepaySlippageBps', label: 'swapToRepaySlippage', format: 'bps' },
      { key: 'rateModel', label: 'rateModel', hint: 'rateModelHint', format: 'address' },
      { key: 'rateModelMaxDeviationBps', label: 'rateBandPointsCap', hint: 'rateBandHint', format: 'bps' },
      { key: 'rateModelRelativeDeviationBps', label: 'rateBandMarketShare', format: 'bps' },
      { key: 'rateModelMinDeviationBps', label: 'rateBandPointsFloor', format: 'bps' },
      // #3606
      { key: 'riskAccessGateEnabled', label: 'riskAccessGate', hint: 'riskAccessGateHint', format: 'flag' },
    ],
  },
  {
    // #3606 — the depth-tiered loan-to-value rule, from one bundle read.
    id: 'pc-depth',
    heading: 'depthHeading',
    rows: [
      { key: 'depthTieredLtvEnabled', label: 'depthTieredLtv', hint: 'depthTieredLtvHint', format: 'flag' },
      { key: 'liquiditySlippageBps', label: 'liquiditySlippage', hint: 'liquiditySlippageHint', format: 'bps' },
      { key: 'twapWindowSeconds', label: 'twapWindow', hint: 'twapWindowHint', format: 'seconds' },
      { key: 'twapConsistencyBps', label: 'twapConsistency', format: 'bps' },
      { key: 'liquidityFloorSizePad', label: 'liquidityFloorSize', hint: 'liquiditySizeHint', format: 'padSize' },
      { key: 'liquidityTier1SizePad', label: 'liquidityTier1Size', format: 'padSize' },
      { key: 'liquidityTier2SizePad', label: 'liquidityTier2Size', format: 'padSize' },
      { key: 'liquidityTier3SizePad', label: 'liquidityTier3Size', format: 'padSize' },
      { key: 'tier1MaxInitLtvBps', label: 'tier1MaxInitLtv', hint: 'tierMaxInitLtvHint', format: 'bps' },
      { key: 'tier2MaxInitLtvBps', label: 'tier2MaxInitLtv', format: 'bps' },
      { key: 'tier3MaxInitLtvBps', label: 'tier3MaxInitLtv', format: 'bps' },
      { key: 'tier1LiquidationLtvBps', label: 'tier1LiquidationLtv', hint: 'tierLiquidationLtvHint', format: 'bps' },
      { key: 'tier2LiquidationLtvBps', label: 'tier2LiquidationLtv', format: 'bps' },
      { key: 'tier3LiquidationLtvBps', label: 'tier3LiquidationLtv', format: 'bps' },
      { key: 'capLineMarginBps', label: 'capLineMargin', hint: 'capLineMarginHint', format: 'bps' },
      { key: 'leastCapBps', label: 'leastCap', hint: 'leastCapHint', format: 'bps' },
      { key: 'lendingLimitX100', label: 'lendingLimit', hint: 'lendingLimitHint', format: 'timesX100' },
    ],
  },
  {
    // How a liquidation ends a loan opened now, and the liquidator discount per liquidity tier, each read as one part of a
    // multi-part answer.
    id: 'pc-liquidation',
    heading: 'liquidationHeading',
    rows: [
      { key: 'closingLineBps', label: 'closingLine', hint: 'closingLineHint', format: 'hfBps' },
      { key: 'closingTargetBps', label: 'closingTarget', hint: 'closingTargetHint', format: 'hfBps' },
      { key: 'verySmallDebt', label: 'verySmallDebt', hint: 'verySmallDebtHint', format: 'numeraireAmount' },
      { key: 'tier1LiqDiscountBps', label: 'liqDiscountTier1', hint: 'liqDiscountHint', format: 'bps' },
      { key: 'tier2LiqDiscountBps', label: 'liqDiscountTier2', format: 'bps' },
      { key: 'tier3LiqDiscountBps', label: 'liqDiscountTier3', format: 'bps' },
      // #3606 — internal-match liquidation.
      { key: 'internalMatchEnabled', label: 'internalMatch', hint: 'internalMatchHint', format: 'flag' },
      { key: 'internalMatchIncentivePerLegBps', label: 'internalMatchFee', hint: 'internalMatchFeeHint', format: 'bps' },
      { key: 'internalMatchIncentiveSet', label: 'internalMatchFeeSet', format: 'yesNo' },
    ],
  },
  {
    id: 'pc-oracles',
    heading: 'oraclesHeading',
    rows: [
      // #3272 part 2 — every price comes from the price guard the Diamond
      // names; the rows below it are the guard's settings.
      { key: 'priceGuard', label: 'priceGuard', hint: 'priceGuardHint', format: 'address' },
      { key: 'priceGuardDelaySeconds', label: 'priceGuardDelay', hint: 'priceGuardDelayHint', format: 'seconds' },
      { key: 'priceGuardOwner', label: 'priceGuardOwner', hint: 'priceGuardOwnerHint', format: 'address' },
      { key: 'priceGuardGuardian', label: 'priceGuardGuardian', hint: 'priceGuardGuardianHint', format: 'address' },
      { key: 'protocolRegistry', label: 'protocolRegistry', hint: 'protocolRegistryHint', format: 'address' },
      { key: 'secondaryOracleMaxDeviationBps', label: 'secondaryOracleMaxDeviation', format: 'bps' },
      { key: 'secondaryOracleMaxStalenessSeconds', label: 'secondaryOracleMaxStaleness', format: 'seconds' },
      { key: 'pythOracle', label: 'pythOracle', hint: 'pythOracleHint', format: 'address' },
      { key: 'pythCrossCheckFeedId', label: 'pythFeedId', hint: 'pythFeedIdHint', format: 'bytes32' },
      { key: 'pythMaxStalenessSeconds', label: 'pythMaxStaleness', format: 'seconds' },
      { key: 'pythCrossCheckMaxDeviationBps', label: 'pythMaxDeviation', format: 'bps' },
      { key: 'pythConfidenceMaxBps', label: 'pythConfidenceMax', format: 'bps' },
      { key: 'sequencerUptimeFeed', label: 'sequencerUptimeFeed', hint: 'sequencerUptimeFeedHint', format: 'address' },
      // #2680 — the registry and the keys the oracle asks it under.
      { key: 'feedRegistry', label: 'feedRegistry', hint: 'feedRegistryHint', format: 'address' },
      { key: 'feedRegistryPrimaryKey', label: 'feedRegistryPrimaryKey', hint: 'feedRegistryPrimaryKeyHint', format: 'address' },
      { key: 'feedRegistryEthKey', label: 'feedRegistryEthKey', hint: 'feedRegistryEthKeyHint', format: 'address' },
      { key: 'wethContract', label: 'wethContract', hint: 'wethContractHint', format: 'address' },
    ],
  },
  {
    id: 'pc-limits',
    heading: 'limitsHeading',
    rows: [
      { key: 'autoPauseDurationSeconds', label: 'autoPause', format: 'seconds' },
      // #2843 — the cooldown between windows (#2744) and when the one
      // running ends, beside the window's own length.
      { key: 'autoPauseCooldownSeconds', label: 'autoPauseCooldown', hint: 'autoPauseCooldownHint', format: 'seconds' },
      {
        key: 'autoPauseAvailableAt',
        label: 'autoPauseAvailableAt',
        hint: 'autoPauseAvailableAtHint',
        format: 'notBefore',
        zeroMeans: 'autoPauseNeverFroze',
      },
      { key: 'maxOfferDurationDays', label: 'maxOfferDuration', format: 'days' },
      // #3242 — the offer-book bounds.
      { key: 'minOfferValueNumeraire', label: 'minOfferValue', hint: 'minOfferValueHint', format: 'numeraireAmount' },
      { key: 'maxOpenOffersPerWallet', label: 'maxOpenOffers', hint: 'maxOpenOffersHint', format: 'count' },
    ],
  },
  {
    id: 'pc-flags',
    heading: 'flagsHeading',
    rows: [
      // The matching kill-switch. The two range flags that sat beside it
      // were retired in #2812: ranged offers are always on.
      { key: 'partialFillEnabled', label: 'partialFill', hint: 'partialFillHint', format: 'flag' },
    ],
  },
  {
    id: 'pc-periodic',
    heading: 'periodicHeading',
    rows: [
      { key: 'periodicInterestEnabled', label: 'periodicInterest', format: 'flag' },
      { key: 'minPrincipalForFinerCadence', label: 'finerCadenceMinPrincipal', hint: 'finerCadenceMinPrincipalHint', format: 'numeraireAmount' },
      { key: 'preNotifyDays', label: 'preNotifyDays', hint: 'preNotifyDaysHint', format: 'days' },
    ],
  },
  {
    // #2680 — the reference currency moved here from the periodic section,
    // beside the pricing anchor it is converted from.
    id: 'pc-numeraire',
    heading: 'numeraireHeading',
    rows: [
      { key: 'numeraireSymbol', label: 'numeraire', hint: 'numeraireHint', format: 'symbol' },
      { key: 'numeraireDenominator', label: 'numeraireDenominator', hint: 'numeraireDenominatorHint', format: 'address' },
      { key: 'ethNumeraireFeed', label: 'numeraireFeed', hint: 'numeraireFeedHint', format: 'address' },
      { key: 'ethPadFeed', label: 'padEthFeed', hint: 'padEthFeedHint', format: 'address' },
      { key: 'padNumeraireRateFeed', label: 'padRateFeed', hint: 'padRateFeedHint', format: 'address' },
    ],
  },
  {
    id: 'pc-automation',
    heading: 'automationHeading',
    rows: [
      // Codex #2683 r4 — each switch states its scope, because none of
      // them stops everything its name suggests.
      { key: 'lenderIntentEnabled', label: 'lenderIntentFills', hint: 'lenderIntentFillsHint', format: 'flag' },
      { key: 'minIntentFillNumeraire', label: 'minIntentFill', hint: 'minIntentFillHint', format: 'numeraireAmount' },
      { key: 'autoRefinanceEnabled', label: 'autoRefinance', hint: 'autoRefinanceHint', format: 'flag' },
      { key: 'autoExtendEnabled', label: 'autoExtend', hint: 'autoExtendHint', format: 'flag' },
      { key: 'keepersPaused', label: 'keepers', hint: 'keepersHint', format: 'pause' },
      // #3606
      { key: 'keeperRewardEnabled', label: 'keeperReward', hint: 'keeperRewardHint', format: 'flag' },
      { key: 'serviceCapacityEnabled', label: 'serviceCapacity', hint: 'serviceCapacityHint', format: 'flag' },
      { key: 'prepayListingEnabled', label: 'prepayListing', hint: 'prepayListingHint', format: 'flag' },
      {
        key: 'prepayListingBufferBps',
        label: 'prepayListingBuffer',
        hint: 'prepayListingBufferHint',
        format: 'bps',
        zeroMeans: 'prepayListingBufferUnset',
      },
      // #4736
      { key: 'claimRunEnabled', label: 'claimRun', hint: 'claimRunHint', format: 'flag' },
      // #4537 — the basket-collateral switch.
      { key: 'basketsEnabled', label: 'baskets', hint: 'basketsHint', format: 'flag' },
      // #4829 — the lowest liquidity tier a basket asset may have, 1-3.
      { key: 'basketLowestTier', label: 'basketLowestTier', hint: 'basketLowestTierHint', format: 'count' },
    ],
  },
  {
    // #3606 — the VPFI fee tariff and the rewards settings with a single protocol-wide value.
    id: 'pc-rewards',
    heading: 'rewardsHeading',
    rows: [
      { key: 'feeEntitlementActive', label: 'fullTariff', hint: 'fullTariffHint', format: 'flag' },
      { key: 'tariffKPerLifYear', label: 'tariffK', hint: 'tariffKHint', format: 'wad' },
      { key: 'rewardHaircutBps', label: 'rewardHaircut', format: 'bps' },
      { key: 'recycleMarginBps', label: 'recycleMargin', format: 'bps' },
      {
        key: 'rewardClaimHorizonDays',
        label: 'claimHorizon',
        hint: 'claimHorizonHint',
        format: 'days',
        zeroMeans: 'claimHorizonOff',
      },
      {
        key: 'lapseScheduleVersion',
        label: 'lapseScheduleVersion',
        hint: 'lapseScheduleVersionHint',
        format: 'count',
        zeroMeans: 'lapseScheduleNone',
      },
    ],
  },
  {
    id: 'pc-crosschain',
    heading: 'crossChainHeading',
    rows: [
      {
        key: 'rewardGraceSeconds',
        label: 'rewardGrace',
        hint: 'rewardGraceHint',
        format: 'secondsOrDefault',
        documentedDefaultSeconds: REWARD_GRACE_DOCUMENTED_DEFAULT_SECONDS,
      },
      // #3606 — the cross-chain reward reporter.
      { key: 'rewardMessenger', label: 'rewardMessenger', hint: 'rewardMessengerHint', format: 'address' },
      { key: 'rewardBaseChainId', label: 'rewardBaseChain', format: 'count' },
      { key: 'isCanonicalRewardChain', label: 'canonicalRewardChain', format: 'yesNo' },
    ],
  },
  {
    // #2680 — the swap venues with a protocol-wide switch. The 0x proxy and
    // the Uniswap V3 factory have no read, so they are not here.
    id: 'pc-venues',
    heading: 'venuesHeading',
    rows: [
      { key: 'pancakeswapV3Factory', label: 'pancakeswapV3Factory', format: 'address', zeroMeans: 'venueOff' },
      { key: 'sushiswapV3Factory', label: 'sushiswapV3Factory', format: 'address', zeroMeans: 'venueOff' },
    ],
  },
  {
    id: 'pc-treasury',
    heading: 'treasuryHeading',
    rows: [{ key: 'treasury', label: 'treasuryAddress', format: 'address' }],
  },
];

/** Every value key the page renders, the tier table and the grace
 *  schedule included. */
export const RENDERED_KEYS: ReadonlySet<keyof ProtocolKnobValues> = new Set<keyof ProtocolKnobValues>([
  ...CONSOLE_SECTIONS.flatMap((s) => s.rows.map((r) => r.key)),
  'tierThresholds',
  'tierDiscountBps',
  'graceBuckets',
  'waitingFeeRises',
]);

/**
 * #2843 — a `notBefore` value against the reader's clock. The time is what
 * the source recorded; only whether it has passed is judged here, so the
 * page always shows the time beside the verdict and the verdict can be
 * checked. `unreadable` is a value that is not a whole number of seconds a
 * date can carry, which the page shows raw rather than as a date.
 */
export type NotBeforeReading =
  | { kind: 'none' }
  | { kind: 'passed'; at: number }
  | { kind: 'ahead'; at: number; inSec: number }
  | { kind: 'unreadable' };

/** Far enough for any timestamp a `Date` can represent (8.64e15 ms). */
const MAX_DATE_SEC = 8_640_000_000_000;

export function readNotBefore(value: string, nowSec: number): NotBeforeReading {
  if (!/^\d+$/.test(value)) return { kind: 'unreadable' };
  const at = Number(value);
  if (!Number.isSafeInteger(at) || at > MAX_DATE_SEC) return { kind: 'unreadable' };
  if (at === 0) return { kind: 'none' };
  return at <= nowSec ? { kind: 'passed', at } : { kind: 'ahead', at, inSec: at - nowSec };
}

/** One figure of an announced fee rise, with both values written out. */
export interface FeeRiseRow {
  id: string;
  label: ConsoleCopyKey;
  format: 'bps' | 'days' | 'vpfiAmount';
  inForce: string;
  announced: string;
  effectiveAt: number;
}

const FEE_RISE_PARTS: Readonly<Record<string, Pick<FeeRiseRow, 'label' | 'format'>>> = {
  'OpeningFee.firstPeriodBps': { label: 'loanInitiationFee', format: 'bps' },
  'OpeningFee.firstPeriodDays': { label: 'lifFirstPeriod', format: 'days' },
  'OpeningFee.yearlyBps': { label: 'lifYearlyRate', format: 'bps' },
  'OpeningFee.yearlyLimitBps': { label: 'lifYearlyLimit', format: 'bps' },
  'InterestShare.shareBps': { label: 'treasuryFee', format: 'bps' },
  'HandlingFee.feeBps': { label: 'liquidationHandlingFee', format: 'bps' },
  'CallerReward.baseBps': { label: 'feeRiseRewardBase', format: 'bps' },
  'CallerReward.mostBps': { label: 'maxIncentive', format: 'bps' },
  'FallbackSplit.lenderBps': { label: 'feeRiseInKindLender', format: 'bps' },
  'FallbackSplit.treasuryBps': { label: 'feeRiseInKindPlatform', format: 'bps' },
  'MatchFee.feeBps': { label: 'internalMatchFee', format: 'bps' },
  'NotificationFee.vpfi': { label: 'notificationFee', format: 'vpfiAmount' },
  'DiscountTable.tier1DiscountBps': { label: 'feeRiseTier1Discount', format: 'bps' },
  'DiscountTable.tier2DiscountBps': { label: 'feeRiseTier2Discount', format: 'bps' },
  'DiscountTable.tier3DiscountBps': { label: 'feeRiseTier3Discount', format: 'bps' },
  'DiscountTable.tier4DiscountBps': { label: 'feeRiseTier4Discount', format: 'bps' },
  'DiscountTable.tier1Vpfi': { label: 'feeRiseTier1Holding', format: 'vpfiAmount' },
  'DiscountTable.tier2Vpfi': { label: 'feeRiseTier2Holding', format: 'vpfiAmount' },
  'DiscountTable.tier3Vpfi': { label: 'feeRiseTier3Holding', format: 'vpfiAmount' },
  'DiscountTable.tier4Vpfi': { label: 'feeRiseTier4Holding', format: 'vpfiAmount' },
  'InvitedReduction.reductionBps': { label: 'feeRiseInvitedReduction', format: 'bps' },
  'FlashPlatformShare.shareBps': { label: 'feeRiseFlashShare', format: 'bps' },
};

/** The figures the announced rises change, leaving out those a rise keeps as
 *  they are; empty when none waits, `null` when the source did not report
 *  the list or sent a fee this page has no name for. */
export function readFeeRises(v: unknown): readonly FeeRiseRow[] | null {
  if (!Array.isArray(v)) return null;
  const rows: FeeRiseRow[] = [];
  for (const r of v as unknown[]) {
    if (typeof r !== 'object' || r === null) return null;
    const { fee, part, inForce, announced, effectiveAt } = r as Record<string, unknown>;
    if ([fee, part, inForce, announced, effectiveAt].some((x) => typeof x !== 'string')) return null;
    if (![inForce, announced, effectiveAt].every((x) => /^\d+$/.test(x as string))) return null;
    const id = `${String(fee)}.${String(part)}`;
    const named = Object.hasOwn(FEE_RISE_PARTS, id) ? FEE_RISE_PARTS[id] : undefined;
    const at = Number(effectiveAt);
    if (named === undefined || !Number.isSafeInteger(at)) return null;
    if (inForce === announced) continue;
    rows.push({ id, ...named, inForce: inForce as string, announced: announced as string, effectiveAt: at });
  }
  return rows;
}
