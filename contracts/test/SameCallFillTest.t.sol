// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {InstantMarketBase} from "./InstantMarketTest.t.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {InstantFillFacet} from "../src/facets/InstantFillFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferBookFacet} from "../src/facets/OfferBookFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {CallbackERC20} from "./mocks/CallbackERC20.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title  SameCallFillTest
 * @notice #3851 stage 2 — a slot fill builds its sides in the call: no offer
 *         rests on the book for it, the loan names its source, offer id zero
 *         never names a loan, and the borrower's collateral is under a lien
 *         from the moment it is funded, so the fee step cannot spend it.
 */
contract SameCallFillTest is InstantMarketBase {
    function _one(address who) internal pure returns (InstantFillFacet.InstantSource[] memory srcs) {
        srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = InstantFillFacet.InstantSource({kind: 0, owner: who, slot: 0, offerId: 0});
    }

    /// @dev The loan's details event, decoded from the recorded logs.
    function _details(Vm.Log[] memory logs) internal pure returns (LoanFacet.LoanInitDetails memory d, bool found) {
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] == LoanFacet.LoanInitiatedDetails.selector) {
                d = abi.decode(logs[i].data, (LoanFacet.LoanInitDetails));
                found = true;
            }
        }
    }

    function _count(Vm.Log[] memory logs, bytes32 topic) internal pure returns (uint256 n) {
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] == topic) n++;
        }
    }

    /// @dev An instant fill from a slot: no offer is created (the id
    ///      sequence does not move and no creation event is emitted), the
    ///      loan carries offer id zero, the entry for id zero stays empty, and
    ///      the loan's details name the slot as its source.
    function test_instantSlotFill_restsNoOffer_andNamesTheSlot() public {
        _slot(lender, 500, 1000 ether, true);
        _age();
        (, uint256 offersBefore) = MetricsFacet(address(diamond)).getGlobalCounts();

        vm.recordLogs();
        (, InstantMarketFacet.InstantFill[] memory fills) = _borrow(_req(500 ether, 1000 ether, 700, 500 ether), _one(lender));
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(fills.length, 1, "one loan");
        (, uint256 offersAfter) = MetricsFacet(address(diamond)).getGlobalCounts();
        assertEq(offersAfter, offersBefore, "no offer id was issued");
        assertEq(_count(logs, OfferCreateFacet.OfferCreated.selector), 0, "no offer creation event");

        LibVaipakam.Loan memory l = _loan(fills[0].loanId);
        assertEq(l.offerId, 0, "the loan's accepted side was built in the call");
        assertEq(l.lender, lender, "the slot's owner lends");
        assertEq(l.borrower, taker, "the taker borrows");
        assertEq(
            TestMutatorFacet(address(diamond)).getOfferIdToLoanIdRaw(0), 0, "offer id zero never names a loan"
        );

        (LoanFacet.LoanInitDetails memory d, bool found) = _details(logs);
        assertTrue(found, "the details event is emitted");
        assertEq(uint8(d.sourceKind), uint8(LibVaipakam.LoanSource.Slot), "source kind is the slot");
        assertEq(d.sourceRef, bytes32(uint256(0)), "source reference is the slot number");
        assertGt(d.lenderTokenId, 0, "the lender holds a fresh position token");
        assertGt(d.borrowerTokenId, 0, "the borrower holds a fresh position token");
    }

    /// @dev An instant fill from a lender's offer on the book: the loan's
    ///      accepted side is the taker's request, so its offer id is zero, and
    ///      the source names the stored offer.
    function test_instantOfferFill_namesTheStoredOffer() public {
        uint256 offerId = _lenderOffer(lender, 500, false);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = InstantFillFacet.InstantSource({kind: 1, owner: address(0), slot: 0, offerId: offerId});

        vm.recordLogs();
        (, InstantMarketFacet.InstantFill[] memory fills) = _borrow(_req(500 ether, 1000 ether, 700, 500 ether), srcs);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(_loan(fills[0].loanId).offerId, 0, "the borrower side was built in the call");
        (LoanFacet.LoanInitDetails memory d,) = _details(logs);
        assertEq(uint8(d.sourceKind), uint8(LibVaipakam.LoanSource.BookMatch), "a stored lender offer");
        assertEq(d.sourceRef, bytes32(offerId), "named by its id");
    }

    /// @dev The borrower's collateral is under a lien when the accept's fee
    ///      and delivery step moves the principal: the lending token reads the
    ///      borrower's encumbered collateral from inside its first transfer out
    ///      of the lender's vault. The borrower's vault holds exactly the
    ///      collateral, deposited by the fill from the wallet.
    function test_collateralLiened_whenTheFeeStepRuns() public {
        _slot(lender, 500, 1000 ether, true);
        _age();
        // The lending token reads back from inside its own transfer.
        vm.etch(mockERC20, type(CallbackERC20).runtimeCode);
        address lenderVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        CallbackERC20(mockERC20).arm(
            lenderVault,
            address(0),
            address(diamond),
            address(0),
            abi.encodeCall(MetricsFacet.getEncumbered, (taker, mockCollateralERC20, 0))
        );
        assertEq(MetricsFacet(address(diamond)).getEncumbered(taker, mockCollateralERC20, 0), 0, "nothing liened before");

        (, InstantMarketFacet.InstantFill[] memory fills) = _borrow(_req(500 ether, 1000 ether, 700, 500 ether), _one(lender));

        assertEq(CallbackERC20(mockERC20).callbacks(), 1, "the hook ran inside the fee step");
        assertTrue(CallbackERC20(mockERC20).lastCallOk(), "the read succeeded");
        uint256 liened = abi.decode(CallbackERC20(mockERC20).lastReturnData(), (uint256));
        assertGe(liened, fills[0].collateral, "the whole fill collateral was liened when the fee step ran");
        assertEq(_vaultBal(taker, mockCollateralERC20), fills[0].collateral, "the vault held exactly the collateral");
        assertEq(
            MetricsFacet(address(diamond)).getEncumbered(taker, mockCollateralERC20, 0),
            _loan(fills[0].loanId).collateralAmount,
            "after the fill only the loan's own lien remains"
        );
    }

    /// @dev The entries that take a value or build one refuse every caller
    ///      but the Diamond.
    function test_valueEntries_refuseAnyCallerButTheDiamond() public {
        LibVaipakam.Offer memory o;
        LibVaipakam.CreateOfferParams memory p;
        vm.expectRevert(abi.encodeWithSelector(OfferMatchFacet.MatchCoreOnlyDiamondInternal.selector, address(this)));
        OfferMatchFacet(address(diamond)).matchCoreValues(o, o, 0, address(0), LibVaipakam.LoanSource.Slot, 0);
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        OfferBookFacet(address(diamond)).buildOfferValue(taker, p);
    }

    /// @dev A standing ERC-20 lender offer on the pair (as `InstantMarketTest`).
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
                maxLiqDiscountBps: 10_000
            }),
            type(uint64).max
        );
    }
}
