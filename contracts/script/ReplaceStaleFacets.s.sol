// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {console} from "forge-std/console.sol";
// #1649 (Codex #1635 r5) — inherited for its SELECTOR LISTS, which are the
// authoritative surface of every facet the Diamond routes. This script used to
// hand-maintain its own lists and they had drifted badly: 34 of ConfigFacet's
// 90 selectors, 30 of OracleAdminFacet's 34, 4 of OfferCreateFacet's 7. Since a
// refresh re-points only the selectors it names, the omitted ones stayed on the
// PREVIOUS facet address — splitting one logical facet across two builds, which
// is precisely what a bytecode-refresh script exists to prevent. Reading the
// lists from the deploy script instead makes that drift structurally
// impossible rather than merely tested for.
import {DeployDiamond} from "./DeployDiamond.s.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {IDiamondLoupe} from "@diamond-3/interfaces/IDiamondLoupe.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferBookFacet} from "../src/facets/OfferBookFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {LegalFacet} from "../src/facets/LegalFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferAcceptFeeFacet} from "../src/facets/OfferAcceptFeeFacet.sol";
import {OfferAcceptTermsFacet} from "../src/facets/OfferAcceptTermsFacet.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {TreasuryFeeFacet} from "../src/facets/TreasuryFeeFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {LoanFiguresFacet} from "../src/facets/LoanFiguresFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {PriceGuardCrossing} from "./lib/PriceGuardCrossing.sol";
import {PayoutRuleCrossing} from "./lib/PayoutRuleCrossing.sol";
import {HeldLegParkCrossing} from "./lib/HeldLegParkCrossing.sol";
import {RiskPreviewFacet} from "../src/facets/RiskPreviewFacet.sol";
import {SaleAdmissionFacet} from "../src/facets/SaleAdmissionFacet.sol";
import {IntentPreviewFacet} from "../src/facets/IntentPreviewFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {CadenceAdmissionFacet} from "../src/facets/CadenceAdmissionFacet.sol";
import {RateModelFacet} from "../src/facets/RateModelFacet.sol";
import {Deployments} from "./lib/Deployments.sol";
import {Signers, Signer} from "./lib/Signers.sol";
import {StorageLayoutRecord} from "./lib/StorageLayoutRecord.sol";
import {InPlaceChange} from "./lib/InPlaceChange.sol";
import {FacetSelectors} from "./lib/FacetSelectors.sol";
import {RefinanceRecordRollout} from "./lib/RefinanceRecordRollout.sol";
import {TrackedHoldingRollout} from "./lib/TrackedHoldingRollout.sol";
import {ArtifactDeploy} from "./lib/ArtifactDeploy.sol";
import {SellerClaimFacet} from "../src/facets/SellerClaimFacet.sol";

/**
 * @title ReplaceStaleFacets
 * @notice Redeploys a curated facet set — OfferCreate, OfferAccept, Oracle,
 *         VaultFactory, Config, NumeraireConfig, OracleAdmin, (since #1649)
 *         RiskPreview + OfferPreview, and (since #3843) SaleAdmission + IntentPreview — and re-cuts every selector they own,
 *         choosing Add or Replace per selector from the target Diamond's live
 *         routing. Originally targeted the createOffer failure surfacing
 *         `CrossFacetCallFailed(string)` (0x573c3147) on Sepolia — that legacy
 *         error is only reachable through the non-typed `LibRevert.bubbleOnFailure`
 *         path, which current source no longer uses. Replacing these three
 *         facets with freshly-compiled bytecode removes any pre-refactor copy
 *         left on chain.
 *
 * @dev    PARTIAL refresh — NOT a fee-default rollout vehicle. This script
 *         redeploys only the facets listed above. A change to a `LibVaipakam`
 *         fee-default CONSTANT (e.g. the #1352 freeze bumping
 *         `LOAN_INITIATION_FEE_BPS` 10→20 / `TREASURY_FEE_BPS` 100→200) inlines
 *         into EVERY facet that reads the fee through `LibFeeLevels` or
 *         `LibInitiationFee` (`LoanFacet`, `OfferPreviewFacet`,
 *         `OfferAcceptFeeFacet` and others), not just the ones refreshed here. Running ONLY this script after such a change
 *         leaves those facets on the OLD constant, so on a diamond with zero
 *         fee config new loans would charge/snapshot/quote inconsistent
 *         defaults. Roll a fee-default constant change out via the ALL-facet
 *         path instead: `RefreshAllFacetsInPlace.s.sol` (testnet) or a fresh
 *         `DeployDiamond`.
 *
 * Env vars: DEPLOYER_PRIVATE_KEY, DIAMOND_ADDRESS
 *
 * Usage:
 *   forge script script/ReplaceStaleFacets.s.sol --ffi \
 *     --rpc-url $SEPOLIA_RPC_URL --broadcast -vvv
 */
contract ReplaceStaleFacets is DeployDiamond {
    /// @notice #902 - the target Diamond predates the per-rental renter rows;
    ///         see {_requirePerRentalRenterRows}.
    error PredatesPerRentalRenterRows(address diamond);
    /// @notice #2419 - the target Diamond predates the 1e18 numeraire value
    ///         rule; see {_requireNumeraireValueRule}.
    error PredatesNumeraireValueRule(address diamond);
    /// @notice #1209 / #1808 - the target Diamond predates the interest ledger;
    ///         see {_requireInterestLedger}.
    error PredatesInterestLedger(address diamond);
    /// @notice #668 / #935 - the target Diamond predates the loan clock (the
    ///         global pause credit); see {_requireLoanClock}.
    error PredatesLoanClock(address diamond);

    /// @notice #3410 - the target Diamond predates the sequencer-outage loan
    ///         clock; see {_requireSequencerOutageClock}.
    error PredatesSequencerOutageClock(address diamond);
    /// @notice #3649 stage 3 - the target Diamond predates the treasury floor
    ///         split; see {_requireTreasuryFeeFloor}.
    error PredatesTreasuryFeeFloor(address diamond);
    /// @notice #4525 / #4536 - the target Diamond predates the fee levels;
    ///         see {_requireFeeLevels}.
    error PredatesFeeLevels(address diamond);
    /// @notice #1820 - the target Diamond predates the tier record seam; see
    ///         {_requireTierRecordSeam}.
    error PredatesTierRecordSeam(address diamond);
    /// @notice #2748 - the target Diamond predates the rate-model host; see
    ///         {_requireRateModelFacet}.
    error PredatesRateModelFacet(address diamond);
    /// @notice #3242 - the target Diamond predates the offer-book bounds; see
    ///         {_requireOfferBook}.
    error PredatesOfferBook(address diamond);
    /// @notice #3685 - the target Diamond predates the collateral pledged
    ///         total; see {_requireCollateralConcentration}.
    error PredatesCollateralConcentration(address diamond);
    /// @notice #3864 - the target Diamond predates the network closing
    ///         switch; see {_requireNetworkClosingHost}.
    error PredatesNetworkClosing(address diamond);
    /// @notice #3204 - the target Diamond predates the VaultBeacon (fresh deploy only).
    error PredatesVaultBeacon(address diamond);
    /// @notice #3205 - the target Diamond predates the PositionNFT core. Fresh deploy only.
    error PredatesPositionNFT(address diamond);

    function run() external override {
        // Same env-var-prefix normalisation as RedeployFacets — read
        // from deployments/<chain>/addresses.json with chain-prefixed
        // env fallback rather than the bare DIAMOND_ADDRESS.
        _replaceWith(Deployments.readDiamond(), Signers.role("DEPLOYER"));
    }

    /**
     * @notice Parameterised entry — same body as {run}, with the target and the
     *         signer passed in rather than read from the environment.
     *
     * @dev    #1649. See the twin on `RedeployFacets`: this exists so the
     *         partial-refresh routing test can drive the REAL cut assembly
     *         against an in-process Diamond without `vm.setEnv`, which writes
     *         the process environment shared across parallel test threads.
     */
    function runWith(address diamond, uint256 deployerKey) public {
        _replaceWith(diamond, Signers.fromKey("DEPLOYER", deployerKey));
    }

    /// @dev The body of {run} and {runWith}: every broadcast goes through
    ///      `Signers` (#3891), so a rehearsal signs as the impersonated
    ///      deployer address and a real run with the key.
    function _replaceWith(address diamond, Signer memory deployer) internal {
        // A live network takes new code only by a fresh deploy; see InPlaceChange.
        InPlaceChange.requireLocal("ReplaceStaleFacets");
        console.log("Diamond:", diamond);
        // #2092 item 1 — refuse code that drops a storage-layout fact this
        // chain records, before anything is broadcast (needs `--ffi`); the
        // record is rewritten once the cut is in. In this body rather than in
        // {run}, so `--sig runWith(...)` cannot skip it; the in-process tests
        // skip it by the library's own rule ({StorageLayoutRecord.active}).
        StorageLayoutRecord.requireAppendOnly("ReplaceStaleFacets", diamond);
        // #2407 / #3042 — see RefinanceRecordRollout.
        RefinanceRecordRollout.assertInstalled(diamond);
        // The per-token tracked vault ledger is fresh-deploy only; see
        // TrackedHoldingRollout.
        TrackedHoldingRollout.assertInstalled(diamond);
        // #902 - refuse a Diamond from before the per-rental renter rows; see
        // {_requirePerRentalRenterRows}.
        _requirePerRentalRenterRows(diamond);
        // #2419 - and one from before the 1e18 numeraire value rule; see
        // {_requireNumeraireValueRule}.
        _requireNumeraireValueRule(diamond);
        // #668 / #935 - and one from before the loan clock; see
        // {_requireLoanClock}.
        _requireLoanClock(diamond);
        // #3410 - and one from before the sequencer-outage loan clock; see
        // {_requireSequencerOutageClock}.
        _requireSequencerOutageClock(diamond);
        _requireTreasuryFeeFloor(diamond);
        _requireFeeLevels(diamond);
        // #1820 - and one from before the tier record seam; see
        // {_requireTierRecordSeam}.
        _requireTierRecordSeam(diamond);
        // #2748 - and one from before the rate-model host; see
        // {_requireRateModelFacet}.
        _requireRateModelFacet(diamond);
        // #1209 / #1808 - and one from before the interest ledger; see
        // {_requireInterestLedger}.
        _requireInterestLedger(diamond);
        // #3242 - and one from before the offer-book bounds; see
        // {_requireOfferBook}.
        _requireOfferBook(diamond);
        // #3685 - and one from before the collateral pledged total; see
        // {_requireCollateralConcentration}.
        _requireCollateralConcentration(diamond);
        // #3864 - and one from before the network closing switch; see
        // {_requireNetworkClosingHost}.
        _requireNetworkClosingHost(diamond);
        // #3204 - a Diamond from before the VaultBeacon is fresh-deploy only.
        if (IDiamondLoupe(diamond).facetAddress(VaultFactoryFacet.getVaultBeacon.selector) == address(0)) {
            revert PredatesVaultBeacon(diamond);
        }
        // #3205 - and one from before the PositionNFT core.
        if (
            IDiamondLoupe(diamond).facetAddress(VaipakamNFTFacet.positionNFT.selector) == address(0)
                || VaipakamNFTFacet(diamond).positionNFT() == address(0)
        ) revert PredatesPositionNFT(diamond);
        // #3272 part 2 - and one from before the price guard.
        PriceGuardCrossing.requireRecorded(diamond);
        // #3744 - and one from before the payout and offer-holder rule.
        PayoutRuleCrossing.requireRouted(diamond);
        // #3396 - and one from before every lender leg could be parked.
        HeldLegParkCrossing.requireRouted(diamond);

        Signers.start(deployer);

        OfferCreateFacet offerCreateFacet = OfferCreateFacet(ArtifactDeploy.deploy(type(OfferCreateFacet).name));
        // #3242 — every creation ends in a self-call to the offer book's entry
        // step (the book bounds, the active index and the creation events), so
        // a refreshed creator without its host reverts every create
        // `FunctionDoesNotExist`. Deployed alongside; partitioned below.
        OfferBookFacet offerBookFacet = OfferBookFacet(ArtifactDeploy.deploy(type(OfferBookFacet).name));
        OfferAcceptFacet offerAcceptFacet = OfferAcceptFacet(ArtifactDeploy.deploy(type(OfferAcceptFacet).name));
        // #1835 — the accept path's borrower-LIF charge now lives on its own
        // host. Deployed alongside because the two are one behaviour across a
        // `crossFacetCall`; see the cut below for why omitting it splits the
        // accept across two builds.
        OfferAcceptFeeFacet offerAcceptFeeFacet = OfferAcceptFeeFacet(ArtifactDeploy.deploy(type(OfferAcceptFeeFacet).name));
        // #3851 — the accept-terms check every accept self-calls, split off
        // OfferAcceptFacet. Deployed alongside for the same reason as the fee
        // host; see the cut below.
        OfferAcceptTermsFacet offerAcceptTermsFacet = OfferAcceptTermsFacet(ArtifactDeploy.deploy(type(OfferAcceptTermsFacet).name));
        OracleFacet oracleFacet = OracleFacet(ArtifactDeploy.deploy(type(OracleFacet).name));
        VaultFactoryFacet vaultFactoryFacet = VaultFactoryFacet(ArtifactDeploy.deploy(type(VaultFactoryFacet).name));
        ConfigFacet configFacet = ConfigFacet(ArtifactDeploy.deploy(type(ConfigFacet).name));
        OracleAdminFacet oracleAdminFacet = OracleAdminFacet(ArtifactDeploy.deploy(type(OracleAdminFacet).name));
        // #394 (Codex #647 round-3) — the numeraire / PAD / periodic-interest
        // selectors were carved out of ConfigFacet into NumeraireConfigFacet.
        // They must be cut to THIS facet's address, not ConfigFacet's, or they
        // misroute to ConfigFacet bytecode that no longer implements them.
        NumeraireConfigFacet numeraireConfigFacet = NumeraireConfigFacet(ArtifactDeploy.deploy(type(NumeraireConfigFacet).name));
        // #1649 — #1503 gave the sale branch of `OfferAcceptFacet.acceptOffer`
        // (the binding check for a resting sale listing) a cross-facet call to
        // `RiskPreviewFacet.saleAdmission` (on `SaleAdmissionFacet` since
        // #3843, deployed and cut below), a NEW selector. Refreshing
        // OfferAcceptFacet without routing it installs an accept path that
        // calls an unrouted selector, so every listing accept reverts
        // `FunctionDoesNotExist` through the fallback — new code live and
        // broken. Deploy the classifier's host alongside; its selectors are
        // partitioned by live routing below.
        RiskPreviewFacet riskPreviewFacet = RiskPreviewFacet(ArtifactDeploy.deploy(type(RiskPreviewFacet).name));
        // #1649 — the read side of the same change. Refreshing the accept path
        // alone leaves `previewAccept` on bytecode that does not know about the
        // sale block, so it quotes an accept as fine and the transaction
        // reverts — the preview/accept divergence #1503 exists to remove.
        OfferPreviewFacet offerPreviewFacet = OfferPreviewFacet(ArtifactDeploy.deploy(type(OfferPreviewFacet).name));
        // #2440 — the refreshed borrower-LIF charge (OfferAcceptFeeFacet) moves
        // the treasury's cut by a self-call into this host. A Diamond from
        // before #2440 routes no such selector, so refreshing the fee facet
        // without it would revert every fee-bearing accept
        // `FunctionDoesNotExist`. Deployed alongside; partitioned below.
        TreasuryFeeFacet treasuryFeeFacet = TreasuryFeeFacet(ArtifactDeploy.deploy(type(TreasuryFeeFacet).name));
        // #2419 — the valuation host. The refreshed offer facets and
        // RiskPreviewFacet value through it by self-call (LibRiskMath), and
        // OfferAcceptFacet values its KYC comparison through it. The target
        // already routes it ({_requireNumeraireValueRule}); deployed
        // alongside so the host matches the refreshed callers, and
        // partitioned below.
        NumeraireValueFacet numeraireValueFacet = NumeraireValueFacet(ArtifactDeploy.deploy(type(NumeraireValueFacet).name));

        console.log("OfferFacet:          ", address(offerCreateFacet));
        console.log("OfferBookFacet:      ", address(offerBookFacet));
        console.log("OfferAcceptFacet:    ", address(offerAcceptFacet));
        console.log("OfferAcceptFeeFacet: ", address(offerAcceptFeeFacet));
        console.log("OfferAcceptTermsFacet:", address(offerAcceptTermsFacet));
        console.log("OracleFacet:         ", address(oracleFacet));
        console.log("VaultFactoryFacet:  ", address(vaultFactoryFacet));
        console.log("ConfigFacet:         ", address(configFacet));
        console.log("NumeraireConfigFacet:", address(numeraireConfigFacet));
        console.log("OracleAdminFacet:    ", address(oracleAdminFacet));
        console.log("RiskPreviewFacet:    ", address(riskPreviewFacet));
        console.log("OfferPreviewFacet:   ", address(offerPreviewFacet));
        console.log("TreasuryFeeFacet:    ", address(treasuryFeeFacet));
        console.log("NumeraireValueFacet: ", address(numeraireValueFacet));

        // T-068: RewardReporterFacet is intentionally NOT refreshed here.
        // The LayerZero→CCIP migration changed its selector SET (removed
        // `setLocalEid`, renamed `setBaseEid`→`setBaseChainId`), and a
        // `Replace` cut cannot migrate a facet whose selector set changed
        // — that needs a Remove(old) + Add(new) migration, which a live
        // pre-T-068 diamond gets via the dedicated CCIP deploy/migration
        // path, not this one-off bytecode-refresh script.

        // #1649 — EVERY facet is now cut through one routing-partitioned
        // builder. Previously the script mixed unconditional `Replace` cuts
        // (OfferCreate / Oracle / Config-existing / OracleAdmin-existing) with
        // unconditional `Add` cuts (Config-missing / OracleAdmin-missing /
        // Numeraire), which hard-coded ONE target Diamond's shape — the
        // pre-split Sepolia deployment this script was originally written for.
        // Run against a CURRENT Diamond, those Adds reverted the whole cut with
        // "Can't add function that already exists", so the script was unusable
        // on any Diamond built by today's `DeployDiamond`.
        //
        // The hand-kept `Existing`/`Missing` selector helpers are GONE with them
        // (Codex #1635 r5). An earlier revision of this comment claimed their
        // union enumerated each facet's full surface; it did not — Config was 34
        // of 90, OracleAdmin 30 of 34, OfferCreate 4 of 7. Since a refresh
        // re-points only the selectors it names, the rest kept resolving to the
        // PREVIOUS facet address, leaving one logical facet split across two
        // builds while this script reported success. Every list now comes from
        // the inherited `DeployDiamond` getter that defines what the Diamond
        // routes, so the surface cannot be partial (#778/#779).
        //
        // Eighteen facets (SaleAdmissionFacet and IntentPreviewFacet joined in
        // #3843, OfferAcceptTermsFacet in #3851, CadenceAdmissionFacet and
        // CollateralConcentrationFacet in #4475), so at most two cuts each,
        // plus THREE retired-selector Removes (#2459 r4's previewIntent;
        // #2489's tariff setter; #2812's range flags) — 39 at most
        // (Codex #2489 r12: a short array would panic on a fully mixed stale
        // Diamond before diamondCut ran); empty partitions are skipped and the
        // staging array is trimmed to what was actually used (a zero-selector
        // cut reverts).
        IDiamondCut.FacetCut[] memory staging = new IDiamondCut.FacetCut[](42);
        uint256 n;
        n = _appendPartitioned(
            staging, n, diamond, address(offerCreateFacet), _getOfferCreateSelectors()
        );
        n = _appendPartitioned(
            staging, n, diamond, address(offerBookFacet), _getOfferBookSelectors()
        );
        n = _appendPartitioned(
            staging, n, diamond, address(oracleFacet), _getOracleSelectors()
        );
        // RL-1 (Codex #1302 P2) — the vault-factory list grows over time (it
        // gained `vaultCreditFromDiamondERC20`), so a blanket Replace would
        // revert on a Diamond that does not route a newly-added selector yet.
        n = _appendPartitioned(
            staging, n, diamond, address(vaultFactoryFacet), _getVaultFactorySelectors()
        );
        n = _appendPartitioned(
            staging, n, diamond, address(configFacet), _getConfigSelectors()
        );
        // The loan figures' settings left ConfigFacet for their own host, so
        // they move with it: routed to ConfigFacet's new build they would
        // point at code that no longer implements them.
        n = _appendPartitioned(
            staging,
            n,
            diamond,
            ArtifactDeploy.deploy(type(LoanFiguresFacet).name),
            _getLoanFiguresSelectors()
        );
        n = _appendPartitioned(
            staging, n, diamond, address(oracleAdminFacet), _getOracleAdminSelectors()
        );
        // #1352 (Codex P2) — this facet's surface mixes long-routed selectors
        // (`calculateTransactionValueNumeraire` / `verifyAndBindAccept`, live
        // since #627/#662) with newer ones, which is exactly what the partition
        // sorts out — no hand-kept "existing vs missing" split needed.
        n = _appendPartitioned(
            staging, n, diamond, address(offerAcceptFacet), _getOfferAcceptSelectors()
        );
        // #1835 — `chargeBorrowerLifAndDeliver` moved off `OfferAcceptFacet`
        // to its own host, so it is no longer in the list above. It must be
        // re-pointed HERE or the refresh leaves it on the OLD OfferAcceptFacet
        // address: the accept path would then self-call pre-split bytecode
        // while the rest of the accept ran the new build — one logical facet
        // across two versions, the #778/#779 failure this script exists to
        // prevent, arriving by the opposite door. The partition handles both
        // Diamonds: on a pre-split one the selector is routed (to the old
        // OfferAcceptFacet) so it emits a Replace onto the fee facet; on a
        // post-split one it is already here and the Replace is a no-op refresh.
        n = _appendPartitioned(
            staging,
            n,
            diamond,
            address(offerAcceptFeeFacet),
            _getOfferAcceptFeeSelectors()
        );
        // #3851 — `verifyAndBindAccept` moved off `OfferAcceptFacet` to its own
        // host, the same move as the fee charge above, for the same reason:
        // on a pre-split Diamond it is routed to the old OfferAcceptFacet, so
        // the partition emits a Replace onto the new host; on a post-split one
        // the Replace is a no-op refresh.
        n = _appendPartitioned(
            staging, n, diamond, address(offerAcceptTermsFacet), _getOfferAcceptTermsSelectors()
        );
        // #2440 — the fee host the refreshed LIF charge self-calls, in the same
        // cut so no block sees the new charge without it.
        n = _appendPartitioned(
            staging, n, diamond, address(treasuryFeeFacet), _getTreasuryFeeSelectors()
        );
        // #2419 — the valuation host the refreshed offer, accept and preview
        // facets self-call, in the same cut so no block sees them without it.
        n = _appendPartitioned(
            staging, n, diamond, address(numeraireValueFacet), _getNumeraireValueSelectors()
        );
        // #394 (Codex #647 round-3) — the carved-out numeraire/PAD/periodic
        // selectors go to the NumeraireConfigFacet address, NOT ConfigFacet's:
        // routing them to ConfigFacet would point them at bytecode that no
        // longer implements them.
        n = _appendPartitioned(
            staging,
            n,
            diamond,
            address(numeraireConfigFacet),
            _getNumeraireConfigSelectors()
        );
        // #1649 — the sale classifier the refreshed accept path cross-calls. On
        // a pre-#1503 Diamond the seven older preview selectors are routed
        // (Replace) and `saleAdmission` is not (Add); the Add is the half that
        // keeps the refreshed `OfferAcceptFacet`'s sale branch from reverting.
        // #2459 r4 — `previewIntent` gained the route's outer initiator, so its
        // selector CHANGED; the old one is Removed wherever still routed, or it
        // would stay live on the old build beside the new entry.
        bytes4 retiredPreview = FacetSelectors.retiredPreviewIntentSelector();
        if (IDiamondLoupe(diamond).facetAddress(retiredPreview) != address(0)) {
            bytes4[] memory gone = new bytes4[](1);
            gone[0] = retiredPreview;
            staging[n++] = IDiamondCut.FacetCut({
                facetAddress: address(0),
                action: IDiamondCut.FacetCutAction.Remove,
                functionSelectors: gone
            });
        }
        // Security review of #2489 — the ETH·day tariff setter #2489 deleted
        // from ConfigFacet, Removed wherever still routed, for the same reason
        // as `previewIntent` above (no caller exists).
        bytes4 retiredTariff = FacetSelectors.retiredTariffSetterSelector();
        if (IDiamondLoupe(diamond).facetAddress(retiredTariff) != address(0)) {
            bytes4[] memory gone = new bytes4[](1);
            gone[0] = retiredTariff;
            staging[n++] = IDiamondCut.FacetCut({
                facetAddress: address(0),
                action: IDiamondCut.FacetCutAction.Remove,
                functionSelectors: gone
            });
        }
        // #2812 — the range master flags' setters and getters, deleted from
        // ConfigFacet; whichever are still routed are Removed in one cut, for
        // the same reason as the tariff setter above (no caller exists).
        {
            bytes4[] memory retiredRange = FacetSelectors.retiredRangeFlagSelectors();
            uint256 routed;
            for (uint256 i; i < retiredRange.length; ++i) {
                if (IDiamondLoupe(diamond).facetAddress(retiredRange[i]) != address(0)) {
                    retiredRange[routed++] = retiredRange[i];
                }
            }
            if (routed != 0) {
                bytes4[] memory gone = new bytes4[](routed);
                for (uint256 i; i < routed; ++i) gone[i] = retiredRange[i];
                staging[n++] = IDiamondCut.FacetCut({
                    facetAddress: address(0),
                    action: IDiamondCut.FacetCutAction.Remove,
                    functionSelectors: gone
                });
            }
        }
        // Codex #2489 r12 — a Diamond still routing the pre-#1949 signed-offer
        // entry shapes is one this PARTIAL refresh cannot carry: the new
        // OfferCreateFacet below would be cut while SignedOfferFacet,
        // OfferMatchFacet and OfferMatchIntentFacet (not in this script's set)
        // keep self-calling the old shapes — removing those would revert every
        // signed accept / match, keeping them would split OfferCreateFacet
        // across two builds. Refuse by name; the complete refresh carries it.
        {
            bytes4[] memory old = FacetSelectors.pre1949SignedOfferSelectors();
            for (uint256 i; i < old.length; ++i) {
                require(
                    IDiamondLoupe(diamond).facetAddress(old[i]) == address(0),
                    "ReplaceStaleFacets: this Diamond still routes a pre-#1949 createSignedOffer shape -- the signed-offer callers are not in this partial refresh's set, so it cannot carry the #1949 change; run RefreshAllFacetsInPlace (it re-cuts every caller and sweeps the retired shapes from the loupe)"
                );
            }
        }
        n = _appendPartitioned(
            staging,
            n,
            diamond,
            address(riskPreviewFacet),
            _getRiskPreviewFacetSelectors()
        );
        // #3843 — the sale classifier moved off RiskPreviewFacet to its own
        // facet; the refreshed accept path's `LibSaleSolvency` self-calls its
        // `saleAdmission`, so it rides here for the #1649 reason above. On a
        // Diamond cut before #3843 its selectors are routed to RiskPreviewFacet
        // and partition to Replace, which moves them.
        {
            address saleAdmissionFacet = ArtifactDeploy.deploy(type(SaleAdmissionFacet).name);
            console.log("SaleAdmissionFacet:  ", saleAdmissionFacet);
            n = _appendPartitioned(staging, n, diamond, saleAdmissionFacet, _getSaleAdmissionSelectors());
        }
        // #3843 — `previewIntent` moved off RiskPreviewFacet too. It inlines
        // the match core, whose `initRiskBounds` self-call the RiskPreviewFacet
        // cut above carries; without this cut the selector would stay on the
        // old RiskPreviewFacet bytecode. On a Diamond cut before #3843 it is
        // routed to RiskPreviewFacet and partitions to Replace, which moves it.
        {
            address intentPreviewFacet = ArtifactDeploy.deploy(type(IntentPreviewFacet).name);
            console.log("IntentPreviewFacet:  ", intentPreviewFacet);
            n = _appendPartitioned(staging, n, diamond, intentPreviewFacet, _getIntentPreviewSelectors());
        }
        // #1649 — `previewAccept` was carved out of OfferAcceptFacet in #980, so
        // on a pre-#980 Diamond it is routed to the OLD host and this re-points
        // it; on a current one it is already this facet's selector.
        n = _appendPartitioned(
            staging, n, diamond, address(offerPreviewFacet), _getOfferPreviewSelectors()
        );
        // #4475 — the cadence rule's two hosts moved off OfferPreviewFacet.
        // The refreshed offer creators, mutator and preview self-call them, so
        // the host is cut with them; on a Diamond cut before #4475 both
        // selectors are routed to OfferPreviewFacet and partition to Replace.
        {
            address cadenceAdmissionFacet = ArtifactDeploy.deploy(type(CadenceAdmissionFacet).name);
            console.log("CadenceAdmissionFacet:", cadenceAdmissionFacet);
            n = _appendPartitioned(staging, n, diamond, cadenceAdmissionFacet, _getCadenceAdmissionSelectors());
        }
        // #4475 — the accept and intent previews ask the opening-stamp bound
        // host (`openingStampOutsideBound`), which a Diamond cut before #4475
        // does not route; the refreshed previews would revert
        // `FunctionDoesNotExist` without it. Cut with its whole surface (the
        // new selector partitions to Add, the rest to Replace).
        {
            address collateralConcentrationFacet = ArtifactDeploy.deploy(type(CollateralConcentrationFacet).name);
            console.log("CollateralConcentrationFacet:", collateralConcentrationFacet);
            n = _appendPartitioned(
                staging, n, diamond, collateralConcentrationFacet, _getCollateralConcentrationSelectors()
            );
        }

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](n);
        for (uint256 i; i < n; ++i) {
            cuts[i] = staging[i];
        }

        IDiamondCut(diamond).diamondCut(cuts, address(0), "");

        vm.stopBroadcast();
        StorageLayoutRecord.record(diamond);

        console.log("DiamondCut applied; cuts:", n);
    }

    /**
     * @notice Append the Replace and/or Add cuts needed to point `selectors` at
     *         `facet`, choosing each action from the target Diamond's LIVE
     *         routing.
     *
     * @dev    #1649. The diamond library rejects both wrong guesses — `Add` on
     *         an already-routed selector and `Replace` on an unrouted one — and
     *         a cut carrying zero selectors also reverts, so an empty partition
     *         must be skipped rather than appended. Returns the new write index.
     */
    function _appendPartitioned(
        IDiamondCut.FacetCut[] memory staging,
        uint256 n,
        address diamond,
        address facet,
        bytes4[] memory selectors
    ) internal view returns (uint256) {
        (bytes4[] memory toAdd, bytes4[] memory toReplace) =
            _partitionByRouting(diamond, selectors);
        if (toReplace.length > 0) {
            staging[n++] = _replace(facet, toReplace);
        }
        if (toAdd.length > 0) {
            staging[n++] = _add(facet, toAdd);
        }
        return n;
    }

    function _add(address facet, bytes4[] memory selectors)
        internal
        pure
        returns (IDiamondCut.FacetCut memory)
    {
        return IDiamondCut.FacetCut({
            facetAddress: facet,
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: selectors
        });
    }

    function _replace(address facet, bytes4[] memory selectors)
        internal
        pure
        returns (IDiamondCut.FacetCut memory)
    {
        return IDiamondCut.FacetCut({
            facetAddress: facet,
            action: IDiamondCut.FacetCutAction.Replace,
            functionSelectors: selectors
        });
    }

    /// @dev #902 - refuse a Diamond from before the per-rental renter rows. The
    ///      refreshed OfferAcceptFacet and VaultFactoryFacet here record the
    ///      renter through `vaultSetRentalUser`, a per-rental row the vault
    ///      IMPLEMENTATION keys by loan, while the closes and expiry refreshes
    ///      (RepayFacet, RepayPeriodicFacet, PrecloseFacet, DefaultedFacet),
    ///      which this curated set does not carry, still call the retired
    ///      setters. Run across the boundary, every rental close would revert,
    ///      and an ERC-1155 rental's accept would revert while the shared vault
    ///      template predates the per-rental rows.
    ///      Crossing it is a fresh deploy, or the all-facets refresh with the
    ///      vault-implementation upgrade. The marker is the routing of
    ///      `vaultSetRentalUser`, which #902 introduced. Called before the
    ///      broadcast starts, so a refused run sends nothing.
    function _requirePerRentalRenterRows(address diamond) internal view {
        if (
            IDiamondLoupe(diamond).facetAddress(VaultFactoryFacet.vaultSetRentalUser.selector)
                == address(0)
        ) revert PredatesPerRentalRenterRows(diamond);
    }

    /// @dev #2419 - refuse a Diamond from before the 1e18 numeraire value
    ///      rule. This set carries the offer facets (the create-time bounds,
    ///      now on the 1e18 rule) and OfferAcceptFacet's KYC comparison, but
    ///      not RiskFacet (the binding LTV / health-factor values), the
    ///      default path or AdminFacet (the dust floor, now 1e18-scaled), so
    ///      run across the boundary the offer bounds would be computed on a
    ///      different scale from the gate that enforces them. Crossing the
    ///      boundary is a fresh deploy or `RefreshAllFacetsInPlace`, never
    ///      this refresh. The marker is the routing of
    ///      `getLiquidNumeraireValue`, which #2419 introduced. Called before
    ///      the broadcast starts, so a refused run sends nothing.
    /// @dev #1209 / #1808 - refuse a Diamond from before the interest ledger.
    ///      The ledger is one behaviour across every facet that changes a
    ///      loan's principal or rate or pays the lender side interest, the two
    ///      sale facets, ClaimFacet and the new SellerClaimFacet host; this
    ///      curated set carries only some of them, and none of them opens the
    ///      ledgers of loans the older Diamond originated. Crossing the
    ///      boundary is a fresh deploy, or the all-facets refresh with no
    ///      ERC-20 loan open, never this refresh. The marker is the routing of
    ///      `SellerClaimFacet.getInterestLedger`. Called before the broadcast
    ///      starts, so a refused run sends nothing.
    function _requireInterestLedger(address diamond) internal view {
        if (IDiamondLoupe(diamond).facetAddress(SellerClaimFacet.getInterestLedger.selector) == address(0)) {
            revert PredatesInterestLedger(diamond);
        }
    }

    /// @dev #3864 (Codex #3842) - refuse a Diamond from before the network
    ///      closing switch. Every opening step (loan creation, the offer
    ///      book's entry, the position migrations inlined from LibLoan, the
    ///      Auto-lend slot writes, the in-place extension) now self-calls
    ///      `LegalFacet.requireMayOpen`, and the previews ask
    ///      `LegalFacet.openingBlocker`. This curated set refreshes some of
    ///      those callers but not LegalFacet, so on an older Diamond every
    ///      refreshed opening step would revert `FunctionDoesNotExist`.
    ///      Crossing the boundary is a fresh deploy or
    ///      `RefreshAllFacetsInPlace`, never this refresh. The markers are
    ///      the routing of both selectors. Called before the broadcast
    ///      starts, so a refused run sends nothing.
    function _requireNetworkClosingHost(address diamond) internal view {
        IDiamondLoupe loupe = IDiamondLoupe(diamond);
        if (
            loupe.facetAddress(LegalFacet.requireMayOpen.selector) == address(0)
                || loupe.facetAddress(LegalFacet.openingBlocker.selector) == address(0)
        ) revert PredatesNetworkClosing(diamond);
    }

    /// @dev #3685 - refuse a Diamond from before the collateral pledged
    ///      total. Every collateral lien change now moves a per-asset pledged
    ///      total (LibEncumbrance, inlined in many facets), the four lien
    ///      entries moved from EncumbranceMutateFacet to CollateralLienFacet,
    ///      and loan creation, the previews and the offer book read their
    ///      init-LTV cap from CollateralConcentrationFacet. This curated set
    ///      carries only some of those facets, so crossing here would leave
    ///      lien entries on old code that moves no total, and a pre-#3685
    ///      loan's release would underflow the total. Crossing the boundary is
    ///      a fresh deploy, never this refresh. The marker is the routing of
    ///      `CollateralConcentrationFacet.newLoanFigures`. Called before
    ///      the broadcast starts, so a refused run sends nothing.
    function _requireCollateralConcentration(address diamond) internal view {
        if (
            IDiamondLoupe(diamond).facetAddress(CollateralConcentrationFacet.newLoanFigures.selector)
                == address(0)
        ) revert PredatesCollateralConcentration(diamond);
    }

    /// @dev #3242 (Codex #3283 r1) - refuse a Diamond from before the
    ///      offer-book bounds. The per-wallet open-offer count goes up in the
    ///      book's entry step and comes down in every facet that takes an offer
    ///      off the book (cancel, accept, match, intent fill, preclose, the
    ///      lender sale, the prepay sale), each of which inlines the hook. This
    ///      curated set carries only some of them, so crossing here would leave
    ///      the rest removing offers without bringing the count down, and a
    ///      wallet would hit the cap with nothing open. Crossing the boundary is
    ///      a fresh deploy or `RefreshAllFacetsInPlace`, never this refresh. The
    ///      marker is the routing of `OfferBookFacet.getOfferBookBounds`.
    ///      Called before the broadcast starts, so a refused run sends nothing.
    function _requireOfferBook(address diamond) internal view {
        if (IDiamondLoupe(diamond).facetAddress(OfferBookFacet.getOfferBookBounds.selector) == address(0)) {
            revert PredatesOfferBook(diamond);
        }
    }

    function _requireNumeraireValueRule(address diamond) internal view {
        if (
            IDiamondLoupe(diamond).facetAddress(NumeraireValueFacet.getLiquidNumeraireValue.selector)
                == address(0)
        ) revert PredatesNumeraireValueRule(diamond);
    }

    /// @dev #3410 - refuse a Diamond from before the sequencer-outage loan
    ///      clock. Every reader of a loan's grace end and late fee moved onto
    ///      the outage-aware {LibLoanClock} in one change, and this curated set
    ///      carries only some of them: across the boundary a loan could be
    ///      repayable on one facet and defaultable on another during an
    ///      outage's recovery window. Crossing it is a fresh deploy or
    ///      `RefreshAllFacetsInPlace`, never this refresh. The marker is the
    ///      routing of `LoanClockFacet.getSequencerOutageBetween`, which
    ///      #4404 introduced after #3410's `getSequencerOutageWindow`: every
    ///      late fee self-calls it, and a Diamond without it would price
    ///      late fees through outages. Called before the broadcast starts.
    function _requireSequencerOutageClock(address diamond) internal view {
        if (IDiamondLoupe(diamond).facetAddress(LoanClockFacet.getSequencerOutageBetween.selector) == address(0)) {
            revert PredatesSequencerOutageClock(diamond);
        }
    }

    /// @dev #3649 stage 3 - refuse a Diamond whose treasury fee host predates
    ///      the floor split. Every fee leg now names its kind and floor base,
    ///      a new selector shape, and this script refreshes the host but not
    ///      every facet that charges a fee, so against an older Diamond it
    ///      would either leave those callers on the old host or break their
    ///      fees. The crossing is a fresh deploy or `RefreshAllFacetsInPlace`.
    ///      Called before the broadcast starts.
    function _requireTreasuryFeeFloor(address diamond) internal view {
        if (
            IDiamondLoupe(diamond).facetAddress(TreasuryFeeFacet.getReservePartHeldByTreasury.selector)
                == address(0)
        ) revert PredatesTreasuryFeeFloor(diamond);
    }

    /// @dev #668 / #935 (owner decision D2) - refuse a Diamond from before
    ///      the loan clock. Every facet that reads a loan deadline moved onto
    ///      {LibLoanClock} in one change, and this curated set carries only
    ///      some of them: run across the boundary it would leave the default,
    ///      repay and late-fee paths reading different due dates, so a loan
    ///      could be defaultable on one facet while still repayable without a
    ///      late fee on another. Crossing the boundary is a fresh deploy or
    ///      `RefreshAllFacetsInPlace`, never this refresh. The marker is the
    ///      routing of `getLoanDeadlines` (on LoanClockFacet since #3410), which D2 introduced.
    ///      Called before the broadcast starts, so a refused run sends nothing.
    function _requireLoanClock(address diamond) internal view {
        if (IDiamondLoupe(diamond).facetAddress(LoanClockFacet.getLoanDeadlines.selector) == address(0)) {
            revert PredatesLoanClock(diamond);
        }
    }

    /// @dev #4525 / #4536 - refuse a Diamond whose loans don't carry their own
    ///      fee figures as `LibLoanFees` records them. The figures a loan
    ///      settles on, and the figures in force, moved to new storage that
    ///      only the new opening step and the new setters write; this script
    ///      refreshes some of the facets that read them and not all, so on an
    ///      older Diamond an open loan would settle on figures nobody recorded
    ///      for it. The crossing is a fresh deploy. The marker is the routing
    ///      of `isFeeRiseWaiting`. Called before the broadcast starts.
    function _requireFeeLevels(address diamond) internal view {
        if (IDiamondLoupe(diamond).facetAddress(FeeLevelsFacet.isFeeRiseWaiting.selector) == address(0)) {
            revert PredatesFeeLevels(diamond);
        }
    }

    /// @dev #1820 - refuse a Diamond from before the tier record seam: the
    ///      seam moved the VPFI tier refresh into the two writers of the tier
    ///      balance and the push into the reentrancy guard's release, which
    ///      every guarded facet inlines, so a partial refresh across it splits
    ///      the behaviour. Crossing it is a fresh deploy or
    ///      `RefreshAllFacetsInPlace`. The marker is the routing of
    ///      `VPFIDiscountAccumulatorFacet.syncTierRecord`. Called before the
    ///      broadcast starts.
    function _requireTierRecordSeam(address diamond) internal view {
        if (
            IDiamondLoupe(diamond).facetAddress(VPFIDiscountAccumulatorFacet.syncTierRecord.selector)
                == address(0)
        ) revert PredatesTierRecordSeam(diamond);
    }

    /// @dev #2748 - refuse a Diamond that predates `RateModelFacet`. That
    ///      facet took `quoteOfferRateBps` off OfferCreateFacet, which this
    ///      script cuts. On an older Diamond the quote stays routed to the old
    ///      OfferCreateFacet, which this cut no longer names, so it would keep
    ///      the old, wider clamp while the new band setter is missing. That is
    ///      a split Diamond, and this script does not carry RateModelFacet.
    ///      Crossing it is a fresh deploy or `RefreshAllFacetsInPlace`. The
    ///      marker is the routing of the three-limit
    ///      `RateModelFacet.setRateModelBand`, which no older Diamond routes.
    ///      Called before the broadcast starts.
    function _requireRateModelFacet(address diamond) internal view {
        if (IDiamondLoupe(diamond).facetAddress(RateModelFacet.setRateModelBand.selector) == address(0)) {
            revert PredatesRateModelFacet(diamond);
        }
    }

    /// @dev RL-1 (Codex #1302 P2) — split `selectors` into the subset the
    ///      live diamond already routes (safe to Replace) and the subset it
    ///      doesn't (must be Add — a Replace of an unrouted selector
    ///      reverts). Mirrors `RedeployFacets._partitionByRouting`.
    function _partitionByRouting(address diamond, bytes4[] memory selectors)
        internal
        view
        returns (bytes4[] memory toAdd, bytes4[] memory toReplace)
    {
        bool[] memory routed = new bool[](selectors.length);
        uint256 addN;
        uint256 replN;
        for (uint256 i; i < selectors.length; i++) {
            routed[i] =
                IDiamondLoupe(diamond).facetAddress(selectors[i]) != address(0);
            if (routed[i]) replN++;
            else addN++;
        }
        toAdd = new bytes4[](addN);
        toReplace = new bytes4[](replN);
        uint256 a;
        uint256 r;
        for (uint256 i; i < selectors.length; i++) {
            if (routed[i]) toReplace[r++] = selectors[i];
            else toAdd[a++] = selectors[i];
        }
    }

    // RewardReporterFacet selector helpers removed (T-068) — see the
    // note in `run()`: the eid→chainId migration changed the facet's
    // selector set, so a `Replace`-based refresh no longer applies.

}
