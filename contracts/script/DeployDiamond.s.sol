// script/DeployDiamond.s.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultLimit} from "../src/vault/VaultLimit.sol";
import {VaultOwnLimits} from "../src/vault/VaultOwnLimits.sol";
import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {DiamondInterfacesInit} from "../src/DiamondInterfacesInit.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {DiamondLoupeFacet} from "../src/facets/DiamondLoupeFacet.sol";
import {OwnershipFacet} from "../src/facets/OwnershipFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {LibPositionTokenId} from "../src/libraries/LibPositionTokenId.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultBeacon} from "../src/VaultBeacon.sol";
import {VaultCodeSet} from "../src/vault/VaultCodeSet.sol";
import {VaultLoanLiens} from "../src/vault/VaultLoanLiens.sol";
import {AddressPlan} from "./lib/AddressPlan.sol";
import {PositionNFT} from "../src/PositionNFT.sol";
import {ProtocolRegistry} from "../src/governance/ProtocolRegistry.sol";
import {RegistryKeys} from "../src/governance/RegistryKeys.sol";
import {LaunchList} from "./lib/LaunchList.sol";
import {LaunchSettings} from "./lib/LaunchSettings.sol";
import {LaunchRows} from "./lib/LaunchRows.sol";
import {IProtocolRegistryReader} from "../src/interfaces/IProtocolRegistryReader.sol";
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
import {BasketMatchFacet} from "../src/facets/BasketMatchFacet.sol";
import {BasketSlotMatchFacet} from "../src/facets/BasketSlotMatchFacet.sol";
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
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferMutateFacet} from "../src/facets/OfferMutateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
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
import {AutoExtendChargeFacet} from "../src/facets/AutoExtendChargeFacet.sol";
import {RateAuctionFacet} from "../src/facets/RateAuctionFacet.sol";
import {RateAuctionSettleFacet} from "../src/facets/RateAuctionSettleFacet.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {EncumbranceMutateFacet} from "../src/facets/EncumbranceMutateFacet.sol";
import {SignedOfferFacet} from "../src/facets/SignedOfferFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {AggregatorAdapterFactoryFacet} from "../src/facets/AggregatorAdapterFactoryFacet.sol";
import {FlashLoanFacet} from "../src/facets/FlashLoanFacet.sol";
import {VaultRepayFacet} from "../src/facets/VaultRepayFacet.sol";
import {VaultAssetRepayFacet} from "../src/facets/VaultAssetRepayFacet.sol";
import {ReceiverFacet} from "../src/facets/ReceiverFacet.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {RiskAccessFacet} from "../src/facets/RiskAccessFacet.sol";
import {LibLaunchReadiness} from "../src/governance/LibLaunchReadiness.sol";
import {TestnetChains} from "../src/compliance/TestnetChains.sol";
import {RiskPreviewFacet} from "../src/facets/RiskPreviewFacet.sol";
import {MulticallFacet} from "../src/facets/MulticallFacet.sol";
import {FeeEntitlementFacet} from "../src/facets/FeeEntitlementFacet.sol";
import {IntentConfigFacet} from "../src/facets/IntentConfigFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {RiskSplitLiquidationFacet} from "../src/facets/RiskSplitLiquidationFacet.sol";
import {RiskDiscountedLiquidationFacet} from "../src/facets/RiskDiscountedLiquidationFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {VaultPayoutFacet} from "../src/facets/VaultPayoutFacet.sol";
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
import {OfferMaterializeFacet} from "../src/facets/OfferMaterializeFacet.sol";
import {CollectionOfferFacet} from "../src/facets/CollectionOfferFacet.sol";
import {ReadyBalanceFacet} from "../src/facets/ReadyBalanceFacet.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {RecoveryClawbackFacet} from "../src/facets/RecoveryClawbackFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {CollateralLienFacet} from "../src/facets/CollateralLienFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {IntegratorFacet} from "../src/facets/IntegratorFacet.sol";
import {StandingOfferCheckFacet} from "../src/facets/StandingOfferCheckFacet.sol";
import {ReferralFacet} from "../src/facets/ReferralFacet.sol";
import {RateLinkFacet} from "../src/facets/RateLinkFacet.sol";
import {LenderCashOutFacet} from "../src/facets/LenderCashOutFacet.sol";
import {PositionWorthFacet} from "../src/facets/PositionWorthFacet.sol";
import {FallbackMatchLegFacet} from "../src/facets/FallbackMatchLegFacet.sol";
import {OutflowLimitConfig} from "../src/governance/OutflowLimitConfig.sol";
import {IOutflowLimitConfig} from "../src/interfaces/IOutflowLimitConfig.sol";
import {PauseRecord} from "../src/governance/PauseRecord.sol";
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
import {SaleAdmissionFacet} from "../src/facets/SaleAdmissionFacet.sol";
import {IntentPreviewFacet} from "../src/facets/IntentPreviewFacet.sol";
import {ExitInstructionFacet} from "../src/facets/ExitInstructionFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {StandingInstructionPlanFacet} from "../src/facets/StandingInstructionPlanFacet.sol";
import {ExitInstructionSettingsFacet} from "../src/facets/ExitInstructionSettingsFacet.sol";
import {EarlyWithdrawalSettleFacet} from "../src/facets/EarlyWithdrawalSettleFacet.sol";
import {RewardStagingViewFacet} from "../src/facets/RewardStagingViewFacet.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {VaultOutflowTypes} from "../src/vault/VaultOutflowTypes.sol";
import {VaultProtection} from "../src/vault/VaultProtection.sol";
import {VaultRecovery} from "../src/vault/VaultRecovery.sol";
import {VaultReplacement} from "../src/vault/VaultReplacement.sol";
import {ISeaportOrderHash, IConduitController} from "../src/seaport/ISeaportOrderHash.sol";
import {CollateralListingExecutor} from "../src/seaport/CollateralListingExecutor.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {LenderIntentViewFacet} from "../src/facets/LenderIntentViewFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {TreasuryFacet} from "../src/facets/TreasuryFacet.sol";
import {PayrollFacet} from "../src/facets/PayrollFacet.sol";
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
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {MetricsDashboardFacet} from "../src/facets/MetricsDashboardFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {VPFIDiscountFacet} from "../src/facets/VPFIDiscountFacet.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
// T-087 Sub 2.C — mirror-side Diamond ingress for the cross-chain
// tier push; the `userTierCache` writer.
import {MirrorTierReceiverFacet} from "../src/facets/MirrorTierReceiverFacet.sol";
// T-087 Sub 2.D — protocol-funded mirror broadcast orchestrator.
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
import {FallbackCustodyFacet} from "../src/facets/FallbackCustodyFacet.sol";
import {SwapAttemptFacet} from "../src/facets/SwapAttemptFacet.sol";
import {TreasuryFeeFacet} from "../src/facets/TreasuryFeeFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {NotificationFeeFacet} from "../src/facets/NotificationFeeFacet.sol";
import {SaleExitVerdictFacet} from "../src/facets/SaleExitVerdictFacet.sol";
import {SellerClaimFacet} from "../src/facets/SellerClaimFacet.sol";
import {LenderRecoveryFacet} from "../src/facets/LenderRecoveryFacet.sol";
import {RefinancePayoffFacet} from "../src/facets/RefinancePayoffFacet.sol";
import {RateModelFacet} from "../src/facets/RateModelFacet.sol";
import {VaipakamNFTMetadataFacet} from "../src/facets/VaipakamNFTMetadataFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {OfferPriceGuardFacet} from "../src/facets/OfferPriceGuardFacet.sol";
import {SignedOfferMatchFacet} from "../src/facets/SignedOfferMatchFacet.sol";
import {RewardSweepWalkFacet} from "../src/facets/RewardSweepWalkFacet.sol";
import {RewardForfeitWalkFacet} from "../src/facets/RewardForfeitWalkFacet.sol";
import {RewardCompensationDispatchFacet} from "../src/facets/RewardCompensationDispatchFacet.sol";
import {RewardCommitmentFacet} from "../src/facets/RewardCommitmentFacet.sol";
import {RepatriationFacet} from "../src/facets/RepatriationFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {LegalFacet} from "../src/facets/LegalFacet.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {Deployments} from "./lib/Deployments.sol";
import {Signers, Signer} from "./lib/Signers.sol";
import {ArtifactRootBase} from "./lib/ArtifactRoot.sol";
import {FacetSelectors} from "./lib/FacetSelectors.sol";
import {StorageLayoutRecord} from "./lib/StorageLayoutRecord.sol";
import {ArtifactDeploy} from "./lib/ArtifactDeploy.sol";
import {AggregatorAdapterImplementation} from "../src/AggregatorAdapterImplementation.sol";
import {FeedRegistryDeployment} from "./lib/FeedRegistryDeployment.sol";
import {PriceGuardDeployment} from "./lib/PriceGuardDeployment.sol";
import {PriceGuardReader} from "../src/oracle/PriceGuardReader.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {RateReference} from "../src/oracle/reference/RateReference.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {RegistryKeys} from "../src/governance/RegistryKeys.sol";
import {EnvNumbers} from "./lib/EnvNumbers.sol";

contract DeployDiamond is Script, ArtifactRootBase {
    /// @dev #3204 — the VaultBeacon deployed in step 5c, kept in storage so
    ///      the artifact step reads it without widening `runWith`'s frame.
    address internal vaultBeacon;
    /// @dev #3205 — the PositionNFT core deployed in step 5d.
    address internal positionNFT;
    /// @notice #3272 — the ProtocolRegistry deployed in step 5c-ii; #3205
    ///         part 2 builds the vault code (5d) against it.
    address public protocolRegistry;
    /// @notice #3272 — the PriceGuard built in step 5c-ii, and the feed
    ///         registry it reads (recorded only when this run created it).
    address public priceGuard;
    /// @notice #3337 part 1 — the RateReference built with the registry.
    address public rateReference;
    /// @notice #3206 — the withdrawal limit settings the registry names.
    address public outflowLimitConfig;
    /// @notice #4230 — the record of the platform's manual pauses.
    address public pauseRecord;
    /// @dev #4230 — the vault's own line of the withdrawal limit (5d).
    address public vaultLimit;
    /// @dev #4230 — the owner's own withdrawal settings, in the vault (5d).
    address public vaultOwnLimits;
    address public feedRegistry;
    bool internal feedRegistryCreated;
    /// @dev #3272 — the inputs {setPriceGuardInputs} names.
    address internal _feedRegistryGuardian;
    PriceGuardDeployment.Inputs internal _priceGuardInputs;
    /// @dev #3379 B2 — the VaultProtection code fixed in the vault code (5d).
    address internal vaultProtection;
    address internal vaultRecovery;
    address internal vaultReplacement;
    /// @dev Deploy step 4 — the Seaport and listing conduit the vault code
    ///      fixes (5d), recorded so the collateral listing executor (5d-i)
    ///      approves exactly that conduit on exactly that Seaport.
    address internal _vaultSeaport;
    address internal _vaultConduit;
    /// @dev Deploy step 4 — the collateral listing executor proxy (5d-i).
    address public collateralListingExecutor;
    /// @dev OpenZeppelin's Initializable namespace (ERC-7201); a template
    ///      whose initializers are disabled reads `type(uint64).max` there.
    bytes32 internal constant _OZ_INITIALIZABLE_SLOT =
        0xf0c57e16840df040f15088dc2f81fe391c3923bec73e23a9662efc9c229c6a00;

    // ── Deployed addresses (logged at the end) ──────────────────────────
    // `public` so the deploy-integration test (Issue #72) can read the
    // built Diamond after calling `run()` — the script's own
    // `Deployments.writeDiamond(...)` artifact path is FS-write and only
    // useful for downstream operator scripts; an in-process test reads
    // the storage var directly.
    address public diamond;
    address public diamondCutFacet;

    /// @notice Operator entry point — reads `ADMIN_ADDRESS`,
    ///         `TREASURY_ADDRESS` and the deployer signer (`Signers`) from env
    ///         and delegates to the body {runWith} shares. Foundry's `forge script
    ///         DeployDiamond --ffi --broadcast` invokes this (the storage-layout
    ///         record in {runWith} needs `--ffi`).
    /// @dev    #947 — when `ADMIN_PRIVATE_KEY` is also set (every deploy
    ///         wrapper requires it), `ADMIN_ADDRESS` must be that key's
    ///         address. Step 6 moves every role and the Diamond's ownership
    ///         to `ADMIN_ADDRESS` and the deployer then renounces everything,
    ///         so a mistyped address would leave the new Diamond owned by a
    ///         key nobody running the deploy holds. Checked before anything
    ///         is deployed.
    function run() external virtual {
        address admin = vm.envAddress("ADMIN_ADDRESS");
        // #947 / #3891 — resolving the admin signer proves ADMIN_ADDRESS is
        // the address of ADMIN_PRIVATE_KEY whenever a key is supplied
        // (`Signers.roleOr` refuses a mismatch); a rehearsal reads no key.
        Signers.roleOr("ADMIN");
        setPriceGuardInputs(vm.envOr("PAUSER_ADDRESS", address(0)), PriceGuardDeployment.fromEnv());
        _deployWith(admin, vm.envAddress("TREASURY_ADDRESS"), Signers.role("DEPLOYER"));
    }

    /// @notice #3272 — the feed registry's guardian (the Pauser Safe; zero =
    ///         none named) and the PriceGuard's inputs, which {run} reads from
    ///         the env. Script state, not env, so {runWith} reads no env of
    ///         its own (the #72 rule below) and an in-process deploy names
    ///         them directly. Unset: a testnet guard with only the registry;
    ///         a production chain refuses.
    function setPriceGuardInputs(address feedRegistryGuardian, PriceGuardDeployment.Inputs memory inputs) public {
        _feedRegistryGuardian = feedRegistryGuardian;
        _priceGuardInputs = inputs;
    }

    /// @notice #947 — refuses an admin address that is not the address of
    ///         the admin key the operator supplied. A zero key means none
    ///         was supplied and nothing can be compared.
    function requireAdminIsKey(address admin, uint256 adminKey) public pure {
        require(
            adminKey == 0 || vm.addr(adminKey) == admin,
            "DeployDiamond: ADMIN_ADDRESS is not the address of ADMIN_PRIVATE_KEY - fix the typo before every role is handed to it"
        );
    }


    /// @notice The completeness assertion, as `Deployments.finalizeArtifact`
    ///         runs it: the reason the artifact fails to record a facet the
    ///         Diamond routes, or the empty string.
    ///
    /// @dev    **Why it REPORTS rather than reverts.** `finalizeArtifact` must
    ///         put the operator's artifact back however the check fails, and
    ///         then revert. #2253 did that by reverting here and catching the
    ///         revert across an external call to this contract; Foundry's
    ///         script runner refuses every call to the script contract, so that
    ///         version stopped every real `forge script` deploy before its
    ///         first transaction while `forge test`, which has no such guard,
    ///         stayed green (#2347). A check that cannot revert needs no
    ///         boundary to catch it.
    ///
    ///         **Why it is VIRTUAL.** #2253 r2 found the completeness check
    ///         unguarded in the other direction: deleting its call from Step 7b
    ///         left the whole deploy-artifact suite green, because those tests
    ///         read the artifact independently and assert the same property. A
    ///         fix that nothing fails without is not covered, however carefully
    ///         the check itself is written. So the CALL SITE has to be
    ///         observable, and a probe overrides this to observe it — or to
    ///         force a failure and watch the restore.
    ///
    ///         **What the `1 too deep in the stack` failures were NOT.** An
    ///         earlier revision of this comment claimed `runWith` leaves a
    ///         subclass zero spare slots, so an `internal` hook could not be an
    ///         override seam. That is unsupported and is very likely wrong; it
    ///         is corrected here rather than deleted, because it is the kind of
    ///         plausible-sounding mechanism that gets rediscovered. The probes
    ///         each carried an unannotated assembly block, which cost the WHOLE
    ///         contract viaIR's stack-to-memory mover and surfaced as a
    ///         too-deep frame elsewhere. The rule is in CLAUDE.md's "1 too deep
    ///         in the stack" section and is deliberately not summarised here.
    function _facetRecordingFailure(address[] memory expected)
        internal
        virtual
        returns (string memory)
    {
        return Deployments.facetRecordingFailure(expected);
    }

    /// @dev Restore the snapshot. `internal` so a test probe replicating the
    ///      deploy's failure path uses the SAME restore the deploy uses, rather
    ///      than a copy that could drift from it.
    function restoreArtifactForTest() internal {
        (string memory prior, bool existed) = Deployments.callerSnapshot();
        Deployments.restoreArtifact(prior, existed);
    }


    /// @notice Parameterised entry point — same deploy logic, but admin /
    ///         treasury / deployer-key are passed directly instead of read
    ///         from env vars.
    /// @dev    Issue #72 — env-var-driven invocation races under Foundry's
    ///         default-parallel test runner (`vm.setEnv` writes to the
    ///         PROCESS env, shared across every test thread, so two tests
    ///         calling `run()` concurrently with different admins can
    ///         clobber each other's `ADMIN_ADDRESS` mid-broadcast). The
    ///         deploy-integration test calls `runWith(...)` directly to
    ///         pass admin / treasury / deployer-key as Solidity args — no
    ///         env-var round-trip, no parallel-test race. Production
    ///         `forge script` invocations keep using `run()` and are
    ///         unaffected.
    /// @dev #3272 — the chain's feed registry (recorded, or created here) and
    ///      the PriceGuard built on it. Kept out of `runWith` so its frame
    ///      stays within the stack budget; the results land in storage.
    function _deployPriceGuard(address admin) internal {
        (feedRegistry, feedRegistryCreated) = FeedRegistryDeployment.createOrReuse(admin, _feedRegistryGuardian);
        console.log("Feed registry:", feedRegistry);
        priceGuard = PriceGuardDeployment.deploy(admin, feedRegistry, _priceGuardInputs);
    }

    /// @dev Owner security review of #3489 — a vault tells a genuine vault
    ///      from a look-alike by address: the CREATE2 address its creation
    ///      owner derives under the beacon's `PROXY_INIT_CODE_HASH`. That
    ///      holds only while the factory deploys the same BeaconProxy code the
    ///      beacon hashed. So the deploy has the Diamond create one probe vault
    ///      in a simulated state (after `vm.stopBroadcast()`, between a
    ///      snapshot and its revert, so nothing reaches the chain) and requires
    ///      the address it lands at to be the derived one.
    /// @dev The Diamond is born paused (#945) and a pause refuses the public
    ///      creation step (VLT-202), and before the launch no unpause may
    ///      lift that, so inside the same discarded snapshot the pause flag is
    ///      cleared in storage first. The snapshot's revert restores it with
    ///      everything else.
    function _requireVaultAddressDerivation(address diamond_) internal {
        address probe = address(uint160(uint256(keccak256("vaipakam.deploy.vault-derivation-probe"))));
        uint256 snap = vm.snapshotState();
        vm.store(diamond_, LibPausable.PAUSABLE_STORAGE_POSITION, bytes32(0));
        address created = VaultFactoryFacet(diamond_).getOrCreateUserVault(probe);
        address derived = VaipakamVaultImplementation(created).vaultAddressOf(probe);
        vm.revertToState(snap);
        require(
            created == derived,
            "DeployDiamond: a vault's CREATE2 address does not match the beacon's derivation"
        );
    }

    function runWith(
        address admin,
        address treasury,
        uint256 deployerKey
    ) public {
        _deployWith(admin, treasury, Signers.fromKey("DEPLOYER", deployerKey));
    }

    /// @dev The body of {run} and {runWith}. Every broadcast goes through
    ///      `Signers` (#3891): a real run signs with the deployer key, a
    ///      rehearsal as the impersonated deployer address.
    function _deployWith(
        address admin,
        address treasury,
        Signer memory deployer
    ) internal {
        address deployerAddr = deployer.addr;

        // #947 — Step 6 hands every role and the ERC-173 ownership to
        // `admin`, then the deployer renounces everything, with nothing in
        // between to undo it. So the admin is checked here, before anything
        // is deployed: the zero address would leave the Diamond with no
        // owner and no role holder at all. On a production chain the admin
        // must also be a different key from the deployer: the runbook's
        // topology is a throwaway deployer that ends with no role, and an
        // admin equal to it skips the Step 6 handover entirely.
        require(admin != address(0), "DeployDiamond: admin is the zero address - every role and the ownership would be lost");
        require(
            admin != deployerAddr || !Deployments.requiresProductionGovernance(),
            "DeployDiamond: on a production chain the admin must not be the deployer key"
        );

        // #2070 r27 P1 — a live broadcast carrying DEPLOY_SKIP_ARTIFACTS is
        // refused HERE, before anything is deployed: the simulation fails, so
        // no transaction is sent and no Diamond reaches a chain unrecorded.
        //
        // #2092 item 1 — a run that writes the artifact also writes the chain's
        // storage-layout record and its anchor at the end of Step 7 (the layout
        // every later in-place refresh of this Diamond is checked against;
        // {StorageLayoutRecord}). Both guard calls go through ffi, so such a
        // run needs `--ffi`. This precondition runs FIRST, before any
        // transaction and any artifact write: a run without `--ffi`, or from a
        // checkout whose golden layout is stale, is refused while nothing has
        // changed, rather than after `addresses.json` already names the new
        // Diamond. In `runWith`, not `run`, so `--sig runWith(...)` cannot skip
        // it; `forge test` and a redirected artifact root skip it by the
        // library's own rule ({StorageLayoutRecord.active}).
        if (Deployments.artifactWritesEnabled()) StorageLayoutRecord.requireCurrentGolden("DeployDiamond");

        console.log("=== Vaipakam Diamond Deployment ===");
        console.log("Admin:   ", admin);
        console.log("Treasury:", treasury);
        console.log("Deployer:", deployerAddr);

        // #4365 — who deploys the plan rows (the Diamond, PositionNFT and the
        // VaultBeacon): the cold PLAN_CALLER key, required on a production
        // chain, else the deployer.
        Signer memory planCaller = AddressPlan.caller(deployer);
        console.log("Plan caller:", planCaller.addr);

        Signers.start(deployer);

        // ── Step 1: Deploy all facets ───────────────────────────────────
        DiamondCutFacet cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        DiamondLoupeFacet loupeFacet = DiamondLoupeFacet(ArtifactDeploy.deploy(type(DiamondLoupeFacet).name));
        OwnershipFacet ownershipFacet = OwnershipFacet(ArtifactDeploy.deploy(type(OwnershipFacet).name));
        AccessControlFacet accessControlFacet = AccessControlFacet(ArtifactDeploy.deploy(type(AccessControlFacet).name));
        AdminFacet adminFacet = AdminFacet(ArtifactDeploy.deploy(type(AdminFacet).name));
        ProfileFacet profileFacet = ProfileFacet(ArtifactDeploy.deploy(type(ProfileFacet).name));
        OracleFacet oracleFacet = OracleFacet(ArtifactDeploy.deploy(type(OracleFacet).name));
        OracleAdminFacet oracleAdminFacet = OracleAdminFacet(ArtifactDeploy.deploy(type(OracleAdminFacet).name));
        VaipakamNFTFacet nftFacet = VaipakamNFTFacet(ArtifactDeploy.deploy(type(VaipakamNFTFacet).name));
        VaultFactoryFacet vaultFactoryFacet = VaultFactoryFacet(ArtifactDeploy.deploy(type(VaultFactoryFacet).name));
        OfferCreateFacet offerCreateFacet = OfferCreateFacet(ArtifactDeploy.deploy(type(OfferCreateFacet).name));
        // T-086 Round-8 (#358) — borrow-OR-sell parallel-sale facet
        // (carved off OfferCreateFacet — see _getOfferParallelSaleSelectors).
        OfferParallelSaleFacet offerParallelSaleFacet = OfferParallelSaleFacet(ArtifactDeploy.deploy(type(OfferParallelSaleFacet).name));
        OfferAcceptFacet offerAcceptFacet = OfferAcceptFacet(ArtifactDeploy.deploy(type(OfferAcceptFacet).name));
        // #1835 — the borrower-LIF charge + net delivery, split out of
        // OfferAcceptFacet for EIP-170 headroom (24,412 of 24,576 bytes used).
        OfferAcceptFeeFacet offerAcceptFeeFacet = OfferAcceptFeeFacet(ArtifactDeploy.deploy(type(OfferAcceptFeeFacet).name));
        // #3851 — the accept-terms check, split out of OfferAcceptFacet for
        // EIP-170 headroom.
        OfferAcceptTermsFacet offerAcceptTermsFacet = OfferAcceptTermsFacet(ArtifactDeploy.deploy(type(OfferAcceptTermsFacet).name));
        OfferPreviewFacet offerPreviewFacet = OfferPreviewFacet(ArtifactDeploy.deploy(type(OfferPreviewFacet).name));
        // Range Orders Phase 1 EIP-170 split: matchOffers + previewMatch
        // live on a separate facet to keep OfferFacet under the
        // 24576-byte runtime-bytecode ceiling.
        OfferMatchFacet offerMatchFacet = OfferMatchFacet(ArtifactDeploy.deploy(type(OfferMatchFacet).name));
        // Same EIP-170 pressure split out cancelOffer + read views into
        // OfferCancelFacet. Selectors land on the diamond identically;
        // frontend / keeper-bot bindings unaffected by the move.
        OfferCancelFacet offerCancelFacet = OfferCancelFacet(ArtifactDeploy.deploy(type(OfferCancelFacet).name));
        // #193 — in-place offer modification surface. Carved into its
        // own facet for the same EIP-170 reason the cancel + match
        // halves were; selectors land on the diamond identically.
        OfferMutateFacet offerMutateFacet = OfferMutateFacet(ArtifactDeploy.deploy(type(OfferMutateFacet).name));
        LoanFacet loanFacet = LoanFacet(ArtifactDeploy.deploy(type(LoanFacet).name));
        // #3851 — the loan's opening record, split out of LoanFacet for
        // EIP-170 headroom.
        LoanOpenRecordFacet loanOpenRecordFacet = LoanOpenRecordFacet(ArtifactDeploy.deploy(type(LoanOpenRecordFacet).name));
        // #4475 — the cadence rule's host, split off OfferPreviewFacet for
        // EIP-170 headroom.
        CadenceAdmissionFacet cadenceAdmissionFacet =
            CadenceAdmissionFacet(ArtifactDeploy.deploy(type(CadenceAdmissionFacet).name));
        // #4537 — basket loans: the switch and the collateral reads.
        BasketFacet basketFacet = BasketFacet(ArtifactDeploy.deploy(type(BasketFacet).name));
        BasketOfferFacet basketOfferFacet = BasketOfferFacet(ArtifactDeploy.deploy(type(BasketOfferFacet).name));
        // #4537 A3b — opening a basket loan's collateral, and the basket accept.
        BasketLoanFacet basketLoanFacet = BasketLoanFacet(ArtifactDeploy.deploy(type(BasketLoanFacet).name));
        BasketAcceptFacet basketAcceptFacet = BasketAcceptFacet(ArtifactDeploy.deploy(type(BasketAcceptFacet).name));
        // #4537 A3c — accepting a lender's signed basket offer.
        BasketSignedOfferFacet basketSignedOfferFacet = BasketSignedOfferFacet(ArtifactDeploy.deploy(type(BasketSignedOfferFacet).name));
        // #4537 A3d — a lender's basket Auto-lend slot.
        BasketSlotFacet basketSlotFacet = BasketSlotFacet(ArtifactDeploy.deploy(type(BasketSlotFacet).name));
        BasketSaleFacet basketSaleFacet = BasketSaleFacet(ArtifactDeploy.deploy(type(BasketSaleFacet).name));
        BasketLiquidationFacet basketLiquidationFacet =
            BasketLiquidationFacet(ArtifactDeploy.deploy(type(BasketLiquidationFacet).name));
        BasketReduceFacet basketReduceFacet = BasketReduceFacet(ArtifactDeploy.deploy(type(BasketReduceFacet).name));
        BasketReduceSaleFacet basketReduceSaleFacet =
            BasketReduceSaleFacet(ArtifactDeploy.deploy(type(BasketReduceSaleFacet).name));
        // #4537 part C3 — the basket steps that leave the loan open.
        BasketOpenSaleFacet basketOpenSaleFacet =
            BasketOpenSaleFacet(ArtifactDeploy.deploy(type(BasketOpenSaleFacet).name));
        BasketOpenStepFacet basketOpenStepFacet =
            BasketOpenStepFacet(ArtifactDeploy.deploy(type(BasketOpenStepFacet).name));
        BasketHolderStepFacet basketHolderStepFacet =
            BasketHolderStepFacet(ArtifactDeploy.deploy(type(BasketHolderStepFacet).name));
        // #4537 part C3c — the exit instruction run on a basket, and its plan.
        BasketExitFacet basketExitFacet = BasketExitFacet(ArtifactDeploy.deploy(type(BasketExitFacet).name));
        BasketExitPlanFacet basketExitPlanFacet =
            BasketExitPlanFacet(ArtifactDeploy.deploy(type(BasketExitPlanFacet).name));
        // #4537 part C4 — a basket close-out with a leg that could not be sold.
        BasketInKindFacet basketInKindFacet =
            BasketInKindFacet(ArtifactDeploy.deploy(type(BasketInKindFacet).name));
        SignedCollectionOfferFacet signedCollectionOfferFacet =
            SignedCollectionOfferFacet(ArtifactDeploy.deploy(type(SignedCollectionOfferFacet).name));
        // #4734 — the offer-to-offer match preview, split off OfferMatchFacet.
        MatchPreviewFacet matchPreviewFacet = MatchPreviewFacet(ArtifactDeploy.deploy(type(MatchPreviewFacet).name));
        // #4537 A3b-2 — matching a lender basket offer with a borrower basket offer.
        BasketMatchFacet basketMatchFacet = BasketMatchFacet(ArtifactDeploy.deploy(type(BasketMatchFacet).name));
        BasketSlotMatchFacet basketSlotMatchFacet =
            BasketSlotMatchFacet(ArtifactDeploy.deploy(type(BasketSlotMatchFacet).name));
        RepayFacet repayFacet = RepayFacet(ArtifactDeploy.deploy(type(RepayFacet).name));
        RepayPeriodicFacet repayPeriodicFacet = RepayPeriodicFacet(ArtifactDeploy.deploy(type(RepayPeriodicFacet).name));
        SwapToRepayFacet swapToRepayFacet = SwapToRepayFacet(ArtifactDeploy.deploy(type(SwapToRepayFacet).name));
        // #2416 — the partial swap-to-repay route, split off for EIP-170.
        SwapToRepayPartialFacet swapToRepayPartialFacet = SwapToRepayPartialFacet(ArtifactDeploy.deploy(type(SwapToRepayPartialFacet).name));
        // T-090 v1.1 (#389) — intent-based swap-to-repay sibling facet.
        SwapToRepayIntentFacet swapToRepayIntentFacet = SwapToRepayIntentFacet(ArtifactDeploy.deploy(type(SwapToRepayIntentFacet).name));
        // T-087 Sub 3.B — the 1inch LOP v4 callback dispatcher;
        // owns preInteraction / postInteraction / isValidSignature
        // for BOTH the repay path and the buyback path.
        IntentDispatchFacet intentDispatchFacet = IntentDispatchFacet(ArtifactDeploy.deploy(type(IntentDispatchFacet).name));
        // T-092 Phase 1 (#499) — consent surface for auto-lend /
        // auto-refinance / auto-extend. Setters + readers only;
        // Phase 2/3 wire the caps into RefinanceFacet + add the
        // extendLoanInPlace executor.
        AutoLifecycleFacet autoLifecycleFacet = AutoLifecycleFacet(ArtifactDeploy.deploy(type(AutoLifecycleFacet).name));
        // #3410 — the consent and caps surface, split out of AutoLifecycleFacet.
        AutoLifecycleSettingsFacet autoLifecycleSettingsFacet =
            AutoLifecycleSettingsFacet(ArtifactDeploy.deploy(type(AutoLifecycleSettingsFacet).name));
        // #407 PR 2 — thin cross-facet mutate surface for the
        // vault encumbrance sub-ledger; see facet natspec.
        EncumbranceMutateFacet encumbranceMutateFacet = EncumbranceMutateFacet(ArtifactDeploy.deploy(type(EncumbranceMutateFacet).name));
        // #1132 (S10 central enforcement) — diamond-internal host that performs
        // a loan's TERMINAL status transition AND records both holders'
        // fail-closed frozen-claimant markers in one place; see facet natspec.
        // #396 v0.5 — gasless signed off-chain offer book fill surface.
        SignedOfferFacet signedOfferFacet = SignedOfferFacet(ArtifactDeploy.deploy(type(SignedOfferFacet).name));
        // #393 v1 — LenderIntentVault standing-terms surface.
        LenderIntentFacet lenderIntentFacet = LenderIntentFacet(ArtifactDeploy.deploy(type(LenderIntentFacet).name));
        // #398 v1.5 — per-aggregator ERC-4626 adapter factory.
        AggregatorAdapterFactoryFacet aggregatorAdapterFactoryFacet =
            AggregatorAdapterFactoryFacet(ArtifactDeploy.deploy(type(AggregatorAdapterFactoryFacet).name));
        ReceiverFacet receiverFacet = ReceiverFacet(ArtifactDeploy.deploy(type(ReceiverFacet).name));
        ConsolidationFacet consolidationFacet = ConsolidationFacet(ArtifactDeploy.deploy(type(ConsolidationFacet).name));
        // #671 — self-sovereign progressive risk-access facet.
        RiskAccessFacet riskAccessFacet = RiskAccessFacet(ArtifactDeploy.deploy(type(RiskAccessFacet).name));
        // #1104 — read-only risk preview cluster + cross-facet gate asserts,
        // split off RiskAccessFacet for EIP-170 headroom.
        RiskPreviewFacet riskPreviewFacet = RiskPreviewFacet(ArtifactDeploy.deploy(type(RiskPreviewFacet).name));
        // #1212 (E-10 Claim-All) — generic best-effort delegatecall batcher.
        MulticallFacet multicallFacet = MulticallFacet(ArtifactDeploy.deploy(type(MulticallFacet).name));
        // #1347 (M2 PR-5a/5b) — Full VPFI tariff surface.
        FeeEntitlementFacet feeEntitlementFacet = FeeEntitlementFacet(ArtifactDeploy.deploy(type(FeeEntitlementFacet).name));
        // T-090 v1.1 (#389) — intent-based swap-to-repay config knobs.
        // Carved off `ConfigFacet` after the round-2 PR #420 CI block
        // pushed it past EIP-170.
        IntentConfigFacet intentConfigFacet = IntentConfigFacet(ArtifactDeploy.deploy(type(IntentConfigFacet).name));
        DefaultedFacet defaultedFacet = DefaultedFacet(ArtifactDeploy.deploy(type(DefaultedFacet).name));
        RiskFacet riskFacet = RiskFacet(ArtifactDeploy.deploy(type(RiskFacet).name));
        RiskMatchLiquidationFacet riskMatchLiquidationFacet =
            RiskMatchLiquidationFacet(ArtifactDeploy.deploy(type(RiskMatchLiquidationFacet).name));
        RiskSplitLiquidationFacet riskSplitLiquidationFacet =
            RiskSplitLiquidationFacet(ArtifactDeploy.deploy(type(RiskSplitLiquidationFacet).name));
        // The discounted liquidation route, moved off RiskFacet for EIP-170
        // headroom (same selector).
        RiskDiscountedLiquidationFacet riskDiscountedLiquidationFacet =
            RiskDiscountedLiquidationFacet(ArtifactDeploy.deploy(type(RiskDiscountedLiquidationFacet).name));
        // Protected account mode and the depository vault.
        ProtectedAccountFacet protectedAccountFacet = ProtectedAccountFacet(ArtifactDeploy.deploy(type(ProtectedAccountFacet).name));
        VaultPayoutFacet vaultPayoutFacet = VaultPayoutFacet(ArtifactDeploy.deploy(type(VaultPayoutFacet).name));
        VaultDepositoryFacet vaultDepositoryFacet = VaultDepositoryFacet(ArtifactDeploy.deploy(type(VaultDepositoryFacet).name));
        // #3242 — the offer book's entry step, split off OfferCreateFacet (EIP-170).
        OfferBookFacet offerBookFacet = OfferBookFacet(ArtifactDeploy.deploy(type(OfferBookFacet).name));
        // #3359 — the forced-sale floor rule and its hourly price checkpoints.
        SaleFloorFacet saleFloorFacet = SaleFloorFacet(ArtifactDeploy.deploy(type(SaleFloorFacet).name));
        // #3205 part 2 — the one vault outflow policy host.
        VaultOutflowFacet vaultOutflowFacet = VaultOutflowFacet(ArtifactDeploy.deploy(type(VaultOutflowFacet).name));
        ClaimFacet claimFacet = ClaimFacet(ArtifactDeploy.deploy(type(ClaimFacet).name));
        AddCollateralFacet addCollateralFacet = AddCollateralFacet(ArtifactDeploy.deploy(type(AddCollateralFacet).name));
        TreasuryFacet treasuryFacet = TreasuryFacet(ArtifactDeploy.deploy(type(TreasuryFacet).name));
        PayrollFacet payrollFacet = PayrollFacet(ArtifactDeploy.deploy(type(PayrollFacet).name));
        EarlyWithdrawalFacet earlyWithdrawalFacet = EarlyWithdrawalFacet(ArtifactDeploy.deploy(type(EarlyWithdrawalFacet).name));
        EarlyWithdrawalDirectFacet earlyWithdrawalDirectFacet = EarlyWithdrawalDirectFacet(ArtifactDeploy.deploy(type(EarlyWithdrawalDirectFacet).name));
        PartialWithdrawalFacet partialWithdrawalFacet = PartialWithdrawalFacet(ArtifactDeploy.deploy(type(PartialWithdrawalFacet).name));
        PrecloseFacet precloseFacet = PrecloseFacet(ArtifactDeploy.deploy(type(PrecloseFacet).name));
        // #3410 — the offset route, split out of PrecloseFacet.
        PrecloseOffsetFacet precloseOffsetFacet = PrecloseOffsetFacet(ArtifactDeploy.deploy(type(PrecloseOffsetFacet).name));
        PrepayListingFacet prepayListingFacet = PrepayListingFacet(ArtifactDeploy.deploy(type(PrepayListingFacet).name));
        NFTPrepayListingFacet nftPrepayListingFacet = NFTPrepayListingFacet(ArtifactDeploy.deploy(type(NFTPrepayListingFacet).name));
        NFTPrepayDutchListingFacet nftPrepayDutchListingFacet = NFTPrepayDutchListingFacet(ArtifactDeploy.deploy(type(NFTPrepayDutchListingFacet).name));
        NFTPrepayListingAtomicFacet nftPrepayListingAtomicFacet = NFTPrepayListingAtomicFacet(ArtifactDeploy.deploy(type(NFTPrepayListingAtomicFacet).name));
        NFTPrepayAutoListFacet nftPrepayAutoListFacet = NFTPrepayAutoListFacet(ArtifactDeploy.deploy(type(NFTPrepayAutoListFacet).name));
        RefinanceFacet refinanceFacet = RefinanceFacet(ArtifactDeploy.deploy(type(RefinanceFacet).name));
        MetricsFacet metricsFacet = MetricsFacet(ArtifactDeploy.deploy(type(MetricsFacet).name));
        MetricsDashboardFacet metricsDashboardFacet = MetricsDashboardFacet(ArtifactDeploy.deploy(type(MetricsDashboardFacet).name));
        VPFITokenFacet vpfiTokenFacet = VPFITokenFacet(ArtifactDeploy.deploy(type(VPFITokenFacet).name));
        VPFIDiscountFacet vpfiDiscountFacet = VPFIDiscountFacet(ArtifactDeploy.deploy(type(VPFIDiscountFacet).name));
        VPFIDiscountAccumulatorFacet vpfiDiscountAccumulatorFacet =
            VPFIDiscountAccumulatorFacet(ArtifactDeploy.deploy(type(VPFIDiscountAccumulatorFacet).name));
        // T-087 Sub 2.C — mirror-side tier-push receiver facet.
        MirrorTierReceiverFacet mirrorTierReceiverFacet =
            MirrorTierReceiverFacet(ArtifactDeploy.deploy(type(MirrorTierReceiverFacet).name));
        // T-087 Sub 2.D — protocol-funded mirror broadcast orchestrator.
        ProtocolBroadcastFacet protocolBroadcastFacet =
            ProtocolBroadcastFacet(ArtifactDeploy.deploy(type(ProtocolBroadcastFacet).name));
        InteractionRewardsFacet interactionRewardsFacet = InteractionRewardsFacet(ArtifactDeploy.deploy(type(InteractionRewardsFacet).name));
        // #1351 slice 2c — the CLAIM entry points live on their own facet so the
        // ShareOfPool day walk (~5.8 KB inlined) has EIP-170 room.
        RewardClaimFacet rewardClaimFacet = RewardClaimFacet(ArtifactDeploy.deploy(type(RewardClaimFacet).name));
        RewardHorizonSweepFacet rewardHorizonSweepFacet =
            RewardHorizonSweepFacet(ArtifactDeploy.deploy(type(RewardHorizonSweepFacet).name));
        PerkFacet perkFacet = PerkFacet(ArtifactDeploy.deploy(type(PerkFacet).name));
        RewardBroadcastFacet rewardBroadcastFacet = RewardBroadcastFacet(ArtifactDeploy.deploy(type(RewardBroadcastFacet).name));
        // #1306 follow-up — read-only lens carved off InteractionRewardsFacet
        // for EIP-170 headroom (view/getter surface only, shared storage).
        InteractionRewardsLensFacet interactionRewardsLensFacet =
            InteractionRewardsLensFacet(ArtifactDeploy.deploy(type(InteractionRewardsLensFacet).name));
        RewardReporterFacet rewardReporterFacet = RewardReporterFacet(ArtifactDeploy.deploy(type(RewardReporterFacet).name));
        RewardAggregatorFacet rewardAggregatorFacet = RewardAggregatorFacet(ArtifactDeploy.deploy(type(RewardAggregatorFacet).name));
        RewardRemittanceFacet rewardRemittanceFacet = RewardRemittanceFacet(ArtifactDeploy.deploy(type(RewardRemittanceFacet).name));
        RewardRemittanceLensFacet rewardRemittanceLensFacet = RewardRemittanceLensFacet(ArtifactDeploy.deploy(type(RewardRemittanceLensFacet).name));
        RewardRemitDestinationFacet rewardRemitDestinationFacet = RewardRemitDestinationFacet(ArtifactDeploy.deploy(type(RewardRemitDestinationFacet).name));
        // #1566 slice 4 PR A — custody lifecycle and ledger views.
        RewardCustodyFacet rewardCustodyFacet = RewardCustodyFacet(ArtifactDeploy.deploy(type(RewardCustodyFacet).name));
        // #1566 closure 2 cutover PR 2 — the legacy reconciliation epoch.
        RewardReconciliationFacet rewardReconciliationFacet = RewardReconciliationFacet(ArtifactDeploy.deploy(type(RewardReconciliationFacet).name));
        // #1566 transport epochs PR 3a — the mirror-side ingress half of the remittance facet.
        RewardIngressFacet rewardIngressFacet = RewardIngressFacet(ArtifactDeploy.deploy(type(RewardIngressFacet).name));
        RewardEpochFacet rewardEpochFacet = RewardEpochFacet(ArtifactDeploy.deploy(type(RewardEpochFacet).name));
        // 3b-ii-A (Codex #2276 r2) — the epochs' engine-inlining reads, hosted apart.
        RewardEpochViewFacet rewardEpochViewFacet = RewardEpochViewFacet(ArtifactDeploy.deploy(type(RewardEpochViewFacet).name));
        // 3b-ii-A2 (#2305) — the claim's entry walk, hosted; the staging machinery's home.
        RewardStagingFacet rewardStagingFacet = RewardStagingFacet(ArtifactDeploy.deploy(type(RewardStagingFacet).name));
        // 3b-ii-A2 (#2305) — the settle walks' hosts (one per walk), refreshed with their facades.
        RewardClaimWalkFacet rewardClaimWalkFacet = RewardClaimWalkFacet(ArtifactDeploy.deploy(type(RewardClaimWalkFacet).name));
        RewardSweepWalkFacet rewardSweepWalkFacet = RewardSweepWalkFacet(ArtifactDeploy.deploy(type(RewardSweepWalkFacet).name));
        RewardForfeitWalkFacet rewardForfeitWalkFacet = RewardForfeitWalkFacet(ArtifactDeploy.deploy(type(RewardForfeitWalkFacet).name));
        // 3b-ii-A2 (#2305) — the staging record's settlement half (resolve, unwind, venue).
        RewardStagingSettleFacet rewardStagingSettleFacet = RewardStagingSettleFacet(ArtifactDeploy.deploy(type(RewardStagingSettleFacet).name));
        // 3b-ii-A2-ii (#2305) — the multi-chunk claim domain's lifecycle entries.
        RewardStagingDomainFacet rewardStagingDomainFacet = RewardStagingDomainFacet(ArtifactDeploy.deploy(type(RewardStagingDomainFacet).name));
        // 3b-ii-B (#1566) — the per-day closure proof.
        RewardClosureFacet rewardClosureFacet = RewardClosureFacet(ArtifactDeploy.deploy(type(RewardClosureFacet).name));
        // slice 4 PR C-1 (#1566) — the custody era registry.
        RewardEraFacet rewardEraFacet = RewardEraFacet(ArtifactDeploy.deploy(type(RewardEraFacet).name));
        ServiceCapacityFacet serviceCapacityFacet = ServiceCapacityFacet(ArtifactDeploy.deploy(type(ServiceCapacityFacet).name));
        OfferMatchIntentFacet offerMatchIntentFacet = OfferMatchIntentFacet(ArtifactDeploy.deploy(type(OfferMatchIntentFacet).name));
        // #1566 slice 2 - the fallback-custody host. RiskFacet and DefaultedFacet
        // enter the fallback, and ClaimFacet retries its swap and disposes of it,
        // through this facet's Diamond-internal entries (self-calls).
        FallbackCustodyFacet fallbackCustodyFacet = FallbackCustodyFacet(ArtifactDeploy.deploy(type(FallbackCustodyFacet).name));
        // #2472 - the swap-attempt host. Every facet that sells through
        // LibSwap's failover runs each attempt in this facet's frame (a
        // self-call), so a partial or short-delivered attempt unwinds alone.
        SwapAttemptFacet swapAttemptFacet = SwapAttemptFacet(ArtifactDeploy.deploy(type(SwapAttemptFacet).name));
        // #2440 - the treasury fee host. Every facet that charges a fee from a
        // payer's wallet or a user's vault moves it, and records the accrual,
        // through this facet's Diamond-internal entries (self-calls).
        TreasuryFeeFacet treasuryFeeFacet = TreasuryFeeFacet(ArtifactDeploy.deploy(type(TreasuryFeeFacet).name));
        // #2419 - the one 1e18 valuation rule. RiskFacet and every facet that
        // inlines LibRiskMath value an amount through its views (self-calls).
        NumeraireValueFacet numeraireValueFacet = NumeraireValueFacet(ArtifactDeploy.deploy(type(NumeraireValueFacet).name));
        // #2769 - the paid-notification fee: the billing role's charge and the
        // wallet's own consent to it, moved off LoanFacet and ProfileFacet.
        NotificationFeeFacet notificationFeeFacet = NotificationFeeFacet(ArtifactDeploy.deploy(type(NotificationFeeFacet).name));
        // #2748 - the quote-time rate model: registration, the band and the
        // quote, moved off AdminFacet and OfferCreateFacet.
        RateModelFacet rateModelFacet = RateModelFacet(ArtifactDeploy.deploy(type(RateModelFacet).name));
        // #2957 - the position NFT's public metadata, split off VaipakamNFTFacet.
        VaipakamNFTMetadataFacet nftMetadataFacet = VaipakamNFTMetadataFacet(ArtifactDeploy.deploy(type(VaipakamNFTMetadataFacet).name));
        // #2795 - the forced-sale host: size a forced sale to the debt, sell it,
        // split the proceeds lender first. Self-called by RepayPeriodicFacet.
        ForcedSaleFacet forcedSaleFacet = ForcedSaleFacet(ArtifactDeploy.deploy(type(ForcedSaleFacet).name));
        // #3205 part 2 — the forced-sale previews, split off ForcedSaleFacet.
        ForcedSalePreviewFacet forcedSalePreviewFacet =
            ForcedSalePreviewFacet(ArtifactDeploy.deploy(type(ForcedSalePreviewFacet).name));
        // #3358 — the maker's price-move guard on an offer.
        OfferPriceGuardFacet offerPriceGuardFacet =
            OfferPriceGuardFacet(ArtifactDeploy.deploy(type(OfferPriceGuardFacet).name));
        // #3443 — the signed-offer keeper-matcher, split off OfferMatchFacet.
        SignedOfferMatchFacet signedOfferMatchFacet =
            SignedOfferMatchFacet(ArtifactDeploy.deploy(type(SignedOfferMatchFacet).name));
        // #3410 — the loan clock's disclosure, split off LoanFacet (EIP-170).
        LoanClockFacet loanClockFacet = LoanClockFacet(ArtifactDeploy.deploy(type(LoanClockFacet).name));
        // Instant market §8 — the common ledger's totals and the Declared host.
        MarketLedgerFacet marketLedgerFacet =
            MarketLedgerFacet(ArtifactDeploy.deploy(type(MarketLedgerFacet).name));
        // #3656 — the instant market: the borrower entry and settings, and the
        // one-fill executor it calls (split: the match core fills most of it).
        InstantMarketFacet instantMarketFacet =
            InstantMarketFacet(ArtifactDeploy.deploy(type(InstantMarketFacet).name));
        InstantFillFacet instantFillFacet =
            InstantFillFacet(ArtifactDeploy.deploy(type(InstantFillFacet).name));
        InstantTakeoverFacet instantTakeoverFacet =
            InstantTakeoverFacet(ArtifactDeploy.deploy(type(InstantTakeoverFacet).name));
        OfferMaterializeFacet offerMaterializeFacet =
            OfferMaterializeFacet(ArtifactDeploy.deploy(type(OfferMaterializeFacet).name));
        CollectionOfferFacet collectionOfferFacet =
            CollectionOfferFacet(ArtifactDeploy.deploy(type(CollectionOfferFacet).name));
        ReadyBalanceFacet readyBalanceFacet =
            ReadyBalanceFacet(ArtifactDeploy.deploy(type(ReadyBalanceFacet).name));
        // #3649 — the initiation fee's term schedule.
        FeeLevelsFacet feeLevelsFacet = FeeLevelsFacet(ArtifactDeploy.deploy(type(FeeLevelsFacet).name));
        SettlementLegFacet settlementLegFacet = SettlementLegFacet(ArtifactDeploy.deploy(type(SettlementLegFacet).name));
        // #3246 part 2 — the clawback to a protected account's recovery address.
        RecoveryClawbackFacet recoveryClawbackFacet =
            RecoveryClawbackFacet(ArtifactDeploy.deploy(type(RecoveryClawbackFacet).name));
        CollateralConcentrationFacet collateralConcentrationFacet =
            CollateralConcentrationFacet(ArtifactDeploy.deploy(type(CollateralConcentrationFacet).name));
        CollateralLienFacet collateralLienFacet = CollateralLienFacet(ArtifactDeploy.deploy(type(CollateralLienFacet).name));
        StandingInstructionFacet standingInstructionFacet =
            StandingInstructionFacet(ArtifactDeploy.deploy(type(StandingInstructionFacet).name));
        // The claim reads, split off ClaimFacet along its read / write seam.
        ClaimViewFacet claimViewFacet = ClaimViewFacet(ArtifactDeploy.deploy(type(ClaimViewFacet).name));
        LenderIntentViewFacet lenderIntentViewFacet =
            LenderIntentViewFacet(ArtifactDeploy.deploy(type(LenderIntentViewFacet).name));
        IntegratorFacet integratorFacet = IntegratorFacet(ArtifactDeploy.deploy(type(IntegratorFacet).name));
        StandingOfferCheckFacet standingOfferCheckFacet =
            StandingOfferCheckFacet(ArtifactDeploy.deploy(type(StandingOfferCheckFacet).name));
        // #3722 — the referral binding, settings, quote and payment.
        ReferralFacet referralFacet = ReferralFacet(ArtifactDeploy.deploy(type(ReferralFacet).name));
        // #3635 A / #3713 — the one host of the rate link and the warning band.
        RateLinkFacet rateLinkFacet = RateLinkFacet(ArtifactDeploy.deploy(type(RateLinkFacet).name));
        // #3760 — the lender cash-out door, the advance, and the one order
        // of payment for a lender side carrying an advance.
        LenderCashOutFacet lenderCashOutFacet = LenderCashOutFacet(ArtifactDeploy.deploy(type(LenderCashOutFacet).name));
        LenderAdvanceFacet lenderAdvanceFacet = LenderAdvanceFacet(ArtifactDeploy.deploy(type(LenderAdvanceFacet).name));
        LenderAdvanceRuleFacet lenderAdvanceRuleFacet = LenderAdvanceRuleFacet(ArtifactDeploy.deploy(type(LenderAdvanceRuleFacet).name));
        LenderSideFacet lenderSideFacet = LenderSideFacet(ArtifactDeploy.deploy(type(LenderSideFacet).name));
        PositionWorthFacet positionWorthFacet = PositionWorthFacet(ArtifactDeploy.deploy(type(PositionWorthFacet).name));
        FallbackMatchLegFacet fallbackMatchLegFacet =
            FallbackMatchLegFacet(ArtifactDeploy.deploy(type(FallbackMatchLegFacet).name));
        // #3206 — the withdrawal limit's host.
        OutflowLimitFacet outflowLimitFacet = OutflowLimitFacet(ArtifactDeploy.deploy(type(OutflowLimitFacet).name));
        SwapToRepaySettleFacet swapToRepaySettleFacet =
            SwapToRepaySettleFacet(ArtifactDeploy.deploy(type(SwapToRepaySettleFacet).name));
        CollateralSwapFacet collateralSwapFacet =
            CollateralSwapFacet(ArtifactDeploy.deploy(type(CollateralSwapFacet).name));
        CollateralSwapCheckFacet collateralSwapCheckFacet =
            CollateralSwapCheckFacet(ArtifactDeploy.deploy(type(CollateralSwapCheckFacet).name));
        TreasuryParkFacet treasuryParkFacet = TreasuryParkFacet(ArtifactDeploy.deploy(type(TreasuryParkFacet).name));
        ConfidenceTierFacet confidenceTierFacet =
            ConfidenceTierFacet(ArtifactDeploy.deploy(type(ConfidenceTierFacet).name));
        // #3843 — the sale reads, split off RiskPreviewFacet (EIP-170).
        SaleAdmissionFacet saleAdmissionFacet =
            SaleAdmissionFacet(ArtifactDeploy.deploy(type(SaleAdmissionFacet).name));
        // #3843 — the standing-intent fill preview, split off RiskPreviewFacet.
        IntentPreviewFacet intentPreviewFacet =
            IntentPreviewFacet(ArtifactDeploy.deploy(type(IntentPreviewFacet).name));
        ExitInstructionFacet exitInstructionFacet =
            ExitInstructionFacet(ArtifactDeploy.deploy(type(ExitInstructionFacet).name));
        // #3811 — a lender's one lending balance per lending asset.
        LendingBalanceFacet lendingBalanceFacet =
            LendingBalanceFacet(ArtifactDeploy.deploy(type(LendingBalanceFacet).name));
        BorrowingFacet borrowingFacet = BorrowingFacet(ArtifactDeploy.deploy(type(BorrowingFacet).name));
        StandingInstructionPlanFacet standingInstructionPlanFacet =
            StandingInstructionPlanFacet(ArtifactDeploy.deploy(type(StandingInstructionPlanFacet).name));
        ExitInstructionSettingsFacet exitInstructionSettingsFacet =
            ExitInstructionSettingsFacet(ArtifactDeploy.deploy(type(ExitInstructionSettingsFacet).name));
        // #3902 — split off near-full facets: the listed sale's settlement
        // and the reward staging reads.
        EarlyWithdrawalSettleFacet earlyWithdrawalSettleFacet =
            EarlyWithdrawalSettleFacet(ArtifactDeploy.deploy(type(EarlyWithdrawalSettleFacet).name));
        RewardStagingViewFacet rewardStagingViewFacet =
            RewardStagingViewFacet(ArtifactDeploy.deploy(type(RewardStagingViewFacet).name));
        // The in-place extension's charge, split off AutoLifecycleFacet (EIP-170).
        AutoExtendChargeFacet autoExtendChargeFacet =
            AutoExtendChargeFacet(ArtifactDeploy.deploy(type(AutoExtendChargeFacet).name));
        // #3748 — flash lending on a lender's lending balance.
        FlashLoanFacet flashLoanFacet = FlashLoanFacet(ArtifactDeploy.deploy(type(FlashLoanFacet).name));
        VaultRepayFacet vaultRepayFacet = VaultRepayFacet(ArtifactDeploy.deploy(type(VaultRepayFacet).name));
        // #4132 - the rate auction: the borrower's and bidder's entries, and
        // the close, settle and release anyone may call.
        RateAuctionFacet rateAuctionFacet = RateAuctionFacet(ArtifactDeploy.deploy(type(RateAuctionFacet).name));
        GraceSaleFacet graceSaleFacet = GraceSaleFacet(ArtifactDeploy.deploy(type(GraceSaleFacet).name));
        LastSaleFacet lastSaleFacet = LastSaleFacet(ArtifactDeploy.deploy(type(LastSaleFacet).name));
        ClaimPartsFacet claimPartsFacet = ClaimPartsFacet(ArtifactDeploy.deploy(type(ClaimPartsFacet).name));
        LastSaleViewFacet lastSaleViewFacet = LastSaleViewFacet(ArtifactDeploy.deploy(type(LastSaleViewFacet).name));
        SafetyStepFacet safetyStepFacet = SafetyStepFacet(ArtifactDeploy.deploy(type(SafetyStepFacet).name));
        LoanTermsFacet loanTermsFacet = LoanTermsFacet(ArtifactDeploy.deploy(type(LoanTermsFacet).name));
        LoanChangeFacet loanChangeFacet = LoanChangeFacet(ArtifactDeploy.deploy(type(LoanChangeFacet).name));
        GraceSaleQuoteFacet graceSaleQuoteFacet =
            GraceSaleQuoteFacet(ArtifactDeploy.deploy(type(GraceSaleQuoteFacet).name));
        SharedTopUpFacet sharedTopUpFacet = SharedTopUpFacet(ArtifactDeploy.deploy(type(SharedTopUpFacet).name));
        ReserveRefillFacet reserveRefillFacet = ReserveRefillFacet(ArtifactDeploy.deploy(type(ReserveRefillFacet).name));
        StandingInstructionStepFacet standingInstructionStepFacet =
            StandingInstructionStepFacet(ArtifactDeploy.deploy(type(StandingInstructionStepFacet).name));
        RateAuctionSettleFacet rateAuctionSettleFacet =
            RateAuctionSettleFacet(ArtifactDeploy.deploy(type(RateAuctionSettleFacet).name));
        VaultAssetRepayFacet vaultAssetRepayFacet =
            VaultAssetRepayFacet(ArtifactDeploy.deploy(type(VaultAssetRepayFacet).name));
        // #1841 - the one sale-exit verdict: the lender exit chooser's view and
        // the guard both sale entries self-call.
        SaleExitVerdictFacet saleExitVerdictFacet = SaleExitVerdictFacet(ArtifactDeploy.deploy(type(SaleExitVerdictFacet).name));
        // #1209 / #1808 - the seller-claim host: pays past sellers of a lender
        // position their earned interest first, splits a terminal claim, and
        // hosts claimAsSeller and the interest ledger view.
        SellerClaimFacet sellerClaimFacet = SellerClaimFacet(ArtifactDeploy.deploy(type(SellerClaimFacet).name));
        // #1558 - the borrower's payoff permit on a refinance request, its
        // removal and the view that sizes it; RefinanceFacet uses the permit.
        RefinancePayoffFacet refinancePayoffFacet =
            RefinancePayoffFacet(ArtifactDeploy.deploy(type(RefinancePayoffFacet).name));
        RewardCompensationDispatchFacet rewardCompensationDispatchFacet =
            RewardCompensationDispatchFacet(ArtifactDeploy.deploy(type(RewardCompensationDispatchFacet).name));
        RewardCommitmentFacet rewardCommitmentFacet = RewardCommitmentFacet(ArtifactDeploy.deploy(type(RewardCommitmentFacet).name));
        RepatriationFacet repatriationFacet = RepatriationFacet(ArtifactDeploy.deploy(type(RepatriationFacet).name));
        ConfigFacet configFacet = ConfigFacet(ArtifactDeploy.deploy(type(ConfigFacet).name));
        // #394 (Codex #647) — numeraire / PAD / periodic-interest config
        // carved off `ConfigFacet` to keep it under EIP-170. Sibling
        // facet sharing LibVaipakam storage.
        NumeraireConfigFacet numeraireConfigFacet = NumeraireConfigFacet(ArtifactDeploy.deploy(type(NumeraireConfigFacet).name));
        // LegalFacet — Terms of Service acceptance and (#3734) the rule every
        // opening step self-calls. Nothing is checked until governance
        // announces a first version (`LegalFacet.announceTos`).
        LegalFacet legalFacet = LegalFacet(ArtifactDeploy.deploy(type(LegalFacet).name));

        console.log("All 35 facets deployed.");

        // ── Step 2: Deploy Diamond ──────────────────────────────────────
        // Deployer is the initial ERC-173 owner so it can execute the
        // diamondCut below. If admin != deployer, Step 6 transfers ownership
        // + every role to admin and renounces them from deployer, leaving
        // the post-script topology (owner=admin, all roles on admin) matching
        // the Phase-1 runbook.
        //
        // #4365 — the Diamond is a plan row: deployed through the address
        // plan's factory, so it sits at one address on every network of the
        // namespace whatever its constructor arguments are.
        VaipakamDiamond vaipakamDiamond = VaipakamDiamond(
            payable(
                AddressPlan.deployPlanned(
                    "VaipakamDiamond",
                    type(VaipakamDiamond).name,
                    abi.encode(deployerAddr, address(cutFacet)),
                    planCaller,
                    deployer
                )
            )
        );
        diamond = address(vaipakamDiamond);
        diamondCutFacet = address(cutFacet);
        console.log("Diamond deployed at:", diamond);

        // ── Step 3: Build facet cuts ────────────────────────────────────
        // Every facet but DiamondCutFacet, which the constructor installed.
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](204);

        cuts[0] = _buildCut(address(loupeFacet), _getLoupeSelectors());
        cuts[1] = _buildCut(address(ownershipFacet), _getOwnershipSelectors());
        cuts[2] = _buildCut(address(accessControlFacet), _getAccessControlSelectors());
        cuts[3] = _buildCut(address(adminFacet), _getAdminSelectors());
        cuts[4] = _buildCut(address(profileFacet), _getProfileSelectors());
        cuts[5] = _buildCut(address(oracleFacet), _getOracleSelectors());
        cuts[6] = _buildCut(address(oracleAdminFacet), _getOracleAdminSelectors());
        cuts[7] = _buildCut(address(nftFacet), _getNftSelectors());
        cuts[8] = _buildCut(address(vaultFactoryFacet), _getVaultFactorySelectors());
        cuts[9] = _buildCut(address(offerCreateFacet), _getOfferCreateSelectors());
        cuts[10] = _buildCut(address(loanFacet), _getLoanSelectors());
        cuts[11] = _buildCut(address(repayFacet), _getRepaySelectors());
        cuts[12] = _buildCut(address(defaultedFacet), _getDefaultedSelectors());
        cuts[13] = _buildCut(address(riskFacet), _getRiskSelectors());
        cuts[14] = _buildCut(address(claimFacet), _getClaimSelectors());
        cuts[15] = _buildCut(address(addCollateralFacet), _getAddCollateralSelectors());
        cuts[16] = _buildCut(address(treasuryFacet), _getTreasurySelectors());
        cuts[17] = _buildCut(address(earlyWithdrawalFacet), _getEarlyWithdrawalSelectors());
        // #1780 — the DIRECT lender-exit route, split off the listed route for
        // EIP-170. Same storage, same Diamond; only the runtime bytecode is
        // separate.
        cuts[71] = _buildCut(
            address(earlyWithdrawalDirectFacet),
            _getEarlyWithdrawalDirectSelectors()
        );
        cuts[18] = _buildCut(address(partialWithdrawalFacet), _getPartialWithdrawalSelectors());
        cuts[19] = _buildCut(address(precloseFacet), _getPrecloseSelectors());
        cuts[20] = _buildCut(address(refinanceFacet), _getRefinanceSelectors());
        cuts[21] = _buildCut(address(metricsFacet), _getMetricsSelectors());
        cuts[22] = _buildCut(address(vpfiTokenFacet), _getVpfiTokenSelectors());
        cuts[23] = _buildCut(address(vpfiDiscountFacet), _getVpfiDiscountSelectors());
        // #687-B: the StakingRewardsFacet (5% VPFI staking yield) was removed.
        // Slot 24 is reused by the #594 consolidation facet (was slot 60) so the
        // fixed-size cut array stays hole-free after shrinking 61 -> 60.
        cuts[24] = _buildCut(
            address(consolidationFacet),
            _getConsolidationFacetSelectors()
        );
        cuts[25] = _buildCut(address(interactionRewardsFacet), _getInteractionRewardsSelectors());
        cuts[66] = _buildCut(address(rewardClaimFacet), _getRewardClaimFacetSelectors());
        // #1434 — the claim-horizon sweep on its own facet: it settles through
        // the ShareOfPool engine now, and neither existing host had room for
        // it (see RewardHorizonSweepFacet's header for the measured sizes).
        // (cuts[73]: #1780's EarlyWithdrawalDirectFacet took 72 on main and
        // this facet landed on the same index on the branch — the merge keeps
        // both, hole-free.)
        cuts[72] = _buildCut(
            address(rewardHorizonSweepFacet),
            _getRewardHorizonSweepSelectors()
        );
        // #1204 E-2 — the spend-gated perk channel. Its own facet because the
        // purchase is a fund-moving entry point with its own storage and
        // admin surface, and no existing host is near enough its concern to
        // justify growing (EIP-170 headroom is the standing constraint here).
        cuts[74] = _buildCut(address(perkFacet), _getPerkSelectors());
        // #1569 — the broadcast cluster, split off RewardAggregatorFacet
        // when it reached 32 bytes of EIP-170 headroom.
        cuts[75] = _buildCut(
            address(rewardBroadcastFacet),
            _getRewardBroadcastSelectors()
        );
        // Slot 77: #1566 slice 4 PR A — the custody facet.
        cuts[76] = _buildCut(
            address(rewardCustodyFacet),
            _getRewardCustodySelectors()
        );
        // Slot 78: #1566 closure 2 cutover PR 2 — the reconciliation facet.
        cuts[77] = _buildCut(
            address(rewardReconciliationFacet),
            _getRewardReconciliationSelectors()
        );
        // Slot 79: #1566 transport epochs PR 3a — the mirror-side ingress facet
        // (split out of the remittance facet; refreshed together with it).
        cuts[78] = _buildCut(address(rewardIngressFacet), _getRewardIngressSelectors());
        cuts[79] = _buildCut(address(rewardEpochFacet), _getRewardEpochSelectors());
        cuts[80] = _buildCut(address(rewardEpochViewFacet), _getRewardEpochViewSelectors());
        cuts[81] = _buildCut(address(rewardStagingFacet), _getRewardStagingSelectors());
        cuts[82] = _buildCut(address(rewardClaimWalkFacet), _getRewardClaimWalkSelectors());
        cuts[83] = _buildCut(address(rewardSweepWalkFacet), _getRewardSweepWalkSelectors());
        cuts[84] = _buildCut(address(rewardStagingSettleFacet), _getRewardStagingSettleSelectors());
        cuts[85] = _buildCut(address(rewardForfeitWalkFacet), _getRewardForfeitWalkSelectors());
        cuts[86] = _buildCut(address(rewardStagingDomainFacet), _getRewardStagingDomainSelectors());
        cuts[87] = _buildCut(address(rewardClosureFacet), _getRewardClosureSelectors());
        cuts[88] = _buildCut(address(rewardEraFacet), _getRewardEraSelectors());
        cuts[89] = _buildCut(address(serviceCapacityFacet), _getServiceCapacitySelectors());
        cuts[90] = _buildCut(address(offerMatchIntentFacet), _getOfferMatchIntentSelectors());
        cuts[92] = _buildCut(address(fallbackCustodyFacet), _getFallbackCustodySelectors());
        cuts[93] = _buildCut(address(swapAttemptFacet), _getSwapAttemptSelectors());
        cuts[94] = _buildCut(address(treasuryFeeFacet), _getTreasuryFeeSelectors());
        cuts[95] = _buildCut(address(numeraireValueFacet), _getNumeraireValueSelectors());
        cuts[96] = _buildCut(address(notificationFeeFacet), _getNotificationFeeSelectors());
        cuts[97] = _buildCut(address(forcedSaleFacet), _getForcedSaleSelectors());
        cuts[98] = _buildCut(address(rateModelFacet), _getRateModelSelectors());
        cuts[99] = _buildCut(address(nftMetadataFacet), _getNftMetadataSelectors());
        // #2963 — what Base does when a remit destination leaves its
        // expected-source list (the list setter self-calls its hook).
        cuts[100] = _buildCut(address(rewardRemitDestinationFacet), _getRewardRemitDestinationSelectors());
        cuts[101] = _buildCut(address(saleExitVerdictFacet), _getSaleExitVerdictSelectors());
        cuts[102] = _buildCut(address(sellerClaimFacet), _getSellerClaimSelectors());
        cuts[103] = _buildCut(address(refinancePayoffFacet), _getRefinancePayoffSelectors());
        // The discounted liquidation route, moved off RiskFacet (EIP-170).
        cuts[104] = _buildCut(
            address(riskDiscountedLiquidationFacet),
            _getRiskDiscountedLiquidationSelectors()
        );
        // Protected account mode and the depository vault.
        cuts[105] = _buildCut(address(protectedAccountFacet), _getProtectedAccountSelectors());
        cuts[106] = _buildCut(address(vaultPayoutFacet), _getVaultPayoutSelectors());
        cuts[107] = _buildCut(address(vaultDepositoryFacet), _getVaultDepositorySelectors());
        cuts[108] = _buildCut(address(offerBookFacet), _getOfferBookSelectors());
        cuts[109] = _buildCut(address(saleFloorFacet), _getSaleFloorSelectors());
        cuts[110] = _buildCut(address(vaultOutflowFacet), _getVaultOutflowSelectors());
        cuts[111] = _buildCut(address(forcedSalePreviewFacet), _getForcedSalePreviewSelectors());
        cuts[112] = _buildCut(address(offerPriceGuardFacet), _getOfferPriceGuardSelectors());
        cuts[113] = _buildCut(address(signedOfferMatchFacet), _getSignedOfferMatchSelectors());
        // #3410 — split out of AutoLifecycleFacet and PrecloseFacet.
        cuts[114] = _buildCut(address(autoLifecycleSettingsFacet), _getAutoLifecycleSettingsSelectors());
        cuts[115] = _buildCut(address(precloseOffsetFacet), _getPrecloseOffsetSelectors());
        cuts[116] = _buildCut(address(loanClockFacet), _getLoanClockSelectors());
        cuts[117] = _buildCut(address(marketLedgerFacet), _getMarketLedgerSelectors());
        cuts[118] = _buildCut(address(instantMarketFacet), _getInstantMarketSelectors());
        cuts[119] = _buildCut(address(instantFillFacet), _getInstantFillSelectors());
        cuts[120] = _buildCut(address(instantTakeoverFacet), _getInstantTakeoverSelectors());
        cuts[121] = _buildCut(address(offerMaterializeFacet), _getOfferMaterializeSelectors());
        cuts[122] = _buildCut(address(collectionOfferFacet), _getCollectionOfferSelectors());
        cuts[123] = _buildCut(address(readyBalanceFacet), _getReadyBalanceSelectors());
        cuts[124] = _buildCut(address(feeLevelsFacet), _getFeeLevelsSelectors());
        cuts[125] = _buildCut(address(settlementLegFacet), _getSettlementLegSelectors());
        cuts[126] = _buildCut(address(recoveryClawbackFacet), _getRecoveryClawbackSelectors());
        // #3685 — the new-loan cap host and collateral concentration.
        cuts[127] = _buildCut(address(collateralConcentrationFacet), _getCollateralConcentrationSelectors());
        // #3685 — the collateral-lien entries, split off EncumbranceMutateFacet.
        cuts[128] = _buildCut(address(collateralLienFacet), _getCollateralLienSelectors());
        // #3681 — standing instructions and the loan reserve.
        cuts[129] = _buildCut(address(standingInstructionFacet), _getStandingInstructionSelectors());
        // The claim reads, split off ClaimFacet (EIP-170).
        cuts[130] = _buildCut(address(claimViewFacet), _getClaimViewSelectors());
        cuts[131] = _buildCut(address(lenderIntentViewFacet), _getLenderIntentViewSelectors());
        // #3682 — the integrator registry and the share's delivery.
        cuts[132] = _buildCut(address(integratorFacet), _getIntegratorSelectors());
        cuts[133] = _buildCut(address(standingOfferCheckFacet), _getStandingOfferCheckSelectors());
        cuts[134] = _buildCut(address(referralFacet), _getReferralSelectors());
        cuts[135] = _buildCut(address(rateLinkFacet), _getRateLinkSelectors());
        // #3843 — the sale reads, split off RiskPreviewFacet (EIP-170).
        cuts[136] = _buildCut(address(saleAdmissionFacet), _getSaleAdmissionSelectors());
        cuts[137] = _buildCut(address(intentPreviewFacet), _getIntentPreviewSelectors());
        // #3752 — sell and repay before liquidation (the fourth standing instruction).
        cuts[138] = _buildCut(address(exitInstructionFacet), _getExitInstructionSelectors());
        cuts[139] = _buildCut(address(lendingBalanceFacet), _getLendingBalanceSelectors());
        // Borrowing A — a borrower's loans on one pair as one record.
        cuts[140] = _buildCut(address(borrowingFacet), _getBorrowingSelectors());
        // Borrowing A — the walks' sizing (split off StandingInstructionFacet)
        // and the exit instruction's settings (split off ExitInstructionFacet).
        cuts[141] = _buildCut(address(standingInstructionPlanFacet), _getStandingInstructionPlanSelectors());
        cuts[142] = _buildCut(address(exitInstructionSettingsFacet), _getExitInstructionSettingsSelectors());
        // #3902 — the two split-off facets.
        cuts[143] = _buildCut(address(earlyWithdrawalSettleFacet), _getEarlyWithdrawalSettleSelectors());
        cuts[144] = _buildCut(address(rewardStagingViewFacet), _getRewardStagingViewSelectors());
        // The in-place extension's charge, split off AutoLifecycleFacet (EIP-170).
        cuts[145] = _buildCut(address(autoExtendChargeFacet), _getAutoExtendChargeSelectors());
        // #3760 — lender cash-out.
        cuts[146] = _buildCut(address(lenderCashOutFacet), _getLenderCashOutSelectors());
        cuts[147] = _buildCut(address(lenderAdvanceFacet), _getLenderAdvanceSelectors());
        cuts[148] = _buildCut(address(lenderSideFacet), _getLenderSideSelectors());
        // #3667 part D — the one public read of a position's worth.
        cuts[149] = _buildCut(address(positionWorthFacet), _getPositionWorthSelectors());
        cuts[150] = _buildCut(address(fallbackMatchLegFacet), _getFallbackMatchLegSelectors());
        // #3748 — flash lending on a lender's lending balance.
        cuts[151] = _buildCut(address(flashLoanFacet), _getFlashLoanFacetSelectors());
        // #3851 — the accept-terms check, split off OfferAcceptFacet (EIP-170).
        cuts[152] = _buildCut(address(offerAcceptTermsFacet), _getOfferAcceptTermsSelectors());
        // #3206 — the withdrawal limit's host.
        cuts[153] = _buildCut(address(outflowLimitFacet), _getOutflowLimitSelectors());
        // The partial swap-to-repay's settlement, split off SwapToRepayPartialFacet (EIP-170).
        cuts[154] = _buildCut(address(swapToRepaySettleFacet), _getSwapToRepaySettleSelectors());
        cuts[155] = _buildCut(address(collateralSwapFacet), _getCollateralSwapSelectors());
        cuts[156] = _buildCut(address(collateralSwapCheckFacet), _getCollateralSwapCheckSelectors());
        // #3268 — the treasury park, split off SettlementLegFacet (EIP-170).
        cuts[157] = _buildCut(address(treasuryParkFacet), _getTreasuryParkSelectors());
        // #4211 — repayment paid from the payer's own vault balance.
        cuts[158] = _buildCut(address(vaultRepayFacet), _getVaultRepaySelectors());
        // #4210 — repayment by selling a token from the holder's own vault.
        cuts[159] = _buildCut(address(vaultAssetRepayFacet), _getVaultAssetRepaySelectors());
        // #4083 — the on-chain confidence tier.
        cuts[160] = _buildCut(address(confidenceTierFacet), _getConfidenceTierSelectors());
        // #3851 — the loan's opening record, split off LoanFacet (EIP-170).
        cuts[161] = _buildCut(address(loanOpenRecordFacet), _getLoanOpenRecordSelectors());
        // #4475 — the cadence rule's host, split off OfferPreviewFacet (EIP-170).
        cuts[162] = _buildCut(address(cadenceAdmissionFacet), _getCadenceAdmissionSelectors());
        // #4083 — the pools' part in a reading, split off ConfidenceTierFacet
        // (EIP-170). Deployed in place, with no local, to keep this frame's
        // stack where it is; its address is written from the cut below.
        cuts[163] = _buildCut(
            ArtifactDeploy.deploy(type(ConfidenceReadingFacet).name), _getConfidenceReadingSelectors()
        );

        // #4132 - the rate auction.
        cuts[164] = _buildCut(address(rateAuctionFacet), _getRateAuctionSelectors());
        cuts[165] = _buildCut(address(rateAuctionSettleFacet), _getRateAuctionSettleSelectors());
        // #3334 - the grace-period sale on the limit-order route.
        cuts[166] = _buildCut(address(graceSaleFacet), _getGraceSaleSelectors());
        cuts[167] = _buildCut(address(graceSaleQuoteFacet), _getGraceSaleQuoteSelectors());

        // #4537 — basket loans: the switch and the collateral reads.
        cuts[168] = _buildCut(address(basketFacet), _getBasketSelectors());
        // #4537 A3 — posting a basket offer.
        cuts[169] = _buildCut(address(basketOfferFacet), _getBasketOfferSelectors());
        // #4537 A3b — opening a basket loan's collateral, and the basket accept.
        cuts[170] = _buildCut(address(basketLoanFacet), _getBasketLoanSelectors());
        cuts[171] = _buildCut(address(basketAcceptFacet), _getBasketAcceptSelectors());
        // #4537 A3c — accepting a lender's signed basket offer.
        cuts[172] = _buildCut(address(basketSignedOfferFacet), _getBasketSignedOfferSelectors());
        // #4537 A3d — a lender's basket Auto-lend slot.
        cuts[173] = _buildCut(address(basketSlotFacet), _getBasketSlotSelectors());
        // #4537 part C — the basket close-out sale.
        cuts[174] = _buildCut(address(basketSaleFacet), _getBasketSaleSelectors());
        // #4537 part C2 — the one basket liquidation entry and the default.
        cuts[175] = _buildCut(address(basketLiquidationFacet), _getBasketLiquidationSelectors());
        // #4537 part C2b — the reducing form's booking and preview.
        cuts[176] = _buildCut(address(basketReduceFacet), _getBasketReduceSelectors());
        // #4537 A3b-2 — the basket match.
        cuts[177] = _buildCut(address(basketMatchFacet), _getBasketMatchSelectors());
        cuts[178] = _buildCut(address(basketSlotMatchFacet), _getBasketSlotMatchSelectors());
        // #4537 part C3 — the basket open-loan sale and its public entries.
        cuts[179] = _buildCut(address(basketOpenSaleFacet), _getBasketOpenSaleSelectors());
        cuts[180] = _buildCut(address(basketOpenStepFacet), _getBasketOpenStepSelectors());
        cuts[181] = _buildCut(address(basketHolderStepFacet), _getBasketHolderStepSelectors());
        cuts[182] = _buildCut(address(basketExitFacet), _getBasketExitSelectors());
        cuts[183] = _buildCut(address(basketExitPlanFacet), _getBasketExitPlanSelectors());
        cuts[184] = _buildCut(address(basketInKindFacet), _getBasketInKindSelectors());
        // #4734 — the signed collection offer's fill, split off CollectionOfferFacet.
        cuts[185] = _buildCut(address(signedCollectionOfferFacet), _getSignedCollectionOfferSelectors());
        // #4734 — the offer-to-offer match preview, split off OfferMatchFacet.
        cuts[186] = _buildCut(address(matchPreviewFacet), _getMatchPreviewSelectors());
        // #4534 - the shared top-up (VLT-159).
        cuts[187] = _buildCut(address(sharedTopUpFacet), _getSharedTopUpSelectors());
        // #4534 step 3b - the reserve refill (VLT-168).
        cuts[188] = _buildCut(address(reserveRefillFacet), _getReserveRefillSelectors());
        cuts[189] = _buildCut(address(standingInstructionStepFacet), _getStandingInstructionStepSelectors());
        // #4537 — the basket liquidation's reducing sale, split off BasketSaleFacet.
        cuts[190] = _buildCut(address(basketReduceSaleFacet), _getBasketReduceSaleSelectors());
        // #3640 — the last sale of a loan whose price source ended.
        cuts[191] = _buildCut(address(lastSaleFacet), _getLastSaleSelectors());
        cuts[192] = _buildCut(address(lastSaleViewFacet), _getLastSaleViewSelectors());
        // #4973 — the signed safety steps.
        cuts[193] = _buildCut(address(safetyStepFacet), _getSafetyStepSelectors());
        cuts[194] = _buildCut(address(loanTermsFacet), _getLoanTermsSelectors());
        cuts[195] = _buildCut(address(loanChangeFacet), _getLoanChangeSelectors());
        cuts[196] = _buildCut(address(claimPartsFacet), _getClaimPartsSelectors());
        // #3760 — the advance's one admission rule, split off LenderAdvanceFacet (EIP-170).
        cuts[197] = _buildCut(address(lenderAdvanceRuleFacet), _getLenderAdvanceRuleSelectors());
        // The withdrawal limit's reads, split off OutflowLimitFacet (EIP-170).
        cuts[198] = _buildCut(ArtifactDeploy.deploy(type(OutflowLimitViewFacet).name), _getOutflowLimitViewSelectors());
        // The hourly price checkpoints and the day record.
        cuts[199] = _buildCut(ArtifactDeploy.deploy(type(PriceRecordFacet).name), _getPriceRecordSelectors());
        // The one decision of what a liquidation does to a loan, and the one booking of a part sale.
        // What a loan's lender side recovered, divided between the holder and
        // the past sellers (EIP-170 split off SellerClaimFacet).
        cuts[202] = _buildCut(ArtifactDeploy.deploy(type(LenderRecoveryFacet).name), _getLenderRecoverySelectors());
        cuts[201] = _buildCut(ArtifactDeploy.deploy(type(LiquidationFormFacet).name), _getLiquidationFormSelectors());
        // The settings of the loan figures, checked as one set.
        cuts[200] = _buildCut(ArtifactDeploy.deploy(type(LoanFiguresFacet).name), _getLoanFiguresSelectors());
        // #3334 — the grace-period sale of a loan's NFT collateral.
        cuts[203] = _buildCut(ArtifactDeploy.deploy(type(GraceNftSaleFacet).name), _getGraceNftSaleSelectors());
        cuts[26] = _buildCut(address(rewardReporterFacet), _getRewardReporterSelectors());
        cuts[27] = _buildCut(address(rewardAggregatorFacet), _getRewardAggregatorSelectors());
        cuts[28] = _buildCut(address(configFacet), _getConfigSelectors());
        cuts[29] = _buildCut(address(legalFacet), _getLegalSelectors());
        cuts[30] = _buildCut(address(offerMatchFacet), _getOfferMatchSelectors());
        cuts[31] = _buildCut(address(offerCancelFacet), _getOfferCancelSelectors());
        cuts[32] = _buildCut(address(metricsDashboardFacet), _getMetricsDashboardSelectors());
        cuts[33] = _buildCut(address(payrollFacet), _getPayrollSelectors());
        cuts[34] = _buildCut(
            address(riskMatchLiquidationFacet),
            _getRiskMatchLiquidationSelectors()
        );
        // #66 + #633 — split-route HF liquidator carved out of RiskFacet.
        cuts[56] = _buildCut(
            address(riskSplitLiquidationFacet),
            _getRiskSplitLiquidationSelectors()
        );
        // Issue #67 — OfferFacet's accept half. The create half is
        // cuts[9]; both replace the former single `offerFacet` cut.
        cuts[35] = _buildCut(
            address(offerAcceptFacet),
            _getOfferAcceptSelectors()
        );
        // #1835 — OfferAcceptFeeFacet: the borrower-LIF charge + net delivery
        // `_acceptOffer` already reached through `crossFacetCall`, moved to its
        // own host for EIP-170 headroom. The selector is UNCHANGED by the move
        // (a selector is derived from the signature, not the host), so this cut
        // simply routes it to the new address.
        cuts[73] = _buildCut(
            address(offerAcceptFeeFacet),
            _getOfferAcceptFeeSelectors()
        );
        // #980 — OfferPreviewFacet (the `previewAccept` view split out of
        // OfferAcceptFacet for EIP-170 headroom).
        cuts[61] = _buildCut(
            address(offerPreviewFacet),
            _getOfferPreviewSelectors()
        );
        // #193 — in-place offer modification facet, sibling of the
        // create / accept / cancel / match facets above.
        cuts[36] = _buildCut(
            address(offerMutateFacet),
            _getOfferMutateSelectors()
        );
        // T-086 step 5 — `PrepayListingFacet` (executor↔diamond trust
        // boundary for Seaport prepay collateral sales). Hosts the
        // bundled view the executor reads + the privileged
        // finalization callback + the executor-address admin setter.
        cuts[37] = _buildCut(
            address(prepayListingFacet),
            _getPrepayListingSelectors()
        );
        // T-086 step 6 — `NFTPrepayListingFacet` (borrower-facing
        // post / update / cancel / cancelExpired entry points for
        // the FIXED-PRICE Seaport prepay listing flow + view helpers).
        cuts[38] = _buildCut(
            address(nftPrepayListingFacet),
            _getNFTPrepayListingSelectors()
        );
        // T-086 Round-5 Block B (#309) — `NFTPrepayDutchListingFacet`
        // (Dutch-decay post + update entry points, sibling facet
        // sharing LibVaipakam storage with NFTPrepayListingFacet).
        cuts[39] = _buildCut(
            address(nftPrepayDutchListingFacet),
            _getNFTPrepayDutchListingSelectors()
        );
        // T-086 Round-6 / Block D (#345) — `NFTPrepayListingAtomicFacet`
        // (atomic match-rotation entry point via Seaport
        // `matchAdvancedOrders`; kills the v1 English-mode race
        // window §15.3 deliberately accepted). Single selector +
        // shares LibVaipakam storage with the two sibling listing
        // facets.
        cuts[40] = _buildCut(
            address(nftPrepayListingAtomicFacet),
            _getNFTPrepayListingAtomicSelectors()
        );
        // T-086 Round-7 (#355) — `NFTPrepayAutoListFacet`
        // (permissionless `autoListAtFloorOnGrace` entry point;
        // sibling facet sharing LibVaipakam storage with the other
        // three prepay-listing facets). Single selector.
        cuts[41] = _buildCut(
            address(nftPrepayAutoListFacet),
            _getNFTPrepayAutoListSelectors()
        );
        // T-086 Round-8 (#358) — `OfferParallelSaleFacet`
        // (borrower-only `postParallelSaleListing` +
        // `releaseParallelSaleLock` entry points for the no-loan
        // borrow-OR-sell flow). Carved off OfferCreateFacet to stay
        // under solc's viaIR jump-table reservation ceiling.
        cuts[42] = _buildCut(
            address(offerParallelSaleFacet),
            _getOfferParallelSaleSelectors()
        );
        // T-090 — Borrower-initiated swap-to-repay surface. Its own
        // facet to keep RepayFacet bytecode under EIP-170 and to
        // cleanly isolate the new LibSwap dependency surface.
        cuts[43] = _buildCut(
            address(swapToRepayFacet),
            _getSwapToRepayFacetSelectors()
        );
        // #2416 — the PARTIAL route, split off SwapToRepayFacet at 73 bytes of
        // EIP-170 headroom. Same storage, same Diamond, same selector; only
        // the runtime bytecode is separate. Refresh the two together.
        cuts[91] = _buildCut(
            address(swapToRepayPartialFacet),
            _getSwapToRepayPartialFacetSelectors()
        );
        // T-090 v1.1 (#389) — intent-based swap-to-repay sibling.
        // Hosts the commit / cancel / cancelExpired entry points +
        // the 1inch Fusion `LimitOrderProtocol` pre/postInteraction
        // hooks + ERC-1271 `isValidSignature` + the read-back
        // projection. Carved into its own facet to keep audit
        // surface localised to the Fusion-binding code path; the v1
        // atomic surface stays unchanged.
        cuts[44] = _buildCut(
            address(swapToRepayIntentFacet),
            _getSwapToRepayIntentFacetSelectors()
        );
        // T-090 v1.1 (#389) intent-based swap-to-repay config facet.
        cuts[45] = _buildCut(
            address(intentConfigFacet),
            _getIntentConfigSelectors()
        );
        // T-087 Sub 1.B — single-home VPFI discount accumulator facet
        // (ring-buffer math + lifecycle bookkeeping). Carved off
        // {LibVPFIDiscount} so settlement facets stay under EIP-170.
        cuts[46] = _buildCut(
            address(vpfiDiscountAccumulatorFacet),
            _getVpfiDiscountAccumulatorSelectors()
        );
        // T-087 Sub 2.C — mirror-side tier-push receiver facet.
        cuts[47] = _buildCut(
            address(mirrorTierReceiverFacet),
            _getMirrorTierReceiverSelectors()
        );
        // T-087 Sub 2.D — protocol-funded mirror broadcast orchestrator.
        cuts[48] = _buildCut(
            address(protocolBroadcastFacet),
            _getProtocolBroadcastSelectors()
        );
        // T-087 Sub 3.B — 1inch LOP v4 callback dispatcher.
        cuts[49] = _buildCut(
            address(intentDispatchFacet),
            _getIntentDispatchFacetSelectors()
        );
        // T-092 Phase 1 (#499) — auto-lifecycle consent surface.
        cuts[50] = _buildCut(
            address(autoLifecycleFacet),
            _getAutoLifecycleFacetSelectors()
        );
        // #407 PR 2 — encumbrance mutate surface.
        cuts[51] = _buildCut(
            address(encumbranceMutateFacet),
            _getEncumbranceMutateFacetSelectors()
        );
        // Issue #66 — periodic-interest + NFT-rental daily-deduction
        // cluster, split out of RepayFacet to keep both facets under the
        // EIP-170 runtime-bytecode limit. Shares LibVaipakam storage.
        cuts[52] = _buildCut(
            address(repayPeriodicFacet),
            _getRepayPeriodicFacetSelectors()
        );
        // #396 v0.5 — gasless signed off-chain offer book. A creator
        // signs offer terms once off-chain; a counterparty fills here,
        // materializing the signed offer into a normal on-chain offer +
        // immediately accepting it. See `SignedOfferFacet.sol` natspec.
        cuts[53] = _buildCut(
            address(signedOfferFacet),
            _getSignedOfferFacetSelectors()
        );
        // #393 v1 — LenderIntentVault standing-terms surface. A lender
        // registers set-and-forget bounds; a permissioned solver fills
        // concrete offers within them via OfferMatchIntentFacet.matchIntent.
        cuts[54] = _buildCut(
            address(lenderIntentFacet),
            _getLenderIntentFacetSelectors()
        );
        // #398 v1.5 — per-aggregator ERC-4626 adapter factory (provision +
        // version registry + aggregator-pull migration + mandatory floor).
        cuts[55] = _buildCut(
            address(aggregatorAdapterFactoryFacet),
            _getAggregatorAdapterFactorySelectors()
        );
        // #394 (Codex #647) — numeraire / PAD / periodic-interest config
        // surface carved off ConfigFacet to keep it under EIP-170.
        cuts[57] = _buildCut(
            address(numeraireConfigFacet),
            _getNumeraireConfigSelectors()
        );
        // #594 — gated+pinned ERC-721/1155 receiver hooks on the Diamond, so it
        // can transiently hold an NFT for the consolidation two-leg move (D-6).
        cuts[58] = _buildCut(
            address(receiverFacet),
            _getReceiverFacetSelectors()
        );
        // #671 — self-sovereign progressive risk-access. Per-vault tier opt-up
        // (direct + EIP-712 self-submit) + per-pair consent / ack setters + the
        // admin levers (terms-version bump, opt-up cooldown, protocol-managed-
        // vault exemptions) + views. See `RiskAccessFacet.sol` natspec.
        cuts[59] = _buildCut(
            address(riskAccessFacet),
            _getRiskAccessFacetSelectors()
        );
        cuts[60] = _buildCut(address(rewardRemittanceFacet), _getRewardRemittanceSelectors());
        // #1434 P2-w4 — the remittance ledger's read surface, split off
        // the mutating facet for EIP-170 headroom (the #1306 lens carve).
        cuts[69] = _buildCut(
            address(rewardRemittanceLensFacet),
            _getRewardRemittanceLensSelectors()
        );
        // #1434 P2-w4 — the compensation dispatch pair (manual +
        // supplemental), split off the remittance facet for EIP-170.
        cuts[70] = _buildCut(
            address(rewardCompensationDispatchFacet),
            _getRewardCompensationDispatchSelectors()
        );
        // #1222 M3 B2-c — mirror→Base per-loan headroom commitment report.
        cuts[67] = _buildCut(
            address(rewardCommitmentFacet),
            _getRewardCommitmentSelectors()
        );
        // #1568 C2 Mode A — repatriation accounting core (dark until the
        // transport slice configures the satellites).
        cuts[68] = _buildCut(
            address(repatriationFacet),
            _getRepatriationSelectors()
        );
        // #1104 — RiskPreviewFacet: the read-only preview cluster + the two
        // cross-facet gate asserts split off `RiskAccessFacet` (cuts[60]) so both
        // facets keep EIP-170 header room. Shares the same `LibRiskAccess` gate
        // logic through the diamond.
        cuts[62] = _buildCut(
            address(riskPreviewFacet),
            _getRiskPreviewFacetSelectors()
        );
        // #1212 (E-10 Claim-All) — generic best-effort delegatecall batcher
        // (`multicall(Call[])`). Stateless; preserves msg.sender so each
        // batched claim self-authorizes. See `MulticallFacet.sol` natspec.
        cuts[63] = _buildCut(
            address(multicallFacet),
            _getMulticallFacetSelectors()
        );
        // #1306 follow-up — InteractionRewardsLensFacet: the read-only view /
        // getter surface split off InteractionRewardsFacet (cuts[25]) for
        // EIP-170 headroom. Shares LibVaipakam storage; the view selectors
        // route here instead of the (now leaner) mutating facet.
        cuts[64] = _buildCut(
            address(interactionRewardsLensFacet),
            _getInteractionRewardsLensSelectors()
        );
        // #1347 (M2 PR-5a/5b) — FeeEntitlementFacet: Full VPFI tariff pricing +
        // per-party absorption + fee-entitlement stamp. Own facet for a fresh
        // viaIR stack frame off the at-budget accept path and EIP-170 headroom.
        cuts[65] = _buildCut(
            address(feeEntitlementFacet),
            _getFeeEntitlementFacetSelectors()
        );
        // #594 — standalone holder-only consolidation entry points are cut at
        // slot 24 (see the #687-B note above).

        // ── Step 4: Execute diamond cut ─────────────────────────────────
        // Apply the facet cuts in fixed-size BATCHES so no single
        // `diamondCut` tx exceeds the RPC's per-tx gas cap. drpc caps
        // `eth_sendRawTransaction` at ~18M gas on Base Sepolia; the full
        // 61-facet cut estimates ~17.7M, and even the previous two-half
        // split now lands one half at ~17.7M (the facet set grew past
        // what two halves can carry), which forge's gas buffer pushes
        // over the cap. Batches of `CUTS_PER_BATCH` facets keep each cut
        // ~7M — comfortably under the cap even with the default 1.3x
        // buffer — and auto-scale as facets are added. Any chain that
        // accepts the single all-facets cut also accepts these batches;
        // strictly safer.
        // 4 facets/batch keeps each diamondCut ~2.7M gas; even with
        // forge's default 1.3x send-buffer that's ~3.5M — under the
        // largest facet-CREATE tx (~5.3M) drpc already accepts on Base
        // Sepolia, so every batch clears drpc's per-tx cap (an observed
        // hard wall below 17.7M) WHILE keeping the 1.3x buffer that
        // prevents small post-cut config calls from running out of the
        // 63/64-forwarded delegatecall gas. Auto-scales as facets grow.
        uint256 CUTS_PER_BATCH = 4;
        uint256 applied = 0;
        while (applied < cuts.length) {
            uint256 n = cuts.length - applied;
            if (n > CUTS_PER_BATCH) n = CUTS_PER_BATCH;
            IDiamondCut.FacetCut[] memory batch = new IDiamondCut.FacetCut[](n);
            for (uint256 i = 0; i < n; i++) {
                batch[i] = cuts[applied + i];
            }
            IDiamondCut(diamond).diamondCut(batch, address(0), "");
            applied += n;
            console.log("Diamond cut batch complete; facets applied:", applied);
            // Post-batch sanity: the loupe must report EXACTLY the facets
            // applied so far, and the DiamondCutFacet the constructor
            // installed. A silently-reverted or mis-routed
            // facet write inside a batch trips this require before the
            // next batch dispatches, so no half-cut state is left behind.
            uint256 actualApplied =
                DiamondLoupeFacet(diamond).facetAddresses().length;
            require(
                actualApplied == applied + 1,
                "DeployDiamond: batch cut did not register all facets"
            );
        }

        // Issue #72 — per-selector ownership assertion. The count check
        // above only proves "N distinct facet addresses are registered";
        // it would still pass if any selector got mis-routed (e.g. two
        // facets share a selector and the second cut overwrote the
        // first's route silently). Walk `cuts[]` — the source of truth
        // for what we just dispatched — and assert each selector resolves
        // on the live diamond to *that cut's* facet address. Catches:
        //   - Selector collisions where the later cut clobbered an
        //     earlier facet's selector without any per-cut revert.
        //   - A facet that compiled but whose runtime bytecode didn't
        //     register the expected selector set (impossible in well-
        //     formed Solidity, but the assertion is cheap and the failure
        //     mode silent without it).
        //   - Drift between the script's `_getXSelectors()` list and the
        //     actual on-chain routing (catches mismatches that the static
        //     SelectorCoverageTest would miss when run against the live
        //     deploy rather than its mirror).
        //
        // O(total selectors) — same loop the diamondCut itself walked,
        // run again as read-only loupe queries against the just-built
        // diamond. Reverts the entire broadcast if any selector is
        // mis-routed; no half-state is persisted because Foundry rolls
        // back the broadcast on require failure.
        DiamondLoupeFacet loupe = DiamondLoupeFacet(diamond);
        for (uint256 i = 0; i < cuts.length; i++) {
            for (uint256 j = 0; j < cuts[i].functionSelectors.length; j++) {
                bytes4 sel = cuts[i].functionSelectors[j];
                address routed = loupe.facetAddress(sel);
                require(
                    routed == cuts[i].facetAddress,
                    "DeployDiamond: selector routed to wrong facet"
                );
            }
        }

        // 4c. #2752 — record the Diamond's ERC-165 claims, now that every
        //     function they name is routed and verified above.
        _recordInterfaces(diamond);

        // ── Step 5: Post-deployment initialization ──────────────────────
        // 5a. Initialize access control (grants all roles to admin)
        AccessControlFacet(diamond).initializeAccessControl();
        console.log("AccessControl initialized.");

        // 5a-bis. #1566 slice 4 PR B (Codex #2186 r4) — record the COMPLETE
        // cut on chain: the custody protocol version and the routed facet
        // set, now that every facet is cut and its routing verified, still
        // under the born-paused state. `activateRewardCustody` and the
        // bootstrap writers refuse on any other set, so a partial refresh can
        // never switch custody onto the holder while a reward path that does
        // not know it is still routed.
        RewardCustodyFacet(diamond).stampRewardCustodyCutover();
        console.log("Reward custody complete-cut record stamped.");

        // 5b. #3569 — no treasury setter: the treasury is the vault code's
        // immutable TREASURY, fixed when the vault implementation is built
        // below (5d) from `treasury`, and read by the Diamond through the
        // vault beacon. The deploy checks that read once the beacon is set.
        //     The retired setter refused a zero treasury; the deploy keeps
        //     that refusal, since nothing could move a zero treasury later
        //     short of new vault code.
        require(treasury != address(0), "DeployDiamond: the treasury is the zero address");

        // 5c. #3205 — the PositionNFT core (before the vault code, which reads
        // it as an immutable; #3205 part 2): the ownership record of every
        // position, outside the Diamond. Not upgradeable; the Diamond is its
        // only minter. Owned by `admin` (the Timelock takes it at handover),
        // guardian `admin` until the operator sets the Pauser Safe (the
        // handover's guardian rotation reaches it through `guardian()`). The
        // Diamond is both its first renderer (tokenURI, contractURI, royalty)
        // and its first transfer check (the sanctions screen and the #2342
        // tier sync).
        positionNFT = AddressPlan.deployPlanned(
            "PositionNFT",
            type(PositionNFT).name,
            abi.encode(admin, diamond, admin, diamond, diamond),
            planCaller,
            deployer
        );
        VaipakamNFTFacet(diamond).initializeNFT(positionNFT);
        // #4365 — the token contract has one address on every network, so
        // this network's ids start at its chain id * 10^10, fixed before the
        // first id is taken. The launch check reads it back. A chain id too
        // large for that (Sepolia, OP Sepolia: outside the launch set) keeps
        // ids from 1; a production chain never does.
        if (block.chainid <= LibPositionTokenId.MAX_CHAIN_ID) {
            VaipakamNFTFacet(diamond).setPositionTokenIdBase(block.chainid * LibPositionTokenId.RANGE);
        } else {
            require(
                !Deployments.requiresProductionGovernance(),
                "DeployDiamond: a production chain's id must fit the position token id range (#4365)"
            );
            console.log("Position token ids: chain id too large for a network base; ids start at 1 here");
        }
        console.log("PositionNFT:", positionNFT);

        // 5c-ii. #3272 — the ProtocolRegistry: the endpoints the Diamond and
        // every vault must agree on, held where no facet can write. Owned by
        // `admin` (the Timelock takes it at handover), guardian `admin` until
        // the handover moves it to the Pauser Safe, and the minimum delay.
        //
        // It seeds, at construction (the only write that does not wait),
        // every entry the Diamond reads: PRICE_GUARD, and RATE_REFERENCE on a
        // chain whose launch list installs one (#3391). Nothing else is a
        // registry entry. The treasury, the order protocol and
        // the default conduit are constants of the vault code (#3431, #3569),
        // and the Diamond keeps its swap adapters in its own storage, so no
        // deploy waits out a delayed add before it is usable.
        //
        // #3272 — and PRICE_GUARD: the one price source the Diamond and the
        // vaults read. The guard is built in the same step, with its whole
        // starting config, because the registry that points at it is built
        // here (owner decision 2026-11-09, "Set at deploy, checked once"). So
        // the chain's feed registry, the guard's feed source, is created here
        // too; the later DeployFeedRegistry step reuses it and sets a
        // testnet's delay.
        _deployProtocolRegistry(admin);
        console.log("Protocol registry:", protocolRegistry);

        // 5c-iii. #3272 part 2 — the Diamond records the registry, once, and
        // with it the guard's numeraire. Every price the Diamond reads comes
        // from the guard the registry points at, and a guard in any other
        // numeraire is refused (owner decision 2026-11-09, "Fix numeraire at
        // deploy").
        OracleAdminFacet(diamond).initializeProtocolRegistry(protocolRegistry);
        console.log("Protocol registry recorded on the Diamond.");

        // 5c-iv. #3893 (design ruling 2026-11-22) — the aggregator adapter
        // feature's shared implementation, once, while the deployer holds
        // VAULT_ADMIN (5a). Until it is set no adapter can be created, so the
        // feature would be off with nothing saying so. It is deployed here,
        // not at configure, because the storage-layout anchor this run
        // writes at the end of the run binds the adapter template: set later, it would
        // leave the chain's record describing a different template.
        AggregatorAdapterFactoryFacet(diamond).initializeAdapterImplementation(
            ArtifactDeploy.deploy(type(AggregatorAdapterImplementation).name)
        );

        // 5d. #3204 — the vault code and the VaultBeacon every vault resolves
        // it through. The implementation's initializers must be disabled at
        // construction (#905): checked from its Initializable slot, read-only,
        // so a template anyone could initialize is never registered. The
        // beacon is owned by `admin` (the Timelock takes it at handover), its
        // guardian starts as `admin` until the operator sets the Pauser Safe,
        // and version 1 is current from construction.
        //
        // #3205 part 2 / #3431 — the vault code fixes, as immutables, the
        // PositionNFT core (5c, a holder payout's payee) and every endpoint a
        // vault may pay or approve (5c-iii): it reads no registry.
        // #3379 B3 part 2c-2 — the balance-record and commitments code every
        // vault delegatecalls are created together by one code set, deployed
        // just before the vault code that reads them, with the loan lien code
        // the ledger runs (`VaultLoanLiens`) deployed just before the set; the vault code creates
        // its outside-calls code itself.
        address vaultImpl = ArtifactDeploy.deploy(
            type(VaipakamVaultImplementation).name,
            abi.encode(positionNFT, _vaultEndpoints(treasury), 
                ArtifactDeploy.deploy(
                    type(VaultCodeSet).name, abi.encode(ArtifactDeploy.deploy(type(VaultLoanLiens).name))
                )
            )
        );
        require(
            uint256(vm.load(vaultImpl, _OZ_INITIALIZABLE_SLOT)) == type(uint64).max,
            "DeployDiamond: the vault implementation's initializer can still be called"
        );
        vaultBeacon = AddressPlan.deployPlanned(
            "VaultBeacon",
            type(VaultBeacon).name,
            abi.encode(admin, diamond, admin, vaultImpl),
            planCaller,
            deployer
        );
        VaultFactoryFacet(diamond).initializeVaultBeacon(vaultBeacon);
        // #3526 — the same call hands the beacon to the PositionNFT core,
        // which finds a retired holder's vault through it.
        console.log("Vault beacon:", vaultBeacon);
        require(
            AdminFacet(diamond).getTreasury() == treasury,
            "DeployDiamond: the Diamond does not read the vault code's treasury"
        );
        console.log("Treasury (the vault code's):", treasury);

        // 5d-i. Deploy step 4 — the collateral listing executor, bound to
        // this Diamond and to the vault code's conduit, initialized in its
        // own creation. Required on every chain: the handover gate refuses a
        // chain without one.
        _deployListingExecutor(admin);
        console.log("Collateral listing executor:", collateralListingExecutor);

        // 5d-ii. #1566 slice 4 PR A — the delivered reward custody holder.
        //     CONSTRUCTED BY THE DIAMOND ITSELF and bound once, here, while
        //     the Diamond is still paused — no address is supplied, so no
        //     contract can be imitated (Codex #2158 r3 P1). The holder's
        //     address is read back and persisted in the artifact below
        //     (`.rewardCustodyHolder`) for every later script; an in-place
        //     facet refresh NEVER binds or rebinds one (design §5d) — a
        //     refresh that did would leave the attributed balance at the old
        //     address while the Diamond read an empty one. Replacing a holder
        //     is its own paused ceremony (`ReplaceRewardCustodyHolder.s.sol`).
        //     Nothing reads the holder until the chain's custody is ACTIVATED
        //     (#1566 slice 4 PR B): the role is `Unconfigured` here, and the
        //     activation ceremony (`ActivateRewardCustody.s.sol`) runs after
        //     `ConfigureRewardReporter` has given the deployment its reward
        //     role — a fresh deployment takes the same ceremony as a live one,
        //     so binding it here changes no live behaviour.
        address rewardCustodyHolder = RewardCustodyFacet(diamond).bindRewardCustodyHolder();
        console.log("Reward custody holder bound:", rewardCustodyHolder);

        // 5e. The Diamond STAYS PAUSED (#945). It is born paused (see
        //     `VaipakamDiamond.constructor`) so the half-cut window between
        //     `diamondCut 1/2` and `2/2` cannot be exploited, and it used to
        //     be unpaused here. But this script is only the contracts phase:
        //     the price feeds, the sanctions screen, the swap routes and the
        //     CCIP lanes are configured by LATER phases, and the admin key
        //     still owns the Diamond until the handover. Unpausing here made
        //     `createOffer` / `acceptOffer` public before any of that existed.
        //     The first unpause is now `Launch.s.sol`, which reads every
        //     `LibLaunchReadiness` requirement off the chain first, and on a
        //     production chain only prints the Timelock proposal (owner
        //     decision 2026-10-23: the Timelock unpauses after handover).
        console.log("Protocol left PAUSED - run Launch.s.sol once the chain is configured.");

        // 5f. Enable the matcher (Issue #102 / ADR-0010). Ranged offers
        //     need no flag: they are always on (the range master flags
        //     were retired in #2812). `partialFillEnabled` gates the order
        //     matchers and multi-fill; it defaults `false` at the contract
        //     level (the kill-switch convention from ADR-0005), so a fresh
        //     deploy comes up in GTC mode by FLIPPING IT HERE rather than
        //     changing the storage default. An operator who wants a
        //     conservative bake can comment this line out and call it after
        //     a review window.
        //
        //     The deployer holds ADMIN_ROLE (granted by
        //     initializeAccessControl at Step 5a above), so this call
        //     succeeds before the Step 6 handover.
        ConfigFacet(diamond).setPartialFillEnabled(true);
        console.log("Matcher enabled (partial-fill); ranged offers are always on.");

        // 5g. #3717 — the risk-access wait: how long after a wallet raises its
        //     own asset access (or consents to an illiquid pair) the first
        //     deal may use it. The storage default is zero, which would let a
        //     website walk a new user through "raise access, then deal" in
        //     one sitting, so the deploy always sets it.
        _setRiskAccessWait();

        // 5h. #4129 / #3937 — flash lending follows its launch list row
        //     (owner decision 2026-12-02: on at launch on every network).
        _setFlashLending();

        // 5i. #4829 (PRM-133) — the lowest liquidity tier allowed in a
        //     basket, from its launch settings row: unset (the deepest) on a
        //     production chain, the thinnest on a test network.
        _setBasketLowestTier();

        // ── Step 6: Handover to admin (only when admin != deployer) ─────
        // Phase-1 testnet pattern: deployer EOA signs the deploy but the
        // long-lived privileged EOA is a separate admin address. After the
        // handover below, deployer holds NO roles and NO ERC-173 ownership;
        // admin holds DEFAULT_ADMIN + every sub-role + ERC-173 ownership.
        // When admin == deployer (single-EOA anvil / CI setup) this block
        // is a no-op and the deployer retains everything.
        if (admin != deployerAddr) {
            // Single source of truth — the library exposes the canonical
            // role list (Findings 00010). Adding a new role to
            // `LibAccessControl.grantableRoles()` automatically flows
            // here AND through `initializeAccessControl`, so the deploy
            // script can never grant a strict subset of what the
            // library granted (which used to leave roles unowned or on
            // the deployer post-handover).
            bytes32[] memory roles = LibAccessControl.grantableRoles();

            // 6a. Grant every role to admin (deployer holds DEFAULT_ADMIN
            //     from initializeAccessControl above, which is the role
            //     admin for every other role).
            for (uint256 i = 0; i < roles.length; i++) {
                AccessControlFacet(diamond).grantRole(roles[i], admin);
            }
            console.log("All roles granted to admin:", roles.length);

            // 6b. Transfer ERC-173 ownership (gates future diamondCut).
            OwnershipFacet(diamond).transferOwnership(admin);
            console.log("ERC-173 ownership transferred to:", admin);

            // 6c. Renounce every role from deployer. DEFAULT_ADMIN_ROLE
            //     (index 0 by the library's convention) is renounced
            //     LAST so if any earlier step had reverted the deployer
            //     still holds the root admin and can recover.
            for (uint256 i = roles.length; i > 0; i--) {
                AccessControlFacet(diamond).renounceRole(
                    roles[i - 1],
                    deployerAddr
                );
            }
            console.log("Deployer renounced all roles:", roles.length);
        } else {
            console.log("admin == deployer, skipping handover.");
        }

        vm.stopBroadcast();

        // ── Step 6z: vault address derivation (owner review of #3489) ───
        // Off the broadcast, so nothing reaches the chain.
        _requireVaultAddressDerivation(diamond);

        // ── Step 7: Persist deployment artifact ─────────────────────────
        // Write the Diamond + vault-impl addresses to
        // `deployments/<chain-slug>/addresses.json`. Every subsequent
        // script (Configure*, Wire*, Upgrade*, seeders, smoke tests)
        // reads from this file via `Deployments.readDiamond()` etc.
        // — operators no longer need to chain-prefix env vars across
        // every follow-on broadcast. The file is committed and is the
        // canonical source of truth post-deploy. Writes happen OUTSIDE
        // the broadcast (no on-chain effect) so a missing FS-write
        // permission only fails the file step, not the deploy.
        //
        // Issue #72 — operator/test escape hatch: set
        // `DEPLOY_SKIP_ARTIFACTS=true` to bypass the addresses.json
        // writes entirely. The deploy-integration test sets this so a
        // `forge test` run can exercise `run()` end-to-end (Steps 1–6
        // including the per-selector ownership assertion above) without
        // clobbering the committed `deployments/anvil/addresses.json`
        // every CI invocation. Since #2070 r27 the skip is honoured ONLY on
        // Anvil or under `forge test`, and a dry-run (no --broadcast) never
        // writes: `Deployments.artifactWriteMode` is the one rule, and a live
        // broadcast with the flag set reverts at the top of `runWith` before
        // any transaction — a Diamond that reaches a chain reaches the
        // inventory.
        if (!Deployments.artifactWritesEnabled()) {
            console.log("artifact writes are off for this run (dry-run, or DEPLOY_SKIP_ARTIFACTS on Anvil / under forge test) -- skipping addresses.json writes.");
            return;
        }

        // #2253 r3 P1 — capture the artifact BEFORE this run rewrites it.
        // Every write below lands on the CANONICAL file, and filesystem
        // cheatcode effects survive a revert; on a `--broadcast` run forge
        // executes this whole body in its pre-send simulation, so a failed
        // verification at Step 7b would otherwise leave the inventory's source
        // of truth describing a Diamond that was never deployed. Step 7b
        // restores this snapshot before reverting.
        Deployments.writeChainHeader();

        Deployments.writeDiamond(diamond);

        // Issue #69 — record the authoritative facet count into
        // addresses.json so the shell verify phase exact-matches the
        // live diamond against it. This is the single source of truth:
        // no hardcoded facet count drifts in the deploy scripts.
        // Written here, after `vm.stopBroadcast()` and alongside the
        // other artifact writes — never mid-broadcast — so a revert in
        // Step 5/6 can't leave a `.facetCount` that disagrees with the
        // `.diamond` / facet-address keys still describing the prior
        // deploy.
        // One more than `cuts`: the DiamondCutFacet the constructor installed.
        Deployments.writeUint(".facetCount", cuts.length + 1);

        // Per-chain context that downstream scripts (and the frontend
        // env builder) consume directly from addresses.json:
        //   - chainSlug:   stable identifier matching the directory
        //   - deployBlock: l2 block in which the Diamond proxy was created
        //                  (frontend uses this as the lower-bound for
        //                  log scans — `eth_getLogs(fromBlock=deployBlock)`).
        //                  On Arbitrum chains the EVM `block.number` opcode
        //                  returns the l1 block (sequencer-approximate),
        //                  NOT the l2 block where the deploy actually
        //                  landed. `Deployments.writeDeployBlock()` (no
        //                  arg) reads ArbSys.arbBlockNumber() on Arb
        //                  chains and falls through to block.number
        //                  elsewhere. Do NOT pass block.number directly
        //                  from this script.
        //   - vaultImpl:  the vault implementation registered as the beacon's
        //                  version 1 (#3204); later versions are read from the
        //                  beacon (`versionOf`)
        //   - vaultBeacon: the VaultBeacon every vault resolves its code through
        //   - weth/treasury/admin: shared addresses every operator UI
        //                  cross-references against the .env they hold
        //
        // All of these are stable for the lifetime of this Diamond
        // deploy; rewriting them on each run is idempotent.
        Deployments.writeChainSlug();
        Deployments.writeDeployBlock();
        {
            (address impl1, ) = VaultBeacon(vaultBeacon).versionOf(1);
            Deployments.writeVaultImpl(impl1);
        }
        Deployments.writeVaultBeacon(vaultBeacon);
        Deployments.writePositionNFT(positionNFT);
        Deployments.writeProtocolRegistry(protocolRegistry);
        Deployments.writeAggregatorAdapterTemplate(AggregatorAdapterFactoryFacet(diamond).aggregatorAdapterTemplate());
        Deployments.writeCollateralListingExecutor(collateralListingExecutor);
        Deployments.writeVaultProtection(vaultProtection);
        Deployments.writeVaultLimit(vaultLimit);
        Deployments.writeVaultOwnLimits(vaultOwnLimits);
        Deployments.writeVaultRecovery(vaultRecovery);
        Deployments.writeVaultReplacement(vaultReplacement);
        Deployments.writePriceGuard(priceGuard);
        Deployments.writePriceGuardReader(PriceGuard(priceGuard).READER());
        Deployments.writePriceGuardRules(PriceGuard(priceGuard).RULES());
        Deployments.writeSequencerOutageClock(address(PriceGuardReader(PriceGuard(priceGuard).READER()).CLOCK()));
        Deployments.writeSequencerOutageRecord(
            address(PriceGuardReader(PriceGuard(priceGuard).READER()).CLOCK().RECORD())
        );
        if (rateReference != address(0)) {
            Deployments.writeRateReference(rateReference);
            Deployments.writeRateReferenceReads(RateReference(rateReference).READS());
        }
        Deployments.writeOutflowLimitConfig(outflowLimitConfig);
        Deployments.writePauseRecord(pauseRecord);
        if (feedRegistryCreated) Deployments.writeFeedRegistry(feedRegistry);
        Deployments.writeTreasury(treasury);
        Deployments.writeAdmin(admin);
        // #1566 slice 4 PR A — the custody holder's address is part of the
        // deployment's identity (design §5d): later scripts read it back
        // rather than re-deploying one.
        Deployments.writeRewardCustodyHolder(rewardCustodyHolder);

        // Per-facet addresses — written under `.facets.<key>`. The
        // Diamond proxy is the only address frontend / dApp callers
        // need at runtime, but per-facet addresses are surfaced so
        // explorer-link UIs (PublicDashboard "Transparency" block) can
        // deep-link to the actual implementation contract for each
        // selector group, and so post-deploy upgrade scripts have a
        // stable handle without re-reading the broadcast log.
        Deployments.writeFacet("diamondCutFacet",         address(cutFacet));
        Deployments.writeFacet("diamondLoupeFacet",       address(loupeFacet));
        Deployments.writeFacet("ownershipFacet",          address(ownershipFacet));
        Deployments.writeFacet("accessControlFacet",      address(accessControlFacet));
        Deployments.writeFacet("adminFacet",              address(adminFacet));
        Deployments.writeFacet("profileFacet",            address(profileFacet));
        Deployments.writeFacet("oracleFacet",             address(oracleFacet));
        Deployments.writeFacet("oracleAdminFacet",        address(oracleAdminFacet));
        Deployments.writeFacet("vaipakamNFTFacet",        address(nftFacet));
        Deployments.writeFacet("vaultFactoryFacet",      address(vaultFactoryFacet));
        Deployments.writeFacet("offerCreateFacet",        address(offerCreateFacet));
        Deployments.writeFacet("offerParallelSaleFacet",  address(offerParallelSaleFacet));
        Deployments.writeFacet("offerAcceptFacet",        address(offerAcceptFacet));
        Deployments.writeFacet("offerAcceptFeeFacet",     address(offerAcceptFeeFacet));
        Deployments.writeFacet("offerAcceptTermsFacet",   address(offerAcceptTermsFacet));
        Deployments.writeFacet("offerMatchFacet",         address(offerMatchFacet));
        Deployments.writeFacet("offerCancelFacet",        address(offerCancelFacet));
        // #193 / Codex round-2 — persist OfferMutateFacet for explorer
        // transparency links, operator scripts, and upgrade audits.
        Deployments.writeFacet("offerMutateFacet",        address(offerMutateFacet));
        Deployments.writeFacet("loanFacet",               address(loanFacet));
        Deployments.writeFacet("loanOpenRecordFacet",     address(loanOpenRecordFacet));
        Deployments.writeFacet("cadenceAdmissionFacet",   address(cadenceAdmissionFacet));
        Deployments.writeFacet("basketFacet",             address(basketFacet));
        Deployments.writeFacet("basketOfferFacet",        address(basketOfferFacet));
        Deployments.writeFacet("basketLoanFacet",         address(basketLoanFacet));
        Deployments.writeFacet("basketAcceptFacet",       address(basketAcceptFacet));
        Deployments.writeFacet("basketSignedOfferFacet",  address(basketSignedOfferFacet));
        Deployments.writeFacet("basketSlotFacet",         address(basketSlotFacet));
        Deployments.writeFacet("basketSaleFacet",         address(basketSaleFacet));
        Deployments.writeFacet("basketLiquidationFacet",  address(basketLiquidationFacet));
        Deployments.writeFacet("basketReduceFacet",       address(basketReduceFacet));
        Deployments.writeFacet("basketReduceSaleFacet",   address(basketReduceSaleFacet));
        Deployments.writeFacet("basketMatchFacet",        address(basketMatchFacet));
        Deployments.writeFacet("basketSlotMatchFacet",    address(basketSlotMatchFacet));
        Deployments.writeFacet("basketOpenSaleFacet",     address(basketOpenSaleFacet));
        Deployments.writeFacet("basketOpenStepFacet",     address(basketOpenStepFacet));
        Deployments.writeFacet("basketHolderStepFacet",   address(basketHolderStepFacet));
        Deployments.writeFacet("basketExitFacet",         address(basketExitFacet));
        Deployments.writeFacet("basketExitPlanFacet",     address(basketExitPlanFacet));
        Deployments.writeFacet("basketInKindFacet",       address(basketInKindFacet));
        Deployments.writeFacet("signedCollectionOfferFacet", address(signedCollectionOfferFacet));
        Deployments.writeFacet("matchPreviewFacet",       address(matchPreviewFacet));
        Deployments.writeFacet("repayFacet",              address(repayFacet));
        Deployments.writeFacet("repayPeriodicFacet",      address(repayPeriodicFacet));
        Deployments.writeFacet("swapToRepayFacet",        address(swapToRepayFacet));
        Deployments.writeFacet("swapToRepayPartialFacet", address(swapToRepayPartialFacet));
        Deployments.writeFacet("defaultedFacet",          address(defaultedFacet));
        Deployments.writeFacet("riskFacet",               address(riskFacet));
        Deployments.writeFacet("riskMatchLiquidationFacet", address(riskMatchLiquidationFacet));
        Deployments.writeFacet("riskSplitLiquidationFacet", address(riskSplitLiquidationFacet));
        Deployments.writeFacet("riskDiscountedLiquidationFacet", address(riskDiscountedLiquidationFacet));
        Deployments.writeFacet("protectedAccountFacet", address(protectedAccountFacet));
        Deployments.writeFacet("vaultPayoutFacet", address(vaultPayoutFacet));
        Deployments.writeFacet("vaultDepositoryFacet", address(vaultDepositoryFacet));
        Deployments.writeFacet("offerBookFacet", address(offerBookFacet));
        Deployments.writeFacet("saleFloorFacet", address(saleFloorFacet));
        Deployments.writeFacet("vaultOutflowFacet", address(vaultOutflowFacet));
        Deployments.writeFacet("claimFacet",              address(claimFacet));
        Deployments.writeFacet("addCollateralFacet",      address(addCollateralFacet));
        Deployments.writeFacet("treasuryFacet",           address(treasuryFacet));
        Deployments.writeFacet("payrollFacet",            address(payrollFacet));
        Deployments.writeFacet("earlyWithdrawalFacet",    address(earlyWithdrawalFacet));
        Deployments.writeFacet("earlyWithdrawalDirectFacet", address(earlyWithdrawalDirectFacet));
        Deployments.writeFacet("partialWithdrawalFacet",  address(partialWithdrawalFacet));
        Deployments.writeFacet("precloseFacet",           address(precloseFacet));
        Deployments.writeFacet("precloseOffsetFacet",     address(precloseOffsetFacet));
        Deployments.writeFacet("prepayListingFacet",      address(prepayListingFacet));
        Deployments.writeFacet("refinanceFacet",          address(refinanceFacet));
        Deployments.writeFacet("metricsFacet",            address(metricsFacet));
        Deployments.writeFacet("metricsDashboardFacet",   address(metricsDashboardFacet));
        Deployments.writeFacet("vpfiTokenFacet",          address(vpfiTokenFacet));
        Deployments.writeFacet("vpfiDiscountFacet",       address(vpfiDiscountFacet));
        Deployments.writeFacet("vpfiDiscountAccumulatorFacet", address(vpfiDiscountAccumulatorFacet));
        Deployments.writeFacet("mirrorTierReceiverFacet", address(mirrorTierReceiverFacet));
        Deployments.writeFacet("protocolBroadcastFacet", address(protocolBroadcastFacet));
        Deployments.writeFacet("interactionRewardsFacet", address(interactionRewardsFacet));
        Deployments.writeFacet("rewardClaimFacet", address(rewardClaimFacet));
        Deployments.writeFacet(
            "rewardHorizonSweepFacet", address(rewardHorizonSweepFacet)
        );
        Deployments.writeFacet("interactionRewardsLensFacet", address(interactionRewardsLensFacet));
        Deployments.writeFacet("rewardReporterFacet",     address(rewardReporterFacet));
        Deployments.writeFacet("rewardAggregatorFacet",   address(rewardAggregatorFacet));
        Deployments.writeFacet("rewardRemittanceFacet",   address(rewardRemittanceFacet));
        Deployments.writeFacet("rewardRemittanceLensFacet", address(rewardRemittanceLensFacet));
        Deployments.writeFacet("rewardRemitDestinationFacet", address(rewardRemitDestinationFacet));
        Deployments.writeFacet("rewardCompensationDispatchFacet", address(rewardCompensationDispatchFacet));
        Deployments.writeFacet("rewardCommitmentFacet",   address(rewardCommitmentFacet));
        Deployments.writeFacet("rewardCustodyFacet",      address(rewardCustodyFacet));
        Deployments.writeFacet("rewardReconciliationFacet", address(rewardReconciliationFacet));
        Deployments.writeFacet("rewardIngressFacet",      address(rewardIngressFacet));
        Deployments.writeFacet("rewardEpochFacet",        address(rewardEpochFacet));
        Deployments.writeFacet("rewardEpochViewFacet",    address(rewardEpochViewFacet));
        Deployments.writeFacet("rewardStagingFacet",      address(rewardStagingFacet));
        Deployments.writeFacet("rewardClaimWalkFacet",    address(rewardClaimWalkFacet));
        Deployments.writeFacet("rewardSweepWalkFacet",    address(rewardSweepWalkFacet));
        Deployments.writeFacet("rewardForfeitWalkFacet",  address(rewardForfeitWalkFacet));
        Deployments.writeFacet("rewardStagingSettleFacet", address(rewardStagingSettleFacet));
        Deployments.writeFacet("rewardStagingDomainFacet", address(rewardStagingDomainFacet));
        Deployments.writeFacet("rewardClosureFacet", address(rewardClosureFacet));
        Deployments.writeFacet("rewardEraFacet", address(rewardEraFacet));
        Deployments.writeFacet("serviceCapacityFacet", address(serviceCapacityFacet));
        Deployments.writeFacet("offerMatchIntentFacet", address(offerMatchIntentFacet));
        Deployments.writeFacet("fallbackCustodyFacet", address(fallbackCustodyFacet));
        Deployments.writeFacet("swapAttemptFacet", address(swapAttemptFacet));
        Deployments.writeFacet("treasuryFeeFacet", address(treasuryFeeFacet));
        Deployments.writeFacet("numeraireValueFacet", address(numeraireValueFacet));
        Deployments.writeFacet("notificationFeeFacet", address(notificationFeeFacet));
        Deployments.writeFacet("rateModelFacet", address(rateModelFacet));
        Deployments.writeFacet("vaipakamNFTMetadataFacet", address(nftMetadataFacet));
        Deployments.writeFacet("forcedSaleFacet", address(forcedSaleFacet));
        Deployments.writeFacet("forcedSalePreviewFacet", address(forcedSalePreviewFacet));
        Deployments.writeFacet("offerPriceGuardFacet", address(offerPriceGuardFacet));
        Deployments.writeFacet("signedOfferMatchFacet", address(signedOfferMatchFacet));
        Deployments.writeFacet("loanClockFacet", address(loanClockFacet));
        Deployments.writeFacet("marketLedgerFacet", address(marketLedgerFacet));
        Deployments.writeFacet("instantMarketFacet", address(instantMarketFacet));
        Deployments.writeFacet("instantFillFacet", address(instantFillFacet));
        Deployments.writeFacet("instantTakeoverFacet", address(instantTakeoverFacet));
        Deployments.writeFacet("offerMaterializeFacet", address(offerMaterializeFacet));
        Deployments.writeFacet("collectionOfferFacet", address(collectionOfferFacet));
        Deployments.writeFacet("readyBalanceFacet", address(readyBalanceFacet));
        Deployments.writeFacet("feeLevelsFacet", address(feeLevelsFacet));
        Deployments.writeFacet("settlementLegFacet", address(settlementLegFacet));
        Deployments.writeFacet("recoveryClawbackFacet", address(recoveryClawbackFacet));
        Deployments.writeFacet("collateralConcentrationFacet", address(collateralConcentrationFacet));
        Deployments.writeFacet("collateralLienFacet", address(collateralLienFacet));
        Deployments.writeFacet("standingInstructionFacet", address(standingInstructionFacet));
        Deployments.writeFacet("claimViewFacet", address(claimViewFacet));
        Deployments.writeFacet("lenderIntentViewFacet", address(lenderIntentViewFacet));
        Deployments.writeFacet("integratorFacet", address(integratorFacet));
        Deployments.writeFacet("standingOfferCheckFacet", address(standingOfferCheckFacet));
        Deployments.writeFacet("referralFacet", address(referralFacet));
        Deployments.writeFacet("rateLinkFacet", address(rateLinkFacet));
        Deployments.writeFacet("lenderCashOutFacet", address(lenderCashOutFacet));
        Deployments.writeFacet("lenderAdvanceFacet", address(lenderAdvanceFacet));
        Deployments.writeFacet("lenderAdvanceRuleFacet", address(lenderAdvanceRuleFacet));
        Deployments.writeFacet("lenderSideFacet", address(lenderSideFacet));
        Deployments.writeFacet("positionWorthFacet", address(positionWorthFacet));
        Deployments.writeFacet("fallbackMatchLegFacet", address(fallbackMatchLegFacet));
        Deployments.writeFacet("outflowLimitFacet", address(outflowLimitFacet));
        Deployments.writeFacet("outflowLimitViewFacet", cuts[198].facetAddress);
        Deployments.writeFacet("priceRecordFacet", cuts[199].facetAddress);
        Deployments.writeFacet("lenderRecoveryFacet", cuts[202].facetAddress);
        Deployments.writeFacet("liquidationFormFacet", cuts[201].facetAddress);
        Deployments.writeFacet("loanFiguresFacet", cuts[200].facetAddress);
        Deployments.writeFacet("graceNftSaleFacet", cuts[203].facetAddress);
        Deployments.writeFacet("swapToRepaySettleFacet", address(swapToRepaySettleFacet));
        Deployments.writeFacet("collateralSwapFacet", address(collateralSwapFacet));
        Deployments.writeFacet("collateralSwapCheckFacet", address(collateralSwapCheckFacet));
        Deployments.writeFacet("treasuryParkFacet", address(treasuryParkFacet));
        Deployments.writeFacet("confidenceTierFacet", address(confidenceTierFacet));
        Deployments.writeFacet("confidenceReadingFacet", cuts[163].facetAddress);
        Deployments.writeFacet("saleAdmissionFacet", address(saleAdmissionFacet));
        Deployments.writeFacet("intentPreviewFacet", address(intentPreviewFacet));
        Deployments.writeFacet("exitInstructionFacet", address(exitInstructionFacet));
        Deployments.writeFacet("lendingBalanceFacet", address(lendingBalanceFacet));
        Deployments.writeFacet("borrowingFacet", address(borrowingFacet));
        Deployments.writeFacet("standingInstructionPlanFacet", address(standingInstructionPlanFacet));
        Deployments.writeFacet("exitInstructionSettingsFacet", address(exitInstructionSettingsFacet));
        Deployments.writeFacet("earlyWithdrawalSettleFacet", address(earlyWithdrawalSettleFacet));
        Deployments.writeFacet("rewardStagingViewFacet", address(rewardStagingViewFacet));
        Deployments.writeFacet("flashLoanFacet", address(flashLoanFacet));
        Deployments.writeFacet("vaultRepayFacet", address(vaultRepayFacet));
        Deployments.writeFacet("vaultAssetRepayFacet", address(vaultAssetRepayFacet));
        Deployments.writeFacet("saleExitVerdictFacet", address(saleExitVerdictFacet));
        Deployments.writeFacet("sellerClaimFacet", address(sellerClaimFacet));
        Deployments.writeFacet("refinancePayoffFacet", address(refinancePayoffFacet));
        Deployments.writeFacet("repatriationFacet",       address(repatriationFacet));
        Deployments.writeFacet("configFacet",             address(configFacet));
        // #394 (Codex #647 round-8 P2) — persist the carved-out NumeraireConfigFacet
        // so addresses.json (explorer verification / upgrade scripts / audits) can
        // locate its selector group.
        Deployments.writeFacet("numeraireConfigFacet",    address(numeraireConfigFacet));
        Deployments.writeFacet("legalFacet",              address(legalFacet));
        Deployments.writeFacet("autoLifecycleFacet",      address(autoLifecycleFacet));
        Deployments.writeFacet("autoLifecycleSettingsFacet", address(autoLifecycleSettingsFacet));
        Deployments.writeFacet("autoExtendChargeFacet", address(autoExtendChargeFacet));
        Deployments.writeFacet("rateAuctionFacet", address(rateAuctionFacet));
        Deployments.writeFacet("rateAuctionSettleFacet", address(rateAuctionSettleFacet));
        Deployments.writeFacet("graceSaleFacet", address(graceSaleFacet));
        Deployments.writeFacet("graceSaleQuoteFacet", address(graceSaleQuoteFacet));
        Deployments.writeFacet("lastSaleFacet", address(lastSaleFacet));
        Deployments.writeFacet("lastSaleViewFacet", address(lastSaleViewFacet));
        Deployments.writeFacet("safetyStepFacet", address(safetyStepFacet));
        Deployments.writeFacet("loanTermsFacet", address(loanTermsFacet));
        Deployments.writeFacet("loanChangeFacet", address(loanChangeFacet));
        Deployments.writeFacet("claimPartsFacet", address(claimPartsFacet));
        Deployments.writeFacet("sharedTopUpFacet", address(sharedTopUpFacet));
        Deployments.writeFacet("reserveRefillFacet", address(reserveRefillFacet));
        Deployments.writeFacet("standingInstructionStepFacet", address(standingInstructionStepFacet));
        Deployments.writeFacet("encumbranceMutateFacet",  address(encumbranceMutateFacet));
        // #393 v1 — LenderIntentVault standing-terms surface.
        Deployments.writeFacet("lenderIntentFacet",       address(lenderIntentFacet));
        // #671 — progressive risk-access facet (per-vault tiers + consent).
        Deployments.writeFacet("riskAccessFacet",         address(riskAccessFacet));
        Deployments.writeFacet("riskPreviewFacet",        address(riskPreviewFacet));
        Deployments.writeFacet("multicallFacet",          address(multicallFacet));
        Deployments.writeFacet("feeEntitlementFacet",     address(feeEntitlementFacet));
        // #1793 — these thirteen were CUT into the Diamond above but never
        // recorded here, so a fresh deploy left their addresses out of
        // addresses.json entirely. Every one of them is already a typed field on
        // the TS `Deployment` type, because `RefreshAllFacetsInPlace` writes all
        // 73 keys through `items[i].key` — so consumers of
        // `@vaipakam/contracts/deployments` expect these keys, and only a
        // never-refreshed chain was missing them. The addresses were always
        // recoverable (loupe `facetAddress(bytes4)`, broadcast logs), which is
        // why this was an inconvenience rather than a lost deploy — but the
        // artifact is supposed to be the record.
        //
        // STEP 7b BELOW NOW STOPS THIS FROM REGROWING (#1800, #2253 r2). A
        // predeploy step that read these scripts as TEXT was written and
        // withdrawn first — review found thirteen ways past it, because proving
        // a registration executes under a stable identity on every chain is a
        // scope-and-control-flow question a text parser cannot answer. What
        // replaces it needs no parsing: after these writes, the deploy reads
        // back the artifact it just produced and requires every facet the built
        // Diamond routes to appear in it. Adding a facet still means adding its
        // write HERE — the difference is that forgetting now fails the deploy
        // instead of passing silently.
        Deployments.writeFacet("aggregatorAdapterFactoryFacet", address(aggregatorAdapterFactoryFacet));
        Deployments.writeFacet("consolidationFacet",      address(consolidationFacet));
        Deployments.writeFacet("intentConfigFacet",       address(intentConfigFacet));
        Deployments.writeFacet("intentDispatchFacet",     address(intentDispatchFacet));
        Deployments.writeFacet("nftPrepayAutoListFacet",  address(nftPrepayAutoListFacet));
        Deployments.writeFacet("nftPrepayDutchListingFacet", address(nftPrepayDutchListingFacet));
        Deployments.writeFacet("nftPrepayListingAtomicFacet", address(nftPrepayListingAtomicFacet));
        Deployments.writeFacet("nftPrepayListingFacet",   address(nftPrepayListingFacet));
        Deployments.writeFacet("offerPreviewFacet",       address(offerPreviewFacet));
        Deployments.writeFacet("receiverFacet",           address(receiverFacet));
        Deployments.writeFacet("signedOfferFacet",        address(signedOfferFacet));
        Deployments.writeFacet("swapToRepayIntentFacet",  address(swapToRepayIntentFacet));
        Deployments.writeFacet("perkFacet",               address(perkFacet));
        Deployments.writeFacet("rewardBroadcastFacet",   address(rewardBroadcastFacet));

        // ── Summary + completeness check ────────────────────────────────
        // Prints the header, the Diamond, and EVERY facet this run recorded —
        // read back from the artifact — then requires every facet installed in
        // the Diamond to appear there.
        //
        // The per-facet lines used to be a second hand-maintained block of ~45
        // `console.log`s right here, naming the same addresses the `writeFacet`
        // block above had just written. Printing from the artifact instead is
        // the honest summary: the operator sees what was RECORDED, so a missing
        // `writeFacet` shows up as a missing line rather than being masked by a
        // parallel list that still had it — which is exactly how #1798 stayed
        // invisible to anyone reading a deploy log.
        //
        // The failure branch is the library's: it restores the artifact this
        // run overwrote before re-reverting, so a caught omission does not
        // leave the inventory describing a Diamond that was never deployed.
        Deployments.finalizeArtifact(diamond, _facetRecordingFailure);

        // #2092 item 1 — the chain now runs this checkout's layout. A fresh
        // Diamond replaces any record an earlier deployment left: the anchor
        // names this Diamond, so the old one's record can no longer be used.
        StorageLayoutRecord.record(diamond);

        console.log("");
        console.log("Admin:                ", admin);
        console.log("Treasury:             ", treasury);
        console.log("");
        console.log("!! Cross-chain reward plumbing still requires per-chain wiring:");
        console.log("   - RewardReporterFacet.setRewardMessenger / setBaseChainId");
        console.log("   - RewardReporterFacet.setIsCanonicalRewardChain (true only on Base)");
        console.log("   - RewardAggregatorFacet.setExpectedSourceChainIds (Base only)");
        console.log("   See docs/ops/DeploymentRunbook.md section 3.");

    }

    // ── Helper: build a FacetCut struct ─────────────────────────────────
    function _buildCut(
        address facet,
        bytes4[] memory selectors
    ) internal pure returns (IDiamondCut.FacetCut memory) {
        return IDiamondCut.FacetCut({
            facetAddress: facet,
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: selectors
        });
    }

    /// @dev #3717 — the risk-access wait, in seconds. A mainnet (any chain
    ///      `TestnetChains` does not name) gets 48 hours, and
    ///      `RISK_ACCESS_UNLOCK_COOLDOWN_SEC` may only raise it there. A public
    ///      testnet gets 10 minutes, so a tester waits briefly and the flow is
    ///      still the real one; a local chain (31337) gets none, so a scripted
    ///      raise-then-deal runs in one go. Either may be overridden by the
    ///      variable. The setter enforces its own bounds (at most 30 days, at
    ///      least one hour on a mainnet), and the launch check refuses a
    ///      mainnet whose wait is under the same 48 hours (#3266).
    function _setRiskAccessWait() internal {
        uint64 wait;
        if (!TestnetChains.isTestnet(block.chainid)) {
            uint64 least = LibLaunchReadiness.MIN_LAUNCH_RISK_ACCESS_WAIT;
            wait = EnvNumbers.u64Or("RISK_ACCESS_UNLOCK_COOLDOWN_SEC", least);
            require(wait >= least, "DeployDiamond: a mainnet's risk access wait is at least 48 hours (#3717, #3266)");
        } else {
            wait = EnvNumbers.u64Or("RISK_ACCESS_UNLOCK_COOLDOWN_SEC", block.chainid == 31337 ? 0 : 10 minutes);
        }
        RiskAccessFacet(diamond).setRiskAccessUnlockCooldown(wait);
        // PRC-661 — a mainnet runs the access levels from its first day; the
        // launch check refuses it otherwise. A testnet's operator turns them
        // on once its assets have earned their tiers.
        if (!TestnetChains.isTestnet(block.chainid)) ConfigFacet(diamond).setRiskAccessGateEnabled(true);
        console.log("Risk access wait (seconds):", uint256(wait));
    }

    /// @dev #2752 — one empty `diamondCut` whose initializer,
    ///      `DiamondInterfacesInit.init`, writes the Diamond's ERC-165 table
    ///      from the one list of interfaces it advertises. The standard
    ///      EIP-2535 init route: the initializer runs by delegatecall in the
    ///      Diamond's storage and is never routed, so it adds no selector.
    /// @dev Step 5c-ii, in its own frame (runWith is at the viaIR budget).
    ///      Builds the price guard (#3272), then seeds TREASURY and
    ///      PRICE_GUARD, and refuses a registry that does not name both: an
    ///      empty registry would leave every vault refusing every fee.
    /// @dev #3431 — the endpoints the vault code fixes. Seaport 1.6 and the
    ///      1inch order protocol (the v6 router, which hosts LOP v4) share one
    ///      address on every chain they serve, so they are the defaults;
    ///      `VAULT_SEAPORT` and `VAULT_ORDER_PROTOCOL` override them. The
    ///      listing conduit has ONE input, its Seaport conduit key
    ///      (`VAULT_LISTING_CONDUIT_KEY`, OpenSea's by default): the conduit
    ///      address is resolved from it through that Seaport's conduit
    ///      controller, so the two can never disagree. Only a local chain
    ///      whose Seaport has no code (a test or Anvil) keeps the default
    ///      conduit address unresolved; a production chain never does. The
    ///      price guard is the #3447 guard this deploy built in 5c-ii.
    function _vaultEndpoints(address treasury)
        internal
        returns (VaultOutflowTypes.VaultEndpoints memory e)
    {
        e.treasury = treasury;
        e.seaport = vm.envOr("VAULT_SEAPORT", address(0x0000000000000068F116a894984e2DB1123eB395));
        e.orderProtocol = vm.envOr("VAULT_ORDER_PROTOCOL", address(0x111111125421cA6dc452d289314280a0f8842A65));
        e.conduitKey = vm.envOr(
            "VAULT_LISTING_CONDUIT_KEY", bytes32(0x0000007b02230091a7ed01230072f7006a004d60a8d4e71d599b8104250f0000)
        );
        e.priceGuard = priceGuard; // #3447, built in 5c-ii
        // #3379 B2 — the protected-mode code every vault delegatecalls:
        // stateless, not upgradeable, fixed in the vault code.
        // #3246 part 2 — the recovery-address and clawback code, fixed in it.
        vaultRecovery = ArtifactDeploy.deploy(type(VaultRecovery).name);
        vaultReplacement = ArtifactDeploy.deploy(type(VaultReplacement).name);
        // #4230 — the owner's own withdrawal settings, on the platform's
        // settings contract.
        vaultOwnLimits = ArtifactDeploy.deploy(type(VaultOwnLimits).name, abi.encode(outflowLimitConfig));
        vaultProtection = ArtifactDeploy.deploy(
            type(VaultProtection).name, abi.encode(vaultRecovery, vaultReplacement, vaultOwnLimits)
        );
        e.protection = vaultProtection;
        // #4230 — the vault's own line of the withdrawal limit, on the same
        // guard and settings as the platform's and on the pause record, all
        // three fixed in it.
        vaultLimit =
            ArtifactDeploy.deploy(type(VaultLimit).name, abi.encode(priceGuard, outflowLimitConfig, pauseRecord));
        e.limit = vaultLimit;
        bool production = Deployments.requiresProductionGovernance();
        if (production) {
            require(e.seaport.code.length != 0, "DeployDiamond: no code at the vault's Seaport");
            require(e.orderProtocol.code.length != 0, "DeployDiamond: no code at the vault's order protocol");
        }
        if (e.seaport.code.length != 0) {
            (,, address controller) = ISeaportOrderHash(e.seaport).information();
            (address conduit, bool exists) = IConduitController(controller).getConduit(e.conduitKey);
            require(exists && conduit != address(0), "DeployDiamond: the vault's conduit key is not deployed on its Seaport");
            e.conduit = conduit;
        } else {
            require(!production, "DeployDiamond: no code at the vault's Seaport");
            e.conduit = 0x1E0049783F008A0085193E00003D00cd54003c71; // local only: OpenSea's conduit, unresolved
        }
        _vaultSeaport = e.seaport;
        _vaultConduit = e.conduit;
    }

    /// @dev Step 5d-i, deploy step 4 — the collateral listing executor, the
    ///      Seaport zone the prepay-listing path trusts. In one creation the
    ///      proxy is built and initialized (so nobody can initialize it
    ///      first), owned by `admin` (the Timelock takes it at handover,
    ///      Ownable2Step), bound to this Diamond, and approving exactly one
    ///      conduit: the one the vault code fixes, on the vault code's
    ///      Seaport. No other conduit is approved. The implementation's
    ///      initializers must be disabled at construction. The Diamond's
    ///      setter then refuses anything that is not bound to it.
    function _deployListingExecutor(address admin) internal {
        address impl = ArtifactDeploy.deploy(type(CollateralListingExecutor).name);
        require(
            uint256(vm.load(impl, _OZ_INITIALIZABLE_SLOT)) == type(uint64).max,
            "DeployDiamond: the listing executor implementation's initializer can still be called"
        );
        collateralListingExecutor = ArtifactDeploy.deploy(
            type(ERC1967Proxy).name,
            abi.encode(
                impl,
                abi.encodeCall(CollateralListingExecutor.initialize, (_vaultSeaport, diamond, admin, _vaultConduit))
            )
        );
        PrepayListingFacet(diamond).setCollateralListingExecutor(collateralListingExecutor);
        require(
            PrepayListingFacet(diamond).getCollateralListingExecutor() == collateralListingExecutor,
            "DeployDiamond: the Diamond does not name the listing executor"
        );
    }

    function _deployProtocolRegistry(address admin) internal {
        _deployPriceGuard(admin);
        // #3824 — the launch list decides whether this chain carries a rate
        // reference: a chain whose row reads `not-installed` gets none, so
        // its registry names none and every market-linked read reports "no
        // reference" (LibRateReference). The chain then records that in its
        // `notInstalled` declaration (RecordLaunchList).
        bool withRateReference = _launchListInstalls(LaunchRows.RATE_REFERENCE);
        if (withRateReference) _deployRateReference(admin);
        // #3569 — the treasury is not a registry pointer: it is the vault
        // code's immutable TREASURY, written nowhere else.
        _deployOutflowLimitConfig(admin);
        // #4230 — the pause record is bound to this Diamond for good.
        pauseRecord = ArtifactDeploy.deploy(type(PauseRecord).name, abi.encode(diamond));
        bytes32[] memory keys = new bytes32[](withRateReference ? 4 : 3);
        address[] memory values = new address[](keys.length);
        keys[0] = RegistryKeys.PRICE_GUARD;
        values[0] = priceGuard;
        // #3206 — OUTFLOW_LIMIT: the withdrawal limit settings. Every
        // Withdraw, release and escape reads them; a registry that named
        // none would refuse withdrawals.
        keys[keys.length - 1] = RegistryKeys.OUTFLOW_LIMIT;
        values[keys.length - 1] = outflowLimitConfig;
        // #4230 — PAUSE_RECORD: told of every manual pause and unpause.
        keys[1] = RegistryKeys.PAUSE_RECORD;
        values[1] = pauseRecord;
        if (withRateReference) {
            // #3337 part 1 — RATE_REFERENCE: the rate reference the Diamond
            // reads for market-linked rate limits and the warning band. Born
            // with no series; each asset's series is proposed by its owner
            // and opens after the reference's own delay (a separate
            // configure step).
            keys[2] = RegistryKeys.RATE_REFERENCE;
            values[2] = rateReference;
        }
        protocolRegistry = ArtifactDeploy.deploy(
            type(ProtocolRegistry).name,
            abi.encode(admin, admin, uint256(3 days), keys, values)
        );
        // #3391 — the registry is born with every key this deploy seeds, and
        // never empty: each seeded pointer reads back as given.
        require(keys.length != 0, "DeployDiamond: the protocol registry seeds no key");
        for (uint256 i; i < keys.length; ++i) {
            require(
                values[i] != address(0) && IProtocolRegistryReader(protocolRegistry).requirePointer(keys[i]) == values[i],
                "DeployDiamond: a seeded registry pointer does not read back"
            );
        }
        require(
            IProtocolRegistryReader(protocolRegistry).requirePointer(RegistryKeys.PRICE_GUARD) == priceGuard,
            "DeployDiamond: the protocol registry does not name the price guard"
        );
    }

    /// @dev #3206 — the withdrawal limit settings, owned and guarded by the
    ///      admin until the handover moves the owner to the Timelock and the
    ///      guardian to the Pauser Safe. The first values are the
    ///      owner's numbers (2026-12-02): a $1,000 threshold over 24 hours,
    ///      a 24-hour wait, $250,000 of room per vault per asset, 20 NFTs per
    ///      vault, and per asset for all vaults $500,000 on a production chain
    ///      (the mainnet launch line) or $2,000,000 on a testnet, each
    ///      refilling over 24 hours, in the price guard's unit of account,
    ///      and 48 hours as the longest further wait of a held withdrawal.
    function _deployOutflowLimitConfig(address admin) internal {
        IOutflowLimitConfig.Limits memory l = IOutflowLimitConfig.Limits({
            threshold: 1_000e18,
            delay: 24 hours,
            vaultCap: 250_000e18,
            vaultRefill: 24 hours,
            platformCap: Deployments.requiresProductionGovernance() ? 500_000e18 : 2_000_000e18,
            platformRefill: 24 hours,
            nftCap: 20,
            nftRefill: 24 hours,
            numeraire: PriceGuard(priceGuard).NUMERAIRE_SYMBOL(),
            lastWait: 48 hours
        });
        outflowLimitConfig = ArtifactDeploy.deploy(type(OutflowLimitConfig).name, abi.encode(admin, admin, l));
        require(
            OutflowLimitConfig(outflowLimitConfig).limits().numeraire == l.numeraire,
            "DeployDiamond: the withdrawal limit settings do not read back"
        );
    }

    /// @dev #3824 — whether the launch list expects `id` installed on this
    ///      chain: every value but `not-installed` (an unanswered row is
    ///      installed, and the handover gate then refuses it on a main
    ///      network until it is answered).
    function _launchListInstalls(string memory id) internal view returns (bool) {
        return _launchListState(id) != LaunchList.State.NotInstalled;
    }

    /// @dev What the launch list expects of row `id` on this chain.
    function _launchListState(string memory id) internal view returns (LaunchList.State) {
        LaunchList.Row[] memory rows =
            LaunchList.rows(LaunchList.load(), block.chainid, Deployments.requiresProductionGovernance());
        for (uint256 i; i < rows.length; ++i) {
            if (keccak256(bytes(rows[i].id)) == keccak256(bytes(id))) return rows[i].expected;
        }
        revert(string.concat("DeployDiamond: the launch list has no row ", id));
    }

    /// @dev Step 5h, in its own frame (runWith is at the viaIR budget). The
    ///      flash lending switch defaults off; the deploy turns it on where
    ///      the launch list's `flash-lending` row is `on` (every network
    ///      since the owner's decision of 2026-12-02), while the deployer
    ///      still holds ADMIN_ROLE, and sets the lender fee bounds to the
    ///      governed values in `script/launch/launch-settings.json` (5/5 bps
    ///      at launch), the same file the launch check compares. Lending
    ///      still needs each lender's own consent. The handover gate and the
    ///      daily launch check report a chain that disagrees.
    function _setFlashLending() internal {
        if (_launchListState(LaunchRows.FLASH_LENDING) != LaunchList.State.On) {
            console.log("Flash lending left off (launch list)");
            return;
        }
        (uint16 minBps, uint16 maxBps,) =
            LaunchSettings.flashFeeBounds(LaunchSettings.load(), Deployments.requiresProductionGovernance());
        FlashLoanFacet(diamond).setFlashFeeBounds(minBps, maxBps);
        FlashLoanFacet(diamond).setFlashLendingEnabled(true);
        console.log("Flash lending switched on (launch list); lender fee bounds (bps):", uint256(minBps), uint256(maxBps));
    }

    /// @dev Step 5i, in its own frame. The setting reads the deepest tier (3)
    ///      while unset, which is the production value, so a production chain
    ///      gets no write. Elsewhere the deploy writes the governed value from
    ///      `script/launch/launch-settings.json` (the thinnest tier on test
    ///      networks, owner decision 2026-12-21) while the deployer still holds
    ///      ADMIN_ROLE; the daily launch check compares the same row.
    function _setBasketLowestTier() internal {
        uint8 tier = LaunchSettings.basketLowestTier(LaunchSettings.load(), Deployments.requiresProductionGovernance());
        if (tier == BasketFacet(diamond).getBasketLowestTier()) {
            console.log("Basket lowest tier left at its default:", uint256(tier));
            return;
        }
        BasketFacet(diamond).setBasketLowestTier(tier);
        console.log("Basket lowest tier set (launch settings):", uint256(tier));
    }

    /// @dev #3337 part 1 — the standalone rate reference, owned by the admin
    ///      (also its first guardian, who may only mute a source). Its change
    ///      delay is 7 days on a production chain and 0 on a testnet, which
    ///      the reference itself allows only on a listed testnet.
    function _deployRateReference(address admin) internal {
        uint64 delay_ = Deployments.requiresProductionGovernance() ? uint64(7 days) : uint64(0);
        rateReference = ArtifactDeploy.deploy(
            type(RateReference).name, abi.encode(admin, admin, delay_)
        );
    }

    function _recordInterfaces(address diamond) internal {
        address interfacesInit = ArtifactDeploy.deploy(type(DiamondInterfacesInit).name);
        IDiamondCut(diamond).diamondCut(
            new IDiamondCut.FacetCut[](0),
            interfacesInit,
            abi.encodeCall(DiamondInterfacesInit.init, ())
        );
        console.log("ERC-165 interfaces recorded.");
    }

    // ── Selector arrays (mirrors HelperTest.sol) ────────────────────────

    function _getLoupeSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = bytes4(keccak256("facets()"));
        s[1] = bytes4(keccak256("facetFunctionSelectors(address)"));
        s[2] = bytes4(keccak256("facetAddresses()"));
        s[3] = bytes4(keccak256("facetAddress(bytes4)"));
        s[4] = bytes4(keccak256("supportsInterface(bytes4)"));
    }

    function _getOwnershipSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = OwnershipFacet.transferOwnership.selector;
        s[1] = OwnershipFacet.owner.selector;
    }

    function _getAccessControlSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](16);
        s[0] = AccessControlFacet.initializeAccessControl.selector;
        s[1] = AccessControlFacet.grantRole.selector;
        s[2] = AccessControlFacet.revokeRole.selector;
        s[3] = AccessControlFacet.renounceRole.selector;
        s[4] = AccessControlFacet.hasRole.selector;
        s[5] = AccessControlFacet.getRoleAdmin.selector;
        s[6] = AccessControlFacet.DEFAULT_ADMIN_ROLE.selector;
        s[7] = AccessControlFacet.ADMIN_ROLE.selector;
        s[8] = AccessControlFacet.PAUSER_ROLE.selector;
        s[9] = AccessControlFacet.KYC_ADMIN_ROLE.selector;
        s[10] = AccessControlFacet.RISK_ADMIN_ROLE.selector;
        s[11] = AccessControlFacet.VAULT_ADMIN_ROLE.selector;
        // Hot-path role-revoke for incident response. Distinct from
        // the timelocked `revokeRole` so the EMERGENCY_REVOKER_ROLE
        // holder (the governance Safe, #934 / D1) can pull a compromised
        // key without waiting out the Timelock delay. It can only revoke,
        // never DEFAULT_ADMIN_ROLE and never from the Diamond owner.
        s[12] = AccessControlFacet.emergencyRevokeRole.selector;
        // Atomic role + ERC-173 ownership handover (Item 3 of the
        // 2026-05-06 rehearsal follow-ups). Replaces the legacy
        // 23-tx grant + transferOwnership + renounce sequence.
        // Gated by `onlyRole(DEFAULT_ADMIN_ROLE)`.
        s[13] = AccessControlFacet.transferAdmin.selector;
        s[14] = AccessControlFacet.EMERGENCY_REVOKER_ROLE.selector;
        // #945 — the role epoch a Timelock launch is bound to.
        s[15] = AccessControlFacet.roleEpoch.selector;
    }

    function _getAdminSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](56);
        s[0] = AdminFacet.getTreasury.selector;
        s[1] = AdminFacet.setZeroExProxy.selector;
        s[2] = AdminFacet.setallowanceTarget.selector;
        s[3] = AdminFacet.pause.selector;
        s[4] = AdminFacet.unpause.selector;
        s[5] = AdminFacet.paused.selector;
        s[6] = AdminFacet.setKYCEnforcement.selector;
        s[7] = AdminFacet.isKYCEnforcementEnabled.selector;
        s[8] = AdminFacet.pauseAsset.selector;
        s[9] = AdminFacet.unpauseAsset.selector;
        s[10] = AdminFacet.isAssetPaused.selector;
        s[11] = AdminFacet.addSwapAdapter.selector;
        s[12] = AdminFacet.removeSwapAdapter.selector;
        s[13] = AdminFacet.reorderSwapAdapters.selector;
        s[14] = AdminFacet.getSwapAdapters.selector;
        s[15] = AdminFacet.setPancakeswapV3Factory.selector;
        s[16] = AdminFacet.getPancakeswapV3Factory.selector;
        s[17] = AdminFacet.setSushiswapV3Factory.selector;
        s[18] = AdminFacet.getSushiswapV3Factory.selector;
        // Auto-pause primitive (Phase 1 follow-up): WATCHER_ROLE-gated
        // entry that freezes the protocol for
        // `cfgAutoPauseDurationSeconds` while humans investigate. Plus
        // a `pausedUntil` view for the frontend countdown.
        s[19] = AdminFacet.autoPause.selector;
        s[20] = AdminFacet.pausedUntil.selector;
        // T-092 (#508) — auto-lifecycle admin kill switches.
        s[21] = AdminFacet.setAutoRefinanceEnabled.selector;
        s[22] = AdminFacet.setAutoExtendEnabled.selector;
        // Codex round-1 P2 — getters.
        s[23] = AdminFacet.getAutoRefinanceEnabled.selector;
        s[24] = AdminFacet.getAutoExtendEnabled.selector;
        // #633 — per-venue swap-adapter pause + feature kill-switches.
        s[25] = AdminFacet.setSwapAdapterDisabled.selector;
        s[26] = AdminFacet.isSwapAdapterDisabled.selector;
        s[27] = AdminFacet.setAggregatorAdaptersPaused.selector;
        s[28] = AdminFacet.setKeepersPaused.selector;
        s[29] = AdminFacet.setPeerLtvReadsPaused.selector;
        s[30] = AdminFacet.keepersPaused.selector;
        s[31] = AdminFacet.unpauseIfPauseEpoch.selector;
        // #945 — the gated first unpause (the launch).
        s[32] = AdminFacet.launch.selector;
        // #668 / #935 — the pause-interval log the loan clock reads.
        s[33] = AdminFacet.pausedSecondsAt.selector;
        s[34] = AdminFacet.getPauseIntervals.selector;
        // #2744 — the cooldown between auto-pause windows.
        s[35] = AdminFacet.autoPauseCooldownSeconds.selector;
        s[36] = AdminFacet.autoPauseAvailableAt.selector;
        s[37] = AdminFacet.setAutoPauseCooldownSeconds.selector;
        // #1637 — reads for the two kill switches.
        s[38] = AdminFacet.aggregatorAdaptersPaused.selector;
        s[39] = AdminFacet.peerLtvReadsPaused.selector;
        // #3173 — the bounded escape period.
        s[40] = AdminFacet.setEscapeGraceSeconds.selector;
        s[41] = AdminFacet.getEscapeGraceSeconds.selector;
        // #4325 — the per-address keeper stop.
        s[42] = AdminFacet.stopKeeper.selector;
        s[43] = AdminFacet.unstopKeeper.selector;
        s[44] = AdminFacet.isKeeperStopped.selector;
        // The pause an unpause names, for the platform and for one asset.
        s[45] = AdminFacet.pauseState.selector;
        s[46] = AdminFacet.assetPauseState.selector;
        s[47] = AdminFacet.unpauseAssetIfPauseCount.selector;
        // #3978 — the per-asset pause's ground and notice.
        s[48] = AdminFacet.attachAssetPauseNotice.selector;
        s[49] = AdminFacet.getAssetPause.selector;
        // #4498 — the watcher's timed pause of one asset.
        s[50] = AdminFacet.autoPauseAsset.selector;
        s[51] = AdminFacet.setAssetAutoPauseCeiling.selector;
        s[52] = AdminFacet.assetAutoPauseLimits.selector;
        // #3824 rule 4 — the feature switches' restart and their stop reads.
        s[53] = AdminFacet.restartFeature.selector;
        s[54] = AdminFacet.featureStopState.selector;
        s[55] = AdminFacet.swapVenuesOn.selector;
    }

    function _getProfileSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](35);
        s[0] = ProfileFacet.updateKYCStatus.selector;
        s[1] = ProfileFacet.getUserCountry.selector;
        s[2] = ProfileFacet.isKYCVerified.selector;
        s[3] = ProfileFacet.setTradeAllowance.selector;
        s[4] = ProfileFacet.setUserCountry.selector;
        s[5] = ProfileFacet.updateKYCTier.selector;
        s[6] = ProfileFacet.getKYCTier.selector;
        s[7] = ProfileFacet.meetsKYCRequirement.selector;
        s[8] = ProfileFacet.updateKYCThresholds.selector;
        s[9] = ProfileFacet.getKYCThresholds.selector;
        s[10] = ProfileFacet.setKeeperAccess.selector;
        s[11] = ProfileFacet.getKeeperAccess.selector;
        s[12] = ProfileFacet.approveKeeper.selector;
        s[13] = ProfileFacet.revokeKeeper.selector;
        s[14] = ProfileFacet.getApprovedKeepers.selector;
        s[15] = ProfileFacet.setLoanKeeperEnabled.selector;
        s[16] = ProfileFacet.isApprovedKeeper.selector;
        // Phase 6 additions
        s[17] = ProfileFacet.setOfferKeeperEnabled.selector;
        s[18] = ProfileFacet.setKeeperActions.selector;
        s[19] = ProfileFacet.getKeeperActions.selector;
        s[20] = ProfileFacet.isLoanKeeperEnabled.selector;
        s[21] = ProfileFacet.isOfferKeeperEnabled.selector;
        // Phase 4.3 sanctions-screen surface. The oracle is set per
        // chain (any `ISanctionsList`); when unset the on-chain
        // `isSanctionedAddress` returns false and offer-create /
        // offer-accept simply skip the screen.
        s[22] = ProfileFacet.setSanctionsOracle.selector;
        s[23] = ProfileFacet.getSanctionsOracle.selector;
        s[24] = ProfileFacet.isSanctionedAddress.selector;
        // #1123 — confirmed-flagged registry sync (permissionless) + read + the
        // self-only movement-gate host.
        s[25] = ProfileFacet.refreshSanctionsFlag.selector;
        s[26] = ProfileFacet.isSanctionsConfirmedFlagged.selector;
        s[27] = ProfileFacet.enforcePositionMoveNotSanctioned.selector;
        s[28] = ProfileFacet.enforcePositionSaleMove.selector;
        // #1144 — registry-aware prepay-sale fill bar (read by CollateralListingExecutor).
        s[29] = ProfileFacet.isRecipientBarred.selector;
        // #1347 — per-offer creator Full VPFI tariff opt-in.
        s[30] = ProfileFacet.setOfferCreatorFullTariff.selector;
        // #2984 — the three-way sanctions read (the keeper's sale-sync screen).
        s[31] = ProfileFacet.sanctionsStatus.selector;
        // #3974 — the strict opening screen's marker (read by configure and launch).
        s[32] = ProfileFacet.sanctionsOpeningScreenStrict.selector;
        s[33] = ProfileFacet.latchOfferKeepersToLoan.selector;
        // The opening steps' own read: the whole screen (PLT-067).
        s[34] = ProfileFacet.openingSanctionsStatus.selector;
    }

    function _getOracleSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](26);
        s[0] = OracleFacet.checkLiquidity.selector;
        // #3272 part 2 — the price selectors forward to the price guard.
        s[1] = OracleFacet.getAssetPrice.selector;
        s[2] = OracleFacet.calculateLTV.selector;
        s[3] = OracleFacet.checkLiquidityOnActiveNetwork.selector;
        s[4] = OracleFacet.getAssetRiskProfile.selector;
        s[5] = OracleFacet.getIlliquidAssets.selector;
        s[6] = OracleFacet.isAssetSupported.selector;
        s[7] = OracleFacet.sequencerHealthy.selector;
        // AnalyticalGettersDesign §3.4 — daily price-snapshot ring
        // buffer for historical TVL reconstruction.
        s[8] = OracleFacet.captureDailyPriceSnapshot.selector;
        s[9] = OracleFacet.getHistoricalAssetPrice.selector;
        // Depth-tiered LTV (Piece B) — the on-chain liquidity-tier
        // authority + the keeper-min effective tier the loan-init LTV
        // cap consults. See
        // docs/DesignsAndPlans/MarketRateWidgetAndDepthTieredLTV.md §4.2.
        s[10] = OracleFacet.getLiquidityTier.selector;
        s[11] = OracleFacet.getEffectiveLiquidityTier.selector;
        // Phase 2 of AutonomousLtvAndOracleFallback.md — try-wrapped
        // `getAssetPrice` for callers (LibFallback) that need to detect
        // oracle-quorum unavailability without reverting.
        s[12] = OracleFacet.tryGetAssetPrice.selector;
        // Phase 4 of AutonomousLtvAndOracleFallback.md — autonomous
        // tier-LTV cache. Permissionless refresh + the two views the
        // loan-init gate / protocol-console consume.
        s[13] = OracleFacet.refreshTierLtvCache.selector;
        s[14] = OracleFacet.getTierLtvCacheEntry.selector;
        s[15] = OracleFacet.getEffectiveTierMaxInitLtvBps.selector;
        // #638 — read-only live-secondary-feed counter.
        s[16] = OracleFacet.countLiveSecondaryOracleFeeds.selector;
        // #666 — the price read that tells a missing price from a
        // distrusted one (LibFallback's failed-swap split reads it).
        s[17] = OracleFacet.getAssetPriceStatus.selector;
        // #2747 — the tier search's quote-leg test, read by the launch
        // readiness check's WETH quote-route gate.
        s[18] = OracleFacet.isLiquidityQuoteUsable.selector;
        // #3359 — the close-out depth tier the forced-sale floor reads.
        s[19] = OracleFacet.getCloseOutLiquidityTier.selector;
        // #4003 — the sequencer check a mutating step makes: it also records
        // the recovery of an unreadable-sequencer episode.
        s[20] = OracleFacet.sequencerHealthyRecording.selector;
        // #3987 — keeps the guard's answer for the rest of the transaction.
        s[21] = OracleFacet.warmPricePair.selector;
        // #4009: whether the asset's answer needs a cross-check reading now.
        s[22] = OracleFacet.crossCheckNeeded.selector;
        // #4083 — the confidence tier's reading, and the close-out tier under it.
        s[23] = OracleFacet.readConfidenceTier.selector;
        s[24] = OracleFacet.getEffectiveCloseOutLiquidityTier.selector;
        s[25] = OracleFacet.liquidityAnswer.selector;
    }

    function _getOracleAdminSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](8);
        s[0] = OracleAdminFacet.setUniswapV3Factory.selector;
        // Phase 3 of AutonomousLtvAndOracleFallback.md — per-chain
        // peer-lending-protocol addresses the autonomous tier-LTV cache
        // reads (Aave V3 PoolDataProvider, Compound V3 Comet, Morpho-Blue).
        s[1] = OracleAdminFacet.setPeerProtocolAddresses.selector;
        s[2] = OracleAdminFacet.getPeerProtocolAddresses.selector;
        // Phase 4 of AutonomousLtvAndOracleFallback.md — per-tier
        // reference asset list (constitution-level governance set).
        s[3] = OracleAdminFacet.setTierReferenceAssets.selector;
        s[4] = OracleAdminFacet.getTierReferenceAssets.selector;
        // #3272 part 2 — where the Diamond finds its price guard: the
        // protocol registry, recorded once at deploy (step 5c-iii), and the
        // guard it points at, which the launch readiness check reads WETH
        // and the feed registry from. Every price setting is the guard's.
        s[5] = OracleAdminFacet.initializeProtocolRegistry.selector;
        s[6] = OracleAdminFacet.getProtocolRegistry.selector;
        s[7] = OracleAdminFacet.getPriceGuard.selector;
    }

    function _getNftSelectors() internal pure returns (bytes4[] memory s) {
        // #3205 — the Diamond is no longer an ERC-721: owners, approvals and
        // transfers are the PositionNFT core's. This facet keeps the
        // Diamond-side seam (mint, status, retire, routes, the core's
        // transfer check and royalty). The token's metadata (tokenURI,
        // contractURI and their image / external_url configuration) is cut
        // to VaipakamNFTMetadataFacet (#2957), see {_getNftMetadataSelectors}.
        s = new bytes4[](23);
        s[0] = VaipakamNFTFacet.mintNFT.selector;
        s[1] = VaipakamNFTFacet.updateNFTStatus.selector;
        s[2] = VaipakamNFTFacet.retirePosition.selector;
        s[3] = VaipakamNFTFacet.initializeNFT.selector;
        s[4] = VaipakamNFTFacet.royaltyInfo.selector;
        s[5] = VaipakamNFTFacet.setDefaultRoyalty.selector;
        s[6] = VaipakamNFTFacet.positionRoute.selector;
        s[7] = VaipakamNFTFacet.nftStatusOf.selector;
        s[8] = VaipakamNFTFacet.highestTokenId.selector;
        s[9] = VaipakamNFTFacet.positionNFT.selector;
        s[10] = VaipakamNFTFacet.isPositionRetired.selector;
        s[11] = VaipakamNFTFacet.checkPositionTransfer.selector;
        s[12] = VaipakamNFTFacet.retireTerminalOfferTokens.selector;
        // #3336 — the dead-route read the keeper's teardown sweep uses.
        s[13] = VaipakamNFTFacet.isPositionRouteDead.selector;
        // #3413 — the transfer cooldown after a value-out.
        s[14] = VaipakamNFTFacet.setPositionTransferCooldownSec.selector;
        s[15] = VaipakamNFTFacet.positionTransferCooldownSec.selector;
        // #3710 — the position's state number and its fill check.
        s[16] = VaipakamNFTFacet.positionState.selector;
        s[17] = VaipakamNFTFacet.requirePositionState.selector;
        s[18] = VaipakamNFTFacet.setPositionOwnMoveWaitSec.selector;
        s[19] = VaipakamNFTFacet.positionOwnMoveWaitSec.selector;
        s[20] = VaipakamNFTFacet.markOfferPositions.selector;
        // #4365 — the network-numbered position token id base.
        s[21] = VaipakamNFTFacet.setPositionTokenIdBase.selector;
        s[22] = VaipakamNFTFacet.positionTokenIdBase.selector;
    }

    /// @dev #2957 - the position NFT's public metadata: the token and
    ///      collection URIs and the image / external_url configuration they
    ///      render from.
    function _getNftMetadataSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](7);
        s[0] = VaipakamNFTMetadataFacet.tokenURI.selector;
        s[1] = VaipakamNFTMetadataFacet.contractURI.selector;
        s[2] = VaipakamNFTMetadataFacet.setContractImageURI.selector;
        // Status-keyed image URI scheme: granular per-(LoanPositionStatus,
        // isLender) overrides, per-side defaults and a read-back view.
        s[3] = VaipakamNFTMetadataFacet.setImageURIForStatus.selector;
        s[4] = VaipakamNFTMetadataFacet.setDefaultImage.selector;
        s[5] = VaipakamNFTMetadataFacet.getImageURIFor.selector;
        // OpenSea `external_url` admin config — the base URL emitted in
        // tokenURI's JSON for marketplace deep-links.
        s[6] = VaipakamNFTMetadataFacet.setExternalUrlBase.selector;
    }

    function _getVaultFactorySelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](23);
        s[0] = VaultFactoryFacet.initializeVaultBeacon.selector;
        s[1] = VaultFactoryFacet.getOrCreateUserVault.selector;
        s[2] = VaultFactoryFacet.getVaultBeacon.selector;
        s[3] = VaultFactoryFacet.vaultDepositERC20.selector;
        // #902 — the one loan-keyed renter route (replaced vaultSetNFTUser
        // and vaultSetNFTUser1155).
        s[6] = VaultFactoryFacet.vaultSetRentalUser.selector;
        s[7] = VaultFactoryFacet.vaultGetNFTUserOf.selector;
        s[8] = VaultFactoryFacet.vaultGetNFTUserExpires.selector;
        s[9] = VaultFactoryFacet.getOfferAmount.selector;
        s[10] = VaultFactoryFacet.getDiamondAddress.selector;
        s[11] = VaultFactoryFacet.getUserVaultAddress.selector;
        s[12] = VaultFactoryFacet.vaultGetNFTQuantity.selector;
        // T-051 / T-054 — chokepoint deposit + counter-only companions.
        // `vaultDepositERC20From` is the third-party-payer variant
        // RepayFacet uses to pull repayment funds from the borrower
        // into the lender's vault; without this selector cut, every
        // ERC-20 loan repayment reverts with FunctionDoesNotExist.
        s[13] = VaultFactoryFacet.vaultDepositERC20From.selector;
        s[14] = VaultFactoryFacet.recordVaultDepositERC20.selector;
        s[15] = VaultFactoryFacet.getTrackedHolding.selector;
        // RL-1 — Diamond-funded vault credit primitive (reward
        // claim-to-vault delivery).
        s[16] = VaultFactoryFacet.vaultCreditFromDiamondERC20.selector;
        // #1566 slice 4 PR B — the holder-sourced reward payout into a vault.
        s[17] = bytes4(keccak256("vaultCreditFromRewardCustodyERC20(address,address,uint256,uint256,uint256)"));
        // The four-argument credit stays as a compatibility entry (Codex #2276 r14 P2).
        s[4] = bytes4(keccak256("vaultCreditFromRewardCustodyERC20(address,address,uint256,uint256)"));
        s[5] = VaultFactoryFacet.vaultDeliverERC20From.selector;
        // VLT-751, VLT-752: the settings version and a new vault's first choices.
        s[18] = VaultFactoryFacet.nameSettingsVersion.selector;
        s[19] = VaultFactoryFacet.settingsVersion.selector;
        s[20] = VaultFactoryFacet.requireSettingsVersion.selector;
        s[21] = VaultFactoryFacet.isNewVault.selector;
        s[22] = VaultFactoryFacet.firstChoicesTaken.selector;
    }

    /// @dev Issue #67 — `OfferFacet` was split into `OfferCreateFacet`
    ///      and `OfferAcceptFacet` for EIP-170 headroom. The former
    ///      `_getOfferSelectors()` seven entries are partitioned across
    ///      the two getters below; selector VALUES are unchanged.
    function _getOfferCreateSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](6);
        // #3379 B3 part 2c: one posting entry; a Permit2 post is a proof kind
        // of it (the separate `createOfferWithPermit` is retired).
        s[0] = OfferCreateFacet.createOffer.selector;
        // Cross-facet entry used by `PrecloseOffsetFacet.offsetWithNewOffer`
        // (Option 3) to mint a new lender offer without colliding on
        // the shared diamond reentrancy guard the caller already holds.
        // `address(this)`-only gated inside the facet body.
        s[1] = OfferCreateFacet.createOfferInternal.selector;
        // #3328 — the collection offer's parent, posted for its lender.
        s[2] = OfferCreateFacet.createCollectionParent.selector;
        // #3844 — a borrower offer naming the loan whose obligation it takes
        // over, and the read of that record.
        s[3] = OfferCreateFacet.createTakeoverOffer.selector;
        s[4] = OfferCreateFacet.getTakeoverOfferLoan.selector;
        // #3851 stage 2 — check and build a side that never rests on the book
        // (moved off `OfferBookFacet` for its EIP-170 room, #4537).
        s[5] = OfferCreateFacet.buildOfferValue.selector;
    }

    /// @dev Selectors for `OfferMaterializeFacet` (#3328, split off
    ///      `OfferCreateFacet`): the Diamond-only entries that turn a signed
    ///      off-chain offer or an intent slice into an on-chain offer at fill
    ///      (#396 v0.5; vault-backed and Permit2-witness funding).
    function _getOfferMaterializeSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](4);
        s[0] = OfferMaterializeFacet.createSignedOfferVault.selector;
        s[1] = OfferMaterializeFacet.createSignedOfferWallet.selector;
        s[2] = OfferMaterializeFacet.createCollectionSlice.selector;
        s[3] = OfferMaterializeFacet.createSignedCollectionSlice.selector;
    }

    /// @dev Selectors for `ReadyBalanceFacet` (#3344) — a protected
    ///      account's Ready balance: its entries, views and the spend host.
    function _getReadyBalanceSelectors() internal pure returns (bytes4[] memory s) {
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

    /// @dev Selectors for `CollectionOfferFacet` (#3328) — NFT collection
    ///      offers: create, reduce, the borrower's fill, a matcher's
    ///      pairing, the views and the limits.
    function _getCollectionOfferSelectors() internal pure returns (bytes4[] memory s) {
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
        // #4734 — the signed fill and its key moved to SignedCollectionOfferFacet.
    }

    /// @dev Selectors for `SignedCollectionOfferFacet` (#4734) — the signed
    ///      collection offer's fill, split off CollectionOfferFacet for EIP-170
    ///      headroom. Selectors unchanged by the move.
    function _getSignedCollectionOfferSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = SignedCollectionOfferFacet.fillSignedCollectionOffer.selector;
        s[1] = SignedCollectionOfferFacet.signedFillKey.selector;
    }

    /// @dev T-086 Round-8 (#358) — borrow-OR-sell parallel-sale facet
    ///      selectors. Carved off `OfferCreateFacet` so solc's viaIR
    ///      jump-table reservation stays under the "Tag too large" ICE
    ///      ceiling.
    function _getOfferParallelSaleSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](7);
        s[0] = OfferParallelSaleFacet.postParallelSaleListing.selector;
        s[1] = OfferParallelSaleFacet.releaseParallelSaleLock.selector;
        // #1144 (S10 Invariant B) — permissionless offer-keyed prepay-sale
        // sanctions sync (register flagged consideration recipients + cancel).
        s[2] = OfferParallelSaleFacet.syncPrepaySaleOffer.selector;
        // #2984 — the sync's own party set, read by the keeper's backstop.
        s[3] = OfferParallelSaleFacet.prepaySaleOfferParties.selector;
        s[4] = OfferParallelSaleFacet.bindOfferListingToLoan.selector;
        s[5] = OfferParallelSaleFacet.endOfferListingUnlessLive.selector;
        s[6] = OfferParallelSaleFacet.offerListing.selector;
    }

    function _getOfferAcceptSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](4);
        s[0] = OfferAcceptFacet.acceptOffer.selector;
        // Phase 8b.1 Permit2 addition.
        s[1] = OfferAcceptFacet.acceptOfferWithPermit.selector;
        // Cross-facet entry point used exclusively by
        // `OfferMatchFacet.matchOffers` to invoke the same
        // `_acceptOffer` plumbing without re-acquiring the shared
        // nonReentrant lock. `address(this)`-only gated inside the
        // facet body — EOAs cannot call it through the fallback.
        s[2] = OfferAcceptFacet.acceptOfferInternal.selector;
        // #980 — `previewAccept` moved to `OfferPreviewFacet`
        // (`_getOfferPreviewSelectors`) to free OfferAcceptFacet EIP-170 headroom.
        // #627 — the public KYC-value view moved to `OfferAcceptTermsFacet`
        // (`_getOfferAcceptTermsSelectors`) in #4734 for EIP-170 headroom.
        // #3851 stage 2 — the Diamond-only accept of a stored slice named by
        // id (SignedOfferFacet, CollectionOfferFacet), read once by the accept.
        s[3] = OfferAcceptFacet.acceptStoredInternal.selector;
        // #3851 — `verifyAndBindAccept` moved to `OfferAcceptTermsFacet`
        // (`_getOfferAcceptTermsSelectors`) for EIP-170 headroom.
        // #1835 — `chargeBorrowerLifAndDeliver` moved to `OfferAcceptFeeFacet`
        // (`_getOfferAcceptFeeSelectors`) for EIP-170 headroom. It is still
        // routed, just to a different host; the selector itself is unchanged.
        // `cancelOffer`, `getCompatibleOffers`, `getOffer`, and
        // `getOfferDetails` live on `OfferCancelFacet` — see
        // `_getOfferCancelSelectors`.
    }

    /// @dev #3851 — `OfferAcceptTermsFacet`, the accept-terms check split out
    ///      of OfferAcceptFacet for EIP-170 headroom.
    function _getOfferAcceptTermsSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](5);
        // #662 — anti-phishing accept-term binding surface. `verifyAndBindAccept`
        // is the diamond-internal gated cross-facet hop every accept that binds
        // signed terms uses (the direct accepts, SignedOfferFacet and
        // CollectionOfferFacet), so there is one binding implementation
        // (`address(this)`-only, like `acceptOfferInternal`). The EIP-712 digest
        // is computed client-side (frontend `signTypedData`; tests
        // `LibAcceptTerms.digestFor`) — there is no on-chain `hashAcceptTerms`
        // view (removed for EIP-170 headroom, #730). The direct-path offerKey
        // (`keccak256(abi.encode(offerId))`) is likewise client-side.
        s[0] = OfferAcceptTermsFacet.verifyAndBindAccept.selector;
        // #3851 stage 2 — the accept's stored-offer refusals (consumed by a
        // sale, cancelled, expired, terms too fresh, a sale past maturity, a
        // partial fill, a VPFI rental prepay), a Diamond-only view self-call
        // moved off OfferAcceptFacet for EIP-170 headroom.
        s[1] = OfferAcceptTermsFacet.requireOfferAcceptable.selector;
        // #3851 stage 2 — the match core's stored-offer refusals, a
        // Diamond-only view self-call, for OfferMatchFacet's EIP-170 room.
        s[2] = OfferAcceptTermsFacet.requireStoredMatchable.selector;
        // #4537 A3b — the basket acceptance's check (typed legs, same domain
        // and nonce space), self-called by BasketAcceptFacet.
        s[3] = OfferAcceptTermsFacet.verifyAndBindBasketAccept.selector;
        // #627 / #4734 — the public KYC-value view (the aggregator adapter
        // screens its real principal with it), moved off OfferAcceptFacet.
        s[4] = OfferAcceptTermsFacet.calculateTransactionValueNumeraire.selector;
    }

    /// @dev #1835 — `OfferAcceptFeeFacet`, split out of OfferAcceptFacet for
    ///      EIP-170 headroom (the facet was at 24,412 of 24,576 bytes, less
    ///      than one cross-facet call from the ceiling, which made every
    ///      queued accept-path change undeployable).
    function _getOfferAcceptFeeSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](2);
        // #1352 — diamond-internal (`address(this)`-only) borrower LIF charge,
        // invoked by `_acceptOffer` via `crossFacetCall` so the HoldOnly-LIF
        // work runs in a fresh stack frame (viaIR budget). Must be routed for
        // that self-call to reach it.
        s[0] = OfferAcceptFeeFacet.chargeBorrowerLifAndDeliver.selector;
        // #4226 — the matcher slice's isolated delivery, self-called by the
        // charge so a refused delivery leaves the slice in the remainder.
        s[1] = OfferAcceptFeeFacet.deliverMatcherSlice.selector;
    }

    /// @dev #980 — `OfferPreviewFacet.previewAccept`, split out of
    ///      OfferAcceptFacet for EIP-170 headroom. #3009 adds the cadence
    ///      admission preview and the self-called check it collects from.
    ///      #3025 adds the origination check loan creation and the accept and
    ///      match previews call. #4475 moved that check and the self-called
    ///      cadence check to `CadenceAdmissionFacet`
    ///      ({_getCadenceAdmissionSelectors}), and #4734 moved the cadence
    ///      admission preview there too.
    function _getOfferPreviewSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = OfferPreviewFacet.previewAccept.selector;
        // #3552 — the signed-order accept preview.
        s[1] = OfferPreviewFacet.previewSignedOfferAccept.selector;
    }

    /// @dev OfferMatchFacet — Range Orders Phase 1 bot-driven offer
    ///      matching surface. Carved out of OfferFacet to bring it
    ///      under EIP-170; same selectors, separate facet.
    function _getOfferMatchSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](4);
        // `matchOffers` is the write entry bots submit; `previewMatch`,
        // the structured-error view they consult before submitting, is on
        // MatchPreviewFacet since #4734 (EIP-170). `matchSignedOffer` (#396 v0.6) lives on
        // SignedOfferMatchFacet since #3443, and `matchIntent` (#393 v1-b)
        // on OfferMatchIntentFacet since the #1219 host split (both
        // EIP-170). All gated on the `partialFillEnabled` master flag
        // inside the facet body.
        s[0] = OfferMatchFacet.matchOffers.selector;
        // #3328 — the Diamond-only match core the collection offer's
        // `matchCollectionOffer` self-calls (one runtime copy of the core).
        s[1] = OfferMatchFacet.matchCoreInternal.selector;
        // #3851 stage 2 — the Diamond-only match core on offer values, for a
        // fill that builds a side in the call (instant borrow, slot match).
        s[2] = OfferMatchFacet.matchCoreValues.selector;
        // The match held to the loan the caller was shown ("take the rest").
        s[3] = OfferMatchFacet.matchOffersAsShown.selector;
    }

    /// @dev #3443 — the signed-offer keeper-matcher (#396 v0.6), split off
    ///      OfferMatchFacet for EIP-170: fills a signed off-chain offer
    ///      against an on-chain counterparty.
    function _getSignedOfferMatchSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        s[0] = SignedOfferMatchFacet.matchSignedOffer.selector;
    }

    /// @dev OfferCancelFacet — cancellation + read views carved out of
    ///      `OfferFacet` to bring it under EIP-170. Same selectors,
    ///      separate facet — frontend and keeper-bot bindings
    ///      unaffected by the move.
    function _getOfferCancelSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](11);
        s[10] = OfferCancelFacet.closeOfferInPause.selector;
        s[0] = OfferCancelFacet.cancelOffer.selector;
        s[1] = OfferCancelFacet.getCompatibleOffers.selector;
        s[2] = OfferCancelFacet.getOffer.selector;
        s[3] = OfferCancelFacet.getOfferDetails.selector;
        // #662/#725 — linked-loan getter for the AcceptTerms.linkedLoanId field.
        s[4] = OfferCancelFacet.getOfferLinkedLoanId.selector;
        // #951 v2 — permissionless stale-sale-listing teardown.
        s[5] = OfferCancelFacet.teardownStaleSaleListing.selector;
        // #3336 — the dead-vehicle read the keeper's teardown sweep uses.
        s[6] = OfferCancelFacet.isOfferRouteDead.selector;
        // #3744 — an offer's escrow follows its position token: the refund
        // host every offer step self-calls, the holder's collection of what
        // a third-party step held for the token, and its read.
        s[7] = OfferCancelFacet.refundOfferEscrow.selector;
        s[8] = OfferCancelFacet.collectOfferRefund.selector;
        s[9] = OfferCancelFacet.getOfferRefundHeld.selector;
    }

    /// @dev OfferMutateFacet — #193 in-place modification surface
    ///      (setOfferAmount / setOfferRate / setOfferCollateral +
    ///      combined modifyOffer). Sibling of OfferCancel / OfferMatch.
    function _getOfferMutateSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](4);
        s[0] = OfferMutateFacet.setOfferAmount.selector;
        s[1] = OfferMutateFacet.setOfferRate.selector;
        s[2] = OfferMutateFacet.setOfferCollateral.selector;
        s[3] = OfferMutateFacet.modifyOffer.selector;
    }

    function _getLoanSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = LoanFacet.initiateLoan.selector;
        s[1] = LoanFacet.getLoanDetails.selector;
        s[2] = LoanFacet.getLoanConsents.selector;
        // `markNotifBilled` moved to NotificationFeeFacet in #2769.
        // `getLoanDeadlines` moved to LoanClockFacet in #3410.
    }

    /// @dev #3851 — `LoanOpenRecordFacet`, the loan's opening record (the
    ///      `LoanInitiated` events, the rate warnings, the integrator's
    ///      record, the fees the loan opens under) split out of LoanFacet for
    ///      EIP-170 headroom. Both selectors are `address(this)`-gated
    ///      self-calls `LoanFacet.initiateLoan` makes.
    function _getLoanOpenRecordSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = LoanOpenRecordFacet.recordLoanOpened.selector;
        s[1] = LoanOpenRecordFacet.recordOpeningFees.selector;
    }

    /// @dev #4475 — `CadenceAdmissionFacet`, the one runtime host of the
    ///      periodic-interest cadence rule, split off OfferPreviewFacet for
    ///      EIP-170 headroom. Selectors unchanged by the move. #4734 moved
    ///      the cadence admission preview here beside the rule it reports.
    ///      Beside them, the rule for the assets a new loan stands on.
    function _getCadenceAdmissionSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](4);
        s[0] = CadenceAdmissionFacet.requireCadenceAdmitted.selector;
        s[1] = CadenceAdmissionFacet.requireOriginationCadenceAdmitted.selector;
        s[2] = CadenceAdmissionFacet.previewCadenceAdmission.selector;
        s[3] = CadenceAdmissionFacet.requireOpeningAssets.selector;
    }

    /// @dev Selectors for `BasketOfferFacet` (#4537 A3) — posting a basket
    ///      offer.
    function _getBasketOfferSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = BasketOfferFacet.createBasketOffer.selector;
        // #4537 A3c — the Diamond-only materialization of a signed basket
        // offer, self-called by BasketSignedOfferFacet.
        s[1] = BasketOfferFacet.createSignedBasketOfferVault.selector;
        s[2] = BasketOfferFacet.createBasketSaleOffer.selector;
    }

    /// @dev Selectors for `BasketLoanFacet` (#4537 A3b) — the Diamond-only
    ///      steps that bring a basket's legs in and open them on the loan,
    ///      and the public accept preview that runs the same leg rule.
    function _getBasketLoanSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = BasketLoanFacet.takeBasketCollateralIn.selector;
        s[1] = BasketLoanFacet.openBasketCollateral.selector;
        s[2] = BasketLoanFacet.basketTransactionValue.selector;
        s[3] = BasketLoanFacet.basketLegAssets.selector;
        s[4] = BasketLoanFacet.previewBasketAccept.selector;
    }

    /// @dev Selectors for `BasketAcceptFacet` (#4537 A3b) — accepting a
    ///      basket offer.
    function _getBasketAcceptSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        s[0] = BasketAcceptFacet.acceptBasketOffer.selector;
    }

    /// @dev Selectors for `BasketSignedOfferFacet` (#4537 A3c) — accepting
    ///      and cancelling a lender's signed basket offer.
    function _getBasketSignedOfferSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = BasketSignedOfferFacet.acceptSignedBasketOffer.selector;
        s[1] = BasketSignedOfferFacet.cancelSignedBasketOffer.selector;
    }

    /// @dev Selectors for `BasketSlotFacet` (#4537 A3d) — setting,
    ///      cancelling and reading a lender's basket Auto-lend slot.
    function _getBasketSlotSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = BasketSlotFacet.setBasketSlot.selector;
        s[1] = BasketSlotFacet.cancelBasketSlot.selector;
        s[2] = BasketSlotFacet.getBasketSlot.selector;
    }

    /// @dev Selectors for `BasketMatchFacet` (#4537 A3b-2) — the basket
    ///      match and its preview; the Diamond-only host of the basket
    ///      slot's fill (A3d-2).
    function _getBasketMatchSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = BasketMatchFacet.matchBasketOffers.selector;
        s[1] = BasketMatchFacet.previewBasketMatch.selector;
        s[2] = BasketMatchFacet.fillBasketSlot.selector;
    }

    /// @dev Selectors for `BasketSlotMatchFacet` (#4537 A3d-2) — the fill of
    ///      a borrower basket offer from a basket slot, and its preview.
    function _getBasketSlotMatchSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = BasketSlotMatchFacet.matchBasketSlot.selector;
        s[1] = BasketSlotMatchFacet.previewBasketSlot.selector;
    }

    /// @dev Selectors for `BasketSaleFacet` (#4537 part C) — the basket
    ///      close-out sale.
    function _getBasketSaleSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = BasketSaleFacet.sellBasketToNeed.selector;
        s[1] = BasketSaleFacet.sellBasketLeg.selector;
    }

    /// @dev Selectors for `BasketReduceSaleFacet` (#4537) — the leg sales of
    ///      the basket liquidation's reducing form (Diamond-only).
    function _getBasketReduceSaleSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        s[0] = BasketReduceSaleFacet.reduceBasket.selector;
    }

    /// @dev Selectors for `BasketOpenSaleFacet` (#4537 part C3) — the basket
    ///      sales on steps that leave the loan open (Diamond-only).
    function _getBasketOpenSaleSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = BasketOpenSaleFacet.sellBasketPeriodic.selector;
        s[1] = BasketOpenSaleFacet.sellBasketForHolder.selector;
    }

    /// @dev Selectors for `BasketOpenStepFacet` (#4537 part C3) — the public
    ///      entries of the basket steps that leave the loan open.
    function _getBasketOpenStepSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = BasketOpenStepFacet.settleBasketPeriodicInterest.selector;
        s[1] = BasketOpenStepFacet.previewBasketPeriodic.selector;
    }

    /// @dev Selectors for `BasketHolderStepFacet` (#4537 part C3b) — the
    ///      public entries of the steps a basket loan's holder chooses.
    function _getBasketHolderStepSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = BasketHolderStepFacet.swapToRepayBasketFull.selector;
        s[1] = BasketHolderStepFacet.swapToRepayBasketPartial.selector;
        s[2] = BasketHolderStepFacet.previewSwapToRepayBasket.selector;
    }

    /// @dev Selectors for `BasketExitFacet` (#4537 part C3c) — the exit
    ///      instruction's two runs on a basket loan.
    function _getBasketExitSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = BasketExitFacet.runBasketExit.selector;
        s[1] = BasketExitFacet.runBasketReduce.selector;
    }

    /// @dev Selectors for `BasketExitPlanFacet` (#4537 part C3c) — what a
    ///      basket exit run is decided on, and its preview.
    function _getBasketExitPlanSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = BasketExitPlanFacet.planBasketExit.selector;
        s[1] = BasketExitPlanFacet.previewBasketExit.selector;
    }

    /// @dev Selectors for `BasketInKindFacet` (#4537 part C4) — the in-kind
    ///      split of a basket close-out whose leg could not be sold, and the
    ///      lender's claim of the slices kept for it, and the release of a rest held for a flagged holder (the borrower claim's self-call).
    function _getBasketInKindSelectors() internal pure returns (bytes4[] memory s) {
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

    /// @dev Selectors for `BasketReduceFacet` (#4537 part C2b) — the basket
    ///      sale's two previews and the reducing form's booking.
    function _getBasketReduceSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = BasketReduceFacet.previewBasketReduce.selector;
        s[1] = BasketReduceFacet.previewBasketSale.selector;
    }

    /// @dev Selectors for `BasketLiquidationFacet` (#4537 part C2) — the
    ///      one basket liquidation entry and the basket default.
    function _getBasketLiquidationSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = BasketLiquidationFacet.triggerBasketLiquidation.selector;
        s[1] = BasketLiquidationFacet.triggerBasketDefault.selector;
    }

    /// @dev Selectors for `BasketFacet` (#4537) — the basket switch, the
    ///      loan and offer collateral reads, and (A2) the basket's value:
    ///      the weakest-leg share, the opening cap and verdict, the stamps
    ///      and the health and borrowing-power reads.
    function _getBasketSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](19);
        s[0] = BasketFacet.setBasketsEnabled.selector;
        s[1] = BasketFacet.basketsEnabled.selector;
        s[2] = BasketFacet.getLoanCollateral.selector;
        s[3] = BasketFacet.getOfferCollateral.selector;
        s[4] = BasketFacet.requireBasketLegsAdmitted.selector;
        s[5] = BasketFacet.setBasketWeakestLegShare.selector;
        s[6] = BasketFacet.getBasketWeakestLegShare.selector;
        s[7] = BasketFacet.basketLegOpeningCap.selector;
        s[8] = BasketFacet.basketOpeningVerdict.selector;
        s[9] = BasketFacet.stampBasketLegs.selector;
        s[10] = BasketFacet.getBasketLegStamps.selector;
        s[11] = BasketFacet.basketHealthFactor.selector;
        s[12] = BasketFacet.basketHealthFactorOf.selector;
        s[13] = BasketFacet.basketBorrowingPowerOf.selector;
        s[14] = BasketFacet.basketValueOf.selector;
        s[15] = BasketFacet.setBasketLowestTier.selector;
        s[16] = BasketFacet.getBasketLowestTier.selector;
        s[17] = BasketFacet.basketRoutesCarried.selector;
        s[18] = BasketFacet.maxBasketWithdrawable.selector;
    }

    /// @dev Selectors for `CollateralConcentrationFacet` (#3685) — the
    ///      one host of the new-loan init-LTV cap and the per-asset
    ///      collateral concentration it steps down at the High level.
    function _getCollateralConcentrationSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](24);
        s[0] = CollateralConcentrationFacet.setConcentrationConfig.selector;
        s[1] = CollateralConcentrationFacet.setAssetConcentrationConfig.selector;
        s[2] = CollateralConcentrationFacet.getConcentrationConfig.selector;
        s[3] = CollateralConcentrationFacet.getAssetConcentrationThresholds.selector;
        s[4] = CollateralConcentrationFacet.getConcentration.selector;
        s[5] = CollateralConcentrationFacet.newLoanFigures.selector;
        s[6] = CollateralConcentrationFacet.loanConcentrationAtInit.selector;
        s[7] = CollateralConcentrationFacet.setExposureLimit.selector;
        s[8] = CollateralConcentrationFacet.getExposure.selector;
        s[9] = CollateralConcentrationFacet.previewNewExposure.selector;
        s[10] = CollateralConcentrationFacet.openingFigures.selector;
        s[11] = CollateralConcentrationFacet.requireExposureRoom.selector;
        s[12] = CollateralConcentrationFacet.previewOpeningExposure.selector;
        s[13] = CollateralConcentrationFacet.countPledged.selector;
        s[14] = CollateralConcentrationFacet.setPledgedAmount.selector;
        s[15] = CollateralConcentrationFacet.getPledgeRecord.selector;
        s[16] = CollateralConcentrationFacet.getOpeningStamp.selector; // #4475
        s[17] = CollateralConcentrationFacet.openingStampOutsideBound.selector; // #4475
        s[18] = CollateralConcentrationFacet.openingStampOutsideBoundOf.selector; // #4475
        s[19] = CollateralConcentrationFacet.requireHandoverAdmitted.selector; // #4164 / #4475
        s[20] = CollateralConcentrationFacet.requireOpeningStampInside.selector; // #4132 / #4475
        s[21] = CollateralConcentrationFacet.getLending.selector;
        s[22] = CollateralConcentrationFacet.previewLendingRoom.selector;
        s[23] = CollateralConcentrationFacet.requireLendingRoom.selector;
    }

    /// @dev Selectors for `CollateralLienFacet` (#3685) — the collateral-lien
    ///      entries, split off EncumbranceMutateFacet for EIP-170.
    function _getCollateralLienSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](19);
        s[0] = CollateralLienFacet.releaseCollateralLien.selector;
        s[1] = CollateralLienFacet.decrementCollateralLien.selector;
        s[2] = CollateralLienFacet.incrementCollateralLien.selector;
        s[3] = CollateralLienFacet.recreateCollateralLien.selector;
        s[4] = CollateralLienFacet.rekeyCollateralLienOnRefinance.selector;
        s[5] = CollateralLienFacet.reserveFinalClaim.selector;
        s[6] = CollateralLienFacet.returnCollateralAndRelien.selector;
        s[7] = CollateralLienFacet.pledgeRecordStep.selector;
        s[8] = CollateralLienFacet.stateCollateralTerms.selector; // #3379 B3 2c-3c
        s[9] = CollateralLienFacet.decrementBasketLegLien.selector; // #4537 part B
        s[10] = CollateralLienFacet.consolidateBasketLegs.selector; // #4537 part B
        s[11] = CollateralLienFacet.incrementBasketLegLien.selector; // #4537 part B
        s[12] = CollateralLienFacet.getBasketLien.selector; // #4537 part B
        s[13] = CollateralLienFacet.setRentLien.selector;
        s[14] = CollateralLienFacet.getLoanReservations.selector;
        s[15] = CollateralLienFacet.moveBasketLeg.selector;
        s[16] = CollateralLienFacet.restateCollateralTerms.selector;
        s[17] = CollateralLienFacet.followLoan.selector;
        s[18] = CollateralLienFacet.moveCollateralLien.selector;
    }

    /// @dev Selectors for `StandingInstructionFacet` (#3681) — the loan
    ///      reserve, the standing instructions, their executors and views.
    function _getStandingInstructionSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](11);
        s[0] = StandingInstructionFacet.fundBorrowingReserve.selector;
        s[1] = StandingInstructionFacet.withdrawBorrowingReserve.selector;
        s[2] = StandingInstructionFacet.setStandingInstructions.selector;
        s[3] = StandingInstructionFacet.clearStandingInstructions.selector;
        s[4] = StandingInstructionFacet.requireInstructionsCarriable.selector;
        s[5] = StandingInstructionFacet.runCollateralTopUp.selector;
        s[6] = StandingInstructionFacet.runPayments.selector;
        s[7] = StandingInstructionFacet.getStandingInstructionConfig.selector;
        s[8] = StandingInstructionFacet.setStandingInstructionConfig.selector;
        s[9] = StandingInstructionFacet.fundCollateralReserveFromVault.selector; // #4534
        s[10] = StandingInstructionFacet.setReserveLeg.selector; // #4537 A4
    }

    /// @dev Selectors for `StandingInstructionStepFacet` — the per-loan steps, split off
    ///      `StandingInstructionFacet` (EIP-170). Diamond-only self-calls.
    function _getStandingInstructionStepSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = StandingInstructionStepFacet.topUpLoan.selector;
        s[1] = StandingInstructionStepFacet.payInterestFromReserve.selector;
        s[2] = StandingInstructionStepFacet.payRepaymentFromReserve.selector;
    }

    /// @dev Selectors for `LoanClockFacet` (#3410) — the loan clock's
    ///      disclosure: a loan's deadlines (#668 / #935, moved off LoanFacet)
    ///      and the sequencer outage that moves them.
    function _getLoanClockSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](7);
        s[0] = LoanClockFacet.getLoanDeadlines.selector;
        s[1] = LoanClockFacet.getSequencerOutageWindow.selector;
        s[2] = LoanClockFacet.getSequencerOutageBetween.selector;
        // #4424 — the one due-window rule, reported.
        s[3] = LoanClockFacet.getDueWindow.selector;
        // The last day of a loan taken on by a standing buyer.
        s[4] = LoanClockFacet.standingBuyerEnd.selector;
        s[5] = LoanClockFacet.requireStandingBuyerEnd.selector;
        // The one rule of when a late fee starts.
        s[6] = LoanClockFacet.getLateFeeStart.selector;
    }

    /// @dev Selectors for `FeeLevelsFacet` (#3649, #4226): every fee's bounded
    ///      setter and the one rule of when a change applies, the reads of what
    ///      is in force and what waits, the opening-fee quotes, and the splits
    ///      of a receipt (treasury and reserve, the matcher's slice).
    function _getFeeLevelsSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](21);
        s[0] = FeeLevelsFacet.setLoanInitiationFee.selector;
        s[1] = FeeLevelsFacet.getLoanInitiationFee.selector;
        s[2] = FeeLevelsFacet.quoteLoanInitiationFee.selector;
        s[3] = FeeLevelsFacet.quoteExtensionFee.selector;
        s[4] = FeeLevelsFacet.setTreasuryFeeSplit.selector;
        s[5] = FeeLevelsFacet.getTreasuryFeeSplit.selector;
        s[6] = FeeLevelsFacet.getFeeSettings.selector;
        s[7] = FeeLevelsFacet.setLifMatcherFeeBps.selector;
        s[8] = FeeLevelsFacet.setTreasuryFeeBps.selector;
        s[9] = FeeLevelsFacet.setLiquidationHandlingFeeBps.selector;
        s[10] = FeeLevelsFacet.setCallerReward.selector;
        s[11] = FeeLevelsFacet.setFallbackSplit.selector;
        s[12] = FeeLevelsFacet.setInternalMatchFeeBps.selector;
        s[13] = FeeLevelsFacet.setNotificationFee.selector;
        s[14] = FeeLevelsFacet.setVpfiDiscountTable.selector;
        s[15] = FeeLevelsFacet.setInvitedReductionBps.selector;
        s[16] = FeeLevelsFacet.setFlashPlatformShareBps.selector;
        s[17] = FeeLevelsFacet.setAssetRewardCapBps.selector;
        s[18] = FeeLevelsFacet.getFeeLevels.selector;
        s[19] = FeeLevelsFacet.getAssetRewardCap.selector;
        s[20] = FeeLevelsFacet.isFeeRiseWaiting.selector;
    }

    /// @dev Selectors for `IntegratorFacet` (#3682) — the integrator registry
    ///      (governance and guardian steps, the public list and the platform's
    ///      contracts) and the Diamond-internal share delivery.
    function _getIntegratorSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](13);
        s[0] = IntegratorFacet.setIntegrator.selector;
        s[1] = IntegratorFacet.removeIntegrator.selector;
        s[2] = IntegratorFacet.suspendIntegrator.selector;
        s[3] = IntegratorFacet.restoreIntegrator.selector;
        s[4] = IntegratorFacet.setIntegratorDefaultRate.selector;
        s[5] = IntegratorFacet.deliverIntegratorShare.selector;
        s[6] = IntegratorFacet.getIntegrator.selector;
        s[7] = IntegratorFacet.getIntegrators.selector;
        s[8] = IntegratorFacet.integratorOf.selector;
        s[9] = IntegratorFacet.getPlatformContracts.selector;
        s[10] = IntegratorFacet.getIntegratorShareSettings.selector;
        s[11] = IntegratorFacet.integratorRateFor.selector;
        s[12] = IntegratorFacet.nameLenderIntentIntegrator.selector;
    }

    /// @dev Selectors for `StandingOfferCheckFacet` (#3720) — the check of one
    ///      standing lender offer a borrow preview points to.
    function _getStandingOfferCheckSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = StandingOfferCheckFacet.checkAgainstRequest.selector;
        s[1] = StandingOfferCheckFacet.checkForAmount.selector;
    }

    /// @dev Selectors for `ExitInstructionFacet` (#3752) — the "sell and
    ///      repay before liquidation" instruction: its setting, its two
    ///      executors, the preview and the governed bounds.
    function _getExitInstructionSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = ExitInstructionFacet.requireExitCarriable.selector;
        s[1] = ExitInstructionFacet.requireExitSettingsCarriable.selector;
        s[2] = ExitInstructionFacet.runExit.selector;
        s[3] = ExitInstructionFacet.runReduce.selector;
        s[4] = ExitInstructionFacet.previewExit.selector;
    }

    /// @dev Selectors for `ReferralFacet` (#3722) — the referral binding,
    ///      its settings and views, the fee quote and the isolated payment.
    /// @dev Selectors for `RateLinkFacet` (#3635 A, #3713) — the linked
    ///      bound, the warning band check and the link admission every offer,
    ///      intent, match and accept path self-calls.
    function _getRateLinkSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](15);
        s[0] = RateLinkFacet.getRateReference.selector;
        s[1] = RateLinkFacet.rateLinkBound.selector;
        s[2] = RateLinkFacet.offerRateBounds.selector;
        s[3] = RateLinkFacet.rateWarnings.selector;
        s[4] = RateLinkFacet.checkRateWrite.selector;
        s[5] = RateLinkFacet.offerCheckedRate.selector;
        s[6] = RateLinkFacet.admitOfferRate.selector;
        s[7] = RateLinkFacet.originationRate.selector;
        s[8] = RateLinkFacet.loanRateWarnings.selector;
        s[9] = RateLinkFacet.requireLinkAdmissible.selector;
        s[10] = bytes4(keccak256("WARN_FAR_ABOVE()"));
        s[11] = bytes4(keccak256("WARN_FAR_BELOW()"));
        s[12] = RateLinkFacet.matchRate.selector;
        s[13] = RateLinkFacet.linkedFloor.selector;
        s[14] = RateLinkFacet.effectiveRateBounds.selector;
    }

    function _getReferralSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](8);
        s[0] = ReferralFacet.bindInviter.selector;
        s[1] = ReferralFacet.setInviterShareBps.selector;
        s[2] = ReferralFacet.setReferralPeriodDays.selector;
        s[3] = ReferralFacet.payReferralShare.selector;
        s[4] = ReferralFacet.getReferral.selector;
        s[5] = ReferralFacet.getReferralSettings.selector;
        s[6] = ReferralFacet.getReferralTotals.selector;
        s[7] = ReferralFacet.quoteBorrowerFee.selector;
    }

    /// @dev Selectors for `LenderCashOutFacet` (#3760) — the one read of a
    ///      lender's cash choices, "Sell now", its preview, and the
    ///      Diamond-internal fill entries.
    function _getLenderCashOutSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](15);
        s[0] = bytes4(keccak256("MAX_SELL_NOW_SOURCES()"));
        s[1] = LenderCashOutFacet.cashOptions.selector;
        s[2] = LenderCashOutFacet.sellNow.selector;
        s[3] = LenderCashOutFacet.previewSellNow.selector;
        s[4] = LenderCashOutFacet.sellNowFill.selector;
        s[5] = LenderCashOutFacet.simulateSellNowFill.selector;
        s[6] = LenderCashOutFacet.setBuyingSlot.selector;
        s[7] = LenderCashOutFacet.getBuyingSlot.selector;
        // #3790 K2 — the holder's sale instruction anyone may carry out.
        s[8] = LenderCashOutFacet.setSaleInstruction.selector;
        s[9] = LenderCashOutFacet.clearSaleInstruction.selector;
        s[10] = LenderCashOutFacet.getSaleInstruction.selector;
        s[11] = LenderCashOutFacet.requireSaleInstructionLive.selector;
        // The slot routes' previews, moved off InstantTakeoverFacet (EIP-170).
        s[12] = LenderCashOutFacet.previewTakeover.selector;
        s[13] = LenderCashOutFacet.previewSellToSlot.selector;
        // The takeover's incoming-lender screens, moved off InstantTakeoverFacet (EIP-170).
        s[14] = LenderCashOutFacet.screenTakeoverIncoming.selector;
    }

    /// @dev Selectors for `FallbackMatchLegFacet` — the fallback record's
    ///      side of an internal match leg on a FallbackPending loan, split off
    ///      RiskMatchLiquidationFacet for EIP-170. Diamond-internal.
    /// @dev Selectors for `OutflowLimitFacet` (#3206) — the withdrawal
    ///      limit's three Diamond-internal entries and the platform's note of
    ///      an owner's own settings (#4230).
    function _getOutflowLimitSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = OutflowLimitFacet.limitWithdraw.selector;
        s[1] = OutflowLimitFacet.limitRelease.selector;
        s[2] = OutflowLimitFacet.noteOwnLimit.selector;
        s[3] = OutflowLimitFacet.countPlatformOutflow.selector;
        s[4] = OutflowLimitFacet.withdrawalDelayOf.selector;
    }

    /// @dev Selectors for `OutflowLimitViewFacet` (#3206, #4230) — the reads of the
    ///      withdrawal limit, split off `OutflowLimitFacet` (EIP-170).
    function _getOutflowLimitViewSelectors() internal pure returns (bytes4[] memory s) {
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

    /// @dev Selectors for `ConfidenceTierFacet` (#4083) — the on-chain
    ///      confidence tier: readings, steps, the keeper hold, the
    ///      governance lowering, the settings and the reads.
    function _getConfidenceTierSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](11);
        s[0] = ConfidenceTierFacet.recordReading.selector;
        s[1] = ConfidenceTierFacet.callStep.selector;
        s[2] = ConfidenceTierFacet.holdTier.selector;
        s[3] = ConfidenceTierFacet.lowerTier.selector;
        s[4] = ConfidenceTierFacet.liftLowering.selector;
        s[5] = ConfidenceTierFacet.setConfidenceTierConfig.selector;
        s[6] = ConfidenceTierFacet.getConfidenceTier.selector;
        s[7] = ConfidenceTierFacet.getConfidenceHour.selector;
        s[8] = ConfidenceTierFacet.getConfidenceTierConfig.selector;
        s[9] = ConfidenceTierFacet.confidenceCap.selector;
        s[10] = ConfidenceTierFacet.getKeptTier.selector; // PRC-661
    }

    /// @dev Selectors for `ConfidenceReadingFacet` (#4083) — the pools' part
    ///      in a reading, Diamond-only.
    function _getConfidenceReadingSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        s[0] = ConfidenceReadingFacet.readPools.selector;
    }

    /// @dev Selectors for `FallbackMatchLegFacet` (see above).
    function _getFallbackMatchLegSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        s[0] = FallbackMatchLegFacet.settleMatchLeg.selector;
    }

    /// @dev Selectors for `CollateralSwapFacet` (#4191): the swap and the
    ///      preview's run.
    function _getCollateralSwapSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = CollateralSwapFacet.swapCollateral.selector;
        s[1] = CollateralSwapFacet.simulateSwapCollateral.selector;
    }

    /// @dev Selectors for `CollateralSwapCheckFacet` (#4191): the slot's
    ///      consent, the swap's checks and its preview.
    function _getCollateralSwapCheckSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](6);
        s[0] = CollateralSwapCheckFacet.setSwapInSlot.selector;
        s[1] = CollateralSwapCheckFacet.getSwapInSlot.selector;
        s[2] = CollateralSwapCheckFacet.requireSwapOpen.selector;
        s[3] = CollateralSwapCheckFacet.requireSwapAdmissible.selector;
        s[4] = CollateralSwapCheckFacet.expectedSwapOut.selector;
        s[5] = CollateralSwapCheckFacet.previewSwapCollateral.selector;
    }

    /// @dev Selectors for `VaultRepayFacet` (#4211) — the two vault-paid
    ///      repayment entries and their two Diamond-internal leg hosts.
    function _getVaultRepaySelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = VaultRepayFacet.repayLoanFromVault.selector;
        s[1] = VaultRepayFacet.repayPartialFromVault.selector;
        s[2] = VaultRepayFacet.payRepaymentFromVault.selector;
        s[3] = VaultRepayFacet.payPartialFromVault.selector;
        s[4] = VaultRepayFacet.repayFromVaultFor.selector; // #4973
    }

    /// @dev Selectors for `VaultAssetRepayFacet` (#4210) — the repayment by
    ///      sale of a vault token, its two Diamond-internal leg hosts and its
    ///      preview.
    function _getVaultAssetRepaySelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](4);
        s[0] = VaultAssetRepayFacet.repayWithVaultAsset.selector;
        s[1] = VaultAssetRepayFacet.payRepaymentFromSale.selector;
        s[2] = VaultAssetRepayFacet.payPartialFromSale.selector;
        s[3] = VaultAssetRepayFacet.previewRepayWithVaultAsset.selector;
    }

    /// @dev Selectors for `PositionWorthFacet` (#3667 part D) — the one
    ///      public read of a position token's worth and its blocks, and
    ///      the position's summary, which `tokenURI` renders (#4537).
    function _getPositionWorthSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = PositionWorthFacet.positionWorth.selector;
        s[1] = PositionWorthFacet.getNFTPositionSummary.selector;
    }

    /// @dev Selectors for `LenderAdvanceFacet` (#3760) — the advance's
    ///      consent, switch and opening step.
    function _getLenderAdvanceSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](7);
        s[0] = bytes4(keccak256("ADVANCE_MAX_SHARE_BPS()"));
        s[1] = bytes4(keccak256("ADVANCE_DEFAULT_SHARE_BPS()"));
        s[2] = LenderAdvanceFacet.setAdvancesEnabled.selector;
        s[3] = LenderAdvanceFacet.advancesEnabled.selector;
        s[4] = LenderAdvanceFacet.setAdvanceSlot.selector;
        s[5] = LenderAdvanceFacet.getAdvanceSlot.selector;
        s[6] = LenderAdvanceFacet.takeAdvance.selector;
    }

    /// @dev Selectors for `LenderAdvanceRuleFacet` (#3760) — the advance's one
    ///      admission rule and its reads.
    function _getLenderAdvanceRuleSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](6);
        s[0] = LenderAdvanceRuleFacet.advanceRefusals.selector;
        s[1] = LenderAdvanceRuleFacet.previewAdvance.selector;
        s[2] = LenderAdvanceRuleFacet.requireAdvanceHealth.selector;
        s[3] = LenderAdvanceRuleFacet.requireAdvanceParty.selector;
        s[4] = LenderAdvanceRuleFacet.requireAdvanceSlotLive.selector;
        s[5] = LenderAdvanceRuleFacet.requireAdvanceOpen.selector;
    }

    /// @dev Selectors for `LenderSideFacet` (#3760) — the order of payment's
    ///      Diamond-internal booking entries, the advance's payment to its
    ///      slot owner, the holder's repayment and the read.
    function _getLenderSideSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](13);
        s[0] = LenderSideFacet.bookArrival.selector;
        s[1] = LenderSideFacet.bookFinal.selector;
        s[2] = LenderSideFacet.settleAtTake.selector;
        s[3] = LenderSideFacet.payAdvance.selector;
        s[4] = LenderSideFacet.repayAdvance.selector;
        s[5] = LenderSideFacet.getAdvance.selector;
        s[6] = LenderSideFacet.inKindRateNow.selector;
        s[7] = LenderSideFacet.payOutAtTake.selector;
        // #3396 — the held store's booking of an open-loan lender payment.
        s[8] = LenderSideFacet.bookHeldArrival.selector;
        s[9] = LenderSideFacet.paySellersFirstOpen.selector;
        s[10] = LenderSideFacet.getPastAdvances.selector;
        s[11] = LenderSideFacet.bookHeldRelease.selector; // #3379
        s[12] = LenderSideFacet.getInKindRate.selector;
    }

    /// @dev Selectors for `RecoveryClawbackFacet` (#3246 part 2) — the
    ///      clawback to a protected account's recovery address and the
    ///      recovered account's sweep.
    function _getRecoveryClawbackSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = RecoveryClawbackFacet.applyClawback.selector;
        s[1] = RecoveryClawbackFacet.sweepRecovered.selector;
        s[2] = RecoveryClawbackFacet.recoveryMovable.selector;
    }

    /// @dev Selectors for `SettlementLegFacet` (#3669) — the one host for a
    ///      settlement leg the token refuses: deliver or park it in the
    ///      payer's vault under a lien, and release it at the claim.
    function _getSettlementLegSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](25);
        s[0] = SettlementLegFacet.payMatchedLeg.selector;
        s[1] = SettlementLegFacet.moveInKindCollateralOrPark.selector;
        s[2] = SettlementLegFacet.inKindMove.selector;
        s[3] = SettlementLegFacet.releaseParkedLeg.selector;
        s[4] = SettlementLegFacet.getParkedLenderLeg.selector;
        s[5] = SettlementLegFacet.depositLenderShareOrPark.selector;
        s[6] = SettlementLegFacet.depositToStoredLender.selector;
        // #3681 — a reserve-paid repayment's lender due, from the holder's vault.
        s[7] = SettlementLegFacet.deliverLenderDueFromVaultOrPark.selector;
        s[8] = SettlementLegFacet.vaultLegToStoredLender.selector;
        s[9] = SettlementLegFacet.payRepaymentLegs.selector;
        s[10] = SettlementLegFacet.payRentalLegs.selector;
        // #3865 — a fallback's lender slice at its dated in-kind finish.
        s[11] = SettlementLegFacet.moveFallbackSliceOrPark.selector;
        s[12] = SettlementLegFacet.fallbackSliceMove.selector;
        // #3396 — every other lender leg: deliver it, or park it.
        s[13] = SettlementLegFacet.payLenderPayoffOrPark.selector;
        s[14] = SettlementLegFacet.holdLenderFromPayerOrPark.selector;
        s[15] = SettlementLegFacet.holdLenderResidentOrPark.selector;
        s[16] = SettlementLegFacet.holdLenderFromVaultOrPark.selector;
        s[17] = SettlementLegFacet.freezeLenderProceedsOrPark.selector;
        s[18] = SettlementLegFacet.refinancePayoffOrPark.selector;
        s[19] = SettlementLegFacet.refinancePayoffMove.selector;
        s[20] = SettlementLegFacet.vaultLegToStoredLenderOut.selector;
        s[21] = SettlementLegFacet.releaseParkedHeldLeg.selector;
        s[22] = SettlementLegFacet.getParkedHeldLeg.selector;
        // #3268 — an in-place extension's interest for the lender side.
        s[23] = SettlementLegFacet.payExtensionInterest.selector;
        // A rental default's rent, out of the renter's vault.
        s[24] = SettlementLegFacet.payDefaultedRentOrPark.selector;
    }

    function _getRepaySelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = RepayFacet.repayLoan.selector;
        s[1] = RepayFacet.repayPartial.selector;
        s[2] = RepayFacet.calculateRepaymentAmount.selector;
        // #3681 — the repayment paid from the holder's payment reserve.
    }

    /// @dev Issue #66 — the NFT-rental daily-deduction loop and the
    ///      T-034 periodic-interest settlement cluster were split out of
    ///      RepayFacet into RepayPeriodicFacet to keep both facets under
    ///      the EIP-170 24,576-byte runtime limit. These four external
    ///      selectors now route to RepayPeriodicFacet.
    function _getRepayPeriodicFacetSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](7);
        s[0] = RepayPeriodicFacet.autoDeductDaily.selector;
        s[1] = RepayPeriodicFacet.previewPeriodicSettle.selector;
        s[2] = RepayPeriodicFacet.nextPeriodCheckpoint.selector;
        s[3] = RepayPeriodicFacet.settlePeriodicInterest.selector;
        // #3681 — the one interest booking (sale and standing instruction).
        s[4] = RepayPeriodicFacet.bookInterestPayment.selector;
        // #3779 — the interest so far, from a wallet.
        s[5] = RepayPeriodicFacet.payInterest.selector;
        // #3299 — the partial repayment preview.
        s[6] = RepayPeriodicFacet.previewPartialRepay.selector;
    }

    /// T-090 — Borrower-initiated swap-to-repay facet selectors.
    function _getSwapToRepayFacetSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = SwapToRepayFacet.swapToRepayFull.selector;
        // #2317 — read-only sizing preview for the full close-out.
        s[1] = SwapToRepayFacet.previewSwapToRepayFull.selector;
        // #3752 — the same close-out on the holder's exit instruction.
        s[2] = SwapToRepayFacet.swapToRepayFullByInstruction.selector;
    }

    /// @dev Selectors for `SwapToRepaySettleFacet` — the partial
    ///      swap-to-repay's settlement (Diamond-internal) and its preview
    ///      (#3186), split off SwapToRepayPartialFacet for EIP-170, and the
    ///      full settlement and the basket partial booking every swap-to-repay
    ///      shares (#4537 C3b, Diamond-internal).
    function _getSwapToRepaySettleSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = SwapToRepaySettleFacet.settlePartialSwapProceeds.selector;
        s[1] = SwapToRepaySettleFacet.previewSwapToRepayPartial.selector;
        s[2] = SwapToRepaySettleFacet.settleFullSwapProceeds.selector;
        s[3] = SwapToRepaySettleFacet.settleBasketPartialProceeds.selector;
        s[4] = SwapToRepaySettleFacet.repayHealth.selector;
    }

    /// @dev Selectors for `TreasuryParkFacet` (#3268) — a treasury share the
    ///      treasury refuses parks in the payer's vault; anyone releases it.
    ///      Split off SettlementLegFacet so that host keeps only lender legs.
    function _getTreasuryParkSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](4);
        s[0] = TreasuryParkFacet.treasuryShareOrPark.selector;
        s[1] = TreasuryParkFacet.releaseParkedTreasury.selector;
        s[2] = TreasuryParkFacet.getParkedTreasury.selector;
        s[3] = TreasuryParkFacet.moveTreasuryShare.selector;
    }

    /// #2416 — the partial swap-to-repay route (split off SwapToRepayFacet).
    function _getSwapToRepayPartialFacetSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = SwapToRepayPartialFacet.swapToRepayPartial.selector;
        // #3752 — the same repayment on the holder's exit instruction.
        s[1] = SwapToRepayPartialFacet.swapToRepayPartialByInstruction.selector;
    }

    /// T-090 v1.1 (#389) — intent-based swap-to-repay facet selectors.
    /// Per design §5.1 + §6.2:
    ///   • 3 borrower-facing entry points (commit / cancel / cancelExpired)
    ///   • 2 Fusion `LimitOrderProtocol` callbacks (pre/postInteraction)
    ///   • 1 ERC-1271 binding check (`isValidSignature`)
    ///   • 1 read-back view for the dapp's commit-then-post pattern.
    ///   • 1 preview of the debt-sized auction lot (#2322).
    ///   • 1 custody read for the census (#1566 slice 3).
    function _getSwapToRepayIntentFacetSelectors() internal pure returns (bytes4[] memory s) {
        // T-087 Sub 3.B — preInteraction / postInteraction /
        // isValidSignature moved to the new IntentDispatchFacet; this
        // facet now owns 8 selectors instead of 11.
        s = new bytes4[](8);
        s[0] = SwapToRepayIntentFacet.commitSwapToRepayIntent.selector;
        s[1] = SwapToRepayIntentFacet.cancelSwapToRepayIntent.selector;
        s[2] = SwapToRepayIntentFacet.cancelExpiredIntent.selector;
        s[3] = SwapToRepayIntentFacet.getIntentCommit.selector;
        // §5.8 layer 2 — force-cancel surface (onlyDiamondInternal).
        s[4] = SwapToRepayIntentFacet.forceCancelIntentFor.selector;
        // Dapp read surface for the canonical extension bytes.
        s[5] = SwapToRepayIntentFacet.canonicalExtension.selector;
        // #2322 — read-only preview of the debt-sized auction lot.
        s[6] = SwapToRepayIntentFacet.previewSwapToRepayIntentLot.selector;
        // #1566 slice 3 — how much of a live commit rests in the Diamond (0 for
        // every commit made on this source; the custody census reads it).
        s[7] = SwapToRepayIntentFacet.getIntentCustody.selector;
    }

    /// @notice T-087 Sub 3.B — the three 1inch LOP v4 callbacks
    ///         (preInteraction / postInteraction / isValidSignature)
    ///         dispatched by `s.orderHashKind[orderHash]` into either
    ///         `LibSwapToRepayIntentSettlement` (the T-090 v1.1 path)
    ///         or `LibTreasuryBuyback` (the Sub 3 buyback path).
    function _getIntentDispatchFacetSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = IntentDispatchFacet.preInteraction.selector;
        s[1] = IntentDispatchFacet.postInteraction.selector;
        s[2] = IntentDispatchFacet.isValidSignature.selector;
        // #3431 — the vault's ERC-1271 no longer asks the Diamond (the
        // retired `isOrderValid` validator); it signs for the order it hashed.
    }

    /// @notice T-092 (#499 / #503 / #2738 / #2814) — the auto-lifecycle
    ///         execution surface: the in-place extension, its window and the
    ///         extension reserve. The consent and caps setters and readers
    ///         moved to {AutoLifecycleSettingsFacet} in #3410.
    function _getAutoLifecycleFacetSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](4);
        s[0] = AutoLifecycleFacet.extendLoanInPlace.selector;
        s[1] = AutoLifecycleFacet.getAutoExtendWindow.selector;
        // #3934 (K3) — the extension by rule: its preview and plan.
        s[2] = AutoLifecycleFacet.previewExtension.selector;
        s[3] = AutoLifecycleFacet.extensionPlan.selector;
    }

    /// @notice T-092 Phase 1 (#499) — the auto-lifecycle consent surface:
    ///         setters + readers for auto-lend / auto-opt-in / per-loan
    ///         refinance caps + per-loan + per-side extend caps. Split out of
    ///         AutoLifecycleFacet in #3410.
    function _getAutoLifecycleSettingsSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](14);
        s[0] = AutoLifecycleSettingsFacet.setAutoOptInOnNewLoan.selector;
        s[1] = AutoLifecycleSettingsFacet.getAutoOptInOnNewLoan.selector;
        s[2] = AutoLifecycleSettingsFacet.setDefaultAutoRefinanceCaps.selector;
        s[3] = AutoLifecycleSettingsFacet.getDefaultAutoRefinanceCaps.selector;
        s[4] = AutoLifecycleSettingsFacet.setAutoRefinanceCaps.selector;
        s[5] = AutoLifecycleSettingsFacet.getAutoRefinanceCaps.selector;
        s[6] = AutoLifecycleSettingsFacet.setAutoExtendBorrowerCaps.selector;
        s[7] = AutoLifecycleSettingsFacet.getAutoExtendBorrowerCaps.selector;
        s[8] = AutoLifecycleSettingsFacet.setAutoExtendLenderCaps.selector;
        s[9] = AutoLifecycleSettingsFacet.getAutoExtendLenderCaps.selector;
        s[10] = AutoLifecycleSettingsFacet.getExtendFunding.selector;
        // #3760 — moved off AutoLifecycleFacet (EIP-170 room).
        s[11] = AutoLifecycleSettingsFacet.getAutoExtendLendUntil.selector;
        // #3934 (K3) — the due-date plan's term after continuing.
        s[12] = AutoLifecycleSettingsFacet.setTermAfterContinuing.selector;
        s[13] = AutoLifecycleSettingsFacet.getTermAfterContinuing.selector;
    }

    /// @notice #407 PR 2 (2026-06-12) — encumbrance mutate facet
    ///         selectors. Single entry today; will grow as the
    ///         offer-principal-lock impl PR adds the lock create /
    ///         decrement / release surface.
    function _getEncumbranceMutateFacetSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](14);
        // The collateral-lien entries moved to CollateralLienFacet (#3685).
        // T-407-C (#566, 2026-06-13) — offer-principal lock selectors.
        s[0] = EncumbranceMutateFacet.createOfferPrincipalLien.selector;
        s[1] = EncumbranceMutateFacet.decrementOfferPrincipalLien.selector;
        s[2] = EncumbranceMutateFacet.releaseOfferPrincipalLien.selector;
        s[3] = EncumbranceMutateFacet.incrementOfferPrincipalLien.selector;
        // #998 S10 (#1006) — fail-closed frozen-claimant markers (EIP-170 host).
        s[4] = EncumbranceMutateFacet.recordSanctionsFrozenClaimant.selector;
        s[5] = EncumbranceMutateFacet.recordSanctionsFrozenClaimantBoth.selector;
        // #1132 (S10 central enforcement) — terminal-transition + both-holder
        // frozen-claimant register host (hosted here, not a separate facet, so it
        // is cut into every diamond that already cuts this mutate host).
        s[6] = EncumbranceMutateFacet.terminalize.selector;
        s[7] = EncumbranceMutateFacet.terminalizeFromAny.selector;
        // #2342 — ledger-anchored VPFI fee-tier exclusion host + its views.
        s[8] = EncumbranceMutateFacet.syncTierExclusion.selector;
        s[9] = EncumbranceMutateFacet.getTierExclusion.selector;
        s[10] = EncumbranceMutateFacet.getVpfiOwedToOthers.selector;
        // #2342 r1 — permissionless backfill / re-derive entry.
        s[11] = EncumbranceMutateFacet.refreshTierExclusion.selector;
        // #4537 — a closing repayment's return of the collateral.
        s[12] = EncumbranceMutateFacet.returnBorrowerCollateral.selector;
        // An obligation handover's return to the exiting borrower.
        s[13] = EncumbranceMutateFacet.returnHandedOverCollateral.selector;
    }

    /// @notice #396 v0.5 — gasless signed off-chain offer book selectors.
    ///         Two fill entry points (vault-backed + wallet-backed via
    ///         Permit2 witness), signer-only cancel + batch nonce
    ///         invalidation, and the four read views.
    function _getSignedOfferFacetSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](18);
        s[0] = SignedOfferFacet.acceptSignedOffer.selector;
        s[1] = SignedOfferFacet.acceptSignedOfferWithPermit.selector;
        s[2] = SignedOfferFacet.cancelSignedOffer.selector;
        s[3] = SignedOfferFacet.invalidateSignedOfferNonce.selector;
        s[4] = SignedOfferFacet.hashSignedOffer.selector;
        s[5] = SignedOfferFacet.signedOfferOrderHash.selector;
        s[6] = SignedOfferFacet.signedOfferFilledAmount.selector;
        s[7] = SignedOfferFacet.isSignedOfferNonceUsed.selector;
        // #3327 — the cancel floor, its read, and the co-signer's fill digest.
        s[8] = SignedOfferFacet.cancelSignedOffersBelow.selector;
        s[9] = SignedOfferFacet.signedOfferCancelFloor.selector;
        s[10] = SignedOfferFacet.hashSignedOfferFill.selector;
        // #3327 part 2 — the digest a maker signs for a set of offers.
        s[11] = SignedOfferFacet.hashSignedOfferSet.selector;
        // The match route's signed-offer half (self-call only).
        s[12] = SignedOfferFacet.takeSignedMatchSlice.selector;
        // #3973 (VLT-183) — the signer's own voids of an accept-terms and an
        // adoption signature.
        s[13] = SignedOfferFacet.voidAcceptNonce.selector;
        s[14] = SignedOfferFacet.voidAdoptionNonce.selector;
        // #4810 — the taker rule's one host (verdict and named refusal).
        s[15] = SignedOfferFacet.signedTakerVerdict.selector;
        s[16] = SignedOfferFacet.revertSignedTakerFailure.selector;
        s[17] = SignedOfferFacet.isSignedOfferEnded.selector;
    }

    /// @dev Selectors for `MarketLedgerFacet` — the instant market's common
    ///      ledger (§8, #3714): its views, the roll, and the Diamond-internal
    ///      slot hosts.
    function _getMarketLedgerSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](12);
        s[0] = MarketLedgerFacet.getMarketLedger.selector;
        s[1] = MarketLedgerFacet.getPairLedger.selector;
        s[2] = MarketLedgerFacet.getSlotLedger.selector;
        s[3] = MarketLedgerFacet.rollMarketLedger.selector;
        s[4] = MarketLedgerFacet.syncSlot.selector;
        s[5] = MarketLedgerFacet.onSlotFilled.selector;
        s[6] = MarketLedgerFacet.onSlotReleased.selector;
        s[7] = MarketLedgerFacet.onSlotLoanPrincipal.selector;
        s[8] = MarketLedgerFacet.syncBalance.selector;
        s[9] = MarketLedgerFacet.getLenderLedger.selector;
        s[10] = MarketLedgerFacet.getLoanLentRecord.selector;
        s[11] = MarketLedgerFacet.onSlotAdvance.selector; // #3760
    }

    /// @dev Selectors for `StandingInstructionPlanFacet` (Borrowing A) — the
    ///      sizing of the top-up walk and the payment step, the renewal
    ///      fence, and the reserve view.
    function _getStandingInstructionPlanSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](9);
        s[0] = StandingInstructionPlanFacet.previewCollateralTopUp.selector;
        s[1] = StandingInstructionPlanFacet.topUpNowFor.selector;
        s[2] = StandingInstructionPlanFacet.previewPayments.selector;
        s[3] = StandingInstructionPlanFacet.paymentSetAside.selector;
        s[4] = StandingInstructionPlanFacet.extensionReserveRoom.selector;
        s[5] = StandingInstructionPlanFacet.getBorrowingReserve.selector;
        s[6] = StandingInstructionPlanFacet.previewReserveTopUp.selector;
        s[7] = StandingInstructionPlanFacet.refillPlan.selector;
        s[8] = StandingInstructionPlanFacet.topUpLiftsTo.selector;
    }

    /// @dev Selectors for `ExitInstructionSettingsFacet` (Borrowing A) — the
    ///      exit instruction's settings, its view and the governed bounds.
    function _getExitInstructionSettingsSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = ExitInstructionSettingsFacet.setExitInstruction.selector;
        s[1] = ExitInstructionSettingsFacet.clearExitInstruction.selector;
        s[2] = ExitInstructionSettingsFacet.getExitInstruction.selector;
        s[3] = ExitInstructionSettingsFacet.getExitInstructionConfig.selector;
        s[4] = ExitInstructionSettingsFacet.setExitInstructionConfig.selector;
    }

    /// @dev Selectors for `BorrowingFacet` (Borrowing A) — open, gather,
    ///      separate and prune a borrowing, the list cap, and the views.
    function _getBorrowingSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](15);
        s[0] = BorrowingFacet.openBorrowing.selector;
        s[1] = BorrowingFacet.gather.selector;
        s[2] = BorrowingFacet.completeGather.selector;
        s[3] = BorrowingFacet.cancelGather.selector;
        s[4] = BorrowingFacet.separate.selector;
        s[5] = BorrowingFacet.prune.selector;
        s[6] = BorrowingFacet.setBorrowingConfig.selector;
        s[7] = BorrowingFacet.getBorrowingConfig.selector;
        s[8] = BorrowingFacet.getBorrowing.selector;
        s[9] = BorrowingFacet.getBorrowingLoans.selector;
        s[10] = BorrowingFacet.borrowingOf.selector;
        s[11] = BorrowingFacet.borrowingDropReason.selector;
        s[12] = BorrowingFacet.getPendingGather.selector;
        s[13] = BorrowingFacet.groupOpenedLoans.selector;
        s[14] = BorrowingFacet.openBorrowingFor.selector;
    }

    /// @dev Selectors for `LendingBalanceFacet` (#3811) — add to and withdraw
    ///      from a lender's lending balance, and its reads.
    function _getLendingBalanceSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](11);
        s[0] = LendingBalanceFacet.addLendingBalance.selector;
        s[1] = LendingBalanceFacet.withdrawLendingBalance.selector;
        s[2] = LendingBalanceFacet.getLendingBalance.selector;
        s[3] = LendingBalanceFacet.getOwnerLendingAssets.selector;
        s[4] = LendingBalanceFacet.getLendingWaitingSince.selector; // #4163
        s[5] = LendingBalanceFacet.getSlotWaitingSince.selector; // #4163
        // #3934 (K3) — the slot's "lend again what comes back" (EIP-170 move).
        s[6] = LendingBalanceFacet.setRelendReturns.selector;
        s[7] = LendingBalanceFacet.setLendingSlotLimits.selector; // #3811 (EIP-170 move)
        s[8] = LendingBalanceFacet.getLendingSlotLimits.selector; // #3811
        s[9] = LendingBalanceFacet.renewFromLoan.selector; // #3379 B3 part 2c-3b (Diamond-internal)
        s[10] = LendingBalanceFacet.lendingBalancePayableNow.selector; // #5003
    }

    /// @dev Selectors for `InstantMarketFacet` — the instant market (#3656):
    ///      settings, the slot consents, the instant borrow and its views.
    function _getInstantMarketSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](10);
        s[0] = InstantMarketFacet.setInstantMarketEnabled.selector;
        s[1] = InstantMarketFacet.setInstantMaxFills.selector;
        s[2] = InstantMarketFacet.getInstantMarketConfig.selector;
        s[3] = InstantMarketFacet.setInstantSlot.selector;
        s[4] = InstantMarketFacet.getInstantSlot.selector;
        s[5] = InstantMarketFacet.borrowInstant.selector;
        s[6] = InstantMarketFacet.instantPairEligible.selector;
        s[7] = InstantMarketFacet.previewBorrowInstant.selector;
        s[8] = InstantMarketFacet.getInstantFillLimit.selector;
        s[9] = InstantMarketFacet.getInstantSourceLimit.selector;
    }

    /// @dev Selectors for `InstantFillFacet` — one instant-borrow fill
    ///      (Diamond-internal).
    function _getInstantFillSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = InstantFillFacet.fillInstant.selector;
        // #3761 — one source sized by the fill's own rule.
        s[1] = InstantFillFacet.quoteFill.selector;
    }

    /// @dev Selectors for `InstantTakeoverFacet` — a lender's takeover at
    ///      face value into another lender's slot.
    function _getInstantTakeoverSelectors() internal pure returns (bytes4[] memory s) {
        // The two routes, their Diamond-internal fills for the cash-out door,
        // their admission in revert form and the position-level rules. The
        // previews are on LenderCashOutFacet (#3760, EIP-170 room).
        s = new bytes4[](8);
        s[0] = InstantTakeoverFacet.takeoverInstant.selector;
        s[1] = InstantTakeoverFacet.requireTakeoverAdmissible.selector;
        s[2] = InstantTakeoverFacet.takeoverInstantFor.selector;
        s[3] = InstantTakeoverFacet.takeoverPositionRefusal.selector;
        s[4] = InstantTakeoverFacet.sellToSlot.selector;
        s[5] = InstantTakeoverFacet.sellToSlotFor.selector;
        s[6] = InstantTakeoverFacet.requireSellToSlotAdmissible.selector;
        s[7] = InstantTakeoverFacet.slotSalePositionRefusal.selector;
    }

    function _getLenderIntentFacetSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](10);
        s[0] = LenderIntentFacet.setLenderIntent.selector;
        s[1] = LenderIntentFacet.cancelLenderIntent.selector;
        s[2] = LenderIntentFacet.setLenderIntentEnabled.selector;
        s[3] = LenderIntentFacet.isLenderIntentEnabled.selector;
        s[4] = LenderIntentFacet.releaseIntentExposure.selector;
        s[5] = LenderIntentFacet.rollIntentLoan.selector;
        // #2550 — the priority-routing opt-in (its snapshot view is on LenderIntentViewFacet).
        s[6] = LenderIntentFacet.setLenderIntentPriority.selector;
        // #2760 — the floor on an intent's smallest fill, and its view.
        s[7] = LenderIntentFacet.setMinIntentFillNumeraire.selector;
        s[8] = LenderIntentFacet.getMinIntentFillNumeraire.selector;
        // #3629 — re-commit an open intent loan's held payments.
        s[9] = LenderIntentFacet.recommitHeldToIntent.selector;
    }

    /// @dev The standing-intent reads, split off LenderIntentFacet (EIP-170).
    function _getLenderIntentViewSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](9);
        s[0] = LenderIntentViewFacet.getLenderIntent.selector;
        s[1] = LenderIntentViewFacet.getLenderIntentLivePrincipal.selector;
        // #3811 — an owner's active slots on one lending asset.
        s[2] = LenderIntentViewFacet.getOwnerAssetSlots.selector;
        s[3] = LenderIntentViewFacet.getLenderIntentsByOwner.selector;
        s[4] = LenderIntentViewFacet.getLenderIntentPriority.selector; // #2550
        // #3811 — the keeper's feed of funded lending balances (replaces the
        // per-slot active-intent feed); #625 WI-2c the roll feed.
        s[5] = LenderIntentViewFacet.getFundedBalances.selector;
        s[6] = LenderIntentViewFacet.getRollableIntentLoans.selector;
        s[7] = LenderIntentViewFacet.getRelendReturns.selector; // #3934 (K3)
        s[8] = LenderIntentViewFacet.requireSlotAdmitted.selector;
    }

    function _getRiskAccessFacetSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](33);
        s[0] = RiskAccessFacet.setVaultRiskTier.selector;
        s[1] = RiskAccessFacet.setIlliquidPairConsent.selector;
        // #730 r5 — terms changes are a commit-reveal (commit+reveal selectors),
        // replacing the removed single-call `bumpRiskTermsVersion`. A fresh deploy
        // routes only these. UPGRADE NOTE: any diamond upgraded from a build that
        // routed `bumpRiskTermsVersion()`/`(bytes32)` MUST REMOVE that selector when
        // adding these — else the legacy path could advance the version without the
        // hash. See docs/DesignsAndPlans/AcceptAckFreshnessAnchorDesign.md §5.
        s[2] = RiskAccessFacet.commitRiskTermsBump.selector;
        s[3] = RiskAccessFacet.setRiskAccessUnlockCooldown.selector;
        s[4] = RiskAccessFacet.setProtocolManagedVault.selector;
        s[5] = RiskAccessFacet.getVaultRiskTier.selector;
        s[6] = RiskAccessFacet.getEffectiveRiskTier.selector;
        s[7] = RiskAccessFacet.getCurrentRiskTermsVersion.selector;
        s[8] = RiskAccessFacet.getRiskAccessUnlockCooldown.selector;
        s[9] = RiskAccessFacet.getRiskTierUnlockAt.selector;
        s[10] = RiskAccessFacet.isProtocolManagedVault.selector;
        s[11] = RiskAccessFacet.hasIlliquidPairConsent.selector;
        s[12] = RiskAccessFacet.pairRequiredRiskLevel.selector;
        s[13] = RiskAccessFacet.setRiskStrictMode.selector;
        s[14] = RiskAccessFacet.setMidTierPairAck.selector;
        s[15] = RiskAccessFacet.getRiskStrictMode.selector;
        s[16] = RiskAccessFacet.getStrictModeStrictUntil.selector;
        s[17] = RiskAccessFacet.midTierStrictBlocked.selector;
        s[18] = RiskAccessFacet.getCurrentRiskTermsHash.selector; // #730 r3
        s[19] = RiskAccessFacet.revealRiskTermsBump.selector; // #730 r5 commit-reveal
        s[20] = RiskAccessFacet.getPendingRiskTermsCommitment.selector; // #730 r5
        s[21] = RiskAccessFacet.getVaultRiskTierVersion.selector; // #735 in-place re-affirm
        s[22] = RiskAccessFacet.isPairConsentPending.selector; // #735 item 3 pending-consent
        s[23] = RiskAccessFacet.isMidTierAckPending.selector; // #735 item 3 pending-ack
        s[24] = RiskAccessFacet.setVaultRiskTierChecked.selector; // #1522 TOCTOU guard
        s[25] = RiskAccessFacet.getRiskTierMutationNonce.selector; // #1522 nonce view
        s[26] = RiskAccessFacet.requireActorMayTransact.selector; // the gate loan creation self-calls
        s[27] = RiskAccessFacet.getPairConsentUnlockAt.selector; // #3229
        s[28] = RiskAccessFacet.getMidTierAckUnlockAt.selector; // #3229
        s[29] = RiskAccessFacet.requireActorMayTakePosition.selector; // #4537
        s[30] = RiskAccessFacet.assetRiskLevel.selector; // PRC-661
        s[31] = RiskAccessFacet.requireActorAtOpenedLevel.selector; // #4132
        s[32] = RiskAccessFacet.requireCommittedStanding.selector; // #4132
    }

    /// @dev #1104 — the read-only preview cluster + the two cross-facet gate
    ///      asserts, split off `RiskAccessFacet` into its own `RiskPreviewFacet`
    ///      so both facets keep EIP-170 header room. All are `view`.
    function _getRiskPreviewFacetSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](8);
        s[0] = RiskPreviewFacet.previewOfferAcceptBlock.selector;
        s[1] = RiskPreviewFacet.assertMatchAllowed.selector;
        s[2] = RiskPreviewFacet.previewMatchRiskBlock.selector;
        s[3] = RiskPreviewFacet.assertObligationTransferAllowed.selector;
        s[4] = RiskPreviewFacet.acceptMidTierAckPair.selector; // #735 item 3 sale-aware ack pair
        s[5] = RiskPreviewFacet.previewCreatorBlock.selector; // #735 item 3 creator-side gate
        // #3577 — the risk gate a fill of a not-yet-stored signed order faces.
        s[6] = RiskPreviewFacet.previewSignedOfferRiskBlocks.selector;
        // #3326 — the initiation risk bounds the match core reads by self-call
        // (moved here from OfferPreviewFacet in #3328).
        s[7] = RiskPreviewFacet.initRiskBounds.selector;
        // #3843 — saleAdmission, quoteSellerBounds and getSaleListingBounds
        // moved to SaleAdmissionFacet (`_getSaleAdmissionSelectors`), and
        // previewIntent to IntentPreviewFacet (`_getIntentPreviewSelectors`).
    }

    /// @dev #3843 — the standing-intent fill preview, split off
    ///      `RiskPreviewFacet`. `view`.
    function _getIntentPreviewSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        s[0] = IntentPreviewFacet.previewIntent.selector; // #625 WI-2b intent-fill preview
    }

    /// @dev #4734 — the offer-to-offer match preview, split off
    ///      `OfferMatchFacet` (EIP-170 room). `view`.
    function _getMatchPreviewSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        s[0] = MatchPreviewFacet.previewMatch.selector;
    }

    /// @dev #3843 — the sale reads, split off `RiskPreviewFacet`. All `view`.
    function _getSaleAdmissionSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        // #1503 PR-E — sale admission classification (live health floor +
        // inherited-risk-terms compatibility), read by LibSaleSolvency.
        s[0] = SaleAdmissionFacet.saleAdmission.selector;
        // #1503 item 4 — the two bounds a listing records, quoted from the same
        // library the sale path enforces them with. On-chain rather than
        // mirrored client-side on purpose: a client copy of the rule drifts from
        // it the moment the rule changes, and this one has changed twice.
        s[1] = SaleAdmissionFacet.quoteSellerBounds.selector;
        // #2672 — the figures a standing listing recorded.
        s[2] = SaleAdmissionFacet.getSaleListingBounds.selector;
        // #4537 — the listing half of OfferPreviewFacet.previewAccept.
        s[3] = SaleAdmissionFacet.previewListedLoan.selector;
        // What the loan's fees become when it is sold.
        s[4] = SaleAdmissionFacet.saleFees.selector;
    }

    /// @dev #1212 (E-10 Claim-All) — the single generic batching entry point.
    function _getMulticallFacetSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        s[0] = MulticallFacet.multicall.selector;
    }

    function _getFeeEntitlementFacetSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](5);
        s[0] = FeeEntitlementFacet.chargeFullTariff.selector;
        s[1] = FeeEntitlementFacet.quoteCStar.selector;
        s[2] = FeeEntitlementFacet.getFeeEntitlement.selector;
        s[3] = FeeEntitlementFacet.repriceFeeEntitlementOnExtension.selector;
        s[4] = FeeEntitlementFacet.getLoanRewardCapBasis.selector;
    }

    function _getAggregatorAdapterFactorySelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](11);
        s[0] = AggregatorAdapterFactoryFacet.initializeAdapterImplementation.selector;
        s[1] = AggregatorAdapterFactoryFacet.createAggregatorAdapter.selector;
        s[2] = AggregatorAdapterFactoryFacet.upgradeAdapterImplementation.selector;
        s[3] = AggregatorAdapterFactoryFacet.upgradeAggregatorAdapter.selector;
        s[4] = AggregatorAdapterFactoryFacet.setMandatoryAdapterUpgrade.selector;
        s[5] = AggregatorAdapterFactoryFacet.setAggregatorHaircutBps.selector;
        s[6] = AggregatorAdapterFactoryFacet.aggregatorAdapterTemplate.selector;
        s[7] = AggregatorAdapterFactoryFacet.currentAggregatorAdapterVersion.selector;
        s[8] = AggregatorAdapterFactoryFacet.mandatoryAggregatorAdapterVersion.selector;
        s[9] = AggregatorAdapterFactoryFacet.getAggregatorAdapterVersion.selector;
        s[10] = AggregatorAdapterFactoryFacet.isAggregatorAdapter.selector;
    }

    /// @dev Selectors for `FlashLoanFacet` — flash lending on a lender's lending balance
    ///      (#3748).
    function _getFlashLoanFacetSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](14);
        s[0] = FlashLoanFacet.setFlashLendingEnabled.selector;
        s[1] = FlashLoanFacet.setFlashFeeBounds.selector;
        s[2] = FlashLoanFacet.setFlashMaxSources.selector;
        s[3] = FlashLoanFacet.setFlashAssetOff.selector;
        s[4] = FlashLoanFacet.getFlashLendingConfig.selector;
        s[5] = FlashLoanFacet.isFlashEligible.selector;
        s[6] = FlashLoanFacet.setFlashConsent.selector;
        s[7] = FlashLoanFacet.flashLoan.selector;
        s[8] = FlashLoanFacet.flashContinue.selector;
        s[9] = FlashLoanFacet.flashFee.selector;
        s[10] = FlashLoanFacet.maxFlashLoan.selector;
        s[11] = FlashLoanFacet.getFlashConsent.selector;
        s[12] = FlashLoanFacet.getFlashPlatformShare.selector;
        s[13] = FlashLoanFacet.getFlashFixedBounds.selector;
    }

    /// #594 — Diamond NFT receiver hooks (gated+pinned, D-6).
    function _getReceiverFacetSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = ReceiverFacet.onERC721Received.selector;
        s[1] = ReceiverFacet.onERC1155Received.selector;
        s[2] = ReceiverFacet.onERC1155BatchReceived.selector;
    }

    /// #594 — standalone holder-only consolidation entry points.
    function _getConsolidationFacetSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](8);
        s[0] = ConsolidationFacet.consolidateCollateralToHolder.selector;
        s[1] = ConsolidationFacet.consolidatePrincipalToHolder.selector;
        s[2] = ConsolidationFacet.eagerConsolidateToHolder.selector;
        s[3] = ConsolidationFacet.eagerConsolidateBothSides.selector;
        s[4] = ConsolidationFacet.consolidateStrictInternal.selector; // #3760
        s[5] = ConsolidationFacet.consolidateSideOrStay.selector;
        // A forced close's collateral, out of the borrower's vault to be sold.
        s[6] = ConsolidationFacet.pullForSaleOrRefused.selector;
        s[7] = ConsolidationFacet.pullForSale.selector;
    }

    function _getDefaultedSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](4);
        s[0] = DefaultedFacet.triggerDefault.selector;
        s[1] = DefaultedFacet.isLoanDefaultable.selector;
        s[2] = DefaultedFacet.defaultKycAdmission.selector;
        // The one place a loan's record of failed sales ends.
        s[3] = DefaultedFacet.endFailedSaleRecord.selector;
    }

    function _getRiskSelectors() internal pure returns (bytes4[] memory s) {
        // `triggerLiquidationSplit` was relocated to
        // `RiskSplitLiquidationFacet` (#66 + #633 split — see
        // `_getRiskSplitLiquidationSelectors`) so the `LibSwap.swapWithSplit`
        // inline lands in fresh headroom rather than tipping RiskFacet over
        // the EIP-170 limit. `triggerLiquidationDiscounted` was relocated to
        // `RiskDiscountedLiquidationFacet` for the same reason (see
        // `_getRiskDiscountedLiquidationSelectors`).
        s = new bytes4[](7);
        s[0] = RiskFacet.updateRiskParams.selector;
        s[1] = RiskFacet.calculateLTV.selector;
        s[2] = RiskFacet.calculateHealthFactor.selector;
        s[3] = RiskFacet.isCollateralValueCollapsed.selector;
        s[4] = RiskFacet.triggerLiquidation.selector;
        // #394 Lever A — runtime, range-bounded loan-admission HF floor.
        s[5] = RiskFacet.setMinHealthFactor.selector;
        s[6] = RiskFacet.getMinHealthFactor.selector;
    }

    /// @dev Selectors for `RiskMatchLiquidationFacet` — the internal-match
    ///      liquidation cluster extracted from `RiskFacet` (Issue #66) so
    ///      neither facet exceeds the EIP-170 size limit.
    ///        - `triggerInternalMatchLiquidation` — permissionless 2-loan
    ///          or 3-loan internal match. Kill-switch `internalMatchEnabled`
    ///          defaults `false`, so the selector is dormant on a fresh
    ///          deploy.
    ///        - `requireInternalMatchLeg` — the match's own test of one leg,
    ///          as a read; `getMatchEligibleLoans` asks it.
    function _getRiskMatchLiquidationSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](2);
        s[0] = RiskMatchLiquidationFacet.triggerInternalMatchLiquidation.selector;
        s[1] = RiskMatchLiquidationFacet.requireInternalMatchLeg.selector;
    }

    /// @dev Selectors for `RiskSplitLiquidationFacet` — the higher-LTV-aware
    ///      split-route HF liquidator carved out of `RiskFacet` (#66 + #633)
    ///      so the `LibSwap.swapWithSplit` inline (incl. the disabled-venue
    ///      guard) lands in fresh headroom instead of tipping RiskFacet over
    ///      the EIP-170 size limit. Single entry point; permissionless;
    ///      atomic-revert-on-leg-failure with no soft-failure fallback.
    function _getRiskSplitLiquidationSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](1);
        s[0] = RiskSplitLiquidationFacet.triggerLiquidationSplit.selector;
    }

    /// @dev Selectors for `RiskDiscountedLiquidationFacet` — the discounted
    ///      HF liquidation route (FlashLoanLiquidationPath.md), moved whole
    ///      off `RiskFacet` for EIP-170 headroom; the selector is unchanged.
    ///      Caller pays `totalDebt` in principal-asset; protocol seizes
    ///      collateral at per-tier discount and delivers to `recipient`.
    ///      Master kill-switch `discountPathEnabled` off by default — the
    ///      selector is wired but the entry-point reverts
    ///      `DiscountPathDisabled` until governance flips it on per chain.
    function _getRiskDiscountedLiquidationSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](1);
        s[0] = RiskDiscountedLiquidationFacet.triggerLiquidationDiscounted.selector;
    }

    /// @dev Selectors for `ProtectedAccountFacet` — protected account mode: settings, allowlist, signers, lock and replacement.
    function _getProtectedAccountSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](17);
        s[0] = ProtectedAccountFacet.applyProtection.selector;
        s[1] = ProtectedAccountFacet.cancelSettingChange.selector;
        s[2] = ProtectedAccountFacet.finalizeSettingChanges.selector;
        s[3] = ProtectedAccountFacet.getProtection.selector;
        s[4] = ProtectedAccountFacet.getProtectedDelayBounds.selector;
        s[5] = ProtectedAccountFacet.getRetiredAccountsOf.selector;
        s[6] = ProtectedAccountFacet.isListingLegAllowed.selector;
        s[7] = ProtectedAccountFacet.lockPositionNfts.selector;
        s[8] = ProtectedAccountFacet.lockVaultFor.selector;
        s[9] = ProtectedAccountFacet.setRequireCosign.selector;
        s[10] = ProtectedAccountFacet.isProtectionOn.selector;
        s[11] = ProtectedAccountFacet.protectionManagerOf.selector;
        s[12] = ProtectedAccountFacet.requireCanOpenFor.selector;
        s[13] = ProtectedAccountFacet.positionExitOf.selector;
        // #3790 K2 / #3900 — the lock generation a standing setting is stamped with.
        s[14] = ProtectedAccountFacet.lockGenerationOf.selector;
        s[15] = ProtectedAccountFacet.raiseHoldOf.selector;
        s[16] = ProtectedAccountFacet.positionLockRule.selector;
    }

    /// @dev Selectors for `VaultPayoutFacet` — the payout queue, the vault credit and the escape route.
    function _getVaultPayoutSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](19);
        s[0] = VaultPayoutFacet.applyPayoutGate.selector;
        s[1] = VaultPayoutFacet.cancelPayout.selector;
        s[2] = VaultPayoutFacet.cosignPayout.selector;
        s[3] = VaultPayoutFacet.creditOwnerVault.selector;
        s[4] = VaultPayoutFacet.escapeWithdraw.selector;
        s[5] = VaultPayoutFacet.getPayoutEarmark.selector;
        s[6] = VaultPayoutFacet.getPendingPayout.selector;
        s[7] = VaultPayoutFacet.getPendingPayoutIds.selector;
        s[8] = VaultPayoutFacet.isEscapeOpen.selector;
        s[9] = VaultPayoutFacet.releasePayout.selector;
        s[10] = VaultPayoutFacet.requestCode.selector;
        // #3173 — when the escape opens under the current pause.
        s[11] = VaultPayoutFacet.escapeOpensAt.selector;
        s[16] = VaultPayoutFacet.escapePause.selector;
        // #3361 — the global open-payout set, for the keepers.
        s[12] = VaultPayoutFacet.getOpenPayoutCount.selector;
        s[13] = VaultPayoutFacet.getOpenPayoutIds.selector;
        // Codex #3489 r2 — the release's co-sign rule, per row.
        s[14] = VaultPayoutFacet.payoutNeedsCosign.selector;
        // Codex #3489 r12 — whether the release would cancel the row.
        s[15] = VaultPayoutFacet.payoutReleaseCancels.selector;
        s[17] = VaultPayoutFacet.cosignPayoutFor.selector;
        s[18] = VaultPayoutFacet.cancelPayoutFor.selector;
    }

    /// @dev Selectors for `VaultDepositoryFacet` — the depository vault: deposit, withdraw, adopt, disown and the upgrade pin.
    function _getVaultDepositorySelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](22);
        s[0] = VaultDepositoryFacet.adoptUntracked.selector;
        s[1] = VaultDepositoryFacet.adoptionAckTextHash.selector;
        s[2] = VaultDepositoryFacet.adoptionDigest.selector;
        s[3] = VaultDepositoryFacet.adoptionDomainSeparator.selector;
        s[4] = VaultDepositoryFacet.adoptionNonce.selector;
        s[5] = VaultDepositoryFacet.depositToVault.selector;
        s[6] = VaultDepositoryFacet.disownUntracked.selector;
        s[7] = VaultDepositoryFacet.freeHolding.selector;
        s[8] = VaultDepositoryFacet.pinVaultVersion.selector;
        s[9] = VaultDepositoryFacet.unpinVaultVersion.selector;
        s[10] = VaultDepositoryFacet.untrackedHolding.selector;
        s[11] = VaultDepositoryFacet.vaultBannedSource.selector;
        s[12] = VaultDepositoryFacet.withdrawFromVault.selector;
        s[13] = VaultDepositoryFacet.withdrawableNow.selector;
        s[14] = VaultDepositoryFacet.getDepositoryHolding.selector;
        s[15] = VaultDepositoryFacet.getDepositoryAssets.selector;
        s[16] = VaultDepositoryFacet.getVaultOwner.selector;
        // Payout rule §4.4 — "and withdraw", the last item of a batch.
        s[17] = VaultDepositoryFacet.withdrawCredited.selector;
        // The one booking of an NFT its owner sent to its own vault.
        s[18] = VaultDepositoryFacet.creditNftArrival.selector;
        // A listed lot its token would not return when the listing ended.
        s[19] = VaultDepositoryFacet.bringBackListedLot.selector;
        s[20] = VaultDepositoryFacet.listedLotAway.selector;
        // The one step that brings such a lot home; the Diamond's own.
        s[21] = VaultDepositoryFacet.bringListedLotHome.selector;
    }

    /// @dev Selectors for `OfferBookFacet` (#3242) — the offer book's entry step and its bounds.
    function _getOfferBookSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](8);
        s[6] = OfferBookFacet.getOfferReadyAt.selector;
        s[7] = OfferBookFacet.getSlotReadyAt.selector;
        s[0] = OfferBookFacet.openOfferOnBook.selector;
        s[1] = OfferBookFacet.requireOfferValueAdmitted.selector;
        s[2] = OfferBookFacet.getOfferBookBounds.selector;
        s[3] = OfferBookFacet.getMinOfferAmount.selector;
        s[4] = OfferBookFacet.requireOfferHolder.selector;
        // #3851 stage 1 — the one writer of a new offer record.
        s[5] = OfferBookFacet.recordOffer.selector;
    }

    /// @dev Selectors for `SaleFloorFacet` (#3359) — the forced-sale floor
    ///      rule and its settings.
    function _getSaleFloorSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = SaleFloorFacet.saleFloorBps.selector;
        s[1] = SaleFloorFacet.setSaleFloorConfig.selector;
        s[2] = SaleFloorFacet.getSaleFloorConfig.selector;
        s[3] = SaleFloorFacet.swapFloorBps.selector;
        s[4] = SaleFloorFacet.basketLegFloorBps.selector;
    }

    /// @dev Selectors for `LoanFiguresFacet` — the settings of the loan figures, checked as one set.
    function _getLoanFiguresSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](9);
        s[0] = LoanFiguresFacet.setTierLtvParams.selector;
        s[1] = LoanFiguresFacet.getTierLtvParams.selector;
        s[2] = LoanFiguresFacet.setTierMaxInitLtvBps.selector;
        s[3] = LoanFiguresFacet.setTierLiquidationLtvBps.selector;
        s[4] = LoanFiguresFacet.getTierLiquidationLtvBps.selector;
        s[5] = LoanFiguresFacet.setCapLimits.selector;
        s[6] = LoanFiguresFacet.setClosingFigures.selector;
        s[7] = LoanFiguresFacet.setLendingLimit.selector;
        s[8] = LoanFiguresFacet.getLoanFigureSettings.selector;
    }

    /// @dev Selectors for `LiquidationFormFacet` — the one decision of what a liquidation does to a loan, and the one booking of a part sale.
    function _getLiquidationFormSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = LiquidationFormFacet.liquidationForm.selector;
        s[1] = LiquidationFormFacet.bookPartSale.selector;
    }

    /// @dev Selectors for `PriceRecordFacet` — the hourly price checkpoints and
    ///      the day record (PRC-664, PRC-665).
    function _getPriceRecordSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](11);
        s[0] = PriceRecordFacet.checkpointHourlyPrices.selector;
        s[1] = PriceRecordFacet.getHourlyPriceCheckpoint.selector;
        s[2] = PriceRecordFacet.getHourlyPriceCheckpointVersion.selector;
        s[3] = PriceRecordFacet.priceSwing.selector;
        s[4] = PriceRecordFacet.getRunningPriceDay.selector;
        s[5] = PriceRecordFacet.getFinishedPriceDays.selector;
        s[6] = PriceRecordFacet.setPriceSwingSteps.selector;
        s[7] = PriceRecordFacet.getPriceSwingSteps.selector;
        s[8] = PriceRecordFacet.fillPriceDay.selector;
        s[9] = PriceRecordFacet.widenPriceDay.selector;
        s[10] = PriceRecordFacet.getFilledPriceDay.selector;
    }

    /// @dev Selectors for `VaultOutflowFacet` (#3205 part 2) — the one vault
    ///      outflow policy host, reached only by self-call.
    function _getVaultOutflowSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](10);
        s[0] = VaultOutflowFacet.vaultOutflow.selector;
        s[1] = VaultOutflowFacet.vaultGrant.selector;
        s[2] = VaultOutflowFacet.vaultCloseGrant.selector;

        // The compact Owner-class entry (same policy, six scalars).
        s[3] = VaultOutflowFacet.vaultOutflowToOwner.selector;
        // The scalar entry every typed helper but the matched leg uses.
        s[4] = VaultOutflowFacet.vaultOutflowArgs.selector;
        // The compact Diamond-transient ERC-20 entry (forced sales, pulls).
        s[5] = VaultOutflowFacet.vaultOutflowToDiamondERC20.selector;
        // #4211 — the holder-step guard's read.
        s[6] = VaultOutflowFacet.holderStepBlocker.selector;
        // The rule mark: every payment to a wallet asked the withdrawal limit.
        s[7] = VaultOutflowFacet.withdrawalLimitRule.selector;
        // A sold lot that left through its listing's own locker, booked once.
        s[8] = VaultOutflowFacet.vaultBookListedLot.selector;
        s[9] = VaultOutflowFacet.holderStepBlockerFor.selector;
    }

    function _getClaimSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](12);
        s[0] = ClaimFacet.claimAsLender.selector;
        s[1] = ClaimFacet.claimAsBorrower.selector;
        s[2] = ClaimFacet.claimAsLenderWithRetry.selector;
        // #3629 — the mid-loan claims of held payments.
        s[3] = ClaimFacet.claimHeldForLender.selector;
        s[4] = ClaimFacet.claimHeldForBorrower.selector;
        // #4736 — a side's collection run by another, into the holder's vault.
        s[5] = ClaimFacet.setClaimRunEnabled.selector;
        s[6] = ClaimFacet.claimRunEnabled.selector;
        s[7] = ClaimFacet.setClaimRunConsent.selector;
        s[8] = ClaimFacet.getClaimRunConsent.selector;
        s[9] = ClaimFacet.runClaim.selector;
        // #4973 — the collection a holder's manager signed.
        s[10] = ClaimFacet.runSignedClaim.selector;
        // The lender position's close once its last part is out. Self-only.
        s[11] = ClaimFacet.closeLenderSideIfDone.selector;
    }

    /// @dev The claim reads, split off ClaimFacet along its read / write seam.
    function _getClaimViewSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](8);
        s[0] = ClaimViewFacet.getClaimableAmount.selector;
        s[1] = ClaimViewFacet.getClaimable.selector;
        s[2] = ClaimViewFacet.getFallbackSnapshot.selector;
        s[3] = ClaimViewFacet.getBorrowerSurplusClaim.selector;
        s[4] = ClaimViewFacet.getOwedAtDefault.selector; // #2374
        s[5] = ClaimViewFacet.getOwedAtInternalMatch.selector; // #2427
        // #3340 — the party a side's frozen payout was recorded for.
        s[6] = ClaimViewFacet.getFrozenClaimant.selector;
        // #3183 — what is held for the lender position, and for whom.
        s[7] = ClaimViewFacet.getHeldForLender.selector;
    }

    function _getAddCollateralSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = AddCollateralFacet.addCollateral.selector;
        s[1] = AddCollateralFacet.addCollateralFromVault.selector; // #4211
        s[2] = AddCollateralFacet.addBasketCollateral.selector;
        s[3] = AddCollateralFacet.addBasketCollateralFromVault.selector;
        s[4] = AddCollateralFacet.addCollateralFromVaultFor.selector; // #4973
    }

    function _getTreasurySelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](55);
        s[0] = TreasuryFacet.claimTreasuryFees.selector;
        s[1] = TreasuryFacet.getTreasuryBalance.selector;
        s[2] = TreasuryFacet.mintVPFI.selector;
        s[3] = TreasuryFacet.convertTreasuryAsset.selector;
        // T-087 Sub 3.A — buyback remittance + admin + reads.
        s[4] = TreasuryFacet.remitBuyback.selector;
        s[5] = TreasuryFacet.absorbRemittance.selector;
        s[6] = TreasuryFacet.creditBuybackBudget.selector;
        s[7] = TreasuryFacet.setBuybackAllowedToken.selector;
        s[8] = TreasuryFacet.setBuybackNoConvert.selector;
        s[9] = TreasuryFacet.setBuybackDestToken.selector;
        s[10] = TreasuryFacet.setBuybackRemittanceReceiver.selector;
        s[11] = TreasuryFacet.setCrossChainMessenger.selector;
        s[12] = TreasuryFacet.getBuybackBudget.selector;
        s[13] = TreasuryFacet.getBaseBuybackBudget.selector;
        s[14] = TreasuryFacet.getBuybackDestToken.selector;
        s[15] = TreasuryFacet.isBuybackAllowedToken.selector;
        s[16] = TreasuryFacet.isBuybackNoConvert.selector;
        s[17] = TreasuryFacet.getCrossChainMessenger.selector;
        s[18] = TreasuryFacet.getBuybackRemittanceReceiver.selector;
        // T-087 Sub 3.B — buyback intent ledger.
        s[19] = TreasuryFacet.commitBuybackIntent.selector;
        s[20] = TreasuryFacet.expireBuybackIntent.selector;
        s[21] = TreasuryFacet.getBuybackOrder.selector;
        s[22] = TreasuryFacet.getOrderHashKind.selector;
        // #687-C: getStakingPoolBuybackBudget removed; slot 23 reused by the
        // former tail entry (was s[56]) to keep this array hole-free.
        s[23] = TreasuryFacet.getKeeperRewardTwapMaxAgeSec.selector;
        s[24] = TreasuryFacet.setBuybackMaxTranche.selector;
        s[25] = TreasuryFacet.getBuybackMaxTranche.selector;
        // T-087 Sub 3.C — validated buyback commit + TWAP config.
        s[26] = TreasuryFacet.commitBuybackIntentValidated.selector;
        s[27] = TreasuryFacet.canonicalBuybackExtension.selector;
        s[28] = TreasuryFacet.setBuybackTwapMaxWindowSec.selector;
        s[29] = TreasuryFacet.getBuybackTwapMaxWindowSec.selector;
        s[30] = TreasuryFacet.isBuybackValidated.selector;
        s[31] = TreasuryFacet.getBuybackConsumedSoFar.selector;
        // T-087 Sub 3 add-on #472 — priority router config.
        s[32] = TreasuryFacet.setRewardEmissionsTopUpTarget.selector;
        s[33] = TreasuryFacet.getRewardEmissionsTopUpTarget.selector;
        s[34] = TreasuryFacet.getRewardEmissionsBudget.selector;
        s[35] = TreasuryFacet.setKeeperRewardTopUpTarget.selector;
        s[36] = TreasuryFacet.getKeeperRewardTopUpTarget.selector;
        s[37] = TreasuryFacet.getKeeperRewardBudget.selector;
        // T-087 Sub 3 add-on #474 — keeper VPFI rewards config.
        s[38] = TreasuryFacet.setKeeperRewardMultBps.selector;
        s[39] = TreasuryFacet.getKeeperRewardMultBps.selector;
        s[40] = TreasuryFacet.setKeeperRewardCashOutSpreadBps.selector;
        s[41] = TreasuryFacet.getKeeperRewardCashOutSpreadBps.selector;
        s[42] = TreasuryFacet.setKeeperRewardEnabled.selector;
        s[43] = TreasuryFacet.getKeeperRewardEnabled.selector;
        s[44] = TreasuryFacet.setKeeperRewardTwapMaxAgeSec.selector;
        s[45] = TreasuryFacet.getBuybackTopUpHeadroom.selector; // #908
        s[46] = TreasuryFacet.setTreasuryConvertMaxTranche.selector; // #3414
        s[47] = TreasuryFacet.getTreasuryConvertMaxTranche.selector; // #3414
        s[48] = TreasuryFacet.setKeeperRewardMaxTipWei.selector; // #4350
        s[49] = TreasuryFacet.getKeeperRewardMaxTipWei.selector; // #4350
        s[50] = TreasuryFacet.setKeeperRewardMaxPerCallVpfi.selector; // #4350
        s[51] = TreasuryFacet.getKeeperRewardMaxPerCallVpfi.selector; // #4350
        // #687-C: former s[56] getKeeperRewardTwapMaxAgeSec relocated to s[23].
        s[52] = TreasuryFacet.setTreasuryConvertTargets.selector;
        s[53] = TreasuryFacet.setTreasuryConvertThresholds.selector;
        s[54] = TreasuryFacet.getTreasuryConvertConfig.selector;
    }

    function _getPayrollSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](8);
        s[0] = PayrollFacet.createPayrollStream.selector;
        s[1] = PayrollFacet.fundPayrollStream.selector;
        s[2] = PayrollFacet.setPayrollRate.selector;
        s[3] = PayrollFacet.setPayrollStreamPaused.selector;
        s[4] = PayrollFacet.withdrawSalary.selector;
        s[5] = PayrollFacet.getPayrollStream.selector;
        s[6] = PayrollFacet.getWithdrawableSalary.selector;
        s[7] = PayrollFacet.getPayrollStreamCount.selector;
    }

    function _getEarlyWithdrawalSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        // #1810 / #3412 — the one listing entry: quote-bound (adverse-drift
        // check against the reviewed quote) and deadline-bound. The unbound
        // variant was retired with #3412. The settlement moved to
        // EarlyWithdrawalSettleFacet in #3902.
        s[0] = EarlyWithdrawalFacet.createLoanSaleOffer.selector;
    }

    /// @dev The in-place extension's charge (the interest routing, the
    ///      reserve draw and the added initiation fee), split off
    ///      {AutoLifecycleFacet} for EIP-170 room. Diamond-internal: only
    ///      `extendLoanInPlace` self-calls it.
    function _getAutoExtendChargeSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = AutoExtendChargeFacet.chargeExtension.selector;
        s[1] = AutoExtendChargeFacet.requireExtensionFunded.selector;
    }

    /// @dev #4132 - the rate auction's borrower and bidder entries, the
    ///      settings, the views and the previews.
    function _getRateAuctionSelectors() internal pure returns (bytes4[] memory s) {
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

    /// @dev #4132 - the rate auction's steps anyone may call.
    /// @dev Selectors for `GraceSaleFacet` (#3334) - the grace-period sale of
    ///      collateral on the limit-order route, its fill rule and amount answers.
    function _getGraceSaleSelectors() internal pure returns (bytes4[] memory s) {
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

    /// @dev Selectors for `LastSaleFacet` (#3640) - the last sale of a loan
    ///      whose price source ended.
    function _getLastSaleSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = LastSaleFacet.startLastSale.selector;
        s[1] = LastSaleFacet.buyAtLastSale.selector;
        s[2] = LastSaleFacet.recordLastResortInKind.selector;
    }

    /// @dev Selectors for `ClaimPartsFacet` - a loan side's money: what is held for the borrower side, and either side's claim paid part by part.
    function _getClaimPartsSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](6);
        s[0] = ClaimPartsFacet.holdBorrowerShare.selector;
        s[1] = ClaimPartsFacet.moveBorrowerShare.selector;
        s[2] = ClaimPartsFacet.payHeldBorrowerShares.selector;
        s[3] = ClaimPartsFacet.payClaimParts.selector;
        s[4] = ClaimPartsFacet.payClaimPart.selector;
        s[5] = ClaimPartsFacet.getClaimParts.selector;
    }

    /// @dev Selectors for `LastSaleViewFacet` - every question about a loan's last resort (#3640).
    function _getLastSaleViewSelectors() internal pure returns (bytes4[] memory s) {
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

    /// @dev Selectors for `SafetyStepFacet` (#4973) - the repayment, top-up
    ///      and claim a holder signs and anyone sends.
    function _getSafetyStepSelectors() internal pure returns (bytes4[] memory s) {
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

    /// @dev Selectors for `LoanTermsFacet` - the one step that gives an open loan new terms (#4192).
    function _getLoanTermsSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        s[0] = LoanTermsFacet.changeTerms.selector;
    }

    /// @dev Selectors for `LoanChangeFacet` - a change of an open loan's terms both sides agree to (#4192).
    function _getLoanChangeSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](6);
        s[0] = LoanChangeFacet.agreeLoanChange.selector;
        s[1] = LoanChangeFacet.runLoanChange.selector;
        s[2] = LoanChangeFacet.withdrawLoanChange.selector;
        s[3] = LoanChangeFacet.getLoanChange.selector;
        s[4] = LoanChangeFacet.previewLoanChange.selector;
        s[5] = LoanChangeFacet.requireLoanChangeAllowed.selector;
    }

    /// @dev Selectors for `GraceNftSaleFacet` (#3334): buying an overdue loan's
    ///      NFT at the Diamond, the sale's read and its switch.
    function _getGraceNftSaleSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = GraceNftSaleFacet.buyAtNftSale.selector;
        s[1] = GraceNftSaleFacet.nftSale.selector;
        s[2] = GraceNftSaleFacet.nftSalePrice.selector;
        s[3] = GraceNftSaleFacet.setNftSaleEnabled.selector;
        s[4] = GraceNftSaleFacet.nftSaleEnabled.selector;
    }

    /// @dev Selectors for `GraceSaleQuoteFacet` (#3334) - the grace-period
    ///      sale's reads: the order's amounts, the price now, the default
    ///      route and the sizing of an order by anyone.
    function _getGraceSaleQuoteSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](6);
        s[0] = GraceSaleQuoteFacet.getTakingAmount.selector;
        s[1] = GraceSaleQuoteFacet.getMakingAmount.selector;
        s[2] = GraceSaleQuoteFacet.getGraceSale.selector;
        s[3] = GraceSaleQuoteFacet.graceSalePriceNow.selector;
        s[4] = GraceSaleQuoteFacet.graceSaleRouteNow.selector;
        s[5] = GraceSaleQuoteFacet.planGraceSaleByAnyone.selector;
    }

    /// @dev Selectors for `SharedTopUpFacet` (#4534) - the shared top-up:
    ///      the owner's setting, the switch, the reads and the walk's step.
    function _getSharedTopUpSelectors() internal pure returns (bytes4[] memory s) {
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

    /// @dev Selectors for `ReserveRefillFacet` (#4534 step 3b) - the owner's
    ///      refill rule, the switch and the walk's refill step.
    function _getReserveRefillSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = ReserveRefillFacet.setRefillRule.selector;
        s[1] = ReserveRefillFacet.setReserveRefillEnabled.selector;
        s[2] = ReserveRefillFacet.reserveRefillEnabled.selector;
        s[3] = ReserveRefillFacet.refillStep.selector;
        s[4] = ReserveRefillFacet.refillApply.selector;
    }

    function _getRateAuctionSettleSelectors() internal pure returns (bytes4[] memory s) {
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

    /// @dev #3902 — the listed sale's settlement, split off
    ///      {EarlyWithdrawalFacet} (EIP-170 room).
    function _getEarlyWithdrawalSettleSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        // The completion the accept drives (skips the outer nonReentrant
        // guard). The only completion: #3790 K2 removed the external one.
        s[0] = EarlyWithdrawalSettleFacet.completeLoanSaleInternal.selector;
    }

    /// @dev #1780 — the direct lender-exit route's own facet. It carries the
    ///      whole Option-1 body, which is why the split bought the listed route
    ///      its EIP-170 headroom back. #1922 (#1503 item 6) bound the sale to
    ///      the seller's reviewed quote; #3412 made that the only entry.
    function _getEarlyWithdrawalDirectSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](4);
        s[0] = EarlyWithdrawalDirectFacet.sellLoanViaBuyOffer.selector;
        // #3761 — the sale's admission as a preview and its revert form.
        s[1] = EarlyWithdrawalDirectFacet.previewDirectSale.selector;
        s[2] = EarlyWithdrawalDirectFacet.requireDirectSaleAdmissible.selector;
        // #3760 — the cash-out door's Diamond-internal direct-sale fill.
        s[3] = EarlyWithdrawalDirectFacet.sellLoanViaBuyOfferFor.selector;
    }

    function _getPartialWithdrawalSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = PartialWithdrawalFacet.partialWithdrawCollateral.selector;
        s[1] = PartialWithdrawalFacet.calculateMaxWithdrawable.selector;
        s[2] = PartialWithdrawalFacet.withdrawBasketCollateral.selector;
    }

    function _getPrecloseSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = PrecloseFacet.precloseDirect.selector;
        s[1] = PrecloseFacet.transferObligationViaOffer.selector;
    }

    /// @dev #3410 — the offset route, split out of PrecloseFacet.
    function _getPrecloseOffsetSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = PrecloseOffsetFacet.offsetWithNewOffer.selector;
        // Cross-facet entry consumed by `OfferFacet._acceptOffer`'s
        // auto-link block when a third party accepts an offset offer.
        // Same `address(this)`-only gate as `acceptOfferInternal`. The
        // external `completeOffset` recovery entry was retired (K1).
        s[1] = PrecloseOffsetFacet.completeOffsetInternal.selector;
    }

    /// @dev T-086 step 5 — `PrepayListingFacet` selectors. Hosts the
    ///      executor↔diamond trust boundary for Seaport prepay
    ///      collateral sales: the bundled view the executor reads,
    ///      the privileged finalization callback (msg.sender ==
    ///      collateralListingExecutor gate), and the admin setter +
    ///      read-side for the executor address.
    function _getPrepayListingSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](11);
        // #3334 — the Diamond-only settlement of a purchase at the Diamond.
        s[10] = PrepayListingFacet.settleNftPurchase.selector;
        s[0] = PrepayListingFacet.getPrepayContext.selector;
        s[1] = PrepayListingFacet.executorFinalizePrepaySale.selector;
        s[2] = PrepayListingFacet.setCollateralListingExecutor.selector;
        s[3] = PrepayListingFacet.getCollateralListingExecutor.selector;
        // T-086 Round-8 (#358) §19.7 — 3 offer-keyed executor→diamond
        // callbacks. Gated by `msg.sender ==
        // s.offerPrepayListingExecutor[offerId]` inside the facet body.
        s[4] = PrepayListingFacet.markOfferConsumedBySale.selector;
        s[5] = PrepayListingFacet.recordOfferSaleProceeds.selector;
        s[6] = PrepayListingFacet.requireOfferListingLive.selector;
        // #3205 part 2 — the fill's just-in-time ERC-721 grant hooks, called
        // by the listing executor's authorizeOrder / validateOrder.
        s[7] = PrepayListingFacet.executorOpenListingGrant.selector;
        s[8] = PrepayListingFacet.executorCloseListingGrant.selector;
        s[9] = PrepayListingFacet.isOfferListingLive.selector;
    }

    /// @dev T-086 step 6 — `NFTPrepayListingFacet` selectors. Hosts the
    ///      borrower-facing post / update / cancel / cancelExpired
    ///      entry points for the FIXED-PRICE Seaport prepay listing
    ///      flow, plus three view helpers (`getPrepayListingOrderHash`,
    ///      `getPrepayListingBufferBps`, `getPrepayListingEnabled`)
    ///      read by the frontend + indexer when rendering listing
    ///      status.
    ///      Round-5 Block B (#309) — the Dutch entry points live on
    ///      a sibling facet ({NFTPrepayDutchListingFacet}, see
    ///      {_getNFTPrepayDutchListingSelectors}) to keep this
    ///      facet's bytecode within solc's jump-table reservation
    ///      budget.
    function _getNFTPrepayListingSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](14);
        s[0] = NFTPrepayListingFacet.postPrepayListing.selector;
        s[1] = NFTPrepayListingFacet.updatePrepayListing.selector;
        s[2] = NFTPrepayListingFacet.cancelPrepayListing.selector;
        s[3] = NFTPrepayListingFacet.cancelExpiredPrepayListing.selector;
        // #1144 (S10 Invariant B) — permissionless loan-keyed prepay-sale
        // sanctions sync (register flagged consideration recipients + cancel).
        s[9] = NFTPrepayListingFacet.syncPrepaySaleListing.selector;
        s[4] = NFTPrepayListingFacet.getPrepayListingOrderHash.selector;
        s[5] = NFTPrepayListingFacet.getPrepayListingBufferBps.selector;
        // Round-3 fix on PR #308 — Codex P2: frontend needs to read the
        // master kill-switch to render the action surface as
        // "unavailable on this chain" instead of a form that reverts at
        // submit with `PrepayListingDisabled`.
        s[6] = NFTPrepayListingFacet.getPrepayListingEnabled.selector;
        // T-086 Round-7 (#355) — borrower-only clear of the auto-list
        // opt-out flag, counter-action to the sticky flag set by
        // `cancelPrepayListing` during the grace window (§18.7).
        s[7] = NFTPrepayListingFacet.clearAutoListOptOut.selector;
        // T-086 Round-7 follow-up (Codex round-13 P2 #3) — production
        // getter for the auto-list opt-out flag, so the indexer / UI
        // can render the live state without optimistic-retry against
        // the auto-list reverts.
        s[8] = NFTPrepayListingFacet.getPrepayListingAutoListOptedOut.selector;
        // #2984 — the sync's own party set, read by the keeper's backstop.
        s[10] = NFTPrepayListingFacet.prepaySaleListingParties.selector;
        // #3182 — the holder's own opt-out; #3185 — the two settings' reads.
        s[11] = NFTPrepayListingFacet.optOutOfAutoList.selector;
        s[12] = NFTPrepayListingFacet.getPrepayListingDutchGraceMargin.selector;
        s[13] = NFTPrepayListingFacet.getPrepayListingAutoListConduit.selector;
    }

    /// @dev T-086 Round-5 Block B (#309) — `NFTPrepayDutchListingFacet`
    ///      selectors. Dutch-decay entry points sharing
    ///      {LibVaipakam} storage + the same recorder interface as
    ///      {NFTPrepayListingFacet}. The split is bytecode-budget
    ///      driven (see facet natspec); the indexer + dapp see the
    ///      same canonical `PrepayListingPosted` /
    ///      `PrepayListingUpdated` event-topic hashes regardless of
    ///      which facet emitted.
    function _getNFTPrepayDutchListingSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = NFTPrepayDutchListingFacet.postPrepayDutchListing.selector;
        s[1] = NFTPrepayDutchListingFacet.updatePrepayDutchListing.selector;
    }

    /// @dev T-086 Round-6 / Block D (#345) — `NFTPrepayListingAtomicFacet`
    ///      selector. ONE external entry point: `matchOpenSeaOffer`,
    ///      the atomic match-rotation flow that closes the v1
    ///      English-mode race window §15.3 deliberately accepted.
    ///      Shares LibVaipakam storage with the two sibling listing
    ///      facets; emits its own `PrepayListingMatched` event
    ///      (distinct from `PrepayListingPosted` / `PrepayListingUpdated`)
    ///      per the Round-6 design doc §17.7.
    function _getNFTPrepayListingAtomicSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        s[0] = NFTPrepayListingAtomicFacet.matchOpenSeaOffer.selector;
    }

    /// @dev T-086 Round-7 (#355) — `NFTPrepayAutoListFacet` selectors.
    ///      Single permissionless entry point
    ///      `autoListAtFloorOnGrace(uint256 loanId)`; the
    ///      `clearAutoListOptOut` borrower-side counter-action lives
    ///      on `NFTPrepayListingFacet` alongside `cancelPrepayListing`
    ///      (the cancel path is where the opt-out flag gets set).
    function _getNFTPrepayAutoListSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = NFTPrepayAutoListFacet.autoListAtFloorOnGrace.selector;
        // Diamond only: the order half, so a sale starts without one.
        s[1] = NFTPrepayAutoListFacet.postNftSaleOrder.selector;
    }

    function _getRefinanceSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](4);
        // T-092-H (#549) — atomic accept-and-refinance internal entries.
        // Cut here so the diamond fallback routes the cross-facet calls
        // from OfferAcceptFacet / OfferMatchFacet into RefinanceFacet.
        // #2349 — one entry per route (lender accept vs matcher fill), so
        // the route is stated rather than inferred from msg.sender.
        // #3042 — these are the ONLY completions: the standalone
        // `refinanceLoan` is retired, so every refinance settles in the
        // transaction that accepts its offer.
        s[0] = RefinanceFacet.refinanceLoanFromAccept.selector;
        s[1] = RefinanceFacet.refinanceLoanFromMatch.selector;
        // #2407 — the loan → refinance-request record's view.
        s[2] = RefinanceFacet.getRefinanceRequest.selector;
        s[3] = RefinanceFacet.checkRefinanceRequest.selector;
    }

    function _getVpfiTokenSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](10);
        s[0] = VPFITokenFacet.setVPFIToken.selector;
        s[1] = VPFITokenFacet.getVPFIToken.selector;
        s[2] = VPFITokenFacet.getVPFITotalSupply.selector;
        s[3] = VPFITokenFacet.getVPFICap.selector;
        s[4] = VPFITokenFacet.getVPFICapHeadroom.selector;
        s[5] = VPFITokenFacet.getVPFIMinter.selector;
        s[6] = VPFITokenFacet.getVPFIBalanceOf.selector;
        s[7] = VPFITokenFacet.setCanonicalVPFIChain.selector;
        s[8] = VPFITokenFacet.isCanonicalVpfiChain.selector;
        s[9] = VPFITokenFacet.getVPFISnapshot.selector;
    }

    function _getVpfiDiscountSelectors() internal pure returns (bytes4[] memory s) {
        // No sale of VPFI (#687-A) and no price of it: the lender's discount
        // lowers the fee in the asset the fee is taken in.
        s = new bytes4[](12);
        s[0] = VPFIDiscountFacet.depositVPFIToVault.selector;
        s[1] = VPFIDiscountFacet.setVPFIDiscountConsent.selector;
        s[2] = VPFIDiscountFacet.getVPFIDiscountConsent.selector;
        s[3] = VPFIDiscountFacet.getVPFIDiscountTier.selector;
        s[4] = VPFIDiscountFacet.withdrawVPFIFromVault.selector;
        s[5] = VPFIDiscountFacet.depositVPFIToVaultWithPermit.selector;
        s[6] = VPFIDiscountFacet.getEffectiveDiscount.selector;
        s[7] = VPFIDiscountFacet.pokeMyTier.selector;
        s[8] = VPFIDiscountFacet.getTrackedVPFIBalance.selector;
        s[9] = VPFIDiscountFacet.getTrackedVPFIDiscountTier.selector;
        s[10] = VPFIDiscountFacet.resolveLenderYieldFeeFor.selector;
        s[11] = VPFIDiscountFacet.getTwaConfig.selector;
    }

    // #687-B: _getStakingRewardsSelectors removed with the 5% VPFI staking yield.

    function _getInteractionRewardsSelectors() internal pure returns (bytes4[] memory s) {
        // #1306 follow-up — the read-only view/getter selectors (incl. the
        // RL-3 reads getRewardEntryExpiry + getUserRewardEntryIds) moved to
        // {InteractionRewardsLensFacet} (see _getInteractionRewardsLensSelectors).
        // This facet keeps the mutating claim/sweep/admin surface + the
        // diamond-internal reward-lifecycle hooks.
        // #1351 slice 2c — the two CLAIM entry points moved to
        // {RewardClaimFacet} (EIP-170: the ShareOfPool day walk inlines ~5.8 KB
        // and this facet had 481 B of headroom).
        s = new bytes4[](11); // #2489 r16 +compactRewardEntryIndex
        s[0] = InteractionRewardsFacet.setInteractionLaunchTimestamp.selector;
        s[1] = InteractionRewardsFacet.setInteractionCapVpfiPerEth.selector;
        s[2] = InteractionRewardsFacet.sweepForfeitedInteractionRewards.selector;
        // #969 / S5 — diamond-internal reward-lifecycle hooks for PrecloseFacet.
        s[3] = InteractionRewardsFacet.precloseRewardClose.selector;
        s[4] = InteractionRewardsFacet.precloseRewardTransferObligation.selector;
        // #1067 / S13 Part 2 — diamond-internal terminal reward-close hooks
        // (self-only; fired best-effort by the terminal facets).
        s[5] = InteractionRewardsFacet.liquidationRewardClose.selector;
        s[6] = InteractionRewardsFacet.terminalRewardClose.selector;
        s[7] = InteractionRewardsFacet.transferLenderRewardEntry.selector;
        s[8] = InteractionRewardsFacet.reanchorRewardEntriesInternal.selector; // #2489 r13: closeLoan's re-anchor host (self-call)
        s[9] = InteractionRewardsFacet.repointRewardEntryInternal.selector; // #2489 r15: the consolidation repoint host (self-call)
        s[10] = InteractionRewardsFacet.compactRewardEntryIndex.selector; // #2489 r17: the permissionless settled-entry retirement
    }

    /// @dev #1306 follow-up — read-only view/getter surface split off
    ///      {InteractionRewardsFacet} into {InteractionRewardsLensFacet} for
    ///      EIP-170 headroom. These selectors route to the lens facet.
    ///
    ///      The COUNT is deliberately not written down here, or anywhere.
    ///      It read "14" against an array of 17 — stale from two prior
    ///      additions — and the same "14" had also settled into two other
    ///      comments (this file's cut block below, and
    ///      `RefreshAllFacetsInPlace.s.sol`'s re-point note). A first attempt
    ///      at this fix updated the number and asserted it was "stated once,
    ///      here" — false. A second attempt removed it from three sites and
    ///      said that was all of them — also false; `HelperTest.sol`'s
    ///      matching helper carried a fourth. The number has now been wrong
    ///      or under-swept three times in one PR, which is the actual
    ///      lesson: nothing mechanical checks a prose count against an array
    ///      length, so the durable fix is to stop writing it. `s.length` is
    ///      the answer and it cannot go stale. If you find a count for this
    ///      facet anywhere, delete it rather than correct it.
    function _getInteractionRewardsLensSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](32); // #1787 +getRewardClaimWindow
        s[0] = InteractionRewardsLensFacet.getInteractionLaunchTimestamp.selector;
        s[1] = InteractionRewardsLensFacet.getInteractionCurrentDay.selector;
        s[2] = InteractionRewardsLensFacet.getInteractionAnnualRateBps.selector;
        s[3] = InteractionRewardsLensFacet.getInteractionHalfPoolForDay.selector;
        s[4] = InteractionRewardsLensFacet.getInteractionLastClaimedDay.selector;
        s[5] = InteractionRewardsLensFacet.getInteractionDayEntry.selector;
        s[6] = InteractionRewardsLensFacet.previewInteractionRewards.selector;
        s[7] = InteractionRewardsLensFacet.getInteractionPoolRemaining.selector;
        s[8] = InteractionRewardsLensFacet.getInteractionPoolPaidOut.selector;
        s[9] = InteractionRewardsLensFacet.getInteractionSnapshot.selector;
        s[10] = InteractionRewardsLensFacet.getInteractionClaimability.selector;
        s[11] = InteractionRewardsLensFacet.getInteractionCapVpfiPerEth.selector;
        s[12] = InteractionRewardsLensFacet.getInteractionCapVpfiPerEthRaw.selector;
        s[13] = InteractionRewardsLensFacet.getUserRewardEntries.selector;
        // RL-3 (#1305) — the read-only claim-horizon views.
        s[14] = InteractionRewardsLensFacet.getUserRewardEntryIds.selector;
        s[15] = InteractionRewardsLensFacet.getRewardEntryExpiry.selector;
        // #1222 M3 B2-d1 — the commitment keeper's entry-sequence walk.
        s[16] = InteractionRewardsLensFacet.getRewardEntriesRange.selector;
        // #1218 M5 — the recycling transparency series.
        s[17] = InteractionRewardsLensFacet.getRecycleDayMetrics.selector;
        s[18] = InteractionRewardsLensFacet.getRecycleBackingSnapshot.selector;
        s[19] = InteractionRewardsLensFacet.getRecycledCreditedPreLaunch.selector;
        // The three armed-need reads moved to RewardEpochViewFacet (A2-iii, EIP-170).
        // 3b-ii-A2 (#2305; Codex #2308 r5) — the reservations the settlements defer on.
        s[20] = InteractionRewardsLensFacet.getRewardReservations.selector;
        s[21] = InteractionRewardsLensFacet.getLoanSideRewardReserved.selector;
        // #1944 — the expiry sweep's transfer test, self-staticcalled (host split).
        s[22] = InteractionRewardsLensFacet.claimTransferable.selector;
        // #1566 sanctions slice — the forfeit rule's status and the stampable-entry page.
        s[23] = InteractionRewardsLensFacet.getRewardSanctionsStatus.selector;
        s[24] = InteractionRewardsLensFacet.getRewardSanctionsWindows.selector; // #1566 sanctions rule (owner 2026-10-14)
        s[25] = InteractionRewardsLensFacet.getSanctionsHeldReward.selector; // #1566 sanctions rule
        s[26] = InteractionRewardsLensFacet.getUserRewardEntryIdsPage.selector; // #2489 r5: the paged entry index
        s[27] = InteractionRewardsLensFacet.getUserLiveRewardEntryIdsPage.selector; // #2489 r14: the live entries of a page
        s[28] = InteractionRewardsLensFacet.getUserSoonestRewardExpiry.selector; // #2489 r16: the on-chain soonest deadline over a page
        s[29] = InteractionRewardsLensFacet.getRewardEntrySettlementProgress.selector; // #3012: an entry's settlement progress
        s[30] = InteractionRewardsLensFacet.getStagingRecordMark.selector; // #3012: a staging record's progress mark
        s[31] = InteractionRewardsLensFacet.getRewardClaimWindow.selector; // #1787: the next claim's window
    }

    /// @dev #1351 slice 2c — the CLAIM entry points, on their own facet for
    ///      EIP-170 room (the ShareOfPool day walk inlines ~5.8 KB).
    function _getRewardClaimFacetSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](5);
        s[0] = RewardClaimFacet.claimInteractionRewards.selector;
        s[1] = RewardClaimFacet.claimInteractionRewardsTo.selector;
        s[2] = RewardClaimFacet.simulateClaimInteractionRewards.selector; // A2-iii: preview by execution
        s[3] = RewardClaimFacet.settleSanctionedInteractionRewards.selector; // #1566 sanctions rule: the owner settlement
        s[4] = RewardClaimFacet.claimHeldInteractionRewards.selector; // #1566 (Codex #2489 r1): the held balance alone
    }

    /// @dev #1434 — the claim-horizon sweep. Its own facet because expiry now
    ///      settles through the ShareOfPool engine and neither existing host
    ///      had the headroom; the id-keyed read views stay on the lens facet.
    function _getRewardBroadcastSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](4);
        s[0] = RewardBroadcastFacet.broadcastGlobal.selector;
        s[1] = RewardBroadcastFacet.quoteBroadcastGlobal.selector;
        s[2] = RewardBroadcastFacet.broadcastGlobalTo.selector;
        s[3] = RewardBroadcastFacet.quoteBroadcastGlobalTo.selector;
    }

    function _getPerkSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](7);
        s[0] = PerkFacet.setPerkConfig.selector;
        s[1] = PerkFacet.purchasePerk.selector;
        s[2] = PerkFacet.consumePerkCredit.selector;
        s[3] = PerkFacet.getPerkConfig.selector;
        s[4] = PerkFacet.getPerkEntitlement.selector;
        s[5] = PerkFacet.getPerkSpendCumulative.selector;
        s[6] = PerkFacet.getPriorityRoutingStatus.selector; // #2559 Codex #2563 r6
    }

    function _getRewardHorizonSweepSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](5);
        s[0] = RewardHorizonSweepFacet.sweepExpiredInteractionRewards.selector;
        s[1] = RewardHorizonSweepFacet.retireZeroPricedRemainders.selector; // 3b-ii-B (B-6)
        s[2] = RewardHorizonSweepFacet.recordRewardSanctionsEvidence.selector; // #1566: the evidence host (the settlement's and _pay's self-call target)
        s[3] = RewardHorizonSweepFacet.rewardSanctionsDayForfeited.selector; // #1566: the window loop's host (the walks' self-staticcall)
        s[4] = RewardHorizonSweepFacet.rewardSanctionsLegacyWindowShare.selector; // #1566: the legacy split's window loop host
    }

    function _getRewardReporterSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](22);
        s[0] = RewardReporterFacet.closeDay.selector;
        // #1434 P2-w1 — V3 (kind-10) ingress + the mirror-side clock reads
        // + the era ground truth (#1632 r1).
        s[1] = RewardReporterFacet.onRewardBroadcastV3Received.selector;
        s[2] = RewardReporterFacet.getDayClockEra.selector;
        s[3] = RewardReporterFacet.getDayDeliberatelyZeroed.selector;
        s[4] = RewardReporterFacet.setBaseRewardDeployment.selector;
        s[5] = RewardReporterFacet.getBaseRewardDeployment.selector;
        s[6] = RewardReporterFacet.setRewardMessenger.selector;
        // T-068: `setLocalEid` removed — a chain's own identity is
        // `block.chainid`, no longer a settable endpoint id.
        s[7] = RewardReporterFacet.setBaseChainId.selector;
        s[8] = RewardReporterFacet.setIsCanonicalRewardChain.selector;
        s[9] = RewardReporterFacet.setRewardGraceSeconds.selector;
        s[10] = RewardReporterFacet.getLocalChainInterestNumeraire18.selector;
        s[11] = RewardReporterFacet.getChainReportSentAt.selector;
        s[12] = RewardReporterFacet.getRewardReporterConfig.selector;
        s[13] = RewardReporterFacet.getKnownGlobalInterestNumeraire18.selector;
        // Single-field getter for the protocol-console knob registry.
        s[14] = RewardReporterFacet.getRewardGraceSeconds.selector;
        // #1944 — per-mirror readback the M7 arming ceremony needs.
        s[15] = RewardReporterFacet.getBroadcastV2Applied.selector;
        // #1566 closure 3 — the resolved role. The two raw fields above
        // cannot distinguish Detached from Unconfigured.
        s[16] = RewardReporterFacet.getRewardRole.selector;
        // #2277 — the permissionless frontier catch-up and its view.
        s[17] = RewardReporterFacet.advanceInterestFrontiers.selector;
        s[18] = RewardReporterFacet.getInterestFrontiers.selector;
        // #917 — the one-way retirement and its record.
        s[19] = RewardReporterFacet.retireRewardChain.selector;
        s[20] = RewardReporterFacet.getRewardChainRetirement.selector;
        // #903 — the source chain the Base-to-mirror ingress enforces.
        s[21] = RewardReporterFacet.getRewardBaseSourceChainId.selector;
    }

    /// #1222 M3 B2-c — mirror→Base per-loan headroom commitment report.
    function _getRewardCommitmentSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](29);
        s[0] = RewardCommitmentFacet
            .reconcileCommitmentRemitEligibility
            .selector;
        // #1434 P2-w1 — the versioned lapse schedule + frozen day-clock
        // reads (hosted here for EIP-170 headroom; see the facet natspec).
        s[10] = RewardCommitmentFacet.setLapseSchedule.selector;
        s[11] = RewardCommitmentFacet.getCurrentLapseScheduleVersion.selector;
        s[12] = RewardCommitmentFacet.getLapseSchedule.selector;
        s[13] = RewardCommitmentFacet.getDayLapseClock.selector;
        s[14] = RewardCommitmentFacet.getDayZeroedForDest.selector;
        // #1434 P2-w3 — the compensation-quote surface: mirror accumulator
        // + dispatch, Base ingress + evidence views, resolved-zero read.
        s[15] = RewardCommitmentFacet.accumulateCompQuoteBatch.selector;
        s[16] = RewardCommitmentFacet.quoteZeroedDayCompensation.selector;
        s[17] = RewardCommitmentFacet.onCompQuoteReceived.selector;
        s[18] = RewardCommitmentFacet.getCompQuote.selector;
        s[19] = RewardCommitmentFacet.getCompQuoteAccum.selector;
        s[20] = RewardCommitmentFacet.getDayResolvedZero.selector;
        // #1636 r1 — the accumulation reset valve + the era-rotation
        // quote clear.
        s[21] = RewardCommitmentFacet.resetCompQuoteAccumulation.selector;
        s[22] = RewardCommitmentFacet.clearCompQuote.selector;
        // #1636 r2 — the fail-closed mirror-era registry.
        s[23] = RewardCommitmentFacet.setMirrorRewardDeployment.selector;
        s[24] = RewardCommitmentFacet.getMirrorRewardDeployment.selector;
        // #1434 P2-w4 — the lapse terminals + loss views.
        s[25] = RewardCommitmentFacet.lapseZeroedDay.selector;
        s[26] = RewardCommitmentFacet.lapseShortCompensatedDay.selector;
        s[27] = RewardCommitmentFacet.getLapsedDayLoss.selector;
        s[28] = RewardCommitmentFacet.getShortLapseDeadline.selector;
        s[1] = RewardCommitmentFacet.getChainDayCommitments.selector;
        s[2] = RewardCommitmentFacet.isChainDayCommitmentsComplete.selector;
        // #1222 M3 B2-d1 — mirror commitment-report surface.
        s[3] = RewardCommitmentFacet.submitCommitmentBatch.selector;
        s[4] = RewardCommitmentFacet.sendCommitmentReport.selector;
        s[5] = RewardCommitmentFacet.isDayCommitmentReady.selector;
        s[6] = RewardCommitmentFacet.resetCommitmentAccumulation.selector;
        s[7] = RewardCommitmentFacet.getCommitmentAccumulation.selector;
        s[8] = RewardCommitmentFacet.quoteCommitmentReportFee.selector;
        s[9] = RewardCommitmentFacet.isCommitmentReportSent.selector;
    }

    /// #1568 C2 Mode A — planned-surplus repatriation accounting core
    /// (authorization lifecycle + draw ledger; transport slice follows).
    function _getRepatriationSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](25);
        s[0] = RepatriationFacet.authorizeRepatriation.selector;
        s[1] = RepatriationFacet.onRepatriationReturnReceived.selector;
        s[2] = RepatriationFacet.onRepatriationCancelAck.selector;
        s[3] = RepatriationFacet.onRepatriationInstructionReceived.selector;
        s[4] = RepatriationFacet.setRepatriationEndpoints.selector;
        s[5] = RepatriationFacet.getRepatriationAuthorization.selector;
        s[6] = RepatriationFacet.getChainRepatriationDraw.selector;
        s[7] = RepatriationFacet.getRepatriationPosition.selector;
        // #1568 C2 transport slice — dispatch/execute/cancel surfaces.
        s[8] = RepatriationFacet.sendRepatriationInstruction.selector;
        s[9] = RepatriationFacet.requestRepatriationCancel.selector;
        s[10] = RepatriationFacet
            .onRepatriationCancelInstructionReceived
            .selector;
        s[11] = RepatriationFacet.executeRepatriation.selector;
        s[12] = RepatriationFacet.sendRepatriationCancelAck.selector;
        s[13] = RepatriationFacet.getRepatriationInstruction.selector;
        s[14] = RepatriationFacet.setRepatriationTokenAdminRegistry.selector;
        s[15] = RepatriationFacet.getRepatriationTokenAdminRegistry.selector;
        // #1434 P2-w5 — the Mode-B stranded return dispatch.
        s[16] = RepatriationFacet.sendStrandedReturn.selector;
        // #917 — a retired mirror's surplus return, its Base ingress, and
        // Base's per-source record.
        s[17] = RepatriationFacet.sendRetiredSurplusReturn.selector;
        s[18] = RepatriationFacet.onRetiredSurplusReturnReceived.selector;
        s[19] = RepatriationFacet.getChainRetiredSurplusReturned.selector;
        // #2376 — the untyped return leg (mirror send), its Base ingress,
        // and the two per-side records.
        s[20] = RepatriationFacet.sendUntypedRemainderReturn.selector;
        s[21] = RepatriationFacet.onUntypedRemainderReturnReceived.selector;
        s[22] = RepatriationFacet.getChainUntypedRemainderReturned.selector;
        s[23] = RepatriationFacet.getUntypedRemainderReturnedCumulative.selector;
        // #3360 part B — the keeper's return of a closed day's leftover.
        s[24] = RepatriationFacet.returnClosedDayRemainder.selector;
    }

    /// T-087 Sub 1.B — single-home accumulator facet (ring-buffer
    /// math + lifecycle bookkeeping). `syncTierRecord` (#1820, the one
    /// refresh entry `LibTierRecord` reaches) and `effectiveTierAndBps`
    /// are gated to `msg.sender == address(this)` so an EOA can never
    /// invoke them directly. See {VPFIDiscountAccumulatorFacet.sol} for
    /// the extraction rationale.
    function _getVpfiDiscountAccumulatorSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](7);
        s[0] = VPFIDiscountAccumulatorFacet.syncTierRecord.selector;
        s[1] = VPFIDiscountAccumulatorFacet.effectiveTierAndBps.selector;
        // T-087 Sub 2.A — projected tier-expiry view (off-chain
        // monitoring + Sub 2.B CCIP payload source + test inspection).
        s[2] = VPFIDiscountAccumulatorFacet.getTierExpirySec.selector;
        // #3459 — the rule-by-rule tier explanation (public read).
        s[3] = VPFIDiscountAccumulatorFacet.explainTier.selector;
        // #3562 — the lender entry standing: its one writer (internal), the
        // fee path's read (internal) and the app's view (public).
        s[4] = VPFIDiscountAccumulatorFacet.stampLenderEntry.selector;
        s[5] = VPFIDiscountAccumulatorFacet.lenderHoldDiscountBps.selector;
        s[6] = VPFIDiscountAccumulatorFacet.lenderHoldDiscountView.selector;
    }

    /// T-087 Sub 2.C — mirror-side tier-push receiver facet. Both
    /// selectors are gated to `msg.sender == s.rewardMessenger`; the
    /// `VaipakamRewardMessenger` contract forwards inbound
    /// `MSG_TYPE_TIER_UPDATED` / `MSG_TYPE_VERSION_BUMPED` here.
    function _getMirrorTierReceiverSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](4);
        s[0] = MirrorTierReceiverFacet.onTierUpdateReceived.selector;
        s[1] = MirrorTierReceiverFacet.onVersionBumpedReceived.selector;
        // Public read surface — off-chain monitoring + tests.
        s[2] = MirrorTierReceiverFacet.getUserTierCache.selector;
        s[3] = MirrorTierReceiverFacet.getCurrentTierTableVersion.selector;
    }

    /// T-087 Sub 2.D — protocol-funded mirror broadcast orchestrator.
    /// `protocolBroadcastTierUpdate` and `flushTierPushes` are gated to
    /// `msg.sender == address(this)`; the accumulator's refresh and the
    /// reentrancy guard's release reach them via the diamond's fallback.
    function _getProtocolBroadcastSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](11);
        s[0] = ProtocolBroadcastFacet.protocolBroadcastTierUpdate.selector;
        s[1] = ProtocolBroadcastFacet.topUpBroadcastBudget.selector;
        s[2] = ProtocolBroadcastFacet.withdrawBudget.selector;
        s[3] = ProtocolBroadcastFacet.getProtocolBroadcastBudget.selector;
        s[4] = ProtocolBroadcastFacet.getUserTierPushNonce.selector;
        s[5] = ProtocolBroadcastFacet.deliverTierPush.selector;
        s[6] = ProtocolBroadcastFacet.getTierPushStatus.selector;
        // #1277: getTierPushSpacingSec / setTierPushSpacingSec removed with
        // the spacing window (the budget pays only lowers, never a raise).
        s[7] = ProtocolBroadcastFacet.flushTierPushes.selector;
        // #912: the per-mirror tier-table version send, its quote and the
        // canonical version a keeper compares each mirror against.
        s[8] = ProtocolBroadcastFacet.broadcastTierTableVersionTo.selector;
        s[9] = ProtocolBroadcastFacet.quoteBroadcastTierTableVersionTo.selector;
        s[10] = ProtocolBroadcastFacet.getTierTableVersion.selector;
    }

    function _getConfigSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](72);
        // Setters
        s[0] = ConfigFacet.setMaxLiquidationSlippageBps.selector;
        s[1] = ConfigFacet.setRiskConfig.selector;
        // #687-B: setStakingApr (was s[3]) / getStakingAprBps (was s[10])
        // removed with the 5% VPFI staking yield. The two freed slots are
        // reused by the former tail entries so this fixed-size selector
        // array stays hole-free (SelectorCoverage compares the set).
        s[2] = ConfigFacet.setMirrorTierMaxAgeSec.selector;
        // Abnormal-market fallback: lender-bonus + treasury bps split
        // applied when every swap adapter fails / under-fills. Default
        // 3% / 2% per LibVaipakam constants, governance-tunable.
        // Getters
        s[3] = ConfigFacet.getFeesConfig.selector;
        s[4] = ConfigFacet.getLiquidationConfig.selector;
        s[5] = ConfigFacet.getRiskConfig.selector;
        s[6] = ConfigFacet.setTwaMinStakedDays.selector; // #687-B: reused (was getStakingAprBps)
        s[7] = ConfigFacet.getFallbackSplit.selector;
        s[8] = ConfigFacet.getVpfiTierThresholds.selector;
        s[9] = ConfigFacet.getVpfiTierDiscountBps.selector;
        s[10] = ConfigFacet.getProtocolConfigBundle.selector;
        s[11] = ConfigFacet.getProtocolConstants.selector;
        // #2812: the range master flags (setRangeAmountEnabled /
        // setRangeRateEnabled / setRangeCollateralEnabled, their getters
        // and getMasterFlags) were retired; their six slots are reused by
        // the former tail entries (83..88) so the array stays hole-free.
        // #1353 (M2 PR-5c) — loan-side reward-cap haircut knob.
        s[12] = ConfigFacet.setUserSideShareCapBps.selector;
        s[13] = ConfigFacet.setRewardHaircutBps.selector;
        // The matching kill-switch (default false on a fresh deploy).
        s[14] = ConfigFacet.setPartialFillEnabled.selector;
        // #1347 (M2 PR-5a/5b) — Full VPFI tariff knobs.
        s[15] = ConfigFacet.getFeeEntitlementConfig.selector;
        // #3722 — the matcher's rate setter moved to FeeLevelsFacet beside
        // the per-loan ceiling it is checked against; the getter stays here.
        s[16] = ConfigFacet.getMinTermsAgeSec.selector;
        // Auto-pause window duration setter (Phase 1 follow-up).
        s[17] = ConfigFacet.setAutoPauseDurationSeconds.selector;
        // Findings 00025 — governance-tunable max loan duration.
        s[18] = ConfigFacet.setMaxOfferDurationDays.selector;
        // T-032 — the notification fee knob (a VPFI quantity since #1346) +
        // bundled getter. The per-knob `setNotificationFeeUsdOracle` was
        // retired.
        s[19] = ConfigFacet.getNotificationFeeConfig.selector;
        // Single-field fee getters added for the protocol-console knob
        // schema (which expects per-knob single-value getters; the
        // tuple-returning getFeesConfig doesn't fit). See
        // frontend/src/lib/protocolConsoleKnobs.ts.
        s[20] = ConfigFacet.getTreasuryFeeBps.selector;
        s[21] = ConfigFacet.getLoanInitiationFeeBps.selector;
        s[22] = ConfigFacet.getLifMatcherFeeBps.selector;
        s[23] = ConfigFacet.setFeeEntitlementEnabled.selector;
        s[24] = ConfigFacet.setTariffKPerLifYear.selector;
        // Single-field getter for the matching kill-switch.
        s[25] = ConfigFacet.getPartialFillEnabled.selector;
        // T-044 admin-configurable loan-default grace schedule.
        s[26] = ConfigFacet.setGraceBuckets.selector;
        s[27] = ConfigFacet.clearGraceBuckets.selector;
        s[28] = ConfigFacet.getGraceBuckets.selector;
        s[29] = ConfigFacet.getEffectiveGraceSeconds.selector;
        s[30] = ConfigFacet.getGraceSlotBounds.selector;
        // T-034 / T-048 numeraire / PAD / periodic-interest knobs were
        // carved out into `NumeraireConfigFacet` (#394 Codex #647) — see
        // `_getNumeraireConfigSelectors()`.
        // Depth-tiered LTV (Piece B) — governance globals (all default
        // to library constants until set; the master kill-switch
        // `depthTieredLtvEnabled` defaults false) + the off-chain
        // + the frontend bundle / single-field getters. See
        // docs/DesignsAndPlans/MarketRateWidgetAndDepthTieredLTV.md §4.2.
        s[31] = ConfigFacet.setDepthTieredLtvEnabled.selector;
        s[32] = ConfigFacet.setLiquiditySlippageBps.selector;
        s[33] = ConfigFacet.setTwapGuard.selector;
        s[34] = ConfigFacet.setLiquidityTierSizes.selector;
        s[35] = ConfigFacet.getRecycledCreditedByDay.selector;
        s[36] = ConfigFacet.setPaaAssets.selector;
        s[37] = ConfigFacet.setMinTermsAgeSec.selector; // #4083: was setKeeperTier
        s[38] = ConfigFacet.getDepthTieredLtvEnabled.selector;
        s[39] = ConfigFacet.getPaaAssets.selector;
        s[40] = ConfigFacet.getLateFeeSchedule.selector; // #4083: was getKeeperTier
        s[41] = ConfigFacet.getDepthTierConfigBundle.selector;
        // RL-3 (#1305) — reward claim-horizon knob.
        s[42] = ConfigFacet.setRewardClaimHorizonDays.selector;
        s[43] = ConfigFacet.getRewardClaimHorizonDays.selector;
        // RL-4 (#1306) — recycled-stream allocation register.
        s[44] = ConfigFacet.setRecycleRegisterKeeperBps.selector;
        // FlashLoanLiquidationPath.md — per-tier liquidator-discount
        // governance: master kill-switch + atomic per-tier setter +
        // effective-value bundle view. The kill-switch defaults
        // `false` so a fresh deploy ships with the discount path
        // inert; governance flips on per chain after audit sign-off.
        s[45] = ConfigFacet.setDiscountPathEnabled.selector;
        s[46] = ConfigFacet.setTierLiqDiscountBps.selector;
        s[47] = ConfigFacet.getTierLiqDiscountBps.selector;
        // #3242 — the per-wallet open-offer cap.
        s[48] = ConfigFacet.setMaxOpenOffersPerWallet.selector;
        s[49] = ConfigFacet.getMaxOpenOffersPerWallet.selector;
        // PR3 of internal-match work (2026-05-15) — kill-switch +
        // priority-window + bot-incentive setters + bundle view for
        // the internal-liquidation match path. See
        // InternalLiquidationLedger.md §0.
        s[50] = ConfigFacet.setInternalMatchEnabled.selector;
        s[51] = ConfigFacet.getInternalMatchConfigBundle.selector;
        // The treasury-conversion settings are on TreasuryFacet (#5058).
        s[52] = ConfigFacet.getGraceSchedule.selector;
        s[53] = ConfigFacet.getOpeningGrace.selector;
        s[54] = ConfigFacet.getRecycleBucket.selector;
        // RL-4 (#1306) — recycled-stream allocation register (read side).
        s[55] = ConfigFacet.getRecycleRegisterState.selector;
        // T-086 step 6 — prepay-listing safety buffer setter. Read
        // by `NFTPrepayListingFacet.{postPrepayListing,
        // updatePrepayListing}` when validating askPrice against
        // the live floor. Default 0 (post-deploy unconfigured =
        // listing-path blocked); ADMIN sets to e.g. 200 bps (2%).
        s[56] = ConfigFacet.setPrepayListingBufferBps.selector;
        // T-086 step 6 — prepay-listing master kill-switch. Default
        // false; ADMIN flips on once steps 7 (vault approval) + 10
        // (default-flow lock-bypass) are wired end-to-end.
        s[57] = ConfigFacet.setPrepayListingEnabled.selector;
        // T-086 Round-7 (#355) — Dutch B-cond-3b "decays to floor too
        // late" safe-margin in seconds. Bounded at set time by
        // `MIN_LOAN_GRACE_PERIOD - 60`. Default 0 (B-cond-3b safe-
        // margin policy disabled until governance configures).
        s[58] = ConfigFacet.setPrepayListingDutchGraceMarginSec.selector;
        // T-086 Round-7 (#355) — default Seaport conduit key the
        // permissionless `autoListAtFloorOnGrace` Case A posts under.
        // Default `bytes32(0)` (auto-list Case A blocked until
        // governance configures).
        s[59] = ConfigFacet.setPrepayListingAutoListConduitKey.selector;
        // T-090 — Borrower-initiated swap-to-repay slippage cap (BPS).
        // Default 300 (3%) via `cfgMaxSwapToRepaySlippageBps`'s zero
        // fallback; setter is ADMIN_ROLE-only and bounded by
        // `MAX_SLIPPAGE_BPS = 2500` (25%).
        s[60] = ConfigFacet.setMaxSwapToRepaySlippageBps.selector;
        s[61] = ConfigFacet.getMaxSwapToRepaySlippageBps.selector;
        // T-087 Sub 1.A — ring-buffer TWA + mirror-cache knobs. Storage
        // scaffolding only in 1.A; consumption lands in Sub 1.B onward.
        s[62] = ConfigFacet.setTwaRecentDays.selector;
        s[63] = ConfigFacet.setTwaWindowDays.selector;
        s[64] = ConfigFacet.setTwaRecentWeight.selector;
        // #687-B: former s[71] setTwaMinStakedDays + s[72] setMirrorTierMaxAgeSec
        // were relocated into the slots freed by the removed staking selectors.
        // #671 — progressive risk-access gate master kill-switch + getter.
        s[65] = ConfigFacet.setRiskAccessGateEnabled.selector;
        s[66] = ConfigFacet.getRiskAccessGateEnabled.selector;
        // #956 (#921 item 5) — per-asset min-partial floor setter + RiskParams view.
        s[67] = ConfigFacet.setAssetMinPartialBps.selector;
        s[68] = ConfigFacet.getAssetRiskParams.selector;
        // #1222 (Phase A1a) — VPFI recycling governor knobs.
        s[69] = ConfigFacet.setRecycleMarginBps.selector;
        s[70] = ConfigFacet.getRecycleCreditedCumulative.selector; // #1956: moved here from 89 when the ETH·day setter retired
        s[71] = ConfigFacet.getRecycleConfig.selector;
        // Governor PR-3a (#1217) — recycle-bucket transparency reads.
        // #1222 (M3 B1) — cross-chain recycled ledger transparency reads.
        // #1222 M3 B3 — `getChainRecycledLedger` /
        // `getChainDailyRecycledCredit` MOVED to RewardAggregatorFacet
        // (ConfigFacet hit the EIP-170 ceiling).
    }

    /// T-034 periodic-interest and numeraire-threshold config selectors.
    /// Carved off `ConfigFacet` (#394 Codex #647) into the sibling
    /// `NumeraireConfigFacet` to keep ConfigFacet under the EIP-170
    /// 24,576-byte runtime limit. #3272 part 2 retired the numeraire and PAD
    /// setters and getters: the numeraire is the price guard's fixed
    /// identity, recorded once at deploy.
    function _getNumeraireConfigSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](10);
        s[0] = NumeraireConfigFacet.setMinPrincipalForFinerCadence.selector;
        s[1] = NumeraireConfigFacet.setPreNotifyDays.selector;
        s[2] = NumeraireConfigFacet.setPeriodicInterestEnabled.selector;
        s[3] = NumeraireConfigFacet.getPeriodicInterestConfig.selector;
        s[4] = NumeraireConfigFacet.getNumeraireSymbol.selector;
        s[5] = NumeraireConfigFacet.getMinPrincipalForFinerCadence.selector;
        s[6] = NumeraireConfigFacet.getPreNotifyDays.selector;
        s[7] = NumeraireConfigFacet.getPeriodicInterestEnabled.selector;
        // #3242 — the offer value floor.
        s[8] = NumeraireConfigFacet.setMinOfferValueNumeraire.selector;
        s[9] = NumeraireConfigFacet.getMinOfferValueNumeraire.selector;
    }

    /// T-090 v1.1 (#389) — intent-based swap-to-repay config
    /// selectors. Carved off `ConfigFacet` after round-2 PR #420 CI
    /// block on EIP-170.
    function _getIntentConfigSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](12);
        s[0] = IntentConfigFacet.setIntentSwapToRepayEnabled.selector;
        s[1] = IntentConfigFacet.setIntentMinCommitHF.selector;
        s[2] = IntentConfigFacet.setIntentMinOutputBufferBps.selector;
        s[3] = IntentConfigFacet.setIntentAuctionSecondsBounds.selector;
        s[4] = IntentConfigFacet.setIntentCancelGraceSeconds.selector;
        s[5] = IntentConfigFacet.setFusionLimitOrderProtocol.selector;
        s[6] = IntentConfigFacet.getIntentSwapToRepayEnabled.selector;
        s[7] = IntentConfigFacet.getIntentMinCommitHF.selector;
        s[8] = IntentConfigFacet.getIntentMinOutputBufferBps.selector;
        s[9] = IntentConfigFacet.getIntentAuctionSecondsBounds.selector;
        s[10] = IntentConfigFacet.getIntentCancelGraceSeconds.selector;
        s[11] = IntentConfigFacet.getFusionLimitOrderProtocol.selector;
    }

    function _getRewardAggregatorSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](35);
        // The lapse-schedule setter + day-clock reads live on
        // RewardCommitmentFacet for EIP-170 reasons. #1569 then split the
        // broadcast cluster out entirely (this facet had reached 32 bytes of
        // headroom), so it now has ~4.8KB — the pressure that put those reads
        // elsewhere is relieved, but they stay where they are: moving them
        // back would be churn for no gain.
        // #1222 M3 B3 — the per-chain mesh ledger reads MOVED here from
        // ConfigFacet (which hit the EIP-170 ceiling); they join the rest of
        // the Base-side finalization records.
        s[0] = RewardAggregatorFacet.getChainRecycledLedger.selector;
        s[1] = RewardAggregatorFacet.getChainDailyRecycledCredit.selector;
        // #1222 M3 B2-d5 — relocated-custody position (bucket vs reported).
        s[2] = RewardAggregatorFacet.getRecycleCustodyPosition.selector;
        // #1444 / #1446 — raw stored slots so an external checker can
        // re-derive the published cumulative instead of trusting it.
        s[3] = RewardAggregatorFacet.getRecycleCompositionPosition.selector;
        // #1222 M4 C1 (#1567) — per-chain surplus flag: a read and its
        // bounded ADMIN knob. The knob lives here rather than in ConfigFacet,
        // which has ~557B of EIP-170 headroom.
        s[4] = RewardAggregatorFacet.getChainSurplusPosition.selector;
        s[5] = RewardAggregatorFacet.setRecycleSurplusMultiple.selector;
        // #2621 — the ONE day-report ingress, and the
        // commitment-retirement transparency reads.
        s[6] = RewardAggregatorFacet.onChainReportReceived.selector;
        s[7] =
            RewardAggregatorFacet.getChainRecycledCommitRetirement.selector;
        s[8] =
            RewardAggregatorFacet.getLocalRecycledCommitRetirement.selector;
        // #1222 (M3 B2-a) — two-pass funding transparency reads.
        s[9] = RewardAggregatorFacet.getChainDayRecycledFunding.selector;
        s[10] = RewardAggregatorFacet.getChainOutstandingRecycledCommit.selector;
        // #1222 M3 B2-b — per-side D1 ceilings + mirror funding counter +
        // the payload-accurate broadcast quote (Codex #1417 r1).
        s[11] = RewardAggregatorFacet.getDayUserSideCaps.selector;
        // #2626 / #2619 — what a finalized day counted, as it counted it.
        s[12] = RewardAggregatorFacet.isChainIncluded.selector;
        s[13] = RewardAggregatorFacet.getDayZeroedChains.selector;
        s[14] = RewardAggregatorFacet.finalizeDay.selector;
        s[15] = RewardAggregatorFacet.forceFinalizeDay.selector;
        s[16] = RewardAggregatorFacet.setExpectedSourceChainIds.selector;
        s[17] = RewardAggregatorFacet.isChainReported.selector;
        s[18] = RewardAggregatorFacet.getChainReport.selector;
        s[19] = RewardAggregatorFacet.getChainDailyReportCount.selector;
        s[20] = RewardAggregatorFacet.getDailyFirstReportAt.selector;
        s[21] = RewardAggregatorFacet.getDailyGlobalInterest.selector;
        s[22] = RewardAggregatorFacet.getExpectedSourceChainIds.selector;
        s[23] = RewardAggregatorFacet.isDayReadyToFinalize.selector;
        // Governor PR-3b (#1217) — day-pool stamp + commitment-state reads.
        s[24] = RewardAggregatorFacet.getDayPoolStamp.selector;
        s[25] = RewardAggregatorFacet.getGovernorCommitState.selector;
        // Governor PR-3c (#1217) — the D* cutover arming (one-shot admin).
        s[26] = RewardAggregatorFacet.setGovernorCommitArmedFromDay.selector;
        // #1222 M3 B2-d1 — mirror→Base commitment-report ingress (Base side).
        s[27] = RewardAggregatorFacet.onCommitmentReportReceived.selector;
        // #1222 M4 C3 (#1569) — the Base-authorized per-chain keeper
        // allocation instruction.
        s[28] =
            RewardAggregatorFacet.setChainKeeperAllocateBps.selector;
        s[29] =
            RewardAggregatorFacet.getChainKeeperAllocateBps.selector;
        s[30] =
            RewardAggregatorFacet.getChainKeeperDraw.selector;
        // #2047 — the per-day attribution ceiling's backlog read (its setter
        // and getter are s[34] / s[35]).
        s[31] = RewardAggregatorFacet.getChainAttributionBacklog.selector;
        // #1566 PR C revision — the reported-era read.
        s[32] = RewardAggregatorFacet.getChainCustodyEraReported.selector;

        // #2047 — the per-day attribution ceiling the earmark is armed behind.
        s[33] = RewardAggregatorFacet.setChainDailyAttributionCap.selector;
        s[34] = RewardAggregatorFacet.getChainDailyAttributionCap.selector;
    }

    function _getRewardRemittanceSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](10);
        s[0] = RewardRemittanceFacet.remitRewardBudget.selector;
        s[1] = RewardRemittanceFacet.setRewardRemittanceKeeper.selector;
        s[2] = RewardRemittanceFacet.quoteRewardBudget.selector;
        s[3] = RewardRemittanceFacet.setRewardRemittanceReceiver.selector;
        s[4] = RewardRemittanceFacet.quoteRemittanceFee.selector;
        s[5] = RewardRemittanceFacet.sendRemitAck.selector;
        s[6] = RewardRemittanceFacet.onRemitAckReceived.selector;
        s[7] = RewardRemittanceFacet.finalizeRemitReservation.selector;
        s[8] = RewardRemittanceFacet.quoteRemitDayPlans.selector;
        s[9] = RewardRemittanceFacet.quoteRemitDayStatuses.selector; // #2760: why a day closes or not
    }

    /// #1566 transport epochs PR 3a — the mirror-side ingress half of the
    /// remittance facet (same selectors, its own bytecode).
    function _getRewardIngressSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](3);
        s[0] = RewardIngressFacet.onCompensationBudgetReceived.selector;
        s[1] = RewardIngressFacet.onCompensationDayBroadcastArrived.selector;
        // #2828 — the d8 ingress: the one funded day carried inline.
        s[2] = RewardIngressFacet.onRewardBudgetReceivedD8.selector;
    }

    /// #1566 transport epochs PR 3b — the transport epochs' post-ingress
    /// lifecycle: the parked remainder and its acknowledgment, and the
    /// ledger's reads. PR 3b-ii-A adds the DRAWS: the per-day coverage read,
    /// the Diamond-internal draw and the two custody moves the settle paths
    /// reach through it, and the permissionless cursor prune. #2828 retired
    /// the chunk index, the batchless delivery proof, the late-chain hint
    /// read and the batch day-list read: the d8 wire names the day, and the
    /// ingress indexes the epoch at arrival.
    function _getRewardEpochSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](18);
        s[0] = RewardEpochFacet.parkTransportBatchRemainder.selector;
        s[1] = RewardEpochFacet.acknowledgeTransportBatchRemainder.selector;
        s[2] = RewardEpochFacet.getTransportBatch.selector;
        s[3] = RewardEpochFacet.getTransportBatchLegs.selector;
        s[4] = RewardEpochFacet.getTransportRemainder.selector;
        s[5] = RewardEpochFacet.getTransportDayBatches.selector;
        s[6] = RewardEpochFacet.getTransportCoverageForDay.selector;
        s[7] = RewardEpochFacet.epochDrawForDay.selector;
        s[8] = RewardEpochFacet.epochPruneTransportDayCursor.selector;
        s[9] = RewardEpochFacet.getTransportAllocationForDay.selector;
        s[10] = RewardEpochFacet.epochSettleLegs.selector; // A2-ii: one leg settle, by source (was epochSettleClaimLegs)
        s[11] = RewardEpochFacet.getTransportDayBatchesFrom.selector;
        s[12] = RewardEpochFacet.getTransportDayIndex.selector;
        s[13] = RewardEpochFacet.getTransportDayScanIds.selector;
        // 3b-ii-A2 (#2305) — the staged terms' read.
        s[14] = RewardEpochFacet.getTransportBatchStaged.selector;
        // The batch gates.
        s[15] = RewardEpochFacet.getTransportBatchGates.selector;
        // #2961 — skipping a day whose delivery parts disagreed, and recycling its landed value.
        s[16] = RewardEpochFacet.skipConflictedDay.selector;
        s[17] = RewardEpochFacet.recycleSkippedDayValue.selector;
    }

    /// @dev 3b-ii-A (Codex #2276 r2) — the epochs' engine-inlining reads:
    ///      the claim's dry run, the domain needs and the domain probe.
    function _getRewardEpochViewSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        // A2-iii retired the dry run, the domain needs and the domain probe
        // (a complete in-place refresh removes them with every other route
        // outside the deploy's selector set, #2313). #1566 sanctions slice — the staging records' reads moved to
        // RewardStagingDomainFacet (a host split: this facet sat a few hundred
        // bytes under EIP-170).
        s = new bytes4[](3);
        // A2-iii — the static armed-need reads, hosted here (EIP-170; same selectors as on the lens before).
        s[0] = RewardEpochViewFacet.getUserArmedFreshNeed.selector;
        s[1] = RewardEpochViewFacet.getUserArmedFreshNeedWithLegs.selector;
        s[2] = RewardEpochViewFacet.getRewardEntryArmedNeed.selector;
    }

    /// @dev 3b-ii-A2 (#2305) — the claim's entry walk, hosted apart from the
    ///      claim facet; gated to the Diamond, so internal-only by design.
    function _getRewardStagingSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](4);
        s[0] = RewardStagingFacet.prepareStagedDay.selector;
        s[1] = RewardStagingFacet.reserveStagedDay.selector;
        s[2] = RewardStagingFacet.reserveRecordInDomainInternal.selector; // A2-ii: the domain's hosted reservation step (Diamond-gated)
        s[3] = RewardStagingFacet.prepareRecordInDomainInternal.selector; // A2-ii (c): the hosted preparation step (Diamond-gated)
        // The record-opening seam and the window registration live on the settle facet (EIP-170; A2-ii).
    }

    /// @dev 3b-ii-A2 (#2305) — the staging record's settlement half.
    /// @dev slice 4 PR C-1 (#1566) — the custody era registry.
    function _getRewardEraSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](10);
        s[0] = RewardEraFacet.getCustodyEraCurrent.selector;
        s[1] = RewardEraFacet.getCustodyEra.selector;
        s[2] = RewardEraFacet.getCustodyEraRowsTotal.selector;
        s[3] = RewardEraFacet.finalizeCustodyEra.selector;
        s[4] = RewardEraFacet.drainPendingSurplus.selector;
        // PR C-2 — the era term of a day's fresh.
        s[5] = RewardEraFacet.getCustodyEraAllocationForDay.selector;
        s[6] = RewardEraFacet.eraDrawForDay.selector;
        // #1566 PR C revision — the era routing of a packet's fresh.
        s[7] = RewardEraFacet.eraCreditFreshFromRow.selector;
        s[8] = RewardEraFacet.eraRelocateFreshIngress.selector;
        s[9] = RewardEraFacet.eraHoldProvisional.selector;
    }

    /// #1219 (S-4) — service capacity deposits (slice 1).
    function _getServiceCapacitySelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](23);
        s[0] = ServiceCapacityFacet.bindServiceCapacityEscrow.selector;
        s[1] = ServiceCapacityFacet.setServiceCapacityEnabled.selector;
        s[2] = ServiceCapacityFacet.postCapacityDeposit.selector;
        s[3] = ServiceCapacityFacet.withdrawCapacityDeposit.selector;
        s[4] = ServiceCapacityFacet.isServiceCapacityEnabled.selector;
        s[5] = ServiceCapacityFacet.getCapacityDeposit.selector;
        s[6] = ServiceCapacityFacet.getServiceCapacityEscrow.selector;
        // slice 2 — the limiter.
        s[7] = ServiceCapacityFacet.setCapacityCurve.selector;
        s[8] = ServiceCapacityFacet.capacityChargeInternal.selector;
        s[9] = ServiceCapacityFacet.setAdapterOperator.selector;
        s[10] = ServiceCapacityFacet.getCapacityCurve.selector;
        s[11] = ServiceCapacityFacet.getCapacityBucket.selector;
        s[12] = ServiceCapacityFacet.previewCapacity.selector;
        s[13] = ServiceCapacityFacet.getAdapterOperator.selector;
        // slice 3 — the arming fee and the rotation epochs.
        s[14] = ServiceCapacityFacet.withdrawArchivedCapacityDeposit.selector;
        s[15] = ServiceCapacityFacet.setArmingFeeRate.selector;
        s[16] = ServiceCapacityFacet.getArmingFee.selector;
        s[17] = ServiceCapacityFacet.previewArming.selector;
        s[18] = ServiceCapacityFacet.isRotationEpochArchived.selector;
        s[19] = ServiceCapacityFacet.getServiceCapacityEscrowByEpoch.selector;
        // #1219 review — the free-tier bucket an unbound route charges.
        s[20] = ServiceCapacityFacet.previewFreeTierCapacity.selector;
        s[21] = ServiceCapacityFacet.getArmingFeeBounds.selector; // #1219 Codex #2556 r2
        s[22] = ServiceCapacityFacet.getArmingFeeCredit.selector; // #1219 Codex #2556 r7
    }

    /// #1219 (S-4) — the standing-intent fill, split out of OfferMatchFacet (EIP-170 host split).
    function _getOfferMatchIntentSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        s[0] = OfferMatchIntentFacet.matchIntent.selector;
    }

    /// @dev #1566 slice 2 - the fallback-custody host. Returns the ONE list in
    ///      `FacetSelectors.fallbackCustody()` instead of a copy: the curated
    ///      `RedeployFacets` cuts this facet from that library and
    ///      `RedeploySelectorParityTest` pins it to the compiled ABI, so a
    ///      second hand-list here could only drift from the checked one.
    function _getFallbackCustodySelectors() internal pure returns (bytes4[] memory s) {
        s = FacetSelectors.fallbackCustody();
    }

    /// @dev #2472 - the swap-attempt host. Returns the ONE list in
    ///      `FacetSelectors.swapAttempt()`, as for the fallback-custody host:
    ///      the curated `RedeployFacets` cuts it from that library.
    function _getSwapAttemptSelectors() internal pure returns (bytes4[] memory s) {
        s = FacetSelectors.swapAttempt();
    }

    /// @dev #2440 - the treasury fee host. Returns the ONE list in
    ///      `FacetSelectors.treasuryFee()`, as for the swap-attempt host: the
    ///      curated `RedeployFacets` cuts it from that library.
    function _getTreasuryFeeSelectors() internal pure returns (bytes4[] memory s) {
        s = FacetSelectors.treasuryFee();
    }

    /// @dev #2419 - the valuation host. Returns the ONE list in
    ///      `FacetSelectors.numeraireValue()`, as for the treasury fee host:
    ///      both curated refresh scripts cut it from that library.
    function _getNumeraireValueSelectors() internal pure returns (bytes4[] memory s) {
        s = FacetSelectors.numeraireValue();
    }

    /// @dev #2769 - the paid-notification fee host. Returns the ONE list in
    ///      `FacetSelectors.notificationFee()`, which `RedeployFacets` also
    ///      cuts.
    function _getNotificationFeeSelectors() internal pure returns (bytes4[] memory s) {
        s = FacetSelectors.notificationFee();
    }

    /// @dev #1841 - the sale-exit verdict. Returns the ONE list in
    ///      `FacetSelectors.saleExitVerdict()`, which `RedeployFacets` also cuts
    ///      with the two sale facets that self-call it.
    function _getSaleExitVerdictSelectors() internal pure returns (bytes4[] memory s) {
        s = FacetSelectors.saleExitVerdict();
    }

    /// @dev #1209 / #1808 - the seller-claim host. Returns the ONE list in
    ///      `FacetSelectors.sellerClaim()`.
    function _getSellerClaimSelectors() internal pure returns (bytes4[] memory s) {
        s = FacetSelectors.sellerClaim();
    }

    /// @dev The final recovery's division, split off SellerClaimFacet. Returns
    ///      the ONE list in `FacetSelectors.lenderRecovery()`.
    function _getLenderRecoverySelectors() internal pure returns (bytes4[] memory s) {
        s = FacetSelectors.lenderRecovery();
    }

    /// @dev #1558 - the refinance payoff-permit host. Returns the ONE list in
    ///      `FacetSelectors.refinancePayoff()`.
    function _getRefinancePayoffSelectors() internal pure returns (bytes4[] memory s) {
        s = FacetSelectors.refinancePayoff();
    }

    /// @dev #2748 - the quote-time rate model (#400): register, fast-disable,
    ///      the band and its getters, and the quote.
    function _getRateModelSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](8);
        s[0] = RateModelFacet.setRateModel.selector;
        s[1] = RateModelFacet.disableRateModel.selector;
        s[2] = RateModelFacet.getRateModel.selector;
        s[3] = RateModelFacet.setRateModelBand.selector;
        s[4] = RateModelFacet.getRateModelMaxDeviationBps.selector;
        s[5] = RateModelFacet.getRateModelRelativeDeviationBps.selector;
        s[6] = RateModelFacet.getRateModelMinDeviationBps.selector;
        s[7] = RateModelFacet.quoteOfferRateBps.selector;
    }

    /// @dev #2795 - the forced-sale host. Returns the ONE list in
    ///      `FacetSelectors.forcedSale()`, which `RedeployFacets` also cuts.
    /// @dev #3205 part 2 — the forced-sale previews (read / write split).
    function _getForcedSalePreviewSelectors() internal pure returns (bytes4[] memory s) {
        s = FacetSelectors.forcedSalePreview();
    }

    /// @dev #3358 — the maker's price-move guard: arm before posting, set or
    ///      clear on a posted offer, the view, and the check loan creation
    ///      and the accept and match previews self-call.
    function _getOfferPriceGuardSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](10);
        s[0] = OfferPriceGuardFacet.armOfferPriceGuard.selector;
        s[1] = OfferPriceGuardFacet.setOfferPriceGuard.selector;
        s[2] = OfferPriceGuardFacet.getOfferPriceGuard.selector;
        s[3] = OfferPriceGuardFacet.requireOfferPriceGuardsClear.selector;
        s[4] = OfferPriceGuardFacet.previewOriginationRefusal.selector;
        s[5] = OfferPriceGuardFacet.setIntentCalmCheck.selector;
        s[6] = OfferPriceGuardFacet.intentCalmStatus.selector;
        s[7] = OfferPriceGuardFacet.requireIntentPairCalm.selector;
        s[8] = OfferPriceGuardFacet.previewAcceptOrigination.selector;
        s[9] = OfferPriceGuardFacet.signedPriceLimitStanding.selector;
    }

    function _getForcedSaleSelectors() internal pure returns (bytes4[] memory s) {
        s = FacetSelectors.forcedSale();
    }

    /// @dev 3b-ii-B (#1566) — the per-day closure proof.
    function _getRewardClosureSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](6);
        s[0] = RewardClosureFacet.startDayClosure.selector;
        s[1] = RewardClosureFacet.proveDayClosurePage.selector;
        s[2] = RewardClosureFacet.isDayObligationsClosed.selector;
        s[3] = RewardClosureFacet.getClosureWalk.selector;
        s[4] = RewardClosureFacet.getClosureWalkNonce.selector;
        s[5] = RewardClosureFacet.isEntryTerminatedOn.selector;
    }

    /// @dev 3b-ii-A2-ii (#2305) — the multi-chunk claim domain's lifecycle entries.
    function _getRewardStagingDomainSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](8);
        s[0] = RewardStagingDomainFacet.reserveDomainPage.selector;
        s[1] = RewardStagingDomainFacet.resolveDomainPage.selector;
        s[2] = RewardStagingDomainFacet.unwindDomainPage.selector;
        s[3] = RewardStagingDomainFacet.setDomainVenue.selector;
        s[4] = RewardStagingDomainFacet.stepLegacySlice.selector; // A2-ii (c)
        s[5] = RewardStagingDomainFacet.legacySliceEpochsInternal.selector; // A2-ii (c): the hosted gate (Diamond-gated)
        s[6] = RewardStagingDomainFacet.legacySliceSettledInternal.selector; // A2-ii (c): the hosted settle (Diamond-gated)
        s[7] = RewardStagingDomainFacet.epochSettleLegacySlices.selector; // #1566 host split: the claim's legacy slices (Diamond-gated)
    }

    /// @dev #3902 — the staging reads, split off {RewardStagingDomainFacet}
    ///      (EIP-170 room). Selectors unchanged; the records' reads came to
    ///      the domain facet from RewardEpochViewFacet in the #1566 sanctions
    ///      slice and move on here.
    function _getRewardStagingViewSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](9);
        s[0] = RewardStagingViewFacet.getStagingDomain.selector;
        s[1] = RewardStagingViewFacet.getLegacySliceDomain.selector; // A2-ii (c)
        s[2] = RewardStagingViewFacet.getStagingRecord.selector;
        s[3] = RewardStagingViewFacet.getStagingRecordBatches.selector;
        s[4] = RewardStagingViewFacet.getStagingRecordEntries.selector;
        s[5] = RewardStagingViewFacet.getStagingRecordPending.selector;
        s[6] = RewardStagingViewFacet.getTransportBatchWindow.selector; // A2-ii: replaces getStagingCooldown (#2313: the in-place refresh removes the old route)
        s[7] = RewardStagingViewFacet.isTransportBatchPriorityUsed.selector; // A2-ii
        s[8] = RewardStagingViewFacet.getStagingEncumberedCount.selector;
    }

    function _getRewardStagingSettleSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](8);
        s[0] = RewardStagingSettleFacet.resolveStagedDayPage.selector;
        s[1] = RewardStagingSettleFacet.unwindStagedDayPage.selector;
        s[2] = RewardStagingSettleFacet.setStagingVenue.selector;
        s[3] = RewardStagingSettleFacet.stageDayFromPlanInternal.selector; // A2-ii: the one record-opening host (Diamond-gated)
        s[4] = RewardStagingSettleFacet.registerForBatchWindow.selector; // A2-ii: priority-window registration
        s[5] = RewardStagingSettleFacet.resolveRecordInDomainInternal.selector; // A2-ii: the domain's hosted resolution step (Diamond-gated)
        s[6] = RewardStagingSettleFacet.unwindRecordInDomainInternal.selector; // A2-ii: the domain's hosted unwind step (Diamond-gated)
        s[7] = RewardStagingSettleFacet.consumeRecordInLegacyInternal.selector; // A2-ii (c): the hosted consumption step (Diamond-gated)
    }

    /// @dev 3b-ii-A2 (#2305) — the claim's entry walk, hosted; gated to the Diamond.
    function _getRewardClaimWalkSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](1);
        s[0] = RewardClaimWalkFacet.epochClaimEntriesWalk.selector;
    }

    /// @dev 3b-ii-A2 (#2305) — the expiry sweep's walk, hosted; gated to the Diamond.
    function _getRewardSweepWalkSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](1);
        s[0] = RewardSweepWalkFacet.epochSweepExpiredEntry.selector;
    }

    /// 3b-ii-A2 (#2305; Codex #2308 r4) — the forfeit sweep walk's host.
    function _getRewardForfeitWalkSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](2);
        s[0] = RewardForfeitWalkFacet.epochSweepForfeitedByLoanId.selector;
        s[1] = RewardForfeitWalkFacet.epochRetireZeroPricedRemainder.selector; // 3b-ii-B (B-6): the retirement's hosted walk (Diamond-gated)
    }

    /// #1434 P2-w4 — the compensation dispatch pair.
    function _getRewardCompensationDispatchSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](10);
        s[0] = RewardCompensationDispatchFacet.remitManualBudget.selector;
        s[1] =
            RewardCompensationDispatchFacet.remitSupplementalBudget.selector;
        // #1434 P2-w5 — from-recovery wrappers + the B1 return ingress.
        s[2] =
            RewardCompensationDispatchFacet.remitManualBudgetFromRecovery.selector;
        s[3] = RewardCompensationDispatchFacet
            .remitSupplementalBudgetFromRecovery
            .selector;
        s[4] =
            RewardCompensationDispatchFacet.onStrandedReturnReceived.selector;
        // #1434 P2-w6 - the recovery ceremony + R6e rotation.
        s[5] =
            RewardCompensationDispatchFacet.recordRecoveryCeremony.selector;
        s[6] = RewardCompensationDispatchFacet
            .recordRecoveryTerminalLoss
            .selector;
        s[7] = RewardCompensationDispatchFacet
            .importOutstandingCompensation
            .selector;
        s[8] = RewardCompensationDispatchFacet
            .clearImportedOutstanding
            .selector;
        // #1662 r4 - relocated off the remittance facet (EIP-170).
        s[9] =
            RewardCompensationDispatchFacet.releaseRemitReservation.selector;
    }

    /// #1566 slice 4 PR A — custody lifecycle and ledger views.
    function _getRewardCustodySelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](38);
        s[0] = RewardCustodyFacet.bindRewardCustodyHolder.selector;
        s[1] = RewardCustodyFacet.replaceRewardCustodyHolder.selector;
        s[2] = RewardCustodyFacet.rewardCustodyHolder.selector;
        s[3] = RewardCustodyFacet.rewardCustodyRow.selector;
        s[4] = RewardCustodyFacet.rewardCustodySnapshot.selector;
        s[5] = RewardCustodyFacet.armedFreshLedger.selector;
        s[6] = RewardCustodyFacet.sweepForeignTokenFromRewardCustody.selector;
        s[7] = RewardCustodyFacet.sweepNativeFromRewardCustody.selector;
        s[8] = RewardCustodyFacet.rewardCustodyHolderConstructed.selector;
        s[9] = RewardCustodyFacet.rewardCustodyNativeHeld.selector;
        s[10] = RewardCustodyFacet.recoverVpfiFromPredecessor.selector;
        s[11] = RewardCustodyFacet.sweepERC721FromRewardCustody.selector;
        s[12] = RewardCustodyFacet.sweepERC1155FromRewardCustody.selector;
        s[13] = RewardCustodyFacet.sweepUnattributedVpfiFromRewardCustody.selector;
        // #1566 slice 4 PR B — activation, funding, bootstrap, overage, ledger.
        s[14] = RewardCustodyFacet.activateRewardCustody.selector;
        s[15] = RewardCustodyFacet.fundRewardPool.selector;
        s[16] = RewardCustodyFacet.fundRewardCustodyRow.selector;
        s[17] = RewardCustodyFacet.relocateRewardCustodyRow.selector;
        s[18] = RewardCustodyFacet.releaseRewardCustodyOverage.selector;
        s[19] = RewardCustodyFacet.rewardCustodyActivated.selector;
        s[20] = RewardCustodyFacet.custodyDeliverClaim.selector; // 3b-ii-A (the freeze getter retired with the freeze)
        s[21] = RewardCustodyFacet.rewardCustodyLedger.selector;
        // #1566 slice 4 PR B — the Diamond-internal custody entry points.
        s[22] = RewardCustodyFacet.custodyRelocateToRow.selector;
        s[23] = RewardCustodyFacet.custodyMove.selector;
        s[25] = RewardCustodyFacet.custodyUnclassifiedQuarantine.selector;
        s[26] = RewardCustodyFacet.custodyReleaseFromRow.selector;
        s[27] = RewardCustodyFacet.custodyReleaseUnclassifiedForReturn.selector;
        s[28] = RewardCustodyFacet.custodyDrawForTransport.selector;
        // #1566 slice 4 PR B (Codex #2186 r1) — restitution dispositions + the versioned snapshot.
        s[29] = RewardCustodyFacet.releaseRestitutionAsPaidCorrection.selector;
        s[30] = RewardCustodyFacet.releaseRestitutionToTreasury.selector;
        s[31] = RewardCustodyFacet.getRecycleBackingSnapshotV2.selector;
        // #1566 slice 4 PR B (Codex #2186 r3) — the bootstrap release.
        s[32] = RewardCustodyFacet.releaseRewardCustodyRow.selector;
        // #1566 slice 4 PR B (Codex #2186 r4) — the complete-cut record.
        s[33] = RewardCustodyFacet.stampRewardCustodyCutover.selector;
        s[34] = RewardCustodyFacet.rewardCustodyCutoverStatus.selector;
        // #1566 closure 2 cutover PR 1 — the UNCLASSIFIED ingress attribution's
        // Diamond-internal entry points (the quarantine one took slot 25).
        s[35] = RewardCustodyFacet.custodyRecordIngressPacket.selector;
        s[36] = RewardCustodyFacet.custodyUnclassifiedIngress.selector;
        // #1566 sanctions rule (owner 2026-10-14) — reward set apart / released.
        s[37] = RewardCustodyFacet.custodySetApartReward.selector;
        s[24] = RewardCustodyFacet.custodyReleaseSanctionsHeld.selector;
    }

    /// #1566 closure 2 cutover PR 2 — the legacy reconciliation epoch.
    function _getRewardReconciliationSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](16);
        s[0] = RewardReconciliationFacet.classifyLegacyPacket.selector;
        s[1] = RewardReconciliationFacet.reclassifyReconciliationEntry.selector;
        s[2] = RewardReconciliationFacet.getPacketReconciliation.selector;
        s[15] = RewardReconciliationFacet.getPacketClassificationExcess.selector; // 3b-ii-A r15
        s[3] = RewardReconciliationFacet.getReconciliationEntry.selector;
        s[4] = RewardReconciliationFacet.getReconciliationEntrySpent.selector;
        s[5] = RewardReconciliationFacet.getFreshQueueState.selector;
        s[6] = RewardReconciliationFacet.getReconciliationTotals.selector;
        s[7] = RewardReconciliationFacet.isReconciliationEntryUsed.selector;
        // Codex #2206 r5 — the segment views and the Diamond-internal queue entries.
        s[8] = RewardReconciliationFacet.getRecycledQueueState.selector;
        s[9] = RewardReconciliationFacet.getEntryRecords.selector;
        s[10] = RewardReconciliationFacet.advanceReconciliationQueue.selector;
        s[11] = RewardReconciliationFacet.reconciliationTakeFresh.selector;
        s[12] = RewardReconciliationFacet.reconciliationReleaseAbsorbed.selector;
        s[13] = RewardReconciliationFacet.reconciliationTakeRecycled.selector;
        s[14] = RewardReconciliationFacet.reconciliationReverseRemitTake.selector;
    }

    /// #1434 P2-w4 — the remittance read surface (lens split).
    /// #2963 — a destination taken off Base's list: the list change's hook
    /// (Diamond self-call from `RewardAggregatorFacet.setExpectedSourceChainIds`)
    /// and the permissionless continuation of its release walk.
    function _getRewardRemitDestinationSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](2);
        s[0] = RewardRemitDestinationFacet.onExpectedSourceListChange.selector;
        s[1] = RewardRemitDestinationFacet.continueRemitDestinationRelease.selector;
    }

    function _getRewardRemittanceLensSelectors()
        internal
        pure
        returns (bytes4[] memory s)
    {
        s = new bytes4[](45);
        s[0] = RewardRemittanceLensFacet.getDayCompensation.selector;
        s[1] = RewardRemittanceLensFacet.getStrandedRecoveryReserved.selector;
        s[2] = RewardRemittanceLensFacet.getStrandedRecovery.selector;
        s[3] = RewardRemittanceLensFacet.getCompensationOutstanding.selector;
        s[4] = RewardRemittanceLensFacet.getCompensationOutstandingChains.selector;
        s[5] = RewardRemittanceLensFacet.getCompFunded.selector;
        s[6] = RewardRemittanceLensFacet.getRemitReservation.selector;
        s[7] = RewardRemittanceLensFacet.getRemitIdByMessageId.selector;
        s[8] = RewardRemittanceLensFacet.getRemitReservationNonce.selector;
        s[9] = RewardRemittanceLensFacet.getRemitPendingTotal.selector;
        s[10] = RewardRemittanceLensFacet.getRemitAckedTotal.selector;
        s[11] = RewardRemittanceLensFacet.getDayClosedByRemitId.selector;
        s[12] = RewardRemittanceLensFacet.getReceivedRemit.selector;
        s[13] = RewardRemittanceLensFacet.getRewardBudgetRemitted.selector;
        s[14] = RewardRemittanceLensFacet.getRewardBudgetRemittedTotal.selector;
        s[15] = RewardRemittanceLensFacet.getRewardBudgetRemittedGlobal.selector;
        s[16] = RewardRemittanceLensFacet.getRewardRemittanceKeeper.selector;
        s[17] = RewardRemittanceLensFacet.getRewardRemittanceReceiver.selector;
        s[18] = RewardRemittanceLensFacet.getRewardBudgetReceivedTotal.selector;
        s[19] = RewardRemittanceLensFacet.getDeliveredFreshPosition.selector;
        s[32] = RewardRemittanceLensFacet.getDeliveredFreshBound.selector;
        // #1434 P2-w5 — the recovery-position reads.
        s[20] = RewardRemittanceLensFacet.getRecoveryPosition.selector;
        s[21] =
            RewardRemittanceLensFacet.getRecoveredForReceipt.selector;
        s[22] = RewardRemittanceLensFacet
            .getStrandedReturnedCumulative
            .selector;
        s[23] =
            RewardRemittanceLensFacet.getStrandedReturnShortfall.selector;
        // #1566 closure 2 cutover PR 1 — the ingress-stamped packet record and
        // the UNCLASSIFIED attribution's figures.
        s[33] = RewardRemittanceLensFacet.getIngressPacket.selector;
        s[34] = RewardRemittanceLensFacet.getUnclassifiedPosition.selector;
        // #1660 r8 - moved off the mutating facet for EIP-170 headroom.
        s[24] = RewardRemittanceLensFacet.quoteRemitAckFee.selector;
        s[25] =
            RewardRemittanceLensFacet.getCeremonyTerminalLoss.selector;
        s[26] =
            RewardRemittanceLensFacet.getImportedOutstanding.selector;
        s[27] =
            RewardRemittanceLensFacet.getCeremonyRecovered.selector;
        s[28] =
            RewardRemittanceLensFacet.getCeremonyLoss.selector;
        s[29] = RewardRemittanceLensFacet
            .getRecoveryCreditForReceipt
            .selector;
        // #2459 r5 — the provisional compensation value held apart.
        s[36] = RewardRemittanceLensFacet.getProvisionalFreshHeld.selector;
        // #1944 consequence 1 — the delivery gate's rule (the self-staticcall
        // target) and its two operator reads.
        s[37] = RewardRemittanceLensFacet.dayAwaitsFreshDelivery.selector;
        s[38] = RewardRemittanceLensFacet.getDayDeliveryState.selector;
        // #1452 — the acknowledged recycled share per destination.
        s[31] = RewardRemittanceLensFacet.getChainRemittedRecycled.selector;
        s[35] = RewardRemittanceLensFacet.getRemitRoute.selector; // #2561
        // #918 — a day sent in parts: Base's per-day ledger, the mirror's
        // per-day delivery record, and the live lane bucket a part is sized by.
        s[39] = RewardRemittanceLensFacet.getRemitDayLedger.selector;
        s[40] = RewardRemittanceLensFacet.getDayDeliveryParts.selector;
        s[41] = RewardRemittanceLensFacet.getRemitLaneBucket.selector;
        s[42] = RewardRemittanceLensFacet.getRemitDayFreshReserved.selector;
        s[43] = RewardRemittanceLensFacet.getRemitDestinationRelease.selector; // #2963
        s[44] = RewardRemittanceLensFacet.getRemitInboundLaneBucket.selector; // #2960
        // #2828 — the d8 wire retired the delivery-proof read; its slot is reused.
        s[30] = RewardRemittanceLensFacet.getRemitOpenDays.selector; // #2960
    }

    function _getMetricsSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](49);
        s[0] = MetricsFacet.getProtocolTVL.selector;
        s[1] = MetricsFacet.getProtocolStats.selector;
        s[2] = MetricsFacet.getUserCount.selector;
        s[3] = MetricsFacet.getActiveLoansCount.selector;
        s[4] = MetricsFacet.getActiveOffersCount.selector;
        s[5] = MetricsFacet.getLifetimeLendingTotals.selector; // #1832 (replaces the retired full-scan getTotalInterestEarnedNumeraire)
        s[6] = MetricsFacet.getTreasuryMetrics.selector;
        // Legacy overload — disambiguated by full signature now that
        // the per-asset overload (added in §A.2) shares the name.
        s[7] = bytes4(keccak256("getRevenueStats(uint256)"));
        s[8] = MetricsFacet.getActiveLoansPaginated.selector;
        s[9] = MetricsFacet.getActiveOffersByAsset.selector;
        s[10] = MetricsFacet.getLoanSummary.selector;
        s[11] = MetricsFacet.getVaultStats.selector;
        s[12] = MetricsFacet.getNFTRentalDetails.selector;
        s[13] = MetricsFacet.getTotalNFTsInVaultByCollection.selector;
        s[14] = MetricsFacet.getUserSummary.selector;
        s[15] = MetricsFacet.getUserActiveLoans.selector;
        s[16] = MetricsFacet.getUserActiveOffers.selector;
        s[17] = MetricsFacet.getUserNFTsInVault.selector;
        s[18] = MetricsFacet.getProtocolHealth.selector;
        s[19] = MetricsFacet.getBlockTimestamp.selector;
        // Reverse-index enumeration (no event-scan dependency).
        s[20] = MetricsFacet.getGlobalCounts.selector;
        s[21] = MetricsFacet.getUserLoanCount.selector;
        s[22] = MetricsFacet.getUserOfferCount.selector;
        s[23] = MetricsFacet.isOfferCancelled.selector;
        s[24] = MetricsFacet.getUserLoansPaginated.selector;
        s[25] = MetricsFacet.getUserOffersPaginated.selector;
        s[26] = MetricsFacet.getUserLoansByStatusPaginated.selector;
        s[27] = MetricsFacet.getUserOffersByStatePaginated.selector;
        s[28] = MetricsFacet.getAllLoansPaginated.selector;
        s[29] = MetricsFacet.getAllOffersPaginated.selector;
        s[30] = MetricsFacet.getLoansByStatusPaginated.selector;
        s[31] = MetricsFacet.getOffersByStatePaginated.selector;
        // Range Orders Phase 1 — asset-agnostic paginated active-offer
        // scan, symmetric with `getActiveLoansPaginated`. Consumed by
        // the keeper-bot's `offerMatcher` detector to enumerate the
        // order book each tick.
        s[32] = MetricsFacet.getActiveOffersPaginated.selector;
        s[33] = MetricsFacet.getLifetimeLendingAssets.selector; // #1832
        // AnalyticalGettersDesign §3.2 — rolling-window per-asset
        // treasury accrual. Overload of the legacy
        // `getRevenueStats(uint256)` at index 7; selector hashed
        // explicitly because `.selector` is ambiguous on overloads.
        s[34] = bytes4(keccak256("getRevenueStats(address,uint16)"));
        s[35] = MetricsFacet.getActiveOffersByAssetPair.selector;
        // Struct-array variant of getUserOffersPaginated — one round
        // trip returns full Offer rows so the frontend skips the
        // multicall fan-out for per-user offer detail tables.
        s[36] = MetricsFacet.getUserAllOffersWithDetails.selector;
        // OfferBook 2-filter UX skinny-ranking view — surfaces the
        // sort-relevant subset of every active offer in a
        // (lending, collateral) pair so the frontend can sort across
        // the entire bucket without per-offer hydration. Pairs with
        // {getActiveOffersByAssetPair} (id-only) and {getOffer}
        // (full struct, single id).
        s[37] = MetricsFacet.getActiveOffersByAssetPairRanked.selector;

        // §8b — NFT-holder-keyed enumeration (secondary-market-safe).
        // Mirrors `userLoanIds`/`userOfferIds` views above but uses
        // ERC721Enumerable + reverse maps so secondary-market recipients
        // are included. See MetricsFacet:734-ish "§8b" block.
        s[38] = MetricsFacet.getUserPositionLoans.selector;
        s[39] = MetricsFacet.getUserPositionOffers.selector;
        // PR3 of internal-match work (2026-05-15) — paginated
        // active-loan view filtered by current LTV. Internal-match
        // bots use this per block to discover candidates; returns
        // empty while `internalMatchEnabled == false`.
        s[40] = MetricsFacet.getMatchEligibleLoans.selector;
        // #407 (2026-06-12) — Vault encumbrance sub-ledger read
        // surface. Provability views for the per-loan collateral
        // lien (and future offer-principal lock) work.
        s[41] = MetricsFacet.getLoanCollateralLien.selector;
        s[42] = MetricsFacet.getOfferPrincipalLien.selector;
        s[43] = MetricsFacet.getEncumbered.selector;
        s[44] = MetricsFacet.getFreeBalance.selector;
        // #769 — paginated forms of the §8b position views, so a wallet griefed
        // with a huge position-NFT inventory can't make the unbounded
        // balanceOf-loop `eth_call` revert and break the holder's reads.
        s[45] = MetricsFacet.getUserPositionLoansPaginated.selector;
        s[46] = MetricsFacet.getUserPositionOffersPaginated.selector;
        // #955 (#921 item 4) — single-offer canonical lifecycle state, so a
        // Scenario-A consumed-by-sale terminal is visible to integrators without
        // the `ownerOf`-liveness heuristic.
        s[47] = MetricsFacet.getOfferState.selector;
        s[48] = MetricsFacet.isSaleVehicleLoan.selector; // #1503 item 26
    }

    /// AnalyticalGettersDesign §3.1 — per-user dashboard surface. One
    /// scalar snapshot, two paged counts and paginated lists collapse the
    /// frontend Dashboard's 13-RPC first-load into 3 calls.
    function _getMetricsDashboardSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](12);
        s[0] = MetricsDashboardFacet.getUserDashboardSnapshot.selector;
        s[1] = MetricsDashboardFacet.getUserDashboardLoans.selector;
        s[2] = MetricsDashboardFacet.getUserDashboardOffers.selector;
        s[3] = MetricsDashboardFacet.getUserDashboardClaimables.selector;
        s[4] = MetricsDashboardFacet.getUserDashboardLoansBothSides.selector;
        // Public pagination cap — exposed on the Diamond so a UI can
        // size its page requests. Was missed in this cut list; surfaced
        // by the Issue #71 selector-coverage guardrail. `MAX_PAGE_LIMIT`
        // is a `public constant`; its auto-getter has no type-level
        // `.selector`, so the signature is hashed directly.
        s[5] = bytes4(keccak256("MAX_PAGE_LIMIT()"));
        // #1025 — bulk wallet-dashboard batch-by-id views + their public cap.
        s[6] = MetricsDashboardFacet.getOffersWithState.selector;
        s[7] = MetricsDashboardFacet.getLoansBatch.selector;
        // `MAX_BATCH_IDS` is likewise a `public constant`; hash its signature.
        s[8] = bytes4(keccak256("MAX_BATCH_IDS()"));
        // #3214 — the claim-pending rule per position.
        s[9] = MetricsDashboardFacet.getClaimPendingBatch.selector;
        // The snapshot's counts, one page at a time.
        s[10] = MetricsDashboardFacet.countUserDashboardPositions.selector;
        s[11] = MetricsDashboardFacet.countUserDashboardOffers.selector;
    }

    /// Phase 4.1 / #3734 / #3864 — Terms of Service: acceptance (own
    /// transaction), announced versions, the network's closing switch, and
    /// the opening rule every opening step self-calls (`requireMayOpen`; the
    /// Terms part alone is `requireCurrentTerms`). Nothing is checked while
    /// no version is in force and the network is open (the default at deploy).
    function _getLegalSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](24);
        s[0] = LegalFacet.acceptTerms.selector;
        s[1] = LegalFacet.announceTos.selector;
        s[2] = LegalFacet.withdrawTosAnnouncement.selector;
        s[3] = LegalFacet.requireCurrentTerms.selector;
        s[4] = LegalFacet.isTermsCurrent.selector;
        s[5] = LegalFacet.openingBlocker.selector;
        s[6] = LegalFacet.hasAcceptedCurrentTerms.selector;
        s[7] = LegalFacet.getCurrentTos.selector;
        s[8] = LegalFacet.getAnnouncedTos.selector;
        s[9] = LegalFacet.getUserTosAcceptance.selector;
        s[10] = LegalFacet.getUserTosAcceptanceOf.selector;
        s[11] = bytes4(keccak256("MIN_TOS_NOTICE()"));
        s[12] = LegalFacet.publishTos.selector;
        s[13] = LegalFacet.announceTosMinimum.selector;
        s[14] = LegalFacet.getTosVersions.selector;
        s[15] = LegalFacet.getTosVersionInForceAt.selector;
        s[16] = LegalFacet.getUserAcceptedTosVersions.selector;
        s[17] = bytes4(keccak256("MAX_TOS_WINDOW()"));
        s[18] = LegalFacet.requireMayOpen.selector;
        s[19] = LegalFacet.mayOpen.selector;
        s[20] = LegalFacet.setNetworkClosing.selector;
        s[21] = LegalFacet.getNetworkClosing.selector;
        s[22] = LegalFacet.reopenNetworkIfClosingCount.selector;
        s[23] = LegalFacet.getNetworkClosingCount.selector;
    }
}
