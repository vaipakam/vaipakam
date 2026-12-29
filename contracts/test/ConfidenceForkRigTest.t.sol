// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ConfidenceReadingGasRig, ConfidenceReadingGasHarness} from "./fork/ConfidenceReadingGasFork.t.sol";
import {ConfidenceWalkRig, ConfidenceWalkHarness} from "./fork/ConfidenceWalkFork.t.sol";
import {LibPoolRange} from "../src/libraries/LibPoolRange.sol";
import {StubV3Pool, StubV3Factory} from "./mocks/StubV3Pool.sol";

/// @notice What the per-network gas check counts, on pools whose state is
///         known: only a pool the reading itself admits can show what a walk
///         at the read bound costs.
contract ConfidenceReadingGasRigTest is ConfidenceReadingGasRig {
    function setUp() public {
        h = new ConfidenceReadingGasHarness();
    }

    function _stub(StubV3Pool.Mode mode) internal returns (address) {
        return address(new StubV3Pool(mode, LibPoolRange.sqrtPriceX96AtTick(0), 0, 10, 1e22));
    }

    /// @custom:spec PRC-553 unit
    function test_anAdmittedPool_standsForTheSlopeAndTheBound() public {
        _pool(_stub(StubV3Pool.Mode.Good), 0, true);
        assertEq(netRanToBound, 1, "its ceiling walk ran to the bound");
        assertGt(tMaxPerRead, 0, "and gives the slope");
        assertGt(tReadsCeil, tReadsBound, "two walks, two read counts");
        assertGt(tState, 0);
    }

    /// @notice A record that answers for 1,800 seconds only, one that answers
    ///         nothing, one that does not grow and one out of range: the
    ///         reading passes each over, so none stands for a walk; what the
    ///         attempt cost is still counted.
    /// @custom:spec PRC-544 unit
    /// @custom:spec PRC-553 unit
    function test_aPoolTheReadingPassesOver_standsForNothing() public {
        for (uint256 m = 1; m <= uint256(type(StubV3Pool.Mode).max); ++m) {
            uint256 stateBefore = tState;
            uint256 poolsBefore = tPools;
            _pool(_stub(StubV3Pool.Mode(m)), 0, true);
            assertGt(tState, stateBefore, "its state reads are counted");
            assertEq(tPools, poolsBefore + 1, "and the pool");
        }
        assertEq(netRanToBound, 0, "no walk at the bound");
        assertEq(tMaxPerRead, 0, "no slope");
        assertEq(tMaxPerReadAny, 0, "no fallback slope");
        assertEq(tWalkCeil + tWalkBound, 0, "nothing was walked");
    }
}

/// @notice What the walk fork checks need to have run before they pass.
contract ConfidenceWalkRigTest is ConfidenceWalkRig {
    StubV3Factory internal factory;

    function setUp() public {
        h = new ConfidenceWalkHarness();
        factory = new StubV3Factory();
    }

    function _stub() internal returns (StubV3Pool p) {
        p = new StubV3Pool(StubV3Pool.Mode.Good, LibPoolRange.sqrtPriceX96AtTick(5), 5, 10, 1e22);
        p.initialize(-20);
    }

    function poolNeeded(uint24 fee) external view returns (address) {
        return _poolNeeded(address(factory), fee);
    }

    /// @notice A pool a check cannot be made without is required.
    function test_aMissingPoolFailsTheCheck() public {
        vm.expectRevert(bytes("the fork has no such pool: nothing was checked"));
        this.poolNeeded(500);
        address p = address(_stub());
        factory.set(500, p);
        assertEq(this.poolNeeded(500), p);
    }

    /// @notice Two fee tiers of one factory are one venue.
    function test_twoFeeTiersOfOneFactoryAreOneVenue() public {
        factory.set(500, address(_stub()));
        factory.set(3000, address(_stub()));
        Venue[] memory v = new Venue[](3);
        v[0] = Venue("absent", makeAddr("no factory"));
        v[1] = Venue("one", address(factory));
        v[2] = Venue("empty", address(new StubV3Factory()));
        assertEq(_venuesChecked(v), 1);
        StubV3Factory second = new StubV3Factory();
        second.set(3000, address(_stub()));
        v[2] = Venue("two", address(second));
        assertEq(_venuesChecked(v), 2);
    }

    /// @notice A price move counts the initialized ticks it crossed, either
    ///         way: above the lower tick, up to the higher.
    function test_crossedCountsInitializedTicksOnly() public {
        StubV3Pool p = _stub(); // initialized at -20
        assertEq(_crossed(address(p), 5, -19), 0, "moved, crossed none");
        assertEq(_crossed(address(p), 5, -20), 0, "at the tick, not past it");
        assertEq(_crossed(address(p), 5, -21), 1, "down past it");
        assertEq(_crossed(address(p), -21, 5), 1, "up past it");
        p.initialize(2560);
        p.initialize(2570);
        assertEq(_crossed(address(p), -21, 2570), 3, "across bitmap words");
        assertEq(_crossed(address(p), -21, 2569), 2);
    }
}
