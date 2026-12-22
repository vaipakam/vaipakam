// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibVaultLienTypes} from "../vault/LibVaultLienTypes.sol";

/// @dev The vault entry the Diamond uses for a vault's balance record.
interface IVaultLedgerEntry {
    function ledger(bytes calldata data) external returns (bytes memory);
}

/// @dev The same entry (same selector) declared without its return value,
///      for the write: `adjust` returns nothing, so the Diamond decodes
///      nothing. Saves the return decoder in every facet that books.
interface IVaultLedgerWrite {
    function ledger(bytes calldata data) external;
}

/// @dev The ledger code's one write, encoded by selector only.
interface IVaultLedgerCode {
    function adjust(uint8 figure, address asset, uint256 tokenId, uint256 amount, bool up) external;
    function figures(address asset, uint256 tokenId) external view returns (uint256, uint256, uint256);
    function lienAdjust(uint8 class_, uint256 ref, address asset, uint256 tokenId, uint256 amount, bool up)
        external;
    function lienRekey(uint8 class_, uint256 fromRef, uint256 toRef) external;
    function lienOpenBasket(uint8 class_, uint256 ref, LibVaultLienTypes.Leg[] calldata legs) external;
    function setCollateralTerms(uint256 loanId, LibVaultLienTypes.Lien calldata terms) external;
    function lienFunded(address asset, uint256 loanId, uint256 amount) external;
    function lienRenew(address asset, uint256 loanId, uint256 amount, uint256 principalLeft, bool closes)
        external;
    function lienFundingClosed(uint256 loanId) external;
    function refillReserve(uint256 borrowingId, uint256 amount) external;
    function endRefillRule(uint256 borrowingId) external;
    function refillRoomOf(uint256 borrowingId) external view returns (LibVaultLienTypes.RefillRoom memory);
}

/**
 * @title  LibVaultLedger
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B3 — the Diamond's one route to a vault's balance record
 *         (VaultOutflowPolicyDesign §3.7.2 item 1). The record lives in the
 *         vault; the Diamond keeps no copy. Every booking the Diamond used to
 *         make in its own tracked-holding and encumbered figures is made here,
 *         in the vault, and every read of those figures reads the vault.
 */
library LibVaultLedger {
    uint8 internal constant TRACKED = 0;
    uint8 internal constant LIENED = 1;
    uint8 internal constant HELD = 2;

    /// @notice A booking for an account that has no vault. Every figure
    ///         describes tokens in a vault, so this is an upstream bug.
    error LedgerVaultMissing(address user);
    /// @notice A vault's record could not be read.
    error LedgerReadFailed(address user);

    /// @notice #4534 — the platform ended `owner`'s refill rule on the
    ///         collateral reserve of `borrowingId`, because of a fact only it
    ///         sees. Emitted beside the vault's own `RefillRuleEnded`, so the
    ///         owner can be told without watching each vault; an owner ending
    ///         their own rule emits the vault's event alone.
    /// @param commitment The signed rule that ended.
    /// @param reason     1 a loan of the borrowing changed holder, 2 the
    ///                   reserve is to hold another asset.
    /// @custom:event-category state-change/vault-mutation
    event RefillRuleEndedByPlatform(
        uint256 indexed borrowingId, address indexed owner, bytes32 commitment, uint8 reason
    );

    /// @notice {RefillRuleEndedByPlatform} reasons.
    uint8 internal constant REFILL_END_HOLDER_CHANGED = 1;
    uint8 internal constant REFILL_END_ASSET_CHANGED = 2;

    /// @notice Raise or lower one figure of `user`'s vault record.
    function adjust(address user, uint8 figure, address asset, uint256 tokenId, uint256 amount, bool up) internal {
        if (amount == 0) return;
        IVaultLedgerWrite(vaultOf(user)).ledger(
            abi.encodeCall(IVaultLedgerCode.adjust, (figure, asset, tokenId, amount, up))
        );
    }

    /// @notice #3379 B3 part 2 — raise or lower the lien of `class_` for
    ///         `ref` in `user`'s vault, and its liened figure with it.
    function lienAdjust(
        address user,
        uint8 class_,
        uint256 ref,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bool up
    ) internal {
        if (amount == 0) return;
        IVaultLedgerWrite(vaultOf(user)).ledger(
            abi.encodeCall(IVaultLedgerCode.lienAdjust, (class_, ref, asset, tokenId, amount, up))
        );
    }

    /// @notice #4537 part B — open the basket lien of `class_` for `ref` in
    ///         `user`'s vault: one lien naming each leg's asset with its
    ///         amount and loan-to-value limit. Later leg changes are
    ///         {lienAdjust} naming the leg's asset.
    function lienOpenBasket(address user, uint8 class_, uint256 ref, LibVaultLienTypes.Leg[] memory legs) internal {
        IVaultLedgerWrite(vaultOf(user)).ledger(abi.encodeCall(IVaultLedgerCode.lienOpenBasket, (class_, ref, legs)));
    }

    /// @notice Move `user`'s vault's lien of `class_` from `fromRef` to `toRef`.
    function lienRekey(address user, uint8 class_, uint256 fromRef, uint256 toRef) internal {
        IVaultLedgerWrite(vaultOf(user)).ledger(abi.encodeCall(IVaultLedgerCode.lienRekey, (class_, fromRef, toRef)));
    }

    /// @notice #3379 B3 part 2c-3c — state, once, the terms of the loan
    ///         behind `user`'s collateral lien for `loanId`. A lien opened
    ///         under the owner's accepted commitment checks them against what
    ///         the owner signed (`VaultLedger.setCollateralTerms`).
    function setCollateralTerms(address user, uint256 loanId, LibVaultLienTypes.Lien memory terms) internal {
        IVaultLedgerWrite(vaultOf(user)).ledger(abi.encodeCall(IVaultLedgerCode.setCollateralTerms, (loanId, terms)));
    }

    /// @notice #3379 B3 part 2c-3b — `user`'s lending balance in `asset`
    ///         funded the loan `loanId`: the vault records what the row gave
    ///         up for it in this transaction, at most `amount`.
    function lienFunded(address user, address asset, uint256 loanId, uint256 amount) internal {
        IVaultLedgerWrite(vaultOf(user)).ledger(abi.encodeCall(IVaultLedgerCode.lienFunded, (asset, loanId, amount)));
    }

    /// @notice #3379 B3 part 2c-3b — renew `amount` the loan `loanId`
    ///         returned into `user`'s lending balance in `asset`, within the
    ///         standing terms its owner signed. `principalLeft` is what of
    ///         the loan's principal is still out (the rest of a return beyond
    ///         the principal it gave back is interest); `closes` ends the
    ///         loan's record.
    function lienRenew(address user, address asset, uint256 loanId, uint256 amount, uint256 principalLeft, bool closes)
        internal
    {
        IVaultLedgerWrite(vaultOf(user)).ledger(
            abi.encodeCall(IVaultLedgerCode.lienRenew, (asset, loanId, amount, principalLeft, closes))
        );
    }

    /// @notice #3379 B3 part 2c-3b — the loan `loanId` left its slot: end
    ///         `user`'s vault's record of funding it (only ever shrinks).
    function lienFundingClosed(address user, uint256 loanId) internal {
        IVaultLedgerWrite(vaultOf(user)).ledger(abi.encodeCall(IVaultLedgerCode.lienFundingClosed, (loanId)));
    }

    /// @notice #4534 — refill `user`'s collateral reserve of `borrowingId`
    ///         by `amount` from their free balance, within their refill rule
    ///         (the vault refuses anything past it). Moves no token.
    function refillReserve(address user, uint256 borrowingId, uint256 amount) internal {
        IVaultLedgerWrite(vaultOf(user)).ledger(abi.encodeCall(IVaultLedgerCode.refillReserve, (borrowingId, amount)));
    }

    /// @notice #4534 — end `user`'s refill rule on `borrowingId` for a fact
    ///         only the platform sees (`reason`: the `REFILL_END_*`
    ///         constants). The one place a rule ends without its owner; does
    ///         nothing when no rule stands.
    function endRefillRule(address user, uint256 borrowingId, uint8 reason) internal {
        LibVaultLienTypes.Refill memory rule = refillRoomOf(user, borrowingId).rule;
        if (rule.commitment == bytes32(0) || rule.ended) return;
        emit RefillRuleEndedByPlatform(borrowingId, user, rule.commitment, reason);
        IVaultLedgerWrite(vaultOf(user)).ledger(abi.encodeCall(IVaultLedgerCode.endRefillRule, (borrowingId)));
    }

    /// @notice #4534 — `user`'s refill rule on `borrowingId` and what a refill
    ///         may set aside now by their vault's own figures.
    function refillRoomOf(address user, uint256 borrowingId)
        internal
        view
        returns (LibVaultLienTypes.RefillRoom memory)
    {
        address vault = vaultOf(user);
        (bool ok, bytes memory ret) = vault.staticcall(
            abi.encodeCall(
                IVaultLedgerEntry.ledger, (abi.encodeCall(IVaultLedgerCode.refillRoomOf, (borrowingId)))
            )
        );
        if (!ok) revert LedgerReadFailed(user);
        return abi.decode(abi.decode(ret, (bytes)), (LibVaultLienTypes.RefillRoom));
    }

    /// @notice `user`'s vault; refuses an account that has none.
    function vaultOf(address user) internal view returns (address vault) {
        vault = LibVaipakam.storageSlot().userVaipakamVaults[user];
        if (vault == address(0)) revert LedgerVaultMissing(user);
    }

    /// @notice `user`'s vault record for one holding; zeros with no vault.
    function figures(address user, address asset, uint256 tokenId)
        internal
        view
        returns (uint256, uint256, uint256)
    {
        address vault = LibVaipakam.storageSlot().userVaipakamVaults[user];
        if (vault == address(0)) return (0, 0, 0);
        // The vault's `ledger` entry delegatecalls the read; a static call
        // keeps it a read.
        (bool ok, bytes memory ret) = vault.staticcall(
            abi.encodeCall(
                IVaultLedgerEntry.ledger, (abi.encodeCall(IVaultLedgerCode.figures, (asset, tokenId)))
            )
        );
        if (!ok) revert LedgerReadFailed(user);
        return abi.decode(abi.decode(ret, (bytes)), (uint256, uint256, uint256));
    }

    /// @notice What the platform put into `user`'s vault of this holding.
    function tracked(address user, address asset, uint256 tokenId) internal view returns (uint256 t) {
        (t,,) = figures(user, asset, tokenId);
    }

    /// @notice What liens hold of this holding in `user`'s vault.
    function liened(address user, address asset, uint256 tokenId) internal view returns (uint256 e) {
        (, e,) = figures(user, asset, tokenId);
    }

    /// @notice What `user`'s vault holds back of this holding for a stated
    ///         purpose that is not a lien: today the owner's queued payouts
    ///         under protected account mode (#3379 B3; the Diamond kept this
    ///         as `pendingPayoutEarmark` before).
    function held(address user, address asset, uint256 tokenId) internal view returns (uint256 h) {
        (,, h) = figures(user, asset, tokenId);
    }

    /// @notice Liened plus held, read in one call: what of this holding is
    ///         not the owner's to move.
    function bound(address user, address asset, uint256 tokenId) internal view returns (uint256) {
        (, uint256 l, uint256 h) = figures(user, asset, tokenId);
        return l + h;
    }
}
