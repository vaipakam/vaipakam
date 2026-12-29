// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

/**
 * @title  LibSafetyStep
 * @author Vaipakam Developer Team
 * @notice The typed messages of a signed safety step (#4201, #4973): a
 *         repayment, a collateral top-up and a claim that a position's holder
 *         signs, and a co-signature and a cancel of a waiting payout that an
 *         account's signer signs, so that anyone may send it and pay the
 *         network fee. This library is the domain, the type hashes and the
 *         digests, and nothing else; `SafetyStepFacet` runs the steps.
 * @dev    The off-chain statement of the same messages is
 *         `packages/lib/src/safetyStep.ts`; a test holds the two to one digest.
 */
library LibSafetyStep {
    /// @notice Repay from the signer's own vault balance.
    /// @param signer          The borrower position's holder, who pays.
    /// @param loanId          The loan.
    /// @param asset           The lending asset the signer expects to pay in.
    /// @param principalAmount Zero repays in full, else the part of the principal.
    /// @param maxTotal        The most the step may take from the vault in all.
    /// @param nonce           Any number the signer has not used.
    /// @param deadline        The last second it may run.
    struct SafetyRepay {
        address signer;
        uint256 loanId;
        address asset;
        uint256 principalAmount;
        uint256 maxTotal;
        uint256 nonce;
        uint256 deadline;
    }

    /// @notice Add collateral from the signer's own vault balance.
    /// @param signer   The borrower position's holder, whose balance is pledged.
    /// @param loanId   The loan.
    /// @param asset    The loan's collateral, or one of its basket's assets.
    /// @param amount   Exactly how much joins the collateral.
    /// @param nonce    Any number the signer has not used.
    /// @param deadline The last second it may run.
    struct SafetyAddCollateral {
        address signer;
        uint256 loanId;
        address asset;
        uint256 amount;
        uint256 nonce;
        uint256 deadline;
    }

    /// @notice Collect a repaid loan's side into its holder's vault.
    /// @param signer        The holder's manager: the holder itself, unless its
    ///                      account was replaced.
    /// @param loanId        The loan.
    /// @param side          0 the lender position, 1 the borrower position.
    /// @param transferCount How often the position had moved when this was
    ///                      signed. One more transfer ends the message for good.
    /// @param nonce         Any number the signer has not used.
    /// @param deadline      The last second it may run.
    struct SafetyClaim {
        address signer;
        uint256 loanId;
        uint8 side;
        uint256 transferCount;
        uint256 nonce;
        uint256 deadline;
    }

    /// @notice Co-sign one waiting payout, as it stands in the message: a
    ///         signer sees only this, so it states the whole payment.
    /// @param signer    One of the account's signers.
    /// @param account   Whose payout it is.
    /// @param payoutId  The waiting payout.
    /// @param kind      `AssetType` as a uint8.
    /// @param asset     The token.
    /// @param tokenId   Zero for an ERC-20.
    /// @param maxAmount The most that may still be waiting when it runs.
    /// @param recipient Who the payout pays.
    /// @param nonce     Any number the signer has not used.
    /// @param deadline  The last second it may run.
    struct SafetyCosignPayout {
        address signer;
        address account;
        uint256 payoutId;
        uint8 kind;
        address asset;
        uint256 tokenId;
        uint256 maxAmount;
        address recipient;
        uint256 nonce;
        uint256 deadline;
    }

    /// @notice Cancel one waiting payout. It moves nothing out of the vault.
    /// @param signer   The account's manager or one of its signers.
    /// @param account  Whose payout it is.
    /// @param payoutId The waiting payout.
    /// @param nonce    Any number the signer has not used.
    /// @param deadline The last second it may run.
    struct SafetyCancelPayout {
        address signer;
        address account;
        uint256 payoutId;
        uint256 nonce;
        uint256 deadline;
    }

    uint8 internal constant LENDER_SIDE = 0;
    uint8 internal constant BORROWER_SIDE = 1;

    bytes32 internal constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant NAME_HASH = keccak256("Vaipakam SafetyStep");
    bytes32 internal constant VERSION_HASH = keccak256("1");

    bytes32 internal constant REPAY_TYPEHASH = keccak256(
        "SafetyRepay(address signer,uint256 loanId,address asset,uint256 principalAmount,uint256 maxTotal,uint256 nonce,uint256 deadline)"
    );
    bytes32 internal constant ADD_COLLATERAL_TYPEHASH = keccak256(
        "SafetyAddCollateral(address signer,uint256 loanId,address asset,uint256 amount,uint256 nonce,uint256 deadline)"
    );
    bytes32 internal constant CLAIM_TYPEHASH = keccak256(
        "SafetyClaim(address signer,uint256 loanId,uint8 side,uint256 transferCount,uint256 nonce,uint256 deadline)"
    );

    bytes32 internal constant COSIGN_PAYOUT_TYPEHASH = keccak256(
        "SafetyCosignPayout(address signer,address account,uint256 payoutId,uint8 kind,address asset,uint256 tokenId,uint256 maxAmount,address recipient,uint256 nonce,uint256 deadline)"
    );
    bytes32 internal constant CANCEL_PAYOUT_TYPEHASH = keccak256(
        "SafetyCancelPayout(address signer,address account,uint256 payoutId,uint256 nonce,uint256 deadline)"
    );

    /// @notice The domain on this network and Diamond, computed on every call
    ///         so a fork of the network never shares it.
    function domainSeparator() internal view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)));
    }

    /// @notice The digest a wallet signs for `m`.
    function digest(SafetyRepay calldata m) internal view returns (bytes32) {
        return _digest(
            keccak256(
                abi.encode(
                    REPAY_TYPEHASH, m.signer, m.loanId, m.asset, m.principalAmount, m.maxTotal, m.nonce, m.deadline
                )
            )
        );
    }

    /// @notice The digest a wallet signs for `m`.
    function digest(SafetyAddCollateral calldata m) internal view returns (bytes32) {
        return _digest(
            keccak256(abi.encode(ADD_COLLATERAL_TYPEHASH, m.signer, m.loanId, m.asset, m.amount, m.nonce, m.deadline))
        );
    }

    /// @notice The digest a wallet signs for `m`.
    function digest(SafetyClaim calldata m) internal view returns (bytes32) {
        return _digest(
            keccak256(abi.encode(CLAIM_TYPEHASH, m.signer, m.loanId, m.side, m.transferCount, m.nonce, m.deadline))
        );
    }

    /// @notice The digest a wallet signs for `m`.
    function digest(SafetyCosignPayout calldata m) internal view returns (bytes32) {
        // Every field is one full word in the type's own order, so the
        // struct encodes as its fields do.
        return _digest(keccak256(abi.encode(COSIGN_PAYOUT_TYPEHASH, m)));
    }

    /// @notice The digest a wallet signs for `m`.
    function digest(SafetyCancelPayout calldata m) internal view returns (bytes32) {
        return _digest(keccak256(abi.encode(CANCEL_PAYOUT_TYPEHASH, m)));
    }

    /// @notice Whether `signer` signed `digest_`: a key's signature or a
    ///         contract wallet's own answer, by the checker signed offers use.
    function signed(address signer, bytes32 digest_, bytes memory signature) internal view returns (bool) {
        return SignatureChecker.isValidSignatureNow(signer, digest_, signature);
    }

    function _digest(bytes32 structHash) private view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
    }
}
