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
    function lienFunded(address asset, uint256 loanId, uint256 positionTokenId, uint256 amount, uint256 face) external;
    function lienRenew(address asset, uint256 loanId, uint256 amount, uint256 finalPrincipal, bool closes)
        external
        returns (uint256 setAside);
    function lienFundingClosed(uint256 loanId) external;
    function lienReturnPaid(address asset, uint256 loanId, uint256 amount) external;
    function lienPrincipalBack(address asset, uint256 loanId, uint256 positionTokenId, uint256 amount) external;
    function lienAdvance(address asset, uint256 loanId, uint256 principal, bool taken) external;
    function lienAdvanceOwed(address asset, uint256 loanId, uint256 from, uint256 to) external;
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
    ///         up for it in this transaction, at most `amount`, against the
    ///         loan's outstanding principal `face`, for the lender position
    ///         `positionTokenId` it bought.
    function lienFunded(
        address user,
        address asset,
        uint256 loanId,
        uint256 positionTokenId,
        uint256 amount,
        uint256 face
    ) internal {
        IVaultLedgerWrite(vaultOf(user)).ledger(
            abi.encodeCall(IVaultLedgerCode.lienFunded, (asset, loanId, positionTokenId, amount, face))
        );
    }

    /// @notice #3379 B3 part 2c-3b — renew `amount` the loan `loanId`
    ///         returned into `user`'s lending balance in `asset`, within the
    ///         standing terms its owner signed. The vault counts as principal
    ///         only what it recorded as arrived ({lienPrincipalBack}); the
    ///         rest is interest. `closes` ends the loan's record, with
    ///         `finalPrincipal` the principal its final repayment paid.
    ///         `setAside` is what the vault set aside: the whole amount, or
    ///         only its principal where the owner's terms do not renew
    ///         interest (the interest then stays free in the vault).
    function lienRenew(address user, address asset, uint256 loanId, uint256 amount, uint256 finalPrincipal, bool closes)
        internal
        returns (uint256 setAside)
    {
        return abi.decode(
            IVaultLedgerEntry(vaultOf(user)).ledger(
                abi.encodeCall(IVaultLedgerCode.lienRenew, (asset, loanId, amount, finalPrincipal, closes))
            ),
            (uint256)
        );
    }

    /// @notice #3379 B3 part 2c-3b — `amount` the loan `loanId` returned
    ///         into `user`'s vault was paid out to its holder, not renewed.
    ///         The vault counts its principal, as {lienRenew} reads it, as
    ///         accounted for. A loan the vault holds no record of, or a
    ///         user with no vault, is left as it is.
    function lienReturnPaid(address user, address asset, uint256 loanId, uint256 amount) internal {
        address vault = LibVaipakam.storageSlot().userVaipakamVaults[user];
        if (vault == address(0)) return;
        IVaultLedgerWrite(vault).ledger(
            abi.encodeCall(IVaultLedgerCode.lienReturnPaid, (asset, loanId, amount))
        );
    }

    /// @notice #3379 B3 part 2c-3b — `amount` of the principal of the loan
    ///         `loanId` arrived for the lender side, into `user`'s vault, for
    ///         the lender position `positionTokenId`. A position the vault
    ///         holds no record of funding, or a user with no vault, is left
    ///         as it is. Reached only through
    ///         `LibLenderSide.notePrincipalArrived`.
    function lienPrincipalBack(address user, address asset, uint256 loanId, uint256 positionTokenId, uint256 amount)
        internal
    {
        address vault = LibVaipakam.storageSlot().userVaipakamVaults[user];
        if (vault == address(0)) return;
        IVaultLedgerWrite(vault).ledger(
            abi.encodeCall(IVaultLedgerCode.lienPrincipalBack, (asset, loanId, positionTokenId, amount))
        );
    }

    /// @notice #3379 B3 part 2c-3b — `user`, the holder of the loan
    ///         `loanId`, took an advance of `principal` of its principal
    ///         (`taken`) or repaid that much of it from their own money. The
    ///         funding vault counts an advance as principal back outside a
    ///         renewal. A user with no vault, or a loan its vault keeps no
    ///         record of, is left as it is.
    function lienAdvance(address user, address asset, uint256 loanId, uint256 principal, bool taken) internal {
        address vault = LibVaipakam.storageSlot().userVaipakamVaults[user];
        if (vault == address(0)) return;
        IVaultLedgerWrite(vault).ledger(
            abi.encodeCall(IVaultLedgerCode.lienAdvance, (asset, loanId, principal, taken))
        );
    }

    /// @notice #3379 B3 part 2c-3b — the principal of an advance `user`'s
    ///         lending balance funded against `loanId` moved from `from` to
    ///         `to`: the vault counts what is out in that balance's exposure.
    function lienAdvanceOwed(address user, address asset, uint256 loanId, uint256 from, uint256 to) internal {
        address vault = LibVaipakam.storageSlot().userVaipakamVaults[user];
        if (vault == address(0)) return;
        IVaultLedgerWrite(vault).ledger(
            abi.encodeCall(IVaultLedgerCode.lienAdvanceOwed, (asset, loanId, from, to))
        );
    }

    /// @notice #3379 B3 part 2c-3b — the loan `loanId` left its slot: end
    ///         `user`'s vault's record of funding it (only ever shrinks).
    function lienFundingClosed(address user, uint256 loanId) internal {
        IVaultLedgerWrite(vaultOf(user)).ledger(abi.encodeCall(IVaultLedgerCode.lienFundingClosed, (loanId)));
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
