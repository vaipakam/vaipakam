// src/facets/RateAuctionFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibRateAuction} from "../libraries/LibRateAuction.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibReadyBalance} from "../libraries/LibReadyBalance.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {LibRiskAccess} from "../libraries/LibRiskAccess.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {RateAuctionSettleFacet} from "./RateAuctionSettleFacet.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {RiskPreviewFacet} from "./RiskPreviewFacet.sol";
import {RateLinkFacet} from "./RateLinkFacet.sol";
import {IntegratorFacet} from "./IntegratorFacet.sol";
import {CollateralConcentrationFacet} from "./CollateralConcentrationFacet.sol";
import {CadenceAdmissionFacet} from "./CadenceAdmissionFacet.sol";
import {LibCadenceAdmission} from "../libraries/LibCadenceAdmission.sol";

/**
 * @title  RateAuctionFacet
 * @author Vaipakam Developer Team
 * @notice #4132 — the rate auction's borrower and bidder entries: open,
 *         cancel, add collateral, bid and improve a bid, with the settings,
 *         the views and the previews. Close, settle and release are on
 *         `RateAuctionSettleFacet`; the two are refreshed together.
 *
 *         A borrower states an amount wanted, a term, the collateral (held at
 *         once under the auction's lien in the borrower's own vault), the
 *         highest rate accepted, the least amount they will take, the
 *         smallest bid and a closing time. Lenders bid an amount on a step of
 *         a fixed rate ladder below the highest rate; a bid's money is held
 *         at once under the bid's lien in the bidder's own vault. A bid is
 *         firm: it can be improved (a lower rate, a larger amount) and never
 *         withdrawn. At the close every loan opens at one rate, the clearing
 *         step. Design: `docs/DesignsAndPlans/RateAuctionDesign.md`.
 *
 * @dev    Funds: nothing of an auction rests in the Diamond (AUC-002). Each
 *         hold draws first what the owner may spend at once from the vault
 *         (all free balance, or a protected account's Ready balance), then
 *         deposits the rest from the owner's wallet into the owner's vault
 *         (measured, refused unless it all arrives), and liens the whole
 *         amount through `LibEncumbrance`'s auction pair, the one writer of
 *         the held figures. {AuctionFundsHeld} states each hold. The master
 *         switch is off unless switched on (AUC-007).
 */
contract RateAuctionFacet is DiamondReentrancyGuard, DiamondPausable, DiamondAccessControl {
    // ─── Types ────────────────────────────────────────────────────────────

    /// @notice What a borrower states to open an auction (design 4.1).
    /// @param lendingAsset   The asset to borrow (ERC-20).
    /// @param collateralAsset The collateral (ERC-20).
    /// @param amountWanted   The amount wanted, at least the smallest auction size.
    /// @param collateralPosted The collateral for the whole amount, held at once.
    /// @param termDays       The term of every loan, in days.
    /// @param allowsPartialRepay Whether the loans allow partial repayment.
    /// @param maxRateBps     The highest rate accepted: the top step.
    /// @param leastAmount    The least amount taken, from the smallest auction
    ///                       size up to the amount wanted (equal: all or nothing).
    /// @param smallestBid    The smallest bid: at least the stated share of the
    ///                       amount wanted and at least twice the amount wanted
    ///                       divided by the borrowing's cap on open loans
    ///                       (AUC-056), never above the amount wanted.
    /// @param closeAt        The closing time, between one hour away and the ceiling.
    /// @param validUntil     The transaction deadline.
    /// @param riskAndTermsConsent The borrower's consent to the loans' risk and terms.
    /// @param integrator     A registered integrator, or zero. It goes on every
    ///                       loan the auction opens (design 13, settled item 1).
    /// @param rateFarFromAverageAcknowledged Needed only where the highest rate
    ///                       is outside the warning band (AUC-018).
    /// @param minLiquidationLtvBps The lowest liquidation line the borrower
    ///                       accepts on a loan of this auction (#4475; 0 = any).
    /// @param maxLiqDiscountBps The largest liquidation discount the borrower
    ///                       accepts (#4475; 10000 = any). Zero accepts NO
    ///                       discount, so it refuses collateral that has one.
    ///                       `CollateralConcentrationFacet.getOpeningStamp`
    ///                       reads both figures as they stand now.
    struct OpenRequest {
        address lendingAsset;
        address collateralAsset;
        uint256 amountWanted;
        uint256 collateralPosted;
        uint32 termDays;
        bool allowsPartialRepay;
        uint256 maxRateBps;
        uint256 leastAmount;
        uint256 smallestBid;
        uint64 closeAt;
        uint256 validUntil;
        bool riskAndTermsConsent;
        address integrator;
        bool rateFarFromAverageAcknowledged;
        uint16 minLiquidationLtvBps;
        uint16 maxLiqDiscountBps;
    }

    /// @notice One bid as a lean row (AUC-040).
    struct BidRow {
        uint256 bidId;
        address bidder;
        uint256 rateBps;
        uint256 amount;
        uint256 held;
        uint8 state;
        uint256 loanId;
    }

    /// @notice An auction with what is derived from it.
    /// @param phase 1 open, 2 awaiting close, 3 lapsed, 4 closed, 5 ended,
    ///              6 cancelled (state model 1.1; "open, bid on" is phase 1
    ///              with `bidCount` above zero).
    struct AuctionView {
        LibVaipakam.RateAuction auction;
        uint8 phase;
        uint256 endAt;
        uint256 latestEndAt;
        uint256 clearingRateBps;
        /// Closed, and every bid the close filled has had its turn.
        bool settled;
    }

    uint8 internal constant PHASE_OPEN = 1;
    uint8 internal constant PHASE_AWAITING_CLOSE = 2;
    uint8 internal constant PHASE_LAPSED = 3;
    uint8 internal constant PHASE_CLOSED = 4;
    uint8 internal constant PHASE_ENDED = 5;
    uint8 internal constant PHASE_CANCELLED = 6;

    // ─── Events ───────────────────────────────────────────────────────────

    /// @notice An auction opened. Its collateral hold is stated by the
    ///         {AuctionFundsHeld} beside it.
    event RateAuctionOpened(
        uint256 indexed auctionId,
        address indexed borrower,
        address indexed lendingAsset,
        address collateralAsset,
        uint256 amountWanted,
        uint256 leastAmount,
        uint256 smallestBid,
        uint256 maxRateBps,
        uint256 collateralPosted
    );

    /// @notice The open's fixed terms: the ladder, the term and the times.
    event RateAuctionTerms(
        uint256 indexed auctionId,
        uint16 stepBps,
        uint16 stepCount,
        uint32 termDays,
        bool allowsPartialRepay,
        uint64 closeAt,
        uint256 latestEndAt,
        address integrator
    );

    /// @notice The open's loan limits, fixed for the auction: the
    ///         borrowing's cap on open loans in force at the open, which sets
    ///         the least smallest bid (AUC-056), and the smallest loan the
    ///         platform opens, in the lending asset, below which a share on
    ///         the clearing step is not filled (AUC-054). With them the
    ///         borrower's bound on each loan's opening stamp (#4475): a loan
    ///         that would record a liquidation line below
    ///         `minLiquidationLtvBps`, or a liquidation discount above
    ///         `maxLiqDiscountBps`, does not open.
    event RateAuctionLoanLimits(
        uint256 indexed auctionId,
        uint8 loanCap,
        uint256 smallestLoan,
        uint16 minLiquidationLtvBps,
        uint16 maxLiqDiscountBps
    );

    /// @notice The borrower cancelled before any bid; the collateral was
    ///         released in the same step ({AuctionFundsReleased}).
    event RateAuctionCancelled(uint256 indexed auctionId);

    /// @notice The borrower widened its limits on what each loan records at
    ///         its opening: the lowest liquidation line and the largest
    ///         liquidation discount, each before and after.
    event RateAuctionLimitsWidened(
        uint256 indexed auctionId,
        uint16 oldMinLiquidationLtvBps,
        uint16 newMinLiquidationLtvBps,
        uint16 oldMaxLiqDiscountBps,
        uint16 newMaxLiqDiscountBps
    );

    /// @notice The borrower added collateral; `collateralPosted` is the new
    ///         total, which raises the collateral of every loan not yet opened.
    event RateAuctionCollateralAdded(uint256 indexed auctionId, uint256 amount, uint256 collateralPosted);

    /// @notice A bid was placed. Its money hold is the {AuctionFundsHeld}
    ///         beside it.
    event AuctionBidPlaced(
        uint256 indexed auctionId,
        uint256 indexed bidId,
        address indexed bidder,
        uint256 rateBps,
        uint256 amount
    );

    /// @notice A bid was improved: its rate as it stands now, its amount as
    ///         it stands now, and what was added.
    event AuctionBidImproved(
        uint256 indexed auctionId, uint256 indexed bidId, uint256 rateBps, uint256 amount, uint256 added
    );

    /// @notice A late bid moved the closing time (AUC-039).
    event RateAuctionClosingTimeMoved(uint256 indexed auctionId, uint64 closeAt);

    /// @notice Money or collateral was put under an auction lien inside the
    ///         owner's own vault: `fromVault` was already there as free
    ///         balance, `fromWallet` was moved from the owner's wallet to the
    ///         owner's vault in this step (measured; refused unless it all
    ///         arrived). `bidId` is zero for the auction's collateral.
    event AuctionFundsHeld(
        uint256 indexed auctionId,
        uint256 indexed bidId,
        address indexed owner,
        address asset,
        uint256 fromVault,
        uint256 fromWallet
    );

    /// @notice An auction lien was removed and `amount` is free balance in
    ///         the owner's own vault again; nothing left the vault. `bidId` is
    ///         zero for the auction's collateral. `reason` is a
    ///         `LibRateAuction.RELEASE_*` value.
    event AuctionFundsReleased(
        uint256 indexed auctionId,
        uint256 indexed bidId,
        address indexed owner,
        address asset,
        uint256 amount,
        uint8 reason
    );

    event RateAuctionEnabledSet(bool enabled);
    event RateAuctionSettingsSet(
        uint32 minSizeWhole,
        uint16 minBidBps,
        uint32 maxCloseSecs,
        uint32 settleWindowSecs,
        uint16 cushionBps,
        uint8 maxOpenPerWallet
    );

    // ─── Errors ───────────────────────────────────────────────────────────

    /// @notice The auction switch is off: no open and no bid (AUC-007).
    error RateAuctionDisabled();
    /// @notice No auction has this id.
    error RateAuctionNotFound(uint256 auctionId);
    /// @notice No bid has this id.
    error AuctionBidNotFound(uint256 bidId);
    /// @notice First version: two different ERC-20 assets, both priced and
    ///         liquid (AUC-007).
    error RateAuctionPairNotEligible(address lendingAsset, address collateralAsset);
    /// @notice The wallet already has the most auctions open (AUC-017).
    error RateAuctionTooManyOpen(address borrower, uint256 open, uint256 max);
    /// @notice The collateral posted does not meet the loan-opening rule for
    ///         the whole amount plus the opening cushion (AUC-012).
    error RateAuctionCollateralBelowRequired(uint256 required, uint256 posted);
    /// @notice Only the auction's borrower may do this.
    error RateAuctionNotBorrower(uint256 auctionId, address caller);
    /// @notice A bid stands, so the borrower is bound and cannot cancel (AUC-019).
    error RateAuctionBidStands(uint256 auctionId, uint256 bidCount);
    /// @notice The auction is not open for this step (`status` is its record).
    error RateAuctionNotOpen(uint256 auctionId, uint8 status);
    /// @notice Bids are taken only before the closing time (AUC-035).
    error RateAuctionClosed(uint256 auctionId, uint64 closeAt);
    /// @notice The end time has passed (state model 1.2).
    error RateAuctionEnded(uint256 auctionId, uint256 endAt);
    /// @notice The rate is not a step of this auction's ladder: at most the
    ///         top step, above zero, a whole number of steps down.
    error AuctionRateNotOnLadder(uint256 rateBps, uint256 maxRateBps, uint16 stepBps);
    /// @notice A bid below the auction's smallest bid (AUC-030).
    error AuctionBidBelowSmallest(uint256 amount, uint256 smallestBid);
    /// @notice The step would hold more than the amount wanted; `room` is
    ///         what is left on it (AUC-033).
    error AuctionStepFull(uint256 rateBps, uint256 room);
    /// @notice The wallet already has the most bids in this auction (AUC-034).
    error AuctionTooManyBids(address bidder, uint256 max);
    /// @notice The wallet already has a bid on this step; improve that one.
    error AuctionStepAlreadyBid(uint256 bidId);
    /// @notice The borrower may not bid in its own auction (AUC-035).
    error AuctionSelfBid(uint256 auctionId);
    /// @notice Only the bidder may improve its bid.
    error AuctionNotBidder(uint256 bidId, address caller);
    /// @notice An improvement lowers the rate, raises the amount, or both;
    ///         anything else is refused (AUC-038).
    error AuctionImproveInvalid(uint256 bidId, uint256 rateBps, uint256 added);
    /// @notice The borrowing's cap on open loans in force is below 2, so no
    ///         smallest bid can be both twice the amount wanted over the cap
    ///         and at most the amount wanted (AUC-056): no auction can open.
    error RateAuctionLoanCapTooLow(uint256 loanCap);
    /// @notice No loan of this auction may still open: it was cancelled, it
    ///         lapsed, or every filled bid has had its turn.
    error RateAuctionNoLoanLeft(uint256 auctionId);
    /// @notice A limit may only be widened: the lowest line lowered, the
    ///         largest discount raised, at least one of them, neither the
    ///         other way. States the two in force.
    error RateAuctionLimitsNotWider(uint256 auctionId, uint256 minLiquidationLtvBps, uint256 maxLiqDiscountBps);

    // ─── Settings ─────────────────────────────────────────────────────────

    /// @notice The master switch (AUC-007). Off, every new open and bid is
    ///         refused; an auction already open can still be closed, settled
    ///         and released. Off unless switched on.
    function setRateAuctionEnabled(bool enabled) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.storageSlot().rateAuctionCfg.enabled = enabled;
        emit RateAuctionEnabledSet(enabled);
    }

    /// @notice The auction's bounded settings (design 4.1, 4.5). An auction
    ///         already open keeps the settle window recorded at its open.
    function setRateAuctionSettings(
        uint32 minSizeWhole,
        uint16 minBidBps,
        uint32 maxCloseSecs,
        uint32 settleWindowSecs,
        uint16 cushionBps,
        uint8 maxOpenPerWallet
    ) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        _inRange("minSizeWhole", minSizeWhole, LibRateAuction.MIN_MIN_SIZE_WHOLE, LibRateAuction.MAX_MIN_SIZE_WHOLE);
        _inRange("minBidBps", minBidBps, LibRateAuction.MIN_MIN_BID_BPS, LibRateAuction.MAX_MIN_BID_BPS);
        _inRange("maxCloseSecs", maxCloseSecs, LibRateAuction.MIN_MAX_CLOSE_SECS, LibRateAuction.MAX_MAX_CLOSE_SECS);
        _inRange(
            "settleWindowSecs",
            settleWindowSecs,
            LibRateAuction.MIN_SETTLE_WINDOW_SECS,
            LibRateAuction.MAX_SETTLE_WINDOW_SECS
        );
        _inRange("cushionBps", cushionBps, 0, LibRateAuction.MAX_CUSHION_BPS);
        _inRange(
            "maxOpenPerWallet",
            maxOpenPerWallet,
            LibRateAuction.MIN_MAX_OPEN_PER_WALLET,
            LibRateAuction.MAX_MAX_OPEN_PER_WALLET
        );
        LibVaipakam.RateAuctionConfig storage c = LibVaipakam.storageSlot().rateAuctionCfg;
        c.minSizeWhole = minSizeWhole;
        c.minBidBps = minBidBps;
        c.maxCloseSecs = maxCloseSecs;
        c.settleWindowSecs = settleWindowSecs;
        c.cushionBps = cushionBps;
        c.cushionSet = true;
        c.maxOpenPerWallet = maxOpenPerWallet;
        emit RateAuctionSettingsSet(minSizeWhole, minBidBps, maxCloseSecs, settleWindowSecs, cushionBps, maxOpenPerWallet);
    }

    /// @notice The settings in force (each default where never set).
    function getRateAuctionSettings() external view returns (LibRateAuction.Settings memory) {
        return LibRateAuction.settings();
    }

    // ─── Opening ──────────────────────────────────────────────────────────

    /// @notice Open an auction (AUC-010 to AUC-018). The collateral is held
    ///         at once in the borrower's vault, from free balance first and
    ///         then from the wallet (which approves the Diamond for that part).
    /// @return auctionId The new auction.
    function openRateAuction(OpenRequest calldata r) external nonReentrant whenNotPaused returns (uint256 auctionId) {
        LibTiming.requireDeadline(r.validUntil);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibRateAuction.Settings memory c = LibRateAuction.settings();
        _checkOpen(s, c, r, msg.sender);

        auctionId = ++s.lastRateAuctionId;
        LibVaipakam.RateAuction storage a = s.rateAuctions[auctionId];
        a.borrower = msg.sender;
        a.status = LibRateAuction.STATUS_OPEN;
        (a.stepBps, a.stepCount) = LibRateAuction.ladder(r.maxRateBps);
        a.termDays = r.termDays;
        a.allowsPartialRepay = r.allowsPartialRepay;
        a.countedOpen = true;
        a.lendingAsset = r.lendingAsset;
        a.collateralAsset = r.collateralAsset;
        a.firstCloseAt = r.closeAt;
        a.closeAt = r.closeAt;
        a.settleWindowSecs = c.settleWindowSecs;
        a.termsVersion = uint32(LibTerms.state(s).latest);
        a.riskStanding = _standing(s, msg.sender, r.lendingAsset, r.collateralAsset);
        a.openedLevel =
            uint8(LibRiskAccess._pairRequiredLevel(LibRiskAccess.fungiblePair(r.lendingAsset, r.collateralAsset)));
        a.integrator = r.integrator;
        a.maxRateBps = r.maxRateBps;
        a.amountWanted = r.amountWanted;
        a.leastAmount = r.leastAmount;
        a.smallestBid = r.smallestBid;
        a.collateralPosted = r.collateralPosted;
        a.loanCap = uint8(LibBorrowing.cap(s));
        a.minLoanAmount = _smallestLoan(r.lendingAsset);
        a.minLiquidationLtvBps = r.minLiquidationLtvBps;
        a.maxLiqDiscountBps = r.maxLiqDiscountBps;
        ++s.openRateAuctionsOf[msg.sender];

        emit RateAuctionOpened(
            auctionId,
            msg.sender,
            r.lendingAsset,
            r.collateralAsset,
            r.amountWanted,
            r.leastAmount,
            r.smallestBid,
            r.maxRateBps,
            r.collateralPosted
        );
        emit RateAuctionTerms(
            auctionId,
            a.stepBps,
            a.stepCount,
            r.termDays,
            r.allowsPartialRepay,
            r.closeAt,
            LibRateAuction.latestEndAt(a),
            r.integrator
        );
        emit RateAuctionLoanLimits(auctionId, a.loanCap, a.minLoanAmount, r.minLiquidationLtvBps, r.maxLiqDiscountBps);
        _hold(auctionId, 0, r.collateralAsset, r.collateralPosted);
    }

    /// @notice Reverts with the first refusal {openRateAuction} would raise
    ///         for `borrower` now, apart from the deadline, the pause and the
    ///         funding (AUC-092). Returns the collateral the open requires and
    ///         the smallest loan the open would record: a share of the
    ///         clearing step below it is left unfilled (AUC-054), so the
    ///         amount filled can fall short of the amount wanted, and of the
    ///         least amount, by less than this.
    function checkOpenRateAuction(OpenRequest calldata r, address borrower)
        external
        view
        returns (uint256 collateralRequired, uint256 smallestLoan)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        collateralRequired = _checkOpen(s, LibRateAuction.settings(), r, borrower);
        smallestLoan = _smallestLoan(r.lendingAsset);
    }

    /// @notice Cancel before any bid stands (AUC-019) and before the end time.
    ///         The collateral is released in the same step, as free balance in
    ///         the borrower's vault.
    function cancelRateAuction(uint256 auctionId) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.RateAuction storage a = _auction(s, auctionId);
        _requireOwnAuction(a, auctionId);
        if (a.status != LibRateAuction.STATUS_OPEN) revert RateAuctionNotOpen(auctionId, a.status);
        // From the end time the release is the one way out: it may already
        // have given the collateral back.
        _requireNotEnded(a, auctionId);
        if (a.bidCount != 0) revert RateAuctionBidStands(auctionId, a.bidCount);
        a.status = LibRateAuction.STATUS_CANCELLED;
        LibRateAuction.uncount(s, a);
        emit RateAuctionCancelled(auctionId);
        uint256 held = a.collateralHeld;
        LibEncumbrance.unlienAuctionCollateral(auctionId, held);
        LibDepositoryLedger.credit(msg.sender, a.collateralAsset, 0, held);
        emit AuctionFundsReleased(
            auctionId, 0, msg.sender, a.collateralAsset, held, LibRateAuction.RELEASE_CANCELLED
        );
    }

    /// @notice Add collateral (state model 1.2): refused once the auction has
    ///         lapsed or been cancelled, and at or after the end time. It
    ///         raises the collateral of every loan not yet opened (AUC-013).
    function addRateAuctionCollateral(uint256 auctionId, uint256 amount, uint256 validUntil)
        external
        nonReentrant
        whenNotPaused
    {
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.RateAuction storage a = _auction(s, auctionId);
        _requireOwnAuction(a, auctionId);
        uint8 st = a.status;
        if (st != LibRateAuction.STATUS_OPEN && st != LibRateAuction.STATUS_CLOSED) {
            revert RateAuctionNotOpen(auctionId, st);
        }
        _requireNotEnded(a, auctionId);
        if (amount == 0) revert IVaipakamErrors.InvalidAmount();
        // Collateral added backs only loans not yet opened: a new commitment.
        RateAuctionSettleFacet(address(this)).requireMayFundAuction(msg.sender);
        LibFacet.requireAssetNotPaused(a.collateralAsset);
        a.collateralPosted += amount;
        emit RateAuctionCollateralAdded(auctionId, amount, a.collateralPosted);
        _hold(auctionId, 0, a.collateralAsset, amount);
    }

    // ─── Bidding ──────────────────────────────────────────────────────────

    /// @notice Widen the limits the borrower set on what each loan records
    ///         at its opening: a lower lowest liquidation line, a larger
    ///         largest liquidation discount, or both. Only the borrower, from
    ///         the open until the end time, while a loan may still open; a
    ///         limit never becomes narrower. The limits are the borrower's
    ///         own, and a bidder must expect them to widen until the end time:
    ///         a larger liquidation discount can cost the lender of a loan.
    ///         It lets loans open after the market moved the collateral's
    ///         figures past the limits. Moves no money, and every other test
    ///         of an opening stays.
    /// @param minLiquidationLtvBps The lowest line accepted from now on, at
    ///                             most the present one.
    /// @param maxLiqDiscountBps    The largest discount accepted from now on,
    ///                             at least the present one.
    function widenRateAuctionLimits(
        uint256 auctionId,
        uint16 minLiquidationLtvBps,
        uint16 maxLiqDiscountBps,
        uint256 validUntil
    ) external nonReentrant whenNotPaused {
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.RateAuction storage a = _auction(LibVaipakam.storageSlot(), auctionId);
        _requireOwnAuction(a, auctionId);
        LibProtectedAccount.requireCanOpen(msg.sender);
        uint8 status = a.status;
        _requireNotEnded(a, auctionId);
        if (
            status != LibRateAuction.STATUS_OPEN
                && (status != LibRateAuction.STATUS_CLOSED || LibRateAuction.settled(a))
        ) revert RateAuctionNoLoanLeft(auctionId);
        uint16 line = a.minLiquidationLtvBps;
        uint16 discount = a.maxLiqDiscountBps;
        if (
            minLiquidationLtvBps > line || maxLiqDiscountBps < discount
                || (minLiquidationLtvBps == line && maxLiqDiscountBps == discount)
        ) revert RateAuctionLimitsNotWider(auctionId, line, discount);
        _inRange("maxLiqDiscountBps", maxLiqDiscountBps, discount, LibVaipakam.BASIS_POINTS);
        a.minLiquidationLtvBps = minLiquidationLtvBps;
        a.maxLiqDiscountBps = maxLiqDiscountBps;
        emit RateAuctionLimitsWidened(auctionId, line, minLiquidationLtvBps, discount, maxLiqDiscountBps);
    }

    /// @notice Bid `amount` at `rateBps`, the lowest rate the bidder accepts,
    ///         a step of the auction's ladder (AUC-030 to AUC-037). The money
    ///         is held at once in the bidder's vault, from free balance first
    ///         and then from the wallet. The bid is firm.
    /// @return bidId The new bid.
    function bidRateAuction(
        uint256 auctionId,
        uint256 amount,
        uint256 rateBps,
        uint256 validUntil,
        bool riskAndTermsConsent,
        bool rateFarFromAverageAcknowledged
    ) external nonReentrant whenNotPaused returns (uint256 bidId) {
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.RateAuction storage a = _auction(s, auctionId);
        uint16 step = _checkBid(s, a, auctionId, msg.sender, amount, rateBps, riskAndTermsConsent);
        RateLinkFacet(address(this)).checkRateWrite(
            a.lendingAsset, a.termDays, rateBps, rateFarFromAverageAcknowledged
        );

        bidId = ++s.lastAuctionBidId;
        LibVaipakam.AuctionBid storage b = s.auctionBids[bidId];
        b.auctionId = auctionId;
        b.bidder = msg.sender;
        b.step = step;
        b.state = LibRateAuction.BID_STANDING;
        _recordCommitment(s, a, b);
        b.amount = amount;
        s.rateAuctionBidIds[auctionId].push(bidId);
        s.rateAuctionBidAt[auctionId][msg.sender][step] = bidId;
        LibRateAuction.joinStep(s, auctionId, step, bidId);
        ++s.rateAuctionBidsOf[auctionId][msg.sender];
        s.rateAuctionStepTotal[auctionId][step] += amount;
        a.totalBid += amount;
        ++a.bidCount;

        emit AuctionBidPlaced(auctionId, bidId, msg.sender, rateBps, amount);
        _moveCloseForLateBid(a, auctionId);
        _hold(auctionId, bidId, a.lendingAsset, amount);
    }

    /// @notice Reverts with the first refusal {bidRateAuction} would raise
    ///         for `bidder` now, apart from the deadline, the pause, the rate
    ///         band's acknowledgement and the funding (AUC-092). Returns the
    ///         step the rate names, the room left on it, and what the market
    ///         has moved that would keep the bid's loan from opening if it
    ///         opened now ({RateAuctionSettleFacet.previewAuctionLoan}): the
    ///         bid is taken all the same and its money held until the settle
    ///         or the end time.
    function checkRateAuctionBid(uint256 auctionId, address bidder, uint256 amount, uint256 rateBps)
        external
        view
        returns (uint16 step, uint256 room, bytes[] memory notOpeningNow)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.RateAuction storage a = _auction(s, auctionId);
        step = _checkBid(s, a, auctionId, bidder, amount, rateBps, true);
        room = a.amountWanted - s.rateAuctionStepTotal[auctionId][step];
        notOpeningNow = RateAuctionSettleFacet(address(this)).previewAuctionLoan(auctionId, bidder);
    }

    /// @notice Improve a standing bid (AUC-038): move it to `rateBps`, a step
    ///         at or below its own, and add `addAmount` to it. At least one of
    ///         the two must change; the rate can never rise and the amount
    ///         never fall. The added money is held like a bid's.
    function improveRateAuctionBid(
        uint256 bidId,
        uint256 rateBps,
        uint256 addAmount,
        uint256 validUntil,
        bool rateFarFromAverageAcknowledged
    ) external nonReentrant whenNotPaused {
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.AuctionBid storage b = s.auctionBids[bidId];
        if (b.bidder == address(0)) revert AuctionBidNotFound(bidId);
        if (b.bidder != msg.sender) revert AuctionNotBidder(bidId, msg.sender);
        uint256 auctionId = b.auctionId;
        LibVaipakam.RateAuction storage a = s.rateAuctions[auctionId];
        _requireTakingBids(s, a, auctionId);
        uint16 step = _bidderStep(a, auctionId, msg.sender, rateBps);
        uint16 oldStep = b.step;
        // A lower rate is a higher step index; equal leaves the step.
        if (step < oldStep || (step == oldStep && addAmount == 0)) {
            revert AuctionImproveInvalid(bidId, rateBps, addAmount);
        }
        uint256 newAmount = b.amount + addAmount;
        if (step != oldStep) {
            _requireStepFree(s, auctionId, msg.sender, step);
            _requireRoom(s, a, auctionId, step, rateBps, newAmount);
            RateLinkFacet(address(this)).checkRateWrite(
                a.lendingAsset, a.termDays, rateBps, rateFarFromAverageAcknowledged
            );
            delete s.rateAuctionBidAt[auctionId][msg.sender][oldStep];
            s.rateAuctionBidAt[auctionId][msg.sender][step] = bidId;
            b.step = step;
        } else {
            _requireRoom(s, a, auctionId, step, rateBps, addAmount);
        }
        // Off the old step's total, onto the new one's (the same step when
        // only the amount grew).
        s.rateAuctionStepTotal[auctionId][oldStep] -= b.amount;
        s.rateAuctionStepTotal[auctionId][step] += newAmount;
        b.amount = newAmount;
        // An improvement is the bidder's commitment made anew.
        _recordCommitment(s, a, b);
        a.totalBid += addAmount;
        // AUC-053a: an improved bid leaves its place and joins the back of
        // the step it is then on, so a small early bid cannot be grown into
        // an early place.
        LibRateAuction.leaveStep(s, auctionId, oldStep, bidId);
        LibRateAuction.joinStep(s, auctionId, step, bidId);

        emit AuctionBidImproved(auctionId, bidId, rateBps, newAmount, addAmount);
        _moveCloseForLateBid(a, auctionId);
        if (addAmount != 0) _hold(auctionId, bidId, a.lendingAsset, addAmount);
    }

    // ─── Views ────────────────────────────────────────────────────────────

    /// @notice An auction with its phase, end time, latest possible end time
    ///         and, once closed, the rate of the clearing step.
    function getRateAuction(uint256 auctionId) external view returns (AuctionView memory v) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.RateAuction storage a = _auction(s, auctionId);
        v.auction = a;
        v.endAt = LibRateAuction.endAt(a);
        v.latestEndAt = LibRateAuction.latestEndAt(a);
        uint8 st = a.status;
        if (st == LibRateAuction.STATUS_CANCELLED) v.phase = PHASE_CANCELLED;
        else if (st == LibRateAuction.STATUS_LAPSED) v.phase = PHASE_LAPSED;
        else if (block.timestamp >= v.endAt) v.phase = PHASE_ENDED;
        else if (st == LibRateAuction.STATUS_CLOSED) v.phase = PHASE_CLOSED;
        else if (block.timestamp >= a.closeAt) v.phase = PHASE_AWAITING_CLOSE;
        else v.phase = PHASE_OPEN;
        if (st == LibRateAuction.STATUS_CLOSED) {
            v.clearingRateBps = LibRateAuction.rateOf(a, a.clearingStep);
            v.settled = LibRateAuction.settled(a);
        }
    }

    /// @notice The ladder's step totals from `fromStep` (0 = the top),
    ///         at most `count` of them, with each step's rate.
    function getRateAuctionSteps(uint256 auctionId, uint256 fromStep, uint256 count)
        external
        view
        returns (uint256[] memory rates, uint256[] memory totals)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.RateAuction storage a = _auction(s, auctionId);
        uint256 n = a.stepCount;
        if (fromStep >= n) return (rates, totals);
        if (count > n - fromStep) count = n - fromStep;
        rates = new uint256[](count);
        totals = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            rates[i] = LibRateAuction.rateOf(a, fromStep + i);
            totals[i] = s.rateAuctionStepTotal[auctionId][fromStep + i];
        }
    }

    /// @notice A page of an auction's bids, in the order placed, as lean rows.
    function getRateAuctionBids(uint256 auctionId, uint256 offset, uint256 limit)
        external
        view
        returns (BidRow[] memory rows, uint256 total)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.RateAuction storage a = _auction(s, auctionId);
        uint256[] storage ids = s.rateAuctionBidIds[auctionId];
        total = ids.length;
        if (offset >= total) return (rows, total);
        if (limit > total - offset) limit = total - offset;
        rows = new BidRow[](limit);
        for (uint256 i; i < limit; ++i) {
            uint256 id = ids[offset + i];
            LibVaipakam.AuctionBid storage b = s.auctionBids[id];
            rows[i] = BidRow({
                bidId: id,
                bidder: b.bidder,
                rateBps: LibRateAuction.rateOf(a, b.step),
                amount: b.amount,
                held: b.held,
                state: b.state,
                loanId: b.loanId
            });
        }
    }

    /// @notice One bid as stored.
    function getAuctionBid(uint256 bidId) external view returns (LibVaipakam.AuctionBid memory) {
        return LibVaipakam.storageSlot().auctionBids[bidId];
    }

    /// @notice What rests in `owner`'s vault under auction and bid liens in
    ///         `asset` (AUC-074).
    function getAuctionHeld(address owner, address asset) external view returns (uint256) {
        return LibVaipakam.storageSlot().auctionHeld[owner][asset];
    }

    /// @notice How many auctions `borrower` has open now (AUC-017).
    function getOpenRateAuctionCount(address borrower) external view returns (uint256) {
        return LibVaipakam.storageSlot().openRateAuctionsOf[borrower];
    }

    /// @notice The newest auction id and the newest bid id (ids count up
    ///         from 1, so every id up to these exists), for walks that list
    ///         auctions without probing for the first missing id.
    function getLastRateAuctionId() external view returns (uint256 lastAuctionId, uint256 lastBidId) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return (s.lastRateAuctionId, s.lastAuctionBidId);
    }

    /// @notice The ladder a highest rate makes: the step size and the number
    ///         of steps (AUC-014).
    function rateAuctionLadder(uint256 maxRateBps) external pure returns (uint16 stepBps, uint16 stepCount) {
        _inRange("maxRateBps", maxRateBps, 1, LibVaipakam.MAX_INTEREST_BPS);
        return LibRateAuction.ladder(maxRateBps);
    }

    // ─── Internals ────────────────────────────────────────────────────────

    function _auction(LibVaipakam.Storage storage s, uint256 auctionId)
        private
        view
        returns (LibVaipakam.RateAuction storage a)
    {
        a = s.rateAuctions[auctionId];
        if (a.status == 0) revert RateAuctionNotFound(auctionId);
    }

    /// @dev Every refusal of an open but the deadline, the pause and the
    ///      funding; returns the collateral the open requires.
    function _checkOpen(
        LibVaipakam.Storage storage s,
        LibRateAuction.Settings memory c,
        OpenRequest calldata r,
        address borrower
    ) private view returns (uint256 required) {
        if (!c.enabled) revert RateAuctionDisabled();
        if (!r.riskAndTermsConsent) revert IVaipakamErrors.RiskAndTermsConsentRequired();
        RateAuctionSettleFacet(address(this)).requireAuctionOpener(borrower, r.lendingAsset, r.collateralAsset);
        // #4475 — the borrower's own limits against what a loan on the
        // collateral would record now, refused by the one host of that rule:
        // an auction whose loans could not open is refused before anything is
        // held. Each loan is tested again when it opens.
        CollateralConcentrationFacet(address(this)).requireOpeningStampInside(
            r.collateralAsset, r.lendingAsset, r.minLiquidationLtvBps, r.maxLiqDiscountBps
        );
        uint256 open = s.openRateAuctionsOf[borrower];
        if (open >= c.maxOpenPerWallet) revert RateAuctionTooManyOpen(borrower, open, c.maxOpenPerWallet);
        _inRange("termDays", r.termDays, 1, LibVaipakam.cfgMaxOfferDurationDays());
        // Every auction loan carries no periodic cadence, so the term must be
        // one the cadence rule admits without one (a multi-year term is
        // refused while the annual floor binds); asked of the rule's one
        // host, with both legs liquid ERC-20 as every auction pair is.
        CadenceAdmissionFacet(address(this)).requireCadenceAdmitted(
            LibCadenceAdmission.Terms({
                lendingAsset: r.lendingAsset,
                amount: r.smallestBid,
                durationDays: r.termDays,
                cadence: LibVaipakam.PeriodicInterestCadence.None,
                assetType: LibVaipakam.AssetType.ERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                principalLiquidity: LibVaipakam.LiquidityStatus.Liquid,
                collateralLiquidity: LibVaipakam.LiquidityStatus.Liquid
            })
        );
        _inRange("maxRateBps", r.maxRateBps, 1, LibVaipakam.MAX_INTEREST_BPS);
        _checkSizes(c, r);
        _inRange(
            "closeAt", r.closeAt, block.timestamp + LibRateAuction.MIN_CLOSE_SECS, block.timestamp + c.maxCloseSecs
        );
        if (r.integrator != address(0) && s.integrators[r.integrator].status == LibVaipakam.IntegratorStatus.None) {
            revert IntegratorFacet.IntegratorNotRegistered(r.integrator);
        }
        required = _requiredCollateral(c, r);
        if (r.collateralPosted < required) revert RateAuctionCollateralBelowRequired(required, r.collateralPosted);
        RateLinkFacet(address(this)).checkRateWrite(
            r.lendingAsset, r.termDays, r.maxRateBps, r.rateFarFromAverageAcknowledged
        );
    }

    /// @dev The smallest loan the platform opens, in `asset`: the offer value
    ///      floor converted at this moment, rounded up (AUC-054).
    function _smallestLoan(address asset) private view returns (uint256) {
        return NumeraireValueFacet(address(this)).getAmountForNumeraireValue(
            asset, LibVaipakam.cfgMinOfferValueNumeraire(), true
        );
    }

    /// @dev AUC-010: the amount wanted at least the smallest auction size, the
    ///      least amount from that size up to the amount wanted, and the
    ///      smallest bid at least the stated share of the amount wanted and at
    ///      least twice the amount wanted divided by the borrowing's cap on
    ///      open loans in force now (AUC-056), at least the smallest loan
    ///      the platform opens (the offer value floor, AUC-054), and never
    ///      above the amount wanted.
    function _checkSizes(LibRateAuction.Settings memory c, OpenRequest calldata r) private view {
        uint256 minValue = uint256(c.minSizeWhole) * 1e18;
        uint256 wantedValue = NumeraireValueFacet(address(this)).getNumeraireValue(r.lendingAsset, r.amountWanted, false);
        _inRange("amountWanted", wantedValue, minValue, type(uint256).max);
        uint256 leastValue = NumeraireValueFacet(address(this)).getNumeraireValue(r.lendingAsset, r.leastAmount, false);
        if (r.leastAmount > r.amountWanted || leastValue < minValue) {
            revert IVaipakamErrors.ParameterOutOfRange("leastAmount", r.leastAmount, 0, r.amountWanted);
        }
        uint256 minBid = (r.amountWanted * c.minBidBps + 9_999) / 10_000;
        // AUC-056: at least twice the amount wanted divided by the
        // borrowing's cap on open loans, so the loans of one auction always
        // fit one borrowing (earliest first opens at most half the cap plus
        // one), rounded up.
        uint256 loanCap = LibBorrowing.cap(LibVaipakam.storageSlot());
        // A cap of 1 leaves no smallest bid at or under the amount wanted.
        if (loanCap < 2) revert RateAuctionLoanCapTooLow(loanCap);
        uint256 capBid = (2 * r.amountWanted + loanCap - 1) / loanCap;
        if (capBid > minBid) minBid = capBid;
        // Every bid opens as a loan of at least the smallest bid, so the
        // smallest bid is never below the smallest loan the platform opens
        // (the offer value floor, AUC-054); a full bid under it could never
        // settle.
        uint256 floorBid = _smallestLoan(r.lendingAsset);
        if (floorBid > minBid) minBid = floorBid;
        _inRange("smallestBid", r.smallestBid, minBid, r.amountWanted);
    }

    /// @dev AUC-012: the loan-opening rule's collateral for the whole amount
    ///      at the price of this moment, read as loan creation reads it
    ///      (`RiskPreviewFacet.initRiskBounds`, which also applies the
    ///      concentration cap), plus the opening cushion, rounded up.
    function _requiredCollateral(LibRateAuction.Settings memory c, OpenRequest calldata r)
        private
        view
        returns (uint256)
    {
        (uint256 floor,,) = RiskPreviewFacet(address(this)).initRiskBounds(
            r.lendingAsset, r.collateralAsset, r.amountWanted, r.collateralPosted
        );
        return floor + (floor * c.cushionBps + 9_999) / 10_000;
    }

    /// @dev Every refusal of a bid but the deadline, the pause, the rate band
    ///      and the funding; returns the step.
    function _checkBid(
        LibVaipakam.Storage storage s,
        LibVaipakam.RateAuction storage a,
        uint256 auctionId,
        address bidder,
        uint256 amount,
        uint256 rateBps,
        bool consent
    ) private view returns (uint16 step) {
        _requireTakingBids(s, a, auctionId);
        if (!consent) revert IVaipakamErrors.RiskAndTermsConsentRequired();
        if (bidder == a.borrower) revert AuctionSelfBid(auctionId);
        step = _bidderStep(a, auctionId, bidder, rateBps);
        if (amount < a.smallestBid) revert AuctionBidBelowSmallest(amount, a.smallestBid);
        if (s.rateAuctionBidsOf[auctionId][bidder] >= LibRateAuction.MAX_BIDS_PER_WALLET) {
            revert AuctionTooManyBids(bidder, LibRateAuction.MAX_BIDS_PER_WALLET);
        }
        _requireStepFree(s, auctionId, bidder, step);
        _requireRoom(s, a, auctionId, step, rateBps, amount);
    }

    /// @dev Only the auction's own borrower.
    function _requireOwnAuction(LibVaipakam.RateAuction storage a, uint256 auctionId) private view {
        if (a.borrower != msg.sender) revert RateAuctionNotBorrower(auctionId, msg.sender);
    }

    /// @dev Not after the auction's end.
    function _requireNotEnded(LibVaipakam.RateAuction storage a, uint256 auctionId) private view {
        if (LibRateAuction.ended(a)) revert RateAuctionEnded(auctionId, LibRateAuction.endAt(a));
    }

    /// @dev Whether `bidder` may commit to this auction, and the step its
    ///      rate names (a new bid and an improvement ask the same).
    function _bidderStep(LibVaipakam.RateAuction storage a, uint256 auctionId, address bidder, uint256 rateBps)
        private
        view
        returns (uint16 step)
    {
        RateAuctionSettleFacet(address(this)).requireAuctionBidder(auctionId, bidder);
        bool onLadder;
        (onLadder, step) = LibRateAuction.stepOf(a, rateBps);
        if (!onLadder) revert AuctionRateNotOnLadder(rateBps, a.maxRateBps, a.stepBps);
    }

    /// @dev A bidder holds at most one bid on a step.
    function _requireStepFree(LibVaipakam.Storage storage s, uint256 auctionId, address bidder, uint16 step)
        private
        view
    {
        uint256 other = s.rateAuctionBidAt[auctionId][bidder][step];
        if (other != 0) revert AuctionStepAlreadyBid(other);
    }

    /// @dev The switch, the auction's state and the closing time.
    function _requireTakingBids(LibVaipakam.Storage storage s, LibVaipakam.RateAuction storage a, uint256 auctionId)
        private
        view
    {
        if (!s.rateAuctionCfg.enabled) revert RateAuctionDisabled();
        if (a.status != LibRateAuction.STATUS_OPEN) revert RateAuctionNotOpen(auctionId, a.status);
        if (block.timestamp >= a.closeAt) revert RateAuctionClosed(auctionId, a.closeAt);
    }

    /// @dev AUC-033: a step holds at most the amount wanted.
    function _requireRoom(
        LibVaipakam.Storage storage s,
        LibVaipakam.RateAuction storage a,
        uint256 auctionId,
        uint16 step,
        uint256 rateBps,
        uint256 adding
    ) private view {
        uint256 room = a.amountWanted - s.rateAuctionStepTotal[auctionId][step];
        if (adding > room) revert AuctionStepFull(rateBps, room);
    }

    function _moveCloseForLateBid(LibVaipakam.RateAuction storage a, uint256 auctionId) private {
        uint64 moved = LibRateAuction.closeAfterBid(a);
        if (moved != a.closeAt) {
            a.closeAt = moved;
            emit RateAuctionClosingTimeMoved(auctionId, moved);
        }
    }

    /// @dev The party's risk-access standing as it commits (design 13 item 4,
    ///      AUC-015, AUC-037): the effective tier, and that its strict mode
    ///      would not block the pair if the pair required the mid tier. Read
    ///      whatever the pair's class is now, so a pair that becomes mid tier
    ///      before the settle is tested against the acknowledgement the party
    ///      held when it committed.
    function _standing(LibVaipakam.Storage storage s, address party, address lendingAsset, address collateralAsset)
        private
        view
        returns (uint8)
    {
        return LibRateAuction.packStanding(
            uint8(LibRiskAccess.effectiveTier(s, party)),
            !LibRiskAccess.strictModeWouldBlock(s, party, LibRiskAccess.fungiblePair(lendingAsset, collateralAsset))
        );
    }

    /// @dev What the bidder commits under now: its risk-access standing and
    ///      the Terms version in force. The settle holds it to these
    ///      (AUC-064, AUC-065), so the bid and each improvement write them.
    function _recordCommitment(
        LibVaipakam.Storage storage s,
        LibVaipakam.RateAuction storage a,
        LibVaipakam.AuctionBid storage b
    ) private {
        b.riskStanding = _standing(s, b.bidder, a.lendingAsset, a.collateralAsset);
        b.termsVersion = uint32(LibTerms.state(s).latest);
    }

    /// @dev The one step that holds the caller's money for an auction: bring
    ///      `amount` of `asset` into the caller's vault ({_draw}), put it under
    ///      the bid's lien, or the auction's collateral lien where `bidId` is
    ///      zero (bid ids start at 1), and state where it came from.
    function _hold(uint256 auctionId, uint256 bidId, address asset, uint256 amount) private {
        (uint256 fromVault, uint256 fromWallet) = _draw(msg.sender, asset, amount);
        if (bidId == 0) LibEncumbrance.lienAuctionCollateral(auctionId, amount);
        else LibEncumbrance.lienAuctionBid(bidId, amount);
        emit AuctionFundsHeld(auctionId, bidId, msg.sender, asset, fromVault, fromWallet);
    }

    /// @dev Bring `amount` of `asset` into `owner`'s vault as free balance for
    ///      the hold that follows: what the owner may spend at once from the
    ///      vault first (the depository ledger and a protected account's Ready
    ///      balance drawn for it, as an instant borrow draws its collateral),
    ///      then a measured deposit of the rest from the owner's wallet.
    ///      Every caller asks `RateAuctionSettleFacet.requireMayFundAuction`
    ///      first (open, bid and improve through the two admission rules), so
    ///      what the vault already holds is judged as a wallet pull is.
    function _draw(address owner, address asset, uint256 amount)
        private
        returns (uint256 fromVault, uint256 fromWallet)
    {
        uint256 free = LibEncumbrance.freeBalance(owner, asset, 0, LibVaipakam.trackedHolding(owner, asset, 0));
        uint256 usable = LibReadyBalance.spendableViaHost(owner, asset);
        if (usable > free) usable = free;
        fromVault = usable >= amount ? amount : usable;
        LibDepositoryLedger.debit(owner, asset, 0, fromVault);
        LibReadyBalance.spendViaHost(owner, asset, fromVault);
        fromWallet = amount - fromVault;
        if (fromWallet == 0) return (fromVault, 0);
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(VaultFactoryFacet.vaultDepositERC20.selector, owner, asset, fromWallet),
            IVaipakamErrors.VaultDepositFailed.selector
        );
    }

    function _inRange(bytes32 name, uint256 value, uint256 min, uint256 max) private pure {
        if (value < min || value > max) revert IVaipakamErrors.ParameterOutOfRange(name, value, min, max);
    }
}
