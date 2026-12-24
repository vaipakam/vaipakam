// src/facets/PositionWorthFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibAdvance} from "../libraries/LibAdvance.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {RepayFacet} from "./RepayFacet.sol";
import {LoanClockFacet} from "./LoanClockFacet.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {LenderSideFacet} from "./LenderSideFacet.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {LibPositionMoveVerdict} from "../libraries/LibPositionMoveVerdict.sol";

/// @dev The position record's own lock read and its refusal (#3205).
interface IPositionLockRead {
    error HolderIsLocked(address holder);
    function isLocked(address holder) external view returns (bool);
}

/**
 * @title  PositionWorthFacet
 * @author Vaipakam Developer Team
 * @notice #3667 part D — one public read of what a position token is worth
 *         now and of every reason it could not move now
 *         (SecondaryDebtMarketDesign §6, §7.1). A marketplace, an aggregator
 *         or an outside lending platform quotes the figures the platform
 *         itself acts on: each one comes from the read the settlement path
 *         already uses (the repayment amount, the loan's risk reads, its
 *         clock, the claim rows, the advance), never from a second copy of a
 *         rule. A figure the platform cannot know now (a missing price, a
 *         read that refuses) is reported as unknown, never as a guess. The
 *         token's state number and the time it may next move are repeated
 *         from `VaipakamNFTFacet.positionState`, not recomputed.
 * @dev    A view on its own facet. It moves nothing and holds no state.
 */
contract PositionWorthFacet {
    /// @notice `tokenId` was never minted.
    error PositionWorthNoToken(uint256 tokenId);

    /// @notice The worth of one position token.
    /// @param tokenId          The token.
    /// @param loanId           Its loan (0 for an offer's own token).
    /// @param isLender         The lender side's token, else the borrower's.
    /// @param holder           Who holds it now.
    /// @param status           The loan's status.
    /// @param principalAsset   The lending asset.
    /// @param collateralAsset  The collateral asset.
    /// @param principal        Principal outstanding.
    /// @param collateralAmount Collateral pledged now.
    /// @param owedNow          What a full repayment pays now: principal,
    ///                         interest and any late fee (`RepayFacet`'s own
    ///                         figure). Valid only with `owedKnown`.
    /// @param owedKnown        The repayment figure could be read.
    /// @param collateralValue  The collateral's value now, 1e18 numeraire.
    /// @param debtValue        `owedNow`'s value now, 1e18 numeraire.
    /// @param valueKnown       Both values could be read (both prices known).
    /// @param ltvBps           Loan-to-value now, basis points.
    /// @param healthFactor     Health factor now, 1e18.
    /// @param riskKnown        Both risk reads answered.
    /// @param principalTier    The lending asset's effective liquidity tier.
    /// @param collateralTier   The collateral's effective liquidity tier.
    /// @param dueAt            The effective due date (pauses credited).
    /// @param graceEnd         The effective grace end.
    /// @param pastDue          Active and past its due date.
    /// @param claimableNow     The holder's part of a recorded, unclaimed
    ///                         terminal claim (lender: after past sellers),
    ///                         with what it is in ({ClaimNow}): the lending
    ///                         asset after a repayment or a retry that sold,
    ///                         the collateral after an in-kind end. All zero
    ///                         when nothing is recorded. Valid only with
    ///                         `claimKnown`.
    /// @param claimKnown       False while an open advance has not yet taken
    ///                         its share of a recorded lender claim.
    /// @param heldForPosition  Lender: money held for the position (paid to
    ///                         the holder at the terminal claim). Borrower:
    ///                         a principal surplus held for the holder.
    /// @param sellerClaimsAhead Lender: what earlier platform sellers of the
    ///                         position are owed out of its interest, paid
    ///                         before the holder: their share of a recorded
    ///                         terminal claim, else the gross interest their
    ///                         open claims are owed now. In
    ///                         `claimableNow.asset` while a terminal claim
    ///                         is recorded, else in the lending asset.
    /// @param advanceOpen      Lender: an advance against the position is
    ///                         open (#3760). The token cannot move while it is.
    /// @param advanceOwed      What the advance is owed now, paid ahead of the
    ///                         holder from what next arrives.
    /// @param stateNumber      The token's state number (`positionState`).
    /// @param readyAt          The earliest time it may move after value last
    ///                         left it (`positionState`).
    /// @param openRoute        The route open on the token, if any.
    /// @param blocks           Every reason the token cannot move now, each as
    ///                         the custom error the transfer check raises:
    ///                         the gate's own verdict for a move to any
    ///                         wallet (`LibPositionMoveVerdict`, in its
    ///                         order), then the core's holder lock and the
    ///                         flagged-payee note on an advance lock.
    struct PositionWorth {
        uint256 tokenId;
        uint256 loanId;
        bool isLender;
        address holder;
        LibVaipakam.LoanStatus status;
        address principalAsset;
        address collateralAsset;
        uint256 principal;
        uint256 collateralAmount;
        uint256 owedNow;
        bool owedKnown;
        uint256 collateralValue;
        uint256 debtValue;
        bool valueKnown;
        uint256 ltvBps;
        uint256 healthFactor;
        bool riskKnown;
        uint8 principalTier;
        uint8 collateralTier;
        uint64 dueAt;
        uint64 graceEnd;
        bool pastDue;
        ClaimNow claimableNow;
        bool claimKnown;
        uint256 heldForPosition;
        uint256 sellerClaimsAhead;
        bool advanceOpen;
        uint256 advanceOwed;
        uint256 stateNumber;
        uint64 readyAt;
        LibPositionNFT.RouteReason openRoute;
        bytes[] blocks;
    }

    /// @notice What `tokenId` is worth now, and what stops it moving.
    /// @dev    Reverts only for a token that was never minted.
    function positionWorth(uint256 tokenId) external view returns (PositionWorth memory w) {
        LibPositionNFT.ERC721Storage storage es = LibPositionNFT._storage();
        w.tokenId = tokenId;
        w.holder = LibPositionNFT.core().holderOf(tokenId);
        if (w.holder == address(0)) revert PositionWorthNoToken(tokenId);
        w.loanId = es.loanIds[tokenId];
        w.isLender = es.isLenderRoles[tokenId];
        (w.stateNumber,, w.readyAt) = LibPositionNFT.stateOf(tokenId);
        w.openRoute = LibPositionNFT.routeOf(tokenId);
        w.blocks = _blocks(tokenId, w);
        if (w.loanId == 0 || es.retired[tokenId]) return w;

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[w.loanId];
        w.status = loan.status;
        w.principalAsset = loan.principalAsset;
        w.collateralAsset = LibLoanCollateral.asset(loan);
        w.principal = loan.principal;
        w.collateralAmount = LibLoanCollateral.amount(loan);
        _figures(w);
        _claims(s, w);
    }

    // ─── Internals ────────────────────────────────────────────────────────

    /// @dev The loan's figures from the reads its settlement uses; each one
    ///      that refuses is left unknown.
    function _figures(PositionWorth memory w) private view {
        address self = address(this);
        try RepayFacet(self).calculateRepaymentAmount(w.loanId) returns (uint256 owed) {
            w.owedNow = owed;
            w.owedKnown = true;
        } catch {}
        try LoanClockFacet(self).getLoanDeadlines(w.loanId) returns (uint256, uint256, uint256 due, uint256 grace) {
            w.dueAt = uint64(due);
            w.graceEnd = uint64(grace);
            w.pastDue = w.status == LibVaipakam.LoanStatus.Active && block.timestamp > due;
        } catch {}
        try RiskFacet(self).calculateLTV(w.loanId) returns (uint256 ltv) {
            try RiskFacet(self).calculateHealthFactor(w.loanId) returns (uint256 hf) {
                (w.ltvBps, w.healthFactor, w.riskKnown) = (ltv, hf, true);
            } catch {}
        } catch {}
        try OracleFacet(self).getEffectiveLiquidityTier(w.principalAsset) returns (uint8 t) {
            w.principalTier = t;
        } catch {}
        try OracleFacet(self).getEffectiveLiquidityTier(w.collateralAsset) returns (uint8 t) {
            w.collateralTier = t;
        } catch {}
        if (w.owedKnown) {
            try NumeraireValueFacet(self).getNumeraireValue(w.collateralAsset, w.collateralAmount, false)
                returns (uint256 cv)
            {
                try NumeraireValueFacet(self).getNumeraireValue(w.principalAsset, w.owedNow, true)
                    returns (uint256 dv)
                {
                    (w.collateralValue, w.debtValue, w.valueKnown) = (cv, dv, true);
                } catch {}
            } catch {}
        }
    }

    /// @dev What is held for, claimable by and owed ahead of the holder.
    function _claims(LibVaipakam.Storage storage s, PositionWorth memory w) private view {
        w.claimKnown = true;
        if (!w.isLender) {
            LibVaipakam.ClaimInfo memory b = s.borrowerClaims[w.loanId];
            if (b.asset != address(0) && !b.claimed) w.claimableNow = _claimNow(b, b.amount);
            LibVaipakam.ClaimInfo storage sc = s.borrowerSurplusClaims[w.loanId];
            if (!sc.claimed) w.heldForPosition = sc.amount;
            return;
        }
        w.heldForPosition = s.heldForLender[w.loanId];
        // Read into memory: no lender-side storage pointer leaves this read
        // (the lender-side store has one writer, LibLenderSide).
        LibVaipakam.ClaimInfo memory row = s.lenderClaims[w.loanId];
        bool recorded = row.asset != address(0) && !row.claimed;
        if (recorded) {
            uint256 holderPart = LibInterestLedger.holderClaimAmount(s, w.loanId);
            w.claimableNow = _claimNow(row, holderPart);
            w.sellerClaimsAhead = row.amount - holderPart;
        } else {
            // Before a terminal row: the open seller claims as they stand,
            // which every later interest payment pays before the holder.
            w.sellerClaimsAhead = LibInterestLedger.sellersPart(s, w.loanId, type(uint256).max);
        }
        if (s.advances[w.loanId].open) {
            (LibVaipakam.Advance memory a, uint256 interestNow) = LenderSideFacet(address(this)).getAdvance(w.loanId);
            w.advanceOpen = true;
            w.advanceOwed = a.principalOwed + interestNow;
            // The advance has not taken its share of the recorded row yet,
            // so the holder's part is not known until it does (#3760).
            if (recorded) {
                // What it is in stays stated; how much is not known yet.
                (w.claimableNow.amount, w.claimableNow.quantity) = (0, 0);
                w.claimKnown = false;
            }
        }
    }

    /// @dev `row` as owed now, with `amount` in place of the row's own.
    function _claimNow(LibVaipakam.ClaimInfo memory row, uint256 amount) private pure returns (ClaimNow memory c) {
        c = ClaimNow({
            asset: row.asset, assetType: row.assetType, tokenId: row.tokenId, amount: amount, quantity: row.quantity
        });
    }

    /// @dev Every reason the token cannot move now, as the transfer check
    ///      raises it: the wait after value left it, its holder's lock, an
    ///      advance against the position, a flagged holder.
    function _blocks(uint256 tokenId, PositionWorth memory w) private view returns (bytes[] memory out) {
        // THE move rule, the one the transfer gate reverts with
        // (LibPositionMoveVerdict), for a move to any wallet; then the
        // PositionNFT core's own holder lock, and a note on an advance lock
        // with no end date.
        bytes[] memory gate = LibPositionMoveVerdict.refusals(tokenId, w.holder, LibPositionMoveVerdict.ANY);
        out = new bytes[](gate.length + 2);
        uint256 n;
        for (; n < gate.length; ++n) {
            out[n] = gate[n];
        }
        if (IPositionLockRead(address(LibPositionNFT.core())).isLocked(w.holder)) {
            out[n++] = abi.encodeWithSelector(IPositionLockRead.HolderIsLocked.selector, w.holder);
        }
        // Stated apart: a set-aside waiting for a flagged slot owner keeps
        // the advance's lock with no end date until the flag clears.
        if (_lists(gate, LibAdvance.AdvanceLocksPosition.selector) && LibAdvance.waitsOnFlaggedPayee(LibVaipakam.storageSlot(), w.loanId)) {
            out[n++] = abi.encodeWithSelector(
                LibAdvance.AdvancePayeeFlagged.selector, w.loanId, LibVaipakam.storageSlot().advances[w.loanId].slotOwner
            );
        }
        assembly ("memory-safe") {
            mstore(out, n)
        }
    }

    /// @dev Whether `list` holds an error with `selector`.
    function _lists(bytes[] memory list, bytes4 selector) private pure returns (bool) {
        for (uint256 i; i < list.length; ++i) {
            if (bytes4(list[i]) == selector) return true;
        }
        return false;
    }

    /// @notice A recorded claim as it is owed: what it is in and how much.
    /// @param asset     The token the claim is paid in (zero: none recorded).
    /// @param assetType ERC-20, ERC-721 or ERC-1155.
    /// @param tokenId   The token id (ERC-721 / ERC-1155; zero for ERC-20).
    /// @param amount    The ERC-20 amount owed to the holder.
    /// @param quantity  The ERC-1155 units owed (the row's own figure).
    struct ClaimNow {
        address asset;
        LibVaipakam.AssetType assetType;
        uint256 tokenId;
        uint256 amount;
        uint256 quantity;
    }
}
