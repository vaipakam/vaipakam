// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibSettingsVersion} from "./LibSettingsVersion.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibOfferCreate} from "./LibOfferCreate.sol";
import {LibVaultLedger} from "./LibVaultLedger.sol";
import {LibTierRecord} from "./LibTierRecord.sol";
import {LibVaultCommitmentTypes as T} from "../vault/LibVaultCommitmentTypes.sol";
import {LibVaultLienTypes as LT} from "../vault/LibVaultLienTypes.sol";

/// @dev The vault entry that uses a commitment (reached through the vault's
///      fallback; `VaultCommitments.openCommitted`).
interface IVaultCommitmentsOpen {
    function openCommitted(
        uint8 kind,
        bytes calldata terms,
        uint8 class_,
        uint256 ref,
        uint8 proof,
        bytes calldata sig
    ) external returns (bytes32 commitment);
}

/**
 * @title  LibOfferCommitment
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B3 part 2c — an offer is posted only under its
 *         creator's commitment, which the creator's vault checks itself
 *         (VaultOutflowPolicyDesign §3.7.1, sign then send).
 *
 *         The commitment is an `OfferPost` (`LibVaultCommitmentTypes`): the
 *         header names what the post sets aside in the creator's vault
 *         (`LibOfferCreate.creatorStake`, the one rule), and every field of
 *         the offer follows as the creator posts it. The Diamond encodes the
 *         terms from the entry's own arguments and hands them to the vault
 *         with the proof; the vault rebuilds the hash, checks the proof, and
 *         opens the offer's lien from the header in the same call. So a post
 *         whose arguments differ from what the creator committed to by one
 *         field is refused by the vault.
 * @dev    The app builds the same typed data from the same rule: the header
 *         of an ERC-20 lender offer is the lending asset and `amountMax` (or
 *         `amount`); of an ERC-20 borrower offer with ERC-20 collateral, the
 *         collateral and `collateralAmountMax` (or `collateralAmount`), and
 *         nothing for a carry-over refinance request; of an NFT lent or
 *         pledged, the NFT and one (ERC-721) or its quantity; of a rental, the
 *         prepay asset and the prepay total with the rental buffer in force.
 */
library LibOfferCommitment {
    /// @notice The commitment terms for `params` with `nonce` and
    ///         `deadline`, for offer `offerId` (created this transaction, so
    ///         the carry-over decision and the rental buffer are recorded on
    ///         it): an `OfferPost` when `takeoverLoanId` is 0, else a
    ///         `TakeoverPost` naming that loan (#3844).
    function terms(
        uint256 offerId,
        uint256 takeoverLoanId,
        LibVaipakam.CreateOfferParams calldata params,
        uint256 nonce,
        uint256 deadline
    ) internal view returns (uint8 kind, bytes memory t, address asset, bool liened) {
        uint256 tokenId;
        uint256 amount;
        (asset, tokenId, amount, liened) = LibOfferCreate.creatorStake(offerId, params);
        if (takeoverLoanId == 0) {
            kind = T.KIND_OFFER_POST;
            t = abi.encode(nonce, deadline, asset, tokenId, amount, params);
        } else {
            kind = T.KIND_TAKEOVER_POST;
            t = abi.encode(nonce, deadline, asset, tokenId, amount, takeoverLoanId, params);
        }
    }

    /**
     * @notice Have `creator`'s vault use the creator's `OfferPost` commitment
     *         for offer `offerId` with `proof`, and open the offer's own lien
     *         where the post holds one. Run after the creator's assets arrived
     *         in its vault (with a Permit2 proof, the vault pulls them here)
     *         and before `LibOfferCreate.lienCreatorStake` with
     *         `rowOpened` = true.
     */
    ///         `takeoverLoanId` is the loan a takeover offer names (#3844),
    ///         0 for any other post.
    function open(
        address creator,
        uint256 offerId,
        uint256 takeoverLoanId,
        LibVaipakam.CreateOfferParams calldata params,
        T.VaultProof calldata proof
    ) internal {
        (uint8 kind, bytes memory t, address asset, bool liened) =
            terms(offerId, takeoverLoanId, params, proof.nonce, proof.deadline);
        LibSettingsVersion.requireNamed(creator); // VLT-752
        IVaultCommitmentsOpen(LibVaultLedger.vaultOf(creator)).openCommitted(
            kind, t, liened ? LT.OFFER_PRINCIPAL : LT.NONE, offerId, proof.proof, proof.sig
        );
        // A Permit2 proof moved the stake into the vault, which booked it in
        // its own record. The VPFI fee-discount tier reads that figure, so a
        // VPFI stake refreshes the creator's tier, as every other VPFI
        // arrival does (`LibVaipakam.recordVaultDeposit`, #1820).
        if (proof.proof == T.PROOF_PERMIT && asset == LibVaipakam.storageSlot().vpfiToken && asset != address(0)) {
            LibTierRecord.refresh(creator);
        }
    }
}
