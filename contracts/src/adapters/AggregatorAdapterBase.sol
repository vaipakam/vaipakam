// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ISwapAdapter} from "../interfaces/ISwapAdapter.sol";

/**
 * @title AggregatorAdapterBase — off-chain-quote DEX adapter.
 *
 * Pattern shared by {ZeroExAggregatorAdapter} and
 * {OneInchAggregatorAdapter}. Both venues take a quote from an off-chain
 * API and settle it through ONE on-chain contract, which pulls the input
 * token and is the contract the caller calls. This adapter fixes that one
 * contract at construction ({VENUE}) and approves and calls nothing else.
 *
 * Trust model:
 *
 *   1. **One fixed venue.** {VENUE} is immutable. It is the only address
 *      that ever receives an allowance and the only one that is ever
 *      called. Caller-supplied bytes can redirect neither. There is no
 *      list of targets to keep and so no owner: a venue that moves to a
 *      new contract is followed by registering a new adapter on the
 *      Diamond (`addSwapAdapter`) and removing the old one, the same
 *      governed step as any other route change.
 *
 *   2. **The quote's target is checked, not used.** `adapterData` carries
 *      the call target the venue's API named. A quote that names any
 *      other contract was not made for this adapter, so it reverts
 *      {SwapTargetNotAllowed} by name instead of sending its calldata to
 *      a contract it was not written for.
 *
 *   3. **minOutputAmount is caller-supplied** (oracle-derived by the
 *      liquidation facet) and enforced via a balance delta check
 *      around the external call — not from whatever the aggregator's
 *      calldata encodes. A malicious / lazy keeper that picks a
 *      suboptimal route still cannot push proceeds below the floor.
 *
 *   4. **Approval is exact-scope** — set to `inputAmount` immediately
 *      before the venue call, cleared to 0 immediately after (on
 *      both success and revert). No persistent allowance, no excess
 *      allowance beyond this single swap.
 *
 *   5. **Only this call's unspent input is returned** (#2472) — if
 *      the venue consumed less than `inputAmount` (a partial fill), the
 *      part of THIS call's pull it left behind is transferred back to
 *      `msg.sender` before the function returns, measured against a
 *      snapshot taken before the pull. A balance the adapter held
 *      before the call (a donation) is never swept to the caller, which
 *      would make a full sale read as a partial one on the Diamond's
 *      side. Whether a partial fill is acceptable is the caller's rule
 *      ({LibSwap}); a revert unwinds the pull with the swap, so the
 *      failover loop retries the next adapter with an unchanged balance.
 *
 * `adapterData` layout:
 *
 *     abi.encode(address swapTarget, bytes swapCalldata)
 *
 * `swapTarget` is the response field's `transaction.to` (0x v2) or
 * `tx.to` (1inch v6). `swapCalldata` is the corresponding `data` blob.
 *
 * Subclasses supply only the adapter name (`adapterName()`); all
 * execute-time logic lives here.
 */
abstract contract AggregatorAdapterBase is ISwapAdapter {
    using SafeERC20 for IERC20;

    /// @notice The one contract this adapter approves and calls. Set once
    ///         at construction; NEVER sourced from caller-supplied bytes.
    address public immutable VENUE;

    error AdapterDataRequired();
    /// @notice The venue named at construction has no code on this chain.
    error VenueHasNoCode(address venue);
    /// @notice The quote names a call target other than {VENUE}.
    error SwapTargetNotAllowed(address target);
    error RouterCallFailed(bytes returnData);
    error InsufficientOutput(uint256 received, uint256 minExpected);

    /// @param venue_ The venue's contract on this chain. Must have code: a
    ///               call to an address without any succeeds and does
    ///               nothing, so such an adapter would be a dead route.
    constructor(address venue_) {
        if (venue_.code.length == 0) revert VenueHasNoCode(venue_);
        VENUE = venue_;
    }

    /// @inheritdoc ISwapAdapter
    function execute(
        address inputToken,
        address outputToken,
        uint256 inputAmount,
        uint256 minOutputAmount,
        address recipient,
        bytes calldata adapterData
    ) external override returns (uint256 outputAmount) {
        if (adapterData.length == 0) revert AdapterDataRequired();
        (address swapTarget, bytes memory swapCalldata) =
            abi.decode(adapterData, (address, bytes));
        if (swapTarget != VENUE) revert SwapTargetNotAllowed(swapTarget);
        if (swapCalldata.length == 0) revert AdapterDataRequired();

        IERC20 input = IERC20(inputToken);
        IERC20 output = IERC20(outputToken);

        // Pull the input from the caller (the facet), approve the fixed
        // venue for exactly that much, call it, check the least output by
        // balance change, and return this call's unspent input.
        // #2472 — snapshot the input balance BEFORE the pull, so the
        // unspent part is measured against what THIS call pulled and a
        // balance the adapter already held (a donation) is never handed to
        // the caller as if it were unspent input.
        uint256 inputBalanceBefore = input.balanceOf(address(this));
        input.safeTransferFrom(msg.sender, address(this), inputAmount);
        input.forceApprove(VENUE, 0);
        input.forceApprove(VENUE, inputAmount);

        uint256 outputBalanceBefore = output.balanceOf(address(this));
        (bool ok, bytes memory returnData) = VENUE.call(swapCalldata);
        // Clear approval regardless of outcome so the venue
        // can't draw on us after the call (defence-in-depth).
        input.forceApprove(VENUE, 0);

        // A revert unwinds the pull and the swap together, so nothing is
        // left to hand back on either failure branch.
        if (!ok) revert RouterCallFailed(returnData);

        uint256 outputBalanceAfter = output.balanceOf(address(this));
        uint256 received = outputBalanceAfter - outputBalanceBefore;
        if (received < minOutputAmount) {
            revert InsufficientOutput(received, minOutputAmount);
        }

        // Forward proceeds to the intended recipient and return the input
        // this call pulled but the router did not spend (a partial fill).
        // Whether a partial fill is acceptable is the CALLER's rule, checked
        // on the Diamond's side (LibSwap, #2472) — the adapter only reports
        // it faithfully.
        output.safeTransfer(recipient, received);
        _returnUnspent(input, inputBalanceBefore);
        return received;
    }

    /// @dev Hand back the part of this call's pull still on the adapter:
    ///      its input balance above `balanceBefore`, the snapshot taken
    ///      before the pull. Never more, so a balance the adapter held before
    ///      the call stays where it is (#2472).
    function _returnUnspent(IERC20 input, uint256 balanceBefore) private {
        uint256 balanceNow = input.balanceOf(address(this));
        if (balanceNow > balanceBefore) {
            input.safeTransfer(msg.sender, balanceNow - balanceBefore);
        }
    }
}
