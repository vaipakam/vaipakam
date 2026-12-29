// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/**
 * @title Mock aggregator router for ZeroEx / OneInch adapter tests.
 *
 * Accepts calldata of the shape
 *   abi.encode(address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut, address recipient)
 * plus a selector prefix (so the call layout matches a real aggregator).
 * On invocation it pulls `amountIn` of `tokenIn` from `msg.sender` (the
 * adapter) via transferFrom, then transfers `amountOut` of `tokenOut`
 * to `recipient` from its own balance. The mock must be pre-funded
 * with `tokenOut`.
 *
 * Two knobs for failure testing:
 *   - `setRevert(true)` makes the next call revert.
 *   - `setOutputMultiplier(bps)` scales `amountOut` (10000 = 1x).
 *     Set < 10000 to emulate an aggregator returning less than the
 *     caller's min-out (triggers the delta-check revert in the adapter).
 */
contract MockAggregatorRouter {
    using SafeERC20 for IERC20;

    bool public revertNext;
    uint256 public outputMultiplierBps = 10_000; // 1x default

    function setRevert(bool v) external {
        revertNext = v;
    }

    function setOutputMultiplier(uint256 bps) external {
        outputMultiplierBps = bps;
    }

    /// @notice Wildcard entrypoint — anything-goes calldata is decoded
    ///         as (tokenIn, tokenOut, amountIn, amountOut, recipient).
    fallback() external payable {
        if (revertNext) {
            revertNext = false;
            revert("MockAggregatorRouter: forced revert");
        }
        (
            address tokenIn,
            address tokenOut,
            uint256 amountIn,
            uint256 amountOut,
            address recipient
        ) = abi.decode(msg.data, (address, address, uint256, uint256, address));
        IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), amountIn);
        uint256 scaled = (amountOut * outputMultiplierBps) / 10_000;
        IERC20(tokenOut).safeTransfer(recipient, scaled);
    }

    receive() external payable {}
}

/**
 * @title Mock Uniswap V3 SwapRouter for UniV3Adapter tests.
 *
 * Mirrors the `exactInputSingle` signature the adapter calls and
 * returns a configurable output (scaled by `rateBps`, default 10000
 * for 1:1). Enforces `amountOutMinimum` so under-quote reverts match
 * real UniV3 behaviour.
 */
contract MockUniV3SwapRouter {
    using SafeERC20 for IERC20;

    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    uint256 public rateBps = 10_000; // 1x
    bool public revertNext;

    function setRate(uint256 bps) external {
        rateBps = bps;
    }

    function setRevert(bool v) external {
        revertNext = v;
    }

    function exactInputSingle(
        ExactInputSingleParams calldata params
    ) external payable returns (uint256 amountOut) {
        if (revertNext) {
            revertNext = false;
            revert("MockUniV3SwapRouter: forced revert");
        }
        IERC20(params.tokenIn).safeTransferFrom(
            msg.sender,
            address(this),
            params.amountIn
        );
        amountOut = (params.amountIn * rateBps) / 10_000;
        require(
            amountOut >= params.amountOutMinimum,
            "Too little received"
        );
        IERC20(params.tokenOut).safeTransfer(params.recipient, amountOut);
    }
}

/// @dev `SwapRouter02` reduced to the one call the adapter makes: no deadline,
///      so another selector, and an `amountIn` of zero means "what this router
///      holds", as the real one reads it. `keepBps` leaves part of the input
///      with the payer, as a pool that runs out of liquidity does.
contract MockUniV3SwapRouter02 {
    using SafeERC20 for IERC20;

    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    uint256 public keepBps;

    function setKeep(uint256 bps) external {
        keepBps = bps;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut) {
        if (params.amountIn == 0) {
            amountOut = IERC20(params.tokenIn).balanceOf(address(this));
        } else {
            amountOut = params.amountIn - (params.amountIn * keepBps) / 10_000;
            IERC20(params.tokenIn).safeTransferFrom(msg.sender, address(this), amountOut);
        }
        require(amountOut >= params.amountOutMinimum, "Too little received");
        IERC20(params.tokenOut).safeTransfer(params.recipient, amountOut);
    }
}

/// @dev 0x's AllowanceHolder reduced to what an allowance-holder quote does:
///      `exec` is the contract the taker approves AND calls; it lets
///      `operator` draw up to `amount` of the caller's `token` for this one
///      call and forwards `data` to `target`.
contract MockAllowanceHolder {
    mapping(address operator => mapping(address owner => mapping(address token => uint256))) internal _allowed;

    function exec(address operator, address token, uint256 amount, address payable target, bytes calldata data)
        external
        returns (bytes memory result)
    {
        _allowed[operator][msg.sender][token] = amount;
        bool ok;
        (ok, result) = target.call(data);
        require(ok, "settler failed");
        _allowed[operator][msg.sender][token] = 0;
    }

    function transferFrom(address token, address owner, address to, uint256 amount) external returns (bool) {
        _allowed[msg.sender][owner][token] -= amount;
        return IERC20(token).transferFrom(owner, to, amount);
    }
}

/// @dev A 0x Settler: draws the input through the AllowanceHolder and pays
///      the taker. It holds no allowance of its own.
contract MockSettler {
    function settle(
        MockAllowanceHolder holder,
        IERC20 input,
        IERC20 output,
        address taker,
        uint256 amountIn,
        uint256 amountOut
    ) external {
        holder.transferFrom(address(input), taker, address(this), amountIn);
        output.transfer(taker, amountOut);
    }
}
