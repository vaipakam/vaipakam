// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {OutflowLimitBase} from "./helpers/OutflowLimitBase.sol";
import {LibTestProtection as T} from "./helpers/LibTestProtection.sol";
import {LibTestSettingsVersion as V} from "./helpers/LibTestSettingsVersion.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultLimit} from "../src/vault/VaultLimit.sol";
import {VaultOwnLimits} from "../src/vault/VaultOwnLimits.sol";
import {VaultNftArrival} from "../src/vault/VaultNftArrival.sol";
import {VaultProtection} from "../src/vault/VaultProtection.sol";
import {VaultProtectionBase} from "../src/vault/VaultProtectionBase.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {MulticallFacet} from "../src/facets/MulticallFacet.sol";
import {RiskAccessFacet} from "../src/facets/RiskAccessFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibOutflowBounds} from "../src/libraries/LibOutflowBounds.sol";
import {LibOutflowRule} from "../src/libraries/LibOutflowRule.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibSettingsVersion} from "../src/libraries/LibSettingsVersion.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";

/**
 * @title  NewVaultChoicesTest
 * @notice A new vault's three first choices apply at once, each once and only
 *         while the vault is new (VLT-751); and what the owner adds later is
 *         refused unless it names the settings version it was shown (VLT-752).
 *         `other` holds the vault that is new.
 */
contract NewVaultChoicesTest is OutflowLimitBase {
    uint8 constant THRESHOLD = 0;
    uint8 constant TRUST = 3;
    uint64 constant RISK_WAIT = 2 days;

    address own;
    uint256 ownPk;
    VaipakamVaultImplementation lim;

    function setUp() public override {
        super.setUp();
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](2);
        cuts[0] = _cut(type(RiskAccessFacet).name, helperTest.getRiskAccessFacetSelectors());
        cuts[1] = _cut(type(MulticallFacet).name, helperTest.getMulticallFacetSelectors());
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        _risk().setRiskAccessUnlockCooldown(RISK_WAIT);
        (own, ownPk) = makeAddrAndKey("newOwner");
        token.mint(own, 1_000_000 ether);
        vm.prank(own);
        token.approve(address(diamond), type(uint256).max);
        lim = T.vaultOf(address(diamond), own);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _risk() internal view returns (RiskAccessFacet) {
        return RiskAccessFacet(address(diamond));
    }

    function _vf() internal view returns (VaultFactoryFacet) {
        return VaultFactoryFacet(address(diamond));
    }

    function _threshold(uint256 value) internal {
        vm.prank(own);
        lim.protect(abi.encodeCall(VaultOwnLimits.setOwnLimit, (THRESHOLD, value, T.direct(own))));
    }

    function _trust(address who) internal {
        vm.prank(own);
        lim.protect(abi.encodeCall(VaultOwnLimits.trustAddress, (who, T.direct(own))));
    }

    function _level(uint8 level) internal {
        vm.prank(own);
        _risk().setVaultRiskTier(level);
    }

    /// @dev The threshold in force on the vault's line, then the platform's.
    function _inForce() internal returns (uint256 vaultLine, uint256 platformLine) {
        (vaultLine,,) = abi.decode(
            T.vaultOf(address(diamond), own).limit(abi.encodeCall(VaultLimit.limitOwnValue, (THRESHOLD))),
            (uint256, uint256, uint64)
        );
        (,, platformLine,) = _lim().withdrawWindow(own);
    }

    function _assertThreshold(uint256 value) internal {
        _assertThresholds(value, value);
    }

    function _assertThresholds(uint256 vaultLine, uint256 platformLine) internal {
        (uint256 a, uint256 b) = _inForce();
        assertEq(a, vaultLine, "the vault's line");
        assertEq(b, platformLine, "the platform's line");
    }

    /// @dev None of the three choices is at once any more: each waits.
    function _assertAllWait() internal {
        assertFalse(_vf().isNewVault(own), "not new");
        uint256 version = _vf().settingsVersion(own);
        (uint256 before,) = _inForce();
        _threshold(before + 1_000e18);
        _assertThreshold(before);
        _trust(own);
        assertEq(_wait(own), LibOutflowRule.REASON_THRESHOLD, "the address waits");
        uint8 level = _risk().getEffectiveRiskTier(own);
        _level(level + 1);
        assertEq(_risk().getEffectiveRiskTier(own), level, "the level waits");
        assertEq(_vf().settingsVersion(own), version, "nothing applied");
    }

    /// @dev Why 400,000 to `to` would wait (0 when it would not).
    function _wait(address to) internal returns (uint8 r) {
        (r,,) = _lim().wouldWait(own, K20, address(token), 60_000 ether, to);
    }

    function _changed(uint256 named, uint256 current) internal view returns (bytes memory) {
        return abi.encodeWithSelector(LibSettingsVersion.SettingsChanged.selector, own, named, current);
    }

    function _depositData(uint256 amount) internal view returns (bytes memory) {
        return abi.encodeCall(_depo().depositToVault, (K20, address(token), 0, amount));
    }

    // ─── The three choices, each once (VLT-751) ──────────────────────────

    /// @custom:spec VLT-751 functional
    function test_theFirstHigherThreshold_appliesAtOnce_once() public {
        assertTrue(_vf().isNewVault(own));
        _threshold(LibOutflowBounds.MAX_THRESHOLD);
        _assertThreshold(LibOutflowBounds.MAX_THRESHOLD);
        assertEq(_vf().settingsVersion(own), 1);
        // Back down at once, and up again: the choice is spent. The platform's
        // line is at its own value until its clock for the lower one ends.
        _threshold(2_000e18);
        _assertThresholds(2_000e18, 1_000e18);
        _threshold(3_000e18);
        _assertThresholds(2_000e18, 1_000e18);
        assertEq(_vf().settingsVersion(own), 1, "a waiting one is not in it");
        vm.warp(vm.getBlockTimestamp() + 24 hours);
        _assertThreshold(3_000e18);
        assertEq(_vf().settingsVersion(own), 2);
    }

    /// Never above the most an owner may choose.
    function test_theFirstThreshold_keepsItsBound() public {
        vm.prank(own);
        vm.expectRevert();
        lim.protect(abi.encodeCall(VaultOwnLimits.setOwnLimit, (THRESHOLD, LibOutflowBounds.MAX_THRESHOLD + 1, T.direct(own))));
        assertTrue(_vf().isNewVault(own));
    }

    /// A lower threshold first does not spend the choice.
    function test_aTighterValue_spendsNoChoice() public {
        _threshold(500e18);
        _threshold(5_000e18);
        _assertThreshold(5_000e18);
    }

    function test_theFirstTrustedAddress_appliesAtOnce_once() public {
        // Naming one adds nobody who may be paid: only the owner's wallet may
        // be, until a destination has waited.
        vm.prank(own);
        vm.expectRevert(abi.encodeWithSelector(VaultOwnLimits.TrustNotPayable.selector, other));
        lim.protect(abi.encodeCall(VaultOwnLimits.trustAddress, (other, T.direct(own))));
        _trust(own);
        assertEq(_wait(own), 0, "nothing waits to it");
        assertEq(_vf().settingsVersion(own), 1);
        vm.prank(own);
        lim.protect(abi.encodeCall(VaultOwnLimits.removeTrusted, (own, T.direct(own))));
        _trust(own);
        assertEq(_wait(own), LibOutflowRule.REASON_THRESHOLD, "the second waits");
        assertEq(_vf().settingsVersion(own), 1);
        vm.warp(vm.getBlockTimestamp() + 24 hours);
        assertEq(_wait(own), 0);
        assertEq(_vf().settingsVersion(own), 2);
    }

    function test_theFirstRiskLevel_appliesAtOnce_once() public {
        _level(1);
        assertEq(_risk().getEffectiveRiskTier(own), 1);
        assertEq(_vf().settingsVersion(own), 1);
        _level(2);
        assertEq(_risk().getEffectiveRiskTier(own), 1, "the second waits");
        assertEq(_vf().settingsVersion(own), 1);
        vm.warp(vm.getBlockTimestamp() + RISK_WAIT);
        assertEq(_risk().getEffectiveRiskTier(own), 2);
        assertEq(_vf().settingsVersion(own), 2);
        // Lower at once: the version never falls.
        _level(0);
        assertEq(_risk().getEffectiveRiskTier(own), 0);
        assertEq(_vf().settingsVersion(own), 2);
    }

    /// The three are apart: one taken leaves the other two.
    function test_eachChoiceIsItsOwn() public {
        _threshold(10_000e18);
        _trust(own);
        _level(1);
        _assertThreshold(10_000e18);
        assertEq(_wait(own), 0);
        assertEq(_risk().getEffectiveRiskTier(own), 1);
        assertEq(_vf().settingsVersion(own), 3);
        assertEq(_vf().firstChoicesTaken(own), 1 | 8 | 16);
    }

    // ─── What ends "new", and what does not ──────────────────────────────

    function test_aDeposit_endsIt() public {
        vm.prank(own);
        _depo().depositToVault(K20, address(token), 0, 1 ether);
        _assertAllWait();
    }

    /// The vault emptied again is not new again.
    function test_anEmptiedVault_isNotNewAgain() public {
        vm.startPrank(own);
        _depo().depositToVault(K20, address(token), 0, 1 ether);
        vm.warp(vm.getBlockTimestamp() + 24 hours);
        _depo().withdrawFromVault(own, K20, address(token), 0, 1 ether, own, 1 ether);
        vm.stopPrank();
        assertEq(_vf().getTrackedHolding(own, address(token), 0), 0);
        _assertAllWait();
    }

    function test_anNftSent_endsIt() public {
        nft.mint(own, 7);
        vm.prank(own);
        nft.safeTransferFrom(own, address(lim), 7);
        _assertAllWait();
    }

    /// A position that a stranger sends ends it too.
    function test_aPositionReceived_endsIt() public {
        vm.prank(address(diamond));
        VaipakamNFTFacet(address(diamond)).mintNFT(own, 1, 0, 1, false, LibVaipakam.LoanPositionStatus.LoanInitiated);
        _assertAllWait();
    }

    /// Tokens someone just transfers in are recorded nowhere.
    function test_strayTokens_leaveItNew() public {
        vm.prank(user);
        token.transfer(address(lim), 5 ether);
        assertTrue(_vf().isNewVault(own));
        _threshold(5_000e18);
        _assertThreshold(5_000e18);
    }

    // ─── Who may choose, and when ────────────────────────────────────────

    /// A signature someone submits waits, and spends no choice.
    function test_aRelayedSignature_waits() public {
        uint64 expiry = uint64(vm.getBlockTimestamp() + 1 hours);
        bytes32 h = keccak256(abi.encode(VaultOwnLimits(VaultProtection(lim.PROTECTION()).OWN_LIMITS()).OWN_LIMIT_SET_TYPEHASH(), THRESHOLD, uint256(5_000e18), uint256(0), expiry));
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Vaipakam Vault"),
                keccak256("1"),
                block.chainid,
                address(lim)
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownPk, keccak256(abi.encodePacked("\x19\x01", domain, h)));
        vm.prank(user);
        lim.protect(abi.encodeCall(VaultOwnLimits.setOwnLimit, (
            THRESHOLD,
            5_000e18,
            VaultProtectionBase.Auth({key: own, expiry: expiry, sig: abi.encodePacked(r, s, v)})
        )));
        _assertThreshold(1_000e18);
        assertEq(_vf().settingsVersion(own), 0);
        _trust(own);
        assertEq(_wait(own), 0, "the other choices stand");
    }

    /// Never while the account is locked.
    function test_locked_choosesNothing() public {
        T.enable(address(diamond), own, 2 days);
        T.lock(address(diamond), own, own);
        vm.startPrank(own);
        vm.expectRevert(VaultProtectionBase.Locked.selector);
        lim.protect(abi.encodeCall(VaultOwnLimits.setOwnLimit, (THRESHOLD, 5_000e18, T.direct(own))));
        vm.expectRevert(VaultProtectionBase.Locked.selector);
        lim.protect(abi.encodeCall(VaultOwnLimits.trustAddress, (other, T.direct(own))));
        vm.stopPrank();
        (bool ok,) = _levelCall(1);
        assertTrue(!ok || _risk().getEffectiveRiskTier(own) == 0, "no level at once");
        assertEq(_vf().firstChoicesTaken(own), 0);
    }

    function _levelCall(uint8 level) internal returns (bool, bytes memory) {
        vm.prank(own);
        return address(diamond).call(abi.encodeCall(RiskAccessFacet.setVaultRiskTier, (level)));
    }

    /// Never in a pause.
    function test_paused_choosesNothing() public {
        AdminFacet(address(diamond)).pause();
        vm.startPrank(own);
        vm.expectRevert();
        lim.protect(abi.encodeCall(VaultOwnLimits.setOwnLimit, (THRESHOLD, 5_000e18, T.direct(own))));
        vm.expectRevert();
        lim.protect(abi.encodeCall(VaultOwnLimits.trustAddress, (other, T.direct(own))));
        vm.stopPrank();
        (bool ok,) = _levelCall(1);
        assertTrue(!ok || _risk().getEffectiveRiskTier(own) == 0, "no level at once");
        assertEq(_vf().firstChoicesTaken(own), 0);
    }

    // ─── The settings version (VLT-752) ──────────────────────────────────

    /// A deposit prepared before a loosening applied is refused; naming the
    /// version shown lets it in; a stale or invented one does not.
    /// @custom:spec VLT-752 functional
    function test_aDeposit_namesTheVersion() public {
        _threshold(5_000e18);
        uint256 wallet = token.balanceOf(own);
        vm.prank(own);
        vm.expectRevert(_changed(0, 1));
        _depo().depositToVault(K20, address(token), 0, 10 ether);
        assertEq(token.balanceOf(own), wallet, "nothing moved");

        V.sendNaming(address(diamond), own, 1, _depositData(10 ether));
        assertEq(_vf().getTrackedHolding(own, address(token), 0), 10 ether);

        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](2);
        calls[0].callData = abi.encodeCall(VaultFactoryFacet.nameSettingsVersion, (own, 2));
        calls[1].callData = _depositData(10 ether);
        vm.prank(own);
        vm.expectRevert();
        MulticallFacet(address(diamond)).multicall(calls);
        assertEq(_vf().getTrackedHolding(own, address(token), 0), 10 ether);

        // Its own only.
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.NotAccountManager.selector, own, user));
        _vf().nameSettingsVersion(own, 1);
    }

    /// A loosening that waits leaves the version unchanged until it applies,
    /// and a withdrawal is refused by neither.
    function test_aWaitingLoosening_movesItWhenItApplies() public {
        vm.prank(own);
        _depo().depositToVault(K20, address(token), 0, 10 ether);
        _threshold(5_000e18);
        vm.prank(own);
        _depo().depositToVault(K20, address(token), 0, 10 ether);
        vm.warp(vm.getBlockTimestamp() + 24 hours);
        vm.startPrank(own);
        vm.expectRevert(_changed(0, 1));
        _depo().depositToVault(K20, address(token), 0, 10 ether);
        _depo().withdrawFromVault(own, K20, address(token), 0, 20 ether, own, 20 ether);
        vm.stopPrank();
        assertEq(_vf().getTrackedHolding(own, address(token), 0), 0, "a withdrawal names none");
    }

    /// Tightening gives no new version, and neither does a change of a
    /// loosening that never applied.
    function test_onlyWhatAppliedCounts() public {
        vm.prank(own);
        _depo().depositToVault(K20, address(token), 0, 10 ether);
        _threshold(5_000e18);
        _level(1);
        _threshold(500e18);
        _level(0);
        vm.warp(vm.getBlockTimestamp() + 30 days);
        assertEq(_vf().settingsVersion(own), 0, "both were withdrawn");
        _assertThreshold(500e18);
    }

    /// Adding money that is already in the vault to its record is a step of
    /// the owner's like any other.
    function test_adoption_namesTheVersion() public {
        _threshold(5_000e18);
        vm.prank(user);
        token.transfer(address(lim), 5 ether);
        vm.prank(own);
        vm.expectRevert(_changed(0, 1));
        _depo().adoptUntracked(own, K20, address(token), 0, 5 ether, user, type(uint256).max, "");
    }

    /// An NFT's send names it in its data.
    function test_anNftSend_namesTheVersion() public {
        _threshold(5_000e18);
        nft.mint(own, 7);
        vm.startPrank(own);
        vm.expectRevert(_changed(0, 1));
        nft.safeTransferFrom(own, address(lim), 7);
        vm.expectRevert(_changed(3, 1));
        nft.safeTransferFrom(own, address(lim), 7, abi.encode(bytes32(0), uint256(3)));
        vm.expectRevert(abi.encodeWithSelector(VaultNftArrival.NftSendDataUnknown.selector, 64));
        nft.safeTransferFrom(own, address(lim), 7, abi.encode(bytes32(0), type(uint256).max));
        nft.safeTransferFrom(own, address(lim), 7, abi.encode(bytes32(0), uint256(1)));
        vm.stopPrank();
        assertEq(_vf().getTrackedHolding(own, address(nft), 7), 1);
    }

    /// A send may name a commitment and the version.
    function test_anNftSend_namesBoth() public {
        _threshold(5_000e18);
        nft.mint(own, 7);
        bytes32 h = keccak256("commitment");
        vm.prank(own);
        nft.safeTransferFrom(own, address(lim), 7, abi.encode(h, uint256(1)));
        (uint256 id, uint256 amount, bool counts) = VaultNftArrival(address(lim)).nftSendOf(h, address(nft));
        assertEq(id, 7);
        assertEq(amount, 1);
        assertTrue(counts);
    }

    /// A protected account: a shorter delay, a signer added, a signer removed
    /// and protection off each give a new version.
    function test_protectionChanges_giveANewVersion() public {
        T.enable(address(diamond), own, 4 days);
        assertEq(_vf().settingsVersion(own), 0, "protection on tightens");
        T.addSigner(address(diamond), own, own, other, 4 days);
        assertEq(_vf().settingsVersion(own), 1, "a signer added");
        T.call(address(diamond), own, own, abi.encodeCall(VaultProtection.setDelay, (3 days, T.direct(own))));
        vm.warp(vm.getBlockTimestamp() + 4 days);
        T.applySettings(address(diamond), own);
        assertEq(_vf().settingsVersion(own), 2, "a shorter delay");
        T.requestDisable(address(diamond), own, own);
        vm.warp(vm.getBlockTimestamp() + 4 days);
        T.applySettings(address(diamond), own);
        assertGt(_vf().settingsVersion(own), 2, "protection off");
    }
}
