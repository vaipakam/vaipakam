// src/libraries/LibRepaymentPayer.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title LibRepaymentPayer
 * @notice The binding that lets a Diamond self-call of the ordinary
 *         repayment (`RepayFacet.repayLoan` / `repayPartial`) be paid from
 *         a vault instead of the caller's wallet.
 * @dev    A self-called repayment has the Diamond as `msg.sender`, so the
 *         payer and where the money comes from are bound in transient
 *         storage just before the call and taken by the repayment, which
 *         then runs its one body: same amounts, splits and events as a
 *         wallet repayment, with the bound payer named. One entry point and
 *         one body for every payer: a second external entry into the
 *         repayment body compiled the body twice and put RepayFacet over
 *         EIP-170 (#3681).
 *
 *         Three sources:
 *         - {FROM_RESERVE}: the borrowing's payment reserve (#3681), bound by
 *           `StandingInstructionFacet`'s due repayment. Full repayment only.
 *         - {FROM_VAULT}: the payer's own free vault balance (#4211), bound
 *           by `VaultRepayFacet`. Full or part repayment.
 *         - {FROM_SALE}: proceeds the Diamond holds from the holder's sale of
 *           one of their own vault tokens in the same step (#4210), bound by
 *           `VaultAssetRepayFacet`. Full or part repayment.
 *
 *         The binding names one loan; a repayment of any other loan in the
 *         same transaction reads nothing and pays from its caller's wallet.
 *         Taking it clears it, and the binder clears it again after its call
 *         whatever happened, so nothing later in the transaction can use it.
 */
library LibRepaymentPayer {
    /// @notice The borrowing's payment reserve pays.
    uint8 internal constant FROM_RESERVE = 1;
    /// @notice The payer's own free vault balance pays.
    uint8 internal constant FROM_VAULT = 2;
    /// @notice The proceeds of the holder's own vault-token sale pay.
    uint8 internal constant FROM_SALE = 3;

    bytes32 private constant LOAN_SLOT = keccak256("vaipakam.repaymentPayer.loan");
    bytes32 private constant PAYER_SLOT = keccak256("vaipakam.repaymentPayer.payer");
    bytes32 private constant SOURCE_SLOT = keccak256("vaipakam.repaymentPayer.source");

    /// @notice Bind the next self-called repayment of `loanId` in this
    ///         transaction to `payer`, paying from `source`.
    function bind(uint256 loanId, address payer, uint8 source) internal {
        bytes32 a = LOAN_SLOT;
        bytes32 b = PAYER_SLOT;
        bytes32 c = SOURCE_SLOT;
        assembly {
            tstore(a, loanId)
            tstore(b, payer)
            tstore(c, source)
        }
    }

    /// @notice The payer and source bound to repay `loanId`, or zeros (the
    ///         caller pays from its wallet). Clears the binding.
    function take(uint256 loanId) internal returns (address payer, uint8 source) {
        bytes32 a = LOAN_SLOT;
        bytes32 b = PAYER_SLOT;
        bytes32 c = SOURCE_SLOT;
        uint256 bound;
        assembly {
            bound := tload(a)
        }
        if (bound != loanId) return (address(0), 0);
        assembly {
            payer := tload(b)
            source := tload(c)
            tstore(a, 0)
            tstore(b, 0)
            tstore(c, 0)
        }
    }

    /// @notice Clear any binding, used by the binder after its call.
    function clear() internal {
        bytes32 a = LOAN_SLOT;
        bytes32 b = PAYER_SLOT;
        bytes32 c = SOURCE_SLOT;
        assembly {
            tstore(a, 0)
            tstore(b, 0)
            tstore(c, 0)
        }
    }
}
