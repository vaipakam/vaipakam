// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestSettingsVersion} from "./LibTestSettingsVersion.sol";
import {Test} from "forge-std/Test.sol";
import {VaipakamDiamond} from "../../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {DiamondCutFacet} from "../../src/facets/DiamondCutFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {AdminFacet} from "../../src/facets/AdminFacet.sol";
import {ProfileFacet} from "../../src/facets/ProfileFacet.sol";
import {AccessControlFacet} from "../../src/facets/AccessControlFacet.sol";
import {VaipakamNFTFacet} from "../../src/facets/VaipakamNFTFacet.sol";
import {ProtectedAccountFacet} from "../../src/facets/ProtectedAccountFacet.sol";
import {VaultPayoutFacet} from "../../src/facets/VaultPayoutFacet.sol";
import {VaultDepositoryFacet} from "../../src/facets/VaultDepositoryFacet.sol";
import {ReadyBalanceFacet} from "../../src/facets/ReadyBalanceFacet.sol";
import {OracleAdminFacet} from "../../src/facets/OracleAdminFacet.sol";
import {OutflowLimitFacet} from "../../src/facets/OutflowLimitFacet.sol";
import {OutflowLimitViewFacet} from "../../src/facets/OutflowLimitViewFacet.sol";
import {OutflowLimitConfig} from "../../src/governance/OutflowLimitConfig.sol";
import {IOutflowLimitConfig} from "../../src/interfaces/IOutflowLimitConfig.sol";
import {IPriceGuard} from "../../src/interfaces/IPriceGuard.sol";
import {RegistryKeys} from "../../src/governance/RegistryKeys.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {HelperTest} from "../HelperTest.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {MockRentableNFT721} from "../mocks/MockRentableNFT721.sol";
import {MockSanctionsList} from "../mocks/MockSanctionsList.sol";
import {MockProtocolRegistry} from "../mocks/MockProtocolRegistry.sol";
import {MockOutflowLimitConfig} from "../mocks/MockOutflowLimitConfig.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {LibTestVaultBeacon} from "./LibTestVaultBeacon.sol";
import {LibTestPositionNFT} from "./LibTestPositionNFT.sol";
import {LibTestPriceGuard} from "./LibTestPriceGuard.sol";

/// @title  OutflowLimitBase
/// @notice The hand-built Diamond the withdrawal limit's suites share: the
///         owner's numbers on the real settings contract, one priced and one
///         unpriced token, and two wallets.
abstract contract OutflowLimitBase is Test {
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

    address constant SOURCE = address(0x50CE);
    uint128 constant PLATFORM_CAP = 500_000e18;

    uint8 constant K20 = uint8(LibVaipakam.AssetType.ERC20);
    uint8 constant K721 = uint8(LibVaipakam.AssetType.ERC721);

    function setUp() public virtual {
        // Past the first day, so a deposit can be a day old.
        vm.warp(60 days);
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
            numeraire: bytes32("usd"),
            lastWait: 48 hours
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

    function _lim() internal view returns (OutflowLimitViewFacet) {
        return OutflowLimitViewFacet(address(diamond));
    }

    /// @dev The limit's own steps; the reads are {_lim}'s.
    function _limHost() internal view returns (OutflowLimitFacet) {
        return OutflowLimitFacet(address(diamond));
    }

    /// @dev A deposit made a day ago, so it is no recent addition of the
    ///      owner's ({LibOwnAdditions}).
    function _deposit(address who, ERC20Mock t, uint256 amount) internal {
        uint256 now_ = vm.getBlockTimestamp();
        vm.warp(now_ - 24 hours);
        _depositNow(who, t, amount);
        vm.warp(now_);
    }

    function _depositNow(address who, ERC20Mock t, uint256 amount) internal {
        LibTestSettingsVersion.deposit(address(diamond), who, K20, address(t), 0, amount);
    }

    function _withdraw(address who, ERC20Mock t, uint256 amount) internal returns (uint256 id) {
        vm.prank(who);
        id = _depo().withdrawFromVault(who, K20, address(t), 0, amount, who, amount);
    }

    function _row(uint256 id) internal view returns (LibVaipakam.PendingPayout memory) {
        return _pay().getPendingPayout(id);
    }
}
