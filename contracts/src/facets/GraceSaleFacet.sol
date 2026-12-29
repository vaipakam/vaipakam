// src/facets/GraceSaleFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAccessControl} from "../libraries/LibAccessControl.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibConsolidation} from "../libraries/LibConsolidation.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibHolderStepGuard} from "../libraries/LibHolderStepGuard.sol";
import {LibIntentCommit} from "../libraries/LibIntentCommit.sol";
import {LibGraceSale} from "../libraries/LibGraceSale.sol";
import {LibLiveOrder} from "../libraries/LibLiveOrder.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibDefaultRoute} from "../libraries/LibDefaultRoute.sol";
import {GraceSaleQuoteFacet} from "./GraceSaleQuoteFacet.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable, LibPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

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
 *         - {postGraceSaleByAnyone}: anyone, only inside the grace period,
 *           only while the holder has no live order and has not opted out
 *           (`NFTPrepayListingFacet.optOutOfAutoList`, one opt-out for the
 *           NFT and the ERC-20 grace sale), with a lot and a price that
 *           follow the default the loan would take (sized to need when it
 *           would sell; the whole lot, falling from its guarded value to the
 *           floor, when it would move the collateral in kind). Unpaid;
 *           keeper-backed.
 *
 *         The price is the Diamond's own answer to the order's amount
 *         (`GraceSaleQuoteFacet.getTakingAmount`), never below the live floor
 *         ({LibGraceSale.floorNow}). The holder's order reads no price
 *         source; an order by anyone also never answers below the lot's
 *         guarded value less the forced-sale floor of the loan's tier, and it
 *         waits while the price it needs is not vouched for. Every order ends strictly before the
 *         loan's grace end. The loan term that allows it is the lender's
 *         existing permission to sell the collateral before default
 *         (`allowsPrepayListing`), which now covers ERC-20 collateral too.
 *
 *         Both entries share the intent route's one commit rule
 *         (`LibIntentCommit`) and its one teardown; the fill's pre-hook asks
 *         {requireIntentFillAllowed} on every intent fill, which screens the
 *         taker and, for a grace-sale order, re-checks the window, the named
 *         buyer and the price.
 */
contract GraceSaleFacet is DiamondReentrancyGuard, DiamondPausable {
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

    /// @notice A grace-period sale order was posted for `loanId`: the
    ///         borrower's vault offers `lot` of the collateral for the loan's
    ///         lending asset, from `startPrice` at `startTime` down to
    ///         `minPrice` at `endTime`, never below the live floor, to
    ///         `namedTaker` alone when not zero. `poster` is who sent it: the
    ///         holder (or its manager), or anyone for an order by anyone.
    ///         For an order by anyone, `route` is the default route read at
    ///         posting (`LibDefaultRoute.Route`) and `sizing` how the lot was
    ///         sized (`LibGraceSale.LotSizing`); `startPrice` is the lot's
    ///         guarded value it falls from (0 when it sits at the floor) and
    ///         `minPrice` is 0 (the floor). For the holder's own order `route`
    ///         is `LibGraceSale.ROUTE_NOT_READ` and `sizing` HolderChosen.
    ///         The whole signed order and its extension, enough to submit it
    ///         to a relay from chain alone, are read with
    ///         `SwapToRepayIntentFacet.getIntentCommit(loanId)` while it is
    ///         live (maker, receiver, both assets, both amounts, salt,
    ///         makerTraits, extension).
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
        bool byAnyone,
        uint8 route,
        uint8 sizing
    );

    /// @notice A grace-period sale order came down without a fill; nothing
    ///         moved (the lot never left the vault). `reason` names the step
    ///         that ended it and `by` whose step it was: the holder who
    ///         cancelled, the wallet that paid, added collateral or asked for
    ///         the step, or the holder whose standing instruction ran.
    /// @custom:event-category state-change/loan-mutation
    event GraceSaleOrderEnded(
        uint256 indexed loanId, bytes32 indexed orderHash, LibLiveOrder.OrderEnd reason, address indexed by
    );

    /// @notice A repay-with-collateral order came down for another step on the
    ///         loan; nothing moved. `reason` and `by` as in
    ///         {GraceSaleOrderEnded}. The holder's own cancel and a forced
    ///         close-out keep their events
    ///         (`SwapToRepayIntentFacet.SwapToRepayIntentCancelled`,
    ///         `SwapToRepayIntentForceCancelled`).
    /// @custom:event-category state-change/loan-mutation
    event SwapToRepayIntentEndedByStep(
        uint256 indexed loanId, bytes32 indexed orderHash, LibLiveOrder.OrderEnd reason, address indexed by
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
    /// @dev The order by anyone may be posted only inside the grace period.
    error GraceSaleNotInGrace(uint256 dueAt, uint256 graceEnd);
    /// @dev The holder opted out of the order by anyone.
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
    ///      one, for less than the price now, or of a whole lot once the default
    ///      would sell.
    error GraceSaleFillRefused(uint256 loanId, uint8 code);
    /// @dev An order that sells a loan's collateral, of any kind, does not
    ///      fill while the network is inside a sequencer outage or its
    ///      recovery window, or while that state cannot be read.
    error IntentFillDuringOutage(uint256 loanId);
    /// @dev {GraceSaleFillRefused} codes.
    uint8 private constant _FILL_WINDOW = 1;
    uint8 private constant _FILL_TAKER = 2;
    uint8 private constant _FILL_PRICE = 3;
    /// @dev A whole-lot order by anyone whose loan's default would now sell.
    uint8 private constant _FILL_ROUTE = 4;
    /// @dev makerTraits allowed-sender field: the low 80 bits.
    uint256 private constant _ALLOWED_SENDER_MASK = (1 << 80) - 1;

    // ══════════════════════════════════════════════════════════════
    //  Posting
    // ══════════════════════════════════════════════════════════════

    /**
     * @notice The borrower position's holder posts a grace-period sale order
     *         for loan `loanId` (see {HolderOrder}). Refused while a holder
     *         step on the loan is not open (`BorrowerSideNewlyHeld`,
     *         `PositionNftsLocked`; {graceSaleWindow} states when it opens),
     *         and while the holder reads flagged on the sanctions list, or a
     *         named buyer does.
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
        // A flagged holder cannot post; the order by anyone stays open to
        // anyone so the lender is not held back.
        LibVaipakam.assertMayOpenScreen(msg.sender);
        if (p.namedTaker != address(0)) LibVaipakam.assertMayOpenScreen(p.namedTaker);
        if ((p.makerTraits & _ALLOWED_SENDER_MASK) != (uint256(uint160(p.namedTaker)) & _ALLOWED_SENDER_MASK)) {
            revert GraceSaleNamedTakerMismatch(p.namedTaker);
        }
        uint256 graceEnd = LibLoanClock.graceEnd(loan);
        if (p.deadline <= block.timestamp || p.deadline >= graceEnd) revert GraceSaleWindow(p.deadline, graceEnd);
        uint256 pledged = LibLoanCollateral.amount(loan);
        if (p.lot == 0 || p.lot > pledged) revert GraceSaleLot(p.lot, pledged);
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
            msg.sender,
            false
        );
        s.graceSaleOrders[loanId] = LibVaipakam.GraceSaleOrder({
            startTime: uint64(block.timestamp),
            endTime: p.deadline,
            byAnyone: false,
            route: LibGraceSale.ROUTE_NOT_READ,
            sizing: uint8(LibGraceSale.LotSizing.HolderChosen),
            startPrice: p.startPrice,
            minPrice: p.minPrice,
            namedTaker: p.namedTaker
        });
        emit GraceSaleOrderPosted(
            loanId, orderHash, msg.sender, p.lot, p.startPrice, p.minPrice,
            uint64(block.timestamp), p.deadline, p.namedTaker, false,
            LibGraceSale.ROUTE_NOT_READ, uint8(LibGraceSale.LotSizing.HolderChosen)
        );
    }

    /**
     * @notice Anyone posts the grace-period sale order for loan `loanId`,
     *         ending one second before the grace end (the makerTraits
     *         expiration must be that second; {graceSaleWindow} reports it).
     *         Only inside the grace period, only while no order is live and
     *         the holder has not opted out, and no named buyer (allowed-sender
     *         zero). Its lot and price follow the default the loan would take
     *         now (`LibDefaultRoute`):
     *         - the default would sell: the lot a forced sale would sell to
     *           reach the floor at the order's end, at the forced-sale floor
     *           of the loan's tier (`LibSaleSizing`, the same sizing
     *           `LibForcedSalePlan` uses); the rest stays collateral;
     *         - the default would move the collateral in kind or by the
     *           unpriced fallback: the whole lot, falling from its guarded
     *           value (the higher of the value now and at the last hourly
     *           checkpoint) to the floor by the order's end, or at the floor
     *           when no price exists;
     *         - the default would be refused, or a price is not vouched
     *           for: no order ({GraceSaleDefaultRefused},
     *           `LibGraceSale.GraceSalePriceDistrusted`).
     *         A priced order needs a calm pair against the last two hourly
     *         checkpoints ({GraceSalePairNotCalm}).
     * @param loanId      The loan.
     * @param salt        LOP salt; low 160 bits = keccak256(extension).
     * @param makerTraits LOP makerTraits; expiration = grace end - 1.
     * @param extension   Must equal {graceSaleExtension}.
     */
    function postGraceSaleByAnyone(uint256 loanId, uint256 salt, uint256 makerTraits, bytes calldata extension)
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
        GraceSaleQuoteFacet.AnyonePlan memory plan =
            GraceSaleQuoteFacet(address(this)).planGraceSaleByAnyone(loanId, deadline);
        bytes32 orderHash = LibIntentCommit.register(
            loanId,
            LibIntentCommit.Order({
                salt: salt,
                makerTraits: makerTraits,
                deadline: deadline,
                lot: plan.lot,
                takerAmount: plan.startPrice != 0 ? plan.startPrice : LibGraceSale.floorNow(loanId),
                extensionHash: extensionHash
            }),
            extension,
            msg.sender,
            true
        );
        s.graceSaleOrders[loanId] = LibVaipakam.GraceSaleOrder({
            startTime: uint64(block.timestamp),
            endTime: deadline,
            byAnyone: true,
            route: plan.route,
            sizing: plan.sizing,
            startPrice: plan.startPrice,
            minPrice: 0,
            namedTaker: address(0)
        });
        emit GraceSaleOrderPosted(
            loanId, orderHash, msg.sender, plan.lot, plan.startPrice, 0,
            uint64(block.timestamp), deadline, address(0), true, plan.route, plan.sizing
        );
    }

    // ══════════════════════════════════════════════════════════════
    //  Ending without a fill
    // ══════════════════════════════════════════════════════════════

    /**
     * @notice The borrower position's holder takes down loan `loanId`'s
     *         grace-sale order (their own, or the one posted by anyone) at any time.
     *         Moves nothing: the lot never left the vault. To keep anyone from
     *         posting an order by anyone again, the holder also opts out
     *         (`NFTPrepayListingFacet.optOutOfAutoList`).
     * @param loanId The loan.
     */
    function cancelGraceSale(uint256 loanId) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!LibGraceSale.isGraceSale(loanId)) revert GraceSaleNotLive(loanId);
        LibAuth.requireBorrowerNftOwner(s.loans[loanId]);
        bytes32 orderHash = LibIntentCommit.teardown(loanId);
        emit GraceSaleOrderEnded(loanId, orderHash, LibLiveOrder.OrderEnd.CancelledByHolder, msg.sender);
    }

    /**
     * @notice Take loan `loanId`'s live order down for `step`, or refuse the
     *         step (`IntentPending`), by the one rule ({LibLiveOrder}).
     *         Diamond-only; no guard of its own (the caller holds it). Moves
     *         nothing. An order that has filled is refused by the teardown.
     * @param loanId The loan, with a live order.
     * @param step   The step that arrives.
     * @param by     Whose step it is.
     */
    function endOrderForStep(uint256 loanId, LibLiveOrder.OrderEnd step, address by) external {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        if (_orderStops(loanId, step, by)) revert IVaipakamErrors.IntentPending(loanId);
        bool graceSale = LibGraceSale.isGraceSale(loanId);
        bytes32 orderHash = LibIntentCommit.teardown(loanId);
        if (graceSale) emit GraceSaleOrderEnded(loanId, orderHash, step, by);
        else emit SwapToRepayIntentEndedByStep(loanId, orderHash, step, by);
    }

    /**
     * @notice Whether the live order on loan `loanId`'s collateral refuses
     *         `step` by `by` now; false when there is no live order, or when
     *         the step would take it down.
     * @param loanId The loan.
     * @param step   The step: a repayment, a cure, an extension and so on.
     * @param by     Who would send it (it matters only while the platform is
     *               paused).
     */
    function orderStopsStep(uint256 loanId, LibLiveOrder.OrderEnd step, address by) external view returns (bool) {
        return LibLiveOrder.live(loanId) && _orderStops(loanId, step, by);
    }

    /// @dev {LibLiveOrder.givesWay} on the loan's live order. An order can
    ///      still fill AT its deadline (the protocol's own reading), so it is
    ///      over only after it.
    function _orderStops(uint256 loanId, LibLiveOrder.OrderEnd step, address by) private view returns (bool) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        bool paused = LibPausable.paused();
        return !LibLiveOrder.givesWay(
            step,
            LibGraceSale.isForcedOrder(loanId),
            block.timestamp > s.intentCommits[loanId].deadline,
            paused,
            paused && _isHolderSide(s.loans[loanId].borrowerTokenId, by)
        );
    }

    /// @dev Whether `by` is the position's holder or its manager.
    function _isHolderSide(uint256 borrowerTokenId, address by) private view returns (bool) {
        address holder = LibPositionNFT.holderOrZero(borrowerTokenId);
        return holder != address(0) && (by == holder || by == LibProtectedAccount.manager(holder));
    }

    // ══════════════════════════════════════════════════════════════
    //  The fill
    // ══════════════════════════════════════════════════════════════

    /**
     * @notice The check every intent fill's pre-hook makes
     *         (`LibSwapToRepayIntentSettlement.preInteractionImpl`), whatever
     *         the order's kind: the taker is screened against the sanctions
     *         list in force now, failing closed (a flagged taker, or a list
     *         that cannot be read, refuses the fill). No order fills while the
     *         network is inside a sequencer outage or its recovery window, or
     *         while that state cannot be read; the order stays. For a
     *         grace-sale order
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
        // PLT-090: nobody could act on the market or the loan while the
        // sequencer was down, so every kind of order waits the window out.
        if (LibLoanClock.outageOrUnread()) revert IntentFillDuringOutage(loanId);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.GraceSaleOrder storage o = s.graceSaleOrders[loanId];
        if (o.endTime == 0) return;
        if (block.timestamp > o.endTime || block.timestamp >= LibLoanClock.graceEnd(s.loans[loanId])) {
            revert GraceSaleFillRefused(loanId, _FILL_WINDOW);
        }
        if (o.namedTaker != address(0) && taker != o.namedTaker) revert GraceSaleFillRefused(loanId, _FILL_TAKER);
        // First the price: an order by anyone whose price waits is refused
        // here by name, so the route below is always a route it can read.
        (uint256 price,,) = GraceSaleQuoteFacet(address(this)).graceSalePriceNow(loanId);
        if (o.byAnyone && o.sizing != uint8(LibGraceSale.LotSizing.SizedToNeed)) {
            // A whole lot is for a default that would not sell; once it
            // would, the order stops (a lot sized to need stays fillable
            // whatever the route becomes: never worse for the borrower).
            (bool readable, uint8 route) = GraceSaleQuoteFacet(address(this)).graceSaleRouteNow(loanId);
            if (!readable || route == uint8(LibDefaultRoute.Route.Sale)) {
                revert GraceSaleFillRefused(loanId, _FILL_ROUTE);
            }
        }
        if (takingAmount < price) revert GraceSaleFillRefused(loanId, _FILL_PRICE);
    }

    // ══════════════════════════════════════════════════════════════
    //  Reads and the switch
    // ══════════════════════════════════════════════════════════════

    /// @notice What a poster needs for loan `loanId`: when the grace period
    ///         starts and ends, the one deadline an order by anyone must carry
    ///         (`graceEnd - 1`), whether the loan's terms allow a sale before
    ///         default, whether the holder opted out, the floor now, and when
    ///         the holder's own order may be posted (`holderOpensAt`: a time in
    ///         the past when it may be now, `type(uint256).max` while the
    ///         holder's account is locked; an order by anyone never waits).
    function graceSaleWindow(uint256 loanId)
        external
        view
        returns (
            uint256 dueAt,
            uint256 graceEnd,
            uint64 anyoneDeadline,
            bool allowed,
            bool optedOut,
            uint256 floorNow,
            uint256 holderOpensAt
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        dueAt = LibLoanClock.maturity(loan);
        graceEnd = LibLoanClock.graceEnd(loan);
        anyoneDeadline = uint64(graceEnd - 1);
        allowed = loan.allowsPrepayListing;
        optedOut = s.prepayListingAutoListOptedOut[loanId];
        if (loan.status == LibVaipakam.LoanStatus.Active) floorNow = LibGraceSale.floorNow(loanId);
        address holder = LibPositionNFT.holderOrZero(loan.borrowerTokenId);
        uint8 code;
        (code, holderOpensAt) = LibHolderStepGuard.blockerViaHost(loanId, holder == address(0) ? loan.borrower : holder);
        if (code == LibHolderStepGuard.LOCKED) holderOpensAt = type(uint256).max;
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
                || LibLoanCollateral.assetType(loan) != LibVaipakam.AssetType.ERC20
        ) revert GraceSaleUnsupportedLoan(loanId);
        if (!loan.allowsPrepayListing) revert GraceSaleNotAllowed(loanId);
    }


}
