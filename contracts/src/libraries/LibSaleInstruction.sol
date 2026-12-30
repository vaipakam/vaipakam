// src/libraries/LibSaleInstruction.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";

/**
 * @title  LibSaleInstruction
 * @author Vaipakam Developer Team
 * @notice #3790 K2 — the one rule for a lender's per-loan sale instruction
 *         (KeeperApprovalsReviewDesign §4, SecondaryDebtMarketDesign §5): the
 *         holder states, on-chain, how its lender position may leave without
 *         it, and anyone may then carry that out. No key is named and the
 *         caller chooses nothing but the slot, which cannot change what the
 *         holder receives:
 *         - FaceValue: hand the loan to an Auto-lend slot that consented to
 *           takeovers, which pays the principal outstanding;
 *         - AtPrice: sell it to a slot that buys existing loans, which pays
 *           EXACTLY the holder's price (basis points of the principal
 *           outstanding, never above par), and only when the slot's own rule
 *           price is at least that.
 *         The setter (`LenderCashOutFacet`) and the run
 *         (`InstantTakeoverFacet`) both read the rule here.
 * @dev    An instruction is bound to the token it was set on and that
 *         token's transfer count, so it lapses when the position changes
 *         hands by any route (a sale retires the token; a transfer moves the
 *         count), and to the holder's lock count, so any lock of the
 *         holder's positions ends it for good (lifting the lock revives
 *         nothing). It also lapses at its end time, at most {MAX_LIFETIME}
 *         after it is set, and is deleted when the position moves to a buyer
 *         by any sale or takeover (`LibLoan.migrateLenderPosition`).
 */
library LibSaleInstruction {
    /// @notice The longest an instruction may stand: its end time is at most
    ///         this long after it is set (design ruling 2026-11-21).
    uint256 internal constant MAX_LIFETIME = 90 days;

    /// @notice No live instruction of `kind` for the loan's current holder.
    error SaleInstructionNotLive(uint256 loanId);
    /// @notice Before the instruction's earliest time.
    error SaleInstructionNotYet(uint256 loanId, uint64 earliest);
    /// @notice The instruction's terms are out of bounds: AtPrice needs a
    ///         price of 1 to 10,000 basis points, FaceValue none, and both an
    ///         end time after now, after the earliest time and at most
    ///         {MAX_LIFETIME} from now.
    error SaleInstructionInvalid(uint8 kind, uint16 priceBps, uint64 earliest, uint64 validUntil);
    /// @notice The holder's positions were locked after the instruction was
    ///         set: any lock ends it, and lifting the lock does not revive it.
    error SaleInstructionEndedByLock(uint256 loanId);
    /// @notice The buying slot's own rule price is below the holder's price.
    error SaleInstructionPriceAboveSlot(uint256 holderPrice, uint256 slotPrice);

    /// @notice Reverts unless `holder` may set or have run an instruction
    ///         now: its positions leave it freely (not under the token
    ///         holder lock, a protected lock, retirement or recovery). A lock
    ///         exists to stop a stolen key, so no instruction acts under one.
    function requireHolderFree(address holder) internal view {
        if (LibProtectedAccount.positionExit(holder) != LibProtectedAccount.PositionExit.Free) {
            revert LibProtectedAccount.PositionNftsLocked(holder);
        }
    }

    /// @notice The instruction for `loanId` if it is live for `holder`, for
    ///         `kind`, now; reverts otherwise.
    function requireLive(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address holder,
        LibVaipakam.SaleInstructionKind kind
    ) internal view returns (LibVaipakam.SaleInstruction memory ins) {
        ins = s.saleInstruction[loanId];
        uint256 tokenId = s.loans[loanId].lenderTokenId;
        if (
            ins.kind != kind || ins.holder != holder || ins.tokenId != tokenId
                || ins.moves != LibPositionNFT.transferCountOf(tokenId) || block.timestamp > ins.validUntil
        ) revert SaleInstructionNotLive(loanId);
        if (ins.lockGeneration != LibProtectedAccount.lockGeneration(holder)) revert SaleInstructionEndedByLock(loanId);
        if (block.timestamp < ins.earliest) revert SaleInstructionNotYet(loanId, ins.earliest);
        requireHolderFree(holder);
    }
}
