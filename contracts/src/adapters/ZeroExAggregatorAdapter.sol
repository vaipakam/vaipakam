// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {AggregatorAdapterBase} from "./AggregatorAdapterBase.sol";

/**
 * @title ZeroExAggregatorAdapter — keeper-supplied 0x v2 swap.
 *
 * Wraps the 0x v2 AllowanceHolder Swap API
 * (`/swap/allowance-holder/quote`), the only kind of 0x quote the platform
 * asks for. Its fixed venue is 0x's AllowanceHolder: that contract is both
 * the allowance recipient and the quote's `transaction.to`. It pulls the
 * input and forwards the swap to the 0x Settler of the day, which the quote
 * names INSIDE its calldata.
 *
 * So a new Settler needs nothing here. The Settler is never approved and
 * never called directly; 0x's docs warn against an allowance to it. A
 * quote of 0x's other kinds (which call a Settler directly) is refused with
 * `SwapTargetNotAllowed`.
 *
 * The AllowanceHolder is `0x0000000000001fF3684f28c67538d4D072C22734` on
 * every chain we target; `0x0000000000005E88410CcDFaDe4a5EfaE4b49562` on
 * Mantle.
 */
contract ZeroExAggregatorAdapter is AggregatorAdapterBase {
    /// @param allowanceHolder_ The 0x AllowanceHolder for this chain.
    constructor(address allowanceHolder_) AggregatorAdapterBase(allowanceHolder_) {}

    function adapterName() external pure override returns (string memory) {
        return "ZeroEx";
    }
}
