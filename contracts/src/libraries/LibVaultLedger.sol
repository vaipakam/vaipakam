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
    function lienOpenBasket(uint8 class_, uint256 ref, LibVaultLienTypes.Leg[] calldata legs) external;
    // A loan's collateral lien as a whole (`VaultLoanLiens`, behind the same
    // entry).
    function lienEnd(uint256 loanId, uint256[] calldata left) external;
    function lienMoveOut(uint256 loanId) external returns (bytes memory row);
    function lienMoveIn(uint256 loanId, address fromVault, bytes calldata row) external;
    function lienReplace(uint256 fromLoan, uint256 toLoan) external;
    function lienFollow(uint256 loanId, uint256 principalOwed, uint256 otherToken) external;
    function setCollateralTerms(uint256 loanId, LibVaultLienTypes.Lien calldata terms) external;
    function restateCollateralTerms(uint256 loanId, LibVaultLienTypes.Lien calldata terms) external;
    function lienFunded(address asset, uint256 loanId, uint256 positionTokenId, uint256 amount, uint256 face) external;
    function lienRenew(address asset, uint256 loanId, uint256 amount, uint256 finalPrincipal, bool closes)
        external
        returns (uint256 setAside);
    function lienFundingClosed(uint256 loanId) external;
    function lienReturnPaid(address asset, uint256 loanId, uint256 amount) external;
    function lienPrincipalBack(address asset, uint256 loanId, uint256 positionTokenId, uint256 amount) external;
    function lienAdvance(address asset, uint256 loanId, uint256 principal, bool taken) external;
    function lienAdvanceOwed(address asset, uint256 loanId, uint256 from, uint256 to) external;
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
    /// @notice `user`'s vault holds no lien for loan `loanId`, though the
    ///         platform's record says collateral is under one there.
    error LoanLienMissing(uint256 loanId, address user);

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

    /// @notice End `user`'s collateral lien for `loanId`, naming what the
    ///         Diamond's record says is left under it (one figure, or one per
    ///         basket leg). The vault refuses any other figure than its own.
    function lienEnd(address user, uint256 loanId, uint256[] memory left) internal {
        IVaultLedgerWrite(vaultOf(user)).ledger(abi.encodeCall(IVaultLedgerCode.lienEnd, (loanId, left)));
    }

    /// @notice Move the collateral lien of `loanId`, which holds `amount` in
    ///         all by the Diamond's record, from `from`'s vault to `to`'s,
    ///         whole. The row travels as the vault wrote it: nothing here
    ///         reads or changes it. A vault that holds no row while the
    ///         Diamond's record says something is under it is refused.
    function lienMove(address from, address to, uint256 loanId, uint256 amount) internal {
        address fromVault = vaultOf(from);
        bytes memory row = abi.decode(
            IVaultLedgerEntry(fromVault).ledger(abi.encodeCall(IVaultLedgerCode.lienMoveOut, (loanId))), (bytes)
        );
        if (row.length == 0) {
            if (amount != 0) revert LoanLienMissing(loanId, from);
            return;
        }
        IVaultLedgerWrite(vaultOf(to)).ledger(
            abi.encodeCall(IVaultLedgerCode.lienMoveIn, (loanId, fromVault, row))
        );
    }

    /// @notice A refinance that keeps the collateral in place: `user`'s lien
    ///         for `fromLoan` ends and the same amounts stand under a new row
    ///         for `toLoan`, whose terms are stated in the same step.
    function lienReplace(address user, uint256 fromLoan, uint256 toLoan) internal {
        IVaultLedgerWrite(vaultOf(user)).ledger(abi.encodeCall(IVaultLedgerCode.lienReplace, (fromLoan, toLoan)));
    }

    /// @notice Keep `user`'s collateral lien for `loanId` on its loan: the
    ///         principal still owed and the lender side's position token.
    function lienFollow(address user, uint256 loanId, uint256 principalOwed, uint256 otherToken) internal {
        IVaultLedgerWrite(vaultOf(user)).ledger(
            abi.encodeCall(IVaultLedgerCode.lienFollow, (loanId, principalOwed, otherToken))
        );
    }

    /// @notice The same loan runs on new terms: state them to `user`'s vault.
    function restateCollateralTerms(address user, uint256 loanId, LibVaultLienTypes.Lien memory terms) internal {
        IVaultLedgerWrite(vaultOf(user)).ledger(
            abi.encodeCall(IVaultLedgerCode.restateCollateralTerms, (loanId, terms))
        );
    }

    /// @notice #3379 B3 part 2c-3c — state, once, the terms of the loan
    ///         behind `user`'s collateral lien for `loanId`. A lien opened
    ///         under the owner's accepted commitment checks them against what
    ///         the owner signed (`VaultLoanLiens.setCollateralTerms`).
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
