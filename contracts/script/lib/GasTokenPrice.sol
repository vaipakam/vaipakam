// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {TestnetChains} from "../../src/compliance/TestnetChains.sol";

/**
 * @title  GasTokenPrice
 * @notice The network's gas token (its wrapped gas coin) as the testnet rig
 *         prices it, read from the reviewed `deployments/network-gas.json`.
 *
 * @dev    The keeper values its own transaction fees through this token, so a
 *         deploy that leaves it unpriced switches those steps off. The rig
 *         therefore prices it itself instead of leaving it to a later call by
 *         hand, which the next fresh deploy would drop.
 *
 *         Three cases, one rule each:
 *           - the gas token is the deployment's WETH: the rig prices it already;
 *           - the gas coin is ETH: it takes the rig's ETH price;
 *           - any other coin: the price of the entry's `testnetUsdFeed`, which
 *             the entry must then name. The rig registers a fixed copy of that
 *             price, as it does for ETH, so the price cannot go stale after
 *             the deploy, on a live testnet or on a rehearsal's fork.
 */
library GasTokenPrice {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @notice The reviewed file, from `contracts/`. Never the rehearsal's
    ///         copy: it is an input of the deploy, not a record of it.
    string internal constant FILE = "deployments/network-gas.json";

    /// @notice How old the source feed's price may be when it is copied.
    uint256 internal constant MAX_AGE = 1 days;

    /// @notice One network's gas token.
    /// @param token    The wrapped gas coin; zero when the file has no entry.
    /// @param symbol   The gas coin's symbol, e.g. "BNB".
    /// @param usdFeed  The live USD feed to copy; zero when none is named.
    struct GasToken {
        address token;
        string symbol;
        address usdFeed;
    }

    /// @notice The entry of `chainId`, or an empty one when there is none.
    function read(uint256 chainId) internal view returns (GasToken memory g) {
        string memory json = VM.readFile(string.concat(VM.projectRoot(), "/", FILE));
        string memory at = string.concat("$.networks['", VM.toString(chainId), "']");
        if (!VM.keyExistsJson(json, at)) return g;
        g.token = VM.parseJsonAddress(json, string.concat(at, ".wrappedNativeToken"));
        g.symbol = VM.parseJsonString(json, string.concat(at, ".nativeSymbol"));
        string memory feedAt = string.concat(at, ".testnetUsdFeed");
        if (VM.keyExistsJson(json, feedAt)) g.usdFeed = VM.parseJsonAddress(json, feedAt);
    }

    /// @notice The gas token's USD price for the rig, 8 decimals. Views only,
    ///         so the rig can refuse before it broadcasts anything.
    /// @param g        The network's gas token.
    /// @param weth     The deployment's WETH.
    /// @param ethUsd8  The rig's ETH price, 8 decimals.
    /// @return price8  The price to register, or 0 when the rig has nothing to
    ///                 add (no entry, or the gas token is the WETH it prices).
    function resolve(GasToken memory g, address weth, uint256 ethUsd8) internal view returns (uint256 price8) {
        if (g.token == address(0) || g.token == weth) return 0;
        require(TestnetChains.isTestnet(block.chainid), "GasTokenPrice: testnets only");
        if (keccak256(bytes(g.symbol)) == keccak256("ETH")) return ethUsd8;
        require(
            g.usdFeed != address(0),
            string.concat("GasTokenPrice: ", FILE, " names no testnetUsdFeed for this network's gas token")
        );
        require(g.usdFeed.code.length != 0, "GasTokenPrice: testnetUsdFeed has no code on this network");
        IUsdFeed feed = IUsdFeed(g.usdFeed);
        require(feed.decimals() == 8, "GasTokenPrice: testnetUsdFeed must have 8 decimals");
        require(
            keccak256(bytes(feed.description())) == keccak256(bytes(pair(g))),
            string.concat("GasTokenPrice: testnetUsdFeed is not the ", pair(g), " feed")
        );
        (, int256 answer,, uint256 updatedAt,) = feed.latestRoundData();
        require(answer > 0, "GasTokenPrice: testnetUsdFeed returned no positive price");
        require(
            updatedAt != 0 && updatedAt <= block.timestamp && block.timestamp - updatedAt <= MAX_AGE,
            "GasTokenPrice: testnetUsdFeed's price is more than a day old"
        );
        // Positive, checked above.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint256(answer);
    }

    /// @notice The pair name a feed for `g` carries, e.g. "BNB / USD".
    function pair(GasToken memory g) internal pure returns (string memory) {
        return string.concat(g.symbol, " / USD");
    }
}

/// @dev The part of a Chainlink feed {GasTokenPrice} reads.
interface IUsdFeed {
    function decimals() external view returns (uint8);
    function description() external view returns (string memory);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}
