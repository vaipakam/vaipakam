// src/seaport/IVaipakamPrepayCallbacks.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title IVaipakamPrepayCallbacks
 * @notice Minimal interface the `CollateralListingExecutor` calls back
 *         into the Vaipakam diamond with at Seaport fill time. The
 *         diamond hosts the implementation on a privileged facet method
 *         that asserts `msg.sender == collateralListingExecutor` before
 *         touching loan state.
 *
 * @dev   T-086 step 5 partitions the executor↔diamond responsibility
 *         this way:
 *           - Executor verifies the Seaport order satisfies the live
 *             floor + recipient invariants at fill time (so a paused
 *             diamond can't accept a stale-signature theft).
 *           - Diamond owns `loans[loanId].status` mutation,
 *             and `LibERC721._unlock(borrowerNftId)` invocation —
 *             anything that touches diamond storage stays in the
 *             diamond.
 *
 *         The diamond-side method is added in step 5 alongside this
 *         executor; step 6 wires the borrower-facing entry points
 *         (`postPrepayListing` etc) that PRODUCE the orders the
 *         executor later signs + finalizes.
 */
interface IVaipakamPrepayCallbacks {
    /// @notice Finalize a Seaport prepay-listing fill: split the sale
    ///         proceeds the Diamond just received and close the loan.
    /// @dev    #2876 — a loan-keyed listing pays ONE proceeds leg
    ///         (`consideration[0]`) to the Diamond, the same shape as the
    ///         offer-keyed parallel-sale order. The Diamond then splits
    ///         it at what a repayment at THIS block would owe, by the one
    ///         rule both listing types share:
    ///           - the lender's due, plus any lender yield-fee discount,
    ///             into the stored lender's vault behind `claimAsLender`;
    ///           - the treasury its share net of that discount;
    ///           - the rest to the current borrower-position holder's
    ///             wallet, or held for their `claimAsBorrower` when the
    ///             holder is flagged or the wallet refuses it.
    ///         The implementation MUST assert:
    ///           - `msg.sender == collateralListingExecutor`;
    ///           - `loan.status == LoanStatus.Active`;
    ///           - `proceeds` covers the repayment floor at this block;
    ///         and then atomically close the loan as a repayment
    ///         (Active -> Repaid, borrower NFT unlocked) and split the
    ///         proceeds.
    /// @param  loanId   Loan whose collateral was sold.
    /// @param  proceeds The proceeds leg's amount, which the executor has
    ///                  measured as having reached the Diamond in full.
    function executorFinalizePrepaySale(uint256 loanId, uint256 proceeds) external;

    // ─── T-086 Round-8 (#358) — offer-keyed callbacks ──────────────────
    //
    // §19.7 introduces three new callbacks for the no-loan branch's
    // pre-loan sale-fill terminal. All three share the SAME caller-gate
    // shape (round-3.2 against Codex round-3.2 P1 #4 line 4803 +
    // round-3.4 widening per Codex round-3.2 P2 line 4838):
    //
    //   `msg.sender == s.offerPrepayListingExecutor[offerId]`
    //   revert `NotOfferExecutor(offerId, msg.sender)` otherwise
    //
    // Note the gate keys by OFFER (not by global executor singleton)
    // because Round-8's per-offer parallel-sale architecture pins an
    // executor per offer at offer-create time. A governance rotation
    // of the global `s.collateralListingExecutor` between offer-create
    // and pre-loan fill MUST NOT authorize a different executor to
    // call these methods against an already-recorded offer; the
    // per-offer pin closes that gap.

    /// @notice T-086 Round-8 (#358) §19.4 Scenario A — marks
    ///         `s.offerConsumedBySale[offerId] = true` (the no-loan-
    ///         sale terminal bit, mirror of `s.offerCancelled`).
    ///         Distinct from `OfferCancelFacet.cancelOffer` because
    ///         the cancel-refund path attempts to withdraw the
    ///         collateral NFT back to the borrower, which would
    ///         either revert or double-withdraw after the Seaport
    ///         buyer already received the NFT.
    /// @dev    Round-3.2 against Codex round-3.2 P1 #2 line 4802 —
    ///         the terminal IS the parallel mapping (NOT a phantom
    ///         `OfferStatus.ConsumedBySale` enum value; the current
    ///         `Offer` storage model has no `status` field, see
    ///         `LibVaipakam.sol:1173`).
    function markOfferConsumedBySale(uint96 offerId) external;

    /// @notice T-086 Round-8 (#358) §19.4 Scenario A — credits the
    ///         pre-loan sale proceeds to the borrower's vault
    ///         protocol-tracked balance. Round-3.1 against Codex
    ///         round-3 P1 #1 line 4390: the pre-loan branch routes
    ///         `consideration[0]` to `address(diamond)` (not directly
    ///         to the vault), so the diamond's callback runs the
    ///         credit afterwards via `LibVaipakam.recordVaultDeposit`
    ///         (= the existing protocol-tracked balance accountant
    ///         used by `vaultDepositERC20` / `vaultDepositERC20From`).
    ///         This makes the proceeds withdrawable through the
    ///         standard `vaultWithdrawERC20` path; routing directly
    ///         to the vault contract balance would have stranded
    ///         them outside the borrower's withdrawable balance.
    /// @param  offerId        Offer being settled.
    /// @param  principalAsset Asset of `consideration[0]` (matches
    ///                        the lending-asset constraint pinned at
    ///                        sign-time on `OfferContext.principalAsset`).
    /// @param  amount         Net proceeds amount (the consideration
    ///                        leg's value, after Seaport's own
    ///                        fee-leg routing has split out any
    ///                        OpenSea / creator legs).
    function recordOfferSaleProceeds(
        uint96 offerId,
        address principalAsset,
        uint256 amount
    ) external;

    /// @notice The fill's one question about an offer's listing, asked by both
    ///         hooks: is it live, and who is the seller. Reverts
    ///         `OfferListingNotLive(offerId)` when the position it was posted
    ///         for has moved, closed or been replaced.
    /// @return seller The live holder of the listing's position: the offer
    ///         token's before a loan opens from it, the borrower token's after.
    ///         The executor asks the protected-account rule about this wallet.
    /// @dev    Also the live sanctions recheck of a pre-loan fill. Round-3
    ///         against Raja P1 #3 + Codex round-2 P1 #4 — the executor
    ///         CANNOT call `LibVaipakam._assertNotSanctioned` directly
    ///         because `LibVaipakam.storageSlot()` keys by
    ///         `address(this)`, so an executor-context call would read
    ///         the EXECUTOR's storage slot (which has no sanctions
    ///         oracle configured), silently failing open. This callback
    ///         runs inside the diamond's storage slot so the oracle
    ///         lookup hits the diamond-configured address.
    ///         While the offer has no loan, reverts `SanctionedAddress(who)`
    ///         when the seller is flagged. Once it has become a loan the
    ///         settlement screens the same wallet (PLT-064).
    function requireOfferListingLive(uint96 offerId) external view returns (address seller);

    /// @notice Whether the listing on `offerId` is live, without a revert: what
    ///         the executor's validity read answers from.
    function isOfferListingLive(uint96 offerId) external view returns (bool);

    /// @notice #3205 part 2 — open the just-in-time conduit allowance for a
    ///         listing fill, from the executor's `authorizeOrder` (before
    ///         Seaport moves anything). Exactly one listing: `loanId` for a
    ///         loan-keyed order, else `offerId` for an offer-keyed one. The
    ///         listed ERC-721 is approved to `conduit` for this fill only.
    /// @dev    The implementation MUST assert the caller is the executor the
    ///         listing names, and refuse while paused (orders follow the
    ///         pause).
    function executorOpenListingGrant(uint256 loanId, uint96 offerId, address conduit) external;

    /// @notice Close that allowance, from the executor's `validateOrder`
    ///         before anything settles. Returns 1 when the token left.
    function executorCloseListingGrant(uint256 loanId, uint96 offerId) external returns (uint256 consumed);
}
