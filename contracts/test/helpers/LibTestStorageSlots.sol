// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";

/// @title  LibTestStorageSlots
/// @notice Where a test that writes the Diamond's storage directly finds the
///         slot: by the field's NAME, never by a member number copied from
///         the storage-layout golden file. A number goes stale the moment a
///         field is added ahead of it, and the test then writes some other
///         field and passes or fails for the wrong reason (four tests had
///         done so: member 777 had become `flashCfg`).
///
///         A mapping's slot is read from the compiler (`.slot` of a storage
///         reference to it). A value field has no storage reference, so its
///         slot is the one its own setter writes, found with `vm.record`.
library LibTestStorageSlots {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @notice The length word of `owner`'s set of borrowings with a waiting
    ///         change (`Storage.pendingExitChangesOf`). A set's first member
    ///         is its values array, whose length sits at the entry's slot.
    function pendingExitChangesLength(address owner) internal view returns (bytes32 slot) {
        mapping(address => EnumerableSet.UintSet) storage m = LibVaipakam.storageSlot().pendingExitChangesOf;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(uint256(uint160(owner))), slot);
    }

    /// @notice `who`'s entry in `Storage.isAggregatorAdapter`.
    function isAggregatorAdapter(address who) internal view returns (bytes32 slot) {
        mapping(address => bool) storage m = LibVaipakam.storageSlot().isAggregatorAdapter;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(uint256(uint160(who))), slot);
    }

    /// @notice First word of `Storage.assetRiskParams[asset]`.
    function assetRiskParams(address asset) internal view returns (bytes32 slot) {
        mapping(address => LibVaipakam.RiskParams) storage m = LibVaipakam.storageSlot().assetRiskParams;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(uint256(uint160(asset))), slot);
    }

    /// @notice The length word of `Storage.loanBasketLegs[loanId]`: a loan
    ///         with any leg recorded is a basket loan.
    function loanBasketLegsLength(uint256 loanId) internal view returns (bytes32 slot) {
        mapping(uint256 => LibVaipakam.BasketLeg[]) storage m = LibVaipakam.storageSlot().loanBasketLegs;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(loanId), slot);
    }

    /// @notice First word of `Storage.intentOrigin[loanId]` (its `owner`).
    function intentOrigin(uint256 loanId) internal view returns (bytes32 slot) {
        mapping(uint256 => LibVaipakam.IntentOrigin) storage m = LibVaipakam.storageSlot().intentOrigin;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(loanId), slot);
    }

    /// @notice First word of `Storage.saleInstruction[loanId]`.
    function saleInstruction(uint256 loanId) internal view returns (bytes32 slot) {
        mapping(uint256 => LibVaipakam.SaleInstruction) storage m = LibVaipakam.storageSlot().saleInstruction;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(loanId), slot);
    }

    /// @notice `Storage.offerPrepayListingOrderHash[offerId]`.
    function offerPrepayListingOrderHash(uint96 offerId) internal view returns (bytes32 slot) {
        mapping(uint96 => bytes32) storage m = LibVaipakam.storageSlot().offerPrepayListingOrderHash;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(uint256(offerId)), slot);
    }

    /// @notice `Storage.parkedHeldCount[loanId]`: the open-loan payments that
    ///         still wait in a payer's vault.
    function parkedHeldCount(uint256 loanId) internal view returns (bytes32 slot) {
        mapping(uint256 => uint256) storage m = LibVaipakam.storageSlot().parkedHeldCount;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(loanId), slot);
    }

    /// @notice First word of `Storage.parkedLenderLeg[loanId]` (its `payer`).
    function parkedLenderLeg(uint256 loanId) internal view returns (bytes32 slot) {
        mapping(uint256 => LibVaipakam.ParkedLeg) storage m = LibVaipakam.storageSlot().parkedLenderLeg;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(loanId), slot);
    }

    /// @notice First word of `Storage.confidenceTier[asset]`.
    function confidenceTier(address asset) internal view returns (bytes32 slot) {
        mapping(address => LibVaipakam.ConfidenceTier) storage m = LibVaipakam.storageSlot().confidenceTier;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(uint256(uint160(asset))), slot);
    }

    /// @notice First of the six words of `Storage.finishedPriceDays[asset]`.
    function finishedPriceDays(address asset) internal view returns (bytes32 slot) {
        mapping(address => uint256[6]) storage m = LibVaipakam.storageSlot().finishedPriceDays;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(uint256(uint160(asset))), slot);
    }

    /// @notice The word of `Storage.loanOpeningRecord[loanId]`: the tier (bits
    ///         0-7), the closing line and the closing target.
    function loanOpeningRecord(uint256 loanId) internal view returns (bytes32 slot) {
        mapping(uint256 => LibVaipakam.LoanOpeningRecord) storage m = LibVaipakam.storageSlot().loanOpeningRecord;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(loanId), slot);
    }

    /// @notice First word of `Storage.priceDay[asset]`.
    function priceDay(address asset) internal view returns (bytes32 slot) {
        mapping(address => LibVaipakam.PriceDay) storage m = LibVaipakam.storageSlot().priceDay;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(uint256(uint160(asset))), slot);
    }

    /// @notice `Storage.collateralPledged[asset]`.
    function collateralPledged(address asset) internal view returns (bytes32 slot) {
        mapping(address => uint256) storage m = LibVaipakam.storageSlot().collateralPledged;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(uint256(uint160(asset))), slot);
    }

    /// @notice `Storage.pricedPrincipalOwed[asset]`.
    function pricedPrincipalOwed(address asset) internal view returns (bytes32 slot) {
        mapping(address => uint256) storage m = LibVaipakam.storageSlot().pricedPrincipalOwed;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(uint256(uint160(asset))), slot);
    }

    /// @notice First word of `Storage.pledgeRecord[asset]`.
    function pledgeRecord(address asset) internal view returns (bytes32 slot) {
        mapping(address => LibVaipakam.PledgeRecord) storage m = LibVaipakam.storageSlot().pledgeRecord;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(uint256(uint160(asset))), slot);
    }

    /// @notice First word of `Storage.intentCommits[loanId]` (its `orderHash`).
    function intentCommit(uint256 loanId) internal view returns (bytes32 slot) {
        mapping(uint256 => LibVaipakam.SwapToRepayIntentCommit) storage m = LibVaipakam.storageSlot().intentCommits;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(loanId), slot);
    }

    /// @notice The word of `Storage.intentCommits[loanId]` holding its `deadline`.
    function intentCommitDeadline(uint256 loanId) internal view returns (bytes32) {
        return bytes32(uint256(intentCommit(loanId)) + 1);
    }

    /// @notice First word of `Storage.graceSaleOrders[loanId]` (its times,
    ///         `byAnyone` at bit 128, its route and its sizing).
    function graceSaleOrder(uint256 loanId) internal view returns (bytes32 slot) {
        mapping(uint256 => LibVaipakam.GraceSaleOrder) storage m = LibVaipakam.storageSlot().graceSaleOrders;
        assembly ("memory-safe") {
            slot := m.slot
        }
        return _entry(bytes32(loanId), slot);
    }

    function _entry(bytes32 key, bytes32 mappingSlot) private pure returns (bytes32) {
        return keccak256(abi.encode(key, mappingSlot));
    }

    /// @notice Start recording the storage a setter writes; follow the setter
    ///         call with {writtenSlot}.
    function startRecording() internal {
        vm.record();
    }

    /// @notice The one slot of `target` the recorded calls wrote whose bits
    ///         `[shift, shift + width)` now hold `value`. Reverts when none or
    ///         more than one does, so a test never writes a guessed slot.
    function writtenSlot(address target, uint256 shift, uint256 width, uint256 value)
        internal
        returns (bytes32 found)
    {
        (, bytes32[] memory writes) = vm.accesses(target);
        uint256 mask = width == 256 ? type(uint256).max : (uint256(1) << width) - 1;
        uint256 n;
        for (uint256 i; i < writes.length; ++i) {
            if ((uint256(vm.load(target, writes[i])) >> shift) & mask != value) continue;
            if (n != 0 && writes[i] == found) continue;
            found = writes[i];
            ++n;
        }
        require(n == 1, "LibTestStorageSlots: field slot not found once");
    }

    /// @notice The one slot of `target` the recorded calls READ whose bits
    ///         `[shift, shift + width)` hold `value`: for a value field whose
    ///         setter cannot write the value a test needs, found through its
    ///         getter. Reverts when none or more than one does.
    function readSlot(address target, uint256 shift, uint256 width, uint256 value)
        internal
        returns (bytes32 found)
    {
        (bytes32[] memory reads,) = vm.accesses(target);
        uint256 mask = width == 256 ? type(uint256).max : (uint256(1) << width) - 1;
        uint256 n;
        for (uint256 i; i < reads.length; ++i) {
            if ((uint256(vm.load(target, reads[i])) >> shift) & mask != value) continue;
            if (n != 0 && reads[i] == found) continue;
            found = reads[i];
            ++n;
        }
        require(n == 1, "LibTestStorageSlots: field slot not found once");
    }
}
