// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {LibStandingInstructions} from "./LibStandingInstructions.sol";

/**
 * @title LibSettingsLoosening — the one rule for "does this change loosen a
 *        borrower's settings", which a protected account's delay applies to.
 * @notice A change waits the protected delay when it can cause collateral to
 *         be sold, sold sooner or sold at a worse price, or when it raises
 *         the highest rate a loan may continue at (`ExitBeforeLiquidationDesign.md`
 *         4.1, `DueDatePlanDesign.md`, `BorrowingDesign.md` §4). A change
 *         that can only lessen these is immediate. The direct exit change
 *         ({ExitInstructionSettingsFacet}) and a gather
 *         ({BorrowingFacet.gather}) read the same rule here, so a gather can
 *         never put a loan under settings a direct change would have had to
 *         wait for.
 * @dev    A floating-rate renewal setting is not built yet; when it is, it
 *         joins {extendLoosens} (switching it on, or a higher highest margin,
 *         loosens).
 */
library LibSettingsLoosening {
    /// @notice Whether moving the exit instruction from `cur` to `next`
    ///         loosens it: from nothing, any instruction does; otherwise a
    ///         different form, a higher level or target, a wider tolerance,
    ///         or acting in a fast market where it did not.
    function exitLoosens(LibVaipakam.ExitSettings memory cur, LibVaipakam.ExitSettings memory next)
        internal
        pure
        returns (bool)
    {
        if (next.form == LibVaipakam.EXIT_FORM_NONE) return false;
        return cur.form == LibVaipakam.EXIT_FORM_NONE || next.form != cur.form || next.levelHf > cur.levelHf
            || next.targetHf > cur.targetHf || next.toleranceBps > cur.toleranceBps
            || (next.actInFastMarket && !cur.actInFastMarket);
    }

    /// @notice Whether moving the borrower's renewal limits from `cur` to
    ///         `next` loosens them: switching them on, or a higher highest
    ///         rate. `curOn` / `nextOn` are whether each set counts (see
    ///         {extendCapsOn}).
    function extendLoosens(
        LibVaipakam.BorrowerExtendLimits memory cur,
        bool curOn,
        LibVaipakam.BorrowerExtendLimits memory next,
        bool nextOn
    ) internal pure returns (bool) {
        if (!nextOn) return false;
        return !curOn || next.maxRateBps > cur.maxRateBps;
    }

    /// @notice Whether a set of `owner`'s renewal limits counts: enabled, and
    ///         written by the owner's current manager (limits a former
    ///         manager wrote stop counting at a replacement).
    function extendCapsOn(LibVaipakam.BorrowerExtendLimits memory caps, address owner) internal view returns (bool) {
        return caps.enabled && caps.setter == LibProtectedAccount.manager(owner);
    }

    /// @notice Whether gathering a loan from borrowing `from` (0 = the loan
    ///         counts in none, so it carries no instruction) into `to` would
    ///         loosen anything for that loan. The destination's live settings
    ///         and any change waiting on it are both compared, since the
    ///         waiting one would reach the loan when it applies; the source
    ///         is compared as it stands in force now.
    function gatherLoosens(LibVaipakam.Storage storage s, uint256 from, uint256 to) internal view returns (bool) {
        LibVaipakam.Borrowing storage dst = s.borrowings[to];
        LibVaipakam.ExitSettings memory srcExit;
        LibVaipakam.BorrowerExtendLimits memory srcCaps;
        bool srcOn;
        if (from != 0) {
            LibVaipakam.Borrowing storage src = s.borrowings[from];
            srcExit = LibStandingInstructions.exitInForce(src);
            srcCaps = LibStandingInstructions.extendCapsInForce(src);
            srcOn = extendCapsOn(srcCaps, src.owner);
        }
        if (exitLoosens(srcExit, dst.exitLive)) return true;
        if (dst.exitPendingAt != 0 && exitLoosens(srcExit, dst.exitPending)) return true;
        if (extendLoosens(srcCaps, srcOn, dst.extendCaps, extendCapsOn(dst.extendCaps, dst.owner))) return true;
        return dst.extendCapsPendingAt != 0
            && extendLoosens(srcCaps, srcOn, dst.extendCapsPending, extendCapsOn(dst.extendCapsPending, dst.owner));
    }
}
