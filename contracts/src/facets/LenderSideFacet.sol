// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibVaultLedger} from "../libraries/LibVaultLedger.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibAdvancePayAuth} from "../libraries/LibAdvancePayAuth.sol";
import {LibAdvance} from "../libraries/LibAdvance.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {LibReadyBalance} from "../libraries/LibReadyBalance.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {LibPriceGuard} from "../libraries/LibPriceGuard.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {ILenderSideHost} from "../interfaces/ILenderSideHost.sol";
import {MarketLedgerFacet} from "./MarketLedgerFacet.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibGasRefusal} from "../libraries/LibGasRefusal.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {SellerClaimFacet} from "./SellerClaimFacet.sol";

/**
 * @title  LenderSideFacet
 * @author Vaipakam Developer Team
 * @notice #3760 — the one order of payment for a lender position that carries
 *         an advance (LenderCashOutDesign §6.4 – §6.6), and the step that pays
 *         what the advance was given to its slot owner.
 *
 *         While an advance is open on a loan, everything that arrives for the
 *         loan's lender side — interest, a part repayment, an early-close
 *         top-up, a matched liquidation's proceeds, the final repayment, a
 *         refinance payoff, a default or liquidation's proceeds — pays, in
 *         this order:
 *           1. the advance's interest, by time on what is still owed;
 *           2. the advance;
 *           3. the holder (what the store keeps).
 *         Booking happens at ARRIVAL, in the step that adds to the store
 *         (`LibLenderSide`), so interest stops on each amount the moment it
 *         arrives: an on-time payment by the borrower costs the holder
 *         nothing more, whether or not anyone acts afterwards. What the
 *         advance took is SET ASIDE in the same vault under the advance's own
 *         lien, where neither the holder nor a roll can take it.
 *
 *         The loan's end closes the advance: what its lender side received
 *         pays the advance first, and anything still owed is stated as the
 *         advance's SHORTFALL (the slot owner's loss; nothing is owed by the
 *         holder). A fallback that ends in kind is split after its one retry:
 *         the advance takes collateral worth what it is owed at the rate the
 *         fallback itself used (all of the lender slice where it had no
 *         price); the holder is given no time to choose.
 *
 *         {payAdvance} moves what is set aside into the slot owner's vault,
 *         less the treasury's cut of the interest in it. Anyone may call it
 *         (a keeper pass backs it); the holder's own claims run it too. Its
 *         timing changes nothing for the holder. It is its own kind of vault
 *         movement (`AdvanceRepayment`), so the holder's protection delay
 *         does not hold it, and a flagged holder does not stop it; a flagged
 *         slot owner's money stays set aside for them.
 *
 * @dev    The booking entries are `address(this)`-gated and NEVER revert for a
 *         figure: they run inside the borrower's repayment, default and
 *         liquidation routes, and an advance must never stand in the way of a
 *         borrower repaying. Every subtraction saturates. They carry no
 *         `nonReentrant` of their own: every caller already holds the Diamond
 *         guard.
 *
 *         An open advance and an open seller claim never stand on one loan:
 *         the advance is refused while one is open, and the lock stops every
 *         sale that would open one. Should both ever meet, the seller-claim
 *         host has already paid its part of the interest before the store was
 *         credited, so the existing order (sellers, then the advance's
 *         interest, then the advance, then the holder) holds without a revert.
 */
contract LenderSideFacet is DiamondReentrancyGuard, DiamondPausable, ILenderSideHost {
    /// @notice Money that arrived for `loanId`'s lender position paid
    ///         `interestPart` of the advance's interest and `principalPart` of
    ///         the advance, and was set aside for the slot owner. What is still
    ///         owed after it is stated.
    event AdvancePaidFromPosition(
        uint256 indexed loanId,
        address indexed asset,
        uint256 interestPart,
        uint256 principalPart,
        uint256 principalStillOwed,
        uint256 interestStillOwed
    );

    /// @notice The advance on `loanId` closed. `shortfall` is what the loan's
    ///         end left unpaid (0 when paid in full): the slot owner's loss,
    ///         owed by no one.
    event AdvanceClosed(uint256 indexed loanId, address indexed slotOwner, uint256 shortfall);
    /// @notice #3396 — `loanId`'s lender side ended while `parkedRecords`
    ///         open-loan payments still waited, parked in their payers'
    ///         vaults. The advance stays open and is paid first from each of
    ///         them as it is released (a cash final claim has already paid it
    ///         what it could); the last release closes it, after the in-kind
    ///         split where the end is in kind, any part then unpaid stated as
    ///         its shortfall.
    event AdvanceEndWaitsForParked(uint256 indexed loanId, address indexed slotOwner, uint256 parkedRecords);
    /// @notice A closed advance's stated shortfall grew by `added`: the
    ///         loan's final claim came in below what had been booked to it,
    ///         and the part the advance bears came off its set-aside.
    ///         `shortfall` is the new total. Not a payment.
    event AdvanceShortfallRaised(
        uint256 indexed loanId, address indexed slotOwner, uint256 added, uint256 shortfall
    );

    /// @notice A fallback's in-kind lender slice of `slice` collateral was
    ///         split after its one retry: `toAdvance` (`toAdvanceInterest` of
    ///         it standing for interest) set aside for the slot owner, the rest
    ///         the holder's claim. `priced` false: the fallback had no price,
    ///         so the advance took the whole slice.
    event AdvanceInKindSplit(
        uint256 indexed loanId,
        address indexed collateralAsset,
        uint256 slice,
        uint256 toAdvance,
        uint256 toAdvanceInterest,
        bool priced
    );

    /// @notice What was set aside for `loanId`'s advance moved into the slot
    ///         owner's vault: `delivered` arrived there, and `treasuryCut` of
    ///         the interest in it reached the treasury.
    event AdvancePaidOut(
        uint256 indexed loanId,
        address indexed slotOwner,
        address indexed asset,
        uint256 setAside,
        uint256 delivered,
        uint256 treasuryCut
    );

    /// @notice The payout to `loanId`'s slot owner failed inside the holder's
    ///         own claim, so it was rolled back: what is set aside stays set
    ///         aside, under its lien, for {payAdvance}, and the holder's claim
    ///         went ahead (#3803). `reason` is the payout's revert data.
    event AdvancePayoutDeferred(uint256 indexed loanId, address indexed slotOwner, bytes reason);

    /// @notice The holder repaid `paid` of `loanId`'s advance from their vault.
    event AdvanceRepaidByHolder(uint256 indexed loanId, address indexed holder, address asset, uint256 paid);

    /// @notice No advance is open on `loanId`.
    error AdvanceNotOpen(uint256 loanId);
    /// @notice The holder's free balance is short of the repayment.
    error AdvanceRepayShort(uint256 free, uint256 amount);

    /// @notice Nothing is set aside for `loanId`'s advance.
    error NothingSetAside(uint256 loanId);
    /// @notice The slot owner's payout in the holder's step failed for want
    ///         of gas. The whole step reverts instead of deferring the
    ///         payout, so the gas a caller picks never decides whether the
    ///         payout runs now.
    error AdvancePayoutOutOfGas();

    /// @dev What {settleAtTake} needs after a failed payout to record the
    ///      deferral and let the holder's step finish.
    uint256 private constant PAYOUT_GAS_MARGIN = 30_000;

    uint256 private constant YEAR = 365 days;

    /// @dev #3396 — `Advance.endWaits`: what the last release of a parked
    ///      open-loan payment books. A cash final claim was booked when it
    ///      came (the advance first) and only its close waits; an in-kind
    ///      claim waits whole, to be split as `bookFinal` was asked to split
    ///      it (`inKind` true, or false behind a finished retry).
    uint8 private constant END_WAITS_CLOSE = 1;
    uint8 private constant END_WAITS_SPLIT_IN_KIND = 2;
    uint8 private constant END_WAITS_SPLIT_AFTER_RETRY = 3;

    // ─── Diamond-internal booking ────────────────────────────────────────

    /// @inheritdoc ILenderSideHost
    function bookArrival(uint256 loanId, address asset, uint256 amount) external returns (uint256 part) {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return _book(s, loanId, s.loans[loanId], s.loans[loanId].lender, asset, amount, true);
    }

    /**
     * @notice #3396 — the sellers' part of an open-loan lender payment, paid
     *         before the holder's: every open-loan interest payout passes the
     *         interest ledger's seam once (`LibInterestLedger.paySellersFirst`:
     *         the ledger's touch, the lifetime counter, then open seller
     *         claims straight from `payer`, or from what the Diamond holds
     *         when `payer` is zero). Hosted beside the held store's booking
     *         so the leg host carries neither.
     * @return sellersGross The gross interest the claims took.
     * @return sellersNet   What left the payment for the sellers.
     */
    function paySellersFirstOpen(
        uint256 loanId,
        address payer,
        address asset,
        uint256 interestGross,
        uint256 interestNet
    ) external returns (uint256 sellersGross, uint256 sellersNet) {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return LibInterestLedger.paySellersFirst(s, s.loans[loanId], payer, asset, interestGross, interestNet);
    }

    /**
     * @notice #3396 — book an open-loan lender payment that reached the
     *         stored lender's vault (`amount`) into the held store for the
     *         lender position holder's claim, as every delivered open-loan
     *         payment is: open seller claims first, then an open advance takes
     *         its part, the holder's part is held and reserved, and the
     *         holder's interest in it (`interestGross`, `interestNet`; zero
     *         when it carries none) is recorded against what arrived. The one
     *         booking for a held payment, whether delivered at once or released
     *         later from a payer's vault (`SettlementLegFacet`).
     * @dev    Sellers first (Codex #4405 r1): a payment released after a sale
     *         carries interest the sale turned into the seller's claim, so a
     *         seller claim still open here is paid out of the interest that
     *         arrived, from the stored lender's vault
     *         ({SellerClaimFacet.paySellersFromVault}), and the holder's part
     *         is booked from the rest, so the interest is never counted to
     *         both. A delivered payment's sellers were paid before it reached
     *         here (`paySellersFirstOpen`), which leaves either no interest or
     *         no open claim, so nothing is paid twice. The sellers take only
     *         interest that arrived (a token that charges on transfer delivers
     *         less; the interest counts first, at its own net-to-gross
     *         proportion); the holder's record states any short arrival.
     *         `principal` of what was sent repays the loan's principal
     *         (#3379): the part of it that arrived, after the interest, is
     *         stated to the vault that funded the loan.
     * @return kept The holder's part.
     */
    function bookHeldArrival(
        uint256 loanId,
        address asset,
        uint256 amount,
        uint256 interestGross,
        uint256 interestNet,
        uint256 principal
    ) external returns (uint256 kept) {
        _onlySelf();
        return _bookHeldArrival(
            loanId,
            asset,
            amount,
            interestGross,
            interestNet,
            principal,
            LibVaipakam.storageSlot().loans[loanId].lenderTokenId
        );
    }

    /**
     * @notice #3396 — a payment parked with `payer` was moved into the stored
     *         lender's vault: end its record and book the `arrived` amount as
     *         {bookHeldArrival} books a delivered one.
     * @dev    #3379 — its principal arrives now, stated for the position it
     *         was parked under: the vault counts it only where that position
     *         is the one it funded. What an earlier position was owed is not
     *         stated, and anything the token kept on the way counts against
     *         the principal stated, never for it.
     */
    function bookHeldRelease(uint256 loanId, address payer, uint256 arrived) external {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.ParkedLeg memory p = s.parkedHeldLeg[loanId][payer];
        delete s.parkedHeldLeg[loanId][payer];
        --s.parkedHeldCount[loanId];
        uint256 short = p.amount > arrived ? p.amount - arrived : 0;
        uint256 principal = p.positionPrincipal > short ? p.positionPrincipal - short : 0;
        _bookHeldArrival(loanId, p.asset, arrived, p.interestGross, p.interestNet, principal, p.positionTokenId);
    }

    /// @dev The body of {bookHeldArrival} and {bookHeldRelease}.
    function _bookHeldArrival(
        uint256 loanId,
        address asset,
        uint256 amount,
        uint256 interestGross,
        uint256 interestNet,
        uint256 principal,
        uint256 positionTokenId
    ) private returns (uint256 kept) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (interestGross != 0 && s.sellerInterestClaims[loanId].length != 0) {
            (uint256 gross, uint256 net) = (interestGross, interestNet);
            if (amount < net) (gross, net) = ((gross * amount) / net, amount);
            (uint256 sellersGross, uint256 sellersNet) =
                SellerClaimFacet(address(this)).paySellersFromVault(loanId, loan.lender, asset, gross, net);
            (amount, interestGross, interestNet) =
                (amount - sellersNet, interestGross - sellersGross, interestNet - sellersNet);
        }
        kept = LibCloseoutFreeze.holdActiveLenderShare(s, loanId, loan, asset, amount);
        LibInterestLedger.holderParked(s, loan, interestGross, interestNet, amount, kept, true);
        // #3379 — a short arrival counts against the principal, never for it.
        uint256 beyond = amount > interestNet ? amount - interestNet : 0;
        LibLenderSide.notePrincipalArrived(s, loan, positionTokenId, principal < beyond ? principal : beyond);
        // #3396 — the advance's end waited for this record (the last one
        // still parked): it has arrived and paid the advance first, so the
        // end is booked now, in the order of payment (LenderCashOutDesign
        // §6.4): a booked cash claim closes the advance; an in-kind claim is
        // split as it would have been.
        LibVaipakam.Advance storage a = s.advances[loanId];
        uint8 waits = a.endWaits;
        if (waits != 0 && s.parkedHeldCount[loanId] == 0) {
            a.endWaits = 0;
            if (!a.open) return kept;
            if (waits == END_WAITS_CLOSE) _close(s, loanId, a, true);
            else _bookFinal(s, loanId, s.lenderClaims[loanId].amount, waits == END_WAITS_SPLIT_IN_KIND);
        }
    }

    /// @inheritdoc ILenderSideHost
    /// @dev The row's asset says what it is. A cash row in the principal
    ///      asset is booked (only its difference from what was booked before)
    ///      and ends the advance, short if need be, unless the money has not
    ///      reached the lender side's vault yet (a lender leg, cash or in
    ///      kind, parked in the payer's vault: booked when it is released). An in-kind row is
    ///      only recorded while the fallback still waits for its retry, and
    ///      split when `inKind` says the retry is over (or when no fallback
    ///      stands behind it).
    ///      #3396 — while open-loan payments wait, parked in their payers'
    ///      vaults, they reach the lender side later and pay an open advance
    ///      first, so the advance is not closed (and its rest written off)
    ///      before they arrive ({_endWaits}): a cash claim is booked at once
    ///      (the advance first, so its interest stops on what arrived) and only
    ///      the close waits; an in-kind claim is recorded and split later. The
    ///      last release books what waited ({bookHeldArrival}).
    function bookFinal(uint256 loanId, uint256 amount, bool inKind) external returns (uint256 kept) {
        _onlySelf();
        return _bookFinal(LibVaipakam.storageSlot(), loanId, amount, inKind);
    }

    /// @dev {bookFinal}'s body, also run by the last parked release.
    function _bookFinal(LibVaipakam.Storage storage s, uint256 loanId, uint256 amount, bool inKind)
        private
        returns (uint256 kept)
    {
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibVaipakam.Advance storage a = s.advances[loanId];
        LibVaipakam.ClaimInfo storage row = s.lenderClaims[loanId];
        bool inKindRow = row.asset != loan.principalAsset || row.assetType != LibVaipakam.AssetType.ERC20;
        if (inKindRow && a.open) _fixInKindRate(s, loanId, a, inKind);

        if (s.parkedLenderLeg[loanId].payer != address(0)) {
            // Not arrived (a leg parked in the payer's vault, cash or in
            // kind): booked, or split, when the leg is released into the
            // lender side's vault.
            row.amount = amount;
            return amount;
        }
        if (inKindRow) {
            if (!inKind && s.fallbackSnapshot[loanId].active) {
                row.amount = amount; // the retry has not run yet
                return amount;
            }
            if (_endWaits(s, loanId, a, inKind ? END_WAITS_SPLIT_IN_KIND : END_WAITS_SPLIT_AFTER_RETRY)) {
                row.amount = amount;
                return amount;
            }
            kept = amount - _splitInKind(s, loanId, loan, a, row.asset, amount);
            row.amount = kept;
            return kept;
        }
        uint256 booked = a.finalBooked;
        if (amount >= booked) {
            a.finalToAdvance += _book(s, loanId, loan, loan.lender, loan.principalAsset, amount - booked, true);
        } else {
            _unbook(loanId, a, booked - amount);
        }
        a.finalBooked = amount;
        kept = amount - a.finalToAdvance;
        row.amount = kept;
        // The final claim is the loan's last arrival for its lender side
        // unless a payment still waits parked (#3396): whatever the advance is
        // still owed once the last one has arrived is its shortfall.
        if (a.open && !_endWaits(s, loanId, a, END_WAITS_CLOSE)) _close(s, loanId, a, true);
    }

    /// @inheritdoc ILenderSideHost
    function settleAtTake(uint256 loanId, bool loanEnded) external {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Advance storage a = s.advances[loanId];
        if (loanEnded && a.open) _close(s, loanId, a, true);
        if (!LibAdvance.hasSetAside(s, loanId)) return;
        if (LibSanctionedLock.mustFreezeParty(s, a.slotOwner)) return;
        // The slot owner's payout runs in the holder's own step, so it runs
        // as its own self-call: if it fails for any reason, it rolls back on
        // its own (records, liens and money as they were), the set-aside
        // waits for {payAdvance}, and the holder's step goes ahead (#3803).
        // A payout that failed for want of gas (a named gas refusal under it,
        // or a call that left almost nothing of what it was given) reverts
        // the step instead: only a refusal of its own defers it.
        uint256 given = gasleft();
        (bool ok, bytes memory reason) = address(this).call(abi.encodeCall(this.payOutAtTake, (loanId)));
        if (!ok) {
            if (LibGasRefusal.starved(reason, given, PAYOUT_GAS_MARGIN)) revert AdvancePayoutOutOfGas();
            emit AdvancePayoutDeferred(loanId, a.slotOwner, reason);
        }
    }

    /**
     * @notice The slot owner's payout as {settleAtTake} runs it: a Diamond
     *         self-call only, so a failure unwinds it alone.
     * @dev    Runs under the guard the holder's step already holds.
     */
    function payOutAtTake(uint256 loanId) external {
        _onlySelf();
        _payOut(loanId, LibVaipakam.storageSlot().advances[loanId]);
    }

    // ─── Anyone ───────────────────────────────────────────────────────────

    /**
     * @notice Move what is set aside for `loanId`'s advance into its slot
     *         owner's vault, less the treasury's cut of the interest in it.
     *         Anyone may call it, at any time; the amounts are the same
     *         whoever calls and whenever. A keeper pass backs it.
     * @dev    Reverts {NothingSetAside} when nothing waits and
     *         {AdvancePayeeFlagged} while the slot owner is flagged (its money
     *         stays set aside for it). Where the lender position moved to a
     *         new holder, the consolidation that moves its custody runs first
     *         in that holder's own step; this pays from wherever the record
     *         says the money is.
     * @param loanId The loan whose advance is paid.
     */
    function payAdvance(uint256 loanId) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Advance storage a = s.advances[loanId];
        if (!LibAdvance.hasSetAside(s, loanId)) revert NothingSetAside(loanId);
        // Fail-closed on a confirmed flag: a slot owner once seen flagged
        // stays unpaid through an oracle outage until it reads clean.
        if (LibSanctionedLock.mustFreezeParty(s, a.slotOwner)) revert LibAdvance.AdvancePayeeFlagged(loanId, a.slotOwner);
        _payOut(loanId, a);
    }

    /**
     * @notice The holder repays `loanId`'s advance from their own vault: up to
     *         `amount` of the lending asset, interest first, capped at what is
     *         owed now. Any amount, at any time. Paid in full, the advance
     *         closes and the position is free again.
     * @dev    The money must be free in the holder's vault. It goes straight
     *         to the slot owner's vault (the treasury's cut of the interest in
     *         it first), under the advance's own vault class. Where the slot
     *         owner is flagged, it is set aside for them where it is, in the
     *         paying holder's vault, under the advance's lien, and interest
     *         stops on it: a willing holder is never left paying interest.
     * @return paid What the advance received.
     */
    function repayAdvance(uint256 loanId, uint256 amount) external nonReentrant whenNotPaused returns (uint256 paid) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Advance storage a = s.advances[loanId];
        if (!a.open) revert AdvanceNotOpen(loanId);
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (LibPositionNFT.ownerOf(loan.lenderTokenId) != msg.sender) revert IVaipakamErrors.NotNFTOwner();
        _accrue(a);
        uint256 owed = a.interestOwed + a.principalOwed;
        if (amount > owed) amount = owed;
        if (amount == 0) revert IVaipakamErrors.InvalidAmount();
        address asset = loan.principalAsset;
        {
            uint256 free = LibEncumbrance.freeBalance(
                msg.sender, asset, 0, LibVaipakam.trackedHolding(msg.sender, asset, 0)
            );
            if (free < amount) revert AdvanceRepayShort(free, amount);
        }
        // The holder spent free vault balance: it leaves their depository
        // holding first, as every other spend of free balance does.
        LibDepositoryLedger.spend(msg.sender, asset, 0, amount);
        // An owner-directed spend of existing vault balance: a protected
        // holder may spend only its Ready balance on it (#3344), on either
        // branch below.
        LibReadyBalance.spendViaHost(msg.sender, asset, amount);
        uint256 principalBefore = a.principalOwed;
        if (LibSanctionedLock.mustFreezeParty(s, a.slotOwner)) {
            // Held for the flagged slot owner, as any flagged lender's are:
            // set aside in the paying holder's own vault, where it is, and
            // interest stops on it now.
            paid = _book(s, loanId, loan, msg.sender, asset, amount, false);
        } else {
            uint256 ip = amount < a.interestOwed ? amount : a.interestOwed;
            uint256 pp = amount - ip;
            a.interestOwed -= ip;
            a.principalOwed -= pp;
            a.interestPaid += ip;
            paid = amount;
            if (pp != 0) _slot(loan, a, pp, 0);
            _payOne(loanId, a, msg.sender, asset, amount, ip);
            if (a.principalOwed == 0 && a.interestOwed == 0) _close(s, loanId, a, false);
        }
        // #3379 B3 part 2c-3b — the holder repaid advance principal from their
        // own money: the loan's principal it frees is theirs to renew again.
        LibVaultLedger.lienAdvance(loan.lender, asset, loanId, principalBefore - a.principalOwed, false);
        emit AdvanceRepaidByHolder(loanId, msg.sender, asset, paid);
    }

    // ─── Views ────────────────────────────────────────────────────────────

    /**
     * @notice The advance on `loanId` as it stands now: the record, with the
     *         interest brought up to this moment in `interestOwedNow`.
     * @return a               The advance record (all zero: none was taken).
     * @return interestOwedNow Interest owed now, by time on what is owed.
     */
    function getAdvance(uint256 loanId)
        external
        view
        returns (LibVaipakam.Advance memory a, uint256 interestOwedNow)
    {
        a = LibVaipakam.storageSlot().advances[loanId];
        interestOwedNow = a.interestOwed + _accrued(a);
    }

    /**
     * @notice The earlier advances on `loanId`, summed: those closed and
     *         followed by a new one. {getAdvance} is the latest advance;
     *         this is the rest, so every advance a loan has had stays
     *         readable from state.
     */
    function getPastAdvances(uint256 loanId) external view returns (LibVaipakam.AdvancePast memory) {
        return LibVaipakam.storageSlot().advancePast[loanId];
    }

    /**
     * @notice The rate a direct in-kind default of a loan with an open
     *         advance is split at: collateral units per `den` principal units
     *         at the current oracle, as a fallback would store it.
     * @dev    A read for the app and keepers; the booking reads the same
     *         rule ({LibFallback.tryOracleRate}) inline. `priced` false
     *         where either leg has no price; reverts on a distrusted price.
     */
    function inKindRateNow(address collateralAsset, address principalAsset)
        external
        view
        returns (bool priced, uint256 num, uint256 den)
    {
        LibFallback.Rate memory r;
        (priced, r) = LibFallback.tryOracleRate(address(this), collateralAsset, principalAsset);
        return (priced, r.num, r.den);
    }

    // ─── Internals ────────────────────────────────────────────────────────

    function _onlySelf() private view {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
    }

    /// @dev Interest by time since the last accrual on the principal owed,
    ///      rounded up (a debt leg).
    function _accrued(LibVaipakam.Advance memory a) private view returns (uint256) {
        if (!a.open || a.principalOwed == 0 || block.timestamp <= a.accruedAt) return 0;
        return Math.mulDiv(
            a.principalOwed, uint256(a.rateBps) * (block.timestamp - a.accruedAt), YEAR * 10_000, Math.Rounding.Ceil
        );
    }

    function _accrue(LibVaipakam.Advance storage a) private {
        a.interestOwed += _accrued(a);
        a.accruedAt = uint64(block.timestamp);
    }

    /// @dev The order of payment, for `amount` of `asset` that has arrived in
    ///      the stored lender's vault: the advance's interest, then the
    ///      advance; returns what it took. Never reverts for a figure.
    ///      `arrival`: the money is the position's own (an arrival for the
    ///      lender side), so the part taken leaves any reservation held for
    ///      the holder's claim. False for the holder's own repayment from
    ///      free balance, which no claim reservation ever covered: lowering
    ///      the reservation there would release claim money the holder has
    ///      not yet been paid.
    function _book(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        address vault,
        address asset,
        uint256 amount,
        bool arrival
    ) private returns (uint256 part) {
        LibVaipakam.Advance storage a = s.advances[loanId];
        if (!a.open || amount == 0 || asset != loan.principalAsset) return 0;
        _accrue(a);
        uint256 ip = amount < a.interestOwed ? amount : a.interestOwed;
        uint256 left = amount - ip;
        uint256 pp = left < a.principalOwed ? left : a.principalOwed;
        part = ip + pp;
        if (part == 0) return 0;
        a.interestOwed -= ip;
        a.principalOwed -= pp;
        a.interestPaid += ip;
        // Set aside where the money is. An arrival for the position is in the
        // stored lender's vault, which is the advance's custody for its whole
        // life (the stored lender cannot change while the position is locked:
        // no sale or takeover migrates it and consolidation leaves it); only
        // a holder's own repayment can sit elsewhere, listed by vault.
        if (vault == a.custody) {
            a.setAside += part;
            a.setAsideInterest += ip;
            a.setAsideAsset = asset;
        } else {
            _holdElsewhere(s, loanId, a, vault, part, ip);
        }
        if (arrival) _leaveHolderReservation(loanId, loan, vault, asset, part);
        LibEncumbrance.lienAdvanceSetAside(vault, asset, part);
        // Record a flag seen now, so the set-aside stays held for a flagged
        // slot owner through a later oracle outage (never reverts).
        LibSanctionedLock.mustFreezeParty(s, a.slotOwner);
        emit AdvancePaidFromPosition(loanId, asset, ip, pp, a.principalOwed, a.interestOwed);
        if (pp != 0) _slot(loan, a, pp, 0);
        if (a.principalOwed == 0 && a.interestOwed == 0) _close(s, loanId, a, false);
    }

    /// @dev Add `part` (of which `ip` interest) to `vault`'s entry in the
    ///      advance's list of set-asides held outside its custody.
    function _holdElsewhere(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Advance storage a,
        address vault,
        uint256 part,
        uint256 ip
    ) private {
        LibVaipakam.AdvanceHold[] storage holds = s.advanceHolds[loanId];
        a.heldElsewhere += part;
        for (uint256 i; i < holds.length; ++i) {
            if (holds[i].vault == vault) {
                holds[i].amount += part;
                holds[i].interest += ip;
                return;
            }
        }
        holds.push(LibVaipakam.AdvanceHold({vault: vault, amount: part, interest: ip}));
    }

    /// @dev The final claim fell by `drop` after it was booked (what was
    ///      expected did not all arrive). The holder's part bears it first,
    ///      since the advance is paid first; only what is left of the drop
    ///      comes off the set-aside, and the advance's shortfall grows by it.
    ///      Reached only for a closed advance: a final claim is first booked
    ///      from zero and closes the advance in the same step, so a drop can
    ///      only come on a later rewrite. The slot's live principal is left
    ///      as it is on purpose: the principal part was taken off it when it
    ///      was booked, and principal written off as shortfall is off it too
    ///      ({_close}), so the drop moves the amount from repaid to written
    ///      off without changing what the slot has out. The interest part
    ///      that did not arrive is taken back off `interestPaid`.
    function _unbook(uint256 loanId, LibVaipakam.Advance storage a, uint256 drop) private {
        uint256 holderPart = a.finalBooked - a.finalToAdvance;
        if (drop <= holderPart) return;
        uint256 fromAdvance = drop - holderPart;
        if (fromAdvance > a.finalToAdvance) fromAdvance = a.finalToAdvance;
        if (fromAdvance > a.setAside) fromAdvance = a.setAside;
        if (fromAdvance == 0) return;
        a.finalToAdvance -= fromAdvance;
        a.setAside -= fromAdvance;
        if (a.setAsideInterest > a.setAside) {
            uint256 interestBack = a.setAsideInterest - a.setAside;
            a.setAsideInterest = a.setAside;
            a.interestPaid = interestBack > a.interestPaid ? 0 : a.interestPaid - interestBack;
        }
        LibEncumbrance.unlienAdvanceSetAside(a.custody, a.setAsideAsset, fromAdvance);
        a.shortfall += fromAdvance;
        emit AdvanceShortfallRaised(loanId, a.slotOwner, fromAdvance, a.shortfall);
    }

    /// @dev #3396 — whether the advance's end must wait for open-loan
    ///      payments still parked in their payers' vaults: only while the
    ///      advance is open (a closed one has nothing left to be paid first).
    ///      Records what the last release books (`kind`, one of the
    ///      `END_WAITS_*` values) and states the wait.
    function _endWaits(LibVaipakam.Storage storage s, uint256 loanId, LibVaipakam.Advance storage a, uint8 kind)
        private
        returns (bool)
    {
        uint256 parked = s.parkedHeldCount[loanId];
        if (parked == 0 || !a.open) return false;
        a.endWaits = kind;
        emit AdvanceEndWaitsForParked(loanId, a.slotOwner, parked);
        return true;
    }

    /// @dev Close the advance. `short`: whatever is still owed becomes the
    ///      stated shortfall (the loan has ended).
    function _close(LibVaipakam.Storage storage s, uint256 loanId, LibVaipakam.Advance storage a, bool short)
        private
    {
        if (short) {
            _accrue(a);
            uint256 principalLeft = a.principalOwed;
            a.shortfall += principalLeft + a.interestOwed;
            a.principalOwed = 0;
            a.interestOwed = 0;
            if (principalLeft != 0) _slot(s.loans[loanId], a, principalLeft, 0);
        }
        a.open = false;
        emit AdvanceClosed(loanId, a.slotOwner, a.shortfall);
    }

    /// @dev The in-kind split: the advance takes collateral worth what it is
    ///      owed at the rate recorded for this end of the loan ({_fixInKindRate}:
    ///      a fallback's own stored rate, or the rate read when a direct
    ///      in-kind default wrote its claim), rounded up, lender first, capped
    ///      at the slice; all of it where there was no price. Closes the
    ///      advance.
    function _splitInKind(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        LibVaipakam.Advance storage a,
        address asset,
        uint256 slice
    ) private returns (uint256 toAdvance) {
        if (!a.open || slice == 0) return 0;
        _accrue(a);
        (uint256 num, uint256 den) = (a.inKindRateNum, a.inKindRateDen);
        if (num == 0 || den == 0) {
            // No price: the whole slice goes to the advance and settles it;
            // its worth cannot be stated, so no shortfall is stated and the
            // interest part is in proportion to what was owed.
            uint256 owed = a.interestOwed + a.principalOwed;
            _setAsideInKind(loanId, loan, a, asset, slice, owed == 0 ? 0 : Math.mulDiv(slice, a.interestOwed, owed));
            emit AdvanceInKindSplit(loanId, asset, slice, slice, a.inKindInterest, false);
            a.interestPaid += a.interestOwed;
            if (a.principalOwed != 0) _slot(loan, a, a.principalOwed, 0);
            a.interestOwed = 0;
            a.principalOwed = 0;
            _close(s, loanId, a, false);
            return slice;
        }
        toAdvance = Math.mulDiv(a.interestOwed + a.principalOwed, num, den, Math.Rounding.Ceil);
        if (toAdvance > slice) toAdvance = slice;
        // What the collateral covers, interest first (the order of payment),
        // and the collateral that stands for that interest, for the
        // treasury's cut.
        uint256 covered = Math.mulDiv(toAdvance, den, num);
        if (covered > a.interestOwed + a.principalOwed) covered = a.interestOwed + a.principalOwed;
        uint256 ic = covered < a.interestOwed ? covered : a.interestOwed;
        uint256 icInKind = Math.mulDiv(ic, num, den);
        if (icInKind > toAdvance) icInKind = toAdvance;
        _setAsideInKind(loanId, loan, a, asset, toAdvance, icInKind);
        emit AdvanceInKindSplit(loanId, asset, slice, toAdvance, a.inKindInterest, true);
        uint256 pc = covered - ic;
        if (pc > a.principalOwed) pc = a.principalOwed;
        a.interestPaid += ic;
        a.interestOwed -= ic;
        a.principalOwed -= pc;
        if (pc != 0) _slot(loan, a, pc, 0);
        _close(s, loanId, a, true);
    }

    /// @dev The advance's part of an arrival is the slot owner's, not the
    ///      holder's: where the arrival was already reserved for the
    ///      holder's claim (VPFI, which has a user-facing exit from the
    ///      vault, #592), that part leaves the holder's reservation as it
    ///      takes the advance's own lien, so the vault holds it under one
    ///      reservation only. Otherwise the slot owner's payout could not
    ///      withdraw it until the holder claimed, and a flagged holder could
    ///      hold it there for good (LenderCashOutDesign §6.4). A no-op when
    ///      nothing is reserved in `asset`, or the money is not in the
    ///      stored lender's vault.
    function _leaveHolderReservation(
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        address vault,
        address asset,
        uint256 part
    ) private {
        if (vault == loan.lender) LibEncumbrance.reduceLenderProceeds(loanId, vault, asset, part);
    }

    /// @dev Set `toAdvance` of the collateral aside for the slot owner,
    ///      `interestPart` of it standing for interest.
    function _setAsideInKind(
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        LibVaipakam.Advance storage a,
        address asset,
        uint256 toAdvance,
        uint256 interestPart
    ) private {
        a.inKindInterest += interestPart;
        a.inKindSetAside += toAdvance;
        if (a.setAside == 0 && a.inKindSetAside == toAdvance) a.custody = loan.lender;
        _leaveHolderReservation(loanId, loan, loan.lender, asset, toAdvance);
        LibEncumbrance.lienAdvanceSetAside(loan.lender, asset, toAdvance);
        LibSanctionedLock.mustFreezeParty(LibVaipakam.storageSlot(), a.slotOwner);
    }

    /// @dev Record the rate an in-kind end of the loan is split at. A
    ///      fallback's own stored rate while its snapshot stands (so its
    ///      retry splits at the rate it was entered at, never one read
    ///      later); otherwise, for a default that delivers the collateral
    ///      directly, the rate read the first time its claim is written,
    ///      which a parked leg's later release reuses. Only a genuine "no
    ///      price" answer ({LibFallback.tryOracleRate}: a leg's feed is
    ///      unavailable or its decimals unreadable) is recorded as final.
    ///      Everything else reverts the step that wrote the claim: a
    ///      distrusted price refuses the close-out (#666), and a caller
    ///      that leaves too little gas for the read is refused by name
    ///      ({LibPriceGuard.PriceReadOutOfGas}), so the gas limit of a
    ///      permissionless default can never choose "no price" and hand the
    ///      advance the whole lender slice. The flag is set only after the
    ///      read returned.
    ///      The fallback's rate (a recorded "no price" included) is copied
    ///      while its snapshot stands, and FIXED once the fallback's in-kind
    ///      end is final (`final_`: the slice settles in kind, the episode
    ///      ends in this step). A slice parked then is released after the
    ///      snapshot has closed, and its release splits at that fixed rate,
    ///      never one read later (LenderCashOutDesign §6.6). Before that end
    ///      the copy stays unfixed, so a cured fallback whose loan later ends
    ///      another way reads its own rate then.
    function _fixInKindRate(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Advance storage a,
        bool final_
    ) private {
        LibVaipakam.FallbackSnapshot storage snap = s.fallbackSnapshot[loanId];
        if (snap.active) {
            (a.inKindRateNum, a.inKindRateDen, a.inKindRateRead) = (snap.rateNum, snap.rateDen, final_);
            return;
        }
        if (a.inKindRateRead) return;
        LibVaipakam.Loan storage loan = s.loans[loanId];
        // Both legs are read through Diamond self-calls to the guard: refuse
        // by name, before the first one, unless it is sure of its budget.
        LibPriceGuard.requireSelfReadGas();
        (bool priced, LibFallback.Rate memory r) =
            LibFallback.tryOracleRate(address(this), LibLoanCollateral.asset(loan), loan.principalAsset);
        (a.inKindRateNum, a.inKindRateDen) = priced ? (r.num, r.den) : (0, 0);
        a.inKindRateRead = true;
    }

    /// @dev Pay both set-asides (cash, then in kind) to the slot owner, the
    ///      treasury's cut of the interest first. Records and liens are
    ///      cleared before any money moves.
    function _payOut(uint256 loanId, LibVaipakam.Advance storage a) private {
        address custody = a.custody;
        if (a.setAside != 0) {
            (uint256 amount, uint256 interest, address asset) = (a.setAside, a.setAsideInterest, a.setAsideAsset);
            a.setAside = 0;
            a.setAsideInterest = 0;
            LibEncumbrance.unlienAdvanceSetAside(custody, asset, amount);
            _payOne(loanId, a, custody, asset, amount, interest);
        }
        if (a.inKindSetAside != 0) {
            (uint256 amount, uint256 interest) = (a.inKindSetAside, a.inKindInterest);
            a.inKindSetAside = 0;
            a.inKindInterest = 0;
            LibEncumbrance.unlienAdvanceSetAside(custody, a.collateralAsset, amount);
            _payOne(loanId, a, custody, a.collateralAsset, amount, interest);
        }
        if (a.heldElsewhere != 0) {
            LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
            LibVaipakam.AdvanceHold[] memory holds = s.advanceHolds[loanId];
            delete s.advanceHolds[loanId];
            a.heldElsewhere = 0;
            address asset = s.loans[loanId].principalAsset;
            for (uint256 i; i < holds.length; ++i) {
                LibEncumbrance.unlienAdvanceSetAside(holds[i].vault, asset, holds[i].amount);
            }
            for (uint256 i; i < holds.length; ++i) {
                _payOne(loanId, a, holds[i].vault, asset, holds[i].amount, holds[i].interest);
            }
        }
    }

    /// @dev Move `amount` of `asset` from `payer`'s vault to the slot owner's,
    ///      less the treasury's cut of the `interest` in it.
    function _payOne(
        uint256 loanId,
        LibVaipakam.Advance storage a,
        address custody,
        address asset,
        uint256 amount,
        uint256 interest
    ) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 cut = Math.mulDiv(interest, a.treasuryFeeBps, 10_000);
        // A flagged holder does not stop the advance's own payment: the
        // custody vault is the paying side, not a recipient.
        LibSanctionedLock.beginMoveOut(s, custody);
        uint256 cutPaid = cut == 0
            ? 0
            // #3396 — a cut the treasury refuses stays in the custody vault
            // under a lien for the treasury; `cutPaid` is then 0.
            : LibFacet.treasuryShareOrPark(1, custody, asset, cut, LibFeeFloor.interest(interest, a.treasuryFeeBps));
        LibAdvancePayAuth.authorize(loanId, LibAdvancePayAuth.REPAYMENT, amount - cut);
        uint256 delivered = LibVaultOutflow.toAdvanceLender(custody, asset, amount - cut, loanId);
        LibAdvancePayAuth.clear(loanId, LibAdvancePayAuth.REPAYMENT);
        LibSanctionedLock.endMoveOut(s);
        emit AdvancePaidOut(loanId, a.slotOwner, asset, amount, delivered, cutPaid);
    }

    /// @dev The slot's live principal follows the advance principal it has
    ///      out (saturating; never reverts).
    function _slot(LibVaipakam.Loan storage loan, LibVaipakam.Advance storage a, uint256 from, uint256 to) private {
        LibFacet.crossFacetCall(
            abi.encodeCall(
                MarketLedgerFacet.onSlotAdvance,
                (loan.id, a.slotOwner, loan.principalAsset, a.collateralAsset, a.slot, from, to)
            ),
            IVaipakamErrors.CrossFacetCallFailed.selector
        );
    }
}
