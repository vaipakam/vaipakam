// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {VaultPayoutFacet} from "../src/facets/VaultPayoutFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {ReadyBalanceFacet} from "../src/facets/ReadyBalanceFacet.sol";
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {OutflowLimitFacet} from "../src/facets/OutflowLimitFacet.sol";
import {OutflowLimitConfig} from "../src/governance/OutflowLimitConfig.sol";
import {IOutflowLimitConfig} from "../src/interfaces/IOutflowLimitConfig.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {RegistryKeys} from "../src/governance/RegistryKeys.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibOutflowLimiter} from "../src/libraries/LibOutflowLimiter.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {HelperTest} from "./HelperTest.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockRentableNFT721} from "./mocks/MockRentableNFT721.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {MockProtocolRegistry} from "./mocks/MockProtocolRegistry.sol";
import {MockOutflowLimitConfig} from "./mocks/MockOutflowLimitConfig.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";

/**
 * @title  OutflowLimitTest
 * @notice #3206 — the withdrawal limit, stage 1 (the platform's line): the
 *         24-hour meter and its threshold, the pending reservation, the
 *         vault's and the platform's room in the unit of account, the NFT
 *         count, the wait-first rule (a withdrawal waits, it is never refused
 *         for the limit), the part release, the escape (counted, never
 *         waits), the full queue, and the settings contract's bounds and
 *         delays.
 */
contract OutflowLimitTest is Test {
    VaipakamDiamond diamond;
    HelperTest helperTest;
    ERC20Mock token;
    ERC20Mock bare;
    MockRentableNFT721 nft;
    MockOutflowLimitConfig mockCfg;
    OutflowLimitConfig cfg;
    address guard;

    address user = makeAddr("user");
    address other = makeAddr("other");
    address safe = makeAddr("pauserSafe");

    uint8 constant K20 = uint8(LibVaipakam.AssetType.ERC20);
    uint8 constant K721 = uint8(LibVaipakam.AssetType.ERC721);

    function setUp() public {
        helperTest = new HelperTest();
        DiamondCutFacet cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(address(this), address(cutFacet));

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](8);
        cuts[0] = _cut(type(VaultFactoryFacet).name, helperTest.getVaultFactoryFacetSelectorsExtended());
        cuts[1] = _cut(type(AdminFacet).name, helperTest.getAdminFacetSelectors());
        cuts[2] = _cut(type(ProfileFacet).name, helperTest.getProfileFacetSelectors());
        cuts[3] = _cut(type(AccessControlFacet).name, helperTest.getAccessControlFacetSelectors());
        cuts[4] = _cut(type(VaipakamNFTFacet).name, helperTest.getVaipakamNFTFacetSelectors());
        cuts[5] = _cut(type(ProtectedAccountFacet).name, helperTest.getProtectedAccountFacetSelectors());
        cuts[6] = _cut(type(VaultPayoutFacet).name, helperTest.getVaultPayoutFacetSelectors());
        cuts[7] = _cut(type(VaultDepositoryFacet).name, helperTest.getVaultDepositoryFacetSelectors());
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        IDiamondCut.FacetCut[] memory more = new IDiamondCut.FacetCut[](1);
        more[0] = _cut(type(ReadyBalanceFacet).name, helperTest.getReadyBalanceFacetSelectors());
        IDiamondCut(address(diamond)).diamondCut(more, address(0), "");

        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();
        LibTestVaultBeacon.install(address(diamond), address(this));
        LibTestPositionNFT.install(address(diamond), address(this));
        ProfileFacet(address(diamond)).setSanctionsOracle(address(new MockSanctionsList()));
        guard = LibTestPriceGuard.guardOf(address(diamond));

        // The owner's numbers (2026-12-02), on the real settings contract.
        cfg = new OutflowLimitConfig(address(this), safe, _limits(250_000e18, 500_000e18, 20));
        _point(address(cfg));
        mockCfg = new MockOutflowLimitConfig();

        token = new ERC20Mock("Token", "TKN", 18);
        bare = new ERC20Mock("NoPrice", "NOP", 18);
        nft = new MockRentableNFT721();
        _price(address(token), IPriceGuard.PriceStatus.Priced);
        _price(address(bare), IPriceGuard.PriceStatus.Unavailable);
        for (uint256 i; i < 2; ++i) {
            address who = i == 0 ? user : other;
            token.mint(who, 2_000_000 ether);
            bare.mint(who, 2_000_000 ether);
            vm.startPrank(who);
            token.approve(address(diamond), type(uint256).max);
            bare.approve(address(diamond), type(uint256).max);
            nft.setApprovalForAll(address(diamond), true);
            vm.stopPrank();
        }
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _cut(string memory name, bytes4[] memory sels) internal returns (IDiamondCut.FacetCut memory) {
        return IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: sels
        });
    }

    function _limits(uint128 vaultCap, uint128 platformCap, uint64 nftCap)
        internal
        pure
        returns (IOutflowLimitConfig.Limits memory)
    {
        return IOutflowLimitConfig.Limits({
            threshold: 1_000e18,
            delay: 24 hours,
            vaultCap: vaultCap,
            vaultRefill: 24 hours,
            platformCap: platformCap,
            platformRefill: 24 hours,
            nftCap: nftCap,
            nftRefill: 24 hours,
            numeraire: bytes32("usd")
        });
    }

    function _point(address c) internal {
        MockProtocolRegistry(OracleAdminFacet(address(diamond)).getProtocolRegistry()).setPointer(
            RegistryKeys.OUTFLOW_LIMIT, c
        );
    }

    /// @dev One whole token is worth $1 when Priced.
    function _price(address asset, IPriceGuard.PriceStatus st) internal {
        vm.mockCall(
            guard,
            abi.encodeWithSelector(IPriceGuard.getAssetPriceStatus.selector, asset),
            abi.encode(st, st == IPriceGuard.PriceStatus.Priced ? 1e8 : 0, uint8(8))
        );
    }

    function _depo() internal view returns (VaultDepositoryFacet) {
        return VaultDepositoryFacet(address(diamond));
    }

    function _pay() internal view returns (VaultPayoutFacet) {
        return VaultPayoutFacet(address(diamond));
    }

    function _lim() internal view returns (OutflowLimitFacet) {
        return OutflowLimitFacet(address(diamond));
    }

    function _deposit(address who, ERC20Mock t, uint256 amount) internal {
        vm.prank(who);
        _depo().depositToVault(K20, address(t), 0, amount);
    }

    function _withdraw(address who, ERC20Mock t, uint256 amount) internal returns (uint256 id) {
        vm.prank(who);
        id = _depo().withdrawFromVault(who, K20, address(t), 0, amount, who);
    }

    function _row(uint256 id) internal view returns (LibVaipakam.PendingPayout memory) {
        return _pay().getPendingPayout(id);
    }

    // ─── The threshold ───────────────────────────────────────────────────

    /// @custom:spec VLT-054 unit
    function testExactlyTheThresholdPaysAtOnce() public {
        _deposit(user, token, 2_000 ether);
        uint256 w0 = token.balanceOf(user);
        assertEq(_withdraw(user, token, 1_000 ether), 0, "exactly $1,000 pays");
        assertEq(token.balanceOf(user) - w0, 1_000 ether);
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertEq(total, 1_000, "counted in whole units");
    }

    /// @custom:spec VLT-054 functional
    /// @custom:spec VLT-054 extra
    /// @custom:spec VLT-700 unit
    /// @custom:spec VLT-700 process withdrawal-held-by-the-limit.ask-a-withdrawal-the-limit-holds
    function testCrossingTheThresholdQueuesTheWholeWithdrawal() public {
        _deposit(user, token, 2_000 ether);
        _withdraw(user, token, 1_000 ether);
        uint256 w0 = token.balanceOf(user);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LibOutflowLimiter.OutflowQueuedByLimit(
            user, address(token), 1, 1 ether, 1e18, LibOutflowLimiter.REASON_THRESHOLD, uint64(block.timestamp + 24 hours)
        );
        uint256 id = _withdraw(user, token, 1 ether);
        assertEq(id, 1, "queued, not refused");
        assertEq(token.balanceOf(user), w0, "nothing paid");
        LibVaipakam.PendingPayout memory r = _row(id);
        assertEq(r.amount, 1 ether, "queued whole");
        assertEq(r.releaseAt, block.timestamp + 24 hours, "waits the delay");
        assertEq(r.limitReason, LibOutflowLimiter.REASON_THRESHOLD);
        (, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(reserved, 1, "its value is reserved");
    }

    /// @custom:spec VLT-054 extra
    /// @custom:spec VLT-705 process withdrawal-held-by-the-limit.cancel
    function testAQueuedRowHoldsBackASmallWithdrawalAndACancelFreesIt() public {
        _deposit(user, token, 10_000 ether);
        uint256 big = _withdraw(user, token, 5_000 ether);
        assertGt(big, 0, "over the threshold on its own");
        uint256 small = _withdraw(user, token, 10 ether);
        assertGt(small, 0, "the pending reservation holds the small one back");
        vm.prank(user);
        _pay().cancelPayout(big);
        vm.prank(user);
        _pay().cancelPayout(small);
        (, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(reserved, 0, "cancel removes both from the reservation");
        assertEq(_withdraw(user, token, 10 ether), 0, "then it pays");
    }

    /// @custom:spec VLT-054 process withdrawal-held-by-the-limit.ask-a-withdrawal-the-limit-holds
    /// @custom:spec VLT-703 unit
    function testAReleaseCountsWhenPaidSoTheNextRequestWaits() public {
        _deposit(user, token, 20_000 ether);
        uint256 id = _withdraw(user, token, 10_000 ether);
        vm.warp(block.timestamp + 26 hours);
        uint256 w0 = token.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, 10_000 ether);
        (uint256 total, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(total, 10_000, "counted at release, however long it waited");
        assertEq(reserved, 0);
        assertGt(_withdraw(user, token, 1_000 ether), 0, "a request right after waits");
    }

    /// @custom:spec VLT-703 extra
    function testAnHourIsCountedForTwentyFourToTwentyFiveHours() public {
        vm.warp(1_000 * 1 hours + 59 minutes); // 00:59 of some hour
        _deposit(user, token, 3_000 ether);
        _withdraw(user, token, 1_000 ether);
        vm.warp(block.timestamp + 23 hours + 59 minutes); // 00:58 the next day
        assertGt(_withdraw(user, token, 1 ether), 0, "still counted");
        vm.prank(user);
        _pay().cancelPayout(1);
        vm.warp(block.timestamp + 2 minutes); // the hour has left the window
        assertEq(_withdraw(user, token, 1 ether), 0, "the slot cleared");
    }

    // ─── Prices ──────────────────────────────────────────────────────────

    /// @custom:spec VLT-057 unit
    /// @custom:spec VLT-057 extra
    function testAnAssetWithNoPriceCountsZeroAndHasNoRoom() public {
        _deposit(user, bare, 1_500_000 ether);
        assertEq(_withdraw(user, bare, 1_500_000 ether), 0, "no price: counts 0, no room");
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertEq(total, 0);
    }

    /// @custom:spec VLT-057 extra
    /// @custom:spec VLT-702 extra
    function testADistrustedPriceDelaysAndTheReleaseWaitsForIt() public {
        _deposit(user, token, 100 ether);
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        uint256 id = _withdraw(user, token, 10 ether);
        assertGt(id, 0, "a price not vouched for delays, never values at 0");
        assertEq(_row(id).limitReason, LibOutflowLimiter.REASON_PRICE);
        vm.warp(block.timestamp + 24 hours);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibOutflowLimiter.OutflowWaitsForPrice.selector, address(token), uint8(IPriceGuard.PriceStatus.Divergent)
            )
        );
        _pay().releasePayout(id);
        _price(address(token), IPriceGuard.PriceStatus.Priced);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
    }

    function testAnotherUnitOfAccountDelaysEveryValuedWithdrawal() public {
        mockCfg.set(
            IOutflowLimitConfig.Limits({
                threshold: type(uint128).max,
                delay: 24 hours,
                vaultCap: type(uint128).max,
                vaultRefill: 1 hours,
                platformCap: type(uint128).max,
                platformRefill: 1 hours,
                nftCap: 100,
                nftRefill: 1 hours,
                numeraire: bytes32("eur")
            })
        );
        _point(address(mockCfg));
        _deposit(user, token, 100 ether);
        uint256 id = _withdraw(user, token, 1 ether);
        assertEq(_row(id).limitReason, LibOutflowLimiter.REASON_NUMERAIRE, "waits until re-anchored");
    }

    // ─── Rooms ───────────────────────────────────────────────────────────

    /// @custom:spec VLT-055 unit
    /// @custom:spec VLT-055 extra
    /// @custom:spec VLT-702 unit
    /// @custom:spec VLT-702 process withdrawal-held-by-the-limit.release-in-part-a-room-being-short
    /// @custom:spec VLT-702 process withdrawal-held-by-the-limit.release-the-rest
    function testAReleasePaysWhatTheVaultRoomAllowsAndKeepsTheRest() public {
        cfg.propose(OutflowLimitConfig.Param.VaultRoom, 100_000e18, 24 hours); // a tightening: now
        _deposit(user, token, 250_000 ether);
        uint256 id = _withdraw(user, token, 250_000 ether);
        uint64 releaseAt = _row(id).releaseAt;
        vm.warp(releaseAt);
        _pay().releasePayout(id);
        LibVaipakam.PendingPayout memory r = _row(id);
        assertEq(r.state, LibProtectedAccount.ROW_QUEUED, "the row stays");
        assertEq(r.amount, 150_000 ether, "it shows what is left");
        assertEq(r.releaseAt, releaseAt, "with the time it already served");
        vm.expectRevert(
            abi.encodeWithSelector(LibOutflowLimiter.OutflowRoomEmpty.selector, address(token), 0, 400_000e18)
        );
        _pay().releasePayout(id);
        vm.warp(uint256(releaseAt) + 24 hours);
        _pay().releasePayout(id);
        assertEq(_row(id).amount, 50_000 ether);
        vm.warp(uint256(releaseAt) + 48 hours);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED, "drained over three refills");
        (, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(reserved, 0, "every part left the reservation");
    }

    /// @custom:spec VLT-055 extra
    /// @custom:spec VLT-058 extra
    /// @custom:spec VLT-720 unit
    /// @custom:spec VLT-721 extra
    function testThePlatformRoomMakesAWithdrawalWaitAndPausesNothing() public {
        mockCfg.set(
            IOutflowLimitConfig.Limits({
                threshold: type(uint128).max,
                delay: 24 hours,
                vaultCap: type(uint128).max,
                vaultRefill: 1 hours,
                platformCap: 100e18,
                platformRefill: 24 hours,
                nftCap: 100,
                nftRefill: 1 hours,
                numeraire: bytes32("usd")
            })
        );
        _point(address(mockCfg));
        _deposit(user, token, 100 ether);
        _deposit(other, token, 100 ether);
        assertEq(_withdraw(user, token, 100 ether), 0, "within the platform room");
        uint256 id = _withdraw(other, token, 1 ether);
        assertEq(_row(id).limitReason, LibOutflowLimiter.REASON_PLATFORM_ROOM, "another vault waits");
        assertFalse(LibPausableView(address(diamond)).paused(), "the limit pauses nothing");
        (uint256 capacity, uint256 roomNow,) = _lim().withdrawRoom(address(token));
        assertEq(capacity, 100e18);
        assertEq(roomNow, 0);
    }

    /// A room drawn often refills at its stated rate: the fraction of a unit
    /// earned between draws is kept. Cap 5 a day, one NFT every 4 hours: by
    /// hour 20 the count has refilled 4 and the sixth pays at once.
    function testARoomDrawnOftenKeepsTheFractionItEarned() public {
        cfg.propose(OutflowLimitConfig.Param.NftRoom, 5, 24 hours);
        for (uint256 i = 1; i <= 6; ++i) {
            nft.mint(user, i);
            vm.prank(user);
            _depo().depositToVault(K721, address(nft), i, 1);
        }
        uint256 t0 = block.timestamp;
        for (uint256 i = 1; i <= 6; ++i) {
            vm.warp(t0 + (i - 1) * 4 hours);
            vm.prank(user);
            assertEq(_depo().withdrawFromVault(user, K721, address(nft), i, 1, user), 0, "paid at once");
        }
    }

    /// @custom:spec VLT-057 extra
    function testTheNftCountMakesTheNextNftWait() public {
        cfg.propose(OutflowLimitConfig.Param.NftRoom, 5, 24 hours);
        for (uint256 i = 1; i <= 6; ++i) {
            nft.mint(user, i);
            vm.prank(user);
            _depo().depositToVault(K721, address(nft), i, 1);
        }
        for (uint256 i = 1; i <= 5; ++i) {
            vm.prank(user);
            assertEq(_depo().withdrawFromVault(user, K721, address(nft), i, 1, user), 0);
        }
        vm.prank(user);
        uint256 id = _depo().withdrawFromVault(user, K721, address(nft), 6, 1, user);
        assertEq(_row(id).limitReason, LibOutflowLimiter.REASON_NFT_ROOM, "the sixth waits");
    }

    // ─── The queue ───────────────────────────────────────────────────────

    /// @custom:spec VLT-701 functional withdrawal-held-by-the-limit.not-asked.ask-a-withdrawal-the-limit-holds.owner
    function testAFullQueueRefusesByNameForAnUnprotectedAccount() public {
        _deposit(user, token, 20_000 ether);
        for (uint256 i; i < 16; ++i) {
            assertGt(_withdraw(user, token, 1_001 ether), 0);
        }
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.TooManyPendingRows.selector, uint256(16)));
        _depo().withdrawFromVault(user, K20, address(token), 0, 1_001 ether, user);
    }

    /// @custom:spec VLT-704 extra
    function testAnEarlyReleaseIsRefused() public {
        _deposit(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        vm.expectRevert(
            abi.encodeWithSelector(LibProtectedAccount.PayoutNotDue.selector, id, block.timestamp + 24 hours)
        );
        _pay().releasePayout(id);
    }

    // ─── The escape ──────────────────────────────────────────────────────

    /// @custom:spec VLT-093 unit
    /// @custom:spec VLT-093 extra
    function testTheEscapePaysAtOnceAndIsCounted() public {
        _deposit(user, token, 50_000 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        uint256 w0 = token.balanceOf(user);
        vm.prank(user);
        _pay().escapeWithdraw(K20, address(token), 0, 50_000 ether);
        assertEq(token.balanceOf(user) - w0, 50_000 ether, "never waits");
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertEq(total, 50_000, "and is counted");
    }

    // ─── Section 8: a held withdrawal ────────────────────────────────────

    function _priceAt(address asset, int256 answer) internal {
        vm.mockCall(
            guard,
            abi.encodeWithSelector(IPriceGuard.getAssetPriceStatus.selector, asset),
            abi.encode(IPriceGuard.PriceStatus.Priced, answer, uint8(8))
        );
    }

    /// @custom:spec VLT-703 functional
    function testAReleaseCountsAtTheHigherOfItsHeldAndReleasedValue() public {
        _deposit(user, token, 20_000 ether);
        uint256 rose = _withdraw(user, token, 5_000 ether);
        vm.warp(_row(rose).releaseAt);
        _priceAt(address(token), 2e8); // the price doubled while it waited
        _pay().releasePayout(rose);
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertEq(total, 10_000, "counted at the higher value when released");

        vm.warp(block.timestamp + 26 hours); // the window cleared
        _priceAt(address(token), 1e8);
        uint256 fell = _withdraw(user, token, 5_000 ether);
        vm.warp(_row(fell).releaseAt);
        _priceAt(address(token), 5e7); // the price halved while it waited
        _pay().releasePayout(fell);
        (total,,,) = _lim().withdrawWindow(user);
        assertEq(total, 5_000, "counted at its value when held");
    }

    /// A held withdrawal released by the escape counts at the larger of its
    /// held and released value too: a price that fell while it waited never
    /// understates the window or the rooms.
    /// @custom:spec VLT-703 extra
    function testAnEscapeReleaseCountsAtLeastItsHeldValue() public {
        _deposit(user, token, 20_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        _priceAt(address(token), 5e7); // the price halved while it waited
        uint256 w0 = token.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, 5_000 ether, "released whole by the escape");
        (uint256 total, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(total, 5_000, "counted at its value when held");
        assertEq(reserved, 0);
        (, uint256 platformLeft,) = _lim().withdrawRoom(address(token));
        assertEq(platformLeft, 500_000e18 - 5_000e18, "the platform room drew the held value");
    }

    /// @custom:spec VLT-702 functional
    /// @custom:spec VLT-702 extra
    function testAFlaggedRecipientIsRefusedAndTheRowStays() public {
        _deposit(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        vm.warp(block.timestamp + 24 hours);
        MockSanctionsList(ProfileFacet(address(diamond)).getSanctionsOracle()).setFlagged(user, true);
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, user));
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_QUEUED, "the row stays");
        assertEq(_row(id).amount, 5_000 ether, "whole");
        MockSanctionsList(ProfileFacet(address(diamond)).getSanctionsOracle()).setFlagged(user, false);
        uint256 w0 = token.balanceOf(user);
        vm.prank(other); // anyone releases
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, 5_000 ether, "paid to its recipient once cleared");
    }

    /// @custom:spec VLT-705 unit
    /// @custom:spec VLT-705 functional
    function testOnlyTheOwnerCancelsAndWhatItHeldIsFreeAgain() public {
        _deposit(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.NotManagerOrSigner.selector, user, other));
        _pay().cancelPayout(id);
        vm.prank(user);
        _pay().cancelPayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_CANCELLED, "cancelled");
        (uint256 total, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(total, 0, "counts for nothing");
        assertEq(reserved, 0, "nothing reserved");
        assertEq(_withdraw(user, token, 1_000 ether), 0, "free balance again, paid within the threshold");
        vm.expectRevert();
        _pay().releasePayout(id);
    }

    /// @custom:spec VLT-705 extra
    function testACancelWorksInAPause() public {
        _deposit(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        AdminFacet(address(diamond)).pause();
        vm.prank(user);
        _pay().cancelPayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_CANCELLED);
    }

    /// @custom:spec VLT-093 unit
    /// @custom:spec VLT-093 functional
    function testAnEscapeWithNoPriceVouchedForFillsTheThresholdAndEmptiesBothRooms() public {
        _deposit(user, token, 50_000 ether);
        _deposit(other, token, 1_000 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        vm.prank(user);
        _pay().escapeWithdraw(K20, address(token), 0, 10 ether);
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertGe(total * 1e18, 1_000e18, "at least the whole threshold");
        (, uint256 platformLeft,) = _lim().withdrawRoom(address(token));
        assertEq(platformLeft, 0, "the platform room is empty");
        AdminFacet(address(diamond)).unpause();
        _price(address(token), IPriceGuard.PriceStatus.Priced);
        uint256 id = _withdraw(user, token, 1 ether);
        assertEq(_row(id).limitReason, LibOutflowLimiter.REASON_THRESHOLD, "a withdrawal in the window waits");
        uint256 id2 = _withdraw(other, token, 1 ether);
        assertEq(_row(id2).limitReason, LibOutflowLimiter.REASON_PLATFORM_ROOM, "another vault waits for the room");
    }

    // ─── The settings contract ───────────────────────────────────────────

    /// @custom:spec VLT-059 unit past-low
    /// @custom:spec VLT-059 unit past-high
    /// @custom:spec VLT-059 extra
    function testSettingsRefuseValuesOutsideTheirBounds() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                OutflowLimitConfig.LimitOutOfBounds.selector, uint8(0), 99e18, 100e18, 50_000e18
            )
        );
        cfg.propose(OutflowLimitConfig.Param.Threshold, 99e18, 0);
        vm.expectRevert(
            abi.encodeWithSelector(OutflowLimitConfig.LimitOutOfBounds.selector, uint8(1), 0, 12 hours, 72 hours)
        );
        cfg.propose(OutflowLimitConfig.Param.Delay, 0, 0);
        vm.expectRevert(
            abi.encodeWithSelector(
                OutflowLimitConfig.LimitOutOfBounds.selector, uint8(1), 72 hours + 1, 12 hours, 72 hours
            )
        );
        cfg.propose(OutflowLimitConfig.Param.Delay, 72 hours + 1, 0);
        vm.expectRevert(
            abi.encodeWithSelector(OutflowLimitConfig.PlatformRoomBelowVaultRooms.selector, 500_000e18, 300_000e18)
        );
        cfg.propose(OutflowLimitConfig.Param.VaultRoom, 300_000e18, 24 hours);
        vm.expectRevert(OutflowLimitConfig.RenounceDisabled.selector);
        cfg.renounceOwnership();
    }

    /// @custom:spec VLT-059 extra
    function testATighteningAppliesNowAndALooseningWaitsAndCanBeCancelled() public {
        cfg.propose(OutflowLimitConfig.Param.Threshold, 500e18, 0);
        assertEq(cfg.limits().threshold, 500e18, "tightening applies now");
        cfg.propose(OutflowLimitConfig.Param.Threshold, 2_000e18, 0);
        assertEq(cfg.limits().threshold, 500e18, "loosening waits");
        vm.expectRevert(
            abi.encodeWithSelector(
                OutflowLimitConfig.LimitChangeTooEarly.selector, uint8(0), block.timestamp + 3 days
            )
        );
        cfg.execute(OutflowLimitConfig.Param.Threshold);
        vm.prank(safe);
        cfg.cancel(OutflowLimitConfig.Param.Threshold);
        cfg.propose(OutflowLimitConfig.Param.Threshold, 2_000e18, 0);
        vm.warp(block.timestamp + 3 days);
        vm.prank(other);
        cfg.execute(OutflowLimitConfig.Param.Threshold);
        assertEq(cfg.limits().threshold, 2_000e18, "anyone applies it after the wait");
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(OutflowLimitConfig.NotOwnerOrGuardian.selector, other));
        cfg.cancel(OutflowLimitConfig.Param.Delay);
    }

    function testANumeraireChangeIsALoosening() public {
        cfg.propose(OutflowLimitConfig.Param.Numeraire, uint256(bytes32("eur")), 0);
        assertEq(cfg.limits().numeraire, bytes32("usd"));
        (,, uint256 at) = cfg.pending(OutflowLimitConfig.Param.Numeraire);
        assertEq(at, block.timestamp + 3 days);
    }

    // ─── Gaps named by the test gap report (2026-12-06) ──────────────────

    /// @custom:spec VLT-054 functional
    function testAWithdrawalPaidAtOnceIsMeteredByEvent() public {
        _deposit(user, token, 500 ether);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LibOutflowLimiter.OutflowMetered(user, address(token), 400 ether, 400e18, 400);
        assertEq(_withdraw(user, token, 400 ether), 0);
    }

    /// @custom:spec VLT-093 functional
    function testAnEscapeIsMeteredByEventWithItsValue() public {
        _deposit(user, token, 50_000 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LibOutflowLimiter.OutflowMetered(user, address(token), 50_000 ether, 50_000e18, 50_000);
        vm.prank(user);
        _pay().escapeWithdraw(K20, address(token), 0, 50_000 ether);
    }

    /// The host's entries are reached only through the Diamond itself.
    function testTheHostRefusesAnOutsideCaller() public {
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(LibOutflowLimiter.OutflowLimitOnlyDiamondInternal.selector, other));
        _lim().limitWithdraw(user, K20, address(token), 1 ether, false, false);
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(LibOutflowLimiter.OutflowLimitOnlyDiamondInternal.selector, other));
        _lim().limitRelease(user, K20, address(token), 1 ether, 0, false);
    }

    /// With no settings contract named, nothing leaves: the limit fails closed.
    function testNoSettingsContractRefusesEveryWithdrawal() public {
        _deposit(user, token, 10 ether);
        address reg = OracleAdminFacet(address(diamond)).getProtocolRegistry();
        vm.mockCall(
            reg,
            abi.encodeWithSignature("pointer(bytes32)", RegistryKeys.OUTFLOW_LIMIT),
            abi.encode(address(0))
        );
        vm.prank(user);
        vm.expectRevert(LibOutflowLimiter.OutflowLimitUnset.selector);
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user);
    }

    /// A row queued while the units agreed is not released while they differ.
    /// @custom:spec VLT-057 functional
    function testAReleaseWaitsWhileTheUnitsOfAccountDiffer() public {
        _deposit(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        mockCfg.set(
            IOutflowLimitConfig.Limits({
                threshold: type(uint128).max,
                delay: 24 hours,
                vaultCap: type(uint128).max,
                vaultRefill: 1 hours,
                platformCap: type(uint128).max,
                platformRefill: 1 hours,
                nftCap: 100,
                nftRefill: 1 hours,
                numeraire: bytes32("eur")
            })
        );
        _point(address(mockCfg));
        vm.warp(block.timestamp + 24 hours);
        vm.expectRevert(
            abi.encodeWithSelector(LibOutflowLimiter.OutflowWaitsForNumeraire.selector, bytes32("eur"), bytes32("usd"))
        );
        _pay().releasePayout(id);
    }

    /// A part release says what it paid and what is left.
    /// @custom:spec VLT-055 functional
    /// @custom:spec VLT-703 process
    function testAPartReleaseIsStatedByEvent() public {
        cfg.propose(OutflowLimitConfig.Param.VaultRoom, 100_000e18, 24 hours);
        _deposit(user, token, 250_000 ether);
        uint256 id = _withdraw(user, token, 250_000 ether);
        vm.warp(_row(id).releaseAt);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LibProtectedAccount.PayoutPartlyReleased(
            user, id, address(token), 100_000 ether, 100_000 ether, 150_000 ether, user
        );
        _pay().releasePayout(id);
    }

    /// A pause queues nothing: a protected account's withdrawal in the escape,
    /// with no recovery address in force, is refused by name.
    /// @custom:spec VLT-090 functional
    function testNoPayoutIsQueuedInAPause() public {
        _deposit(user, token, 10 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        // Protection turned on once the escape is open, so its first
        // recovery address is still waiting (not in force).
        LibTestProtection.enable(address(diamond), user, 2 days);
        vm.prank(user);
        vm.expectRevert(LibProtectedAccount.NoPayoutQueuedInPause.selector);
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user);
    }

    // ─── The settings contract: its events and refusals ──────────────────

    /// @custom:spec VLT-059 functional delay
    function testSettingsStateEveryChangeByEvent() public {
        vm.expectEmit(true, false, false, true, address(cfg));
        emit OutflowLimitConfig.LimitChangeExecuted(uint8(OutflowLimitConfig.Param.Threshold), 500e18, 0);
        cfg.propose(OutflowLimitConfig.Param.Threshold, 500e18, 0);

        vm.expectEmit(true, false, false, true, address(cfg));
        emit OutflowLimitConfig.LimitChangeProposed(
            uint8(OutflowLimitConfig.Param.Threshold), 2_000e18, 0, uint64(block.timestamp + 3 days)
        );
        cfg.propose(OutflowLimitConfig.Param.Threshold, 2_000e18, 0);

        vm.expectEmit(true, true, false, true, address(cfg));
        emit OutflowLimitConfig.LimitChangeCancelled(uint8(OutflowLimitConfig.Param.Threshold), safe);
        vm.prank(safe);
        cfg.cancel(OutflowLimitConfig.Param.Threshold);

        cfg.propose(OutflowLimitConfig.Param.Threshold, 2_000e18, 0);
        vm.warp(block.timestamp + 3 days);
        vm.expectEmit(true, false, false, true, address(cfg));
        emit OutflowLimitConfig.LimitChangeExecuted(uint8(OutflowLimitConfig.Param.Threshold), 2_000e18, 0);
        cfg.execute(OutflowLimitConfig.Param.Threshold);
    }

    /// @custom:spec VLT-059 extra
    function testSettingsRefuseAnUnchangedValueASecondLooseningAndANoOp() public {
        vm.expectRevert(
            abi.encodeWithSelector(OutflowLimitConfig.LimitUnchanged.selector, uint8(OutflowLimitConfig.Param.Threshold))
        );
        cfg.propose(OutflowLimitConfig.Param.Threshold, 1_000e18, 0);

        cfg.propose(OutflowLimitConfig.Param.Threshold, 2_000e18, 0);
        vm.expectRevert(
            abi.encodeWithSelector(
                OutflowLimitConfig.LimitChangePending.selector,
                uint8(OutflowLimitConfig.Param.Threshold),
                block.timestamp + 3 days
            )
        );
        cfg.propose(OutflowLimitConfig.Param.Threshold, 3_000e18, 0);

        vm.expectRevert(
            abi.encodeWithSelector(OutflowLimitConfig.NoLimitChange.selector, uint8(OutflowLimitConfig.Param.Delay))
        );
        cfg.execute(OutflowLimitConfig.Param.Delay);
        vm.expectRevert(
            abi.encodeWithSelector(OutflowLimitConfig.NoLimitChange.selector, uint8(OutflowLimitConfig.Param.Delay))
        );
        cfg.cancel(OutflowLimitConfig.Param.Delay);
    }

    /// The bounds themselves are accepted.
    /// @custom:spec VLT-059 unit at-low
    /// @custom:spec VLT-059 unit at-high
    function testSettingsAcceptValuesAtTheirBounds() public {
        cfg.propose(OutflowLimitConfig.Param.Threshold, 100e18, 0); // the floor, a tightening
        assertEq(cfg.limits().threshold, 100e18);
        cfg.propose(OutflowLimitConfig.Param.Delay, 72 hours, 0); // the ceiling, a tightening
        assertEq(cfg.limits().delay, 72 hours);
    }
}

interface LibPausableView {
    function paused() external view returns (bool);
}
