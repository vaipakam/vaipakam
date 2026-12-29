// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {NamedSettings} from "./NamedSettings.sol";
import {Vm} from "forge-std/Vm.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibVaultCommitmentTypes as T} from "../../src/vault/LibVaultCommitmentTypes.sol";
import {OfferCreateFacet} from "../../src/facets/OfferCreateFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {MetricsFacet} from "../../src/facets/MetricsFacet.sol";

/// @dev The one config read the header of a rental post needs.
interface IOfferPostRiskConfig {
    function getRiskConfig() external view returns (uint256 volatilityLtvThresholdBps, uint256 rentalBufferBps);
}

/**
 * @title  OfferPostCommit
 * @notice #3379 Stage B3 part 2c — the creator's `OfferPost` commitment, built
 *         off-chain the way an app builds it: from the offer's own fields and
 *         the rule `LibOfferCreate.creatorStake` states (see
 *         `LibOfferCommitment`), never by asking the Diamond for a hash. The
 *         scripts sign it with the creator's key; the tests' poster
 *         (`test/helpers/TestOfferPoster.sol`) authorizes it by the owner's
 *         call. A copy of the rule here is self-checking: if it drifts from
 *         the Diamond's, every post through it is refused by the vault.
 */
library OfferPostCommit {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    /// @notice What posting `p` sets aside (the header's asset, id and
    ///         amount). `carryOver` = the post is a carry-over refinance
    ///         request, which sets aside nothing new.
    function stake(address diamond, LibVaipakam.CreateOfferParams memory p, bool carryOver)
        internal
        view
        returns (address asset, uint256 tokenId, uint256 amount)
    {
        bool erc20Loan = p.assetType == LibVaipakam.AssetType.ERC20;
        if (p.offerType == LibVaipakam.OfferType.Lender) {
            if (erc20Loan) return (p.lendingAsset, 0, p.amountMax == 0 ? p.amount : p.amountMax);
            return (p.lendingAsset, p.tokenId, p.assetType == LibVaipakam.AssetType.ERC721 ? 1 : p.quantity);
        }
        if (!erc20Loan) {
            uint256 prepay = p.amount * p.durationDays;
            return (p.prepayAsset, 0, prepay + (prepay * _rentalBufferBps(diamond)) / 10_000);
        }
        bool nft = p.collateralAssetType != LibVaipakam.AssetType.ERC20;
        if (carryOver) return (p.collateralAsset, nft ? p.collateralTokenId : 0, 0);
        if (nft) {
            return (
                p.collateralAsset,
                p.collateralTokenId,
                p.collateralAssetType == LibVaipakam.AssetType.ERC721 ? 1 : p.collateralQuantity
            );
        }
        return (p.collateralAsset, 0, p.collateralAmountMax == 0 ? p.collateralAmount : p.collateralAmountMax);
    }

    /// @notice Whether the Diamond will read `creator`'s post of `p` as a
    ///         carry-over refinance request, which sets aside nothing new:
    ///         the rule `LibAutoRefinanceCheck.isCarryOver` states, read from
    ///         the Diamond's public views as an app reads it. The header the
    ///         creator signs depends on it.
    function carryOver(address diamond, address creator, LibVaipakam.CreateOfferParams memory p)
        internal
        view
        returns (bool)
    {
        if (p.refinanceTargetLoanId == 0) return false;
        LibVaipakam.Loan memory loan = LoanFacet(diamond).getLoanDetails(p.refinanceTargetLoanId);
        if (creator != loan.borrower) return false;
        if (p.collateralAmountMax != 0 && p.collateralAmountMax != p.collateralAmount) return false;
        if (
            p.collateralAmount != loan.collateralAmount
                || p.collateralTokenId != loan.collateralTokenId
                || p.collateralQuantity != loan.collateralQuantity
        ) return false;
        LibVaipakam.Encumbrance memory lien = MetricsFacet(diamond).getLoanCollateralLien(p.refinanceTargetLoanId);
        return lien.user != address(0) && !lien.released;
    }

    /// @notice The commitment's EIP-712 struct hash.
    function commitment(
        address diamond,
        LibVaipakam.CreateOfferParams memory p,
        bool carryOver,
        uint256 nonce,
        uint256 deadline
    ) internal view returns (bytes32) {
        (address asset, uint256 tokenId, uint256 amount) = stake(diamond, p, carryOver);
        return T.structHash(T.KIND_OFFER_POST, abi.encode(nonce, deadline, asset, tokenId, amount, p));
    }

    /// @notice #3844 — the `TakeoverPost` commitment's struct hash: the
    ///         `OfferPost` header, the loan the offer takes over, then `p`.
    function takeoverCommitment(
        address diamond,
        uint256 loanId,
        LibVaipakam.CreateOfferParams memory p,
        uint256 nonce,
        uint256 deadline
    ) internal view returns (bytes32) {
        (address asset, uint256 tokenId, uint256 amount) = stake(diamond, p, false);
        return T.structHash(T.KIND_TAKEOVER_POST, abi.encode(nonce, deadline, asset, tokenId, amount, loanId, p));
    }

    /// @notice The digest the creator signs for `h` in its vault's domain.
    function digest(address vault, bytes32 h) internal view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("Vaipakam Vault"), keccak256("1"), block.chainid, vault)
        );
        return keccak256(abi.encodePacked("\x19\x01", domain, h));
    }

    /**
     * @notice Post `p` as the holder of `key`, under its signed commitment:
     *         resolve (or create) the creator's vault, sign the commitment in
     *         its domain, and send `createOffer` with the signature proof. Run
     *         inside `vm.startBroadcast(key)`.
     */
    function post(uint256 key, address diamond, LibVaipakam.CreateOfferParams memory p, uint64 validUntil)
        internal
        returns (uint256 offerId)
    {
        address creator = vm.addr(key);
        address vault = VaultFactoryFacet(diamond).getOrCreateUserVault(creator);
        // The account nonce after the vault step: unique per post.
        uint256 nonce = uint256(keccak256(abi.encode(creator, vm.getNonce(creator))));
        uint256 deadline = block.timestamp + 1 days;
        bytes32 h = commitment(diamond, p, carryOver(diamond, creator, p), nonce, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest(vault, h));
        offerId = abi.decode(
            NamedSettings.send(
                diamond,
                creator,
                abi.encodeCall(
                    OfferCreateFacet.createOffer,
                    (
                        p,
                        validUntil,
                        T.VaultProof({
                            proof: T.PROOF_SIG, nonce: nonce, deadline: deadline, sig: abi.encodePacked(r, s, v)
                        })
                    )
                )
            ),
            (uint256)
        );
    }

    /// @notice #3844 — as {post}, for a takeover offer naming `loanId`.
    function postTakeover(
        uint256 key,
        address diamond,
        uint256 loanId,
        LibVaipakam.CreateOfferParams memory p,
        uint64 validUntil
    ) internal returns (uint256 offerId) {
        address creator = vm.addr(key);
        address vault = VaultFactoryFacet(diamond).getOrCreateUserVault(creator);
        uint256 nonce = uint256(keccak256(abi.encode(creator, vm.getNonce(creator))));
        uint256 deadline = block.timestamp + 1 days;
        bytes32 h = takeoverCommitment(diamond, loanId, p, nonce, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest(vault, h));
        offerId = abi.decode(
            NamedSettings.send(
                diamond,
                creator,
                abi.encodeCall(
                    OfferCreateFacet.createTakeoverOffer,
                    (
                        loanId, p, validUntil,
            T.VaultProof({proof: T.PROOF_SIG, nonce: nonce, deadline: deadline, sig: abi.encodePacked(r, s, v)})
                    )
                )
            ),
            (uint256)
        );
    }

    /// @notice #3379 B3 part 2c-3a — a signature proof, by the holder of
    ///         `key`, of its `LendingBalance` commitment adding `amount` of
    ///         `asset` with no renewal. Resolves (or creates) the vault, so run
    ///         it inside `vm.startBroadcast(key)` before the add.
    function lendingBalanceProof(uint256 key, address diamond, address asset, uint256 amount)
        internal
        returns (T.VaultProof memory)
    {
        return lendingBalanceProof(key, diamond, asset, amount, 0, false, 0);
    }

    /// @notice As above, with the renewal terms the owner signs: how high the
    ///         balance and what its loans owe may be renewed, whether interest
    ///         counts too, and until when.
    function lendingBalanceProof(
        uint256 key,
        address diamond,
        address asset,
        uint256 amount,
        uint256 renewCeiling,
        bool renewInterest,
        uint64 renewUntil
    ) internal returns (T.VaultProof memory) {
        address owner = vm.addr(key);
        address vault = VaultFactoryFacet(diamond).getOrCreateUserVault(owner);
        uint256 nonce = uint256(keccak256(abi.encode(owner, vm.getNonce(owner), asset, amount)));
        uint256 deadline = block.timestamp + 1 days;
        bytes32 h = T.structHash(
            T.KIND_LENDING_BALANCE,
            abi.encode(nonce, deadline, asset, uint256(0), amount, renewCeiling, renewInterest, renewUntil)
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest(vault, h));
        return T.VaultProof({proof: T.PROOF_SIG, nonce: nonce, deadline: deadline, sig: abi.encodePacked(r, s, v)});
    }

    /// @notice A call proof nobody authorized, for a refusal probe whose
    ///         expected refusal comes before the vault checks the commitment.
    function unproven() internal view returns (T.VaultProof memory) {
        return T.VaultProof({proof: T.PROOF_CALL, nonce: 0, deadline: block.timestamp, sig: ""});
    }

    function _rentalBufferBps(address diamond) private view returns (uint256 bps) {
        try IOfferPostRiskConfig(diamond).getRiskConfig() returns (uint256, uint256 b) {
            return b;
        } catch {
            return LibVaipakam.RENTAL_BUFFER_BPS;
        }
    }
}
