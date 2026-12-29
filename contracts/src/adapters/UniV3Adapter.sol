// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IOnChainVenue} from "../interfaces/IOnChainVenue.sol";
import {ISwapAdapter} from "../interfaces/ISwapAdapter.sol";

/**
 * @notice The one call this adapter makes on the first Uniswap V3 router,
 *         `SwapRouter` (PancakeSwap V3's router has the same shape). Only
 *         `exactInputSingle` is needed: the failover chain makes single-hop
 *         swaps, and any multi-hop route is the aggregator adapters'.
 */
interface IUniswapV3SwapRouter {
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

    function exactInputSingle(
        ExactInputSingleParams calldata params
    ) external payable returns (uint256 amountOut);
}

/**
 * @notice The same call on the second router, `SwapRouter02`, which takes no
 *         deadline and so has another selector. It is the only router Uniswap
 *         lists on Base and BNB Chain.
 */
interface IUniswapV3SwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(
        ExactInputSingleParams calldata params
    ) external payable returns (uint256 amountOut);
}

/**
 * @title UniV3Adapter — on-chain Uniswap V3 single-hop swap.
 *
 * Deployed per chain with the chain's Uniswap V3 router and which of the
 * two router shapes it has ({RouterKind}); both are fixed for good.
 * Accepts `adapterData = abi.encode(uint24 poolFee)` selecting the
 * fee tier (typically 500 / 3000 / 10000) for the (inputToken,
 * outputToken) pair. Reverts if `adapterData` is empty — a keeper
 * submission without a pool choice can't be safely routed.
 *
 * No off-chain quote is required; the min-output guard is enforced
 * atomically by the router's `exactInputSingle`. This adapter therefore
 * works for permissionless-caller retries (ClaimFacet) where the
 * lender may not have a fresh aggregator quote — it's the on-chain
 * floor before we give up and hit `FallbackPending`.
 */
contract UniV3Adapter is ISwapAdapter, IOnChainVenue {
    using SafeERC20 for IERC20;

    /// @notice The two shapes a Uniswap V3 router's `exactInputSingle` has.
    enum RouterKind {
        /// `SwapRouter`: the call carries a deadline (0x414bf389).
        SwapRouter,
        /// `SwapRouter02`: the call carries none (0x04e45aaf).
        SwapRouter02
    }

    /// @notice The one contract this adapter approves and calls.
    address public immutable ROUTER;
    /// @notice Which shape {ROUTER} has.
    RouterKind public immutable ROUTER_KIND;

    error AdapterDataRequired();
    error InvalidPoolFee();
    /// @notice The router named at construction has no code on this chain.
    error VenueHasNoCode(address venue);
    /// @notice `SwapRouter02` reads an amount of zero as "sell what the router
    ///         holds", so a zero sale is refused here and never reaches it.
    error NothingToSell();

    /// @param swapRouter The chain's Uniswap V3 router. Must have code.
    /// @param kind       Its shape. `DeployUniV3Adapter` reads it from the
    ///                   router's code; a wrong one makes every sale revert.
    constructor(address swapRouter, RouterKind kind) {
        if (swapRouter.code.length == 0) revert VenueHasNoCode(swapRouter);
        ROUTER = swapRouter;
        ROUTER_KIND = kind;
    }

    /// @inheritdoc IOnChainVenue
    function sellsWithoutOutsideQuote() external pure override returns (bool) {
        return true;
    }

    /// @inheritdoc ISwapAdapter
    function adapterName() external pure override returns (string memory) {
        return "UniswapV3";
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
        uint24 poolFee = abi.decode(adapterData, (uint24));
        if (poolFee == 0) revert InvalidPoolFee();
        if (inputAmount == 0) revert NothingToSell();

        IERC20 input = IERC20(inputToken);
        // #2472 — snapshot before the pull: only this call's unspent input
        // is handed back below, never a balance the adapter already held.
        uint256 inputBalanceBefore = input.balanceOf(address(this));
        input.safeTransferFrom(msg.sender, address(this), inputAmount);
        input.forceApprove(ROUTER, 0);
        input.forceApprove(ROUTER, inputAmount);

        // Neither shape needs a deadline of its own: the swap runs in the
        // transaction that asks for it.
        outputAmount = ROUTER_KIND == RouterKind.SwapRouter
            ? IUniswapV3SwapRouter(ROUTER).exactInputSingle(
                IUniswapV3SwapRouter.ExactInputSingleParams({
                    tokenIn: inputToken,
                    tokenOut: outputToken,
                    fee: poolFee,
                    recipient: recipient,
                    deadline: block.timestamp,
                    amountIn: inputAmount,
                    amountOutMinimum: minOutputAmount,
                    sqrtPriceLimitX96: 0
                })
            )
            : IUniswapV3SwapRouter02(ROUTER).exactInputSingle(
                IUniswapV3SwapRouter02.ExactInputSingleParams({
                    tokenIn: inputToken,
                    tokenOut: outputToken,
                    fee: poolFee,
                    recipient: recipient,
                    amountIn: inputAmount,
                    amountOutMinimum: minOutputAmount,
                    sqrtPriceLimitX96: 0
                })
            );

        input.forceApprove(ROUTER, 0);
        // The router refuses less than `amountOutMinimum`; no extra check
        // is needed here. A pool that runs out of liquidity can leave part of
        // the input unspent: what is above the pre-pull snapshot is handed
        // back (#2472), and nothing below it.
        uint256 balanceNow = input.balanceOf(address(this));
        if (balanceNow > inputBalanceBefore) {
            input.safeTransfer(msg.sender, balanceNow - inputBalanceBefore);
        }
        return outputAmount;
    }
}
