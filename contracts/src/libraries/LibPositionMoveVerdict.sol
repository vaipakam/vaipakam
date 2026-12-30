// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {LibAdvance} from "./LibAdvance.sol";
import {VaipakamNFTFacet} from "../facets/VaipakamNFTFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title  LibPositionMoveVerdict
 * @notice THE rule for whether a position token may move now, and if not, why:
 *         every refusal of the Diamond's transfer gate, as the custom error the
 *         gate raises, in the order it raises them. The gate
 *         (`VaipakamNFTFacet.checkPositionTransfer`) reverts with the first;
 *         the worth read (`PositionWorthFacet.positionWorth`) lists them all.
 *         One function for both, so the two cannot drift apart: the worth
 *         read's list was patched to follow the gate case by case three times
 *         before this (the sanctions predicate, the advance lock's retired
 *         exception, the recovered account), each a separate review finding.
 * @dev    A view. `to == ANY` asks about a move to any wallet: the refusals
 *         that depend on the destination are then stated for every
 *         destination but the one a rule leaves open (a retired account's
 *         manager), and the destination's own checks (its sanctions flag, a
 *         user vault) are skipped. The sanctions part is the gate's own
 *         read-only predicate ({LibVaipakam.positionMovePartyBlocked}); the
 *         gate still runs the writing check afterwards for its self-heal of a
 *         stale registry entry, which refuses exactly when this does.
 *         The PositionNFT core's own holder lock is the core's gate, not this
 *         one, and is read beside it by the worth read.
 */
library LibPositionMoveVerdict {
    /// @notice A move to any destination.
    address internal constant ANY = address(0);

    /// @notice Every refusal of moving `tokenId` from `from` to `to` now, as
    ///         ABI-encoded custom errors, in the gate's order (empty: it may
    ///         move).
    function refusals(uint256 tokenId, address from, address to) internal view returns (bytes[] memory out) {
        out = new bytes[](8);
        uint256 n;
        (, uint64 valueOutBlock, uint64 readyAt) = LibPositionNFT.stateOf(tokenId);
        if (valueOutBlock != 0 && (block.number <= valueOutBlock || block.timestamp < readyAt)) {
            out[n++] = abi.encodeWithSelector(
                VaipakamNFTFacet.PositionCoolingDown.selector, tokenId, valueOutBlock, readyAt
            );
        }
        if (LibVaipakam.positionMovePartyBlocked(from)) {
            out[n++] = abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, from);
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (to != ANY) {
            if (LibVaipakam.positionMovePartyBlocked(to)) {
                out[n++] = abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, to);
            }
            // A position held by a user vault has no wallet that can claim it.
            if (s.vaultUserOf[to] != address(0)) {
                out[n++] = abi.encodeWithSelector(VaipakamNFTFacet.PositionToVault.selector, to);
            }
            // An aggregator adapter holds only the lender positions its own
            // slot opens (minted to it, never moved to it): its share price
            // counts everything its vault holds in the lending asset, so a
            // position moved in from outside would put value owed under that
            // position into the price.
            if (s.isAggregatorAdapter[to]) {
                out[n++] = abi.encodeWithSelector(IVaipakamErrors.PositionToAggregatorAdapter.selector, to);
            }
        }
        // #3526 / #3246 part 2 — a retired wallet moves only to its manager;
        // a recovered account moves nothing, and a locked one nothing while
        // it is locked (read from the account's own record, not the core's
        // holder lock).
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(from);
        if (c.locked) {
            out[n++] = LibProtectedAccount.isRecovered(from)
                ? abi.encodeWithSelector(VaipakamNFTFacet.TransferFromRecoveredAccount.selector, from, to)
                : abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, from);
        }
        if (c.retired && to != c.manager) {
            out[n++] = abi.encodeWithSelector(VaipakamNFTFacet.TransferFromRetiredAccount.selector, from, to);
        }
        // #3760 — a lender position under an advance does not move, except a
        // retired account's move to its manager, which carries the advance.
        uint256 loanId = LibPositionNFT._storage().loanIds[tokenId];
        if (s.loans[loanId].lenderTokenId == tokenId && !c.retired && LibAdvance.locked(s, loanId)) {
            out[n++] = abi.encodeWithSelector(LibAdvance.AdvanceLocksPosition.selector, loanId);
        }
        assembly ("memory-safe") {
            mstore(out, n)
        }
    }
}
