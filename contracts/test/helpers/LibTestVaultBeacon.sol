// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {RegistryKeys} from "../../src/governance/RegistryKeys.sol";
import {MockLimitSettings} from "../mocks/MockLimitSettings.sol";
import {PauseRecord} from "../../src/governance/PauseRecord.sol";
import {VaultLimit} from "../../src/vault/VaultLimit.sol";
import {VaultOwnLimits} from "../../src/vault/VaultOwnLimits.sol";
import {LibTestVaultEndpoints} from "./LibTestVaultEndpoints.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {VaipakamVaultImplementation} from "../../src/VaipakamVaultImplementation.sol";
import {VaultBeacon} from "../../src/VaultBeacon.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {LibTestPositionNFT} from "./LibTestPositionNFT.sol";
import {VaultOutflowTypes} from "../../src/vault/VaultOutflowTypes.sol";
import {VaultProtection} from "../../src/vault/VaultProtection.sol";
import {VaultRecovery} from "../../src/vault/VaultRecovery.sol";
import {VaultReplacement} from "../../src/vault/VaultReplacement.sol";
import {Vm} from "forge-std/Vm.sol";

/// @dev The Diamond reads the test-side endpoint sync makes (each optional:
///      a hand-built suite Diamond may route none of them).
interface IEndpointReads {
    function getTreasury() external view returns (address);
    function getFusionLimitOrderProtocol() external view returns (address);
    function getCollateralListingExecutor() external view returns (address);
}

interface IExecutorSeaport {
    function seaport() external view returns (address);
}
import {MockProtocolRegistry} from "../mocks/MockProtocolRegistry.sol";
import {LibTestPriceGuard} from "./LibTestPriceGuard.sol";
import {VaultOutflowFacet} from "../../src/facets/VaultOutflowFacet.sol";
import {VaultDepositoryFacet} from "../../src/facets/VaultDepositoryFacet.sol";
import {OutflowLimitFacet} from "../../src/facets/OutflowLimitFacet.sol";
import {OutflowLimitViewFacet} from "../../src/facets/OutflowLimitViewFacet.sol";
import {IOutflowLimitConfig} from "../../src/interfaces/IOutflowLimitConfig.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {IDiamondLoupe} from "@diamond-3/interfaces/IDiamondLoupe.sol";

/// @title  LibTestVaultBeacon
/// @notice #3204 — the test-side counterpart of `DeployDiamond` step 5c:
///         deploys a vault implementation and a VaultBeacon with it as
///         version 1, and records the beacon on `diamond`. Replaces the
///         retired `initializeVaultImplementation()` in every suite that
///         builds its own Diamond. `owner` (the beacon's owner and guardian)
///         is usually the test contract itself.
library LibTestVaultBeacon {
    /// @dev `VaultBeacon._versions`, and the word of a `Version` that holds
    ///      its `codeHash`; {setEndpoints} checks both before it writes.
    uint256 private constant VERSIONS_SLOT = 6;
    uint256 private constant VERSION_CODE_HASH_WORD = 3;

    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @dev #3205 part 2 / #3431 — the vault code fixes the PositionNFT core
    ///      and its endpoints as immutables, so both exist before it: the core
    ///      is installed here (idempotently) and the endpoints start with the
    ///      Diamond itself as the treasury (the test convention; a suite moves
    ///      it with {setTreasury}) and nothing else set.
    ///      A suite that configures more calls {sync} (live Diamond reads) or
    ///      {setEndpoints} afterwards. #3272 part 2 — the Diamond records a
    ///      protocol registry and prices through the guard it names
    ///      ({LibTestPriceGuard}); the vault code fixes the same guard.
    function install(address diamond, address owner) internal returns (VaultBeacon beacon) {
        address nft = address(LibTestPositionNFT.install(diamond, owner));
        MockProtocolRegistry registry = new MockProtocolRegistry(diamond);
        LibTestPriceGuard.install(diamond, owner, registry);
        VaultOutflowTypes.VaultEndpoints memory e;
        e.treasury = _configuredTreasury(diamond);
        e.priceGuard = LibTestPriceGuard.guardOf(diamond);
        address settings = address(new MockLimitSettings(address(registry)));
        e.protection = ArtifactDeploy.deploy(
            type(VaultProtection).name, abi.encode(
                ArtifactDeploy.deploy(type(VaultRecovery).name),
                ArtifactDeploy.deploy(type(VaultReplacement).name),
                ArtifactDeploy.deploy(type(VaultOwnLimits).name, abi.encode(settings))
            )
        );
        address pauses = ArtifactDeploy.deploy(type(PauseRecord).name, abi.encode(diamond));
        registry.setPointer(RegistryKeys.PAUSE_RECORD, pauses);
        e.limit = ArtifactDeploy.deploy(
            type(VaultLimit).name, abi.encode(e.priceGuard, settings, pauses)
        );
        address impl = ArtifactDeploy.deploy(type(VaipakamVaultImplementation).name, abi.encode(nft, e, LibTestVaultEndpoints.codeSet()));
        beacon = VaultBeacon(
            ArtifactDeploy.deploy(type(VaultBeacon).name, abi.encode(owner, diamond, owner, impl))
        );
        VaultFactoryFacet(diamond).initializeVaultBeacon(address(beacon));
        installOutflowPolicy(diamond);
        installOutflowLimit(diamond);
    }

    /// @notice #3206 — the withdrawal limit's host, for a hand-built test
    ///         Diamond whose facet list does not route it. Its settings come
    ///         from the registry's OUTFLOW_LIMIT pointer, which a
    ///         `MockProtocolRegistry` answers with open limits until a suite
    ///         sets its own.
    function installOutflowLimit(address diamond) internal {
        bytes4[] memory sel = new bytes4[](5);
        sel[0] = OutflowLimitFacet.limitWithdraw.selector;
        sel[1] = OutflowLimitFacet.limitRelease.selector;
        sel[2] = OutflowLimitFacet.noteOwnLimit.selector;
        sel[3] = OutflowLimitFacet.countPlatformOutflow.selector;
        sel[4] = OutflowLimitFacet.withdrawalDelayOf.selector;
        bytes4[] memory reads = new bytes4[](10);
        reads[0] = OutflowLimitViewFacet.outflowLimits.selector;
        reads[1] = OutflowLimitViewFacet.withdrawRoom.selector;
        reads[2] = OutflowLimitViewFacet.vaultWithdrawRoom.selector;
        reads[3] = OutflowLimitViewFacet.withdrawWindow.selector;
        reads[4] = OutflowLimitViewFacet.wouldWait.selector;
        reads[5] = OutflowLimitViewFacet.payableNow.selector;
        reads[6] = OutflowLimitViewFacet.ownLimitNotedFrom.selector;
        reads[7] = OutflowLimitViewFacet.payoutWait.selector;
        reads[8] = OutflowLimitViewFacet.ownAddition.selector;
        reads[9] = OutflowLimitViewFacet.unitRooms.selector;
        try IDiamondLoupe(diamond).facetAddress(sel[0]) returns (address host) {
            if (host != address(0)) return;
        } catch {}
        try OutflowLimitViewFacet(diamond).outflowLimits() returns (address, IOutflowLimitConfig.Limits memory) {
            return;
        } catch {}
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](2);
        cut[0] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OutflowLimitFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: sel
        });
        cut[1] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OutflowLimitViewFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: reads
        });
        IDiamondCut(diamond).diamondCut(cut, address(0), "");
    }

    /// @notice The endpoints the vault code of `diamond`'s current beacon fixes.
    function endpointsOf(address diamond) internal view returns (VaultOutflowTypes.VaultEndpoints memory) {
        return VaipakamVaultImplementation(_impl(diamond)).vaultEndpoints();
    }

    /// @notice TEST CONVENIENCE — replace the endpoints the current vault code
    ///         fixes, in place: a fresh implementation is built with `e` and
    ///         its code is etched over the current implementation's address,
    ///         so every vault (a BeaconProxy) runs it at once. On a chain the
    ///         same change is new vault code through the beacon's delay.
    function setEndpoints(address diamond, VaultOutflowTypes.VaultEndpoints memory e) internal {
        address impl = _impl(diamond);
        address fresh = ArtifactDeploy.deploy(
            type(VaipakamVaultImplementation).name,
            abi.encode(VaipakamVaultImplementation(impl).POSITION_NFT(), e, LibTestVaultEndpoints.codeSet())
        );
        // The registry records each version's code, so the code put in place
        // here is recorded as the version's own.
        address beacon = _beaconOf(diamond);
        bytes32 before = impl.codehash;
        vm.etch(impl, fresh.code);
        uint256 id = VaultBeacon(beacon).currentVersionId();
        bytes32 slot = bytes32(uint256(keccak256(abi.encode(id, VERSIONS_SLOT))) + VERSION_CODE_HASH_WORD);
        require(vm.load(beacon, slot) == before, "LibTestVaultBeacon: the registry's layout moved");
        vm.store(beacon, slot, impl.codehash);
    }

    /// @notice TEST CONVENIENCE — bring the vault code's 1inch
    ///         order protocol and Seaport to what `diamond` is configured with
    ///         now (each read only where the Diamond routes it); the treasury,
    ///         the conduit, its key and the price guard are kept. The treasury
    ///         has no Diamond-side copy to sync from (#3569): {setTreasury}
    ///         moves it.
    function sync(address diamond) internal {
        VaultOutflowTypes.VaultEndpoints memory e = endpointsOf(diamond);
        try IEndpointReads(diamond).getFusionLimitOrderProtocol() returns (address lop) {
            if (lop != address(0)) e.orderProtocol = lop;
        } catch {}
        try IEndpointReads(diamond).getCollateralListingExecutor() returns (address x) {
            if (x != address(0)) {
                try IExecutorSeaport(x).seaport() returns (address sp) {
                    e.seaport = sp;
                } catch {}
            }
        } catch {}
        setEndpoints(diamond, e);
    }

    /// @notice TEST CONVENIENCE — move a Diamond's treasury. Since #3569
    ///         the treasury is ONLY the vault code's immutable `TREASURY`,
    ///         which the Diamond reads through the beacon, so this etches
    ///         vault code naming `treasury` over the current implementation
    ///         ({setEndpoints}); every vault and the Diamond then read it at
    ///         once. On a chain the same move is new vault code through the
    ///         beacon's delay. Only the treasury endpoint moves.
    /// @dev    There is no treasury before the vault code exists, so this
    ///         needs {install} first; {install} starts the treasury at the
    ///         Diamond itself, the test convention.
    function setTreasury(address diamond, address treasury) internal {
        require(
            _beaconOf(diamond) != address(0),
            "LibTestVaultBeacon: install the vault beacon before setting a treasury"
        );
        VaultOutflowTypes.VaultEndpoints memory e = endpointsOf(diamond);
        e.treasury = treasury;
        setEndpoints(diamond, e);
    }

    /// @notice TEST CONVENIENCE — set the vault code's listing conduit and key.
    function setConduit(address diamond, address conduit, bytes32 conduitKey) internal {
        VaultOutflowTypes.VaultEndpoints memory e = endpointsOf(diamond);
        e.conduit = conduit;
        e.conduitKey = conduitKey;
        setEndpoints(diamond, e);
    }

    /// @dev The treasury the Diamond reads (the current vault code's), or the
    ///      Diamond itself when there is none yet or the Diamond does not
    ///      route the read — the test convention for a fresh install.
    function _configuredTreasury(address diamond) private view returns (address) {
        try IEndpointReads(diamond).getTreasury() returns (address t) {
            if (t != address(0)) return t;
        } catch {}
        return diamond;
    }

    /// @dev The Diamond's vault beacon, or zero before {install} has run.
    function _beaconOf(address diamond) private view returns (address) {
        try VaultFactoryFacet(diamond).getVaultBeacon() returns (address b) {
            return b;
        } catch {
            return address(0);
        }
    }

    function _impl(address diamond) private view returns (address) {
        return VaultBeacon(VaultFactoryFacet(diamond).getVaultBeacon()).implementation();
    }

    /// @notice #3205 part 2 — the vault moves value only at the call of the
    ///         Diamond's policy host, so a Diamond with vault code and no host
    ///         can move nothing out of any vault. A suite that builds its own
    ///         Diamond from a hand-picked facet list (CLAUDE.md: such a list
    ///         goes stale when a facet is added) gets the host here, with the
    ///         vault code, unless its list already routes it.
    function installOutflowPolicy(address diamond) internal {
        bytes4[] memory sel = outflowSelectors();
        // A Diamond without the loupe cannot say; the cut then decides (an
        // already-routed selector makes it revert, which the suite would see).
        try IDiamondLoupe(diamond).facetAddress(sel[0]) returns (address host) {
            if (host != address(0)) return;
        } catch {}
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](1);
        cut[0] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(VaultOutflowFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: sel
        });
        IDiamondCut(diamond).diamondCut(cut, address(0), "");
    }

    /// @notice The owner's own deposit and withdrawal route (#3205 part 2:
    ///      claims and payouts land in the payee's vault as free money, which
    ///      the payee withdraws through it), for a hand-built test Diamond
    ///      whose facet list does not route it. Call it after the suite's cut.
    function installDepository(address diamond) internal {
        bytes4[] memory sel = depositorySelectors();
        try IDiamondLoupe(diamond).facetAddress(sel[0]) returns (address host) {
            if (host != address(0)) return;
        } catch {}
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](1);
        cut[0] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(VaultDepositoryFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: sel
        });
        IDiamondCut(diamond).diamondCut(cut, address(0), "");
    }

    /// @notice The depository facet's whole routed surface, the one test-side
    ///      list (HelperTest's getter returns it).
    function depositorySelectors() internal pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](22);
        selectors[0] = VaultDepositoryFacet.adoptUntracked.selector;
        selectors[1] = VaultDepositoryFacet.adoptionAckTextHash.selector;
        selectors[2] = VaultDepositoryFacet.adoptionDigest.selector;
        selectors[3] = VaultDepositoryFacet.adoptionDomainSeparator.selector;
        selectors[4] = VaultDepositoryFacet.adoptionNonce.selector;
        selectors[5] = VaultDepositoryFacet.depositToVault.selector;
        selectors[6] = VaultDepositoryFacet.disownUntracked.selector;
        selectors[7] = VaultDepositoryFacet.freeHolding.selector;
        selectors[8] = VaultDepositoryFacet.pinVaultVersion.selector;
        selectors[9] = VaultDepositoryFacet.unpinVaultVersion.selector;
        selectors[10] = VaultDepositoryFacet.untrackedHolding.selector;
        selectors[11] = VaultDepositoryFacet.vaultBannedSource.selector;
        selectors[12] = VaultDepositoryFacet.withdrawFromVault.selector;
        selectors[13] = VaultDepositoryFacet.withdrawableNow.selector;
        selectors[14] = VaultDepositoryFacet.getDepositoryHolding.selector;
        selectors[15] = VaultDepositoryFacet.getDepositoryAssets.selector;
        selectors[16] = VaultDepositoryFacet.getVaultOwner.selector;
        selectors[17] = VaultDepositoryFacet.withdrawCredited.selector;
        selectors[18] = VaultDepositoryFacet.creditNftArrival.selector;
        selectors[19] = VaultDepositoryFacet.bringBackListedLot.selector;
        selectors[20] = VaultDepositoryFacet.listedLotAway.selector;
        selectors[21] = VaultDepositoryFacet.bringListedLotHome.selector;
    }

    /// @notice The policy host's whole routed surface, the one test-side
    ///         list (HelperTest's getter returns it).
    function outflowSelectors() internal pure returns (bytes4[] memory selectors) {
        selectors = new bytes4[](10);
        selectors[0] = VaultOutflowFacet.vaultOutflow.selector;
        selectors[1] = VaultOutflowFacet.vaultGrant.selector;
        selectors[2] = VaultOutflowFacet.vaultCloseGrant.selector;
        selectors[3] = VaultOutflowFacet.vaultOutflowToOwner.selector;
        selectors[4] = VaultOutflowFacet.vaultOutflowArgs.selector;
        selectors[5] = VaultOutflowFacet.vaultOutflowToDiamondERC20.selector;
        selectors[6] = VaultOutflowFacet.holderStepBlocker.selector;
        selectors[7] = VaultOutflowFacet.withdrawalLimitRule.selector;
        selectors[8] = VaultOutflowFacet.vaultBookListedLot.selector;
        selectors[9] = VaultOutflowFacet.holderStepBlockerFor.selector;
    }

}
