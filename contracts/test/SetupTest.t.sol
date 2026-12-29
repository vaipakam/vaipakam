// src/test/SetupTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestExposure} from "./helpers/LibTestExposure.sol";
import {LibTestOutflow} from "./helpers/LibTestOutflow.sol";
import {LibTestVaultEndpoints} from "./helpers/LibTestVaultEndpoints.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {Test} from "forge-std/Test.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {console} from "forge-std/console.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {DiamondInterfacesInit} from "../src/DiamondInterfacesInit.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferParallelSaleFacet} from "../src/facets/OfferParallelSaleFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferAcceptFeeFacet} from "../src/facets/OfferAcceptFeeFacet.sol";
import {OfferAcceptTermsFacet} from "../src/facets/OfferAcceptTermsFacet.sol";
import {LoanOpenRecordFacet} from "../src/facets/LoanOpenRecordFacet.sol";
import {CadenceAdmissionFacet} from "../src/facets/CadenceAdmissionFacet.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketOfferFacet} from "../src/facets/BasketOfferFacet.sol";
import {BasketLoanFacet} from "../src/facets/BasketLoanFacet.sol";
import {BasketAcceptFacet} from "../src/facets/BasketAcceptFacet.sol";
import {BasketSignedOfferFacet} from "../src/facets/BasketSignedOfferFacet.sol";
import {BasketSlotFacet} from "../src/facets/BasketSlotFacet.sol";
import {BasketSaleFacet} from "../src/facets/BasketSaleFacet.sol";
import {BasketLiquidationFacet} from "../src/facets/BasketLiquidationFacet.sol";
import {BasketReduceFacet} from "../src/facets/BasketReduceFacet.sol";
import {BasketReduceSaleFacet} from "../src/facets/BasketReduceSaleFacet.sol";
import {BasketOpenSaleFacet} from "../src/facets/BasketOpenSaleFacet.sol";
import {BasketOpenStepFacet} from "../src/facets/BasketOpenStepFacet.sol";
import {BasketHolderStepFacet} from "../src/facets/BasketHolderStepFacet.sol";
import {BasketExitFacet} from "../src/facets/BasketExitFacet.sol";
import {BasketExitPlanFacet} from "../src/facets/BasketExitPlanFacet.sol";
import {BasketInKindFacet} from "../src/facets/BasketInKindFacet.sol";
import {SignedCollectionOfferFacet} from "../src/facets/SignedCollectionOfferFacet.sol";
import {MatchPreviewFacet} from "../src/facets/MatchPreviewFacet.sol";
import {BasketMatchFacet} from "../src/facets/BasketMatchFacet.sol";
import {BasketSlotMatchFacet} from "../src/facets/BasketSlotMatchFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {SwapToRepayFacet} from "../src/facets/SwapToRepayFacet.sol";
import {SwapToRepayPartialFacet} from "../src/facets/SwapToRepayPartialFacet.sol";
import {SwapToRepayIntentFacet} from "../src/facets/SwapToRepayIntentFacet.sol";
import {IntentDispatchFacet} from "../src/facets/IntentDispatchFacet.sol";
import {AutoLifecycleFacet} from "../src/facets/AutoLifecycleFacet.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {EncumbranceMutateFacet} from "../src/facets/EncumbranceMutateFacet.sol";
import {SignedOfferFacet} from "../src/facets/SignedOfferFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {AggregatorAdapterFactoryFacet} from "../src/facets/AggregatorAdapterFactoryFacet.sol";
import {IntentConfigFacet} from "../src/facets/IntentConfigFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {RiskSplitLiquidationFacet} from "../src/facets/RiskSplitLiquidationFacet.sol";
import {RiskDiscountedLiquidationFacet} from "../src/facets/RiskDiscountedLiquidationFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {VaultPayoutFacet} from "../src/facets/VaultPayoutFacet.sol";
import {IERC20 as IERC20Owned} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {OfferBookFacet} from "../src/facets/OfferBookFacet.sol";
import {SaleFloorFacet} from "../src/facets/SaleFloorFacet.sol";
import {LoanFiguresFacet} from "../src/facets/LoanFiguresFacet.sol";
import {LiquidationFormFacet} from "../src/facets/LiquidationFormFacet.sol";
import {PriceRecordFacet} from "../src/facets/PriceRecordFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {MarketLedgerFacet} from "../src/facets/MarketLedgerFacet.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {InstantFillFacet} from "../src/facets/InstantFillFacet.sol";
import {InstantTakeoverFacet} from "../src/facets/InstantTakeoverFacet.sol";
import {ReadyBalanceFacet} from "../src/facets/ReadyBalanceFacet.sol";
import {OfferMaterializeFacet} from "../src/facets/OfferMaterializeFacet.sol";
import {CollectionOfferFacet} from "../src/facets/CollectionOfferFacet.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {RecoveryClawbackFacet} from "../src/facets/RecoveryClawbackFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {RateLinkFacet} from "../src/facets/RateLinkFacet.sol";
import {SaleAdmissionFacet} from "../src/facets/SaleAdmissionFacet.sol";
import {IntentPreviewFacet} from "../src/facets/IntentPreviewFacet.sol";
import {CollateralLienFacet} from "../src/facets/CollateralLienFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {IntegratorFacet} from "../src/facets/IntegratorFacet.sol";
import {StandingOfferCheckFacet} from "../src/facets/StandingOfferCheckFacet.sol";
import {ReferralFacet} from "../src/facets/ReferralFacet.sol";
import {LenderCashOutFacet} from "../src/facets/LenderCashOutFacet.sol";
import {PositionWorthFacet} from "../src/facets/PositionWorthFacet.sol";
import {FallbackMatchLegFacet} from "../src/facets/FallbackMatchLegFacet.sol";
import {OutflowLimitFacet} from "../src/facets/OutflowLimitFacet.sol";
import {OutflowLimitViewFacet} from "../src/facets/OutflowLimitViewFacet.sol";
import {SwapToRepaySettleFacet} from "../src/facets/SwapToRepaySettleFacet.sol";
import {CollateralSwapFacet} from "../src/facets/CollateralSwapFacet.sol";
import {CollateralSwapCheckFacet} from "../src/facets/CollateralSwapCheckFacet.sol";
import {TreasuryParkFacet} from "../src/facets/TreasuryParkFacet.sol";
import {ConfidenceTierFacet} from "../src/facets/ConfidenceTierFacet.sol";
import {ConfidenceReadingFacet} from "../src/facets/ConfidenceReadingFacet.sol";
import {LenderAdvanceFacet} from "../src/facets/LenderAdvanceFacet.sol";
import {LenderAdvanceRuleFacet} from "../src/facets/LenderAdvanceRuleFacet.sol";
import {LenderSideFacet} from "../src/facets/LenderSideFacet.sol";
import {ExitInstructionFacet} from "../src/facets/ExitInstructionFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {StandingInstructionPlanFacet} from "../src/facets/StandingInstructionPlanFacet.sol";
import {ExitInstructionSettingsFacet} from "../src/facets/ExitInstructionSettingsFacet.sol";
import {FlashLoanFacet} from "../src/facets/FlashLoanFacet.sol";
import {VaultRepayFacet} from "../src/facets/VaultRepayFacet.sol";
import {VaultAssetRepayFacet} from "../src/facets/VaultAssetRepayFacet.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {TestOfferFloor} from "./helpers/TestOfferFloor.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {MetricsDashboardFacet} from "../src/facets/MetricsDashboardFacet.sol";
import {TreasuryFacet} from "../src/facets/TreasuryFacet.sol";
import {PayrollFacet} from "../src/facets/PayrollFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
 // For mock ERC20
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
 // For mock NFT
 // For rentable NFT
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
 // For cutting
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
 // For vault impl
import {ERC20Mock} from "../test/mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {HelperTest} from "./HelperTest.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferParallelSaleFacet} from "../src/facets/OfferParallelSaleFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {SignedOfferMatchFacet} from "../src/facets/SignedOfferMatchFacet.sol";
import {OfferMutateFacet} from "../src/facets/OfferMutateFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {console} from "forge-std/console.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {SwapToRepayFacet} from "../src/facets/SwapToRepayFacet.sol";
import {SwapToRepayIntentFacet} from "../src/facets/SwapToRepayIntentFacet.sol";
import {IntentDispatchFacet} from "../src/facets/IntentDispatchFacet.sol";
import {AutoLifecycleFacet} from "../src/facets/AutoLifecycleFacet.sol";
import {EncumbranceMutateFacet} from "../src/facets/EncumbranceMutateFacet.sol";
import {SignedOfferFacet} from "../src/facets/SignedOfferFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {AggregatorAdapterFactoryFacet} from "../src/facets/AggregatorAdapterFactoryFacet.sol";
import {ReceiverFacet} from "../src/facets/ReceiverFacet.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {RiskAccessFacet} from "../src/facets/RiskAccessFacet.sol";
import {RiskPreviewFacet} from "../src/facets/RiskPreviewFacet.sol";
import {MulticallFacet} from "../src/facets/MulticallFacet.sol";
import {FeeEntitlementFacet} from "../src/facets/FeeEntitlementFacet.sol";
import {IntentConfigFacet} from "../src/facets/IntentConfigFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {TreasuryFacet} from "../src/facets/TreasuryFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ZeroExProxyMock} from "./mocks/ZeroExProxyMock.sol";
import {MockZeroExLegacyAdapter} from "./mocks/MockZeroExLegacyAdapter.sol";
import {MockRentableNFT721} from "./mocks/MockRentableNFT721.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
// #229 — Close the remaining test-vs-prod facet drift. Post-#228
// SetupTest cut 27 production facets + TestMutatorFacet (test-only)
// = 28 cut[] entries; production cuts 36 (per
// DiamondFacetNames.cutFacetNames()) + DiamondCutFacet via
// constructor = 37 routed facets. The 9 production facets below
// were the gap.
//
// Why each is safe-additive (no init wiring required):
//   - DiamondLoupeFacet + OwnershipFacet — pure read surfaces.
//   - OracleAdminFacet — admin-only setters; deployer already holds
//     all roles via `initializeAccessControl()`.
//   - LegalFacet — sanctions oracle defaults to address(0)
//     (fail-open, per CLAUDE.md retail-deploy policy).
//   - VPFIDiscountFacet + StakingRewardsFacet + InteractionRewardsFacet
//     + RewardAggregatorFacet + RewardReporterFacet — state read on
//     demand from shared storage; zero defaults are valid for every
//     happy-path consumer.
import {DiamondLoupeFacet} from "../src/facets/DiamondLoupeFacet.sol";
import {OwnershipFacet} from "../src/facets/OwnershipFacet.sol";
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {LegalFacet} from "../src/facets/LegalFacet.sol";
import {VPFIDiscountFacet} from "../src/facets/VPFIDiscountFacet.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {MirrorTierReceiverFacet} from "../src/facets/MirrorTierReceiverFacet.sol";
import {ProtocolBroadcastFacet} from "../src/facets/ProtocolBroadcastFacet.sol";
import {RewardClaimFacet} from "../src/facets/RewardClaimFacet.sol";
import {RewardHorizonSweepFacet} from "../src/facets/RewardHorizonSweepFacet.sol";
import {PerkFacet} from "../src/facets/PerkFacet.sol";
import {RewardBroadcastFacet} from "../src/facets/RewardBroadcastFacet.sol";
import {InteractionRewardsFacet} from "../src/facets/InteractionRewardsFacet.sol";
import {InteractionRewardsLensFacet} from "../src/facets/InteractionRewardsLensFacet.sol";
import {RewardAggregatorFacet} from "../src/facets/RewardAggregatorFacet.sol";
import {RewardRemittanceFacet} from "../src/facets/RewardRemittanceFacet.sol";
import {RewardRemittanceLensFacet} from "../src/facets/RewardRemittanceLensFacet.sol";
import {RewardRemitDestinationFacet} from "../src/facets/RewardRemitDestinationFacet.sol";
import {RewardCustodyFacet} from "../src/facets/RewardCustodyFacet.sol";
import {RewardReconciliationFacet} from "../src/facets/RewardReconciliationFacet.sol";
import {RewardIngressFacet} from "../src/facets/RewardIngressFacet.sol";
import {RewardEpochFacet} from "../src/facets/RewardEpochFacet.sol";
import {RewardEpochViewFacet} from "../src/facets/RewardEpochViewFacet.sol";
import {RewardStagingFacet} from "../src/facets/RewardStagingFacet.sol";
import {RewardClaimWalkFacet} from "../src/facets/RewardClaimWalkFacet.sol";
import {RewardStagingSettleFacet} from "../src/facets/RewardStagingSettleFacet.sol";
import {RewardStagingDomainFacet} from "../src/facets/RewardStagingDomainFacet.sol";
import {RewardStagingViewFacet} from "../src/facets/RewardStagingViewFacet.sol";
import {AutoExtendChargeFacet} from "../src/facets/AutoExtendChargeFacet.sol";
import {RateAuctionFacet} from "../src/facets/RateAuctionFacet.sol";
import {RateAuctionSettleFacet} from "../src/facets/RateAuctionSettleFacet.sol";
import {GraceSaleFacet} from "../src/facets/GraceSaleFacet.sol";
import {GraceNftSaleFacet} from "../src/facets/GraceNftSaleFacet.sol";
import {GraceSaleQuoteFacet} from "../src/facets/GraceSaleQuoteFacet.sol";
import {LastSaleFacet} from "../src/facets/LastSaleFacet.sol";
import {ClaimPartsFacet} from "../src/facets/ClaimPartsFacet.sol";
import {LastSaleViewFacet} from "../src/facets/LastSaleViewFacet.sol";
import {SafetyStepFacet} from "../src/facets/SafetyStepFacet.sol";
import {LoanTermsFacet} from "../src/facets/LoanTermsFacet.sol";
import {LoanChangeFacet} from "../src/facets/LoanChangeFacet.sol";
import {SharedTopUpFacet} from "../src/facets/SharedTopUpFacet.sol";
import {ReserveRefillFacet} from "../src/facets/ReserveRefillFacet.sol";
import {StandingInstructionStepFacet} from "../src/facets/StandingInstructionStepFacet.sol";
import {EarlyWithdrawalSettleFacet} from "../src/facets/EarlyWithdrawalSettleFacet.sol";
import {RewardClosureFacet} from "../src/facets/RewardClosureFacet.sol";
import {RewardEraFacet} from "../src/facets/RewardEraFacet.sol";
import {ServiceCapacityFacet} from "../src/facets/ServiceCapacityFacet.sol";
import {OfferMatchIntentFacet} from "../src/facets/OfferMatchIntentFacet.sol";
import {FallbackCustodyFacet} from "../src/facets/FallbackCustodyFacet.sol";
import {SwapAttemptFacet} from "../src/facets/SwapAttemptFacet.sol";
import {TreasuryFeeFacet} from "../src/facets/TreasuryFeeFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {NotificationFeeFacet} from "../src/facets/NotificationFeeFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {OfferPriceGuardFacet} from "../src/facets/OfferPriceGuardFacet.sol";
import {SaleExitVerdictFacet} from "../src/facets/SaleExitVerdictFacet.sol";
import {SellerClaimFacet} from "../src/facets/SellerClaimFacet.sol";
import {LenderRecoveryFacet} from "../src/facets/LenderRecoveryFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {LenderIntentViewFacet} from "../src/facets/LenderIntentViewFacet.sol";
import {RefinancePayoffFacet} from "../src/facets/RefinancePayoffFacet.sol";
import {RateModelFacet} from "../src/facets/RateModelFacet.sol";
import {VaipakamNFTMetadataFacet} from "../src/facets/VaipakamNFTMetadataFacet.sol";
import {RewardSweepWalkFacet} from "../src/facets/RewardSweepWalkFacet.sol";
import {RewardForfeitWalkFacet} from "../src/facets/RewardForfeitWalkFacet.sol";
import {RewardCompensationDispatchFacet} from "../src/facets/RewardCompensationDispatchFacet.sol";
import {RewardCommitmentFacet} from "../src/facets/RewardCommitmentFacet.sol";
import {RepatriationFacet} from "../src/facets/RepatriationFacet.sol";
import {RewardReporterFacet} from "../src/facets/RewardReporterFacet.sol";
// #168 Track A — narrow (not yet close) the test-vs-prod drift. The
// production diamond cuts these four facets
// (DiamondFacetNames.cutFacetNames() + DeployDiamond.s.sol §5), but
// SetupTest historically omitted them. The drift forced every test
// that mutates a loan past creation (preclose / refinance / partial
// withdrawal / lender early-withdrawal) to roll its own bespoke
// `setUp`, which is exactly the duplication Track A is folding away.
// Same strict-additive pattern as the OfferMatchFacet addition for
// #173 (see the comment above the OfferMatchFacet cut below): no
// existing SetupTest consumer routes these selectors today, so adding
// the cuts can only add reachable surface — it can't break anything.
// The remaining 9-facet production gap is tracked as #229.
import {EarlyWithdrawalFacet} from "../src/facets/EarlyWithdrawalFacet.sol";
import {EarlyWithdrawalDirectFacet} from "../src/facets/EarlyWithdrawalDirectFacet.sol";
import {PartialWithdrawalFacet} from "../src/facets/PartialWithdrawalFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {PrecloseOffsetFacet} from "../src/facets/PrecloseOffsetFacet.sol";
import {PrepayListingFacet} from "../src/facets/PrepayListingFacet.sol";
import {NFTPrepayListingFacet} from "../src/facets/NFTPrepayListingFacet.sol";
import {NFTPrepayDutchListingFacet} from "../src/facets/NFTPrepayDutchListingFacet.sol";
import {NFTPrepayListingAtomicFacet} from "../src/facets/NFTPrepayListingAtomicFacet.sol";
import {NFTPrepayAutoListFacet} from "../src/facets/NFTPrepayAutoListFacet.sol";
import {RefinanceFacet} from "../src/facets/RefinanceFacet.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";

/// @dev #1566 slice 4 PR B — the one call the activation fixture needs from
///      whichever VPFI token a suite built: every suite that builds the token
///      makes the test contract its minter.
interface IVpfiMintableForTest {
    function mint(address to, uint256 amount) external;
    function approve(address spender, uint256 amount) external returns (bool);
}

contract SetupTest is Test {
    /// @dev Borrowing A — the borrowing `loanId` counts in (0 = none).
    ///      An external view: call it BEFORE a `vm.prank`, which a view call
    ///      would consume.
    function _bOf(uint256 loanId) internal view returns (uint256) {
        return BorrowingFacet(address(diamond)).borrowingOf(loanId);
    }

    VaipakamDiamond diamond;
    address owner;
    address lender; // User1
    address borrower; // User2
    // #662 — EIP-712 AcceptTerms signing keys for the two core actors. Seeded
    // via `makeAddrAndKey` (SAME deterministic address as `makeAddr`, plus the
    // private key) so every existing address-based assertion is unchanged while
    // `_signAndAcceptOffer` (HelperTest) can sign the acceptor's typed terms.
    uint256 lenderPk;
    uint256 borrowerPk;
    address mockERC20; // Liquid asset
    address mockCollateralERC20; // Second liquid asset (collateral leg — distinct from lending leg)
    address mockIlliquidERC20; // Illiquid asset
    address mockNft721; // Rentable NFT
    address mockZeroExProxy;
    uint256 constant KYC_THRESHOLD_USD = 2000 * 1e18;
    uint256 constant BASIS_POINTS = 10000;
    uint256 constant RENTAL_BUFFER_BPS = 500;
    uint256 constant MIN_HEALTH_FACTOR = 150 * 1e16; // 1.5 scaled

    // address constant ZERO_EX_PROXY = 0xDef1C0ded9bec7F1a1670819833240f027b25EfF;

    // Mock Oracle responses

    /// @dev Start this Diamond's reward clock at `block.timestamp` unless it
    ///      already runs. A canonical chain runs its clock before day reports
    ///      can reach it: Base refuses a report while its own clock is unset
    ///      (#2620), so a test standing a Diamond up as Base calls this first.
    function _ensureRewardClockLaunched() internal {
        if (InteractionRewardsLensFacet(address(diamond)).getInteractionLaunchTimestamp() == 0) {
            InteractionRewardsFacet(address(diamond)).setInteractionLaunchTimestamp(block.timestamp);
        }
    }
    /// @dev #4829 — answer every asset's effective liquidity tier with
    ///      `tier` (a selector-wide mock; a per-asset mock of the same read
    ///      still wins). Test tokens have no pools or confidence readings and
    ///      read tier 0, which the lowest tier allowed in a basket refuses
    ///      under every setting (VLT-179).
    function mockBasketTiers(uint8 tier) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector),
            abi.encode(tier)
        );
    }

    /// @dev #4829 — the basket suites' tier setup: every asset reads tier 1,
    ///      which keeps tier 0's liquidation line, so the basket figures the
    ///      suites assert do not move, and the lowest tier allowed in a
    ///      basket is set to 1, the value the deploy writes on a test network.
    function admitBasketTiers() internal {
        mockBasketTiers(1);
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketLowestTier(1);
    }

    function mockOracleLiquidity(
        address asset,
        LibVaipakam.LiquidityStatus status
    ) internal {
        // Use vm.mockCall for OracleFacet.checkLiquidity
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, asset),
            abi.encode(status)
        );
        // The same answer for the callers that must not be refused.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.liquidityAnswer.selector, asset),
            abi.encode(status, address(0))
        );
        // Also mock the execution-routing variant used by RiskFacet /
        // DefaultedFacet (README §1 two-layer liquidity model).
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidityOnActiveNetwork.selector, asset),
            abi.encode(status)
        );
    }

    function mockOraclePrice(
        address asset,
        uint256 price,
        uint8 decimals
    ) internal {
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, asset),
            abi.encode(price, decimals)
        );
    }

    // Facet addresses
    DiamondCutFacet cutFacet;
    OfferCreateFacet offerCreateFacet;
    OfferParallelSaleFacet offerParallelSaleFacet;
    OfferAcceptFacet offerAcceptFacet;
    OfferAcceptFeeFacet offerAcceptFeeFacet;
    OfferPreviewFacet offerPreviewFacet;
    OfferCancelFacet offerCancelFacet;
    // OfferMatchFacet — Range Orders Phase 1 matching surface (#46).
    // Production diamond cuts it (DiamondFacetNames §4 + DeployDiamond
    // step 5e); SetupTest's test diamond previously omitted it, which
    // was a latent drift between test and prod. Fix landed alongside
    // BorrowerPartialFillTest (#173) so matchOffers / previewMatch
    // become reachable from every test that inherits SetupTest.
    OfferMatchFacet offerMatchFacet;
    // OfferMutateFacet — #193 in-place modification surface
    // (setOfferAmount / setOfferRate / setOfferCollateral +
    // combined modifyOffer). Carved into its own facet mirroring
    // the OfferCancel / OfferMatch pattern; cut into the production
    // diamond at cuts[36] in DeployDiamond.s.sol.
    OfferMutateFacet offerMutateFacet;
    ProfileFacet profileFacet;
    OracleFacet oracleFacet;
    VaipakamNFTFacet nftFacet;
    VaultFactoryFacet vaultFacet;
    LoanFacet loanFacet;
    DefaultedFacet defaultFacet;
    RiskFacet riskFacet; // Added
    RiskMatchLiquidationFacet riskMatchLiquidationFacet;
    RiskSplitLiquidationFacet riskSplitLiquidationFacet;
    RiskDiscountedLiquidationFacet riskDiscountedLiquidationFacet;
    ProtectedAccountFacet protectedAccountFacet;
    VaultPayoutFacet vaultPayoutFacet;
    VaultDepositoryFacet vaultDepositoryFacet;
    OfferBookFacet offerBookFacet;
    SaleFloorFacet saleFloorFacet;
    VaultOutflowFacet vaultOutflowFacet;
    RepayFacet repayFacet;
    RepayPeriodicFacet repayPeriodicFacet;
    SwapToRepayFacet swapToRepayFacet;
    SwapToRepayPartialFacet swapToRepayPartialFacet;
    // T-090 v1.1 (#389) — intent-based swap-to-repay sibling facet.
    SwapToRepayIntentFacet swapToRepayIntentFacet;
    IntentDispatchFacet intentDispatchFacet;
    // T-092 Phase 1 (#499) — auto-lifecycle consent surface.
    AutoLifecycleFacet autoLifecycleFacet;
    AutoLifecycleSettingsFacet autoLifecycleSettingsFacet;
    EncumbranceMutateFacet encumbranceMutateFacet;
    // #396 v0.5 — gasless signed off-chain offer book fill surface.
    SignedOfferFacet signedOfferFacet;
    // #393 v1 — LenderIntentVault standing-terms surface.
    LenderIntentFacet lenderIntentFacet;
    // #398 v1.5 — per-aggregator ERC-4626 adapter factory.
    AggregatorAdapterFactoryFacet aggregatorAdapterFactoryFacet;
    // #594 — consolidation primitive: Diamond NFT receiver + standalone entries.
    ReceiverFacet receiverFacet;
    ConsolidationFacet consolidationFacet;
    // #671 — self-sovereign progressive risk-access facet.
    RiskAccessFacet riskAccessFacet;
    RiskPreviewFacet riskPreviewFacet;
    // #1212 (E-10 Claim-All) — generic delegatecall batcher.
    MulticallFacet multicallFacet;
    FeeEntitlementFacet feeEntitlementFacet;
    IntentConfigFacet intentConfigFacet;
    AdminFacet adminFacet;
    ClaimFacet claimFacet;
    AddCollateralFacet addCollateralFacet;
    AccessControlFacet accessControlFacet;
    MetricsFacet metricsFacet;
    MetricsDashboardFacet metricsDashboardFacet;
    TreasuryFacet treasuryFacet;
    PayrollFacet payrollFacet;
    VPFITokenFacet vpfiTokenFacet;
    TestMutatorFacet testMutatorFacet;
    ConfigFacet configFacet;
    NumeraireConfigFacet numeraireConfigFacet;
    // #168 Track A — Phase-2 facet quartet routed to close the
    // test-vs-prod drift. Imports + cut entries below.
    EarlyWithdrawalFacet earlyWithdrawalFacet;
    EarlyWithdrawalDirectFacet earlyWithdrawalDirectFacet;
    PartialWithdrawalFacet partialWithdrawalFacet;
    PrecloseFacet precloseFacet;
    PrecloseOffsetFacet precloseOffsetFacet;
    PrepayListingFacet prepayListingFacet;
    NFTPrepayListingFacet nftPrepayListingFacet;
    NFTPrepayDutchListingFacet nftPrepayDutchListingFacet;
    NFTPrepayListingAtomicFacet nftPrepayListingAtomicFacet;
    NFTPrepayAutoListFacet nftPrepayAutoListFacet;
    RefinanceFacet refinanceFacet;
    // #229 — final 9-facet superset closure.
    DiamondLoupeFacet diamondLoupeFacet;
    OwnershipFacet ownershipFacet;
    OracleAdminFacet oracleAdminFacet;
    LegalFacet legalFacet;
    VPFIDiscountFacet vpfiDiscountFacet;
    VPFIDiscountAccumulatorFacet vpfiDiscountAccumulatorFacet;
    MirrorTierReceiverFacet mirrorTierReceiverFacet;
    ProtocolBroadcastFacet protocolBroadcastFacet;
    InteractionRewardsFacet interactionRewardsFacet;
    RewardClaimFacet rewardClaimFacet;
    RewardHorizonSweepFacet rewardHorizonSweepFacet;
    PerkFacet perkFacet;
    RewardBroadcastFacet rewardBroadcastFacet;
    InteractionRewardsLensFacet interactionRewardsLensFacet;
    RewardAggregatorFacet rewardAggregatorFacet;
    RewardRemittanceFacet rewardRemittanceFacet;
    RewardRemittanceLensFacet rewardRemittanceLensFacet;
    RewardRemitDestinationFacet rewardRemitDestinationFacet;
    RewardCustodyFacet rewardCustodyFacet;
    RewardReconciliationFacet rewardReconciliationFacet;
    RewardIngressFacet rewardIngressFacet;
    RewardEpochFacet rewardEpochFacet;
    RewardEpochViewFacet rewardEpochViewFacet;
    RewardStagingFacet rewardStagingFacet;
    RewardClaimWalkFacet rewardClaimWalkFacet;
    RewardSweepWalkFacet rewardSweepWalkFacet;
    RewardForfeitWalkFacet rewardForfeitWalkFacet;
    RewardStagingSettleFacet rewardStagingSettleFacet;
    RewardStagingDomainFacet rewardStagingDomainFacet;
    RewardClosureFacet rewardClosureFacet;
    RewardEraFacet rewardEraFacet;
    ServiceCapacityFacet serviceCapacityFacet;
    OfferMatchIntentFacet offerMatchIntentFacet;
    FallbackCustodyFacet fallbackCustodyFacet;
    SwapAttemptFacet swapAttemptFacet;
    TreasuryFeeFacet treasuryFeeFacet;
    NumeraireValueFacet numeraireValueFacet;
    NotificationFeeFacet notificationFeeFacet;
    ForcedSaleFacet forcedSaleFacet;
    ForcedSalePreviewFacet forcedSalePreviewFacet;
    OfferPriceGuardFacet offerPriceGuardFacet;
    SignedOfferMatchFacet signedOfferMatchFacet;
    LoanClockFacet loanClockFacet;
    MarketLedgerFacet marketLedgerFacet;
    InstantMarketFacet instantMarketFacet;
    InstantFillFacet instantFillFacet;
    InstantTakeoverFacet instantTakeoverFacet;
    ReadyBalanceFacet readyBalanceFacet;
    OfferMaterializeFacet offerMaterializeFacet;
    CollectionOfferFacet collectionOfferFacet;
    FeeLevelsFacet feeLevelsFacet;
    SettlementLegFacet settlementLegFacet;
    RecoveryClawbackFacet recoveryClawbackFacet;
    CollateralConcentrationFacet collateralConcentrationFacet;
    CollateralLienFacet collateralLienFacet;
    SaleExitVerdictFacet saleExitVerdictFacet;
    SellerClaimFacet sellerClaimFacet;
    RefinancePayoffFacet refinancePayoffFacet;
    RateModelFacet rateModelFacet;
    VaipakamNFTMetadataFacet nftMetadataFacet;
    RewardCompensationDispatchFacet rewardCompensationDispatchFacet;
    RewardCommitmentFacet rewardCommitmentFacet;
    RepatriationFacet repatriationFacet;
    RewardReporterFacet rewardReporterFacet;
    HelperTest helperTest;

    // Vault impl
    VaipakamVaultImplementation vaultImpl;

    /// @dev Applies the test Diamond's cut in its own frame. Encoding a
    ///      `FacetCut[]` (an array of structs that each hold an array) is a
    ///      deep nested loop; run inside {setupHelper}'s frame, with that
    ///      function's live values beneath it, it landed one slot over the
    ///      stack limit in some compile units (#2876).
    function _applyDiamondCut(IDiamondCut.FacetCut[] memory cuts) private {
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    /// @dev #3205 part 2 — what `who` now owns of `token`: its wallet plus the
    ///      free money credited to its vault. Claims, the lender share of an
    ///      open loan's repayment and new principal land in the payee's vault
    ///      as free money (withdrawable at once), while incentives still pay a
    ///      wallet, so a "who received it" assertion reads both.
    function _owned(address who, address token) internal view returns (uint256) {
        return IERC20Owned(token).balanceOf(who)
            + VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, token, 0);
    }

    /// @dev Payout rule (2026-11-19): what a party is paid lands in its vault
    ///      as free balance. This reads that free (depository) balance of
    ///      `asset` (ERC-20) for `user`.
    function _vaultFree(address user, address asset) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(user, asset, 0);
    }

    function setupHelper() public {
        owner = address(this);
        (lender, lenderPk) = makeAddrAndKey("lender");
        (borrower, borrowerPk) = makeAddrAndKey("borrower");

        // Deploy mocks
        mockERC20 = address(new ERC20Mock("MockLiquid", "MLQ", 18));
        mockCollateralERC20 = address(new ERC20Mock("MockCollateral", "MCK", 18));
        mockIlliquidERC20 = address(new ERC20Mock("MockIlliquid", "MIL", 18));
        mockNft721 = address(new MockRentableNFT721());
        mockZeroExProxy = address(new ZeroExProxyMock());
        address allowanceTarget = mockZeroExProxy; //makeAddr("allowanceTarget"); // Mock for tests
        console.log("mockZeroExProxy: ", mockZeroExProxy);

        // Mint some assets
        ERC20Mock(mockERC20).mint(lender, 100000 ether);
        ERC20Mock(mockERC20).mint(borrower, 100000 ether);
        ERC20Mock(mockCollateralERC20).mint(lender, 100000 ether);
        ERC20Mock(mockCollateralERC20).mint(borrower, 100000 ether);
        // ERC20Mock(mockIlliquidERC20).mint(lender, 100000 ether);
        ERC20Mock(mockIlliquidERC20).mint(borrower, 100000 ether);
        MockRentableNFT721(mockNft721).mint(lender, 1);

        // Mint output tokens to mock (e.g., principalAsset)
        ERC20Mock(mockERC20).mint(address(mockZeroExProxy), 1000000 ether); // Enough for proceeds
        ERC20Mock(mockCollateralERC20).mint(address(mockZeroExProxy), 1000000 ether);

        // Set mock rate if needed (e.g., for liqBonus)
        ZeroExProxyMock(address(mockZeroExProxy)).setRate(11, 10); // 10% more for profit

        // Deploy facets
        cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        // From the artifact, so the Diamond's creation code is not embedded in
        // every suite that inherits this one (solc "Tag too large", #4537 A3a).
        diamond = VaipakamDiamond(
            payable(ArtifactDeploy.deploy(type(VaipakamDiamond).name, abi.encode(owner, address(cutFacet))))
        );

        offerCreateFacet = OfferCreateFacet(ArtifactDeploy.deploy(type(OfferCreateFacet).name));
        offerParallelSaleFacet = OfferParallelSaleFacet(ArtifactDeploy.deploy(type(OfferParallelSaleFacet).name));
        offerAcceptFacet = OfferAcceptFacet(ArtifactDeploy.deploy(type(OfferAcceptFacet).name));
        offerAcceptFeeFacet = OfferAcceptFeeFacet(ArtifactDeploy.deploy(type(OfferAcceptFeeFacet).name));
        offerPreviewFacet = OfferPreviewFacet(ArtifactDeploy.deploy(type(OfferPreviewFacet).name));
        offerCancelFacet = OfferCancelFacet(ArtifactDeploy.deploy(type(OfferCancelFacet).name));
        offerMatchFacet = OfferMatchFacet(ArtifactDeploy.deploy(type(OfferMatchFacet).name));
        offerMutateFacet = OfferMutateFacet(ArtifactDeploy.deploy(type(OfferMutateFacet).name));
        profileFacet = ProfileFacet(ArtifactDeploy.deploy(type(ProfileFacet).name));
        oracleFacet = OracleFacet(ArtifactDeploy.deploy(type(OracleFacet).name));
        nftFacet = VaipakamNFTFacet(ArtifactDeploy.deploy(type(VaipakamNFTFacet).name));
        vaultFacet = VaultFactoryFacet(ArtifactDeploy.deploy(type(VaultFactoryFacet).name));
        loanFacet = LoanFacet(ArtifactDeploy.deploy(type(LoanFacet).name));
        defaultFacet = DefaultedFacet(ArtifactDeploy.deploy(type(DefaultedFacet).name));
        riskFacet = RiskFacet(ArtifactDeploy.deploy(type(RiskFacet).name));
        riskMatchLiquidationFacet = RiskMatchLiquidationFacet(ArtifactDeploy.deploy(type(RiskMatchLiquidationFacet).name));
        riskSplitLiquidationFacet = RiskSplitLiquidationFacet(ArtifactDeploy.deploy(type(RiskSplitLiquidationFacet).name));
        riskDiscountedLiquidationFacet = RiskDiscountedLiquidationFacet(ArtifactDeploy.deploy(type(RiskDiscountedLiquidationFacet).name));
        protectedAccountFacet = ProtectedAccountFacet(ArtifactDeploy.deploy(type(ProtectedAccountFacet).name));
        vaultPayoutFacet = VaultPayoutFacet(ArtifactDeploy.deploy(type(VaultPayoutFacet).name));
        vaultDepositoryFacet = VaultDepositoryFacet(ArtifactDeploy.deploy(type(VaultDepositoryFacet).name));
        offerBookFacet = OfferBookFacet(ArtifactDeploy.deploy(type(OfferBookFacet).name));
        saleFloorFacet = SaleFloorFacet(ArtifactDeploy.deploy(type(SaleFloorFacet).name));
        vaultOutflowFacet = VaultOutflowFacet(ArtifactDeploy.deploy(type(VaultOutflowFacet).name));
        repayFacet = RepayFacet(ArtifactDeploy.deploy(type(RepayFacet).name));
        repayPeriodicFacet = RepayPeriodicFacet(ArtifactDeploy.deploy(type(RepayPeriodicFacet).name));
        swapToRepayFacet = SwapToRepayFacet(ArtifactDeploy.deploy(type(SwapToRepayFacet).name));
        swapToRepayPartialFacet = SwapToRepayPartialFacet(ArtifactDeploy.deploy(type(SwapToRepayPartialFacet).name));
        swapToRepayIntentFacet = SwapToRepayIntentFacet(ArtifactDeploy.deploy(type(SwapToRepayIntentFacet).name));
        intentDispatchFacet = IntentDispatchFacet(ArtifactDeploy.deploy(type(IntentDispatchFacet).name));
        autoLifecycleFacet = AutoLifecycleFacet(ArtifactDeploy.deploy(type(AutoLifecycleFacet).name));
        autoLifecycleSettingsFacet = AutoLifecycleSettingsFacet(ArtifactDeploy.deploy(type(AutoLifecycleSettingsFacet).name));
        encumbranceMutateFacet = EncumbranceMutateFacet(ArtifactDeploy.deploy(type(EncumbranceMutateFacet).name));
        signedOfferFacet = SignedOfferFacet(ArtifactDeploy.deploy(type(SignedOfferFacet).name));
        lenderIntentFacet = LenderIntentFacet(ArtifactDeploy.deploy(type(LenderIntentFacet).name));
        aggregatorAdapterFactoryFacet = AggregatorAdapterFactoryFacet(ArtifactDeploy.deploy(type(AggregatorAdapterFactoryFacet).name));
        receiverFacet = ReceiverFacet(ArtifactDeploy.deploy(type(ReceiverFacet).name));
        consolidationFacet = ConsolidationFacet(ArtifactDeploy.deploy(type(ConsolidationFacet).name));
        riskAccessFacet = RiskAccessFacet(ArtifactDeploy.deploy(type(RiskAccessFacet).name));
        riskPreviewFacet = RiskPreviewFacet(ArtifactDeploy.deploy(type(RiskPreviewFacet).name));
        multicallFacet = MulticallFacet(ArtifactDeploy.deploy(type(MulticallFacet).name));
        feeEntitlementFacet = FeeEntitlementFacet(ArtifactDeploy.deploy(type(FeeEntitlementFacet).name));
        intentConfigFacet = IntentConfigFacet(ArtifactDeploy.deploy(type(IntentConfigFacet).name));
        adminFacet = AdminFacet(ArtifactDeploy.deploy(type(AdminFacet).name));
        claimFacet = ClaimFacet(ArtifactDeploy.deploy(type(ClaimFacet).name));
        addCollateralFacet = AddCollateralFacet(ArtifactDeploy.deploy(type(AddCollateralFacet).name));
        accessControlFacet = AccessControlFacet(ArtifactDeploy.deploy(type(AccessControlFacet).name));
        metricsFacet = MetricsFacet(ArtifactDeploy.deploy(type(MetricsFacet).name));
        metricsDashboardFacet = MetricsDashboardFacet(ArtifactDeploy.deploy(type(MetricsDashboardFacet).name));
        treasuryFacet = TreasuryFacet(ArtifactDeploy.deploy(type(TreasuryFacet).name));
        payrollFacet = PayrollFacet(ArtifactDeploy.deploy(type(PayrollFacet).name));
        vpfiTokenFacet = VPFITokenFacet(ArtifactDeploy.deploy(type(VPFITokenFacet).name));
        testMutatorFacet = TestMutatorFacet(ArtifactDeploy.deploy(type(TestMutatorFacet).name));
        configFacet = ConfigFacet(ArtifactDeploy.deploy(type(ConfigFacet).name));
        numeraireConfigFacet = NumeraireConfigFacet(ArtifactDeploy.deploy(type(NumeraireConfigFacet).name));
        // #168 Track A — Phase-2 facet quartet construction (cut below).
        earlyWithdrawalFacet = EarlyWithdrawalFacet(ArtifactDeploy.deploy(type(EarlyWithdrawalFacet).name));
        // #1780 — the direct lender-exit route, split off for EIP-170.
        earlyWithdrawalDirectFacet = EarlyWithdrawalDirectFacet(ArtifactDeploy.deploy(type(EarlyWithdrawalDirectFacet).name));
        partialWithdrawalFacet = PartialWithdrawalFacet(ArtifactDeploy.deploy(type(PartialWithdrawalFacet).name));
        precloseFacet = PrecloseFacet(ArtifactDeploy.deploy(type(PrecloseFacet).name));
        precloseOffsetFacet = PrecloseOffsetFacet(ArtifactDeploy.deploy(type(PrecloseOffsetFacet).name));
        prepayListingFacet = PrepayListingFacet(ArtifactDeploy.deploy(type(PrepayListingFacet).name));
        nftPrepayListingFacet = NFTPrepayListingFacet(ArtifactDeploy.deploy(type(NFTPrepayListingFacet).name));
        nftPrepayDutchListingFacet = NFTPrepayDutchListingFacet(ArtifactDeploy.deploy(type(NFTPrepayDutchListingFacet).name));
        nftPrepayListingAtomicFacet = NFTPrepayListingAtomicFacet(ArtifactDeploy.deploy(type(NFTPrepayListingAtomicFacet).name));
        nftPrepayAutoListFacet = NFTPrepayAutoListFacet(ArtifactDeploy.deploy(type(NFTPrepayAutoListFacet).name));
        refinanceFacet = RefinanceFacet(ArtifactDeploy.deploy(type(RefinanceFacet).name));
        // #229 — final 9-facet superset closure (cut below).
        diamondLoupeFacet = DiamondLoupeFacet(ArtifactDeploy.deploy(type(DiamondLoupeFacet).name));
        ownershipFacet = OwnershipFacet(ArtifactDeploy.deploy(type(OwnershipFacet).name));
        oracleAdminFacet = OracleAdminFacet(ArtifactDeploy.deploy(type(OracleAdminFacet).name));
        legalFacet = LegalFacet(ArtifactDeploy.deploy(type(LegalFacet).name));
        vpfiDiscountFacet = VPFIDiscountFacet(ArtifactDeploy.deploy(type(VPFIDiscountFacet).name));
        vpfiDiscountAccumulatorFacet = VPFIDiscountAccumulatorFacet(ArtifactDeploy.deploy(type(VPFIDiscountAccumulatorFacet).name));
        mirrorTierReceiverFacet = MirrorTierReceiverFacet(ArtifactDeploy.deploy(type(MirrorTierReceiverFacet).name));
        protocolBroadcastFacet = ProtocolBroadcastFacet(ArtifactDeploy.deploy(type(ProtocolBroadcastFacet).name));
        interactionRewardsFacet = InteractionRewardsFacet(ArtifactDeploy.deploy(type(InteractionRewardsFacet).name));
        rewardClaimFacet = RewardClaimFacet(ArtifactDeploy.deploy(type(RewardClaimFacet).name));
        rewardHorizonSweepFacet = RewardHorizonSweepFacet(ArtifactDeploy.deploy(type(RewardHorizonSweepFacet).name));
        perkFacet = PerkFacet(ArtifactDeploy.deploy(type(PerkFacet).name));
        rewardBroadcastFacet = RewardBroadcastFacet(ArtifactDeploy.deploy(type(RewardBroadcastFacet).name));
        interactionRewardsLensFacet = InteractionRewardsLensFacet(ArtifactDeploy.deploy(type(InteractionRewardsLensFacet).name));
        rewardAggregatorFacet = RewardAggregatorFacet(ArtifactDeploy.deploy(type(RewardAggregatorFacet).name));
        rewardRemittanceFacet = RewardRemittanceFacet(ArtifactDeploy.deploy(type(RewardRemittanceFacet).name));
        rewardRemittanceLensFacet = RewardRemittanceLensFacet(ArtifactDeploy.deploy(type(RewardRemittanceLensFacet).name));
        rewardRemitDestinationFacet = RewardRemitDestinationFacet(ArtifactDeploy.deploy(type(RewardRemitDestinationFacet).name));
        rewardCustodyFacet = RewardCustodyFacet(ArtifactDeploy.deploy(type(RewardCustodyFacet).name));
        rewardReconciliationFacet = RewardReconciliationFacet(ArtifactDeploy.deploy(type(RewardReconciliationFacet).name));
        rewardIngressFacet = RewardIngressFacet(ArtifactDeploy.deploy(type(RewardIngressFacet).name));
        rewardEpochFacet = RewardEpochFacet(ArtifactDeploy.deploy(type(RewardEpochFacet).name));
        rewardEpochViewFacet = RewardEpochViewFacet(ArtifactDeploy.deploy(type(RewardEpochViewFacet).name));
        rewardStagingFacet = RewardStagingFacet(ArtifactDeploy.deploy(type(RewardStagingFacet).name));
        rewardClaimWalkFacet = RewardClaimWalkFacet(ArtifactDeploy.deploy(type(RewardClaimWalkFacet).name));
        rewardSweepWalkFacet = RewardSweepWalkFacet(ArtifactDeploy.deploy(type(RewardSweepWalkFacet).name));
        rewardForfeitWalkFacet = RewardForfeitWalkFacet(ArtifactDeploy.deploy(type(RewardForfeitWalkFacet).name));
        rewardStagingSettleFacet = RewardStagingSettleFacet(ArtifactDeploy.deploy(type(RewardStagingSettleFacet).name));
        rewardStagingDomainFacet = RewardStagingDomainFacet(ArtifactDeploy.deploy(type(RewardStagingDomainFacet).name));
        rewardClosureFacet = RewardClosureFacet(ArtifactDeploy.deploy(type(RewardClosureFacet).name));
        rewardEraFacet = RewardEraFacet(ArtifactDeploy.deploy(type(RewardEraFacet).name));
        serviceCapacityFacet = ServiceCapacityFacet(ArtifactDeploy.deploy(type(ServiceCapacityFacet).name));
        offerMatchIntentFacet = OfferMatchIntentFacet(ArtifactDeploy.deploy(type(OfferMatchIntentFacet).name));
        fallbackCustodyFacet = FallbackCustodyFacet(ArtifactDeploy.deploy(type(FallbackCustodyFacet).name));
        swapAttemptFacet = SwapAttemptFacet(ArtifactDeploy.deploy(type(SwapAttemptFacet).name));
        treasuryFeeFacet = TreasuryFeeFacet(ArtifactDeploy.deploy(type(TreasuryFeeFacet).name));
        numeraireValueFacet = NumeraireValueFacet(ArtifactDeploy.deploy(type(NumeraireValueFacet).name));
        notificationFeeFacet = NotificationFeeFacet(ArtifactDeploy.deploy(type(NotificationFeeFacet).name));
        forcedSaleFacet = ForcedSaleFacet(ArtifactDeploy.deploy(type(ForcedSaleFacet).name));
        forcedSalePreviewFacet = ForcedSalePreviewFacet(ArtifactDeploy.deploy(type(ForcedSalePreviewFacet).name));
        offerPriceGuardFacet = OfferPriceGuardFacet(ArtifactDeploy.deploy(type(OfferPriceGuardFacet).name));
        signedOfferMatchFacet = SignedOfferMatchFacet(ArtifactDeploy.deploy(type(SignedOfferMatchFacet).name));
        loanClockFacet = LoanClockFacet(ArtifactDeploy.deploy(type(LoanClockFacet).name));
        marketLedgerFacet = MarketLedgerFacet(ArtifactDeploy.deploy(type(MarketLedgerFacet).name));
        instantMarketFacet = InstantMarketFacet(ArtifactDeploy.deploy(type(InstantMarketFacet).name));
        instantFillFacet = InstantFillFacet(ArtifactDeploy.deploy(type(InstantFillFacet).name));
        instantTakeoverFacet = InstantTakeoverFacet(ArtifactDeploy.deploy(type(InstantTakeoverFacet).name));
        readyBalanceFacet = ReadyBalanceFacet(ArtifactDeploy.deploy(type(ReadyBalanceFacet).name));
        offerMaterializeFacet = OfferMaterializeFacet(ArtifactDeploy.deploy(type(OfferMaterializeFacet).name));
        collectionOfferFacet = CollectionOfferFacet(ArtifactDeploy.deploy(type(CollectionOfferFacet).name));
        feeLevelsFacet = FeeLevelsFacet(ArtifactDeploy.deploy(type(FeeLevelsFacet).name));
        settlementLegFacet = SettlementLegFacet(ArtifactDeploy.deploy(type(SettlementLegFacet).name));
        recoveryClawbackFacet = RecoveryClawbackFacet(ArtifactDeploy.deploy(type(RecoveryClawbackFacet).name));
        collateralConcentrationFacet =
            CollateralConcentrationFacet(ArtifactDeploy.deploy(type(CollateralConcentrationFacet).name));
        collateralLienFacet = CollateralLienFacet(ArtifactDeploy.deploy(type(CollateralLienFacet).name));
        saleExitVerdictFacet = SaleExitVerdictFacet(ArtifactDeploy.deploy(type(SaleExitVerdictFacet).name));
        sellerClaimFacet = SellerClaimFacet(ArtifactDeploy.deploy(type(SellerClaimFacet).name));
        refinancePayoffFacet = RefinancePayoffFacet(ArtifactDeploy.deploy(type(RefinancePayoffFacet).name));
        rateModelFacet = RateModelFacet(ArtifactDeploy.deploy(type(RateModelFacet).name));
        nftMetadataFacet = VaipakamNFTMetadataFacet(ArtifactDeploy.deploy(type(VaipakamNFTMetadataFacet).name));
        rewardCompensationDispatchFacet = RewardCompensationDispatchFacet(ArtifactDeploy.deploy(type(RewardCompensationDispatchFacet).name));
        rewardCommitmentFacet = RewardCommitmentFacet(ArtifactDeploy.deploy(type(RewardCommitmentFacet).name));
        repatriationFacet = RepatriationFacet(ArtifactDeploy.deploy(type(RepatriationFacet).name));
        rewardReporterFacet = RewardReporterFacet(ArtifactDeploy.deploy(type(RewardReporterFacet).name));
        helperTest = HelperTest(ArtifactDeploy.deploy(type(HelperTest).name));

        // Deploy vault impl
        vaultImpl = VaipakamVaultImplementation(
            ArtifactDeploy.deploy(
                type(VaipakamVaultImplementation).name, abi.encode(address(0), LibTestVaultEndpoints.treasuryOnly(), LibTestVaultEndpoints.codeSet())
            )
        );

        // Cut facets into diamond. #229 closes the test-vs-prod drift
        // that #168 Track A narrowed: 28 → 37 cut[] entries, matching
        // the 36 facets DiamondFacetNames.cutFacetNames() enumerates
        // plus TestMutatorFacet (test-only, intentionally on top of
        // the production superset).
        //
        // SetupTest is now a STRICT SUPERSET of production: every facet
        // in DiamondFacetNames.cutFacetNames() is routed here, plus
        // TestMutatorFacet for test-only direct-write hooks. The 9
        // production facets added in #229 (slots 28-36 below) —
        // DiamondLoupeFacet, OwnershipFacet, OracleAdminFacet,
        // LegalFacet, VPFIDiscountFacet, StakingRewardsFacet,
        // InteractionRewardsFacet, RewardAggregatorFacet,
        // RewardReporterFacet — are pure additive cuts with no
        // post-init wiring required. Their shared-storage state reads
        // resolve to zero defaults; happy-path consumers see the same
        // diamond shape they always did, now with reachable selectors
        // for the previously-unrouted facets.
        //
        // Historical context: #168 Track A (PR #228) added the
        // Preclose / Refinance / EarlyWithdrawal / PartialWithdrawal
        // quartet at slots 24-27 to unblock the PauseGating fold —
        // those slots stay where they are.
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](205);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(offerCreateFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferCreateFacetSelectors() // .getOfferCreateFacetSelectors()
        });
        cuts[22] = IDiamondCut.FacetCut({
            facetAddress: address(offerAcceptFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferAcceptFacetSelectors()
        });
        // #1835 — OfferAcceptFeeFacet (the borrower-LIF charge + net delivery
        // split out of OfferAcceptFacet for EIP-170 headroom). `_acceptOffer`
        // reaches it through `crossFacetCall`, so every ERC-20 accept in the
        // suite depends on this cut being present.
        cuts[75] = IDiamondCut.FacetCut({
            facetAddress: address(offerAcceptFeeFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferAcceptFeeFacetSelectors()
        });
        // #980 — OfferPreviewFacet (previewAccept split out of OfferAcceptFacet).
        cuts[63] = IDiamondCut.FacetCut({
            facetAddress: address(offerPreviewFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferPreviewFacetSelectors()
        });
        // #1104 — RiskPreviewFacet (preview cluster + cross-facet gate asserts
        // split out of RiskAccessFacet).
        cuts[64] = IDiamondCut.FacetCut({
            facetAddress: address(riskPreviewFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRiskPreviewFacetSelectors()
        });
        // #1212 (E-10 Claim-All) — generic best-effort delegatecall batcher.
        cuts[65] = IDiamondCut.FacetCut({
            facetAddress: address(multicallFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getMulticallFacetSelectors()
        });
        // #1347 (M2 PR-5a/5b) — Full VPFI tariff surface.
        cuts[67] = IDiamondCut.FacetCut({
            facetAddress: address(feeEntitlementFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFeeEntitlementFacetSelectors()
        });
        cuts[1] = IDiamondCut.FacetCut({
            facetAddress: address(profileFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getProfileFacetSelectors()
        });
        cuts[2] = IDiamondCut.FacetCut({
            facetAddress: address(oracleFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOracleFacetSelectors()
        });
        cuts[3] = IDiamondCut.FacetCut({
            facetAddress: address(nftFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVaipakamNFTFacetSelectors()
        });
        cuts[4] = IDiamondCut.FacetCut({
            facetAddress: address(vaultFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVaultFactoryFacetSelectors()
        });
        cuts[5] = IDiamondCut.FacetCut({
            facetAddress: address(loanFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLoanFacetSelectors()
        });
        cuts[6] = IDiamondCut.FacetCut({
            facetAddress: address(riskFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRiskFacetSelectors()
        });
        cuts[7] = IDiamondCut.FacetCut({
            facetAddress: address(repayFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRepayFacetSelectors()
        });
        cuts[8] = IDiamondCut.FacetCut({
            facetAddress: address(adminFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAdminFacetSelectors()
        });
        cuts[9] = IDiamondCut.FacetCut({
            facetAddress: address(defaultFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getDefaultedFacetSelectors()
        });
        cuts[10] = IDiamondCut.FacetCut({
            facetAddress: address(claimFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getClaimFacetSelectors()
        });
        cuts[11] = IDiamondCut.FacetCut({
            facetAddress: address(addCollateralFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAddCollateralFacetSelectors()
        });
        cuts[12] = IDiamondCut.FacetCut({
            facetAddress: address(accessControlFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAccessControlFacetSelectors()
        });
        cuts[13] = IDiamondCut.FacetCut({
            facetAddress: address(testMutatorFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getTestMutatorFacetSelectors()
        });
        cuts[14] = IDiamondCut.FacetCut({
            facetAddress: address(metricsFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getMetricsFacetSelectors()
        });
        cuts[15] = IDiamondCut.FacetCut({
            facetAddress: address(vpfiTokenFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVPFITokenFacetSelectors()
        });
        cuts[16] = IDiamondCut.FacetCut({
            facetAddress: address(treasuryFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getTreasuryFacetSelectors()
        });
        cuts[17] = IDiamondCut.FacetCut({
            facetAddress: address(configFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getConfigFacetSelectors()
        });
        // #394 (Codex #647) — numeraire / PAD / periodic-interest config
        // surface carved off ConfigFacet to keep it under EIP-170.
        cuts[59] = IDiamondCut.FacetCut({
            facetAddress: address(numeraireConfigFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getNumeraireConfigFacetSelectors()
        });
        // OfferCancelFacet — cancelOffer + read views, carved out of
        // OfferFacet for the EIP-170 split. Same selectors land on
        // the diamond.
        cuts[18] = IDiamondCut.FacetCut({
            facetAddress: address(offerCancelFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferCancelFacetSelectors()
        });
        // AnalyticalGettersDesign §3.1 — per-user dashboard surface.
        cuts[19] = IDiamondCut.FacetCut({
            facetAddress: address(metricsDashboardFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getMetricsDashboardFacetSelectors()
        });
        // T-600 — founder/contributor salary streams.
        cuts[20] = IDiamondCut.FacetCut({
            facetAddress: address(payrollFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getPayrollFacetSelectors()
        });
        cuts[21] = IDiamondCut.FacetCut({
            facetAddress: address(riskMatchLiquidationFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRiskMatchLiquidationFacetSelectors()
        });
        // #66 + #633 — split-route HF liquidator carved out of RiskFacet.
        cuts[58] = IDiamondCut.FacetCut({
            facetAddress: address(riskSplitLiquidationFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRiskSplitLiquidationFacetSelectors()
        });
        // OfferMatchFacet — Range Orders Phase 1 matching surface
        // (`matchOffers` + `previewMatch`). The production deploy cuts
        // it (DeployDiamond.s.sol step 5e + DiamondFacetNames §4); this
        // entry closes the test-vs-prod drift for #173's coverage work.
        // No existing test calls these selectors today, so adding the
        // cut is a strict superset — every existing test sees the same
        // pre-#173 diamond shape plus two new view/external selectors.
        cuts[23] = IDiamondCut.FacetCut({
            facetAddress: address(offerMatchFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferMatchFacetSelectors()
        });
        // #168 Track A — production facet quartet. Each one is cut by
        // DeployDiamond.s.sol (steps in §5); their selector lists live
        // in HelperTest. Pause-gated tests, preclose / refinance flows,
        // partial-withdrawal and lender-early-withdrawal tests can now
        // inherit from SetupTest instead of rolling bespoke setUps.
        cuts[24] = IDiamondCut.FacetCut({
            facetAddress: address(precloseFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getPrecloseFacetSelectors()
        });
        cuts[25] = IDiamondCut.FacetCut({
            facetAddress: address(refinanceFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRefinanceFacetSelectors()
        });
        cuts[26] = IDiamondCut.FacetCut({
            facetAddress: address(earlyWithdrawalFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getEarlyWithdrawalFacetSelectors()
        });
        // #1780 — the direct lender-exit route's own facet.
        cuts[73] = IDiamondCut.FacetCut({
            facetAddress: address(earlyWithdrawalDirectFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getEarlyWithdrawalDirectFacetSelectors()
        });
        cuts[27] = IDiamondCut.FacetCut({
            facetAddress: address(partialWithdrawalFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getPartialWithdrawalFacetSelectors()
        });
        // #229 — final 9-facet closure. Slots 28-36 mirror
        // DiamondFacetNames.cutFacetNames()'s remaining entries.
        cuts[28] = IDiamondCut.FacetCut({
            facetAddress: address(diamondLoupeFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getDiamondLoupeFacetSelectors()
        });
        cuts[29] = IDiamondCut.FacetCut({
            facetAddress: address(ownershipFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOwnershipFacetSelectors()
        });
        cuts[30] = IDiamondCut.FacetCut({
            facetAddress: address(oracleAdminFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOracleAdminFacetSelectors()
        });
        cuts[31] = IDiamondCut.FacetCut({
            facetAddress: address(legalFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLegalFacetSelectors()
        });
        cuts[32] = IDiamondCut.FacetCut({
            facetAddress: address(vpfiDiscountFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVPFIDiscountFacetSelectors()
        });
        // #687-B: StakingRewardsFacet (5% VPFI staking yield) removed. Slot 33
        // reused by the #594 consolidation facet (was slot 61) so the fixed-size
        // cut array stays hole-free after shrinking 62 -> 61.
        cuts[33] = IDiamondCut.FacetCut({
            facetAddress: address(consolidationFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getConsolidationFacetSelectors()
        });
        cuts[34] = IDiamondCut.FacetCut({
            facetAddress: address(interactionRewardsFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getInteractionRewardsFacetSelectors()
        });
        // #1351 slice 2c — the CLAIM entry points on their own facet (EIP-170:
        // the ShareOfPool day walk inlines ~5.8 KB).
        cuts[68] = IDiamondCut.FacetCut({
            facetAddress: address(rewardClaimFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardClaimFacetSelectors()
        });
        // #1434 — the claim-horizon sweep, own facet: expiry settles through
        // the ShareOfPool engine and neither host had EIP-170 room. (Slot 74:
        // #1780's direct early-withdrawal facet took 73 on main.)
        cuts[74] = IDiamondCut.FacetCut({
            facetAddress: address(rewardHorizonSweepFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardHorizonSweepFacetSelectors()
        });
        // #1204 — the spend-gated perk channel (slot 76).
        cuts[76] = IDiamondCut.FacetCut({
            facetAddress: address(perkFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getPerkFacetSelectors()
        });
        // #1569 — the broadcast cluster split (slot 77).
        cuts[77] = IDiamondCut.FacetCut({
            facetAddress: address(rewardBroadcastFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardBroadcastFacetSelectors()
        });
        // #1566 slice 4 PR A — the custody facet (slot 78).
        cuts[78] = IDiamondCut.FacetCut({
            facetAddress: address(rewardCustodyFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardCustodyFacetSelectors()
        });
        // #1566 closure 2 cutover PR 2 — the reconciliation facet (slot 79).
        cuts[79] = IDiamondCut.FacetCut({
            facetAddress: address(rewardReconciliationFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardReconciliationFacetSelectors()
        });
        // #1566 transport epochs PR 3a — the mirror-side ingress facet (slot 80).
        cuts[80] = IDiamondCut.FacetCut({
            facetAddress: address(rewardIngressFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardIngressFacetSelectors()
        });
        // #1566 transport epochs PR 3b — the transport epochs' ledger (slot 81).
        cuts[81] = IDiamondCut.FacetCut({
            facetAddress: address(rewardEpochFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardEpochFacetSelectors()
        });
        // 3b-ii-A (Codex #2276 r2) — the epochs' engine-inlining reads (slot 82).
        cuts[82] = IDiamondCut.FacetCut({
            facetAddress: address(rewardEpochViewFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardEpochViewFacetSelectors()
        });
        // 3b-ii-A2 (#2305) — the claim's entry walk, hosted (slot 83).
        cuts[83] = IDiamondCut.FacetCut({
            facetAddress: address(rewardStagingFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardStagingFacetSelectors()
        });
        // 3b-ii-A2 (#2305) — the settle walks' hosts (slots 84, 85).
        cuts[84] = IDiamondCut.FacetCut({
            facetAddress: address(rewardClaimWalkFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardClaimWalkFacetSelectors()
        });
        cuts[85] = IDiamondCut.FacetCut({
            facetAddress: address(rewardSweepWalkFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardSweepWalkFacetSelectors()
        });
        // 3b-ii-A2 (#2305) — the staging record's settlement half (slot 86).
        cuts[86] = IDiamondCut.FacetCut({
            facetAddress: address(rewardStagingSettleFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardStagingSettleFacetSelectors()
        });
        // 3b-ii-A2 (#2305; Codex #2308 r4) — the forfeit sweep walk's host (slot 87).
        cuts[87] = IDiamondCut.FacetCut({
            facetAddress: address(rewardForfeitWalkFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardForfeitWalkFacetSelectors()
        });
        // 3b-ii-A2-ii (#2305) — the multi-chunk claim domain's lifecycle entries (slot 88).
        cuts[88] = IDiamondCut.FacetCut({
            facetAddress: address(rewardStagingDomainFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardStagingDomainFacetSelectors()
        });
        // 3b-ii-B (#1566) — the per-day closure proof (slot 89).
        cuts[89] = IDiamondCut.FacetCut({
            facetAddress: address(rewardClosureFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardClosureFacetSelectors()
        });
        // slice 4 PR C-1 (#1566) — the custody era registry (slot 90).
        cuts[90] = IDiamondCut.FacetCut({
            facetAddress: address(rewardEraFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardEraFacetSelectors()
        });
        // #1219 (S-4) — service capacity deposits (slot 91).
        cuts[91] = IDiamondCut.FacetCut({
            facetAddress: address(serviceCapacityFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getServiceCapacityFacetSelectors()
        });
        // #1219 (S-4) — the standing-intent fill, split out of OfferMatchFacet (slot 92).
        cuts[92] = IDiamondCut.FacetCut({
            facetAddress: address(offerMatchIntentFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferMatchIntentFacetSelectors()
        });
        // #1566 slice 2 - the fallback-custody host (slot 93).
        cuts[94] = IDiamondCut.FacetCut({
            facetAddress: address(fallbackCustodyFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFallbackCustodyFacetSelectors()
        });
        // #2472 - the swap-attempt host every failover seller self-calls.
        cuts[95] = IDiamondCut.FacetCut({
            facetAddress: address(swapAttemptFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSwapAttemptFacetSelectors()
        });
        // #2440 - the treasury fee host every fee-charging facet self-calls.
        cuts[96] = IDiamondCut.FacetCut({
            facetAddress: address(treasuryFeeFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getTreasuryFeeFacetSelectors()
        });
        // #2419 - the 1e18 valuation host RiskFacet and the offer facets self-call.
        cuts[97] = IDiamondCut.FacetCut({
            facetAddress: address(numeraireValueFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getNumeraireValueFacetSelectors()
        });
        // #2769 - the paid-notification fee host (charge + consent).
        cuts[98] = IDiamondCut.FacetCut({
            facetAddress: address(notificationFeeFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getNotificationFeeFacetSelectors()
        });
        // #2795 - the forced-sale host (sizing, sale, lender-first split).
        cuts[99] = IDiamondCut.FacetCut({
            facetAddress: address(forcedSaleFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getForcedSaleFacetSelectors()
        });
        // #2748 - the rate-model host (model, band, offer-rate clamp).
        cuts[100] = IDiamondCut.FacetCut({
            facetAddress: address(rateModelFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRateModelFacetSelectors()
        });
        // #2957 - the position NFT's public metadata (tokenURI, contractURI).
        cuts[101] = IDiamondCut.FacetCut({
            facetAddress: address(nftMetadataFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVaipakamNFTMetadataFacetSelectors()
        });
        // #2963 — a remit destination taken off Base's list.
        cuts[102] = IDiamondCut.FacetCut({
            facetAddress: address(rewardRemitDestinationFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardRemitDestinationFacetSelectors()
        });
        // #1841 — the sale-exit verdict both sale facets self-call.
        cuts[103] = IDiamondCut.FacetCut({
            facetAddress: address(saleExitVerdictFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSaleExitVerdictFacetSelectors()
        });
        // #1209 / #1808 — the seller-claim host every interest payout and
        // ClaimFacet self-call.
        cuts[104] = IDiamondCut.FacetCut({
            facetAddress: address(sellerClaimFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSellerClaimFacetSelectors()
        });
        // #1558 — the borrower's payoff permit on a refinance request.
        cuts[105] = IDiamondCut.FacetCut({
            facetAddress: address(refinancePayoffFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRefinancePayoffFacetSelectors()
        });
        // The discounted liquidation route, moved off RiskFacet (EIP-170).
        cuts[106] = IDiamondCut.FacetCut({
            facetAddress: address(riskDiscountedLiquidationFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRiskDiscountedLiquidationFacetSelectors()
        });
        // Protected account mode and the depository vault.
        cuts[107] = IDiamondCut.FacetCut({
            facetAddress: address(protectedAccountFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getProtectedAccountFacetSelectors()
        });
        cuts[108] = IDiamondCut.FacetCut({
            facetAddress: address(vaultPayoutFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVaultPayoutFacetSelectors()
        });
        cuts[109] = IDiamondCut.FacetCut({
            facetAddress: address(vaultDepositoryFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVaultDepositoryFacetSelectors()
        });
        cuts[110] = IDiamondCut.FacetCut({
            facetAddress: address(offerBookFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferBookFacetSelectors()
        });
        // #3359 - the forced-sale floor rule both forced sellers self-call.
        cuts[111] = IDiamondCut.FacetCut({
            facetAddress: address(saleFloorFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSaleFloorFacetSelectors()
        });
        // #3205 part 2 — the one vault outflow policy host.
        cuts[112] = IDiamondCut.FacetCut({
            facetAddress: address(vaultOutflowFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVaultOutflowFacetSelectors()
        });
        // #3205 part 2 — the forced-sale previews.
        cuts[113] = IDiamondCut.FacetCut({
            facetAddress: address(forcedSalePreviewFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getForcedSalePreviewFacetSelectors()
        });
        // #3358 — the maker's price-move guard.
        cuts[114] = IDiamondCut.FacetCut({
            facetAddress: address(offerPriceGuardFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferPriceGuardFacetSelectors()
        });
        // #3443 — the signed-offer keeper-matcher, split off OfferMatchFacet.
        cuts[115] = IDiamondCut.FacetCut({
            facetAddress: address(signedOfferMatchFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSignedOfferMatchFacetSelectors()
        });
        // #3410 — split out of AutoLifecycleFacet and PrecloseFacet.
        cuts[116] = IDiamondCut.FacetCut({
            facetAddress: address(autoLifecycleSettingsFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAutoLifecycleSettingsFacetSelectors()
        });
        cuts[117] = IDiamondCut.FacetCut({
            facetAddress: address(precloseOffsetFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getPrecloseOffsetFacetSelectors()
        });
        // #3410 — the loan clock's disclosure, split off LoanFacet.
        cuts[118] = IDiamondCut.FacetCut({
            facetAddress: address(loanClockFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLoanClockFacetSelectors()
        });
        // Instant market §8 — the common ledger.
        cuts[119] = IDiamondCut.FacetCut({
            facetAddress: address(marketLedgerFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getMarketLedgerFacetSelectors()
        });
        // #3656 — the instant market and its one-fill executor.
        cuts[120] = IDiamondCut.FacetCut({
            facetAddress: address(instantMarketFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getInstantMarketFacetSelectors()
        });
        cuts[121] = IDiamondCut.FacetCut({
            facetAddress: address(instantFillFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getInstantFillFacetSelectors()
        });
        cuts[122] = IDiamondCut.FacetCut({
            facetAddress: address(instantTakeoverFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getInstantTakeoverFacetSelectors()
        });
        cuts[123] = IDiamondCut.FacetCut({
            facetAddress: address(offerMaterializeFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferMaterializeFacetSelectors()
        });
        cuts[124] = IDiamondCut.FacetCut({
            facetAddress: address(collectionOfferFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getCollectionOfferFacetSelectors()
        });
        cuts[125] = IDiamondCut.FacetCut({
            facetAddress: address(readyBalanceFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getReadyBalanceFacetSelectors()
        });
        // #3649 — the initiation fee's term schedule.
        cuts[126] = IDiamondCut.FacetCut({
            facetAddress: address(feeLevelsFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFeeLevelsFacetSelectors()
        });
        // #3669 — the refused settlement leg host.
        cuts[127] = IDiamondCut.FacetCut({
            facetAddress: address(settlementLegFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSettlementLegFacetSelectors()
        });
        // #3246 part 2 — the clawback to a recovery address.
        cuts[128] = IDiamondCut.FacetCut({
            facetAddress: address(recoveryClawbackFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRecoveryClawbackFacetSelectors()
        });
        // #3685 — the new-loan cap host, which loan creation self-calls.
        cuts[129] = IDiamondCut.FacetCut({
            facetAddress: address(collateralConcentrationFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getCollateralConcentrationFacetSelectors()
        });
        // #3685 — the collateral-lien entries, split off EncumbranceMutateFacet.
        cuts[130] = IDiamondCut.FacetCut({
            facetAddress: address(collateralLienFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getCollateralLienFacetSelectors()
        });
        // #3681 — the loan reserve and the standing instructions.
        cuts[131] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(StandingInstructionFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getStandingInstructionFacetSelectors()
        });
        // The claim reads, split off ClaimFacet (EIP-170).
        cuts[132] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ClaimViewFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getClaimViewFacetSelectors()
        });
        // The standing-intent reads, split off LenderIntentFacet (EIP-170).
        cuts[133] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LenderIntentViewFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLenderIntentViewFacetSelectors()
        });
        // #3682 — the integrator registry and the share's delivery.
        cuts[134] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(IntegratorFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getIntegratorFacetSelectors()
        });
        // #3720 — the standing-offer check.
        cuts[135] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(StandingOfferCheckFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getStandingOfferCheckFacetSelectors()
        });
        // #3722 — the referral share.
        cuts[136] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ReferralFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getReferralFacetSelectors()
        });
        // #3635 A / #3713 — the rate link and the warning band.
        cuts[137] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(RateLinkFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRateLinkFacetSelectors()
        });
        // #3843 — the sale reads, split off RiskPreviewFacet (EIP-170).
        cuts[138] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SaleAdmissionFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSaleAdmissionFacetSelectors()
        });
        // #3843 — the standing-intent fill preview, split off RiskPreviewFacet.
        cuts[139] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(IntentPreviewFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getIntentPreviewFacetSelectors()
        });
        // #3752 — sell and repay before liquidation.
        cuts[140] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ExitInstructionFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getExitInstructionFacetSelectors()
        });
        // #3811 — a lender's one lending balance per lending asset.
        cuts[141] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LendingBalanceFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLendingBalanceFacetSelectors()
        });
        // Borrowing A — a borrower's loans on one pair as one record.
        cuts[142] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BorrowingFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBorrowingFacetSelectors()
        });
        // Borrowing A — the walks' sizing and the exit settings (EIP-170 splits).
        cuts[143] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(StandingInstructionPlanFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getStandingInstructionPlanFacetSelectors()
        });
        cuts[144] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ExitInstructionSettingsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getExitInstructionSettingsFacetSelectors()
        });
        // #3902 — the listed sale's settlement and the reward staging reads,
        // split off near-full facets.
        cuts[145] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(EarlyWithdrawalSettleFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getEarlyWithdrawalSettleFacetSelectors()
        });
        cuts[146] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(RewardStagingViewFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardStagingViewFacetSelectors()
        });
        // The in-place extension's charge, split off AutoLifecycleFacet (EIP-170).
        cuts[147] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(AutoExtendChargeFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAutoExtendChargeFacetSelectors()
        });
        // #3760 — lender cash-out: the door, the advance, the order of payment.
        cuts[148] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LenderCashOutFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLenderCashOutFacetSelectors()
        });
        cuts[149] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LenderAdvanceFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLenderAdvanceFacetSelectors()
        });
        cuts[150] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LenderSideFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLenderSideFacetSelectors()
        });
        // #3667 part D — the one public read of a position's worth.
        cuts[151] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(PositionWorthFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getPositionWorthFacetSelectors()
        });
        // The fallback record's side of an internal match leg (EIP-170 split
        // off RiskMatchLiquidationFacet).
        cuts[152] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FallbackMatchLegFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFallbackMatchLegFacetSelectors()
        });
        // #3748 — flash lending on a lender's lending balance.
        cuts[153] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FlashLoanFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFlashLoanFacetSelectors()
        });
        // #3851 — the accept-terms check, split off OfferAcceptFacet (EIP-170).
        cuts[154] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OfferAcceptTermsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferAcceptTermsFacetSelectors()
        });
        // #3206 — the withdrawal limit's host.
        cuts[155] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OutflowLimitFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOutflowLimitFacetSelectors()
        });
        // The withdrawal limit's reads, split off its host (EIP-170).
        cuts[199] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OutflowLimitViewFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOutflowLimitViewFacetSelectors()
        });
        // The hourly price checkpoints and the day record.
        cuts[200] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(PriceRecordFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getPriceRecordFacetSelectors()
        });
        // The one decision of what a liquidation does to a loan, and the one booking of a part sale.
        cuts[203] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LenderRecoveryFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLenderRecoveryFacetSelectors()
        });
        cuts[202] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LiquidationFormFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLiquidationFormFacetSelectors()
        });
        // The settings of the loan figures, checked as one set.
        cuts[201] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LoanFiguresFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLoanFiguresFacetSelectors()
        });
        // #3334 — the grace-period sale of a loan's NFT collateral.
        cuts[204] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(GraceNftSaleFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getGraceNftSaleFacetSelectors()
        });
        // The partial swap-to-repay's settlement (EIP-170 split off
        // SwapToRepayPartialFacet).
        cuts[156] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SwapToRepaySettleFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSwapToRepaySettleFacetSelectors()
        });
        // #4191 — the whole collateral swap on an open loan.
        cuts[157] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(CollateralSwapFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getCollateralSwapFacetSelectors()
        });
        cuts[158] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(CollateralSwapCheckFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getCollateralSwapCheckFacetSelectors()
        });
        // #3268 — the treasury park (split off SettlementLegFacet).
        cuts[159] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(TreasuryParkFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getTreasuryParkFacetSelectors()
        });
        // #4211 — repayment from the payer's own vault balance.
        // Takes the place BackstopFacet held (#4137).
        cuts[57] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(VaultRepayFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVaultRepayFacetSelectors()
        });
        // #4210 — repayment by selling a token from the holder's own vault.
        cuts[160] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(VaultAssetRepayFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVaultAssetRepayFacetSelectors()
        });
        // #4083 — the on-chain confidence tier.
        cuts[161] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ConfidenceTierFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getConfidenceTierFacetSelectors()
        });
        // #3851 — the loan's opening record, split off LoanFacet (EIP-170).
        cuts[162] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LoanOpenRecordFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLoanOpenRecordFacetSelectors()
        });
        // #4475 — the cadence rule's host, split off OfferPreviewFacet (EIP-170).
        cuts[163] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(CadenceAdmissionFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getCadenceAdmissionFacetSelectors()
        });
        // #4083 — one pool's part in a reading, split off ConfidenceTierFacet.
        cuts[164] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ConfidenceReadingFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getConfidenceReadingFacetSelectors()
        });
        // #4132 — the rate auction.
        cuts[165] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(RateAuctionFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRateAuctionFacetSelectors()
        });
        cuts[166] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(RateAuctionSettleFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRateAuctionSettleFacetSelectors()
        });
        // #3334 — the grace-period sale.
        cuts[167] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(GraceSaleFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getGraceSaleFacetSelectors()
        });
        cuts[168] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(GraceSaleQuoteFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getGraceSaleQuoteFacetSelectors()
        });
        // #4537 — basket loans: the switch and the collateral reads.
        cuts[169] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketFacetSelectors()
        });
        cuts[170] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketOfferFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketOfferFacetSelectors()
        });
        // #4537 A3b — opening a basket loan's collateral, and the basket accept.
        cuts[171] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketLoanFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketLoanFacetSelectors()
        });
        cuts[172] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketAcceptFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketAcceptFacetSelectors()
        });
        // #4537 A3c — accepting a lender's signed basket offer.
        cuts[173] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketSignedOfferFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketSignedOfferFacetSelectors()
        });
        // #4537 A3d — a lender's basket Auto-lend slot.
        cuts[174] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketSlotFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketSlotFacetSelectors()
        });
        cuts[175] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketSaleFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketSaleFacetSelectors()
        });
        cuts[176] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketLiquidationFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketLiquidationFacetSelectors()
        });
        cuts[177] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketReduceFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketReduceFacetSelectors()
        });
        // #4537 A3b-2 — the basket match.
        cuts[178] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketMatchFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketMatchFacetSelectors()
        });
        cuts[179] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketSlotMatchFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketSlotMatchFacetSelectors()
        });
        // #4537 part C3 — the basket open-loan sale and its public entries.
        cuts[180] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketOpenSaleFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketOpenSaleFacetSelectors()
        });
        cuts[181] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketOpenStepFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketOpenStepFacetSelectors()
        });
        // #4537 part C3b — the basket steps the holder chooses.
        cuts[182] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketHolderStepFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketHolderStepFacetSelectors()
        });
        // #4537 part C3c — the exit instruction run on a basket, and its plan.
        cuts[183] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketExitFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketExitFacetSelectors()
        });
        cuts[184] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketExitPlanFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketExitPlanFacetSelectors()
        });
        // #4537 part C4 — the in-kind split of a basket close-out.
        cuts[185] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketInKindFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketInKindFacetSelectors()
        });
        // #4734 — the signed collection offer's fill, split off CollectionOfferFacet.
        cuts[186] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SignedCollectionOfferFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSignedCollectionOfferFacetSelectors()
        });
        // #4734 — the offer-to-offer match preview, split off OfferMatchFacet.
        cuts[187] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(MatchPreviewFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getMatchPreviewFacetSelectors()
        });
        // #4534 - the shared top-up (VLT-159).
        cuts[188] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SharedTopUpFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSharedTopUpFacetSelectors()
        });
        // #4534 step 3b - the reserve refill (VLT-168).
        cuts[189] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ReserveRefillFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getReserveRefillFacetSelectors()
        });
        cuts[190] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(StandingInstructionStepFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getStandingInstructionStepFacetSelectors()
        });
        // #4537 — the basket liquidation's reducing sale.
        cuts[191] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BasketReduceSaleFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBasketReduceSaleFacetSelectors()
        });
        // #3640 — the last sale of a loan whose price source ended.
        cuts[192] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LastSaleFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLastSaleFacetSelectors()
        });
        // a loan side's money: what is held for the borrower side, and either side's claim paid part by part.
        cuts[197] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ClaimPartsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getClaimPartsFacetSelectors()
        });
        cuts[198] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LenderAdvanceRuleFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLenderAdvanceRuleFacetSelectors()
        });
        // every question about a loan's last resort (#3640).
        cuts[193] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LastSaleViewFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLastSaleViewFacetSelectors()
        });
        // #4973 — the signed safety steps.
        cuts[194] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SafetyStepFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSafetyStepFacetSelectors()
        });
        // the one step that gives an open loan new terms (#4192).
        cuts[195] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LoanTermsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLoanTermsFacetSelectors()
        });
        // a change of an open loan's terms both sides agree to (#4192).
        cuts[196] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LoanChangeFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLoanChangeFacetSelectors()
        });
        // #1306 follow-up — read-only lens facet (view/getter surface split
        // off InteractionRewardsFacet for EIP-170 headroom; shared storage).
        cuts[66] = IDiamondCut.FacetCut({
            facetAddress: address(interactionRewardsLensFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getInteractionRewardsLensFacetSelectors()
        });
        cuts[35] = IDiamondCut.FacetCut({
            facetAddress: address(rewardAggregatorFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardAggregatorFacetSelectors()
        });
        cuts[36] = IDiamondCut.FacetCut({
            facetAddress: address(rewardReporterFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardReporterFacetSelectors()
        });
        // #193 — in-place offer modification facet.
        cuts[37] = IDiamondCut.FacetCut({
            facetAddress: address(offerMutateFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferMutateFacetSelectors()
        });
        // T-086 step 5 — PrepayListingFacet (executor↔diamond trust
        // boundary for Seaport prepay collateral sales).
        cuts[38] = IDiamondCut.FacetCut({
            facetAddress: address(prepayListingFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getPrepayListingFacetSelectors()
        });
        // T-086 step 6 — NFTPrepayListingFacet (borrower-facing
        // post / update / cancel / cancelExpired entry points +
        // view helpers for the FIXED-PRICE prepay listing flow).
        cuts[39] = IDiamondCut.FacetCut({
            facetAddress: address(nftPrepayListingFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getNFTPrepayListingFacetSelectors()
        });
        // T-086 Round-5 Block B (#309) — NFTPrepayDutchListingFacet
        // (Dutch-decay post + update sibling facet).
        cuts[40] = IDiamondCut.FacetCut({
            facetAddress: address(nftPrepayDutchListingFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getNFTPrepayDutchListingFacetSelectors()
        });
        // T-086 Round-6 / Block D (#345) — NFTPrepayListingAtomicFacet
        // (atomic match-rotation via Seaport matchAdvancedOrders;
        // kills the v1 English-mode race window §15.3 deliberately
        // accepted).
        cuts[41] = IDiamondCut.FacetCut({
            facetAddress: address(nftPrepayListingAtomicFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getNFTPrepayListingAtomicFacetSelectors()
        });
        // T-086 Round-7 (#355) — NFTPrepayAutoListFacet (permissionless
        // grace-period autoListAtFloorOnGrace entry point).
        cuts[42] = IDiamondCut.FacetCut({
            facetAddress: address(nftPrepayAutoListFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getNFTPrepayAutoListFacetSelectors()
        });
        // T-086 Round-8 (#358) — OfferParallelSaleFacet (borrow-OR-sell
        // postParallelSaleListing + releaseParallelSaleLock entry points;
        // carved off OfferCreateFacet for viaIR jump-table headroom).
        cuts[43] = IDiamondCut.FacetCut({
            facetAddress: address(offerParallelSaleFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferParallelSaleFacetSelectors()
        });
        // T-090 — Borrower-initiated swap-to-repay facet.
        cuts[44] = IDiamondCut.FacetCut({
            facetAddress: address(swapToRepayFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSwapToRepayFacetSelectors()
        });
        // #2416 — the partial swap-to-repay route, split off for EIP-170.
        cuts[93] = IDiamondCut.FacetCut({
            facetAddress: address(swapToRepayPartialFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSwapToRepayPartialFacetSelectors()
        });
        // T-090 v1.1 (#389) — intent-based swap-to-repay sibling facet.
        cuts[45] = IDiamondCut.FacetCut({
            facetAddress: address(swapToRepayIntentFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSwapToRepayIntentFacetSelectors()
        });
        // T-090 v1.1 (#389) intent-based swap-to-repay config facet.
        cuts[46] = IDiamondCut.FacetCut({
            facetAddress: address(intentConfigFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getIntentConfigFacetSelectors()
        });
        // T-087 Sub 1.B — single-home VPFI discount accumulator
        // (ring-buffer math + lifecycle bookkeeping) carved off
        // {LibVPFIDiscount} for EIP-170 budget.
        cuts[47] = IDiamondCut.FacetCut({
            facetAddress: address(vpfiDiscountAccumulatorFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVpfiDiscountAccumulatorFacetSelectors()
        });
        // T-087 Sub 2.C — mirror-side tier-push receiver facet.
        cuts[48] = IDiamondCut.FacetCut({
            facetAddress: address(mirrorTierReceiverFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getMirrorTierReceiverFacetSelectors()
        });
        // T-087 Sub 2.D — protocol broadcast orchestrator.
        cuts[49] = IDiamondCut.FacetCut({
            facetAddress: address(protocolBroadcastFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getProtocolBroadcastFacetSelectors()
        });
        // T-087 Sub 3.B — 1inch LOP v4 callback dispatcher.
        cuts[50] = IDiamondCut.FacetCut({
            facetAddress: address(intentDispatchFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getIntentDispatchFacetSelectors()
        });
        // T-092 Phase 1 (#499) — auto-lifecycle consent surface.
        cuts[51] = IDiamondCut.FacetCut({
            facetAddress: address(autoLifecycleFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAutoLifecycleFacetSelectors()
        });
        // #407 PR 2 (2026-06-12) — encumbrance mutate surface.
        cuts[52] = IDiamondCut.FacetCut({
            facetAddress: address(encumbranceMutateFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getEncumbranceMutateFacetSelectors()
        });
        // Issue #66 — periodic-interest + NFT-rental daily-deduction
        // cluster split out of RepayFacet to stay under EIP-170.
        cuts[53] = IDiamondCut.FacetCut({
            facetAddress: address(repayPeriodicFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRepayPeriodicFacetSelectors()
        });
        // #396 v0.5 — gasless signed off-chain offer book fill surface.
        cuts[54] = IDiamondCut.FacetCut({
            facetAddress: address(signedOfferFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSignedOfferFacetSelectors()
        });
        // #393 v1 — LenderIntentVault standing-terms surface.
        cuts[55] = IDiamondCut.FacetCut({
            facetAddress: address(lenderIntentFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLenderIntentFacetSelectors()
        });
        // #398 v1.5 — per-aggregator ERC-4626 adapter factory.
        cuts[56] = IDiamondCut.FacetCut({
            facetAddress: address(aggregatorAdapterFactoryFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAggregatorAdapterFactoryFacetSelectors()
        });
        // #594 — gated+pinned Diamond NFT receiver hooks for the consolidation
        // two-leg move (D-6).
        cuts[60] = IDiamondCut.FacetCut({
            facetAddress: address(receiverFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getReceiverFacetSelectors()
        });
        // #671 — self-sovereign progressive risk-access facet.
        cuts[61] = IDiamondCut.FacetCut({
            facetAddress: address(riskAccessFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRiskAccessFacetSelectors()
        });
        cuts[62] = IDiamondCut.FacetCut({
            facetAddress: address(rewardRemittanceFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardRemittanceFacetSelectors()
        });
        // #1434 P2-w4 — the remittance read surface (lens split).
        cuts[71] = IDiamondCut.FacetCut({
            facetAddress: address(rewardRemittanceLensFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardRemittanceLensFacetSelectors()
        });
        cuts[72] = IDiamondCut.FacetCut({
            facetAddress: address(rewardCompensationDispatchFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardCompensationDispatchFacetSelectors()
        });
        // #1222 M3 B2-c — mirror→Base per-loan headroom commitment report.
        cuts[69] = IDiamondCut.FacetCut({
            facetAddress: address(rewardCommitmentFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRewardCommitmentFacetSelectors()
        });
        // #1568 C2 Mode A — repatriation accounting core (dark by default).
        cuts[70] = IDiamondCut.FacetCut({
            facetAddress: address(repatriationFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRepatriationFacetSelectors()
        });
        // #594 — standalone holder-only consolidation entry points are cut at
        // slot 33 (see the #687-B note above).

        _applyDiamondCut(cuts);
        // #2752 — the ERC-165 claims, recorded as DeployDiamond records them.
        IDiamondCut(address(diamond)).diamondCut(
            new IDiamondCut.FacetCut[](0),
            ArtifactDeploy.deploy(type(DiamondInterfacesInit).name),
            abi.encodeCall(DiamondInterfacesInit.init, ())
        );

        // Initialize AccessControl roles (must be first — all admin calls require roles)
        AccessControlFacet(address(diamond)).initializeAccessControl();

        // #1566 slice 4 PR B (Codex #2186 r4) — the test Diamond IS a
        // complete cut: record it under the born-paused state exactly as
        // `DeployDiamond` does, so the activation gate has a current record
        // to verify. A suite that cuts its own mock facets afterwards changes
        // the routed set; `activateRewardCustodyForTest` re-records under the
        // pause it activates in, as a re-run of the complete refresh would.
        RewardCustodyFacet(address(diamond)).stampRewardCustodyCutover();

        // Init vault factory with impl
        LibTestVaultBeacon.install(address(diamond), address(this));
        LibTestPositionNFT.install(address(diamond), address(this));
        LibTestVaultBeacon.setTreasury(address(diamond), address(diamond));

        // Unpause the diamond. The Diamond is born paused (see
        // `VaipakamDiamond.constructor` — `LibPausable.pause()` is the
        // last constructor write) so the half-cut window between the
        // raw deploy and the diamondCut above stays frozen on
        // mainnet. In tests we need facet entry points reachable, so
        // flip the bit back as soon as PAUSER_ROLE is in effect (i.e.
        // right after `initializeAccessControl`). Without this every
        // `whenNotPaused` path in every test would revert
        // `EnforcedPause`. Pause-specific tests
        // (`PauseGatingTest.t.sol`) re-pause and re-unpause inside
        // their own scope so this default doesn't stop them from
        // exercising the gated semantics.
        AdminFacet(address(diamond)).unpause();
        AdminFacet(address(diamond)).setZeroExProxy(
            address(mockZeroExProxy)
            // address(0xDef1C0ded9bec7F1a1670819833240f027b25EfF)
        );
        AdminFacet(address(diamond)).setallowanceTarget(
            address(allowanceTarget)
            // address(0xDef1C0ded9bec7F1a1670819833240f027b25EfF)
        );

        // Phase 7a: register the legacy-shim swap adapter as slot 0 in
        // the failover chain so the existing test corpus exercises the
        // same 0x mock through the new ISwapAdapter abstraction. Tests
        // that need richer chains push additional adapters via
        // `addSwapAdapter` in their own setUp.
        MockZeroExLegacyAdapter legacyShim = new MockZeroExLegacyAdapter(
            address(mockZeroExProxy)
        );
        AdminFacet(address(diamond)).addSwapAdapter(address(legacyShim));
        // address(vaultImpl)

        // Mock balances
        // deal(mockERC20, lender, 1e18);
        // deal(mockERC20, borrower, 1e18);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(lender);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        ERC20(mockIlliquidERC20).approve(address(diamond), type(uint256).max);
        vm.prank(lender);
        MockRentableNFT721(mockNft721).approve(address(diamond), 1);

        // Mock Oracle: Liquid for ERC20, Illiquid for NFT
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(mockNft721, LibVaipakam.LiquidityStatus.Illiquid);
        mockOracleLiquidity(
            mockIlliquidERC20,
            LibVaipakam.LiquidityStatus.Illiquid
        );
        mockOraclePrice(mockERC20, 1e8, 8); // $1 price, 8 decimals
        mockOraclePrice(mockCollateralERC20, 1e8, 8); // $1 price, 8 decimals
        // #4164 — the two ERC-20s have proven a deep tier, so the exposure
        // limit (which at a fresh deploy is the $100,000 floor) does not
        // refuse a suite's loans; caps still read the effective tier. A suite
        // about the limit sets the proven tier back (ExposureLimitTest).
        LibTestExposure.deepAsset(address(diamond), mockCollateralERC20, 3);
        LibTestExposure.deepAsset(address(diamond), mockERC20, 3);

        // Set trade allowance (assume allowed)
        vm.prank(owner);
        ProfileFacet(address(diamond)).setTradeAllowance("US", "FR", true);

        // Set user countries (for sanctions)
        vm.prank(lender);
        ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(borrower);
        ProfileFacet(address(diamond)).setUserCountry("US");

        // Set KYC (Tier2 = full KYC; also sets legacy kycVerified = true)
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier2);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(borrower, LibVaipakam.KYCTier.Tier2);

        // Mock RiskFacet for HF and LTV
        // For successful: HF 2e18 (2.0), LTV 6666 (66.66% for 1000/1500)
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(2e18)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector),
            abi.encode(6666)
        );

        // Set loanInitMaxLtvBps in risk params (assume owner sets)
        // For mockERC20 collateral: loanInitMaxLtvBps 8000 (80%)
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(
            mockERC20,
            8000);
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(mockCollateralERC20, 8000);

        // PR2 of internal-match work (2026-05-14) — per-tier
        // LIQUIDATION threshold replaces the retired per-asset
        // `liqThresholdBps`. Tests historically tuned HF math against
        // an 85% (8500 BPS) threshold; pin every tier to 8500 here so
        // every loan's snapshot lands on the legacy value. Production
        // defaults (9000 / 8500 / 8000) and the cross-tier monotonic
        // invariant are exercised by the dedicated tier-liquidation
        // setter tests. Uses the TestMutatorFacet direct-write
        // helper because some downstream test diamonds don't cut
        // `ConfigFacet`.
        TestMutatorFacet(address(diamond)).setTierLiquidationLtvBpsAllRaw(8500, 8500, 8500);
        // #3242 — the offer value floor ($10 in production) would refuse the
        // wei-sized offers most suites post against the $1 mocks; see
        // {TestOfferFloor}.
        TestOfferFloor.lower(address(diamond));

        // Mock oracle: Set liquid for mockERC20, illiquid for others.
        // One helper mocks every liquidity read: the refusing one, the
        // tolerant one and the close-out one (README §1 two-layer model).
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(mockIlliquidERC20, LibVaipakam.LiquidityStatus.Illiquid);
        mockOracleLiquidity(mockNft721, LibVaipakam.LiquidityStatus.Illiquid);

        // Mock prices: $1 for simplicity
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockERC20
            ),
            abi.encode(1e8, 8) // $1, 8 decimals
        );
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(1e8, 8) // $1, 8 decimals
        );
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockIlliquidERC20
            ),
            abi.encode(1e8, 8) // Even if illiquid, for calc
        );

        // Approve vaults
        vm.prank(lender);
        ERC20(mockERC20).approve(
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender),
            type(uint256).max
        );
        vm.prank(borrower);
        ERC20(mockERC20).approve(
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(
                borrower
            ),
            type(uint256).max
        );
        vm.prank(lender);
        ERC20(mockCollateralERC20).approve(
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender),
            type(uint256).max
        );
        vm.prank(borrower);
        ERC20(mockCollateralERC20).approve(
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(
                borrower
            ),
            type(uint256).max
        );
        vm.prank(lender);
        ERC20(mockIlliquidERC20).approve(
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender),
            type(uint256).max
        );
        vm.prank(borrower);
        ERC20(mockIlliquidERC20).approve(
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(
                borrower
            ),
            type(uint256).max
        );
        vm.prank(lender);
        IERC721(mockNft721).setApprovalForAll(
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender),
            true
        );
    }

    // ─── T-092 #548 — fixture helpers for multi-actor integration tests ────
    //
    // The standard setUp gives us two actors (lender + borrower). Several
    // T-092 follow-up scenarios (atomic accept-and-refinance, loan netting,
    // pre-grace edge cases) need a THIRD actor — a "new lender" — with the
    // full provisioning a real lender would have: wallet ERC20 balance,
    // vault funded, vault approved to pull from wallet, and a standing
    // approval to the Diamond on the principal asset.
    //
    // Extracted into reusable helpers so every test that needs this
    // pattern doesn't duplicate the boilerplate (and so the next time the
    // vault-funding incantation changes, there's one place to update).

    /**
     * @notice Provision an additional lender-like actor for integration
     *         tests. Returns the actor address pre-funded with:
     *           - `walletAmount` wei of `token` minted to their wallet.
     *           - A diamond approval on `token` set to type(uint256).max
     *             (mirrors the standing-approval pattern the dapp sets
     *             at consent time).
     *
     * @dev    Does NOT pre-fund the vault — call {_fundActorVault}
     *         after this if the test needs vault balance too. Keeping
     *         the two steps separate so tests can exercise the
     *         "wallet-only" + "vault-only" + "both" variants.
     *
     * @param  name           A human-readable seed for makeAddr — keep
     *                        unique within a test contract to avoid
     *                        address collisions across tests.
     * @param  token          The ERC20 to mint + approve.
     * @param  walletAmount   How much to mint to the wallet.
     */
    function _provisionFundedActor(
        string memory name,
        address token,
        uint256 walletAmount
    ) internal returns (address actor) {
        actor = makeAddr(name);
        ERC20Mock(token).mint(actor, walletAmount);
        vm.prank(actor);
        ERC20(token).approve(address(diamond), type(uint256).max);
    }

    // ───────────────────────────────────────────────────────────────────────
    // #662 — EIP-712 AcceptTerms signing (convenience wrappers)
    //
    // The accept entries now require an acceptor-signed `AcceptTerms` bound to
    // every loan-affecting offer field (anti-phishing, OfferAcceptTermBindingDesign.md
    // §8b). The real impl lives in `LibAcceptTestSigner` (a library, so `is Test`
    // files like OfferFacetTest can use it too); these are thin wrappers for
    // SetupTest-based tests: `vm.prank(a); acceptOffer(id, true)` becomes
    // `_signAndAcceptOffer(a, aPk, id)`. Acceptors MUST have a key (use
    // `makeAddrAndKey`; core `lender`/`borrower` are seeded `lenderPk`/`borrowerPk`).
    // For an `expectRevert` test, call `LibAcceptTestSigner.buildTerms` + `.sign`
    // FIRST, then `vm.expectRevert` + `vm.prank` + the typed `acceptOffer(id,t,sig)`.
    // ───────────────────────────────────────────────────────────────────────

    /// @notice Sign + accept `offerId` as `acceptor` (consent=true, no link).
    // --- #1566 S2b: FallbackPending fixtures through the REAL producer ----

    /// @dev SetupTest's par price for both mock feeds ($1, 8 decimals).
    uint256 internal constant FALLBACK_FIXTURE_PAR_PRICE = 1e8;

    /// @dev Enter FallbackPending through the REAL producer,
    ///      `FallbackCustodyFacet.enterFallback` -- the one entry both forced
    ///      closes self-call once every swap route has failed -- so a fixture
    ///      holds exactly the custody production creates (#1566 S2b; slices 2-3
    ///      brief (i)): the collateral in `loan.borrower`'s vault under the
    ///      loan's lien, the custody row credited
    ///      by its `Entered` move, the snapshot and both claim rows computed
    ///      from the loan's own terms, and the tier sync of the real
    ///      Active -> FallbackPending terminalize. A hand-built row carries none
    ///      of that provenance and can describe a state the producer never
    ///      makes.
    ///
    ///      The caller's precondition is the one a failed, undone sale leaves:
    ///      the collateral in the vault under the lien ({_ensureCollateralLien}
    ///      where the scaffold installed none).
    ///      Only the swap attempt is skipped. Suites of scaffolded
    ///      loans enter here rather than through a trigger: a trigger first runs
    ///      the internal-match auto-dispatch against the counter-loans those
    ///      suites seed, and a reverting-venue mock cannot be lifted again
    ///      without dropping SetupTest's own mocks (a later retry in the cell
    ///      needs the venue working). The triggers' own paths into this
    ///      producer are pinned by FallbackCustodyTest (F1, F2),
    ///      DefaultedFacetTest and FallbackCureTest.
    ///
    ///      Fixture-live: the loan is FallbackPending, the custody row is the
    ///      whole collateral, nothing reads as Diamond-held, and the Diamond's
    ///      balance of the collateral is what it was before the entry.
    function _enterFallbackViaProducer(uint256 loanId) internal {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 diamond0 = ERC20(l.collateralAsset).balanceOf(address(diamond));
        _ensureCollateralLien(loanId);
        vm.prank(address(diamond));
        FallbackCustodyFacet(address(diamond)).enterFallback(loanId);

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.FallbackPending),
            "fixture-live: the producer entered FallbackPending"
        );
        (uint256 row, uint256 legacy) =
            FallbackCustodyFacet(address(diamond)).getFallbackCustody(loanId);
        assertEq(row, l.collateralAmount, "fixture-live: the custody row is the whole collateral");
        assertEq(legacy, 0, "fixture-live: nothing reads as Diamond-held");
        assertEq(
            ERC20(l.collateralAsset).balanceOf(address(diamond)),
            diamond0,
            "fixture-live: the entry left nothing in the Diamond"
        );
    }

    /// @dev A scaffolded loan has no collateral lien; every loan opened by an
    ///      offer has one. Put it there with the real primitive.
    function _ensureCollateralLien(uint256 loanId) internal {
        (uint256 amount, bool released) = TestMutatorFacet(address(diamond)).getLoanCollateralLienAmount(loanId);
        if (amount != 0 && !released) return;
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        vm.prank(address(diamond));
        CollateralLienFacet(address(diamond)).incrementCollateralLien(loanId, l.collateralAmount);
    }

    /// @dev {_enterFallbackViaProducer} with the producer made to compute a
    ///      given split: the loan's own snapshotted fallback terms (written as
    ///      initiation would) and the collateral's ENTRY price come from
    ///      {_fallbackEntryTerms}, the entry runs, and the collateral goes back
    ///      to par. Fixture-live: the producer's snapshot carries exactly
    ///      `lenderCollateral` / `treasuryCollateral`, the borrower the rest.
    ///      Needs a zero-rate loan (no accrual moves the split), both feeds at
    ///      par and equal token decimals: SetupTest's mock pair.
    function _enterFallbackViaProducerAtSplit(
        uint256 loanId,
        uint256 lenderCollateral,
        uint256 treasuryCollateral
    ) internal {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(l.interestRateBps, 0, "fixture: a zero-rate loan, so no accrual moves the split");
        (uint256 colPrice, uint8 colDec) = OracleFacet(address(diamond)).getAssetPrice(l.collateralAsset);
        (uint256 prinPrice, uint8 prinDec) = OracleFacet(address(diamond)).getAssetPrice(l.principalAsset);
        assertEq(colPrice, FALLBACK_FIXTURE_PAR_PRICE, "fixture: the collateral feed at par");
        assertEq(prinPrice, FALLBACK_FIXTURE_PAR_PRICE, "fixture: the principal feed at par");
        assertEq(colDec, prinDec, "fixture: equal feed decimals");
        assertEq(
            ERC20(l.collateralAsset).decimals(),
            ERC20(l.principalAsset).decimals(),
            "fixture: equal token decimals"
        );

        (uint16 bonusBps, uint16 treasuryBps, uint256 entryPrice) =
            _fallbackEntryTerms(l.principal, lenderCollateral, treasuryCollateral);
        l.fallbackLenderBonusBpsAtInit = bonusBps;
        l.fallbackTreasuryBpsAtInit = treasuryBps;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        mockOraclePrice(l.collateralAsset, entryPrice, colDec);
        _enterFallbackViaProducer(loanId);
        mockOraclePrice(l.collateralAsset, FALLBACK_FIXTURE_PAR_PRICE, colDec);

        (uint256 lc, uint256 tc, uint256 bc, , , bool active) =
            ClaimViewFacet(address(diamond)).getFallbackSnapshot(loanId);
        assertTrue(active, "fixture-live: an active snapshot");
        assertEq(lc, lenderCollateral, "fixture-live: the producer computed the lender slice");
        assertEq(tc, treasuryCollateral, "fixture-live: the producer computed the treasury slice");
        assertEq(
            bc,
            l.collateralAmount - lenderCollateral - treasuryCollateral,
            "fixture-live: the borrower slice is the rest"
        );
    }

    /// @dev The fallback terms (lender bonus and treasury cut, in bps, as a
    ///      loan snapshots them at initiation) and the collateral's ENTRY price
    ///      that make `LibFallback.computeFallbackEntitlements` produce exactly
    ///      `lenderCol` / `treasuryCol` for a zero-rate loan of `principal`,
    ///      with both feeds at par and equal token decimals. The producer
    ///      prices each due in collateral at the entry price,
    ///      `due * PAR / entryPrice`, the lender's rounded UP (lender first,
    ///      #1281) and the treasury's rounded down:
    ///        - lender slice >= principal: par serves; the bonus is the excess
    ///          over the principal, rounded up so the due lands on the slice;
    ///        - lender slice < principal: no bonus lowers the due below the
    ///          principal, so the collateral is priced ABOVE par at entry (a 2%
    ///          bonus, entry price = due * PAR / lenderCol, rounded up, which
    ///          rounds the slice back up onto `lenderCol`) and the caller
    ///          restores par afterwards -- the collateral fell between the
    ///          default and the cell, as it does for a real loan.
    ///      The treasury cut is then the smallest that floors onto
    ///      `treasuryCol` at that price. A zero bps reads as the protocol
    ///      default (3% / 2%), so a zero result is written as 1 bps, which adds
    ///      nothing below 10_000 units of principal. The caller asserts the
    ///      producer's actual split, so a cell asking for a shape this cannot
    ///      reach fails loudly instead of passing on a hand-made state.
    function _fallbackEntryTerms(uint256 principal, uint256 lenderCol, uint256 treasuryCol)
        internal
        pure
        returns (uint16 bonusBps, uint16 treasuryBps, uint256 entryPrice)
    {
        uint256 bonus;
        if (lenderCol >= principal) {
            entryPrice = FALLBACK_FIXTURE_PAR_PRICE;
            bonus = _fixtureCeilDiv((lenderCol - principal) * 10_000, principal);
        } else {
            bonus = 200;
            uint256 lenderDue = principal + (principal * bonus) / 10_000;
            entryPrice = _fixtureCeilDiv(lenderDue * FALLBACK_FIXTURE_PAR_PRICE, lenderCol);
        }
        uint256 treasuryDue = _fixtureCeilDiv(treasuryCol * entryPrice, FALLBACK_FIXTURE_PAR_PRICE);
        uint256 treasury = _fixtureCeilDiv(treasuryDue * 10_000, principal);
        if (bonus == 0) bonus = 1;
        if (treasury == 0) treasury = 1;
        require(bonus <= type(uint16).max && treasury <= type(uint16).max, "fixture: fallback terms out of range");
        bonusBps = uint16(bonus);
        treasuryBps = uint16(treasury);
    }

    function _fixtureCeilDiv(uint256 a, uint256 b) private pure returns (uint256) {
        return a == 0 ? 0 : (a - 1) / b + 1;
    }

    /// @dev A vault-held top-up of a FallbackPending loan through the REAL
    ///      `AddCollateralFacet.addCollateral`, paid by the stored borrower
    ///      (who holds the borrower position in these scaffolds): the deposit,
    ///      the `collateralAmount` increase and the lien increment are the
    ///      facet's own. SetupTest mocks every health factor at 2.0, which
    ///      would cure the loan on the spot; a top-up cell needs it left
    ///      FallbackPending, so this loan's health factor reads 0.9 (below the
    ///      1.5 cure floor) for the call, then 2.0 again. Fixture-live: still
    ///      FallbackPending, the custody row unchanged, one live lien over the
    ///      row and the top-up.
    function _topUpFallbackViaAddCollateral(uint256 loanId, uint256 amount) internal {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(
            uint8(l.status), uint8(LibVaipakam.LoanStatus.FallbackPending), "fixture: a FallbackPending loan"
        );
        (uint256 row0, ) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(loanId);
        ERC20Mock(l.collateralAsset).mint(l.borrower, amount);
        vm.prank(l.borrower);
        ERC20(l.collateralAsset).approve(address(diamond), amount);
        bytes memory hfCall = abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId);
        vm.mockCall(address(diamond), hfCall, abi.encode(uint256(0.9e18)));
        vm.prank(l.borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, amount);
        vm.mockCall(address(diamond), hfCall, abi.encode(uint256(2e18)));

        LibVaipakam.Loan memory post = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(
            uint8(post.status), uint8(LibVaipakam.LoanStatus.FallbackPending), "fixture-live: the top-up did not cure"
        );
        assertEq(post.collateralAmount, l.collateralAmount + amount, "fixture-live: the collateral grew by the top-up");
        (uint256 row1, ) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(loanId);
        assertEq(row1, row0, "fixture-live: the custody row is unchanged");
        (uint256 lien, bool released) =
            TestMutatorFacet(address(diamond)).getLoanCollateralLienAmount(loanId);
        assertEq(lien, post.collateralAmount, "fixture-live: one lien over the custody row and the top-up");
        assertFalse(released, "fixture-live: the lien is live");
    }

    function _signAndAcceptOffer(address acceptor, uint256 pk, uint256 offerId)
        internal
        returns (uint256)
    {
        return
            LibAcceptTestSigner.signAndAccept(address(diamond), acceptor, pk, offerId);
    }

    /// @notice Sign + accept with explicit consent + linked-loan target (sale /
    ///         offset vehicles), or a deliberately-false consent.
    function _signAndAcceptOffer(
        address acceptor,
        uint256 pk,
        uint256 offerId,
        bool consent,
        uint256 linkedLoanId
    ) internal returns (uint256) {
        return LibAcceptTestSigner.signAndAccept(
            address(diamond), acceptor, pk, offerId, consent, linkedLoanId
        );
    }

    /**
     * @notice Pre-fund an actor's vault with `amount` of `token` using
     *         the direct-transfer + counter-record pattern. Mirrors the
     *         `_acceptBorrowerOffer` setup that RefinanceFacetTest uses
     *         for `newLender`.
     *
     * @dev    The vault counter is ticked via
     *         `recordVaultDepositERC20` so the subsequent
     *         `vaultWithdrawERC20` calls don't underflow
     *         `protocolTrackedVaultBalance`. The proxy receives the
     *         tokens directly (not via `vaultDepositERC20From`) so the
     *         actor doesn't need a separate approval to their own vault.
     */
    function _fundActorVault(
        address actor,
        address token,
        uint256 amount
    ) internal {
        address proxy = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(actor);
        ERC20Mock(token).mint(actor, amount);
        vm.prank(actor);
        ERC20(token).transfer(proxy, amount);
        vm.prank(address(diamond));
        VaultFactoryFacet(address(diamond)).recordVaultDepositERC20(
            actor, token, amount
        );
        TestMutatorFacet(address(diamond)).creditDepositoryHoldingRaw(actor, token, amount);
    }

    /// @dev Money that rests in `actor`'s vault without being theirs:
    ///      tracked there, never credited to them.
    function _restInVault(address actor, address token, uint256 amount) internal {
        address proxy = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(actor);
        ERC20Mock(token).mint(proxy, amount);
        vm.prank(address(diamond));
        VaultFactoryFacet(address(diamond)).recordVaultDepositERC20(actor, token, amount);
    }

    /**
     * @notice Convenience wrapper for the most common atomic-refinance
     *         integration test pattern: a "new lender" who can accept a
     *         refinance-tagged Borrower offer with a single subsequent
     *         `acceptOffer` call.
     *
     * @dev    Equivalent to `_provisionFundedActor` + `_fundActorVault`.
     *         Returns the actor address with wallet AND vault funded
     *         AND a standing diamond approval ready.
     */
    function _provisionFundedActorWithVault(
        string memory name,
        address token,
        uint256 totalAmount
    ) internal returns (address actor) {
        // Half to wallet, half to vault — covers the "balance is split"
        // case naturally. Tests that need a different split can call
        // the two primitives directly.
        uint256 wallet = totalAmount / 2;
        uint256 vault = totalAmount - wallet;
        actor = _provisionFundedActor(name, token, wallet);
        if (vault > 0) {
            _fundActorVault(actor, token, vault);
        }
    }

    /**
     * @notice Set a standing diamond approval on `token` for an EXISTING
     *         actor. Useful when the test reuses one of the standard
     *         actors (`lender` / `borrower`) but needs the approval
     *         set independently of any other setup.
     */
    function _grantStandingApprovalToDiamond(
        address actor,
        address token
    ) internal {
        vm.prank(actor);
        ERC20(token).approve(address(diamond), type(uint256).max);
    }

    /// @dev #730 — drive a risk-terms change through the commit-reveal flow
    ///      (`commitRiskTermsBump` is ADMIN_ROLE, `revealRiskTermsBump` is
    ///      PAUSER_ROLE; the test contract = `owner` holds both). `termsAnchor` is
    ///      the secret preimage; production governance uses a fresh RANDOM secret.
    ///      Returns the new version.
    function _bumpRiskTerms(bytes32 termsAnchor) internal returns (uint64) {
        RiskAccessFacet(address(diamond)).commitRiskTermsBump(
            keccak256(abi.encode(termsAnchor))
        );
        return RiskAccessFacet(address(diamond)).revealRiskTermsBump(termsAnchor);
    }

    // ─── #1566 slice 4 PR B — the reward custody activation fixture ──────────

    /// @dev A2-iii — preview BY EXECUTION: run `user`'s claim through
    ///      {RewardClaimFacet.simulateClaimInteractionRewards}, which always
    ///      reverts, and decode the figures from its revert data. A revert
    ///      other than the simulation's is what the claim itself would revert
    ///      with (nothing to claim, a reservation, the pause), reported here
    ///      as nothing claimable — (0, 0, 0) — exactly as the app reads it.
    ///      Not a view: the frame writes before it reverts, so no helper
    ///      built on it can be `view` either.
    ///      Sent from `user`, as the app sends it: a claimant with no vault
    ///      yet gets one from their own claim only, so a simulation somebody
    ///      else sends for them is refused.
    function previewByExecution(address user) internal returns (uint256 amount, uint256 fromDay, uint256 toDay) {
        (, amount, fromDay, toDay) = previewByExecutionStatus(user, LibVaipakam.RewardDelivery.Default);
    }

    function previewByExecutionTo(address user, LibVaipakam.RewardDelivery venue)
        internal
        returns (uint256 amount, uint256 fromDay, uint256 toDay)
    {
        (, amount, fromDay, toDay) = previewByExecutionStatus(user, venue);
    }

    /// @dev As above, with whether the claim COMPLETED: a completed claim that
    ///      paid the user nothing (a forfeit routed to treasury) is distinct
    ///      from a claim the Diamond refused, and the figures alone cannot say.
    function previewByExecutionStatus(address user, LibVaipakam.RewardDelivery venue)
        internal
        returns (bool completed, uint256 amount, uint256 fromDay, uint256 toDay)
    {
        vm.prank(user);
        (bool ok, bytes memory ret) = address(diamond).call(
            abi.encodeWithSelector(RewardClaimFacet.simulateClaimInteractionRewards.selector, user, venue)
        );
        require(!ok, "simulation must revert");
        if (ret.length == 100 && bytes4(ret) == bytes4(keccak256("InteractionRewardsSimulation(uint256,uint256,uint256)"))) {
            bytes memory data = new bytes(96);
            for (uint256 i; i < 96; ++i) data[i] = ret[i + 4];
            (amount, fromDay, toDay) = abi.decode(data, (uint256, uint256, uint256));
            completed = true;
        }
    }

    /// @dev Runs the per-chain activation ceremony the way the ceremony script
    ///      does, on a Diamond whose reward role is ALREADY configured (the
    ///      freeze arms at activation, so configure first): manual pause →
    ///      bind the holder if unbound → re-record the complete cut (a suite's
    ///      own mock cuts change the routed set) → activate at the live
    ///      pause epoch →
    ///      unpause. Then funds the pool through the registered writer when
    ///      `fund` is non-zero (this contract mints and approves). A
    ///      canonical Diamond that never funds pays nothing: its delivered
    ///      bound is `received − paid`, zero until funded — which is why the
    ///      canonical suites that claim or remit call this in their setup.
    ///      Leaves the Diamond UNPAUSED; call it from an unpaused state.
    function activateRewardCustodyForTest(address vpfi, uint256 fund) internal {
        RewardCustodyFacet custody = RewardCustodyFacet(address(diamond));
        AdminFacet admin = AdminFacet(address(diamond));
        admin.pause();
        if (custody.rewardCustodyHolder() == address(0)) {
            custody.bindRewardCustodyHolder();
        }
        (, , , uint64 epoch) = LibPausable.decodePausableSlot(
            vm.load(address(diamond), LibPausable.PAUSABLE_STORAGE_POSITION)
        );
        custody.stampRewardCustodyCutover();
        custody.activateRewardCustody(epoch, false);
        admin.unpause();
        if (fund != 0) fundRewardPoolForTest(vpfi, fund);
    }

    /// @dev Mint `amount` to this contract, approve the Diamond, fund the
    ///      pool through the registered writer.
    function fundRewardPoolForTest(address vpfi, uint256 amount) internal {
        IVpfiMintableForTest(vpfi).mint(address(this), amount);
        IVpfiMintableForTest(vpfi).approve(address(diamond), amount);
        RewardCustodyFacet(address(diamond)).fundRewardPool(amount);
    }
}
