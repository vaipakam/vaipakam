// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestAccessLevel} from "./helpers/LibTestAccessLevel.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {MarketLedgerFacet} from "../src/facets/MarketLedgerFacet.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {InstantFillFacet} from "../src/facets/InstantFillFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {FeeEntitlementFacet} from "../src/facets/FeeEntitlementFacet.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {LibCollateralStamp} from "../src/libraries/LibCollateralStamp.sol";
import {LibBorrowing} from "../src/libraries/LibBorrowing.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title  InstantMarketBase
 * @notice Instant market (#3656) — shared fixture: two Auto-lend lenders with
 *         slots on the (mockERC20, mockCollateralERC20) pair, both assets
 *         treated as blue-chip, and a borrower with funds approved.
 */
abstract contract InstantMarketBase is SetupTest {
    address internal lender2;
    address internal taker;

    uint16 internal constant MAX_INIT_LTV_BPS = 5000;
    uint32 internal constant TERM = 30;
    uint256 internal constant MIN_FILL = 100 ether;

    function setUp() public virtual {
        setupHelper();
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        vm.prank(owner);
        LenderIntentFacet(address(diamond)).setLenderIntentEnabled(true);
        vm.prank(owner);
        InstantMarketFacet(address(diamond)).setInstantMarketEnabled(true);
        // Both pair assets are in the first level, and of liquidity tier 3.
        LibTestAccessLevel.mockFirst(address(diamond), mockERC20, mockCollateralERC20);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSignature("getEffectiveLiquidityTier(address)", mockERC20),
            abi.encode(uint8(3))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSignature("getEffectiveLiquidityTier(address)", mockCollateralERC20),
            abi.encode(uint8(3))
        );
        lender2 = _newParty("instantLender2");
        taker = _newParty("instantTaker");
    }

    function _newParty(string memory name) internal returns (address a) {
        a = makeAddr(name);
        ERC20Mock(mockERC20).mint(a, 1_000_000 ether);
        ERC20Mock(mockCollateralERC20).mint(a, 1_000_000 ether);
        vm.prank(a);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(a);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(a);
        ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(a, LibVaipakam.KYCTier.Tier2);
    }

    /// @dev A funded slot 0 with the instant-market consents on.
    function _slot(address who, uint256 rateBps, uint256 maxExposure, bool consent) internal {
        vm.prank(who);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, maxExposure, rateBps, MAX_INIT_LTV_BPS,
            TERM, MIN_FILL, false, 0, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        ERC20Mock(mockERC20).mint(who, maxExposure);
        vm.prank(who);
        ERC20(mockERC20).approve(address(diamond), maxExposure);
        vm.prank(who);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, maxExposure);
        if (consent) {
            vm.prank(who);
            InstantMarketFacet(address(diamond)).setInstantSlot(
                mockERC20, mockCollateralERC20, 0, true, true, true, true, type(uint64).max
            );
        }
    }

    /// @dev Age the slots past the intent delay, then write the hourly price
    ///      checkpoints a slot fill's calm-price check reads.
    function _age() internal {
        vm.warp(vm.getBlockTimestamp() + 1 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
    }

    function _src(address who) internal pure returns (InstantFillFacet.InstantSource memory) {
        return InstantFillFacet.InstantSource({kind: 0, owner: who, slot: 0, offerId: 0});
    }

    function _offerSrc(uint256 offerId) internal pure returns (InstantFillFacet.InstantSource memory) {
        return InstantFillFacet.InstantSource({kind: 1, owner: address(0), slot: 0, offerId: offerId});
    }

    function _req(uint256 amount, uint256 coll, uint256 maxRate, uint256 least)
        internal
        view
        returns (InstantMarketFacet.InstantBorrowRequest memory)
    {
        return InstantMarketFacet.InstantBorrowRequest({
            lendingAsset: mockERC20,
            collateralAsset: mockCollateralERC20,
            amountWanted: amount,
            collateralOffered: coll,
            kind: 0,
            termDays: TERM,
            maxRateBps: maxRate,
            allowsPartialRepay: false,
            minTotal: least,
            validUntil: uint64(vm.getBlockTimestamp() + 1 hours),
            riskAndTermsConsent: true,
            rateFarFromAverageAcknowledged: false,
            minLiquidationLtvBps: 0,
            maxLiqDiscountBps: 10_000,
            borrowingId: 0
        });
    }

    function _borrow(
        InstantMarketFacet.InstantBorrowRequest memory req,
        InstantFillFacet.InstantSource[] memory srcs
    ) internal returns (uint256 groupId, InstantMarketFacet.InstantFill[] memory fills) {
        vm.prank(taker);
        return InstantMarketFacet(address(diamond)).borrowInstant(req, srcs);
    }

    function _loan(uint256 loanId) internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId);
    }

    function _vaultBal(address who, address asset) internal view returns (uint256) {
        address v = VaultFactoryFacet(address(diamond)).getUserVaultAddress(who);
        return ERC20(asset).balanceOf(v);
    }
}

/// @notice The instant borrow (design §4, tests §12.1–2, §12.7).
contract InstantMarketTest is InstantMarketBase {
    // ─── #4475 — the borrower's bound on each fill's opening stamp ──────

    /// @dev At the bound the preview showed, the fill opens and records
    ///      exactly those figures.
    function test_4475_fillAtTheBoundOpens() public {
        _slot(lender, 500, 1000 ether, true);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        (uint16 line, uint16 discount) =
            CollateralConcentrationFacet(address(diamond)).getOpeningStamp(mockCollateralERC20, mockERC20);
        InstantMarketFacet.InstantBorrowRequest memory req = _req(1000 ether, 2000 ether, 700, 1000 ether);
        req.minLiquidationLtvBps = line;
        req.maxLiqDiscountBps = discount;
        (, InstantMarketFacet.InstantFill[] memory fills) = _borrow(req, srcs);
        assertEq(fills.length, 1, "filled");
        assertEq(_loan(fills[0].loanId).liquidationLtvBpsAtInit, line, "line");
        assertEq(_loan(fills[0].loanId).liqDiscountBpsAtInit, discount, "discount");
    }

    /// @dev A source whose fill would stamp outside the bound is skipped and
    ///      reported with the refusal; with nothing else to fill, the borrow
    ///      is below its least.
    function test_4475_fillOutsideTheBoundIsSkippedAndReported() public {
        _slot(lender, 500, 1000 ether, true);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        (uint16 line, uint16 discount) =
            CollateralConcentrationFacet(address(diamond)).getOpeningStamp(mockCollateralERC20, mockERC20);
        InstantMarketFacet.InstantBorrowRequest memory req = _req(1000 ether, 2000 ether, 700, 1000 ether);
        req.minLiquidationLtvBps = line + 1;
        req.maxLiqDiscountBps = discount;
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(InstantMarketFacet.InstantBelowLeast.selector, 0, 1000 ether));
        InstantMarketFacet(address(diamond)).borrowInstant(req, srcs);
    }

    /// @dev A discount one step above the bound refuses the fill too (the
    ///      fixture's collateral has a discount at its tier).
    function test_4475_fillDiscountAboveTheBoundIsSkipped() public {
        // A pair whose effective close-out tier gives a discount.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveCloseOutLiquidityTier.selector),
            abi.encode(uint8(3))
        );
        _slot(lender, 500, 1000 ether, true);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        (uint16 line, uint16 discount) =
            CollateralConcentrationFacet(address(diamond)).getOpeningStamp(mockCollateralERC20, mockERC20);
        InstantMarketFacet.InstantBorrowRequest memory req = _req(1000 ether, 2000 ether, 700, 1000 ether);
        req.minLiquidationLtvBps = line;
        assertGt(discount, 0, "tier 3 has a discount");
        req.maxLiqDiscountBps = discount - 1;
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(InstantMarketFacet.InstantBelowLeast.selector, 0, 1000 ether));
        InstantMarketFacet(address(diamond)).borrowInstant(req, srcs);
    }

    /// @dev Two slots, cheapest first: each fill is its own loan at its slot's
    ///      own minimum rate, collateral split in proportion to principal, the
    ///      loans share a group, and the ledger counts them as instant and
    ///      slot-lent.
    function test_fillsSlotsInOrderAtEachSlotsRate() public {
        // Two fills need a 32M-gas network since #3851 stage 0 (one fill under EIP-7825).
        vm.chainId(42161);
        _slot(lender, 500, 1000 ether, true);
        _slot(lender2, 600, 1000 ether, true);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](2);
        srcs[0] = _src(lender);
        srcs[1] = _src(lender2);
        (uint256 groupId, InstantMarketFacet.InstantFill[] memory fills) =
            _borrow(_req(1500 ether, 3000 ether, 700, 1500 ether), srcs);

        assertEq(fills.length, 2, "two loans");
        assertEq(fills[0].amount, 1000 ether, "first slot fully");
        assertEq(fills[0].rateBps, 500, "first slot's own rate");
        assertEq(fills[0].collateral, 2000 ether, "collateral pro rata");
        assertEq(fills[1].amount, 500 ether, "second slot the rest");
        assertEq(fills[1].rateBps, 600, "second slot's own rate");
        assertEq(fills[1].collateral, 1000 ether, "last fill takes the remainder");

        LibVaipakam.Loan memory l0 = _loan(fills[0].loanId);
        LibVaipakam.Loan memory l1 = _loan(fills[1].loanId);
        assertEq(l0.lender, lender);
        assertEq(l1.lender, lender2);
        assertEq(l0.borrower, taker);
        assertEq(l0.interestRateBps, 500);
        assertEq(l1.interestRateBps, 600);
        assertFalse(l0.useFullTermInterest, "interest by time");
        assertEq(l0.matcher, address(0), "no matcher");

        assertEq(BorrowingFacet(address(diamond)).borrowingOf(fills[0].loanId), groupId, "first fill joins the borrowing");
        assertEq(BorrowingFacet(address(diamond)).borrowingOf(fills[1].loanId), groupId, "second fill joins it too");
        assertEq(BorrowingFacet(address(diamond)).getBorrowing(groupId).owner, taker, "the borrower owns it");

        (uint256 lent, uint256 fromSlots, uint256 instant) =
            MarketLedgerFacet(address(diamond)).getPairLedger(mockERC20, mockCollateralERC20);
        assertEq(lent, 1500 ether, "lent");
        assertEq(fromSlots, 1500 ether, "from slots");
        assertEq(instant, 1500 ether, "instant");
    }

    /// @dev #3811 §12.2: one borrow names two slots of ONE lender over one
    ///      lending balance. The second fill is sized from what the first left,
    ///      never from the balance as it stood before the call.
    function test_twoSlotsOfOneLender_secondSizedFromWhatTheFirstLeft() public {
        // Two fills need a 32M-gas network since #3851 stage 0 (one fill under EIP-7825).
        vm.chainId(42161);
        for (uint8 i; i < 2; ++i) {
            vm.prank(lender);
            LenderIntentFacet(address(diamond)).setLenderIntent(
                mockERC20, mockCollateralERC20, i, 1000 ether, 500 + 50 * uint256(i), MAX_INIT_LTV_BPS,
                TERM, MIN_FILL, false, 0, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
            );
            vm.prank(lender);
            InstantMarketFacet(address(diamond)).setInstantSlot(
                mockERC20, mockCollateralERC20, i, true, true, true, true, type(uint64).max
            );
        }
        ERC20Mock(mockERC20).mint(lender, 1200 ether);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), 1200 ether);
        vm.prank(lender);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, 1200 ether);
        _age();

        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](2);
        srcs[0] = InstantFillFacet.InstantSource({kind: 0, owner: lender, slot: 0, offerId: 0});
        srcs[1] = InstantFillFacet.InstantSource({kind: 0, owner: lender, slot: 1, offerId: 0});
        // r23 — the preview carries what the first slot draws from the shared
        // balance into the second slot's quote, so it shows what the borrow
        // does (it used to show 1,000 + 1,000).
        InstantMarketFacet.InstantBorrowRequest memory req = _req(2000 ether, 4000 ether, 700, 1200 ether);
        (InstantMarketFacet.InstantFill[] memory quoted,, uint256 received,,) =
            InstantMarketFacet(address(diamond)).previewBorrowInstant(req, srcs, taker);
        assertEq(quoted.length, 2, "preview: both slots");
        assertEq(quoted[0].amount, 1000 ether, "preview: first slot up to its exposure");
        assertEq(quoted[1].amount, 200 ether, "preview: second slot only what the balance has left");
        assertEq(received, 1200 ether, "preview: the balance, not the two rooms");

        (, InstantMarketFacet.InstantFill[] memory fills) = _borrow(req, srcs);

        assertEq(fills.length, 2, "both slots filled");
        for (uint256 i; i < 2; ++i) {
            assertEq(fills[i].amount, quoted[i].amount, "the borrow fills what the preview showed");
            assertEq(fills[i].collateral, quoted[i].collateral, "with the collateral the preview showed");
        }
        assertEq(fills[0].amount, 1000 ether, "first slot up to its exposure");
        assertEq(fills[1].amount, 200 ether, "second slot only what the balance had left");
        assertEq(
            LendingBalanceFacet(address(diamond)).getLendingBalance(lender, mockERC20), 0, "the one balance is spent"
        );
    }

    /// @dev The default opening fee for 30 days, held to its yearly limit of
    ///      1.2%.
    function _openingFee(uint256 principal) internal pure returns (uint256) {
        return (principal * 120 * 30) / (365 * LibVaipakam.BASIS_POINTS);
    }

    /// @dev No match share is paid: the borrower's vault receives exactly the
    ///      principal less the initiation fee.
    function test_borrowerIsNeverPaidAShare() public {
        _slot(lender, 500, 1000 ether, true);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        uint256 before = _vaultBal(taker, mockERC20);
        _borrow(_req(1000 ether, 2000 ether, 700, 1000 ether), srcs);
        uint256 fee = _openingFee(1000 ether);
        assertEq(_vaultBal(taker, mockERC20) - before, 1000 ether - fee, "net principal only");
    }

    /// @dev #3360 — an instant fill names no matcher, so no match share
    ///      leaves the fee: each loan records the whole initiation fee as kept,
    ///      exactly what the treasury received, for a slot fill and an offer
    ///      fill alike.
    function test3360_keptFee_noMatcher_wholeFeeKept() public {
        // Two fills need a 32M-gas network since #3851 stage 0 (one fill under EIP-7825).
        vm.chainId(42161);
        _slot(lender, 500, 1000 ether, true);
        uint256 offerId = _lenderOffer(lender2, 550, false);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](2);
        srcs[0] = _src(lender);
        srcs[1] = _offerSrc(offerId);
        address treasury = makeAddr("instantTreasury");
        LibTestVaultBeacon.setTreasury(address(diamond), treasury);
        uint256 t0 = ERC20(mockERC20).balanceOf(treasury);
        (, InstantMarketFacet.InstantFill[] memory fills) = _borrow(_req(1500 ether, 3000 ether, 700, 1500 ether), srcs);
        assertEq(fills.length, 2, "a slot fill and an offer fill");
        uint256 total;
        for (uint256 i; i < fills.length; ++i) {
            uint256 fee = _openingFee(fills[i].amount);
            uint256 kept = FeeEntitlementFacet(address(diamond)).getFeeEntitlement(fills[i].loanId).keptFeeOpen;
            assertGt(kept, 0, "a non-zero kept fee");
            assertEq(kept, fee, "no matcher: the whole fee is kept");
            total += kept;
        }
        assertEq(total, ERC20(mockERC20).balanceOf(treasury) - t0, "kept = what the fee host received");
    }

    /// @dev A slot without the consent, and one dearer than the limit, are
    ///      skipped and reported; the fill comes from the next source.
    function test_skipsUnfitSourcesAndReports() public {
        vm.chainId(42161); // a bound of 3, so a list of 3 fits (#3985)
        _slot(lender, 500, 1000 ether, false); // no instant consent
        _slot(lender2, 600, 1000 ether, true);
        address dear = _newParty("dearLender");
        _slot(dear, 900, 1000 ether, true);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](3);
        srcs[0] = _src(lender);
        srcs[1] = _src(dear);
        srcs[2] = _src(lender2);
        vm.recordLogs();
        (, InstantMarketFacet.InstantFill[] memory fills) =
            _borrow(_req(800 ether, 1600 ether, 700, 800 ether), srcs);
        assertEq(fills.length, 1);
        assertEq(fills[0].sourceIndex, 2);
        assertEq(_loan(fills[0].loanId).lender, lender2);
    }

    /// @dev #3761 — the preview sizes each source as the borrow does, reports
    ///      the refused ones with the fill's own error, splits the collateral
    ///      between vault and wallet, and needs no approval; the borrow then
    ///      opens exactly the fills it showed.
    function test_previewShowsTheBorrowSourceBySource() public {
        vm.chainId(42161); // a bound of 3, so a list of 3 fits (#3985)
        _slot(lender, 500, 1000 ether, false); // no instant consent
        _slot(lender2, 600, 1000 ether, true);
        address dear = _newParty("previewDearLender");
        _slot(dear, 900, 1000 ether, true);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](3);
        srcs[0] = _src(lender);
        srcs[1] = _src(dear);
        srcs[2] = _src(lender2);
        InstantMarketFacet.InstantBorrowRequest memory req = _req(800 ether, 1600 ether, 700, 800 ether);

        // No approval is needed to read it.
        vm.prank(taker);
        ERC20(mockCollateralERC20).approve(address(diamond), 0);
        (
            InstantMarketFacet.InstantFill[] memory fills,
            InstantMarketFacet.InstantSkip[] memory skipped,
            uint256 received,
            uint256 fromVault,
            uint256 fromWallet
        ) = InstantMarketFacet(address(diamond)).previewBorrowInstant(req, srcs, taker);
        assertEq(fills.length, 1, "one fill");
        assertEq(fills[0].sourceIndex, 2);
        assertEq(fills[0].loanId, 0, "no loan yet");
        assertEq(fills[0].amount, 800 ether);
        assertEq(fills[0].rateBps, 600, "the slot's own rate");
        assertEq(fills[0].collateral, 1600 ether);
        assertEq(skipped.length, 2, "two refused");
        assertEq(skipped[0].sourceIndex, 0);
        assertEq(bytes4(skipped[0].reason), InstantFillFacet.InstantSlotNotOffered.selector, "no consent");
        assertEq(skipped[1].sourceIndex, 1);
        assertEq(
            skipped[1].reason,
            abi.encodeWithSelector(InstantFillFacet.InstantRateAboveLimit.selector, 900, 700),
            "dearer than the limit"
        );
        assertEq(received, 800 ether);
        assertEq(fromVault + fromWallet, 1600 ether, "the collateral taken");
        assertEq(fromWallet, 1600 ether - fromVault, "the rest from the wallet");

        vm.prank(taker);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        (, InstantMarketFacet.InstantFill[] memory opened) = _borrow(req, srcs);
        assertEq(opened.length, 1);
        assertEq(opened[0].sourceIndex, fills[0].sourceIndex);
        assertEq(opened[0].amount, fills[0].amount, "the borrow lent what the preview showed");
        assertEq(opened[0].collateral, fills[0].collateral);
    }

    /// @dev #4096 r22 — the preview stops at the fills the borrow may make,
    ///      which the borrowing's room bounds as well as the market's: with a
    ///      cap of one loan and two lenders each covering half, both show one
    ///      fill, and a least above it is refused by the borrow as the
    ///      preview's `received` says it would be.
    function test_previewBoundedByTheBorrowingsRoom() public {
        _slot(lender, 500, 500 ether, true);
        _slot(lender2, 600, 500 ether, true);
        _age();
        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(1);
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](2);
        srcs[0] = _src(lender);
        srcs[1] = _src(lender2);
        InstantMarketFacet.InstantBorrowRequest memory req = _req(1000 ether, 2000 ether, 700, 1000 ether);

        (InstantMarketFacet.InstantFill[] memory fills,, uint256 received,,) =
            InstantMarketFacet(address(diamond)).previewBorrowInstant(req, srcs, taker);
        assertEq(fills.length, 1, "room for one loan");
        assertEq(received, 500 ether, "half the amount");
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(InstantMarketFacet.InstantBelowLeast.selector, 500 ether, 1000 ether));
        InstantMarketFacet(address(diamond)).borrowInstant(req, srcs);

        req.minTotal = received;
        (uint256 b, InstantMarketFacet.InstantFill[] memory opened) = _borrow(req, srcs);
        assertEq(opened.length, fills.length, "the borrow made the fills the preview showed");
        assertEq(opened[0].amount, fills[0].amount);

        // The borrowing is now full: naming it is refused by both alike.
        req.borrowingId = b;
        bytes memory full = abi.encodeWithSelector(LibBorrowing.BorrowingFull.selector, b, 1);
        vm.expectRevert(full);
        InstantMarketFacet(address(diamond)).previewBorrowInstant(req, srcs, taker);
        vm.prank(taker);
        vm.expectRevert(full);
        InstantMarketFacet(address(diamond)).borrowInstant(req, srcs);
    }

    /// @dev #4096 r22 — a named borrowing that is not the borrower's, or is on
    ///      another pair, is refused by the preview as by the borrow; a named
    ///      borrowing with room bounds the preview by what is left.
    function test_previewRefusesAForeignOrWrongPairBorrowing_andCountsItsLoans() public {
        _slot(lender, 500, 500 ether, true);
        _slot(lender2, 600, 500 ether, true);
        _age();
        InstantFillFacet.InstantSource[] memory one = new InstantFillFacet.InstantSource[](1);
        one[0] = _src(lender);
        (uint256 b,) = _borrow(_req(500 ether, 1000 ether, 700, 500 ether), one);

        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender2);
        InstantMarketFacet.InstantBorrowRequest memory req = _req(500 ether, 1000 ether, 700, 500 ether);
        req.borrowingId = b;

        address other = _newParty("previewOtherBorrower");
        vm.expectRevert(abi.encodeWithSelector(LibBorrowing.BorrowingNotOwner.selector, b, other));
        InstantMarketFacet(address(diamond)).previewBorrowInstant(req, srcs, other);

        InstantMarketFacet.InstantBorrowRequest memory wrong = _req(500 ether, 1000 ether, 700, 500 ether);
        wrong.borrowingId = b;
        wrong.collateralAsset = mockERC20;
        wrong.lendingAsset = mockCollateralERC20;
        vm.expectRevert(abi.encodeWithSelector(LibBorrowing.BorrowingPairMismatch.selector, b, 0));
        InstantMarketFacet(address(diamond)).previewBorrowInstant(wrong, srcs, taker);

        // Cap two, one loan counted: room for one more, as the borrow finds.
        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(2);
        (InstantMarketFacet.InstantFill[] memory fills,,,,) =
            InstantMarketFacet(address(diamond)).previewBorrowInstant(req, srcs, taker);
        assertEq(fills.length, 1);
        (, InstantMarketFacet.InstantFill[] memory opened) = _borrow(req, srcs);
        assertEq(opened.length, 1, "joined the named borrowing");
    }

    /// @dev #3761 — a request-level refusal is the borrow's own error.
    function test_previewRefusesWhatTheBorrowRefuses() public {
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        InstantMarketFacet.InstantBorrowRequest memory req = _req(800 ether, 1600 ether, 700, 800 ether);
        req.riskAndTermsConsent = false;
        vm.expectRevert(IVaipakamErrors.RiskAndTermsConsentRequired.selector);
        InstantMarketFacet(address(diamond)).previewBorrowInstant(req, srcs, taker);
    }

    /// @dev #3761 — a request naming one source twice is refused by the
    ///      borrow and by its preview alike, for a slot and for an offer.
    function test_repeatedSourceRefused() public {
        vm.chainId(42161); // a bound of 3, so a list of 3 fits (#3985)
        _slot(lender, 500, 1000 ether, true);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](3);
        srcs[0] = _src(lender);
        srcs[1] = _offerSrc(7);
        srcs[2] = _src(lender);
        InstantMarketFacet.InstantBorrowRequest memory req = _req(1500 ether, 3000 ether, 700, 100 ether);
        bytes memory refusal = abi.encodeWithSelector(InstantMarketFacet.InstantSourceRepeated.selector, 2);
        vm.expectRevert(refusal);
        InstantMarketFacet(address(diamond)).previewBorrowInstant(req, srcs, taker);
        vm.prank(taker);
        vm.expectRevert(refusal);
        InstantMarketFacet(address(diamond)).borrowInstant(req, srcs);

        srcs[2] = _offerSrc(7);
        refusal = abi.encodeWithSelector(InstantMarketFacet.InstantSourceRepeated.selector, 2);
        vm.prank(taker);
        vm.expectRevert(refusal);
        InstantMarketFacet(address(diamond)).borrowInstant(req, srcs);
    }

    /// @dev The call reverts only when what was received is below the least.
    function test_revertsBelowLeast() public {
        _slot(lender, 500, 1000 ether, true);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        InstantMarketFacet.InstantBorrowRequest memory req = _req(1500 ether, 3000 ether, 700, 1200 ether);
        vm.prank(taker);
        vm.expectRevert(
            abi.encodeWithSelector(InstantMarketFacet.InstantBelowLeast.selector, 1000 ether, 1200 ether)
        );
        InstantMarketFacet(address(diamond)).borrowInstant(req, srcs);
    }

    /// @dev Unused collateral is not taken: half filled, half the collateral
    ///      locked, and the wallet supplies only what the fill needed.
    function test_unusedCollateralNotTaken() public {
        _slot(lender, 500, 1000 ether, true);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        uint256 walletBefore = ERC20(mockCollateralERC20).balanceOf(taker);
        (, InstantMarketFacet.InstantFill[] memory fills) =
            _borrow(_req(2000 ether, 4000 ether, 700, 1000 ether), srcs);
        assertEq(fills[0].amount, 1000 ether);
        assertEq(fills[0].collateral, 2000 ether, "share of the filled half");
        assertEq(walletBefore - ERC20(mockCollateralERC20).balanceOf(taker), 2000 ether, "wallet gave only that");
        assertEq(_loan(fills[0].loanId).collateralAmount, 2000 ether);
    }

    /// @dev A standing lender offer with interest by time is a source, at its
    ///      own rate; one owed for the full term is skipped.
    function test_offerSourceAtItsOwnRate() public {
        uint256 offerId = _lenderOffer(lender, 550, false);
        uint256 fullTerm = _lenderOffer(lender2, 450, true);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](2);
        srcs[0] = _offerSrc(fullTerm);
        srcs[1] = _offerSrc(offerId);
        (, InstantMarketFacet.InstantFill[] memory fills) =
            _borrow(_req(500 ether, 1000 ether, 700, 500 ether), srcs);
        assertEq(fills.length, 1);
        assertEq(fills[0].sourceIndex, 1, "full-term offer skipped");
        assertEq(fills[0].rateBps, 550);
        LibVaipakam.Loan memory l = _loan(fills[0].loanId);
        assertEq(l.lender, lender);
        assertEq(l.interestRateBps, 550);
        (, uint256 fromSlots, uint256 instant) =
            MarketLedgerFacet(address(diamond)).getPairLedger(mockERC20, mockCollateralERC20);
        assertEq(fromSlots, 0, "an offer is not a slot");
        assertEq(instant, 500 ether);
    }

    /// @dev With the master switch off every entry refuses.
    function test_masterSwitchOffRefuses() public {
        _slot(lender, 500, 1000 ether, true);
        vm.prank(owner);
        InstantMarketFacet(address(diamond)).setInstantMarketEnabled(false);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        InstantMarketFacet.InstantBorrowRequest memory req = _req(500 ether, 1000 ether, 700, 1);
        vm.prank(taker);
        vm.expectRevert(InstantMarketFacet.InstantMarketDisabled.selector);
        InstantMarketFacet(address(diamond)).borrowInstant(req, srcs);
    }

    /// @dev The standing-intent fill switch stops instant fills from slots
    ///      too: with it off the slot source is skipped and nothing is lent.
    function test_intentSwitchOffSkipsSlots() public {
        _slot(lender, 500, 1000 ether, true);
        _age();
        vm.prank(owner);
        LenderIntentFacet(address(diamond)).setLenderIntentEnabled(false);
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        InstantMarketFacet.InstantBorrowRequest memory req = _req(500 ether, 1000 ether, 700, 1);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(InstantMarketFacet.InstantBelowLeast.selector, 0, 1));
        InstantMarketFacet(address(diamond)).borrowInstant(req, srcs);
    }

    /// @dev A pair asset outside the first level is refused.
    function test_pairMustBeInTheFirstLevel() public {
        LibTestAccessLevel.mock(address(diamond), mockCollateralERC20, LibVaipakam.RiskAccessLevel.BroadLiquid);
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, 1000 ether, 500, MAX_INIT_LTV_BPS,
            TERM, MIN_FILL, false, 0, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                InstantMarketFacet.InstantPairNotEligible.selector, mockERC20, mockCollateralERC20
            )
        );
        InstantMarketFacet(address(diamond)).setInstantSlot(
            mockERC20, mockCollateralERC20, 0, true, false, false, true, type(uint64).max
        );
    }

    /// @dev #3761 — the eligibility view states the same pair rule the writes
    ///      enforce, and reads the switch apart from it.
    function test_pairEligibleViewMatchesTheRule() public {
        InstantMarketFacet m = InstantMarketFacet(address(diamond));
        (bool enabled, bool eligible) = m.instantPairEligible(mockERC20, mockCollateralERC20);
        assertTrue(enabled, "fixture: the market is on");
        assertTrue(eligible, "two first-level assets qualify");
        (, eligible) = m.instantPairEligible(mockERC20, mockERC20);
        assertFalse(eligible, "one asset against itself does not");

        vm.prank(owner);
        m.setInstantMarketEnabled(false);
        (enabled, eligible) = m.instantPairEligible(mockERC20, mockCollateralERC20);
        assertFalse(enabled, "the switch reads off");
        assertTrue(eligible, "the pair still qualifies while the market is off");

        LibTestAccessLevel.mock(address(diamond), mockCollateralERC20, LibVaipakam.RiskAccessLevel.BroadLiquid);
        (, eligible) = m.instantPairEligible(mockERC20, mockCollateralERC20);
        assertFalse(eligible, "a collateral outside the first level does not qualify");
    }

    /// @dev The instant consent needs interest by time on the slot, and
    ///      setting the slot's terms again clears it.
    function test_consentNeedsProRataAndResetsWithTerms() public {
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, 1000 ether, 500, MAX_INIT_LTV_BPS,
            TERM, MIN_FILL, false, 0, false, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        vm.prank(lender);
        vm.expectRevert(InstantMarketFacet.InstantSlotNeedsProRata.selector);
        InstantMarketFacet(address(diamond)).setInstantSlot(
            mockERC20, mockCollateralERC20, 0, true, false, false, true, type(uint64).max
        );
        _slot(lender, 500, 1000 ether, true);
        assertTrue(InstantMarketFacet(address(diamond)).getInstantSlot(lender, mockERC20, mockCollateralERC20, 0).fills);
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, 1000 ether, 400, MAX_INIT_LTV_BPS,
            TERM, MIN_FILL, false, 0, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        assertFalse(
            InstantMarketFacet(address(diamond)).getInstantSlot(lender, mockERC20, mockCollateralERC20, 0).fills,
            "new terms clear the consent"
        );
    }

    /// @dev A consent given this moment cannot be filled this moment (#3443).
    function test_freshConsentWaitsTheAge() public {
        _slot(lender, 500, 1000 ether, false);
        _age();
        vm.prank(lender);
        InstantMarketFacet(address(diamond)).setInstantSlot(
            mockERC20, mockCollateralERC20, 0, true, true, true, true, type(uint64).max
        );
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        InstantMarketFacet.InstantBorrowRequest memory req = _req(500 ether, 1000 ether, 700, 1);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(InstantMarketFacet.InstantBelowLeast.selector, 0, 1));
        InstantMarketFacet(address(diamond)).borrowInstant(req, srcs);
    }

    /// @dev The fill entry is Diamond-internal.
    /// @dev The fill bound is worked out per network from the measured
    ///      costs, and governance may lower it, never raise it past the limit.
    function test_fillLimitPerNetwork_setterRefusesAboveIt() public {
        uint256[3] memory ids = [uint256(1), 8453, 42161];
        for (uint256 k; k < ids.length; ++k) {
            vm.chainId(ids[k]);
            (uint256 limit, uint256 txLimit, uint256 baseGas, uint256 perFillGas) =
                InstantMarketFacet(address(diamond)).getInstantFillLimit();
            assertEq(txLimit, ids[k] == 42161 ? 32_000_000 : 16_777_216, "network limit");
            (,, uint256 skips, uint256 perSkipGas) = InstantMarketFacet(address(diamond)).getInstantSourceLimit();
            uint256 room = txLimit * 8000 / 10_000;
            assertLe(baseGas + limit * perFillGas + skips * perSkipGas, room, "the limit fits, skips included");
            assertGt(baseGas + (limit + 1) * perFillGas + skips * perSkipGas, room, "one more would not");

            vm.startPrank(owner);
            vm.expectRevert(
                abi.encodeWithSelector(
                    IVaipakamErrors.ParameterOutOfRange.selector, bytes32("instantMaxFills"), limit + 1, 1, limit
                )
            );
            // forge-lint: disable-next-line(unsafe-typecast)
            InstantMarketFacet(address(diamond)).setInstantMaxFills(uint8(limit + 1));
            // #3851 stage 0: one is the least bound, so it is always settable.
            InstantMarketFacet(address(diamond)).setInstantMaxFills(1);
            // forge-lint: disable-next-line(unsafe-typecast)
            InstantMarketFacet(address(diamond)).setInstantMaxFills(uint8(limit));
            InstantMarketFacet(address(diamond)).setInstantMaxFills(0);
            vm.stopPrank();
            (, uint8 maxFills) = InstantMarketFacet(address(diamond)).getInstantMarketConfig();
            assertEq(maxFills, limit, "0 restores the limit");
        }
    }

    /// @dev A bound set on a network is read down to the limit where the
    ///      limit is lower (the same storage read under another limit, as
    ///      after a refresh that raised the measured cost).
    function test_boundAboveTheLimitIsReadDown() public {
        vm.chainId(42161);
        (uint256 limit32,,,) = InstantMarketFacet(address(diamond)).getInstantFillLimit();
        vm.prank(owner);
        // forge-lint: disable-next-line(unsafe-typecast)
        InstantMarketFacet(address(diamond)).setInstantMaxFills(uint8(limit32));
        vm.chainId(8453);
        (uint256 limit7825,,,) = InstantMarketFacet(address(diamond)).getInstantFillLimit();
        (, uint8 maxFills) = InstantMarketFacet(address(diamond)).getInstantMarketConfig();
        assertLt(limit7825, limit32, "the two limits differ");
        assertEq(maxFills, limit7825, "read down to this network's limit");
    }

    /// @dev #3985 — a request names at most the fill bound in force plus
    ///      the skip allowance, on every network and under a lowered bound;
    ///      the borrow and its preview refuse a longer list alike.
    function test_sourceListBoundedByFillBoundPlusSkips() public {
        uint256[3] memory ids = [uint256(1), 8453, 42161];
        for (uint256 k; k < ids.length; ++k) {
            vm.chainId(ids[k]);
            (uint256 maxSources, uint256 maxFills, uint256 skips,) =
                InstantMarketFacet(address(diamond)).getInstantSourceLimit();
            (uint256 limit,,,) = InstantMarketFacet(address(diamond)).getInstantFillLimit();
            assertEq(maxFills, limit, "the default bound is the limit");
            assertEq(skips, 1, "one skip until the root fix");
            assertEq(maxSources, maxFills + skips, "bound plus allowance");
        }
        assertEq(_sourceLimitAt(8453), 2, "EIP-7825: one fill, one skip");
        assertEq(_sourceLimitAt(42161), 4, "32M: three fills, one skip");

        vm.chainId(42161);
        vm.prank(owner);
        InstantMarketFacet(address(diamond)).setInstantMaxFills(1);
        (uint256 lowered,,,) = InstantMarketFacet(address(diamond)).getInstantSourceLimit();
        assertEq(lowered, 2, "a lowered bound lowers the list");

        _slot(lender, 500, 1000 ether, true);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](3);
        srcs[0] = _src(lender);
        srcs[1] = _offerSrc(7);
        srcs[2] = _offerSrc(8);
        InstantMarketFacet.InstantBorrowRequest memory req = _req(500 ether, 1000 ether, 700, 1);
        bytes memory refusal = abi.encodeWithSelector(InstantMarketFacet.InstantTooManySources.selector, 3, 2);
        vm.expectRevert(refusal);
        InstantMarketFacet(address(diamond)).previewBorrowInstant(req, srcs, taker);
        vm.prank(taker);
        vm.expectRevert(refusal);
        InstantMarketFacet(address(diamond)).borrowInstant(req, srcs);
    }

    function _sourceLimitAt(uint256 id) internal returns (uint256 maxSources) {
        vm.chainId(id);
        (maxSources,,,) = InstantMarketFacet(address(diamond)).getInstantSourceLimit();
    }

    function test_fillIsDiamondInternal() public {
        InstantFillFacet.FillRequest memory r;
        vm.expectRevert(InstantFillFacet.OnlyDiamondInternal.selector);
        InstantFillFacet(address(diamond)).fillInstant(r);
    }

    function _lenderOffer(address who, uint256 rateBps, bool fullTerm) internal returns (uint256 offerId) {
        vm.prank(who);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: 100 ether,
                interestRateBps: rateBps,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 2000 ether,
                durationDays: TERM,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 1000 ether,
                interestRateBpsMax: rateBps + 200,
                collateralAmountMax: 2000 ether,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: fullTerm,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
    }

    /// @notice An offer lends no less than its least amount: asked for less,
    ///         it is skipped with that reason by the preview and the borrow
    ///         alike, and at its least amount it fills.
    function test_offerSource_belowItsLeast_skippedWithTheReason() public {
        uint256 least = _lenderOffer(lender, 550, false); // lends 100 to 1,000
        _slot(lender2, 600, 1000 ether, false);
        LenderIntentFacet(address(diamond)).setMinIntentFillNumeraire(50e18);
        vm.startPrank(lender2);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, 1000 ether, 600, MAX_INIT_LTV_BPS,
            TERM, 50 ether, false, 0, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        InstantMarketFacet(address(diamond)).setInstantSlot(
            mockERC20, mockCollateralERC20, 0, true, true, true, true, type(uint64).max
        );
        vm.stopPrank();
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](2);
        srcs[0] = _offerSrc(least);
        srcs[1] = _src(lender2);
        InstantMarketFacet.InstantBorrowRequest memory req = _req(60 ether, 120 ether, 700, 60 ether);
        (InstantMarketFacet.InstantFill[] memory quoted, InstantMarketFacet.InstantSkip[] memory skipped,,,) =
            InstantMarketFacet(address(diamond)).previewBorrowInstant(req, srcs, taker);
        assertEq(skipped.length, 1);
        assertEq(skipped[0].sourceIndex, 0);
        assertEq(
            skipped[0].reason,
            abi.encodeWithSelector(InstantFillFacet.InstantBelowOfferLeast.selector, 60 ether, 100 ether)
        );
        assertEq(quoted.length, 1);
        assertEq(quoted[0].sourceIndex, 1, "the slot lends it");
        uint256 snap = vm.snapshotState();
        (, InstantMarketFacet.InstantFill[] memory fills) = _borrow(req, srcs);
        assertEq(fills.length, 1);
        assertEq(fills[0].sourceIndex, 1, "as quoted");
        vm.revertToState(snap);

        (, fills) = _borrow(_req(100 ether, 200 ether, 700, 100 ether), srcs);
        assertEq(fills.length, 1);
        assertEq(fills[0].sourceIndex, 0, "its least amount fills");
        assertEq(fills[0].amount, 100 ether);
    }
}
