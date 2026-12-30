// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {InstantMarketBase} from "./InstantMarketTest.t.sol";
import {Vm} from "forge-std/Vm.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {InstantFillFacet} from "../src/facets/InstantFillFacet.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {LenderAdvanceFacet} from "../src/facets/LenderAdvanceFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {RiskAccessFacet} from "../src/facets/RiskAccessFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibRiskAccess} from "../src/libraries/LibRiskAccess.sol";
import {LibSettingsVersion} from "../src/libraries/LibSettingsVersion.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibVaultCommitmentTypes as T} from "../src/vault/LibVaultCommitmentTypes.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestSettingsVersion} from "./helpers/LibTestSettingsVersion.sol";

/**
 * @title  SettingsVersionStepsTest
 * @notice VLT-751 and VLT-752 on the lending side: which steps end a new
 *         vault, and which steps name the settings version the owner was
 *         shown. The vault's own steps are in `NewVaultChoicesTest`.
 */
contract SettingsVersionStepsTest is InstantMarketBase {
    address internal d;

    function setUp() public override {
        super.setUp();
        d = address(diamond);
    }

    function _version(address who) internal view returns (uint256) {
        return VaultFactoryFacet(d).settingsVersion(who);
    }

    /// @dev Something that loosens `who`'s vault applies: one risk level up.
    function _loosen(address who) internal {
        uint8 level = RiskAccessFacet(d).getVaultRiskTier(who);
        uint256 before = _version(who);
        vm.prank(who);
        RiskAccessFacet(d).setVaultRiskTier(level + 1);
        assertEq(_version(who), before + 1, "a new version");
    }

    function _refused(address who, uint256 named) internal view returns (bytes memory) {
        return abi.encodeWithSelector(LibSettingsVersion.SettingsChanged.selector, who, named, _version(who));
    }

    function _pair() internal view returns (LibRiskAccess.PairId memory) {
        return LibRiskAccess.PairId({
            lendAsset: mockERC20,
            lendType: LibVaipakam.AssetType.ERC20,
            lendTokenId: 0,
            collAsset: mockCollateralERC20,
            collType: LibVaipakam.AssetType.ERC20,
            collTokenId: 0,
            prepayAsset: mockERC20
        });
    }

    function _params() internal view returns (LibVaipakam.CreateOfferParams memory p) {
        p.offerType = LibVaipakam.OfferType.Lender;
        p.lendingAsset = mockERC20;
        p.amount = 1000 ether;
        p.amountMax = 1000 ether;
        p.interestRateBps = 500;
        p.interestRateBpsMax = 500;
        p.collateralAsset = mockCollateralERC20;
        p.collateralAmount = 2000 ether;
        p.collateralAmountMax = 2000 ether;
        p.durationDays = TERM;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = mockERC20;
        p.maxLiqDiscountBps = 10_000;
    }

    function _post(address who) internal returns (uint256 offerId) {
        vm.prank(who);
        offerId = LibTestOfferPost.poster().createOffer(d, _params(), type(uint64).max);
    }

    // ─── VLT-751: what ends a new vault on the lending side ─────────────

    function test_anOfferPosted_endsIt() public {
        assertTrue(VaultFactoryFacet(d).isNewVault(lender2), "new before");
        _post(lender2);
        assertFalse(VaultFactoryFacet(d).isNewVault(lender2), "used");
    }

    function test_autoLendSet_endsIt() public {
        assertTrue(VaultFactoryFacet(d).isNewVault(lender2), "new before");
        _slot(lender2, 500, 1000 ether, false);
        assertFalse(VaultFactoryFacet(d).isNewVault(lender2), "used");
    }

    function test_aLoanOpened_endsItForTheBorrower() public {
        uint256 offerId = _post(lender);
        assertTrue(VaultFactoryFacet(d).isNewVault(borrower), "new before");
        LibAcceptTestSigner.signAndAccept(d, borrower, borrowerPk, offerId);
        assertFalse(VaultFactoryFacet(d).isNewVault(borrower), "used");
    }

    /// @dev A risk level's own wait is back once the vault is used.
    function test_aUsedVault_waitsForItsLevel() public {
        vm.prank(owner);
        RiskAccessFacet(d).setRiskAccessUnlockCooldown(2 days);
        _post(lender2);
        vm.prank(lender2);
        RiskAccessFacet(d).setVaultRiskTier(1);
        assertEq(RiskAccessFacet(d).getEffectiveRiskTier(lender2), 0, "waits");
        assertEq(_version(lender2), 0, "nothing applied yet");
        vm.warp(vm.getBlockTimestamp() + 2 days);
        assertEq(RiskAccessFacet(d).getEffectiveRiskTier(lender2), 1, "applies");
        assertEq(_version(lender2), 1, "and gives a new version");
    }

    // ─── VLT-752: consent to a pair without a price ─────────────────────

    /// @dev It always waits, a new vault's too; it moves the version when it
    ///      applies, and one withdrawn before that never does.
    function test_pairConsent_movesItWhenItApplies() public {
        vm.prank(owner);
        RiskAccessFacet(d).setRiskAccessUnlockCooldown(2 days);
        assertTrue(VaultFactoryFacet(d).isNewVault(lender2), "new");
        vm.prank(lender2);
        RiskAccessFacet(d).setIlliquidPairConsent(_pair(), true);
        assertEq(_version(lender2), 0, "waits, though the vault is new");
        vm.prank(lender2);
        RiskAccessFacet(d).setIlliquidPairConsent(_pair(), false);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        assertEq(_version(lender2), 0, "withdrawn before it applied");

        vm.prank(lender2);
        RiskAccessFacet(d).setIlliquidPairConsent(_pair(), true);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        assertEq(_version(lender2), 1, "applied");
        vm.prank(lender2);
        RiskAccessFacet(d).setIlliquidPairConsent(_pair(), false);
        assertEq(_version(lender2), 1, "taking it back tightens: no new version, and none taken away");
    }

    // ─── VLT-752: the steps that name it ────────────────────────────────

    /// @dev A post that names no version, or an old one, is refused whole.
    function test_anOfferPost_namesIt() public {
        _loosen(lender2);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender2);
        T.VaultProof memory none;
        vm.expectRevert(_refused(lender2, 0));
        vm.prank(lender2);
        OfferCreateFacet(d).createOffer(_params(), type(uint64).max, none);
        assertEq(ERC20(mockERC20).balanceOf(lender2), walletBefore, "nothing moved");
        _post(lender2);
    }

    function test_addingToTheLendingBalance_namesIt() public {
        _loosen(lender2);
        T.VaultProof memory none;
        vm.expectRevert(_refused(lender2, 0));
        vm.prank(lender2);
        LendingBalanceFacet(d).addLendingBalance(mockERC20, 100 ether, 0, false, 0, none);
        vm.prank(lender2);
        LibTestOfferPost.addLendingBalance(d, mockERC20, 100 ether);
        assertEq(LendingBalanceFacet(d).getLendingBalance(lender2, mockERC20), 100 ether, "added");
    }

    /// @dev Accepting a loan is paid into the borrower's vault, so the borrower
    ///      SIGNS the version with the terms: the acceptance needs no naming
    ///      call beside it, and the lender's version is not asked for.
    function test_anAcceptance_signsIt() public {
        uint256 offerId = _post(lender);
        _loosen(lender);
        _loosen(borrower);
        LibAcceptTerms.AcceptTerms memory t = LibAcceptTestSigner.buildTerms(d, borrower, offerId, true, 0);
        assertEq(t.settingsVersion, 1, "the version shown");
        LibAcceptTestSigner.giveStake(d, t);
        bytes memory sig = LibAcceptTestSigner.sign(d, t, borrowerPk);
        vm.prank(borrower);
        assertGt(OfferAcceptFacet(d).acceptOffer(offerId, t, sig), 0, "opened on the signed version alone");
    }

    /// @dev Signed at the version of the screen, then the vault was loosened
    ///      before the acceptance reached the chain: refused, and naming the
    ///      present version beside it does not make the old signature good.
    function test_anAcceptanceSignedBeforeALoosening_isRefused() public {
        uint256 offerId = _post(lender);
        _loosen(borrower);
        LibAcceptTerms.AcceptTerms memory t = LibAcceptTestSigner.buildTerms(d, borrower, offerId, true, 0);
        LibAcceptTestSigner.giveStake(d, t);
        bytes memory step =
            abi.encodeCall(OfferAcceptFacet.acceptOffer, (offerId, t, LibAcceptTestSigner.sign(d, t, borrowerPk)));
        _loosen(borrower);
        vm.expectRevert(_refused(borrower, 1));
        vm.prank(borrower);
        (bool sent,) = d.call(step);
        sent;
        (bool ok,) = address(this).call(abi.encodeCall(this.sendNaming, (borrower, 2, step)));
        assertFalse(ok, "the old signature stays refused");
    }

    function sendNaming(address who, uint64 version, bytes calldata step) external {
        LibTestSettingsVersion.sendNaming(d, who, version, step);
    }

    function _instant(address source) internal view returns (bytes memory) {
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(source);
        return abi.encodeCall(InstantMarketFacet.borrowInstant, (_req(1000 ether, 2000 ether, 700, 1000 ether), srcs));
    }

    /// @dev Refused by its own name, not reported as a source skipped.
    function test_anInstantBorrow_namesIt() public {
        _slot(lender, 500, 1000 ether, true);
        _age();
        _loosen(taker);
        bytes memory step = _instant(lender);
        vm.expectRevert(_refused(taker, 0));
        vm.prank(taker);
        (bool sent,) = d.call(step);
        sent;
        LibTestSettingsVersion.send(d, taker, step);
    }

    function test_anAdvance_namesIt() public {
        address[] memory paa = new address[](2);
        paa[0] = mockERC20;
        paa[1] = mockCollateralERC20;
        ConfigFacet(d).setPaaAssets(paa);
        vm.prank(owner);
        LenderAdvanceFacet(d).setAdvancesEnabled(true);
        _slot(lender, 500, 1000 ether, true);
        _slot(lender2, 800, 1000 ether, false);
        vm.prank(lender2);
        LenderAdvanceFacet(d).setAdvanceSlot(mockERC20, mockCollateralERC20, 0, true, 0);
        _age();
        LibTestSettingsVersion.send(d, taker, _instant(lender));
        uint256 tokenId = _loan(1).lenderTokenId;
        vm.mockCall(d, abi.encodeWithSelector(RiskFacet.calculateLTV.selector), abi.encode(MAX_INIT_LTV_BPS));
        vm.roll(block.number + 1);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        LibTestCalmPair.checkpoint(d, mockERC20, mockCollateralERC20);

        _loosen(lender);
        bytes memory step = abi.encodeCall(
            LenderAdvanceFacet.takeAdvance,
            (tokenId, lender2, 0, 500 ether, 800, 0, uint64(vm.getBlockTimestamp() + 1 hours))
        );
        vm.expectRevert(_refused(lender, 0));
        vm.prank(lender);
        (bool sent,) = d.call(step);
        sent;
        LibTestSettingsVersion.send(d, lender, step);
    }

    // ─── VLT-752: the steps that never ask ──────────────────────────────

    /// @dev Cancelling, repaying and collecting work after a loosening with
    ///      nothing named.
    function test_collectingAndCancelling_nameNone() public {
        uint256 cancelled = _post(lender);
        uint256 offerId = _post(lender);
        uint256 loanId = LibAcceptTestSigner.signAndAccept(d, borrower, borrowerPk, offerId);
        _loosen(lender);
        _loosen(borrower);

        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(lender);
        OfferCancelFacet(d).cancelOffer(cancelled);

        vm.prank(borrower);
        RepayFacet(d).repayLoan(loanId);
        vm.prank(lender);
        ClaimFacet(d).claimAsLender(loanId);
        vm.prank(borrower);
        ClaimFacet(d).claimAsBorrower(loanId);
    }

    /// @dev A repayment is no step that adds the payer's own money to its
    ///      vault: it is delivered, not held aside as if the token had refused
    ///      it, whatever either party changed since. The lender itself may
    ///      never be the payer ({LenderCannotRepayOwnLoan}).
    function test_aRepaymentAfterBothLoosened_namesNoneAndIsDelivered() public {
        uint256 loanId = LibAcceptTestSigner.signAndAccept(d, borrower, borrowerPk, _post(lender));
        _loosen(lender);
        _loosen(borrower);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        deal(mockERC20, borrower, 10_000 ether);
        vm.prank(borrower);
        ERC20(mockERC20).approve(d, type(uint256).max);
        address vault = VaultFactoryFacet(d).getOrCreateUserVault(lender);
        uint256 before = ERC20(mockERC20).balanceOf(vault);
        vm.recordLogs();
        vm.prank(borrower);
        RepayFacet(d).repayLoan(loanId);
        assertGt(ERC20(mockERC20).balanceOf(vault), before + 1000 ether, "with interest");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(logs[i].topics[0] != SettlementLegFacet.SettlementLegParked.selector, "not held aside");
        }
    }

    /// @dev A collateral top-up from the wallet is such a step.
    function test_aTopUpByTheBorrower_namesIt() public {
        uint256 loanId = LibAcceptTestSigner.signAndAccept(d, borrower, borrowerPk, _post(lender));
        _loosen(borrower);
        deal(mockCollateralERC20, borrower, 10_000 ether);
        vm.prank(borrower);
        ERC20(mockCollateralERC20).approve(d, type(uint256).max);
        vm.expectRevert(_refused(borrower, 0));
        vm.prank(borrower);
        AddCollateralFacet(d).addCollateral(loanId, 1 ether);
        LibTestSettingsVersion.send(d, borrower, abi.encodeCall(AddCollateralFacet.addCollateral, (loanId, 1 ether)));
    }

    function test_takingFromTheLendingBalance_namesNone() public {
        vm.prank(lender2);
        LibTestOfferPost.addLendingBalance(d, mockERC20, 100 ether);
        _loosen(lender2);
        vm.prank(lender2);
        LendingBalanceFacet(d).withdrawLendingBalance(lender2, mockERC20, 100 ether, lender2, 100 ether);
        assertEq(LendingBalanceFacet(d).getLendingBalance(lender2, mockERC20), 0, "taken out");
    }
}
