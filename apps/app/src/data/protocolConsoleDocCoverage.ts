/**
 * #2071 — the Protocol Console held against the canonical knob reference,
 * `docs/ops/AdminConfigurableKnobsAndSwitches.md`.
 *
 * Every `###` setting in that document appears here exactly once: either
 * with the console values that report it, or with the reason the console
 * does not. `protocolConsoleDocCoverage.test.ts` fails when a heading is
 * added to the document without an entry, when an entry names a heading the
 * document no longer has, or when a rendered value is claimed by no entry.
 * So the next setting governance gains cannot go missing from this page
 * without someone writing down why.
 */
import type { ProtocolKnobValues } from './indexer';

export type NotShownReason =
  /** One value per asset, feed, venue or chain, not one protocol-wide
   *  value; it belongs on the surface for that asset or chain. */
  | 'per-asset-or-chain'
  /** A compile-time constant, not a governance setting. */
  | 'compile-time'
  /** Part of the VPFI rewards and recycling system, whose own surfaces
   *  report it. */
  | 'rewards-and-recycling'
  /** A switch for the industrial fork that stays off on this deploy, or a
   *  configuration this deploy does not present on public pages. */
  | 'not-on-retail'
  /** The contract exposes no read for it. */
  | 'no-getter'
  /** An explanatory section of the document, not a setting. */
  | 'explanatory'
  /** The contract reports it, but this page does not read it yet: a stated
   *  gap, not a reason it is left out for good. */
  | 'not-read-yet';

export type DocCoverage =
  | {
      shown: readonly (keyof ProtocolKnobValues)[];
      /** Codex #2683 r5 — a heading that documents several settings names
       *  each one it does NOT show here, with the reason, so showing one of
       *  them cannot pass for covering the whole heading. */
      alsoNotShown?: Readonly<Record<string, NotShownReason>>;
    }
  | { notShown: NotShownReason };

/** Keyed by the heading text exactly as the document writes it, after `### `. */
export const DOC_COVERAGE: Readonly<Record<string, DocCoverage>> = {
  // The rule itself is explained; what it leaves waiting is listed.
  'When a fee change applies': { shown: ['waitingFeeRises'] },
  'Treasury fee on lender interest': { shown: ['treasuryFeeBps'] },
  'Loan-initiation fee': { shown: ['loanInitiationFeeBps', 'lifFirstPeriodDays', 'lifYearlyBps', 'lifYearlyLimitBps'] },
  // #4226 — the opening fee's slices, each a rate of the fee the borrower
  // is charged. Only the matcher's rate is read here today; the others are
  // reported by `FeeLevelsFacet.getFeeSettings`, which this page does not
  // read yet.
  'Slices of the opening fee (#4226)': {
    shown: ['lifMatcherFeeBps'],
    alsoNotShown: {
      integratorDefaultRate: 'not-read-yet',
      referralRates: 'not-read-yet',
      referralPeriodDays: 'not-read-yet',
      treasuryFeeSplit: 'not-read-yet',
    },
  },
  'VPFI tier discount thresholds + tier discount BPS': { shown: ['tierThresholds', 'tierDiscountBps'] },
  "Handling fee and caller's reward of a forced sale; the most slippage": {
    shown: ['liquidationHandlingFeeBps', 'maxLiquidationSlippageBps', 'maxLiquidatorIncentiveBps'],
    alsoNotShown: { callerRewardBaseBps: 'not-read-yet', assetRewardCapBps: 'per-asset-or-chain' },
  },
  'How a liquidation ends a loan: part sale or full close': {
    shown: ['closingLineBps', 'closingTargetBps', 'verySmallDebt'],
  },
  'Liquidation lines, starting caps and the lending limit': {
    shown: [
      'tier1LiquidationLtvBps',
      'tier2LiquidationLtvBps',
      'tier3LiquidationLtvBps',
      'capLineMarginBps',
      'leastCapBps',
      'lendingLimitX100',
    ],
    alsoNotShown: { tierLtvCeilings: 'not-read-yet', tierLtvHaircut: 'not-read-yet' },
  },
  'Loan-admission HF floor (#394)': { shown: ['minHealthFactor'] },
  'Quote-time interest-rate model (#400)': { shown: ['rateModel', 'rateModelMaxDeviationBps', 'rateModelRelativeDeviationBps', 'rateModelMinDeviationBps'] },
  'Swap-to-Repay max slippage (T-090)': { shown: ['maxSwapToRepaySlippageBps'] },
  'Risk config — volatility-LTV threshold + rental buffer': {
    shown: ['volatilityLtvThresholdBps', 'rentalBufferBps'],
  },
  'Loan-default grace buckets': { shown: ['graceBuckets'] },
  'Per-asset risk parameters': { notShown: 'per-asset-or-chain' },
  'Notification fee (per loan-side)': { shown: ['notificationFeeVpfi'] },
  'Max offer duration days': { shown: ['maxOfferDurationDays'] },
  'Auto-pause duration seconds': { shown: ['autoPauseDurationSeconds'] },
  // #2843 — the heading also documents `autoPauseAvailableAt()`.
  'Auto-pause cooldown seconds': { shown: ['autoPauseCooldownSeconds', 'autoPauseAvailableAt'] },
  // #3272 part 2 — the price guard, and the registry that names it.
  'Price guard address, owner, guardian and delay': {
    shown: ['priceGuard', 'protocolRegistry', 'priceGuardOwner', 'priceGuardGuardian', 'priceGuardDelaySeconds'],
  },
  'Secondary-oracle max deviation BPS': { shown: ['secondaryOracleMaxDeviationBps'] },
  'Secondary-oracle max staleness seconds': { shown: ['secondaryOracleMaxStalenessSeconds'] },
  'Pyth oracle address': { shown: ['pythOracle'] },
  'Pyth cross-check feed id (pythCrossCheckFeedId)': { shown: ['pythCrossCheckFeedId'] },
  'Pyth max staleness seconds': { shown: ['pythMaxStalenessSeconds'] },
  'Pyth cross-check max deviation BPS (pythCrossCheckMaxDeviationBps)': {
    shown: ['pythCrossCheckMaxDeviationBps'],
  },
  'Pyth confidence max BPS': { shown: ['pythConfidenceMaxBps'] },
  'Per-asset Chainlink feed override': { notShown: 'per-asset-or-chain' },
  'Stable-token feed override': { notShown: 'per-asset-or-chain' },
  'Sequencer uptime feed': { shown: ['sequencerUptimeFeed'] },
  // #3272 part 2 — the three registry keys are the price guard's fixed
  // identity; the Uniswap V3 factory is the one Diamond setting here.
  'Feed registry / numeraire, anchor and ETH keys / WETH / ETH-numeraire feed / Uniswap V3 factory': {
    shown: [
      'feedRegistry',
      'numeraireDenominator',
      'feedRegistryPrimaryKey',
      'feedRegistryEthKey',
      'wethContract',
      'ethNumeraireFeed',
    ],
    alsoNotShown: { uniswapV3Factory: 'no-getter' },
  },
  'Reward grace seconds': { shown: ['rewardGraceSeconds'] },
  'Reward messenger / base chain id / canonical reward chain flag': {
    shown: ['rewardMessenger', 'rewardBaseChainId', 'isCanonicalRewardChain'],
  },
  'Interaction-rewards launch timestamp': { notShown: 'rewards-and-recycling' },
  'Interaction-rewards cap (VPFI per ETH)': { notShown: 'rewards-and-recycling' },
  'Spend-gated perk configuration (`perkPriceVpfi`, `perkDurationSeconds`)': {
    notShown: 'rewards-and-recycling',
  },
  'Per-chain keeper allocation (`chainKeeperAllocateBps`)': { notShown: 'rewards-and-recycling' },
  'Per-chain daily attribution ceiling (`chainDailyAttributionCap`)': { notShown: 'rewards-and-recycling' },
  'Platform recycling margin (`recycleMarginBps`)': { shown: ['recycleMarginBps'] },
  'Absorption tariff coefficient (`tariffKPerLifYear`)': { shown: ['tariffKPerLifYear'] },
  // #3606 — shown as it acts (the switch AND the canonical VPFI chain).
  'Full VPFI tariff kill switch (`feeEntitlementEnabled`)': { shown: ['feeEntitlementActive'] },
  'Loan-side reward-cap haircut (`rewardHaircutBps`)': { shown: ['rewardHaircutBps'] },
  'Per-user daily share cap (`userSideShareCapBps`)': { notShown: 'rewards-and-recycling' },
  'Allocation-register keeper weight (`recycleRegisterKeeperBps`)': { notShown: 'rewards-and-recycling' },
  'Reward claim horizon (`rewardClaimHorizonDays`)': { shown: ['rewardClaimHorizonDays'] },
  'Per-chain surplus flag multiple (`recycleSurplusMultiple`)': { notShown: 'rewards-and-recycling' },
  'Governor commitment arming (`governorCommitArmedFromDay`)': { notShown: 'rewards-and-recycling' },
  'Expected source chain ids (`expectedSourceChainIds`)': { notShown: 'rewards-and-recycling' },
  // #3606 — the current version; a version's window and gap need the
  // version as an argument, so they are read on the rewards surfaces.
  'Zeroed-day lapse schedule (`setLapseSchedule`)': {
    shown: ['lapseScheduleVersion'],
    alsoNotShown: { lapseWindowSeconds: 'rewards-and-recycling', dispatchCutoffGap: 'rewards-and-recycling' },
  },
  'Repatriation endpoints (`repatriationEndpoints`, `repatriationTokenAdminRegistry`)': {
    notShown: 'rewards-and-recycling',
  },
  'Standing-intent fill switch (`lenderIntentEnabled`)': { shown: ['lenderIntentEnabled'] },
  'Standing-intent admission floor (`minIntentFillNumeraire`)': { shown: ['minIntentFillNumeraire'] },
  'Offer-book bounds (`minOfferValueNumeraire`, `maxOpenOffersPerWallet`)': {
    shown: ['minOfferValueNumeraire', 'maxOpenOffersPerWallet'],
  },
  'Matching kill-switch (`partialFillEnabled`)': { shown: ['partialFillEnabled'] },
  'Master kill-switch — `discountPathEnabled`': { notShown: 'no-getter' },
  'Per-tier liquidator discount (BPS)': {
    shown: ['tier1LiqDiscountBps', 'tier2LiqDiscountBps', 'tier3LiqDiscountBps'],
  },
  // #3606 — headings added with the settings the console now reads.
  'Depth-tiered loan-to-value (`depthTieredLtvEnabled` and its bundle)': {
    shown: [
      'depthTieredLtvEnabled',
      'liquiditySlippageBps',
      'twapWindowSeconds',
      'twapConsistencyBps',
      'liquidityFloorSizePad',
      'liquidityTier1SizePad',
      'liquidityTier2SizePad',
      'liquidityTier3SizePad',
      'tier1MaxInitLtvBps',
      'tier2MaxInitLtvBps',
      'tier3MaxInitLtvBps',
    ],
  },
  'Internal-match liquidation (`internalMatchEnabled` and its tunables)': {
    shown: [
      'internalMatchEnabled',
      'internalMatchIncentivePerLegBps',
      'internalMatchIncentiveSet',
    ],
  },
  'Progressive risk-access gate (`riskAccessGateEnabled`)': { shown: ['riskAccessGateEnabled'] },
  'Service capacity switch (`serviceCapacityEnabled`)': { shown: ['serviceCapacityEnabled'] },
  'Keeper reward switch (`keeperRewardEnabled`)': { shown: ['keeperRewardEnabled'] },
  'Collateral sale listing (`prepayListingEnabled`, `prepayListingBufferBps`)': {
    shown: ['prepayListingEnabled', 'prepayListingBufferBps'],
  },
  'Collection run by another (`claimRunEnabled`)': { shown: ['claimRunEnabled'] },
  // #4537 — the basket-collateral switch.
  'Basket loans (`basketsEnabled`)': { shown: ['basketsEnabled'] },
  // #4829 — the lowest tier a basket asset may have.
  'Lowest tier allowed in a basket (`basketLowestTier`)': { shown: ['basketLowestTier'] },
  'Periodic interest enabled flag (periodicInterestEnabled)': { shown: ['periodicInterestEnabled'] },
  // #3272 part 2 — fixed at deploy; its value-side knobs have their own
  // headings, and the KYC tier thresholds are not on retail.
  'Numeraire, fixed at deploy': {
    shown: ['numeraireSymbol'],
    alsoNotShown: { kycTierThresholdsNumeraire: 'not-on-retail' },
  },
  'Predominantly Available Denominator (PAD)': {
    shown: ['ethPadFeed', 'padNumeraireRateFeed'],
    alsoNotShown: { assetDirectFeed: 'per-asset-or-chain' },
  },
  'Min principal for finer cadence (minPrincipalForFinerCadence)': { shown: ['minPrincipalForFinerCadence'] },
  'Pre-notify lead time in days (preNotifyDays)': { shown: ['preNotifyDays'] },
  'Range-orders cancel cooldown': { notShown: 'compile-time' },
  'Treasury address': { shown: ['treasury'] },
  '0x proxy / Pancakeswap V3 factory / Sushiswap V3 factory': {
    shown: ['pancakeswapV3Factory', 'sushiswapV3Factory'],
    alsoNotShown: { zeroExProxy: 'no-getter' },
  },
  'Reward messenger address mapping': { notShown: 'per-asset-or-chain' },
  'CCIP messenger registry (chain selectors, remote messengers, channel peers)': {
    notShown: 'per-asset-or-chain',
  },
  'Sanctions oracle address': { notShown: 'not-on-retail' },
  'Timed asset pauses per cooldown (`setAssetAutoPauseCeiling`)': { notShown: 'not-read-yet' },
  'Closing one lane or one channel': { notShown: 'per-asset-or-chain' },
  'Who may stop and start': { notShown: 'explanatory' },
  'Repay-with-collateral order: lowest health factor (`setIntentMinCommitHF`)': { notShown: 'not-read-yet' },
  'Treasury conversion: when it may run (`setTreasuryConvertThresholds`)': { notShown: 'not-read-yet' },
  'Settings with no fixed range': { notShown: 'per-asset-or-chain' },
  '`cfgAutoRefinanceEnabled`': { shown: ['autoRefinanceEnabled'] },
  '`cfgAutoExtendEnabled`': { shown: ['autoExtendEnabled'] },
  'Independence from per-user consent': { notShown: 'explanatory' },
  'Recommended operational mode': { notShown: 'explanatory' },
  '`keepersPaused` — global keeper pause': { shown: ['keepersPaused'] },
  '`aggregatorAdaptersPaused` — external aggregator pause': { notShown: 'no-getter' },
  '`peerLtvReadsPaused` — peer-protocol data-read pause': { notShown: 'no-getter' },
  '`swapAdapterDisabled[adapter]` — per-venue swap pause': { notShown: 'per-asset-or-chain' },
};
