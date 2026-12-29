// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibFeeLevels} from "../libraries/LibFeeLevels.sol";
import {LibSettingsVersion} from "../libraries/LibSettingsVersion.sol";
import {LibVaultLedger} from "../libraries/LibVaultLedger.sol";
import {LibBasketSlot} from "../libraries/LibBasketSlot.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibAdvance} from "../libraries/LibAdvance.sol";
import {LibAdvancePayAuth} from "../libraries/LibAdvancePayAuth.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {SaleExitVerdictFacet} from "./SaleExitVerdictFacet.sol";
import {MarketLedgerFacet} from "./MarketLedgerFacet.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {LibLendingBalance} from "../libraries/LibLendingBalance.sol";
import {LenderAdvanceRuleFacet} from "./LenderAdvanceRuleFacet.sol";

/**
 * @title  LenderAdvanceFacet
 * @author Vaipakam Developer Team
 * @notice #3760 — "Borrow against it": an Auto-lend slot advances cash to the
 *         holder of a lender position, and the loan itself repays it
 *         (LenderCashOutDesign §5 – §6). The advance is owed by the POSITION,
 *         not by the person: everything the loan pays its lender side goes to
 *         the advance's interest, then the advance, then the holder
 *         (`LenderSideFacet`, reached through `LibLenderSide`). There is no
 *         date for the holder to meet, no health factor and no liquidation of
 *         the holder, and the token never leaves them. It is not a pledge:
 *         the position token is never collateral (#3667 Part A stands).
 *
 *         This facet holds the slot owner's consent ({setAdvanceSlot}), the
 *         feature's switch ({setAdvancesEnabled}, off at deploy) and the
 *         opening step ({takeAdvance}). The one admission rule and its reads
 *         are `LenderAdvanceRuleFacet`'s. Repayment by the holder, the order of
 *         payment and the payment to the slot owner are `LenderSideFacet`'s.
 *
 * @dev    One rule for the read and the entry: {takeAdvance} asks
 *         `LenderAdvanceRuleFacet.requireAdvanceOpen`, which runs the
 *         classifier `previewAdvance` reports and raises the first refusal as
 *         the error the read names. The errors are declared here.
 *
 *         Opening, in order: the lender position is consolidated into its
 *         holder's vault (so the money that will repay the advance arrives
 *         where the holder is), the slot owner's lending balance is drawn by the
 *         amount, the initiation fee of a loan of that amount for the time to
 *         the loan's due date goes from the slot owner's vault to the
 *         treasury, and the rest moves to the holder's vault as free balance
 *         under the `AdvanceToHolder` vault class. The amount the record names
 *         as owed is the whole amount, as a borrower owes the whole principal
 *         of a loan whose fee was taken from it.
 */
contract LenderAdvanceFacet is DiamondReentrancyGuard, DiamondPausable, DiamondAccessControl {
    /// @notice The largest share of a loan's outstanding principal any slot
    ///         may advance, interest to the grace end included (§6.1).
    uint16 public constant ADVANCE_MAX_SHARE_BPS = LibAdvance.MAX_SHARE_BPS;
    /// @notice The share a slot advances when its owner names none.
    uint16 public constant ADVANCE_DEFAULT_SHARE_BPS = LibAdvance.DEFAULT_SHARE_BPS;

    /// @notice What an advance would be, for one slot and amount.
    /// @param refusals     Every refusal, in the order {takeAdvance} meets them.
    /// @param amount       The amount (the slot's largest when 0 was asked).
    /// @param rateBps      The slot's rate, fixed for the advance.
    /// @param fee          The initiation fee taken from the advance.
    /// @param received     What would reach the holder's vault.
    /// @param interestToGraceEnd Interest on the whole amount to the loan's
    ///                     grace end: the most the loan's lateness can cost.
    /// @param slotCeiling  The largest amount this slot advances on this loan
    ///                     now: its share of the outstanding principal, less
    ///                     interest to the grace end, within its room.
    struct AdvancePreview {
        SaleExitVerdictFacet.SaleRefusal[] refusals;
        uint256 amount;
        uint256 rateBps;
        uint256 fee;
        uint256 received;
        uint256 interestToGraceEnd;
        uint256 slotCeiling;
    }

    /// @notice The slot owner set the slot's consent to advance on loans.
    event AdvanceSlotSet(
        address indexed owner,
        address indexed lendingAsset,
        address indexed collateralAsset,
        uint8 slot,
        bool consent,
        uint16 maxShareBps
    );
    /// @notice The advance feature's switch moved.
    event AdvancesEnabledSet(bool enabled);
    /// @notice An advance opened on `loanId`'s lender position.
    /// @param amount   What the position owes (the whole advance).
    /// @param fee      The initiation fee taken from it, to the treasury.
    /// @param received What reached the holder's vault, measured.
    /// @param waitingSince Since when the lent money had waited (#4163's rule:
    ///        the later of the lending balance's time and the slot's terms).
    event AdvanceTaken(
        uint256 indexed loanId,
        address indexed holder,
        address indexed slotOwner,
        uint8 slot,
        address asset,
        uint256 amount,
        uint256 rateBps,
        uint256 fee,
        uint256 received,
        uint64 waitingSince
    );

    /// @notice New advances are switched off on this deployment.
    error AdvancesDisabled();
    /// @notice Both assets must be ERC-20 and in the first level (PRC-661), and differ.
    error AdvancePairNotEligible(address lendingAsset, address collateralAsset);
    /// @notice The loan's interest must be owed by time.
    error AdvanceNeedsInterestByTime(uint256 loanId);
    /// @notice The loan is past its due date.
    error AdvanceLoanPastDue(uint256 loanId, uint256 maturity);
    /// @notice Something is held unclaimed for the position: claim it first.
    error AdvanceHeldUnclaimed(uint256 loanId, uint256 held);
    /// @notice A seller claim of an earlier sale is open on the loan.
    error AdvanceSellerClaimOpen(uint256 loanId, uint256 claims);
    /// @notice The loan's due date is not firm: the lender's extension
    ///         consent is on. Switch it off first.
    error AdvanceNeedsFirmDueDate(uint256 loanId);
    /// @notice The price source of one of the loan's assets has not answered
    ///         since `recordedAt`, and the price guard keeps a record of it. No
    ///         advance is given on the loan while that record stands.
    error AdvancePriceSourceSilent(uint256 loanId, address asset, uint64 recordedAt);
    /// @notice The amount is above what the rules allow.
    error AdvanceAboveCeiling(uint256 amount, uint256 ceiling);
    /// @notice No amount, or an amount below the slot's smallest fill.
    error AdvanceBelowSlotMinimum(uint256 amount, uint256 minimum);
    /// @notice The slot has not consented to advance on loans, or its consent
    ///         has not stood the minimum age.
    error AdvanceSlotNoConsent(address slotOwner, uint8 slot);
    /// @notice The loan's grace period ends after the slot's lend-until time.
    error AdvancePastLendUntil(uint256 graceEnd, uint256 lendUntil);
    /// @notice The loan's due date is later than the slot's longest term from now.
    error AdvanceTermPastSlot(uint256 maturity, uint256 latestMaturity);
    /// @notice The loan's LTV now is above the slot's own limit.
    error AdvanceLtvAboveSlot(uint256 ltvBps, uint256 maxInitLtvBps);
    /// @notice The slot's owner is the loan's borrower or the holder.
    error AdvanceSameParty(address slotOwner);
    /// @notice The slot's rate is above the holder's highest accepted rate.
    error AdvanceRateAboveMax(uint256 rateBps, uint256 maxRateBps);
    /// @notice The slot's rate cannot be carried by an advance.
    error AdvanceRateOutOfRange(uint256 rateBps);
    /// @notice The slot's exposure would be exceeded.
    error AdvanceExposureExceeded(uint256 livePrincipal, uint256 amount, uint256 maxExposure);
    /// @notice The slot owner's lending balance in the asset is short of the amount.
    error AdvanceCapitalShort(uint256 capital, uint256 amount);
    /// @notice What reached the holder's vault is below their stated least.
    error AdvanceReceivedBelowLeast(uint256 received, uint256 least);
    /// @notice A consent share outside 1 – 8,500 bps.
    error AdvanceShareOutOfRange(uint16 shareBps);
    /// @notice The slot is not an active Auto-lend slot.
    error AdvanceSlotInactive();

    // ─── Settings ─────────────────────────────────────────────────────────

    /// @notice Switch new advances on or off. An open advance runs to its end
    ///         either way. Off at deploy.
    function setAdvancesEnabled(bool enabled) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.storageSlot().advancesEnabled = enabled;
        emit AdvancesEnabledSet(enabled);
    }

    /// @notice Whether new advances are on.
    function advancesEnabled() external view returns (bool) {
        return LibVaipakam.storageSlot().advancesEnabled;
    }

    /**
     * @notice The caller's consent for one of their Auto-lend slots to
     *         advance on loans, with the largest share of a loan's
     *         outstanding principal it advances (0 = the default 70%; never
     *         above 85%). Setting the slot's terms again clears it.
     * @dev    The slot's other settings apply as they do to a loan: its
     *         lowest rate (the advance's rate), smallest fill, exposure and
     *         lend-until time. A consent stands the same minimum age as the
     *         slot's terms before an advance draws on it.
     */
    function setAdvanceSlot(
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        bool consent,
        uint16 maxShareBps
    ) external nonReentrant whenNotPaused {
        LibBasketSlot.requirePairKey(collateralAsset);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (consent) {
            LibTerms.requireSettingForOpening(msg.sender, true);
            LibProtectedAccount.requireCanOpen(msg.sender);
            if (!s.lenderIntent[msg.sender][lendingAsset][collateralAsset][slot].active) {
                revert AdvanceSlotInactive();
            }
            if (maxShareBps == 0) maxShareBps = ADVANCE_DEFAULT_SHARE_BPS;
            if (maxShareBps > ADVANCE_MAX_SHARE_BPS) revert AdvanceShareOutOfRange(maxShareBps);
        } else {
            maxShareBps = 0;
        }
        s.advanceSlot[msg.sender][lendingAsset][collateralAsset][slot] =
            LibVaipakam.AdvanceSlot({consent: consent, maxShareBps: maxShareBps, setAt: uint64(block.timestamp)});
        emit AdvanceSlotSet(msg.sender, lendingAsset, collateralAsset, slot, consent, maxShareBps);
    }

    /// @notice A slot's consent to advance on loans.
    function getAdvanceSlot(address owner, address lendingAsset, address collateralAsset, uint8 slot)
        external
        view
        returns (LibVaipakam.AdvanceSlot memory)
    {
        return LibVaipakam.storageSlot().advanceSlot[owner][lendingAsset][collateralAsset][slot];
    }

    // ─── Opening ──────────────────────────────────────────────────────────

    /**
     * @notice Take an advance of `amount` against lender position `tokenId`
     *         from `slotOwner`'s Auto-lend slot `slot`.
     * @param  tokenId     The lender position token; the caller must hold it.
     * @param  slotOwner   The slot's owner.
     * @param  slot        The slot index (keyed by the loan's two assets).
     * @param  amount      What the position will owe (fee taken from it).
     * @param  maxRateBps  The highest rate the holder accepts.
     * @param  minReceived The least that must reach the holder's vault.
     * @param  validUntil  The transaction deadline.
     * @return received    What reached the holder's vault, measured.
     */
    function takeAdvance(
        uint256 tokenId,
        address slotOwner,
        uint8 slot,
        uint256 amount,
        uint256 maxRateBps,
        uint256 minReceived,
        uint64 validUntil
    ) external nonReentrant whenNotPaused returns (uint256 received) {
        LibTiming.requireDeadline(validUntil);
        LibSettingsVersion.requireNamed(msg.sender); // VLT-752: paid into its vault
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 loanId = LibPositionNFT._storage().loanIds[tokenId];
        // The position's money must arrive where its holder is: move it there
        // first (a no-op when it already is).
        LibFacet.crossFacetCall(
            abi.encodeCall(ConsolidationFacet.eagerConsolidateToHolder, (loanId, true)),
            IVaipakamErrors.CrossFacetCallFailed.selector
        );
        AdvancePreview memory p = LenderAdvanceRuleFacet(address(this)).requireAdvanceOpen(
            tokenId, msg.sender, slotOwner, slot, amount, maxRateBps
        );
        received = _open(s, loanId, slotOwner, slot, p);
        if (received < minReceived) revert AdvanceReceivedBelowLeast(received, minReceived);
    }

    // ─── Internals ────────────────────────────────────────────────────────

    /// @dev Open the advance: draw the slot's capital, pay the fee, move the
    ///      rest to the holder's vault, write the record, move the slot's
    ///      live principal.
    function _open(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address slotOwner,
        uint8 slot,
        AdvancePreview memory p
    ) private returns (uint256 received) {
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address lend = loan.principalAsset;
        address coll = LibLoanCollateral.asset(loan);
        address holder = LibPositionNFT.ownerOf(loan.lenderTokenId);
        // The position's money arrives in `loan.lender`'s vault, so that is
        // where the advance is repaid from; consolidation above made it the
        // holder's.
        if (loan.lender != holder) revert IVaipakamErrors.NotNFTOwner();

        // The record first: the position is locked from here on.
        LibVaipakam.Advance storage a = s.advances[loanId];
        // A closed earlier advance on this loan: keep its figures readable
        // before the record starts again ({LibVaipakam.AdvancePast}).
        if (a.openedAt != 0) {
            LibVaipakam.AdvancePast storage past = s.advancePast[loanId];
            past.count += 1;
            past.advanced += a.advanced;
            past.interestPaid += a.interestPaid;
            past.shortfall += a.shortfall;
        }
        delete s.advances[loanId];
        a.slotOwner = slotOwner;
        a.collateralAsset = coll;
        a.slot = slot;
        a.open = true;
        a.rateBps = uint16(p.rateBps);
        a.treasuryFeeBps = uint16(LibFeeLevels.interestShareBps());
        a.openedAt = uint64(block.timestamp);
        a.accruedAt = uint64(block.timestamp);
        a.advanced = p.amount;
        a.principalOwed = p.amount;
        a.setAsideAsset = lend;
        a.custody = holder;

        // The slot owner's lending balance in the asset (#3811): the lien
        // comes off by the whole amount, the fee goes to the treasury from the
        // owner's vault, the rest to the holder's vault as free balance.
        LibEncumbrance.unlienLendingBalance(slotOwner, lend, p.amount);
        // #3396 — a fee the treasury refuses stays in the slot owner's vault
        // under a lien for the treasury; `feePaid` is then 0.
        uint256 feePaid = p.fee == 0 ? 0 : LibFacet.treasuryShareOrPark(1, slotOwner, loanId, lend, p.fee, LibFeeFloor.initiation());
        uint256 send = p.amount - p.fee;
        LibAdvancePayAuth.authorize(loanId, LibAdvancePayAuth.TO_HOLDER, send);
        received = LibVaultOutflow.toAdvanceHolder(slotOwner, lend, send, loanId, loan.lenderTokenId);
        LibAdvancePayAuth.clear(loanId, LibAdvancePayAuth.TO_HOLDER);
        // #3379 B3 part 2c-3b — principal back to the holder outside a
        // renewal: the funding vault stops counting it as renewable.
        LibVaultLedger.lienAdvance(holder, lend, loanId, p.amount, true);

        // The advance counts toward the slot's exposure until repaid.
        LibFacet.crossFacetCall(
            abi.encodeCall(MarketLedgerFacet.onSlotAdvance, (loanId, slotOwner, lend, coll, slot, 0, p.amount)),
            IVaipakamErrors.CrossFacetCallFailed.selector
        );
        emit AdvanceTaken(
            loanId, holder, slotOwner, slot, lend, p.amount, p.rateBps, feePaid, received,
            LibLendingBalance.fillWaitingSince(slotOwner, lend, coll, slot)
        );
    }
}
