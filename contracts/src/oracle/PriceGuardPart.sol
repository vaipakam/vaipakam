// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {PriceGuardState} from "./PriceGuardState.sol";

/**
 * @title  PriceGuardPart
 * @author Vaipakam Developer Team
 * @notice What the contracts a {PriceGuard} is split into have in common
 *         (#3437): the {PriceGuardReader}, which runs its pricing path, and
 *         the {PriceGuardRules}, which judges a change to its settings and
 *         whether a source is silent.
 * @dev    A part holds no state and no owner. Its guard runs the part's code
 *         over the guard's own storage, so a part declares no storage of its
 *         own (the layout is {PriceGuardState}'s) and its code has no
 *         instruction that writes (`PriceGuardReaderOpcodeTest`). Called
 *         directly it refuses ({NotThroughGuard}): there is no config here,
 *         and an empty config must never look like an answer.
 */
abstract contract PriceGuardPart is PriceGuardState {
    /// @dev This contract's own address, to refuse a direct call.
    address private immutable SELF;

    /// @notice A call was made on the part itself, not through its guard.
    error NotThroughGuard();

    modifier throughGuard() {
        if (address(this) == SELF) revert NotThroughGuard();
        _;
    }

    /// @param id The numeraire identity of the guard this part serves.
    constructor(Identity memory id) PriceGuardState(id) {
        SELF = address(this);
    }

    /// @notice The identity this part was built for. A guard refuses to be
    ///         built on a part whose identity is not its own.
    function identity() external view returns (Identity memory id, bool testnet) {
        id = Identity({
            numeraireDenominator: NUMERAIRE_DENOMINATOR,
            numeraireSymbol: NUMERAIRE_SYMBOL,
            padDenominator: PAD_DENOMINATOR,
            ethDenominator: ETH_DENOMINATOR
        });
        testnet = TESTNET;
    }
}
