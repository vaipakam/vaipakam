// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLienTypes} from "../../src/vault/LibVaultLienTypes.sol";
import {TestMutatorFacet} from "../mocks/TestMutatorFacet.sol";
import {SetupTest} from "../SetupTest.t.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {VaultDepositoryFacet} from "../../src/facets/VaultDepositoryFacet.sol";
import {VaultOutflowFacet} from "../../src/facets/VaultOutflowFacet.sol";
import {VaipakamVaultImplementation} from "../../src/VaipakamVaultImplementation.sol";
import {VaultOutflowTypes} from "../../src/vault/VaultOutflowTypes.sol";
import {LibTestVaultBeacon} from "../helpers/LibTestVaultBeacon.sol";
import {LibTestGuard} from "../helpers/LibTestGuard.sol";

/**
 * @title  AllowancePathRunner
 * @notice The forge half of the path runner for `Model: an allowance`
 *         (docs/CanonicalSpec/vault.md; #3949, CanonicalSpecDesign §10.3).
 *         One driver per step of the model, one reader of the model's state
 *         and one balance helper (the vault's and the spender's balances,
 *         the standing allowance, the open grant and the owner's tracked
 *         holding, which a close debits); `_runPath` takes a generated path step by
 *         step and, after every step, compares the state and every figure
 *         with what the reference model (reference/allowance.py) expects.
 *
 *         The steps run through the real entries: Grant through the policy
 *         host `VaultOutflowFacet.vaultGrant` as the Diamond's own call,
 *         Close through `vaultCloseGrant` after the spender takes what a fill
 *         would. Each step is its own top-level call, so a close is always in
 *         a later transaction than the grant it closes.
 *
 *         State reader: the code knows open from not open (`openGrant`); the
 *         model's None and Closed are both "not open" and differ only by
 *         history, so the runner tells them apart by whether a close ran.
 *
 *         A refused step must change nothing: a Grant while one is open
 *         reverts `GrantOpen` (VLT-062); a Close with none open returns 0
 *         and changes nothing (VLT-064).
 */
abstract contract AllowancePathRunner is SetupTest {
    uint8 internal constant GRANT = 0;
    uint8 internal constant CLOSE = 1;

    uint8 internal constant NONE = 0;
    uint8 internal constant OPEN = 1;
    uint8 internal constant CLOSED = 2;

    /// @dev One step of a path and the figures the reference model expects after it.
    struct Step {
        uint8 step;
        bool refused;
        uint8 to;
        uint256 vault;
        uint256 spender;
        uint256 allowance;
        uint256 open;
        uint256 tracked;
    }

    ERC20Mock internal pathToken;
    address internal pathOwner = makeAddr("pathOwner");
    address internal pathTaker = makeAddr("pathOrderProtocol");
    address internal pathVault;
    bool internal closedOnce;

    /// @dev The reference model's inputs, carried by the generated contract.
    function _scenario() internal pure virtual returns (uint256 funded, uint256 grant, uint256 take);

    function setUp() public {
        setupHelper();
        pathToken = new ERC20Mock("Path", "PTH", 18);
        (uint256 funded,,) = _scenario();
        pathToken.mint(pathOwner, funded);
        vm.startPrank(pathOwner);
        pathToken.approve(address(diamond), funded);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), address(pathToken), 0, funded);
        vm.stopPrank();
        pathVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(pathOwner);
        // The order protocol is a spender the vault code names (VLT-061).
        VaultOutflowTypes.VaultEndpoints memory e = LibTestVaultBeacon.endpointsOf(address(diamond));
        e.orderProtocol = pathTaker;
        LibTestVaultBeacon.setEndpoints(address(diamond), e);
        // A grant draws on a lien (VLT-061), never on the free balance: the
        // whole holding is loan 7's pledge, so nothing here is free.
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            7, pathOwner, address(pathToken), 0, funded, LibVaipakam.AssetType.ERC20
        );
    }

    // ─── The runner ──────────────────────────────────────────────────────

    function _runPath(Step[] memory steps) internal {
        (uint256 funded,,) = _scenario();
        _expect(NONE, 0, [funded, 0, 0, 0, funded], "start");
        for (uint256 i; i < steps.length; ++i) {
            Step memory s = steps[i];
            uint256[5] memory before = _snapshot();
            if (s.step == GRANT) _grant(s.refused);
            else _close(s.refused);
            if (s.refused) {
                uint256[5] memory afterRefusal = _snapshot();
                for (uint256 k; k < 5; ++k) assertEq(afterRefusal[k], before[k], "a refused step changed a figure");
            }
            _expect(s.to, i + 1, [s.vault, s.spender, s.allowance, s.open, s.tracked], "step");
        }
    }

    function _expect(uint8 want, uint256 at, uint256[5] memory figures, string memory what) internal view {
        assertEq(_state(), want, string.concat("state after ", what, " ", vm.toString(at)));
        uint256[5] memory got = _snapshot();
        assertEq(got[0], figures[0], string.concat("vault balance after ", what, " ", vm.toString(at)));
        assertEq(got[1], figures[1], string.concat("spender balance after ", what, " ", vm.toString(at)));
        assertEq(got[2], figures[2], string.concat("standing allowance after ", what, " ", vm.toString(at)));
        assertEq(got[3], figures[3], string.concat("open grant amount after ", what, " ", vm.toString(at)));
        assertEq(got[4], figures[4], string.concat("tracked holding after ", what, " ", vm.toString(at)));
    }

    // ─── State reader and balance helper ─────────────────────────────────

    function _state() internal view returns (uint8) {
        (, address spender,,,,) = VaipakamVaultImplementation(pathVault).openGrant();
        if (spender != address(0)) return OPEN;
        return closedOnce ? CLOSED : NONE;
    }

    function _snapshot() internal view returns (uint256[5] memory f) {
        (,,, uint256 amount,,) = VaipakamVaultImplementation(pathVault).openGrant();
        f[0] = pathToken.balanceOf(pathVault);
        f[1] = pathToken.balanceOf(pathTaker);
        f[2] = pathToken.allowance(pathVault, pathTaker);
        f[3] = amount;
        f[4] = VaultFactoryFacet(address(diamond)).getTrackedHolding(pathOwner, address(pathToken), 0);
    }

    // ─── One driver per step ─────────────────────────────────────────────

    function _grant(bool refused) internal {
        (, uint256 grant,) = _scenario();
        VaultOutflowTypes.Grant memory g = VaultOutflowTypes.Grant({
            kind: VaultOutflowTypes.AssetKind.ERC20,
            asset: address(pathToken),
            tokenId: 0,
            amount: grant,
            spender: pathTaker,
            class_: VaultOutflowTypes.GrantClass.OrderTaker,
            lienClass: LibVaultLienTypes.COLLATERAL,
            ref: 7
        });
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        if (refused) vm.expectRevert(abi.encodeWithSelector(VaipakamVaultImplementation.GrantOpen.selector, 7));
        VaultOutflowFacet(address(diamond)).vaultGrant(pathOwner, g);
        LibTestGuard.release(address(diamond));
    }

    function _close(bool refused) internal {
        (,, uint256 take) = _scenario();
        // What a fill takes under the open allowance, before the close books it.
        if (!refused) {
            vm.prank(pathTaker);
            pathToken.transferFrom(pathVault, pathTaker, take);
        }
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        uint256 consumed = VaultOutflowFacet(address(diamond)).vaultCloseGrant(pathOwner);
        LibTestGuard.release(address(diamond));
        assertEq(consumed, refused ? 0 : take, "the close books what the spender took");
        if (!refused) closedOnce = true;
    }
}
