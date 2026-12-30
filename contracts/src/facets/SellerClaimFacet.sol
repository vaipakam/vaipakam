// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibLegAttempt} from "../libraries/LibLegAttempt.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibSellerPayAuth} from "../libraries/LibSellerPayAuth.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {LibTierExclusion} from "../libraries/LibTierExclusion.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {LenderRecoveryFacet} from "./LenderRecoveryFacet.sol";

/**
 * @title  SellerClaimFacet
 * @author Vaipakam Developer Team
 * @notice #1209 — pays the interest a lender who SOLD their position earned
 *         while they held it. A sale turns the seller's earned and unpaid
 *         interest into a seller claim on the loan ({LibInterestLedger}); this
 *         facet is where those claims are paid:
 *
 *         - **While the loan is open**, every interest payout to the lender
 *           side reaches {paySellersFirst} before the holder is paid. The open
 *           claims take the slice first, oldest first, each up to what it is
 *           owed, and each seller's share goes into their own vault.
 *         - **After the loan's end**, `LenderRecoveryFacet` divides what the
 *           lender side recovered between the holder and the claims, and pays
 *           each seller's part through {payRecoveryShare}, so a share is set
 *           aside, or left waiting, in one way whenever it is paid.
 *
 *         A seller withdraws what has reached their vault with {claimAsSeller}.
 *
 * @dev    Why the seller's share goes to their vault and not their wallet: an
 *         interest payout is part of someone else's transaction (the
 *         borrower's repayment, a keeper's settlement), and a past lender's
 *         wallet must never be able to refuse it. A share paid to a flagged
 *         seller waits in their vault: the claim is screened fail-closed. A
 *         TOKEN can still refuse one vault, so every share is one attempt
 *         ({_deliverOrPark}, on {LibLegAttempt}'s terms): a refused share
 *         waits in the vault it came from, reserved for that seller by name,
 *         and the payment it is part of goes on. The claim counts as paid by
 *         it, the figure is never worked out again, and anyone may send it on
 *         with {releaseParkedSellerShare} once the token moves.
 *
 *         Every share is paid NET of the fee the payment charged. Inline, a
 *         seller bears the loan's own yield fee when the slice charged one
 *         (never the holder's discount), and nothing when it charged none
 *         ({LibInterestLedger.takeForSellers}). At a terminal the claim row is
 *         already net of the loan's snapshot fee, so a seller is owed their
 *         gross less that fee.
 */
contract SellerClaimFacet is DiamondReentrancyGuard, DiamondPausable {
    error OnlyDiamondInternal();
    /// @notice Nothing is waiting for this seller on this loan.
    error NothingToClaimAsSeller(uint256 loanId, address seller);
    /// @notice No share of `seller`'s waits in `owner`'s vault on this loan.
    error NoParkedSellerShare(uint256 loanId, address seller, address owner, address asset);

    /// @dev Where a seller's share comes from. `from` is the wallet or the
    ///      vault it leaves; for {FROM_DIAMOND} it is the party the money came
    ///      from, whose vault a refused share waits in.
    uint8 private constant FROM_DIAMOND = 0;
    uint8 private constant FROM_WALLET = 1;
    uint8 private constant FROM_VAULT = 2;

    /// @notice A seller's share of an interest payout was paid, or, after the
    ///         loan's end, a part of what they are owed while the rest of the
    ///         claim stays open for a part of the recovery that still waits:
    ///         into their vault, or, when {SellerInterestParked} is emitted
    ///         with it, into the vault that event names, waiting for them.
    /// @param gross    The gross interest taken off their claim.
    /// @param net      Their share of it after the fee this slice paid, in
    ///                 `asset`. On a basket's end their part of the cash; each
    ///                 {SellerSlicePaid} before it states a slice.
    /// @param credited What the vault received (below `net` only for a token
    ///                 that charges on transfer).
    /// @custom:event-category state-change/claim-mutation
    event SellerInterestPaid(
        uint256 indexed loanId,
        address indexed seller,
        address asset,
        uint256 gross,
        uint256 net,
        uint256 credited
    );

    /// @notice The token refused `seller`'s vault: their share waits in
    ///         `owner`'s vault, reserved for them, until
    ///         {releaseParkedSellerShare} moves it.
    /// @param owner  Whose vault it waits in: where the money came from.
    /// @param amount What was reserved there by this step.
    /// @custom:event-category state-change/claim-mutation
    event SellerInterestParked(
        uint256 indexed loanId,
        address indexed seller,
        address indexed owner,
        address asset,
        uint256 amount
    );

    /// @notice A waiting share left `owner`'s vault for the seller's.
    /// @param amount   What left `owner`'s vault: the whole waiting share.
    /// @param credited What the seller's vault received, reserved for
    ///                 {claimAsSeller}.
    /// @custom:event-category state-change/claim-mutation
    event SellerInterestParkReleased(
        uint256 indexed loanId,
        address indexed seller,
        address indexed owner,
        address asset,
        uint256 amount,
        uint256 credited
    );

    /// @notice A seller collected what was waiting for them on a loan into
    ///         their own free vault balance.
    /// @custom:event-category state-change/claim-mutation
    event SellerInterestWithdrawn(
        uint256 indexed loanId,
        address indexed seller,
        address asset,
        uint256 amount
    );

    modifier onlyDiamondInternal() {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        _;
    }

    // ─── Inline payout (open loan) ─────────────────────────────────────────

    /// @notice Pays the open seller claims out of an interest slice, before
    ///         the holder. Reached only through {LibInterestLedger.paySellersFirst}.
    /// @param fromDiamond Whether the slice sits in the Diamond. Otherwise
    ///              `payer`'s wallet, which approved the Diamond, funds it.
    /// @param payer The party the money comes from: the funding wallet, or
    ///              for a slice in the Diamond the one it was drawn or sold
    ///              from. A share the token refuses waits in their vault.
    /// @return sellersGross The gross interest the claims took.
    /// @return sellersNet   What left the slice for the sellers; the caller
    ///                      pays the holder that much less.
    /// @return sellersCredited What arrived for them: less than `sellersNet`
    ///                      when the token charges on transfer. A caller that
    ///                      states what was delivered uses this one.
    function paySellersFirst(
        uint256 loanId,
        bool fromDiamond,
        address payer,
        address asset,
        uint256 interestGross,
        uint256 interestNet
    ) external onlyDiamondInternal returns (uint256 sellersGross, uint256 sellersNet, uint256 sellersCredited) {
        return _paySlice(loanId, fromDiamond ? FROM_DIAMOND : FROM_WALLET, payer, asset, interestGross, interestNet);
    }

    /// @dev Takes an interest slice off the open seller claims and pays each
    ///      seller's share ({_deliverOrPark}): the one body of the inline
    ///      payouts, whatever the money's source.
    function _paySlice(
        uint256 loanId,
        uint8 source,
        address from,
        address asset,
        uint256 interestGross,
        uint256 interestNet
    ) private returns (uint256 sellersGross, uint256 sellersNet, uint256 sellersCredited) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibInterestLedger.SellerShare[] memory shares;
        (shares, sellersGross, sellersNet) =
            LibInterestLedger.takeForSellers(s, loanId, interestGross, interestNet);
        for (uint256 i; i < shares.length; ++i) {
            LibInterestLedger.SellerShare memory sh = shares[i];
            if (sh.gross == 0) continue;
            uint256 credited;
            if (sh.net > 0) credited = _deliverOrPark(s, loanId, sh.seller, asset, sh.net, source, from);
            sellersCredited += credited;
            emit SellerInterestPaid(loanId, sh.seller, asset, sh.gross, sh.net, credited);
        }
    }

    /**
     * @notice #3396 — pays the open seller claims out of the interest in an
     *         open-loan payment that has reached `fromUser`'s vault (the
     *         stored lender's): the sellers first, as at a payment delivered
     *         from its payer. Each seller's share moves from `fromUser`'s vault
     *         into their own, under the seller-claim class.
     * @dev    Reached only through `LenderSideFacet.bookHeldArrival`, the one
     *         held-store booking, which asks only while interest is left and a
     *         claim is open: in practice a payment parked in its payer's vault
     *         and released after a sale (Codex #4405 r1). The claims open when
     *         it parked were paid then, out of the same payment; a claim open
     *         at the release was recorded by a later sale, so it carries the
     *         interest this payment holds, and paying it here keeps that
     *         interest from going to the seller and to the buyer both. The
     *         payment's interest was counted when it was made, so the lifetime
     *         counter is not touched here.
     * @return sellersGross The gross interest the claims took.
     * @return sellersNet   What left `fromUser`'s vault for the sellers; the
     *                      caller books the holder that much less.
     * @return sellersCredited What arrived for them.
     */
    function paySellersFromVault(
        uint256 loanId,
        address fromUser,
        address asset,
        uint256 interestGross,
        uint256 interestNet
    ) external onlyDiamondInternal returns (uint256 sellersGross, uint256 sellersNet, uint256 sellersCredited) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (interestGross == 0 || s.sellerInterestClaims[loanId].length == 0) return (0, 0, 0);
        return _paySlice(loanId, FROM_VAULT, fromUser, asset, interestGross, interestNet);
    }

    /// @notice Pays `seller` their part of what `loanId` recovered at its end,
    ///         out of `from`'s vault, and sets it aside for {claimAsSeller}.
    ///         Reached only through `LenderRecoveryFacet`, which has written
    ///         what the claim is still owed and taken the part off its record
    ///         and reservation.
    /// @return credited What was set aside for them, wherever it waits.
    function payRecoveryShare(uint256 loanId, address seller, address asset, uint256 amount, address from)
        external
        onlyDiamondInternal
        returns (uint256 credited)
    {
        return _deliverOrPark(LibVaipakam.storageSlot(), loanId, seller, asset, amount, FROM_VAULT, from);
    }

    // ─── A share the token refused ─────────────────────────────────────────

    /// @notice One seller's share on its way to their vault, run as the
    ///         attempt of {_deliverOrPark}. Self-only.
    /// @return credited What their vault received.
    function moveSellerShare(
        uint256 loanId,
        address seller,
        address asset,
        uint256 amount,
        uint8 source,
        address from
    ) external onlyDiamondInternal returns (uint256 credited) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (source == FROM_DIAMOND) return LibSanctionedLock.depositLocked(s, seller, loanId, asset, amount);
        if (source == FROM_VAULT) return _payAuthorized(from, seller, loanId, asset, amount);
        // A payment from a wallet is refused unless it all arrived.
        LibSanctionedLock.depositLockedFrom(s, from, seller, loanId, asset, amount);
        return amount;
    }

    /// @notice Moves the share of `seller`'s that waits in `owner`'s vault on
    ///         `loanId` into the seller's own vault, reserved for
    ///         {claimAsSeller}. Permissionless: the seller and the amount are
    ///         fixed by the record, and it only completes a payment already
    ///         made. Reverts with the token's own error while it still
    ///         refuses, and the share keeps waiting.
    /// @return credited What the seller's vault received.
    function releaseParkedSellerShare(uint256 loanId, address seller, address owner, address asset)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 credited)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 amount = s.sellerShareParked[loanId][seller][asset][owner];
        if (amount == 0) revert NoParkedSellerShare(loanId, seller, owner, asset);
        delete s.sellerShareParked[loanId][seller][asset][owner];
        s.sellerShareParkedTotal[loanId][seller][asset] -= amount;
        LibEncumbrance.releaseParkedLeg(owner, asset, amount);
        LibTierExclusion.uncount(owner, asset, amount);
        credited = _payAuthorized(owner, seller, loanId, asset, amount);
        _setAsideForSeller(s, loanId, seller, asset, credited);
        emit SellerInterestParkReleased(loanId, seller, owner, asset, amount, credited);
    }

    /// @dev Pays `seller` their share, in ONE attempt, and sets it aside for
    ///      {claimAsSeller}; when the token refuses their vault, leaves (or
    ///      puts) it in `from`'s vault, or, when the token refuses to put it
    ///      there, in the vault of the loan's other side ({_putAside}), under
    ///      a parked leg's lien, recorded for that seller. Only a refusal
    ///      by the token parks: money that is not there, a missing route, a
    ///      short delivery from a wallet and too little gas all surface as
    ///      they are. The amount is final: a later release moves it and works
    ///      nothing out again.
    /// @dev    What a charge on transfer takes from a share is the seller's:
    ///         the claim was owed and is paid by what left the payer, as for
    ///         every payment made to a vault by a step they did not make.
    /// @return credited What was set aside for the seller, wherever it is.
    function _deliverOrPark(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address seller,
        address asset,
        uint256 amount,
        uint8 source,
        address from
    ) private returns (uint256 credited) {
        (bool ok, bytes memory ret) = LibLegAttempt.attempt(
            abi.encodeCall(this.moveSellerShare, (loanId, seller, asset, amount, source, from))
        );
        if (ok) {
            credited = abi.decode(ret, (uint256));
            _setAsideForSeller(s, loanId, seller, asset, credited);
            return credited;
        }
        credited = amount;
        if (source == FROM_VAULT) {
            LibLegAttempt.requireTokenRefusedInVault(
                from, asset, amount, ret, IVaipakamErrors.VaultTransferFailed.selector
            );
            LibLegAttempt.requireRefused(true, ret);
        } else {
            _requireShareRefused(asset, amount, source, from, ret);
            (from, credited) = _putAside(s.loans[loanId], loanId, asset, amount, source, from);
        }
        // The share is in this seller's own vault already.
        if (from == seller) {
            _setAsideForSeller(s, loanId, seller, asset, credited);
            return credited;
        }
        LibEncumbrance.encumberParkedLeg(from, asset, credited);
        // The share is not the vault owner's, so VPFI waiting there is kept
        // out of their fee tier until it leaves ({releaseParkedSellerShare}).
        LibTierExclusion.count(from, asset, credited);
        s.sellerShareParked[loanId][seller][asset][from] += credited;
        s.sellerShareParkedTotal[loanId][seller][asset] += credited;
        emit SellerInterestParked(loanId, seller, from, asset, credited);
    }

    /// @dev Where a share the seller's vault refused waits when the money is
    ///      not in a vault yet: the paying side's vault, or, when the token
    ///      refuses that one too, the vault of the loan's other side. The step
    ///      refuses only when both do, with the token's own error.
    /// @return owner    Whose vault took it.
    /// @return credited What that vault received.
    function _putAside(
        LibVaipakam.Loan storage loan,
        uint256 loanId,
        address asset,
        uint256 amount,
        uint8 source,
        address payer
    ) private returns (address owner, uint256 credited) {
        owner = payer;
        (bool ok, bytes memory ret) = LibLegAttempt.attempt(
            abi.encodeCall(this.moveSellerShare, (loanId, owner, asset, amount, source, payer))
        );
        if (!ok) {
            _requireShareRefused(asset, amount, source, payer, ret);
            owner = payer == loan.lender ? loan.borrower : loan.lender;
            (ok, ret) = LibLegAttempt.attempt(
                abi.encodeCall(this.moveSellerShare, (loanId, owner, asset, amount, source, payer))
            );
            if (!ok) LibRevert.bubbleOnFailureTyped(false, ret, IVaipakamErrors.VaultTransferFailed.selector);
        }
        credited = abi.decode(ret, (uint256));
    }

    /// @dev A failed move of money that is not in a vault yet is the token's
    ///      refusal only while the Diamond, or the paying wallet and its
    ///      allowance, still cover all of it. Anything else surfaces.
    function _requireShareRefused(address asset, uint256 amount, uint8 source, address payer, bytes memory ret)
        private
        view
    {
        LibLegAttempt.requireRefused(
            source == FROM_DIAMOND
                ? IERC20(asset).balanceOf(address(this)) >= amount
                : IERC20(asset).balanceOf(payer) >= amount
                    && IERC20(asset).allowance(payer, address(this)) >= amount,
            ret
        );
    }

    /// @notice Pays the seller, at a sale, the interest the borrower already
    ///         paid on their position into `heldForLender` rather than to them:
    ///         a share parked because the holder was sanctions-frozen, or an
    ///         obligation handover's credit. Reached only through
    ///         {LibInterestLedger.recordSale}, after the sale route moved the
    ///         held balance into `heldAt`'s vault (the buyer's).
    /// @dev    The held balance falls by what leaves, and so does the active-held
    ///         reservation by the frozen parks' part of it; the rest moves on
    ///         with the position as before. The seller's earned figure falls by
    ///         its gross, so the claim the sale then records carries only
    ///         interest the loan still owes.
    ///
    ///         Fail-closed: a frozen seller's share lands locked in their own
    ///         vault and `claimAsSeller` screens them before it moves. When the
    ///         loan's recorded frozen claimant is another address that is still
    ///         blocked, the sale is refused ({LibInterestLedger.parkedSaleBlocker}),
    ///         because parked funds wait on that recorded address.
    function settleParkedInterestAtSale(uint256 loanId, address seller, address heldAt)
        external
        onlyDiamondInternal
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.InterestLedger storage l = s.interestLedger[loanId];
        address blocker = LibInterestLedger.parkedSaleBlocker(s, loanId, seller);
        if (blocker != address(0)) revert LibVaipakam.SanctionedAddress(blocker);
        (uint256 gross, uint256 net) = LibInterestLedger.heldInterest(s, loanId);
        // Paid now, or (past what the held balance still carries) left in the
        // seller's claim below; either way a later sale must not see it.
        l.parkedInterestNet = 0;
        l.parkedInterestGross = 0;
        if (net == 0) return;
        LibEncumbrance.releaseActiveHeldPart(loanId, heldAt, net);
        LibLenderSide.subHeld(s, loanId, net);
        address asset = s.loans[loanId].principalAsset;
        // Left where it is, set aside for the seller, when the token refuses
        // their vault: the sale goes on.
        uint256 credited = _deliverOrPark(s, loanId, seller, asset, net, FROM_VAULT, heldAt);
        LibInterestLedger.holderPaid(s, s.loans[loanId], gross);
        emit SellerInterestPaid(loanId, seller, asset, gross, net, credited);
    }

    // ─── Seller entry ──────────────────────────────────────────────────────

    /// @notice Collects what is waiting for the caller as a past seller of
    ///         `loanId`'s lender position into the caller's own free vault
    ///         balance (payout rule, owner decision 2026-11-19); the
    ///         ordinary Withdraw takes it to a wallet. On a loan whose lender
    ///         claim is final it first divides what has arrived and nobody has
    ///         divided yet.
    /// @dev    The amount is reserved in the seller's vault from payment to
    ///         collection, so a seller is screened when they collect, not by
    ///         whoever paid. Screened fail-closed: a seller confirmed flagged
    ///         cannot collect during an oracle outage. Whatever reached their
    ///         vault stays reserved until they read clean.
    function claimAsSeller(uint256 loanId) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam._assertNotSanctioned(msg.sender);
        if (LibSanctionedLock.mustFreezeParty(s, msg.sender)) {
            revert LibVaipakam.SanctionedAddress(msg.sender);
        }
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (s.sellerInterestClaims[loanId].length != 0 && LibCloseoutFreeze.lenderClaimFinal(loan.status)) {
            LibFacet.crossFacetCall(abi.encodeCall(LenderRecoveryFacet.resolveSellerClaims, (loanId)), bytes4(0));
        }
        uint256 total = _withdraw(loanId, msg.sender, loan.principalAsset);
        address other = s.lenderClaims[loanId].asset;
        if (other != address(0) && other != loan.principalAsset) {
            total += _withdraw(loanId, msg.sender, other);
        }
        // A basket's slices are set aside per leg.
        if (LibLoanCollateral.isBasket(loan)) {
            LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
            for (uint256 i; i < legs.length; ++i) total += _withdraw(loanId, msg.sender, legs[i].asset);
        }
        if (total == 0) revert NothingToClaimAsSeller(loanId, msg.sender);
    }

    // ─── Views ─────────────────────────────────────────────────────────────

    /// @notice A loan's interest ledger: what the current holder has earned and
    ///         not been paid as of now, the principal the lender side is owed,
    ///         the last checkpoint, the open seller claims, oldest first, and
    ///         the part of what the holder earned that the borrower has paid
    ///         already and that waits in the held balance (`getHeldForLender`):
    ///         `heldInterestGross` counts within `holderEarned`, and
    ///         `heldInterestNet` is that part after the platform's fee. A sale
    ///         pays `heldInterestNet` to the seller at once, so the claim the
    ///         seller keeps on the loan is `holderEarned - heldInterestGross`.
    /// @dev    Only an Active or FallbackPending loan reports the holder's
    ///         earned interest. Past its terminal the loan owes the lender side
    ///         its claim row (`getClaimable`), so it and the held interest read
    ///         0 here. While seller claims are still open there, they are
    ///         listed with what each is still owed, and the principal still
    ///         owed is what ranks before them. Interest accrues while the loan is
    ///         Active or FallbackPending (a cure returns it to Active owing
    ///         the whole stretch) and stops at the terminal.
    function getInterestLedger(uint256 loanId)
        external
        view
        returns (
            uint256 holderEarned,
            uint256 principalOwed,
            uint64 touchedAt,
            LibVaipakam.SellerInterestClaim[] memory sellerClaims,
            uint256 heldInterestGross,
            uint256 heldInterestNet
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (
            loan.status == LibVaipakam.LoanStatus.Active ||
            loan.status == LibVaipakam.LoanStatus.FallbackPending
        ) {
            holderEarned = LibInterestLedger.holderEarnedNow(s, loan);
            principalOwed = LibInterestLedger.principalOwed(s, loan);
            (heldInterestGross, heldInterestNet) = LibInterestLedger.heldInterest(s, loanId);
        }
        touchedAt = s.interestLedger[loanId].touchedAt;
        sellerClaims = s.sellerInterestClaims[loanId];
        if (sellerClaims.length != 0) principalOwed = LibInterestLedger.principalOwed(s, loan);
    }

    /// @notice What is set aside for `seller` on `loanId`, in `asset`.
    /// @return held    In their own vault, ready for {claimAsSeller}.
    /// @return waiting In other parties' vaults, because the token refused
    ///                 theirs: each part moves with {releaseParkedSellerShare}.
    function getSellerInterestHeld(uint256 loanId, address seller, address asset)
        external
        view
        returns (uint256 held, uint256 waiting)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return (s.sellerInterestHeld[loanId][seller][asset], s.sellerShareParkedTotal[loanId][seller][asset]);
    }

    /// @notice The part of `seller`'s waiting share on `loanId` that is in
    ///         `owner`'s vault: what {releaseParkedSellerShare} would move.
    function getParkedSellerShare(uint256 loanId, address seller, address owner, address asset)
        external
        view
        returns (uint256)
    {
        return LibVaipakam.storageSlot().sellerShareParked[loanId][seller][asset][owner];
    }

    // ─── Internal ──────────────────────────────────────────────────────────

    /// @dev Sets `credited` aside for `seller` in their vault, for
    ///      {claimAsSeller}, and observes their sanctions status: a flag seen
    ///      now is recorded as confirmed, so the fail-closed screen at the
    ///      withdrawal still holds during a later oracle outage. Every seller
    ///      credit (inline, at a sale, at a terminal) goes through here; a seller
    ///      share has no frozen-claimant marker of its own to carry that record.
    function _setAsideForSeller(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address seller,
        address asset,
        uint256 credited
    ) private {
        LibEncumbrance.encumberSellerInterest(loanId, seller, asset, credited);
        LibSanctionedLock.mustFreezeParty(s, seller);
    }

    /// @dev Pays `seller` exactly `amount` from `fromUser`'s vault into the
    ///      seller's own, under an authorization written from the seller claim
    ///      being paid (#3205 part 2): the outflow policy consumes it, so it
    ///      never has to read the loan's seller-claim list, which the terminal
    ///      split has already closed. Cleared after the payout.
    function _payAuthorized(
        address fromUser,
        address seller,
        uint256 loanId,
        address asset,
        uint256 amount
    ) private returns (uint256 credited) {
        LibSellerPayAuth.authorize(loanId, seller, amount);
        credited = LibSanctionedLock.depositLockedFromVault(fromUser, seller, loanId, asset, amount, OutflowReason.SELLER_CLAIM);
        LibSellerPayAuth.clear(loanId, seller);
    }

    function _withdraw(uint256 loanId, address seller, address asset) private returns (uint256 amount) {
        amount = LibEncumbrance.releaseSellerInterest(loanId, seller, asset);
        if (amount == 0) return 0;
        // Payout rule (2026-11-19): into the seller's own free balance, in the
        // vault that already holds it; the seller's Withdraw takes it out.
        LibVaultOutflow.releaseOwn(seller, LibVaultOutflow.ERC20, asset, 0, amount, loanId, OutflowReason.SELLER_CLAIM);
        emit SellerInterestWithdrawn(loanId, seller, asset, amount);
    }
}
