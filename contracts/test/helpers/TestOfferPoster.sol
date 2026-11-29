// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibVaultCommitmentTypes as T} from "../../src/vault/LibVaultCommitmentTypes.sol";
import {OfferCreateFacet} from "../../src/facets/OfferCreateFacet.sol";
import {VaultCommitments} from "../../src/vault/VaultCommitments.sol";
import {OfferPostCommit} from "../../script/lib/OfferPostCommit.sol";

/**
 * @title  TestOfferPoster
 * @notice #3379 Stage B3 part 2c — the tests' stand-in for a wallet that
 *         sends several calls as one: its caller is the offer's creator, and
 *         in ONE call it has the creator authorize its `OfferPost` commitment
 *         on its vault, then post the offer with the call proof. Transient
 *         storage does not survive between a test's top-level calls, so both
 *         steps run inside this one call. Reach it through
 *         {LibTestOfferPost.poster}.
 * @dev    A carry-over refinance request sets aside nothing new, so both
 *         readings of a refinance request are authorized; the one the
 *         Diamond does not rebuild dies with the transaction.
 */
contract TestOfferPoster {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint256 private nonce;

    function createOffer(address diamond, LibVaipakam.CreateOfferParams memory p, uint64 validUntil)
        external
        returns (uint256 offerId)
    {
        address creator = msg.sender;
        address vault;
        try OfferCreateFacet(diamond).getUserVault(creator) returns (address v) {
            vault = v;
        } catch {
            // No vault can be made (a paused Diamond, a refused caller): the
            // post is refused before any proof is read, so send it unproven
            // and let the Diamond's own refusal surface.
            T.VaultProof memory none;
            vm.prank(creator);
            return OfferCreateFacet(diamond).createOffer(p, validUntil, none);
        }
        uint256 n = ++nonce;
        uint256 deadline = block.timestamp + 1 days;
        // Built before the prank: the stake rule reads the Diamond (a rental's
        // buffer), and that call would take the prank meant for the vault.
        bytes32 h = OfferPostCommit.commitment(diamond, p, false, n, deadline);
        vm.prank(creator);
        VaultCommitments(vault).authorize(h);
        if (p.refinanceTargetLoanId != 0) {
            h = OfferPostCommit.commitment(diamond, p, true, n, deadline);
            vm.prank(creator);
            VaultCommitments(vault).authorize(h);
        }
        vm.prank(creator);
        offerId = OfferCreateFacet(diamond).createOffer(
            p, validUntil, T.VaultProof({proof: T.PROOF_CALL, nonce: n, deadline: deadline, sig: ""})
        );
    }

    /// @notice #3844 — as {createOffer}, for a takeover offer naming
    ///         `loanId`: the creator authorizes its `TakeoverPost` commitment,
    ///         then posts with the call proof.
    function createTakeoverOffer(
        address diamond,
        uint256 loanId,
        LibVaipakam.CreateOfferParams memory p,
        uint64 validUntil
    ) external returns (uint256 offerId) {
        address creator = msg.sender;
        address vault;
        try OfferCreateFacet(diamond).getUserVault(creator) returns (address v) {
            vault = v;
        } catch {
            // As {createOffer}: no vault, so let the Diamond's refusal surface.
            T.VaultProof memory none;
            vm.prank(creator);
            return OfferCreateFacet(diamond).createTakeoverOffer(loanId, p, validUntil, none);
        }
        uint256 n = ++nonce;
        uint256 deadline = block.timestamp + 1 days;
        // Built before the prank, as {createOffer}.
        bytes32 h = OfferPostCommit.takeoverCommitment(diamond, loanId, p, n, deadline);
        vm.prank(creator);
        VaultCommitments(vault).authorize(h);
        vm.prank(creator);
        offerId = OfferCreateFacet(diamond).createTakeoverOffer(
            loanId, p, validUntil, T.VaultProof({proof: T.PROOF_CALL, nonce: n, deadline: deadline, sig: ""})
        );
    }
}

/// @notice Where the tests' poster lives: one fixed address, its code etched
///         on first use (no deployment, so no call that a pending prank or
///         revert expectation would catch).
library LibTestOfferPost {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    address internal constant POSTER = address(uint160(uint256(keccak256("vaipakam.test.offer-poster"))));

    function poster() internal returns (TestOfferPoster) {
        if (POSTER.code.length == 0) vm.etch(POSTER, type(TestOfferPoster).runtimeCode);
        return TestOfferPoster(POSTER);
    }

    /// @notice A signature proof of `creator`'s `OfferPost` commitment to `p`,
    ///         signed with `pk`, for a test that sends `createOffer` itself
    ///         (a multicall, a gas measure). Creates the creator's vault, whose
    ///         address is the signature's domain.
    function signed(address diamond, address creator, uint256 pk, LibVaipakam.CreateOfferParams memory p)
        internal
        returns (T.VaultProof memory proof)
    {
        address vault = OfferCreateFacet(diamond).getUserVault(creator);
        proof.proof = T.PROOF_SIG;
        proof.nonce = uint256(keccak256(abi.encode(creator, p, gasleft())));
        proof.deadline = block.timestamp + 1 days;
        bytes32 h = OfferPostCommit.commitment(diamond, p, false, proof.nonce, proof.deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, OfferPostCommit.digest(vault, h));
        proof.sig = abi.encodePacked(r, s, v);
    }
}
