// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {AggregatorAdapterBase} from "./AggregatorAdapterBase.sol";

/**
 * @title OneInchAggregatorAdapter — keeper-supplied 1inch v6 swap.
 *
 * Wraps the 1inch v6 Swap API (`/swap/v6.0/{chain}/swap`). Its fixed venue
 * is 1inch's AggregationRouterV6
 * (`0x111111125421cA6dc452d289314280a0f8842A65`, the same on every chain we
 * support today), which is both the allowance recipient and the quote's
 * `tx.to`.
 */
contract OneInchAggregatorAdapter is AggregatorAdapterBase {
    /// @param aggregationRouter_ The 1inch AggregationRouterV6 for this chain.
    constructor(address aggregationRouter_) AggregatorAdapterBase(aggregationRouter_) {}

    function adapterName() external pure override returns (string memory) {
        return "OneInch";
    }
}
