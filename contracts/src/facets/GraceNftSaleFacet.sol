// src/facets/GraceNftSaleFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibAccessControl} from "../libraries/LibAccessControl.sol";
import {LibBuyerPayment} from "../libraries/LibBuyerPayment.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibLastSale} from "../libraries/LibLastSale.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibNftSale} from "../libraries/LibNftSale.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {LibPrepayCleanup} from "../libraries/LibPrepayCleanup.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {PrepayListingFacet} from "./PrepayListingFacet.sol";

/**
 * @title  GraceNftSaleFacet
 * @author Vaipakam Developer Team
 * @notice Buying an overdue loan's NFT collateral at the Diamond, at the price
 *         of the second (#3334), with the sale's switch and its one read.
 *
 *         The sale is started, and its marketplace order kept up, on
 *         `NFTPrepayAutoListFacet`; the rules and the price are
 *         {LibNftSale}'s. This route needs no marketplace: it stays open when
 *         no order could be made, when an order ran out and nobody has posted
 *         the next one, and when the borrower position changed hands.
 *
 *         The flow of one purchase: the buyer pays the price in the loan's
 *         asset to the Diamond; the settlement every collateral sale takes
 *         ({PrepayListingFacet.settleNftPurchase}) pays the lender side and
 *         the treasury what a repayment would and holds the rest for the
 *         borrower side's claim; the NFT goes from the borrower's vault to the
 *         buyer. Everything happens in the buyer's transaction or nothing.
 *
 *         Design: section 18 of `docs/DesignsAndPlans/NFTCollateralSaleAndAuction.md`.
 */
contract GraceNftSaleFacet is DiamondPausable, DiamondReentrancyGuard {
    /// @notice The price of this second is above the most the buyer named.
    error NftSalePriceAbove(uint256 price, uint256 mostToPay);

    /// @notice The grace-period NFT sale was switched on or off.
    /// @custom:event-category informational/config
    event NftSaleEnabledSet(bool enabled);

    /// @notice A loan's NFT collateral was bought at the Diamond.
    /// @dev    How `paid` was split is `CollateralSaleProceedsSplit`, from the
    ///         settlement in the same transaction.
    /// @param loanId     The loan, repaid by this purchase.
    /// @param buyer      Who paid and received the NFT.
    /// @param payAsset   The loan's asset.
    /// @param paid       What the buyer paid: the price of that second.
    /// @param collection The NFT's contract.
    /// @param tokenId    Its id.
    /// @param quantity   Copies delivered: 1 for an ERC-721.
    /// @custom:event-category state-change/loan-mutation
    event NftSaleBought(
        uint256 indexed loanId,
        address indexed buyer,
        address payAsset,
        uint256 paid,
        address collection,
        uint256 tokenId,
        uint256 quantity
    );

    /// @notice What {nftSale} reports. Amounts are in the loan's asset.
    struct NftSaleView {
        /// @dev Whether a sale of this loan term was started.
        bool started;
        uint64 startedAt;
        /// @dev Seconds from the start until the price reaches its end, not
        ///      counting paused time.
        uint32 saleFor;
        /// @dev Seconds of the sale that have run.
        uint256 ran;
        /// @dev The price now; 0 while the sale has not started.
        uint256 price;
        /// @dev Where the price ends as the loan stands now.
        uint256 endPrice;
        /// @dev Seconds of the sale after which the price leaves the straight
        ///      line it follows now; 0 once it has reached its end.
        uint256 pieceEndsAt;
        /// @dev The loan's live marketplace listing, and whether it is the
        ///      sale's own order rather than the borrower side's.
        bytes32 orderHash;
        bool ownOrder;
        /// @dev Why the sale cannot run, or the NFT be bought, now, as the
        ///      refusal the entries raise. Empty when it can be bought.
        bytes refusal;
    }

    /// @notice Buy the NFT that secures an overdue loan whose sale has
    ///         started, at the price of this second.
    /// @dev    The buyer approves the Diamond for the price in the loan's
    ///         asset. There is no "least to receive": the collection, the id
    ///         and the count of an NFT collateral never change while its loan
    ///         is open (adding, withdrawing and swapping collateral are for
    ///         ERC-20 collateral only).
    /// @param  loanId    The loan, in its grace period.
    /// @param  mostToPay The most the buyer pays.
    /// @return paid      What was paid.
    function buyAtNftSale(uint256 loanId, uint256 mostToPay)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 paid)
    {
        LibVaipakam.assertRecipientNotBarred(msg.sender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        paid = LibNftSale.requireRuns(s, loanId, loan);
        if (paid > mostToPay) revert NftSalePriceAbove(paid, mostToPay);
        LibPrepayCleanup.clearActiveListing(loan, loanId);
        // Both sides are paid where their positions' holders are.
        LibFacet.crossFacetCall(abi.encodeCall(ConsolidationFacet.eagerConsolidateBothSides, (loanId)), bytes4(0));

        LibBuyerPayment.take(loanId, loan.principalAsset, msg.sender, paid);
        LibFacet.crossFacetCall(abi.encodeCall(PrepayListingFacet.settleNftPurchase, (loanId, paid)), bytes4(0));
        _deliver(s, loanId, loan, paid);
    }

    /// @dev The NFT, freed of the loan's lien by the settlement, to the buyer.
    function _deliver(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        uint256 paid
    ) private {
        address collection = LibLoanCollateral.asset(loan);
        uint256 tokenId = LibLoanCollateral.tokenId(loan);
        bool single = LibLoanCollateral.assetType(loan) == LibVaipakam.AssetType.ERC721;
        uint256 quantity = single ? 1 : LibLoanCollateral.quantity(loan);
        LibSanctionedLock.beginMoveOut(s, loan.borrower);
        LibVaultOutflow.toLiquidationBuyer(
            loan.borrower,
            single ? LibVaultOutflow.ERC721 : LibVaultOutflow.ERC1155,
            collection,
            tokenId,
            quantity,
            msg.sender,
            loanId,
            OutflowReason.LIQUIDATION
        );
        LibSanctionedLock.endMoveOut(s);
        emit NftSaleBought(loanId, msg.sender, loan.principalAsset, paid, collection, tokenId, quantity);
    }

    // ─── Reads ──────────────────────────────────────────────────────────

    /// @notice Everything a buyer, a starter or the borrower side needs to
    ///         know about a loan's NFT sale, in one read.
    /// @param  loanId The loan.
    function nftSale(uint256 loanId) external view returns (NftSaleView memory v) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        (bool ok, bytes memory ret) =
            LibPriceRead.trySelfRead(abi.encodeCall(this.nftSalePrice, (loanId)));
        if (!ok) v.refusal = ret;
        v.orderHash = s.prepayListingOrderHash[loanId];
        v.ownOrder = LibNftSale.isForcedOrder(loanId);
        v.started = LibNftSale.stands(s, loanId, loan);
        if (!v.started) return v;
        LibVaipakam.NftSale storage sale = s.nftSales[loanId];
        v.startedAt = sale.startedAt;
        v.saleFor = sale.saleFor;
        v.ran = LibLastSale.ranSince(sale.startedAt);
        v.pieceEndsAt = LibNftSale.pieceEnd(sale, v.ran);
        if (loan.status != LibVaipakam.LoanStatus.Active) return v;
        v.endPrice = LibNftSale.endPriceNow(s, loanId);
        v.price = LibNftSale.priceAt(sale, v.endPrice, v.ran);
    }

    /// @notice The price {buyAtNftSale} takes now, or its refusal.
    /// @param  loanId The loan.
    function nftSalePrice(uint256 loanId) external view returns (uint256 price) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return LibNftSale.requireRuns(s, loanId, s.loans[loanId]);
    }

    // ─── The switch ─────────────────────────────────────────────────────

    /// @notice Switch the sale on or off. Off: nothing is started, renewed or
    ///         bought at the Diamond, and only the borrower side may take a
    ///         bid. An order already on the marketplace stays good.
    /// @param  enabled Whether it is on.
    function setNftSaleEnabled(bool enabled) external {
        LibAccessControl.checkRole(LibAccessControl.ADMIN_ROLE, msg.sender);
        LibVaipakam.storageSlot().cfgNftSaleEnabled = enabled;
        emit NftSaleEnabledSet(enabled);
    }

    /// @notice Whether the sale is switched on.
    function nftSaleEnabled() external view returns (bool) {
        return LibVaipakam.storageSlot().cfgNftSaleEnabled;
    }
}
