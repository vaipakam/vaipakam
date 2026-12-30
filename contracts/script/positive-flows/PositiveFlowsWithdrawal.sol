// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {console} from "forge-std/console.sol";
import {PositiveFlowsStaged} from "./PositiveFlowsStaged.sol";
import {ERC20Mock} from "../../test/mocks/ERC20Mock.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibProtectedAccount} from "../../src/libraries/LibProtectedAccount.sol";
import {VaultPayoutFacet} from "../../src/facets/VaultPayoutFacet.sol";
import {OutflowLimitViewFacet} from "../../src/facets/OutflowLimitViewFacet.sol";

/**
 * @title PositiveFlowsWithdrawal
 * @notice The one way a positive flow withdraws an ERC-20 from a vault to the
 *         owner's wallet, whichever entry it uses (`withdrawFromVault`,
 *         `withdrawVPFIFromVault`).
 *
 *         A withdrawal ends in one of two ways, and the chain decides which:
 *         it is paid now, whole, or it is queued whole and pays nothing yet.
 *         A limit queues it (#3206, #4230), and so does protected mode, which
 *         `OutflowLimitViewFacet.wouldWait` does not report. So the outcome is
 *         read from the owner's queue, never inferred from that preview; the
 *         preview only has to agree where it does say a limit holds it.
 *
 *         A queued withdrawal is released by the scenario's NEXT step, which
 *         waits for its time. A release may pay a part and leave the rest
 *         queued (the limit's room at that moment), which is a valid outcome:
 *         what is checked is that the wallet gained exactly the part the row
 *         lost. So a scenario that withdraws ends with a step that only calls
 *         {_releaseIfQueued}.
 */
abstract contract PositiveFlowsWithdrawal is PositiveFlowsStaged {
    /// @dev The payout the withdrawal was queued as; 0 when it paid at once.
    string private constant PAYOUT = "payout";

    /// @dev `who` sends `withdrawal`, an entry that withdraws `amount` of
    ///      `token` to its own wallet. Paid now, the wallet gains exactly
    ///      `amount`; queued, it gains nothing, one row of the whole amount
    ///      stands, and a release before its time is refused.
    function _withdrawOrQueue(
        uint256 key,
        address who,
        ERC20Mock token,
        uint256 amount,
        bytes memory withdrawal,
        string memory id
    ) internal {
        VaultPayoutFacet payouts = VaultPayoutFacet(diamond);
        (uint8 limitReason, uint256 value,) = OutflowLimitViewFacet(diamond).wouldWait(
            who, uint8(LibVaipakam.AssetType.ERC20), address(token), amount, who
        );
        uint256 before = token.balanceOf(who);
        uint256 queuedBefore = payouts.getPendingPayoutIds(who).length;
        vm.startBroadcast(key);
        (bool ok, bytes memory ret) = diamond.call(withdrawal);
        vm.stopBroadcast();
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        uint256[] memory queued = payouts.getPendingPayoutIds(who);
        if (queued.length == queuedBefore) {
            require(limitReason == 0, string.concat(id, ": a withdrawal past the limit should queue"));
            require(token.balanceOf(who) - before == amount,
                string.concat(id, ": a withdrawal paid now should reach the wallet whole"));
            console.log("Withdrawn to the wallet:", amount);
            return _keep(PAYOUT, 0);
        }
        require(queued.length == queuedBefore + 1 && token.balanceOf(who) == before,
            string.concat(id, ": a queued withdrawal should be one row, and pay nothing yet"));
        // Ids only rise, so the row this call queued is the highest.
        uint256 payoutId;
        for (uint256 i; i < queued.length; ++i) {
            if (queued[i] > payoutId) payoutId = queued[i];
        }
        LibVaipakam.PendingPayout memory row = payouts.getPendingPayout(payoutId);
        require(row.user == who && row.recipient == who && row.asset == address(token) && row.amount == amount
            && row.releaseAt > block.timestamp,
            string.concat(id, ": the queued payout should be the whole withdrawal, to the same wallet"));
        _requireRefusedWithSelector(
            who,
            abi.encodeCall(VaultPayoutFacet.releasePayout, (payoutId)),
            LibProtectedAccount.PayoutNotDue.selector,
            string.concat(id, ": a release before its time should be refused (PayoutNotDue)")
        );
        console.log(
            limitReason == 0
                ? "Withdrawal queued by the account's own delay; value (1e18):"
                : "Withdrawal queued by a withdrawal limit; value (1e18):",
            value
        );
        console.log("  release opens at (unix):", row.releaseAt);
        _keep(PAYOUT, payoutId);
        _nextStepNotBefore(row.releaseAt);
    }

    /// @dev Releases the withdrawal an earlier step queued, if it queued one.
    ///      The wallet gains exactly what the row loses: the whole row, or the
    ///      part the limit has room for now, the rest keeping its place.
    function _releaseIfQueued(uint256 key, address who, ERC20Mock token, string memory id) internal {
        uint256 payoutId = _kept(PAYOUT);
        if (payoutId == 0) return console.log("The withdrawal was paid at once; nothing to release");
        VaultPayoutFacet payouts = VaultPayoutFacet(diamond);
        LibVaipakam.PendingPayout memory row = payouts.getPendingPayout(payoutId);
        if (row.state == LibProtectedAccount.ROW_QUEUED && payouts.payoutNeedsCosign(payoutId) && !row.cosigned) {
            // The account's own setting; this drive holds no signer's key.
            return _skip("the queued withdrawal needs the account's second signer; it stands whole in the queue");
        }
        require(row.state == LibProtectedAccount.ROW_QUEUED && !payouts.payoutReleaseCancels(payoutId),
            string.concat(id, ": the queued withdrawal was released or cancelled by something else"));
        uint256 before = token.balanceOf(who);
        vm.startBroadcast(key);
        payouts.releasePayout(payoutId);
        vm.stopBroadcast();
        uint256 paid = token.balanceOf(who) - before;
        LibVaipakam.PendingPayout memory left = payouts.getPendingPayout(payoutId);
        if (left.state == LibProtectedAccount.ROW_QUEUED) {
            require(paid != 0 && paid < row.amount && left.amount == row.amount - paid,
                string.concat(id, ": a partial release should pay exactly what the row lost"));
            console.log("Queued withdrawal released in part, as the limit allows; paid:", paid);
            return console.log("  still queued:", left.amount);
        }
        require(paid == row.amount, string.concat(id, ": the release should pay exactly the queued withdrawal"));
        console.log("Queued withdrawal released to the wallet:", paid);
    }
}
