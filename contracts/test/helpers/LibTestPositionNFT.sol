// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {PositionNFT} from "../../src/PositionNFT.sol";
import {VaipakamNFTFacet} from "../../src/facets/VaipakamNFTFacet.sol";
import {Vm} from "forge-std/Vm.sol";

/// @title  LibTestPositionNFT
/// @notice #3205 — the test-side counterpart of `DeployDiamond` step 5d:
///         deploys the PositionNFT core for `diamond` (the Diamond as its
///         minter, renderer and transfer check) and records it on the
///         Diamond. Replaces the retired `initializeNFT()` in every suite that
///         builds its own Diamond. `owner` (the core's owner and guardian) is
///         usually the test contract itself, which must hold ADMIN_ROLE.
library LibTestPositionNFT {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    /// @dev `LibPositionNFT`'s namespace and the slot of its `core` field
    ///      (`storage-layout/layout.golden.json`: `L|erc721|25|0|address|core`).
    bytes32 private constant ERC721_STORAGE_POSITION =
        0xffc14e8dfa13b7ea215d815404bdf757f7212df791bac9ce070c8e8dcd574f00;
    uint256 private constant CORE_SLOT_OFFSET = 25;

    /// @dev Idempotent: a Diamond whose core is already installed (the vault
    ///      beacon's installer sets it up first, #3205 part 2) keeps it.
    function install(address diamond, address owner) internal returns (PositionNFT nft) {
        nft = PositionNFT(
            address(uint160(uint256(VM.load(diamond, bytes32(uint256(ERC721_STORAGE_POSITION) + CORE_SLOT_OFFSET)))))
        );
        if (address(nft) != address(0)) return nft;
        nft = PositionNFT(
            ArtifactDeploy.deploy(type(PositionNFT).name, abi.encode(owner, diamond, owner, diamond, diamond))
        );
        // A suite Diamond that does not route the NFT facet still needs the
        // core recorded: the vault code reads it as an immutable and the
        // policy reads the holder from it. Record it in the slot the facet's
        // initializer writes (the same slot read above).
        try VaipakamNFTFacet(diamond).initializeNFT(address(nft)) {}
        catch {
            VM.store(
                diamond,
                bytes32(uint256(ERC721_STORAGE_POSITION) + CORE_SLOT_OFFSET),
                bytes32(uint256(uint160(address(nft))))
            );
        }
    }

    /// @notice The PositionNFT core `diamond` records: where every position's
    ///         owner, approvals and transfers live.
    /// @notice Hand position `tokenId` to `to` the way a holder does: a
    ///         transfer at the core, from its current holder. Replaces the
    ///         pre-#3205 raw burn-then-mint (the core never burns, so a re-mint
    ///         of a live id fails). The transfer runs the Diamond's transfer
    ///         check and counts, as any holder's transfer does.
    function move(address diamond, uint256 tokenId, address to) internal {
        waitOutCooldown(diamond, tokenId);
        PositionNFT nft = core(diamond);
        address holder = nft.ownerOf(tokenId);
        VM.prank(holder);
        nft.transferFrom(holder, to, tokenId);
    }

    /// @notice #3413 — advance to the first block and time `tokenId` may move
    ///         after its latest value-out (a later block, at or after its
    ///         `readyAt`). Does nothing when the token is not cooling down, or
    ///         when the Diamond does not route the cooldown view. For tests of
    ///         something other than the cooldown that move a token right after
    ///         a loan opened or paid out.
    function waitOutCooldown(address diamond, uint256 tokenId) internal {
        try VaipakamNFTFacet(diamond).positionState(tokenId) returns (uint256, uint64 atBlock, uint64 readyAt) {
            if (atBlock == 0) return;
            if (VM.getBlockNumber() <= atBlock) VM.roll(uint256(atBlock) + 1);
            if (VM.getBlockTimestamp() < readyAt) VM.warp(readyAt);
        } catch {}
    }

    /// @notice Make the core report `holder` for `tokenId` (a `vm.mockCall` on
    ///         `holderOf`, which every Diamond-side holder read goes through).
    ///         Replaces the pre-#3205 mock of the Diamond's own `ownerOf`,
    ///         which the Diamond no longer serves or reads. A retired token
    ///         still reads as gone, as in production.
    function mockHolder(address diamond, uint256 tokenId, address holder) internal {
        VM.mockCall(
            address(core(diamond)), abi.encodeWithSelector(PositionNFT.holderOf.selector, tokenId), abi.encode(holder)
        );
    }

    /// @dev `holder` locks its position tokens, unless they are locked.
    function lockHolder(address diamond, address holder) internal {
        PositionNFT nft = core(diamond);
        if (nft.isLocked(holder)) return;
        VM.prank(holder);
        nft.lock();
    }

    /// @dev Read from the Diamond's storage with `vm.load`, never with a call:
    ///      a test writes `vm.prank(x); LibTestPositionNFT.core(d).approve(...)`
    ///      and `vm.expectRevert(); LibTestPositionNFT.core(d).ownerOf(...)`,
    ///      and a call here (`positionNFT()`) would be the "next call" that
    ///      consumes the prank or the expected revert, leaving the real call
    ///      unpranked or unchecked.
    function core(address diamond) internal view returns (PositionNFT nft) {
        nft = PositionNFT(
            address(uint160(uint256(VM.load(diamond, bytes32(uint256(ERC721_STORAGE_POSITION) + CORE_SLOT_OFFSET)))))
        );
        require(address(nft) != address(0), "LibTestPositionNFT: core not installed");
    }
}
