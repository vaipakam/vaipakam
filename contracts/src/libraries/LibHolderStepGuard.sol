// src/libraries/LibHolderStepGuard.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLienTypes} from "../vault/LibVaultLienTypes.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {LibReentrancyGuard} from "./LibReentrancyGuard.sol";
import {LibLienDraw} from "./LibLienDraw.sol";
import {LibListingEscrow} from "./LibListingEscrow.sol";
import {LibGraceSale} from "./LibGraceSale.sol";
import {LibNftSale} from "./LibNftSale.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaultOutflowTypes, OutflowReason} from "../vault/VaultOutflowTypes.sol";

/**
 * @title  LibHolderStepGuard
 * @notice #4211 — the ONE rule for a movement out of a vault that a loan's
 *         borrower side may have chosen. It is judged by the movement's
 *         SHAPE, never by a list of routes: a movement (an outflow or a
 *         grant) that leaves vault V and names loan L, where V's owner holds
 *         L's borrower token or is L's stored borrower, is a holder step. A
 *         holder step waits until the withdrawal delay in force for V's owner
 *         (`LibWithdrawalDelay`) has passed since the later of L's opening and
 *         the time the current holder took the borrower token, and is refused
 *         while V's account (or the token's holder) is locked.
 *
 *         Deny by default. A movement of that shape is exempt only when
 *         - its class returns the value to the owner's own side
 *           ({_returnsToOwnerSide}: the owner's own wallet or allowlisted
 *           address, its own free balance, or the borrower token's current
 *           holder, checked to BE the borrower token), or
 *         - its reason is on ONE closed list of steps the platform forces
 *           ({isForced}), defined here and nowhere else, or
 *         - it is the order-taker lot of a grace-period order anyone posted
 *           (#3334, a forced close), or
 *         - it draws money a lien had committed to the lender side in the
 *           same transaction ({LibLienDraw}): a payment reserve's draw, a
 *           parked repayment leg's release.
 *         A new route, whatever its reason, is covered without a change here.
 *
 *         A movement whose `ref` is not a loan names none: an offer's refund,
 *         principal or fee shares ({_namesOffer}); an ERC-1155 listing lot of
 *         an offer (its listing key says so); a conduit grant over an NFT that
 *         is not the loan's collateral (the pre-loan listing of an offer, whose
 *         ref is the offer). A movement into the Diamond, or a grant, with no
 *         `ref` at all is refused unless its reason is on the closed list of
 *         steps that concern no loan ({isNoLoan}), so a loan route cannot dodge
 *         the rule by leaving its loan unnamed.
 * @dev    Asked in ONE place: the vault outflow policy host
 *         (`VaultOutflowFacet`) calls {checkOutflow} for every outflow and
 *         {checkGrant} for every grant, before anything moves. A standing
 *         instruction's run reads {blocker} through the host's view
 *         (`holderStepBlocker`) to skip with its reason. The build check
 *         `check-holder-step-reasons.mjs` holds the lists to the facets
 *         allowed to use them.
 */
library LibHolderStepGuard {
    /// @notice No blocker: the step may run now.
    uint8 internal constant OPEN = 0;
    /// @notice The paying account or the borrower side's holder is locked.
    uint8 internal constant LOCKED = 1;
    /// @notice The borrower side is newly held: the step opens at `opensAt`.
    uint8 internal constant NEWLY_HELD = 2;

    // ─── The closed lists ────────────────────────────────────────────────

    /// @notice Whether `reason` is a step the platform forces on a loan, which
    ///         never waits: a liquidation and its legs, a default's transfer
    ///         of collateral, the fallback retry's sale, a claim, a prior
    ///         seller's claim, a rental's settlement at default
    ///         or by the day, a recovery's clawback or sweep, and a
    ///         consolidation's two-leg move of collateral into the borrower
    ///         token's current holder's vault (the owner's own side), and
    ///         VPFI into the platform's recycle bucket (a fee tariff or the
    ///         notification fee: no party of the loan receives it), and the
    ///         treasury's own share of a step (`FEE`, written only by the
    ///         treasury fee host and paid only to the treasury): the share
    ///         follows the step it belongs to, whose own payment is judged
    ///         here, so a rental's return or a reserve's payment is never
    ///         stopped by its fee. The ONE
    ///         list; no holder-chosen route may carry these reasons
    ///         (`check-holder-step-reasons.mjs` pins each to its facets).
    function isForced(uint8 reason) internal pure returns (bool) {
        return reason == OutflowReason.LIQUIDATION || reason == OutflowReason.DEFAULT_TRANSFER
            || reason == OutflowReason.SWAP || reason == OutflowReason.CLAIM
            || reason == OutflowReason.SELLER_CLAIM || reason == OutflowReason.RENTAL
            || reason == OutflowReason.CLAWBACK || reason == OutflowReason.RECOVERY_SWEEP
            || reason == OutflowReason.CONSOLIDATION || reason == OutflowReason.RECYCLE
            || reason == OutflowReason.FEE;
    }

    /// @notice Whether `reason` may draw on a lien-release credit
    ///         ({LibLienDraw}): a payment reserve's draw, a parked leg's
    ///         release. Without a credit covering it, the movement is judged
    ///         like any other.
    function isLienDraw(uint8 reason) internal pure returns (bool) {
        return reason == OutflowReason.STANDING_INSTRUCTION || reason == OutflowReason.REPAYMENT;
    }

    /// @notice Whether `reason` concerns no loan, so a movement into the
    ///         Diamond may carry no `ref`: VPFI into the recycle bucket for a
    ///         perk. The closed list; a grant has none.
    function isNoLoan(uint8 reason) internal pure returns (bool) {
        return reason == OutflowReason.RECYCLE;
    }

    // ─── The rule ────────────────────────────────────────────────────────

    /// @notice Judge outflow `o` from `user`'s vault: return when it is no
    ///         holder step or is exempt, else enforce the wait and the lock.
    function checkOutflow(address user, VaultOutflowTypes.Outflow memory o) internal {
        if (o.ref == 0) {
            if (o.class_ == VaultOutflowTypes.OutflowClass.DiamondTransient && !isNoLoan(o.reason)) {
                revert IVaipakamErrors.OutflowLoanUnnamed(uint8(o.class_), o.reason);
            }
            return;
        }
        if (_namesOffer(o.class_, o.reason)) return;
        if (
            o.class_ == VaultOutflowTypes.OutflowClass.ListingEscrow
                && bytes32(o.positionToken) != LibListingEscrow.key(false, o.ref)
        ) return;
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[o.ref];
        if (!_holdsBorrowerSide(user, loan)) return;
        if (_returnsToOwnerSide(o, loan)) return;
        if (isForced(o.reason)) return;
        // #3334 — an ERC-1155 lot on its way into the grace-period sale's own
        // order, which anyone posted: the same forced close as in {checkGrant}.
        if (o.class_ == VaultOutflowTypes.OutflowClass.ListingEscrow && LibNftSale.isForcedOrder(o.ref)) return;
        if (isLienDraw(o.reason) && LibLienDraw.consume(user, o.asset, o.amount)) return;
        enforce(loan, user, LibReentrancyGuard.actor());
    }

    /// @notice Judge grant `g` over `user`'s vault the same way. A grant has
    ///         no reason, so none is forced: a grant that names a loan from its
    ///         borrower side's vault always waits. Its lien class says whether
    ///         `ref` is a loan or an offer no loan opened from yet; the policy
    ///         host checks that lien is live and covers the grant. A grant
    ///         serves an order somebody else fills, so no wallet acts in it.
    function checkGrant(address user, VaultOutflowTypes.Grant calldata g) internal view {
        if (g.ref == 0) revert IVaipakamErrors.GrantLoanUnnamed(uint8(g.class_));
        // A grant drawn on an offer's own lien names no loan.
        if (g.lienClass != LibVaultLienTypes.COLLATERAL) return;
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[g.ref];
        if (!_holdsBorrowerSide(user, loan)) return;
        // #3334 — the lot of a grace-period order posted by ANYONE is a forced
        // close, not a step the holder chose: the platform sized and priced it
        // under the default's own rules, the order pays only the Diamond, and
        // the fill repays the loan. Like the other forced steps it neither
        // waits nor stops for a lock. Only GraceSaleFacet writes the order,
        // and only the intent fill's pre-hook opens this grant class for it.
        if (
            g.class_ == VaultOutflowTypes.GrantClass.OrderTaker && LibGraceSale.isForcedOrder(g.ref)
        ) return;
        // The same for the grace-period sale's own order on the loan's NFT
        // ({LibNftSale}): anyone posted it, and its fill closes the loan.
        if (g.class_ == VaultOutflowTypes.GrantClass.Conduit && LibNftSale.isForcedOrder(g.ref)) return;
        enforce(loan, user, address(0));
    }

    /// @notice When a holder step on `loanId` opens: the withdrawal delay in
    ///         force for `payer` after the later of the loan's opening and the
    ///         current holder's receipt of the borrower token (written by the
    ///         position token contract on every mint, transfer and recovery).
    function opensAt(uint256 loanId, address payer) internal view returns (uint256) {
        return _opensAt(LibVaipakam.storageSlot().loans[loanId], payer);
    }

    /// @notice What stops a holder step on `loanId` paid from `payer`'s vault
    ///         now: {OPEN}, {LOCKED} or {NEWLY_HELD} (with the time it opens).
    ///         Lock first: a locked account waits for its unlock whatever the
    ///         time. {OPEN} also when `payer` holds no borrower side of it.
    ///         `acting` is the wallet that takes the step itself, or zero for
    ///         a fill or an automatic run ({_held}).
    function blocker(uint256 loanId, address payer, address acting) internal view returns (uint8 code, uint256 at) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!_holdsBorrowerSide(payer, loan)) return (OPEN, 0);
        (code,, at) = _state(loan, payer, acting);
    }

    /// @notice Refuse a holder step on `loan` paid from `payer`'s vault unless
    ///         it is open: a lock as `PositionNftsLocked(account)`, a newly
    ///         held side as `BorrowerSideNewlyHeld(loanId, opensAt)`.
    /// @param  loan   The loan.
    /// @param  payer  The account whose vault pays.
    /// @param  acting The wallet that takes the step itself. Zero where the
    ///                step is somebody else's to finish: an order or a listing
    ///                (when it is placed and when it is filled) and an
    ///                automatic run.
    function enforce(LibVaipakam.Loan storage loan, address payer, address acting) internal view {
        bytes memory r = _refusal(loan, payer, acting);
        if (r.length != 0) {
            assembly ("memory-safe") {
                revert(add(r, 0x20), mload(r))
            }
        }
    }

    /// @notice What {enforce} would raise now for a holder step on `loanId`
    ///         paid from `payer`'s vault, ABI-encoded, or empty when it is
    ///         open or `payer` holds no borrower side of the loan. For the
    ///         previews: the same rule, so they cannot disagree with it.
    ///         `acting` is who would take the step.
    function refusal(uint256 loanId, address payer, address acting) internal view returns (bytes memory) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!_holdsBorrowerSide(payer, loan)) return "";
        return _refusal(loan, payer, acting);
    }

    /// @dev The one rule, in its order: the payer's lock, the borrower
    ///      token holder's lock, then the wait. `account` is the one the lock
    ///      is on; `at` is when the wait ends (0 for a lock).
    function _state(LibVaipakam.Loan storage loan, address payer, address acting)
        private
        view
        returns (uint8 code, address account, uint256 at)
    {
        if (_held(payer, acting)) return (LOCKED, payer, 0);
        address holder = LibPositionNFT.holderOrZero(loan.borrowerTokenId);
        if (holder != address(0) && holder != payer && _held(holder, acting)) return (LOCKED, holder, 0);
        at = _opensAt(loan, payer);
        if (block.timestamp < at) code = NEWLY_HELD;
    }

    /// @dev {_state} as the error a refused step raises; empty when open.
    function _refusal(LibVaipakam.Loan storage loan, address payer, address acting)
        private
        view
        returns (bytes memory)
    {
        (uint8 code, address account, uint256 at) = _state(loan, payer, acting);
        if (code == LOCKED) return abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, account);
        if (code == NEWLY_HELD) {
            return abi.encodeWithSelector(IVaipakamErrors.BorrowerSideNewlyHeld.selector, loan.id, at);
        }
        return "";
    }

    /// @notice Refuse, as `PositionNftsLocked(holder)`, a step on `holder`'s
    ///         position that `acting` takes while the guard's lock part stands
    ///         ({_held}): for a step that asks before it moves anything.
    function requireNotHeld(address holder, address acting) internal view {
        if (_held(holder, acting)) revert LibProtectedAccount.PositionNftsLocked(holder);
    }

    /// @notice {blocker} for an automatic run (nobody acts), read through its
    ///         one host (the vault outflow policy's `holderStepBlocker`), so a
    ///         facet that only needs to know whether to skip carries no copy
    ///         of the rule. Bubbles the host's revert.
    function blockerViaHost(uint256 loanId, address payer) internal view returns (uint8 code, uint256 at) {
        (bool ok, bytes memory ret) = address(this).staticcall(
            abi.encodeWithSignature("holderStepBlocker(uint256,address)", loanId, payer)
        );
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        return abi.decode(ret, (uint8, uint256));
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    /// @dev Whether `account` holds `loan`'s borrower token or is its stored
    ///      borrower. False for a `ref` that is no loan.
    function _holdsBorrowerSide(address account, LibVaipakam.Loan storage loan) private view returns (bool) {
        if (loan.id == 0) return false;
        if (account == loan.borrower) return true;
        return account == LibPositionNFT.holderOrZero(loan.borrowerTokenId);
    }

    /// @dev The classes that return the value to the paying owner's own side:
    ///      its own wallet (Owner), an address it allowlisted, its own free
    ///      balance (OwnRelease), and the borrower token's current holder
    ///      (PositionHolder or Consolidation, whose payee the policy resolves
    ///      from the token; exempt only when that token IS the loan's
    ///      borrower token, so it cannot name the lender side's).
    function _returnsToOwnerSide(VaultOutflowTypes.Outflow memory o, LibVaipakam.Loan storage loan)
        private
        view
        returns (bool)
    {
        VaultOutflowTypes.OutflowClass c = o.class_;
        if (
            c == VaultOutflowTypes.OutflowClass.Owner || c == VaultOutflowTypes.OutflowClass.OwnerAllowlisted
                || c == VaultOutflowTypes.OutflowClass.OwnRelease
        ) return true;
        return (c == VaultOutflowTypes.OutflowClass.PositionHolder || c == VaultOutflowTypes.OutflowClass.Consolidation)
            && o.positionToken == loan.borrowerTokenId;
    }

    /// @dev The movements whose `ref` is an offer, never a loan: an offer's
    ///      refund to its token's holder, a new loan's principal at accept and
    ///      the initiation fee's integrator and inviter shares (their classes),
    ///      and the matcher's cut at accept (reason INCENTIVE, which only the
    ///      accept carries; a liquidation's matcher fee is LIQUIDATION).
    function _namesOffer(VaultOutflowTypes.OutflowClass c, uint8 reason) private pure returns (bool) {
        return c == VaultOutflowTypes.OutflowClass.OfferHolder || c == VaultOutflowTypes.OutflowClass.PrincipalToBorrower
            || c == VaultOutflowTypes.OutflowClass.IntegratorShare || c == VaultOutflowTypes.OutflowClass.ReferralShare
            || reason == OutflowReason.INCENTIVE;
    }

    function _opensAt(LibVaipakam.Loan storage loan, address payer) private view returns (uint256) {
        uint256 since = LibPositionNFT.heldSince(loan.borrowerTokenId);
        // The loan's opening, which an extension leaves alone (`startTime`
        // moves with the term). A loan with no record of it uses its start.
        uint256 opened = loan.lifTermOrigin;
        if (opened == 0) opened = loan.startTime;
        if (since < opened) since = opened;
        return since + _withdrawalDelayOf(payer);
    }

    /// @dev The withdrawal delay in force for `payer`, from its one host.
    function _withdrawalDelayOf(address payer) private view returns (uint256) {
        (bool ok, bytes memory ret) =
            address(this).staticcall(abi.encodeWithSignature("withdrawalDelayOf(address)", payer));
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        return abi.decode(ret, (uint256));
    }

    /// @dev The lock part of the rule. A lock or a recovery holds `account`
    ///      for everybody. A replaced account is held too, except for a step
    ///      its new wallet, the owner on record, takes itself: an order the
    ///      replaced wallet placed, a consent it gave and an automatic run
    ///      stay stopped, so `acting` is zero there and never opens it.
    function _held(address account, address acting) private view returns (bool) {
        if (LibProtectedAccount.positionExit(account) != LibProtectedAccount.PositionExit.Held) return false;
        if (LibProtectedAccount.raiseHold(account) != LibProtectedAccount.RaiseHold.None) return true;
        return acting == address(0) || acting != LibProtectedAccount.manager(account);
    }
}
