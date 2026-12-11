// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibRevert} from "./LibRevert.sol";

/**
 * @title LibPledgeRecord
 * @notice #4399 — the one writer of an asset's pledged total
 *         (`Storage.collateralPledged`, PRC-630) and of its state
 *         (`Storage.pledgeRecord`, PRC-635..638).
 *
 *         - {add} / {sub} are the only moves of the total. Every collateral
 *           lien change in {LibEncumbrance} calls them with the loan whose
 *           lien changed, so a count running over loan ids can fold the
 *           change in when that loan is already behind its cursor.
 *         - {sub} never refuses (PRC-635): a release that takes more than
 *           the total holds stops the total at zero, raises
 *           {PledgedAmountShort} naming what was short, and marks the asset
 *           short. The first such release also raises {PledgeStopStarted}:
 *           new exposure in the asset is stopped until a correction
 *           (PRC-636).
 *         - {correct} is the only step that sets the total outright, and so
 *           the only one that ends a stop. Its callers (the count and
 *           governance's step) hold it to the live liens (PRC-638).
 *
 * @dev Inlined in every facet that changes a collateral lien, so only the
 *      common path is inline: the total moves and one more storage read says
 *      whether a count runs. The rare steps (a change while a count runs, a
 *      release larger than the total) self-call one host,
 *      `CollateralLienFacet.pledgeRecordStep`, which runs {step}; that keeps
 *      the events and the count's bookkeeping out of facets near EIP-170.
 */
library LibPledgeRecord {
    /// @notice A release took more of `asset` than its pledged total held:
    ///         the total stopped at zero (PRC-635). Raised on every such
    ///         release, while the asset is short too.
    /// @param asset    The collateral asset.
    /// @param recorded The total before the release.
    /// @param released What the release took.
    event PledgedAmountShort(address indexed asset, uint256 recorded, uint256 released);

    /// @notice New exposure in `asset` is stopped: its pledged total is
    ///         short (PRC-636). Ends with {PledgeStopEnded}.
    event PledgeStopStarted(address indexed asset);

    /// @notice A correction ended `asset`'s stop (PRC-636, PRC-637).
    event PledgeStopEnded(address indexed asset);

    /// @notice A correction changed `asset`'s pledged total (PRC-637): a
    ///         finished count, or governance's step. A correction that finds
    ///         the total right changes nothing and raises none.
    /// @param before       The total before.
    /// @param after_       The total after; never below the live liens
    ///                     (PRC-638).
    /// @param byGovernance True for governance's step, false for a count.
    event PledgedAmountCorrected(address indexed asset, uint256 before, uint256 after_, bool byGovernance);

    /// @dev Kinds of {step}, the rare part of a lien change.
    uint8 internal constant STEP_ADD = 0; // a pledge while a count runs
    uint8 internal constant STEP_SUB = 1; // a release while a count runs, or one larger than the total
    uint8 internal constant STEP_MOVE = 2; // a lien moved loan ids while a count runs

    /// @notice Selector of `CollateralLienFacet.pledgeRecordStep`, the host of
    ///         {step}. Spelled from the signature because the host imports
    ///         this library; `PledgeRecordTest` pins it to the compiled one.
    bytes4 internal constant STEP_SELECTOR = bytes4(keccak256("pledgeRecordStep(uint8,uint256,uint256,address,uint256)"));

    /// @dev `amount` more of ERC-20 `asset` pledged under loan `loanId`'s lien.
    function add(uint256 loanId, address asset, uint256 amount) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.collateralPledged[asset] += amount;
        if (s.pledgeRecord[asset].counting) _host(STEP_ADD, loanId, 0, asset, amount);
    }

    /// @dev `amount` of ERC-20 `asset` released from loan `loanId`'s lien.
    ///      Never reverts for the total (PRC-635): one larger than the total
    ///      goes to the host, which stops it at zero and marks the asset.
    function sub(uint256 loanId, address asset, uint256 amount) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 total = s.collateralPledged[asset];
        if (amount > total || s.pledgeRecord[asset].counting) {
            _host(STEP_SUB, loanId, 0, asset, amount);
            return;
        }
        unchecked {
            s.collateralPledged[asset] = total - amount;
        }
    }

    /// @dev A lien of `amount` of `asset` moved from loan `fromId` to loan
    ///      `toId` with the total unchanged (a refinance carry-over). A
    ///      running count is told, in case the move crosses its cursor.
    function move(uint256 fromId, uint256 toId, address asset, uint256 amount) internal {
        if (LibVaipakam.storageSlot().pledgeRecord[asset].counting) _host(STEP_MOVE, fromId, toId, asset, amount);
    }

    /// @dev One self-call shape for every rare step, so a facet that changes
    ///      liens carries one call site, not the steps' code (EIP-170).
    function _host(uint8 kind, uint256 loanId, uint256 toId, address asset, uint256 amount) private {
        (bool ok, bytes memory ret) =
            address(this).call(abi.encodeWithSelector(STEP_SELECTOR, kind, loanId, toId, asset, amount));
        LibRevert.bubbleOnFailureTyped(ok, ret, bytes4(0));
    }

    /// @dev The rare part of a lien change, run on the host
    ///      (`CollateralLienFacet.pledgeRecordStep`): the count's running
    ///      total for a change behind its cursor (PRC-637), and a release
    ///      larger than the total (PRC-635).
    function step(uint8 kind, uint256 loanId, uint256 toId, address asset, uint256 amount) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.PledgeRecord storage r = s.pledgeRecord[asset];
        if (kind == STEP_ADD) {
            // The total moved inline; the running count follows.
            if (r.counting && loanId < r.cursor) r.running += amount;
            return;
        }
        if (kind == STEP_MOVE) {
            if (!r.counting) return;
            bool fromCounted = loanId < r.cursor;
            if (fromCounted == (toId < r.cursor)) return;
            if (fromCounted) r.running = r.running > amount ? r.running - amount : 0;
            else r.running += amount;
            return;
        }
        uint256 total = s.collateralPledged[asset];
        if (amount > total) {
            s.collateralPledged[asset] = 0;
            emit PledgedAmountShort(asset, total, amount);
            if (!r.short) {
                r.short = true;
                r.shortSince = uint64(block.timestamp);
                emit PledgeStopStarted(asset);
            }
        } else {
            unchecked {
                s.collateralPledged[asset] = total - amount;
            }
        }
        if (r.counting && loanId < r.cursor) {
            // Counted when the cursor passed it; saturate rather than trust it.
            r.running = r.running > amount ? r.running - amount : 0;
        }
    }

    /// @dev Set `asset`'s total to `amount` (a finished count, or governance's
    ///      step) and end any count and any stop. The caller holds `amount`
    ///      at or above the live liens (PRC-638).
    function correct(address asset, uint256 amount, bool byGovernance) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.PledgeRecord storage r = s.pledgeRecord[asset];
        uint256 before = s.collateralPledged[asset];
        s.collateralPledged[asset] = amount;
        r.counting = false;
        r.cursor = 0;
        r.running = 0;
        if (before != amount) emit PledgedAmountCorrected(asset, before, amount, byGovernance);
        if (r.short) {
            r.short = false;
            r.shortSince = 0;
            emit PledgeStopEnded(asset);
        }
    }

    /// @dev Whether new exposure in `asset` is stopped (PRC-636).
    function isShort(address asset) internal view returns (bool) {
        return LibVaipakam.storageSlot().pledgeRecord[asset].short;
    }
}
