// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {GasTokenPrice} from "../../script/lib/GasTokenPrice.sol";
import {TestnetFeedRegistration} from "../../script/lib/TestnetFeedRegistration.sol";
import {MockChainlinkFeed, MockChainlinkPairFeed} from "../../script/mocks/MockChainlinkRegistry.sol";
import {VaipakamFeedRegistry} from "../../src/oracle/VaipakamFeedRegistry.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";

/// @title  GasTokenPriceTest
/// @notice The testnet rig prices the network's gas token itself (#4855), so a
///         fresh deploy cannot drop a price that was registered by hand.
contract GasTokenPriceTest is Test {
    uint256 private constant BNB_TESTNET = 97;
    uint256 private constant ETH_PRICE = 3_000e8;
    int256 private constant BNB_PRICE = 465e8;
    address private constant WETH = address(0xE7);

    function setUp() public {
        vm.chainId(BNB_TESTNET);
        vm.warp(30 days);
    }

    /// @dev External, so a refusal is a call that reverts.
    function resolve(GasTokenPrice.GasToken memory g, address weth) external view returns (uint256) {
        return GasTokenPrice.resolve(g, weth, ETH_PRICE);
    }

    function _bnb(address feed) private returns (GasTokenPrice.GasToken memory) {
        return GasTokenPrice.GasToken(address(new ERC20Mock("Wrapped BNB", "WBNB", 18)), "BNB", feed);
    }

    function _bnbFeed() private returns (address) {
        return address(new MockChainlinkPairFeed(BNB_PRICE, 8, "BNB / USD"));
    }

    /// @notice Every testnet in the committed file can be priced by the rig: its
    ///         gas coin is ETH, or its entry names a feed.
    function test_CommittedEntriesCanBePriced() public view {
        uint256[3] memory ids = [uint256(84532), 421614, BNB_TESTNET];
        for (uint256 i; i < ids.length; ++i) {
            GasTokenPrice.GasToken memory g = GasTokenPrice.read(ids[i]);
            assertTrue(g.token != address(0), "no gas token");
            assertTrue(keccak256(bytes(g.symbol)) == keccak256("ETH") || g.usdFeed != address(0), "no price source");
        }
    }

    function test_NoEntry_ReadsEmptyAndAddsNothing() public view {
        GasTokenPrice.GasToken memory g = GasTokenPrice.read(31337);
        assertEq(g.token, address(0));
        assertEq(this.resolve(g, WETH), 0);
    }

    function test_GasTokenIsWeth_AddsNothing() public view {
        assertEq(this.resolve(GasTokenPrice.GasToken(WETH, "ETH", address(0)), WETH), 0);
    }

    function test_EthGasTokenOtherThanWeth_TakesTheEthPrice() public view {
        assertEq(this.resolve(GasTokenPrice.GasToken(address(0xBEEF), "ETH", address(0)), WETH), ETH_PRICE);
    }

    /// @notice The copied price registers under the pair name the registry asks
    ///         of the feed.
    function test_OtherCoin_CopiesItsFeedAndRegisters() public {
        GasTokenPrice.GasToken memory g = _bnb(_bnbFeed());
        uint256 price = this.resolve(g, WETH);
        assertEq(price, uint256(BNB_PRICE));

        VaipakamFeedRegistry reg = new VaipakamFeedRegistry(address(this), address(this));
        reg.setDelay(0);
        address copy = address(new MockChainlinkPairFeed(int256(price), 8, GasTokenPrice.pair(g)));
        TestnetFeedRegistration.Feed[] memory feeds = new TestnetFeedRegistration.Feed[](1);
        feeds[0] = TestnetFeedRegistration.Feed(g.token, reg.USD(), copy, GasTokenPrice.pair(g));
        TestnetFeedRegistration.register(reg, feeds);
        assertEq(reg.getFeed(g.token, reg.USD()), copy);
    }

    function test_OtherCoin_Refusals() public {
        GasTokenPrice.GasToken memory g = _bnb(address(0));
        vm.expectRevert(
            bytes(
                "GasTokenPrice: deployments/network-gas.json names no testnetUsdFeed for this network's gas token"
            )
        );
        this.resolve(g, WETH);

        g.usdFeed = address(0xD1);
        vm.expectRevert(bytes("GasTokenPrice: testnetUsdFeed has no code on this network"));
        this.resolve(g, WETH);

        g.usdFeed = address(new MockChainlinkPairFeed(BNB_PRICE, 18, "BNB / USD"));
        vm.expectRevert(bytes("GasTokenPrice: testnetUsdFeed must have 8 decimals"));
        this.resolve(g, WETH);

        g.usdFeed = address(new MockChainlinkPairFeed(BNB_PRICE, 8, "ETH / USD"));
        vm.expectRevert(bytes("GasTokenPrice: testnetUsdFeed is not the BNB / USD feed"));
        this.resolve(g, WETH);

        g.usdFeed = address(new MockChainlinkPairFeed(0, 8, "BNB / USD"));
        vm.expectRevert(bytes("GasTokenPrice: testnetUsdFeed returned no positive price"));
        this.resolve(g, WETH);

        g.usdFeed = _bnbFeed();
        uint256 old = vm.getBlockTimestamp() - 1 days - 1;
        vm.mockCall(
            g.usdFeed,
            abi.encodeCall(MockChainlinkFeed.latestRoundData, ()),
            abi.encode(uint80(1), BNB_PRICE, old, old, uint80(1))
        );
        vm.expectRevert(bytes("GasTokenPrice: testnetUsdFeed's price is more than a day old"));
        this.resolve(g, WETH);
    }

    function test_MainNetwork_IsRefused() public {
        GasTokenPrice.GasToken memory g = _bnb(_bnbFeed());
        vm.chainId(56);
        vm.expectRevert(bytes("GasTokenPrice: testnets only"));
        this.resolve(g, WETH);
    }
}
