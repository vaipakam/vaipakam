// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OracleFacet} from "../../src/facets/OracleFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {ProfileFacet} from "../../src/facets/ProfileFacet.sol";
import {VaipakamNFTFacet} from "../../src/facets/VaipakamNFTFacet.sol";
import {RiskPreviewFacet} from "../../src/facets/RiskPreviewFacet.sol";
import {SaleAdmissionFacet} from "../../src/facets/SaleAdmissionFacet.sol";
import {IntentPreviewFacet} from "../../src/facets/IntentPreviewFacet.sol";
import {OfferPreviewFacet} from "../../src/facets/OfferPreviewFacet.sol";
import {RepayPeriodicFacet} from "../../src/facets/RepayPeriodicFacet.sol";
import {EncumbranceMutateFacet} from "../../src/facets/EncumbranceMutateFacet.sol";
import {FallbackCustodyFacet} from "../../src/facets/FallbackCustodyFacet.sol";
import {SwapAttemptFacet} from "../../src/facets/SwapAttemptFacet.sol";
import {TreasuryFeeFacet} from "../../src/facets/TreasuryFeeFacet.sol";
import {NumeraireValueFacet} from "../../src/facets/NumeraireValueFacet.sol";
import {NotificationFeeFacet} from "../../src/facets/NotificationFeeFacet.sol";
import {SaleExitVerdictFacet} from "../../src/facets/SaleExitVerdictFacet.sol";
import {SellerClaimFacet} from "../../src/facets/SellerClaimFacet.sol";
import {LenderRecoveryFacet} from "../../src/facets/LenderRecoveryFacet.sol";
import {RefinancePayoffFacet} from "../../src/facets/RefinancePayoffFacet.sol";
import {ForcedSaleFacet} from "../../src/facets/ForcedSaleFacet.sol";
import {ForcedSalePreviewFacet} from "../../src/facets/ForcedSalePreviewFacet.sol";

/**
 * @title  FacetSelectors
 * @notice Single source of truth for the FULL external selector set of the
 *         facets that the curated redeploy / replace scripts cut. Findings
 *         #778 (`ReplaceStaleFacets` Oracle 4/18 + VaultFactory 27/29) and
 *         #779 (`RedeployFacets` ProfileFacet 15/25) traced a split-Diamond
 *         hazard to those scripts hand-listing PARTIAL selector subsets that
 *         drifted from the canonical facet surface: a `Replace` cut of a
 *         subset leaves the unlisted selectors pointed at stale bytecode.
 *
 * @dev    A `Replace` cut MUST carry a facet's whole routed surface, so these
 *         getters return the COMPLETE selector list per facet. The upgrade
 *         scripts consume these instead of local arrays, and
 *         `test/deploy/RedeploySelectorParityTest` asserts each list here
 *         equals the facet's compiled-ABI `methodIdentifiers` — so a facet
 *         growing a new external function fails CI until this single list is
 *         updated, rather than silently splitting a live Diamond.
 *
 *         Scope: the facets flagged by #778/#779 (Oracle, VaultFactory,
 *         Profile). `DeployDiamond`/`HelperTest` keep their own lists — each
 *         already pinned to the same compiled-ABI ground truth by
 *         `SelectorCoverageTest` / direct test use, so they cannot drift from
 *         this library. Folding those consumers onto this library too is a
 *         mechanical follow-up (noted in #778/#779).
 */
library FacetSelectors {
    /// @notice Full external selector surface of {OracleFacet} (21).
    /// @dev    #3272 part 2 retired `getSequencerUptimeFeed`: the feed is the
    ///         price guard's `SequencerFeed` entry.
    function oracle() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](26);
        s[0] = OracleFacet.checkLiquidity.selector;
        s[1] = OracleFacet.getAssetPrice.selector;
        s[2] = OracleFacet.calculateLTV.selector;
        s[3] = OracleFacet.checkLiquidityOnActiveNetwork.selector;
        s[4] = OracleFacet.getAssetRiskProfile.selector;
        s[5] = OracleFacet.getIlliquidAssets.selector;
        s[6] = OracleFacet.isAssetSupported.selector;
        s[7] = OracleFacet.sequencerHealthy.selector;
        s[8] = OracleFacet.captureDailyPriceSnapshot.selector;
        s[9] = OracleFacet.getHistoricalAssetPrice.selector;
        s[10] = OracleFacet.getLiquidityTier.selector;
        s[11] = OracleFacet.getEffectiveLiquidityTier.selector;
        s[12] = OracleFacet.tryGetAssetPrice.selector;
        s[13] = OracleFacet.refreshTierLtvCache.selector;
        s[14] = OracleFacet.getTierLtvCacheEntry.selector;
        s[15] = OracleFacet.getEffectiveTierMaxInitLtvBps.selector;
        s[16] = OracleFacet.countLiveSecondaryOracleFeeds.selector;
        s[17] = OracleFacet.getAssetPriceStatus.selector;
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

    /// @notice Full external selector surface of {VaultFactoryFacet} (34).
    /// @dev    Sourced from the compiled ABI (`forge inspect VaultFactoryFacet
    ///         methodIdentifiers`), NOT from any prior hand-list — the parallel
    ///         lists in HelperTest / the scripts were both missing
    ///         `getDiamondAddress` and `vaultSetNFTUser1155` (the exact drift
    ///         #778 warns about). The parity test keeps this list == the ABI.
    function vaultFactory() internal pure returns (bytes4[] memory s) {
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
        s[11] = VaultFactoryFacet.vaultGetNFTQuantity.selector;
        s[12] = VaultFactoryFacet.getUserVaultAddress.selector;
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

    /// @notice Full external selector surface of {ProfileFacet} (34).
    function profile() internal pure returns (bytes4[] memory s) {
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
        s[14] = ProfileFacet.isApprovedKeeper.selector;
        s[15] = ProfileFacet.getApprovedKeepers.selector;
        s[16] = ProfileFacet.setLoanKeeperEnabled.selector;
        s[17] = ProfileFacet.setOfferKeeperEnabled.selector;
        s[18] = ProfileFacet.setSanctionsOracle.selector;
        s[19] = ProfileFacet.getSanctionsOracle.selector;
        s[20] = ProfileFacet.isSanctionedAddress.selector;
        s[21] = ProfileFacet.setKeeperActions.selector;
        s[22] = ProfileFacet.getKeeperActions.selector;
        s[23] = ProfileFacet.isLoanKeeperEnabled.selector;
        s[24] = ProfileFacet.isOfferKeeperEnabled.selector;
        // #1123 — confirmed-flagged registry sync + read + self-only movement-gate host.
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
        // #3974 — the strict opening screen's marker.
        s[32] = ProfileFacet.sanctionsOpeningScreenStrict.selector;
        s[33] = ProfileFacet.latchOfferKeepersToLoan.selector;
        // The opening steps' own read: the whole screen (PLT-067).
        s[34] = ProfileFacet.openingSanctionsStatus.selector;
    }

    /// @notice Full external selector surface of {VaipakamNFTFacet} (26) — mirrors
    ///         `DeployDiamond._getNftSelectors`. #1123 wires the fail-closed
    ///         movement gate INLINE into `transferFrom`/`safeTransferFrom`, so a
    ///         curated redeploy MUST re-cut this facet or raw transfers stay on the
    ///         old fail-open bytecode. The token's metadata selectors moved to
    ///         VaipakamNFTMetadataFacet (#2957); `RedeployFacets` refuses a
    ///         Diamond from before that split.
    function vaipakamNFT() internal pure returns (bytes4[] memory s) {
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

    /// @notice Full external selector surface of {RiskPreviewFacet} (8) —
    ///         mirrors `DeployDiamond._getRiskPreviewFacetSelectors`.
    ///
    /// @dev    #1649 / #3326. This facet is not itself refreshed for its own
    ///         sake by the curated scripts; it is here because OTHER facets
    ///         they refresh cross-call it (the match core's hosts ask
    ///         `initRiskBounds`). The sale reads it carried until #3843
    ///         (`saleAdmission`, `quoteSellerBounds`, `getSaleListingBounds`)
    ///         are on `SaleAdmissionFacet` now; see {saleAdmission} for why
    ///         the curated scripts must route them. `previewIntent` is on
    ///         `IntentPreviewFacet` since #3843 too; see {intentPreview}.
    ///
    ///         Consumers partition this list by live routing (Add the unrouted,
    ///         Replace the routed), so it is correct against an older diamond
    ///         and a current one alike.
    function riskPreview() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](8);
        s[0] = RiskPreviewFacet.previewOfferAcceptBlock.selector;
        s[1] = RiskPreviewFacet.assertMatchAllowed.selector;
        s[2] = RiskPreviewFacet.previewMatchRiskBlock.selector;
        s[3] = RiskPreviewFacet.assertObligationTransferAllowed.selector;
        s[4] = RiskPreviewFacet.acceptMidTierAckPair.selector;
        s[5] = RiskPreviewFacet.previewCreatorBlock.selector;
        // #3577 — the risk gate a fill of a not-yet-stored signed order faces.
        s[6] = RiskPreviewFacet.previewSignedOfferRiskBlocks.selector;
        // #3326 — the initiation risk bounds the match core reads by self-call
        // (moved here from OfferPreviewFacet in #3328).
        s[7] = RiskPreviewFacet.initRiskBounds.selector;
    }

    /// @notice Full external selector surface of {IntentPreviewFacet} (1) —
    ///         mirrors `DeployDiamond._getIntentPreviewSelectors`.
    ///
    /// @dev    #3843 split `previewIntent` off `RiskPreviewFacet`. It inlines
    ///         the shared match core (`LibOfferMatch`), so the curated scripts
    ///         that refresh the match hosts and RiskPreviewFacet carry it too.
    ///         Consumers partition this list by live routing: on a Diamond cut
    ///         before #3843 it is routed to `RiskPreviewFacet`, so it
    ///         partitions to Replace, which moves it to this facet.
    function intentPreview() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        s[0] = IntentPreviewFacet.previewIntent.selector;
    }

    /// @notice Full external selector surface of {SaleAdmissionFacet} (4) —
    ///         mirrors `DeployDiamond._getSaleAdmissionSelectors`.
    ///
    /// @dev    #3843 split these off `RiskPreviewFacet`; the reason they are
    ///         listed is unchanged (#1649). The sale hosts route their sale
    ///         paths through `saleAdmission` — the cross-call is inside
    ///         `LibSaleSolvency`, which INLINES into every caller
    ///         (`SaleExitVerdictFacet`, which both early-withdrawal entries
    ///         self-call, plus `OfferAcceptFacet` and `OfferPreviewFacet`), so
    ///         the host set is "whoever calls that library", not a list any
    ///         compile checks. Refreshing ANY of those hosts WITHOUT routing
    ///         this selector installs sale entry points that cross-call an
    ///         unrouted selector, so every sale reverts `FunctionDoesNotExist`
    ///         through the Diamond fallback — new code live and broken.
    ///
    ///         A `Replace` cut must carry the WHOLE routed surface, so the two
    ///         listing reads ride with it. Consumers partition this list by live
    ///         routing: on a Diamond cut before #3843 all three are routed to
    ///         `RiskPreviewFacet`, so they partition to Replace, which moves
    ///         them to this facet.
    function saleAdmission() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = SaleAdmissionFacet.saleAdmission.selector;
        // #1503 item 4 — listing bounds quote.
        s[1] = SaleAdmissionFacet.quoteSellerBounds.selector;
        // #2672 — the figures a standing listing recorded.
        s[2] = SaleAdmissionFacet.getSaleListingBounds.selector;
        // #4537 — the listing half of OfferPreviewFacet.previewAccept.
        s[3] = SaleAdmissionFacet.previewListedLoan.selector;
        // What the loan's fees become when it is sold.
        s[4] = SaleAdmissionFacet.saleFees.selector;
    }

    /// @notice Full external selector surface of {RepayPeriodicFacet} (7).
    ///
    /// @dev    #1503 item 28, now #1209 / #1808. This facet is here for the
    ///         same reason {riskPreview} is — not for its own sake, but because
    ///         a curated refresh that leaves it behind produces a HALF-UPGRADED
    ///         protocol. It pays the lender side periodic interest through the
    ///         pay-or-freeze host, which since #1209 pays open seller claims
    ///         first; refreshed apart from the host and the sale routes, the
    ///         interest ledger would be kept by only some of the paths that
    ///         move interest. (Item 28's paid-through mark, the original
    ///         reason, is retired.)
    ///
    ///         Its selectors are UNCHANGED by that work; only its bytecode
    ///         moved. It is a plain Replace of the whole surface.
    function repayPeriodic() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](7);
        s[0] = RepayPeriodicFacet.autoDeductDaily.selector;
        s[1] = RepayPeriodicFacet.nextPeriodCheckpoint.selector;
        s[2] = RepayPeriodicFacet.previewPeriodicSettle.selector;
        s[3] = RepayPeriodicFacet.settlePeriodicInterest.selector;
        // #3681 — the one interest booking.
        s[4] = RepayPeriodicFacet.bookInterestPayment.selector;
        // #3779 — the interest so far, from a wallet.
        s[5] = RepayPeriodicFacet.payInterest.selector;
        // #3299 — the partial repayment preview.
        s[6] = RepayPeriodicFacet.previewPartialRepay.selector;
    }

    /// @notice Full external selector surface of {EncumbranceMutateFacet} (14).
    ///
    /// @dev    It hosted the pay-or-freeze entries every open-loan interest
    ///         payout went through until #3396 moved them to
    ///         SettlementLegFacet as `...OrPark` entries (deliver, or park a
    ///         leg the token refuses). The curated refreshes refuse a Diamond
    ///         that does not already route them (`PredatesHeldLegPark`), so the
    ///         six old selectors are never routed on a Diamond they cut.
    ///
    ///         Its SURFACE changed twice: #1503 item 28 retired the 3-argument
    ///         `holdActiveLenderResident` (the curated refresh still
    ///         Removes it wherever routed), and #1209 gave the resident and
    ///         payer entries the payout's gross and net interest. The curated
    ///         scripts refuse a Diamond from before #1209
    ///         (`PredatesInterestLedger`), so on every Diamond they cut the
    ///         #1209 selectors are already routed.
    function encumbranceMutate() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](14);
        s[0] = EncumbranceMutateFacet.createOfferPrincipalLien.selector;
        s[1] = EncumbranceMutateFacet.decrementOfferPrincipalLien.selector;
        s[2] = EncumbranceMutateFacet.getTierExclusion.selector;
        s[3] = EncumbranceMutateFacet.getVpfiOwedToOthers.selector;
        s[4] = EncumbranceMutateFacet.incrementOfferPrincipalLien.selector;
        s[5] = EncumbranceMutateFacet.recordSanctionsFrozenClaimant.selector;
        s[6] = EncumbranceMutateFacet.recordSanctionsFrozenClaimantBoth.selector;
        s[7] = EncumbranceMutateFacet.refreshTierExclusion.selector;
        s[8] = EncumbranceMutateFacet.releaseOfferPrincipalLien.selector;
        s[9] = EncumbranceMutateFacet.syncTierExclusion.selector;
        s[10] = EncumbranceMutateFacet.terminalize.selector;
        s[11] = EncumbranceMutateFacet.terminalizeFromAny.selector;
        // #4537 — a closing repayment's return of the collateral.
        s[12] = EncumbranceMutateFacet.returnBorrowerCollateral.selector;
        // An obligation handover's return to the exiting borrower.
        s[13] = EncumbranceMutateFacet.returnHandedOverCollateral.selector;
    }

    /// @notice #1503 item 28 — the RETIRED 3-argument
    ///         `holdActiveLenderResident` selector, for the Remove leg of
    ///         a curated refresh against a pre-item-28 Diamond.
    /// @dev    Computed from the signature rather than referenced through the
    ///         type, because the 3-argument overload no longer exists in source.
    function retiredResidentPayoutSelector() internal pure returns (bytes4) {
        return bytes4(keccak256("holdActiveLenderResident(uint256,address,uint256)"));
    }

    /// @notice #1980 — the RETIRED `ClaimFacet.getBorrowerLifRebate(uint256)`
    ///         selector (the borrower LIF VPFI-custody rebate view), for the
    ///         Remove leg of a curated refresh against a Diamond that still
    ///         routes it.
    function retiredBorrowerLifRebateSelector() internal pure returns (bytes4) {
        return bytes4(keccak256("getBorrowerLifRebate(uint256)"));
    }

    /// @notice #2459 r4 — the RETIRED six-argument `previewIntent` selector, for
    ///         the Remove leg of a curated refresh against a Diamond that still
    ///         routes it. The preview gained the route's outer initiator, so its
    ///         selector changed; left routed, the old entry would stay live on the
    ///         old build beside the new one.
    /// @dev    Computed from the signature: the overload no longer exists in source.
    function retiredPreviewIntentSelector() internal pure returns (bytes4) {
        return bytes4(keccak256("previewIntent(address,address,address,address,uint256,uint256)"));
    }

    /// @notice #2696 — the RETIRED four-argument `RiskFacet.updateRiskParams`
    ///         selector, for the Remove leg of a curated refresh against a
    ///         Diamond that still routes it. The setter dropped the reserve
    ///         factor (nothing read it), so its selector changed; left routed,
    ///         the old entry would stay live on the old build and keep writing
    ///         the retired field.
    /// @dev    Computed from the signature: the overload no longer exists in source.
    function retiredUpdateRiskParamsSelector() internal pure returns (bytes4) {
        return bytes4(keccak256("updateRiskParams(address,uint256,uint256,uint256)"));
    }

    /// @notice #4525 — the RETIRED three-argument `RiskFacet.updateRiskParams`
    ///         selector, for the same Remove leg: the setter dropped the
    ///         collateral's reward limit, which is its own fee setting now
    ///         (`FeeLevelsFacet.setAssetRewardCapBps`).
    /// @dev    Computed from the signature: the overload no longer exists in source.
    function retiredUpdateRiskParamsWithBonusSelector() internal pure returns (bytes4) {
        return bytes4(keccak256("updateRiskParams(address,uint256,uint256)"));
    }

    /// @notice K1 (KeeperApprovalsReviewDesign section 4) retired
    ///         `PrecloseOffsetFacet.completeOffset`, the external recovery
    ///         entry: an accept completes the offset in the same transaction.
    ///         The curated refresh removes it wherever it is still routed.
    function retiredCompleteOffsetSelector() internal pure returns (bytes4) {
        return bytes4(keccak256("completeOffset(uint256)"));
    }

    /// @notice The forced-sale entry points whose signatures #2796 changed.
    ///         The three forced-sale entries gained the caller's quoted sell
    ///         amount, and the host's periodic-only settlement entry gave way
    ///         to the one sale entry every forced sale uses. A `Replace` of
    ///         the new surfaces leaves each old selector routed to the OLD
    ///         build, which would sell the whole collateral on the old
    ///         waterfall; a curated refresh Removes whichever are routed.
    /// @dev    Computed from the signatures: none exists in source any more.
    function retiredForcedSaleSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](4);
        s[0] = bytes4(keccak256("triggerLiquidation(uint256,(uint256,bytes)[])"));
        s[1] = bytes4(keccak256("triggerDefault(uint256,(uint256,bytes)[])"));
        s[2] = bytes4(keccak256("settlePeriodicInterest(uint256,(uint256,bytes)[])"));
        s[3] = bytes4(keccak256(
            "settlePeriodicSale(uint256,(uint256,uint256,uint256,uint256,bool),uint256,(uint256,bytes)[],address)"
        ));
    }

    /// @notice The ETH·day recycle-tariff setter #2489 DELETED from `ConfigFacet`
    ///         (its slot is retained, dead; security review of #2489). A
    ///         `Replace` of the new surface leaves it routed to the OLD
    ///         bytecode unless it is Removed — the split Diamond by the opposite
    ///         door (CLAUDE.md "Deleting or renaming a function"). No caller
    ///         exists, so a curated refresh may retire it on its own.
    ///         `RefreshAllFacetsInPlace` sweeps it from the loupe itself.
    function retiredTariffSetterSelector() internal pure returns (bytes4) {
        return bytes4(keccak256("setRecycleTariffKPer1e18EthDay(uint256)"));
    }

    /// @notice #2812 — the range master flags' setters and getters, DELETED
    ///         from `ConfigFacet` (owner decision 2026-10-25: ranged offers are
    ///         always on; the storage slots are retained, dead). A `Replace` of
    ///         the new surface leaves them routed to the OLD bytecode unless they
    ///         are Removed — the split Diamond by the opposite door (CLAUDE.md
    ///         "Deleting or renaming a function"). No contract calls any of them,
    ///         so a curated refresh may retire them on its own.
    ///         `RefreshAllFacetsInPlace` sweeps them from the loupe itself.
    /// @dev    Computed from the signatures: none of them exists in source.
    function retiredRangeFlagSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](6);
        s[0] = bytes4(keccak256("setRangeAmountEnabled(bool)"));
        s[1] = bytes4(keccak256("setRangeRateEnabled(bool)"));
        s[2] = bytes4(keccak256("setRangeCollateralEnabled(bool)"));
        s[3] = bytes4(keccak256("getRangeAmountEnabled()"));
        s[4] = bytes4(keccak256("getRangeRateEnabled()"));
        s[5] = bytes4(keccak256("getMasterFlags()"));
    }

    /// @notice The pre-#1949 shapes of `OfferCreateFacet.createSignedOfferVault`
    ///         / `createSignedOfferWallet`, which gained a trailing `MakerFull`
    ///         in #2489. These are NOT retired by a curated refresh (Codex #2489
    ///         r12): their callers — `SignedOfferFacet`, `OfferMatchFacet`,
    ///         `OfferMatchIntentFacet` — self-call them by selector and are not
    ///         in `ReplaceStaleFacets`' set, so removing the old shapes there
    ///         would leave every signed accept / match reverting
    ///         `FunctionDoesNotExist` after a "successful" refresh, while
    ///         leaving them would split `OfferCreateFacet` across two builds.
    ///         A Diamond still routing either is pre-#1949 and takes the
    ///         COMPLETE refresh; `ReplaceStaleFacets` refuses it by name.
    function pre1949SignedOfferSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = bytes4(
            keccak256(
                "createSignedOfferVault(address,(uint8,address,uint256,uint256,address,uint256,uint256,uint8,uint256,uint256,bool,address,uint8,uint256,uint256,bool,uint256,uint256,uint256,uint8,uint64,uint8,bool,bool,uint256,bool))"
            )
        );
        s[1] = bytes4(
            keccak256(
                "createSignedOfferWallet(address,(uint8,address,uint256,uint256,address,uint256,uint256,uint8,uint256,uint256,bool,address,uint8,uint256,uint256,bool,uint256,uint256,uint256,uint8,uint64,uint8,bool,bool,uint256,bool),((address,uint256),uint256,uint256),bytes32,bytes)"
            )
        );
    }

    /// @notice Full external selector surface of {OfferPreviewFacet} (3).
    ///         #4475 moved the two cadence checks to `CadenceAdmissionFacet`.
    ///
    /// @dev    #1649. Paired with {riskPreview} for the same reason, one step
    ///         milder. `ReplaceStaleFacets` refreshes `OfferAcceptFacet`, which
    ///         after #1503 REFUSES a sale that fails admission. Leaving the
    ///         preview on stale bytecode does not break routing — it quotes the
    ///         accept as fine and lets the transaction revert, which is exactly
    ///         the preview/accept divergence #1503 exists to remove,
    ///         reintroduced by a partial refresh.
    function offerPreview() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = OfferPreviewFacet.previewAccept.selector;
        s[1] = OfferPreviewFacet.previewSignedOfferAccept.selector;
    }

    /// @notice Full external selector surface of {FallbackCustodyFacet} (8).
    ///
    /// @dev    #1566 slice 2. The fallback flows - entering the fallback, the
    ///         retried swap and the disposal of the fallback collateral - moved
    ///         out of `RiskFacet`, `DefaultedFacet` and `ClaimFacet` into this
    ///         host, which those three reach by self-call. A curated refresh of
    ///         the three WITHOUT this facet installs code that calls selectors
    ///         nothing routes: a liquidation or default whose swap fails, and
    ///         every claim of a fallback-pending loan, would revert
    ///         `FunctionDoesNotExist` through the Diamond fallback - the
    ///         half-applied family #658 and #1649 document. `RedeployFacets`
    ///         therefore cuts it from this list.
    ///
    ///         This is also the ONLY copy of the list. `DeployDiamond`
    ///         (`_getFallbackCustodySelectors`, which `RefreshAllFacetsInPlace`
    ///         inherits) and `HelperTest` (`getFallbackCustodyFacetSelectors`,
    ///         which every test Diamond cuts) return it rather than keeping
    ///         their own, so the deploy, the in-place refresh, the curated
    ///         refresh and the tests cannot disagree about the surface, and
    ///         `RedeploySelectorParityTest` pins it to the compiled ABI.
    function fallbackCustody() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](8);
        s[0] = FallbackCustodyFacet.enterFallback.selector;
        s[1] = FallbackCustodyFacet.retryFallbackSwap.selector;
        s[2] = FallbackCustodyFacet.disposeFallbackCustody.selector;
        s[3] = FallbackCustodyFacet.getFallbackCustody.selector;
        // #3865 — the dated in-kind finish, its date and its setting.
        s[4] = FallbackCustodyFacet.finishFallbackInKind.selector;
        s[5] = FallbackCustodyFacet.getFallbackEnd.selector;
        s[6] = FallbackCustodyFacet.setFallbackEndWaitDays.selector;
        s[7] = FallbackCustodyFacet.getFallbackEndWaitDays.selector;
    }

    /// @notice Full external selector surface of {SwapAttemptFacet} (1).
    ///
    /// @dev    #2472. Every facet that sells through `LibSwap`'s failover —
    ///         `RiskFacet`, `DefaultedFacet`, `ForcedSaleFacet` (the periodic
    ///         settlement's sale, #2795) and `FallbackCustodyFacet` among the
    ///         ones `RedeployFacets` refreshes
    ///         — runs each attempt by self-calling this selector. A curated
    ///         refresh of those WITHOUT this facet installs code whose every
    ///         attempt finds no host; `LibSwap` refuses that by name
    ///         (`SwapAttemptHostMissing`) instead of reading it as "no route
    ///         filled", but every liquidation would still revert until the
    ///         host is cut. `RedeployFacets` therefore cuts it from this list.
    ///
    ///         The ONLY copy of the list, as for {fallbackCustody}:
    ///         `DeployDiamond` (`_getSwapAttemptSelectors`) and `HelperTest`
    ///         (`getSwapAttemptFacetSelectors`) return it, and
    ///         `RedeploySelectorParityTest` pins it to the compiled ABI.
    function swapAttempt() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](1);
        s[0] = SwapAttemptFacet.swapAttempt.selector;
    }

    /// @notice Full external selector surface of {TreasuryFeeFacet} (3).
    ///
    /// @dev    #2440. Every facet that charges a fee from a payer's wallet or
    ///         a user's vault, or settles a treasury share the Diamond holds,
    ///         moves it into the treasury by self-calling one of these
    ///         selectors — `DefaultedFacet`, `PrecloseFacet`,
    ///         `RefinanceFacet`, `EarlyWithdrawalFacet` and
    ///         `RepayPeriodicFacet` among the ones `RedeployFacets` refreshes,
    ///         and `OfferAcceptFeeFacet` among `ReplaceStaleFacets`'. A curated
    ///         refresh of those WITHOUT this facet installs code whose every
    ///         fee reverts `FunctionDoesNotExist` at the self-call, so both
    ///         scripts cut it.
    ///
    ///         The ONLY copy of the list, as for {swapAttempt}:
    ///         `DeployDiamond` (`_getTreasuryFeeSelectors`) and `HelperTest`
    ///         (`getTreasuryFeeFacetSelectors`) return it, and
    ///         `RedeploySelectorParityTest` pins it to the compiled ABI.
    function treasuryFee() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = TreasuryFeeFacet.collectFeeFromPayer.selector;
        s[1] = TreasuryFeeFacet.collectFeeFromVault.selector;
        s[2] = TreasuryFeeFacet.collectFeeFromDiamond.selector;
        s[3] = TreasuryFeeFacet.getReservePartHeldByTreasury.selector;
        s[4] = TreasuryFeeFacet.pushFromDiamond.selector;
    }

    /// @notice Full external selector surface of {NotificationFeeFacet} (3).
    ///
    /// @dev    #2769. The paid-notification fee: the billing role's charge and
    ///         the wallet's own consent to it, moved together off `LoanFacet`
    ///         and `ProfileFacet` (selectors unchanged). `RedeployFacets`
    ///         refreshes `LoanFacet` and `ProfileFacet`, so it cuts this host
    ///         in the same cut: a Diamond that still routes the charge to an
    ///         old `LoanFacet` would otherwise keep billing on that code.
    ///
    ///         The ONLY copy of the list, as for {treasuryFee}:
    ///         `DeployDiamond` (`_getNotificationFeeSelectors`) and
    ///         `HelperTest` (`getNotificationFeeFacetSelectors`) return it,
    ///         and `RedeploySelectorParityTest` pins it to the compiled ABI.
    function notificationFee() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = NotificationFeeFacet.markNotifBilled.selector;
        s[1] = NotificationFeeFacet.setNotificationFeeConsent.selector;
        s[2] = NotificationFeeFacet.getNotificationFeeConsent.selector;
    }

    /// @notice Full external selector surface of {SaleExitVerdictFacet} (4).
    ///
    /// @dev    #1841. The one classifier of a lender sale exit: the chooser's
    ///         view and the guard `EarlyWithdrawalFacet` and
    ///         `EarlyWithdrawalDirectFacet` self-call before they move funds.
    ///         `RedeployFacets` refreshes both sale facets, so it cuts this host
    ///         in the same cut: a sale facet refreshed without it reverts
    ///         `FunctionDoesNotExist` on every sale.
    ///
    ///         The ONLY copy of the list, as for {notificationFee}:
    ///         `DeployDiamond` (`_getSaleExitVerdictSelectors`) and `HelperTest`
    ///         (`getSaleExitVerdictFacetSelectors`) return it, and
    ///         `RedeploySelectorParityTest` pins it to the compiled ABI.
    function saleExitVerdict() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = SaleExitVerdictFacet.saleExitVerdict.selector;
        s[1] = SaleExitVerdictFacet.requireSaleExitOpen.selector;
        s[2] = SaleExitVerdictFacet.requireSaleAdmission.selector;
        // #3308 — the loan's linked sale listing.
        s[3] = SaleExitVerdictFacet.getLoanSaleOffer.selector;
        // #3188 — the loan's linked preclose offset.
        s[4] = SaleExitVerdictFacet.getLoanOffsetOffer.selector;
    }

    /// @notice Full external selector surface of {SellerClaimFacet} (10).
    ///
    /// @dev    #1209 / #1808. The seller-claim host: the seller-first payout
    ///         and the terminal split every interest path and ClaimFacet
    ///         self-call, the sale-time settlement of parked interest, the
    ///         seller's own claim, and the ledger views. No
    ///         curated script cuts it: they all refuse a Diamond that predates
    ///         it (`PredatesInterestLedger`), so it reaches a chain by fresh
    ///         deploy or the all-facets refresh.
    ///
    ///         The ONLY copy of the list: `DeployDiamond`
    ///         (`_getSellerClaimSelectors`) and `HelperTest`
    ///         (`getSellerClaimFacetSelectors`) return it, and
    ///         `RedeploySelectorParityTest` pins it to the compiled ABI.
    function sellerClaim() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](10);
        s[0] = SellerClaimFacet.paySellersFirst.selector;
        s[1] = SellerClaimFacet.payRecoveryShare.selector;
        s[2] = SellerClaimFacet.claimAsSeller.selector;
        s[3] = SellerClaimFacet.getInterestLedger.selector;
        s[4] = SellerClaimFacet.getSellerInterestHeld.selector;
        s[5] = SellerClaimFacet.settleParkedInterestAtSale.selector;
        s[6] = SellerClaimFacet.getParkedSellerShare.selector;
        s[7] = SellerClaimFacet.paySellersFromVault.selector;
        // A share the token refused: its attempt, its release, its read.
        s[8] = SellerClaimFacet.moveSellerShare.selector;
        s[9] = SellerClaimFacet.releaseParkedSellerShare.selector;
    }

    /// @notice Full external selector surface of {LenderRecoveryFacet} (5):
    ///         what a loan's lender side recovered, divided between the holder
    ///         and the past sellers. The ONLY copy of the list, as above.
    function lenderRecovery() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = LenderRecoveryFacet.resolveSellerClaims.selector;
        s[1] = LenderRecoveryFacet.takeFromLatePayment.selector;
        s[2] = LenderRecoveryFacet.principalSetAside.selector;
        s[3] = LenderRecoveryFacet.getSellersShareOfLenderClaim.selector;
        s[4] = LenderRecoveryFacet.getSellersShareOfBasketSlices.selector;
    }

    /// @notice Full external selector surface of {RefinancePayoffFacet} (3):
    ///         the borrower's payoff permit on a refinance request, its
    ///         removal, and the view that sizes it (#1558). No curated script
    ///         cuts it: `RedeployFacets` refuses a Diamond that does not
    ///         already route it (`PredatesRefinancePayoffPermit`), so it
    ///         reaches a chain by fresh deploy or the all-facets refresh.
    ///
    ///         The ONLY copy of the list: `DeployDiamond`
    ///         (`_getRefinancePayoffSelectors`) and `HelperTest`
    ///         (`getRefinancePayoffFacetSelectors`) return it, and
    ///         `RedeploySelectorParityTest` pins it to the compiled ABI.
    function refinancePayoff() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = RefinancePayoffFacet.setRefinancePayoffPermit.selector;
        s[1] = RefinancePayoffFacet.clearRefinancePayoffPermit.selector;
        s[2] = RefinancePayoffFacet.getRefinancePayoff.selector;
    }

    /// @notice Full external selector surface of {NumeraireValueFacet} (4).
    ///
    /// @dev    #2419. The one 1e18 valuation rule. `RiskFacet` (every LTV,
    ///         HF and partial-liquidation read), the facets that reach
    ///         `LibRiskMath`, and every KYC comparison (`Defaulted`,
    ///         `OfferAccept`, `RiskSplitLiquidation`, and `Loan`, `Preclose`
    ///         and `EarlyWithdrawalDirect` through `LibCompliance`) value
    ///         through these selectors by self-call —
    ///         among the facets the curated scripts refresh, `RiskFacet` and
    ///         `RiskPreviewFacet` in `RedeployFacets`, `OfferCreateFacet` and
    ///         `RiskPreviewFacet` in `ReplaceStaleFacets`. A curated refresh
    ///         of those WITHOUT this facet would revert `FunctionDoesNotExist`
    ///         on every health-factor read — every liquidation and every
    ///         borrow — so both scripts cut it.
    ///
    ///         The ONLY copy of the list, as for {treasuryFee}:
    ///         `DeployDiamond` (`_getNumeraireValueSelectors`) and `HelperTest`
    ///         (`getNumeraireValueFacetSelectors`) return it, and
    ///         `RedeploySelectorParityTest` pins it to the compiled ABI.
    function numeraireValue() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](4);
        s[0] = NumeraireValueFacet.getNumeraireValue.selector;
        s[1] = NumeraireValueFacet.getAmountForNumeraireValue.selector;
        s[2] = NumeraireValueFacet.getLiquidNumeraireValue.selector;
        s[3] = NumeraireValueFacet.getLiquidLoanValue.selector; // #4537
    }

    /// @notice Full external selector surface of {ForcedSaleFacet} (2).
    ///
    /// @dev    #2795 / #2796. The one forced-sale rule: size the sale to the
    ///         debt, sell it, and split the proceeds lender first.
    ///         `RepayPeriodicFacet` (the periodic-interest settlement),
    ///         `RiskFacet` and `RiskSplitLiquidationFacet` (the Health-Factor
    ///         liquidation) and `DefaultedFacet` (the liquid time-based
    ///         default) sell through `sellToNeed` by self-call, so a curated
    ///         refresh of any of them WITHOUT this facet reverts
    ///         `FunctionDoesNotExist` on every forced sale. `RedeployFacets`
    ///         therefore cuts it from this list.
    ///
    ///         The ONLY copy of the list, as for {swapAttempt}:
    ///         `DeployDiamond` (`_getForcedSaleSelectors`) and `HelperTest`
    ///         (`getForcedSaleFacetSelectors`) return it, and
    ///         `RedeploySelectorParityTest` pins it to the compiled ABI.
    function forcedSale() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = ForcedSaleFacet.sellToNeed.selector;
        s[1] = bytes4(keccak256("QUOTE_MARGIN_BPS()"));
        // #3538 — the sale's own frame while the fallback is not open.
        s[2] = ForcedSaleFacet.sellOrRefuse.selector;
    }

    /// @notice Full external selector surface of {ForcedSalePreviewFacet} (5).
    ///
    /// @dev    #3205 part 2 — the forced-sale previews, split off
    ///         ForcedSaleFacet along its read / write seam; both size through
    ///         `LibForcedSalePlan`. Refreshed with ForcedSaleFacet (one rule
    ///         read by both): `RedeployFacets` cuts it from this list.
    function forcedSalePreview() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = ForcedSalePreviewFacet.previewForcedSale.selector;
        // #2697 — the discounted liquidation's figures, read by its
        // flash-loan receiver inside the liquidating transaction.
        s[1] = ForcedSalePreviewFacet.previewDiscountedLiquidation.selector;
        // #3538 — where a loan stands on the way to the in-kind fallback.
        s[2] = ForcedSalePreviewFacet.getFallbackGate.selector;
        // The read that answers as a close-out would, and whether that answer
        // rests on one price source.
        s[3] = ForcedSalePreviewFacet.previewAsCloseOut.selector;
        s[4] = ForcedSalePreviewFacet.closeOutPriceBasis.selector;
    }
}
