// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestExposure} from "./helpers/LibTestExposure.sol";
import {LibTestPriceDays} from "./helpers/LibTestPriceDays.sol";
import {Test} from "forge-std/Test.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {LibLoanFigures} from "../src/libraries/LibLoanFigures.sol";
import {LibCollateralStamp} from "../src/libraries/LibCollateralStamp.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {HelperTest} from "./HelperTest.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {IConfidenceTierCap} from "../src/interfaces/IConfidenceTierCap.sol";

/// @dev Test-only facet: writes the storage the concentration rule reads, so
///      each case sets exactly the state it needs.
contract ConcentrationStoreFacet {
    function setPledged(address asset, uint256 amount) external {
        LibVaipakam.storageSlot().collateralPledged[asset] = amount;
    }

    function setTiered(bool on) external {
        LibVaipakam.storageSlot().protocolCfg.depthTieredLtvEnabled = on;
    }

    function setAssetCeiling(address asset, uint256 bps) external {
        LibVaipakam.storageSlot().assetRiskParams[asset].loanInitMaxLtvBps = bps;
    }

    /// @dev #4164 — the asset's proven tier (PRC-542).
    function setProven(address asset, uint8 tier) external {
        LibVaipakam.storageSlot().confidenceTier[asset].proven = tier;
    }

    /// @dev #4409 review — the register and epoch the record was written
    ///      against (PRC-542).
    function setSourceStamp(address asset, address registry, uint64 epoch) external {
        LibVaipakam.storageSlot().confidenceTier[asset].sourceRegistry = registry;
        LibVaipakam.storageSlot().confidenceTier[asset].sourceEpoch = epoch;
    }

    /// @dev #4164 — a loan opened from `offerId`, pledging `amount` of
    ///      `asset` (ERC-20 unless `nft`).
    function setLoan(uint256 loanId, uint256 offerId, address asset, uint256 amount, bool nft) external {
        LibVaipakam.Loan storage l = LibVaipakam.storageSlot().loans[loanId];
        l.id = loanId;
        l.offerId = offerId;
        l.collateralAsset = asset;
        l.collateralAmount = amount;
        l.collateralAssetType = nft ? LibVaipakam.AssetType.ERC721 : LibVaipakam.AssetType.ERC20;
    }

    function setPrincipalIlliquid(uint256 loanId) external {
        LibVaipakam.storageSlot().loans[loanId].principalLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
    }

    /// @dev The loan's own lent asset and principal.
    function setPrincipal(uint256 loanId, address asset, uint256 principal) external {
        LibVaipakam.storageSlot().loans[loanId].principalAsset = asset;
        LibVaipakam.storageSlot().loans[loanId].principal = principal;
    }

    /// @dev What open priced loans owe in `asset` (PRC-663).
    function setOwed(address asset, uint256 amount) external {
        LibVaipakam.storageSlot().pricedPrincipalOwed[asset] = amount;
    }

    /// @dev An incoming borrower's offer: what it pledges and its bound.
    function setPledgeOffer(uint256 offerId, uint256 amount, uint16 minLine, uint16 maxDiscount) external {
        LibVaipakam.Offer storage o = LibVaipakam.storageSlot().offers[offerId];
        o.collateralAmount = amount;
        o.minLiquidationLtvBps = minLine;
        o.maxLiqDiscountBps = maxDiscount;
    }

    function setRefinanceTarget(uint256 offerId, uint256 loanId) external {
        LibVaipakam.storageSlot().offers[offerId].refinanceTargetLoanId = loanId;
    }

    function setSaleLink(uint256 offerId, uint256 loanId) external {
        LibVaipakam.storageSlot().saleOfferToLoanId[offerId] = loanId;
    }
}

/// @dev #4164 — prices every asset at one numeraire unit per unit (1e18 per
///      1e18), both ways, and reads every asset as liquid; the tests' exact
///      mocks still win where a case sets one.
contract OneToOnePriceFacet {
    function getNumeraireValue(address, uint256 amount, bool) external pure returns (uint256) {
        return amount;
    }

    function getAmountForNumeraireValue(address, uint256 value, bool) external pure returns (uint256) {
        return value;
    }

    function checkLiquidity(address) external pure returns (LibVaipakam.LiquidityStatus) {
        return LibVaipakam.LiquidityStatus.Liquid;
    }
}

/// @dev Stands in for a borrower's vault: accepts the vault-record booking
///      every lien change makes (#3379 B3) and keeps nothing. These tests
///      check the pledged total, not the vault's figures.
contract LedgerSink {
    function ledger(bytes calldata) external returns (bytes memory) {
        return "";
    }
}

/// @dev Runs the lien writer against its own storage, so the pledged total
///      can be checked against every collateral lien change.
contract LienHarness {
    address private immutable SINK = address(new LedgerSink());

    function setLoan(
        uint256 loanId,
        address borrower,
        address collateralAsset,
        uint256 amount,
        LibVaipakam.AssetType collateralType,
        LibVaipakam.AssetType loanType
    ) external {
        LibVaipakam.Loan storage l = LibVaipakam.storageSlot().loans[loanId];
        l.id = loanId;
        l.borrower = borrower;
        LibVaipakam.storageSlot().userVaipakamVaults[borrower] = SINK;
        l.collateralAsset = collateralAsset;
        l.collateralAssetType = collateralType;
        l.assetType = loanType;
        if (collateralType == LibVaipakam.AssetType.ERC20) l.collateralAmount = amount;
        else if (collateralType == LibVaipakam.AssetType.ERC1155) l.collateralQuantity = amount;
        else l.collateralTokenId = 7;
    }

    /// @dev Record the loan's lending asset as read not liquid at opening,
    ///      so the loan is unpriced (PRC-533).
    function setPrincipalIlliquid(uint256 loanId) external {
        LibVaipakam.storageSlot().loans[loanId].principalLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
    }

    function create(uint256 loanId) external {
        LibEncumbrance.createCollateralLien(loanId, LibVaipakam.storageSlot().loans[loanId]);
    }

    function release(uint256 loanId) external {
        LibEncumbrance.releaseCollateralLien(loanId);
    }

    function decrement(uint256 loanId, uint256 amount) external {
        LibEncumbrance.decrementCollateralLien(loanId, amount);
    }

    function increment(uint256 loanId, uint256 amount) external {
        LibEncumbrance.incrementCollateralLien(loanId, amount);
    }

    function recreate(uint256 loanId) external {
        LibEncumbrance.recreateCollateralLien(loanId, LibVaipakam.storageSlot().loans[loanId]);
    }

    function rekey(uint256 oldId, uint256 newId) external returns (bool) {
        return LibEncumbrance.rekeyCollateralLienOnRefinance(
            oldId, newId, LibVaipakam.storageSlot().loans[newId]
        );
    }

    /// @dev #3379 B3 part 2c-3c — the lien writer states each new collateral
    ///      row's loan to the borrower's vault through a self-call to this
    ///      route (`CollateralLienFacet.stateCollateralTerms` on the Diamond);
    ///      the same body here, so the harness opens liens as the Diamond does.
    function stateCollateralTerms(uint256 loanId) external {
        LibEncumbrance.stateTerms(loanId, LibVaipakam.storageSlot().loans[loanId]);
    }

    function pledged(address asset) external view returns (uint256) {
        return LibVaipakam.storageSlot().collateralPledged[asset];
    }
}

/**
 * @title CollateralConcentrationTest
 * @notice #3685 — the platform-wide pledged total per collateral asset, the
 *         concentration levels it produces and the loan-opening cap the
 *         High level lowers, and the two platform-wide limits a new loan is
 *         asked. Defaults: Caution 2x, High 3x, both limits 5x, step 10
 *         points; tier caps 50 / 60 / 65%, 40% for no tier; tier liquidation
 *         lines 75 / 80 / 85%; health floor 1.5 with the tier caps off.
 */
contract CollateralConcentrationTest is Test {
    VaipakamDiamond diamond;
    CollateralConcentrationFacet cc;
    ConcentrationStoreFacet store;
    address asset = makeAddr("collateral");
    address lent = makeAddr("lent");
    address rando = makeAddr("rando");

    uint256 constant FLOOR_DEPTH = 5_000e18;
    uint256 constant TIER1_DEPTH = 50_000e18;
    uint256 constant TIER2_DEPTH = 500_000e18;
    uint256 constant TIER3_DEPTH = 5_000_000e18;

    function setUp() public {
        DiamondCutFacet cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(address(this), address(cutFacet));
        HelperTest helper = new HelperTest();

        bytes4[] memory storeSel = new bytes4[](12);
        storeSel[0] = ConcentrationStoreFacet.setPledged.selector;
        storeSel[1] = ConcentrationStoreFacet.setTiered.selector;
        storeSel[2] = ConcentrationStoreFacet.setAssetCeiling.selector;
        storeSel[3] = ConcentrationStoreFacet.setProven.selector;
        storeSel[4] = ConcentrationStoreFacet.setLoan.selector;
        storeSel[5] = ConcentrationStoreFacet.setRefinanceTarget.selector;
        storeSel[6] = ConcentrationStoreFacet.setSaleLink.selector;
        storeSel[7] = ConcentrationStoreFacet.setSourceStamp.selector;
        storeSel[8] = ConcentrationStoreFacet.setPrincipalIlliquid.selector;
        storeSel[9] = ConcentrationStoreFacet.setPrincipal.selector;
        storeSel[10] = ConcentrationStoreFacet.setOwed.selector;
        storeSel[11] = ConcentrationStoreFacet.setPledgeOffer.selector;
        bytes4[] memory priceSel = new bytes4[](3);
        priceSel[0] = NumeraireValueFacet.getNumeraireValue.selector;
        priceSel[1] = NumeraireValueFacet.getAmountForNumeraireValue.selector;
        priceSel[2] = OracleFacet.checkLiquidity.selector;

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](4);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(AccessControlFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helper.getAccessControlFacetSelectors()
        });
        cuts[1] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(CollateralConcentrationFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helper.getCollateralConcentrationFacetSelectors()
        });
        cuts[2] = IDiamondCut.FacetCut({
            facetAddress: address(new ConcentrationStoreFacet()),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: storeSel
        });
        cuts[3] = IDiamondCut.FacetCut({
            facetAddress: address(new OneToOnePriceFacet()),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: priceSel
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        AccessControlFacet(address(diamond)).initializeAccessControl();
        cc = CollateralConcentrationFacet(address(diamond));
        store = ConcentrationStoreFacet(address(diamond));
        // Both assets have a full record of calm days and the lent asset is
        // of the deepest tier, so the collateral's tier decides the figures
        // unless a case says otherwise.
        vm.warp(400 days);
        LibTestPriceDays.calm(address(diamond), asset);
        LibTestPriceDays.calm(address(diamond), lent);
        _tiersOf(lent, 3, 3, 3);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    /// @dev The asset measures, holds and has proven tier `t`: its
    ///      effective tier and the exposure size's tier are both `t`.
    function _tier(uint8 t) internal {
        _tiers(t, t, t);
    }

    /// @dev #4164 — the measured tier, the confidence cap and the proven
    ///      tier set apart.
    function _tiers(uint8 measured, uint8 confidence, uint8 proven) internal {
        _tiersOf(asset, measured, confidence, proven);
    }

    function _tiersOf(address a, uint8 measured, uint8 confidence, uint8 proven) internal {
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(OracleFacet.getLiquidityTier.selector, a), abi.encode(measured)
        );
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(IConfidenceTierCap.confidenceCap.selector, a), abi.encode(confidence)
        );
        uint8 effective = measured == 0 ? 0 : (confidence < measured ? confidence : measured);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, a),
            abi.encode(effective)
        );
        store.setProven(a, proven);
    }

    /// @dev Pledge `value` worth of the asset (amount == value, priced 1:1).
    function _pledgedValue(uint256 value) internal {
        store.setPledged(asset, value);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(NumeraireValueFacet.getNumeraireValue.selector, asset, value, false),
            abi.encode(value)
        );
    }

    function _cap() internal view returns (uint256 cap, uint8 level, bool binds) {
        LibLoanFigures.Figures memory f = _figures();
        return (f.capBps, f.level, f.loweredCapBinds);
    }

    function _figures() internal view returns (LibLoanFigures.Figures memory) {
        return cc.newLoanFigures(asset, lent);
    }

    // ─── Settings ────────────────────────────────────────────────────────

    function test_Defaults() public view {
        (uint16 c, uint16 h, uint16 step) = cc.getConcentrationConfig();
        assertEq(c, 200);
        assertEq(h, 300);
        assertEq(step, 1000);
        (c, h) = cc.getAssetConcentrationThresholds(asset);
        assertEq(c, 200);
        assertEq(h, 300);
    }

    function _refused(bytes32 name, uint256 v, uint256 lo, uint256 hi) internal {
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.ParameterOutOfRange.selector, name, v, lo, hi));
    }

    /// @custom:statement PRC-631
    function test_SetConfig_BoundsAndEvent() public {
        vm.expectEmit(address(diamond));
        emit CollateralConcentrationFacet.ConcentrationConfigSet(250, 400, 2500);
        cc.setConcentrationConfig(250, 400, 2500);
        (uint16 c, uint16 h, uint16 step) = cc.getConcentrationConfig();
        assertEq(c, 250);
        assertEq(h, 400);
        assertEq(step, 2500);

        // Zero keeps each default.
        cc.setConcentrationConfig(0, 0, 0);
        (c, h, step) = cc.getConcentrationConfig();
        assertEq(c, 200);
        assertEq(h, 300);
        assertEq(step, 1000);

        _refused("concentrationCaution", 99, 100, 500);
        cc.setConcentrationConfig(99, 300, 1000);
        _refused("concentrationCaution", 501, 100, 500);
        cc.setConcentrationConfig(501, 600, 1000);
        _refused("concentrationHigh", 200, 201, 499);
        cc.setConcentrationConfig(200, 200, 1000);
        _refused("concentrationStep", 499, 500, 2500);
        cc.setConcentrationConfig(200, 300, 499);
        _refused("concentrationStep", 2501, 500, 2500);
        cc.setConcentrationConfig(200, 300, 2501);
        // Each bound itself is accepted.
        cc.setConcentrationConfig(100, 101, 500);
        cc.setConcentrationConfig(200, 499, 2500);
    }

    function test_SetConfig_AdminOnly() public {
        vm.prank(rando);
        vm.expectRevert();
        cc.setConcentrationConfig(250, 400, 1000);
        vm.prank(rando);
        vm.expectRevert();
        cc.setAssetConcentrationConfig(asset, 150, 250);
    }

    function test_AssetConfig_TighterOnly() public {
        vm.expectEmit(address(diamond));
        emit CollateralConcentrationFacet.AssetConcentrationConfigSet(asset, 150, 250);
        cc.setAssetConcentrationConfig(asset, 150, 250);
        (uint16 c, uint16 h) = cc.getAssetConcentrationThresholds(asset);
        assertEq(c, 150);
        assertEq(h, 250);

        // Looser than the platform is refused.
        _refused("assetConcentrationCaution", 210, 100, 200);
        cc.setAssetConcentrationConfig(asset, 210, 290);
        _refused("assetConcentrationHigh", 310, 101, 300);
        cc.setAssetConcentrationConfig(asset, 150, 310);
        // High must stay above Caution once combined with the platform value.
        _refused("assetConcentrationOrder", 180, 201, 300);
        cc.setAssetConcentrationConfig(asset, 0, 180);

        // A later platform tightening below the asset's own value wins.
        cc.setConcentrationConfig(120, 220, 1000);
        (c, h) = cc.getAssetConcentrationThresholds(asset);
        assertEq(c, 120);
        assertEq(h, 220);
    }

    function test_AssetConfig_ZeroAddressRefused() public {
        vm.expectRevert(IVaipakamErrors.InvalidAddress.selector);
        cc.setAssetConcentrationConfig(address(0), 150, 250);
    }

    // ─── Levels and the depth reference ─────────────────────────────────

    function test_NothingPledged_IsNormal() public {
        _tier(2);
        store.setTiered(true);
        CollateralConcentrationFacet.Concentration memory c = cc.getConcentration(asset);
        assertEq(c.pledged, 0);
        assertTrue(c.priced);
        assertEq(c.level, LibVaipakam.CONCENTRATION_NORMAL);
        assertEq(c.depthRef, TIER2_DEPTH);
        assertEq(c.capBps, 6000);
    }

    function test_ThresholdBoundaries_Tier2Tiered() public {
        _tier(2);
        store.setTiered(true);

        // Just under 2x: Normal.
        _pledgedValue(TIER2_DEPTH * 2 - 1e18 * 10_000);
        (uint256 cap, uint8 level, bool binds) = _cap();
        assertEq(level, LibVaipakam.CONCENTRATION_NORMAL);
        assertEq(cap, 6000);
        assertFalse(binds);

        // Exactly 2x: Caution, cap unchanged.
        _pledgedValue(TIER2_DEPTH * 2);
        (cap, level, binds) = _cap();
        assertEq(level, LibVaipakam.CONCENTRATION_CAUTION);
        assertEq(cap, 6000);
        assertFalse(binds);

        // Exactly 3x: High, cap is tier 1's.
        _pledgedValue(TIER2_DEPTH * 3);
        (cap, level, binds) = _cap();
        assertEq(level, LibVaipakam.CONCENTRATION_HIGH);
        assertEq(cap, 5000);
        assertTrue(binds);

        CollateralConcentrationFacet.Concentration memory c = cc.getConcentration(asset);
        assertEq(c.ratioX100, 300);
        assertEq(c.regimeCapBps, 6000);
        assertEq(c.loweredCapBps, 5000);
        assertTrue(c.loweredCapBinds);
    }

    function test_Tier3High_StepsToTier2() public {
        _tier(3);
        store.setTiered(true);
        _pledgedValue(TIER3_DEPTH * 10);
        (uint256 cap, uint8 level, bool binds) = _cap();
        assertEq(level, LibVaipakam.CONCENTRATION_HIGH);
        assertEq(cap, 6000);
        assertTrue(binds);
    }

    function test_LowestTier_UsesStep() public {
        _tier(1);
        store.setTiered(true);
        _pledgedValue(TIER1_DEPTH * 10);
        (uint256 cap, uint8 level, bool binds) = _cap();
        assertEq(level, LibVaipakam.CONCENTRATION_HIGH);
        assertEq(cap, 4000); // 50% less the default 10-point step
        assertTrue(binds);

        cc.setConcentrationConfig(0, 0, 2500);
        (cap,,) = _cap();
        assertEq(cap, 2500);
    }

    function test_TierChange_MovesDepthReference() public {
        // The same pledged value is High against tier 2's depth and Normal
        // against tier 3's, ten times deeper.
        _pledgedValue(TIER2_DEPTH * 10);
        store.setTiered(true);
        _tier(2);
        (, uint8 level,) = _cap();
        assertEq(level, LibVaipakam.CONCENTRATION_HIGH);
        _tier(3);
        CollateralConcentrationFacet.Concentration memory c = cc.getConcentration(asset);
        assertEq(c.depthRef, TIER3_DEPTH);
        assertEq(c.ratioX100, 100);
        assertEq(c.level, LibVaipakam.CONCENTRATION_NORMAL);
        assertEq(c.capBps, 6500);
    }

    function test_AssetThresholds_Apply() public {
        _tier(2);
        store.setTiered(true);
        _pledgedValue(TIER2_DEPTH * 3 / 2);
        (, uint8 level,) = _cap();
        assertEq(level, LibVaipakam.CONCENTRATION_NORMAL);
        cc.setAssetConcentrationConfig(asset, 150, 250);
        (, level,) = _cap();
        assertEq(level, LibVaipakam.CONCENTRATION_CAUTION);
    }

    /// @notice An asset with no tier still takes loans, at the shallowest
    ///         tier's cap less the step; at High that cap is lowered by the
    ///         step once more.
    /// @custom:statement PRC-615
    /// @custom:statement PRC-632
    function test_NoTier_HasItsOwnCapAndSteps() public {
        _tier(0);
        store.setTiered(true);
        LibLoanFigures.Figures memory f = _figures();
        assertEq(f.tier, 0);
        assertEq(f.capBps, 4000);
        assertEq(f.lineBps, 7500);
        assertEq(f.healthFloor, 1.5e18);
        // Its depth reference is the floor probe ($5k).
        _pledgedValue(FLOOR_DEPTH * 3);
        (uint256 cap, uint8 level, bool binds) = _cap();
        assertEq(level, LibVaipakam.CONCENTRATION_HIGH);
        assertEq(cap, 3000);
        assertTrue(binds);
    }

    /// @notice The loan's tier is the lower of both assets' tiers, and every
    ///         figure of it follows.
    /// @custom:statement PRC-662
    function test_LentAssetsTierDecidesToo() public {
        _tier(3);
        store.setTiered(true);
        LibLoanFigures.Figures memory f = _figures();
        assertEq(f.tier, 3);
        assertEq(f.capBps, 6500);
        assertEq(f.lineBps, 8500);
        _tiersOf(lent, 2, 2, 2);
        f = _figures();
        assertEq(f.tier, 2);
        assertEq(f.lendingTier, 2);
        assertEq(f.capBps, 6000);
        assertEq(f.lineBps, 8000);
        _tiersOf(lent, 0, 0, 0);
        f = _figures();
        assertEq(f.tier, 0);
        assertEq(f.capBps, 4000);
        assertEq(f.lineBps, 7500);
    }

    /// @notice A recorded price swing of either asset lowers the cap and the
    ///         line only: the loan keeps its tier. An asset with too short a
    ///         record has the first tier's figures.
    /// @custom:statement PRC-665
    function test_PriceSwingsLowerCapAndLineOnly() public {
        _tier(3);
        store.setTiered(true);
        LibTestPriceDays.swings(address(diamond), asset, 1_200);
        LibLoanFigures.Figures memory f = _figures();
        assertEq(f.tier, 3);
        assertEq(f.figureTier, 2);
        assertEq(f.capBps, 6000);
        assertEq(f.lineBps, 8000);
        LibTestPriceDays.calm(address(diamond), asset);
        LibTestPriceDays.swings(address(diamond), lent, 1_600);
        f = _figures();
        assertEq(f.tier, 3);
        assertEq(f.figureTier, 1);
        assertEq(f.capBps, 5000);
        assertEq(f.lineBps, 7500);
        // Past the last step: the figures of no tier, still a loan of tier 3.
        LibTestPriceDays.swings(address(diamond), lent, 2_001);
        f = _figures();
        assertEq(f.tier, 3);
        assertEq(f.figureTier, 0);
        assertEq(f.capBps, 4000);
        assertEq(f.healthFloor, 1e18);
        // Never recorded.
        LibTestPriceDays.calm(address(diamond), lent);
        address fresh = makeAddr("fresh");
        _tiersOf(fresh, 3, 3, 3);
        f = cc.newLoanFigures(fresh, lent);
        assertEq(f.tier, 3);
        assertEq(f.figureTier, 1);
    }

    function test_AssetCeiling_BelowLoweredCap_NotBinding() public {
        _tier(2);
        store.setTiered(true);
        store.setAssetCeiling(asset, 4500);
        _pledgedValue(TIER2_DEPTH * 10);
        (uint256 cap, uint8 level, bool binds) = _cap();
        assertEq(level, LibVaipakam.CONCENTRATION_HIGH);
        assertEq(cap, 4500);
        assertFalse(binds);
    }

    // ─── Untiered regime ────────────────────────────────────────────────

    /// @dev Design decision: a tier-3 asset in the untiered regime is High
    ///      but the lowered cap (tier 2's 60%) is not below what the HF floor
    ///      already allows (85% / 1.5 = 56.66%), so nothing is lowered and
    ///      the view says so.
    function test_Untiered_Tier3High_CapNotBinding() public {
        _tier(3);
        _pledgedValue(TIER3_DEPTH * 10);
        (uint256 cap, uint8 level, bool binds) = _cap();
        assertEq(level, LibVaipakam.CONCENTRATION_HIGH);
        assertFalse(binds);
        assertEq(cap, 10_000); // the asset ceiling (unset); the HF gate binds beside it
        CollateralConcentrationFacet.Concentration memory c = cc.getConcentration(asset);
        assertEq(c.regimeCapBps, 5666);
        assertEq(c.loweredCapBps, 6000);
        assertFalse(c.loweredCapBinds);
    }

    function test_Untiered_Tier2High_Binds() public {
        _tier(2);
        _pledgedValue(TIER2_DEPTH * 10);
        (uint256 cap, uint8 level, bool binds) = _cap();
        assertEq(level, LibVaipakam.CONCENTRATION_HIGH);
        assertTrue(binds); // 50% < 80% / 1.5 = 53.33%
        assertEq(cap, 5000);
    }

    function test_Untiered_Tier1High_Binds() public {
        _tier(1);
        _pledgedValue(TIER1_DEPTH * 10);
        (uint256 cap,, bool binds) = _cap();
        assertTrue(binds); // 40% < 75% / 1.5 = 50%
        assertEq(cap, 4000);
    }

    // ─── Price ──────────────────────────────────────────────────────────

    function test_Unpriced_ViewSaysUnknown_GateReverts() public {
        _tier(2);
        store.setTiered(true);
        store.setPledged(asset, 1e18);
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(NumeraireValueFacet.getNumeraireValue.selector, asset, 1e18, false),
            "no price"
        );
        CollateralConcentrationFacet.Concentration memory c = cc.getConcentration(asset);
        assertFalse(c.priced);
        assertEq(c.pledgedValue, 0);
        assertEq(c.level, LibVaipakam.CONCENTRATION_NORMAL);
        vm.expectRevert();
        cc.newLoanFigures(asset, lent);
    }

    // ─── The pledged total follows every collateral lien change ─────────

    function test_PledgedTotal_FollowsLienWriter() public {
        LienHarness h = new LienHarness();
        address b = makeAddr("borrower");
        address b2 = makeAddr("borrower2");
        h.setLoan(1, b, asset, 100e18, LibVaipakam.AssetType.ERC20, LibVaipakam.AssetType.ERC20);
        h.setLoan(2, b2, asset, 50e18, LibVaipakam.AssetType.ERC20, LibVaipakam.AssetType.ERC20);

        h.create(1);
        h.create(2);
        assertEq(h.pledged(asset), 150e18);

        h.decrement(1, 30e18); // a partial liquidation slice
        assertEq(h.pledged(asset), 120e18);

        h.increment(1, 10e18); // a top-up
        assertEq(h.pledged(asset), 130e18);

        h.release(1); // repaid
        assertEq(h.pledged(asset), 50e18);
        h.release(1); // idempotent
        assertEq(h.pledged(asset), 50e18);

        h.increment(1, 20e18); // fallback entry re-liens the custody
        assertEq(h.pledged(asset), 70e18);
        h.release(1);

        // Refinance carry-over: the lien moves keys, the total does not move.
        h.setLoan(3, b2, asset, 50e18, LibVaipakam.AssetType.ERC20, LibVaipakam.AssetType.ERC20);
        assertTrue(h.rekey(2, 3));
        assertEq(h.pledged(asset), 50e18);
        h.release(2); // the old id is a tombstone now
        assertEq(h.pledged(asset), 50e18);

        // Obligation handover: released, then re-created for the new borrower.
        h.release(3);
        assertEq(h.pledged(asset), 0);
        h.setLoan(3, b, asset, 50e18, LibVaipakam.AssetType.ERC20, LibVaipakam.AssetType.ERC20);
        h.recreate(3);
        assertEq(h.pledged(asset), 50e18);
    }

    function test_PledgedTotal_CountsErc20CollateralOnly() public {
        LienHarness h = new LienHarness();
        address b = makeAddr("borrower");
        // NFT collateral is liened but not part of the ERC-20 total.
        h.setLoan(1, b, asset, 1, LibVaipakam.AssetType.ERC721, LibVaipakam.AssetType.ERC20);
        h.create(1);
        assertEq(h.pledged(asset), 0);
        h.release(1);
        // A rental loan (the lent asset is an NFT) carries no collateral lien.
        h.setLoan(2, b, asset, 100e18, LibVaipakam.AssetType.ERC20, LibVaipakam.AssetType.ERC721);
        h.create(2);
        assertEq(h.pledged(asset), 0);
    }

    /// @notice Owner-account review (PRC-630, PRC-533): only a priced loan's
    ///         lien counts, from the lien's making to its release, and a
    ///         re-key between a priced and an unpriced loan adds or takes
    ///         off the amount.
    /// @custom:statement PRC-630
    function test_PledgedTotal_CountsPricedLoansOnly() public {
        LienHarness h = new LienHarness();
        address b = makeAddr("borrower");
        h.setLoan(1, b, asset, 100e18, LibVaipakam.AssetType.ERC20, LibVaipakam.AssetType.ERC20);
        h.setPrincipalIlliquid(1);
        h.create(1);
        assertEq(h.pledged(asset), 0, "an unpriced loan's lien is not counted");
        h.increment(1, 10e18);
        h.decrement(1, 5e18);
        assertEq(h.pledged(asset), 0);
        h.release(1);
        assertEq(h.pledged(asset), 0, "and its release takes nothing off");
        // A priced loan beside it counts as before.
        h.setLoan(2, b, asset, 40e18, LibVaipakam.AssetType.ERC20, LibVaipakam.AssetType.ERC20);
        h.create(2);
        assertEq(h.pledged(asset), 40e18);
        // Re-key priced -> unpriced takes it off; unpriced -> priced adds it.
        h.setLoan(3, b, asset, 40e18, LibVaipakam.AssetType.ERC20, LibVaipakam.AssetType.ERC20);
        h.setPrincipalIlliquid(3);
        assertTrue(h.rekey(2, 3));
        assertEq(h.pledged(asset), 0);
        h.setLoan(4, b, asset, 40e18, LibVaipakam.AssetType.ERC20, LibVaipakam.AssetType.ERC20);
        assertTrue(h.rekey(3, 4));
        assertEq(h.pledged(asset), 40e18);
    }

    /// @notice PRC-533 — an opening where only the collateral reads liquid
    ///         is an unpriced loan: the limit does not ask it, in the opening
    ///         and in the preview alike.
    /// @custom:statement PRC-533
    function test_Exposure_UnpricedLoanIsNotAsked() public {
        _tier(1);
        store.setPledged(asset, TIER1_DEPTH * 5 + 1);
        store.setLoan(1, 41, asset, 1_000, false);
        store.setPrincipalIlliquid(1);
        cc.openingFigures(1);
        (bool ok,,) = cc.previewOpeningExposure(0, lent, asset, 1);
        assertFalse(ok, "both liquid: asked, and refused");
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, lent),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.liquidityAnswer.selector, lent),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid, address(0))
        );
        (ok,,) = cc.previewOpeningExposure(0, lent, asset, 1);
        assertTrue(ok, "the lending asset not liquid: not asked");
    }

    // ─── #4164 — the exposure limit (PRC-540, PRC-541) ───────────────────

    function _exposure() internal view returns (CollateralConcentrationFacet.Exposure memory) {
        return cc.getExposure(asset);
    }

    /// @custom:statement PRC-540
    function test_Exposure_DefaultLimitIsFiveTimesTheDepth() public {
        _tier(2);
        CollateralConcentrationFacet.Exposure memory e = _exposure();
        assertEq(e.limitX100, 500);
        assertEq(e.depthTier, 2);
        assertEq(e.depthRef, TIER2_DEPTH);
        assertEq(e.limitValue, TIER2_DEPTH * 5);
        assertEq(e.limitAmount, TIER2_DEPTH * 5);
        assertEq(e.roomAmount, TIER2_DEPTH * 5);
        assertTrue(e.priced);
    }

    /// @custom:statement PRC-540
    function test_Exposure_SetLimit_BoundsEventAndAdminOnly() public {
        vm.expectEmit(address(diamond));
        emit CollateralConcentrationFacet.ExposureLimitSet(1500);
        cc.setExposureLimit(1500);
        _tier(1);
        assertEq(_exposure().limitValue, TIER1_DEPTH * 15);
        // Zero restores the default.
        cc.setExposureLimit(0);
        assertEq(_exposure().limitX100, 500);
        // Never at or below the platform High threshold (3x), never past 20x.
        _refused("exposureLimit", 300, 301, 2000);
        cc.setExposureLimit(300);
        _refused("exposureLimit", 2001, 301, 2000);
        cc.setExposureLimit(2001);
        vm.prank(rando);
        vm.expectRevert();
        cc.setExposureLimit(1000);
    }

    /// @custom:statement PRC-540
    function test_Exposure_HighThresholdStaysBelowTheLimit() public {
        // High at or above the limit (5x) is refused; just below is fine.
        _refused("concentrationHigh", 500, 201, 499);
        cc.setConcentrationConfig(200, 500, 1000);
        cc.setConcentrationConfig(200, 499, 1000);
    }

    /// @notice #4409 review: the limit reads the proven tier as it stands
    ///         now, so a record whose source can no longer be shown to stand
    ///         in the register it was written against sizes from none. This
    ///         Diamond has no price guard, so the register cannot be asked.
    /// @custom:statement PRC-542
    function test_Exposure_ProvenTierWhoseSourceCannotBeShown_SizesFromNone() public {
        _tiers(3, 3, 3);
        assertEq(_exposure().provenTier, 3, "a record never stamped stands");
        store.setSourceStamp(asset, makeAddr("register"), 5);
        CollateralConcentrationFacet.Exposure memory e = _exposure();
        assertEq(e.provenTier, 0);
        assertEq(e.depthTier, 0);
    }

    /// @custom:statement PRC-540
    function test_Exposure_SizesFromTheLowerOfMeasuredAndProven() public {
        // Measured above proven: the proven tier sizes the limit.
        _tiers(3, 3, 1);
        CollateralConcentrationFacet.Exposure memory e = _exposure();
        assertEq(e.measuredTier, 3);
        assertEq(e.provenTier, 1);
        assertEq(e.depthTier, 1);
        assertEq(e.limitValue, TIER1_DEPTH * 5);
        // Proven above measured: the measured tier, read live.
        _tiers(1, 3, 3);
        assertEq(_exposure().limitValue, TIER1_DEPTH * 5);
    }

    /// @custom:statement PRC-540
    function test_Exposure_NoTierReadsTheFloorSize() public {
        // No measured tier.
        _tiers(0, 0, 3);
        assertEq(_exposure().limitValue, FLOOR_DEPTH * 5);
        // No proven tier (a fresh deploy before any step is held).
        _tiers(3, 3, 0);
        assertEq(_exposure().depthRef, FLOOR_DEPTH);
        assertEq(_exposure().limitValue, FLOOR_DEPTH * 5);
    }

    /// @custom:statement PRC-540
    function test_Exposure_NoReadingRecordedAddsNoRoomAndRefusesNothing() public {
        // A lapsed confidence tier (cap 0, no reading) moves neither the
        // limit nor the room: the proven tier does not lapse.
        _tiers(3, 3, 3);
        uint256 room = _exposure().roomAmount;
        _tiers(3, 0, 3);
        assertEq(_exposure().roomAmount, room);
        assertEq(_exposure().limitValue, TIER3_DEPTH * 5);
    }

    /// @custom:statement PRC-540
    function test_Exposure_OneUnitInsideAndOutsideTheRoom() public {
        _tier(1);
        uint256 limit = TIER1_DEPTH * 5;
        store.setPledged(asset, limit - 100);
        assertEq(_exposure().roomAmount, 100);
        cc.requireExposureRoom(asset, 100);
        (bool ok, uint256 room) = cc.previewNewExposure(asset, 100);
        assertTrue(ok);
        assertEq(room, 100);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.ExposureLimitReached.selector, asset, 100, 101));
        cc.requireExposureRoom(asset, 101);
        (ok,) = cc.previewNewExposure(asset, 101);
        assertFalse(ok);
    }

    /// @custom:statement PRC-540
    function test_Exposure_TierFallPutsTheTotalPastTheLimit() public {
        // Pledged within tier 3's limit; the tier falls to 1 and the total is
        // now past the limit: no room, every new pledge refused. Open loans
        // are not touched (nothing here writes a loan).
        _tier(3);
        store.setPledged(asset, TIER1_DEPTH * 25);
        assertGt(_exposure().roomAmount, 0);
        _tiers(1, 1, 3);
        CollateralConcentrationFacet.Exposure memory e = _exposure();
        assertEq(e.roomAmount, 0);
        assertEq(e.roomValue, 0);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.ExposureLimitReached.selector, asset, 0, 1));
        cc.requireExposureRoom(asset, 1);
    }

    /// @dev #4164 — the obligation handover's admission: with the asset past
    ///      its limit, an incoming pledge no larger than the loan's is new
    ///      exposure of nothing and is not asked; one unit more is refused
    ///      for the whole new pledge (the old lien is already released).
    /// @custom:statement PRC-540
    /// @custom:statement PRC-541
    function test_HandoverAdmitted_AsksTheLimitOnlyForALargerPledge() public {
        _tier(3);
        store.setPledged(asset, TIER1_DEPTH * 25);
        _tiers(1, 1, 3);
        store.setLoan(7, 70, asset, 1_000, false);
        store.setPledgeOffer(71, 1_000, 0, 10_000);
        cc.requireHandoverAdmitted(7, 71);
        store.setPledgeOffer(71, 1_001, 0, 10_000);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.ExposureLimitReached.selector, asset, 0, 1_001));
        cc.requireHandoverAdmitted(7, 71);
    }

    /// @dev #4475 — the same admission holds the incoming borrower's bound
    ///      against the stamp the loan records (the handover stamps nothing),
    ///      with the error loan creation raises.
    function test_HandoverAdmitted_RefusesAStampOutsideTheBound() public {
        store.setLoan(7, 70, asset, 1_000, false);
        store.setPledgeOffer(71, 1_000, 0, 10_000);
        cc.requireHandoverAdmitted(7, 71);
        store.setPledgeOffer(71, 1_000, 1, 10_000);
        vm.expectRevert(abi.encodeWithSelector(LibCollateralStamp.OpeningStampBelowBound.selector, 0, 1, 0, 10_000));
        cc.requireHandoverAdmitted(7, 71);
    }

    /// @custom:statement PRC-540
    function test_Exposure_UnpricedViewSaysUnknownAndOpeningReverts() public {
        _tier(2);
        store.setPledged(asset, 1e18);
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(NumeraireValueFacet.getAmountForNumeraireValue.selector),
            "no price"
        );
        CollateralConcentrationFacet.Exposure memory e = _exposure();
        assertFalse(e.priced);
        assertEq(e.roomAmount, 0);
        (bool ok,) = cc.previewNewExposure(asset, 1);
        assertFalse(ok);
        vm.expectRevert();
        cc.requireExposureRoom(asset, 1);
    }

    /// @custom:statement PRC-540
    /// @custom:statement PRC-541
    function test_Exposure_NewLoanAtTheLimit() public {
        _tier(1);
        uint256 limit = TIER1_DEPTH * 5;
        store.setPledged(asset, limit - 10);
        store.setLoan(1, 11, asset, 10, false);
        cc.openingFigures(1);
        store.setLoan(2, 12, asset, 11, false);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.ExposureLimitReached.selector, asset, 10, 11));
        cc.openingFigures(2);
    }

    /// @custom:statement PRC-541
    function test_Exposure_RefinanceCountsOnlyTheIncrease() public {
        _tier(1);
        uint256 limit = TIER1_DEPTH * 5;
        // Already past the limit, the old loan pledging 1,000.
        store.setPledged(asset, limit + 1);
        store.setLoan(1, 1, asset, 1_000, false);
        store.setRefinanceTarget(21, 1);
        // A refinance pledging no more is not refused.
        store.setLoan(2, 21, asset, 1_000, false);
        cc.openingFigures(2);
        // One that pledges more is.
        store.setLoan(3, 21, asset, 1_001, false);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.ExposureLimitReached.selector, asset, 0, 1));
        cc.openingFigures(3);
        // A refinance into another asset pledges the whole new amount.
        store.setLoan(1, 1, makeAddr("other"), 1_000, false);
        store.setLoan(4, 21, asset, 1, false);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.ExposureLimitReached.selector, asset, 0, 1));
        cc.openingFigures(4);
    }

    /// @custom:statement PRC-541
    function test_Exposure_SaleVehicleCountsOnlyTheIncrease() public {
        _tier(1);
        store.setPledged(asset, TIER1_DEPTH * 5 + 1);
        store.setLoan(1, 1, asset, 500, false);
        store.setSaleLink(31, 1);
        store.setLoan(2, 31, asset, 500, false);
        cc.openingFigures(2);
    }

    /// @custom:statement PRC-541
    function test_Exposure_NonErc20PledgeIsNotAsked() public {
        _tier(1);
        store.setPledged(asset, TIER1_DEPTH * 5 + 1);
        store.setLoan(1, 41, asset, 1, true);
        cc.openingFigures(1);
    }

    /// @custom:statement PRC-541
    function test_Exposure_PreviewOpeningUsesTheSameRule() public {
        _tier(1);
        store.setPledged(asset, TIER1_DEPTH * 5 + 1);
        store.setLoan(1, 1, asset, 1_000, false);
        store.setRefinanceTarget(21, 1);
        (bool ok,,) = cc.previewOpeningExposure(21, lent, asset, 1_000);
        assertTrue(ok);
        (ok,,) = cc.previewOpeningExposure(21, lent, asset, 1_001);
        assertFalse(ok);
        (ok,,) = cc.previewOpeningExposure(0, lent, asset, 1);
        assertFalse(ok);
        // Collateral that is not liquid is not asked, as the opening skips it.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, asset),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.liquidityAnswer.selector, asset),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid, address(0))
        );
        (ok,,) = cc.previewOpeningExposure(0, lent, asset, 1);
        assertTrue(ok);
    }

    /// @custom:statement PRC-631
    function test_Concentration_RatioOnTheExposureSizeIgnoresALapse() public {
        // Proven tier 3, measured 3, confidence lapsed (cap 0): the effective
        // tier is 0 (its caps), but the ratio and the recorded level read the
        // tier-3 size, so silence marks no loan.
        store.setTiered(true);
        _pledgedValue(TIER2_DEPTH * 10);
        _tiers(3, 0, 3);
        CollateralConcentrationFacet.Concentration memory c = cc.getConcentration(asset);
        assertEq(c.tier, 0);
        assertEq(c.depthRef, TIER3_DEPTH);
        assertEq(c.ratioX100, 100);
        assertEq(c.level, LibVaipakam.CONCENTRATION_NORMAL);
        // A lowering by governance (the proven tier falls) does reach it.
        _tiers(3, 0, 2);
        c = cc.getConcentration(asset);
        assertEq(c.depthRef, TIER2_DEPTH);
        assertEq(c.level, LibVaipakam.CONCENTRATION_HIGH);
    }

    /// @notice Measured 3, proven 1, confidence lapsed: the loan has no tier
    ///         and that cap; the ratio reads tier 1's size, which does not
    ///         lapse, and at High the cap goes down by the step. The opening
    ///         records the same.
    /// @custom:statement PRC-631
    /// @custom:statement PRC-632
    function test_Concentration_LapsedTierStillStepsAtHigh() public {
        store.setTiered(true);
        _pledgedValue(TIER1_DEPTH * 3);
        _tiers(3, 0, 1);
        CollateralConcentrationFacet.Concentration memory c = cc.getConcentration(asset);
        assertEq(c.tier, 0);
        assertEq(c.depthRef, TIER1_DEPTH);
        assertEq(c.level, LibVaipakam.CONCENTRATION_HIGH);
        assertEq(c.regimeCapBps, 4000);
        assertEq(c.loweredCapBps, 3000);
        assertTrue(c.loweredCapBinds);
        assertEq(c.capBps, 3000);
        store.setLoan(1, 0, asset, 1, false);
        LibLoanFigures.Figures memory f = cc.openingFigures(1);
        assertEq(f.capBps, 3000);
        assertEq(f.tier, 0);
        assertEq(f.level, LibVaipakam.CONCENTRATION_HIGH);
        assertTrue(f.loweredCapBinds);
    }

    // ─── The lending limit (PRC-663) ─────────────────────────────────────

    /// @dev A priced loan from `offerId`, with a small pledge well inside its
    ///      own limit, lending `principal` of the lent asset.
    function _lendingLoan(uint256 loanId, uint256 offerId, uint256 principal) internal {
        store.setLoan(loanId, offerId, asset, 1, false);
        store.setPrincipal(loanId, lent, principal);
    }

    /// @custom:statement PRC-663
    function test_Lending_LimitFollowsTheLentAssetsDepth() public {
        CollateralConcentrationFacet.Lending memory l = cc.getLending(lent);
        assertEq(l.depthTier, 3);
        assertEq(l.limitX100, 500);
        assertEq(l.limitValue, TIER3_DEPTH * 5);
        assertEq(l.limitAmount, TIER3_DEPTH * 5);
        assertEq(l.roomAmount, TIER3_DEPTH * 5);
        assertTrue(l.priced);
        // The tier falls with loans open: no room, and what is owed stands.
        store.setOwed(lent, TIER1_DEPTH * 6);
        _tiersOf(lent, 1, 1, 3);
        l = cc.getLending(lent);
        assertEq(l.owed, TIER1_DEPTH * 6);
        assertEq(l.roomAmount, 0);
    }

    /// @custom:statement PRC-663
    function test_Lending_OneUnitInsideAndOutside() public {
        _tier(3);
        store.setOwed(lent, TIER3_DEPTH * 5 - 100);
        _lendingLoan(1, 11, 100);
        cc.openingFigures(1);
        cc.requireLendingRoom(11, lent, 100);
        (bool ok, uint256 room) = cc.previewLendingRoom(11, lent, 100);
        assertTrue(ok);
        assertEq(room, 100);
        _lendingLoan(2, 12, 101);
        bytes memory refusal = abi.encodeWithSelector(IVaipakamErrors.LendingLimitReached.selector, lent, 100, 101);
        vm.expectRevert(refusal);
        cc.openingFigures(2);
        vm.expectRevert(refusal);
        cc.requireLendingRoom(12, lent, 101);
        (ok,) = cc.previewLendingRoom(12, lent, 101);
        assertFalse(ok);
        // The same loan with an unpriced side is not counted and not asked.
        store.setPrincipalIlliquid(2);
        cc.openingFigures(2);
    }

    /// @custom:statement PRC-663
    function test_Lending_RefinanceAndSaleCountOnlyTheIncrease() public {
        _tier(3);
        store.setOwed(lent, TIER3_DEPTH * 5 + 1);
        _lendingLoan(1, 1, 1_000);
        store.setRefinanceTarget(21, 1);
        _lendingLoan(2, 21, 1_000);
        cc.openingFigures(2);
        _lendingLoan(3, 21, 1_001);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.LendingLimitReached.selector, lent, 0, 1));
        cc.openingFigures(3);
        // The replaced loan was never counted, or lent another asset: the
        // whole principal is new.
        store.setPrincipalIlliquid(1);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.LendingLimitReached.selector, lent, 0, 1_000));
        cc.openingFigures(2);
        // A sale of an open loan lends nothing new.
        store.setSaleLink(31, 1);
        _lendingLoan(4, 31, 1_000);
        cc.requireLendingRoom(31, lent, 1_000);
    }

    /// @custom:statement PRC-663
    function test_Lending_UnpricedReadsAsRefusedAndOpeningReverts() public {
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(NumeraireValueFacet.getAmountForNumeraireValue.selector, lent),
            "no price"
        );
        assertFalse(cc.getLending(lent).priced);
        (bool ok,) = cc.previewLendingRoom(0, lent, 1);
        assertFalse(ok);
        vm.expectRevert();
        cc.requireLendingRoom(0, lent, 1);
    }

    /// @dev The full-Diamond helper writes the slot this suite's store
    ///      writes: the proven tier it sets is the one `getExposure` reports.
    function test_LibTestExposure_WritesTheProvenTier() public {
        _tiers(3, 3, 0);
        LibTestExposure.setProven(address(diamond), asset, 2);
        assertEq(_exposure().provenTier, 2);
        assertEq(_exposure().depthTier, 2);
    }
}
