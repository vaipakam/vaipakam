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
import {LibInKindRate} from "../libraries/LibInKindRate.sol";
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
import {LenderRecoveryFacet} from "./LenderRecoveryFacet.sol";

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
    ///         owed after it is stated: for an advance the loan's end closed
    ///         short, the two parts of its shortfall that are left.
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
    ///         owed by no one. Only money that was already on its way to the
    ///         lender side when the loan ended (`getParkedHeldCount`,
    ///         `getParkedLenderLeg`) lowers it when it arrives, each time
    ///         stated by {AdvancePaidFromPosition} or {AdvanceInKindSplit}.
    event AdvanceClosed(uint256 indexed loanId, address indexed slotOwner, uint256 shortfall);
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
    ///         so the advance took the whole slice. Also a slice that waited in
    ///         its payer's vault past the loan's end, and pays the shortfall of
    ///         the advance that end closed; `shortfall` is what is left of it.
    event AdvanceInKindSplit(
        uint256 indexed loanId,
        address indexed collateralAsset,
        uint256 slice,
        uint256 toAdvance,
        uint256 toAdvanceInterest,
        bool priced,
        uint256 shortfall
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

    // ─── Diamond-internal booking ────────────────────────────────────────

    /// @inheritdoc ILenderSideHost
    function bookArrival(uint256 loanId, address asset, uint256 amount) external returns (uint256 part) {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return _book(s, loanId, s.loans[loanId], s.loans[loanId].lender, asset, amount);
    }

    /**
     * @notice #3396 — the sellers' part of an open-loan lender payment, paid
     *         before the holder's: every open-loan interest payout passes the
     *         interest ledger's seam once (`LibInterestLedger.paySellersFirst`:
     *         the ledger's touch, the lifetime counter, then open seller
     *         claims straight from `payer`'s wallet, or from what the Diamond
     *         holds of theirs when `fromDiamond`; a share the token refuses
     *         waits in `payer`'s vault). Hosted beside the held store's booking
     *         so the leg host carries neither.
     * @return sellersGross The gross interest the claims took.
     * @return sellersNet   What left the payment for the sellers.
     * @return sellersCredited What arrived for them.
     */
    function paySellersFirstOpen(
        uint256 loanId,
        bool fromDiamond,
        address payer,
        address asset,
        uint256 interestGross,
        uint256 interestNet
    ) external returns (uint256 sellersGross, uint256 sellersNet, uint256 sellersCredited) {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return LibInterestLedger.paySellersFirst(s, s.loans[loanId], fromDiamond, payer, asset, interestGross, interestNet);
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
            LibVaipakam.storageSlot().loans[loanId].lenderTokenId,
            LatePayment({late: false, principal: 0})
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
        _bookHeldArrival(
            loanId,
            p.asset,
            arrived,
            p.interestGross,
            p.interestNet,
            p.positionPrincipal > short ? p.positionPrincipal - short : 0,
            p.positionTokenId,
            LatePayment({late: true, principal: p.principalPart > short ? p.principalPart - short : 0})
        );
    }

    /// @dev Whether an arrival waited in its payer's vault first, and how much
    ///      of what arrived is principal the holder was still owed for it
    ///      ({LibInterestLedger.principalSetAside}).
    struct LatePayment {
        bool late;
        uint256 principal;
    }

    /// @dev The body of {bookHeldArrival} and {bookHeldRelease}.
    function _bookHeldArrival(
        uint256 loanId,
        address asset,
        uint256 amount,
        uint256 interestGross,
        uint256 interestNet,
        uint256 principal,
        uint256 positionTokenId,
        LatePayment memory p
    ) private returns (uint256 kept) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (interestGross != 0 && s.sellerInterestClaims[loanId].length != 0) {
            (uint256 gross, uint256 net) = (interestGross, interestNet);
            if (amount < net) (gross, net) = ((gross * amount) / net, amount);
            (uint256 sellersGross, uint256 sellersNet,) =
                SellerClaimFacet(address(this)).paySellersFromVault(loanId, loan.lender, asset, gross, net);
            (amount, interestGross, interestNet) =
                (amount - sellersNet, interestGross - sellersGross, interestNet - sellersNet);
        }
        // #3379 — a short arrival counts against the principal, never for it.
        uint256 beyond = amount > interestNet ? amount - interestNet : 0;
        // A payment that waited: the principal it carries was still owed, and
        // after the loan's end it is shared by the order of the final recovery.
        if (p.late) amount -= _shareLate(s, loanId, loan, p.principal, beyond);
        kept = LibCloseoutFreeze.holdActiveLenderShare(s, loanId, loan, asset, amount);
        LibInterestLedger.holderParked(s, loan, interestGross, interestNet, amount, kept);
        LibLenderSide.notePrincipalArrived(s, loan, positionTokenId, principal < beyond ? principal : beyond);
    }

    /// @dev What the open seller claims take of `beyond`, the part of a late
    ///      payment that is not its interest
    ///      ({LenderRecoveryFacet.takeFromLatePayment}). With none open it is the
    ///      holder's whole, and only the principal owed falls.
    function _shareLate(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        uint256 principal,
        uint256 beyond
    ) private returns (uint256 toSellers) {
        if (s.sellerInterestClaims[loanId].length != 0) {
            return LenderRecoveryFacet(address(this)).takeFromLatePayment(loanId, principal, beyond);
        }
        LibInterestLedger.principalReached(s, loan, principal);
    }

    /// @inheritdoc ILenderSideHost
    /// @dev The row's asset says what it is. A cash row in the principal
    ///      asset is booked (only its difference from what was booked before)
    ///      and ends the advance, short if need be. An in-kind row is only
    ///      recorded while the fallback still waits for its retry (its cure
    ///      would leave the advance open), and split when `inKind` says the
    ///      retry is over (or when no fallback stands behind it).
    ///      A row that has not reached the lender side's vault yet (a lender
    ///      leg, cash or in kind, parked in the payer's vault) is booked or
    ///      split when it is released, but the loan has ended all the same:
    ///      the advance closes now, so its interest stops and its slot's room
    ///      is free. The same holds for open-loan payments that still wait in
    ///      their payers' vaults (#3396). Whatever arrives later pays the
    ///      shortfall that close stated first, then the holder ({_book},
    ///      {_splitInKind}).
    function bookFinal(uint256 loanId, uint256 amount, bool inKind) external returns (uint256 kept) {
        _onlySelf();
        return _bookFinal(LibVaipakam.storageSlot(), loanId, amount, inKind);
    }

    /// @dev {bookFinal}'s body.
    function _bookFinal(LibVaipakam.Storage storage s, uint256 loanId, uint256 amount, bool inKind)
        private
        returns (uint256 kept)
    {
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibVaipakam.Advance storage a = s.advances[loanId];
        LibVaipakam.ClaimInfo storage row = s.lenderClaims[loanId];
        bool inKindRow = row.asset != loan.principalAsset || row.assetType != LibVaipakam.AssetType.ERC20;
        if (inKindRow && LibAdvance.owed(s, loanId)) LibInKindRate.ensure(s, loanId, row.asset);

        if (inKindRow && !inKind && s.fallbackSnapshot[loanId].active) {
            row.amount = amount; // the retry has not run yet
            return amount;
        }
        if (s.parkedLenderLeg[loanId].payer != address(0)) {
            row.amount = amount;
            if (a.open) _close(s, loanId, a, true);
            return amount;
        }
        if (inKindRow) {
            kept = amount - _splitInKind(s, loanId, loan, a, row.asset, amount);
            row.amount = kept;
            return kept;
        }
        uint256 booked = a.finalBooked;
        if (amount >= booked) {
            a.finalToAdvance += _book(s, loanId, loan, loan.lender, loan.principalAsset, amount - booked);
        } else {
            _unbook(loanId, a, booked - amount);
        }
        a.finalBooked = amount;
        kept = amount - a.finalToAdvance;
        row.amount = kept;
        // Whatever the advance is still owed at the loan's end is its
        // shortfall.
        if (a.open) _close(s, loanId, a, true);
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
            free = LibDepositoryLedger.withdrawable(msg.sender, asset, 0, free);
            if (free < amount) revert AdvanceRepayShort(free, amount);
        }
        // The holder spent free vault balance: it leaves their depository
        // holding first, as every other spend of free balance does.
        LibDepositoryLedger.debit(msg.sender, asset, 0, amount);
        // An owner-directed spend of existing vault balance: a protected
        // holder may spend only its Ready balance on it (#3344), on either
        // branch below.
        LibReadyBalance.spendViaHost(msg.sender, asset, amount);
        uint256 principalBefore = a.principalOwed;
        if (LibSanctionedLock.mustFreezeParty(s, a.slotOwner)) {
            // Held for the flagged slot owner, as any flagged lender's are:
            // set aside in the paying holder's own vault, where it is, and
            // interest stops on it now.
            paid = _book(s, loanId, loan, msg.sender, asset, amount);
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
     * @notice The rate `loanId`'s end in `collateralAsset` is divided at
     *         between its holder and anyone else owed a part of the lender's
     *         side (an advance, past lenders with unpaid interest).
     * @return recorded Whether this end wrote a record. False while the loan
     *                  runs, and when nobody but the holder is owed a part.
     * @return num      Collateral units per `den` lending-asset units.
     * @return den      See `num`; both 0 with `recorded` true says the loan
     *                  ended without a rate.
     */
    function getInKindRate(uint256 loanId, address collateralAsset)
        external
        view
        returns (bool recorded, uint256 num, uint256 den)
    {
        LibVaipakam.InKindRate storage k = LibVaipakam.storageSlot().inKindRates[loanId][collateralAsset];
        return (k.recorded, k.num, k.den);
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

    /// @dev What `a` is still paid first from an arrival: what it is owed while
    ///      open, or its shortfall once the loan's end closed it.
    function _due(LibVaipakam.Advance storage a) private view returns (uint256 interest, uint256 principal) {
        if (a.open) return (a.interestOwed, a.principalOwed);
        return (a.shortfallInterest, a.shortfall - a.shortfallInterest);
    }

    /// @dev Take `ip` of interest and `pp` of principal, both paid now, off
    ///      what `a` is still due ({_due}). The slot's live principal falls
    ///      with an open advance only: a shortfall left it when the advance
    ///      closed ({_close}).
    function _credit(LibVaipakam.Loan storage loan, LibVaipakam.Advance storage a, uint256 ip, uint256 pp) private {
        a.interestPaid += ip;
        if (a.open) {
            a.interestOwed -= ip;
            a.principalOwed -= pp;
            if (pp != 0) _slot(loan, a, pp, 0);
        } else {
            a.shortfallInterest -= ip;
            a.shortfall -= ip + pp;
        }
    }

    /// @dev The order of payment, for `amount` of `asset` that has arrived in
    ///      the stored lender's vault: the advance's interest, then the
    ///      advance; returns what it took. Never reverts for a figure.
    ///      The holder's reservation is raised afterwards, by the library,
    ///      for what this leaves the holder, so it never covers this part.
    function _book(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        address vault,
        address asset,
        uint256 amount
    ) private returns (uint256 part) {
        LibVaipakam.Advance storage a = s.advances[loanId];
        if (!LibAdvance.owed(s, loanId) || amount == 0 || asset != loan.principalAsset) return 0;
        if (a.open) _accrue(a);
        (uint256 interestDue, uint256 principalDue) = _due(a);
        uint256 ip = amount < interestDue ? amount : interestDue;
        uint256 left = amount - ip;
        uint256 pp = left < principalDue ? left : principalDue;
        part = ip + pp;
        if (part == 0) return 0;
        // Set aside where the money is. An arrival for the position is in the
        // stored lender's vault, which is the advance's custody while the
        // position is locked (no sale or takeover migrates it and
        // consolidation leaves it). A holder's own repayment, and a payment
        // that arrives after the advance closed and the position moved, can
        // sit elsewhere, listed by vault.
        if (vault == a.custody) {
            a.setAside += part;
            a.setAsideInterest += ip;
            a.setAsideAsset = asset;
        } else {
            _holdElsewhere(s, loanId, a, vault, part, ip);
        }
        LibEncumbrance.lienAdvanceSetAside(vault, asset, part);
        // Record a flag seen now, so the set-aside stays held for a flagged
        // slot owner through a later oracle outage (never reverts).
        LibSanctionedLock.mustFreezeParty(s, a.slotOwner);
        _credit(loan, a, ip, pp);
        (interestDue, principalDue) = _due(a);
        emit AdvancePaidFromPosition(loanId, asset, ip, pp, principalDue, interestDue);
        if (a.open && interestDue == 0 && principalDue == 0) _close(s, loanId, a, false);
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
            a.shortfallInterest += interestBack;
        }
        LibEncumbrance.unlienAdvanceSetAside(a.custody, a.setAsideAsset, fromAdvance);
        a.shortfall += fromAdvance;
        emit AdvanceShortfallRaised(loanId, a.slotOwner, fromAdvance, a.shortfall);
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
            a.shortfallInterest += a.interestOwed;
            a.principalOwed = 0;
            a.interestOwed = 0;
            if (principalLeft != 0) _slot(s.loans[loanId], a, principalLeft, 0);
        }
        a.open = false;
        emit AdvanceClosed(loanId, a.slotOwner, a.shortfall);
    }

    /// @dev The in-kind split: the advance takes collateral worth what it is
    ///      owed at the rate recorded for this end of the loan
    ///      ({LibInKindRate}), rounded up, lender first, capped
    ///      at the slice; all of it where there was no price. Closes the
    ///      advance, or lowers the shortfall of one the loan's end closed
    ///      before the slice arrived.
    function _splitInKind(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        LibVaipakam.Advance storage a,
        address asset,
        uint256 slice
    ) private returns (uint256 toAdvance) {
        if (!LibAdvance.owed(s, loanId) || slice == 0) return 0;
        if (a.open) _accrue(a);
        (uint256 interestDue, uint256 principalDue) = _due(a);
        uint256 due = interestDue + principalDue;
        (bool priced, LibFallback.Rate memory r) = LibInKindRate.read(s, loanId, asset);
        (uint256 num, uint256 den) = (r.num, r.den);
        if (!priced) {
            // No price: the whole slice goes to the advance and settles it;
            // its worth cannot be stated, so no shortfall is stated and the
            // interest part is in proportion to what was owed.
            _setAsideInKind(loanId, loan, a, asset, slice, due == 0 ? 0 : Math.mulDiv(slice, interestDue, due));
            _credit(loan, a, interestDue, principalDue);
            emit AdvanceInKindSplit(loanId, asset, slice, slice, a.inKindInterest, false, 0);
            if (a.open) _close(s, loanId, a, false);
            return slice;
        }
        toAdvance = Math.mulDiv(due, num, den, Math.Rounding.Ceil);
        if (toAdvance > slice) toAdvance = slice;
        // What the collateral covers, interest first (the order of payment),
        // and the collateral that stands for that interest, for the
        // treasury's cut.
        uint256 covered = Math.mulDiv(toAdvance, den, num);
        if (covered > due) covered = due;
        uint256 ic = covered < interestDue ? covered : interestDue;
        uint256 icInKind = Math.mulDiv(ic, num, den);
        if (icInKind > toAdvance) icInKind = toAdvance;
        _setAsideInKind(loanId, loan, a, asset, toAdvance, icInKind);
        _credit(loan, a, ic, covered - ic);
        emit AdvanceInKindSplit(loanId, asset, slice, toAdvance, a.inKindInterest, true, due - covered);
        if (a.open) _close(s, loanId, a, true);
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
        address custody = a.custody;
        if (custody != loan.lender) {
            // The position moved after the advance closed: the collateral is
            // in the new stored lender's vault, and cash still set aside in
            // the old one is listed there, so `custody` names one vault.
            if (a.setAside != 0) {
                (uint256 cash, uint256 cashInterest) = (a.setAside, a.setAsideInterest);
                a.setAside = 0;
                a.setAsideInterest = 0;
                _holdElsewhere(LibVaipakam.storageSlot(), loanId, a, custody, cash, cashInterest);
            }
            a.custody = loan.lender;
        }
        a.inKindInterest += interestPart;
        a.inKindSetAside += toAdvance;
        // The advance's part is the slot owner's, not the holder's: where the
        // claim was already reserved for the holder, this part leaves that
        // reservation as it takes the advance's own lien, so the vault holds
        // it under one reservation only and a flagged holder cannot keep the
        // slot owner's part waiting (LenderCashOutDesign §6.4).
        LibEncumbrance.reduceLenderProceeds(loanId, loan.lender, asset, toAdvance);
        LibEncumbrance.lienAdvanceSetAside(loan.lender, asset, toAdvance);
        LibSanctionedLock.mustFreezeParty(LibVaipakam.storageSlot(), a.slotOwner);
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
            : LibFacet.treasuryShareOrPark(1, custody, loanId, asset, cut, LibFeeFloor.interest(interest, a.treasuryFeeBps));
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
