// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.29;

import {Test} from "forge-std/Test.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {LibSignedOffer} from "../src/libraries/LibSignedOffer.sol";

/// @title SignedOfferTakerTreeFixturesTest
/// @notice #4810 — the taker list's tree is OpenZeppelin's StandardMerkleTree
///         with leaf type ["address"]. These roots and proofs were produced by
///         that library (test/fixtures/taker-list-trees.json, wallets
///         0x...1000 + index) for 1, 2, 3 and 256 wallets; the contract's leaf
///         and proof check must accept every one, so a maker's app can build
///         the list with the standard tool and nothing else.
contract SignedOfferTakerTreeFixturesTest is Test {
    function _w(uint256 i) internal pure returns (address) {
        return address(uint160(0x1000 + i));
    }

    function _check(bytes32 root, address wallet, bytes32[] memory proof) internal pure {
        assertTrue(MerkleProof.verify(proof, root, LibSignedOffer.takerLeaf(wallet)), "member proven");
        assertFalse(MerkleProof.verify(proof, root, LibSignedOffer.takerLeaf(address(0xdead))), "stranger refused");
        assertLe(proof.length, 20, "within the proof depth bound");
    }


    function test_tree_1() public pure {
        bytes32 root = 0x30bf5615dad8db47165456f75303893f17e93730c2b9073448f12e4e12d99db3;
        {
            bytes32[] memory p = new bytes32[](0);
            _check(root, _w(0), p);
        }
        // One wallet: the root is that wallet's leaf and the proof is empty.
        assertEq(root, LibSignedOffer.takerLeaf(_w(0)), "one-leaf root is the leaf");
    }

    function test_tree_2() public pure {
        bytes32 root = 0x380071b47e50e3d88cbf69deb8538df90513360640d140a87fe6e1ec0c66fc83;
        {
            bytes32[] memory p = new bytes32[](1);
            p[0] = 0x977d0dc52bb075214f0529475b354e64bb848f777575dfa1f8d774e547c8fbb9;
            _check(root, _w(0), p);
        }
        {
            bytes32[] memory p = new bytes32[](1);
            p[0] = 0x30bf5615dad8db47165456f75303893f17e93730c2b9073448f12e4e12d99db3;
            _check(root, _w(1), p);
        }
    }

    function test_tree_3() public pure {
        bytes32 root = 0xfce0599e00b71adbf63f46005f113b72cbdc47962e68addf6916ba51514df1e0;
        {
            bytes32[] memory p = new bytes32[](2);
            p[0] = 0x81b0acfeafbcad6885a54bc1be58c37c7acad19cfa4b4052a2b1da0c11aefb57;
            p[1] = 0x977d0dc52bb075214f0529475b354e64bb848f777575dfa1f8d774e547c8fbb9;
            _check(root, _w(0), p);
        }
        {
            bytes32[] memory p = new bytes32[](2);
            p[0] = 0x30bf5615dad8db47165456f75303893f17e93730c2b9073448f12e4e12d99db3;
            p[1] = 0x977d0dc52bb075214f0529475b354e64bb848f777575dfa1f8d774e547c8fbb9;
            _check(root, _w(2), p);
        }
    }

    function test_tree_256() public pure {
        bytes32 root = 0xa1c3b871498a894feb77ac8c756cf71a274745e9b2e94053ba23cff96a109070;
        {
            bytes32[] memory p = new bytes32[](8);
            p[0] = 0x30dcfa25fc03f7b259385fd614a8e438c1c2ff137f158b2ecaffafbd9d9eb74f;
            p[1] = 0x1debc97f77e61e1d047c143fbd21f21f32fb8256c04a45f34a8987e47f51d40c;
            p[2] = 0x95c0bcdabbd1bfabdfb5c84e2fdb77ee4afa4100d1cb7c7c4226a0aef0d665a5;
            p[3] = 0xcbb79d753242924b173e6403042dddc8585b97242f59b5a49203c17063d48d6d;
            p[4] = 0xbc6c0ccac0b35fa2163443cf7b0c12fc0f6f6beca5afc10a9d2ef2a3b7982703;
            p[5] = 0x72423423c68d691f3f4003251b1b3169ca7d49a6214dbfab9f4511dd3e2e14c4;
            p[6] = 0xbd5b8cce96c61dc8cc310c55f887d1f99c19e31238c0d7b253d768389c072b7b;
            p[7] = 0xecfa4093bc88817e730c475d8dda079a741be6a58b1c8780cd440ac51061902d;
            _check(root, _w(0), p);
        }
        {
            bytes32[] memory p = new bytes32[](8);
            p[0] = 0x578765fdf35b86af59514bdad5d9f1c8b1ac67d83536218912bbf71accc83fd1;
            p[1] = 0x1fe6ba5a0b266f0a74a1cdbb269c048e880891596d020073fc4bd5aa0bbbb662;
            p[2] = 0xfc13869a3860f57277446476595f218b2d737e53bd140c46e1ca2ba130b81881;
            p[3] = 0x1faf00f7492b8c00b55c1943288f6f2c5cffa3c43c36a0a01043b29e6023b92a;
            p[4] = 0x0a7172715635a664db7bdbe0bffa30239731fcda9529fa1abd317e746e2d5413;
            p[5] = 0xfbf481962cf99f9a91f76ff6bdd4213c6a23eb4a3db385ef31f9e41b2dee8b72;
            p[6] = 0xc2855fd2bf3d5d6f64f18764a5314d88cff57516c01aa74de5ddec224643ceda;
            p[7] = 0xecfa4093bc88817e730c475d8dda079a741be6a58b1c8780cd440ac51061902d;
            _check(root, _w(255), p);
        }
    }
}
