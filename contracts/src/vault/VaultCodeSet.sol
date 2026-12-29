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
 *         Created together, here, in one deployment, so the two always come
 *         from one build. The ledger runs one more code contract, the steps of
 *         a loan's collateral lien (`VaultLoanLiens`), which does not fit in
 *         this creation and is deployed just before it: the ledger keeps its
 *         address for good and refuses an address that does not answer as
 *         that code. The vault code reads their addresses from this set once, at its own
 *         construction, and keeps them as immutables. The small code
 *         contracts are created by the vault code itself.
 * @dev    Split out of `VaipakamVaultImplementation`'s constructor because
 *         one creation cannot carry them all: a contract's creation code
 *         carries that of everything it creates, and is limited to 49,152
 *         bytes (EIP-3860), which `FacetSizeLimitTest` checks for this set.
 *         Holds nothing and has no entry but the two reads.
 */
contract VaultCodeSet {
    address public immutable LEDGER;
    address public immutable COMMITMENTS;

    /// @param loanLiens The `VaultLoanLiens` deployed for this set.
    constructor(address loanLiens) {
        LEDGER = address(new VaultLedger(loanLiens));
        COMMITMENTS = address(new VaultCommitments());
    }
}
