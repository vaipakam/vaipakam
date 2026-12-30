// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultCommitments} from "../src/vault/VaultCommitments.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {LibVaultCommitmentTypes as T} from "../src/vault/LibVaultCommitmentTypes.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {OfferPostCommit} from "../script/lib/OfferPostCommit.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @dev One transaction as one call: the creator authorizes the commitment it
///      means, then sends a post (which may differ from it).
contract MismatchDriver is Test {
    function authorizeThenPost(
        address diamond,
        address creator,
        LibVaipakam.CreateOfferParams memory meant,
        LibVaipakam.CreateOfferParams memory sent
    ) external returns (uint256) {
        address vault = VaultFactoryFacet(diamond).getOrCreateUserVault(creator);
        uint256 deadline = block.timestamp + 1 days;
        vm.prank(creator);
        VaultCommitments(vault).authorize(OfferPostCommit.commitment(diamond, meant, false, 1, deadline));
        vm.prank(creator);
        return OfferCreateFacet(diamond).createOffer(
            sent, type(uint64).max, T.VaultProof({proof: T.PROOF_CALL, nonce: 1, deadline: deadline, sig: ""})
        );
    }
}

/**
 * @title  OfferPostCommitmentTest
 * @notice #3379 Stage B3 part 2c — an offer is posted only under its
 *         creator's `OfferPost` commitment, which the creator's vault checks
 *         itself and from which it opens the offer's lien: a post that differs
 *         from the commitment by one field is refused, a signature is used
 *         once, and only the creator's own proof counts.
 */
contract OfferPostCommitmentTest is SetupTest {
    uint256 internal constant PRINCIPAL = 1_000 ether;
    MismatchDriver internal driver;

    function setUp() public {
        setupHelper();
        driver = new MismatchDriver();
        ERC20Mock(mockERC20).mint(lender, 10 * PRINCIPAL);
        ERC20Mock(mockCollateralERC20).mint(borrower, 10 * PRINCIPAL);
        vm.prank(lender);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
    }

    function _params(LibVaipakam.OfferType side) internal view returns (LibVaipakam.CreateOfferParams memory p) {
        p.offerType = side;
        p.lendingAsset = mockERC20;
        p.amount = PRINCIPAL;
        p.amountMax = PRINCIPAL;
        p.interestRateBps = 500;
        p.interestRateBpsMax = 500;
        p.collateralAsset = mockCollateralERC20;
        p.collateralAmount = (PRINCIPAL * 18) / 10;
        p.collateralAmountMax = (PRINCIPAL * 18) / 10;
        p.durationDays = 30;
        p.assetType = LibVaipakam.AssetType.ERC20;
        p.collateralAssetType = LibVaipakam.AssetType.ERC20;
        p.prepayAsset = mockERC20;
        p.creatorRiskAndTermsConsent = true;
        p.fillMode = LibVaipakam.FillMode.Partial;
    }

    function _row(address who, uint256 offerId) internal returns (LT.Lien memory) {
        address v = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(who);
        return abi.decode(
            VaipakamVaultImplementation(v).ledger(abi.encodeCall(VaultLedger.lienOf, (LT.OFFER_PRINCIPAL, offerId))),
            (LT.Lien)
        );
    }

    function test_lenderPost_vaultOpensTheLienUnderTheCommitment() public {
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Lender);
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LT.Lien memory r = _row(lender, offerId);
        assertEq(r.asset, mockERC20);
        assertEq(r.amount, PRINCIPAL);
        assertTrue(r.commitment != bytes32(0), "the row names the commitment");
    }

    function test_borrowerPost_liensTheCollateralUnderTheCommitment() public {
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Borrower);
        vm.prank(borrower);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LT.Lien memory r = _row(borrower, offerId);
        assertEq(r.asset, mockCollateralERC20);
        assertEq(r.amount, p.collateralAmountMax);
        assertTrue(r.commitment != bytes32(0));
    }

    /// @dev The design's own test (ruling 2026-11-29): the entry's arguments
    ///      and the committed terms differ by one field, and the opening is
    ///      refused by the vault.
    function test_postDifferingByOneField_refused() public {
        LibVaipakam.CreateOfferParams memory meant = _params(LibVaipakam.OfferType.Lender);
        LibVaipakam.CreateOfferParams memory sent = _params(LibVaipakam.OfferType.Lender);
        sent.interestRateBps = meant.interestRateBps + 1;
        sent.interestRateBpsMax = meant.interestRateBps + 1;
        bytes32 h = OfferPostCommit.commitment(address(diamond), sent, false, 1, block.timestamp + 1 days);
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotProven.selector, h, T.PROOF_CALL));
        driver.authorizeThenPost(address(diamond), lender, meant, sent);
    }

    function test_postAsCommitted_accepted() public {
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Lender);
        uint256 offerId = driver.authorizeThenPost(address(diamond), lender, p, p);
        assertEq(_row(lender, offerId).amount, PRINCIPAL);
    }

    function test_signedPost_usedOnce() public {
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Lender);
        T.VaultProof memory proof = LibTestOfferPost.signed(address(diamond), lender, lenderPk, p);
        vm.prank(lender);
        OfferCreateFacet(address(diamond)).createOffer(p, type(uint64).max, proof);
        bytes32 h = OfferPostCommit.commitment(address(diamond), p, false, proof.nonce, proof.deadline);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentUsedAlready.selector, h));
        OfferCreateFacet(address(diamond)).createOffer(p, type(uint64).max, proof);
    }

    function test_someoneElsesSignature_refused() public {
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Lender);
        // The borrower's key signs the lender's commitment.
        T.VaultProof memory proof = LibTestOfferPost.signed(address(diamond), lender, borrowerPk, p);
        bytes32 h = OfferPostCommit.commitment(address(diamond), p, false, proof.nonce, proof.deadline);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotProven.selector, h, T.PROOF_SIG));
        OfferCreateFacet(address(diamond)).createOffer(p, type(uint64).max, proof);
    }

    function test_noProof_refused() public {
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Lender);
        T.VaultProof memory proof = T.VaultProof({proof: T.PROOF_CALL, nonce: 5, deadline: block.timestamp + 1, sig: ""});
        bytes32 h = OfferPostCommit.commitment(address(diamond), p, false, 5, block.timestamp + 1);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotProven.selector, h, T.PROOF_CALL));
        OfferCreateFacet(address(diamond)).createOffer(p, type(uint64).max, proof);
    }

    function test_unknownProof_refused() public {
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Lender);
        T.VaultProof memory proof = T.VaultProof({proof: 9, nonce: 6, deadline: block.timestamp + 1, sig: ""});
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentProofUnknown.selector, uint8(9)));
        OfferCreateFacet(address(diamond)).createOffer(p, type(uint64).max, proof);
    }
}
