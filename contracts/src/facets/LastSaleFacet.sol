// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";

import {LibBasketLegSale} from "../libraries/LibBasketLegSale.sol";
import {LibBuyerPayment} from "../libraries/LibBuyerPayment.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibForcedSaleBook} from "../libraries/LibForcedSaleBook.sol";
import {LibForcedSaleSplit} from "../libraries/LibForcedSaleSplit.sol";
import {LibInteractionRewards} from "../libraries/LibInteractionRewards.sol";
import {LibLastSale} from "../libraries/LibLastSale.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {LibPrepayCleanup} from "../libraries/LibPrepayCleanup.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {IBasketLienHost} from "../interfaces/IBasketLienHost.sol";
import {ILastSale, ILastSaleTypes} from "../interfaces/ILastSale.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {SwapToRepayIntentFacet} from "./SwapToRepayIntentFacet.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";

/**
 * @title  LastSaleFacet
 * @author Vaipakam Developer Team
 * @notice The last resort of a loan priced at opening whose collateral or
 *         lending asset has a price source that ended (#3640). Such a loan
 *         waits for a price (#5020). Once the price guard's record of the
 *         source's silence has stood for its whole wait and is confirmed, and
 *         the loan is past its grace period:
 *
 *         1. anyone starts the last sale ({startLastSale}): the whole
 *            collateral, for the lending asset, at a price that starts at a
 *            large multiple of what the loan opened with, halves at even
 *            steps to four times what it owes in the first third of the sale,
 *            and falls slowly from there to exactly what it owes
 *            ({LibLastSale.priceAt});
 *         2. anyone buys it here, in one transaction ({buyAtLastSale}). No
 *            price source, order or outside service is needed;
 *         3. when nobody has bought by the end, the ordinary default hands the
 *            collateral to the lender's side whole
 *            (`DefaultedFacet.triggerDefault`, {LibDefaultRoute}).
 *
 *         A basket is one lot, whole. Its last sale starts only when the
 *         assets with a price can't cover, at the least their sale may
 *         bring, what the loan owes; when they can, the ordinary default
 *         sells them and the asset whose source ended goes back to the
 *         borrower's side. After an unsold sale the default sells the assets
 *         with a price and hands over the rest
 *         (`BasketLiquidationFacet.triggerBasketDefault`).
 *
 *         Every step asks the guard again, in its own call, whether the
 *         source has still ended ({ILastSale}); one answer of the
 *         source, or a price the guard vouches for, stops all three. The
 *         borrower may repay in full until the collateral has left.
 *
 *         Money of a purchase, in this order: the buyer's payment to the
 *         Diamond, refused unless all of it arrives; the treasury's part of
 *         the interest; everything the lender's side is owed, by the one
 *         seam every close-out in money pays through (an advance first, then
 *         earlier sellers, then the holder); the rest into the borrower's
 *         vault, held for the borrower position; the collateral to the buyer,
 *         last. Booking is {LibForcedSaleBook.bookTerminal}, shared with every
 *         other forced sale.
 */
contract LastSaleFacet is DiamondReentrancyGuard, DiamondPausable, ILastSaleTypes, IVaipakamErrors {
    /// @notice The last sale of loan `loanId` started: `lots` of `lotAssets`
    ///         (one of each unless the loan holds a basket), as one lot, for
    ///         `payAsset`, falling from `startPrice` to what the loan owes,
    ///         `owed` at the start, over `saleFor` seconds: `halvings` halvings
    ///         in the first third, down to four times `slowFrom`, then to
    ///         twice that, then to what is owed. `silentAsset` is the asset
    ///         whose price source `source` has ended, or that the guard
    ///         vouched for no price of for its long wait (`source` is zero),
    ///         recorded at `recordedAt`.
    /// @custom:event-category state-change/loan-mutation
    event LastSaleStarted(
        uint256 indexed loanId,
        address indexed silentAsset,
        address source,
        uint64 recordedAt,
        uint32 saleFor,
        uint256 startPrice,
        uint256 slowFrom,
        uint8 halvings,
        address[] lotAssets,
        uint256[] lots,
        address payAsset,
        uint256 owed
    );

    /// @notice `buyer` bought the whole collateral of loan `loanId` in its
    ///         last sale. `paid` of `payAsset` arrived from the buyer:
    ///         `lenderPaid` went to the lender's side, `treasuryPaid` to the
    ///         treasury and `borrowerHeld` is held for the borrower's side.
    ///         `lots` of `lotAssets` left the vault and `received` of each
    ///         reached the buyer.
    /// @custom:event-category state-change/loan-mutation
    event LastSaleBought(
        uint256 indexed loanId,
        address indexed buyer,
        address payAsset,
        uint256 paid,
        uint256 lenderPaid,
        uint256 treasuryPaid,
        uint256 borrowerHeld,
        address[] lotAssets,
        uint256[] lots,
        uint256[] received
    );

    /// @notice Nobody bought in the last sale of loan `loanId`, so its default
    ///         hands the whole collateral, `lot` of `lotAsset`, to the
    ///         lender's side. The treasury takes nothing of it.
    /// @custom:event-category state-change/loan-mutation
    event LastResortInKind(uint256 indexed loanId, address indexed silentAsset, address lotAsset, uint256 lot);

    // ─── The three steps ──────────────────────────────────────────────────

    /**
     * @notice Start the last sale of loan `loanId`. Anyone may send it. It
     *         moves nothing: a live listing or order on the collateral ends
     *         and the sale's start is recorded, with the length and the first
     *         price the guard's record carries.
     * @param loanId The loan.
     * @custom:preview lastSaleStart
     */
    function startLastSale(uint256 loanId) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        ILastSale.LastSaleStart memory start = ILastSale(address(this)).lastSaleStart(loanId);
        LibRevert.bubble(start.refusal);
        _endOrders(loanId, loan);
        s.lastSales[loanId] = LibVaipakam.LastSale({
            asset: start.asset,
            startedAt: uint64(block.timestamp),
            saleFor: start.rec.saleFor,
            source: start.rec.source,
            recordedAt: start.rec.recordedAt,
            halvings: start.halvings,
            endedInKind: false,
            loanStart: loan.startTime,
            slowFrom: start.slowFrom
        });
        (address[] memory lotAssets, uint256[] memory lots) = LibLastSale.lotOf(loan);
        emit LastSaleStarted(
            loanId,
            start.asset,
            start.rec.source,
            start.rec.recordedAt,
            start.rec.saleFor,
            LibLastSale.priceAt(s.lastSales[loanId], start.owed, 0),
            start.slowFrom,
            start.halvings,
            lotAssets,
            lots,
            loan.principalAsset,
            start.owed
        );
    }

    /**
     * @notice Buy the whole collateral of loan `loanId` in its last sale, at
     *         the price now ({lastSale}). The caller pays from their wallet
     *         and receives the collateral, in this transaction. Anyone may
     *         buy, the lender's side included, except a wallet on the
     *         sanctions list.
     * @param loanId         The loan.
     * @param mostToPay      The most the caller pays; the price now is taken.
     * @param leastToReceive The least of each asset of the lot that must
     *                       reach the caller, in the lot's order ({lastSale}).
     * @return paid     What was paid.
     * @return received What reached the caller of each asset, in that order.
     * @custom:preview lastSalePrice
     */
    function buyAtLastSale(uint256 loanId, uint256 mostToPay, uint256[] calldata leastToReceive)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 paid, uint256[] memory received)
    {
        LibVaipakam.assertRecipientNotBarred(msg.sender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        uint256 owed;
        (paid, owed) = ILastSale(address(this)).lastSalePrice(loanId);
        if (paid > mostToPay) revert LastSalePriceAbove(paid, mostToPay);
        _endOrders(loanId, loan);
        // Both sides are paid where their positions' holders are.
        LibFacet.crossFacetCall(
            abi.encodeCall(ConsolidationFacet.eagerConsolidateBothSides, (loanId)), bytes4(0)
        );
        address[] memory lotAssets;
        (lotAssets, received) = _purchase(s, loanId, loan, owed, paid);
        if (leastToReceive.length != received.length) revert LastSaleLeastCount(leastToReceive.length, received.length);
        for (uint256 i; i < received.length; ++i) {
            if (received[i] < leastToReceive[i]) {
                revert LastSaleReceivesBelow(lotAssets[i], received[i], leastToReceive[i]);
            }
        }
    }

    /**
     * @notice The default of loan `loanId` hands its collateral over because
     *         nobody bought it: record that on the sale, so the lender's side
     *         shares it as that of a loan agreed without a price. Diamond-only
     *         and without a guard of its own: `DefaultedFacet.triggerDefault`
     *         holds it and has just read {lastResortInKind}.
     * @param loanId The loan.
     */
    function recordLastResortInKind(uint256 loanId) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.LastSale storage sale = s.lastSales[loanId];
        sale.endedInKind = true;
        LibVaipakam.Loan storage loan = s.loans[loanId];
        emit LastResortInKind(loanId, sale.asset, LibLoanCollateral.asset(loan), LibLoanCollateral.amount(loan));
    }

    // ─── The purchase ─────────────────────────────────────────────────────

    /// @dev A live order or listing on the collateral ends, as the default
    ///      ends it. No-ops when there is none.
    function _endOrders(uint256 loanId, LibVaipakam.Loan storage loan) private {
        if (LibVaipakam.storageSlot().intentCommits[loanId].orderHash != bytes32(0)) {
            SwapToRepayIntentFacet(address(this)).forceCancelIntentFor(
                loanId, SwapToRepayIntentFacet.ForceCancelReason.TimeDefaultDue
            );
        }
        LibPrepayCleanup.clearActiveListing(loan, loanId);
    }

    /**
     * @dev The purchase itself: `price`, at least `owed`, for the loan's whole
     *      collateral, from the caller. It takes the figures and applies no
     *      rule for them, so another sale at a price of its own can use it.
     */
    function _purchase(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        uint256 owed,
        uint256 price
    ) private returns (address[] memory lotAssets, uint256[] memory received) {
        LibBuyerPayment.take(loanId, loan.principalAsset, msg.sender, price);

        LibForcedSaleSplit.Split memory sp;
        sp.lender = owed;
        sp.extra = price - owed;
        (uint256 lenderPaid, uint256 borrowerHeld, uint256 treasuryPaid) =
            LibForcedSaleBook.bookTerminal(s, loanId, loan, sp);

        uint256[] memory lots;
        (lotAssets, lots) = LibLastSale.lotOf(loan);
        // Nothing of the collateral is left to claim; what is held in money
        // is on the surplus row.
        LibBasketLegSale.closeBorrowerRow(s, loanId, loan);
        LibFacet.crossFacetCall(
            abi.encodeCall(
                EncumbranceMutateFacet.terminalize,
                (loanId, LibVaipakam.LoanStatus.Active, LibVaipakam.LoanStatus.Defaulted)
            ),
            bytes4(0)
        );
        LibInteractionRewards.closeLoan(loanId, /* borrowerClean */ false, /* lenderForfeit */ false);
        _markLiquidated(loan.lenderTokenId, loanId);
        _markLiquidated(loan.borrowerTokenId, loanId);

        received = _deliverLot(s, loanId, loan);
        emit LastSaleBought(
            loanId, msg.sender, loan.principalAsset, price, lenderPaid, treasuryPaid, borrowerHeld, lotAssets, lots, received
        );
    }

    /// @dev The collateral leaves last, freed from the loan's lien first: from
    ///      the vault that holds it to the caller, each asset measured, in the
    ///      lot's order. A flag on the borrower doesn't stop it: the vault is
    ///      the paying side, and the caller was screened.
    function _deliverLot(LibVaipakam.Storage storage s, uint256 loanId, LibVaipakam.Loan storage loan)
        private
        returns (uint256[] memory received)
    {
        (address[] memory lotAssets, uint256[] memory lots) = LibLastSale.lotOf(loan);
        received = new uint256[](lots.length);
        if (LibLoanCollateral.isBasket(loan)) {
            LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
            for (uint256 i; i < legs.length; ++i) {
                if (legs[i].amount == 0) continue;
                LibFacet.crossFacetCall(
                    abi.encodeCall(IBasketLienHost.decrementBasketLegLien, (loanId, i, legs[i].amount)), bytes4(0)
                );
                LibLoanCollateral.reduceLeg(loan, i, legs[i].amount);
            }
            LibEncumbrance.releaseBasketCollateralLien(loanId);
        } else {
            LibFacet.crossFacetCall(abi.encodeCall(CollateralLienFacet.releaseCollateralLien, (loanId)), bytes4(0));
        }
        LibSanctionedLock.beginMoveOut(s, loan.borrower);
        for (uint256 i; i < lots.length; ++i) {
            received[i] = LibVaultOutflow.toLiquidationBuyer(
                loan.borrower,
                LibVaultOutflow.ERC20,
                lotAssets[i],
                0,
                lots[i],
                msg.sender,
                loanId,
                OutflowReason.LIQUIDATION
            );
        }
        LibSanctionedLock.endMoveOut(s);
    }

    function _markLiquidated(uint256 tokenId, uint256 loanId) private {
        LibFacet.crossFacetCall(
            abi.encodeCall(
                VaipakamNFTFacet.updateNFTStatus,
                (tokenId, loanId, LibVaipakam.LoanPositionStatus.LoanLiquidated)
            ),
            NFTStatusUpdateFailed.selector
        );
    }
}
