// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC4907} from "../../src/interfaces/IERC4907.sol";

/// @notice {MockRentableNFT721} with the same storage layout plus a `mode`
///         appended, so a test can `vm.etch` it over a live mock (owners and
///         users kept) and make the collection misbehave from then on.
///         Mode 0 behaves; 1 reverts every `setUser`; 2 burns all gas in
///         `setUser`; 3 burns all gas in `supportsInterface`.
contract MisbehavingRentableNFT721 is ERC721, IERC4907 {
    constructor() ERC721("MockNFT", "MNFT") {}

    function mint(address to, uint256 tokenId) external {
        _mint(to, tokenId);
    }

    mapping(uint256 => address) private _users;
    mapping(uint256 => uint64) private _expires;
    uint8 public mode;

    function setMode(uint8 m) external {
        mode = m;
    }

    function setUser(uint256 tokenId, address user, uint64 expires) external override {
        if (mode == 1) revert("collection refuses");
        if (mode == 2) _burn();
        _users[tokenId] = user;
        _expires[tokenId] = expires;
    }

    function userOf(uint256 tokenId) external view override returns (address) {
        return _users[tokenId];
    }

    function userExpires(uint256 tokenId) external view override returns (uint64) {
        return _expires[tokenId];
    }

    function supportsInterface(bytes4 interfaceId) public view virtual override(ERC721, IERC4907) returns (bool) {
        if (mode == 3) _burn();
        return interfaceId == type(IERC4907).interfaceId || super.supportsInterface(interfaceId);
    }

    function _burn() private pure {
        while (true) {}
    }
}
