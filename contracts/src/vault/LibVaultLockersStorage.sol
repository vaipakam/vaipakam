// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";

/**
 * @title  LibVaultLockersStorage
 * @author Vaipakam Developer Team
 * @notice A vault's record of its listing lockers (VLT-350 to VLT-355): which
 *         addresses are its lockers, which one holds each listing subject's lot,
 *         and how many units of each multi-unit NFT its lockers hold together.
 * @dev    A namespace of its own (ERC-7201), written only by
 *         `VaultListingLockers` in the vault's storage. The total per id is a
 *         stored figure and there is no list to walk, so what an arrival, a
 *         claim or a default costs never grows with the number of listings.
 */
library LibVaultLockersStorage {
    /// @dev keccak256(abi.encode(uint256(keccak256("vaipakam.vault.lockers.v1")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 internal constant SLOT = 0x2772bb3a3e33b87e24dc55a3b8af3096e7ff958e609865ea1712dc8386e14e00;

    /**
     * @notice One listing subject: a loan, or an offer (`LibListingEscrow.key`).
     * @param  ended   How many of its listings have ended. It numbers the next
     *                 one, so every listing gets a locker address of its own.
     * @param  open    The current listing is live.
     * @param  locker  The one locker that is open or still holds this subject's
     *                 lot; 0 when none does.
     * @param  asset   The listed collection of that locker.
     * @param  tokenId The listed id of that locker.
     * @param  units   What of the lot is counted as held in that locker.
     */
    struct Subject {
        uint64 ended;
        bool open;
        address locker;
        address asset;
        uint256 tokenId;
        uint256 units;
    }

    struct Layout {
        mapping(bytes32 key => Subject) subjects;
        /// @notice The subject each locker of this vault was made for, kept for
        ///         ever (0 = not one of this vault's lockers).
        mapping(address locker => bytes32) subjectOf;
        /// @notice What this vault's lockers hold of an id, all together.
        mapping(address asset => mapping(uint256 tokenId => uint256)) units;
    }

    /// @notice Whether `who` is a locker this vault made, open or ended.
    function isLocker(address who) internal view returns (bool) {
        return layout().subjectOf[who] != bytes32(0);
    }

    /// @notice What this vault holds of a multi-unit NFT's id: its own balance
    ///         and what its lockers hold (VLT-354).
    function unitsHeld(address asset, uint256 tokenId) internal view returns (uint256) {
        return IERC1155(asset).balanceOf(address(this), tokenId) + layout().units[asset][tokenId];
    }

    function layout() internal pure returns (Layout storage l) {
        bytes32 slot = SLOT;
        assembly {
            l.slot := slot
        }
    }
}
