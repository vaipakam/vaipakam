// src/test/HelperTest.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferParallelSaleFacet} from "../src/facets/OfferParallelSaleFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferAcceptFeeFacet} from "../src/facets/OfferAcceptFeeFacet.sol";
import {LibTestAcceptTermsCut} from "./helpers/LibTestAcceptTermsCut.sol";
import {LibTestLoanOpenRecordCut} from "./helpers/LibTestLoanOpenRecordCut.sol";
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
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {SignedOfferMatchFacet} from "../src/facets/SignedOfferMatchFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferMutateFacet} from "../src/facets/OfferMutateFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {EarlyWithdrawalFacet} from "../src/facets/EarlyWithdrawalFacet.sol";
import {LibTestSplit3902Cut} from "./helpers/LibTestSplit3902Cut.sol";
import {LibTestAutoExtendChargeCut} from "./helpers/LibTestAutoExtendChargeCut.sol";
import {EarlyWithdrawalDirectFacet} from "../src/facets/EarlyWithdrawalDirectFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {PrecloseOffsetFacet} from "../src/facets/PrecloseOffsetFacet.sol";
import {PrepayListingFacet} from "../src/facets/PrepayListingFacet.sol";
import {NFTPrepayListingFacet} from "../src/facets/NFTPrepayListingFacet.sol";
import {NFTPrepayDutchListingFacet} from "../src/facets/NFTPrepayDutchListingFacet.sol";
import {NFTPrepayListingAtomicFacet} from "../src/facets/NFTPrepayListingAtomicFacet.sol";
import {NFTPrepayAutoListFacet} from "../src/facets/NFTPrepayAutoListFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {RiskSplitLiquidationFacet} from "../src/facets/RiskSplitLiquidationFacet.sol";
import {RiskDiscountedLiquidationFacet} from "../src/facets/RiskDiscountedLiquidationFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {VaultPayoutFacet} from "../src/facets/VaultPayoutFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {SwapToRepayFacet} from "../src/facets/SwapToRepayFacet.sol";
import {SwapToRepayPartialFacet} from "../src/facets/SwapToRepayPartialFacet.sol";
import {SwapToRepayIntentFacet} from "../src/facets/SwapToRepayIntentFacet.sol";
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
import {IntentDispatchFacet} from "../src/facets/IntentDispatchFacet.sol";
import {AutoLifecycleFacet} from "../src/facets/AutoLifecycleFacet.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {EncumbranceMutateFacet} from "../src/facets/EncumbranceMutateFacet.sol";
import {SignedOfferFacet} from "../src/facets/SignedOfferFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {LenderIntentViewFacet} from "../src/facets/LenderIntentViewFacet.sol";
import {RiskAccessFacet} from "../src/facets/RiskAccessFacet.sol";
import {RiskPreviewFacet} from "../src/facets/RiskPreviewFacet.sol";
import {SaleAdmissionFacet} from "../src/facets/SaleAdmissionFacet.sol";
import {MulticallFacet} from "../src/facets/MulticallFacet.sol";
import {FeeEntitlementFacet} from "../src/facets/FeeEntitlementFacet.sol";
import {AggregatorAdapterFactoryFacet} from "../src/facets/AggregatorAdapterFactoryFacet.sol";
import {IntentPreviewFacet} from "../src/facets/IntentPreviewFacet.sol";
import {ReceiverFacet} from "../src/facets/ReceiverFacet.sol";
import {LibTestConsolidationCut} from "./helpers/LibTestConsolidationCut.sol";
import {IntentConfigFacet} from "../src/facets/IntentConfigFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {RateModelFacet} from "../src/facets/RateModelFacet.sol";
import {VaipakamNFTMetadataFacet} from "../src/facets/VaipakamNFTMetadataFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {OwnershipFacet} from "../src/facets/OwnershipFacet.sol";
import {LibTestProtectedCut} from "./helpers/LibTestProtectedCut.sol";
// #229 — the remaining production facets being added to SetupTest's
// 28-facet cut. DiamondLoupeFacet + OracleAdminFacet + LegalFacet
// have no existing import in HelperTest because the prior
// SetupTest.cut[] didn't route them; the 6 other missing facets
// (VPFIDiscountFacet, StakingRewardsFacet, InteractionRewardsFacet,
// RewardReporter/Aggregator, OwnershipFacet) were imported below
// but never wired into the 28-facet cut. After #229 SetupTest is a
// true strict superset of production (+ TestMutatorFacet test-only).
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {LegalFacet} from "../src/facets/LegalFacet.sol";
import {LibTestTermsCut} from "./helpers/LibTestTermsCut.sol";
import {TreasuryFacet} from "../src/facets/TreasuryFacet.sol";
import {PayrollFacet} from "../src/facets/PayrollFacet.sol";
import {PartialWithdrawalFacet} from "../src/facets/PartialWithdrawalFacet.sol";
import {RefinanceFacet} from "../src/facets/RefinanceFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {MetricsDashboardFacet} from "../src/facets/MetricsDashboardFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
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
import {RewardReporterFacet} from "../src/facets/RewardReporterFacet.sol";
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
import {RewardClosureFacet} from "../src/facets/RewardClosureFacet.sol";
import {RewardEraFacet} from "../src/facets/RewardEraFacet.sol";
import {ServiceCapacityFacet} from "../src/facets/ServiceCapacityFacet.sol";
import {OfferMatchIntentFacet} from "../src/facets/OfferMatchIntentFacet.sol";
import {FacetSelectors} from "../script/lib/FacetSelectors.sol";
import {RewardSweepWalkFacet} from "../src/facets/RewardSweepWalkFacet.sol";
import {RewardForfeitWalkFacet} from "../src/facets/RewardForfeitWalkFacet.sol";
import {RewardCompensationDispatchFacet} from "../src/facets/RewardCompensationDispatchFacet.sol";
import {RewardCommitmentFacet} from "../src/facets/RewardCommitmentFacet.sol";
import {RepatriationFacet} from "../src/facets/RepatriationFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {OfferBookFacet} from "../src/facets/OfferBookFacet.sol";
import {SaleFloorFacet} from "../src/facets/SaleFloorFacet.sol";
import {LoanFiguresFacet} from "../src/facets/LoanFiguresFacet.sol";
import {LiquidationFormFacet} from "../src/facets/LiquidationFormFacet.sol";
import {PriceRecordFacet} from "../src/facets/PriceRecordFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {MarketLedgerFacet} from "../src/facets/MarketLedgerFacet.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {InstantFillFacet} from "../src/facets/InstantFillFacet.sol";
import {RateAuctionFacet} from "../src/facets/RateAuctionFacet.sol";
import {RateAuctionSettleFacet} from "../src/facets/RateAuctionSettleFacet.sol";
import {InstantTakeoverFacet} from "../src/facets/InstantTakeoverFacet.sol";
import {OfferMaterializeFacet} from "../src/facets/OfferMaterializeFacet.sol";
import {CollectionOfferFacet} from "../src/facets/CollectionOfferFacet.sol";
import {ReadyBalanceFacet} from "../src/facets/ReadyBalanceFacet.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {LibTestSettlementLeg} from "./helpers/LibTestSettlementLeg.sol";
import {LibTestClaimViewCut} from "./helpers/LibTestClaimViewCut.sol";
import {RecoveryClawbackFacet} from "../src/facets/RecoveryClawbackFacet.sol";

import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {CollateralLienFacet} from "../src/facets/CollateralLienFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {IntegratorFacet} from "../src/facets/IntegratorFacet.sol";
import {StandingOfferCheckFacet} from "../src/facets/StandingOfferCheckFacet.sol";
import {ReferralFacet} from "../src/facets/ReferralFacet.sol";
import {RateLinkFacet} from "../src/facets/RateLinkFacet.sol";
import {LibTestRateLinkCut} from "./helpers/LibTestRateLinkCut.sol";
import {LenderCashOutFacet} from "../src/facets/LenderCashOutFacet.sol";
import {PositionWorthFacet} from "../src/facets/PositionWorthFacet.sol";
import {FallbackMatchLegFacet} from "../src/facets/FallbackMatchLegFacet.sol";
import {OutflowLimitFacet} from "../src/facets/OutflowLimitFacet.sol";
import {OutflowLimitViewFacet} from "../src/facets/OutflowLimitViewFacet.sol";
import {SwapToRepaySettleFacet} from "../src/facets/SwapToRepaySettleFacet.sol";
import {CollateralSwapFacet} from "../src/facets/CollateralSwapFacet.sol";
import {CollateralSwapCheckFacet} from "../src/facets/CollateralSwapCheckFacet.sol";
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
import {OfferPriceGuardFacet} from "../src/facets/OfferPriceGuardFacet.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

contract HelperTest {

    function getTestMutatorFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](257); // +setBorrowerClaimPaidRaw +setBorrowerSurplusClaimRaw (was 253); #4525 -setTreasuryFeeBpsRaw (was 254); -clearLoanIndexRegimeRaw -removeUserLoanIdRaw -getLoanHolderIndexExactRaw (was 257); +creditDepositoryHoldingRaw (was 256); #3379 +setIntentOriginOwnerRaw (was 255); #3334 +checkGrantRaw (was 254); #3851 +getOfferIdToLoanIdRaw (was 253); #4137 -setBackstopAbsorbCashRaw (was 254); #3396 PK-1 +encumberParkedLegRaw (was 253); #4184 +setCanonicalVpfiChainRaw (was 252); #3844 +setTakeoverOfferLoanRaw (was 251); #3649 +setFeeFloorsRaw (was 250); #3538 +setFallbackGate (was 249); #3569 -setTreasuryAddress (was 250); #910 +setKeeperTierRaw +setTierLiqDiscountBpsRaw (was 248); #3272 p2 -setEthUsdFeedRaw -setWethContractRaw (was 250); #3205 -getLockedTokenCount -getOperatorApprovalEpoch -getOperatorApprovalGrantEpoch -forceSetLockWithoutCounter (was 254); #3204 -setVaultVersionRaw -setMandatoryVaultVersionRaw (was 256); #2828 -clearTransportBatchDaysRaw (was 257); protected vault +setTrackedHoldingRaw (was 256); #1209 r2 +pushSellerClaimRaw (was 255); #1209 -setLenderPaidThroughRaw -setLenderPaidThroughWithPrincipalRaw -setLenderMarkVoidedRaw -setLenderTenureStartRaw (was 259); #2961 +setPacketDisposedRaw (was 258); #2876 +setOfferPrepayListingExecutorRaw (was 257); #1980 -setBorrowerLifVpfiHeldRaw (was 258); #918 setDayDeliveryProvedByRaw -> setDayDeliveryLandedRaw (net 0); #2910 PR 2 -setRemitReservationFinalizedRaw -setReleasedRemitHistoryRaw -setRemitReservationReleasedRaw (was 261); #2910 -setRecoveryAttributionRaw (was 262); #2875 item 3 +setRecycleBucketAbsorbedRaw -setRecycleCustodyRelocatedRaw -setReleasedRemitStrandedRaw -setRemitReleasedCountRaw (was 264, net 262); #2875 -clearDayLapseClockRaw -setReceivedRemitRaw (was 266); #1944 +setDayDeliveryProvedByRaw -setMirrorCommitReservedRaw (net 0); #2740 -getPrincipalPlusAccruedInterest -getTreasuryAndPrecloseFee +getSaleLegs (was 267); #2736 +setTierLtvCacheRaw (was 266); #1820 +guardedVpfiOutAndBackRaw (was 265); pre-d6 retirement -setRemitSplitOnWireRaw -unadmitTransportBatchRaw -setPacketDayListRaw +clearPacketAttestedRaw +relocateFreshIngressRaw (was 266); #2621 +setExpectedSourceChainIdsRaw (was 265); #2559 r5 +setPerkCreditsRaw (was 264); #2559 r2 +setPerkStateRaw (was 263); #1219 Codex #2556 r1 +setArmingFeeRateRaw (was 262); #1566 S3 +1-0 (swap-to-repay lot raw) (was 261); #1566 S2b +setFallbackVaultCustodyRaw (was 260); #2459 r6 +setChainConsumedRecycledRaw; #2459 r5 -uncreditFreshInHolderRaw -uncreditFreshForPacketRaw (the demotion no longer unwinds custody); #2459 r4 +setAggregatorAdapterRaw; PR 1 re-review +2 raw (expiry begun, re-credit tally); A2-iii +3 raw (attested caps, ledger reservation, day needs); 3b-ii-A2 r22 +loanSideRewardPaidRaw; #2342 +setLegacyFrozenVpfiRaw; 3b-ii-A2 +13 raw reads +5 raw writes; #1566 closure 2 — +creditInflowRawWithBefore (was 200); slice 4 PR B +5; cutover PR 2 +5; transport epochs 3b-i r3 +3; #2258 raw release +3; 3b-ii-A +1, then -1 with the pre-list scene (Codex #2296 items 2 and 4); r26 +1 flexible caps; 3b-ii-A2 r21 +1 ledger reservation
        // APPEND VIA A CURSOR, never a hand-written index (#1457 r11).
        //
        // Hand-numbered slots made a specific merge outcome silent: two
        // branches starting from the same base both bump the length to the
        // same number and both assign the same index. Git coalesces the
        // identical length edit and keeps BOTH assignments, so the second
        // overwrites the first — one selector is simply lost, every slot is
        // still non-zero, and the array length still matches. That is the
        // shape in this repository's own `b33a12d` merge.
        //
        // The zero-slot scan that used to live at the end of this function
        // could not see it, which is worth stating plainly: the guard was
        // vacuous for the exact case it was written for. A cursor removes the
        // case instead of detecting it — two surviving appends both land, and
        // if the length was not bumped far enough the array access reverts
        // loudly rather than dropping a selector.
        uint256 n;
        // #1504 — drive a REAL LibVpfiRecycle.credit so a test can observe
        // the live routing decision rather than seeding either side.
        selectors[n++] = TestMutatorFacet.creditRecycleRaw.selector;
        selectors[n++] = TestMutatorFacet.creditInflowRawWithBefore.selector;
        // #1222 M3 B2-d5 — real consume path for the custody-exclusion tests.
        selectors[n++] = TestMutatorFacet.consumeRecycleRaw.selector;
        // #1222 M3 B3 — real forfeit/expiry release path for the
        // commitment-retirement counter tests.
        selectors[n++] =
            TestMutatorFacet.releaseRecycleCommitmentRaw.selector;
        selectors[n++] = TestMutatorFacet.getRecycleBucketRaw.selector;
        selectors[n++] =
            TestMutatorFacet.setChainDayCommitmentCompleteRaw.selector;
        // #1222 M3 B2-d1 — local interest-close marker for the send race guard.
        selectors[n++] = TestMutatorFacet.setChainReportSentAtRaw.selector;
        // #1222 M3 B2-d2 — destination-chain funding stamp for remit clamp tests.
        selectors[n++] = TestMutatorFacet.setChainDayFundingRaw.selector;
        // #1222 M3 B2-d2 — remit-ineligible flag for the manual-budget anchor.
        selectors[n++] = TestMutatorFacet.setChainDayRemitIneligibleRaw.selector;
        // #1222 M3 B2-d2 — outstanding-commitment baseline for retire asserts.
        selectors[n++] = TestMutatorFacet.setOutstandingCommitRaw.selector;
        // #1568 C2 — keeper-earmark seed + surplus-debit wrapper.
        selectors[n++] = TestMutatorFacet.setRecycleKeeperBudgetRaw.selector;
        selectors[n++] =
            TestMutatorFacet.debitRepatriationSurplusRaw.selector;
        // #1566 closure 2 cutover PR 2 — the evidence writer + the restore driver.
        selectors[n++] = TestMutatorFacet.setPacketFreshAuthenticatedRaw.selector;
        selectors[n++] = TestMutatorFacet.restoreReleasedRemitRaw.selector;
        selectors[n++] = TestMutatorFacet.consumeRecycleRawBounded.selector;
        selectors[n++] = TestMutatorFacet.consumeRecycleRawAsRemit.selector;
        selectors[n++] = TestMutatorFacet.setRemitReservationSplitRaw.selector;
        // #1566 slice 4 PR B — raw role inputs + the freeze flag.
        selectors[n++] = TestMutatorFacet.setRewardRoleRaw.selector;
        selectors[n++] = TestMutatorFacet.getRewardRoleChangesFrozenRaw.selector;
        selectors[n++] = TestMutatorFacet.setRecoveryPositionWithOverageRaw.selector;
        selectors[n++] = TestMutatorFacet.setRewardRoleChangesFrozenRaw.selector;
        selectors[n++] = TestMutatorFacet.setRewardCustodyCutoverRaw.selector;
        // #1618 r6 — selector-registry pointer for the live lane bound.
        selectors[n++] =
            TestMutatorFacet.setCrossChainMessengerRaw.selector;
        // #1222 M3 B2-d3 — per-chain remit split for the netting identity.
        selectors[n++] =
            TestMutatorFacet.chainRewardBudgetSplitForDayRaw.selector;
        // #1222 M3 B2-d3 — stamp a local commit for the clamp test.
        selectors[n++] =
            TestMutatorFacet.setChainDayFundingLocalCommitRaw.selector;
        selectors[n++] =
            TestMutatorFacet.setChainDayFundingKeeperAllocateRaw.selector;
        // #1222 M3 B2-d3 — reconstruct a pre-d3 applied broadcast.
        selectors[n++] = TestMutatorFacet.setBroadcastV2AppliedRaw.selector;
        // #1222 M3 B4-d — place the remitted term at the fresh-cap boundary.
        selectors[n++] =
            TestMutatorFacet.setRewardBudgetRemittedGlobalRaw.selector;
        selectors[n++] = TestMutatorFacet.userClaimFundingNeedRaw.selector;
        selectors[n++] = TestMutatorFacet.setLoanSideRewardedDaysRaw.selector;
        // #1222 M3 B1 — seed the reported recycled cumulative.
        selectors[n++] = TestMutatorFacet.setRecycleCreditedCumulativeRaw.selector;
        // #1222 M3 B2-b — threshold read for the V2-ingress atomicity tests.
        selectors[n++] = TestMutatorFacet.dayCapThreshold18Raw.selector;
        selectors[n++] = TestMutatorFacet.setLoan.selector;
        selectors[n++] = TestMutatorFacet.setOffer.selector;
        // #3538 — seed a loan's failed-sale record.
        selectors[n++] = TestMutatorFacet.setFallbackGate.selector;
        selectors[n++] = TestMutatorFacet.setNextLoanId.selector;
        selectors[n++] = TestMutatorFacet.setNextOfferId.selector;
        selectors[n++] = TestMutatorFacet.setKYCEnforcementFlag.selector;
        // #687-B: 5 staking accrual mutator/getters removed with the 5% yield;
        // the 5 former tail entries fill the freed slots ([6],[11]-[14]) so this
        // fixed-size set stays complete.
        selectors[n++] = TestMutatorFacet.setInteractionPoolPaidOut.selector;
        selectors[n++] = TestMutatorFacet.setInteractionLastClaimedDay.selector;
        selectors[n++] = TestMutatorFacet.setDailyLenderInterest.selector;
        selectors[n++] = TestMutatorFacet.setDailyBorrowerInterest.selector;
        selectors[n++] = TestMutatorFacet.pushUserLoanIdRaw.selector;
        selectors[n++] = TestMutatorFacet.vpfiTokenRaw.selector;
        selectors[n++] = TestMutatorFacet.setHeldForLenderEncumberedRaw.selector;
        selectors[n++] = TestMutatorFacet.creditDepositoryHoldingRaw.selector;
        selectors[n++] = TestMutatorFacet.setVpfiTokenRaw.selector;
        selectors[n++] = TestMutatorFacet.setCanonicalVpfiChainRaw.selector;
        selectors[n++] = TestMutatorFacet.setKnownGlobalDailyInterest.selector;
        selectors[n++] = TestMutatorFacet.setKnownGlobalSet.selector;
        selectors[n++] = TestMutatorFacet.pushUserLoanId.selector;
        selectors[n++] = TestMutatorFacet.pushUserOfferId.selector;
        selectors[n++] = TestMutatorFacet.setOfferCancelled.selector;
        selectors[n++] = TestMutatorFacet.scaffoldActiveLoan.selector;
        selectors[n++] = TestMutatorFacet.scaffoldOpenOffer.selector;
        selectors[n++] = TestMutatorFacet.scaffoldLoanStatusChange.selector;
        selectors[n++] = TestMutatorFacet.getActiveLoanIdsListLength.selector;
        selectors[n++] = TestMutatorFacet.getActiveLoanIdAt.selector;
        selectors[n++] = TestMutatorFacet.getActiveLoanIdPos.selector;
        selectors[n++] = TestMutatorFacet.getActiveOfferIdsListLength.selector;
        selectors[n++] = TestMutatorFacet.getActiveOfferIdAt.selector;
        selectors[n++] = TestMutatorFacet.getActiveOfferIdPos.selector;
        selectors[n++] = TestMutatorFacet.getActiveLoansCounter.selector;
        selectors[n++] = TestMutatorFacet.getActiveOffersCounter.selector;
        selectors[n++] = TestMutatorFacet.getTotalLoansEverCreatedCounter.selector;
        selectors[n++] = TestMutatorFacet.getLoansEndedBadlyCounter.selector;
        selectors[n++] = TestMutatorFacet.getInterestRateBpsSumCounter.selector;
        selectors[n++] = TestMutatorFacet.getUniqueUserCounter.selector;
        selectors[n++] = TestMutatorFacet.getUserSeenFlag.selector;
        selectors[n++] = TestMutatorFacet.setInteractionCapVpfiPerEthRaw.selector;
        // Vestigial (T-068): writes the deprecated `localEid` legacy
        // slot. The canonical-buy path now keys the per-wallet cap by
        // `block.chainid`, so no stamping is needed — kept only so the
        // 62-entry selector list need not be re-indexed.
        selectors[n++] = TestMutatorFacet.setLocalEidForTest.selector;
        selectors[n++] = TestMutatorFacet.pushRewardEntry.selector;
        // Gated default-DENY country-pair check — exposed for the
        // industrial-fork coverage in `CountryPairGatedTest`. Retail
        // never calls the gated branch.
        selectors[n++] = TestMutatorFacet.canTradeBetweenStorageGated.selector;
        // T-032 — direct `s.wethContract` writer for the
        // `NotificationFeeTest` fixture (OracleAdminFacet isn't cut
        // into the minimal test diamond, so the production
        // owner-gated setter isn't reachable from test setUp).
        // Layout-resilient `loan.liquidationLtvBpsAtInit` writer.
        // PR2 of internal-match work replaced the old
        // `setLiqThresholdBpsRaw` (which wrote the retired per-asset
        // `RiskParams.liqThresholdBps`) with this per-loan snapshot
        // writer. Used by HF tests to stress the
        // `liquidationLtvBpsAtInit == 0` branch.
        selectors[n++] = TestMutatorFacet.setLiquidationLtvBpsAtInitRaw.selector;
        // The loan's own recorded share of interest, for the sale rules.
        selectors[n++] = TestMutatorFacet.setLoanInterestShareRaw.selector;
        selectors[n++] = TestMutatorFacet.setFeeFloorsRaw.selector;
        // Layout-resilient mapping writers used by EarlyWithdrawal
        // tests to scaffold loan-sale state without slot math.
        selectors[n++] = TestMutatorFacet.setOfferIdToLoanIdRaw.selector;
        selectors[n++] = TestMutatorFacet.setHeldForLenderRaw.selector;
        selectors[n++] = TestMutatorFacet.setSaleProceedsEscrowRaw.selector;
        selectors[n++] = TestMutatorFacet.clearSaleListingBoundsRaw.selector;
        selectors[n++] = TestMutatorFacet.getSaleListingBoundsRaw.selector;
        selectors[n++] = TestMutatorFacet.metricsCountLoanRaw.selector;
        selectors[n++] = TestMutatorFacet.getActiveLoanListPosRaw.selector;
        selectors[n++] = TestMutatorFacet.getLifetimeLoanCountersRaw.selector;
        // Re-base a loan's interest-accrual clock directly.
        selectors[n++] = TestMutatorFacet.setInterestAccrualStartRaw.selector;
        // Layout-resilient claim writers used by ClaimFacetTest to
        // exercise the NothingToClaim revert + held-only paths
        // without slot math.
        selectors[n++] = TestMutatorFacet.setLenderClaimAmountRaw.selector;
        selectors[n++] = TestMutatorFacet.setBorrowerClaimAmountRaw.selector;
        selectors[n++] = TestMutatorFacet.setLenderClaimAssetRaw.selector;
        selectors[n++] = TestMutatorFacet.setBorrowerClaimAssetRaw.selector;
        selectors[n++] = TestMutatorFacet.setBorrowerClaimPaidRaw.selector;
        selectors[n++] = TestMutatorFacet.setBorrowerSurplusClaimRaw.selector;
        // NFT-claim field setters (assetType + tokenId + quantity) for
        // ERC721 / ERC1155 claim-asset coverage tests.
        selectors[n++] = TestMutatorFacet.setLenderClaimNFTFieldsRaw.selector;
        selectors[n++] = TestMutatorFacet.setBorrowerClaimNFTFieldsRaw.selector;
        // T-048 — layout-resilient treasury IOU writer used by
        // TreasuryFacetTest.
        selectors[n++] = TestMutatorFacet.setTreasuryBalanceRaw.selector;
        // Layout-resilient sale/offset/vault-version/min-partial
        // mutators used by the LoanFacet, RefinanceFacet, OfferFacet,
        // VaultFactoryFacet and RepayFacet test suites — replaces
        // the previous `vm.store` + hardcoded slot offset pattern.
        selectors[n++] = TestMutatorFacet.setSaleOfferToLoanIdRaw.selector;
        selectors[n++] = TestMutatorFacet.setOffsetOfferToLoanIdRaw.selector;
        selectors[n++] = TestMutatorFacet.setMinPartialBpsRaw.selector;
        // Layout-resilient read of `s.userVaipakamVaults[user]` for
        // tests that need a user's vault address bypassing the
        // mandatory-version check on the production getter.
        selectors[n++] = TestMutatorFacet.getUserVaipakamVaultRaw.selector;
        // FlashLoanLiquidationPath.md — flip the discount-path master
        // kill-switch in fixtures that don't cut ConfigFacet.
        selectors[n++] = TestMutatorFacet.setDiscountPathEnabledRaw.selector;
        selectors[n++] = TestMutatorFacet.setConfidenceTierRaw.selector; // #4083 (was setKeeperTierRaw)
        selectors[n++] = TestMutatorFacet.setTierLiqDiscountBpsRaw.selector;
        // MarketRateWidgetAndDepthTieredLTV.md — same pattern for the
        // depth-tiered-LTV master kill-switch. Refinance / Preclose /
        // OfferMatch test fixtures use this to assert both regimes
        // (switch ON tier-aware caps + relaxed HF floor; switch OFF
        // legacy `LTV ≤ loanInitMaxLtvBps` + `HF ≥ 1.5`) without cutting
        // ConfigFacet into their minimal diamonds.
        selectors[n++] = TestMutatorFacet.setDepthTieredLtvEnabledRaw.selector;
        // PR2 of internal-match work — per-tier liquidation-LTV
        // direct-write helper for fixtures that don't cut
        // ConfigFacet. Used in test setUps to pin all three tiers
        // to a single value (e.g. 8500) and preserve legacy HF math
        // that assumed an 85% per-asset threshold.
        selectors[n++] = TestMutatorFacet.setTierLiquidationLtvBpsAllRaw.selector;
        // PR5 — direct write to `protocolTrackedVaultBalance` so
        // execution-body tests can scaffold loans without running
        // the `initiateLoan` flow.
        selectors[n++] = TestMutatorFacet.setProtocolTrackedVaultBalanceRaw.selector;
        selectors[n++] = TestMutatorFacet.setMoveOutExemption.selector;
        selectors[n++] = TestMutatorFacet.moveOutExemption.selector;
        // EC-003 Phase 1 — direct write to `fallbackSnapshot[loanId]`
        // so FallbackPending fixtures can scaffold the snap (lender /
        // treasury / borrower entitlements + active flag) without
        // running the full at-fallback liquidation flow.
        selectors[n++] = TestMutatorFacet.setFallbackSnapshotRaw.selector;
        // #1566 S2b -- the fallback custody row beside the snapshot, only for
        // the two shapes the producer never makes (FallbackCustodyTest F16
        // and F16b); every other fixture enters through the real producer.
        selectors[n++] = TestMutatorFacet.setFallbackVaultCustodyRaw.selector;
        selectors[n++] = TestMutatorFacet.setIntentCustodialCollateralRaw.selector;
        // LibPositionNFT route-state + mint direct manipulators — exposed for
        // the focused setApprovalForAll-during-lock unit test. Names
        // intentionally avoid the `test*` prefix so Foundry's test
        // discovery doesn't try to run these as fuzz cases.
        selectors[n++] = TestMutatorFacet.mintNFTRaw.selector;
        selectors[n++] = TestMutatorFacet.lockNFTRaw.selector;
        selectors[n++] = TestMutatorFacet.unlockNFTRaw.selector;
        // Burn + epoch readers — Codex P1 follow-ups on the
        // setApprovalForAll-during-lock hardening (PR #282, L145 burn
        // counter drift; L151 pre-lock operator approval survives the
        // lock/unlock cycle).
        selectors[n++] = TestMutatorFacet.burnNFTRaw.selector;
        // Codex P1 round-2 follow-up — direct `locks[tokenId]` writer
        // that skips the counter increment, used to simulate a
        // pre-PR-#282 diamond upgrade state where a token is locked but
        // the owner's `lockedTokenCount` is 0.
        // T-086 step 3 — LibCollateralSettlement view proxies + raw
        // treasury-fee setter for the focused floor-formula tests.
        selectors[n++] = TestMutatorFacet.getLiveFloor.selector;
        selectors[n++] = TestMutatorFacet.getSaleLegs.selector;
        // T-086 step 10 — test-only direct invoke of LibPrepayCleanup.
        selectors[n++] = TestMutatorFacet.invokePrepayCleanup.selector;
        // T-086 Round-7 (#355) — auto-list state mutators.
        selectors[n++] = TestMutatorFacet.setPrepayListingOrderHash.selector;
        selectors[n++] = TestMutatorFacet.setPrepayListingExecutor.selector;
        selectors[n++] = TestMutatorFacet.setOfferPrepayListingExecutorRaw.selector;
        selectors[n++] = TestMutatorFacet.setPrepayListingAutoListOptedOut.selector;
        // (getPrepayListingAutoListOptedOut removed — production reads
        // it via NFTPrepayListingFacet.getPrepayListingAutoListOptedOut
        // after the Codex round-13 P2 #3 follow-up.)
        selectors[n++] = TestMutatorFacet.getPrepayListingAutoListNonce.selector;
        // #407 PR 4 (T-407-B, 2026-06-12) — direct write to the
        // encumbrance aggregate so the withdraw-guard tests can pin
        // the lien state without driving the full loan-init lifecycle.
        selectors[n++] = TestMutatorFacet.setEncumberedRaw.selector;
        // #569 Codex #572 round-4 P2 — encumbrance-aggregate reader so
        // lifecycle tests can assert the lien is HELD across a proper-
        // close terminal and RELEASED only at `claimAsBorrower`.
        selectors[n++] = TestMutatorFacet.getEncumberedRaw.selector;
        // #577 — loan-collateral lien row setter/reader for internal-match
        // residual tests (drain-block + claimability).
        selectors[n++] = TestMutatorFacet.setLoanCollateralLienRaw.selector;
        selectors[n++] = TestMutatorFacet.encumberParkedLegRaw.selector;
        selectors[n++] = TestMutatorFacet.getLoanCollateralLienAmount.selector;
        // #953 — sale-forfeit sweep-reachability test scaffolding.
        selectors[n++] = TestMutatorFacet.setLoanActiveLenderEntryId.selector;
        selectors[n++] = TestMutatorFacet.callTransferLenderEntry.selector;
        selectors[n++] = TestMutatorFacet.getForfeitedLenderEntryIds.selector;
        selectors[n++] = TestMutatorFacet.setOfferConsumedBySaleRaw.selector; // #955
        selectors[n++] = TestMutatorFacet.setLoanToSaleOfferIdRaw.selector; // #951 (Codex #959 r5)
        selectors[n++] = TestMutatorFacet.setLoanToOffsetOfferIdRaw.selector; // #1503 item 21
        selectors[n++] = TestMutatorFacet.tierLiquidationLtvBpsFor.selector; // #999 (S1) tier-0 remap probe
        selectors[n++] = TestMutatorFacet.setTierLtvCacheRaw.selector; // #2736 tier-cache box re-check
        selectors[n++] = TestMutatorFacet.setRentalBufferBpsRaw.selector; // #1004 (S8) rental late-fee buffer cap
        selectors[n++] = TestMutatorFacet.setLoanInitMaxLtvBpsRaw.selector; // #900 (S15) per-asset init-LTV cap
        selectors[n++] = TestMutatorFacet.setVaultBannedSourceRaw.selector; // #1123 (Codex #1126 r4 P2) recovery-ban leg
        selectors[n++] = TestMutatorFacet.setSanctionsFrozenClaimant.selector; // #1006 (S10)
        selectors[n++] = TestMutatorFacet.getSanctionsFrozenClaimant.selector; // #1006 (S10)
        // #1006 (S10) Class B — Active-loan inline lender-share freeze harness.
        selectors[n++] = TestMutatorFacet.getHeldForLenderRaw.selector;
        selectors[n++] = TestMutatorFacet.getLenderProceedsEncumberedRaw.selector;
        selectors[n++] = TestMutatorFacet.callHoldActiveLenderResident.selector;
        selectors[n++] = TestMutatorFacet.callHoldActiveLenderFromPayer.selector;
        selectors[n++] = TestMutatorFacet.callHoldActiveLenderFromVault.selector;
        // #1006 (S10) Class B — dedicated active-held reservation harness.
        selectors[n++] = TestMutatorFacet.getHeldForLenderEncumberedRaw.selector;
        selectors[n++] = TestMutatorFacet.callSetLenderProceeds.selector;
        selectors[n++] = TestMutatorFacet.callMigrateActiveHeld.selector;
        // #1144 — offer→loan link pin for the syncPrepaySaleOffer Scenario-B test.
        selectors[n++] = TestMutatorFacet.setOfferIdToLoanId.selector;
        // #3844 — tag an offer as a takeover offer for a loan.
        selectors[n++] = TestMutatorFacet.setTakeoverOfferLoanRaw.selector;
        // #1503 item 25 — raw read of the position-token → loan reverse index.
        selectors[n++] = TestMutatorFacet.getLoanIdByPositionTokenIdRaw.selector;
        selectors[n++] = TestMutatorFacet.getOfferIdByPositionTokenIdRaw.selector;
        selectors[n++] = TestMutatorFacet.getOfferIdToLoanIdRaw.selector;
        selectors[n++] = TestMutatorFacet.getInternalVehicleRealLoanIdRaw.selector;
        selectors[n++] = TestMutatorFacet.setInternalVehicleMarkRaw.selector;
        // #1503 item 25, Codex #1818 r3 P2 — grandfathered-index fabrication +
        // raw reads for the one-time scan-repair tests.
        selectors[n++] = TestMutatorFacet.pushUserLoanIdsRaw.selector;
        selectors[n++] = TestMutatorFacet.getUserLoanIndexedRaw.selector;
        // #1008 (S13) — entry-path per-day-cap test scaffolding.
        selectors[n++] = TestMutatorFacet.closeRewardEntryRaw.selector;
        selectors[n++] = TestMutatorFacet.setDayCapThreshold18.selector;
        // #1067 (S13 Part 2) — terminal re-anchor + O(1) index test scaffolding.
        selectors[n++] = TestMutatorFacet.setLoanBorrowerEntryId.selector;
        selectors[n++] = TestMutatorFacet.callRepointRewardEntry.selector;
        // getUserRewardEntryIds now routes to the REAL facet view (RL-3
        // Codex r2 promoted it); the mutator's duplicate stays un-routed.
        selectors[n++] = TestMutatorFacet.getRewardEntryUserIdx.selector;
        // RL-1 — claim-to-vault delivery test scaffolding.
        selectors[n++] = TestMutatorFacet.getStakeRollupStateRaw.selector;
        // #1817 — establish a genuine pre-existing staker lifecycle before a
        // flow that must reset it at a mid-transaction zero balance.
        selectors[n++] = TestMutatorFacet.refreshTierRecordRaw.selector;
        selectors[n++] = TestMutatorFacet.guardedVpfiOutAndBackRaw.selector;
        // Governor PR-3a — recycle-bucket forfeit-routing scaffolding.
        selectors[n++] = TestMutatorFacet.setRewardEntryForfeitedRaw.selector;
        // Governor PR-3b — day-pool stamp test scaffolding.
        selectors[n++] = TestMutatorFacet.setRecycleBucketRaw.selector;
        selectors[n++] = TestMutatorFacet.setRecycleBucketAbsorbedRaw.selector;
        selectors[n++] = TestMutatorFacet.setRecycledCreditedByDayRaw.selector;
        selectors[n++] = TestMutatorFacet.setGovernorCommitArmedFromDayRaw.selector;
        // #1353 (M2 PR-5c) — direct fee-entitlement stamp + armed day-pool stamp
        // for loan-side cap tests.
        selectors[n++] = TestMutatorFacet.setFeeEntitlementRaw.selector;
        selectors[n++] = TestMutatorFacet.setDayPoolStampRaw.selector;
        selectors[n++] = TestMutatorFacet.dayCapModeRaw.selector;
        selectors[n++] = TestMutatorFacet.dayUserSideCapVpfi18Raw.selector;
        selectors[n++] = TestMutatorFacet.processUserSideDayRaw.selector;
        selectors[n++] = TestMutatorFacet.setUserSideDayPaidRaw.selector;
        selectors[n++] = TestMutatorFacet.setDayCapModeRaw.selector;
        selectors[n++] = TestMutatorFacet.setDayUserSideCapRaw.selector;
        selectors[n++] = TestMutatorFacet.seedCumLenderDayRaw.selector;
        selectors[n++] = TestMutatorFacet.setRewardEntryClaimNextDayRaw.selector;
        selectors[n++] = TestMutatorFacet.seedCumBorrowerDayRaw.selector;
        selectors[n++] = TestMutatorFacet.setRewardEntryEndDayRaw.selector;
        selectors[n++] = TestMutatorFacet.userSideDayPaidRaw.selector;
        // #1434 P2-w1 — erase a day's frozen lapse clock to reproduce a day
        // finalized BEFORE the upgrade (the V2-wire fallback path).
        // #1434 P2-w2 — drive the post-lapse quarantine branch before its
        // w4 production writers exist.
        selectors[n++] = TestMutatorFacet.setDayLapsedRaw.selector;
        // #1434 P2-w3 — compensation-quote / pricing-ladder fixtures: stage
        // zeroed + compensated day state, drive the internal fold, and read
        // the stored cumulative rows + the commitment twin's verdict.
        selectors[n++] =
            TestMutatorFacet.setDayDeliberatelyZeroedRaw.selector;
        selectors[n++] = TestMutatorFacet.setDayCompensationRaw.selector;
        selectors[n++] = TestMutatorFacet.advanceCumThroughRaw.selector;
        selectors[n++] = TestMutatorFacet.getCumStateRaw.selector;
        selectors[n++] =
            TestMutatorFacet.dailyDeltaForCommitmentRaw.selector;
        // #1434 P2-w4 — lapse-terminal / legacy-stamp fixtures.
        selectors[n++] = TestMutatorFacet.setDayLapseClockRaw.selector;
        selectors[n++] = TestMutatorFacet.setDayClockEraRaw.selector;
        selectors[n++] = TestMutatorFacet.setCompReceiptClockRaw.selector;
        selectors[n++] = TestMutatorFacet.setDayZeroedForDestRaw.selector;
        selectors[n++] = TestMutatorFacet.setCompFundedRaw.selector;
        selectors[n++] = TestMutatorFacet.setStrandedRecoveryRaw.selector;
        selectors[n++] =
            TestMutatorFacet.setRemitReservationCompRaw.selector;
        selectors[n++] = TestMutatorFacet.setCompensationGateRaw.selector;
        // #1662 r2 — unrelated recovery-position capacity, so an over-claw
        // on one receipt is observable against another's credit.
        selectors[n++] = TestMutatorFacet.setRecoveryPositionRaw.selector;
        // #1434 P1-b - stage / read back the mirror delivered-fresh ledger.
        selectors[n++] = TestMutatorFacet.setArmedFreshLedgerRaw.selector;
        selectors[n++] = TestMutatorFacet.setDayDeliveryLandedRaw.selector; // #1944 / #918: the gate binds by role
        selectors[n++] = TestMutatorFacet.getArmedFreshPaidRaw.selector;
        // #1434 (Codex #1699 r7) — read back an entry's settlement cursor and
        // processed flag, so a test can assert a SPANNING expiry stamps the
        // cursor exactly as a claim would rather than merely not reverting.
        selectors[n++] =
            TestMutatorFacet.getRewardEntryClaimNextDayRaw.selector;
        selectors[n++] = TestMutatorFacet.getRewardEntryProcessedRaw.selector;
        selectors[n++] =
            TestMutatorFacet.getRewardEntryExpiryBegunRaw.selector;
        selectors[n++] =
            TestMutatorFacet.getUserClaimPendingUncappedRaw.selector;
        // #1566 transport epochs PR 3b (Codex #2232 r3) — the arrival that a
        // day's batch index is ordered by.
        selectors[n++] = TestMutatorFacet.setPacketArrivedAtRaw.selector;
        selectors[n++] = TestMutatorFacet.setPacketDisposedRaw.selector; // #2961
        selectors[n++] = TestMutatorFacet.parkTransportBatchRaw.selector;
        selectors[n++] = TestMutatorFacet.classifyPacketPreGateRaw.selector;
        selectors[n++] = TestMutatorFacet.setPacketClassifiedRaw.selector; // 3b-ii-A: a correction's effect on the classified figures // 3b-ii-A r9: a pre-gate classification
        selectors[n++] = TestMutatorFacet.moveClassificationRaw.selector; // 3b-ii-A: the production move-and-reconcile
        selectors[n++] = TestMutatorFacet.setTransportBatchConsumedRaw.selector; // 3b-ii-A: a batch's drawn legs
        selectors[n++] = TestMutatorFacet.setPacketAttestedCapsRaw.selector; // 3b-ii-A r26: a flexible epoch
        selectors[n++] = TestMutatorFacet.clearPacketAttestedRaw.selector; // pre-d6 retirement: an unattested epoch
        selectors[n++] = TestMutatorFacet.relocateFreshIngressRaw.selector; // pre-d6 retirement: live funding
        selectors[n++] = TestMutatorFacet.resetTransportDrawWritesRaw.selector; // 3b-ii-A r14: a new transaction's empty transient count
        // 3b-ii-A2 (#2305) — raw reads for the staging cells.
        selectors[n++] = TestMutatorFacet.poolRemainingRaw.selector;
        selectors[n++] = TestMutatorFacet.rewardEntryClaimNextDayRaw.selector;
        selectors[n++] = TestMutatorFacet.interactionPoolReservedRaw.selector;
        selectors[n++] = TestMutatorFacet.liveFreshReservedRaw.selector;
        selectors[n++] = TestMutatorFacet.rewardBudgetArmedFreshReservedRaw.selector;
        selectors[n++] = TestMutatorFacet.setRewardBudgetArmedFreshReservedRaw.selector; // r21: a reservation of the delivered ledger
        selectors[n++] = TestMutatorFacet.dayNeedsRaw.selector; // A2-iii: one obligation-day's gross needs
        selectors[n++] = TestMutatorFacet.attributedTotalRaw.selector;
        selectors[n++] = TestMutatorFacet.loanSideRewardReservedRaw.selector;
        selectors[n++] = TestMutatorFacet.loanSideRewardPaidRaw.selector;
        selectors[n++] = TestMutatorFacet.poolAvailableRaw.selector;
        selectors[n++] = TestMutatorFacet.entryExecutableNowRaw.selector;
        selectors[n++] = TestMutatorFacet.setRecycleBucketReservedRaw.selector;
        selectors[n++] = TestMutatorFacet.stagingEncumberedCountRaw.selector;
        selectors[n++] = TestMutatorFacet.setStagingEncumberedCountRaw.selector;
        selectors[n++] = TestMutatorFacet.plantForeignStagingRecordRaw.selector; // #1566 PR 1 review
        selectors[n++] = TestMutatorFacet.stagedEpochTotalRaw.selector;
        selectors[n++] = TestMutatorFacet.freshBackingRoomRaw.selector;
        selectors[n++] = TestMutatorFacet.setStagedEpochTotalRaw.selector;
        selectors[n++] = TestMutatorFacet.bucketFundableRaw.selector;
        selectors[n++] = TestMutatorFacet.consumeRecycleBucketRaw.selector;
        selectors[n++] = TestMutatorFacet.acknowledgeTransportBatchRaw.selector;
        selectors[n++] = TestMutatorFacet.releaseTransportBatchRaw.selector;
        // #2342 — seed a pre-upgrade swap-freeze tier record for the fold test.
        selectors[n++] = TestMutatorFacet.setLegacyFrozenVpfiRaw.selector;
        selectors[n++] = TestMutatorFacet.setInterestFoldDeltaRaw.selector; // #2277
        selectors[n++] = TestMutatorFacet.setRewardEntryProcessedRaw.selector; // 3b-ii-B
        selectors[n++] = TestMutatorFacet.setLegacyDomainOpenRaw.selector; // 3b-ii-B
        selectors[n++] = TestMutatorFacet.creditFreshToEraFromRowRaw.selector; // PR C-1
        selectors[n++] = TestMutatorFacet.setCustodyEraCountersRaw.selector; // PR C-1
        selectors[n++] = TestMutatorFacet.setAggregatorAdapterRaw.selector; // #2459 r4
        selectors[n++] = TestMutatorFacet.setChainConsumedRecycledRaw.selector; // #2459 r6
        selectors[n++] = TestMutatorFacet.setRewardEntryExpiryBegunRaw.selector; // PR 1 re-review B-N1
        selectors[n++] = TestMutatorFacet.setFreshReCreditedRaw.selector; // PR 1 re-review C-1
        selectors[n++] = TestMutatorFacet.getLoanEntryIdsRaw.selector; // #2489 r15
        selectors[n++] = TestMutatorFacet.setArmingFeeRateRaw.selector; // #1219 Codex #2556 r1
        selectors[n++] = TestMutatorFacet.setPerkStateRaw.selector; // #2559 r2
        selectors[n++] = TestMutatorFacet.setPerkCreditsRaw.selector; // #2559 r5
        selectors[n++] = TestMutatorFacet.setExpectedSourceChainIdsRaw.selector; // #2621
        selectors[n++] = TestMutatorFacet.pushSellerClaimRaw.selector; // #1209 r2
        selectors[n++] = TestMutatorFacet.setTrackedHoldingRaw.selector; // protected vault: per-token ledger
        selectors[n++] = TestMutatorFacet.setIntentOriginOwnerRaw.selector; // #3379
        selectors[n++] = TestMutatorFacet.checkGrantRaw.selector; // #3334 grant-check probe
        // #951 v2 (Codex #959 bind-to-live) — setSaleListingCollateralRaw removed
        // with the snapshot mapping; the accept binds `>=` live collateral.
        // #687-B: the former tail entries ([83]-[87]: setBackstopAbsorbCashRaw,
        // pushUserLoanIdRaw, vpfiTokenRaw, setHeldForLenderEncumberedRaw,
        // setVpfiTokenRaw) were relocated into the slots freed by the removed
        // staking accrual mutator/getters.

        // The cursor must have filled the array exactly. Too few appends
        // leaves trailing zero slots (a selector dropped, or a length bumped
        // without an entry); too many cannot get here at all, because the
        // append itself reverts. Either way the count is the invariant, not
        // the contents.
        require(
            n == selectors.length,
            "HelperTest: mutator selector count does not match the declared "
            "length - an entry was added without bumping the length, or the "
            "length was bumped without adding an entry"
        );

        return selectors;
    }

    // Facet-specific selector getters (list all public/external manually)
    /// @dev `OfferFacet` was split into `OfferCreateFacet` /
    ///      `OfferAcceptFacet` (Issue #67 — EIP-170 headroom). The seven
    ///      former `getOfferFacetSelectors()` entries are partitioned
    ///      across the two getters below; the selector VALUES are
    ///      unchanged (a selector is the keccak of the signature,
    ///      independent of which facet hosts it).
    function getOfferCreateFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](6);
        selectors[0] = OfferCreateFacet.createOffer.selector;
        // Cross-facet entry consumed by PrecloseOffsetFacet.offsetWithNewOffer
        // (Option 3 offset flow) — address(this)-only gating.
        selectors[1] = OfferCreateFacet.createOfferInternal.selector;
        selectors[2] = OfferCreateFacet.createCollectionParent.selector;
        // #3844 — the takeover offer and its record.
        selectors[3] = OfferCreateFacet.createTakeoverOffer.selector;
        selectors[4] = OfferCreateFacet.getTakeoverOfferLoan.selector;
        selectors[5] = OfferCreateFacet.buildOfferValue.selector;
        return selectors;
    }

    /// @dev #3328 — mirrors `DeployDiamond._getOfferMaterializeSelectors`.
    function getOfferMaterializeFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](4);
        selectors[0] = OfferMaterializeFacet.createSignedOfferVault.selector;
        selectors[1] = OfferMaterializeFacet.createSignedOfferWallet.selector;
        selectors[2] = OfferMaterializeFacet.createCollectionSlice.selector;
        selectors[3] = OfferMaterializeFacet.createSignedCollectionSlice.selector;
    }

    /// @dev #3344 — mirrors `DeployDiamond._getReadyBalanceSelectors`.
    function getReadyBalanceFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](13);
        s[0] = ReadyBalanceFacet.depositToReady.selector;
        s[1] = ReadyBalanceFacet.requestReadyTopUp.selector;
        s[2] = ReadyBalanceFacet.cancelReadyTopUp.selector;
        s[3] = ReadyBalanceFacet.releaseReady.selector;
        s[4] = ReadyBalanceFacet.setReadyIdlePeriod.selector;
        s[5] = ReadyBalanceFacet.extendReadyUntil.selector;
        s[6] = ReadyBalanceFacet.spendReady.selector;
        s[7] = ReadyBalanceFacet.readySpendable.selector;
        s[8] = ReadyBalanceFacet.getReadyBalance.selector;
        s[9] = ReadyBalanceFacet.getReadySettings.selector;
        s[10] = ReadyBalanceFacet.getReadyIdleBounds.selector;
        s[11] = ReadyBalanceFacet.cancelReadyIdleChange.selector;
        s[12] = ReadyBalanceFacet.trimReady.selector;
    }

    /// @dev #3328 — mirrors `DeployDiamond._getCollectionOfferSelectors`.
    function getCollectionOfferFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](10);
        s[0] = CollectionOfferFacet.createCollectionOffer.selector;
        s[1] = CollectionOfferFacet.reduceCollectionLoans.selector;
        s[2] = CollectionOfferFacet.fillCollectionOffer.selector;
        s[3] = CollectionOfferFacet.matchCollectionOffer.selector;
        s[4] = CollectionOfferFacet.fillKey.selector;
        s[5] = CollectionOfferFacet.wouldTake.selector;
        s[6] = CollectionOfferFacet.getCollectionOffer.selector;
        s[7] = CollectionOfferFacet.takeFailure.selector;
        s[8] = CollectionOfferFacet.setCollectionOfferLimits.selector;
        s[9] = CollectionOfferFacet.getCollectionOfferLimits.selector;
    }

    /// @dev T-086 Round-8 (#358) — the two parallel-sale selectors live
    ///      on `OfferParallelSaleFacet` (carved off OfferCreateFacet so
    ///      solc's viaIR jump-table reservation stays under the
    ///      "Tag too large" ICE ceiling).
    function getOfferParallelSaleFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](7);
        selectors[0] = OfferParallelSaleFacet.postParallelSaleListing.selector;
        selectors[1] = OfferParallelSaleFacet.releaseParallelSaleLock.selector;
        // #1144 (S10 Invariant B) — offer-keyed prepay-sale sanctions sync.
        selectors[2] = OfferParallelSaleFacet.syncPrepaySaleOffer.selector;
        // #2984 — the sync's own party set (keeper backstop read).
        selectors[3] = OfferParallelSaleFacet.prepaySaleOfferParties.selector;
        selectors[4] = OfferParallelSaleFacet.bindOfferListingToLoan.selector;
        selectors[5] = OfferParallelSaleFacet.endOfferListingUnlessLive.selector;
        selectors[6] = OfferParallelSaleFacet.offerListing.selector;
        return selectors;
    }

    function getOfferAcceptFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](4);
        // #662 — `acceptOffer(uint256,AcceptTerms,bytes)` now binds the
        // acceptor's EIP-712-signed terms to every loan-affecting offer field
        // (anti-phishing; OfferAcceptTermBindingDesign.md).
        selectors[0] = OfferAcceptFacet.acceptOffer.selector;
        // Phase 8b.1 Permit2 addition.
        selectors[1] = OfferAcceptFacet.acceptOfferWithPermit.selector;
        // Cross-facet entry consumed by OfferMatchFacet.matchOffers
        // (Range Orders Phase 1 EIP-170 split) — address(this)-only.
        selectors[2] = OfferAcceptFacet.acceptOfferInternal.selector;
        // #980 — `previewAccept` moved to OfferPreviewFacet
        // (`getOfferPreviewFacetSelectors`).
        // #627 — the public KYC-value view moved to OfferAcceptTermsFacet (#4734).
        // #3851 stage 2 — Diamond-only accept of a stored slice named by id.
        selectors[3] = OfferAcceptFacet.acceptStoredInternal.selector;
        // #3851 — `verifyAndBindAccept` moved to OfferAcceptTermsFacet
        // (`getOfferAcceptTermsFacetSelectors`) for EIP-170 headroom.
        // #1835 — `chargeBorrowerLifAndDeliver` moved to OfferAcceptFeeFacet
        // (`getOfferAcceptFeeFacetSelectors`) for EIP-170 headroom.
        return selectors;
    }

    /// @dev #1835 — `OfferAcceptFeeFacet`, split out of OfferAcceptFacet for
    ///      EIP-170 headroom. Cut separately, but it is one behaviour with the
    ///      accept path: `_acceptOffer` reaches this selector through
    ///      `crossFacetCall`, so a Diamond that routes one and not the other
    ///      reverts every ERC-20 accept.
    function getOfferAcceptFeeFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](2);
        // #1352 — diamond-internal borrower LIF charge, `crossFacetCall`-routed.
        selectors[0] = OfferAcceptFeeFacet.chargeBorrowerLifAndDeliver.selector;
        // #4226 — the matcher slice's isolated delivery.
        selectors[1] = OfferAcceptFeeFacet.deliverMatcherSlice.selector;
        return selectors;
    }

    /// @dev #3851 — `OfferAcceptTermsFacet`, the accept-terms check split out of
    ///      OfferAcceptFacet for EIP-170 headroom. Every accept that binds signed
    ///      terms reaches it by self-call, so a Diamond that routes the accept
    ///      without it reverts every accept `FunctionDoesNotExist`.
    function getOfferAcceptTermsFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        return LibTestAcceptTermsCut.acceptTermsSelectors();
    }

    /// @dev #3851 — `LoanOpenRecordFacet`, the loan's opening record split out
    ///      of LoanFacet for EIP-170 headroom. `initiateLoan` reaches it by
    ///      self-call, so a Diamond that routes LoanFacet without it reverts
    ///      every loan it opens `FunctionDoesNotExist`.
    function getLoanOpenRecordFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        return LibTestLoanOpenRecordCut.loanOpenRecordSelectors();
    }

    /// @dev #980 — `OfferPreviewFacet.previewAccept`, split out of OfferAcceptFacet.
    function getOfferPreviewFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](2);
        selectors[0] = OfferPreviewFacet.previewAccept.selector;
        selectors[1] = OfferPreviewFacet.previewSignedOfferAccept.selector;
        return selectors;
    }

    /// @dev #4475 — `CadenceAdmissionFacet`, the cadence rule's host, split
    ///      off OfferPreviewFacet for EIP-170 headroom. Mirrors
    ///      `DeployDiamond._getCadenceAdmissionSelectors`.
    function getCadenceAdmissionFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](4);
        selectors[0] = CadenceAdmissionFacet.requireCadenceAdmitted.selector;
        selectors[1] = CadenceAdmissionFacet.requireOriginationCadenceAdmitted.selector;
        selectors[2] = CadenceAdmissionFacet.previewCadenceAdmission.selector;
        selectors[3] = CadenceAdmissionFacet.requireOpeningAssets.selector;
        return selectors;
    }

    /// @dev #4537 A3 — `BasketOfferFacet`. Mirrors
    ///      `DeployDiamond._getBasketOfferSelectors`.
    function getBasketOfferFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](3);
        selectors[0] = BasketOfferFacet.createBasketOffer.selector;
        selectors[1] = BasketOfferFacet.createSignedBasketOfferVault.selector;
        selectors[2] = BasketOfferFacet.createBasketSaleOffer.selector;
    }

    /// @dev #4537 A3b — `BasketLoanFacet`. Mirrors
    ///      `DeployDiamond._getBasketLoanSelectors`.
    function getBasketLoanFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](5);
        selectors[0] = BasketLoanFacet.takeBasketCollateralIn.selector;
        selectors[1] = BasketLoanFacet.openBasketCollateral.selector;
        selectors[2] = BasketLoanFacet.basketTransactionValue.selector;
        selectors[3] = BasketLoanFacet.basketLegAssets.selector;
        selectors[4] = BasketLoanFacet.previewBasketAccept.selector;
    }

    /// @dev #4537 A3b — `BasketAcceptFacet`. Mirrors
    ///      `DeployDiamond._getBasketAcceptSelectors`.
    function getBasketAcceptFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](1);
        selectors[0] = BasketAcceptFacet.acceptBasketOffer.selector;
    }

    /// @dev #4537 A3c — `BasketSignedOfferFacet`. Mirrors
    ///      `DeployDiamond._getBasketSignedOfferSelectors`.
    function getBasketSignedOfferFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](2);
        selectors[0] = BasketSignedOfferFacet.acceptSignedBasketOffer.selector;
        selectors[1] = BasketSignedOfferFacet.cancelSignedBasketOffer.selector;
    }

    /// @dev #4537 A3d — `BasketSlotFacet`. Mirrors
    ///      `DeployDiamond._getBasketSlotSelectors`.
    function getBasketSlotFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](3);
        selectors[0] = BasketSlotFacet.setBasketSlot.selector;
        selectors[1] = BasketSlotFacet.cancelBasketSlot.selector;
        selectors[2] = BasketSlotFacet.getBasketSlot.selector;
    }

    /// @dev #4537 part C — `BasketSaleFacet`. Mirrors
    ///      `DeployDiamond._getBasketSaleSelectors`.
    function getBasketSaleFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](2);
        selectors[0] = BasketSaleFacet.sellBasketToNeed.selector;
        selectors[1] = BasketSaleFacet.sellBasketLeg.selector;
    }

    /// @dev #4537 — `BasketReduceSaleFacet`. Mirrors
    ///      `DeployDiamond._getBasketReduceSaleSelectors`.
    function getBasketReduceSaleFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](1);
        selectors[0] = BasketReduceSaleFacet.reduceBasket.selector;
    }

    /// @dev #4537 part C3 — `BasketOpenSaleFacet`. Mirrors
    ///      `DeployDiamond._getBasketOpenSaleSelectors`.
    function getBasketOpenSaleFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](2);
        selectors[0] = BasketOpenSaleFacet.sellBasketPeriodic.selector;
        selectors[1] = BasketOpenSaleFacet.sellBasketForHolder.selector;
    }

    /// @dev #4537 part C3 — `BasketOpenStepFacet`. Mirrors
    ///      `DeployDiamond._getBasketOpenStepSelectors`.
    function getBasketOpenStepFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](2);
        selectors[0] = BasketOpenStepFacet.settleBasketPeriodicInterest.selector;
        selectors[1] = BasketOpenStepFacet.previewBasketPeriodic.selector;
    }

    /// @dev #4537 part C3b — `BasketHolderStepFacet`. Mirrors
    ///      `DeployDiamond._getBasketHolderStepSelectors`.
    function getBasketHolderStepFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](3);
        selectors[0] = BasketHolderStepFacet.swapToRepayBasketFull.selector;
        selectors[1] = BasketHolderStepFacet.swapToRepayBasketPartial.selector;
        selectors[2] = BasketHolderStepFacet.previewSwapToRepayBasket.selector;
    }

    /// @dev #4537 part C3c — `BasketExitFacet`. Mirrors
    ///      `DeployDiamond._getBasketExitSelectors`.
    function getBasketExitFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](2);
        selectors[0] = BasketExitFacet.runBasketExit.selector;
        selectors[1] = BasketExitFacet.runBasketReduce.selector;
    }

    /// @dev #4537 part C3c — `BasketExitPlanFacet`. Mirrors
    ///      `DeployDiamond._getBasketExitPlanSelectors`.
    function getBasketExitPlanFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](2);
        selectors[0] = BasketExitPlanFacet.planBasketExit.selector;
        selectors[1] = BasketExitPlanFacet.previewBasketExit.selector;
    }

    /// @dev #4537 part C4 — `BasketInKindFacet`. Mirrors
    ///      `DeployDiamond._getBasketInKindSelectors`.
    /// @dev #4734 — `SignedCollectionOfferFacet`. Mirrors
    ///      `DeployDiamond._getSignedCollectionOfferSelectors`.
    function getSignedCollectionOfferFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = SignedCollectionOfferFacet.fillSignedCollectionOffer.selector;
        s[1] = SignedCollectionOfferFacet.signedFillKey.selector;
    }

    function getBasketInKindFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](11);
        s[0] = BasketInKindFacet.settleBasketRest.selector;
        s[1] = BasketInKindFacet.handOverLenderSlices.selector;
        s[2] = BasketInKindFacet.moveLenderSlice.selector;
        s[3] = BasketInKindFacet.claimBasketSlices.selector;
        s[4] = BasketInKindFacet.basketSlicesRecorded.selector;
        s[5] = BasketInKindFacet.previewBasketInKind.selector;
        s[6] = BasketInKindFacet.getBasketRestHeld.selector;
        s[7] = BasketInKindFacet.releaseHeldRest.selector;
        s[8] = BasketInKindFacet.returnRestInKind.selector;
        s[9] = BasketInKindFacet.basketSaleOrder.selector;
        s[10] = BasketInKindFacet.moveHeldRest.selector;
    }

    /// @dev #4537 part C2b — `BasketReduceFacet`. Mirrors
    ///      `DeployDiamond._getBasketReduceSelectors`.
    function getBasketReduceFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](2);
        selectors[0] = BasketReduceFacet.previewBasketReduce.selector;
        selectors[1] = BasketReduceFacet.previewBasketSale.selector;
    }

    /// @dev #4537 A3b-2 — `BasketMatchFacet`. Mirrors
    ///      `DeployDiamond._getBasketMatchSelectors`.
    function getBasketMatchFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](3);
        selectors[0] = BasketMatchFacet.matchBasketOffers.selector;
        selectors[1] = BasketMatchFacet.previewBasketMatch.selector;
        selectors[2] = BasketMatchFacet.fillBasketSlot.selector;
    }

    /// @dev #4537 A3d-2 — `BasketSlotMatchFacet`. Mirrors
    ///      `DeployDiamond._getBasketSlotMatchSelectors`.
    function getBasketSlotMatchFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](2);
        selectors[0] = BasketSlotMatchFacet.matchBasketSlot.selector;
        selectors[1] = BasketSlotMatchFacet.previewBasketSlot.selector;
    }

    /// @dev #4537 part C2 — `BasketLiquidationFacet`. Mirrors
    ///      `DeployDiamond._getBasketLiquidationSelectors`.
    function getBasketLiquidationFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](2);
        selectors[0] = BasketLiquidationFacet.triggerBasketLiquidation.selector;
        selectors[1] = BasketLiquidationFacet.triggerBasketDefault.selector;
    }

    /// @dev #4537 — `BasketFacet`, the basket switch, the collateral reads
    ///      and (A2) the basket's value.
    ///      Mirrors `DeployDiamond._getBasketSelectors`.
    function getBasketFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](19);
        selectors[0] = BasketFacet.setBasketsEnabled.selector;
        selectors[1] = BasketFacet.basketsEnabled.selector;
        selectors[2] = BasketFacet.getLoanCollateral.selector;
        selectors[3] = BasketFacet.getOfferCollateral.selector;
        selectors[4] = BasketFacet.requireBasketLegsAdmitted.selector;
        selectors[5] = BasketFacet.setBasketWeakestLegShare.selector;
        selectors[6] = BasketFacet.getBasketWeakestLegShare.selector;
        selectors[7] = BasketFacet.basketLegOpeningCap.selector;
        selectors[8] = BasketFacet.basketOpeningVerdict.selector;
        selectors[9] = BasketFacet.stampBasketLegs.selector;
        selectors[10] = BasketFacet.getBasketLegStamps.selector;
        selectors[11] = BasketFacet.basketHealthFactor.selector;
        selectors[12] = BasketFacet.basketHealthFactorOf.selector;
        selectors[13] = BasketFacet.basketBorrowingPowerOf.selector;
        selectors[14] = BasketFacet.basketValueOf.selector;
        selectors[15] = BasketFacet.setBasketLowestTier.selector;
        selectors[16] = BasketFacet.getBasketLowestTier.selector;
        selectors[17] = BasketFacet.basketRoutesCarried.selector;
        selectors[18] = BasketFacet.maxBasketWithdrawable.selector;
    }

    /// @dev OfferCancelFacet — cancellation + read views carved out
    ///      of OfferFacet for the second EIP-170 split. Selectors land
    ///      on the diamond identically; this is just where the
    ///      bytecode lives.
    function getOfferCancelFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](11);
        selectors[10] = OfferCancelFacet.closeOfferInPause.selector;
        selectors[0] = OfferCancelFacet.cancelOffer.selector;
        selectors[1] = OfferCancelFacet.getCompatibleOffers.selector;
        selectors[2] = OfferCancelFacet.getOffer.selector;
        selectors[3] = OfferCancelFacet.getOfferDetails.selector;
        // #662/#725 — linked-loan getter for the AcceptTerms.linkedLoanId field.
        selectors[4] = OfferCancelFacet.getOfferLinkedLoanId.selector;
        // #951 v2 — permissionless stale-sale-listing teardown.
        selectors[5] = OfferCancelFacet.teardownStaleSaleListing.selector;
        // #3336 — the dead-vehicle read the keeper's teardown sweep uses.
        selectors[6] = OfferCancelFacet.isOfferRouteDead.selector;
        // #3744 — the offer escrow refund host, the holder's collection, its read.
        selectors[7] = OfferCancelFacet.refundOfferEscrow.selector;
        selectors[8] = OfferCancelFacet.collectOfferRefund.selector;
        selectors[9] = OfferCancelFacet.getOfferRefundHeld.selector;
        return selectors;
    }

    /// @dev OfferMatchFacet — Range Orders Phase 1 matching surface
    ///      carved out of OfferFacet for EIP-170. Tests that exercise
    ///      `matchOffers` / `previewMatch` need this facet cut into
    ///      the test diamond.
    function getOfferMatchFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](4);
        selectors[0] = OfferMatchFacet.matchOffers.selector;
        // #4734 — `previewMatch` is on MatchPreviewFacet.
        selectors[1] = OfferMatchFacet.matchCoreInternal.selector;
        selectors[2] = OfferMatchFacet.matchCoreValues.selector;
        selectors[3] = OfferMatchFacet.matchOffersAsShown.selector;
        return selectors;
    }

    /// @dev #3443 — the signed-offer keeper-matcher, split off
    ///      OfferMatchFacet. Mirrors `DeployDiamond._getSignedOfferMatchSelectors`.
    function getSignedOfferMatchFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](1);
        selectors[0] = SignedOfferMatchFacet.matchSignedOffer.selector;
    }

    /// @dev OfferMutateFacet — #193 in-place modification surface.
    ///      Three per-field setters plus the atomic combined helper.
    function getOfferMutateFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](4);
        selectors[0] = OfferMutateFacet.setOfferAmount.selector;
        selectors[1] = OfferMutateFacet.setOfferRate.selector;
        selectors[2] = OfferMutateFacet.setOfferCollateral.selector;
        selectors[3] = OfferMutateFacet.modifyOffer.selector;
        return selectors;
    }


    function getAdminFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](56);
        selectors[0] = AdminFacet.getTreasury.selector;
        selectors[1] = AdminFacet.setZeroExProxy.selector;
        selectors[2] = AdminFacet.setallowanceTarget.selector;
        selectors[3] = AdminFacet.pause.selector;
        selectors[4] = AdminFacet.unpause.selector;
        selectors[5] = AdminFacet.paused.selector;
        selectors[6] = AdminFacet.setKYCEnforcement.selector;
        selectors[7] = AdminFacet.isKYCEnforcementEnabled.selector;
        selectors[8] = AdminFacet.pauseAsset.selector;
        selectors[9] = AdminFacet.unpauseAsset.selector;
        selectors[10] = AdminFacet.isAssetPaused.selector;
        selectors[11] = AdminFacet.addSwapAdapter.selector;
        selectors[12] = AdminFacet.removeSwapAdapter.selector;
        selectors[13] = AdminFacet.reorderSwapAdapters.selector;
        selectors[14] = AdminFacet.getSwapAdapters.selector;
        selectors[15] = AdminFacet.setPancakeswapV3Factory.selector;
        selectors[16] = AdminFacet.getPancakeswapV3Factory.selector;
        selectors[17] = AdminFacet.setSushiswapV3Factory.selector;
        selectors[18] = AdminFacet.getSushiswapV3Factory.selector;
        // Auto-pause primitive (Phase 1 follow-up).
        selectors[19] = AdminFacet.autoPause.selector;
        selectors[20] = AdminFacet.pausedUntil.selector;
        // T-092 (#508) — auto-lifecycle admin kill switches.
        selectors[21] = AdminFacet.setAutoRefinanceEnabled.selector;
        selectors[22] = AdminFacet.setAutoExtendEnabled.selector;
        // Codex round-1 P2 — getters.
        selectors[23] = AdminFacet.getAutoRefinanceEnabled.selector;
        selectors[24] = AdminFacet.getAutoExtendEnabled.selector;
        // #633 — per-venue swap-adapter pause + feature kill-switches.
        selectors[25] = AdminFacet.setSwapAdapterDisabled.selector;
        selectors[26] = AdminFacet.isSwapAdapterDisabled.selector;
        selectors[27] = AdminFacet.setAggregatorAdaptersPaused.selector;
        selectors[28] = AdminFacet.setKeepersPaused.selector;
        selectors[29] = AdminFacet.setPeerLtvReadsPaused.selector;
        selectors[30] = AdminFacet.keepersPaused.selector;
        selectors[31] = AdminFacet.unpauseIfPauseEpoch.selector;
        selectors[32] = AdminFacet.launch.selector;
        selectors[33] = AdminFacet.pausedSecondsAt.selector;
        selectors[34] = AdminFacet.getPauseIntervals.selector;
        selectors[35] = AdminFacet.autoPauseCooldownSeconds.selector;
        selectors[36] = AdminFacet.autoPauseAvailableAt.selector;
        selectors[37] = AdminFacet.setAutoPauseCooldownSeconds.selector;
        // #1637 — reads for the two kill switches.
        selectors[38] = AdminFacet.aggregatorAdaptersPaused.selector;
        selectors[39] = AdminFacet.peerLtvReadsPaused.selector;
        // #3173 — the bounded escape period.
        selectors[40] = AdminFacet.setEscapeGraceSeconds.selector;
        selectors[41] = AdminFacet.getEscapeGraceSeconds.selector;
        // #4325 — the per-address keeper stop.
        selectors[42] = AdminFacet.stopKeeper.selector;
        selectors[43] = AdminFacet.unstopKeeper.selector;
        selectors[44] = AdminFacet.isKeeperStopped.selector;
        // The pause an unpause names, for the platform and for one asset.
        selectors[45] = AdminFacet.pauseState.selector;
        selectors[46] = AdminFacet.assetPauseState.selector;
        selectors[47] = AdminFacet.unpauseAssetIfPauseCount.selector;
        // #3978 — the per-asset pause's ground and notice.
        selectors[48] = AdminFacet.attachAssetPauseNotice.selector;
        selectors[49] = AdminFacet.getAssetPause.selector;
        // #4498 — the watcher's timed pause of one asset.
        selectors[50] = AdminFacet.autoPauseAsset.selector;
        selectors[51] = AdminFacet.setAssetAutoPauseCeiling.selector;
        selectors[52] = AdminFacet.assetAutoPauseLimits.selector;
        // #3824 rule 4 — the feature switches' restart and their stop reads.
        selectors[53] = AdminFacet.restartFeature.selector;
        selectors[54] = AdminFacet.featureStopState.selector;
        selectors[55] = AdminFacet.swapVenuesOn.selector;
        return selectors;
    }

    function getProfileFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](35);
        selectors[0] = ProfileFacet.updateKYCStatus.selector;
        selectors[1] = ProfileFacet.getUserCountry.selector;
        selectors[2] = ProfileFacet.isKYCVerified.selector;
        selectors[3] = ProfileFacet.setTradeAllowance.selector;
        selectors[4] = ProfileFacet.setUserCountry.selector;
        selectors[5] = ProfileFacet.updateKYCTier.selector;
        selectors[6] = ProfileFacet.getKYCTier.selector;
        selectors[7] = ProfileFacet.meetsKYCRequirement.selector;
        selectors[8] = ProfileFacet.updateKYCThresholds.selector;
        selectors[9] = ProfileFacet.getKYCThresholds.selector;
        selectors[10] = ProfileFacet.setKeeperAccess.selector;
        selectors[11] = ProfileFacet.getKeeperAccess.selector;
        selectors[12] = ProfileFacet.approveKeeper.selector;
        selectors[13] = ProfileFacet.revokeKeeper.selector;
        selectors[14] = ProfileFacet.isApprovedKeeper.selector;
        selectors[15] = ProfileFacet.getApprovedKeepers.selector;
        selectors[16] = ProfileFacet.setLoanKeeperEnabled.selector;
        selectors[17] = ProfileFacet.setOfferKeeperEnabled.selector;
        selectors[18] = ProfileFacet.setSanctionsOracle.selector;
        selectors[19] = ProfileFacet.getSanctionsOracle.selector;
        selectors[20] = ProfileFacet.isSanctionedAddress.selector;
        // Phase 6 additions
        selectors[21] = ProfileFacet.setKeeperActions.selector;
        selectors[22] = ProfileFacet.getKeeperActions.selector;
        selectors[23] = ProfileFacet.isLoanKeeperEnabled.selector;
        selectors[24] = ProfileFacet.isOfferKeeperEnabled.selector;
        // #1123 — confirmed-flagged registry sync (permissionless) + read + the
        // self-only movement-gate host.
        selectors[25] = ProfileFacet.refreshSanctionsFlag.selector;
        selectors[26] = ProfileFacet.isSanctionsConfirmedFlagged.selector;
        selectors[27] = ProfileFacet.enforcePositionMoveNotSanctioned.selector;
        selectors[28] = ProfileFacet.enforcePositionSaleMove.selector;
        // #1144 — registry-aware prepay-sale fill bar.
        selectors[29] = ProfileFacet.isRecipientBarred.selector;
        // #1347 — per-offer creator Full VPFI tariff opt-in.
        selectors[30] = ProfileFacet.setOfferCreatorFullTariff.selector;
        // #2984 — the three-way sanctions read.
        selectors[31] = ProfileFacet.sanctionsStatus.selector;
        // #3974 — the strict opening screen's marker.
        selectors[32] = ProfileFacet.sanctionsOpeningScreenStrict.selector;
        selectors[33] = ProfileFacet.latchOfferKeepersToLoan.selector;
        selectors[34] = ProfileFacet.openingSanctionsStatus.selector;
        return selectors;
    }

    function getOracleFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        // Mirrors `_getOracleSelectors` in DeployDiamond. #3272 part 2: the
        // price selectors forward to the price guard.
        selectors = new bytes4[](26);
        selectors[0] = OracleFacet.checkLiquidity.selector;
        selectors[1] = OracleFacet.getAssetPrice.selector;
        selectors[2] = OracleFacet.calculateLTV.selector;
        selectors[3] = OracleFacet.checkLiquidityOnActiveNetwork.selector;
        selectors[4] = OracleFacet.getAssetRiskProfile.selector;
        selectors[5] = OracleFacet.getIlliquidAssets.selector;
        selectors[6] = OracleFacet.isAssetSupported.selector;
        selectors[7] = OracleFacet.sequencerHealthy.selector;
        selectors[8] = OracleFacet.captureDailyPriceSnapshot.selector;
        selectors[9] = OracleFacet.getHistoricalAssetPrice.selector;
        selectors[10] = OracleFacet.getLiquidityTier.selector;
        selectors[11] = OracleFacet.getEffectiveLiquidityTier.selector;
        selectors[12] = OracleFacet.tryGetAssetPrice.selector;
        selectors[13] = OracleFacet.refreshTierLtvCache.selector;
        selectors[14] = OracleFacet.getTierLtvCacheEntry.selector;
        selectors[15] = OracleFacet.getEffectiveTierMaxInitLtvBps.selector;
        selectors[16] = OracleFacet.countLiveSecondaryOracleFeeds.selector;
        selectors[17] = OracleFacet.getAssetPriceStatus.selector;
        selectors[18] = OracleFacet.isLiquidityQuoteUsable.selector;
        selectors[19] = OracleFacet.getCloseOutLiquidityTier.selector;
        // #4003 — the sequencer check a mutating step makes: it also records
        // the recovery of an unreadable-sequencer episode.
        selectors[20] = OracleFacet.sequencerHealthyRecording.selector;
        // #3987 — keeps the guard's answer for the rest of the transaction.
        selectors[21] = OracleFacet.warmPricePair.selector;
        // #4009: whether the asset's answer needs a cross-check reading now.
        selectors[22] = OracleFacet.crossCheckNeeded.selector;
        // #4083 — the confidence tier's reading, and the close-out tier under it.
        selectors[23] = OracleFacet.readConfidenceTier.selector;
        selectors[24] = OracleFacet.getEffectiveCloseOutLiquidityTier.selector;
        selectors[25] = OracleFacet.liquidityAnswer.selector;
        return selectors;
    }

    // forge-lint: disable-next-line(mixed-case-function)
    function getVaipakamNFTFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](23);
        selectors[0] = VaipakamNFTFacet.mintNFT.selector;
        selectors[1] = VaipakamNFTFacet.updateNFTStatus.selector;
        selectors[2] = VaipakamNFTFacet.retirePosition.selector;
        selectors[3] = VaipakamNFTFacet.initializeNFT.selector;
        selectors[4] = VaipakamNFTFacet.royaltyInfo.selector;
        selectors[5] = VaipakamNFTFacet.setDefaultRoyalty.selector;
        selectors[6] = VaipakamNFTFacet.positionRoute.selector;
        selectors[7] = VaipakamNFTFacet.nftStatusOf.selector;
        selectors[8] = VaipakamNFTFacet.highestTokenId.selector;
        selectors[9] = VaipakamNFTFacet.positionNFT.selector;
        selectors[10] = VaipakamNFTFacet.isPositionRetired.selector;
        selectors[11] = VaipakamNFTFacet.checkPositionTransfer.selector;
        selectors[12] = VaipakamNFTFacet.retireTerminalOfferTokens.selector;
        selectors[13] = VaipakamNFTFacet.isPositionRouteDead.selector;
        // #3413 — the transfer cooldown after a value-out.
        selectors[14] = VaipakamNFTFacet.setPositionTransferCooldownSec.selector;
        selectors[15] = VaipakamNFTFacet.positionTransferCooldownSec.selector;
        // #3710 — the position's state number and its fill check.
        selectors[16] = VaipakamNFTFacet.positionState.selector;
        selectors[17] = VaipakamNFTFacet.requirePositionState.selector;
        selectors[18] = VaipakamNFTFacet.setPositionOwnMoveWaitSec.selector;
        selectors[19] = VaipakamNFTFacet.positionOwnMoveWaitSec.selector;
        selectors[20] = VaipakamNFTFacet.markOfferPositions.selector;
        // #4365 — the network-numbered position token id base.
        selectors[21] = VaipakamNFTFacet.setPositionTokenIdBase.selector;
        selectors[22] = VaipakamNFTFacet.positionTokenIdBase.selector;
        return selectors;
    }

    /// @dev #2957 - the position NFT's public metadata, split off
    ///      VaipakamNFTFacet. Mirrors `DeployDiamond._getNftMetadataSelectors`.
    // forge-lint: disable-next-line(mixed-case-function)
    function getVaipakamNFTMetadataFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](7);
        selectors[0] = VaipakamNFTMetadataFacet.tokenURI.selector;
        selectors[1] = VaipakamNFTMetadataFacet.contractURI.selector;
        selectors[2] = VaipakamNFTMetadataFacet.setContractImageURI.selector;
        selectors[3] = VaipakamNFTMetadataFacet.setImageURIForStatus.selector;
        selectors[4] = VaipakamNFTMetadataFacet.setDefaultImage.selector;
        selectors[5] = VaipakamNFTMetadataFacet.getImageURIFor.selector;
        selectors[6] = VaipakamNFTMetadataFacet.setExternalUrlBase.selector;
    }

    function getVaultFactoryFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](22);
        selectors[0] = VaultFactoryFacet.initializeVaultBeacon.selector;
        selectors[1] = VaultFactoryFacet.getOrCreateUserVault.selector;
        selectors[2] = VaultFactoryFacet.getVaultBeacon.selector;
        selectors[3] = VaultFactoryFacet.vaultDepositERC20.selector;
        selectors[6] = VaultFactoryFacet.vaultSetRentalUser.selector;
        selectors[7] = VaultFactoryFacet.vaultGetNFTUserOf.selector;
        selectors[8] = VaultFactoryFacet.vaultGetNFTUserExpires.selector;
        selectors[9] = VaultFactoryFacet.getOfferAmount.selector;
        selectors[10] = VaultFactoryFacet.vaultGetNFTQuantity.selector;
        selectors[11] = VaultFactoryFacet.getUserVaultAddress.selector;
        // T-051 / T-054 — counter chokepoint companions.
        selectors[12] = VaultFactoryFacet.vaultDepositERC20From.selector;
        selectors[13] = VaultFactoryFacet.recordVaultDepositERC20.selector;
        selectors[14] = VaultFactoryFacet.getTrackedHolding.selector;
        // RL-1 — Diamond-funded vault credit primitive (reward
        // claim-to-vault delivery).
        selectors[15] = VaultFactoryFacet.vaultCreditFromDiamondERC20.selector;
        selectors[16] = bytes4(keccak256("vaultCreditFromRewardCustodyERC20(address,address,uint256,uint256,uint256)"));
        // The four-argument credit stays as a compatibility entry (Codex #2276 r14 P2).
        selectors[4] = bytes4(keccak256("vaultCreditFromRewardCustodyERC20(address,address,uint256,uint256)"));
        selectors[5] = VaultFactoryFacet.vaultDeliverERC20From.selector;
        // VLT-751, VLT-752: the settings version and a new vault's first choices.
        selectors[17] = VaultFactoryFacet.nameSettingsVersion.selector;
        selectors[18] = VaultFactoryFacet.settingsVersion.selector;
        selectors[19] = VaultFactoryFacet.requireSettingsVersion.selector;
        selectors[20] = VaultFactoryFacet.isNewVault.selector;
        selectors[21] = VaultFactoryFacet.firstChoicesTaken.selector;
        return selectors;
    }

    function getLoanFacetSelectors() public pure returns (bytes4[] memory) {
        bytes4[] memory selectors = new bytes4[](3);
        selectors[0] = LoanFacet.initiateLoan.selector;
        selectors[1] = LoanFacet.getLoanDetails.selector;
        selectors[2] = LoanFacet.getLoanConsents.selector;
        // `markNotifBilled` moved to NotificationFeeFacet in #2769;
        // `getLoanDeadlines` to LoanClockFacet in #3410.
        return selectors;
    }

    /// @dev #3410 — the loan clock's disclosure, split off LoanFacet.
    ///      Mirrors `DeployDiamond._getLoanClockSelectors`.
    function getMarketLedgerFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](12);
        selectors[0] = MarketLedgerFacet.getMarketLedger.selector;
        selectors[1] = MarketLedgerFacet.getPairLedger.selector;
        selectors[2] = MarketLedgerFacet.getSlotLedger.selector;
        selectors[3] = MarketLedgerFacet.rollMarketLedger.selector;
        selectors[4] = MarketLedgerFacet.syncSlot.selector;
        selectors[5] = MarketLedgerFacet.onSlotFilled.selector;
        selectors[6] = MarketLedgerFacet.onSlotReleased.selector;
        selectors[7] = MarketLedgerFacet.onSlotLoanPrincipal.selector;
        selectors[8] = MarketLedgerFacet.syncBalance.selector;
        selectors[9] = MarketLedgerFacet.getLenderLedger.selector;
        selectors[10] = MarketLedgerFacet.getLoanLentRecord.selector;
        selectors[11] = MarketLedgerFacet.onSlotAdvance.selector; // #3760
    }

    /// @dev Borrowing A — mirrors `DeployDiamond._getBorrowingSelectors`.
    function getStandingInstructionPlanFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](9);
        selectors[0] = StandingInstructionPlanFacet.previewCollateralTopUp.selector;
        selectors[1] = StandingInstructionPlanFacet.topUpNowFor.selector;
        selectors[2] = StandingInstructionPlanFacet.previewPayments.selector;
        selectors[3] = StandingInstructionPlanFacet.paymentSetAside.selector;
        selectors[4] = StandingInstructionPlanFacet.extensionReserveRoom.selector;
        selectors[5] = StandingInstructionPlanFacet.getBorrowingReserve.selector;
        selectors[6] = StandingInstructionPlanFacet.previewReserveTopUp.selector;
        selectors[7] = StandingInstructionPlanFacet.refillPlan.selector;
        selectors[8] = StandingInstructionPlanFacet.topUpLiftsTo.selector;
    }

    function getExitInstructionSettingsFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](5);
        selectors[0] = ExitInstructionSettingsFacet.setExitInstruction.selector;
        selectors[1] = ExitInstructionSettingsFacet.clearExitInstruction.selector;
        selectors[2] = ExitInstructionSettingsFacet.getExitInstruction.selector;
        selectors[3] = ExitInstructionSettingsFacet.getExitInstructionConfig.selector;
        selectors[4] = ExitInstructionSettingsFacet.setExitInstructionConfig.selector;
    }

    function getBorrowingFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](15);
        selectors[0] = BorrowingFacet.openBorrowing.selector;
        selectors[1] = BorrowingFacet.gather.selector;
        selectors[2] = BorrowingFacet.completeGather.selector;
        selectors[3] = BorrowingFacet.cancelGather.selector;
        selectors[4] = BorrowingFacet.separate.selector;
        selectors[5] = BorrowingFacet.prune.selector;
        selectors[6] = BorrowingFacet.setBorrowingConfig.selector;
        selectors[7] = BorrowingFacet.getBorrowingConfig.selector;
        selectors[8] = BorrowingFacet.getBorrowing.selector;
        selectors[9] = BorrowingFacet.getBorrowingLoans.selector;
        selectors[10] = BorrowingFacet.borrowingOf.selector;
        selectors[11] = BorrowingFacet.borrowingDropReason.selector;
        selectors[12] = BorrowingFacet.getPendingGather.selector;
        selectors[13] = BorrowingFacet.groupOpenedLoans.selector;
        selectors[14] = BorrowingFacet.openBorrowingFor.selector;
    }

    /// @dev #3811 — mirrors `DeployDiamond._getLendingBalanceSelectors`.
    function getLendingBalanceFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](11);
        selectors[0] = LendingBalanceFacet.addLendingBalance.selector;
        selectors[1] = LendingBalanceFacet.withdrawLendingBalance.selector;
        selectors[2] = LendingBalanceFacet.getLendingBalance.selector;
        selectors[3] = LendingBalanceFacet.getOwnerLendingAssets.selector;
        selectors[4] = LendingBalanceFacet.getLendingWaitingSince.selector; // #4163
        selectors[5] = LendingBalanceFacet.getSlotWaitingSince.selector; // #4163
        selectors[6] = LendingBalanceFacet.setRelendReturns.selector; // #3934 (K3)
        selectors[7] = LendingBalanceFacet.setLendingSlotLimits.selector; // #3811 (EIP-170 move)
        selectors[8] = LendingBalanceFacet.getLendingSlotLimits.selector; // #3811
        selectors[9] = LendingBalanceFacet.renewFromLoan.selector; // #3379 B3 part 2c-3b
        selectors[10] = LendingBalanceFacet.lendingBalancePayableNow.selector; // #5003
    }

    /// @dev #3656 — mirrors `DeployDiamond._getInstantMarketSelectors`.
    function getInstantMarketFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](10);
        selectors[0] = InstantMarketFacet.setInstantMarketEnabled.selector;
        selectors[1] = InstantMarketFacet.setInstantMaxFills.selector;
        selectors[2] = InstantMarketFacet.getInstantMarketConfig.selector;
        selectors[3] = InstantMarketFacet.setInstantSlot.selector;
        selectors[4] = InstantMarketFacet.getInstantSlot.selector;
        selectors[5] = InstantMarketFacet.borrowInstant.selector;
        selectors[6] = InstantMarketFacet.instantPairEligible.selector;
        selectors[7] = InstantMarketFacet.previewBorrowInstant.selector;
        selectors[8] = InstantMarketFacet.getInstantFillLimit.selector;
        selectors[9] = InstantMarketFacet.getInstantSourceLimit.selector;
    }

    /// @dev #3656 — mirrors `DeployDiamond._getInstantFillSelectors`.
    function getInstantFillFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](2);
        selectors[0] = InstantFillFacet.fillInstant.selector;
        selectors[1] = InstantFillFacet.quoteFill.selector;
    }

    /// @dev #3656 §7 — mirrors `DeployDiamond._getInstantTakeoverSelectors`.
    function getInstantTakeoverFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](8);
        selectors[0] = InstantTakeoverFacet.takeoverInstant.selector;
        selectors[1] = InstantTakeoverFacet.requireTakeoverAdmissible.selector;
        selectors[2] = InstantTakeoverFacet.takeoverInstantFor.selector;
        selectors[3] = InstantTakeoverFacet.takeoverPositionRefusal.selector;
        selectors[4] = InstantTakeoverFacet.sellToSlot.selector;
        selectors[5] = InstantTakeoverFacet.sellToSlotFor.selector;
        selectors[6] = InstantTakeoverFacet.requireSellToSlotAdmissible.selector;
        selectors[7] = InstantTakeoverFacet.slotSalePositionRefusal.selector;
    }

    function getLoanClockFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](7);
        selectors[0] = LoanClockFacet.getLoanDeadlines.selector;
        selectors[1] = LoanClockFacet.getSequencerOutageWindow.selector;
        selectors[2] = LoanClockFacet.getSequencerOutageBetween.selector;
        selectors[3] = LoanClockFacet.getDueWindow.selector;
        selectors[4] = LoanClockFacet.standingBuyerEnd.selector;
        selectors[5] = LoanClockFacet.requireStandingBuyerEnd.selector;
        // The one rule of when a late fee starts.
        selectors[6] = LoanClockFacet.getLateFeeStart.selector;
    }

    /// @dev #3649 — the initiation fee's term schedule.
    ///      Mirrors `DeployDiamond._getFeeLevelsSelectors`.
    function getFeeLevelsFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](21);
        selectors[0] = FeeLevelsFacet.setLoanInitiationFee.selector;
        selectors[1] = FeeLevelsFacet.getLoanInitiationFee.selector;
        selectors[2] = FeeLevelsFacet.quoteLoanInitiationFee.selector;
        selectors[3] = FeeLevelsFacet.quoteExtensionFee.selector;
        selectors[4] = FeeLevelsFacet.setTreasuryFeeSplit.selector;
        selectors[5] = FeeLevelsFacet.getTreasuryFeeSplit.selector;
        selectors[6] = FeeLevelsFacet.getFeeSettings.selector;
        selectors[7] = FeeLevelsFacet.setLifMatcherFeeBps.selector;
        selectors[8] = FeeLevelsFacet.setTreasuryFeeBps.selector;
        selectors[9] = FeeLevelsFacet.setLiquidationHandlingFeeBps.selector;
        selectors[10] = FeeLevelsFacet.setCallerReward.selector;
        selectors[11] = FeeLevelsFacet.setFallbackSplit.selector;
        selectors[12] = FeeLevelsFacet.setInternalMatchFeeBps.selector;
        selectors[13] = FeeLevelsFacet.setNotificationFee.selector;
        selectors[14] = FeeLevelsFacet.setVpfiDiscountTable.selector;
        selectors[15] = FeeLevelsFacet.setInvitedReductionBps.selector;
        selectors[16] = FeeLevelsFacet.setFlashPlatformShareBps.selector;
        selectors[17] = FeeLevelsFacet.setAssetRewardCapBps.selector;
        selectors[18] = FeeLevelsFacet.getFeeLevels.selector;
        selectors[19] = FeeLevelsFacet.getAssetRewardCap.selector;
        selectors[20] = FeeLevelsFacet.isFeeRiseWaiting.selector;
    }

    function getIntegratorFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](13);
        selectors[0] = IntegratorFacet.setIntegrator.selector;
        selectors[1] = IntegratorFacet.removeIntegrator.selector;
        selectors[2] = IntegratorFacet.suspendIntegrator.selector;
        selectors[3] = IntegratorFacet.restoreIntegrator.selector;
        selectors[4] = IntegratorFacet.setIntegratorDefaultRate.selector;
        selectors[5] = IntegratorFacet.deliverIntegratorShare.selector;
        selectors[6] = IntegratorFacet.getIntegrator.selector;
        selectors[7] = IntegratorFacet.getIntegrators.selector;
        selectors[8] = IntegratorFacet.integratorOf.selector;
        selectors[9] = IntegratorFacet.getPlatformContracts.selector;
        selectors[10] = IntegratorFacet.getIntegratorShareSettings.selector;
        selectors[11] = IntegratorFacet.integratorRateFor.selector;
        selectors[12] = IntegratorFacet.nameLenderIntentIntegrator.selector;
    }

    function getStandingOfferCheckFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](2);
        selectors[0] = StandingOfferCheckFacet.checkAgainstRequest.selector;
        selectors[1] = StandingOfferCheckFacet.checkForAmount.selector;
    }

    function getRateLinkFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = LibTestRateLinkCut.rateLinkSelectors();
    }

    /// @notice #3752 — the exit instruction (sell and repay before liquidation).
    function getExitInstructionFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](5);
        selectors[0] = ExitInstructionFacet.requireExitCarriable.selector;
        selectors[1] = ExitInstructionFacet.requireExitSettingsCarriable.selector;
        selectors[2] = ExitInstructionFacet.runExit.selector;
        selectors[3] = ExitInstructionFacet.runReduce.selector;
        selectors[4] = ExitInstructionFacet.previewExit.selector;
    }

    function getReferralFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](8);
        selectors[0] = ReferralFacet.bindInviter.selector;
        selectors[1] = ReferralFacet.setInviterShareBps.selector;
        selectors[2] = ReferralFacet.setReferralPeriodDays.selector;
        selectors[3] = ReferralFacet.payReferralShare.selector;
        selectors[4] = ReferralFacet.getReferral.selector;
        selectors[5] = ReferralFacet.getReferralSettings.selector;
        selectors[6] = ReferralFacet.getReferralTotals.selector;
        selectors[7] = ReferralFacet.quoteBorrowerFee.selector;
    }

    /// @dev #3206 — mirrors `DeployDiamond._getOutflowLimitSelectors`.
    function getOutflowLimitFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = OutflowLimitFacet.limitWithdraw.selector;
        s[1] = OutflowLimitFacet.limitRelease.selector;
        s[2] = OutflowLimitFacet.noteOwnLimit.selector;
        s[3] = OutflowLimitFacet.countPlatformOutflow.selector;
        s[4] = OutflowLimitFacet.withdrawalDelayOf.selector;
    }

    /// @dev Selectors for `GraceNftSaleFacet` (#3334): buying an overdue loan's
    ///      NFT at the Diamond, the sale's read and its switch.
    function getGraceNftSaleFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = GraceNftSaleFacet.buyAtNftSale.selector;
        s[1] = GraceNftSaleFacet.nftSale.selector;
        s[2] = GraceNftSaleFacet.nftSalePrice.selector;
        s[3] = GraceNftSaleFacet.setNftSaleEnabled.selector;
        s[4] = GraceNftSaleFacet.nftSaleEnabled.selector;
    }

    /// @dev Selectors for `OutflowLimitViewFacet` (#3206, #4230) — the reads of the
    ///      withdrawal limit, split off `OutflowLimitFacet` (EIP-170).
    function getOutflowLimitViewFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](10);
        s[0] = OutflowLimitViewFacet.outflowLimits.selector;
        s[1] = OutflowLimitViewFacet.withdrawRoom.selector;
        s[2] = OutflowLimitViewFacet.vaultWithdrawRoom.selector;
        s[3] = OutflowLimitViewFacet.withdrawWindow.selector;
        s[4] = OutflowLimitViewFacet.wouldWait.selector;
        s[5] = OutflowLimitViewFacet.payableNow.selector;
        s[6] = OutflowLimitViewFacet.ownLimitNotedFrom.selector;
        s[7] = OutflowLimitViewFacet.payoutWait.selector;
        s[8] = OutflowLimitViewFacet.ownAddition.selector;
        s[9] = OutflowLimitViewFacet.unitRooms.selector;
    }

    /// @dev Mirrors `DeployDiamond._getFallbackMatchLegSelectors`.
    function getConfidenceTierFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](11);
        selectors[0] = ConfidenceTierFacet.recordReading.selector;
        selectors[1] = ConfidenceTierFacet.callStep.selector;
        selectors[2] = ConfidenceTierFacet.holdTier.selector;
        selectors[3] = ConfidenceTierFacet.lowerTier.selector;
        selectors[4] = ConfidenceTierFacet.liftLowering.selector;
        selectors[5] = ConfidenceTierFacet.setConfidenceTierConfig.selector;
        selectors[6] = ConfidenceTierFacet.getConfidenceTier.selector;
        selectors[7] = ConfidenceTierFacet.getConfidenceHour.selector;
        selectors[8] = ConfidenceTierFacet.getConfidenceTierConfig.selector;
        selectors[9] = ConfidenceTierFacet.confidenceCap.selector;
        selectors[10] = ConfidenceTierFacet.getKeptTier.selector; // PRC-661
    }

    /// @dev Mirrors `DeployDiamond._getConfidenceReadingSelectors`.
    function getConfidenceReadingFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](1);
        selectors[0] = ConfidenceReadingFacet.readPools.selector;
    }

    function getFallbackMatchLegFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](1);
        selectors[0] = FallbackMatchLegFacet.settleMatchLeg.selector;
    }

    /// @dev #4191 — mirrors `DeployDiamond._getCollateralSwapSelectors`.
    function getCollateralSwapFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](2);
        selectors[0] = CollateralSwapFacet.swapCollateral.selector;
        selectors[1] = CollateralSwapFacet.simulateSwapCollateral.selector;
    }

    /// @dev #4191 — mirrors `DeployDiamond._getCollateralSwapCheckSelectors`.
    function getCollateralSwapCheckFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](6);
        selectors[0] = CollateralSwapCheckFacet.setSwapInSlot.selector;
        selectors[1] = CollateralSwapCheckFacet.getSwapInSlot.selector;
        selectors[2] = CollateralSwapCheckFacet.requireSwapOpen.selector;
        selectors[3] = CollateralSwapCheckFacet.requireSwapAdmissible.selector;
        selectors[4] = CollateralSwapCheckFacet.expectedSwapOut.selector;
        selectors[5] = CollateralSwapCheckFacet.previewSwapCollateral.selector;
    }

    /// @dev #3667 part D — mirrors `DeployDiamond._getPositionWorthSelectors`.
    function getPositionWorthFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](2);
        selectors[0] = PositionWorthFacet.positionWorth.selector;
        selectors[1] = PositionWorthFacet.getNFTPositionSummary.selector;
    }

    /// @dev #3760 — mirrors `DeployDiamond._getLenderCashOutSelectors`.
    function getLenderCashOutFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](15);
        selectors[0] = bytes4(keccak256("MAX_SELL_NOW_SOURCES()"));
        selectors[1] = LenderCashOutFacet.cashOptions.selector;
        selectors[2] = LenderCashOutFacet.sellNow.selector;
        selectors[3] = LenderCashOutFacet.previewSellNow.selector;
        selectors[4] = LenderCashOutFacet.sellNowFill.selector;
        selectors[5] = LenderCashOutFacet.simulateSellNowFill.selector;
        selectors[6] = LenderCashOutFacet.setBuyingSlot.selector;
        selectors[7] = LenderCashOutFacet.getBuyingSlot.selector;
        selectors[8] = LenderCashOutFacet.setSaleInstruction.selector;
        selectors[9] = LenderCashOutFacet.clearSaleInstruction.selector;
        selectors[10] = LenderCashOutFacet.getSaleInstruction.selector;
        selectors[11] = LenderCashOutFacet.requireSaleInstructionLive.selector;
        // The slot routes' previews, moved off InstantTakeoverFacet (EIP-170).
        selectors[12] = LenderCashOutFacet.previewTakeover.selector;
        selectors[13] = LenderCashOutFacet.previewSellToSlot.selector;
        selectors[14] = LenderCashOutFacet.screenTakeoverIncoming.selector;
    }

    /// @dev #3760 — mirrors `DeployDiamond._getLenderAdvanceSelectors`.
    function getLenderAdvanceFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](7);
        selectors[0] = bytes4(keccak256("ADVANCE_MAX_SHARE_BPS()"));
        selectors[1] = bytes4(keccak256("ADVANCE_DEFAULT_SHARE_BPS()"));
        selectors[2] = LenderAdvanceFacet.setAdvancesEnabled.selector;
        selectors[3] = LenderAdvanceFacet.advancesEnabled.selector;
        selectors[4] = LenderAdvanceFacet.setAdvanceSlot.selector;
        selectors[5] = LenderAdvanceFacet.getAdvanceSlot.selector;
        selectors[6] = LenderAdvanceFacet.takeAdvance.selector;
    }

    /// @dev #3760 — mirrors `DeployDiamond._getLenderAdvanceRuleSelectors`.
    function getLenderAdvanceRuleFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](6);
        selectors[0] = LenderAdvanceRuleFacet.advanceRefusals.selector;
        selectors[1] = LenderAdvanceRuleFacet.previewAdvance.selector;
        selectors[2] = LenderAdvanceRuleFacet.requireAdvanceHealth.selector;
        selectors[3] = LenderAdvanceRuleFacet.requireAdvanceParty.selector;
        selectors[4] = LenderAdvanceRuleFacet.requireAdvanceSlotLive.selector;
        selectors[5] = LenderAdvanceRuleFacet.requireAdvanceOpen.selector;
    }

    /// @dev #3760 — mirrors `DeployDiamond._getLenderSideSelectors`.
    function getLenderSideFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](13);
        selectors[0] = LenderSideFacet.bookArrival.selector;
        selectors[1] = LenderSideFacet.bookFinal.selector;
        selectors[2] = LenderSideFacet.settleAtTake.selector;
        selectors[3] = LenderSideFacet.payAdvance.selector;
        selectors[4] = LenderSideFacet.repayAdvance.selector;
        selectors[5] = LenderSideFacet.getAdvance.selector;
        selectors[6] = LenderSideFacet.inKindRateNow.selector;
        selectors[7] = LenderSideFacet.payOutAtTake.selector;
        // #3396 — the held store's booking of an open-loan lender payment.
        selectors[8] = LenderSideFacet.bookHeldArrival.selector;
        selectors[9] = LenderSideFacet.paySellersFirstOpen.selector;
        selectors[10] = LenderSideFacet.getPastAdvances.selector;
        selectors[11] = LenderSideFacet.bookHeldRelease.selector; // #3379
        selectors[12] = LenderSideFacet.getInKindRate.selector;
    }

    /// @dev #3669 — the refused settlement leg host. Mirrors
    ///      `DeployDiamond._getSettlementLegSelectors`.
    function getSettlementLegFacetSelectors() public pure returns (bytes4[] memory) {
        return LibTestSettlementLeg.selectors();
    }

    /// @dev #3246 part 2 — the clawback host. Mirrors
    ///      `DeployDiamond._getRecoveryClawbackSelectors`.
    function getRecoveryClawbackFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = RecoveryClawbackFacet.applyClawback.selector;
        s[1] = RecoveryClawbackFacet.sweepRecovered.selector;
        s[2] = RecoveryClawbackFacet.recoveryMovable.selector;
    }

    /// @dev #3685 — the new-loan cap host and collateral concentration.
    ///      Mirrors `DeployDiamond._getCollateralConcentrationSelectors`.
    function getCollateralConcentrationFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](24);
        selectors[0] = CollateralConcentrationFacet.setConcentrationConfig.selector;
        selectors[1] = CollateralConcentrationFacet.setAssetConcentrationConfig.selector;
        selectors[2] = CollateralConcentrationFacet.getConcentrationConfig.selector;
        selectors[3] = CollateralConcentrationFacet.getAssetConcentrationThresholds.selector;
        selectors[4] = CollateralConcentrationFacet.getConcentration.selector;
        selectors[5] = CollateralConcentrationFacet.newLoanFigures.selector;
        selectors[6] = CollateralConcentrationFacet.loanConcentrationAtInit.selector;
        selectors[7] = CollateralConcentrationFacet.setExposureLimit.selector;
        selectors[8] = CollateralConcentrationFacet.getExposure.selector;
        selectors[9] = CollateralConcentrationFacet.previewNewExposure.selector;
        selectors[10] = CollateralConcentrationFacet.openingFigures.selector;
        selectors[11] = CollateralConcentrationFacet.requireExposureRoom.selector;
        selectors[12] = CollateralConcentrationFacet.previewOpeningExposure.selector;
        selectors[13] = CollateralConcentrationFacet.countPledged.selector;
        selectors[14] = CollateralConcentrationFacet.setPledgedAmount.selector;
        selectors[15] = CollateralConcentrationFacet.getPledgeRecord.selector;
        selectors[16] = CollateralConcentrationFacet.getOpeningStamp.selector;
        selectors[17] = CollateralConcentrationFacet.openingStampOutsideBound.selector; // #4475
        selectors[18] = CollateralConcentrationFacet.openingStampOutsideBoundOf.selector; // #4475
        selectors[19] = CollateralConcentrationFacet.requireHandoverAdmitted.selector; // #4164 / #4475
        selectors[20] = CollateralConcentrationFacet.requireOpeningStampInside.selector; // #4132 / #4475
        selectors[21] = CollateralConcentrationFacet.getLending.selector;
        selectors[22] = CollateralConcentrationFacet.previewLendingRoom.selector;
        selectors[23] = CollateralConcentrationFacet.requireLendingRoom.selector;
    }

    /// @dev #3681 — the loan reserve and the standing instructions.
    function getStandingInstructionFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](11);
        selectors[0] = StandingInstructionFacet.fundBorrowingReserve.selector;
        selectors[1] = StandingInstructionFacet.withdrawBorrowingReserve.selector;
        selectors[2] = StandingInstructionFacet.setStandingInstructions.selector;
        selectors[3] = StandingInstructionFacet.clearStandingInstructions.selector;
        selectors[4] = StandingInstructionFacet.requireInstructionsCarriable.selector;
        selectors[5] = StandingInstructionFacet.runCollateralTopUp.selector;
        selectors[6] = StandingInstructionFacet.runPayments.selector;
        selectors[7] = StandingInstructionFacet.getStandingInstructionConfig.selector;
        selectors[8] = StandingInstructionFacet.setStandingInstructionConfig.selector;
        selectors[9] = StandingInstructionFacet.fundCollateralReserveFromVault.selector; // #4534
        selectors[10] = StandingInstructionFacet.setReserveLeg.selector; // #4537 A4
    }

    /// @dev Selectors for `StandingInstructionStepFacet` — the per-loan steps, split off
    ///      `StandingInstructionFacet` (EIP-170). Diamond-only self-calls.
    function getStandingInstructionStepFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](3);
        selectors[0] = StandingInstructionStepFacet.topUpLoan.selector;
        selectors[1] = StandingInstructionStepFacet.payInterestFromReserve.selector;
        selectors[2] = StandingInstructionStepFacet.payRepaymentFromReserve.selector;
    }

    /// @dev #3685 — the collateral-lien entries, split off
    ///      EncumbranceMutateFacet. Mirrors `DeployDiamond._getCollateralLienSelectors`.
    function getCollateralLienFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](19);
        selectors[0] = CollateralLienFacet.releaseCollateralLien.selector;
        selectors[1] = CollateralLienFacet.decrementCollateralLien.selector;
        selectors[2] = CollateralLienFacet.incrementCollateralLien.selector;
        selectors[3] = CollateralLienFacet.recreateCollateralLien.selector;
        selectors[4] = CollateralLienFacet.rekeyCollateralLienOnRefinance.selector;
        selectors[5] = CollateralLienFacet.reserveFinalClaim.selector;
        selectors[6] = CollateralLienFacet.returnCollateralAndRelien.selector;
        selectors[7] = CollateralLienFacet.pledgeRecordStep.selector;
        selectors[8] = CollateralLienFacet.stateCollateralTerms.selector; // #3379 B3 2c-3c
        selectors[9] = CollateralLienFacet.decrementBasketLegLien.selector; // #4537 part B
        selectors[10] = CollateralLienFacet.consolidateBasketLegs.selector; // #4537 part B
        selectors[11] = CollateralLienFacet.incrementBasketLegLien.selector; // #4537 part B
        selectors[12] = CollateralLienFacet.getBasketLien.selector; // #4537 part B
        selectors[13] = CollateralLienFacet.setRentLien.selector;
        selectors[14] = CollateralLienFacet.getLoanReservations.selector;
        selectors[15] = CollateralLienFacet.moveBasketLeg.selector;
        selectors[16] = CollateralLienFacet.restateCollateralTerms.selector;
        selectors[17] = CollateralLienFacet.followLoan.selector;
        selectors[18] = CollateralLienFacet.moveCollateralLien.selector;
    }

    function getRepayFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](3);
        selectors[0] = RepayFacet.repayLoan.selector;
        selectors[1] = RepayFacet.repayPartial.selector;
        selectors[2] = RepayFacet.calculateRepaymentAmount.selector;
    }

    /// Issue #66 — periodic-interest + NFT-rental daily-deduction
    /// selectors, split out of RepayFacet into RepayPeriodicFacet to keep
    /// both facets under the EIP-170 runtime-bytecode limit.
    function getRepayPeriodicFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](7);
        selectors[0] = RepayPeriodicFacet.autoDeductDaily.selector;
        selectors[1] = RepayPeriodicFacet.previewPeriodicSettle.selector;
        selectors[2] = RepayPeriodicFacet.nextPeriodCheckpoint.selector;
        selectors[3] = RepayPeriodicFacet.settlePeriodicInterest.selector;
        selectors[4] = RepayPeriodicFacet.bookInterestPayment.selector;
        selectors[5] = RepayPeriodicFacet.payInterest.selector;
        selectors[6] = RepayPeriodicFacet.previewPartialRepay.selector; // #3299
    }

    /// T-090 — Borrower-initiated swap-to-repay facet selectors.
    function getSwapToRepayFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](3);
        selectors[0] = SwapToRepayFacet.swapToRepayFull.selector;
        selectors[1] = SwapToRepayFacet.previewSwapToRepayFull.selector;
        selectors[2] = SwapToRepayFacet.swapToRepayFullByInstruction.selector;
    }

    /// @dev Mirrors `DeployDiamond._getTreasuryParkSelectors` (#3268).
    function getTreasuryParkFacetSelectors() public pure returns (bytes4[] memory) {
        return LibTestSettlementLeg.treasuryParkSelectors();
    }

    /// @dev Mirrors `DeployDiamond._getSwapToRepaySettleSelectors`.
    function getSwapToRepaySettleFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](5);
        selectors[0] = SwapToRepaySettleFacet.settlePartialSwapProceeds.selector;
        selectors[1] = SwapToRepaySettleFacet.previewSwapToRepayPartial.selector;
        selectors[2] = SwapToRepaySettleFacet.settleFullSwapProceeds.selector;
        selectors[3] = SwapToRepaySettleFacet.settleBasketPartialProceeds.selector;
        selectors[4] = SwapToRepaySettleFacet.repayHealth.selector;
    }

    /// #2416 — the partial swap-to-repay route (split off SwapToRepayFacet).
    function getSwapToRepayPartialFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](2);
        selectors[0] = SwapToRepayPartialFacet.swapToRepayPartial.selector;
        selectors[1] = SwapToRepayPartialFacet.swapToRepayPartialByInstruction.selector;
    }

    /// T-090 v1.1 (#389) — intent-based swap-to-repay facet selectors.
    /// 3 external borrower entry points + 2 Fusion `LimitOrderProtocol`
    /// hooks + ERC-1271 `isValidSignature` + 1 read-back view.
    /// `getIntentCommit` is the dapp's read-back-then-post entry per
    /// design §6.2.
    function getSwapToRepayIntentFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        // T-087 Sub 3.B — preInteraction / postInteraction /
        // isValidSignature moved to IntentDispatchFacet.
        selectors = new bytes4[](8);
        selectors[0] = SwapToRepayIntentFacet.commitSwapToRepayIntent.selector;
        selectors[1] = SwapToRepayIntentFacet.cancelSwapToRepayIntent.selector;
        selectors[2] = SwapToRepayIntentFacet.cancelExpiredIntent.selector;
        selectors[3] = SwapToRepayIntentFacet.getIntentCommit.selector;
        // §5.8 layer 2 force-cancel surface (onlyDiamondInternal) —
        // one entry, called with its trigger by the HF-liquidation,
        // time-default and periodic-shortfall paths (#2732).
        selectors[4] = SwapToRepayIntentFacet.forceCancelIntentFor.selector;
        // Codex round-2 PR #420 P2 — dapp read surface; without
        // routing this through the diamond cut the borrower can't
        // mirror the canonical extension bytes the commit gate
        // requires.
        selectors[5] = SwapToRepayIntentFacet.canonicalExtension.selector;
        // #2322 — read-only preview of the debt-sized auction lot.
        selectors[6] = SwapToRepayIntentFacet.previewSwapToRepayIntentLot.selector;
        // #1566 slice 3 — the census's custody read.
        selectors[7] = SwapToRepayIntentFacet.getIntentCustody.selector;
    }

    /// @notice T-087 Sub 3.B — IntentDispatchFacet selectors.
    function getIntentDispatchFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](3);
        selectors[0] = IntentDispatchFacet.preInteraction.selector;
        selectors[1] = IntentDispatchFacet.postInteraction.selector;
        selectors[2] = IntentDispatchFacet.isValidSignature.selector;
        // #3431 — the vault's ERC-1271 no longer asks the Diamond (the
        // retired `isOrderValid` validator); it signs for the order it hashed.
    }

    /// @notice T-092 (#503 / #2738 / #2814) — AutoLifecycleFacet selectors:
    ///         the execution surface. The consent setters and readers moved
    ///         to AutoLifecycleSettingsFacet in #3410.
    function getAutoLifecycleFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](4);
        selectors[0] = AutoLifecycleFacet.extendLoanInPlace.selector;
        selectors[1] = AutoLifecycleFacet.getAutoExtendWindow.selector;
        // #3934 (K3) — the extension by rule: its preview and plan.
        selectors[2] = AutoLifecycleFacet.previewExtension.selector;
        selectors[3] = AutoLifecycleFacet.extensionPlan.selector;
    }

    /// @notice T-092 Phase 1 (#499) — the auto-lifecycle consent surface,
    ///         split out of AutoLifecycleFacet in #3410.
    function getAutoLifecycleSettingsFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](14);
        selectors[0] = AutoLifecycleSettingsFacet.setAutoOptInOnNewLoan.selector;
        selectors[1] = AutoLifecycleSettingsFacet.getAutoOptInOnNewLoan.selector;
        selectors[2] = AutoLifecycleSettingsFacet.setDefaultAutoRefinanceCaps.selector;
        selectors[3] = AutoLifecycleSettingsFacet.getDefaultAutoRefinanceCaps.selector;
        selectors[4] = AutoLifecycleSettingsFacet.setAutoRefinanceCaps.selector;
        selectors[5] = AutoLifecycleSettingsFacet.getAutoRefinanceCaps.selector;
        selectors[6] = AutoLifecycleSettingsFacet.setAutoExtendBorrowerCaps.selector;
        selectors[7] = AutoLifecycleSettingsFacet.getAutoExtendBorrowerCaps.selector;
        selectors[8] = AutoLifecycleSettingsFacet.setAutoExtendLenderCaps.selector;
        selectors[9] = AutoLifecycleSettingsFacet.getAutoExtendLenderCaps.selector;
        selectors[10] = AutoLifecycleSettingsFacet.getExtendFunding.selector;
        // #3760 — moved off AutoLifecycleFacet (EIP-170 room).
        selectors[11] = AutoLifecycleSettingsFacet.getAutoExtendLendUntil.selector;
        // #3934 (K3) — the due-date plan's term after continuing.
        selectors[12] = AutoLifecycleSettingsFacet.setTermAfterContinuing.selector;
        selectors[13] = AutoLifecycleSettingsFacet.getTermAfterContinuing.selector;
    }

    /// @notice #407 PR 2 (2026-06-12) — encumbrance mutate facet
    ///         selectors. #407 PR 4 round-1 (2026-06-12) — extended
    ///         with decrement/increment selectors that the active-loan
    ///         slice + top-up flows wire through.
    function getEncumbranceMutateFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](14);
        // The collateral-lien entries moved to CollateralLienFacet (#3685).
        // T-407-C (#566) — offer-principal lock (second lien category).
        selectors[0] = EncumbranceMutateFacet.createOfferPrincipalLien.selector;
        selectors[1] = EncumbranceMutateFacet.decrementOfferPrincipalLien.selector;
        selectors[2] = EncumbranceMutateFacet.releaseOfferPrincipalLien.selector;
        selectors[3] = EncumbranceMutateFacet.incrementOfferPrincipalLien.selector;
        // #998 S10 (#1006) — fail-closed frozen-claimant markers (EIP-170 host).
        selectors[4] = EncumbranceMutateFacet.recordSanctionsFrozenClaimant.selector;
        selectors[5] = EncumbranceMutateFacet.recordSanctionsFrozenClaimantBoth.selector;
        // #1132 (S10 central enforcement) — terminal-transition register host.
        selectors[6] = EncumbranceMutateFacet.terminalize.selector;
        selectors[7] = EncumbranceMutateFacet.terminalizeFromAny.selector;
        // #2342 — ledger-anchored VPFI fee-tier exclusion host + its views.
        selectors[8] = EncumbranceMutateFacet.syncTierExclusion.selector;
        selectors[9] = EncumbranceMutateFacet.getTierExclusion.selector;
        selectors[10] = EncumbranceMutateFacet.getVpfiOwedToOthers.selector;
        // #2342 r1 — permissionless backfill / re-derive entry.
        selectors[11] = EncumbranceMutateFacet.refreshTierExclusion.selector;
        // #4537 — a closing repayment's return of the collateral.
        selectors[12] = EncumbranceMutateFacet.returnBorrowerCollateral.selector;
        // An obligation handover's return to the exiting borrower.
        selectors[13] = EncumbranceMutateFacet.returnHandedOverCollateral.selector;
    }

    /// @notice #396 v0.5 — gasless signed off-chain offer book selectors.
    ///         Two fill entry points, signer-only cancel + batch nonce
    ///         invalidation, and the four read views.
    function getSignedOfferFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](18);
        selectors[0] = SignedOfferFacet.acceptSignedOffer.selector;
        selectors[1] = SignedOfferFacet.acceptSignedOfferWithPermit.selector;
        selectors[2] = SignedOfferFacet.cancelSignedOffer.selector;
        selectors[3] = SignedOfferFacet.invalidateSignedOfferNonce.selector;
        selectors[4] = SignedOfferFacet.hashSignedOffer.selector;
        selectors[5] = SignedOfferFacet.signedOfferOrderHash.selector;
        selectors[6] = SignedOfferFacet.signedOfferFilledAmount.selector;
        selectors[7] = SignedOfferFacet.isSignedOfferNonceUsed.selector;
        // #3327 — the cancel floor and its read.
        selectors[8] = SignedOfferFacet.cancelSignedOffersBelow.selector;
        selectors[9] = SignedOfferFacet.signedOfferCancelFloor.selector;
        selectors[10] = SignedOfferFacet.hashSignedOfferFill.selector;
        // #3327 part 2 — the digest a maker signs for a set of offers.
        selectors[11] = SignedOfferFacet.hashSignedOfferSet.selector;
        // The match route's signed-offer half (self-call only).
        selectors[12] = SignedOfferFacet.takeSignedMatchSlice.selector;
        // #3973 (VLT-183) — the signer's own voids of an accept-terms and an
        // adoption signature.
        selectors[13] = SignedOfferFacet.voidAcceptNonce.selector;
        selectors[14] = SignedOfferFacet.voidAdoptionNonce.selector;
        // #4810 — the taker rule's one host (verdict and named refusal).
        selectors[15] = SignedOfferFacet.signedTakerVerdict.selector;
        selectors[16] = SignedOfferFacet.revertSignedTakerFailure.selector;
        selectors[17] = SignedOfferFacet.isSignedOfferEnded.selector;
    }

    function getLenderIntentFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](10);
        selectors[0] = LenderIntentFacet.setLenderIntent.selector;
        selectors[1] = LenderIntentFacet.cancelLenderIntent.selector;
        selectors[2] = LenderIntentFacet.setLenderIntentEnabled.selector;
        selectors[3] = LenderIntentFacet.isLenderIntentEnabled.selector;
        selectors[4] = LenderIntentFacet.releaseIntentExposure.selector;
        selectors[5] = LenderIntentFacet.rollIntentLoan.selector;
        selectors[6] = LenderIntentFacet.setLenderIntentPriority.selector; // #2550
        selectors[7] = LenderIntentFacet.setMinIntentFillNumeraire.selector; // #2760
        selectors[8] = LenderIntentFacet.getMinIntentFillNumeraire.selector; // #2760
        selectors[9] = LenderIntentFacet.recommitHeldToIntent.selector; // #3629
        // The reads live on LenderIntentViewFacet ({getLenderIntentViewFacetSelectors}).
    }

    /// @notice The standing-intent reads, split off LenderIntentFacet
    ///         (EIP-170); mirrors `DeployDiamond._getLenderIntentViewSelectors`.
    function getLenderIntentViewFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](9);
        selectors[0] = LenderIntentViewFacet.getLenderIntent.selector;
        selectors[1] = LenderIntentViewFacet.getLenderIntentLivePrincipal.selector;
        selectors[2] = LenderIntentViewFacet.getOwnerAssetSlots.selector; // #3811
        selectors[3] = LenderIntentViewFacet.getLenderIntentsByOwner.selector;
        selectors[4] = LenderIntentViewFacet.getLenderIntentPriority.selector; // #2550
        selectors[5] = LenderIntentViewFacet.getFundedBalances.selector; // #3811
        selectors[6] = LenderIntentViewFacet.getRollableIntentLoans.selector; // #625 WI-2c
        selectors[7] = LenderIntentViewFacet.getRelendReturns.selector; // #3934 (K3)
        selectors[8] = LenderIntentViewFacet.requireSlotAdmitted.selector;
    }

    function getRiskAccessFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](33);
        selectors[0] = RiskAccessFacet.setVaultRiskTier.selector;
        selectors[1] = RiskAccessFacet.setIlliquidPairConsent.selector;
        selectors[2] = RiskAccessFacet.commitRiskTermsBump.selector; // #730 r5
        selectors[3] = RiskAccessFacet.setRiskAccessUnlockCooldown.selector;
        selectors[4] = RiskAccessFacet.setProtocolManagedVault.selector;
        selectors[5] = RiskAccessFacet.getVaultRiskTier.selector;
        selectors[6] = RiskAccessFacet.getEffectiveRiskTier.selector;
        selectors[7] = RiskAccessFacet.getCurrentRiskTermsVersion.selector;
        selectors[8] = RiskAccessFacet.getRiskAccessUnlockCooldown.selector;
        selectors[9] = RiskAccessFacet.getRiskTierUnlockAt.selector;
        selectors[10] = RiskAccessFacet.isProtocolManagedVault.selector;
        selectors[11] = RiskAccessFacet.hasIlliquidPairConsent.selector;
        selectors[12] = RiskAccessFacet.pairRequiredRiskLevel.selector;
        selectors[13] = RiskAccessFacet.setRiskStrictMode.selector;
        selectors[14] = RiskAccessFacet.setMidTierPairAck.selector;
        selectors[15] = RiskAccessFacet.getRiskStrictMode.selector;
        selectors[16] = RiskAccessFacet.getStrictModeStrictUntil.selector;
        selectors[17] = RiskAccessFacet.midTierStrictBlocked.selector;
        selectors[18] = RiskAccessFacet.getCurrentRiskTermsHash.selector; // #730 r3
        selectors[19] = RiskAccessFacet.revealRiskTermsBump.selector; // #730 r5
        selectors[20] = RiskAccessFacet.getPendingRiskTermsCommitment.selector; // #730 r5
        selectors[21] = RiskAccessFacet.getVaultRiskTierVersion.selector; // #735
        selectors[22] = RiskAccessFacet.isPairConsentPending.selector; // #735 item 3
        selectors[23] = RiskAccessFacet.isMidTierAckPending.selector; // #735 item 3
        selectors[24] = RiskAccessFacet.setVaultRiskTierChecked.selector; // #1522
        selectors[25] = RiskAccessFacet.getRiskTierMutationNonce.selector; // #1522
        selectors[26] = RiskAccessFacet.requireActorMayTransact.selector; // the gate loan creation self-calls
        selectors[27] = RiskAccessFacet.getPairConsentUnlockAt.selector; // #3229
        selectors[28] = RiskAccessFacet.getMidTierAckUnlockAt.selector; // #3229
        selectors[29] = RiskAccessFacet.requireActorMayTakePosition.selector; // #4537
        selectors[30] = RiskAccessFacet.assetRiskLevel.selector; // PRC-661
        selectors[31] = RiskAccessFacet.requireActorAtOpenedLevel.selector; // #4132
        selectors[32] = RiskAccessFacet.requireCommittedStanding.selector; // #4132
    }

    /// @dev #1104 — preview cluster + cross-facet gate asserts split into
    ///      `RiskPreviewFacet`. All 7 are `view`.
    function getRiskPreviewFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](8);
        selectors[0] = RiskPreviewFacet.previewOfferAcceptBlock.selector;
        selectors[1] = RiskPreviewFacet.assertMatchAllowed.selector;
        selectors[2] = RiskPreviewFacet.previewMatchRiskBlock.selector;
        selectors[3] = RiskPreviewFacet.assertObligationTransferAllowed.selector;
        selectors[4] = RiskPreviewFacet.acceptMidTierAckPair.selector; // #735 item 3
        selectors[5] = RiskPreviewFacet.previewCreatorBlock.selector; // #735 item 3
        // #3577 — the risk gate a fill of a not-yet-stored signed order faces.
        selectors[6] = RiskPreviewFacet.previewSignedOfferRiskBlocks.selector;
        // #3326 — the initiation risk bounds the match core reads by self-call
        // (moved here from OfferPreviewFacet in #3328).
        selectors[7] = RiskPreviewFacet.initRiskBounds.selector;
        // #3843 — previewIntent moved to IntentPreviewFacet.
    }

    /// @dev #3843 — the standing-intent fill preview, split off
    ///      `RiskPreviewFacet`. `view`.
    function getIntentPreviewFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](1);
        selectors[0] = IntentPreviewFacet.previewIntent.selector; // #625 WI-2b
    }

    /// @dev #4734 — the offer-to-offer match preview, split off
    ///      `OfferMatchFacet`. `view`. Mirrors `DeployDiamond._getMatchPreviewSelectors`.
    function getMatchPreviewFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](1);
        selectors[0] = MatchPreviewFacet.previewMatch.selector;
    }

    /// @dev #3843 — the sale reads, split off `RiskPreviewFacet`. All `view`.
    function getSaleAdmissionFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](5);
        // #1503 PR-E — sale admission classification (live health floor +
        // inherited-risk-terms compatibility), read by LibSaleSolvency.
        selectors[0] = SaleAdmissionFacet.saleAdmission.selector;
        // #1503 item 4 — listing bounds quote (see DeployDiamond).
        selectors[1] = SaleAdmissionFacet.quoteSellerBounds.selector;
        // #2672 — the figures a standing listing recorded.
        selectors[2] = SaleAdmissionFacet.getSaleListingBounds.selector;
        // #4537 — the listing half of the accept preview.
        selectors[3] = SaleAdmissionFacet.previewListedLoan.selector;
        // What the loan's fees become when it is sold.
        selectors[4] = SaleAdmissionFacet.saleFees.selector;
    }

    /// @dev #1212 (E-10 Claim-All) — the single generic batching entry point.
    function getMulticallFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](1);
        selectors[0] = MulticallFacet.multicall.selector;
    }

    function getFeeEntitlementFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](5);
        selectors[0] = FeeEntitlementFacet.chargeFullTariff.selector;
        selectors[1] = FeeEntitlementFacet.quoteCStar.selector;
        selectors[2] = FeeEntitlementFacet.getFeeEntitlement.selector;
        selectors[3] = FeeEntitlementFacet.repriceFeeEntitlementOnExtension.selector;
        selectors[4] = FeeEntitlementFacet.getLoanRewardCapBasis.selector;
    }

    function getAggregatorAdapterFactoryFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](11);
        selectors[0] = AggregatorAdapterFactoryFacet.initializeAdapterImplementation.selector;
        selectors[1] = AggregatorAdapterFactoryFacet.createAggregatorAdapter.selector;
        selectors[2] = AggregatorAdapterFactoryFacet.upgradeAdapterImplementation.selector;
        selectors[3] = AggregatorAdapterFactoryFacet.upgradeAggregatorAdapter.selector;
        selectors[4] = AggregatorAdapterFactoryFacet.setMandatoryAdapterUpgrade.selector;
        selectors[5] = AggregatorAdapterFactoryFacet.setAggregatorHaircutBps.selector;
        selectors[6] = AggregatorAdapterFactoryFacet.aggregatorAdapterTemplate.selector;
        selectors[7] = AggregatorAdapterFactoryFacet.currentAggregatorAdapterVersion.selector;
        selectors[8] = AggregatorAdapterFactoryFacet.mandatoryAggregatorAdapterVersion.selector;
        selectors[9] = AggregatorAdapterFactoryFacet.getAggregatorAdapterVersion.selector;
        selectors[10] = AggregatorAdapterFactoryFacet.isAggregatorAdapter.selector;
    }

    /// @dev Flash lending from Auto-lend slots (#3748).
    /// @dev #4211 — mirrors `DeployDiamond._getVaultRepaySelectors`.
    function getVaultRepayFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](5);
        selectors[0] = VaultRepayFacet.repayLoanFromVault.selector;
        selectors[1] = VaultRepayFacet.repayPartialFromVault.selector;
        selectors[2] = VaultRepayFacet.payRepaymentFromVault.selector;
        selectors[3] = VaultRepayFacet.payPartialFromVault.selector;
        selectors[4] = VaultRepayFacet.repayFromVaultFor.selector; // #4973
    }

    function getVaultAssetRepayFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](4);
        selectors[0] = VaultAssetRepayFacet.repayWithVaultAsset.selector;
        selectors[1] = VaultAssetRepayFacet.payRepaymentFromSale.selector;
        selectors[2] = VaultAssetRepayFacet.payPartialFromSale.selector;
        selectors[3] = VaultAssetRepayFacet.previewRepayWithVaultAsset.selector;
    }

    function getFlashLoanFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](14);
        selectors[0] = FlashLoanFacet.setFlashLendingEnabled.selector;
        selectors[1] = FlashLoanFacet.setFlashFeeBounds.selector;
        selectors[2] = FlashLoanFacet.setFlashMaxSources.selector;
        selectors[3] = FlashLoanFacet.setFlashAssetOff.selector;
        selectors[4] = FlashLoanFacet.getFlashLendingConfig.selector;
        selectors[5] = FlashLoanFacet.isFlashEligible.selector;
        selectors[6] = FlashLoanFacet.setFlashConsent.selector;
        selectors[7] = FlashLoanFacet.flashLoan.selector;
        selectors[8] = FlashLoanFacet.flashContinue.selector;
        selectors[9] = FlashLoanFacet.flashFee.selector;
        selectors[10] = FlashLoanFacet.maxFlashLoan.selector;
        selectors[11] = FlashLoanFacet.getFlashConsent.selector;
        selectors[12] = FlashLoanFacet.getFlashPlatformShare.selector;
        selectors[13] = FlashLoanFacet.getFlashFixedBounds.selector;
    }

    /// #594 — Diamond NFT receiver hooks (gated+pinned, D-6).
    function getReceiverFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](3);
        selectors[0] = ReceiverFacet.onERC721Received.selector;
        selectors[1] = ReceiverFacet.onERC1155Received.selector;
        selectors[2] = ReceiverFacet.onERC1155BatchReceived.selector;
    }

    /// #594 — standalone holder-only consolidation entry points.
    function getConsolidationFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = LibTestConsolidationCut.selectors();
    }

    function getDefaultedFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](4); // Adjust count
        selectors[0] = DefaultedFacet.triggerDefault.selector;
        selectors[1] = DefaultedFacet.isLoanDefaultable.selector;
        selectors[2] = DefaultedFacet.defaultKycAdmission.selector;
        selectors[3] = DefaultedFacet.endFailedSaleRecord.selector;
    }

    function getRiskFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        // `triggerLiquidationSplit` relocated to RiskSplitLiquidationFacet
        // (#66 + #633) — see getRiskSplitLiquidationFacetSelectors — and
        // `triggerLiquidationDiscounted` to RiskDiscountedLiquidationFacet —
        // see getRiskDiscountedLiquidationFacetSelectors.
        selectors = new bytes4[](7);
        selectors[0] = RiskFacet.updateRiskParams.selector;
        selectors[1] = RiskFacet.calculateLTV.selector;
        selectors[2] = RiskFacet.calculateHealthFactor.selector;
        selectors[3] = RiskFacet.isCollateralValueCollapsed.selector;
        selectors[4] = RiskFacet.triggerLiquidation.selector;
        // #394 Lever A — runtime, range-bounded loan-admission HF floor.
        selectors[5] = RiskFacet.setMinHealthFactor.selector;
        selectors[6] = RiskFacet.getMinHealthFactor.selector;
    }

    /// @notice Selectors for `RiskMatchLiquidationFacet` — the
    ///         internal-match liquidation cluster extracted from
    ///         `RiskFacet` (Issue #66) so neither facet exceeds the
    ///         EIP-170 size limit.
    ///           - `triggerInternalMatchLiquidation` — permissionless
    ///             2-loan / 3-loan match. Kill-switch defaults `false`.
    ///           - `requireInternalMatchLeg` — the match's test of one leg.
    function getRiskMatchLiquidationFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](2);
        selectors[0] =
            RiskMatchLiquidationFacet.triggerInternalMatchLiquidation.selector;
        selectors[1] = RiskMatchLiquidationFacet.requireInternalMatchLeg.selector;
    }

    /// @notice Selectors for `RiskSplitLiquidationFacet` — the split-route
    ///         HF liquidator carved out of `RiskFacet` (#66 + #633) so the
    ///         `LibSwap.swapWithSplit` inline lands in fresh headroom rather
    ///         than tipping RiskFacet over the EIP-170 size limit.
    function getRiskSplitLiquidationFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](1);
        selectors[0] =
            RiskSplitLiquidationFacet.triggerLiquidationSplit.selector;
    }

    /// @notice Selectors for `RiskDiscountedLiquidationFacet` — the
    ///         flash-loan / liquidator-buys-at-discount path
    ///         (`docs/DesignsAndPlans/FlashLoanLiquidationPath.md`), moved
    ///         whole off `RiskFacet` for EIP-170 headroom (same selector).
    ///         Caller pays `totalDebt` in principal-asset; protocol seizes
    ///         collateral at a per-tier discount and delivers it to
    ///         `recipient`. Master kill-switch `discountPathEnabled` is off
    ///         by default — the selector is wired but the entry-point
    ///         reverts `DiscountPathDisabled` until governance flips it.
    function getRiskDiscountedLiquidationFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](1);
        selectors[0] =
            RiskDiscountedLiquidationFacet.triggerLiquidationDiscounted.selector;
    }

    /// @dev Selectors for `ProtectedAccountFacet` — protected account mode: settings, allowlist, signers, lock and replacement.
    function getProtectedAccountFacetSelectors() public pure returns (bytes4[] memory selectors) {
        return LibTestProtectedCut.selectors();
    }

    /// @dev Selectors for `VaultPayoutFacet` — the payout queue, the vault credit and the escape route.
    function getVaultPayoutFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](19);
        selectors[0] = VaultPayoutFacet.applyPayoutGate.selector;
        selectors[1] = VaultPayoutFacet.cancelPayout.selector;
        selectors[2] = VaultPayoutFacet.cosignPayout.selector;
        selectors[3] = VaultPayoutFacet.creditOwnerVault.selector;
        selectors[4] = VaultPayoutFacet.escapeWithdraw.selector;
        selectors[5] = VaultPayoutFacet.getPayoutEarmark.selector;
        selectors[6] = VaultPayoutFacet.getPendingPayout.selector;
        selectors[7] = VaultPayoutFacet.getPendingPayoutIds.selector;
        selectors[8] = VaultPayoutFacet.isEscapeOpen.selector;
        selectors[9] = VaultPayoutFacet.releasePayout.selector;
        selectors[10] = VaultPayoutFacet.requestCode.selector;
        // #3173 — when the escape opens under the current pause.
        selectors[11] = VaultPayoutFacet.escapeOpensAt.selector;
        selectors[16] = VaultPayoutFacet.escapePause.selector;
        // #3361 — the global open-payout set, for the keepers.
        selectors[12] = VaultPayoutFacet.getOpenPayoutCount.selector;
        selectors[13] = VaultPayoutFacet.getOpenPayoutIds.selector;
        // Codex #3489 r2 — the release's co-sign rule, per row.
        selectors[14] = VaultPayoutFacet.payoutNeedsCosign.selector;
        // Codex #3489 r12 — whether the release would cancel the row.
        selectors[15] = VaultPayoutFacet.payoutReleaseCancels.selector;
        selectors[17] = VaultPayoutFacet.cosignPayoutFor.selector;
        selectors[18] = VaultPayoutFacet.cancelPayoutFor.selector;
    }

    /// @dev Selectors for `VaultDepositoryFacet` — the depository vault: deposit, withdraw, adopt, disown and the upgrade pin.
    function getVaultDepositoryFacetSelectors() public pure returns (bytes4[] memory selectors) {
        return LibTestVaultBeacon.depositorySelectors();
    }

    /// @dev Selectors for `VaultOutflowFacet` (#3205 part 2).
    function getVaultOutflowFacetSelectors() public pure returns (bytes4[] memory selectors) {
        return LibTestVaultBeacon.outflowSelectors();
    }

    /// @dev Selectors for `OfferBookFacet` (#3242).
    function getOfferBookFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](8);
        selectors[6] = OfferBookFacet.getOfferReadyAt.selector;
        selectors[7] = OfferBookFacet.getSlotReadyAt.selector;
        selectors[0] = OfferBookFacet.openOfferOnBook.selector;
        selectors[1] = OfferBookFacet.requireOfferValueAdmitted.selector;
        selectors[2] = OfferBookFacet.getOfferBookBounds.selector;
        selectors[3] = OfferBookFacet.getMinOfferAmount.selector;
        selectors[4] = OfferBookFacet.requireOfferHolder.selector;
        selectors[5] = OfferBookFacet.recordOffer.selector;
    }

    function getClaimFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        // The claim reads live on ClaimViewFacet ({getClaimViewFacetSelectors}).
        selectors = new bytes4[](12);
        selectors[0] = ClaimFacet.claimAsLender.selector;
        selectors[1] = ClaimFacet.claimAsBorrower.selector;
        selectors[2] = ClaimFacet.claimAsLenderWithRetry.selector;
        selectors[3] = ClaimFacet.claimHeldForLender.selector; // #3629
        selectors[4] = ClaimFacet.claimHeldForBorrower.selector; // #3629
        // #4736 — a side's collection run by another, into the holder's vault.
        selectors[5] = ClaimFacet.setClaimRunEnabled.selector;
        selectors[6] = ClaimFacet.claimRunEnabled.selector;
        selectors[7] = ClaimFacet.setClaimRunConsent.selector;
        selectors[8] = ClaimFacet.getClaimRunConsent.selector;
        selectors[9] = ClaimFacet.runClaim.selector;
        selectors[10] = ClaimFacet.runSignedClaim.selector; // #4973
        // The lender position's close once its last part is out. Self-only.
        selectors[11] = ClaimFacet.closeLenderSideIfDone.selector;
        return selectors;
    }

    /// @notice The claim reads, split off ClaimFacet; mirrors
    ///         `DeployDiamond._getClaimViewSelectors`.
    function getClaimViewFacetSelectors() public pure returns (bytes4[] memory) {
        return LibTestClaimViewCut.selectors();
    }

    function getAddCollateralFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](5);
        selectors[0] = AddCollateralFacet.addCollateral.selector;
        selectors[1] = AddCollateralFacet.addCollateralFromVault.selector; // #4211
        selectors[2] = AddCollateralFacet.addBasketCollateral.selector;
        selectors[3] = AddCollateralFacet.addBasketCollateralFromVault.selector;
        selectors[4] = AddCollateralFacet.addCollateralFromVaultFor.selector; // #4973
        return selectors;
    }

    function getDiamondLoupeFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](5);
        selectors[0] = bytes4(keccak256("facets()"));
        selectors[1] = bytes4(keccak256("facetFunctionSelectors(address)"));
        selectors[2] = bytes4(keccak256("facetAddresses()"));
        selectors[3] = bytes4(keccak256("facetAddress(bytes4)"));
        selectors[4] = bytes4(keccak256("supportsInterface(bytes4)"));
        return selectors;
    }

    function getOwnershipFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](2);
        selectors[0] = OwnershipFacet.transferOwnership.selector;
        selectors[1] = OwnershipFacet.owner.selector;
        return selectors;
    }

    function getTreasuryFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](55);
        selectors[0] = TreasuryFacet.claimTreasuryFees.selector;
        selectors[1] = TreasuryFacet.getTreasuryBalance.selector;
        selectors[2] = TreasuryFacet.mintVPFI.selector;
        selectors[3] = TreasuryFacet.convertTreasuryAsset.selector;
        // T-087 Sub 3.A — buyback remittance + admin + reads.
        selectors[4] = TreasuryFacet.remitBuyback.selector;
        selectors[5] = TreasuryFacet.absorbRemittance.selector;
        selectors[6] = TreasuryFacet.creditBuybackBudget.selector;
        selectors[7] = TreasuryFacet.setBuybackAllowedToken.selector;
        selectors[8] = TreasuryFacet.setBuybackNoConvert.selector;
        selectors[9] = TreasuryFacet.setBuybackDestToken.selector;
        selectors[10] = TreasuryFacet.setBuybackRemittanceReceiver.selector;
        selectors[11] = TreasuryFacet.setCrossChainMessenger.selector;
        selectors[12] = TreasuryFacet.getBuybackBudget.selector;
        selectors[13] = TreasuryFacet.getBaseBuybackBudget.selector;
        selectors[14] = TreasuryFacet.getBuybackDestToken.selector;
        selectors[15] = TreasuryFacet.isBuybackAllowedToken.selector;
        selectors[16] = TreasuryFacet.isBuybackNoConvert.selector;
        selectors[17] = TreasuryFacet.getCrossChainMessenger.selector;
        selectors[18] = TreasuryFacet.getBuybackRemittanceReceiver.selector;
        // T-087 Sub 3.B — buyback intent ledger.
        selectors[19] = TreasuryFacet.commitBuybackIntent.selector;
        selectors[20] = TreasuryFacet.expireBuybackIntent.selector;
        selectors[21] = TreasuryFacet.getBuybackOrder.selector;
        selectors[22] = TreasuryFacet.getOrderHashKind.selector;
        // #687-C: getStakingPoolBuybackBudget removed; slot 23 reused by the
        // former tail entry (was selectors[56]) to keep the array hole-free.
        selectors[23] = TreasuryFacet.getKeeperRewardTwapMaxAgeSec.selector;
        selectors[24] = TreasuryFacet.setBuybackMaxTranche.selector;
        selectors[25] = TreasuryFacet.getBuybackMaxTranche.selector;
        // T-087 Sub 3.C — validated buyback commit + TWAP config.
        selectors[26] = TreasuryFacet.commitBuybackIntentValidated.selector;
        selectors[27] = TreasuryFacet.canonicalBuybackExtension.selector;
        selectors[28] = TreasuryFacet.setBuybackTwapMaxWindowSec.selector;
        selectors[29] = TreasuryFacet.getBuybackTwapMaxWindowSec.selector;
        selectors[30] = TreasuryFacet.isBuybackValidated.selector;
        selectors[31] = TreasuryFacet.getBuybackConsumedSoFar.selector;
        // T-087 Sub 3 add-on #472 — priority router config.
        selectors[32] = TreasuryFacet.setRewardEmissionsTopUpTarget.selector;
        selectors[33] = TreasuryFacet.getRewardEmissionsTopUpTarget.selector;
        selectors[34] = TreasuryFacet.getRewardEmissionsBudget.selector;
        selectors[35] = TreasuryFacet.setKeeperRewardTopUpTarget.selector;
        selectors[36] = TreasuryFacet.getKeeperRewardTopUpTarget.selector;
        selectors[37] = TreasuryFacet.getKeeperRewardBudget.selector;
        // T-087 Sub 3 add-on #474 — keeper VPFI rewards config.
        selectors[38] = TreasuryFacet.setKeeperRewardMultBps.selector;
        selectors[39] = TreasuryFacet.getKeeperRewardMultBps.selector;
        selectors[40] = TreasuryFacet.setKeeperRewardCashOutSpreadBps.selector;
        selectors[41] = TreasuryFacet.getKeeperRewardCashOutSpreadBps.selector;
        selectors[42] = TreasuryFacet.setKeeperRewardEnabled.selector;
        selectors[43] = TreasuryFacet.getKeeperRewardEnabled.selector;
        selectors[44] = TreasuryFacet.setKeeperRewardTwapMaxAgeSec.selector;
        selectors[45] = TreasuryFacet.getBuybackTopUpHeadroom.selector; // #908
        selectors[46] = TreasuryFacet.setTreasuryConvertMaxTranche.selector; // #3414
        selectors[47] = TreasuryFacet.getTreasuryConvertMaxTranche.selector; // #3414
        selectors[48] = TreasuryFacet.setKeeperRewardMaxTipWei.selector; // #4350
        selectors[49] = TreasuryFacet.getKeeperRewardMaxTipWei.selector; // #4350
        selectors[50] = TreasuryFacet.setKeeperRewardMaxPerCallVpfi.selector; // #4350
        selectors[51] = TreasuryFacet.getKeeperRewardMaxPerCallVpfi.selector; // #4350
        // #687-C: former selectors[56] getKeeperRewardTwapMaxAgeSec relocated to [23].
        selectors[52] = TreasuryFacet.setTreasuryConvertTargets.selector;
        selectors[53] = TreasuryFacet.setTreasuryConvertThresholds.selector;
        selectors[54] = TreasuryFacet.getTreasuryConvertConfig.selector;
        return selectors;
    }

    function getPayrollFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](8);
        selectors[0] = PayrollFacet.createPayrollStream.selector;
        selectors[1] = PayrollFacet.fundPayrollStream.selector;
        selectors[2] = PayrollFacet.setPayrollRate.selector;
        selectors[3] = PayrollFacet.setPayrollStreamPaused.selector;
        selectors[4] = PayrollFacet.withdrawSalary.selector;
        selectors[5] = PayrollFacet.getPayrollStream.selector;
        selectors[6] = PayrollFacet.getWithdrawableSalary.selector;
        selectors[7] = PayrollFacet.getPayrollStreamCount.selector;
        return selectors;
    }

    function getEarlyWithdrawalFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](1);
        // #1810 / #3412 — the one quote-bound listing entry.
        selectors[0] = EarlyWithdrawalFacet.createLoanSaleOffer.selector;
        return selectors;
    }

    /// @dev #3902 — the listed sale's settlement, split off EarlyWithdrawalFacet.
    function getEarlyWithdrawalSettleFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        return LibTestSplit3902Cut.earlyWithdrawalSettleSelectors();
    }

    /// @dev #1780 — the direct lender-exit route's own facet surface.
    function getEarlyWithdrawalDirectFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](4);
        // #1922 / #3412 — the one bound direct-sale entry.
        selectors[0] = EarlyWithdrawalDirectFacet.sellLoanViaBuyOffer.selector;
        // #3761 — its admission as a preview and its revert form.
        selectors[1] = EarlyWithdrawalDirectFacet.previewDirectSale.selector;
        selectors[2] = EarlyWithdrawalDirectFacet.requireDirectSaleAdmissible.selector;
        selectors[3] = EarlyWithdrawalDirectFacet.sellLoanViaBuyOfferFor.selector; // #3760
        return selectors;
    }

    function getPartialWithdrawalFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](3);
        selectors[0] = PartialWithdrawalFacet.partialWithdrawCollateral.selector;
        selectors[1] = PartialWithdrawalFacet.calculateMaxWithdrawable.selector;
        selectors[2] = PartialWithdrawalFacet.withdrawBasketCollateral.selector;
        return selectors;
    }

    function getPrecloseFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](2);
        selectors[0] = PrecloseFacet.precloseDirect.selector;
        selectors[1] = PrecloseFacet.transferObligationViaOffer.selector;
        return selectors;
    }

    /// @notice #3410 — the offset route, split out of PrecloseFacet.
    function getPrecloseOffsetFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](2);
        selectors[0] = PrecloseOffsetFacet.offsetWithNewOffer.selector;
        // Cross-facet entry consumed by OfferFacet._acceptOffer's auto-link.
        selectors[1] = PrecloseOffsetFacet.completeOffsetInternal.selector;
        return selectors;
    }

    function getRefinanceFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](4);
        // T-092-H (#549) — atomic accept-and-refinance internal
        // entries; cut so the diamond fallback can route the
        // OfferAcceptFacet / OfferMatchFacet cross-facet calls.
        // #2349 — lender-accept and matcher-fill routes are separate.
        // #3042 — the only completions (`refinanceLoan` is retired).
        selectors[0] = RefinanceFacet.refinanceLoanFromAccept.selector;
        selectors[1] = RefinanceFacet.refinanceLoanFromMatch.selector;
        // #2407 — the refinance-request record's view.
        selectors[2] = RefinanceFacet.getRefinanceRequest.selector;
        selectors[3] = RefinanceFacet.checkRefinanceRequest.selector;
        return selectors;
    }

    function getAccessControlFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](16);
        selectors[0] = AccessControlFacet.initializeAccessControl.selector;
        selectors[1] = AccessControlFacet.grantRole.selector;
        selectors[2] = AccessControlFacet.revokeRole.selector;
        selectors[3] = AccessControlFacet.renounceRole.selector;
        selectors[4] = AccessControlFacet.hasRole.selector;
        selectors[5] = AccessControlFacet.getRoleAdmin.selector;
        selectors[6] = AccessControlFacet.DEFAULT_ADMIN_ROLE.selector;
        selectors[7] = AccessControlFacet.ADMIN_ROLE.selector;
        selectors[8] = AccessControlFacet.PAUSER_ROLE.selector;
        selectors[9] = AccessControlFacet.KYC_ADMIN_ROLE.selector;
        selectors[10] = AccessControlFacet.RISK_ADMIN_ROLE.selector;
        selectors[11] = AccessControlFacet.emergencyRevokeRole.selector;
        selectors[12] = AccessControlFacet.transferAdmin.selector;
        selectors[13] = AccessControlFacet.VAULT_ADMIN_ROLE.selector;
        selectors[14] = AccessControlFacet.EMERGENCY_REVOKER_ROLE.selector;
        selectors[15] = AccessControlFacet.roleEpoch.selector;
        return selectors;
    }

    function getMetricsFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](49);
        selectors[0] = MetricsFacet.getProtocolTVL.selector;
        selectors[1] = MetricsFacet.getProtocolStats.selector;
        selectors[2] = MetricsFacet.getUserCount.selector;
        selectors[3] = MetricsFacet.getActiveLoansCount.selector;
        selectors[4] = MetricsFacet.getActiveOffersCount.selector;
        selectors[5] = MetricsFacet.getLifetimeLendingTotals.selector; // #1832 (replaces the retired full-scan getTotalInterestEarnedNumeraire)
        selectors[6] = MetricsFacet.getTreasuryMetrics.selector;
        // Legacy overload — disambiguated by full signature now that
        // the per-asset overload (added in §A.2) shares the name.
        selectors[7] = bytes4(keccak256("getRevenueStats(uint256)"));
        selectors[8] = MetricsFacet.getActiveLoansPaginated.selector;
        selectors[9] = MetricsFacet.getActiveOffersByAsset.selector;
        selectors[10] = MetricsFacet.getLoanSummary.selector;
        selectors[11] = MetricsFacet.getVaultStats.selector;
        selectors[12] = MetricsFacet.getNFTRentalDetails.selector;
        selectors[13] = MetricsFacet.getTotalNFTsInVaultByCollection.selector;
        selectors[14] = MetricsFacet.getUserSummary.selector;
        selectors[15] = MetricsFacet.getUserActiveLoans.selector;
        selectors[16] = MetricsFacet.getUserActiveOffers.selector;
        selectors[17] = MetricsFacet.getUserNFTsInVault.selector;
        selectors[18] = MetricsFacet.getProtocolHealth.selector;
        selectors[19] = MetricsFacet.getBlockTimestamp.selector;
        // Reverse-index enumeration (no event-scan dependency)
        selectors[20] = MetricsFacet.getGlobalCounts.selector;
        selectors[21] = MetricsFacet.getUserLoanCount.selector;
        selectors[22] = MetricsFacet.getUserOfferCount.selector;
        selectors[23] = MetricsFacet.isOfferCancelled.selector;
        selectors[24] = MetricsFacet.getUserLoansPaginated.selector;
        selectors[25] = MetricsFacet.getUserOffersPaginated.selector;
        selectors[26] = MetricsFacet.getUserLoansByStatusPaginated.selector;
        selectors[27] = MetricsFacet.getUserOffersByStatePaginated.selector;
        selectors[28] = MetricsFacet.getAllLoansPaginated.selector;
        selectors[29] = MetricsFacet.getAllOffersPaginated.selector;
        selectors[30] = MetricsFacet.getLoansByStatusPaginated.selector;
        selectors[31] = MetricsFacet.getOffersByStatePaginated.selector;
        // Range Orders Phase 1 follow-ups: asset-agnostic active-offer
        // pagination (consumed by the keeper-bot matching detector).
        selectors[32] = MetricsFacet.getActiveOffersPaginated.selector;
        selectors[33] = MetricsFacet.getLifetimeLendingAssets.selector; // #1832
        // AnalyticalGettersDesign §3.2 — rolling-window per-asset
        // treasury accrual. Overloaded with the legacy
        // `getRevenueStats(uint256)` (index 7); selector is computed
        // from its full signature since `.selector` is ambiguous on
        // overloads.
        selectors[34] = bytes4(keccak256("getRevenueStats(address,uint16)"));
        selectors[35] = MetricsFacet.getActiveOffersByAssetPair.selector;
        selectors[36] = MetricsFacet.getUserAllOffersWithDetails.selector;
        selectors[37] = MetricsFacet.getActiveOffersByAssetPairRanked.selector;
        // PR3 of internal-match work — paginated active-loan view
        // filtered by current LTV. Internal-match bots discover
        // candidates per block via this. Returns empty while
        // `internalMatchEnabled == false`.
        selectors[38] = MetricsFacet.getMatchEligibleLoans.selector;
        // #407 (2026-06-12) — Vault encumbrance views.
        selectors[39] = MetricsFacet.getLoanCollateralLien.selector;
        selectors[40] = MetricsFacet.getOfferPrincipalLien.selector;
        selectors[41] = MetricsFacet.getEncumbered.selector;
        selectors[42] = MetricsFacet.getFreeBalance.selector;
        // #396 v0.6 — open-offer position enumeration (reverse-map keyed).
        // Used by SignedOfferMatcherTest to assert a consumed transient
        // lender slice is de-listed. Already cut in DeployDiamond.s.sol.
        selectors[43] = MetricsFacet.getUserPositionOffers.selector;
        // #769 — paginated position views (exercised by MetricsPositionPaginatedTest).
        selectors[44] = MetricsFacet.getUserPositionLoansPaginated.selector;
        selectors[45] = MetricsFacet.getUserPositionOffersPaginated.selector;
        selectors[46] = MetricsFacet.getOfferState.selector; // #955 (#921 item 4)
        // #1503 item 25 — routed in DeployDiamond since #769; the test diamond
        // lagged, surfacing when the item-25 rekey test read the buyer's
        // position through it.
        selectors[47] = MetricsFacet.getUserPositionLoans.selector;
        selectors[48] = MetricsFacet.isSaleVehicleLoan.selector; // #1503 item 26
        return selectors;
    }

    /// AnalyticalGettersDesign §3.1 — per-user dashboard surface.
    function getMetricsDashboardFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](12);
        selectors[0] = MetricsDashboardFacet.getUserDashboardSnapshot.selector;
        selectors[1] = MetricsDashboardFacet.getUserDashboardLoans.selector;
        selectors[2] = MetricsDashboardFacet.getUserDashboardOffers.selector;
        selectors[3] = MetricsDashboardFacet.getUserDashboardClaimables.selector;
        selectors[4] = MetricsDashboardFacet.getUserDashboardLoansBothSides.selector;
        // `MAX_PAGE_LIMIT` is a `public constant`; its auto-getter has
        // no type-level `.selector`, so the signature is hashed directly.
        selectors[5] = bytes4(keccak256("MAX_PAGE_LIMIT()"));
        // #1025 — bulk wallet-dashboard batch-by-id views + their public cap.
        selectors[6] = MetricsDashboardFacet.getOffersWithState.selector;
        selectors[7] = MetricsDashboardFacet.getLoansBatch.selector;
        selectors[8] = bytes4(keccak256("MAX_BATCH_IDS()"));
        selectors[9] = MetricsDashboardFacet.getClaimPendingBatch.selector;
        selectors[10] = MetricsDashboardFacet.countUserDashboardPositions.selector;
        selectors[11] = MetricsDashboardFacet.countUserDashboardOffers.selector;
        return selectors;
    }

    // forge-lint: disable-next-line(mixed-case-function)
    function getVPFITokenFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](9);
        selectors[0] = VPFITokenFacet.setVPFIToken.selector;
        selectors[1] = VPFITokenFacet.getVPFIToken.selector;
        selectors[2] = VPFITokenFacet.getVPFITotalSupply.selector;
        selectors[3] = VPFITokenFacet.getVPFICap.selector;
        selectors[4] = VPFITokenFacet.getVPFICapHeadroom.selector;
        selectors[5] = VPFITokenFacet.getVPFIMinter.selector;
        selectors[6] = VPFITokenFacet.getVPFIBalanceOf.selector;
        selectors[7] = VPFITokenFacet.setCanonicalVPFIChain.selector;
        selectors[8] = VPFITokenFacet.isCanonicalVpfiChain.selector;
        return selectors;
    }

    // forge-lint: disable-next-line(mixed-case-function)
    function getVPFIDiscountFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        // Mirror of DeployDiamond's `_getVpfiDiscountSelectors`.
        selectors = new bytes4[](12);
        selectors[0] = VPFIDiscountFacet.depositVPFIToVault.selector;
        selectors[1] = VPFIDiscountFacet.setVPFIDiscountConsent.selector;
        selectors[2] = VPFIDiscountFacet.getVPFIDiscountConsent.selector;
        selectors[3] = VPFIDiscountFacet.getVPFIDiscountTier.selector;
        selectors[4] = VPFIDiscountFacet.withdrawVPFIFromVault.selector;
        selectors[5] = VPFIDiscountFacet.depositVPFIToVaultWithPermit.selector;
        selectors[6] = VPFIDiscountFacet.getEffectiveDiscount.selector;
        selectors[7] = VPFIDiscountFacet.pokeMyTier.selector;
        selectors[8] = VPFIDiscountFacet.getTrackedVPFIBalance.selector;
        selectors[9] = VPFIDiscountFacet.getTrackedVPFIDiscountTier.selector;
        selectors[10] = VPFIDiscountFacet.resolveLenderYieldFeeFor.selector;
        selectors[11] = VPFIDiscountFacet.getTwaConfig.selector;
        return selectors;
    }

    /// T-087 Sub 1.B — single-home accumulator facet (ring-buffer math +
    /// lifecycle bookkeeping). `syncTierRecord` and `effectiveTierAndBps`
    /// are gated to `msg.sender == address(this)`; {LibTierRecord} and
    /// {LibVPFIDiscount} reach them via cross-facet calls.
    function getVpfiDiscountAccumulatorFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](7);
        selectors[0] = VPFIDiscountAccumulatorFacet.syncTierRecord.selector;
        selectors[1] = VPFIDiscountAccumulatorFacet.effectiveTierAndBps.selector;
        // T-087 Sub 2.A — projected tier-expiry view.
        selectors[2] = VPFIDiscountAccumulatorFacet.getTierExpirySec.selector;
        // #3459 — the rule-by-rule tier explanation (public read).
        selectors[3] = VPFIDiscountAccumulatorFacet.explainTier.selector;
        // #3562 — the lender entry standing.
        selectors[4] = VPFIDiscountAccumulatorFacet.stampLenderEntry.selector;
        selectors[5] = VPFIDiscountAccumulatorFacet.lenderHoldDiscountBps.selector;
        selectors[6] = VPFIDiscountAccumulatorFacet.lenderHoldDiscountView.selector;
        return selectors;
    }

    /// T-087 Sub 2.C — mirror-side tier-push receiver facet.
    function getMirrorTierReceiverFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](4);
        selectors[0] = MirrorTierReceiverFacet.onTierUpdateReceived.selector;
        selectors[1] = MirrorTierReceiverFacet.onVersionBumpedReceived.selector;
        selectors[2] = MirrorTierReceiverFacet.getUserTierCache.selector;
        selectors[3] = MirrorTierReceiverFacet.getCurrentTierTableVersion.selector;
        return selectors;
    }

    /// T-087 Sub 2.D — protocol broadcast orchestrator.
    function getProtocolBroadcastFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](11);
        selectors[0] = ProtocolBroadcastFacet.protocolBroadcastTierUpdate.selector;
        selectors[1] = ProtocolBroadcastFacet.topUpBroadcastBudget.selector;
        selectors[2] = ProtocolBroadcastFacet.withdrawBudget.selector;
        selectors[3] = ProtocolBroadcastFacet.getProtocolBroadcastBudget.selector;
        selectors[4] = ProtocolBroadcastFacet.getUserTierPushNonce.selector;
        selectors[5] = ProtocolBroadcastFacet.deliverTierPush.selector;
        selectors[6] = ProtocolBroadcastFacet.getTierPushStatus.selector;
        // #1277: getTierPushSpacingSec / setTierPushSpacingSec removed with
        // the spacing window (the budget pays only lowers, never a raise).
        selectors[7] = ProtocolBroadcastFacet.flushTierPushes.selector;
        selectors[8] = ProtocolBroadcastFacet.broadcastTierTableVersionTo.selector;
        selectors[9] = ProtocolBroadcastFacet.quoteBroadcastTierTableVersionTo.selector;
        selectors[10] = ProtocolBroadcastFacet.getTierTableVersion.selector;
        return selectors;
    }

    // #687-B: getStakingRewardsFacetSelectors removed with the 5% VPFI staking yield.

    function getConfigFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](72);
        selectors[0] = ConfigFacet.setMaxLiquidationSlippageBps.selector;
        selectors[1] = ConfigFacet.setRiskConfig.selector;
        // #687-B: setStakingApr (was [3]) / getStakingAprBps (was [9]) removed
        // with the 5% staking yield; the two tail entries fill the holes so the
        // fixed-size set stays complete.
        selectors[2] = ConfigFacet.setMirrorTierMaxAgeSec.selector;
        selectors[3] = ConfigFacet.getFeesConfig.selector;
        selectors[4] = ConfigFacet.getLiquidationConfig.selector;
        selectors[5] = ConfigFacet.getRiskConfig.selector;
        selectors[6] = ConfigFacet.setTwaMinStakedDays.selector;
        selectors[7] = ConfigFacet.getVpfiTierThresholds.selector;
        selectors[8] = ConfigFacet.getVpfiTierDiscountBps.selector;
        selectors[9] = ConfigFacet.getProtocolConfigBundle.selector;
        selectors[10] = ConfigFacet.getFallbackSplit.selector;
        selectors[11] = ConfigFacet.getProtocolConstants.selector;
        // #3722 — the matcher's rate setter moved to FeeLevelsFacet; the
        // last entry fills its slot.
        selectors[12] = ConfigFacet.getMinTermsAgeSec.selector;
        // Phase 1 follow-up — auto-pause window duration setter.
        selectors[13] = ConfigFacet.setAutoPauseDurationSeconds.selector;
        // Findings 00025 — governance-tunable max loan duration.
        selectors[14] = ConfigFacet.setMaxOfferDurationDays.selector;
        // T-032 — notification fee knob + bundled frontend-facing getter.
        // The protocol's reference currency is the price guard's numeraire
        // (#3272 part 2).
        selectors[15] = ConfigFacet.getNotificationFeeConfig.selector;
        // T-044 — admin-configurable loan-default grace schedule.
        selectors[16] = ConfigFacet.setGraceBuckets.selector;
        selectors[17] = ConfigFacet.clearGraceBuckets.selector;
        selectors[18] = ConfigFacet.getGraceBuckets.selector;
        selectors[19] = ConfigFacet.getEffectiveGraceSeconds.selector;
        selectors[20] = ConfigFacet.getGraceSlotBounds.selector;
        // T-034 / T-048 numeraire / PAD / periodic-interest knobs were
        // carved out into `NumeraireConfigFacet` (#394 Codex #647) — see
        // `getNumeraireConfigFacetSelectors()`.
        // Single-field fee getters added for the protocol-console knob
        // schema (per-knob single-value getters; tuple-returning
        // getFeesConfig doesn't fit the schema).
        selectors[21] = ConfigFacet.getTreasuryFeeBps.selector;
        selectors[22] = ConfigFacet.getLoanInitiationFeeBps.selector;
        selectors[23] = ConfigFacet.getLifMatcherFeeBps.selector;
        // #2812: the range master flags (their setters, getters and
        // getMasterFlags) were retired; their six slots are reused by the
        // former tail entries (83..88) so the array stays hole-free.
        // #1353 (M2 PR-5c) — loan-side reward-cap haircut knob.
        selectors[24] = ConfigFacet.setUserSideShareCapBps.selector;
        selectors[25] = ConfigFacet.setRewardHaircutBps.selector;
        // The matching kill-switch.
        selectors[26] = ConfigFacet.setPartialFillEnabled.selector;
        // #1347 (M2 PR-5a/5b) — Full VPFI tariff knobs.
        selectors[27] = ConfigFacet.getFeeEntitlementConfig.selector;
        selectors[28] = ConfigFacet.setFeeEntitlementEnabled.selector;
        selectors[29] = ConfigFacet.setTariffKPerLifYear.selector;
        // The matching kill-switch's single-field getter.
        selectors[30] = ConfigFacet.getPartialFillEnabled.selector;
        // Depth-tiered LTV (Piece B) — governance setters + the
        // liquidity-confidence relay write + getters / bundle.
        selectors[31] = ConfigFacet.setDepthTieredLtvEnabled.selector;
        selectors[32] = ConfigFacet.setLiquiditySlippageBps.selector;
        selectors[33] = ConfigFacet.setTwapGuard.selector;
        selectors[34] = ConfigFacet.setLiquidityTierSizes.selector;
        selectors[35] = ConfigFacet.getRecycledCreditedByDay.selector;
        selectors[36] = ConfigFacet.setPaaAssets.selector;
        selectors[37] = ConfigFacet.setMinTermsAgeSec.selector; // #4083: was setKeeperTier
        selectors[38] = ConfigFacet.getDepthTieredLtvEnabled.selector;
        selectors[39] = ConfigFacet.getPaaAssets.selector;
        selectors[40] = ConfigFacet.getLateFeeSchedule.selector; // #4083: was getKeeperTier
        selectors[41] = ConfigFacet.getDepthTierConfigBundle.selector;
        // RL-3 (#1305) — reward claim-horizon knob.
        selectors[42] = ConfigFacet.setRewardClaimHorizonDays.selector;
        selectors[43] = ConfigFacet.getRewardClaimHorizonDays.selector;
        // RL-4 (#1306) — recycled-stream allocation register.
        selectors[44] = ConfigFacet.setRecycleRegisterKeeperBps.selector;
        // FlashLoanLiquidationPath.md — per-tier liquidator-discount
        // governance setters (master kill-switch +
        // atomic per-tier values + bundle view). All ADMIN_ROLE-
        // gated (TimelockController post-handover); the kill-switch
        // defaults `false` so a fresh deploy ships with the discount
        // path inert.
        selectors[45] = ConfigFacet.setDiscountPathEnabled.selector;
        selectors[46] = ConfigFacet.setTierLiqDiscountBps.selector;
        selectors[47] = ConfigFacet.getTierLiqDiscountBps.selector;
        // #3242 — the per-wallet open-offer cap.
        selectors[48] = ConfigFacet.setMaxOpenOffersPerWallet.selector;
        selectors[49] = ConfigFacet.getMaxOpenOffersPerWallet.selector;
        // PR3 of internal-match work — kill-switch + tunables setter
        // + bundle view for the internal-liquidation match path.
        selectors[50] = ConfigFacet.setInternalMatchEnabled.selector;
        selectors[51] = ConfigFacet.getInternalMatchConfigBundle.selector;
        // The treasury-conversion settings are on TreasuryFacet (#5058).
        selectors[52] = ConfigFacet.getGraceSchedule.selector;
        selectors[53] = ConfigFacet.getOpeningGrace.selector;
        selectors[54] = ConfigFacet.getRecycleBucket.selector;
        // RL-4 (#1306) — recycled-stream allocation register (read side).
        selectors[55] = ConfigFacet.getRecycleRegisterState.selector;
        // T-086 step 6 — prepay-listing safety buffer setter.
        selectors[56] = ConfigFacet.setPrepayListingBufferBps.selector;
        // T-086 step 6 — prepay-listing master kill-switch setter.
        selectors[57] = ConfigFacet.setPrepayListingEnabled.selector;
        // T-086 Round-7 (#355) — Dutch B-cond-3b safe-margin + auto-list
        // default conduit-key setters.
        selectors[58] = ConfigFacet.setPrepayListingDutchGraceMarginSec.selector;
        selectors[59] = ConfigFacet.setPrepayListingAutoListConduitKey.selector;
        // T-090 — Borrower-initiated swap-to-repay slippage cap.
        selectors[60] = ConfigFacet.setMaxSwapToRepaySlippageBps.selector;
        selectors[61] = ConfigFacet.getMaxSwapToRepaySlippageBps.selector;
        // T-087 Sub 1.A — ring-buffer TWA + mirror-cache knob setters.
        selectors[62] = ConfigFacet.setTwaRecentDays.selector;
        selectors[63] = ConfigFacet.setTwaWindowDays.selector;
        selectors[64] = ConfigFacet.setTwaRecentWeight.selector;
        // #687-B: former [71] setTwaMinStakedDays + [72] setMirrorTierMaxAgeSec
        // relocated into the slots freed by the removed staking selectors.
        // #671 — progressive risk-access gate master kill-switch + view, so
        // the test diamond routes `setRiskAccessGateEnabled` /
        // `getRiskAccessGateEnabled` (the create-gate integration + admin-only
        // access-control tests in RiskAccessFacetTest exercise these).
        selectors[65] = ConfigFacet.setRiskAccessGateEnabled.selector;
        selectors[66] = ConfigFacet.getRiskAccessGateEnabled.selector;
        // #956 (#921 item 5) — per-asset min-partial floor setter + RiskParams view.
        selectors[67] = ConfigFacet.setAssetMinPartialBps.selector;
        selectors[68] = ConfigFacet.getAssetRiskParams.selector;
        // #1222 (Phase A1a) — VPFI recycling governor knobs.
        selectors[69] = ConfigFacet.setRecycleMarginBps.selector;
        selectors[70] = ConfigFacet.getRecycleCreditedCumulative.selector; // #1956: moved here from 89 when the ETH·day setter retired
        selectors[71] = ConfigFacet.getRecycleConfig.selector;
        // Governor PR-3a (#1217) — recycle-bucket transparency reads.
        // #1222 (M3 B1) — cross-chain recycled ledger transparency reads.
        // #1222 M3 B3 — `getChainRecycledLedger` /
        // `getChainDailyRecycledCredit` MOVED to RewardAggregatorFacet
        // (ConfigFacet hit the EIP-170 ceiling), shrinking this list by two.
        return selectors;
    }

    /// T-034 / T-048 numeraire / PAD / periodic-interest config surface.
    /// Carved into its own `NumeraireConfigFacet` (#394 Codex #647) to
    /// keep `ConfigFacet` under EIP-170. Mirrors DeployDiamond's
    /// `_getNumeraireConfigSelectors()`.
    function getNumeraireConfigFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        // Mirrors `_getNumeraireConfigSelectors` in DeployDiamond. #3272 part 2
        // removed numeraire switching and the PAD surface.
        selectors = new bytes4[](10);
        selectors[0] = NumeraireConfigFacet.setMinPrincipalForFinerCadence.selector;
        selectors[1] = NumeraireConfigFacet.setPreNotifyDays.selector;
        selectors[2] = NumeraireConfigFacet.setPeriodicInterestEnabled.selector;
        selectors[3] = NumeraireConfigFacet.getPeriodicInterestConfig.selector;
        selectors[4] = NumeraireConfigFacet.getNumeraireSymbol.selector;
        selectors[5] = NumeraireConfigFacet.getMinPrincipalForFinerCadence.selector;
        selectors[6] = NumeraireConfigFacet.getPreNotifyDays.selector;
        selectors[7] = NumeraireConfigFacet.getPeriodicInterestEnabled.selector;
        selectors[8] = NumeraireConfigFacet.setMinOfferValueNumeraire.selector;
        selectors[9] = NumeraireConfigFacet.getMinOfferValueNumeraire.selector;
        return selectors;
    }

    /// T-090 v1.1 (#389) — intent-based swap-to-repay config surface.
    /// Carved into its own `IntentConfigFacet` after the 8 v1.1
    /// setter/getter pairs pushed `ConfigFacet` over EIP-170
    /// (round-2 PR #420 CI block).
    function getIntentConfigFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](12);
        selectors[0] = IntentConfigFacet.setIntentSwapToRepayEnabled.selector;
        selectors[1] = IntentConfigFacet.setIntentMinCommitHF.selector;
        selectors[2] = IntentConfigFacet.setIntentMinOutputBufferBps.selector;
        selectors[3] = IntentConfigFacet.setIntentAuctionSecondsBounds.selector;
        selectors[4] = IntentConfigFacet.setIntentCancelGraceSeconds.selector;
        selectors[5] = IntentConfigFacet.setFusionLimitOrderProtocol.selector;
        selectors[6] = IntentConfigFacet.getIntentSwapToRepayEnabled.selector;
        selectors[7] = IntentConfigFacet.getIntentMinCommitHF.selector;
        selectors[8] = IntentConfigFacet.getIntentMinOutputBufferBps.selector;
        selectors[9] = IntentConfigFacet.getIntentAuctionSecondsBounds.selector;
        selectors[10] = IntentConfigFacet.getIntentCancelGraceSeconds.selector;
        selectors[11] = IntentConfigFacet.getFusionLimitOrderProtocol.selector;
    }

    function getInteractionRewardsFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        // #1306 follow-up — the read-only view/getter selectors (incl. the
        // RL-3 reads getRewardEntryExpiry + getUserRewardEntryIds) moved to
        // {InteractionRewardsLensFacet}. This facet keeps the mutating surface
        // + the RL-3 (#1305) claim-horizon sweep.
        // #1351 slice 2c — the two CLAIM entry points moved to
        // {RewardClaimFacet} (EIP-170).
        selectors = new bytes4[](11); // #2489 r16 +compactRewardEntryIndex
        selectors[0] = InteractionRewardsFacet.setInteractionLaunchTimestamp.selector;
        selectors[1] = InteractionRewardsFacet.setInteractionCapVpfiPerEth.selector;
        selectors[2] = InteractionRewardsFacet.sweepForfeitedInteractionRewards.selector;
        // #969 / S5 — diamond-internal reward-lifecycle hooks for PrecloseFacet.
        selectors[3] = InteractionRewardsFacet.precloseRewardClose.selector;
        selectors[4] = InteractionRewardsFacet.precloseRewardTransferObligation.selector;
        // #1067 / S13 Part 2 — diamond-internal terminal reward-close hooks
        // (self-only; fired best-effort by the terminal facets).
        selectors[5] = InteractionRewardsFacet.liquidationRewardClose.selector;
        selectors[6] = InteractionRewardsFacet.terminalRewardClose.selector;
        selectors[7] = InteractionRewardsFacet.transferLenderRewardEntry.selector;
        selectors[8] = InteractionRewardsFacet.reanchorRewardEntriesInternal.selector; // #2489 r13: closeLoan's re-anchor host (self-call)
        selectors[9] = InteractionRewardsFacet.repointRewardEntryInternal.selector; // #2489 r15: the consolidation repoint host (self-call)
        selectors[10] = InteractionRewardsFacet.compactRewardEntryIndex.selector; // #2489 r17: the permissionless settled-entry retirement
        // RL-3 (#1305) — the mutating claim-horizon sweep (its id-keyed read
        // views live on the lens facet).
        return selectors;
    }

    /// @dev #1351 slice 2c — the CLAIM entry points, split onto their own facet
    ///      so the ShareOfPool day walk has EIP-170 room.
    function getRewardClaimFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](5);
        selectors[0] = RewardClaimFacet.claimInteractionRewards.selector;
        selectors[1] = RewardClaimFacet.claimInteractionRewardsTo.selector;
        selectors[2] = RewardClaimFacet.simulateClaimInteractionRewards.selector; // A2-iii
        selectors[3] = RewardClaimFacet.settleSanctionedInteractionRewards.selector; // #1566 sanctions rule
        selectors[4] = RewardClaimFacet.claimHeldInteractionRewards.selector; // #1566 (Codex #2489 r1): the held balance alone
        return selectors;
    }

    /// @dev #1434 — the claim-horizon sweep, on its own facet. Expiry settles
    ///      through the ShareOfPool engine now, and neither InteractionRewards
    ///      nor RewardClaim had the EIP-170 headroom to host it.
    function getRewardBroadcastFacetSelectors()
        public
        pure
        returns (bytes4[] memory)
    {
        bytes4[] memory s = new bytes4[](4);
        s[0] = RewardBroadcastFacet.broadcastGlobal.selector;
        s[1] = RewardBroadcastFacet.quoteBroadcastGlobal.selector;
        s[2] = RewardBroadcastFacet.broadcastGlobalTo.selector;
        s[3] = RewardBroadcastFacet.quoteBroadcastGlobalTo.selector;
        return s;
    }

    function getPerkFacetSelectors() public pure returns (bytes4[] memory) {
        bytes4[] memory s = new bytes4[](7);
        s[0] = PerkFacet.setPerkConfig.selector;
        s[1] = PerkFacet.purchasePerk.selector;
        s[2] = PerkFacet.consumePerkCredit.selector;
        s[3] = PerkFacet.getPerkConfig.selector;
        s[4] = PerkFacet.getPerkEntitlement.selector;
        s[5] = PerkFacet.getPerkSpendCumulative.selector;
        s[6] = PerkFacet.getPriorityRoutingStatus.selector; // #2559 Codex #2563 r6
        return s;
    }

    function getRewardHorizonSweepFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](5);
        selectors[0] =
            RewardHorizonSweepFacet.sweepExpiredInteractionRewards.selector;
        selectors[1] = RewardHorizonSweepFacet.retireZeroPricedRemainders.selector; // 3b-ii-B (B-6)
        selectors[2] = RewardHorizonSweepFacet.recordRewardSanctionsEvidence.selector; // #1566 sanctions rule: the evidence host
        selectors[3] = RewardHorizonSweepFacet.rewardSanctionsDayForfeited.selector; // #1566 sanctions rule
        selectors[4] = RewardHorizonSweepFacet.rewardSanctionsLegacyWindowShare.selector; // #1566: the legacy split's window loop host
        return selectors;
    }

    /// @dev #1306 follow-up — the read-only view/getter selectors split off
    ///      {InteractionRewardsFacet} into {InteractionRewardsLensFacet}.
    ///      Count deliberately omitted; see the matching note in
    ///      `DeployDiamond.s.sol:_getInteractionRewardsLensSelectors`.
    function getInteractionRewardsLensFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](32); // #1787 +getRewardClaimWindow
        selectors[0] = InteractionRewardsLensFacet.getInteractionLaunchTimestamp.selector;
        selectors[1] = InteractionRewardsLensFacet.getInteractionCurrentDay.selector;
        selectors[2] = InteractionRewardsLensFacet.getInteractionAnnualRateBps.selector;
        selectors[3] = InteractionRewardsLensFacet.getInteractionHalfPoolForDay.selector;
        selectors[4] = InteractionRewardsLensFacet.getInteractionLastClaimedDay.selector;
        selectors[5] = InteractionRewardsLensFacet.getInteractionDayEntry.selector;
        selectors[6] = InteractionRewardsLensFacet.previewInteractionRewards.selector;
        selectors[7] = InteractionRewardsLensFacet.getInteractionPoolRemaining.selector;
        selectors[8] = InteractionRewardsLensFacet.getInteractionPoolPaidOut.selector;
        selectors[9] = InteractionRewardsLensFacet.getInteractionSnapshot.selector;
        selectors[10] = InteractionRewardsLensFacet.getInteractionClaimability.selector;
        selectors[11] = InteractionRewardsLensFacet.getInteractionCapVpfiPerEth.selector;
        selectors[12] = InteractionRewardsLensFacet.getInteractionCapVpfiPerEthRaw.selector;
        selectors[13] = InteractionRewardsLensFacet.getUserRewardEntries.selector;
        // RL-3 (#1305) — the read-only claim-horizon views.
        selectors[14] = InteractionRewardsLensFacet.getUserRewardEntryIds.selector;
        selectors[15] = InteractionRewardsLensFacet.getRewardEntryExpiry.selector;
        // #1222 M3 B2-d1 — the commitment keeper's entry-sequence walk.
        selectors[16] = InteractionRewardsLensFacet.getRewardEntriesRange.selector;
        // #1218 M5 — the recycling transparency series.
        selectors[17] = InteractionRewardsLensFacet.getRecycleDayMetrics.selector;
        selectors[18] = InteractionRewardsLensFacet.getRecycleBackingSnapshot.selector;
        selectors[19] = InteractionRewardsLensFacet.getRecycledCreditedPreLaunch.selector;
        // The three armed-need reads moved to RewardEpochViewFacet (A2-iii, EIP-170).
        selectors[20] = InteractionRewardsLensFacet.getRewardReservations.selector;
        selectors[21] = InteractionRewardsLensFacet.getLoanSideRewardReserved.selector;
        // #1944 — the expiry sweep's transfer test, self-staticcalled (host split).
        selectors[22] = InteractionRewardsLensFacet.claimTransferable.selector;
        // #1566 sanctions slice — the forfeit rule's status and the stampable-entry page.
        selectors[23] = InteractionRewardsLensFacet.getRewardSanctionsStatus.selector;
        selectors[24] = InteractionRewardsLensFacet.getRewardSanctionsWindows.selector; // #1566 sanctions rule
        selectors[25] = InteractionRewardsLensFacet.getSanctionsHeldReward.selector; // #1566 sanctions rule
        selectors[26] = InteractionRewardsLensFacet.getUserRewardEntryIdsPage.selector; // #2489 r5: the paged entry index
        selectors[27] = InteractionRewardsLensFacet.getUserLiveRewardEntryIdsPage.selector; // #2489 r14: the live entries of a page
        selectors[28] = InteractionRewardsLensFacet.getUserSoonestRewardExpiry.selector; // #2489 r16: the on-chain soonest deadline over a page
        selectors[29] = InteractionRewardsLensFacet.getRewardEntrySettlementProgress.selector; // #3012: an entry's settlement progress
        selectors[30] = InteractionRewardsLensFacet.getStagingRecordMark.selector; // #3012: a staging record's progress mark
        selectors[31] = InteractionRewardsLensFacet.getRewardClaimWindow.selector; // #1787: the next claim's window
        return selectors;
    }

    function getRewardReporterFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](22);
        selectors[0] = RewardReporterFacet.closeDay.selector;
        // #1434 P2-w1 — V3 (kind-10) ingress + the mirror-side clock reads
        // + the era ground truth (#1632 r1).
        selectors[1] =
            RewardReporterFacet.onRewardBroadcastV3Received.selector;
        selectors[2] = RewardReporterFacet.getDayClockEra.selector;
        selectors[3] =
            RewardReporterFacet.getDayDeliberatelyZeroed.selector;
        selectors[4] = RewardReporterFacet.setBaseRewardDeployment.selector;
        selectors[5] = RewardReporterFacet.getBaseRewardDeployment.selector;
        selectors[6] = RewardReporterFacet.setRewardMessenger.selector;
        // T-068: `setLocalEid` removed — chain identity is `block.chainid`.
        selectors[7] = RewardReporterFacet.setBaseChainId.selector;
        selectors[8] = RewardReporterFacet.setIsCanonicalRewardChain.selector;
        selectors[9] = RewardReporterFacet.setRewardGraceSeconds.selector;
        selectors[10] = RewardReporterFacet.getLocalChainInterestNumeraire18.selector;
        selectors[11] = RewardReporterFacet.getChainReportSentAt.selector;
        selectors[12] = RewardReporterFacet.getRewardReporterConfig.selector;
        selectors[13] = RewardReporterFacet.getKnownGlobalInterestNumeraire18.selector;
        // Single-field getter for the protocol-console knob registry.
        selectors[14] = RewardReporterFacet.getRewardGraceSeconds.selector;
        selectors[15] = RewardReporterFacet.getBroadcastV2Applied.selector;
        // #1566 closure 3 — the resolved role.
        selectors[16] = RewardReporterFacet.getRewardRole.selector;
        // #2277 — the permissionless frontier catch-up and its view.
        selectors[17] = RewardReporterFacet.advanceInterestFrontiers.selector;
        selectors[18] = RewardReporterFacet.getInterestFrontiers.selector;
        // #917 — the one-way retirement and its record.
        selectors[19] = RewardReporterFacet.retireRewardChain.selector;
        selectors[20] = RewardReporterFacet.getRewardChainRetirement.selector;
        // #903 — the source chain the Base-to-mirror ingress enforces.
        selectors[21] = RewardReporterFacet.getRewardBaseSourceChainId.selector;
        return selectors;
    }

    function getRewardAggregatorFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](35);
        // #1434 P2-w1 — the V3 broadcast heal (single-destination). The
        // lapse-schedule setter + day-clock reads live on
        // RewardCommitmentFacet (EIP-170 headroom).
        // #1222 M3 B3 — the per-chain mesh ledger reads MOVED here from
        // ConfigFacet (which hit the EIP-170 ceiling).
        selectors[0] =
            RewardAggregatorFacet.getChainRecycledLedger.selector;
        selectors[1] =
            RewardAggregatorFacet.getChainDailyRecycledCredit.selector;
        // #1222 M3 B2-d5 — relocated-custody position (bucket vs reported).
        selectors[2] =
            RewardAggregatorFacet.getRecycleCustodyPosition.selector;
        // #1444 / #1446 — raw stored slots so an external checker can
        // re-derive the published cumulative instead of trusting it.
        selectors[3] =
            RewardAggregatorFacet.getRecycleCompositionPosition.selector;
        // #1222 M4 C1 (#1567) — per-chain surplus flag: a read and its
        // bounded ADMIN knob.
        selectors[4] =
            RewardAggregatorFacet.getChainSurplusPosition.selector;
        selectors[5] =
            RewardAggregatorFacet.setRecycleSurplusMultiple.selector;
        // #2621 — the ONE day-report ingress + the commitment-retirement reads.
        selectors[6] = RewardAggregatorFacet.onChainReportReceived.selector;
        selectors[7] =
            RewardAggregatorFacet.getChainRecycledCommitRetirement.selector;
        selectors[8] =
            RewardAggregatorFacet.getLocalRecycledCommitRetirement.selector;
        // #1222 (M3 B2-a) — two-pass funding transparency reads.
        selectors[9] =
            RewardAggregatorFacet.getChainDayRecycledFunding.selector;
        selectors[10] =
            RewardAggregatorFacet.getChainOutstandingRecycledCommit.selector;
        // #1222 M3 B2-b — per-side D1 ceilings + mirror funding counter +
        // the payload-accurate broadcast quote (Codex #1417 r1).
        selectors[11] = RewardAggregatorFacet.getDayUserSideCaps.selector;
        // #2626 / #2619 — what a finalized day counted, as it counted it.
        selectors[12] = RewardAggregatorFacet.isChainIncluded.selector;
        selectors[13] = RewardAggregatorFacet.getDayZeroedChains.selector;
        selectors[14] = RewardAggregatorFacet.finalizeDay.selector;
        selectors[15] = RewardAggregatorFacet.forceFinalizeDay.selector;
        selectors[16] = RewardAggregatorFacet.setExpectedSourceChainIds.selector;
        selectors[17] = RewardAggregatorFacet.isChainReported.selector;
        selectors[18] = RewardAggregatorFacet.getChainReport.selector;
        selectors[19] = RewardAggregatorFacet.getChainDailyReportCount.selector;
        selectors[20] = RewardAggregatorFacet.getDailyFirstReportAt.selector;
        selectors[21] = RewardAggregatorFacet.getDailyGlobalInterest.selector;
        selectors[22] = RewardAggregatorFacet.getExpectedSourceChainIds.selector;
        selectors[23] = RewardAggregatorFacet.isDayReadyToFinalize.selector;
        // Governor PR-3b (#1217) — day-pool stamp + commitment-state reads.
        selectors[24] = RewardAggregatorFacet.getDayPoolStamp.selector;
        selectors[25] = RewardAggregatorFacet.getGovernorCommitState.selector;
        // Governor PR-3c (#1217) — the D* cutover arming (one-shot admin).
        selectors[26] = RewardAggregatorFacet.setGovernorCommitArmedFromDay.selector;
        // #1222 M3 B2-d1 — mirror→Base commitment-report ingress (Base side).
        selectors[27] = RewardAggregatorFacet.onCommitmentReportReceived.selector;
        // #1222 M4 C3 (#1569) — the Base-authorized per-chain keeper
        // allocation instruction.
        selectors[28] =
            RewardAggregatorFacet.setChainKeeperAllocateBps.selector;
        selectors[29] =
            RewardAggregatorFacet.getChainKeeperAllocateBps.selector;
        selectors[30] =
            RewardAggregatorFacet.getChainKeeperDraw.selector;
        selectors[31] = RewardAggregatorFacet.getChainAttributionBacklog.selector;
        selectors[32] = RewardAggregatorFacet.getChainCustodyEraReported.selector;
        selectors[33] = RewardAggregatorFacet.setChainDailyAttributionCap.selector;
        selectors[34] = RewardAggregatorFacet.getChainDailyAttributionCap.selector;
        return selectors;
    }

    function getRewardRemittanceFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](10);
        selectors[0] = RewardRemittanceFacet.remitRewardBudget.selector;
        selectors[1] = RewardRemittanceFacet.setRewardRemittanceKeeper.selector;
        selectors[2] = RewardRemittanceFacet.quoteRewardBudget.selector;
        selectors[3] = RewardRemittanceFacet.setRewardRemittanceReceiver.selector;
        selectors[4] = RewardRemittanceFacet.quoteRemittanceFee.selector;
        selectors[5] = RewardRemittanceFacet.sendRemitAck.selector;
        selectors[6] = RewardRemittanceFacet.onRemitAckReceived.selector;
        selectors[7] = RewardRemittanceFacet.finalizeRemitReservation.selector;
        selectors[8] = RewardRemittanceFacet.quoteRemitDayPlans.selector;
        selectors[9] = RewardRemittanceFacet.quoteRemitDayStatuses.selector; // #2760: why a day closes or not
    }

    /// #1434 P2-w4 — the compensation dispatch pair (mirrors DeployDiamond).
    function getRewardCompensationDispatchFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](10);
        selectors[0] =
            RewardCompensationDispatchFacet.remitManualBudget.selector;
        selectors[1] =
            RewardCompensationDispatchFacet.remitSupplementalBudget.selector;
        // #1434 P2-w5 — from-recovery wrappers + the B1 return ingress.
        selectors[2] =
            RewardCompensationDispatchFacet.remitManualBudgetFromRecovery.selector;
        selectors[3] = RewardCompensationDispatchFacet
            .remitSupplementalBudgetFromRecovery
            .selector;
        selectors[4] =
            RewardCompensationDispatchFacet.onStrandedReturnReceived.selector;
        // #1434 P2-w6 - the recovery ceremony + R6e rotation.
        selectors[5] =
            RewardCompensationDispatchFacet.recordRecoveryCeremony.selector;
        selectors[6] = RewardCompensationDispatchFacet
            .recordRecoveryTerminalLoss
            .selector;
        selectors[7] = RewardCompensationDispatchFacet
            .importOutstandingCompensation
            .selector;
        selectors[8] = RewardCompensationDispatchFacet
            .clearImportedOutstanding
            .selector;
        // #1662 r4 - relocated off the remittance facet (EIP-170).
        selectors[9] =
            RewardCompensationDispatchFacet.releaseRemitReservation.selector;
    }

    /// #1566 slice 4 PR A — custody lifecycle and ledger views. Mirrors
    /// `DeployDiamond._getRewardCustodySelectors`.
    function getRewardCustodyFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](38);
        selectors[0] = RewardCustodyFacet.bindRewardCustodyHolder.selector;
        selectors[1] = RewardCustodyFacet.replaceRewardCustodyHolder.selector;
        selectors[2] = RewardCustodyFacet.rewardCustodyHolder.selector;
        selectors[3] = RewardCustodyFacet.rewardCustodyRow.selector;
        selectors[4] = RewardCustodyFacet.rewardCustodySnapshot.selector;
        selectors[5] = RewardCustodyFacet.armedFreshLedger.selector;
        selectors[6] = RewardCustodyFacet.sweepForeignTokenFromRewardCustody.selector;
        selectors[7] = RewardCustodyFacet.sweepNativeFromRewardCustody.selector;
        selectors[8] = RewardCustodyFacet.rewardCustodyHolderConstructed.selector;
        selectors[9] = RewardCustodyFacet.rewardCustodyNativeHeld.selector;
        selectors[10] = RewardCustodyFacet.recoverVpfiFromPredecessor.selector;
        selectors[11] = RewardCustodyFacet.sweepERC721FromRewardCustody.selector;
        selectors[12] = RewardCustodyFacet.sweepERC1155FromRewardCustody.selector;
        selectors[13] = RewardCustodyFacet.sweepUnattributedVpfiFromRewardCustody.selector;
        // #1566 slice 4 PR B — activation, funding, bootstrap, overage, ledger.
        selectors[14] = RewardCustodyFacet.activateRewardCustody.selector;
        selectors[15] = RewardCustodyFacet.fundRewardPool.selector;
        selectors[16] = RewardCustodyFacet.fundRewardCustodyRow.selector;
        selectors[17] = RewardCustodyFacet.relocateRewardCustodyRow.selector;
        selectors[18] = RewardCustodyFacet.releaseRewardCustodyOverage.selector;
        selectors[19] = RewardCustodyFacet.rewardCustodyActivated.selector;
        selectors[20] = RewardCustodyFacet.custodyDeliverClaim.selector; // 3b-ii-A (the freeze getter retired)
        selectors[21] = RewardCustodyFacet.rewardCustodyLedger.selector;
        // #1566 slice 4 PR B — the Diamond-internal custody entry points.
        selectors[22] = RewardCustodyFacet.custodyRelocateToRow.selector;
        selectors[23] = RewardCustodyFacet.custodyMove.selector;
        selectors[25] = RewardCustodyFacet.custodyUnclassifiedQuarantine.selector;
        selectors[26] = RewardCustodyFacet.custodyReleaseFromRow.selector;
        selectors[27] = RewardCustodyFacet.custodyReleaseUnclassifiedForReturn.selector;
        selectors[28] = RewardCustodyFacet.custodyDrawForTransport.selector;
        // #1566 slice 4 PR B (Codex #2186 r1) — restitution dispositions + the versioned snapshot.
        selectors[29] = RewardCustodyFacet.releaseRestitutionAsPaidCorrection.selector;
        selectors[30] = RewardCustodyFacet.releaseRestitutionToTreasury.selector;
        selectors[31] = RewardCustodyFacet.getRecycleBackingSnapshotV2.selector;
        // #1566 slice 4 PR B (Codex #2186 r3) — the bootstrap release.
        selectors[32] = RewardCustodyFacet.releaseRewardCustodyRow.selector;
        // #1566 slice 4 PR B (Codex #2186 r4) — the complete-cut record.
        selectors[33] = RewardCustodyFacet.stampRewardCustodyCutover.selector;
        selectors[34] = RewardCustodyFacet.rewardCustodyCutoverStatus.selector;
        // #1566 closure 2 cutover PR 1 — the UNCLASSIFIED ingress attribution's
        // Diamond-internal entry points (the quarantine one took slot 25).
        selectors[35] = RewardCustodyFacet.custodyRecordIngressPacket.selector;
        selectors[36] = RewardCustodyFacet.custodyUnclassifiedIngress.selector;
        // #1566 sanctions rule (owner 2026-10-14) — reward set apart / released.
        selectors[37] = RewardCustodyFacet.custodySetApartReward.selector;
        selectors[24] = RewardCustodyFacet.custodyReleaseSanctionsHeld.selector;
    }

    /// #1566 closure 2 cutover PR 2 — the legacy reconciliation epoch
    /// (mirrors `DeployDiamond._getRewardReconciliationSelectors`).
    function getRewardReconciliationFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](16);
        selectors[0] = RewardReconciliationFacet.classifyLegacyPacket.selector;
        selectors[1] = RewardReconciliationFacet.reclassifyReconciliationEntry.selector;
        selectors[2] = RewardReconciliationFacet.getPacketReconciliation.selector;
        selectors[15] = RewardReconciliationFacet.getPacketClassificationExcess.selector; // 3b-ii-A r15
        selectors[3] = RewardReconciliationFacet.getReconciliationEntry.selector;
        selectors[4] = RewardReconciliationFacet.getReconciliationEntrySpent.selector;
        selectors[5] = RewardReconciliationFacet.getFreshQueueState.selector;
        selectors[6] = RewardReconciliationFacet.getReconciliationTotals.selector;
        selectors[7] = RewardReconciliationFacet.isReconciliationEntryUsed.selector;
        // Codex #2206 r5 — the segment views and the Diamond-internal queue entries.
        selectors[8] = RewardReconciliationFacet.getRecycledQueueState.selector;
        selectors[9] = RewardReconciliationFacet.getEntryRecords.selector;
        selectors[10] = RewardReconciliationFacet.advanceReconciliationQueue.selector;
        selectors[11] = RewardReconciliationFacet.reconciliationTakeFresh.selector;
        selectors[12] = RewardReconciliationFacet.reconciliationReleaseAbsorbed.selector;
        selectors[13] = RewardReconciliationFacet.reconciliationTakeRecycled.selector;
        selectors[14] = RewardReconciliationFacet.reconciliationReverseRemitTake.selector;
    }

    /// #1566 transport epochs PR 3a — the mirror-side ingress half of the
    /// remittance facet (mirrors `DeployDiamond._getRewardIngressSelectors`).
    function getRewardIngressFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](3);
        selectors[0] = RewardIngressFacet.onCompensationBudgetReceived.selector;
        selectors[1] = RewardIngressFacet.onCompensationDayBroadcastArrived.selector;
        // #2828 — the d8 ingress: the one funded day carried inline.
        selectors[2] = RewardIngressFacet.onRewardBudgetReceivedD8.selector;
    }

    /// #1566 transport epochs PR 3b — the transport epochs' ledger. Mirrors
    /// `DeployDiamond._getRewardEpochSelectors` (SelectorCoverageTest asserts
    /// the match).
    function getRewardEpochFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](18);
        selectors[0] = RewardEpochFacet.parkTransportBatchRemainder.selector;
        selectors[1] = RewardEpochFacet.acknowledgeTransportBatchRemainder.selector;
        selectors[2] = RewardEpochFacet.getTransportBatch.selector;
        selectors[3] = RewardEpochFacet.getTransportBatchLegs.selector;
        selectors[4] = RewardEpochFacet.getTransportRemainder.selector;
        selectors[5] = RewardEpochFacet.getTransportDayBatches.selector;
        // 3b-ii-A — the draws (mirrors `DeployDiamond._getRewardEpochSelectors`).
        selectors[6] = RewardEpochFacet.getTransportCoverageForDay.selector;
        selectors[7] = RewardEpochFacet.epochDrawForDay.selector;
        selectors[8] = RewardEpochFacet.epochPruneTransportDayCursor.selector;
        selectors[9] = RewardEpochFacet.getTransportAllocationForDay.selector;
        selectors[10] = RewardEpochFacet.epochSettleLegs.selector; // A2-ii
        selectors[11] = RewardEpochFacet.getTransportDayBatchesFrom.selector;
        selectors[12] = RewardEpochFacet.getTransportDayIndex.selector;
        selectors[13] = RewardEpochFacet.getTransportDayScanIds.selector;
        selectors[14] = RewardEpochFacet.getTransportBatchStaged.selector;
        // The batch gates. (#2828 retired the chunk index, the delivery proof,
        // the late-chain hint read and the batch day-list read.)
        selectors[15] = RewardEpochFacet.getTransportBatchGates.selector;
        selectors[16] = RewardEpochFacet.skipConflictedDay.selector; // #2961
        selectors[17] = RewardEpochFacet.recycleSkippedDayValue.selector; // #2961
    }

    /// 3b-ii-A (Codex #2276 r2) — the epochs' engine-inlining reads. Mirrors
    /// `DeployDiamond._getRewardEpochViewSelectors`.
    function getRewardEpochViewFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        // #1566 sanctions slice — the staging records' reads moved to
        // RewardStagingDomainFacet (host split).
        selectors = new bytes4[](3);
        // A2-iii — the static armed-need reads, hosted here (EIP-170).
        selectors[0] = RewardEpochViewFacet.getUserArmedFreshNeed.selector;
        selectors[1] = RewardEpochViewFacet.getUserArmedFreshNeedWithLegs.selector;
        selectors[2] = RewardEpochViewFacet.getRewardEntryArmedNeed.selector;
    }

    /// 3b-ii-A2 (#2305) — the claim's entry walk, hosted. Mirrors
    /// `DeployDiamond._getRewardStagingSelectors`.
    function getRewardStagingFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](4);
        selectors[0] = RewardStagingFacet.prepareStagedDay.selector;
        selectors[1] = RewardStagingFacet.reserveStagedDay.selector;
        selectors[2] = RewardStagingFacet.reserveRecordInDomainInternal.selector; // A2-ii
        selectors[3] = RewardStagingFacet.prepareRecordInDomainInternal.selector; // A2-ii (c): the hosted preparation step (Diamond-gated)
    }

    /// 3b-ii-A2 (#2305) — the staging record's settlement half. Mirrors
    /// `DeployDiamond._getRewardStagingSettleSelectors`.
    /// slice 4 PR C-1 (#1566) — the custody era registry. Mirrors `DeployDiamond._getRewardEraSelectors`.
    function getRewardEraFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](10);
        selectors[0] = RewardEraFacet.getCustodyEraCurrent.selector;
        selectors[1] = RewardEraFacet.getCustodyEra.selector;
        selectors[2] = RewardEraFacet.getCustodyEraRowsTotal.selector;
        selectors[3] = RewardEraFacet.finalizeCustodyEra.selector;
        selectors[4] = RewardEraFacet.drainPendingSurplus.selector;
        // PR C-2 — the era term of a day's fresh.
        selectors[5] = RewardEraFacet.getCustodyEraAllocationForDay.selector;
        selectors[6] = RewardEraFacet.eraDrawForDay.selector;
        // #1566 PR C revision — the era routing of a packet's fresh.
        selectors[7] = RewardEraFacet.eraCreditFreshFromRow.selector;
        selectors[8] = RewardEraFacet.eraRelocateFreshIngress.selector;
        selectors[9] = RewardEraFacet.eraHoldProvisional.selector;
    }

    /// #1219 (S-4) — service capacity deposits. Mirrors `DeployDiamond._getServiceCapacitySelectors`.
    function getServiceCapacityFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](23);
        selectors[0] = ServiceCapacityFacet.bindServiceCapacityEscrow.selector;
        selectors[1] = ServiceCapacityFacet.setServiceCapacityEnabled.selector;
        selectors[2] = ServiceCapacityFacet.postCapacityDeposit.selector;
        selectors[3] = ServiceCapacityFacet.withdrawCapacityDeposit.selector;
        selectors[4] = ServiceCapacityFacet.isServiceCapacityEnabled.selector;
        selectors[5] = ServiceCapacityFacet.getCapacityDeposit.selector;
        selectors[6] = ServiceCapacityFacet.getServiceCapacityEscrow.selector;
        selectors[7] = ServiceCapacityFacet.setCapacityCurve.selector;
        selectors[8] = ServiceCapacityFacet.capacityChargeInternal.selector;
        selectors[9] = ServiceCapacityFacet.setAdapterOperator.selector;
        selectors[10] = ServiceCapacityFacet.getCapacityCurve.selector;
        selectors[11] = ServiceCapacityFacet.getCapacityBucket.selector;
        selectors[12] = ServiceCapacityFacet.previewCapacity.selector;
        selectors[13] = ServiceCapacityFacet.getAdapterOperator.selector;
        selectors[14] = ServiceCapacityFacet.withdrawArchivedCapacityDeposit.selector;
        selectors[15] = ServiceCapacityFacet.setArmingFeeRate.selector;
        selectors[16] = ServiceCapacityFacet.getArmingFee.selector;
        selectors[17] = ServiceCapacityFacet.previewArming.selector;
        selectors[18] = ServiceCapacityFacet.isRotationEpochArchived.selector;
        selectors[19] = ServiceCapacityFacet.getServiceCapacityEscrowByEpoch.selector;
        selectors[20] = ServiceCapacityFacet.previewFreeTierCapacity.selector; // #1219 review
        selectors[21] = ServiceCapacityFacet.getArmingFeeBounds.selector; // #1219 Codex #2556 r2
        selectors[22] = ServiceCapacityFacet.getArmingFeeCredit.selector; // #1219 Codex #2556 r7
    }

    /// #1219 (S-4) — the standing-intent fill, split out of OfferMatchFacet. Mirrors `DeployDiamond._getOfferMatchIntentSelectors`.
    function getOfferMatchIntentFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](1);
        selectors[0] = OfferMatchIntentFacet.matchIntent.selector;
    }

    /// #1566 slice 2 - the fallback-custody host. Returns the one list in
    /// `FacetSelectors.fallbackCustody()` (the same one `DeployDiamond` cuts),
    /// so every test Diamond routes exactly the production surface.
    function getFallbackCustodyFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = FacetSelectors.fallbackCustody();
    }

    /// #2472 - the swap-attempt host. Returns the one list in
    /// `FacetSelectors.swapAttempt()` (the same one `DeployDiamond` cuts).
    function getSwapAttemptFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = FacetSelectors.swapAttempt();
    }

    /// #2440 - the treasury fee host. Returns the ONE list in
    /// `FacetSelectors.treasuryFee()` (the same one `DeployDiamond` cuts).
    function getTreasuryFeeFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = FacetSelectors.treasuryFee();
    }

    /// #2419 - the valuation host. Returns the ONE list in
    /// `FacetSelectors.numeraireValue()` (the same one `DeployDiamond` cuts).
    function getNumeraireValueFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = FacetSelectors.numeraireValue();
    }

    /// #2769 - the paid-notification fee host. Returns the ONE list in
    /// `FacetSelectors.notificationFee()` (the same one `DeployDiamond` cuts).
    function getNotificationFeeFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = FacetSelectors.notificationFee();
    }

    /// #1841 - the sale-exit verdict. Returns the ONE list in
    /// `FacetSelectors.saleExitVerdict()` (the same one `DeployDiamond` cuts).
    function getSaleExitVerdictFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = FacetSelectors.saleExitVerdict();
    }

    /// #1209 / #1808 - the seller-claim host. Returns the ONE list in
    /// `FacetSelectors.sellerClaim()` (the same one `DeployDiamond` cuts).
    function getSellerClaimFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = FacetSelectors.sellerClaim();
    }

    /// The final recovery's division, split off the seller-claim host.
    function getLenderRecoveryFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = FacetSelectors.lenderRecovery();
    }

    /// #1558 - the refinance payoff-permit host. Returns the ONE list in
    /// `FacetSelectors.refinancePayoff()` (the same one `DeployDiamond` cuts).
    function getRefinancePayoffFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = FacetSelectors.refinancePayoff();
    }

    /// #2795 - the forced-sale host. Returns the ONE list in
    /// `FacetSelectors.forcedSale()` (the same one `DeployDiamond` cuts).
    function getForcedSaleFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = FacetSelectors.forcedSale();
    }

    /// #3205 part 2 — the forced-sale previews. Mirrors
    /// `DeployDiamond._getForcedSalePreviewSelectors`.
    function getForcedSalePreviewFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = FacetSelectors.forcedSalePreview();
    }

    /// #3358 — the maker's price-move guard. Mirrors
    /// `DeployDiamond._getOfferPriceGuardSelectors`.
    function getOfferPriceGuardFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](10);
        selectors[0] = OfferPriceGuardFacet.armOfferPriceGuard.selector;
        selectors[1] = OfferPriceGuardFacet.setOfferPriceGuard.selector;
        selectors[2] = OfferPriceGuardFacet.getOfferPriceGuard.selector;
        selectors[3] = OfferPriceGuardFacet.requireOfferPriceGuardsClear.selector;
        selectors[4] = OfferPriceGuardFacet.previewOriginationRefusal.selector;
        selectors[5] = OfferPriceGuardFacet.setIntentCalmCheck.selector;
        selectors[6] = OfferPriceGuardFacet.intentCalmStatus.selector;
        selectors[7] = OfferPriceGuardFacet.requireIntentPairCalm.selector;
        selectors[8] = OfferPriceGuardFacet.previewAcceptOrigination.selector;
        selectors[9] = OfferPriceGuardFacet.signedPriceLimitStanding.selector;
    }

    /// #3359 - the forced-sale floor rule. Mirrors
    /// `DeployDiamond._getSaleFloorSelectors`.
    function getSaleFloorFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](5);
        selectors[0] = SaleFloorFacet.saleFloorBps.selector;
        selectors[1] = SaleFloorFacet.setSaleFloorConfig.selector;
        selectors[2] = SaleFloorFacet.getSaleFloorConfig.selector;
        selectors[3] = SaleFloorFacet.swapFloorBps.selector;
        selectors[4] = SaleFloorFacet.basketLegFloorBps.selector;
    }

    function getLoanFiguresFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](9);
        selectors[0] = LoanFiguresFacet.setTierLtvParams.selector;
        selectors[1] = LoanFiguresFacet.getTierLtvParams.selector;
        selectors[2] = LoanFiguresFacet.setTierMaxInitLtvBps.selector;
        selectors[3] = LoanFiguresFacet.setTierLiquidationLtvBps.selector;
        selectors[4] = LoanFiguresFacet.getTierLiquidationLtvBps.selector;
        selectors[5] = LoanFiguresFacet.setCapLimits.selector;
        selectors[6] = LoanFiguresFacet.setClosingFigures.selector;
        selectors[7] = LoanFiguresFacet.setLendingLimit.selector;
        selectors[8] = LoanFiguresFacet.getLoanFigureSettings.selector;
    }

    function getLiquidationFormFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](2);
        selectors[0] = LiquidationFormFacet.liquidationForm.selector;
        selectors[1] = LiquidationFormFacet.bookPartSale.selector;
    }

    /// The hourly price checkpoints and the day record. Mirrors
    /// `DeployDiamond._getPriceRecordSelectors`.
    function getPriceRecordFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](11);
        selectors[0] = PriceRecordFacet.checkpointHourlyPrices.selector;
        selectors[1] = PriceRecordFacet.getHourlyPriceCheckpoint.selector;
        selectors[2] = PriceRecordFacet.getHourlyPriceCheckpointVersion.selector;
        selectors[3] = PriceRecordFacet.priceSwing.selector;
        selectors[4] = PriceRecordFacet.getRunningPriceDay.selector;
        selectors[5] = PriceRecordFacet.getFinishedPriceDays.selector;
        selectors[6] = PriceRecordFacet.setPriceSwingSteps.selector;
        selectors[7] = PriceRecordFacet.getPriceSwingSteps.selector;
        selectors[8] = PriceRecordFacet.fillPriceDay.selector;
        selectors[9] = PriceRecordFacet.widenPriceDay.selector;
        selectors[10] = PriceRecordFacet.getFilledPriceDay.selector;
    }

    /// #2748 - the rate-model host (model, band, offer-rate clamp). Mirrors
    /// `DeployDiamond._getRateModelSelectors`.
    function getRateModelFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](8);
        selectors[0] = RateModelFacet.setRateModel.selector;
        selectors[1] = RateModelFacet.disableRateModel.selector;
        selectors[2] = RateModelFacet.getRateModel.selector;
        selectors[3] = RateModelFacet.setRateModelBand.selector;
        selectors[4] = RateModelFacet.getRateModelMaxDeviationBps.selector;
        selectors[5] = RateModelFacet.getRateModelRelativeDeviationBps.selector;
        selectors[6] = RateModelFacet.getRateModelMinDeviationBps.selector;
        selectors[7] = RateModelFacet.quoteOfferRateBps.selector;
    }

    /// 3b-ii-B (#1566) — the per-day closure proof. Mirrors `DeployDiamond._getRewardClosureSelectors`.
    function getRewardClosureFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](6);
        selectors[0] = RewardClosureFacet.startDayClosure.selector;
        selectors[1] = RewardClosureFacet.proveDayClosurePage.selector;
        selectors[2] = RewardClosureFacet.isDayObligationsClosed.selector;
        selectors[3] = RewardClosureFacet.getClosureWalk.selector;
        selectors[4] = RewardClosureFacet.getClosureWalkNonce.selector;
        selectors[5] = RewardClosureFacet.isEntryTerminatedOn.selector;
    }

    /// 3b-ii-A2-ii (#2305) — the domain lifecycle entries. Mirrors
    /// `DeployDiamond._getRewardStagingDomainSelectors`.
    function getRewardStagingDomainFacetSelectors() public pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](8);
        selectors[0] = RewardStagingDomainFacet.reserveDomainPage.selector;
        selectors[1] = RewardStagingDomainFacet.resolveDomainPage.selector;
        selectors[2] = RewardStagingDomainFacet.unwindDomainPage.selector;
        selectors[3] = RewardStagingDomainFacet.setDomainVenue.selector;
        selectors[4] = RewardStagingDomainFacet.stepLegacySlice.selector; // A2-ii (c)
        selectors[5] = RewardStagingDomainFacet.legacySliceEpochsInternal.selector; // A2-ii (c): the hosted gate (Diamond-gated)
        selectors[6] = RewardStagingDomainFacet.legacySliceSettledInternal.selector; // A2-ii (c): the hosted settle (Diamond-gated)
        selectors[7] = RewardStagingDomainFacet.epochSettleLegacySlices.selector; // #1566 host split: the claim's legacy slices (Diamond-gated)
    }

    /// The in-place extension's charge, split off AutoLifecycleFacet (EIP-170).
    /// Mirrors `DeployDiamond._getAutoExtendChargeSelectors`.
    function getAutoExtendChargeFacetSelectors() public pure returns (bytes4[] memory selectors) {
        return LibTestAutoExtendChargeCut.selectors();
    }

    /// #4132 — the rate auction's entries. Mirrors
    /// `DeployDiamond._getRateAuctionSelectors`.
    function getRateAuctionFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](19);
        s[0] = RateAuctionFacet.setRateAuctionEnabled.selector;
        s[1] = RateAuctionFacet.setRateAuctionSettings.selector;
        s[2] = RateAuctionFacet.getRateAuctionSettings.selector;
        s[3] = RateAuctionFacet.openRateAuction.selector;
        s[4] = RateAuctionFacet.checkOpenRateAuction.selector;
        s[5] = RateAuctionFacet.cancelRateAuction.selector;
        s[6] = RateAuctionFacet.addRateAuctionCollateral.selector;
        s[7] = RateAuctionFacet.bidRateAuction.selector;
        s[8] = RateAuctionFacet.checkRateAuctionBid.selector;
        s[9] = RateAuctionFacet.improveRateAuctionBid.selector;
        s[10] = RateAuctionFacet.getRateAuction.selector;
        s[11] = RateAuctionFacet.getRateAuctionSteps.selector;
        s[12] = RateAuctionFacet.getRateAuctionBids.selector;
        s[13] = RateAuctionFacet.getAuctionBid.selector;
        s[14] = RateAuctionFacet.getAuctionHeld.selector;
        s[15] = RateAuctionFacet.getOpenRateAuctionCount.selector;
        s[16] = RateAuctionFacet.rateAuctionLadder.selector;
        s[17] = RateAuctionFacet.getLastRateAuctionId.selector;
        s[18] = RateAuctionFacet.widenRateAuctionLimits.selector;
    }

    /// #4132 — the rate auction's steps anyone may call. Mirrors
    /// `DeployDiamond._getRateAuctionSettleSelectors`.
    /// #3334 — the grace-period sale. Mirrors `DeployDiamond._getGraceSaleSelectors`.
    function getGraceSaleFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](10);
        s[0] = GraceSaleFacet.postGraceSale.selector;
        s[1] = GraceSaleFacet.postGraceSaleByAnyone.selector;
        s[2] = GraceSaleFacet.cancelGraceSale.selector;
        s[3] = GraceSaleFacet.endOrderForStep.selector;
        s[4] = GraceSaleFacet.requireIntentFillAllowed.selector;
        s[5] = GraceSaleFacet.graceSaleWindow.selector;
        s[6] = GraceSaleFacet.graceSaleExtension.selector;
        s[7] = GraceSaleFacet.setGraceSaleEnabled.selector;
        s[8] = GraceSaleFacet.graceSaleEnabled.selector;
        s[9] = GraceSaleFacet.orderStopsStep.selector;
    }

    /// #3640 — the last sale. Mirrors `DeployDiamond._getLastSaleSelectors`.
    function getLastSaleFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = LastSaleFacet.startLastSale.selector;
        s[1] = LastSaleFacet.buyAtLastSale.selector;
        s[2] = LastSaleFacet.recordLastResortInKind.selector;
    }

    /// @dev Selectors for `ClaimPartsFacet` - a loan side's money: what is held for the borrower side, and either side's claim paid part by part.
    function getClaimPartsFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](6);
        s[0] = ClaimPartsFacet.holdBorrowerShare.selector;
        s[1] = ClaimPartsFacet.moveBorrowerShare.selector;
        s[2] = ClaimPartsFacet.payHeldBorrowerShares.selector;
        s[3] = ClaimPartsFacet.payClaimParts.selector;
        s[4] = ClaimPartsFacet.payClaimPart.selector;
        s[5] = ClaimPartsFacet.getClaimParts.selector;
    }

    /// Mirrors `DeployDiamond._getLastSaleViewSelectors`.
    function getLastSaleViewFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](9);
        s[0] = LastSaleViewFacet.lastSale.selector;
        s[1] = LastSaleViewFacet.lastSaleStart.selector;
        s[2] = LastSaleViewFacet.lastSalePrice.selector;
        s[3] = LastSaleViewFacet.lastResortInKind.selector;
        s[4] = LastSaleViewFacet.lastResortRecord.selector;
        s[5] = LastSaleViewFacet.closesWithoutPrice.selector;
        s[6] = LastSaleViewFacet.waitsForPrice.selector;
        s[7] = LastSaleViewFacet.requireCloseOutPrices.selector;
        s[8] = LastSaleViewFacet.repaymentWindow.selector;
    }

    /// #4973 — the signed safety steps. Mirrors `DeployDiamond._getSafetyStepSelectors`.
    function getSafetyStepFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](16);
        s[0] = SafetyStepFacet.runSafetyRepay.selector;
        s[1] = SafetyStepFacet.runSafetyAddCollateral.selector;
        s[2] = SafetyStepFacet.runSafetyClaim.selector;
        s[3] = SafetyStepFacet.cancelSafetyStepNonce.selector;
        s[4] = SafetyStepFacet.isSafetyStepNonceUsed.selector;
        s[5] = SafetyStepFacet.safetyStepDomainSeparator.selector;
        s[6] = SafetyStepFacet.hashSafetyRepay.selector;
        s[7] = SafetyStepFacet.hashSafetyAddCollateral.selector;
        s[8] = SafetyStepFacet.hashSafetyClaim.selector;
        s[9] = SafetyStepFacet.previewSafetyRepay.selector;
        s[10] = SafetyStepFacet.previewSafetyAddCollateral.selector;
        s[11] = SafetyStepFacet.previewSafetyClaim.selector;
        s[12] = SafetyStepFacet.runSafetyCosignPayout.selector;
        s[13] = SafetyStepFacet.runSafetyCancelPayout.selector;
        s[14] = SafetyStepFacet.hashSafetyCosignPayout.selector;
        s[15] = SafetyStepFacet.hashSafetyCancelPayout.selector;
    }

    /// Mirrors `DeployDiamond._getLoanTermsSelectors`.
    function getLoanTermsFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        s[0] = LoanTermsFacet.changeTerms.selector;
    }

    /// Mirrors `DeployDiamond._getLoanChangeSelectors`.
    function getLoanChangeFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](6);
        s[0] = LoanChangeFacet.agreeLoanChange.selector;
        s[1] = LoanChangeFacet.runLoanChange.selector;
        s[2] = LoanChangeFacet.withdrawLoanChange.selector;
        s[3] = LoanChangeFacet.getLoanChange.selector;
        s[4] = LoanChangeFacet.previewLoanChange.selector;
        s[5] = LoanChangeFacet.requireLoanChangeAllowed.selector;
    }

    /// #3334 — the grace-period sale's reads. Mirrors `DeployDiamond._getGraceSaleQuoteSelectors`.
    function getGraceSaleQuoteFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](6);
        s[0] = GraceSaleQuoteFacet.getTakingAmount.selector;
        s[1] = GraceSaleQuoteFacet.getMakingAmount.selector;
        s[2] = GraceSaleQuoteFacet.getGraceSale.selector;
        s[3] = GraceSaleQuoteFacet.graceSalePriceNow.selector;
        s[4] = GraceSaleQuoteFacet.graceSaleRouteNow.selector;
        s[5] = GraceSaleQuoteFacet.planGraceSaleByAnyone.selector;
    }

    /// #4534 — the shared top-up. Mirrors `DeployDiamond._getSharedTopUpSelectors`.
    function getSharedTopUpFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](10);
        s[0] = SharedTopUpFacet.setSharedTopUp.selector;
        s[1] = SharedTopUpFacet.clearSharedTopUp.selector;
        s[2] = SharedTopUpFacet.setSharedTopUpEnabled.selector;
        s[3] = SharedTopUpFacet.sharedTopUpEnabled.selector;
        s[4] = SharedTopUpFacet.getSharedTopUp.selector;
        s[5] = SharedTopUpFacet.sharedTopUpCoverOf.selector;
        s[6] = SharedTopUpFacet.previewSharedTopUp.selector;
        s[7] = SharedTopUpFacet.drawShared.selector;
        s[8] = SharedTopUpFacet.moveShared.selector;
        s[9] = SharedTopUpFacet.previewSharedTopUpAfter.selector;
    }

    /// #4534 step 3b — the reserve refill. Mirrors `DeployDiamond._getReserveRefillSelectors`.
    function getReserveRefillFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = ReserveRefillFacet.setRefillRule.selector;
        s[1] = ReserveRefillFacet.setReserveRefillEnabled.selector;
        s[2] = ReserveRefillFacet.reserveRefillEnabled.selector;
        s[3] = ReserveRefillFacet.refillStep.selector;
        s[4] = ReserveRefillFacet.refillApply.selector;
    }

    function getRateAuctionSettleFacetSelectors() public pure returns (bytes4[] memory s) {
        s = new bytes4[](12);
        s[0] = RateAuctionSettleFacet.closeRateAuction.selector;
        s[1] = RateAuctionSettleFacet.releaseAuctionBid.selector;
        s[2] = RateAuctionSettleFacet.releaseRateAuctionCollateral.selector;
        s[3] = RateAuctionSettleFacet.settleRateAuction.selector;
        s[4] = RateAuctionSettleFacet.settleAuctionBid.selector;
        s[5] = RateAuctionSettleFacet.setRateAuctionSettleBatch.selector;
        s[6] = RateAuctionSettleFacet.getRateAuctionSettleBatch.selector;
        s[7] = RateAuctionSettleFacet.requireAuctionOpener.selector;
        s[8] = RateAuctionSettleFacet.requireMayFundAuction.selector;
        s[9] = RateAuctionSettleFacet.requireAuctionBidder.selector;
        s[10] = RateAuctionSettleFacet.requireAuctionPairLiquid.selector;
        s[11] = RateAuctionSettleFacet.previewAuctionLoan.selector;
    }

    /// #3902 — the staging reads, split off RewardStagingDomainFacet. Mirrors
    /// `DeployDiamond._getRewardStagingViewSelectors`.
    function getRewardStagingViewFacetSelectors() public pure returns (bytes4[] memory selectors) {
        return LibTestSplit3902Cut.rewardStagingViewSelectors();
    }

    function getRewardStagingSettleFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](8);
        selectors[0] = RewardStagingSettleFacet.resolveStagedDayPage.selector;
        selectors[1] = RewardStagingSettleFacet.unwindStagedDayPage.selector;
        selectors[2] = RewardStagingSettleFacet.setStagingVenue.selector;
        selectors[3] = RewardStagingSettleFacet.stageDayFromPlanInternal.selector; // A2-ii
        selectors[4] = RewardStagingSettleFacet.registerForBatchWindow.selector; // A2-ii
        selectors[5] = RewardStagingSettleFacet.resolveRecordInDomainInternal.selector; // A2-ii
        selectors[6] = RewardStagingSettleFacet.unwindRecordInDomainInternal.selector; // A2-ii
        selectors[7] = RewardStagingSettleFacet.consumeRecordInLegacyInternal.selector; // A2-ii (c): the hosted consumption step (Diamond-gated)
    }

    /// 3b-ii-A2 (#2305) — the claim walk's host. Mirrors
    /// `DeployDiamond._getRewardClaimWalkSelectors`.
    function getRewardClaimWalkFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](1);
        selectors[0] = RewardClaimWalkFacet.epochClaimEntriesWalk.selector;
    }

    /// 3b-ii-A2 (#2305) — the expiry sweep walk's host. Mirrors
    /// `DeployDiamond._getRewardSweepWalkSelectors`.
    function getRewardSweepWalkFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](1);
        selectors[0] = RewardSweepWalkFacet.epochSweepExpiredEntry.selector;
    }

    /// 3b-ii-A2 (#2305; Codex #2308 r4) — the forfeit sweep walk's host. Mirrors
    /// `DeployDiamond._getRewardForfeitWalkSelectors`.
    function getRewardForfeitWalkFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](2);
        selectors[0] = RewardForfeitWalkFacet.epochSweepForfeitedByLoanId.selector;
        selectors[1] = RewardForfeitWalkFacet.epochRetireZeroPricedRemainder.selector; // 3b-ii-B (B-6)
    }

    /// #2963 — a remit destination taken off Base's list. Mirrors
    /// `DeployDiamond._getRewardRemitDestinationSelectors`.
    function getRewardRemitDestinationFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](2);
        selectors[0] = RewardRemitDestinationFacet.onExpectedSourceListChange.selector;
        selectors[1] = RewardRemitDestinationFacet.continueRemitDestinationRelease.selector;
    }

    /// #1434 P2-w4 — the remittance read surface (lens split). Mirrors
    /// `DeployDiamond._getRewardRemittanceLensSelectors` (SelectorCoverageTest
    /// asserts the match).
    function getRewardRemittanceLensFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](45);
        selectors[0] = RewardRemittanceLensFacet.getDayCompensation.selector;
        selectors[1] = RewardRemittanceLensFacet.getStrandedRecoveryReserved.selector;
        selectors[2] = RewardRemittanceLensFacet.getStrandedRecovery.selector;
        selectors[3] = RewardRemittanceLensFacet.getCompensationOutstanding.selector;
        selectors[4] = RewardRemittanceLensFacet.getCompensationOutstandingChains.selector;
        selectors[5] = RewardRemittanceLensFacet.getCompFunded.selector;
        selectors[6] = RewardRemittanceLensFacet.getRemitReservation.selector;
        selectors[7] = RewardRemittanceLensFacet.getRemitIdByMessageId.selector;
        selectors[8] = RewardRemittanceLensFacet.getRemitReservationNonce.selector;
        selectors[9] = RewardRemittanceLensFacet.getRemitPendingTotal.selector;
        selectors[10] = RewardRemittanceLensFacet.getRemitAckedTotal.selector;
        selectors[11] = RewardRemittanceLensFacet.getDayClosedByRemitId.selector;
        selectors[12] = RewardRemittanceLensFacet.getReceivedRemit.selector;
        selectors[13] = RewardRemittanceLensFacet.getRewardBudgetRemitted.selector;
        selectors[14] = RewardRemittanceLensFacet.getRewardBudgetRemittedTotal.selector;
        selectors[15] = RewardRemittanceLensFacet.getRewardBudgetRemittedGlobal.selector;
        selectors[16] = RewardRemittanceLensFacet.getRewardRemittanceKeeper.selector;
        selectors[17] = RewardRemittanceLensFacet.getRewardRemittanceReceiver.selector;
        selectors[18] = RewardRemittanceLensFacet.getRewardBudgetReceivedTotal.selector;
        selectors[19] = RewardRemittanceLensFacet.getDeliveredFreshPosition.selector;
        selectors[32] = RewardRemittanceLensFacet.getDeliveredFreshBound.selector;
        // #1434 P2-w5 — the recovery-position reads.
        selectors[20] = RewardRemittanceLensFacet.getRecoveryPosition.selector;
        selectors[21] =
            RewardRemittanceLensFacet.getRecoveredForReceipt.selector;
        selectors[22] = RewardRemittanceLensFacet
            .getStrandedReturnedCumulative
            .selector;
        selectors[23] =
            RewardRemittanceLensFacet.getStrandedReturnShortfall.selector;
        // #1566 closure 2 cutover PR 1 — the ingress-stamped packet record and
        // the UNCLASSIFIED attribution's figures.
        selectors[33] = RewardRemittanceLensFacet.getIngressPacket.selector;
        selectors[34] = RewardRemittanceLensFacet.getUnclassifiedPosition.selector;
        // #1660 r8 - moved off the mutating facet for EIP-170 headroom.
        selectors[24] = RewardRemittanceLensFacet.quoteRemitAckFee.selector;
        selectors[25] =
            RewardRemittanceLensFacet.getCeremonyTerminalLoss.selector;
        selectors[26] =
            RewardRemittanceLensFacet.getImportedOutstanding.selector;
        selectors[27] =
            RewardRemittanceLensFacet.getCeremonyRecovered.selector;
        selectors[28] =
            RewardRemittanceLensFacet.getCeremonyLoss.selector;
        selectors[29] = RewardRemittanceLensFacet
            .getRecoveryCreditForReceipt
            .selector;
        // #2459 r5 — the provisional compensation value held apart.
        selectors[36] = RewardRemittanceLensFacet.getProvisionalFreshHeld.selector;
        // #1944 consequence 1 — the delivery gate's rule (the self-staticcall
        // target) and its two operator reads.
        selectors[37] = RewardRemittanceLensFacet.dayAwaitsFreshDelivery.selector;
        selectors[38] = RewardRemittanceLensFacet.getDayDeliveryState.selector;
        selectors[31] = RewardRemittanceLensFacet.getChainRemittedRecycled.selector; // #1452
        selectors[35] = RewardRemittanceLensFacet.getRemitRoute.selector; // #2561
        // #918 — the per-day ledger, the per-day delivery record, the lane bucket.
        selectors[39] = RewardRemittanceLensFacet.getRemitDayLedger.selector;
        selectors[40] = RewardRemittanceLensFacet.getDayDeliveryParts.selector;
        selectors[41] = RewardRemittanceLensFacet.getRemitLaneBucket.selector;
        selectors[42] = RewardRemittanceLensFacet.getRemitDayFreshReserved.selector;
        selectors[43] = RewardRemittanceLensFacet.getRemitDestinationRelease.selector; // #2963
        selectors[44] = RewardRemittanceLensFacet.getRemitInboundLaneBucket.selector; // #2960
        selectors[30] = RewardRemittanceLensFacet.getRemitOpenDays.selector; // #2960; slot freed by #2828
    }

    /// #1222 M3 B2-c — mirror→Base per-loan headroom commitment report.
    ///      Mirrors `DeployDiamond._getRewardCommitmentSelectors` (keep in
    ///      sync — SelectorCoverageTest asserts the two lists match).
    function getRewardCommitmentFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](29);
        selectors[0] = RewardCommitmentFacet
            .reconcileCommitmentRemitEligibility
            .selector;
        // #1434 P2-w1 — the versioned lapse schedule + frozen day-clock
        // reads (hosted here for EIP-170 headroom; see the facet natspec).
        selectors[10] = RewardCommitmentFacet.setLapseSchedule.selector;
        selectors[11] =
            RewardCommitmentFacet.getCurrentLapseScheduleVersion.selector;
        selectors[12] = RewardCommitmentFacet.getLapseSchedule.selector;
        selectors[13] = RewardCommitmentFacet.getDayLapseClock.selector;
        selectors[14] = RewardCommitmentFacet.getDayZeroedForDest.selector;
        // #1434 P2-w3 — the compensation-quote surface: mirror accumulator
        // + dispatch, Base ingress + evidence views, resolved-zero read.
        selectors[15] =
            RewardCommitmentFacet.accumulateCompQuoteBatch.selector;
        selectors[16] =
            RewardCommitmentFacet.quoteZeroedDayCompensation.selector;
        selectors[17] = RewardCommitmentFacet.onCompQuoteReceived.selector;
        selectors[18] = RewardCommitmentFacet.getCompQuote.selector;
        selectors[19] = RewardCommitmentFacet.getCompQuoteAccum.selector;
        selectors[20] = RewardCommitmentFacet.getDayResolvedZero.selector;
        // #1636 r1 — the accumulation reset valve + the era-rotation
        // quote clear.
        selectors[21] =
            RewardCommitmentFacet.resetCompQuoteAccumulation.selector;
        selectors[22] = RewardCommitmentFacet.clearCompQuote.selector;
        // #1636 r2 — the fail-closed mirror-era registry.
        selectors[23] =
            RewardCommitmentFacet.setMirrorRewardDeployment.selector;
        selectors[24] =
            RewardCommitmentFacet.getMirrorRewardDeployment.selector;
        // #1434 P2-w4 — the lapse terminals + loss views.
        selectors[25] = RewardCommitmentFacet.lapseZeroedDay.selector;
        selectors[26] =
            RewardCommitmentFacet.lapseShortCompensatedDay.selector;
        selectors[27] = RewardCommitmentFacet.getLapsedDayLoss.selector;
        selectors[28] =
            RewardCommitmentFacet.getShortLapseDeadline.selector;
        selectors[1] = RewardCommitmentFacet.getChainDayCommitments.selector;
        selectors[2] = RewardCommitmentFacet
            .isChainDayCommitmentsComplete
            .selector;
        // #1222 M3 B2-d1 — mirror commitment-report surface.
        selectors[3] = RewardCommitmentFacet.submitCommitmentBatch.selector;
        selectors[4] = RewardCommitmentFacet.sendCommitmentReport.selector;
        selectors[5] = RewardCommitmentFacet.isDayCommitmentReady.selector;
        selectors[6] = RewardCommitmentFacet
            .resetCommitmentAccumulation
            .selector;
        selectors[7] = RewardCommitmentFacet
            .getCommitmentAccumulation
            .selector;
        selectors[8] = RewardCommitmentFacet
            .quoteCommitmentReportFee
            .selector;
        selectors[9] = RewardCommitmentFacet
            .isCommitmentReportSent
            .selector;
        return selectors;
    }

    /// #1568 C2 Mode A — repatriation accounting core.
    ///      Mirrors `DeployDiamond._getRepatriationSelectors` (keep in
    ///      sync — SelectorCoverageTest asserts the two lists match).
    function getRepatriationFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](25);
        selectors[0] = RepatriationFacet.authorizeRepatriation.selector;
        selectors[1] = RepatriationFacet.onRepatriationReturnReceived.selector;
        selectors[2] = RepatriationFacet.onRepatriationCancelAck.selector;
        selectors[3] = RepatriationFacet
            .onRepatriationInstructionReceived
            .selector;
        selectors[4] = RepatriationFacet.setRepatriationEndpoints.selector;
        selectors[5] = RepatriationFacet.getRepatriationAuthorization.selector;
        selectors[6] = RepatriationFacet.getChainRepatriationDraw.selector;
        selectors[7] = RepatriationFacet.getRepatriationPosition.selector;
        // #1568 C2 transport slice — dispatch/execute/cancel surfaces.
        selectors[8] = RepatriationFacet.sendRepatriationInstruction.selector;
        selectors[9] = RepatriationFacet.requestRepatriationCancel.selector;
        selectors[10] = RepatriationFacet
            .onRepatriationCancelInstructionReceived
            .selector;
        selectors[11] = RepatriationFacet.executeRepatriation.selector;
        selectors[12] = RepatriationFacet.sendRepatriationCancelAck.selector;
        selectors[13] = RepatriationFacet.getRepatriationInstruction.selector;
        selectors[14] = RepatriationFacet.setRepatriationTokenAdminRegistry.selector;
        selectors[15] = RepatriationFacet.getRepatriationTokenAdminRegistry.selector;
        // #1434 P2-w5 — the Mode-B stranded return dispatch.
        selectors[16] = RepatriationFacet.sendStrandedReturn.selector;
        // #917 — a retired mirror's surplus return, its Base ingress, and
        // Base's per-source record.
        selectors[17] = RepatriationFacet.sendRetiredSurplusReturn.selector;
        selectors[18] = RepatriationFacet.onRetiredSurplusReturnReceived.selector;
        selectors[19] = RepatriationFacet.getChainRetiredSurplusReturned.selector;
        // #2376 — the untyped return leg (mirror send), its Base ingress,
        // and the two per-side records.
        selectors[20] = RepatriationFacet.sendUntypedRemainderReturn.selector;
        selectors[21] = RepatriationFacet.onUntypedRemainderReturnReceived.selector;
        selectors[22] = RepatriationFacet.getChainUntypedRemainderReturned.selector;
        selectors[23] = RepatriationFacet.getUntypedRemainderReturnedCumulative.selector;
        // #3360 part B — the keeper's return of a closed day's leftover.
        selectors[24] = RepatriationFacet.returnClosedDayRemainder.selector;
    }

    function getVaultFactoryFacetSelectorsExtended()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](23);
        selectors[0] = VaultFactoryFacet.initializeVaultBeacon.selector;
        selectors[1] = VaultFactoryFacet.getOrCreateUserVault.selector;
        selectors[2] = VaultFactoryFacet.getVaultBeacon.selector;
        selectors[3] = VaultFactoryFacet.vaultDepositERC20.selector;
        selectors[6] = VaultFactoryFacet.vaultSetRentalUser.selector;
        selectors[7] = VaultFactoryFacet.vaultGetNFTUserOf.selector;
        selectors[8] = VaultFactoryFacet.vaultGetNFTUserExpires.selector;
        selectors[9] = VaultFactoryFacet.getOfferAmount.selector;
        selectors[10] = VaultFactoryFacet.vaultGetNFTQuantity.selector;
        selectors[11] = VaultFactoryFacet.getUserVaultAddress.selector;
        // T-051 / T-054 — counter chokepoint companions.
        selectors[12] = VaultFactoryFacet.vaultDepositERC20From.selector;
        selectors[13] = VaultFactoryFacet.recordVaultDepositERC20.selector;
        selectors[14] = VaultFactoryFacet.getTrackedHolding.selector;
        // RL-1 — Diamond-funded vault credit primitive (reward
        // claim-to-vault delivery).
        selectors[15] = VaultFactoryFacet.vaultCreditFromDiamondERC20.selector;
        selectors[16] = bytes4(keccak256("vaultCreditFromRewardCustodyERC20(address,address,uint256,uint256,uint256)"));
        // The four-argument credit stays as a compatibility entry (Codex #2276 r14 P2).
        selectors[17] = bytes4(keccak256("vaultCreditFromRewardCustodyERC20(address,address,uint256,uint256)"));
        selectors[4] = VaultFactoryFacet.vaultDeliverERC20From.selector;
        selectors[5] = VaultFactoryFacet.getDiamondAddress.selector;
        // VLT-751, VLT-752: the settings version and a new vault's first choices.
        selectors[18] = VaultFactoryFacet.nameSettingsVersion.selector;
        selectors[19] = VaultFactoryFacet.settingsVersion.selector;
        selectors[20] = VaultFactoryFacet.requireSettingsVersion.selector;
        selectors[21] = VaultFactoryFacet.isNewVault.selector;
        selectors[22] = VaultFactoryFacet.firstChoicesTaken.selector;
        return selectors;
    }

    // ─────────────────────────────────────────────────────────────────
    // #229 — selector helpers added so SetupTest can cut every
    // production facet from `DiamondFacetNames.cutFacetNames()`. Each
    // helper mirrors the corresponding `_get*Selectors` block in
    // `contracts/script/DeployDiamond.s.sol`; keep them in sync when
    // a selector is added or removed on the facet.
    // ─────────────────────────────────────────────────────────────────

    /// @dev Mirrors `_getOracleAdminSelectors` at
    ///      `contracts/script/DeployDiamond.s.sol` L743 (34-entry list).
    ///      All admin-gated setters + read-back getters for the
    ///      Chainlink + Tellor + API3 + DIA + Pyth oracle wiring + the
    ///      Phase 3-4 peer-protocol + tier-reference asset registries.
    function getOracleAdminFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        // Mirrors `_getOracleAdminSelectors` in DeployDiamond. #3272 part 2:
        // the pricing config is the price guard's own.
        selectors = new bytes4[](8);
        selectors[0] = OracleAdminFacet.setUniswapV3Factory.selector;
        selectors[1] = OracleAdminFacet.setPeerProtocolAddresses.selector;
        selectors[2] = OracleAdminFacet.getPeerProtocolAddresses.selector;
        selectors[3] = OracleAdminFacet.setTierReferenceAssets.selector;
        selectors[4] = OracleAdminFacet.getTierReferenceAssets.selector;
        selectors[5] = OracleAdminFacet.initializeProtocolRegistry.selector;
        selectors[6] = OracleAdminFacet.getProtocolRegistry.selector;
        selectors[7] = OracleAdminFacet.getPriceGuard.selector;
        return selectors;
    }

    /// @dev Mirrors `_getLegalSelectors` at
    ///      `contracts/script/DeployDiamond.s.sol` (#3734, #3864): ToS
    ///      acceptance, admin-side version management, the closing switch
    ///      and the opening rule's host.
    function getLegalFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = LibTestTermsCut.legalSelectors();
        return selectors;
    }

    /// @dev T-086 step 5 — `PrepayListingFacet` selectors. Hosts the
    ///      executor↔diamond trust boundary for Seaport prepay
    ///      collateral sales (see
    ///      `contracts/src/seaport/CollateralListingExecutor.sol`).
    ///      Selectors mirror `DeployDiamond._getPrepayListingSelectors`
    ///      verbatim.
    function getPrepayListingFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](11);
        selectors[10] = PrepayListingFacet.settleNftPurchase.selector;
        selectors[0] = PrepayListingFacet.getPrepayContext.selector;
        selectors[1] = PrepayListingFacet.executorFinalizePrepaySale.selector;
        selectors[2] = PrepayListingFacet.setCollateralListingExecutor.selector;
        selectors[3] = PrepayListingFacet.getCollateralListingExecutor.selector;
        // T-086 Round-8 (#358) §19.7 — 3 offer-keyed executor→diamond
        // callbacks.
        selectors[4] = PrepayListingFacet.markOfferConsumedBySale.selector;
        selectors[5] = PrepayListingFacet.recordOfferSaleProceeds.selector;
        selectors[6] = PrepayListingFacet.requireOfferListingLive.selector;
        // #3205 part 2 — the fill's just-in-time ERC-721 grant hooks.
        selectors[7] = PrepayListingFacet.executorOpenListingGrant.selector;
        selectors[8] = PrepayListingFacet.executorCloseListingGrant.selector;
        selectors[9] = PrepayListingFacet.isOfferListingLive.selector;
        return selectors;
    }

    /// @dev T-086 step 6 — `NFTPrepayListingFacet` selectors. Mirrors
    ///      `DeployDiamond._getNFTPrepayListingSelectors`. Two view
    ///      helpers (`getPrepayListingOrderHash`,
    ///      `getPrepayListingBufferBps`) are routed through the
    ///      facet so the frontend can render listing status without
    ///      reading raw storage slots.
    function getNFTPrepayListingFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](14);
        selectors[0] = NFTPrepayListingFacet.postPrepayListing.selector;
        selectors[1] = NFTPrepayListingFacet.updatePrepayListing.selector;
        selectors[2] = NFTPrepayListingFacet.cancelPrepayListing.selector;
        selectors[3] = NFTPrepayListingFacet.cancelExpiredPrepayListing.selector;
        selectors[4] = NFTPrepayListingFacet.getPrepayListingOrderHash.selector;
        selectors[5] = NFTPrepayListingFacet.getPrepayListingBufferBps.selector;
        selectors[6] = NFTPrepayListingFacet.getPrepayListingEnabled.selector;
        // T-086 Round-7 (#355) — borrower-only clearAutoListOptOut.
        selectors[7] = NFTPrepayListingFacet.clearAutoListOptOut.selector;
        // T-086 Round-7 follow-up (Codex round-13 P2 #3) — production
        // getter for the auto-list opt-out flag.
        selectors[8] = NFTPrepayListingFacet.getPrepayListingAutoListOptedOut.selector;
        // #1144 (S10 Invariant B) — loan-keyed prepay-sale sanctions sync.
        selectors[9] = NFTPrepayListingFacet.syncPrepaySaleListing.selector;
        // #2984 — the sync's own party set (keeper backstop read).
        selectors[10] = NFTPrepayListingFacet.prepaySaleListingParties.selector;
        selectors[11] = NFTPrepayListingFacet.optOutOfAutoList.selector; // #3182
        selectors[12] = NFTPrepayListingFacet.getPrepayListingDutchGraceMargin.selector; // #3185
        selectors[13] = NFTPrepayListingFacet.getPrepayListingAutoListConduit.selector; // #3185
        return selectors;
    }

    /// @dev T-086 Round-5 Block B (#309) — `NFTPrepayDutchListingFacet`
    ///      selectors. Mirrors `DeployDiamond._getNFTPrepayDutchListingSelectors`.
    function getNFTPrepayDutchListingFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](2);
        selectors[0] = NFTPrepayDutchListingFacet.postPrepayDutchListing.selector;
        selectors[1] = NFTPrepayDutchListingFacet.updatePrepayDutchListing.selector;
        return selectors;
    }

    /// @dev T-086 Round-6 / Block D (#345) — `NFTPrepayListingAtomicFacet`
    ///      selectors. ONE selector: `matchOpenSeaOffer`, the
    ///      atomic match-rotation entry point. Mirrors
    ///      `DeployDiamond._getNFTPrepayListingAtomicSelectors`.
    function getNFTPrepayListingAtomicFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](1);
        selectors[0] = NFTPrepayListingAtomicFacet.matchOpenSeaOffer.selector;
        return selectors;
    }

    /// @dev T-086 Round-7 (#355) — `NFTPrepayAutoListFacet` selectors.
    ///      ONE selector: `autoListAtFloorOnGrace`. Mirrors
    ///      `DeployDiamond._getNFTPrepayAutoListSelectors`.
    function getNFTPrepayAutoListFacetSelectors()
        public
        pure
        returns (bytes4[] memory selectors)
    {
        selectors = new bytes4[](2);
        selectors[0] = NFTPrepayAutoListFacet.autoListAtFloorOnGrace.selector;
        selectors[1] = NFTPrepayAutoListFacet.postNftSaleOrder.selector;
        return selectors;
    }
}
