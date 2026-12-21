// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title LibTxOpened
 * @notice #4786 (VLT-169) — what the current transaction opened, per party:
 *         the loans whose borrower position a holder received, and the
 *         borrowings opened for an owner. Transient storage only, so nothing
 *         persists past the transaction and nothing here is ever read by a
 *         later one.
 * @dev    Each list is a length at `keccak256(tag, party)` and its items in
 *         the slots after it. The two writers are the one opening record
 *         (`LoanOpenRecordFacet.recordLoanOpened`, reached by every loan
 *         `LoanFacet.initiateLoan` opens, basket loans included; the
 *         lender-sale vehicle states no opening and is not recorded) and the
 *         one borrowing opener (`LibBorrowing.open`). The one reader is
 *         `BorrowingFacet.groupOpenedLoans`.
 */
library LibTxOpened {
    bytes32 private constant LOANS = keccak256("vaipakam.tx.openedLoans");
    bytes32 private constant BORROWINGS = keccak256("vaipakam.tx.openedBorrowings");

    /// @notice Record that `loanId` opened in this transaction with its
    ///         borrower position held by `holder`.
    function noteLoan(address holder, uint256 loanId) internal {
        _push(_base(LOANS, holder), loanId);
    }

    /// @notice Record that borrowing `b` was opened for `owner` in this
    ///         transaction.
    function noteBorrowing(address owner, uint256 b) internal {
        _push(_base(BORROWINGS, owner), b);
    }

    /// @notice The loans this transaction opened for `holder`, in order.
    function loans(address holder) internal view returns (uint256[] memory) {
        return _read(_base(LOANS, holder));
    }

    /// @notice The borrowings this transaction opened for `owner`, in order.
    function borrowings(address owner) internal view returns (uint256[] memory) {
        return _read(_base(BORROWINGS, owner));
    }

    function _base(bytes32 tag, address party) private pure returns (uint256) {
        return uint256(keccak256(abi.encode(tag, party)));
    }

    function _push(uint256 base, uint256 value) private {
        uint256 n;
        assembly {
            n := tload(base)
        }
        uint256 at = base + 1 + n;
        assembly {
            tstore(at, value)
            tstore(base, add(n, 1))
        }
    }

    function _read(uint256 base) private view returns (uint256[] memory out) {
        uint256 n;
        assembly {
            n := tload(base)
        }
        out = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            uint256 at = base + 1 + i;
            uint256 v;
            assembly {
                v := tload(at)
            }
            out[i] = v;
        }
    }
}
