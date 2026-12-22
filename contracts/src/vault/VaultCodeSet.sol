// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultLedger} from "./VaultLedger.sol";
import {VaultCommitments} from "./VaultCommitments.sol";

/**
 * @title  VaultCodeSet
 * @author Vaipakam Developer Team
 * @notice #3379 B3 part 2c-2 — the two large code contracts every vault
 *         delegatecalls beside its own code: the balance record and lien rows
 *         (`VaultLedger`) and the owner's commitments (`VaultCommitments`).
 *         Created together, here, in one deployment, so they always come from
 *         one build and nothing passed in can stand in for either; the vault
 *         code reads their addresses from this set once, at its own
 *         construction, and keeps them as immutables. The third code
 *         contract, `VaultOutsideCalls`, is created by the vault code itself.
 * @dev    Split out of `VaipakamVaultImplementation`'s constructor because
 *         one creation cannot carry them all: a contract's creation code
 *         carries that of everything it creates, and is limited to 49,152
 *         bytes (EIP-3860). Each of these two may reach the 24,576-byte limit
 *         on deployed code, so this set carries no third contract; a further
 *         one goes to the vault code, which has the room. Holds nothing and
 *         has no entry but the two reads.
 */
contract VaultCodeSet {
    address public immutable LEDGER;
    address public immutable COMMITMENTS;

    constructor() {
        LEDGER = address(new VaultLedger());
        COMMITMENTS = address(new VaultCommitments());
    }
}
