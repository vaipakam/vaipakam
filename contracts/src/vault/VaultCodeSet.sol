// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultLedger} from "./VaultLedger.sol";
import {VaultOutsideCalls} from "./VaultOutsideCalls.sol";
import {VaultCommitments} from "./VaultCommitments.sol";

/**
 * @title  VaultCodeSet
 * @author Vaipakam Developer Team
 * @notice #3379 B3 part 2c-2 — the three code contracts every vault
 *         delegatecalls beside its own code: the balance record and lien rows
 *         (`VaultLedger`), the swap and flash-loan bodies
 *         (`VaultOutsideCalls`) and the owner's commitments
 *         (`VaultCommitments`). Created together, here, in one deployment, so
 *         they always come from one build; the vault code reads their
 *         addresses from this set once, at its own construction, and keeps
 *         them as immutables.
 * @dev    Split out of `VaipakamVaultImplementation`'s constructor: the vault
 *         code's creation code carried all three creation codes and reached
 *         the EIP-3860 initcode limit (49,152 bytes). Holds nothing and has
 *         no entry but the three reads.
 */
contract VaultCodeSet {
    address public immutable LEDGER;
    address public immutable OUTSIDE_CALLS;
    address public immutable COMMITMENTS;

    constructor() {
        LEDGER = address(new VaultLedger());
        OUTSIDE_CALLS = address(new VaultOutsideCalls());
        COMMITMENTS = address(new VaultCommitments());
    }
}
