// src/facets/LoanChangeFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {AutoLifecycleSettingsFacet} from "./AutoLifecycleSettingsFacet.sol";
import {LibLiveOrder} from "../libraries/LibLiveOrder.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibGraceSchedule} from "../libraries/LibGraceSchedule.sol";
import {LibAutoExtend} from "../libraries/LibAutoExtend.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibHolderStepGuard} from "../libraries/LibHolderStepGuard.sol";
import {LibInitiationFee} from "../libraries/LibInitiationFee.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibLoanConsent} from "../libraries/LibLoanConsent.sol";
import {LibLoanTerms} from "../libraries/LibLoanTerms.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibVPFIDiscount} from "../libraries/LibVPFIDiscount.sol";
import {LibVaultCommitment} from "../libraries/LibVaultCommitment.sol";
import {LibVaultCommitmentTypes as T} from "../vault/LibVaultCommitmentTypes.sol";
import {LibVaultLienTypes as LT} from "../vault/LibVaultLienTypes.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {LoanTermsFacet} from "./LoanTermsFacet.sol";
import {RateLinkFacet} from "./RateLinkFacet.sol";

/**
 * @title  LoanChangeFacet
 * @author Vaipakam Developer Team
 * @notice #4192 — the borrower and the lender of an open loan agree on a new
 *         interest rate, a later due date, or both, without closing the loan.
 *
 *         Each side records its agreement ({agreeLoanChange}). When the other
 *         side's agreement to the same terms already counts and this one need
 *         not wait, the same call makes the change; otherwise either side
 *         completes it with {runLoanChange} once both count. An agreement is
 *         taken back with {withdrawLoanChange}, and ends by itself as
 *         {LibLoanConsent} states.
 *
 *         What the change does, and the funds it moves, is
 *         `LoanTermsFacet.changeTerms`, the one host every change of a loan's
 *         terms goes through: the borrower's side pays the interest and any
 *         late fee to this moment, and the opening fee for the days added,
 *         from its vault. Its own agreement caps the total.
 * @dev    The due date moves later only, by whole days, and the loan keeps its
 *         start. Both sides prove their agreement to their own vault as they
 *         prove every other commitment (`VaultCommitments`), with a kind that
 *         sets nothing aside.
 */
contract LoanChangeFacet is DiamondReentrancyGuard, DiamondPausable {
    /// @notice The new terms, the same for both sides.
    /// @param rateBps   The rate from the change on.
    /// @param addedDays Whole days the due date moves later; 0 = it stays.
    /// @param loanMark  The loan's two position tokens as they stand
    ///                  ({getLoanChange}): an agreement is about this loan as
    ///                  it is now, and no other state of it.
    struct LoanChangeTerms {
        uint256 rateBps;
        uint256 addedDays;
        bytes32 loanMark;
    }

    /// @notice What one side adds to the terms for itself.
    /// @param until       The last moment the agreement counts, at most 14
    ///                    days on.
    /// @param maxPayment  The borrower's side: the most that may leave its
    ///                    vault at the change, every part included. The
    ///                    lender's side pays nothing and states 0.
    /// @param rateFarFromAverageAcknowledged This side confirmed a rate outside
    ///                    the warning band around the average.
    struct LoanChangeLimits {
        uint64 until;
        uint256 maxPayment;
        bool rateFarFromAverageAcknowledged;
    }

    /// @notice What a change to these terms would be now.
    /// @param interest        Interest to this moment, paid at the change.
    /// @param lateFee         The late fee to this moment, 0 when on time.
    /// @param extensionFee    The opening fee for the days added.
    /// @param lenderShare     What of the interest and late fee goes to the
    ///                        lender's side, at the yield fee without any
    ///                        discount: a discount only raises it.
    /// @param earlierSellersShare The part of `lenderShare` that goes to
    ///                        earlier holders who sold the position with
    ///                        interest unpaid. The holder gets the rest.
    /// @param owedAtDueBefore Everything owed at the due date on the terms as
    ///                        they stand. Past the due date, everything owed
    ///                        now.
    /// @param owedAtDueAfter  Everything owed at the new due date, after the
    ///                        change was paid for. 0 where that date is not
    ///                        ahead: such a change is refused.
    /// @param reserveForIt    What the borrower's reserve can pay of it, at any
    ///                        time.
    /// @param freeForIt       What the borrower's other free vault balance can
    ///                        pay after the reserve, once `freeOpensAt` passed.
    /// @param freeOpensAt     When that balance may pay: 0 = now, the largest
    ///                        number = not while the account is locked.
    /// @param refusal         The refusal the change would meet (empty = none).
    struct LoanChangePreview {
        uint256 interest;
        uint256 lateFee;
        uint256 extensionFee;
        uint256 lenderShare;
        uint256 earlierSellersShare;
        uint256 owedAtDueBefore;
        uint256 owedAtDueAfter;
        uint256 reserveForIt;
        uint256 freeForIt;
        uint256 freeOpensAt;
        uint256 maturityBefore;
        uint256 maturityAfter;
        uint256 graceEndBefore;
        uint256 graceEndAfter;
        uint8 rateWarnings;
        uint64 borrowerWait;
        uint64 lenderWait;
        bytes refusal;
    }

    /// @notice One side agreed to new terms for the loan.
    /// @param lenderSide True for the lender's side, false for the borrower's.
    /// @param by         The wallet that manages that side's position.
    /// @param countsFrom When the agreement starts to count: now, or after the
    ///                   account's own delay.
    /// @custom:event-category state-change/loan-mutation
    event LoanChangeAgreed(
        uint256 indexed loanId,
        bool indexed lenderSide,
        address indexed by,
        uint256 rateBps,
        uint256 addedDays,
        uint256 maxPayment,
        uint64 countsFrom,
        uint64 until
    );
    /// @notice One side took its agreement back.
    /// @custom:event-category state-change/loan-mutation
    event LoanChangeWithdrawn(uint256 indexed loanId, bool indexed lenderSide, address indexed by);

    /// @notice Only the wallet that manages that side's position may do this.
    error NotLoanChangeSide(uint256 loanId, address caller);
    /// @notice The terms name neither another rate nor an added day.
    error LoanChangeNothing(uint256 loanId);
    /// @notice The rate is above the highest a new loan may open at.
    error LoanChangeRateTooHigh(uint256 rateBps, uint256 maxRateBps);
    /// @notice The time left after the change is longer than a new loan's
    ///         longest term.
    error LoanChangeTermTooLong(uint256 daysLeft, uint256 maxDays);
    /// @notice The change would end the loan's grace period sooner.
    error LoanChangeShortensGrace(uint256 newGraceEnd, uint256 graceEnd);
    /// @notice The loan is no longer as these terms name it.
    error LoanChangeLoanMoved(uint256 loanId, bytes32 named, bytes32 current);
    /// @notice The agreement's last moment is past, further off than an
    ///         agreement may stand, or before the agreement would count.
    error LoanChangeUntilRefused(uint64 until, uint256 earliest, uint256 latest);
    /// @notice Something of the loan's own stands in the way: end it first.
    /// @param offerId The offset request, or the sale listing of the lender's
    ///                position.
    error LoanChangeBlockedByOffer(uint256 loanId, uint256 offerId);
    /// @notice That side has no agreement that counts now.
    error LoanChangeNotAgreed(uint256 loanId, bool lenderSide, LibLoanConsent.Standing standing);
    /// @notice The two sides agreed to different terms.
    error LoanChangeTermsDiffer(uint256 loanId);
    /// @notice The change would take more from the borrower's vault than its
    ///         side agreed to.
    error LoanChangeAboveCeiling(uint256 payment, uint256 maxPayment);
    /// @notice That side has no agreement to take back.
    error LoanChangeNoneToWithdraw(uint256 loanId, bool lenderSide);

    // ─── The two sides' steps ────────────────────────────────────────

    /**
     * @notice Agree to new terms for `loanId` as one of its two sides. Replaces
     *         that side's earlier agreement. Makes the change in the same call
     *         when the other side's agreement to the same terms counts and this
     *         one need not wait.
     * @param  loanId     The loan.
     * @param  lenderSide The side the caller acts for.
     * @param  terms      The new terms.
     * @param  limits     What this side adds for itself.
     * @param  proof      This side's proof to its own vault.
     * @return changed    Whether the loan has the new terms now.
     */
    function agreeLoanChange(
        uint256 loanId,
        bool lenderSide,
        LoanChangeTerms calldata terms,
        LoanChangeLimits calldata limits,
        T.VaultProof calldata proof
    ) external nonReentrant whenNotPaused returns (bool changed) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        (address borrowerHolder, address lenderHolder) = _requireAllowed(s, loan, loanId, terms, msg.sender);
        address holder = lenderSide ? lenderHolder : borrowerHolder;
        if (LibProtectedAccount.manager(holder) != msg.sender) revert NotLoanChangeSide(loanId, msg.sender);
        _requireMayAgree(holder);
        _checkRate(loan, terms, limits.rateFarFromAverageAcknowledged);

        uint64 countsFrom = uint64(block.timestamp) + _waitOf(loan, holder, lenderSide, terms);
        if (limits.until < countsFrom || limits.until > block.timestamp + LibLoanConsent.MAX_STANDING) {
            revert LoanChangeUntilRefused(limits.until, countsFrom, block.timestamp + LibLoanConsent.MAX_STANDING);
        }
        // The owner proves these exact terms to its own vault, which sets
        // nothing aside for them.
        LibVaultCommitment.open(
            holder,
            T.KIND_LOAN_CHANGE,
            abi.encode(
                proof.nonce,
                proof.deadline,
                address(0),
                uint256(0),
                uint256(0),
                loanId,
                lenderSide,
                terms.rateBps,
                terms.addedDays,
                terms.loanMark,
                limits.until,
                limits.maxPayment,
                limits.rateFarFromAverageAcknowledged
            ),
            LT.NONE,
            0,
            proof
        );
        LibVaipakam.LoanConsent storage c = s.loanConsents[loanId][lenderSide];
        c.rateBps = uint32(terms.rateBps);
        c.addedDays = uint32(terms.addedDays);
        c.until = limits.until;
        c.countsFrom = countsFrom;
        c.rateFarFromAverageAcknowledged = limits.rateFarFromAverageAcknowledged;
        c.maxPayment = limits.maxPayment;
        c.loanMark = terms.loanMark;
        c.accountMark = LibLoanConsent.accountMark(holder);
        emit LoanChangeAgreed(
            loanId,
            lenderSide,
            msg.sender,
            terms.rateBps,
            terms.addedDays,
            limits.maxPayment,
            countsFrom,
            limits.until
        );

        if (countsFrom > block.timestamp) return false;
        LibVaipakam.LoanConsent storage other = s.loanConsents[loanId][!lenderSide];
        if (
            LibLoanConsent.standing(other, loan, lenderSide ? borrowerHolder : lenderHolder)
                != LibLoanConsent.Standing.Counts || !_sameTerms(c, other)
        ) return false;
        _change(s, loan, loanId, borrowerHolder, lenderHolder);
        return true;
    }

    /**
     * @notice Complete a change both sides agreed to, once both agreements
     *         count. Only one of the two sides.
     */
    function runLoanChange(uint256 loanId) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibVaipakam.LoanConsent storage b = s.loanConsents[loanId][false];
        LibVaipakam.LoanConsent storage l = s.loanConsents[loanId][true];
        LoanChangeTerms memory terms = LoanChangeTerms(b.rateBps, b.addedDays, b.loanMark);
        _requireCounts(loan, loanId, b, loan.borrowerTokenId, false);
        _requireCounts(loan, loanId, l, loan.lenderTokenId, true);
        if (!_sameTerms(b, l)) revert LoanChangeTermsDiffer(loanId);
        (address borrowerHolder, address lenderHolder) = _requireAllowed(s, loan, loanId, terms, msg.sender);
        if (
            LibProtectedAccount.manager(borrowerHolder) != msg.sender
                && LibProtectedAccount.manager(lenderHolder) != msg.sender
        ) revert NotLoanChangeSide(loanId, msg.sender);
        _requireMayAgree(borrowerHolder);
        _requireMayAgree(lenderHolder);
        _change(s, loan, loanId, borrowerHolder, lenderHolder);
    }

    /**
     * @notice Take one side's agreement back. Moves nothing, asks for no Terms,
     *         and stays open while the network is closing or paused.
     */
    function withdrawLoanChange(uint256 loanId, bool lenderSide) external nonReentrant {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (s.loanConsents[loanId][lenderSide].until == 0) revert LoanChangeNoneToWithdraw(loanId, lenderSide);
        address holder = LibPositionNFT.ownerOf(lenderSide ? loan.lenderTokenId : loan.borrowerTokenId);
        if (LibProtectedAccount.manager(holder) != msg.sender) revert NotLoanChangeSide(loanId, msg.sender);
        delete s.loanConsents[loanId][lenderSide];
        emit LoanChangeWithdrawn(loanId, lenderSide, msg.sender);
    }

    // ─── Reads ───────────────────────────────────────────────────────

    /**
     * @notice Both sides' agreements for `loanId`, and where each stands.
     * @return borrowerSide     The borrower's side's agreement.
     * @return borrowerStanding Whether it counts, waits or has ended.
     * @return lenderSide       The lender's side's agreement.
     * @return lenderStanding   Whether it counts, waits or has ended.
     * @return loanMark         The mark new terms for this loan name now.
     */
    function getLoanChange(uint256 loanId)
        external
        view
        returns (
            LibVaipakam.LoanConsent memory borrowerSide,
            LibLoanConsent.Standing borrowerStanding,
            LibVaipakam.LoanConsent memory lenderSide,
            LibLoanConsent.Standing lenderStanding,
            bytes32 loanMark
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        borrowerSide = s.loanConsents[loanId][false];
        lenderSide = s.loanConsents[loanId][true];
        borrowerStanding = LibLoanConsent.standing(
            s.loanConsents[loanId][false], loan, LibPositionNFT.holderOrZero(loan.borrowerTokenId)
        );
        lenderStanding = LibLoanConsent.standing(
            s.loanConsents[loanId][true], loan, LibPositionNFT.holderOrZero(loan.lenderTokenId)
        );
        loanMark = LibLoanConsent.loanMark(loan);
    }

    /**
     * @notice What changing `loanId` to `rateBps` and `addedDays` would be now:
     *         every part the borrower's side would pay, the dates before and
     *         after, what the lender's side receives, what is owed at the due
     *         date before and after, the rate warnings, how long each side's agreement would
     *         wait, and the refusal the change would meet (empty = none). The
     *         global pause, the balance of the borrower's vault and a side's own
     *         ceiling are not reported here. For a loan that is not open, a
     *         rental, or more days than a loan may ever have, only the
     *         refusal is stated.
     */
    function previewLoanChange(uint256 loanId, uint256 rateBps, uint256 addedDays)
        external
        view
        returns (LoanChangePreview memory p)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LoanChangeTerms memory terms = LoanChangeTerms(rateBps, addedDays, LibLoanConsent.loanMark(loan));
        try LoanChangeFacet(address(this)).requireLoanChangeAllowed(loanId, terms, address(this)) {}
        catch (bytes memory reason) {
            p.refusal = reason;
        }
        if (
            loan.startTime == 0 || loan.status != LibVaipakam.LoanStatus.Active
                || loan.assetType != LibVaipakam.AssetType.ERC20
                || addedDays > LibVaipakam.cfgMaxOfferDurationDays()
        ) return p;
        (p.interest, p.lateFee) = LibAutoExtend.chargeAt(loanId, loan, block.timestamp);
        p.maturityBefore = LibLoanClock.maturity(loan);
        p.graceEndBefore = LibLoanClock.graceEnd(loan);
        p.maturityAfter = p.maturityBefore + addedDays * LibVaipakam.ONE_DAY;
        p.graceEndAfter = _graceEndAfter(loan, addedDays);
        {
            uint256 paid = p.interest + p.lateFee;
            (, p.lenderShare) = LibEntitlement.splitTreasury(loan, paid);
            (, p.earlierSellersShare) =
                LibEntitlement.splitTreasury(loan, LibInterestLedger.sellersPart(s, loanId, paid));
            p.owedAtDueBefore = loan.principal
                + (
                    p.maturityBefore < block.timestamp
                        ? paid
                        : LibEntitlement.settlementInterestNet(loan, p.maturityBefore)
                );
        }
        if (p.maturityAfter > block.timestamp) {
            p.owedAtDueAfter = loan.principal + _interestToDueAfter(loan, rateBps, p.maturityAfter);
        }
        address borrowerHolder = LibPositionNFT.holderOrZero(loan.borrowerTokenId);
        address lenderHolder = LibPositionNFT.holderOrZero(loan.lenderTokenId);
        (, p.reserveForIt, p.freeForIt,,,) =
            AutoLifecycleSettingsFacet(address(this)).getExtendFunding(loanId, borrowerHolder);
        {
            (uint8 code, uint256 opensAt) = LibHolderStepGuard.blockerViaHost(loanId, borrowerHolder);
            if (code != LibHolderStepGuard.OPEN) {
                p.freeOpensAt = code == LibHolderStepGuard.LOCKED ? type(uint256).max : opensAt;
            }
        }
        if (addedDays != 0) {
            (uint256 gross,,) = LibInitiationFee.extensionFee(loan, p.maturityAfter);
            p.extensionFee = LibVPFIDiscount.borrowerLifDiscounted(
                borrowerHolder, gross, loan.principalLiquidity == LibVaipakam.LiquidityStatus.Liquid, false
            );
        }
        (p.rateWarnings,) = RateLinkFacet(address(this)).rateWarnings(
            loan.principalAsset, _daysLeftAfter(loan, addedDays), rateBps
        );
        p.borrowerWait = _waitOf(loan, borrowerHolder, false, terms);
        p.lenderWait = _waitOf(loan, lenderHolder, true, terms);
    }

    /// @notice Revert with the refusal a change of `loanId` to `terms`, run by
    ///         `caller`, would meet from the loan, its two holders and their
    ///         accounts, or the terms themselves. What {previewLoanChange}
    ///         reports.
    function requireLoanChangeAllowed(uint256 loanId, LoanChangeTerms calldata terms, address caller) external view {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        (address borrowerHolder, address lenderHolder) = _requireAllowed(s, s.loans[loanId], loanId, terms, caller);
        _requireMayAgree(borrowerHolder);
        _requireMayAgree(lenderHolder);
    }

    // ─── The one rule and the one change ─────────────────────────────

    /// @dev A side whose account is replaced or locked, by either kind of
    ///      lock, agrees to nothing.
    function _requireMayAgree(address holder) private view {
        LibProtectedAccount.requireCanOpen(holder);
        LibProtectedAccount.requirePositionNotHeld(holder);
    }

    /// @dev Everything a change asks of the loan, its two holders and the
    ///      terms, the same when a side agrees and when the change runs.
    function _requireAllowed(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        uint256 loanId,
        LoanChangeTerms memory terms,
        address caller
    ) private view returns (address borrowerHolder, address lenderHolder) {
        LibLoanTerms.requireChangeable(loan, loanId, LibLiveOrder.OrderEnd.TermsChanged, caller);
        LibLoanTerms.requireInGrace(loan);
        uint256 offerId = s.loanToOffsetOfferId[loanId];
        if (offerId == 0) offerId = s.loanToSaleOfferId[loanId];
        if (offerId != 0) revert LoanChangeBlockedByOffer(loanId, offerId);
        (borrowerHolder, lenderHolder) = LibLoanTerms.requireHolders(s, loan, loanId, caller);

        bytes32 mark = LibLoanConsent.loanMark(loan);
        if (terms.loanMark != mark) revert LoanChangeLoanMoved(loanId, terms.loanMark, mark);
        if (terms.addedDays == 0 && terms.rateBps == loan.interestRateBps) revert LoanChangeNothing(loanId);
        if (terms.rateBps > LibVaipakam.MAX_INTEREST_BPS) {
            revert LoanChangeRateTooHigh(terms.rateBps, LibVaipakam.MAX_INTEREST_BPS);
        }
        uint256 maxDays = LibVaipakam.cfgMaxOfferDurationDays();
        // Checked first on its own, so the sums below cannot overflow.
        if (terms.addedDays > maxDays) revert LoanChangeTermTooLong(terms.addedDays, maxDays);
        if (terms.addedDays != 0) {
            uint256 daysLeft = _daysLeftAfter(loan, terms.addedDays);
            if (daysLeft > maxDays) revert LoanChangeTermTooLong(daysLeft, maxDays);
            uint256 graceEnd = LibLoanClock.graceEnd(loan);
            uint256 newGraceEnd = _graceEndAfter(loan, terms.addedDays);
            if (newGraceEnd < graceEnd) revert LoanChangeShortensGrace(newGraceEnd, graceEnd);
        }
        LibLoanTerms.requireOnTimeAt(loanId, LibLoanClock.maturity(loan) + terms.addedDays * LibVaipakam.ONE_DAY);
    }

    /// @dev The change both sides agreed to: both agreements are used up, the
    ///      rate is checked against the average once more, the one host makes
    ///      the change, and what it took is held to the borrower's ceiling.
    function _change(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        uint256 loanId,
        address borrowerHolder,
        address lenderHolder
    ) private {
        LibVaipakam.LoanConsent memory b = s.loanConsents[loanId][false];
        // Both sides confirmed a rate far from the average, or it is not far:
        // a rate that was inside the band when a side agreed and is outside it
        // now is refused.
        _checkRate(
            loan,
            LoanChangeTerms(b.rateBps, b.addedDays, b.loanMark),
            b.rateFarFromAverageAcknowledged && s.loanConsents[loanId][true].rateFarFromAverageAcknowledged
        );
        delete s.loanConsents[loanId][false];
        delete s.loanConsents[loanId][true];
        LibLoanTerms.Charged memory paid = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(
                    LoanTermsFacet.changeTerms,
                    (
                        LibLoanTerms.Change({
                            loanId: loanId,
                            caller: msg.sender,
                            borrowerHolder: borrowerHolder,
                            lenderHolder: lenderHolder,
                            rateBps: b.rateBps,
                            durationDays: loan.durationDays + b.addedDays,
                            startsNow: false,
                            maxExtensionFee: b.maxPayment,
                            byAgreement: true
                        })
                    )
                ),
                bytes4(0)
            ),
            (LibLoanTerms.Charged)
        );
        uint256 payment = paid.interest + paid.lateFee + paid.extensionFee;
        if (payment > b.maxPayment) revert LoanChangeAboveCeiling(payment, b.maxPayment);
    }

    function _requireCounts(
        LibVaipakam.Loan storage loan,
        uint256 loanId,
        LibVaipakam.LoanConsent storage c,
        uint256 tokenId,
        bool lenderSide
    ) private view {
        LibLoanConsent.Standing st = LibLoanConsent.standing(c, loan, LibPositionNFT.holderOrZero(tokenId));
        if (st != LibLoanConsent.Standing.Counts) revert LoanChangeNotAgreed(loanId, lenderSide, st);
    }

    function _sameTerms(LibVaipakam.LoanConsent storage a, LibVaipakam.LoanConsent storage b)
        private
        view
        returns (bool)
    {
        return a.rateBps == b.rateBps && a.addedDays == b.addedDays && a.loanMark == b.loanMark;
    }

    /// @dev #3713 — the average's warning band, for the days left after the
    ///      change, as a new loan at that rate is checked.
    function _checkRate(LibVaipakam.Loan storage loan, LoanChangeTerms memory terms, bool acknowledged) private view {
        if (terms.rateBps == loan.interestRateBps) return;
        RateLinkFacet(address(this)).checkRateWrite(
            loan.principalAsset, _daysLeftAfter(loan, terms.addedDays), terms.rateBps, acknowledged
        );
    }

    /// @dev Whole days left to the due date after the change, a part day as a
    ///      day; 0 when that date is not ahead.
    function _daysLeftAfter(LibVaipakam.Loan storage loan, uint256 addedDays) private view returns (uint256) {
        uint256 due = LibLoanClock.maturity(loan) + addedDays * LibVaipakam.ONE_DAY;
        if (due <= block.timestamp) return 0;
        return (due - block.timestamp + LibVaipakam.ONE_DAY - 1) / LibVaipakam.ONE_DAY;
    }

    /// @dev The grace end after the change: the grace the loan's own schedule
    ///      gives the longer term.
    function _graceEndAfter(LibVaipakam.Loan storage loan, uint256 addedDays) private view returns (uint256) {
        return LibLoanClock.outageMoved(
            LibLoanClock.maturity(loan) + addedDays * LibVaipakam.ONE_DAY
                + LibGraceSchedule.period(loan.durationDays + addedDays, loan.graceSchedule)
        );
    }

    /// @dev The interest from the change to the new due date, less what the
    ///      borrower had already paid ahead ({LibInterestLedger.restartAccrual}).
    function _interestToDueAfter(LibVaipakam.Loan storage loan, uint256 rateBps, uint256 due)
        private
        view
        returns (uint256)
    {
        uint256 gross = LibEntitlement.proRataInterestSeconds(loan.principal, rateBps, due - block.timestamp);
        (, uint256 carried) = LibEntitlement.splitSettledInterest(loan, LibAutoExtend.grossAt(loan, block.timestamp));
        return gross > carried ? gross - carried : 0;
    }

    /// @dev How long a side's agreement waits before it counts: a protected
    ///      account's own delay for terms worse for its side, else nothing.
    ///      Worse for the borrower: a higher rate, or a later date on a loan
    ///      with a full-term interest minimum. Worse for the lender: a lower
    ///      rate, or a later date. One worse part makes the whole worse.
    function _waitOf(
        LibVaipakam.Loan storage loan,
        address holder,
        bool lenderSide,
        LoanChangeTerms memory terms
    ) private view returns (uint64) {
        uint256 rate = loan.interestRateBps;
        bool worse = lenderSide
            ? terms.rateBps < rate || terms.addedDays != 0
            : terms.rateBps > rate || (terms.addedDays != 0 && loan.useFullTermInterest);
        if (!worse) return 0;
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(holder);
        return LibProtectedAccount.governs(c) ? c.delay : 0;
    }
}
