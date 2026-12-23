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
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {LibLifecycle} from "../libraries/LibLifecycle.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IBasketSaleEvents} from "../interfaces/IBasketSaleEvents.sol";
import {IBasketLienHost} from "../interfaces/IBasketLienHost.sol";
import {IBasketInKindHost} from "../interfaces/IBasketInKindHost.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {BasketFacet} from "./BasketFacet.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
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

    /// @notice The loan settled: nothing is owed to either side any more.
    ///         Declared byte-identical to `ClaimFacet.LoanSettled` (one topic):
    ///         emitted here when the last recorded lender slice of an in-kind
    ///         close-out moves after both claims have run (Codex #4861 r1).
    /// @custom:event-category state-change/loan-mutation
    event LoanSettled(uint256 indexed loanId);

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
        // Every leg sold to need: what is left returns in kind.
        if (failedAsset == address(0)) return _returnRest(s, loanId, loan);
        holder = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        InKindPreview memory v = _plan(loan, lenderPaid, feePaid);
        emit BasketInKindSplit(loanId, failedAsset, v.lenderDue, v.treasuryDue, v.covered);

        // A flagged holder's rest is held for a later claim, never released
        // to it now (Codex #4824 r2): the close-out itself still runs.
        bool frozen = LibSanctionedLock.mustFreezeParty(s, holder);
        for (uint256 i; i < v.assets.length; ++i) {
            emit BasketLegSplit(
                loanId, v.assets[i], v.priced[i], v.lenderSlice[i], v.treasuryShare[i], v.borrowerRest[i]
            );
            _treasuryShare(s, loan, i, v.assets[i], v.treasuryShare[i]);
            _releaseRest(loan, i, v.assets[i], v.borrowerRest[i], holder, frozen);
        }
        // What is left in the leg record (the lender's slices, and a flagged
        // holder's held rest) waits under the lien, now split: from here only
        // the two claims lower it. With nothing left the lien ends now.
        _markOrRelease(loanId);
        LibBasketLegSale.closeBorrowerRow(s, loanId, loan);
    }

    /// @inheritdoc IBasketInKindHost
    function returnRestInKind(uint256 loanId) external onlySelf returns (address holder) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return _returnRest(s, loanId, s.loans[loanId]);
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
        if (!_slicesLeft(loanId)) revert BasketSlicesNone(loanId);
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibVaipakam._assertNotSanctioned(msg.sender);
        // The lender's claim's fail-closed release of a frozen side, after the
        // claim gate's registry-aware stamp (Codex #4824 r3).
        _stampFrozenClaimants(loanId);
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
            // The last slice was the lender side's last item (Codex #4861
            // r1): the loan settles here once the borrower side is done too,
            // as either claim settles it.
            if (!LibCloseoutFreeze.borrowerSideOpen(s, loanId)) {
                LibLifecycle.transitionFromAny(loan, LibVaipakam.LoanStatus.Settled);
                emit LoanSettled(loanId);
            }
        }
    }

    /// @inheritdoc IBasketInKindHost
    /// @dev The borrower's one collection route is `ClaimFacet.claimAsBorrower`
    ///      (Codex #4824 r4): it screens, checks the position holder and
    ///      self-calls this before the borrower token retires; a held rest
    ///      keeps the borrower side open (`LibCloseoutFreeze.borrowerSideOpen`).
    ///      The release names the account it pays, the borrower position
    ///      token's owner, read here (Codex #4861 r1): a protected account's
    ///      replacement manager may run the claim, but the rest goes to the
    ///      holder's vault, so the caller is never the stated recipient.
    function releaseHeldRest(uint256 loanId) external onlySelf returns (uint256 released) {
        released = _releaseHeld(loanId);
        _releaseIfEmpty(loanId);
    }

    /// @dev Every held borrower rest of `loanId` to the borrower position
    ///      holder's vault (the caller has screened and checked it), measured,
    ///      each event naming that holder: the account `_payRest` pays.
    function _releaseHeld(uint256 loanId) private returns (uint256 released) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) return 0;
        address to = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        for (uint256 i; i < legs.length; ++i) {
            uint256 a = s.basketRestHeld[loanId][i];
            if (a == 0) continue;
            delete s.basketRestHeld[loanId][i];
            uint256 arrived = _payRest(loan, i, a);
            ++released;
            emit BasketRestReleased(loanId, legs[i].asset, a, arrived, to);
        }
    }

    /// @dev The claim gate's registry-aware stamp of both sides' holders as
    ///      fail-closed claimants (the rule `ClaimFacet` asks before every
    ///      claim, hosted on `EncumbranceMutateFacet`).
    function _stampFrozenClaimants(uint256 loanId) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(EncumbranceMutateFacet.recordSanctionsFrozenClaimantBoth.selector, loanId),
            bytes4(0)
        );
    }

    // ─── Views ───────────────────────────────────────────────────────────
    /// @notice Each leg's borrower rest basket loan `loanId` holds for a
    ///         later `ClaimFacet.claimAsBorrower` (zero for a leg with none), in leg
    ///         order, with the leg assets.
    function getBasketRestHeld(uint256 loanId)
        external
        view
        returns (address[] memory assets, uint256[] memory amounts)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) return (assets, amounts);
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        assets = new address[](legs.length);
        amounts = new uint256[](legs.length);
        for (uint256 i; i < legs.length; ++i) {
            assets[i] = legs[i].asset;
            amounts[i] = s.basketRestHeld[loanId][i];
        }
    }


    /// @inheritdoc IBasketInKindHost
    /// @dev The one runtime copy of the basket sale order (Codex #4861 r1),
    ///      self-called by `LibBasketSale.order` from every basket step, so
    ///      a leg with no price is classified by the split's rule and never
    ///      read through the strict price (which a retired feed reverts).
    function basketSaleOrder(uint256 loanId, uint256[] calldata amounts)
        external
        view
        returns (uint8[] memory ord, uint8[] memory tiers, uint8 unpriced)
    {
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.basketLegs(loanId);
        uint256 n = legs.length;
        if (amounts.length != n) revert BasketFacet.BasketLegCountMismatch(n, amounts.length);
        address lendingAsset = LibVaipakam.storageSlot().loans[loanId].principalAsset;
        ord = new uint8[](n);
        tiers = new uint8[](n);
        uint256[] memory value = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            ord[i] = uint8(i);
            tiers[i] = OracleFacet(address(this)).getCloseOutLiquidityTier(legs[i].asset);
            (bool priced, LibFallback.Rate memory r) = LibBasketInKind.legRate(loanId, legs[i].asset, lendingAsset);
            if (priced) value[i] = LibFallback.toPrincipal(r, amounts[i]);
            else unpriced |= uint8(1 << i);
        }
        // At most three legs: an insertion sort is the whole cost.
        for (uint256 i = 1; i < n; ++i) {
            uint8 cur = ord[i];
            uint256 j = i;
            while (j > 0 && _before(cur, ord[j - 1], tiers, value, unpriced)) {
                ord[j] = ord[j - 1];
                --j;
            }
            ord[j] = cur;
        }
    }

    /// @dev Whether leg `a` is sold before leg `b`: a priced leg before one
    ///      with no price, then the deeper tier, then the larger value, then
    ///      the lower index.
    function _before(uint8 a, uint8 b, uint8[] memory tiers, uint256[] memory value, uint8 unpriced)
        private
        pure
        returns (bool)
    {
        bool ua = (unpriced >> a) & 1 == 1;
        if (ua != ((unpriced >> b) & 1 == 1)) return !ua;
        if (tiers[a] != tiers[b]) return tiers[a] > tiers[b];
        if (value[a] != value[b]) return value[a] > value[b];
        return a < b;
    }

    /// @notice Whether basket loan `loanId` still has lender slices recorded
    ///         under the lien after an in-kind close-out. The slices are the
    ///         leg record (`BasketFacet.getLoanCollateral`).
    function basketSlicesRecorded(uint256 loanId) external view returns (bool) {
        return _slicesLeft(loanId);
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
    ///      holder is someone else. When the holder is flagged the rest stays
    ///      in the leg record and under the lien, held for
    ///      `ClaimFacet.claimAsBorrower`, as every close-out holds a flagged party's
    ///      share behind the claim's screen.
    function _releaseRest(
        LibVaipakam.Loan storage loan,
        uint256 i,
        address asset,
        uint256 amount,
        address holder,
        bool frozen
    ) private {
        if (amount == 0) return;
        if (frozen) {
            LibVaipakam.storageSlot().basketRestHeld[loan.id][i] += amount;
            emit BasketRestHeld(loan.id, asset, amount, holder);
            return;
        }
        _payRest(loan, i, amount);
        emit BasketLegReturned(loan.id, asset, amount, holder);
    }

    /// @dev Every leg's whole remainder back to the borrower side after a
    ///      closing sale that sold every leg it needed (#4844): one release
    ///      rule with the in-kind split, so a flagged borrower position
    ///      holder's rest is held for the borrower claim instead of paid, and
    ///      the close-out still runs. Then the borrower row closes.
    function _returnRest(LibVaipakam.Storage storage s, uint256 loanId, LibVaipakam.Loan storage loan)
        private
        returns (address holder)
    {
        holder = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        bool frozen = LibSanctionedLock.mustFreezeParty(s, holder);
        LibVaipakam.BasketLeg[] memory left = LibLoanCollateral.legs(loan);
        for (uint256 i; i < left.length; ++i) {
            _releaseRest(loan, i, left[i].asset, left[i].amount, holder, frozen);
        }
        // A held rest waits under the split lien; with nothing held it ends.
        _markOrRelease(loanId);
        LibBasketLegSale.closeBorrowerRow(s, loanId, loan);
    }

    /// @dev Lower leg `i`'s lien and record by `amount` and pay it to the
    ///      borrower position holder through the one holder-payout route:
    ///      nothing moves when the stored borrower still holds the position
    ///      and the policy books it as free, withdrawable balance; otherwise
    ///      it moves to the holder's vault and is credited there, measured.
    ///      The stored borrower's vault resolves under the move-out pin, so a
    ///      flagged stored borrower never blocks a clean holder's release.
    function _payRest(LibVaipakam.Loan storage loan, uint256 i, uint256 amount) private returns (uint256 arrived) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address asset = LibLoanCollateral.legs(loan)[i].asset;
        LibFacet.crossFacetCall(abi.encodeCall(IBasketLienHost.decrementBasketLegLien, (loan.id, i, amount)), bytes4(0));
        LibLoanCollateral.reduceLeg(loan, i, amount);
        LibSanctionedLock.beginMoveOut(s, loan.borrower);
        arrived = LibVaultOutflow.toPositionHolder(
            loan.borrower,
            LibVaultOutflow.ERC20,
            asset,
            0,
            amount,
            loan.id,
            loan.borrowerTokenId,
            OutflowReason.COLLATERAL_RELEASE
        );
        LibSanctionedLock.endMoveOut(s);
    }

    /// @dev Every recorded lender slice to the lender position holder's
    ///      vault, one attempt each. A failed attempt is kept only when the
    ///      token refused the move: the stored borrower's vault still holds
    ///      the slice. Anything else (a wiring fault, a vault short of the
    ///      slice) surfaces as it is. The record ends when no slice is left.
    function _handOver(uint256 loanId) private returns (uint256 moved, uint256 left) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!_splitOpen(loanId)) return (0, 0);
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address to = LibPositionNFT.ownerOf(loan.lenderTokenId);
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        for (uint256 i; i < legs.length; ++i) {
            // A held borrower rest shares the leg record; only the rest of
            // it is the lender's slice.
            uint256 a = legs[i].amount - s.basketRestHeld[loanId][i];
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
        _releaseIfEmpty(loanId);
    }

    /// @dev Whether basket loan `loanId`'s lien was split by the close-out and
    ///      has not ended.
    function _splitOpen(uint256 loanId) private view returns (bool) {
        LibVaipakam.BasketLien storage b = LibVaipakam.storageSlot().loanBasketLien[loanId];
        return b.split && !b.released;
    }

    /// @dev Whether any leg of `loanId` still records a lender slice: the
    ///      one rule both claims settle by (`LibCloseoutFreeze.basketSlicesOpen`).
    function _slicesLeft(uint256 loanId) private view returns (bool) {
        return LibCloseoutFreeze.basketSlicesOpen(LibVaipakam.storageSlot(), loanId);
    }

    /// @dev At the close-out: mark the lien split when anything is left in
    ///      the leg record (a lender slice or a held rest), else end it now.
    function _markOrRelease(uint256 loanId) private {
        if (_recordEmpty(loanId)) LibEncumbrance.releaseBasketCollateralLien(loanId);
        else LibEncumbrance.markBasketLienSplit(loanId);
    }

    /// @dev After a claim: end the split lien once nothing is left in the leg
    ///      record (no slice, no held rest).
    function _releaseIfEmpty(uint256 loanId) private {
        if (_splitOpen(loanId) && _recordEmpty(loanId)) LibEncumbrance.releaseBasketCollateralLien(loanId);
    }

    /// @dev Whether every leg of `loanId` records nothing.
    function _recordEmpty(uint256 loanId) private view returns (bool) {
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(LibVaipakam.storageSlot().loans[loanId]);
        for (uint256 i; i < legs.length; ++i) {
            if (legs[i].amount != 0) return false;
        }
        return true;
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
