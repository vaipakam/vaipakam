// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibVaultCommitmentTypes as T} from "../src/vault/LibVaultCommitmentTypes.sol";

/**
 * @title LibAcceptTermsTest
 * @notice Unit coverage for the #662 typed acceptance as the acceptor's
 *         vault commitment (#3379 B3 part 2c-2): the `Accept` terms' layout
 *         against its EIP-712 type, what an accept sets aside, and what the
 *         digest binds.
 */
contract LibAcceptTermsTest is Test {
    uint256 internal acceptorPk = 0xA11CE;
    address internal acceptor;

    function setUp() public {
        acceptor = vm.addr(acceptorPk);
    }

    /// @dev A fully-populated AcceptTerms bound to `acceptor`.
    function _terms() internal view returns (LibAcceptTerms.AcceptTerms memory a) {
        a.acceptor = acceptor;
        a.offerCreator = address(0xB0B);
        a.offerKey = keccak256("offer-42");
        a.offerType = 0; // Lender
        a.lendingAsset = address(0x1111);
        a.collateralAsset = address(0x2222);
        a.amount = 1_000e18;
        a.collateralAmount = 2e18;
        a.interestRateBps = 500;
        a.durationDays = 30;
        a.tokenId = 0;
        a.collateralTokenId = 0;
        a.quantity = 0;
        a.collateralQuantity = 0;
        a.assetType = 0; // ERC20
        a.collateralAssetType = 0;
        a.prepayAsset = address(0);
        a.useFullTermInterest = false;
        a.allowsPartialRepay = true;
        a.allowsPrepayListing = false;
        a.allowsParallelSale = false;
        a.refinanceTargetLoanId = 0;
        a.linkedLoanId = 0;
        a.parallelSaleOrderHash = bytes32(0);
        a.periodicInterestCadence = 0;
        a.riskAndTermsConsent = true;
        a.acknowledgedIlliquidLendingAsset = address(0);
        a.acknowledgedIlliquidCollateralAsset = address(0);
        a.nonce = 1;
        a.deadline = type(uint256).max;
    }

    /// The terms are the header plus the 37 `Accept` fields, and the struct
    /// hash is the vault's rule over them (`LibVaultCommitmentTypes`).
    function test_terms_areTheKindsWords() public view {
        LibAcceptTerms.AcceptTerms memory a = _terms();
        bytes memory t = LibAcceptTerms.commitmentTerms(a);
        assertEq(t.length, (T.HEADER_WORDS + T.ACCEPT_FIELDS) * 32);
        assertEq(LibAcceptTerms.commitmentHash(a), keccak256(bytes.concat(T.ACCEPT_TYPEHASH, t)));
        assertEq(LibAcceptTerms.commitmentHash(a), T.structHash(T.KIND_ACCEPT, t));
    }

    /// Every word sits where the type string names it.
    function test_terms_wordOrderMatchesTheType() public view {
        LibAcceptTerms.AcceptTerms memory a = _terms();
        a.offerKey = keccak256("k");
        a.refinanceTargetLoanId = 77;
        a.linkedLoanId = 88;
        a.parallelSaleOrderHash = keccak256("p");
        a.periodicInterestCadence = 3;
        a.acknowledgedIlliquidLendingAsset = address(0xA1);
        a.acknowledgedIlliquidCollateralAsset = address(0xA2);
        a.riskTermsHash = keccak256("r");
        a.acceptorMaxCStar = 999;
        a.integrator = address(0x1A7);
        a.minLiquidationLtvBps = 8_100;
        a.maxLiqDiscountBps = 700;
        bytes memory t = LibAcceptTerms.commitmentTerms(a);
        assertEq(_word(t, 0), a.nonce);
        assertEq(_word(t, 1), a.deadline);
        assertEq(_word(t, 2), uint160(a.collateralAsset), "set aside: the collateral");
        assertEq(_word(t, 4), a.collateralAmount);
        assertEq(_word(t, 5), uint160(a.offerCreator));
        assertEq(bytes32(_word(t, 6)), a.offerKey);
        assertEq(_word(t, 10), a.amount);
        assertEq(_word(t, 12), a.interestRateBps);
        assertEq(_word(t, 25), 77);
        assertEq(_word(t, 26), 88);
        assertEq(bytes32(_word(t, 27)), a.parallelSaleOrderHash);
        assertEq(_word(t, 28), 3);
        assertEq(_word(t, 30), 0xA1);
        assertEq(_word(t, 31), 0xA2);
        assertEq(bytes32(_word(t, 32)), a.riskTermsHash);
        assertEq(_word(t, 34), 999);
        assertEq(_word(t, 36), 0x1A7);
        assertEq(_word(t, 38), 8_100);
        assertEq(_word(t, 39), 700);
        // The type string names the same fields in the same places.
        assertEq(_nthField(T.ACCEPT_TYPE, 5), "address offerCreator");
        assertEq(_nthField(T.ACCEPT_TYPE, 27), "bytes32 parallelSaleOrderHash");
        assertEq(_nthField(T.ACCEPT_TYPE, 32), "bytes32 riskTermsHash");
        assertEq(_nthField(T.ACCEPT_TYPE, 39), "uint16 maxLiqDiscountBps");
        assertEq(_nthField(T.ACCEPT_TYPE, 40), "uint64 dueBy");
        assertEq(_nthField(T.ACCEPT_TYPE, 41), "uint64 settingsVersion"); // VLT-752
    }

    /// A borrower accepting an ERC-20 loan sets aside its collateral; an NFT
    /// collateral by id; a lender acceptor and a rental set nothing aside.
    function test_stake_followsTheCollateralLienRule() public view {
        LibAcceptTerms.AcceptTerms memory a = _terms();
        (address asset, uint256 id, uint256 amount) = LibAcceptTerms.stake(a);
        assertEq(asset, a.collateralAsset);
        assertEq(id, 0);
        assertEq(amount, a.collateralAmount);

        a.collateralAssetType = 1;
        a.collateralTokenId = 9;
        (asset, id, amount) = LibAcceptTerms.stake(a);
        assertEq(id, 9);
        assertEq(amount, 1, "an ERC-721 is one");

        a.collateralAssetType = 2;
        a.collateralQuantity = 4;
        (asset, id, amount) = LibAcceptTerms.stake(a);
        assertEq(amount, 4, "an ERC-1155 is its quantity");

        a.offerType = 1; // a borrower's offer: the acceptor lends
        (asset, id, amount) = LibAcceptTerms.stake(a);
        assertEq(asset, address(0));
        assertEq(amount, 0);

        a.offerType = 0;
        a.assetType = 1; // a rental: its prepay is not liened
        (asset, id, amount) = LibAcceptTerms.stake(a);
        assertEq(amount, 0);
    }

    /// Changing ANY bound field changes the commitment (term binding).
    function test_fieldMutationChangesTheCommitment() public view {
        LibAcceptTerms.AcceptTerms memory a = _terms();
        bytes32 h = LibAcceptTerms.commitmentHash(a);
        a.collateralAsset = address(0xDEAD); // the dummy-asset phishing swap
        assertTrue(LibAcceptTerms.commitmentHash(a) != h);
        a = _terms();
        a.integrator = address(0xBEEF);
        assertTrue(LibAcceptTerms.commitmentHash(a) != h);
    }

    /// The acceptor is not in the typed data: it is the vault's owner, which
    /// the digest binds through the vault's own address.
    function test_digest_bindsTheVaultNotTheField() public view {
        LibAcceptTerms.AcceptTerms memory a = _terms();
        bytes32 h = LibAcceptTerms.commitmentHash(a);
        a.acceptor = address(0xC0FFEE);
        assertEq(LibAcceptTerms.commitmentHash(a), h);
        assertTrue(LibAcceptTerms.digestFor(a, address(0x1)) != LibAcceptTerms.digestFor(a, address(0x2)));
    }

    /// An acceptance never shares a type with any other commitment kind.
    function test_kind_distinctFromEveryOther() public pure {
        assertTrue(T.ACCEPT_TYPEHASH != T.OFFER_POST_TYPEHASH);
        assertTrue(T.ACCEPT_TYPEHASH != T.TAKEOVER_POST_TYPEHASH);
        assertTrue(T.ACCEPT_TYPEHASH != T.SET_ASIDE_TYPEHASH);
        // Word 7 of an acceptance's terms is the offer's side.
        uint256[23] memory words;
        assertEq(T.heldClass(T.KIND_ACCEPT, abi.encode(words)), 3, "a borrower's acceptance holds for the collateral lien");
        words[7] = 1;
        assertEq(T.heldClass(T.KIND_ACCEPT, abi.encode(words)), 0, "a lender's holds for none");
        assertEq(T.heldClass(T.KIND_OFFER_POST, abi.encode(words)), 0);
    }

    function _word(bytes memory t, uint256 i) private pure returns (uint256 w) {
        assembly ("memory-safe") {
            w := mload(add(add(t, 0x20), mul(i, 0x20)))
        }
    }

    /// @dev The `n`th field ("type name") of an EIP-712 type string.
    function _nthField(string memory typ, uint256 n) private pure returns (string memory) {
        bytes memory b = bytes(typ);
        uint256 i;
        while (b[i] != "(") ++i;
        ++i;
        for (uint256 k; k < n; ++k) {
            while (b[i] != ",") ++i;
            ++i;
        }
        uint256 j = i;
        while (b[j] != "," && b[j] != ")") ++j;
        bytes memory out = new bytes(j - i);
        for (uint256 k; k < out.length; ++k) out[k] = b[i + k];
        return string(out);
    }
}
