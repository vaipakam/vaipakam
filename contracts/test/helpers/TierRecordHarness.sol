// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibVPFIDiscount} from "../../src/libraries/LibVPFIDiscount.sol";
import {VPFIDiscountAccumulatorFacet} from "../../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

/// @dev A vault stand-in for the tier balance read: answers the vault
///      ledger's `figures` read with a tracked figure the test sets.
contract TierBalanceVaultStub {
    uint256 public bal;

    function set(uint256 b) external {
        bal = b;
    }

    fallback(bytes calldata) external returns (bytes memory) {
        return abi.encode(abi.encode(bal, uint256(0), uint256(0)));
    }
}

/// @dev #4184 — the tier record write rule as it stood before #4184, kept
///      word for word (less the push) as the REFERENCE the differential
///      test compares against. Never deployed outside tests.
contract TierRecordReferenceWriter {
    using EnumerableSet for EnumerableSet.AddressSet;

    function syncTierRecord(address user) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 balPostMutation = LibVPFIDiscount.tierVpfiBalance(user, LibVPFIDiscount.trackedVpfiBalance(user));
        uint16 today = uint16(block.timestamp / 1 days);
        uint16 prevUpdateDay = s.lastUpdateDayId[user];
        uint120 prevBal;
        if (s.currentStakeStartSec[user] != 0) {
            LibVaipakam.DaySnapshot storage snap = s.dayBalances[user][prevUpdateDay % 30];
            prevBal = snap.dayId == prevUpdateDay ? snap.dayClose : 0;
        }
        // _maintainStakerLifecycle
        bool wasPositive = prevBal > 0;
        bool nowPositive = balPostMutation > 0;
        if (!wasPositive && nowPositive) {
            s.currentStakeStartDayId[user] = today;
            s.currentStakeStartSec[user] = uint40(block.timestamp);
            s.activeStakerRegistry.add(user);
        } else if (wasPositive && !nowPositive) {
            s.currentStakeStartDayId[user] = 0;
            s.currentStakeStartSec[user] = 0;
            s.activeStakerRegistry.remove(user);
        }
        // _advanceRingBuffer
        if (prevUpdateDay < today) {
            uint16 gapStart = prevUpdateDay + 1;
            uint16 lowerBound = today > 29 ? today - 29 : 0;
            if (gapStart < lowerBound) gapStart = lowerBound;
            for (uint16 d = gapStart; d < today; d++) {
                s.dayBalances[user][d % 30] = LibVaipakam.DaySnapshot({dayId: d, dayMin: prevBal, dayClose: prevBal});
            }
        }
        uint120 newBal = uint120(balPostMutation);
        LibVaipakam.DaySnapshot storage todaySlot = s.dayBalances[user][today % 30];
        if (prevUpdateDay == today && prevBal > 0) {
            if (newBal < todaySlot.dayMin) todaySlot.dayMin = newBal;
            todaySlot.dayClose = newBal;
        } else {
            todaySlot.dayId = today;
            todaySlot.dayMin = newBal;
            todaySlot.dayClose = newBal;
        }
        s.lastUpdateDayId[user] = today;
        s.tierExpirySec[user] = type(uint40).max;
    }
}

/// @dev #4184 — a minimal Diamond stand-in that runs the REAL accumulator
///      facet against its own storage. `syncTierRecord` goes to `writer`
///      when one is given (the reference rule), every other selector to the
///      facet, so two harnesses differ only in the write rule and share
///      every read.
contract TierRecordHarness {
    address public immutable facet;
    address public immutable writer;
    bytes4 internal constant SYNC = VPFIDiscountAccumulatorFacet.syncTierRecord.selector;

    constructor(address facet_, address writer_, bool canonical) {
        facet = facet_;
        writer = writer_;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.isCanonicalVpfiChain = canonical;
        s.vpfiToken = address(0xF1F1);
    }

    function setVault(address user, address vault) external {
        LibVaipakam.storageSlot().userVaipakamVaults[user] = vault;
    }

    function setRewardMessenger(address m) external {
        LibVaipakam.storageSlot().rewardMessenger = m;
    }

    /// @dev Refresh `user`'s record the way the platform does: a self-call.
    function refresh(address user) external {
        (bool ok, bytes memory ret) = address(this).call(abi.encodeWithSelector(SYNC, user));
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function tier(address user) external view returns (uint8 t, uint16 bps) {
        (bool ok, bytes memory ret) = address(this).staticcall(
            abi.encodeWithSelector(VPFIDiscountAccumulatorFacet.effectiveTierAndBps.selector, user)
        );
        require(ok, "tier read");
        (t, bps) = abi.decode(ret, (uint8, uint16));
    }

    function stamp(uint256 loanId, address holder, bool carryLower) external {
        (bool ok,) = address(this).call(
            abi.encodeWithSelector(VPFIDiscountAccumulatorFacet.stampLenderEntry.selector, loanId, holder, carryLower)
        );
        require(ok, "stamp");
    }

    function record(address user)
        external
        view
        returns (uint16 lastUpdate, uint40 stakeStartSec, uint16 stakeStartDay, LibVaipakam.DaySnapshot memory today_)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        lastUpdate = s.lastUpdateDayId[user];
        stakeStartSec = s.currentStakeStartSec[user];
        stakeStartDay = s.currentStakeStartDayId[user];
        today_ = s.dayBalances[user][uint16(block.timestamp / 1 days) % 30];
    }

    fallback() external payable {
        address target = (msg.sig == SYNC && writer != address(0)) ? writer : facet;
        assembly {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), target, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            if iszero(ok) { revert(0, returndatasize()) }
            return(0, returndatasize())
        }
    }
}
