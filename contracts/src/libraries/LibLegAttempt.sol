// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibListingEscrow} from "./LibListingEscrow.sol";
import {LibGasRefusal} from "./LibGasRefusal.sol";
import {LibPriceGuard} from "./LibPriceGuard.sol";
import {LibTierRecord} from "./LibTierRecord.sol";
import {LibRevert} from "./LibRevert.sol";
import {LibEncumbrance} from "./LibEncumbrance.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";

/// @title  LibLegAttempt
/// @notice #3669 — the one attempt rule for a settlement leg a token may
///         refuse: a self-call given exactly {ATTEMPT_GAS}, made only when
///         that much can reach it. Shared by `SettlementLegFacet` (the lender
///         side's legs) and `TreasuryParkFacet` (the treasury's share), so
///         both park on the same terms.
library LibLegAttempt {
    /// @notice The gas each attempt to move a leg is given: exactly this,
    ///         well above a vault-to-vault move that also creates the payee's
    ///         vault. A treasury leg values its fee for the fee log, a
    ///         Diamond self-call that must be able to hand the price guard
    ///         its whole read budget, so the figure is that self-call's
    ///         headroom ({LibPriceGuard.SELF_READ_GAS}) plus the room the
    ///         move itself needs; it moves with the guard's figure (#4003)
    ///         and is headroom, not gas spent. The tier-record refresh a
    ///         VPFI move triggers (#1820) is not part of it: the attempt
    ///         defers it (LibTierRecord deferral) and {attempt} runs it after
    ///         a successful move, in the settling frame, so a stale record
    ///         cannot make a deliverable leg park.
    uint256 internal constant ATTEMPT_GAS =
        (LibPriceGuard.SELF_READ_GAS * 64) / 63 + LibPriceGuard.CALL_OVERHEAD_GAS + 400_000;
    /// @dev `VaipakamDiamond.FunctionDoesNotExist()`: no facet hosts the call.
    bytes4 private constant FUNCTION_DOES_NOT_EXIST = 0xa9ad62f8;
    /// @dev The CALL's own cost that the 63/64 rule applies after.
    uint256 private constant CALL_OVERHEAD_GAS = 20_000;

    /// @notice Less gas was left than an attempt is given; the step reverts so
    ///         a deliverable leg can never be parked by withholding gas.
    error SettlementAttemptOutOfGas();

    /// @dev One attempt with exactly {ATTEMPT_GAS}, made only when that much
    ///      can reach it. The tier records of the owners whose VPFI the move
    ///      changed are refreshed after it, here, outside the allowance; a
    ///      move that reverted noted no one. #3396 — a move that arrived short
    ///      (`TokenDeliveryShort`) is not a token refusing the payee: the
    ///      payee would be paid in full later from a park the token already
    ///      shrank. It surfaces as the refusal it is, never parked.
    ///      #4211 — the same holds for the vault outflow policy's holder-step
    ///      guard: a step it refuses (a newly held borrower side, a lock, a
    ///      movement or grant naming no loan) is the platform declining the
    ///      step, not a token refusing a payee, so it surfaces and is never
    ///      parked. Parking it would book the leg as paid and let its release
    ///      (a lien draw the guard admits) carry the refused step through.
    function attempt(bytes memory data) internal returns (bool ok, bytes memory ret) {
        if (gasleft() < ATTEMPT_GAS + ATTEMPT_GAS / 63 + CALL_OVERHEAD_GAS) revert SettlementAttemptOutOfGas();
        LibTierRecord.beginDeferral();
        (ok, ret) = address(this).call{gas: ATTEMPT_GAS}(data);
        if (!ok && ret.length >= 4 && _neverParked(bytes4(ret))) {
            LibRevert.bubbleOnFailureTyped(false, ret, bytes4(ret));
        }
        address[] memory owners = LibTierRecord.endDeferral();
        for (uint256 i; i < owners.length; ++i) {
            LibTierRecord.refresh(owners[i]);
        }
    }

    /// @dev The refusals an attempt surfaces instead of parking: a short
    ///      delivery (#3396) and the holder-step guard's refusals (#4211).
    function _neverParked(bytes4 sel) private pure returns (bool) {
        return sel == IVaipakamErrors.TokenDeliveryShort.selector
            || sel == IVaipakamErrors.BorrowerSideNewlyHeld.selector
            || sel == LibProtectedAccount.PositionNftsLocked.selector
            || sel == IVaipakamErrors.OutflowLoanUnnamed.selector
            || sel == IVaipakamErrors.GrantLoanUnnamed.selector;
    }

    /// @dev A failed attempt to move `amount` of `asset` out of `owner`'s vault
    ///      counts as the token's own refusal only when the route exists, the
    ///      attempt was not short of gas, and the vault still holds the whole
    ///      amount. Anything else surfaces as it is. The one test of the basket
    ///      moves a token may refuse (a leg's pull for a forced sale, a lender
    ///      slice, a borrower rest, a leg brought to a new holder).
    function requireTokenRefused(address owner, address asset, uint256 amount, bytes memory ret) internal view {
        address vault = LibVaipakam.storageSlot().userVaipakamVaults[owner];
        requireRefused(vault != address(0) && IERC20(asset).balanceOf(vault) >= amount, ret);
    }

    /// @dev The same test for a caller that read for itself whether the vault
    ///      still holds everything the attempt would have moved (`held`).
    function requireRefused(bool held, bytes memory ret) internal pure {
        if (!held || (ret.length >= 4 && bytes4(ret) == FUNCTION_DOES_NOT_EXIST) || LibGasRefusal.isNamed(ret)) {
            LibRevert.bubbleOnFailureTyped(false, ret, IVaipakamErrors.VaultTransferFailed.selector);
        }
    }

    /// @dev Whether `owner`'s vault still holds `amount` of an asset of `kind`
    ///      (the outflow kinds: 0 ERC-20, 1 ERC-721, 2 ERC-1155), for
    ///      {requireRefused} on a leg of any kind. A multi-unit lot in the
    ///      vault's own locker of a listing of loan `ref` (of offer `ref` where
    ///      `offerKeyed`) counts as held.
    function vaultHolds(
        address owner,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bool offerKeyed,
        uint256 ref
    ) internal view returns (bool) {
        address vault = LibVaipakam.storageSlot().userVaipakamVaults[owner];
        if (kind == 0) return IERC20(asset).balanceOf(vault) >= amount;
        if (kind == 1) return IERC721(asset).ownerOf(tokenId) == vault;
        return IERC1155(asset).balanceOf(vault, tokenId)
            + LibListingEscrow.heldFor(vault, offerKeyed, ref, asset, tokenId) >= amount;
    }

    /// @dev #3396 PK-1 — the one classifier for a leg held in `owner`'s own
    ///      vault whose attempt failed: it is parked only when the vault's
    ///      FREE balance (what no lien, reserve, hold-back or refinance park
    ///      claims) covers the whole leg. A shortfall of free balance surfaces
    ///      as it always did: `ret` bubbled, or `fallbackSelector` when the
    ///      attempt returned nothing. A refusal while free balance covers the
    ///      leg is parked, whatever refused it. Parking on a shortfall would
    ///      book the obligation as paid against tokens another lien holds.
    function requireTokenRefusedInVault(
        address owner,
        address asset,
        uint256 amount,
        bytes memory ret,
        bytes4 fallbackSelector
    ) internal view {
        if (LibEncumbrance.vaultFree(owner, true, asset, 0) < amount) {
            LibRevert.bubbleOnFailureTyped(false, ret, fallbackSelector);
        }
    }
}
