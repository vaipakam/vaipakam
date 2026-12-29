// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {VaultCommitments} from "../src/vault/VaultCommitments.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";
import {LibVaultCommitmentTypes as T} from "../src/vault/LibVaultCommitmentTypes.sol";
import {LibVaultLienRows as R} from "../src/vault/LibVaultLienRows.sol";
import {Vm} from "forge-std/Vm.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title  VaultBalanceCommitmentTest
 * @notice #3379 B3 part 2c-3a — a lending balance and a borrowing's reserve
 *         grow only under their owner's own commitment, which the owner's
 *         vault checks: the row widens by exactly what the owner committed to,
 *         stands under that commitment with the renewal terms it signed, and
 *         the Diamond cannot point the commitment at another row.
 */
contract VaultBalanceCommitmentTest is SetupTest {
    function setUp() public {
        setupHelper();
    }

    function _vault(address who) internal returns (VaipakamVaultImplementation) {
        return VaipakamVaultImplementation(VaultFactoryFacet(address(diamond)).getOrCreateUserVault(who));
    }

    function _row(address who, uint8 cls, uint256 ref) internal returns (LT.Lien memory) {
        return abi.decode(_vault(who).ledger(abi.encodeCall(VaultLedger.lienOf, (cls, ref))), (LT.Lien));
    }

    function _standing(address who, uint8 cls, uint256 ref) internal returns (LT.Standing memory) {
        return abi.decode(_vault(who).ledger(abi.encodeCall(VaultLedger.standingOf, (cls, ref))), (LT.Standing));
    }

    function _fundWallet(address who, uint256 amount) internal {
        ERC20Mock(mockERC20).mint(who, amount);
        vm.prank(who);
        ERC20(mockERC20).approve(address(diamond), amount);
    }

    function _lbTerms(uint256 nonce, uint256 amount, uint256 ceiling) internal view returns (bytes memory) {
        return abi.encode(nonce, block.timestamp + 1 days, mockERC20, uint256(0), amount, ceiling, true, uint64(9_999_999_999));
    }

    function test_add_widensTheRowUnderEachCommitmentWithItsRenewalTerms() public {
        uint256 ref = uint256(uint160(mockERC20));
        _fundWallet(lender, 300 ether);

        vm.prank(lender);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, 100 ether, 500 ether, true, 2_000_000_000);
        LT.Lien memory r = _row(lender, LT.LENDING_MANDATE, ref);
        assertEq(r.amount, 100 ether, "the row holds what was committed");
        assertTrue(r.commitment != bytes32(0), "under the owner's commitment");
        LT.Standing memory st = _standing(lender, LT.LENDING_MANDATE, ref);
        assertEq(st.commitment, r.commitment, "the balance stands under it");
        assertEq(st.renewCeiling, 500 ether);
        assertTrue(st.renewInterest);
        assertEq(st.renewUntil, 2_000_000_000);

        vm.prank(lender);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, 200 ether);
        LT.Lien memory r2 = _row(lender, LT.LENDING_MANDATE, ref);
        assertEq(r2.amount, 300 ether, "a second commitment widens the same row");
        assertTrue(r2.commitment != r.commitment, "the row now stands under the latest commitment");
        LT.Standing memory st2 = _standing(lender, LT.LENDING_MANDATE, ref);
        assertEq(st2.renewCeiling, 0, "the latest commitment's renewal terms replace the earlier ones");
        assertEq(LendingBalanceFacet(address(diamond)).getLendingBalance(lender, mockERC20), 300 ether);
    }

    /// The vault states each widening's standing: the row, the commitment it
    /// now stands under and that commitment's renewal terms.
    function test_add_emitsLienStandingWithTheSignedRenewalTerms() public {
        uint256 ref = uint256(uint160(mockERC20));
        bytes32 k = LT.key(LT.LENDING_MANDATE, ref);
        _fundWallet(lender, 100 ether);
        address vault = address(_vault(lender));

        vm.recordLogs();
        // Row key and every data field; the commitment topic is checked below
        // against the row, since its hash is made inside the call.
        vm.expectEmit(true, false, false, true, vault);
        emit R.LienStanding(k, bytes32(0), 500 ether, true, 2_000_000_000);
        vm.prank(lender);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, 100 ether, 500 ether, true, 2_000_000_000);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 committed = _row(lender, LT.LENDING_MANDATE, ref).commitment;
        uint256 seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != vault || logs[i].topics[0] != R.LienStanding.selector) continue;
            ++seen;
            assertEq(logs[i].topics[1], k, "the lending balance row");
            assertEq(logs[i].topics[2], committed, "the commitment the row stands under");
            (uint256 ceiling, bool interest, uint64 until) = abi.decode(logs[i].data, (uint256, bool, uint64));
            assertEq(ceiling, 500 ether, "renewal ceiling");
            assertTrue(interest, "interest renews too");
            assertEq(until, 2_000_000_000, "renewals end");
        }
        assertEq(seen, 1, "one standing per widening");
    }

    function test_add_refusedWithoutTheOwnersProof() public {
        _fundWallet(lender, 100 ether);
        _vault(lender);
        T.VaultProof memory proof =
            T.VaultProof({proof: T.PROOF_CALL, nonce: 1, deadline: block.timestamp + 1 days, sig: ""});
        bytes32 h = T.structHash(T.KIND_LENDING_BALANCE, _lbTerms(1, 100 ether, 0));
        // Unproven: nobody authorized it.
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotProven.selector, h, T.PROOF_CALL));
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).addLendingBalance(mockERC20, 100 ether, 0, true, 9_999_999_999, proof);
    }

    function test_add_refusedWhenTheEntryDiffersFromTheSignedCommitment() public {
        _fundWallet(lender, 100 ether);
        address vault = address(_vault(lender));
        uint256 nonce = 7;
        // The owner signs 100 with no renewal; the entry asks a renewal ceiling.
        bytes32 signedHash = T.structHash(
            T.KIND_LENDING_BALANCE,
            abi.encode(nonce, block.timestamp + 1 days, mockERC20, uint256(0), 100 ether, uint256(0), false, uint64(0))
        );
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Vaipakam Vault"),
                keccak256("1"),
                block.chainid,
                vault
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(lenderPk, keccak256(abi.encodePacked("\x19\x01", domain, signedHash)));
        T.VaultProof memory proof = T.VaultProof({
            proof: T.PROOF_SIG, nonce: nonce, deadline: block.timestamp + 1 days, sig: abi.encodePacked(r, s, v)
        });
        bytes32 asked = T.structHash(
            T.KIND_LENDING_BALANCE,
            abi.encode(nonce, block.timestamp + 1 days, mockERC20, uint256(0), 100 ether, 1000 ether, false, uint64(0))
        );
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotProven.selector, asked, T.PROOF_SIG));
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).addLendingBalance(mockERC20, 100 ether, 1000 ether, false, 0, proof);

        // The entry as signed goes through.
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).addLendingBalance(mockERC20, 100 ether, 0, false, 0, proof);
        assertEq(_row(lender, LT.LENDING_MANDATE, uint256(uint160(mockERC20))).amount, 100 ether);
    }

    /// @dev Authorize, then have the Diamond use the commitment for another
    ///      row, in one call (transient authorize).
    function redirect(address owner, uint8 kind, bytes calldata terms, uint8 class_, uint256 ref) external {
        VaipakamVaultImplementation vault = _vault(owner);
        vm.prank(owner);
        VaultCommitments(address(vault)).authorize(T.structHash(kind, terms));
        vm.prank(address(diamond));
        VaultCommitments(address(vault)).openCommitted(kind, terms, class_, ref, T.PROOF_CALL, "");
    }

    function test_theDiamondCannotPointACommitmentAtAnotherRow() public {
        // Seed free balance so only the row check can refuse.
        _fundWallet(lender, 100 ether);
        vm.prank(lender);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, 1 ether);

        bytes memory lb = _lbTerms(11, 1 ether, 0);
        bytes32 h = T.structHash(T.KIND_LENDING_BALANCE, lb);
        uint256 other = uint256(uint160(mockCollateralERC20));
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultCommitments.CommitmentRefMismatch.selector, h, other, uint256(uint160(mockERC20))
            )
        );
        this.redirect(lender, T.KIND_LENDING_BALANCE, lb, LT.LENDING_MANDATE, other);

        // A reserve naming borrowing 5 cannot open borrowing 6's row.
        bytes memory rs =
            abi.encode(uint256(12), block.timestamp + 1 days, mockERC20, uint256(0), 1 ether, uint256(5), uint256(0), uint8(0));
        bytes32 hr = T.structHash(T.KIND_RESERVE, rs);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultCommitments.CommitmentRefMismatch.selector, hr, LT.reserveRef(6, 0), LT.reserveRef(5, 0)
            )
        );
        this.redirect(lender, T.KIND_RESERVE, rs, LT.RESERVE, LT.reserveRef(6, 0));

        // A reserve named by a loan still binds its kind.
        bytes memory rk =
            abi.encode(uint256(13), block.timestamp + 1 days, mockERC20, uint256(0), 1 ether, uint256(0), uint256(9), uint8(0));
        bytes32 hk = T.structHash(T.KIND_RESERVE, rk);
        vm.expectRevert(
            abi.encodeWithSelector(VaultCommitments.CommitmentRefMismatch.selector, hk, LT.reserveRef(6, 1), uint256(0))
        );
        this.redirect(lender, T.KIND_RESERVE, rk, LT.RESERVE, LT.reserveRef(6, 1));

        // Neither kind opens another class.
        vm.expectRevert(
            abi.encodeWithSelector(VaultCommitments.CommitmentClassRefused.selector, T.KIND_LENDING_BALANCE, LT.RESERVE)
        );
        this.redirect(lender, T.KIND_LENDING_BALANCE, _lbTerms(14, 1 ether, 0), LT.RESERVE, 0);
    }

    function test_kindsAreDistinctAndWiden() public pure {
        assertTrue(T.widens(T.KIND_LENDING_BALANCE));
        assertTrue(T.widens(T.KIND_RESERVE));
        assertFalse(T.widens(T.KIND_OFFER_POST));
        assertFalse(T.widens(T.KIND_ACCEPT));
        assertTrue(T.LENDING_BALANCE_TYPEHASH != T.RESERVE_TYPEHASH);
        assertEq(
            T.LENDING_BALANCE_TYPEHASH,
            keccak256(
                "LendingBalance(uint256 nonce,uint256 deadline,address setAsideAsset,uint256 setAsideTokenId,uint256 setAsideAmount,uint256 renewCeiling,bool renewInterest,uint64 renewUntil)"
            )
        );
        assertEq(
            T.RESERVE_TYPEHASH,
            keccak256(
                "Reserve(uint256 nonce,uint256 deadline,address setAsideAsset,uint256 setAsideTokenId,uint256 setAsideAmount,uint256 borrowingId,uint256 loanId,uint8 reserveKind)"
            )
        );
    }
}
