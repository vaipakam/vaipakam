// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ProfileFacet} from "../../src/facets/ProfileFacet.sol";
import {MockSanctionsList} from "../mocks/MockSanctionsList.sol";
import {TestMutatorFacet} from "../mocks/TestMutatorFacet.sol";

/// @title  LibTestListCase
/// @notice The four states a suite puts a wallet in to show a step asks the
///         rule that remembers a confirmed flag (PLT-065): the list cannot be
///         read for the wallet and it was confirmed listed before; the same
///         for the source its vault's recovery declared; the same outage for a
///         wallet never listed; and no list set at all, where an old
///         confirmation bars nobody.
/// @dev    The outage is for the wallet (and its source) alone, so a step that
///         also opens a position still reads its parties. Call it as the
///         Diamond's admin: it sets the list.
library LibTestListCase {
    enum Case {
        ConfirmedListed,
        ConfirmedSource,
        NeverListed,
        NoListSet
    }

    uint8 internal constant COUNT = 4;

    /// @notice Puts `who` in state `c`.
    /// @return barred Whether a step that remembers a confirmed flag must
    ///         refuse `who`, or pay it nothing.
    function put(address diamond, address who, Case c) internal returns (bool barred) {
        MockSanctionsList list = new MockSanctionsList();
        ProfileFacet(diamond).setSanctionsOracle(address(list));
        address source = address(uint160(uint256(keccak256("recovery-source"))));
        if (c == Case.ConfirmedSource) {
            TestMutatorFacet(diamond).setVaultBannedSourceRaw(who, source);
            list.setFlagged(source, true);
            ProfileFacet(diamond).refreshSanctionsFlag(source);
        } else if (c != Case.NeverListed) {
            list.setFlagged(who, true);
            ProfileFacet(diamond).refreshSanctionsFlag(who);
        }
        list.setRevertFor(who, true);
        list.setRevertFor(source, true);
        if (c == Case.NoListSet) ProfileFacet(diamond).setSanctionsOracle(address(0));
        return c == Case.ConfirmedListed || c == Case.ConfirmedSource;
    }
}
