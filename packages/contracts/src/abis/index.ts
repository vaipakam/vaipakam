import OfferCreateFacetABI from './facet/OfferCreateFacet';
// #396 v0.5 — gasless signed off-chain offer book fill surface.
import SignedOfferFacetABI from './facet/SignedOfferFacet';
// #393 v1 — LenderIntentVault standing-terms surface.
import LenderIntentFacetABI from './facet/LenderIntentFacet';
// #398 v1.5 — ERC-4626 aggregator adapter factory (facet) + the adapter impl
// (standalone per-aggregator contract; named export only, NOT spread into the
// combined Diamond ABI since its functions live on the adapter, not the Diamond).
import AggregatorAdapterFactoryFacetABI from './facet/AggregatorAdapterFactoryFacet';
import AggregatorAdapterImplementationABI from './AggregatorAdapterImplementation.json';
import ConsolidationFacetABI from './facet/ConsolidationFacet';
// #671 — self-sovereign progressive risk-access facet.
import RiskAccessFacetABI from './facet/RiskAccessFacet';
// #1104 — read-only risk preview cluster + cross-facet gate asserts, split
// off RiskAccessFacet for EIP-170 headroom.
import RiskPreviewFacetABI from './facet/RiskPreviewFacet';
// #1212 (E-10 Claim-All) — generic best-effort delegatecall batcher.
import MulticallFacetABI from './facet/MulticallFacet';
import OfferAcceptFacetABI from './facet/OfferAcceptFacet';
import OfferPreviewFacetABI from './facet/OfferPreviewFacet';
import OfferCancelFacetABI from './facet/OfferCancelFacet';
import OfferMatchFacetABI from './facet/OfferMatchFacet';
import OfferMutateFacetABI from './facet/OfferMutateFacet';
// T-086 Round-8 (#358) — borrow-OR-sell parallel-sale entry +
// non-destructive unwind. Carved off OfferCreateFacet so solc's viaIR
// jump-table reservation stays under the "Tag too large" ICE ceiling.
import OfferParallelSaleFacetABI from './facet/OfferParallelSaleFacet';
import LoanFacetABI from './facet/LoanFacet';
import RepayFacetABI from './facet/RepayFacet';
// Issue #66 — periodic-interest + NFT-rental daily-deduction cluster
// split out of RepayFacet to stay under the EIP-170 runtime-size limit.
import RepayPeriodicFacetABI from './facet/RepayPeriodicFacet';
// T-090 — Borrower-initiated swap-to-repay surface. Swaps collateral
// asset → principal asset and applies the proceeds to a full or partial
// loan repay in one transaction.
import SwapToRepayFacetABI from './facet/SwapToRepayFacet';
// #2416 — the partial swap-to-repay route, split off SwapToRepayFacet.
import SwapToRepayPartialFacetABI from './facet/SwapToRepayPartialFacet';
// T-090 v1.1 (#389) — intent-based swap-to-repay sibling facet.
import SwapToRepayIntentFacetABI from './facet/SwapToRepayIntentFacet';
// T-087 Sub 3.B — 1inch LOP v4 callback dispatcher.
import IntentDispatchFacetABI from './facet/IntentDispatchFacet';
import AutoLifecycleFacetABI from './facet/AutoLifecycleFacet';
import AutoLifecycleSettingsFacetABI from './facet/AutoLifecycleSettingsFacet';
import AutoExtendChargeFacetABI from './facet/AutoExtendChargeFacet';
import RateAuctionFacetABI from './facet/RateAuctionFacet';
import RateAuctionSettleFacetABI from './facet/RateAuctionSettleFacet';
import GraceSaleFacetABI from './facet/GraceSaleFacet';
import GraceNftSaleFacetABI from './facet/GraceNftSaleFacet';
import GraceSaleQuoteFacetABI from './facet/GraceSaleQuoteFacet';
import LastSaleFacetABI from './facet/LastSaleFacet';
import LastSaleViewFacetABI from './facet/LastSaleViewFacet';
import SafetyStepFacetABI from './facet/SafetyStepFacet';
import LoanTermsFacetABI from './facet/LoanTermsFacet';
import LoanChangeFacetABI from './facet/LoanChangeFacet';
import ClaimPartsFacetABI from './facet/ClaimPartsFacet';
import SharedTopUpFacetABI from './facet/SharedTopUpFacet';
import ReserveRefillFacetABI from './facet/ReserveRefillFacet';
import StandingInstructionStepFacetABI from './facet/StandingInstructionStepFacet';
import EncumbranceMutateFacetABI from './facet/EncumbranceMutateFacet';
import IntentConfigFacetABI from './facet/IntentConfigFacet';
import DefaultedFacetABI from './facet/DefaultedFacet';
import RiskFacetABI from './facet/RiskFacet';
import RiskMatchLiquidationFacetABI from './facet/RiskMatchLiquidationFacet';
// #1566 slice 2 — the liquidation-fallback custody host (vault-held custody row,
// `FallbackCustodyMoved`); the custody census reads `getFallbackCustody`.
import FallbackCustodyFacetABI from './facet/FallbackCustodyFacet';
// #2472 — the swap-attempt host (each failover swap attempt in its own frame).
import SwapAttemptFacetABI from './facet/SwapAttemptFacet';
// #2440 — the treasury fee host (every fee drawn from a wallet or a vault).
import TreasuryFeeFacetABI from './facet/TreasuryFeeFacet';
// #2419 — the valuation host (the one 1e18 numeraire-value rule).
import NumeraireValueFacetABI from './facet/NumeraireValueFacet';
// #2769 — the paid-notification fee host (charge + consent).
import NotificationFeeFacetABI from './facet/NotificationFeeFacet';
// #2795 — the forced-sale host (sized to the debt, lender first).
import ForcedSaleFacetABI from './facet/ForcedSaleFacet';
// #1841 — the sale-exit verdict host (both lender-exit routes, one rule).
import SaleExitVerdictFacetABI from './facet/SaleExitVerdictFacet';
// #1209 / #1808 — the seller-claim host (seller-first payout, claimAsSeller).
import SellerClaimFacetABI from './facet/SellerClaimFacet';
import LenderRecoveryFacetABI from './facet/LenderRecoveryFacet';
// #1558 — the refinance payoff-permit host (attach, remove, size).
import RefinancePayoffFacetABI from './facet/RefinancePayoffFacet';
// #2748 — the rate-model host (model, band, offer-rate clamp).
import RateModelFacetABI from './facet/RateModelFacet';
import RiskSplitLiquidationFacetABI from './facet/RiskSplitLiquidationFacet';
// The discounted liquidation route, moved off RiskFacet (EIP-170 headroom).
import RiskDiscountedLiquidationFacetABI from './facet/RiskDiscountedLiquidationFacet';
// Protected account mode and the depository vault.
import ProtectedAccountFacetABI from './facet/ProtectedAccountFacet';
import VaultPayoutFacetABI from './facet/VaultPayoutFacet';
import VaultDepositoryFacetABI from './facet/VaultDepositoryFacet';
import OfferBookFacetABI from './facet/OfferBookFacet';
import SaleFloorFacetABI from './facet/SaleFloorFacet';
import PriceRecordFacetABI from './facet/PriceRecordFacet';
import LiquidationFormFacetABI from './facet/LiquidationFormFacet';
import LoanFiguresFacetABI from './facet/LoanFiguresFacet';
import VaultOutflowFacetABI from './facet/VaultOutflowFacet';
import ForcedSalePreviewFacetABI from './facet/ForcedSalePreviewFacet';
import OfferPriceGuardFacetABI from './facet/OfferPriceGuardFacet';
import SignedOfferMatchFacetABI from './facet/SignedOfferMatchFacet';
import LoanClockFacetABI from './facet/LoanClockFacet';
import MarketLedgerFacetABI from './facet/MarketLedgerFacet';
import InstantMarketFacetABI from './facet/InstantMarketFacet';
import InstantFillFacetABI from './facet/InstantFillFacet';
import InstantTakeoverFacetABI from './facet/InstantTakeoverFacet';
import OfferMaterializeFacetABI from './facet/OfferMaterializeFacet';
import CollectionOfferFacetABI from './facet/CollectionOfferFacet';
import ReadyBalanceFacetABI from './facet/ReadyBalanceFacet';
import FeeLevelsFacetABI from './facet/FeeLevelsFacet';
import SettlementLegFacetABI from './facet/SettlementLegFacet';
import RecoveryClawbackFacetABI from './facet/RecoveryClawbackFacet';
import CollateralConcentrationFacetABI from './facet/CollateralConcentrationFacet';
import CollateralLienFacetABI from './facet/CollateralLienFacet';
import StandingInstructionFacetABI from './facet/StandingInstructionFacet';
import IntegratorFacetABI from './facet/IntegratorFacet';
import StandingOfferCheckFacetABI from './facet/StandingOfferCheckFacet';
import ReferralFacetABI from './facet/ReferralFacet';
import LenderCashOutFacetABI from './facet/LenderCashOutFacet';
import PositionWorthFacetABI from './facet/PositionWorthFacet';
import FallbackMatchLegFacetABI from './facet/FallbackMatchLegFacet';
import OutflowLimitFacetABI from './facet/OutflowLimitFacet';
import OutflowLimitViewFacetABI from './facet/OutflowLimitViewFacet';
import OutflowLimitConfigABI from './OutflowLimitConfig.json';
import SwapToRepaySettleFacetABI from './facet/SwapToRepaySettleFacet';
import TreasuryParkFacetABI from './facet/TreasuryParkFacet';
import CollateralSwapFacetABI from './facet/CollateralSwapFacet';
import CollateralSwapCheckFacetABI from './facet/CollateralSwapCheckFacet';
import ConfidenceTierFacetABI from './facet/ConfidenceTierFacet';
import ConfidenceReadingFacetABI from './facet/ConfidenceReadingFacet';
import LenderAdvanceFacetABI from './facet/LenderAdvanceFacet';
import LenderAdvanceRuleFacetABI from './facet/LenderAdvanceRuleFacet';
import LenderSideFacetABI from './facet/LenderSideFacet';
import RateLinkFacetABI from './facet/RateLinkFacet';
// #3843 — the sale reads, split off RiskPreviewFacet (EIP-170).
import SaleAdmissionFacetABI from './facet/SaleAdmissionFacet';
// #3843 — the standing-intent fill preview, split off RiskPreviewFacet.
import IntentPreviewFacetABI from './facet/IntentPreviewFacet';
import ExitInstructionFacetABI from './facet/ExitInstructionFacet';
import LendingBalanceFacetABI from './facet/LendingBalanceFacet';
import BorrowingFacetABI from './facet/BorrowingFacet';
import StandingInstructionPlanFacetABI from './facet/StandingInstructionPlanFacet';
import ExitInstructionSettingsFacetABI from './facet/ExitInstructionSettingsFacet';
import EarlyWithdrawalSettleFacetABI from './facet/EarlyWithdrawalSettleFacet';
import RewardStagingViewFacetABI from './facet/RewardStagingViewFacet';
import FlashLoanFacetABI from './facet/FlashLoanFacet';
import VaultRepayFacetABI from './facet/VaultRepayFacet';
import VaultAssetRepayFacetABI from './facet/VaultAssetRepayFacet';
import ClaimFacetABI from './facet/ClaimFacet';
import ClaimViewFacetABI from './facet/ClaimViewFacet';
import LenderIntentViewFacetABI from './facet/LenderIntentViewFacet';
import OracleFacetABI from './facet/OracleFacet';
import OracleAdminFacetABI from './facet/OracleAdminFacet';
import VaultFactoryFacetABI from './facet/VaultFactoryFacet';
import VaipakamNFTFacetABI from './facet/VaipakamNFTFacet';
import VaipakamNFTMetadataFacetABI from './facet/VaipakamNFTMetadataFacet';
import ProfileFacetABI from './facet/ProfileFacet';
import FeeEntitlementFacetABI from './facet/FeeEntitlementFacet';
import AdminFacetABI from './facet/AdminFacet';
import AddCollateralFacetABI from './facet/AddCollateralFacet';
import PartialWithdrawalFacetABI from './facet/PartialWithdrawalFacet';
import PrecloseFacetABI from './facet/PrecloseFacet';
import PrecloseOffsetFacetABI from './facet/PrecloseOffsetFacet';
import RefinanceFacetABI from './facet/RefinanceFacet';
import EarlyWithdrawalFacetABI from './facet/EarlyWithdrawalFacet';
import EarlyWithdrawalDirectFacetABI from './facet/EarlyWithdrawalDirectFacet';
import TreasuryFacetABI from './facet/TreasuryFacet';
import PayrollFacetABI from './facet/PayrollFacet';
import DiamondLoupeFacetABI from './facet/DiamondLoupeFacet';
import MetricsFacetABI from './facet/MetricsFacet';
import MetricsDashboardFacetABI from './facet/MetricsDashboardFacet';
import VPFITokenFacetABI from './facet/VPFITokenFacet';
import VPFIDiscountFacetABI from './facet/VPFIDiscountFacet';
// T-087 Sub 1.B — accumulator facet carved off LibVPFIDiscount.
import VPFIDiscountAccumulatorFacetABI from './facet/VPFIDiscountAccumulatorFacet';
// T-087 Sub 2.C — mirror-side tier-push receiver facet.
import MirrorTierReceiverFacetABI from './facet/MirrorTierReceiverFacet';
// T-087 Sub 2.D — protocol-funded mirror broadcast orchestrator.
import ProtocolBroadcastFacetABI from './facet/ProtocolBroadcastFacet';
import InteractionRewardsFacetABI from './facet/InteractionRewardsFacet';
// #1351 slice 2c — CLAIM entry points split off for EIP-170 headroom.
import RewardClaimFacetABI from './facet/RewardClaimFacet';
import PerkFacetABI from './facet/PerkFacet';
import RewardHorizonSweepFacetABI from './facet/RewardHorizonSweepFacet';
// #1306 follow-up — read-only lens split off InteractionRewardsFacet.
import InteractionRewardsLensFacetABI from './facet/InteractionRewardsLensFacet';
// #687-A removed the cross-chain VPFI buy contracts (VpfiBuyAdapter /
// VpfiBuyReceiver) along with the fixed-rate sale.
import RewardReporterFacetABI from './facet/RewardReporterFacet';
import RewardAggregatorFacetABI from './facet/RewardAggregatorFacet';
import RewardBroadcastFacetABI from './facet/RewardBroadcastFacet';
import RewardRemittanceFacetABI from './facet/RewardRemittanceFacet';
import RewardRemittanceLensFacetABI from './facet/RewardRemittanceLensFacet';
import RewardRemitDestinationFacetABI from './facet/RewardRemitDestinationFacet';
import RewardCompensationDispatchFacetABI from './facet/RewardCompensationDispatchFacet';
import RewardCommitmentFacetABI from './facet/RewardCommitmentFacet';
import RewardCustodyFacetABI from './facet/RewardCustodyFacet';
import RewardReconciliationFacetABI from './facet/RewardReconciliationFacet';
import RewardIngressFacetABI from './facet/RewardIngressFacet';
import RewardEpochFacetABI from './facet/RewardEpochFacet';
import RewardEpochViewFacetABI from './facet/RewardEpochViewFacet';
import RewardStagingFacetABI from './facet/RewardStagingFacet';
import RewardStagingSettleFacetABI from './facet/RewardStagingSettleFacet';
import RewardStagingDomainFacetABI from './facet/RewardStagingDomainFacet';
import RewardClosureFacetABI from './facet/RewardClosureFacet';
import RewardEraFacetABI from './facet/RewardEraFacet';
import ServiceCapacityFacetABI from './facet/ServiceCapacityFacet';
import OfferMatchIntentFacetABI from './facet/OfferMatchIntentFacet';
import RepatriationFacetABI from './facet/RepatriationFacet';
import ConfigFacetABI from './facet/ConfigFacet';
import NumeraireConfigFacetABI from './facet/NumeraireConfigFacet';
import LegalFacetABI from './facet/LegalFacet';
// T-086 step 5 — executor↔diamond trust boundary for Seaport
// prepay collateral sales (see contracts/src/seaport/CollateralListingExecutor.sol).
import PrepayListingFacetABI from './facet/PrepayListingFacet';
// T-086 step 6 — borrower-facing post / update / cancel / cancelExpired
// entry points for the FIXED-PRICE prepay listing flow.
import NFTPrepayListingFacetABI from './facet/NFTPrepayListingFacet';
// T-086 Round-5 Block B (#309) — Dutch-decay post + update sibling
// facet. Shares LibVaipakam storage with NFTPrepayListingFacet;
// split for solc jump-table budget reasons (see facet natspec).
import NFTPrepayDutchListingFacetABI from './facet/NFTPrepayDutchListingFacet';
// T-086 Round-6 / Block D (#345) — atomic match-rotation entry
// point via Seaport matchAdvancedOrders. Sibling facet sharing
// LibVaipakam storage with NFTPrepayListingFacet; kills the v1
// English-mode race window §15.3 deliberately accepted.
import NFTPrepayListingAtomicFacetABI from './facet/NFTPrepayListingAtomicFacet';
// T-086 Round-7 (#355) — permissionless grace-period
// `autoListAtFloorOnGrace` entry point. Sibling facet sharing
// LibVaipakam storage with the other three prepay-listing facets.
import NFTPrepayAutoListFacetABI from './facet/NFTPrepayAutoListFacet';
// #2394 — internal facets, exported so the Diamond ABI decodes every event
// and error the Diamond can emit (owner decision 2026-10-04).
import DiamondCutFacetABI from './facet/DiamondCutFacet';
import AccessControlFacetABI from './facet/AccessControlFacet';
import OwnershipFacetABI from './facet/OwnershipFacet';
import ReceiverFacetABI from './facet/ReceiverFacet';
import OfferAcceptFeeFacetABI from './facet/OfferAcceptFeeFacet';
import OfferAcceptTermsFacetABI from './facet/OfferAcceptTermsFacet';
import LoanOpenRecordFacetABI from './facet/LoanOpenRecordFacet';
import CadenceAdmissionFacetABI from './facet/CadenceAdmissionFacet';
import BasketFacetABI from './facet/BasketFacet';
import BasketOfferFacetABI from './facet/BasketOfferFacet';
import BasketLoanFacetABI from './facet/BasketLoanFacet';
import BasketAcceptFacetABI from './facet/BasketAcceptFacet';
import BasketSignedOfferFacetABI from './facet/BasketSignedOfferFacet';
import BasketSlotFacetABI from './facet/BasketSlotFacet';
import BasketSaleFacetABI from './facet/BasketSaleFacet';
import BasketLiquidationFacetABI from './facet/BasketLiquidationFacet';
import BasketReduceFacetABI from './facet/BasketReduceFacet';
import BasketReduceSaleFacetABI from './facet/BasketReduceSaleFacet';
import BasketOpenSaleFacetABI from './facet/BasketOpenSaleFacet';
import BasketOpenStepFacetABI from './facet/BasketOpenStepFacet';
import BasketHolderStepFacetABI from './facet/BasketHolderStepFacet';
import BasketExitFacetABI from './facet/BasketExitFacet';
import BasketExitPlanFacetABI from './facet/BasketExitPlanFacet';
import BasketInKindFacetABI from './facet/BasketInKindFacet';
import SignedCollectionOfferFacetABI from './facet/SignedCollectionOfferFacet';
import MatchPreviewFacetABI from './facet/MatchPreviewFacet';
import BasketMatchFacetABI from './facet/BasketMatchFacet';
import BasketSlotMatchFacetABI from './facet/BasketSlotMatchFacet';
import RewardClaimWalkFacetABI from './facet/RewardClaimWalkFacet';
// #2399 — the Diamond PROXY contract. Its errors and events (notably
// `FunctionDoesNotExist`, the fallback's revert for an unrouted selector) are
// merged into `DIAMOND_ABI` (`./diamond.ts`); its own constructor / fallback / receive are not.
import VaipakamDiamondABI from './VaipakamDiamond.json';
import RewardForfeitWalkFacetABI from './facet/RewardForfeitWalkFacet';
import RewardSweepWalkFacetABI from './facet/RewardSweepWalkFacet';
// FlashLoanLiquidationPath.md Phase 3 — standalone reference
// receiver. Named export only; deliberately NOT spread into
// DIAMOND_ABI (`./diamond.ts`) (it's not part of the diamond's selector set).
import FlashLoanLiquidatorABI from './FlashLoanLiquidator.json';
// #3361 — standalone keeper backup runner (Chainlink Automation). Named export
// only; not part of the diamond's selector set.
import KeeperBackupUpkeepABI from './KeeperBackupUpkeep.json';
// #394 Lever B — standalone dual-factor risk-premium rate model (an
// `IRateModel` registered via `RateModelFacet.setRateModel`). Named export only;
// deliberately NOT spread into DIAMOND_ABI (`./diamond.ts`) (not part of the diamond's
// selector set) — admin tooling / keeper call it as a separate contract.
import RiskPremiumRateModelABI from './RiskPremiumRateModel.json';
import TestnetSanctionsOverlayABI from './TestnetSanctionsOverlay.json';
import TestnetSequencerFeedABI from './TestnetSequencerFeed.json';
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
// The guard over the VPFI pool's limits (standalone; NOT a diamond facet): ops
// alerts read its token lanes and the governance page decodes an opening.
import VpfiPoolRateGovernorABI from './VpfiPoolRateGovernor.json';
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
// #4455 — the sequencer outage record (standalone).
import SequencerOutageRecordABI from './SequencerOutageRecord.json';
// #3337 part 1 — the RateReference (standalone).
import RateReferenceABI from './RateReference.json';
import RateReferenceReadsABI from './RateReferenceReads.json';
// #3379 B2 — the vault code and its protected-mode rules (standalone).
import VaipakamVaultImplementationABI from './VaipakamVaultImplementation.json';
import VaultProtectionABI from './VaultProtection.json';
import VaultProtectionReadsABI from './VaultProtectionReads.json';
import VaultLimitABI from './VaultLimit.json';
import VaultOwnLimitsABI from './VaultOwnLimits.json';
import PauseRecordABI from './PauseRecord.json';
import VaultCommitmentsABI from './VaultCommitments.json';
import VaultLedgerABI from './VaultLedger.json';
import VaultLoanLiensABI from './VaultLoanLiens.json';
import VaultNftArrivalABI from './VaultNftArrival.json';
import VaultListingLockersABI from './VaultListingLockers.json';
import ListingEscrowABI from './ListingEscrow.json';
import VaultRecoveryABI from './VaultRecovery.json';
import VaultReplacementABI from './VaultReplacement.json';


// #4443 — each facet's file holds its own entries (functions, and a
// constructor, receive or fallback where it has one); the platform's errors
// and events are written once, in `_shared.json`. `XFacetABI` is composed in
// `./facet/<Facet>.ts` as the facet's own entries followed by that one list,
// so each facet ABI decodes every platform error and event, including a revert
// that passed through a self-call from another facet. One module per facet
// lets a bundler put each ABI with the page that reads it. Standalone
// contracts and the proxy keep their whole ABI in their own file.
export { SHARED_ABI } from './withShared';

export {
  OfferCreateFacetABI,
  SignedOfferFacetABI,
  LenderIntentFacetABI,
  AggregatorAdapterFactoryFacetABI,
  AggregatorAdapterImplementationABI,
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
  GraceSaleFacetABI,
  GraceNftSaleFacetABI,
  GraceSaleQuoteFacetABI,
  LastSaleFacetABI,
  LastSaleViewFacetABI,
  SafetyStepFacetABI,
  LoanTermsFacetABI,
  LoanChangeFacetABI,
  ClaimPartsFacetABI,
  SharedTopUpFacetABI,
  ReserveRefillFacetABI,
  StandingInstructionStepFacetABI,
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
  LenderRecoveryFacetABI,
  RefinancePayoffFacetABI,
  RateModelFacetABI,
  RiskSplitLiquidationFacetABI,
  RiskDiscountedLiquidationFacetABI,
  ProtectedAccountFacetABI,
  VaultPayoutFacetABI,
  VaultDepositoryFacetABI,
  OfferBookFacetABI,
  SaleFloorFacetABI,
  PriceRecordFacetABI,
  LiquidationFormFacetABI,
  LoanFiguresFacetABI,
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
  OutflowLimitViewFacetABI,
  OutflowLimitConfigABI,
  SwapToRepaySettleFacetABI,
  TreasuryParkFacetABI,
  CollateralSwapFacetABI,
  CollateralSwapCheckFacetABI,
  ConfidenceTierFacetABI,
  ConfidenceReadingFacetABI,
  LenderAdvanceFacetABI,
  LenderAdvanceRuleFacetABI,
  LenderSideFacetABI,
  RateLinkFacetABI,
  SaleAdmissionFacetABI,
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
  VaultAssetRepayFacetABI,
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
  BasketFacetABI,
  BasketOfferFacetABI,
  BasketLoanFacetABI,
  BasketAcceptFacetABI,
  BasketSignedOfferFacetABI,
  BasketSlotFacetABI,
  BasketSaleFacetABI,
  BasketLiquidationFacetABI,
  BasketReduceFacetABI,
  BasketReduceSaleFacetABI,
  BasketOpenSaleFacetABI,
  BasketOpenStepFacetABI,
  BasketHolderStepFacetABI,
  BasketExitFacetABI,
  BasketExitPlanFacetABI,
  BasketInKindFacetABI,
  SignedCollectionOfferFacetABI,
  MatchPreviewFacetABI,
  BasketMatchFacetABI,
  BasketSlotMatchFacetABI,
  RewardClaimWalkFacetABI,
  VaipakamDiamondABI,
  RewardForfeitWalkFacetABI,
  RewardSweepWalkFacetABI,
  FlashLoanLiquidatorABI,
  KeeperBackupUpkeepABI,
  RiskPremiumRateModelABI,
  TestnetSanctionsOverlayABI,
  TestnetSequencerFeedABI,
  SanctionsListABI,
  SanctionsDelistingTimelockABI,
  SanctionsClearanceAttestorABI,
  TestnetSanctionsOracleStandInABI,
  VaipakamFeedRegistryABI,
  CcipMessengerABI,
  VpfiPoolRateGovernorABI,
  VaipakamRewardMessengerABI,
  VaipakamTimelockABI,
  VpfiReturnSenderABI,
  VpfiReturnReceiverABI,
  VaultBeaconABI,
  PositionNFTABI,
  ProtocolRegistryABI,
  PriceGuardABI,
  SequencerOutageRecordABI,
  RateReferenceABI,
  RateReferenceReadsABI,
  VaipakamVaultImplementationABI,
  VaultProtectionABI,
  VaultProtectionReadsABI,
  VaultLimitABI,
  VaultOwnLimitsABI,
  PauseRecordABI,
  VaultCommitmentsABI,
  VaultLedgerABI,
  VaultLoanLiensABI,
  VaultNftArrivalABI,
  VaultListingLockersABI,
  ListingEscrowABI,
  VaultRecoveryABI,
  VaultReplacementABI,
};

// The combined Diamond ABI lives in its own module and is re-exported, so a
// bundle that splits by page loads it only with the code that reads it
// (#4443): module code here that touched the JSON made every importer of
// this barrel load the whole union.
export { DIAMOND_ABI, DIAMOND_ABI_VIEM } from './diamond';
