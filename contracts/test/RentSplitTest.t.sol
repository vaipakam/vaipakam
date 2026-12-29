// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {InstantMarketBase} from "./InstantMarketTest.t.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OfferPriceGuardFacet} from "../src/facets/OfferPriceGuardFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {VPFIDiscountFacet} from "../src/facets/VPFIDiscountFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {VPFIToken} from "../src/token/VPFIToken.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {defaultQuote} from "./helpers/ForcedSaleQuote.sol";

/**
 * @title  RentSplitTest
 * @notice Rent is split between the platform and the lender by one rule,
 *         whichever step pays it: the platform's fee, less the discount of
 *         whoever HOLDS the lender position. Every test runs a real rental;
 *         nothing in it is stubbed.
 */
contract RentSplitTest is InstantMarketBase {
    /// @dev Every step that pays a rental's rent.
    enum Step {
        Return,
        LateReturn,
        SomeDays,
        OneDay,
        EarlyClose,
        Handover,
        Default
    }

    /// @dev Divides without a rest at every rate used here.
    uint256 internal constant DAY_RENT = 10 ether;
    uint256 internal constant DAYS = 10;
    uint256 internal constant STAKE = 5_000 ether;

    address internal holder;
    address internal platform;
    VPFIToken internal vpfi;

    function setUp() public override {
        super.setUp();
        holder = _newParty("rentHolder");
        platform = makeAddr("rentTreasury");
        LibTestVaultBeacon.setTreasury(address(diamond), platform);
        VPFIToken impl = new VPFIToken();
        vpfi = VPFIToken(
            ArtifactDeploy.deploy(
                type(ERC1967Proxy).name,
                abi.encode(
                    address(impl), abi.encodeCall(VPFIToken.initialize, (address(this), address(this), address(this)))
                )
            )
        );
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true);
        VPFITokenFacet(address(diamond)).setVPFIToken(address(vpfi));
        // The stored lender takes the position with a discount of its own.
        _hold(lender);
        vm.warp(vm.getBlockTimestamp() + 4 days);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    /// @dev `who` holds enough VPFI for a discount and agreed to use it.
    function _hold(address who) internal {
        vpfi.transfer(who, STAKE);
        vm.startPrank(who);
        vpfi.approve(address(diamond), STAKE);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(STAKE);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
        vm.stopPrank();
    }

    function _params(LibVaipakam.OfferType side, uint256 term)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory p)
    {
        p.offerType = side;
        p.lendingAsset = mockNft721;
        p.amount = DAY_RENT;
        p.amountMax = DAY_RENT;
        p.durationDays = term;
        p.assetType = LibVaipakam.AssetType.ERC721;
        p.tokenId = 1;
        p.quantity = 1;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = mockERC20;
        p.collateralAssetType = LibVaipakam.AssetType.ERC20;
        p.allowsPartialRepay = side == LibVaipakam.OfferType.Lender;
        p.fillMode = LibVaipakam.FillMode.Partial;
        p.maxLiqDiscountBps = 10_000;
    }

    /// @dev A rental whose lender position now belongs to `holder`, who holds
    ///      a discount (`discounted`) or none. The stored lender, who isn't
    ///      paid, always holds one.
    function _rental(bool discounted) internal returns (LibVaipakam.Loan memory l) {
        if (discounted) _hold(holder);
        // The holder's own holding is old enough before the position arrives.
        vm.warp(vm.getBlockTimestamp() + 4 days);
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(
            address(diamond), _params(LibVaipakam.OfferType.Lender, DAYS), type(uint64).max
        );
        LibTestTiming.backdateTerms(address(diamond), offerId);
        _previewsAnswer(offerId);
        l = _loan(LibAcceptTestSigner.signAndAccept(address(diamond), borrower, borrowerPk, offerId));
        if (!l.allowsPartialRepay) {
            l.allowsPartialRepay = true;
            TestMutatorFacet(address(diamond)).setLoan(l.id, l);
        }
        LibTestPositionNFT.waitOutCooldown(address(diamond), l.lenderTokenId);
        vm.prank(lender);
        LibTestPositionNFT.core(address(diamond)).transferFrom(lender, holder, l.lenderTokenId);
        assertEq(_loan(l.id).lender, lender, "a rental keeps its stored lender");
    }

    /// @dev A rental names no collateral and lends no ERC-20, so the previews
    ///      ask the lending limit nothing and answer that it can be accepted,
    ///      as the accept that follows does.
    function _previewsAnswer(uint256 offerId) internal view {
        assertEq(
            uint8(OfferPreviewFacet(address(diamond)).previewAccept(offerId, borrower).errorCode),
            uint8(OfferAcceptFacet.AcceptError.None),
            "the accept preview answers for a rental"
        );
        assertEq(
            uint8(
                OfferPriceGuardFacet(address(diamond)).previewOriginationRefusal(
                    offerId, DAY_RENT, 0, lender, borrower, 0
                )
            ),
            uint8(OfferPriceGuardFacet.OriginationRefusal.None),
            "and so does the shared origination preview"
        );
    }

    /// @dev Takes `step` on the rental and returns what each side got.
    function _pay(LibVaipakam.Loan memory l, Step step) internal returns (uint256 toPlatform, uint256 toLender) {
        (, , uint256 maturity, uint256 graceEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(l.id);
        uint256 takeover;
        if (step == Step.Handover) {
            vm.prank(taker);
            takeover = LibTestOfferPost.poster().createTakeoverOffer(
                address(diamond), l.id, _params(LibVaipakam.OfferType.Borrower, DAYS - 4), type(uint64).max
            );
            LibTestTiming.backdateTerms(address(diamond), takeover);
        }
        if (step == Step.Return) vm.warp(maturity);
        else if (step == Step.LateReturn) vm.warp(graceEnd);
        else if (step == Step.Default) vm.warp(graceEnd + 1);
        else vm.warp(uint256(l.startTime) + 4 days);

        toPlatform = ERC20(mockERC20).balanceOf(platform);
        if (step == Step.Return || step == Step.LateReturn) {
            vm.prank(borrower);
            RepayFacet(address(diamond)).repayLoan(l.id);
        } else if (step == Step.SomeDays) {
            vm.prank(borrower);
            RepayFacet(address(diamond)).repayPartial(l.id, DAYS);
        } else if (step == Step.OneDay) {
            RepayPeriodicFacet(address(diamond)).autoDeductDaily(l.id);
        } else if (step == Step.EarlyClose) {
            vm.prank(borrower);
            PrecloseFacet(address(diamond)).precloseDirect(l.id);
        } else if (step == Step.Handover) {
            vm.prank(borrower);
            PrecloseFacet(address(diamond)).transferObligationViaOffer(l.id, takeover, type(uint64).max);
        } else {
            uint256 quote = defaultQuote(address(diamond), l.id);
            DefaultedFacet(address(diamond)).triggerDefault(l.id, quote, defaultAdapterCalls());
        }
        toPlatform = ERC20(mockERC20).balanceOf(platform) - toPlatform;
        if (step == Step.SomeDays || step == Step.OneDay || step == Step.Handover) {
            (, toLender,,) = ClaimViewFacet(address(diamond)).getHeldForLender(l.id);
        } else {
            (, toLender,) = ClaimViewFacet(address(diamond)).getClaimableAmount(l.id, true);
        }
    }

    /// @dev The rent each step pays: all of it, except the day deducted and
    ///      the four days used at the handover.
    function _rentOf(Step step) internal pure returns (uint256) {
        if (step == Step.OneDay) return DAY_RENT;
        if (step == Step.Handover) return 4 * DAY_RENT;
        return DAYS * DAY_RENT;
    }

    function _check(Step step, bool discounted) internal {
        LibVaipakam.Loan memory l = _rental(discounted);
        (, uint16 lowerBps) = VPFIDiscountFacet(address(diamond)).getEffectiveDiscount(holder);
        assertEq(lowerBps > 0, discounted, "the holder's discount");
        (, uint16 pastOwners) = VPFIDiscountFacet(address(diamond)).getEffectiveDiscount(lender);
        assertGt(pastOwners, 0, "the past owner holds one too");
        assertGt(l.treasuryFeeBps, 0, "the platform takes a share of rent");

        (uint256 toPlatform, uint256 toLender) = _pay(l, step);
        // A default forfeits the buffer to the platform beside its share.
        if (step == Step.Default) toPlatform -= l.bufferAmount;
        uint256 rent = toPlatform + toLender;
        if (step == Step.LateReturn) {
            assertGt(rent, _rentOf(step), "with a late fee");
            assertLe(rent, _rentOf(step) + l.bufferAmount, "inside the buffer");
        } else {
            assertEq(rent, _rentOf(step), "the two shares are the whole rent");
        }
        uint256 fee = (rent * l.treasuryFeeBps) / 10_000;
        assertEq(toPlatform, fee - (fee * lowerBps) / 10_000, "the platform's fee, less the holder's discount");
    }

    // ─── One figure, whichever step pays ─────────────────────────────────

    function test_return_lowersTheHoldersFee() public {
        _check(Step.Return, true);
    }

    function test_lateReturn_lowersTheFeeOnTheLateFeeToo() public {
        _check(Step.LateReturn, true);
    }

    function test_someDays_lowersTheHoldersFee() public {
        _check(Step.SomeDays, true);
    }

    function test_oneDay_lowersTheHoldersFee() public {
        _check(Step.OneDay, true);
    }

    function test_earlyClose_lowersTheHoldersFee() public {
        _check(Step.EarlyClose, true);
    }

    function test_handover_lowersTheHoldersFee() public {
        _check(Step.Handover, true);
    }

    function test_default_lowersTheHoldersFee() public {
        _check(Step.Default, true);
    }

    /// @dev A past owner's discount is never read: the holder has none, so
    ///      the platform takes its whole fee on every step.
    function test_pastOwnersDiscount_countsOnNoStep() public {
        uint256 snap = vm.snapshotState();
        for (uint256 i; i <= uint256(type(Step).max); ++i) {
            _check(Step(i), false);
            vm.revertToState(snap);
        }
    }

    // ─── The return, in full ─────────────────────────────────────────────

    /// @dev Without the holder's agreement no discount is asked for.
    function test_return_withoutConsent_paysTheWholeFee() public {
        LibVaipakam.Loan memory l = _rental(true);
        vm.prank(holder);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(false);
        vm.expectCall(
            address(diamond), abi.encodeWithSelector(VPFIDiscountFacet.resolveLenderYieldFeeFor.selector), 0
        );
        (uint256 toPlatform, uint256 toLender) = _pay(l, Step.Return);
        assertEq(toPlatform, (DAYS * DAY_RENT * l.treasuryFeeBps) / 10_000);
        assertEq(toLender, DAYS * DAY_RENT - toPlatform);
    }

    /// @dev The holder is paid exactly what the claim states, the renter gets
    ///      the whole buffer back, and the lowered fee is stated on the
    ///      return as on every other step.
    function test_return_theClaimPaysWhatItStates() public {
        LibVaipakam.Loan memory l = _rental(true);
        (, uint16 lowerBps) = VPFIDiscountFacet(address(diamond)).getEffectiveDiscount(holder);
        uint256 fee = (DAYS * DAY_RENT * l.treasuryFeeBps) / 10_000;
        vm.expectEmit(true, true, false, true, address(diamond));
        emit VPFIDiscountFacet.LenderInterestFeeLowered(l.id, holder, mockERC20, fee, (fee * lowerBps) / 10_000);
        (, uint256 stated) = _pay(l, Step.Return);

        uint256 before = _own(holder);
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsLender(l.id);
        assertEq(_own(holder) - before, stated, "paid what the claim stated");

        before = _own(borrower);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(l.id);
        assertEq(_own(borrower) - before, l.prepayAmount + l.bufferAmount - DAYS * DAY_RENT, "the whole refund");
    }

    function _own(address who) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, mockERC20, 0);
    }
}
