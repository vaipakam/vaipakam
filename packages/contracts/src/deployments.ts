/**
 * Per-chain deployment artifacts — Diamond proxy addresses, facet
 * addresses, vault implementation, the CCIP messenger + VPFI token
 * pool, VPFI token + mirror, the reward messenger, mock-token addresses
 * for testnets, etc.
 *
 * The transport is Chainlink CCIP only. A few LayerZero-era keys
 * (`lzEndpoint`, `rewardOApp*`) survive on the testnet chains that were
 * deployed before T-068 — they are provenance, and `rewardOApp` is still
 * read as a fallback by the deploy scripts for exactly those artifacts.
 * Nothing new writes them, and `lzEid` is gone entirely.
 *
 * Single source of truth: `contracts/deployments/<chain-slug>/addresses.json`
 * — every deploy script writes there. The merge step in
 * `contracts/script/exportFrontendDeployments.sh` consolidates those
 * per-chain files into the single `deployments.json` imported below,
 * keyed by `chainId`.
 *
 * Replaces the dozens of `VITE_<CHAIN>_DIAMOND_ADDRESS` /
 * `VITE_<CHAIN>_VAULT_IMPL` / `VITE_<CHAIN>_*_FACET_ADDRESS` env
 * vars that previously lived in `.env.local`. After a redeploy the
 * operator runs the export script and the frontend bundle picks up
 * the new addresses on the next `vite build` — no manual env edits.
 *
 * Chains absent from the JSON (because `contracts/deployments/<slug>/`
 * doesn't exist yet) simply return `undefined` from `getDeployment`.
 * The chain registry in `config.ts` treats that as "Phase-1 Diamond
 * not deployed here" and gates protocol calls accordingly.
 */
import deploymentsJson from './deployments.json';

/** A 0x-prefixed hex address. Re-declared locally so this module has
 *  no viem dependency — it's consumed by `config.ts`, which does the
 *  EIP-55 normalisation pass. */
type HexAddress = `0x${string}`;

/** Subset of the Diamond's facet selectors the frontend needs by
 *  address (Security-section verify-on-explorer links + the
 *  Transparency card on Analytics). Every facet a deploy script
 *  records is listed here as optional — older deployments or
 *  partial redeploys may not carry every key. */
export interface DeploymentFacets {
  accessControlFacet?: HexAddress;
  addCollateralFacet?: HexAddress;
  adminFacet?: HexAddress;
  claimFacet?: HexAddress;
  configFacet?: HexAddress;
  defaultedFacet?: HexAddress;
  diamondCutFacet?: HexAddress;
  diamondLoupeFacet?: HexAddress;
  earlyWithdrawalFacet?: HexAddress;
  /** #1780 — the direct lender-exit route, split off `earlyWithdrawalFacet`
   *  for EIP-170. Optional like its sibling: a chain deployed before the
   *  split has no such key. */
  earlyWithdrawalDirectFacet?: HexAddress;
  vaultFactoryFacet?: HexAddress;
  interactionRewardsFacet?: HexAddress;
  interactionRewardsLensFacet?: HexAddress;
  /** #1351 slice 2c — the claim entry points split out of
   *  `interactionRewardsFacet` for EIP-170 headroom. */
  rewardClaimFacet?: HexAddress;
  /** #1434 — the permissionless claim-horizon sweep on its own facet
   *  (EIP-170: sharing the day engine costs ~12.8 KB wherever it lives). */
  rewardHorizonSweepFacet?: HexAddress;
  feeEntitlementFacet?: HexAddress;
  legalFacet?: HexAddress;
  loanFacet?: HexAddress;
  metricsFacet?: HexAddress;
  offerAcceptFacet?: HexAddress;
  /** #1835 — the borrower-LIF charge + net delivery, split off
   *  `offerAcceptFacet` for EIP-170 headroom. The two halves are one
   *  behaviour across a cross-facet call, so they refresh together. */
  offerAcceptFeeFacet?: HexAddress;
  offerAcceptTermsFacet?: HexAddress;
  /** #3851 — the loan's opening record, split off `loanFacet` for
   *  EIP-170 headroom; refreshed together with it. */
  loanOpenRecordFacet?: HexAddress;
  /** #4475 — the cadence rule's hosts, split off `offerPreviewFacet` for
   *  EIP-170 headroom. */
  cadenceAdmissionFacet?: HexAddress;
  /** #4537 — basket loans: the switch and the collateral reads. */
  basketFacet?: HexAddress;
  basketOfferFacet?: HexAddress;
  /** #4537 A3b — opening a basket loan's collateral, and the basket accept. */
  basketLoanFacet?: HexAddress;
  basketAcceptFacet?: HexAddress;
  /** #4537 A3c — accepting a lender's signed basket offer. */
  basketSignedOfferFacet?: HexAddress;
  /** #4537 A3d — a lender's basket Auto-lend slot. */
  basketSlotFacet?: HexAddress;
  basketSaleFacet?: HexAddress;
  basketLiquidationFacet?: HexAddress;
  basketReduceFacet?: HexAddress;
  basketReduceSaleFacet?: HexAddress;
  basketOpenSaleFacet?: HexAddress;
  basketOpenStepFacet?: HexAddress;
  basketHolderStepFacet?: HexAddress;
  basketExitFacet?: HexAddress;
  basketExitPlanFacet?: HexAddress;
  basketInKindFacet?: HexAddress;
  signedCollectionOfferFacet?: HexAddress;
  matchPreviewFacet?: HexAddress;
  basketMatchFacet?: HexAddress;
  basketSlotMatchFacet?: HexAddress;
  offerCreateFacet?: HexAddress;
  /** Pre-#67 deploys carried a single `offerFacet`; post-#67 deploys
   *  write `offerCreateFacet` + `offerAcceptFacet` instead. Kept so the
   *  type still describes a pre-split deployment's addresses.json. */
  offerFacet?: HexAddress;
  offerMatchFacet?: HexAddress;
  oracleAdminFacet?: HexAddress;
  oracleFacet?: HexAddress;
  ownershipFacet?: HexAddress;
  partialWithdrawalFacet?: HexAddress;
  precloseFacet?: HexAddress;
  /** #3410 — split out of `precloseFacet`. */
  precloseOffsetFacet?: HexAddress;
  profileFacet?: HexAddress;
  refinanceFacet?: HexAddress;
  repayFacet?: HexAddress;
  rewardAggregatorFacet?: HexAddress;
  /** #1566 slice 4 PR A — custody lifecycle + paid-side rebase. */
  rewardCustodyFacet?: HexAddress;
  /** #1566 closure 2 cutover PR 2 — the legacy reconciliation epoch. */
  rewardReconciliationFacet?: HexAddress;
  /** #1566 transport epochs PR 3a — the mirror-side ingress half of the remittance facet. */
  rewardIngressFacet?: HexAddress;
  /** #1566 transport epochs PR 3b — the transport epochs' ledger. */
  rewardEpochFacet?: HexAddress;
  /** #1566 transport epochs PR 3b-ii-A — the epochs' engine-inlining reads (dry run, domain needs, domain probe). */
  rewardEpochViewFacet?: HexAddress;
  /** #1566 transport epochs 3b-ii-A2 (#2305) — the claim's entry walk, hosted; the staging machinery's home. */
  rewardStagingFacet?: HexAddress;
  /** #1566 transport epochs 3b-ii-A2 (#2305) — the claim walk's host; internal-only. */
  rewardClaimWalkFacet?: HexAddress;
  /** #1566 transport epochs 3b-ii-A2 (#2305) — the expiry sweep walk's host; internal-only. */
  rewardSweepWalkFacet?: HexAddress;
  /** #1566 transport epochs 3b-ii-A2 (#2305) — the forfeit sweep walk's host; internal-only. */
  rewardForfeitWalkFacet?: HexAddress;
  /** #1566 transport epochs 3b-ii-A2 (#2305) — the staging record's settlement half (resolve, unwind, venue). */
  rewardStagingSettleFacet?: HexAddress;
  /** #1566 transport epochs 3b-ii-A2-ii (#2305) — the multi-chunk claim domain's lifecycle entries. */
  rewardStagingDomainFacet?: HexAddress;
  /** #1566 transport epochs 3b-ii-B — the per-day closure proof. */
  rewardClosureFacet?: HexAddress;
  /** #1566 slice 4 PR C-1 — the custody era registry. */
  rewardEraFacet?: HexAddress;
  /** #1219 (S-4) — service capacity deposits. */
  serviceCapacityFacet?: HexAddress;
  /** #1219 (S-4) — the standing-intent fill, split out of OfferMatchFacet (EIP-170). */
  offerMatchIntentFacet?: HexAddress;
  /** #1566 slice 2 - the fallback-custody host (entry, retry swap, disposal,
   *  and the `getFallbackCustody` read). Optional: a chain deployed before
   *  the split has no such key. */
  fallbackCustodyFacet?: HexAddress;
  /** #2472 - the swap-attempt host: each failover swap attempt runs in its
   *  frame, so a partial or short-delivered attempt unwinds alone. Optional:
   *  a chain deployed before it has no such key. */
  swapAttemptFacet?: HexAddress;
  /** #2440 - the treasury fee host: every fee drawn from a payer's wallet or
   *  a user's vault into the treasury is moved, measured and accrued there.
   *  Optional: a chain deployed before it has no such key. */
  treasuryFeeFacet?: HexAddress;
  /** #2419 - the valuation host: every amount valued in the numeraire (LTV,
   *  health factor, offer bounds) goes through its one 1e18 rule. Optional:
   *  a chain deployed before it has no such key. */
  numeraireValueFacet?: HexAddress;
  /** #2769 - the paid-notification fee host: the billing role's charge and a
   *  wallet's own consent to be billed. Optional: a chain deployed before it
   *  has no such key (the charge was on LoanFacet, the consent on
   *  ProfileFacet). */
  notificationFeeFacet?: HexAddress;
  /** #2795 - the forced-sale host: sizes a forced sale to the debt, sells
   *  it and splits the proceeds lender first. Optional: a chain deployed
   *  before it has no such key. */
  forcedSaleFacet?: HexAddress;
  /** #1841 - the sale-exit verdict host: the loan-keyed verdict both
   *  lender-exit entries gate on, readable by the app before it offers
   *  either route. Optional: a chain deployed before it has no such key. */
  saleExitVerdictFacet?: HexAddress;
  /** #1209 / #1808 - the seller-claim host: pays past sellers of a lender
   *  position their earned interest first, splits a terminal lender claim,
   *  and hosts claimAsSeller and the interest ledger view. Optional: a chain
   *  deployed before it has no such key. */
  sellerClaimFacet?: HexAddress;
  /** The division of what a loan's lender side recovered between the holder
   *  and the past sellers, split off `sellerClaimFacet`. Optional: a chain
   *  deployed before it has no such key. */
  lenderRecoveryFacet?: HexAddress;
  /** #1558 - the borrower's payoff permit on a refinance request, its
   *  removal and the view that sizes it. Optional: a chain deployed before
   *  it has no such key. */
  refinancePayoffFacet?: HexAddress;
  /** #2748 - the rate-model host: the reference-rate model, its band and
   *  the offer-rate clamp. Optional: a chain deployed before it has no such
   *  key. */
  rateModelFacet?: HexAddress;
  rewardReporterFacet?: HexAddress;
  riskFacet?: HexAddress;
  stakingRewardsFacet?: HexAddress;
  treasuryFacet?: HexAddress;
  vaipakamNFTFacet?: HexAddress;
  /** #2957 — the position NFT's metadata facet (tokenURI, contractURI and
   *  the image / external-URL setters), split off `vaipakamNFTFacet`.
   *  Optional: a chain deployed before the split has no such key. */
  vaipakamNFTMetadataFacet?: HexAddress;
  vpfiDiscountFacet?: HexAddress;
  vpfiTokenFacet?: HexAddress;
  // ── Extended facet set (post-#67 splits + later features) ────────
  // Every facet the current deploy / in-place-refresh persists into
  // addresses.json, so consumers reach these refreshed addresses
  // type-safely (explorer links, admin tooling) instead of via casts.
  aggregatorAdapterFactoryFacet?: HexAddress;
  autoLifecycleFacet?: HexAddress;
  /** #3410 — split out of `autoLifecycleFacet`. */
  autoLifecycleSettingsFacet?: HexAddress;
  autoExtendChargeFacet?: HexAddress;
  /** #4132 — the rate auction: borrower and bidder entries. */
  rateAuctionFacet?: HexAddress;
  /** #4132 — the rate auction: close, settle and release. */
  rateAuctionSettleFacet?: HexAddress;
  /** #3334 — the grace-period sale on the limit-order route. */
  graceSaleFacet?: HexAddress;
  /** #3334 — the grace-period sale's reads (order amounts, price, route). */
  graceSaleQuoteFacet?: HexAddress;
  /** #3334: buying an overdue loan's NFT at the Diamond. */
  graceNftSaleFacet?: HexAddress;
  lastSaleFacet?: HexAddress;
  /** every question about a loan's last resort (#3640). */
  lastSaleViewFacet?: HexAddress;
  /** #4973 — the signed safety steps. */
  safetyStepFacet?: HexAddress;
  /** the one step that gives an open loan new terms (#4192). */
  loanTermsFacet?: HexAddress;
  /** a change of an open loan's terms both sides agree to (#4192). */
  loanChangeFacet?: HexAddress;
  /** A loan side's money: what is held for the borrower side, and either side's claim paid part by part. */
  claimPartsFacet?: HexAddress;
  /** #4534 — the shared top-up (VLT-159). */
  sharedTopUpFacet?: HexAddress;
  /** #4534 step 3b — the reserve refill (VLT-168). */
  reserveRefillFacet?: HexAddress;
  standingInstructionStepFacet?: HexAddress;
  /** Retired (#4137): present only in records from before its removal. */
  backstopFacet?: HexAddress;
  consolidationFacet?: HexAddress;
  encumbranceMutateFacet?: HexAddress;
  intentConfigFacet?: HexAddress;
  intentDispatchFacet?: HexAddress;
  lenderIntentFacet?: HexAddress;
  metricsDashboardFacet?: HexAddress;
  mirrorTierReceiverFacet?: HexAddress;
  nftPrepayAutoListFacet?: HexAddress;
  nftPrepayDutchListingFacet?: HexAddress;
  nftPrepayListingAtomicFacet?: HexAddress;
  nftPrepayListingFacet?: HexAddress;
  numeraireConfigFacet?: HexAddress;
  offerCancelFacet?: HexAddress;
  offerMutateFacet?: HexAddress;
  offerParallelSaleFacet?: HexAddress;
  offerPreviewFacet?: HexAddress;
  payrollFacet?: HexAddress;
  prepayListingFacet?: HexAddress;
  protocolBroadcastFacet?: HexAddress;
  receiverFacet?: HexAddress;
  repayPeriodicFacet?: HexAddress;
  rewardRemittanceFacet?: HexAddress;
  // #1434 P2-w4 — the EIP-170 remittance split pair.
  rewardRemittanceLensFacet?: HexAddress;
  /** #2963 — what Base does when a remit destination leaves its
   *  expected-source list. Optional: a chain deployed before it has no key. */
  rewardRemitDestinationFacet?: HexAddress;
  rewardCompensationDispatchFacet?: HexAddress;
  /** #1222 M3 B2-c — commitment-gate plumbing (reconcile + gate views). */
  rewardCommitmentFacet?: HexAddress;
  /** #1568 C2 — planned-surplus repatriation accounting core (dark until
   *  the transport satellites are configured). */
  repatriationFacet?: HexAddress;
  riskAccessFacet?: HexAddress;
  /** #1104 — RiskPreviewFacet split off RiskAccessFacet (preview cluster). */
  riskPreviewFacet?: HexAddress;
  /** #1212 — MulticallFacet: generic best-effort delegatecall batcher (Claim All). */
  multicallFacet?: HexAddress;
  perkFacet?: HexAddress;
  rewardBroadcastFacet?: HexAddress;
  riskMatchLiquidationFacet?: HexAddress;
  riskSplitLiquidationFacet?: HexAddress;
  /** The discounted liquidation route (`triggerLiquidationDiscounted`),
   *  moved off riskFacet for EIP-170 headroom; same selector. */
  riskDiscountedLiquidationFacet?: HexAddress;
  protectedAccountFacet?: HexAddress;
  vaultPayoutFacet?: HexAddress;
  vaultDepositoryFacet?: HexAddress;
  /** #3242 — the offer book's entry step and bounds, split off offerCreateFacet. */
  offerBookFacet?: HexAddress;
  saleFloorFacet?: HexAddress;
  /** #3205 part 2 — the one vault outflow policy host. */
  vaultOutflowFacet?: HexAddress;
  /** #3205 part 2 — the forced-sale previews, split off forcedSaleFacet. */
  forcedSalePreviewFacet?: HexAddress;
  /** #3358 — the maker's price-move guard on an offer. */
  offerPriceGuardFacet?: HexAddress;
  signedOfferMatchFacet?: HexAddress;
  /** #3410 — the loan clock's disclosure, split off LoanFacet. */
  loanClockFacet?: HexAddress;
  /** Instant market §8 — the common ledger. */
  marketLedgerFacet?: HexAddress;
  /** #3656 — the instant market: borrower entry, settings and slot consents. */
  instantMarketFacet?: HexAddress;
  /** #3656 — one instant-borrow fill (Diamond-internal). */
  instantFillFacet?: HexAddress;
  /** #3656 §7 — a lender's takeover at face value into another slot. */
  instantTakeoverFacet?: HexAddress;
  /** #3328 — signed-offer / intent-slice materialization (Diamond-internal). */
  offerMaterializeFacet?: HexAddress;
  /** #3328 — NFT collection offers. */
  collectionOfferFacet?: HexAddress;
  /** #3344 — a protected account's Ready balance. */
  readyBalanceFacet?: HexAddress;
  feeLevelsFacet?: HexAddress;
  /** #3669 — a refused settlement leg's park and release. */
  settlementLegFacet?: HexAddress;
  /** #3246 part 2 — the clawback to a protected account's recovery address. */
  recoveryClawbackFacet?: HexAddress;
  /** #3685 — the new-loan init-LTV cap host and collateral concentration. */
  collateralConcentrationFacet?: HexAddress;
  /** #3685 — the collateral-lien entries, split off EncumbranceMutateFacet. */
  collateralLienFacet?: HexAddress;
  /** #3681 — standing instructions and the loan reserve. */
  standingInstructionFacet?: HexAddress;
  /** The claim reads, split off claimFacet along its read / write seam. */
  claimViewFacet?: HexAddress;
  /** The standing-intent reads, split off lenderIntentFacet the same way. */
  lenderIntentViewFacet?: HexAddress;
  integratorFacet?: HexAddress;
  standingOfferCheckFacet?: HexAddress;
  referralFacet?: HexAddress;
  lenderCashOutFacet?: HexAddress;
  lenderAdvanceFacet?: HexAddress;
  /** An advance's one admission rule and its reads (EIP-170 split off the advance facet). */
  lenderAdvanceRuleFacet?: HexAddress;
  lenderSideFacet?: HexAddress;
  positionWorthFacet?: HexAddress;
  /** The fallback record's side of an internal match leg (EIP-170 split off the match facet). */
  fallbackMatchLegFacet?: HexAddress;
  outflowLimitFacet?: HexAddress;
  /** The reads of the withdrawal limit (EIP-170 split off its host). */
  outflowLimitViewFacet?: HexAddress;
  /** The hourly price checkpoints and the day record. */
  priceRecordFacet?: HexAddress;
  /** The one decision of what a liquidation does to a loan, and the one booking of a part sale. */
  liquidationFormFacet?: HexAddress;
  /** The settings of the loan figures, checked as one set. */
  loanFiguresFacet?: HexAddress;
  /** The partial swap-to-repay's settlement (EIP-170 split off the partial route). */
  swapToRepaySettleFacet?: HexAddress;
  /** #4191 — the whole collateral swap on an open loan. */
  collateralSwapFacet?: HexAddress;
  collateralSwapCheckFacet?: HexAddress;
  treasuryParkFacet?: HexAddress;
  confidenceTierFacet?: HexAddress;
  // #4083 — one pool's part in a reading, split off ConfidenceTierFacet.
  confidenceReadingFacet?: HexAddress;
  /** #3635 A / #3713 — the rate link and the warning band. */
  rateLinkFacet?: HexAddress;
  /** #3843 — the sale reads, split off riskPreviewFacet (EIP-170). */
  saleAdmissionFacet?: HexAddress;
  /** #3843 — the standing-intent fill preview, split off riskPreviewFacet. */
  intentPreviewFacet?: HexAddress;
  /** #3752 — sell and repay before liquidation (the exit instruction). */
  exitInstructionFacet?: HexAddress;
  lendingBalanceFacet?: HexAddress;
  /** Borrowing A — a borrower's loans on one pair as one record. */
  borrowingFacet?: HexAddress;
  /** Borrowing A — the walks' sizing (split off standingInstructionFacet). */
  standingInstructionPlanFacet?: HexAddress;
  /** Borrowing A — the exit instruction's settings (split off exitInstructionFacet). */
  exitInstructionSettingsFacet?: HexAddress;
  /** #3902 — the listed sale's settlement, split off earlyWithdrawalFacet. */
  earlyWithdrawalSettleFacet?: HexAddress;
  /** #3902 — the reward staging reads, split off rewardStagingDomainFacet. */
  rewardStagingViewFacet?: HexAddress;
  /** #3748 — flash lending on a lender's lending balance. */
  flashLoanFacet?: HexAddress;
  vaultRepayFacet?: HexAddress;
  vaultAssetRepayFacet?: HexAddress;
  signedOfferFacet?: HexAddress;
  swapToRepayFacet?: HexAddress;
  /** #2416 — the partial swap-to-repay route, split off swapToRepayFacet. */
  swapToRepayPartialFacet?: HexAddress;
  swapToRepayIntentFacet?: HexAddress;
  vpfiDiscountAccumulatorFacet?: HexAddress;
}

/**
 * The launch list's row ids (#3824), in file order. The list itself is
 * `contracts/script/launch/launch-list.json`; `scripts/launch-list.test.mjs`
 * fails when this array and the file disagree.
 */
export const LAUNCH_LIST_ROW_IDS = [
  'platform-token-and-transport',
  'rate-reference',
  'flash-lending',
  'internal-match',
  'vault-signed-collateral',
  'vault-signed-renewals',
  'basket-loans-complete',
  'grace-sales',
  'vault-lien-increases',
  'last-resort-hold',
] as const;

/** One launch list row id. */
export type LaunchListRowId = (typeof LAUNCH_LIST_ROW_IDS)[number];

/** The row covering the platform token and everything that carries it or
 *  rewards between networks (#3824). */
export const PLATFORM_TOKEN_AND_TRANSPORT: LaunchListRowId = 'platform-token-and-transport';

/**
 * Per-chain deployment record. Required fields are present on every
 * chain Vaipakam ships to. Optional fields are scoped — narrow on the
 * boolean discriminators (`isCanonicalVPFI`, `isCanonicalReward`)
 * before consuming the scoped fields, OR check truthiness directly.
 */
/** How a network charges for a transaction (#4855).
 *
 *  - `gasOnly`: gas used times the gas price (Ethereum, Arbitrum, whose L1
 *    data is in its gas, Polygon PoS, BNB Chain).
 *  - `opStack`: that plus the L1 data fee and the operator fee. */
export type TxFeeModel = 'gasOnly' | 'opStack';

/** A network's gas data, from `contracts/deployments/network-gas.json`. */
export interface NetworkGas {
  /** The canonical wrapped form of the gas coin (18 decimals). One wei of
   *  fee is valued as one base unit of it. */
  wrappedNativeToken: HexAddress;
  feeModel: TxFeeModel;
}

export interface Deployment {
  // ── Universal (every chain) ─────────────────────────────────────
  chainId: number;
  chainSlug: string;
  diamond: HexAddress;
  deployBlock: number;
  vaultImpl: HexAddress;
  /** #3204 — the VaultBeacon every user vault resolves its code through.
   *  Optional until each chain's next fresh deploy writes it. */
  vaultBeacon?: HexAddress;
  /** The creation code hash of the vaults behind `vaultBeacon` (the beacon's
   *  `PROXY_INIT_CODE_HASH`). With it `predictVaultAddress` works out a
   *  wallet's vault from this bundle, without asking a node. Optional until
   *  each chain's next fresh deploy writes it: without it there is nothing to
   *  compare a node's answer with. */
  vaultProxyInitCodeHash?: `0x${string}`;
  /** #3205 — the PositionNFT: the ownership record of every position
   *  (owners, approvals, transfers, the holder lock). Typed optional only
   *  because a record written before the deploy that introduced it lacks it;
   *  every position-NFT reader refuses such a record
   *  (`@vaipakam/lib/positionNft`'s `positionNftSurface`, #3321) rather than
   *  reading the Diamond in its place. */
  positionNFT?: HexAddress;
  /** #3272 — the ProtocolRegistry: the delayed, Timelock-owned endpoints the
   *  Diamond and every vault share (the price guard first). Optional until
   *  each chain's next fresh deploy writes it. */
  protocolRegistry?: HexAddress;
  /** Retired (#4137): the platform's own lending vault, present only in
   *  records from before its removal; no deploy writes it now. */
  backstopVault?: HexAddress;
  /** Deploy step 4: the collateral listing executor proxy (the Seaport zone
   *  the prepay-listing path trusts), bound to the Diamond. */
  collateralListingExecutor?: HexAddress;
  /** #3379 B2 — the protected-mode code every vault delegatecalls; fixed in
   *  the vault code. */
  vaultProtection?: HexAddress;
  /** #4230 — the vault's own line of the withdrawal limit, which the vault
   *  code delegatecalls; fixed in it (`VaultLimit`). */
  vaultLimit?: HexAddress;
  /** #4230 — the owner's own withdrawal settings and trusted addresses,
   *  which the protected-mode code delegatecalls; fixed in it
   *  (`VaultProtection.OWN_LIMITS`). */
  vaultOwnLimits?: HexAddress;
  /** #3246 part 2 — the recovery-address and clawback code the protected-mode
   *  code delegatecalls; fixed in it (`VaultProtection.RECOVERY`). */
  vaultRecovery?: HexAddress;
  /** The code of the owner wallet's replacement (`VaultReplacement`), fixed
   *  in the vault's protection code beside `vaultRecovery`. */
  vaultReplacement?: HexAddress;
  /** #3272 — the PriceGuard: the one price source the Diamond and every
   *  vault read, through the registry's `PRICE_GUARD` pointer (read the
   *  pointer, not this key, to find the guard in force). Optional until each
   *  chain's next fresh deploy writes it. */
  priceGuard?: HexAddress;
  /** #3437 — the PriceGuardReader whose code answers the guard's price
   *  reads, over the guard's storage. Fixed in the guard's code: a new
   *  reader means a new guard. Recorded so the pair is visible together. */
  priceGuardReader?: HexAddress;
  /** #3640 — the PriceGuardRules whose code checks a change of the guard's
   *  settings and a record of a silent price source, over the guard's
   *  storage. Fixed in the guard's code, like the reader. */
  priceGuardRules?: HexAddress;
  /** #4376 PRC-115 — the SequencerOutageClock the reader pins and asks for
   *  sequencer outage time (split from the reader for room). Fixed in the
   *  reader's code: a new clock means a new reader and guard. */
  sequencerOutageClock?: HexAddress;
  /** #4455 — the platform's own SequencerOutageRecord the clock reads
   *  outage history from. Anyone may call its `record()`; the keeper's
   *  sequencer record pass does. Fixed in the clock's code. */
  sequencerOutageRecord?: HexAddress;
  /** #3893: the aggregator adapter feature's shared implementation, deployed once per Diamond at configure. */
  aggregatorAdapterTemplate?: HexAddress;
  /** #3337 part 1 — the RateReference: the rate reference per series, read
   *  through the registry's `RATE_REFERENCE` pointer (read the pointer, not
   *  this key, to find the reference in force). Optional until each chain's
   *  next fresh deploy writes it. */
  rateReference?: HexAddress;
  /** #3337 part 2 — the RateReferenceReads companion the RateReference
   *  deployed (its `READS()`): the term average, the linked rate, the band,
   *  the unusual state and the status. Read `READS()` on the reference in
   *  force rather than this key. Optional until the next fresh deploy. */
  rateReferenceReads?: HexAddress;
  /** #3206 — the withdrawal limit settings (`OutflowLimitConfig`), read
   *  through the registry's `OUTFLOW_LIMIT` pointer (read the pointer, not
   *  this key, to find the settings in force). Optional until each chain's
   *  next fresh deploy writes it. */
  outflowLimitConfig?: HexAddress;
  /** #4230 — the record of the platform's manual pauses (`PauseRecord`),
   *  which keeps its own time. The vaults' code names the one they read.
   *  Optional until each chain's next fresh deploy writes it. */
  pauseRecord?: HexAddress;
  treasury: HexAddress;
  admin: HexAddress;
  facets: DeploymentFacets;

  // ── CCIP / LayerZero endpoint metadata (every chain that
  //    participates in cross-chain messaging — i.e. every non-anvil
  //    chain). `lzEndpoint` carries the legacy LayerZero V2 endpoint
  //    address for chains still wiring an OFT mirror at deploy time;
  //    the post-T-068 (LayerZero → CCIP, 2026-05-18) reads pass
  //    through the CCIP router resolved from the per-chain
  //    `chainSelector` instead. Optional because anvil leaves these
  //    unset. The `lzEid` field is gone (#230) — CCIP uses
  //    `chainSelector` instead of LayerZero V2 endpoint ids, and the
  //    LZ-era field had no remaining consumer in the post-#234
  //    workspace. ────────────────────────────────────────────────
  lzEndpoint?: HexAddress;

  /** OpenZeppelin TimelockController address. Sits between the
   *  governance multisig and the Diamond on every mainnet deploy.
   *  Optional because pre-handover deploys don't have one — when
   *  unset, the admin dashboard's pending-change indicator soft-
   *  skips. Written by `DeployTimelock.s.sol`. */
  timelock?: HexAddress;

  // ── Launch list declaration (#3824) ─────────────────────────────
  /** The launch list rows this chain declares NOT installed, written by
   *  `RecordLaunchList.s.sol` from `contracts/script/launch/launch-list.json`
   *  and proved on the chain when written (the daily launch check compares
   *  it again). A row named here has no contracts on this chain at all.
   *  Read it through {@link isNotInstalled}, and narrow on it BEFORE the
   *  canonical flags below: a chain that declares
   *  {@link PLATFORM_TOKEN_AND_TRANSPORT} carries no platform token, no
   *  cross-network transport and no reward messenger, whatever
   *  `isCanonicalVPFI` / `isCanonicalReward` say. Absent on a chain whose
   *  artifact predates the declaration. */
  notInstalled?: readonly LaunchListRowId[];

  /** #3858 — the network's recorded wind-down state. `'closed'` is written
   *  in a reviewed commit only after the Closed test passes on the chain
   *  (no loan Active or in the fallback state, the closing switch on); the
   *  daily launch check fails a closed record the chain contradicts. Absent
   *  or `'open'` is an open record. Closing is NOT recorded here: it is the
   *  chain's own fact, read from the closing switch. Read it through
   *  {@link isClosedNetwork}. A closed network stays in the bundle: its users
   *  still withdraw, claim, cancel offers and take capital out of slots. */
  networkState?: NetworkState;

  // ── Discriminators ──────────────────────────────────────────────
  /** True on the chain that hosts the canonical VPFIToken + OFT Adapter
   *  (lock/release). Mirror chains burn/mint via `vpfiMirror`. */
  isCanonicalVPFI?: boolean;
  /** True on the chain that aggregates cross-chain interaction rewards
   *  (Base / Base Sepolia today). Mirror chains report into the
   *  canonical chain via the reward OApp. */
  isCanonicalReward?: boolean;

  // ── VPFI token surface ──────────────────────────────────────────
  /** Live token / OFT-mirror address users hold balances on.
   *  - On the canonical-VPFI chain: equal to `vpfiOftAdapter` (lock/release).
   *  - On mirror chains: equal to `vpfiMirror` (burn/mint OFT).
   *  Always set on chains that participate in VPFI. */
  vpfiToken?: HexAddress;

  /** Canonical-VPFI chain only — UUPS implementation behind `vpfiToken`. */
  vpfiTokenImpl?: HexAddress;

  /** Canonical-VPFI chain only — OFT Adapter (lock/release proxy). */
  vpfiOftAdapter?: HexAddress;
  vpfiOftAdapterImpl?: HexAddress;

  /** Mirror chains only — OFT mirror proxy + UUPS impl behind it. */
  vpfiMirror?: HexAddress;
  vpfiMirrorImpl?: HexAddress;
  /** The UUPS implementations behind the two messenger proxies, as deployed
   *  (DeployCrosschain) and as last upgraded (RefreshAllFacetsInPlace) —
   *  which code the live proxies run, for an audit or an incident. */
  ccipMessengerImpl?: HexAddress;
  rewardMessengerImpl?: HexAddress;

  // #687: the VPFI buy surface (VpfiBuyReceiver/Adapter + payment token) and its
  // per-chain rate/cap config were removed with the fixed-rate sale — those
  // deployment keys no longer exist.

  // ── Reward OApp ─────────────────────────────────────────────────
  rewardOApp?: HexAddress;
  rewardOAppBootstrapImpl?: HexAddress;
  rewardOAppRealImpl?: HexAddress;
  // T-068: reward chains key by EVM chain id, not LayerZero endpoint id.
  // A chain's own identity is `block.chainid` (no `rewardLocalEid`).
  rewardBaseChainId?: number;
  rewardGraceSeconds?: number;
  rewardExpectedSourceChainIds?: number[];
  interactionLaunchTimestamp?: number;

  // ── Universal cross-chain plumbing ──────────────────────────────
  weth?: HexAddress;

  /** How this network charges for a transaction, and the token its gas coin
   *  is valued through (#4855). Copied by the export from the reviewed
   *  `contracts/deployments/network-gas.json`, never written by a deploy;
   *  absent where that file has no entry, and then nothing on this network
   *  can value its own transaction fee. On a network whose gas coin is not
   *  ETH it is never the `weth` above, which there may be a test mock. */
  gas?: NetworkGas;

  /** Optional per-chain override for the token-icon URL template.
   *
   *  INERT since #1963. Its only reader was `<TokenIcon>` in
   *  `packages/ui`, retired when #1854 removed that package's last
   *  consumer — so today nothing sets this field (no chain stanza
   *  carries it) and nothing reads it. The field is left on the type
   *  rather than removed: it is optional, dropping it is a deployment-
   *  schema change with its own review, and a future icon surface
   *  would want the same shape back.
   *
   *  Historical read-precedence, for whoever restores a consumer:
   *  the `VITE_TOKEN_ICON_URL_TEMPLATE` env var (chain-agnostic
   *  operator override) beat this per-chain field, which beat the
   *  component's hardcoded Trust Wallet CDN default. Two placeholders
   *  were supported — `{chainSlug}` and `{address}` (checksummed). */
  tokenIconUrlTemplate?: string;

  // ── Testnet / anvil mock fixtures (omitted on mainnet) ──────────
  mockChainlinkAggregator?: HexAddress;
  mockUniswapV3Factory?: HexAddress;
  mockERC20A?: HexAddress;
  mockERC20B?: HexAddress;
  mockUSDCFeed?: HexAddress;
  mockWBTCFeed?: HexAddress;
  mockWETHFeed?: HexAddress;

  // ── FlashLoanLiquidator (Phase 3 of FlashLoanLiquidationPath.md) ──
  /** Address of the chain-local `FlashLoanLiquidator` receiver
   *  contract that the keeper bot drives for flash-loan-funded
   *  discount-path liquidations. Optional: chains where we haven't
   *  yet run `DeployFlashLoanLiquidator.s.sol` leave it `undefined`,
   *  and the keeper bot silently skips the flash-loan branch on
   *  those chains. External liquidators can deploy their own
   *  equivalent receivers — `triggerLiquidationDiscounted` is
   *  permissionless, this is just OUR reference deployment. */
  flashLoanLiquidator?: HexAddress;

  /** #3361 — the keeper backup runner (`KeeperBackupUpkeep`) Chainlink
   *  Automation drives on this chain. It runs a permissionless upkeep step
   *  only after our own keeper has left it undone past a set lag, and every
   *  step ships switched off. Absent on a chain that has not run
   *  `DeployKeeperBackupUpkeep`. */
  keeperBackupUpkeep?: HexAddress;

  /** #1566 slice 4 PR A — the `RewardCustodyHolder` bound to this Diamond:
   *  the dedicated custody address for delivered reward funding. Absent on
   *  a chain that predates the holder and has not yet run
   *  `DeployRewardCustodyHolder`; NEVER re-deployed by an in-place facet
   *  refresh (design §5d) — replaced only by the paused ceremony. Nothing
   *  reads it until slice 4 PR B's cutover. */
  rewardCustodyHolder?: HexAddress;

  /** #2583 — the service-capacity deposit escrow: a `RewardCustodyHolder`
   *  instance of its own, bound once by `bindServiceCapacityEscrow()`, which
   *  custodies operators' refundable capacity principal. Never the reward
   *  holder. Recorded by `BindServiceCapacityEscrow.s.sol` from the address
   *  the Diamond reports (`getServiceCapacityEscrow()`). Absent on a chain
   *  whose escrow is not bound yet. */
  serviceCapacityEscrow?: HexAddress;

  /** #2439 — the sanctions oracle `ConfigureSanctionsOracle` set on this
   *  Diamond, as one record replaced whole on every configure run. Absent on
   *  a chain that has not run it. The Diamond's own `getSanctionsOracle()` is
   *  the live answer; this records what the configure step set. */
  sanctions?: {
    oracle: HexAddress;
    /** A `TestnetSanctionsOverlay` with no upstream: this network admin's
     *  test list is the whole screen. No mainnet kind exists yet: the
     *  configure step refuses a mainnet until a supported source is chosen
     *  (#2443), since Chainalysis retired its on-chain oracle. */
    kind: 'testnet-overlay';
  };
  /** For a testnet: the `TestnetSanctionsOverlay` deployed for this chain,
   *  recorded when deployed. Equals `sanctions.oracle` once the Diamond is
   *  configured with it; set alone while that call awaits a timelock. */
  sanctionsTestnetOverlay?: HexAddress;
  /** For a testnet: the `TestnetSequencerFeed` the network's admin switches
   *  between up, down and not readable. No mainnet has one. */
  testnetSequencerFeed?: HexAddress;
  /** #2443 — the `SanctionsList` `DeploySanctionsList` deployed on this
   *  chain, recorded when deployed. On a testnet it is the adder service's
   *  rehearsal target and is NOT what the Diamond screens against
   *  (`sanctions.oracle` says what it does). */
  sanctionsList?: HexAddress;
  /** #2880 — the chain's `VaipakamFeedRegistry`, deployed by
   *  `DeployFeedRegistry` in the contracts phase. The Diamond's oracle prices
   *  every asset but WETH through it (`getFeed(asset, USD | ETH)`), on every
   *  chain; its entries are official Chainlink feeds, added under a delay the
   *  Pauser Safe can veto. Absent only on an artifact that predates it. */
  feedRegistry?: HexAddress;
  /** #2443 — the `SanctionsDelistingTimelock` `DeploySanctionsDelisting`
   *  deployed for `sanctionsList` on this chain: the bot-proposes,
   *  Safe-vetoes delisting route, appointed as one of the list's removers. */
  sanctionsDelistingTimelock?: HexAddress;
  /** #2443 — the `SanctionsClearanceAttestor` `ConfigureSanctionsClearance`
   *  deployed on the chain that hosts a timelock's cross-chain clearance
   *  check: it reads `sanctionsOracleStandIn` (on a testnet) when a request
   *  arrives over CCIP and owes the answer back. Absent on a chain that hosts
   *  none. */
  sanctionsClearanceAttestor?: HexAddress;
  /** #2443 — TESTNET ONLY: the `TestnetSanctionsOracleStandIn` the attestor
   *  on this chain reads in place of RedStone's Sanctions Oracle, which has
   *  no testnet deployment. It is NOT RedStone: it flags only what this
   *  network's admin flags, and its freshness is the admin's last write.
   *  Never present on a mainnet (its constructor refuses one). */
  sanctionsOracleStandIn?: HexAddress;

  /** #625 WI-1 — the production keeper bot's signing EOA on this chain.
   *  The dapp's auto-lend surface reads it to delegate the keeper-driven
   *  actions a standing LenderIntent needs (auto-roll, and signed-fill
   *  when the intent is keeper-gated) via `ProfileFacet.approveKeeper`.
   *  Optional: chains where the keeper isn't yet provisioned, or where
   *  the operator hasn't published the address, leave it `undefined` —
   *  the dapp then offers intent registration + funding but hides the
   *  keeper-delegation step (auto-FILL still works; auto-ROLL needs the
   *  grant). It is NOT a contract artifact — the operator pastes the
   *  keeper's public address into each chain's `addresses.json`, and the
   *  merge step folds it through like any other deployment key. Never an
   *  on-chain registry value, so the dapp treats absence as "no keeper
   *  delegation available", not an error. */
  keeperAddress?: HexAddress;

  // ── Deploy metadata ─────────────────────────────────────────────
  deployedAt?: string;

  /** Testnet-ONLY faucet + oracle mock assets, written by
   *  `contracts/script/DeployTestnetMocks.s.sol`. Present exclusively
   *  on testnet slugs (Base Sepolia, Arb Sepolia, …) and ABSENT on
   *  every mainnet slug — the mock ERC-20s expose an unrestricted
   *  `mint(to, amount)`, so the frontend faucet double-gates on the
   *  chain's `testnet` flag AND on this field being present. Consumers
   *  narrow: `if (chain.testnet && dep.testnetMocks) { … }`. */
  testnetMocks?: TestnetMocks;
}

/** Addresses of the testnet-only mock assets + oracle wiring the
 *  faucet + liquid-path testing use. All optional so a partial deploy
 *  (faucet tokens first, oracle mocks later) type-checks. */
export interface TestnetMocks {
  /** Oracle-wired mock ERC-20 (18 dec) → classifies LIQUID. */
  liquidToken?: HexAddress;
  /** SECOND oracle-wired mock ERC-20 (18 dec, mUSDC — priced $1) —
   *  gives faucet-only wallets a distinct both-liquid pair with a
   *  realistic price spread for the HF / liquidation / refinance demos.
   *  Key kept as `liquidToken2` (stable address slot) across the tLQ2→
   *  mUSDC relabel. */
  liquidToken2?: HexAddress;
  /** THIRD oracle-wired mock ERC-20 (18 dec, mWETH) — WETH-flavoured
   *  mintable principal for demos; NOT the canonical WETH. */
  mWeth?: HexAddress;
  /** Unwired mock ERC-20 (18 dec) → classifies ILLIQUID (in-kind). */
  illiquidToken?: HexAddress;
  /** SECOND unwired mock ERC-20 (18 dec, tILQ2) — pairs with
   *  illiquidToken so faucet-only wallets can run a deal where BOTH
   *  the lending asset and the collateral are unpriced (dual-consent,
   *  in-kind default path). Deliberately has NO feed/pool wiring —
   *  that absence is what classifies it illiquid. */
  illiquidToken2?: HexAddress;
  /** ERC-4907 rental NFT for the rental flows. */
  rentalNft?: HexAddress;
  /** Second ERC-4907 collection (vART) for two-sided rental demos. */
  rentalNft2?: HexAddress;
  /** ERC-1155 collection (vMULTI) for the ERC-1155 collateral flows;
   *  anyone may mint any id and amount. */
  multiToken?: HexAddress;
  /** MockChainlinkAggregator ETH/USD anchor. */
  ethUsdFeed?: HexAddress;
  /** MockChainlinkAggregator liquidToken/USD. */
  liquidTokenUsdFeed?: HexAddress;
  /** MockChainlinkAggregator liquidToken2/USD. */
  liquidToken2UsdFeed?: HexAddress;
  /** MockChainlinkAggregator mWeth/USD. */
  mWethUsdFeed?: HexAddress;
  /** The feed that prices the network's gas token, where that is not `weth`
   *  (BNB testnet). Absent elsewhere. */
  gasTokenUsdFeed?: HexAddress;
  /** The rig's own `MockChainlinkRegistry`, recorded by a rig deployed
   *  before #2880. A chain deployed since has none here: its rig registers
   *  its feeds in the chain's real registry, the top-level `feedRegistry`.
   *  Still present on a testnet until its fresh deploy, and the Diamond there
   *  still prices through it. */
  feedRegistry?: HexAddress;
  /** Mock Uniswap-V3 factory + liquidToken/WETH pool (liquidity gate). */
  uniswapV3Factory?: HexAddress;
  liquidTokenWethPool?: HexAddress;
  liquidToken2WethPool?: HexAddress;
  mWethWethPool?: HexAddress;
  /** ZeroExProxyMock — the LEGACY 0x-proxy swap venue. Retained for
   *  completeness; NOT used by the Phase-7a liquidation path. */
  zeroExProxy?: HexAddress;
  /** Registered MockSwapAdapter (ISwapAdapter) that the HF-liquidation
   *  failover path (`LibSwap.swapWithFailover`) actually routes through
   *  (Tier 2). Pays proceeds from its own balance, so it must be funded
   *  with the loan's principal token before a liquidation. */
  mockSwapAdapter?: HexAddress;
  /** The rate reference's four mock sources (#3337,
   *  `ConfigureRateReference.s.sol`): test contracts whose rate the test
   *  admin sets per asset, read by every testnet series. Refused on mainnet. */
  rateSource1?: HexAddress;
  rateSource2?: HexAddress;
  rateSource3?: HexAddress;
  rateSource4?: HexAddress;
}

/**
 * Raw JSON shape — keys are stringified chainIds (JSON object keys
 * can only be strings). The transform below normalises to numeric
 * keys for ergonomic O(1) lookup against `chainId: number`.
 */
const raw = deploymentsJson as Record<string, Deployment>;

export const DEPLOYMENTS: Readonly<Record<number, Deployment>> = Object.freeze(
  Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [Number(k), v]),
  ),
);

/** Returns the deployment record for a chain, or `undefined` if the
 *  app has no `addresses.json` for that chain (i.e. no Phase-1 deploy
 *  has happened there). Callers that dereference fields must either
 *  null-check or use the discriminator narrowing pattern. */
export function getDeployment(
  chainId: number | null | undefined,
): Deployment | undefined {
  if (chainId == null) return undefined;
  return DEPLOYMENTS[chainId];
}

/** #3858 — the values a deployment record's `networkState` may carry. */
export const NETWORK_STATES = ['open', 'closed'] as const;

/** A recorded network state. Closing is not one: the chain says it. */
export type NetworkState = (typeof NETWORK_STATES)[number];

/** Whether the chain's record says the network is Closed. A missing record,
 *  or one with no `networkState`, is open. */
export function isClosedNetwork(dep: Pick<Deployment, 'networkState'> | undefined): boolean {
  return dep?.networkState === 'closed';
}

/** Whether `deployment` declares the launch list row `row` not installed
 *  (#3824). False for a missing deployment or a chain whose artifact
 *  carries no declaration: only a positive declaration says "not
 *  installed". */
export function isNotInstalled(
  deployment: Deployment | undefined,
  row: LaunchListRowId,
): boolean {
  return deployment?.notInstalled?.includes(row) ?? false;
}
