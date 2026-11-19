// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title LibFlashPlan
 * @author Vaipakam Developer Team
 * @notice #3748 — the plan of the one flash loan open in this transaction,
 *         held in transient storage so `FlashLoanFacet.flashContinue` (a
 *         separate call, made by each lending vault in turn) can read it.
 * @dev    Transient storage (EIP-1153): the plan lives for one transaction,
 *         so a flash loan that reverts can never leave one behind, and
 *         `FlashLoanFacet.flashLoan` clears it before it returns. Only
 *         `FlashLoanFacet` uses this library.
 *
 *         Layout from `BASE` (`keccak256("vaipakam.transient.flashPlan") - 1`):
 *         `+0` asset, `+1` receiver, `+2` vault count, `+3` cursor (the index
 *         of the vault whose `flashContinue` is expected next), `+4` total
 *         amount, `+5` total fee, `+6` the callback data's length. Vault `i`
 *         at `+16 + 4i`: vault, amount, fee, gained. The callback data's
 *         words from `+256`. At most `MAX_VAULTS` vaults.
 */
library LibFlashPlan {
    bytes32 internal constant BASE = bytes32(uint256(keccak256("vaipakam.transient.flashPlan")) - 1);
    uint256 internal constant MAX_VAULTS = 16;

    uint256 private constant ASSET = 0;
    uint256 private constant RECEIVER = 1;
    uint256 private constant COUNT = 2;
    uint256 private constant CURSOR = 3;
    uint256 private constant TOTAL_AMOUNT = 4;
    uint256 private constant TOTAL_FEE = 5;
    uint256 private constant DATA_LEN = 6;
    uint256 private constant VAULTS = 16;
    uint256 private constant DATA = 256;

    function _at(uint256 offset) private pure returns (uint256) {
        return uint256(BASE) + offset;
    }

    function _put(uint256 offset, uint256 v) private {
        uint256 slot = _at(offset);
        assembly {
            tstore(slot, v)
        }
    }

    function _get(uint256 offset) private view returns (uint256 v) {
        uint256 slot = _at(offset);
        assembly {
            v := tload(slot)
        }
    }

    /// @dev Records the loan's header and the borrower's callback data.
    function open(address asset, address receiver, uint256 totalAmount, uint256 totalFee, bytes calldata data)
        internal
    {
        _put(ASSET, uint256(uint160(asset)));
        _put(RECEIVER, uint256(uint160(receiver)));
        _put(TOTAL_AMOUNT, totalAmount);
        _put(TOTAL_FEE, totalFee);
        _put(CURSOR, 0);
        uint256 len = data.length;
        _put(DATA_LEN, len);
        uint256 words = (len + 31) / 32;
        for (uint256 i; i < words; ++i) {
            // A short last word is read zero-padded from calldata.
            _put(DATA + i, uint256(bytes32(data[i * 32:len < (i + 1) * 32 ? len : (i + 1) * 32])));
        }
    }

    /// @dev Appends a lending vault with its draw and fee.
    function addVault(address vault, uint256 amount, uint256 fee) internal {
        uint256 n = _get(COUNT);
        uint256 o = VAULTS + 4 * n;
        _put(o, uint256(uint160(vault)));
        _put(o + 1, amount);
        _put(o + 2, fee);
        _put(o + 3, 0);
        _put(COUNT, n + 1);
    }

    function asset() internal view returns (address) {
        return address(uint160(_get(ASSET)));
    }

    function receiver() internal view returns (address) {
        return address(uint160(_get(RECEIVER)));
    }

    function count() internal view returns (uint256) {
        return _get(COUNT);
    }

    function cursor() internal view returns (uint256) {
        return _get(CURSOR);
    }

    function setCursor(uint256 c) internal {
        _put(CURSOR, c);
    }

    function totals() internal view returns (uint256 amount, uint256 fee) {
        return (_get(TOTAL_AMOUNT), _get(TOTAL_FEE));
    }

    function vaultAt(uint256 i) internal view returns (address vault, uint256 amount, uint256 fee) {
        uint256 o = VAULTS + 4 * i;
        return (address(uint160(_get(o))), _get(o + 1), _get(o + 2));
    }

    function setGained(uint256 i, uint256 gained) internal {
        _put(VAULTS + 4 * i + 3, gained);
    }

    function gainedAt(uint256 i) internal view returns (uint256) {
        return _get(VAULTS + 4 * i + 3);
    }

    /// @dev The borrower's callback data, copied out of the plan.
    function data() internal view returns (bytes memory out) {
        uint256 len = _get(DATA_LEN);
        out = new bytes(len);
        uint256 words = (len + 31) / 32;
        for (uint256 i; i < words; ++i) {
            uint256 w = _get(DATA + i);
            // `new bytes(len)` allocated `len` rounded up to whole words, and
            // the stored last word is zero past `len`, so each store stays
            // inside `out`'s own allocation.
            assembly ("memory-safe") {
                mstore(add(add(out, 0x20), mul(i, 0x20)), w)
            }
        }
    }

    /// @dev Clears every slot the plan used, so no later call in this
    ///      transaction reads a closed plan.
    function close() internal {
        uint256 n = _get(COUNT);
        for (uint256 i; i < n; ++i) {
            uint256 o = VAULTS + 4 * i;
            _put(o, 0);
            _put(o + 1, 0);
            _put(o + 2, 0);
            _put(o + 3, 0);
        }
        uint256 words = (_get(DATA_LEN) + 31) / 32;
        for (uint256 i; i < words; ++i) {
            _put(DATA + i, 0);
        }
        for (uint256 k; k <= DATA_LEN; ++k) {
            _put(k, 0);
        }
    }
}
