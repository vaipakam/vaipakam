// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibLegAttempt} from "../libraries/LibLegAttempt.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibBasketInKind} from "../libraries/LibBasketInKind.sol";
import {LibBasketLegSale} from "../libraries/LibBasketLegSale.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IBasketSaleEvents} from "../interfaces/IBasketSaleEvents.sol";
import {IBasketLienHost} from "../interfaces/IBasketLienHost.sol";
import {IBasketInKindHost} from "../interfaces/IBasketInKindHost.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";

/**
 * @title  BasketInKindFacet
 * @author Vaipakam Developer Team
 * @notice #4537 C4 — the in-kind close-out of a basket loan. When every sale
 *         route for one leg fails on a liquidation or a time-based default,
 *         the basket sale stops there (a leg is never passed over for a
 *         thinner one), books what the legs sold before it raised as usual,
 *         and hands the rest of the debt here, to be split in kind over what
 *         is left of every leg (design note 2026-12-14 section 3.5, ruling
 *         2026-12-20 option A with its amendments):
 *         - each leg is priced once, as a single-asset close-out prices its
 *           collateral (#666): a leg with no price follows the no-price rule
 *           (it gives the lender's slice only what the priced legs could not
 *           cover, and then whole); a price the guard does not vouch for
 *           refuses the whole step by name, and nothing moves;
 *         - the lender's side's slice comes from the priced legs in proportion
 *           to their value, the treasury's share on each leg follows that
 *           leg's part of the slice, and the rest is the borrower's
 *           ({LibBasketInKind.split});
 *         - the split is final. In the call that records it, each leg's
 *           treasury share leaves through the fee host (or waits, liened, for
 *           the treasury if the token refuses it), and the borrower's rest is
 *           released to the borrower position holder. Only the lender's
 *           slices stay under the lien, in the leg record;
 *         - the lender position holder's own claim hands every slice over to
 *           its vault. A slice whose token refuses stays recorded under the
 *           lien, and the holder takes it later ({claimBasketSlices}); the
 *           holder's position token stays until the last slice has gone.
 *         No cure, retried sale, internal match or dated end applies to a
 *         basket: the borrower had the grace period or the health line in
 *         which to act.
 * @dev    Part of the Diamond Standard (EIP-2535). Its own facet because
 *         `BasketSaleFacet` has no EIP-170 room. The Diamond-internal entries
 *         are `address(this)`-gated and carry no guard of their own: every
 *         caller holds the Diamond guard. The lien moves are part B's
 *         (`IBasketLienHost`), and fail closed until it routes them.
 */
contract BasketInKindFacet is
    IBasketInKindHost,
    IVaipakamErrors,
    IBasketSaleEvents,
    DiamondReentrancyGuard,
    DiamondPausable
{
    /// @notice A basket loan's in-kind split as it would be recorded now,
    ///         with nothing more sold: one entry per leg in leg order, each
    ///         in the leg's own units.
    struct InKindPreview {
        address[] assets;
        bool[] priced;
        uint256[] lenderSlice;
        uint256[] treasuryShare;
        uint256[] borrowerRest;
        uint256 lenderDue;
        uint256 treasuryDue;
        bool covered;
    }

    /// @dev The selector a Diamond with no route for a call reverts with
    ///      (`VaipakamDiamond.FunctionDoesNotExist()`): a wiring fault, never a
    ///      token refusing a move.
    bytes4 private constant FUNCTION_DOES_NOT_EXIST = 0xa9ad62f8;

    modifier onlySelf() {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        _;
    }

    // ─── Diamond-internal ────────────────────────────────────────────────

    /// @inheritdoc IBasketInKindHost
    function returnUnsoldLeg(uint256 loanId, uint256 legIndex, uint256 amount, uint256 received)
        external
        onlySelf
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address asset = LibLoanCollateral.legs(loan)[legIndex].asset;
        // Measured into the stored borrower's vault: the lien and the leg
        // record name only what arrived.
        uint256 back = LibSanctionedLock.depositLocked(s, loan.borrower, loanId, asset, received);
        if (back != 0) {
            LibFacet.crossFacetCall(
                abi.encodeCall(IBasketLienHost.incrementBasketLegLien, (loanId, legIndex, back)), bytes4(0)
            );
        }
        if (back < amount) LibLoanCollateral.reduceLeg(loan, legIndex, amount - back);
        emit BasketLegUnsold(loanId, asset, amount, back);
    }

    /// @inheritdoc IBasketInKindHost
    function settleBasketRest(uint256 loanId, uint256 lenderPaid, uint256 feePaid, address failedAsset)
        external
        onlySelf
        returns (address holder)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        // Every leg sold to need: what is left returns in kind, as before C4.
        if (failedAsset == address(0)) return LibBasketLegSale.returnInKind(s, loanId, loan);
        holder = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        InKindPreview memory v = _plan(loan, lenderPaid, feePaid);
        emit BasketInKindSplit(loanId, failedAsset, v.lenderDue, v.treasuryDue, v.covered);

        bool lenderLeft;
        for (uint256 i; i < v.assets.length; ++i) {
            emit BasketLegSplit(
                loanId, v.assets[i], v.priced[i], v.lenderSlice[i], v.treasuryShare[i], v.borrowerRest[i]
            );
            _treasuryShare(s, loan, i, v.assets[i], v.treasuryShare[i]);
            _releaseRest(loan, i, v.assets[i], v.borrowerRest[i], holder);
            if (v.lenderSlice[i] != 0) lenderLeft = true;
        }
        // Only the lender's slices are left in the leg record, under the lien.
        if (lenderLeft) s.basketSplitInKind[loanId] = true;
        LibBasketLegSale.closeBorrowerRow(s, loanId, loan);
    }

    /// @inheritdoc IBasketInKindHost
    function handOverLenderSlices(uint256 loanId) external onlySelf returns (uint256 moved, uint256 left) {
        return _handOver(loanId);
    }

    /**
     * @notice One lender slice's hand-over, run as an attempt so a token that
     *         refuses it leaves the slice, and its lien, as they were: lower
     *         leg `legIndex`'s lien and record by `amount`, then move it from
     *         the stored borrower's vault to the lender position holder's,
     *         measured.
     * @dev    Self-call only, from {handOverLenderSlices} and
     *         {claimBasketSlices} through {LibLegAttempt.attempt}.
     * @return arrived What reached the holder's vault.
     */
    function moveLenderSlice(uint256 loanId, uint256 legIndex, uint256 amount)
        external
        onlySelf
        returns (uint256 arrived)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address asset = LibLoanCollateral.legs(loan)[legIndex].asset;
        LibFacet.crossFacetCall(
            abi.encodeCall(IBasketLienHost.decrementBasketLegLien, (loanId, legIndex, amount)), bytes4(0)
        );
        LibLoanCollateral.reduceLeg(loan, legIndex, amount);
        LibSanctionedLock.beginMoveOut(s, loan.borrower);
        arrived = LibVaultOutflow.toPositionHolder(
            loan.borrower,
            LibVaultOutflow.ERC20,
            asset,
            0,
            amount,
            loanId,
            loan.lenderTokenId,
            OutflowReason.DEFAULT_TRANSFER
        );
        LibSanctionedLock.endMoveOut(s);
    }

    // ─── The holder's later claim ────────────────────────────────────────

    /**
     * @notice Hand over to the caller's vault every lender slice of basket
     *         loan `loanId` still recorded under the lien: the ones whose
     *         token refused the move at the lender's claim. Only the lender
     *         position holder may call it (VLT-046), on the same sanctions
     *         terms as the claim. A slice whose token still refuses stays
     *         recorded. Once the last slice has gone and the lender's claim
     *         has run, the holder's position token is retired.
     * @dev    Reverts {BasketSlicesNone} when none is recorded, and
     *         {BasketSlicesRefused} when none could move this time.
     * @return moved How many slices moved now.
     * @return left  How many are still recorded.
     * @custom:preview previewBasketInKind
     */
    function claimBasketSlices(uint256 loanId)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 moved, uint256 left)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!s.basketSplitInKind[loanId]) revert BasketSlicesNone(loanId);
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibVaipakam._assertNotSanctioned(msg.sender);
        // The lender's claim's fail-closed release of a frozen side.
        address frozen = LibSanctionedLock.frozenClaimant(s, loanId, true);
        if (frozen != address(0)) {
            LibVaipakam.assertNotSanctionedFailClosed(frozen);
            LibSanctionedLock.clearConfirmedFlag(s, frozen);
            LibSanctionedLock.clearFrozenClaimant(s, loanId, true);
        }
        LibAuth.requireLenderNftOwner(loan);
        (moved, left) = _handOver(loanId);
        if (moved == 0) revert BasketSlicesRefused(loanId);
        if (left == 0 && s.lenderClaims[loanId].claimed) {
            LibFacet.crossFacetCall(
                abi.encodeCall(VaipakamNFTFacet.retirePosition, (loan.lenderTokenId)), NFTBurnFailed.selector
            );
        }
    }

    // ─── Views ───────────────────────────────────────────────────────────

    /// @notice Whether basket loan `loanId` still has lender slices recorded
    ///         under the lien after an in-kind close-out. The slices are the
    ///         leg record (`BasketFacet.getLoanCollateral`).
    function basketSlicesRecorded(uint256 loanId) external view returns (bool) {
        return LibVaipakam.storageSlot().basketSplitInKind[loanId];
    }

    /**
     * @notice The in-kind split basket loan `loanId` would record now, with
     *         nothing more sold and nothing yet paid from proceeds: each leg's
     *         lender slice, treasury share and borrower rest, at the prices
     *         read now. Reverts {BasketLegPriceDistrusted} as the step would.
     *         A figure for an open loan; the step itself counts what its sold
     *         legs raised first.
     */
    function previewBasketInKind(uint256 loanId) external view returns (InKindPreview memory) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert BasketSlicesNone(loanId);
        return _plan(loan, 0, 0);
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev The split over what is left of every leg. The dues are the
    ///      single-asset in-kind rule's (`LibFallback.fallbackDues`), less what
    ///      the sold legs already paid the lender's side and the treasury.
    function _plan(LibVaipakam.Loan storage loan, uint256 lenderPaid, uint256 feePaid)
        private
        view
        returns (InKindPreview memory v)
    {
        (uint256 lenderDue, uint256 treasuryDue) = LibFallback.fallbackDues(loan);
        v.lenderDue = lenderDue > lenderPaid ? lenderDue - lenderPaid : 0;
        v.treasuryDue = treasuryDue > feePaid ? treasuryDue - feePaid : 0;
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        uint256 n = legs.length;
        LibBasketInKind.LegIn[] memory ins = new LibBasketInKind.LegIn[](n);
        v.assets = new address[](n);
        v.priced = new bool[](n);
        for (uint256 i; i < n; ++i) {
            v.assets[i] = legs[i].asset;
            ins[i].amount = legs[i].amount;
            if (legs[i].amount == 0) continue;
            (ins[i].priced, ins[i].rate) = LibBasketInKind.legRate(loan.id, legs[i].asset, loan.principalAsset);
            v.priced[i] = ins[i].priced;
        }
        LibBasketInKind.LegSplit[] memory out;
        (out, v.covered) = LibBasketInKind.split(ins, v.lenderDue, v.treasuryDue);
        v.lenderSlice = new uint256[](n);
        v.treasuryShare = new uint256[](n);
        v.borrowerRest = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            v.lenderSlice[i] = out[i].lender;
            v.treasuryShare[i] = out[i].treasury;
            v.borrowerRest[i] = out[i].borrower;
        }
    }

    /// @dev Leg `i`'s treasury share leaves the stored borrower's vault now,
    ///      through the fee host, measured; if the token refuses the treasury
    ///      it waits there under a lien for the treasury (`TreasuryParkFacet`,
    ///      the #3669 rule every forced close-out uses).
    function _treasuryShare(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        uint256 i,
        address asset,
        uint256 amount
    ) private {
        if (amount == 0) return;
        LibFacet.crossFacetCall(abi.encodeCall(IBasketLienHost.decrementBasketLegLien, (loan.id, i, amount)), bytes4(0));
        LibLoanCollateral.reduceLeg(loan, i, amount);
        LibSanctionedLock.beginMoveOut(s, loan.borrower);
        uint256 accrued = LibFacet.treasuryShareOrPark(1, loan.borrower, asset, amount);
        LibSanctionedLock.endMoveOut(s);
        emit BasketTreasuryShareTaken(loan.id, asset, amount, accrued);
    }

    /// @dev Leg `i`'s borrower rest is released from the lien to the borrower
    ///      position holder. Both basket close-outs consolidate the borrower
    ///      side to its holder first, so the rest normally stays where it is
    ///      and becomes free, withdrawable balance; it moves only if the
    ///      holder is someone else.
    function _releaseRest(LibVaipakam.Loan storage loan, uint256 i, address asset, uint256 amount, address holder)
        private
    {
        if (amount == 0) return;
        LibFacet.crossFacetCall(abi.encodeCall(IBasketLienHost.decrementBasketLegLien, (loan.id, i, amount)), bytes4(0));
        LibLoanCollateral.reduceLeg(loan, i, amount);
        // One route for both cases: when the stored borrower still holds the
        // position nothing moves and the policy books the rest as the
        // holder's free, withdrawable balance (depository credit); otherwise
        // it moves to the holder's vault and is credited there.
        LibVaultOutflow.toPositionHolder(
            loan.borrower,
            LibVaultOutflow.ERC20,
            asset,
            0,
            amount,
            loan.id,
            loan.borrowerTokenId,
            OutflowReason.COLLATERAL_RELEASE
        );
        emit BasketLegReturned(loan.id, asset, amount, holder);
    }

    /// @dev Every recorded lender slice to the lender position holder's
    ///      vault, one attempt each. A failed attempt is kept only when the
    ///      token refused the move: the stored borrower's vault still holds
    ///      the slice. Anything else (a wiring fault, a vault short of the
    ///      slice) surfaces as it is. The record ends when no slice is left.
    function _handOver(uint256 loanId) private returns (uint256 moved, uint256 left) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!s.basketSplitInKind[loanId]) return (0, 0);
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address to = LibPositionNFT.ownerOf(loan.lenderTokenId);
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        for (uint256 i; i < legs.length; ++i) {
            uint256 a = legs[i].amount;
            if (a == 0) continue;
            (bool ok, bytes memory ret) = LibLegAttempt.attempt(abi.encodeCall(this.moveLenderSlice, (loanId, i, a)));
            if (ok) {
                ++moved;
                emit BasketSliceHandedOver(loanId, legs[i].asset, a, abi.decode(ret, (uint256)), to);
                continue;
            }
            _requireTokenRefused(loan.borrower, legs[i].asset, a, ret);
            ++left;
            emit BasketSliceKept(loanId, legs[i].asset, a);
        }
        if (left == 0) s.basketSplitInKind[loanId] = false;
    }

    /// @dev A failed slice move is kept for later only when the token refused
    ///      it: the route exists and the stored borrower's vault still holds
    ///      the whole slice. Otherwise the failure surfaces as it is.
    function _requireTokenRefused(address borrower, address asset, uint256 amount, bytes memory ret) private view {
        address vault = LibVaipakam.storageSlot().userVaipakamVaults[borrower];
        if (
            (ret.length >= 4 && bytes4(ret) == FUNCTION_DOES_NOT_EXIST)
                || vault == address(0) || IERC20(asset).balanceOf(vault) < amount
        ) LibRevert.bubbleOnFailureTyped(false, ret, VaultTransferFailed.selector);
    }
}
