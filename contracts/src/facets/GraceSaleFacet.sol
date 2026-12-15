// src/facets/GraceSaleFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAccessControl} from "../libraries/LibAccessControl.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibConsolidation} from "../libraries/LibConsolidation.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibIntentCommit} from "../libraries/LibIntentCommit.sol";
import {LibGraceSale} from "../libraries/LibGraceSale.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IOrderMixin} from "@1inch/limit-order-protocol/contracts/interfaces/IOrderMixin.sol";
import {IAmountGetter} from "@1inch/limit-order-protocol/contracts/interfaces/IAmountGetter.sol";

/**
 * @title GraceSaleFacet
 * @author Vaipakam Developer Team
 * @notice The grace-period sale of ERC-20 collateral (#3334): a sale order on
 *         the intent route (1inch's limit-order protocol, the order's maker
 *         the borrower's vault, its receiver the Diamond) that sells part or
 *         all of a loan's collateral and repays the loan from what the buyer
 *         pays, settled exactly as the repay-with-collateral order is
 *         (`LibSwapToRepayIntentSettlement`): the lender and the treasury are
 *         paid first, measured; the rest is held for the borrower position;
 *         the part of the collateral the order did not sell stays the
 *         holder's. Collateral that has not sold when the grace period ends
 *         goes to the lender at default, as without this order.
 *
 *         Two ways to post:
 *         - {postGraceSale}: the borrower position's holder, at any time
 *           while the loan is open and until its grace end, with a lot, a
 *           start price, a minimum and an end of their choosing, and
 *           optionally one named buyer.
 *         - {postGraceSaleAtFloor}: anyone, only inside the grace period,
 *           only for the whole collateral at the floor, and only while the
 *           holder has no live order and has not opted out
 *           (`NFTPrepayListingFacet.optOutOfAutoList`, one opt-out for the
 *           NFT and the ERC-20 grace sale). Unpaid; keeper-backed.
 *
 *         The price is the Diamond's own answer to the order's amount
 *         ({getTakingAmount}): the holder's falling price, never below the
 *         live floor ({LibGraceSale.floorNow}); no price source is read. Every
 *         order ends strictly before the loan's grace end. The loan term that
 *         allows it is the lender's existing permission to sell the
 *         collateral before default (`allowsPrepayListing`), which now covers
 *         ERC-20 collateral too.
 *
 *         Both entries share the intent route's one commit rule
 *         (`LibIntentCommit`) and its one teardown; the fill's pre-hook asks
 *         {requireIntentFillAllowed} on every intent fill, which screens the
 *         taker and, for a grace-sale order, re-checks the window, the named
 *         buyer and the price.
 */
contract GraceSaleFacet is DiamondReentrancyGuard, DiamondPausable, IAmountGetter {
    /// @notice The holder's order, as {postGraceSale} takes it.
    struct HolderOrder {
        /// @dev Collateral offered (whole lot, one fill): `0 < lot <=` the
        ///      loan's collateral. Whether it covers the debt is decided at
        ///      the fill: a fill that pays less than the floor reverts.
        uint256 lot;
        /// @dev Price for the whole lot at the start (principal units).
        uint256 startPrice;
        /// @dev Price for the whole lot at the end (principal units); at most
        ///      `startPrice`. The live floor applies whatever it is.
        uint256 minPrice;
        /// @dev The order's end; also its makerTraits expiration. Strictly
        ///      after now and strictly before the loan's grace end.
        uint64 deadline;
        /// @dev The one buyer that may fill, or zero for any. Must equal the
        ///      makerTraits allowed-sender field (its low 80 bits).
        address namedTaker;
        /// @dev LOP salt; low 160 bits = keccak256(extension).
        uint256 salt;
        /// @dev LOP makerTraits (see `LibIntentCommit.requireOrderShape`).
        uint256 makerTraits;
        /// @dev Must equal {graceSaleExtension}.
        bytes extension;
    }

    /// @notice What {getGraceSale} reports for a loan's live grace-sale order.
    struct GraceSaleView {
        bool live;
        bool atFloor;
        bytes32 orderHash;
        uint256 lot;
        uint64 startTime;
        uint64 endTime;
        uint256 startPrice;
        uint256 minPrice;
        uint256 floorNow;
        uint256 priceNow;
        address namedTaker;
        /// @dev True when the named buyer now reads flagged (or the list
        ///      cannot be read): the order cannot fill, and the holder should
        ///      cancel it.
        bool namedTakerRefused;
    }

    /// @notice Why a grace-sale order came down without a fill.
    enum GraceSaleEnd {
        /// @dev The holder cancelled it ({cancelGraceSale}).
        HolderCancelled,
        /// @dev A repayment, a periodic interest payment or added collateral
        ///      took down an at-floor order ({clearGraceSaleAtFloor}).
        PaidOrCured
    }

    /// @notice A grace-period sale order was posted for `loanId`: the
    ///         borrower's vault offers `lot` of the collateral for the loan's
    ///         lending asset, from `startPrice` at `startTime` down to
    ///         `minPrice` at `endTime` (both 0 for an at-floor order, which
    ///         asks the live floor throughout), to `namedTaker` alone when not
    ///         zero. `poster` is who sent it: the holder (or its manager), or
    ///         anyone for an at-floor order.
    /// @custom:event-category state-change/loan-mutation
    event GraceSaleOrderPosted(
        uint256 indexed loanId,
        bytes32 indexed orderHash,
        address indexed poster,
        uint256 lot,
        uint256 startPrice,
        uint256 minPrice,
        uint64 startTime,
        uint64 endTime,
        address namedTaker,
        bool atFloor
    );

    /// @notice A grace-period sale order came down without a fill; nothing
    ///         moved (the lot never left the vault).
    /// @custom:event-category state-change/loan-mutation
    event GraceSaleOrderEnded(
        uint256 indexed loanId, bytes32 indexed orderHash, GraceSaleEnd reason, address indexed by
    );

    /// @notice The grace-period sale switch was set.
    /// @custom:event-category admin/config
    event GraceSaleEnabledSet(bool enabled);

    /// @dev The grace-period sale is switched off on this network.
    error GraceSaleDisabled();
    /// @dev The loan's terms do not allow a sale of the collateral before
    ///      default (`allowsPrepayListing` is off).
    error GraceSaleNotAllowed(uint256 loanId);
    /// @dev Only an open ERC-20 loan on ERC-20 collateral can carry one.
    error GraceSaleUnsupportedLoan(uint256 loanId);
    /// @dev The order's end is not strictly between now and the grace end.
    error GraceSaleWindow(uint256 deadline, uint256 graceEnd);
    /// @dev The at-floor order may be posted only inside the grace period.
    error GraceSaleNotInGrace(uint256 dueAt, uint256 graceEnd);
    /// @dev The holder opted out of the at-floor order.
    error GraceSaleOptedOut(uint256 loanId);
    /// @dev The lot is zero or more than the loan's collateral.
    error GraceSaleLot(uint256 lot, uint256 collateral);
    /// @dev The start price is zero or below the minimum.
    error GraceSalePrices(uint256 startPrice, uint256 minPrice);
    /// @dev The makerTraits allowed-sender field does not name `namedTaker`.
    error GraceSaleNamedTakerMismatch(address namedTaker);
    /// @dev The loan has no live grace-sale order.
    error GraceSaleNotLive(uint256 loanId);
    /// @dev A fill outside the order's window, by a taker other than the named
    ///      one, or for less than the price now.
    error GraceSaleFillRefused(uint256 loanId, uint8 code);
    /// @dev The amount asked for is not the order's whole lot.
    error GraceSaleWholeLotOnly(uint256 asked, uint256 lot);

    /// @dev {GraceSaleFillRefused} codes.
    uint8 private constant _FILL_WINDOW = 1;
    uint8 private constant _FILL_TAKER = 2;
    uint8 private constant _FILL_PRICE = 3;
    /// @dev makerTraits allowed-sender field: the low 80 bits.
    uint256 private constant _ALLOWED_SENDER_MASK = (1 << 80) - 1;

    // ══════════════════════════════════════════════════════════════
    //  Posting
    // ══════════════════════════════════════════════════════════════

    /**
     * @notice The borrower position's holder posts a grace-period sale order
     *         for loan `loanId` (see {HolderOrder}). Refused while the holder
     *         reads flagged on the sanctions list, or a named buyer does.
     * @param loanId The loan.
     * @param p      The order (see {HolderOrder}).
     */
    function postGraceSale(uint256 loanId, HolderOrder calldata p) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!s.cfgGraceSaleEnabled) revert GraceSaleDisabled();
        // #594 — the order's maker is the current holder's vault.
        LibConsolidation.consolidateToHolder(loanId, false, LibConsolidation.Ctx.Tier2CloseOut);
        LibVaipakam.Loan storage loan = s.loans[loanId];
        _requireEligible(loanId, loan);
        LibAuth.requireBorrowerNftOwner(loan);
        LibAuth.requireNotLenderSide(loan);
        LibProtectedAccount.requirePositionNotHeld(msg.sender);
        // A flagged holder cannot post; the at-floor order stays open to
        // anyone so the lender is not held back.
        LibVaipakam.assertMayOpenScreen(msg.sender);
        if (p.namedTaker != address(0)) LibVaipakam.assertMayOpenScreen(p.namedTaker);
        if ((p.makerTraits & _ALLOWED_SENDER_MASK) != (uint256(uint160(p.namedTaker)) & _ALLOWED_SENDER_MASK)) {
            revert GraceSaleNamedTakerMismatch(p.namedTaker);
        }
        uint256 graceEnd = LibLoanClock.graceEnd(loan);
        if (p.deadline <= block.timestamp || p.deadline >= graceEnd) revert GraceSaleWindow(p.deadline, graceEnd);
        if (p.lot == 0 || p.lot > loan.collateralAmount) revert GraceSaleLot(p.lot, loan.collateralAmount);
        if (p.startPrice == 0 || p.startPrice < p.minPrice) revert GraceSalePrices(p.startPrice, p.minPrice);
        bytes32 extensionHash = LibIntentCommit.requireOrderShape(
            p.makerTraits, p.deadline, p.salt, p.extension, LibIntentCommit.graceSaleExtension()
        );
        bytes32 orderHash = LibIntentCommit.register(
            loanId,
            LibIntentCommit.Order({
                salt: p.salt,
                makerTraits: p.makerTraits,
                deadline: p.deadline,
                lot: p.lot,
                takerAmount: p.startPrice,
                extensionHash: extensionHash
            }),
            p.extension,
            msg.sender
        );
        s.graceSaleOrders[loanId] = LibVaipakam.GraceSaleOrder({
            startTime: uint64(block.timestamp),
            endTime: p.deadline,
            atFloor: false,
            startPrice: p.startPrice,
            minPrice: p.minPrice,
            namedTaker: p.namedTaker
        });
        emit GraceSaleOrderPosted(
            loanId, orderHash, msg.sender, p.lot, p.startPrice, p.minPrice,
            uint64(block.timestamp), p.deadline, p.namedTaker, false
        );
    }

    /**
     * @notice Anyone posts the at-floor grace-period sale order for loan
     *         `loanId`: the whole collateral, at the live floor, ending one
     *         second before the grace end (the makerTraits expiration must be
     *         that second; {graceSaleWindow} reports it). Only inside the
     *         grace period, only while no order is live and the holder has not
     *         opted out, and no named buyer (allowed-sender zero).
     * @param loanId      The loan.
     * @param salt        LOP salt; low 160 bits = keccak256(extension).
     * @param makerTraits LOP makerTraits; expiration = grace end - 1.
     * @param extension   Must equal {graceSaleExtension}.
     */
    function postGraceSaleAtFloor(uint256 loanId, uint256 salt, uint256 makerTraits, bytes calldata extension)
        external
        nonReentrant
        whenNotPaused
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!s.cfgGraceSaleEnabled) revert GraceSaleDisabled();
        LibConsolidation.consolidateToHolder(loanId, false, LibConsolidation.Ctx.Tier2CloseOut);
        LibVaipakam.Loan storage loan = s.loans[loanId];
        _requireEligible(loanId, loan);
        if (s.prepayListingAutoListOptedOut[loanId]) revert GraceSaleOptedOut(loanId);
        uint256 dueAt = LibLoanClock.maturity(loan);
        uint256 graceEnd = LibLoanClock.graceEnd(loan);
        if (block.timestamp <= dueAt || block.timestamp >= graceEnd) revert GraceSaleNotInGrace(dueAt, graceEnd);
        if ((makerTraits & _ALLOWED_SENDER_MASK) != 0) revert GraceSaleNamedTakerMismatch(address(0));
        uint64 deadline = uint64(graceEnd - 1);
        bytes32 extensionHash = LibIntentCommit.requireOrderShape(
            makerTraits, deadline, salt, extension, LibIntentCommit.graceSaleExtension()
        );
        uint256 lot = loan.collateralAmount;
        bytes32 orderHash = LibIntentCommit.register(
            loanId,
            LibIntentCommit.Order({
                salt: salt,
                makerTraits: makerTraits,
                deadline: deadline,
                lot: lot,
                takerAmount: LibGraceSale.floorNow(loanId),
                extensionHash: extensionHash
            }),
            extension,
            msg.sender
        );
        s.graceSaleOrders[loanId] = LibVaipakam.GraceSaleOrder({
            startTime: uint64(block.timestamp),
            endTime: deadline,
            atFloor: true,
            startPrice: 0,
            minPrice: 0,
            namedTaker: address(0)
        });
        emit GraceSaleOrderPosted(loanId, orderHash, msg.sender, lot, 0, 0, uint64(block.timestamp), deadline, address(0), true);
    }

    // ══════════════════════════════════════════════════════════════
    //  Ending without a fill
    // ══════════════════════════════════════════════════════════════

    /**
     * @notice The borrower position's holder takes down loan `loanId`'s
     *         grace-sale order (their own, or the at-floor one) at any time.
     *         Moves nothing: the lot never left the vault. To keep anyone from
     *         posting the at-floor order again, the holder also opts out
     *         (`NFTPrepayListingFacet.optOutOfAutoList`).
     * @param loanId The loan.
     */
    function cancelGraceSale(uint256 loanId) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!LibGraceSale.isGraceSale(loanId)) revert GraceSaleNotLive(loanId);
        LibAuth.requireBorrowerNftOwner(s.loans[loanId]);
        bytes32 orderHash = LibIntentCommit.teardown(loanId);
        emit GraceSaleOrderEnded(loanId, orderHash, GraceSaleEnd.HolderCancelled, msg.sender);
    }

    /**
     * @notice The teardown a repayment or a cure makes of a live at-floor
     *         order (`LibGraceSale.clearAtFloorOrRequireNoIntent`): the
     *         repayment in full or in part, the periodic interest payment and
     *         added collateral each take it down at once. Diamond-only; no
     *         guard of its own (the caller holds it).
     * @param loanId The loan.
     */
    function clearGraceSaleAtFloor(uint256 loanId) external {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        if (!LibVaipakam.storageSlot().graceSaleOrders[loanId].atFloor) revert GraceSaleNotLive(loanId);
        bytes32 orderHash = LibIntentCommit.teardown(loanId);
        emit GraceSaleOrderEnded(loanId, orderHash, GraceSaleEnd.PaidOrCured, address(this));
    }

    // ══════════════════════════════════════════════════════════════
    //  The fill
    // ══════════════════════════════════════════════════════════════

    /**
     * @notice The check every intent fill's pre-hook makes
     *         (`LibSwapToRepayIntentSettlement.preInteractionImpl`), whatever
     *         the order's kind: the taker is screened against the sanctions
     *         list in force now, failing closed (a flagged taker, or a list
     *         that cannot be read, refuses the fill). For a grace-sale order
     *         it also re-checks that the fill lands strictly before the loan's
     *         grace end and inside the order's window, that the taker is the
     *         named buyer when there is one, and that the taking amount is at
     *         least the price now.
     * @param loanId       The loan the order is for.
     * @param taker        The fill's sender, as the protocol reports it.
     * @param takingAmount What the taker pays for the whole lot.
     */
    function requireIntentFillAllowed(uint256 loanId, address taker, uint256 takingAmount) external view {
        LibVaipakam.assertMayOpenScreen(taker);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.GraceSaleOrder storage o = s.graceSaleOrders[loanId];
        if (o.endTime == 0) return;
        if (block.timestamp > o.endTime || block.timestamp >= LibLoanClock.graceEnd(s.loans[loanId])) {
            revert GraceSaleFillRefused(loanId, _FILL_WINDOW);
        }
        if (o.namedTaker != address(0) && taker != o.namedTaker) revert GraceSaleFillRefused(loanId, _FILL_TAKER);
        (uint256 price,) = LibGraceSale.priceNow(loanId);
        if (takingAmount < price) revert GraceSaleFillRefused(loanId, _FILL_PRICE);
    }

    /// @inheritdoc IAmountGetter
    /// @dev The order's taking amount: the price now for the whole lot. Any
    ///      other making amount is refused (one fill, the whole lot).
    function getTakingAmount(
        IOrderMixin.Order calldata,
        bytes calldata,
        bytes32 orderHash,
        address,
        uint256 makingAmount,
        uint256,
        bytes calldata
    ) external view returns (uint256) {
        (uint256 loanId, uint256 lot) = _liveLot(orderHash);
        if (makingAmount != lot) revert GraceSaleWholeLotOnly(makingAmount, lot);
        (uint256 price,) = LibGraceSale.priceNow(loanId);
        return price;
    }

    /// @inheritdoc IAmountGetter
    /// @dev The whole lot when `takingAmount` is at least the price now, else
    ///      zero, which the protocol refuses as a zero-amount fill.
    function getMakingAmount(
        IOrderMixin.Order calldata,
        bytes calldata,
        bytes32 orderHash,
        address,
        uint256 takingAmount,
        uint256,
        bytes calldata
    ) external view returns (uint256) {
        (uint256 loanId, uint256 lot) = _liveLot(orderHash);
        (uint256 price,) = LibGraceSale.priceNow(loanId);
        return takingAmount >= price ? lot : 0;
    }

    // ══════════════════════════════════════════════════════════════
    //  Reads and the switch
    // ══════════════════════════════════════════════════════════════

    /// @notice Loan `loanId`'s live grace-sale order, with its floor and
    ///         price now (`live` false and the rest zero when none).
    function getGraceSale(uint256 loanId) external view returns (GraceSaleView memory v) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.GraceSaleOrder storage o = s.graceSaleOrders[loanId];
        if (o.endTime == 0) return v;
        LibVaipakam.SwapToRepayIntentCommit storage c = s.intentCommits[loanId];
        v.live = true;
        v.atFloor = o.atFloor;
        v.orderHash = c.orderHash;
        v.lot = c.makerAmount;
        v.startTime = o.startTime;
        v.endTime = o.endTime;
        v.startPrice = o.startPrice;
        v.minPrice = o.minPrice;
        (v.priceNow, v.floorNow) = LibGraceSale.priceNow(loanId);
        v.namedTaker = o.namedTaker;
        if (o.namedTaker != address(0)) {
            v.namedTakerRefused = LibVaipakam.openingScreenRefusal(o.namedTaker).length != 0;
        }
    }

    /// @notice What a poster needs for loan `loanId`: when the grace period
    ///         starts and ends, the one deadline an at-floor order must carry
    ///         (`graceEnd - 1`), whether the loan's terms allow a sale before
    ///         default, whether the holder opted out, and the floor now.
    function graceSaleWindow(uint256 loanId)
        external
        view
        returns (uint256 dueAt, uint256 graceEnd, uint64 atFloorDeadline, bool allowed, bool optedOut, uint256 floorNow)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        dueAt = LibLoanClock.maturity(loan);
        graceEnd = LibLoanClock.graceEnd(loan);
        atFloorDeadline = uint64(graceEnd - 1);
        allowed = loan.allowsPrepayListing;
        optedOut = s.prepayListingAutoListOptedOut[loanId];
        if (loan.status == LibVaipakam.LoanStatus.Active) floorNow = LibGraceSale.floorNow(loanId);
    }

    /// @notice The extension every grace-sale order must carry: the Diamond
    ///         answers its amounts and runs its pre- and post-interaction.
    function graceSaleExtension() external view returns (bytes memory) {
        return LibIntentCommit.graceSaleExtension();
    }

    /// @notice Switches the grace-period sale on or off (posting only; a live
    ///         order, its fill and every teardown are unaffected). ADMIN.
    function setGraceSaleEnabled(bool enabled) external {
        LibAccessControl.checkRole(LibAccessControl.ADMIN_ROLE, msg.sender);
        LibVaipakam.storageSlot().cfgGraceSaleEnabled = enabled;
        emit GraceSaleEnabledSet(enabled);
    }

    /// @notice Whether the grace-period sale is switched on.
    function graceSaleEnabled() external view returns (bool) {
        return LibVaipakam.storageSlot().cfgGraceSaleEnabled;
    }

    // ══════════════════════════════════════════════════════════════
    //  Internal
    // ══════════════════════════════════════════════════════════════

    /// @dev An open ERC-20 loan on ERC-20 collateral whose terms allow a sale
    ///      before default. No liquidity, token-list or health-factor gate.
    function _requireEligible(uint256 loanId, LibVaipakam.Loan storage loan) private view {
        if (loan.status != LibVaipakam.LoanStatus.Active) revert IVaipakamErrors.InvalidLoanStatus();
        if (
            loan.assetType != LibVaipakam.AssetType.ERC20
                || loan.collateralAssetType != LibVaipakam.AssetType.ERC20
        ) revert GraceSaleUnsupportedLoan(loanId);
        if (!loan.allowsPrepayListing) revert GraceSaleNotAllowed(loanId);
    }

    /// @dev The loan and lot of the live grace-sale order `orderHash`.
    function _liveLot(bytes32 orderHash) private view returns (uint256 loanId, uint256 lot) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        loanId = s.orderHashToLoanId[orderHash];
        if (loanId == 0 || s.graceSaleOrders[loanId].endTime == 0) revert GraceSaleNotLive(loanId);
        lot = s.intentCommits[loanId].makerAmount;
    }
}
