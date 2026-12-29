// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/// @notice A v3-style pool for the fork checks' own tests: one flat stretch
///         of liquidity, the initialized ticks it is given, and an average
///         record that answers as `mode` says.
contract StubV3Pool {
    enum Mode {
        Good,
        HalfHour, // answers for 1,800 seconds back and no further
        Rejects, // answers no observation
        FlatRecord, // seconds per liquidity do not grow
        WideRecord // a seconds-per-liquidity word above 160 bits
    }

    Mode public mode;
    int24 public tick;
    int24 public tickSpacing;
    uint128 public liquidity;
    uint160 internal immutable SQRT_PRICE;
    mapping(int16 => uint256) public tickBitmap;

    constructor(Mode mode_, uint160 sqrtPriceX96, int24 tick_, int24 spacing_, uint128 liquidity_) {
        (mode, SQRT_PRICE, tick, tickSpacing, liquidity) = (mode_, sqrtPriceX96, tick_, spacing_, liquidity_);
    }

    /// @notice Mark `t` initialized; `t` is a multiple of the spacing.
    function initialize(int24 t) external {
        int24 c = t / tickSpacing;
        // forge-lint: disable-next-line(unsafe-typecast)
        tickBitmap[int16(c >> 8)] |= uint256(1) << uint8(uint24(c));
    }

    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool) {
        return (SQRT_PRICE, tick, 0, 0, 0, 0, true);
    }

    function token0() external pure returns (address) {
        return address(0);
    }

    function ticks(int24)
        external
        pure
        returns (uint128, int128, uint256, uint256, int56, uint160, uint32, bool)
    {
        return (1, 0, 0, 0, 0, 0, 0, true);
    }

    function observe(uint32[] calldata ago) external view returns (int56[] memory tc, uint256[] memory spl) {
        require(mode != Mode.Rejects && (mode != Mode.HalfHour || ago[0] <= 1800), "OLD");
        tc = new int56[](ago.length);
        spl = new uint256[](ago.length);
        for (uint256 i; i < ago.length; ++i) {
            uint256 at = 10 days - ago[i];
            tc[i] = int56(tick) * int56(int256(at));
            if (mode != Mode.FlatRecord) spl[i] = (at << 128) / liquidity;
            if (mode == Mode.WideRecord) spl[i] |= uint256(1) << 160;
        }
    }
}

/// @notice A v3-style factory that knows one pool per fee tier.
contract StubV3Factory {
    mapping(uint24 => address) internal _poolOf;

    function set(uint24 fee, address pool) external {
        _poolOf[fee] = pool;
    }

    function getPool(address, address, uint24 fee) external view returns (address) {
        return _poolOf[fee];
    }
}
