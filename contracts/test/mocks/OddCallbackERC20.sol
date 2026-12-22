// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {CallbackERC20} from "./CallbackERC20.sol";

/**
 * @title  OddCallbackERC20
 * @notice A {CallbackERC20} that can also behave like the two token kinds an admin token list
 *         used to keep off the swap-to-repay intent route (#4572): a fee-on-transfer token and a
 *         rebasing token.
 *
 * @dev    - Fee on transfer: with `feeBps` set, every transfer between two non-zero addresses
 *           burns `feeBps` of the amount. By default the recipient receives the amount less the
 *           fee; with `feeOnTop` the recipient receives the whole amount and the sender loses the
 *           amount plus the fee. Mints and burns are fee-free.
 *         - Rebasing: `rebase(holder, delta)` moves one holder's balance up or down without a
 *           transfer, the way a rebasing token's balance changes under its holder. Anyone may call
 *           it (test-only), so a hook can rebase mid-transfer.
 *
 *         Every field is appended after {CallbackERC20}'s, so the code can be etched over a harness
 *         token that already holds balances (an etch keeps storage) and starts as a plain token.
 */
contract OddCallbackERC20 is CallbackERC20 {
    /// @notice The fee in basis points of each transfer (zero: no fee).
    uint256 public feeBps;
    /// @notice When set, the sender pays the fee on top of the amount instead of the recipient.
    bool public feeOnTop;

    constructor() CallbackERC20("OddToken", "ODD", 18) {}

    function setFee(uint256 bps, bool onTop) external {
        (feeBps, feeOnTop) = (bps, onTop);
    }

    /// @notice Moves `holder`'s balance by `delta` with no transfer (a rebase).
    function rebase(address holder, int256 delta) external {
        if (delta > 0) super._update(address(0), holder, uint256(delta));
        else if (delta < 0) super._update(holder, address(0), uint256(-delta));
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from == address(0) || to == address(0) || feeBps == 0) {
            super._update(from, to, value);
            return;
        }
        uint256 fee = (value * feeBps) / 10_000;
        super._update(from, address(0), fee);
        super._update(from, to, feeOnTop ? value : value - fee);
    }
}
