// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLedger} from "./LibVaultLedger.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibRateAuction} from "./LibRateAuction.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {LibTxOpened} from "./LibTxOpened.sol";
import {LibFacet} from "./LibFacet.sol";
import {BorrowingFacet} from "../facets/BorrowingFacet.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

/**
 * @title LibBorrowing — the one membership rule for a borrowing (Borrowing A).
 * @notice A borrowing is a record over a borrower's loans on one pair
 *         (`docs/DesignsAndPlans/BorrowingDesign.md` §3–§4). It holds no
 *         debt, collateral, lien or health factor; each loan stays whole. This
 *         library is the only writer of the record's identity and list, of
 *         `borrowingOf` and of each loan's membership entry, and the only
 *         place the rule "does this loan count in this borrowing" is written.
 * @dev    A loan counts in borrowing `b` while all of these hold:
 *         - `borrowingOf[loanId] == b` (it was added here last);
 *         - its borrower token has the transfer count recorded at the add,
 *           so a token that moved (an obligation handover, a transfer) left
 *           for good, and a round trip does not restore it;
 *         - the token's holder is still the borrowing's owner;
 *         - the loan is open: Active, or in the liquidation fallback.
 *         No close-out path writes here (design rule 6): a closed or moved
 *         loan is dropped from the stored list lazily, by the next prune.
 */
library LibBorrowing {
    using EnumerableSet for EnumerableSet.UintSet;

    // ─── Events ──────────────────────────────────────────────────────

    /// @notice A waiting gather of `loanId` into `borrowingId` was cancelled:
    ///         by its owner, or (`by` = the Diamond) by a lock or a
    ///         replacement of the owner's protected vault, which cancels
    ///         every gather waiting then.
    /// @custom:event-category state-change/loan-mutation
    event BorrowingGatherCancelled(uint256 indexed borrowingId, uint256 indexed loanId, address by);

    /// @notice A borrowing was opened for `owner` on the pair. A zero
    ///         `collateralAsset` is the owner's basket loans of the lending
    ///         asset (#4537): their legs are on `BasketLegsOpened`.
    /// @custom:event-category state-change/loan-mutation
    event BorrowingOpened(
        uint256 indexed borrowingId, address indexed owner, address lendingAsset, address collateralAsset
    );

    /// @notice `loanId` was added to the borrowing.
    /// @custom:event-category state-change/loan-mutation
    event BorrowingLoanAdded(uint256 indexed borrowingId, uint256 indexed loanId);

    /// @notice `loanId` was dropped from the borrowing's stored list: it had
    ///         closed, its borrower token had moved, or it was added to
    ///         another borrowing (`reason`: the `DROP_*` constants).
    /// @custom:event-category state-change/loan-mutation
    event BorrowingLoanDropped(uint256 indexed borrowingId, uint256 indexed loanId, uint8 reason);

    // ─── Constants ───────────────────────────────────────────────────

    /// @notice Why a loan does not count in a borrowing (0 = it counts).
    uint8 internal constant DROP_CLOSED = 1;
    uint8 internal constant DROP_TOKEN_MOVED = 2;
    uint8 internal constant DROP_ELSEWHERE = 3;

    /// @notice The most waiting changes one owner may hold of each kind (a
    ///         gather, an exit-instruction change). A vault lock settles
    ///         them all in its own transaction, so the walk must stay
    ///         bounded: the same bound as a protected account's queued rows.
    uint256 internal constant MAX_PENDING_PER_OWNER = 16;

    // ─── Errors ──────────────────────────────────────────────────────

    error BorrowingUnknown(uint256 borrowingId);
    error BorrowingFull(uint256 borrowingId, uint256 cap);
    error BorrowingPairMismatch(uint256 borrowingId, uint256 loanId);
    error BorrowingLoanNotEligible(uint256 loanId);
    error BorrowingNotOwner(uint256 borrowingId, address caller);
    error BorrowingWalkActive();
    /// @notice `owner` already holds `cap` waiting changes of this kind.
    error TooManyPendingChanges(address owner, uint256 cap);
    /// @notice Exactly one of a borrowing id and a loan id must be named.
    error BorrowingOrLoanRequired();
    /// @notice The loan already counts in borrowing `borrowingId`; name it.
    error LoanAlreadyInBorrowing(uint256 loanId, uint256 borrowingId);
    /// @notice `account` is locked or recovered, and borrowing
    ///         `borrowingId`'s reserve pays a loan of its that is still open.
    error LockedReservePaysOpenLoan(address account, uint256 borrowingId);

    /// @dev The transient lock a walk over a borrowing holds, so a token
    ///      callback inside one loan's step cannot start a second walk.
    bytes32 private constant WALK_LOCK = keccak256("vaipakam.borrowing.walk");

    // ─── Membership ──────────────────────────────────────────────────

    /// @notice 0 when `loanId` counts in borrowing `b`, else the `DROP_*`
    ///         reason it does not.
    function dropReason(LibVaipakam.Storage storage s, uint256 b, uint256 loanId) internal view returns (uint8) {
        if (s.borrowingOf[loanId] != b) return DROP_ELSEWHERE;
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active && loan.status != LibVaipakam.LoanStatus.FallbackPending) {
            return DROP_CLOSED;
        }
        uint256 token = loan.borrowerTokenId;
        if (
            LibPositionNFT.isRetired(token) ||
            uint64(LibPositionNFT.transferCountOf(token)) != s.borrowingEntry[loanId].transferCount ||
            LibPositionNFT.holderOrZero(token) != s.borrowings[b].owner
        ) return DROP_TOKEN_MOVED;
        return 0;
    }

    /// @notice True when `loanId` counts in borrowing `b`.
    function counts(LibVaipakam.Storage storage s, uint256 b, uint256 loanId) internal view returns (bool) {
        return b != 0 && dropReason(s, b, loanId) == 0;
    }

    /// @notice The borrowing `loanId` counts in, or 0 when none.
    function current(LibVaipakam.Storage storage s, uint256 loanId) internal view returns (uint256 b) {
        b = s.borrowingOf[loanId];
        if (b != 0 && dropReason(s, b, loanId) != 0) b = 0;
    }

    /// @notice The governed cap on a borrowing's stored list.
    function cap(LibVaipakam.Storage storage s) internal view returns (uint256 v) {
        v = s.borrowingCfg.maxLoans;
        if (v == 0) v = LibVaipakam.BORROWING_MAX_LOANS_DEFAULT;
    }

    /// @notice Refuses unless `b` exists.
    function requireExists(LibVaipakam.Storage storage s, uint256 b)
        internal
        view
        returns (LibVaipakam.Borrowing storage br)
    {
        br = s.borrowings[b];
        if (br.owner == address(0)) revert BorrowingUnknown(b);
    }

    /// @notice Refuses unless the caller manages the borrowing's owner (the
    ///         owner itself, or its controller once a replacement retired it).
    function requireOwnerManager(LibVaipakam.Storage storage s, uint256 b)
        internal
        view
        returns (LibVaipakam.Borrowing storage br)
    {
        br = requireExists(s, b);
        if (msg.sender != LibProtectedAccount.manager(br.owner)) revert BorrowingNotOwner(b, msg.sender);
    }

    // ─── Writers ─────────────────────────────────────────────────────

    /// @notice Open a borrowing for `owner` on the pair.
    function open(LibVaipakam.Storage storage s, address owner, address lendingAsset, address collateralAsset)
        internal
        returns (uint256 b)
    {
        b = ++s.lastBorrowingId;
        LibVaipakam.Borrowing storage br = s.borrowings[b];
        br.owner = owner;
        br.lendingAsset = lendingAsset;
        br.collateralAsset = collateralAsset;
        // #4786 (VLT-169): what this transaction opened for `owner`.
        LibTxOpened.noteBorrowing(owner, b);
        emit BorrowingOpened(b, owner, lendingAsset, collateralAsset);
    }

    /// @notice The borrowing a holder's settings call acts on: `borrowingId`
    ///         when named; else the borrowing `loanId` counts in; else one
    ///         opened for `loanId` at first use (design rule 8), owned by its
    ///         current borrower-position holder. A setting always binds the
    ///         whole borrowing, and the setter's event names it. The caller
    ///         checks who may act.
    function resolveOrOpen(LibVaipakam.Storage storage s, uint256 borrowingId, uint256 loanId)
        internal
        returns (uint256 b)
    {
        if ((borrowingId == 0) == (loanId == 0)) revert BorrowingOrLoanRequired();
        if (borrowingId != 0) {
            requireExists(s, borrowingId);
            return borrowingId;
        }
        b = current(s, loanId);
        if (b != 0) return b;
        // One runtime copy of the opening: the settings facets reach it by a
        // self-call instead of each compiling it in.
        LibFacet.crossFacetCall(abi.encodeCall(BorrowingFacet.openBorrowingFor, (loanId)), bytes4(0));
        return current(s, loanId);
    }

    /// @notice Open a borrowing for `loanId`, which must count in none, owned
    ///         by its current borrower-position holder, and add the loan.
    function openFor(LibVaipakam.Storage storage s, uint256 loanId) internal returns (uint256 b) {
        uint256 existing = current(s, loanId);
        if (existing != 0) revert LoanAlreadyInBorrowing(loanId, existing);
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address holder = LibPositionNFT.holderOrZero(loan.borrowerTokenId);
        if (holder == address(0)) revert BorrowingLoanNotEligible(loanId);
        // #4537 C3c — the pair key, so a basket loan opens a borrowing on
        // (lending asset, zero address), shared by the holder's basket loans
        // of that lending asset and never by a single-asset one.
        b = open(s, holder, loan.principalAsset, LibLoanCollateral.pairKeyAsset(loan));
        add(s, b, loanId);
    }

    /// @notice Whether `loanId` may join borrowing `b`: an open ERC-20 loan
    ///         on the borrowing's pair whose borrower token the owner holds.
    function requireEligible(LibVaipakam.Storage storage s, uint256 b, uint256 loanId) internal view {
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (
            loan.startTime == 0 ||
            loan.status != LibVaipakam.LoanStatus.Active ||
            loan.assetType != LibVaipakam.AssetType.ERC20 ||
            LibPositionNFT.holderOrZero(loan.borrowerTokenId) != s.borrowings[b].owner
        ) revert BorrowingLoanNotEligible(loanId);
        LibVaipakam.Borrowing storage br = s.borrowings[b];
        if (loan.principalAsset != br.lendingAsset || LibLoanCollateral.pairKeyAsset(loan) != br.collateralAsset) {
            revert BorrowingPairMismatch(b, loanId);
        }
    }

    /// @notice Add `loanId` to `b`: prune the list, check the cap against the
    ///         stored list, then record the loan. The caller has checked who
    ///         may add and whether the loan may carry the borrowing's
    ///         settings; this checks the loan and the pair.
    ///         While the borrowing keeps places for a rate auction, the cap
    ///         for any other loan is the lower of the cap in force and the
    ///         one recorded at the auction's open (#4132 AUC-056b): a cap
    ///         raised and lowered again while the auction settles can then
    ///         never let other loans take the places kept for it.
    function add(LibVaipakam.Storage storage s, uint256 b, uint256 loanId) internal {
        (uint256 c, uint256 kept) = ordinaryCap(s, b);
        _add(s, b, loanId, c, kept);
    }

    /// @notice The one rule for how many loans borrowing `b` may list for any
    ///         loan that is not a rate auction's own: the cap that applies and
    ///         the places the list must leave free. Read by {add} and by every
    ///         room a preview states, so the two cannot differ.
    function ordinaryCap(LibVaipakam.Storage storage s, uint256 b)
        internal
        view
        returns (uint256 c, uint256 kept)
    {
        c = cap(s);
        kept = keptPlaces(s, b);
        if (kept != 0) {
            uint256 atOpen = s.rateAuctions[s.borrowings[b].rateAuctionId].loanCap;
            if (atOpen < c) c = atOpen;
        }
    }

    /// @notice #4132 AUC-056b — add a rate auction's loan to the borrowing
    ///         its first loan opened: under the cap recorded at the auction's
    ///         open even if the cap was lowered since, into one of the places
    ///         the borrowing keeps for the auction.
    function addAuctionLoan(LibVaipakam.Storage storage s, uint256 b, uint256 loanId, uint256 capAtOpen) internal {
        uint256 c = cap(s);
        if (capAtOpen > c) c = capAtOpen;
        _add(s, b, loanId, c, 0);
    }

    /// @notice #4132 AUC-062 — open the borrowing for a rate auction's first
    ///         loan, owned by its borrower-position holder; it keeps a place
    ///         for each of the auction's loans still to open until the end
    ///         time ({keptPlaces}).
    function openForAuction(LibVaipakam.Storage storage s, uint256 loanId, uint256 auctionId, uint256 capAtOpen)
        internal
        returns (uint256 b)
    {
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address holder = LibPositionNFT.holderOrZero(loan.borrowerTokenId);
        if (holder == address(0)) revert BorrowingLoanNotEligible(loanId);
        b = open(s, holder, loan.principalAsset, LibLoanCollateral.asset(loan));
        s.borrowings[b].rateAuctionId = auctionId;
        addAuctionLoan(s, b, loanId, capAtOpen);
    }

    /// @notice #4132 AUC-056b — the places borrowing `b` keeps for the rate
    ///         auction it was opened for: one for each of its loans not yet
    ///         opened, until the auction's end time. An add of any other loan
    ///         must leave them free.
    function keptPlaces(LibVaipakam.Storage storage s, uint256 b) internal view returns (uint256) {
        uint256 auctionId = s.borrowings[b].rateAuctionId;
        if (auctionId == 0) return 0;
        LibVaipakam.RateAuction storage a = s.rateAuctions[auctionId];
        if (LibRateAuction.ended(a)) return 0;
        return a.loansToFill - a.loansOpened - a.bidsSkipped;
    }

    /// @dev The add itself: `c` the cap that applies, `kept` the places the
    ///      list must leave free for others.
    function _add(LibVaipakam.Storage storage s, uint256 b, uint256 loanId, uint256 c, uint256 kept) private {
        requireEligible(s, b, loanId);
        prune(s, b);
        LibVaipakam.Borrowing storage br = s.borrowings[b];
        uint256 n = br.loans.length;
        for (uint256 i; i < n; ++i) {
            // Already listed (pruning kept it, so it still counts here).
            if (br.loans[i] == loanId) return;
        }
        if (n + kept >= c) revert BorrowingFull(b, c);
        br.loans.push(loanId);
        s.borrowingOf[loanId] = b;
        LibVaipakam.BorrowingEntry storage e = s.borrowingEntry[loanId];
        e.transferCount = uint64(LibPositionNFT.transferCountOf(s.loans[loanId].borrowerTokenId));
        clearGather(s, loanId);
        emit BorrowingLoanAdded(b, loanId);
    }

    /// @notice Drop every listed loan that no longer counts. Bounded by the
    ///         cap, since nothing else adds an entry.
    /// @dev    #4534 step 3b (VLT-168) — a loan dropped because its borrower
    ///         token left the owner ends the owner's refill rule on the
    ///         borrowing: the one place the borrowing learns of a holder
    ///         change, and the refill step prunes before it plans. The vault
    ///         leaves a reserve with no rule in force as it is.
    function prune(LibVaipakam.Storage storage s, uint256 b) internal {
        uint256[] storage list = s.borrowings[b].loans;
        uint256 i;
        bool holderChanged;
        while (i < list.length) {
            uint256 loanId = list[i];
            uint8 why = dropReason(s, b, loanId);
            if (why == 0) {
                ++i;
                continue;
            }
            list[i] = list[list.length - 1];
            list.pop();
            if (why == DROP_TOKEN_MOVED) holderChanged = true;
            emit BorrowingLoanDropped(b, loanId, why);
        }
        if (holderChanged) {
            LibVaultLedger.endRefillRule(s.borrowings[b].owner, b, LibVaultLedger.REFILL_END_HOLDER_CHANGED);
        }
    }

    /// @notice Take `loanId` out of borrowing `b` (the owner's separate):
    ///         it then counts in none, and the list drops it now.
    function separate(LibVaipakam.Storage storage s, uint256 b, uint256 loanId) internal {
        s.borrowingOf[loanId] = 0;
        prune(s, b);
    }

    /// @notice Record a gather of `loanId` into `b` that waits until `at`
    ///         (a protected account's delay). It completes only while the
    ///         loan's borrower token has not moved since, and is cancelled
    ///         by any lock of the owner's vault taken before it completes.
    function queueGather(LibVaipakam.Storage storage s, uint256 b, uint256 loanId, uint64 at) internal {
        LibVaipakam.BorrowingEntry storage e = s.borrowingEntry[loanId];
        _unindexGather(s, e, loanId);
        EnumerableSet.UintSet storage set = s.pendingGathersOf[s.borrowings[b].owner];
        if (set.length() >= MAX_PENDING_PER_OWNER) {
            revert TooManyPendingChanges(s.borrowings[b].owner, MAX_PENDING_PER_OWNER);
        }
        set.add(loanId);
        e.pendingTo = b;
        e.pendingAt = at;
        e.pendingTransferCount = uint64(LibPositionNFT.transferCountOf(s.loans[loanId].borrowerTokenId));
    }

    /// @notice Drop a waiting gather of `loanId`.
    function clearGather(LibVaipakam.Storage storage s, uint256 loanId) internal {
        LibVaipakam.BorrowingEntry storage e = s.borrowingEntry[loanId];
        _unindexGather(s, e, loanId);
        e.pendingTo = 0;
        e.pendingAt = 0;
        e.pendingTransferCount = 0;
    }

    /// @notice Cancel every gather waiting into `account`'s borrowings (a
    ///         lock or a replacement of its protected vault), one
    ///         {BorrowingGatherCancelled} each. Bounded by
    ///         `MAX_PENDING_PER_OWNER`.
    function cancelPendingGathers(LibVaipakam.Storage storage s, address account, address by) internal {
        EnumerableSet.UintSet storage set = s.pendingGathersOf[account];
        while (set.length() != 0) {
            uint256 loanId = set.at(set.length() - 1);
            uint256 b = s.borrowingEntry[loanId].pendingTo;
            clearGather(s, loanId);
            emit BorrowingGatherCancelled(b, loanId, by);
        }
    }

    /// @dev Take `loanId` out of the waiting-gather index of the owner it
    ///      is queued under, if any.
    function _unindexGather(LibVaipakam.Storage storage s, LibVaipakam.BorrowingEntry storage e, uint256 loanId)
        private
    {
        if (e.pendingTo != 0) s.pendingGathersOf[s.borrowings[e.pendingTo].owner].remove(loanId);
    }

    /// @notice How many loans count in `b` now: the length its stored list
    ///         would have after a {prune}, read without writing.
    function countedCount(LibVaipakam.Storage storage s, uint256 b) internal view returns (uint256 n) {
        uint256[] storage list = s.borrowings[b].loans;
        for (uint256 i; i < list.length; ++i) {
            if (dropReason(s, b, list[i]) == 0) ++n;
        }
    }

    /// @notice The one rule (VLT-426) for a step that would take from `b`
    ///         what pays its loans: its reserve, one of the three
    ///         instructions that pay from the reserve, or a loan itself.
    ///         Refused, whoever asks, while the owner's account is locked or
    ///         recovered and a loan counts in `b`. A loan counts while it is
    ///         open (the fallback state included) and the account still holds
    ///         its borrower token, so a sold or ended loan frees the reserve.
    function requireReserveReleasable(LibVaipakam.Storage storage s, uint256 b) internal view {
        address owner = s.borrowings[b].owner;
        if (
            LibProtectedAccount.raiseHold(owner) != LibProtectedAccount.RaiseHold.None && countedCount(s, b) != 0
        ) revert LockedReservePaysOpenLoan(owner, b);
    }

    /// @notice The loans that count in `b` now, in stored order, without
    ///         writing. Every walk reads this.
    function countedLoans(LibVaipakam.Storage storage s, uint256 b) internal view returns (uint256[] memory out) {
        uint256[] storage list = s.borrowings[b].loans;
        out = new uint256[](list.length);
        uint256 n;
        for (uint256 i; i < list.length; ++i) {
            if (dropReason(s, b, list[i]) == 0) out[n++] = list[i];
        }
        assembly ("memory-safe") {
            mstore(out, n)
        }
    }

    /// @notice The asset `br`'s collateral reserve holds: the pair's
    ///         collateral asset, or on a basket borrowing the leg its owner
    ///         named (`setReserveLeg`), zero until one is named. The one
    ///         reader of that rule.
    function collateralReserveAsset(LibVaipakam.Borrowing storage br) internal view returns (address) {
        return br.collateralAsset != address(0) ? br.collateralAsset : br.reserveLegAsset;
    }

    /// @notice Raise the settings version (on every settings change).
    function bumpVersion(LibVaipakam.Borrowing storage br) internal returns (uint64) {
        return ++br.settingsVersion;
    }

    // ─── The walk lock ───────────────────────────────────────────────

    /// @notice Take the walk lock; reverts when a walk is already running.
    function enterWalk() internal {
        bytes32 slot = WALK_LOCK;
        uint256 held;
        assembly {
            held := tload(slot)
        }
        if (held != 0) revert BorrowingWalkActive();
        assembly {
            tstore(slot, 1)
        }
    }

    /// @notice Release the walk lock.
    function exitWalk() internal {
        bytes32 slot = WALK_LOCK;
        assembly {
            tstore(slot, 0)
        }
    }
}
