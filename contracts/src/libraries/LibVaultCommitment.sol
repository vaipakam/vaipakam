// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibSettingsVersion} from "./LibSettingsVersion.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibFacet} from "./LibFacet.sol";
import {LibTierRecord} from "./LibTierRecord.sol";
import {IVaultCommitmentsOpen} from "./LibOfferCommitment.sol";
import {LibVaultCommitmentTypes as T} from "../vault/LibVaultCommitmentTypes.sol";

/**
 * @title  LibVaultCommitment
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B3 part 2c-3a — the Diamond's one call for an owner
 *         step that opens or widens a row of the owner's own vault under the
 *         owner's commitment (a lending balance, a borrowing's reserve). The
 *         Diamond encodes the terms from the entry's own arguments; the vault
 *         rebuilds the hash, checks the proof, and opens or widens the row
 *         from the header in the same call, so an entry whose arguments differ
 *         from what the owner committed to by one field is refused.
 */
library LibVaultCommitment {
    /// @notice Have `owner`'s vault (made if it has none) use the owner's
    ///         commitment of `kind` with `terms` and `proof`, opening or
    ///         widening the row of `class_` for `ref`. With a Permit2 proof the
    ///         vault pulls what the header names from the owner's wallet.
    function open(
        address owner,
        uint8 kind,
        bytes memory terms,
        uint8 class_,
        uint256 ref,
        T.VaultProof calldata proof
    ) internal returns (bytes32 commitment) {
        LibSettingsVersion.requireNamed(owner); // VLT-752
        commitment =
            IVaultCommitmentsOpen(LibFacet.vaultOf(owner)).openCommitted(kind, terms, class_, ref, proof.proof, proof.sig);
        // A Permit2 proof moved the amount into the vault, which booked it in
        // its own record; a VPFI arrival refreshes the owner's fee-discount
        // tier, as every other VPFI arrival does (#1820).
        if (proof.proof == T.PROOF_PERMIT) {
            (,, address asset,,) = T.header(terms);
            if (asset == LibVaipakam.storageSlot().vpfiToken && asset != address(0)) LibTierRecord.refresh(owner);
        }
    }
}
