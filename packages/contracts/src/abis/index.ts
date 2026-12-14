import OfferCreateFacetABI from './OfferCreateFacet.json';
// #396 v0.5 — gasless signed off-chain offer book fill surface.
import SignedOfferFacetABI from './SignedOfferFacet.json';
// #393 v1 — LenderIntentVault standing-terms surface.
import LenderIntentFacetABI from './LenderIntentFacet.json';
// #398 v1.5 — ERC-4626 aggregator adapter factory (facet) + the adapter impl
// (standalone per-aggregator contract; named export only, NOT spread into the
// combined Diamond ABI since its functions live on the adapter, not the Diamond).
import AggregatorAdapterFactoryFacetABI from './AggregatorAdapterFactoryFacet.json';
import AggregatorAdapterImplementationABI from './AggregatorAdapterImplementation.json';
import BackstopFacetABI from './BackstopFacet.json';
import ConsolidationFacetABI from './ConsolidationFacet.json';
// #671 — self-sovereign progressive risk-access facet.
import RiskAccessFacetABI from './RiskAccessFacet.json';
// #1104 — read-only risk preview cluster + cross-facet gate asserts, split
// off RiskAccessFacet for EIP-170 headroom.
import RiskPreviewFacetABI from './RiskPreviewFacet.json';
// #1212 (E-10 Claim-All) — generic best-effort delegatecall batcher.
import MulticallFacetABI from './MulticallFacet.json';
import BackstopVaultImplementationABI from './BackstopVaultImplementation.json';
import OfferAcceptFacetABI from './OfferAcceptFacet.json';
import OfferPreviewFacetABI from './OfferPreviewFacet.json';
import OfferCancelFacetABI from './OfferCancelFacet.json';
import OfferMatchFacetABI from './OfferMatchFacet.json';
import OfferMutateFacetABI from './OfferMutateFacet.json';
// T-086 Round-8 (#358) — borrow-OR-sell parallel-sale entry +
// non-destructive unwind. Carved off OfferCreateFacet so solc's viaIR
// jump-table reservation stays under the "Tag too large" ICE ceiling.
import OfferParallelSaleFacetABI from './OfferParallelSaleFacet.json';
import LoanFacetABI from './LoanFacet.json';
import RepayFacetABI from './RepayFacet.json';
// Issue #66 — periodic-interest + NFT-rental daily-deduction cluster
// split out of RepayFacet to stay under the EIP-170 runtime-size limit.
import RepayPeriodicFacetABI from './RepayPeriodicFacet.json';
// T-090 — Borrower-initiated swap-to-repay surface. Swaps collateral
// asset → principal asset and applies the proceeds to a full or partial
// loan repay in one transaction.
import SwapToRepayFacetABI from './SwapToRepayFacet.json';
// #2416 — the partial swap-to-repay route, split off SwapToRepayFacet.
import SwapToRepayPartialFacetABI from './SwapToRepayPartialFacet.json';
// T-090 v1.1 (#389) — intent-based swap-to-repay sibling facet.
import SwapToRepayIntentFacetABI from './SwapToRepayIntentFacet.json';
// T-087 Sub 3.B — 1inch LOP v4 callback dispatcher.
import IntentDispatchFacetABI from './IntentDispatchFacet.json';
import AutoLifecycleFacetABI from './AutoLifecycleFacet.json';
import AutoLifecycleSettingsFacetABI from './AutoLifecycleSettingsFacet.json';
import AutoExtendChargeFacetABI from './AutoExtendChargeFacet.json';
import RateAuctionFacetABI from './RateAuctionFacet.json';
import RateAuctionSettleFacetABI from './RateAuctionSettleFacet.json';
import EncumbranceMutateFacetABI from './EncumbranceMutateFacet.json';
import IntentConfigFacetABI from './IntentConfigFacet.json';
import DefaultedFacetABI from './DefaultedFacet.json';
import RiskFacetABI from './RiskFacet.json';
import RiskMatchLiquidationFacetABI from './RiskMatchLiquidationFacet.json';
// #1566 slice 2 — the liquidation-fallback custody host (vault-held custody row,
// `FallbackCustodyMoved`); the custody census reads `getFallbackCustody`.
import FallbackCustodyFacetABI from './FallbackCustodyFacet.json';
// #2472 — the swap-attempt host (each failover swap attempt in its own frame).
import SwapAttemptFacetABI from './SwapAttemptFacet.json';
// #2440 — the treasury fee host (every fee drawn from a wallet or a vault).
import TreasuryFeeFacetABI from './TreasuryFeeFacet.json';
// #2419 — the valuation host (the one 1e18 numeraire-value rule).
import NumeraireValueFacetABI from './NumeraireValueFacet.json';
// #2769 — the paid-notification fee host (charge + consent).
import NotificationFeeFacetABI from './NotificationFeeFacet.json';
// #2795 — the forced-sale host (sized to the debt, lender first).
import ForcedSaleFacetABI from './ForcedSaleFacet.json';
// #1841 — the sale-exit verdict host (both lender-exit routes, one rule).
import SaleExitVerdictFacetABI from './SaleExitVerdictFacet.json';
// #1209 / #1808 — the seller-claim host (seller-first payout, claimAsSeller).
import SellerClaimFacetABI from './SellerClaimFacet.json';
// #1558 — the refinance payoff-permit host (attach, remove, size).
import RefinancePayoffFacetABI from './RefinancePayoffFacet.json';
// #2748 — the rate-model host (model, band, offer-rate clamp).
import RateModelFacetABI from './RateModelFacet.json';
import RiskSplitLiquidationFacetABI from './RiskSplitLiquidationFacet.json';
// The discounted liquidation route, moved off RiskFacet (EIP-170 headroom).
import RiskDiscountedLiquidationFacetABI from './RiskDiscountedLiquidationFacet.json';
// Protected account mode and the depository vault.
import ProtectedAccountFacetABI from './ProtectedAccountFacet.json';
import VaultPayoutFacetABI from './VaultPayoutFacet.json';
import VaultDepositoryFacetABI from './VaultDepositoryFacet.json';
import OfferBookFacetABI from './OfferBookFacet.json';
import SaleFloorFacetABI from './SaleFloorFacet.json';
import VaultOutflowFacetABI from './VaultOutflowFacet.json';
import ForcedSalePreviewFacetABI from './ForcedSalePreviewFacet.json';
import OfferPriceGuardFacetABI from './OfferPriceGuardFacet.json';
import SignedOfferMatchFacetABI from './SignedOfferMatchFacet.json';
import LoanClockFacetABI from './LoanClockFacet.json';
import MarketLedgerFacetABI from './MarketLedgerFacet.json';
import InstantMarketFacetABI from './InstantMarketFacet.json';
import InstantFillFacetABI from './InstantFillFacet.json';
import InstantTakeoverFacetABI from './InstantTakeoverFacet.json';
import OfferMaterializeFacetABI from './OfferMaterializeFacet.json';
import CollectionOfferFacetABI from './CollectionOfferFacet.json';
import ReadyBalanceFacetABI from './ReadyBalanceFacet.json';
import FeeLevelsFacetABI from './FeeLevelsFacet.json';
import SettlementLegFacetABI from './SettlementLegFacet.json';
import RecoveryClawbackFacetABI from './RecoveryClawbackFacet.json';
import CollateralConcentrationFacetABI from './CollateralConcentrationFacet.json';
import CollateralLienFacetABI from './CollateralLienFacet.json';
import StandingInstructionFacetABI from './StandingInstructionFacet.json';
import IntegratorFacetABI from './IntegratorFacet.json';
import StandingOfferCheckFacetABI from './StandingOfferCheckFacet.json';
import ReferralFacetABI from './ReferralFacet.json';
import LenderCashOutFacetABI from './LenderCashOutFacet.json';
import PositionWorthFacetABI from './PositionWorthFacet.json';
import FallbackMatchLegFacetABI from './FallbackMatchLegFacet.json';
import OutflowLimitFacetABI from './OutflowLimitFacet.json';
import OutflowLimitConfigABI from './OutflowLimitConfig.json';
import SwapToRepaySettleFacetABI from './SwapToRepaySettleFacet.json';
import TreasuryParkFacetABI from './TreasuryParkFacet.json';
import CollateralSwapFacetABI from './CollateralSwapFacet.json';
import CollateralSwapCheckFacetABI from './CollateralSwapCheckFacet.json';
import LenderAdvanceFacetABI from './LenderAdvanceFacet.json';
import LenderSideFacetABI from './LenderSideFacet.json';
import RateLinkFacetABI from './RateLinkFacet.json';
// #3843 — the sale reads, split off RiskPreviewFacet (EIP-170).
import SaleAdmissionFacetABI from './SaleAdmissionFacet.json';
// #3843 — backstop Role B (absorb) governance, split off BackstopFacet.
import BackstopAbsorbFacetABI from './BackstopAbsorbFacet.json';
import IntentPreviewFacetABI from './IntentPreviewFacet.json';
import ExitInstructionFacetABI from './ExitInstructionFacet.json';
import LendingBalanceFacetABI from './LendingBalanceFacet.json';
import BorrowingFacetABI from './BorrowingFacet.json';
import StandingInstructionPlanFacetABI from './StandingInstructionPlanFacet.json';
import ExitInstructionSettingsFacetABI from './ExitInstructionSettingsFacet.json';
import EarlyWithdrawalSettleFacetABI from './EarlyWithdrawalSettleFacet.json';
import RewardStagingViewFacetABI from './RewardStagingViewFacet.json';
import FlashLoanFacetABI from './FlashLoanFacet.json';
import VaultRepayFacetABI from './VaultRepayFacet.json';
import ClaimFacetABI from './ClaimFacet.json';
import ClaimViewFacetABI from './ClaimViewFacet.json';
import LenderIntentViewFacetABI from './LenderIntentViewFacet.json';
import OracleFacetABI from './OracleFacet.json';
import OracleAdminFacetABI from './OracleAdminFacet.json';
import VaultFactoryFacetABI from './VaultFactoryFacet.json';
import VaipakamNFTFacetABI from './VaipakamNFTFacet.json';
import VaipakamNFTMetadataFacetABI from './VaipakamNFTMetadataFacet.json';
import ProfileFacetABI from './ProfileFacet.json';
import FeeEntitlementFacetABI from './FeeEntitlementFacet.json';
import AdminFacetABI from './AdminFacet.json';
import AddCollateralFacetABI from './AddCollateralFacet.json';
import PartialWithdrawalFacetABI from './PartialWithdrawalFacet.json';
import PrecloseFacetABI from './PrecloseFacet.json';
import PrecloseOffsetFacetABI from './PrecloseOffsetFacet.json';
import RefinanceFacetABI from './RefinanceFacet.json';
import EarlyWithdrawalFacetABI from './EarlyWithdrawalFacet.json';
import EarlyWithdrawalDirectFacetABI from './EarlyWithdrawalDirectFacet.json';
import TreasuryFacetABI from './TreasuryFacet.json';
import PayrollFacetABI from './PayrollFacet.json';
import DiamondLoupeFacetABI from './DiamondLoupeFacet.json';
import MetricsFacetABI from './MetricsFacet.json';
import MetricsDashboardFacetABI from './MetricsDashboardFacet.json';
import VPFITokenFacetABI from './VPFITokenFacet.json';
import VPFIDiscountFacetABI from './VPFIDiscountFacet.json';
// T-087 Sub 1.B — accumulator facet carved off LibVPFIDiscount.
import VPFIDiscountAccumulatorFacetABI from './VPFIDiscountAccumulatorFacet.json';
// T-087 Sub 2.C — mirror-side tier-push receiver facet.
import MirrorTierReceiverFacetABI from './MirrorTierReceiverFacet.json';
// T-087 Sub 2.D — protocol-funded mirror broadcast orchestrator.
import ProtocolBroadcastFacetABI from './ProtocolBroadcastFacet.json';
import InteractionRewardsFacetABI from './InteractionRewardsFacet.json';
// #1351 slice 2c — CLAIM entry points split off for EIP-170 headroom.
import RewardClaimFacetABI from './RewardClaimFacet.json';
import PerkFacetABI from './PerkFacet.json';
import RewardHorizonSweepFacetABI from './RewardHorizonSweepFacet.json';
// #1306 follow-up — read-only lens split off InteractionRewardsFacet.
import InteractionRewardsLensFacetABI from './InteractionRewardsLensFacet.json';
// #687-A removed the cross-chain VPFI buy contracts (VpfiBuyAdapter /
// VpfiBuyReceiver) along with the fixed-rate sale.
import RewardReporterFacetABI from './RewardReporterFacet.json';
import RewardAggregatorFacetABI from './RewardAggregatorFacet.json';
import RewardBroadcastFacetABI from './RewardBroadcastFacet.json';
import RewardRemittanceFacetABI from './RewardRemittanceFacet.json';
import RewardRemittanceLensFacetABI from './RewardRemittanceLensFacet.json';
import RewardRemitDestinationFacetABI from './RewardRemitDestinationFacet.json';
import RewardCompensationDispatchFacetABI from './RewardCompensationDispatchFacet.json';
import RewardCommitmentFacetABI from './RewardCommitmentFacet.json';
import RewardCustodyFacetABI from './RewardCustodyFacet.json';
import RewardReconciliationFacetABI from './RewardReconciliationFacet.json';
import RewardIngressFacetABI from './RewardIngressFacet.json';
import RewardEpochFacetABI from './RewardEpochFacet.json';
import RewardEpochViewFacetABI from './RewardEpochViewFacet.json';
import RewardStagingFacetABI from './RewardStagingFacet.json';
import RewardStagingSettleFacetABI from './RewardStagingSettleFacet.json';
import RewardStagingDomainFacetABI from './RewardStagingDomainFacet.json';
import RewardClosureFacetABI from './RewardClosureFacet.json';
import RewardEraFacetABI from './RewardEraFacet.json';
import ServiceCapacityFacetABI from './ServiceCapacityFacet.json';
import OfferMatchIntentFacetABI from './OfferMatchIntentFacet.json';
import RepatriationFacetABI from './RepatriationFacet.json';
import ConfigFacetABI from './ConfigFacet.json';
import NumeraireConfigFacetABI from './NumeraireConfigFacet.json';
import LegalFacetABI from './LegalFacet.json';
// T-086 step 5 — executor↔diamond trust boundary for Seaport
// prepay collateral sales (see contracts/src/seaport/CollateralListingExecutor.sol).
import PrepayListingFacetABI from './PrepayListingFacet.json';
// T-086 step 6 — borrower-facing post / update / cancel / cancelExpired
// entry points for the FIXED-PRICE prepay listing flow.
import NFTPrepayListingFacetABI from './NFTPrepayListingFacet.json';
// T-086 Round-5 Block B (#309) — Dutch-decay post + update sibling
// facet. Shares LibVaipakam storage with NFTPrepayListingFacet;
// split for solc jump-table budget reasons (see facet natspec).
import NFTPrepayDutchListingFacetABI from './NFTPrepayDutchListingFacet.json';
// T-086 Round-6 / Block D (#345) — atomic match-rotation entry
// point via Seaport matchAdvancedOrders. Sibling facet sharing
// LibVaipakam storage with NFTPrepayListingFacet; kills the v1
// English-mode race window §15.3 deliberately accepted.
import NFTPrepayListingAtomicFacetABI from './NFTPrepayListingAtomicFacet.json';
// T-086 Round-7 (#355) — permissionless grace-period
// `autoListAtFloorOnGrace` entry point. Sibling facet sharing
// LibVaipakam storage with the other three prepay-listing facets.
import NFTPrepayAutoListFacetABI from './NFTPrepayAutoListFacet.json';
// #2394 — internal facets, exported so the Diamond ABI decodes every event
// and error the Diamond can emit (owner decision 2026-10-04).
import DiamondCutFacetABI from './DiamondCutFacet.json';
import AccessControlFacetABI from './AccessControlFacet.json';
import OwnershipFacetABI from './OwnershipFacet.json';
import ReceiverFacetABI from './ReceiverFacet.json';
import OfferAcceptFeeFacetABI from './OfferAcceptFeeFacet.json';
import OfferAcceptTermsFacetABI from './OfferAcceptTermsFacet.json';
import LoanOpenRecordFacetABI from './LoanOpenRecordFacet.json';
import CadenceAdmissionFacetABI from './CadenceAdmissionFacet.json';
import RewardClaimWalkFacetABI from './RewardClaimWalkFacet.json';
// #2399 — the Diamond PROXY contract. Its errors and events (notably
// `FunctionDoesNotExist`, the fallback's revert for an unrouted selector) are
// merged into `DIAMOND_ABI`; its own constructor / fallback / receive are not.
import VaipakamDiamondABI from './VaipakamDiamond.json';
import RewardForfeitWalkFacetABI from './RewardForfeitWalkFacet.json';
import RewardSweepWalkFacetABI from './RewardSweepWalkFacet.json';
// FlashLoanLiquidationPath.md Phase 3 — standalone reference
// receiver. Named export only; deliberately NOT spread into
// DIAMOND_ABI below (it's not part of the diamond's selector set).
import FlashLoanLiquidatorABI from './FlashLoanLiquidator.json';
// #3361 — standalone keeper backup runner (Chainlink Automation). Named export
// only; not part of the diamond's selector set.
import KeeperBackupUpkeepABI from './KeeperBackupUpkeep.json';
// #394 Lever B — standalone dual-factor risk-premium rate model (an
// `IRateModel` registered via `RateModelFacet.setRateModel`). Named export only;
// deliberately NOT spread into DIAMOND_ABI below (not part of the diamond's
// selector set) — admin tooling / keeper call it as a separate contract.
import RiskPremiumRateModelABI from './RiskPremiumRateModel.json';
import TestnetSanctionsOverlayABI from './TestnetSanctionsOverlay.json';
// #2443 — the mainnet sanctions list (standalone; NOT a diamond facet).
import SanctionsListABI from './SanctionsList.json';
// #2443 — the delisting timelock and its CCIP RedStone attestor (standalone).
import SanctionsDelistingTimelockABI from './SanctionsDelistingTimelock.json';
import SanctionsClearanceAttestorABI from './SanctionsClearanceAttestor.json';
// #2443 — the testnet stand-in for RedStone's oracle (standalone, testnets only).
import TestnetSanctionsOracleStandInABI from './TestnetSanctionsOracleStandIn.json';
// #2880 — the chain's feed registry (standalone; NOT a diamond facet).
import VaipakamFeedRegistryABI from './VaipakamFeedRegistry.json';
// #2612 — the CCIP transport adapter (standalone; NOT a diamond facet): the
// keeper's day-close pass reads both ends of a mirror's report channel from it.
import CcipMessengerABI from './CcipMessenger.json';
// #2612 — the reward messenger (standalone; NOT a diamond facet): the keeper's
// day-close pass quotes a mirror's report fee and reads Base's broadcast
// destinations from it.
import VaipakamRewardMessengerABI from './VaipakamRewardMessenger.json';
// #2650 — the governance timelock (standalone; NOT a diamond facet).
import VaipakamTimelockABI from './VaipakamTimelock.json';
import VpfiReturnSenderABI from './VpfiReturnSender.json';
// #2984 — the Base-side vpfi-return receiver (standalone; NOT a diamond
// facet): the keeper's return-transport pass reads which Diamond it delivers to.
import VpfiReturnReceiverABI from './VpfiReturnReceiver.json';
import VaultBeaconABI from './VaultBeacon.json';
// #3205 — the PositionNFT (standalone; NOT a diamond facet): the position
// ownership record.
import PositionNFTABI from './PositionNFT.json';
import ProtocolRegistryABI from './ProtocolRegistry.json';
import PriceGuardABI from './PriceGuard.json';
// #3337 part 1 — the RateReference (standalone).
import RateReferenceABI from './RateReference.json';
import RateReferenceReadsABI from './RateReferenceReads.json';
// #3379 B2 — the vault code and its protected-mode rules (standalone).
import VaipakamVaultImplementationABI from './VaipakamVaultImplementation.json';
import VaultProtectionABI from './VaultProtection.json';
import VaultRecoveryABI from './VaultRecovery.json';

export {
  OfferCreateFacetABI,
  SignedOfferFacetABI,
  LenderIntentFacetABI,
  AggregatorAdapterFactoryFacetABI,
  AggregatorAdapterImplementationABI,
  BackstopFacetABI,
  BackstopVaultImplementationABI,
  ConsolidationFacetABI,
  RiskAccessFacetABI,
  RiskPreviewFacetABI,
  MulticallFacetABI,
  OfferAcceptFacetABI,
  OfferPreviewFacetABI,
  OfferCancelFacetABI,
  OfferMatchFacetABI,
  OfferMutateFacetABI,
  OfferParallelSaleFacetABI,
  LoanFacetABI,
  RepayFacetABI,
  RepayPeriodicFacetABI,
  SwapToRepayFacetABI,
  SwapToRepayPartialFacetABI,
  SwapToRepayIntentFacetABI,
  IntentDispatchFacetABI,
  AutoLifecycleFacetABI,
  AutoLifecycleSettingsFacetABI,
  AutoExtendChargeFacetABI,
  RateAuctionFacetABI,
  RateAuctionSettleFacetABI,
  EncumbranceMutateFacetABI,
  IntentConfigFacetABI,
  DefaultedFacetABI,
  RiskFacetABI,
  RiskMatchLiquidationFacetABI,
  FallbackCustodyFacetABI,
  SwapAttemptFacetABI,
  TreasuryFeeFacetABI,
  NumeraireValueFacetABI,
  NotificationFeeFacetABI,
  ForcedSaleFacetABI,
  SaleExitVerdictFacetABI,
  SellerClaimFacetABI,
  RefinancePayoffFacetABI,
  RateModelFacetABI,
  RiskSplitLiquidationFacetABI,
  RiskDiscountedLiquidationFacetABI,
  ProtectedAccountFacetABI,
  VaultPayoutFacetABI,
  VaultDepositoryFacetABI,
  OfferBookFacetABI,
  SaleFloorFacetABI,
  VaultOutflowFacetABI,
  ForcedSalePreviewFacetABI,
  OfferPriceGuardFacetABI,
  SignedOfferMatchFacetABI,
  LoanClockFacetABI,
  MarketLedgerFacetABI,
  InstantMarketFacetABI,
  InstantFillFacetABI,
  InstantTakeoverFacetABI,
  OfferMaterializeFacetABI,
  CollectionOfferFacetABI,
  ReadyBalanceFacetABI,
  FeeLevelsFacetABI,
  SettlementLegFacetABI,
  RecoveryClawbackFacetABI,
  CollateralConcentrationFacetABI,
  CollateralLienFacetABI,
  StandingInstructionFacetABI,
  IntegratorFacetABI,
  StandingOfferCheckFacetABI,
  ReferralFacetABI,
  LenderCashOutFacetABI,
  PositionWorthFacetABI,
  FallbackMatchLegFacetABI,
  OutflowLimitFacetABI,
  OutflowLimitConfigABI,
  SwapToRepaySettleFacetABI,
  TreasuryParkFacetABI,
  CollateralSwapFacetABI,
  CollateralSwapCheckFacetABI,
  LenderAdvanceFacetABI,
  LenderSideFacetABI,
  RateLinkFacetABI,
  SaleAdmissionFacetABI,
  BackstopAbsorbFacetABI,
  IntentPreviewFacetABI,
  ExitInstructionFacetABI,
  LendingBalanceFacetABI,
  BorrowingFacetABI,
  StandingInstructionPlanFacetABI,
  ExitInstructionSettingsFacetABI,
  EarlyWithdrawalSettleFacetABI,
  RewardStagingViewFacetABI,
  FlashLoanFacetABI,
  VaultRepayFacetABI,
  ClaimFacetABI,
  ClaimViewFacetABI,
  LenderIntentViewFacetABI,
  OracleFacetABI,
  OracleAdminFacetABI,
  VaultFactoryFacetABI,
  VaipakamNFTFacetABI,
  VaipakamNFTMetadataFacetABI,
  ProfileFacetABI,
  FeeEntitlementFacetABI,
  AdminFacetABI,
  AddCollateralFacetABI,
  PartialWithdrawalFacetABI,
  PrecloseFacetABI,
  PrecloseOffsetFacetABI,
  RefinanceFacetABI,
  EarlyWithdrawalFacetABI,
  EarlyWithdrawalDirectFacetABI,
  TreasuryFacetABI,
  PayrollFacetABI,
  DiamondLoupeFacetABI,
  MetricsFacetABI,
  MetricsDashboardFacetABI,
  VPFITokenFacetABI,
  VPFIDiscountFacetABI,
  VPFIDiscountAccumulatorFacetABI,
  MirrorTierReceiverFacetABI,
  ProtocolBroadcastFacetABI,
  InteractionRewardsFacetABI,
  RewardClaimFacetABI,
  PerkFacetABI,
  RewardHorizonSweepFacetABI,
  InteractionRewardsLensFacetABI,
  RewardReporterFacetABI,
  RewardAggregatorFacetABI,
  RewardBroadcastFacetABI,
  RewardRemittanceFacetABI,
  RewardRemittanceLensFacetABI,
  RewardRemitDestinationFacetABI,
  RewardCompensationDispatchFacetABI,
  RewardCommitmentFacetABI,
  RewardCustodyFacetABI,
  RewardReconciliationFacetABI,
  RewardIngressFacetABI,
  RewardEpochFacetABI,
  RewardEpochViewFacetABI,
  RewardStagingFacetABI,
  RewardStagingSettleFacetABI,
  RewardStagingDomainFacetABI,
  RewardClosureFacetABI,
  RewardEraFacetABI,
  ServiceCapacityFacetABI,
  OfferMatchIntentFacetABI,
  RepatriationFacetABI,
  ConfigFacetABI,
  NumeraireConfigFacetABI,
  LegalFacetABI,
  PrepayListingFacetABI,
  NFTPrepayListingFacetABI,
  NFTPrepayDutchListingFacetABI,
  NFTPrepayListingAtomicFacetABI,
  NFTPrepayAutoListFacetABI,
  DiamondCutFacetABI,
  AccessControlFacetABI,
  OwnershipFacetABI,
  ReceiverFacetABI,
  OfferAcceptFeeFacetABI,
  OfferAcceptTermsFacetABI,
  LoanOpenRecordFacetABI,
  CadenceAdmissionFacetABI,
  RewardClaimWalkFacetABI,
  VaipakamDiamondABI,
  RewardForfeitWalkFacetABI,
  RewardSweepWalkFacetABI,
  FlashLoanLiquidatorABI,
  KeeperBackupUpkeepABI,
  RiskPremiumRateModelABI,
  TestnetSanctionsOverlayABI,
  SanctionsListABI,
  SanctionsDelistingTimelockABI,
  SanctionsClearanceAttestorABI,
  TestnetSanctionsOracleStandInABI,
  VaipakamFeedRegistryABI,
  CcipMessengerABI,
  VaipakamRewardMessengerABI,
  VaipakamTimelockABI,
  VpfiReturnSenderABI,
  VpfiReturnReceiverABI,
  VaultBeaconABI,
  PositionNFTABI,
  ProtocolRegistryABI,
  PriceGuardABI,
  RateReferenceABI,
  RateReferenceReadsABI,
  VaipakamVaultImplementationABI,
  VaultProtectionABI,
  VaultRecoveryABI,
};

import type { Abi } from 'viem';
import DiamondAbiUnion from '../diamondAbi.json';

/** Combined ABI — all facet functions routed through the Diamond proxy.
 *
 *  UX3-008 — built at export time by `scripts/build-diamond-abi.mjs` from
 *  the facets listed in `scripts/diamond-facets.json`, plus the errors and
 *  events of the Diamond proxy contract itself (#2399), with EXACT duplicate
 *  entries removed. It used to be every facet ABI spread into one array
 *  here; each facet carries the shared errors and events it can surface, so
 *  three quarters of that array was repeats, shipped to every connected
 *  session. Dropping a byte-identical repeat cannot change what the ABI
 *  encodes or decodes. The per-facet ABIs above stay exported for consumers
 *  that want one facet's surface.
 *
 *  Kept as the JSON-inferred shape because the ethers `Interface`/
 *  `Contract` constructors want `JsonFragment[]` (which the JSON import
 *  matches), while viem wants the narrower `Abi`. Viem consumers cast via
 *  `DIAMOND_ABI_VIEM` below; ethers consumers pass `DIAMOND_ABI`
 *  directly. */
export const DIAMOND_ABI = DiamondAbiUnion;

/** Viem-typed alias for hooks using `encodeFunctionData` /
 *  `decodeFunctionResult` / `useReadContract`. Same data, narrower
 *  type so viem's type inference is happy. */
export const DIAMOND_ABI_VIEM = DIAMOND_ABI as unknown as Abi;
