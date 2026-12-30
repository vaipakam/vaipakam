// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestSettingsVersion} from "./helpers/LibTestSettingsVersion.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibVaultWithdraw} from "../src/libraries/LibVaultWithdraw.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {WalletPassRunner, LibTestWalletPass} from "./helpers/LibTestWalletPass.sol";
import {LibWalletPayAuth} from "../src/libraries/LibWalletPayAuth.sol";
import {LibTestOutflowLimit} from "./helpers/LibTestOutflowLimit.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {OutflowReason} from "../src/vault/VaultOutflowTypes.sol";
import {OutflowLimitViewFacet} from "../src/facets/OutflowLimitViewFacet.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultBeacon} from "../src/VaultBeacon.sol";
import {VaultProtectionReads} from "../src/vault/VaultProtectionReads.sol";
import {VaultReplacement} from "../src/vault/VaultReplacement.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {VaultProtection} from "../src/vault/VaultProtection.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaultProtectionBase} from "../src/vault/VaultProtectionBase.sol";
import {VaultNftArrival} from "../src/vault/VaultNftArrival.sol";
import {VaultRecovery} from "../src/vault/VaultRecovery.sol";
import {VaultLimit} from "../src/vault/VaultLimit.sol";
import {VaultOwnLimits} from "../src/vault/VaultOwnLimits.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultOutflowTypes} from "../src/vault/VaultOutflowTypes.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {RecoveryClawbackFacet} from "../src/facets/RecoveryClawbackFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {PositionWorthFacet} from "../src/facets/PositionWorthFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {PositionNFT} from "../src/PositionNFT.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {MockRentableNFT721} from "./mocks/MockRentableNFT721.sol";
import {ERC1155Mock} from "./mocks/ERC1155Mock.sol";
import {LibTestProtection as P} from "./helpers/LibTestProtection.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {VaultPayoutFacet} from "../src/facets/VaultPayoutFacet.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";

/**
 * @title  RecoveryClawbackTest
 * @notice #3246 part 2 — the recovery address and the clawback
 *         (`docs/DesignsAndPlans/RecoveryAddressClawbackDesign.md`):
 *         - the address proves control, waits twice the delay the first time
 *           and 30 days on a change, and a lock drops a pending change;
 *         - protected mode needs one; it is cleared only while protected mode
 *           is off;
 *         - the owner or a signer claws the account back; the free balance
 *           moves to the address in force, nobody names the recipient;
 *         - the recovered state never clears (no unlock, no switch-off, the
 *           positions stay put);
 *         - a later payout is swept on by anyone, and a protected recovery
 *           address is paid into its own vault (and swept on again if it is
 *           recovered too).
 */
contract RecoveryClawbackTest is SetupTest {
    uint32 internal constant DELAY = 3 days;
    uint256 internal constant OWNER_KEY = 0xA11CE;
    uint256 internal constant REC_KEY = 0xBEEF;
    uint256 internal constant REC2_KEY = 0xCAFE;
    uint8 internal constant K20 = uint8(LibVaipakam.AssetType.ERC20);

    address internal acct;
    address internal rec;
    address internal signerA = makeAddr("signerA");
    address internal stranger = makeAddr("stranger");
    ERC20Mock internal tok;
    VaipakamVaultImplementation internal vault;

    function setUp() public {
        setupHelper();
        acct = vm.addr(OWNER_KEY);
        rec = vm.addr(REC_KEY);
        tok = ERC20Mock(mockERC20);
        tok.mint(acct, 1_000 ether);
        tok.mint(stranger, 1_000 ether);
        vm.prank(acct);
        tok.approve(address(diamond), type(uint256).max);
        vm.prank(stranger);
        tok.approve(address(diamond), type(uint256).max);
        vault = P.vaultOf(address(diamond), acct);
    }

    // ─── Helpers ────────────────────────────────────────────────────────

    function _depo() internal view returns (VaultDepositoryFacet) {
        return VaultDepositoryFacet(address(diamond));
    }

    function _claw() internal view returns (RecoveryClawbackFacet) {
        return RecoveryClawbackFacet(address(diamond));
    }

    function _assets() internal view returns (VaultOutflowTypes.ClawbackAsset[] memory a) {
        a = new VaultOutflowTypes.ClawbackAsset[](1);
        a[0] = VaultOutflowTypes.ClawbackAsset({
            kind: VaultOutflowTypes.AssetKind.ERC20, asset: address(tok), tokenId: 0
        });
    }

    function _deposit(address who, uint256 amount) internal {
        LibTestSettingsVersion.deposit(address(diamond), who, K20, address(tok), 0, amount);
    }

    /// @dev `rec` set and in force, then protected mode on.
    function _protectWithRec() internal {
        P.requestRecovery(address(diamond), acct, acct, REC_KEY);
        vm.warp(block.timestamp + 2 * 2 days);
        P.enable(address(diamond), acct, DELAY);
    }

    function _clawback(address key) internal {
        address named = P.namedRecovery(vault);
        vm.prank(key);
        vault.protect(abi.encodeCall(VaultRecovery.clawback, (named, _assets(), P.direct(key))));
    }

    function _clear(address named) internal {
        vm.prank(acct);
        vault.protect(abi.encodeCall(VaultRecovery.clearRecoveryAddress, (named, P.direct(acct))));
    }

    function _recovery() internal view returns (address inForce, address pending, bool recovered) {
        (inForce, pending,, recovered,) = vault.protectionRecovery();
    }

    function _expectProtectRevert(address key, bytes memory data, bytes memory err) internal {
        vm.prank(key);
        vm.expectRevert(err);
        vault.protect(data);
    }

    // ─── 1. The address: proof, identity, the first wait ───────────────

    function test_protectedModeNeedsARecoveryAddress() public {
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultProtection.enable, (DELAY, P.direct(acct))),
            abi.encodeWithSelector(VaultProtectionBase.RecoveryRequired.selector)
        );
    }

    function test_theAddressMustProveControl() public {
        // A proof from another key is refused.
        VaultProtectionBase.Auth memory proof = P.direct(stranger);
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultRecovery.requestRecoveryAddress, (rec, P.direct(acct), proof)),
            abi.encodeWithSelector(VaultProtectionBase.BadRecovery.selector, rec)
        );
        // Naming the address without its signature or call is refused.
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultRecovery.requestRecoveryAddress, (rec, P.direct(acct), P.direct(rec))),
            abi.encodeWithSelector(VaultProtectionBase.BadSignature.selector, rec)
        );
    }

    function test_theAccountItsVaultAndTheDiamondAreNeverTheAddress() public {
        address[3] memory bad = [acct, address(vault), address(diamond)];
        for (uint256 i; i < bad.length; ++i) {
            _expectProtectRevert(
                acct,
                abi.encodeCall(VaultRecovery.requestRecoveryAddress, (bad[i], P.direct(acct), P.direct(bad[i]))),
                abi.encodeWithSelector(VaultProtectionBase.BadRecovery.selector, bad[i])
            );
        }
    }

    function test_aFirstSettingWaitsTwiceTheMinimumDelay() public {
        P.requestRecovery(address(diamond), acct, acct, REC_KEY);
        (address inForce, address pending,) = _recovery();
        assertEq(inForce, address(0), "not yet in force");
        assertEq(pending, rec, "pending");
        vm.warp(block.timestamp + 2 * 2 days);
        (inForce, pending,) = _recovery();
        assertEq(inForce, rec, "in force after twice the minimum delay");
        assertEq(pending, address(0));
    }

    // ─── 2. A change waits 30 days; the current one stays in force ─────

    function test_aChangeWaitsThirtyDays_theCurrentStaysInForce() public {
        _protectWithRec();
        address rec2 = vm.addr(REC2_KEY);
        P.requestRecovery(address(diamond), acct, acct, REC2_KEY);
        vm.warp(block.timestamp + 29 days);
        (address inForce, address pending,) = _recovery();
        assertEq(inForce, rec, "the current address stays in force");
        assertEq(pending, rec2);
        vm.warp(block.timestamp + 1 days);
        (inForce,,) = _recovery();
        assertEq(inForce, rec2, "the change after 30 days");
    }

    // ─── 3. A lock drops a pending change; a signer cancels one ────────

    function test_aLockDropsAPendingChange() public {
        _protectWithRec();
        P.requestRecovery(address(diamond), acct, acct, REC2_KEY);
        P.lock(address(diamond), acct, acct);
        vm.warp(block.timestamp + 31 days);
        (address inForce, address pending,) = _recovery();
        assertEq(inForce, rec, "the lock dropped the change");
        assertEq(pending, address(0));
    }

    function test_aSignerCancelsAPendingChange() public {
        _protectWithRec();
        P.addSigner(address(diamond), acct, acct, signerA, DELAY);
        P.requestRecovery(address(diamond), acct, acct, REC2_KEY);
        vm.prank(signerA);
        vault.protect(abi.encodeCall(VaultRecovery.cancelRecoveryAddress, (P.direct(signerA))));
        vm.warp(block.timestamp + 31 days);
        (address inForce,,) = _recovery();
        assertEq(inForce, rec, "cancelled");
    }

    function test_aSignerNeedsTheAddressInForce_andIsNeverIt() public {
        P.requestRecovery(address(diamond), acct, acct, REC_KEY);
        P.enable(address(diamond), acct, DELAY); // the address is pending only
        // The recovery address is never a signer.
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultProtection.signerChange, (uint8(1), rec, P.direct(acct))),
            abi.encodeWithSelector(VaultProtectionBase.BadNominee.selector, rec)
        );
        // A signer may be requested and accepted, but not finalized while the
        // address is still waiting.
        vm.prank(acct);
        vault.protect(abi.encodeCall(VaultProtection.signerChange, (uint8(1), signerA, P.direct(acct))));
        vm.prank(signerA);
        vault.protect(abi.encodeCall(VaultProtection.signerChange, (uint8(2), signerA, P.direct(signerA))));
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.RecoveryRequired.selector));
        P.applySigner(address(diamond), acct, signerA);
        // Once it is in force, the same signer finalizes.
        vm.warp(block.timestamp + 1 days);
        P.applySigner(address(diamond), acct, signerA);
    }

    // ─── 4. Clearing it: only while protected mode is off ───────────────

    function test_clearingIsRefusedWhileProtected() public {
        _protectWithRec();
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultRecovery.clearRecoveryAddress, (P.namedRecovery(vault), P.direct(acct))),
            abi.encodeWithSelector(VaultProtectionBase.RecoveryInUse.selector)
        );
    }

    function test_clearingWhileOffWorks() public {
        P.requestRecovery(address(diamond), acct, acct, REC_KEY);
        _clear(P.namedRecovery(vault));
        (address inForce, address pending,) = _recovery();
        assertEq(inForce, address(0));
        assertEq(pending, address(0));
    }

    // ─── 5. The clawback ────────────────────────────────────────────────

    function test_theOwnerClawsBack_theFreeBalanceMovesToTheAddress() public {
        _protectWithRec();
        _deposit(acct, 100 ether);
        _clawback(acct);
        assertEq(tok.balanceOf(rec), 100 ether, "all of it at the recovery address");
        assertEq(tok.balanceOf(address(vault)), 0);
        (, bool locked,,,) = vault.protectionCore();
        (,, bool recovered) = _recovery();
        assertTrue(locked, "locked");
        assertTrue(recovered, "recovered");
    }

    /// PLT-060: a clawback would pay a flagged recovery address, so it is
    ///         refused naming that address, and nothing changed: the free
    ///         balance stays in the vault and the account is neither locked
    ///         nor recovered.
    /// @custom:spec PLT-060 functional flagged-recovery-address
    function test_PLT060_flaggedRecoveryAddress_clawbackRefused_nothingChanged() public {
        _protectWithRec();
        _deposit(acct, 100 ether);
        MockSanctionsList m = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(rec, true);

        bytes memory data = abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(acct)));
        _expectProtectRevert(acct, data, abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, rec));

        assertEq(tok.balanceOf(rec), 0, "nothing reached the flagged address");
        assertEq(tok.balanceOf(address(vault)), 100 ether, "the balance stays in the vault");
        (,, bool recovered) = _recovery();
        assertFalse(recovered, "the account is not recovered");
    }

    /// A clawback and a clear run only on the address their sender names: a
    /// change that came into force since is refused, by call and by signature.
    function test_aTriggerNamesTheAddressItAgreedTo() public {
        _protectWithRec();
        _deposit(acct, 100 ether);
        P.requestRecovery(address(diamond), acct, acct, REC2_KEY);
        address next = vm.addr(REC2_KEY);
        bytes memory old = abi.encodeCall(VaultRecovery.clawback, (rec, _assets(), P.direct(acct)));
        bytes memory other = abi.encodeCall(VaultRecovery.clawback, (next, _assets(), P.direct(acct)));
        // Before the change is in force, only the address in force is paid.
        _expectProtectRevert(
            acct, other, abi.encodeWithSelector(VaultProtectionBase.RecoveryAddressDiffers.selector, next, rec)
        );
        vm.warp(block.timestamp + 30 days);
        _expectProtectRevert(
            acct, old, abi.encodeWithSelector(VaultProtectionBase.RecoveryAddressDiffers.selector, rec, next)
        );
        assertEq(tok.balanceOf(address(vault)), 100 ether, "nothing moved");
        vm.prank(acct);
        vault.protect(other);
        assertEq(tok.balanceOf(next), 100 ether, "the address named and in force");
        assertEq(tok.balanceOf(rec), 0, "never the one before");
        (uint256 total,,,) = abi.decode(
            vault.limit(abi.encodeCall(VaultLimit.limitWindow, ())), (uint256, uint256, uint256, uint256)
        );
        assertEq(total, 0, "a clawback takes nothing from the withdrawal limit");
    }

    /// @dev The same for a clear, once protected mode is off.
    function test_aClearNamesTheAddressItClears() public {
        P.requestRecovery(address(diamond), acct, acct, REC_KEY);
        vm.warp(block.timestamp + 2 * 2 days);
        P.requestRecovery(address(diamond), acct, acct, REC2_KEY);
        address next = vm.addr(REC2_KEY);
        vm.warp(block.timestamp + 30 days);
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultRecovery.clearRecoveryAddress, (rec, P.direct(acct))),
            abi.encodeWithSelector(VaultProtectionBase.RecoveryAddressDiffers.selector, rec, next)
        );
        _clear(next);
        (address inForce,,) = _recovery();
        assertEq(inForce, address(0), "cleared");
    }

    function test_aSignerClawsBackUnderAThiefsLock() public {
        _protectWithRec();
        P.addSigner(address(diamond), acct, acct, signerA, DELAY);
        _deposit(acct, 50 ether);
        P.lock(address(diamond), acct, acct); // the thief, holding the owner key
        _clawback(signerA);
        assertEq(tok.balanceOf(rec), 50 ether);
    }

    function test_aClawbackNeedsTheAddressInForce() public {
        P.requestRecovery(address(diamond), acct, acct, REC_KEY);
        P.enable(address(diamond), acct, DELAY);
        (,, uint64 pendingAt,,) = vault.protectionRecovery();
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(acct))),
            abi.encodeWithSelector(VaultProtectionBase.NoRecoveryInForce.selector, pendingAt)
        );
        // From the time it names, the same clawback runs.
        _deposit(acct, 10 ether);
        vm.warp(pendingAt);
        _clawback(acct);
        assertEq(tok.balanceOf(rec), 10 ether);
    }

    function test_onlyTheOwnerOrASignerTriggers() public {
        _protectWithRec();
        _expectProtectRevert(
            stranger,
            abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(stranger))),
            abi.encodeWithSelector(VaultProtectionBase.NotOwnerOrSigner.selector, stranger)
        );
        _expectProtectRevert(
            rec,
            abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(rec))),
            abi.encodeWithSelector(VaultProtectionBase.NotOwnerOrSigner.selector, rec)
        );
    }

    function test_onlyTheVaultAppliesAClawback() public {
        _protectWithRec();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(RecoveryClawbackFacet.NotAccountVault.selector, acct, stranger));
        _claw().applyClawback(acct, acct, 0, _assets());
    }

    // ─── 6. The recovered state never clears ───────────────────────────

    /// What waited for the vault's version pin ends with a clawback too, also
    /// where the platform's own void did nothing: it reads as none, and
    /// applying it changes nothing.
    /// @custom:spec VLT-233 extra
    function test_aClawbackEndsAWaitingPinAndShorterPinDelay() public {
        _protectWithRec();
        VaultBeacon beacon = VaultBeacon(VaultFactoryFacet(address(diamond)).getVaultBeacon());
        address v = address(vault);
        uint256 d = beacon.pinDelay(v);
        uint64 exp = type(uint64).max;
        (uint8 sv, bytes32 r, bytes32 s) = vm.sign(OWNER_KEY, beacon.pinChangeDigest(v, 1, exp));
        vm.prank(acct);
        _depo().pinVaultVersion(acct, 1, exp, abi.encodePacked(r, s, sv));
        (sv, r, s) = vm.sign(OWNER_KEY, beacon.pinDelayDigest(v, d - 1, exp));
        beacon.setPinDelay(v, d - 1, exp, abi.encodePacked(r, s, sv));
        vm.mockCall(address(beacon), abi.encodeWithSelector(VaultBeacon.voidPending.selector, v), "");
        _clawback(acct);
        (, uint256 pinAt) = beacon.pendingPinOf(v);
        (, uint256 delayAt) = beacon.pendingPinDelayOf(v);
        assertEq(pinAt, 0);
        assertEq(delayAt, 0);
        vm.warp(vm.getBlockTimestamp() + d);
        vm.expectEmit(true, true, true, true, address(beacon));
        emit VaultBeacon.VaultPinCancelled(v, 1, address(beacon));
        beacon.executePin(v);
        vm.expectEmit(true, true, true, true, address(beacon));
        emit VaultBeacon.VaultPinDelayLowerCancelled(v, d - 1, address(beacon));
        beacon.executePinDelay(v);
        assertEq(beacon.pinnedVersion(v), 0);
        assertEq(beacon.pinDelay(v), d);
    }

    function test_aRecoveredAccountNeverUnlocksOrSwitchesOff() public {
        _protectWithRec();
        _clawback(acct);
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultProtection.requestUnlock, (P.direct(acct))),
            abi.encodeWithSelector(VaultProtectionBase.RecoveredAccount.selector)
        );
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultProtection.requestDisable, (P.direct(acct))),
            abi.encodeWithSelector(VaultProtectionBase.RecoveredAccount.selector)
        );
    }

    function test_aRecoveredAccountsPositionsCannotLeave() public {
        _protectWithRec();
        vm.prank(address(diamond));
        VaipakamNFTFacet(address(diamond)).mintNFT(acct, 901, 901, 0, true, LibVaipakam.LoanPositionStatus.OfferCreated);
        _clawback(acct);
        PositionNFT core = LibTestPositionNFT.core(address(diamond));
        // Test 11: neither the token contract nor the vault takes an unlock
        // of a recovered account's tokens.
        vm.prank(acct);
        core.lock();
        vm.prank(acct);
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.HolderVaultDecides.selector, acct));
        core.requestUnlock();
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultReplacement.requestPositionUnlock, (P.direct(acct))),
            abi.encodeWithSelector(VaultProtectionBase.RecoveredAccount.selector)
        );
        // With that lock out of the way, the move is still refused.
        vm.prank(address(vault));
        core.unlockByVault(acct);
        assertFalse(core.isLocked(acct), "the core's holder lock is lifted");
        // The worth read states the gate's refusal from the gate's own rule
        // (LibPositionMoveVerdict), for a move to any wallet.
        PositionWorthFacet.PositionWorth memory w = PositionWorthFacet(address(diamond)).positionWorth(901);
        bytes memory refusal =
            abi.encodeWithSelector(VaipakamNFTFacet.TransferFromRecoveredAccount.selector, acct, address(0));
        bool stated;
        for (uint256 i; i < w.blocks.length; ++i) {
            if (keccak256(w.blocks[i]) == keccak256(refusal)) stated = true;
        }
        assertTrue(stated, "the worth read states the recovered account's block");
        // The vault's own answer holds them first, and the platform's rule
        // refuses the move by itself too.
        vm.prank(acct);
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.HolderHeldByVault.selector, acct));
        core.transferFrom(acct, stranger, 901);
        vm.prank(address(core));
        vm.expectRevert(abi.encodeWithSelector(VaipakamNFTFacet.TransferFromRecoveredAccount.selector, acct, stranger));
        VaipakamNFTFacet(address(diamond)).checkPositionTransfer(acct, acct, stranger, 901);
    }

    /// On a recovered account the recovery address in force cancels a waiting
    /// change of itself, in a pause too; on any other account it may not.
    /// @custom:spec VLT-602 extra
    function test_theRecoveryAddressCancelsAChangeOnARecoveredAccountOnly() public {
        _protectWithRec();
        bytes memory cancel = abi.encodeCall(VaultRecovery.cancelRecoveryAddress, (P.direct(rec)));
        P.requestRecovery(address(diamond), acct, acct, REC2_KEY);
        _expectProtectRevert(rec, cancel, abi.encodeWithSelector(VaultProtectionBase.NotOwnerOrSigner.selector, rec));
        _clawback(acct); // ends the waiting change
        (, address pending,) = _recovery();
        assertEq(pending, address(0));
        P.requestRecovery(address(diamond), acct, acct, REC2_KEY);
        vm.warp(block.timestamp + 30 days - 1);
        AdminFacet(address(diamond)).pause();
        address waiting = vm.addr(REC2_KEY);
        _expectProtectRevert(
            waiting,
            abi.encodeCall(VaultRecovery.cancelRecoveryAddress, (P.direct(waiting))),
            abi.encodeWithSelector(VaultProtectionBase.NotOwnerOrSigner.selector, waiting)
        );
        vm.prank(rec);
        vault.protect(cancel);
        vm.warp(block.timestamp + 31 days);
        (address inForce, address left,) = _recovery();
        assertEq(inForce, rec, "still the address in force");
        assertEq(left, address(0));
    }

    // ─── 7. The sweep ───────────────────────────────────────────────────

    function test_aLaterPayoutIsSweptOnByAnyone() public {
        _protectWithRec();
        _clawback(acct);
        // Something reaches the account after its clawback.
        _deposit(acct, 30 ether);
        vm.prank(stranger);
        _claw().sweepRecovered(acct, _assets());
        assertEq(tok.balanceOf(rec), 30 ether, "swept to the recovery address");
        // Nothing left: a second sweep is refused.
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(RecoveryClawbackFacet.NothingToSweep.selector, acct));
        _claw().sweepRecovered(acct, _assets());
    }

    /// @notice A token that does not answer is told apart from one with
    ///         nothing free: the read says its amount isn't known, a sweep
    ///         names it and moves the other assets, and once it answers again
    ///         its own balance follows.
    function test_anAssetThatDoesNotAnswer_isNamed_andTheOthersMove() public {
        ERC20Mock mute = new ERC20Mock("Mute", "MUTE", 18);
        ERC20Mock none = new ERC20Mock("None", "NONE", 18);
        mute.mint(acct, 5 ether);
        vm.prank(acct);
        mute.approve(address(diamond), type(uint256).max);
        _protectWithRec();
        _clawback(acct);
        _deposit(acct, 30 ether);
        LibTestSettingsVersion.deposit(address(diamond), acct, K20, address(mute), 0, 5 ether);

        VaultOutflowTypes.ClawbackAsset[] memory a = new VaultOutflowTypes.ClawbackAsset[](3);
        a[0] = VaultOutflowTypes.ClawbackAsset(VaultOutflowTypes.AssetKind.ERC20, address(mute), 0);
        a[1] = VaultOutflowTypes.ClawbackAsset(VaultOutflowTypes.AssetKind.ERC20, address(tok), 0);
        a[2] = VaultOutflowTypes.ClawbackAsset(VaultOutflowTypes.AssetKind.ERC20, address(none), 0);
        bytes memory read = abi.encodeCall(mute.balanceOf, (address(vault)));
        vm.mockCallRevert(address(mute), read, "");

        (uint256[] memory amounts,, bool recovered, bool[] memory known) = _claw().recoveryMovable(acct, a);
        assertTrue(recovered);
        assertFalse(known[0], "not known");
        assertEq(amounts[0], 0, "and no figure for it");
        assertTrue(known[1]);
        assertEq(amounts[1], 30 ether, "the others stay");
        assertTrue(known[2], "nothing free is a known answer");
        assertEq(amounts[2], 0);

        vm.expectEmit(address(diamond));
        emit RecoveryClawbackFacet.RecoveryAssetUnread(acct, address(mute), K20, 0);
        vm.prank(stranger);
        _claw().sweepRecovered(acct, a);
        assertEq(tok.balanceOf(rec), 30 ether, "the token that answers moved");

        // It answers again: its own balance follows.
        vm.mockCall(address(mute), read, abi.encode(uint256(5 ether)));
        (amounts,,, known) = _claw().recoveryMovable(acct, a);
        assertTrue(known[0]);
        assertEq(amounts[0], 5 ether);
    }

    function test_aSweepOfAnAccountNotRecoveredIsRefused() public {
        _protectWithRec();
        _deposit(acct, 30 ether);
        vm.expectRevert(abi.encodeWithSelector(RecoveryClawbackFacet.AccountNotRecovered.selector, acct));
        _claw().sweepRecovered(acct, _assets());
    }

    // ─── 8. A protected recovery address (ruling 6) ─────────────────────

    function test_aProtectedRecoveryAddressIsPaidIntoItsVault_andSweptOnIfRecovered() public {
        _protectWithRec();
        // The recovery address is itself a protected account, with its own
        // recovery address.
        VaipakamVaultImplementation recVault = P.vaultOf(address(diamond), rec);
        P.enable(address(diamond), rec, DELAY);
        vm.warp(block.timestamp + 2 * 2 days); // its own address comes into force
        _deposit(acct, 40 ether);
        _clawback(acct);
        assertEq(tok.balanceOf(rec), 0, "never to its wallet");
        assertEq(tok.balanceOf(address(recVault)), 40 ether, "into its own vault");
        assertEq(_depo().withdrawableNow(rec, K20, address(tok), 0), 40 ether, "its own to take");

        // The receiving account is clawed back too: the amount moves on.
        address rec2 = P.recoveryOf(rec);
        vm.prank(rec);
        recVault.protect(abi.encodeCall(VaultRecovery.clawback, (rec2, _assets(), P.direct(rec))));
        assertEq(tok.balanceOf(rec2), 40 ether, "on to its recovery address");
    }

    // ─── 9. The split: VaultProtection forwards only VaultRecovery's own ─

    function _ids(string memory name) internal view returns (bytes4[] memory out) {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory json = vm.readFile(string.concat("out/", name, ".sol/", name, ".json"));
        string[] memory sigs = vm.parseJsonKeys(json, ".methodIdentifiers");
        out = new bytes4[](sigs.length);
        for (uint256 i; i < sigs.length; ++i) {
            out[i] = bytes4(keccak256(bytes(sigs[i])));
        }
    }

    function _has(bytes4[] memory set, bytes4 sel) internal pure returns (bool) {
        for (uint256 i; i < set.length; ++i) {
            if (set[i] == sel) return true;
        }
        return false;
    }

    /// @dev Each function of `name` that the shared base does not carry and
    ///      that is no constant's getter (a constant is written in capitals)
    ///      is in `forwarded`, and neither VaultProtection nor the vault
    ///      carries it.
    function _checkForwarded(string memory name, bytes4[] memory forwarded) internal view {
        bytes4[] memory base = _ids("VaultProtectionBase");
        bytes4[] memory prot = _ids("VaultProtection");
        bytes4[] memory vlt = _ids("VaipakamVaultImplementation");
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory json = vm.readFile(string.concat("out/", name, ".sol/", name, ".json"));
        string[] memory sigs = vm.parseJsonKeys(json, ".methodIdentifiers");
        uint256 own;
        for (uint256 i; i < sigs.length; ++i) {
            bytes4 sel = bytes4(keccak256(bytes(sigs[i])));
            if (_has(base, sel)) continue; // shared code, the same in both
            assertFalse(_has(prot, sel), string.concat(sigs[i], " collides with VaultProtection"));
            bytes1 first = bytes(sigs[i])[0];
            if (first >= "A" && first <= "Z") continue;
            // VaultProtection's own step: it runs it, no caller does
            // (VaultWaitingChangesTest `test_noCallerRunsTheStepOfItsOwn`).
            if (sel == VaultReplacement.endLapsedChanges.selector) continue;
            ++own;
            assertTrue(_has(forwarded, sel), string.concat(sigs[i], " is not forwarded"));
            assertFalse(_has(vlt, sel), string.concat(sigs[i], " collides with the vault"));
        }
        assertEq(own, forwarded.length, "exactly the forwarded endpoints");
    }

    /// The endpoints of the two code contracts behind VaultProtection are
    /// exactly the ones its fallback forwards.
    function test_theForwardedSelectorsAreExact_andCollideWithNothing() public view {
        bytes4[] memory rec_ = new bytes4[](10);
        rec_[0] = VaultRecovery.requestRecoveryAddress.selector;
        rec_[1] = VaultRecovery.cancelRecoveryAddress.selector;
        rec_[2] = VaultRecovery.clearRecoveryAddress.selector;
        rec_[3] = VaultRecovery.settleRecoveryAddress.selector;
        rec_[4] = VaultRecovery.clawback.selector;
        rec_[5] = VaultRecovery.setRecoveryClaim.selector;
        rec_[6] = VaultRecovery.cancelRecoveryClaimSetting.selector;
        rec_[7] = VaultRecovery.requestRecoveryClaim.selector;
        rec_[8] = VaultRecovery.cancelRecoveryClaim.selector;
        rec_[9] = VaultRecovery.runRecoveryClaim.selector;
        _checkForwarded("VaultRecovery", rec_);
        bytes4[] memory rep = new bytes4[](7);
        rep[0] = VaultReplacement.replacement.selector;
        rep[1] = VaultReplacement.completeReplacement.selector;
        rep[2] = VaultReplacement.setReplacementDelay.selector;
        rep[3] = VaultReplacement.replacementDelayState.selector;
        rep[4] = VaultReplacement.requestPositionMove.selector;
        rep[5] = VaultReplacement.cancelPositionMove.selector;
        rep[6] = VaultReplacement.requestPositionUnlock.selector;
        _checkForwarded("VaultReplacement", rep);
    }

    /// The vault's read code answers the vault's fallback; none of its reads
    /// is carried by the vault or by the protection code.
    function test_theReadsCollideWithNothing() public view {
        bytes4[] memory reads = _ids("VaultProtectionReads");
        bytes4[] memory prot = _ids("VaultProtection");
        bytes4[] memory vlt = _ids("VaipakamVaultImplementation");
        assertGt(reads.length, 0);
        for (uint256 i; i < reads.length; ++i) {
            assertFalse(_has(prot, reads[i]) || _has(vlt, reads[i]), "a read collides");
        }
    }

    /// Any other selector reaching the fallback is refused by name.
    function test_theFallbackRefusesAnUnknownSelectorByName() public {
        bytes4 unknown = bytes4(keccak256("notAProtectionCall()"));
        _expectProtectRevert(
            acct,
            abi.encodeWithSelector(unknown),
            abi.encodeWithSelector(VaultProtection.UnknownProtectionSelector.selector, unknown)
        );
    }

    /// Called on their own code, not inside a vault, both refuse and change
    /// nothing: the fallback, and VaultRecovery's endpoints directly.
    function test_theCodeContractsRefuseADirectCall() public {
        VaultProtection code = VaultProtection(vault.PROTECTION());
        VaultRecovery recCode = VaultRecovery(code.RECOVERY());
        vm.prank(acct);
        vm.expectRevert(VaultProtectionBase.NotDelegateCall.selector);
        recCode.settleRecoveryAddress();
        vm.prank(acct);
        vm.expectRevert(VaultProtectionBase.NotDelegateCall.selector);
        recCode.clawback(rec, _assets(), P.direct(acct));
        // Through VaultProtection's own fallback, on its own storage.
        vm.prank(acct);
        vm.expectRevert(VaultProtectionBase.NotDelegateCall.selector);
        VaultRecovery(address(code)).settleRecoveryAddress();
    }
    // ─── VLT-623: a clawback asked by each kind of caller it does not name ─

    uint8 internal constant R_NOMINEE = 0;
    uint8 internal constant R_DESTINATION = 1;
    uint8 internal constant R_RECOVERY = 2;
    uint8 internal constant R_LOCK_KEEPER = 3;
    uint8 internal constant R_WAITING_OWNER = 4;
    uint8 internal constant R_FORMER_OWNER = 5;
    uint8 internal constant R_FORMER_SIGNER = 6;
    uint8 internal constant R_WAITING_DESTINATION = 7;
    uint8 internal constant R_FORMER_DESTINATION = 8;
    uint8 internal constant R_WAITING_RECOVERY = 9;
    uint8 internal constant R_FORMER_RECOVERY = 10;
    uint8 internal constant R_STRANGER = 11;

    address internal partyS2 = makeAddr("signerB");
    address internal partyDest = makeAddr("destination");
    address internal partyKeeper = makeAddr("lockKeeper");
    address internal partyNext = makeAddr("nextOwner");

    /// @dev Protected, `rec` in force, {signerA} a signer, 100 in the vault;
    ///      then `role` set up on `acct`'s account. Returns the wallet that
    ///      holds the role, the owner wallet on record and the recovery
    ///      address in force after the setup.
    function _withRole(uint8 role) internal returns (address who, address owner, address inForce) {
        _protectWithRec();
        P.addSigner(address(diamond), acct, acct, signerA, DELAY);
        _deposit(acct, 100 ether);
        owner = acct;
        if (role == R_NOMINEE) {
            P.call(address(diamond), acct, acct, abi.encodeCall(VaultProtection.signerChange, (uint8(1), partyS2, P.direct(acct))));
            P.call(address(diamond), acct, partyS2, abi.encodeCall(VaultProtection.signerChange, (uint8(2), partyS2, P.direct(partyS2))));
            who = partyS2;
        } else if (role == R_DESTINATION) {
            P.allow(address(diamond), acct, acct, partyDest, DELAY);
            who = partyDest;
        } else if (role == R_RECOVERY) {
            who = rec;
        } else if (role == R_LOCK_KEEPER) {
            vm.startPrank(acct);
            ProfileFacet(address(diamond)).setKeeperAccess(true);
            ProfileFacet(address(diamond)).approveKeeper(partyKeeper, LibVaipakam.KEEPER_ACTION_LOCK_VAULT);
            vm.stopPrank();
            who = partyKeeper;
        } else if (role == R_WAITING_OWNER) {
            P.propose(address(diamond), acct, acct, partyNext);
            who = partyNext;
        } else if (role == R_FORMER_OWNER) {
            P.propose(address(diamond), acct, acct, partyNext);
            vm.warp(block.timestamp + DELAY);
            P.completeReplacement(address(diamond), acct);
            who = acct;
            owner = partyNext;
        } else if (role == R_FORMER_SIGNER) {
            P.addSigner(address(diamond), acct, acct, partyS2, DELAY);
            P.call(address(diamond), acct, acct, abi.encodeCall(VaultProtection.signerChange, (uint8(3), partyS2, P.direct(acct))));
            vm.warp(block.timestamp + DELAY);
            P.applySigner(address(diamond), acct, partyS2);
            who = partyS2;
        } else if (role == R_WAITING_DESTINATION) {
            P.call(address(diamond), acct, acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (partyDest, P.direct(acct))));
            who = partyDest;
        } else if (role == R_FORMER_DESTINATION) {
            P.allow(address(diamond), acct, acct, partyDest, DELAY);
            P.removeAllowed(address(diamond), acct, acct, partyDest);
            who = partyDest;
        } else if (role == R_WAITING_RECOVERY) {
            P.requestRecovery(address(diamond), acct, acct, REC2_KEY);
            who = vm.addr(REC2_KEY);
        } else if (role == R_FORMER_RECOVERY) {
            P.requestRecovery(address(diamond), acct, acct, REC2_KEY);
            vm.warp(block.timestamp + 30 days);
            who = rec;
        } else {
            who = stranger;
        }
        (inForce,,) = _recovery();
    }

    /// @dev `role`'s wallet asks a clawback (on a locked account when
    ///      `locked`): refused as no trigger, nothing moves and nothing is
    ///      marked; then the owner on record asks in the same state and the
    ///      free balance reaches the recovery address in force.
    function _refusedClawback(uint8 role, bool locked) internal {
        (address who, address owner, address inForce) = _withRole(role);
        if (locked) P.lock(address(diamond), acct, owner);
        _expectProtectRevert(
            who,
            abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(who))),
            abi.encodeWithSelector(VaultProtectionBase.NotOwnerOrSigner.selector, who)
        );
        (,, bool recovered) = _recovery();
        assertFalse(recovered, "not recovered");
        assertEq(tok.balanceOf(address(vault)), 100 ether, "nothing moved");
        uint256 before = tok.balanceOf(inForce);
        _clawback(owner);
        assertEq(tok.balanceOf(inForce) - before, 100 ether, "the owner's clawback in the same state pays");
    }

    /// A replacement the signers propose survives the owner's lock
    /// (VLT-412, VLT-451): its waiting owner still cannot claw back.
    /// @custom:spec VLT-623 functional vault.locked.claw-back.waiting-owner
    function testVlt623_locked_WaitingOwnerRefused() public {
        _withRole(R_STRANGER);
        // A signers' replacement needs three signers; two of them agree.
        P.addSigner(address(diamond), acct, acct, partyS2, DELAY);
        P.addSigner(address(diamond), acct, acct, makeAddr("signerC"), DELAY);
        P.propose(address(diamond), acct, signerA, partyNext);
        P.approve(address(diamond), acct, partyS2, partyNext);
        P.lock(address(diamond), acct, acct);
        (, bool locked,,,) = vault.protectionCore();
        assertTrue(locked, "locked");
        _expectProtectRevert(
            partyNext,
            abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(partyNext))),
            abi.encodeWithSelector(VaultProtectionBase.NotOwnerOrSigner.selector, partyNext)
        );
        (,, bool recovered) = _recovery();
        assertFalse(recovered, "not recovered");
        assertEq(tok.balanceOf(address(vault)), 100 ether, "nothing moved");
        // The signers' proposal still waits: the refusal was not a lapse.
        vm.warp(block.timestamp + DELAY);
        P.completeReplacement(address(diamond), acct);
        (,,, address ownerNow,) = vault.protectionCore();
        assertEq(ownerNow, partyNext, "the waiting owner was the nominee in force");
    }

    /// A recovered account (the state Recovered, not Locked, glossary) may
    /// have a change of its recovery address waiting (VLT-605, VLT-630): the
    /// address waiting cannot claw back. Untagged until a Recovered row
    /// exists (owner card on VLT-622).
    function testVlt623_locked_WaitingRecoveryAddressOfARecoveredAccountRefused() public {
        _withRole(R_STRANGER);
        _clawback(acct);
        (,, bool recovered) = _recovery();
        assertTrue(recovered, "recovered");
        _deposit(acct, 100 ether);
        P.requestRecovery(address(diamond), acct, acct, REC2_KEY);
        address waiting = vm.addr(REC2_KEY);
        (, address pending,) = _recovery();
        assertEq(pending, waiting, "a change waits on the recovered account");
        _expectProtectRevert(
            waiting,
            abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(waiting))),
            abi.encodeWithSelector(VaultProtectionBase.NotOwnerOrSigner.selector, waiting)
        );
        assertEq(tok.balanceOf(address(vault)), 100 ether, "nothing moved");
        uint256 before = tok.balanceOf(rec);
        _clawback(acct);
        assertEq(tok.balanceOf(rec) - before, 100 ether, "the owner's clawback pays the address in force");
    }

    /// @custom:spec VLT-623 functional vault.open.claw-back.nominee
    function testVlt623_open_NomineeRefused() public {
        _refusedClawback(R_NOMINEE, false);
    }

    /// @custom:spec VLT-623 functional vault.open.claw-back.destination
    function testVlt623_open_DestinationRefused() public {
        _refusedClawback(R_DESTINATION, false);
    }

    /// @custom:spec VLT-623 functional vault.locked.claw-back.destination
    function testVlt623_locked_DestinationRefused() public {
        _refusedClawback(R_DESTINATION, true);
    }

    /// @custom:spec VLT-623 functional vault.open.claw-back.recovery-address
    function testVlt623_open_RecoveryAddressRefused() public {
        _refusedClawback(R_RECOVERY, false);
    }

    /// @custom:spec VLT-623 functional vault.locked.claw-back.recovery-address
    function testVlt623_locked_RecoveryAddressRefused() public {
        _refusedClawback(R_RECOVERY, true);
    }

    /// @custom:spec VLT-623 functional vault.open.claw-back.lock-keeper
    function testVlt623_open_LockKeeperRefused() public {
        _refusedClawback(R_LOCK_KEEPER, false);
    }

    /// @custom:spec VLT-623 functional vault.locked.claw-back.lock-keeper
    function testVlt623_locked_LockKeeperRefused() public {
        _refusedClawback(R_LOCK_KEEPER, true);
    }

    /// @custom:spec VLT-623 functional vault.open.claw-back.waiting-owner
    function testVlt623_open_WaitingOwnerRefused() public {
        _refusedClawback(R_WAITING_OWNER, false);
    }

    /// @custom:spec VLT-623 functional vault.open.claw-back.former-owner
    function testVlt623_open_FormerOwnerRefused() public {
        _refusedClawback(R_FORMER_OWNER, false);
    }

    /// @custom:spec VLT-623 functional vault.locked.claw-back.former-owner
    function testVlt623_locked_FormerOwnerRefused() public {
        _refusedClawback(R_FORMER_OWNER, true);
    }

    /// @custom:spec VLT-623 functional vault.open.claw-back.former-signer
    function testVlt623_open_FormerSignerRefused() public {
        _refusedClawback(R_FORMER_SIGNER, false);
    }

    /// @custom:spec VLT-623 functional vault.locked.claw-back.former-signer
    function testVlt623_locked_FormerSignerRefused() public {
        _refusedClawback(R_FORMER_SIGNER, true);
    }

    /// @custom:spec VLT-623 functional vault.open.claw-back.waiting-destination
    function testVlt623_open_WaitingDestinationRefused() public {
        _refusedClawback(R_WAITING_DESTINATION, false);
    }

    /// @custom:spec VLT-623 functional vault.open.claw-back.former-destination
    function testVlt623_open_FormerDestinationRefused() public {
        _refusedClawback(R_FORMER_DESTINATION, false);
    }

    /// @custom:spec VLT-623 functional vault.locked.claw-back.former-destination
    function testVlt623_locked_FormerDestinationRefused() public {
        _refusedClawback(R_FORMER_DESTINATION, true);
    }

    /// @custom:spec VLT-623 functional vault.open.claw-back.waiting-recovery-address
    function testVlt623_open_WaitingRecoveryAddressRefused() public {
        _refusedClawback(R_WAITING_RECOVERY, false);
    }

    /// @custom:spec VLT-623 functional vault.open.claw-back.former-recovery-address
    function testVlt623_open_FormerRecoveryAddressRefused() public {
        _refusedClawback(R_FORMER_RECOVERY, false);
    }

    /// @custom:spec VLT-623 functional vault.locked.claw-back.former-recovery-address
    function testVlt623_locked_FormerRecoveryAddressRefused() public {
        _refusedClawback(R_FORMER_RECOVERY, true);
    }

    /// @custom:spec VLT-623 functional vault.open.claw-back.stranger
    function testVlt623_open_StrangerRefused() public {
        _refusedClawback(R_STRANGER, false);
    }

    /// @custom:spec VLT-623 functional vault.locked.claw-back.stranger
    function testVlt623_locked_StrangerRefused() public {
        _refusedClawback(R_STRANGER, true);
    }

    /// @notice The owner is refused with no recovery address in force (one
    ///         is set and still waits), on an open and on a locked account,
    ///         and on an account that is not protected.
    /// @custom:spec VLT-623 functional vault.open.claw-back.owner
    /// @custom:spec VLT-623 functional vault.locked.claw-back.owner
    function testVlt623_theOwnerIsRefusedWithoutAnAddressInForce_orProtection() public {
        _deposit(acct, 100 ether);
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(acct))),
            abi.encodeWithSelector(VaultProtectionBase.NotEnabled.selector)
        );
        P.requestRecovery(address(diamond), acct, acct, REC_KEY);
        P.enable(address(diamond), acct, DELAY);
        (address inForce, address pending,) = _recovery();
        assertEq(inForce, address(0));
        assertEq(pending, rec);
        (,, uint64 pendingAt,,) = vault.protectionRecovery();
        assertGt(pendingAt, block.timestamp, "the first setting still waits");
        // #4379 — the refusal names when the waiting address comes into force.
        bytes memory noneInForce = abi.encodeWithSelector(VaultProtectionBase.NoRecoveryInForce.selector, pendingAt);
        _expectProtectRevert(acct, abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(acct))), noneInForce);
        // A lock ends the waiting setting (VLT-412): none waits, so the time is 0.
        P.lock(address(diamond), acct, acct);
        (, pending,) = _recovery();
        assertEq(pending, address(0), "the lock ended the waiting setting");
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(acct))),
            abi.encodeWithSelector(VaultProtectionBase.NoRecoveryInForce.selector, uint64(0))
        );
        assertEq(tok.balanceOf(address(vault)), 100 ether, "nothing moved");
    }
    // ─── Where a party cannot exist (glossary) ───────────────────────────

    function _signerAsk(address key, uint8 op, address who) internal view returns (bytes memory) {
        return abi.encodeCall(VaultProtection.signerChange, (op, who, P.direct(key)));
    }

    /// On a locked account no nominee, waiting destination or waiting
    /// recovery address exists: the lock ends each one that waits, and each
    /// is refused while the lock holds.
    /// @custom:spec VLT-410 cannot vault.locked.nominee+waiting-destination+waiting-recovery-address
    function testVlt410_noNomineeWaitingDestinationOrWaitingRecoveryAddressOnALockedAccount() public {
        _protectWithRec();
        // One of each, waiting.
        P.call(address(diamond), acct, acct, _signerAsk(acct, 1, partyS2));
        P.call(address(diamond), acct, partyS2, _signerAsk(partyS2, 2, partyS2));
        P.call(address(diamond), acct, acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (partyDest, P.direct(acct))));
        P.requestRecovery(address(diamond), acct, acct, REC2_KEY);
        assertTrue(VaultProtectionReads(address(vault)).signerEntry(partyS2).accepted, "a nominee");
        assertGt(VaultProtectionReads(address(vault)).allowEntry(partyDest).readyAt, 0, "a waiting destination");
        (, address pending,) = _recovery();
        assertEq(pending, vm.addr(REC2_KEY), "a waiting recovery address");

        P.lock(address(diamond), acct, acct);
        assertFalse(VaultProtectionReads(address(vault)).signerEntry(partyS2).active, "never a signer");
        assertEq(VaultProtectionReads(address(vault)).signerEntry(partyS2).addAt, 0, "the lock ended the nomination");
        assertEq(VaultProtectionReads(address(vault)).allowEntry(partyDest).readyAt, 0, "the lock ended the waiting destination");
        assertFalse(VaultProtectionReads(address(vault)).allowEntry(partyDest).active);
        (, pending,) = _recovery();
        assertEq(pending, address(0), "the lock ended the waiting recovery address");

        // None can be brought back while the lock holds.
        bytes memory locked = abi.encodeWithSelector(VaultProtectionBase.Locked.selector);
        _expectProtectRevert(acct, _signerAsk(acct, 1, partyS2), locked);
        _expectProtectRevert(
            acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (partyDest, P.direct(acct))), locked
        );
        bytes memory ask = _recoveryAsk(acct, REC2_KEY);
        vm.prank(acct);
        vm.expectRevert(locked);
        vault.protect(ask);
    }

    /// At a clear of the recovery address in force, no signer, nominee or
    /// waiting destination exists: the clear runs only with protection off,
    /// switching it off leaves none, and none is added while it is off.
    /// @custom:spec VLT-604 cannot recovery-address.in-force.clear.signer+nominee+waiting-destination
    function testVlt604_noSignerNomineeOrWaitingDestinationAtAClear() public {
        _protectWithRec();
        P.addSigner(address(diamond), acct, acct, signerA, DELAY);
        P.call(address(diamond), acct, acct, _signerAsk(acct, 1, partyS2));
        P.call(address(diamond), acct, partyS2, _signerAsk(partyS2, 2, partyS2));
        P.call(address(diamond), acct, acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (partyDest, P.direct(acct))));
        // With protection on the clear is refused, signer or none.
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultRecovery.clearRecoveryAddress, (P.namedRecovery(vault), P.direct(acct))),
            abi.encodeWithSelector(VaultProtectionBase.RecoveryInUse.selector)
        );

        P.requestDisable(address(diamond), acct, acct);
        vm.warp(block.timestamp + DELAY);
        P.applySettings(address(diamond), acct);
        (bool on,,,,) = vault.protectionCore();
        assertFalse(on, "protection off");
        assertFalse(VaultProtectionReads(address(vault)).signerEntry(signerA).active, "no signer after the switch-off");
        assertFalse(VaultProtectionReads(address(vault)).signerEntry(partyS2).active, "the nominee never became one");
        assertEq(VaultProtectionReads(address(vault)).signerEntry(partyS2).addAt, 0, "the switch-off ended the nomination");
        assertEq(VaultProtectionReads(address(vault)).allowEntry(partyDest).readyAt, 0, "the switch-off ended the waiting destination");
        (address inForce,,) = _recovery();
        assertEq(inForce, rec, "the switch-off keeps the address (VLT-403)");

        // None can be brought into being with protection off.
        bytes memory off = abi.encodeWithSelector(VaultProtectionBase.NotEnabled.selector);
        _expectProtectRevert(acct, _signerAsk(acct, 1, partyS2), off);
        _expectProtectRevert(
            acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (partyDest, P.direct(acct))), off
        );
        // The clear runs from here.
        _clear(P.namedRecovery(vault));
        (inForce,,) = _recovery();
        assertEq(inForce, address(0), "cleared");
    }

    /// At a clear of the recovery address in force, no waiting recovery
    /// address exists: with one in force and none waiting the account is In
    /// force; asking a change moves it out of In force, and the clear ends the
    /// waiting change with the address in force, so none outlives the clear.
    /// @custom:spec VLT-604 cannot recovery-address.in-force.clear.waiting-recovery-address
    function testVlt604_noWaitingRecoveryAddressAtAClear() public {
        _protectWithRec();
        P.requestDisable(address(diamond), acct, acct);
        vm.warp(block.timestamp + DELAY);
        P.applySettings(address(diamond), acct);
        (address inForce, address pending,) = _recovery();
        assertEq(inForce, rec, "in force");
        assertEq(pending, address(0), "In force: none waiting");

        P.requestRecovery(address(diamond), acct, acct, REC2_KEY);
        (inForce, pending,) = _recovery();
        assertEq(inForce, rec, "still in force while the change waits");
        assertEq(pending, vm.addr(REC2_KEY), "a waiting change: no longer In force alone");

        _clear(P.namedRecovery(vault));
        (inForce, pending,) = _recovery();
        assertEq(inForce, address(0), "cleared");
        assertEq(pending, address(0), "the clear ended the waiting change");
        // Past the change's wait nothing comes into force.
        vm.warp(block.timestamp + 31 days);
        (inForce, pending,) = _recovery();
        assertEq(inForce, address(0), "nothing came into force");
        assertEq(pending, address(0), "nothing waiting");
    }

    /// At a clear of the recovery address in force, no destination or
    /// waiting owner exists: the switch-off the clear needs removes every
    /// destination and ends a waiting replacement (VLT-403), and neither can
    /// be brought into being while protection is off.
    /// @custom:spec VLT-604 cannot recovery-address.in-force.clear.destination+waiting-owner
    function testVlt604_noDestinationOrWaitingOwnerAtAClear() public {
        _switchedOffWithDestinationAndReplacement();
        bytes memory off = abi.encodeWithSelector(VaultProtectionBase.NotEnabled.selector);
        _expectProtectRevert(
            acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (partyDest, P.direct(acct))), off
        );
        _expectProtectRevert(
            acct, abi.encodeCall(VaultReplacement.replacement, (uint8(1), partyNext, P.direct(acct))), off
        );
        _clear(P.namedRecovery(vault));
        (address inForce,,) = _recovery();
        assertEq(inForce, address(0), "cleared");
    }

    /// @dev Protected with `rec` in force and signerA; `partyDest` a
    ///      destination in force and a replacement by `partyNext` waiting;
    ///      then the switch-off asked, waited and applied. Checks the
    ///      account's state straight after it (VLT-403).
    function _switchedOffWithDestinationAndReplacement() internal {
        _protectWithRec();
        P.addSigner(address(diamond), acct, acct, signerA, DELAY);
        P.allow(address(diamond), acct, acct, partyDest, DELAY);
        P.propose(address(diamond), acct, acct, partyNext);
        (address nominee,,,,) = VaultProtectionReads(address(vault)).replacementProposal();
        assertEq(nominee, partyNext, "a replacement waits");
        assertTrue(VaultProtectionReads(address(vault)).allowEntry(partyDest).active, "a destination in force");

        P.requestDisable(address(diamond), acct, acct);
        vm.warp(block.timestamp + DELAY);
        P.applySettings(address(diamond), acct);

        (bool on, bool locked,,,, address[] memory signers, address[] memory allowlist) = vault.protectionState();
        assertFalse(on, "protection off");
        assertFalse(locked, "not locked");
        assertEq(signers.length, 0, "no signer");
        assertEq(allowlist.length, 0, "no destination");
        assertFalse(VaultProtectionReads(address(vault)).allowEntry(partyDest).active, "the destination is gone");
        (nominee,,,,) = VaultProtectionReads(address(vault)).replacementProposal();
        assertEq(nominee, address(0), "the waiting replacement ended");
        (,,, address ownerNow,) = vault.protectionCore();
        assertEq(ownerNow, acct, "the owner is unchanged");
        (address inForce,,) = _recovery();
        assertEq(inForce, rec, "the recovery address in force is kept");
    }

    /// VLT-403 extra, two of its cases (the row is tagged once every case
    /// is written): the state straight after a switch-off applied with a
    /// destination in force and a replacement waiting, and protection
    /// switched on again with no destination back.
    function testVlt403_aSwitchOffLeavesNoDestination_andSwitchingOnBringsNoneBack() public {
        _switchedOffWithDestinationAndReplacement();
        P.enable(address(diamond), acct, DELAY);
        (bool on,,,,, address[] memory signers, address[] memory allowlist) = vault.protectionState();
        assertTrue(on, "protection on again");
        assertEq(allowlist.length, 0, "no destination came back");
        assertEq(signers.length, 0, "no signer came back");
        assertFalse(VaultProtectionReads(address(vault)).allowEntry(partyDest).active, "the old destination is not in force");
        assertEq(VaultProtectionReads(address(vault)).allowEntry(partyDest).readyAt, 0, "nor waiting");
        (address nominee,,,,) = VaultProtectionReads(address(vault)).replacementProposal();
        assertEq(nominee, address(0), "no replacement came back");
    }

    /// On a recovered account no nominee or waiting destination exists: the
    /// clawback that recovers it ends each one that waits, and neither is
    /// asked again while the account stays recovered (its lock never lifts).
    /// @custom:spec VLT-630 cannot vault.recovered.nominee+waiting-destination
    function testVlt630_noNomineeOrWaitingDestinationOnARecoveredAccount() public {
        _protectWithRec();
        P.addSigner(address(diamond), acct, acct, signerA, DELAY);
        _deposit(acct, 100 ether);
        P.call(address(diamond), acct, acct, _signerAsk(acct, 1, partyS2));
        P.call(address(diamond), acct, partyS2, _signerAsk(partyS2, 2, partyS2));
        P.call(address(diamond), acct, acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (partyDest, P.direct(acct))));
        assertTrue(VaultProtectionReads(address(vault)).signerEntry(partyS2).accepted, "a nominee");
        assertGt(VaultProtectionReads(address(vault)).allowEntry(partyDest).readyAt, 0, "a waiting destination");

        _clawback(acct);
        (,, bool recovered) = _recovery();
        assertTrue(recovered, "recovered");
        assertFalse(VaultProtectionReads(address(vault)).signerEntry(partyS2).active, "never a signer");
        assertEq(VaultProtectionReads(address(vault)).signerEntry(partyS2).addAt, 0, "the recovery ended the nomination");
        assertEq(VaultProtectionReads(address(vault)).allowEntry(partyDest).readyAt, 0, "the recovery ended the waiting destination");
        assertFalse(VaultProtectionReads(address(vault)).allowEntry(partyDest).active);

        bytes memory locked = abi.encodeWithSelector(VaultProtectionBase.Locked.selector);
        _expectProtectRevert(acct, _signerAsk(acct, 1, partyS2), locked);
        _expectProtectRevert(
            acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (partyDest, P.direct(acct))), locked
        );
        // Past any wait, still none.
        vm.warp(block.timestamp + 60 days);
        assertFalse(VaultProtectionReads(address(vault)).signerEntry(partyS2).active, "still no signer");
        assertFalse(VaultProtectionReads(address(vault)).allowEntry(partyDest).active, "still no destination");
    }

    // ─── #4379: the screen on the clawback and the sweep ─────────────────

    function _screenOn() internal returns (MockSanctionsList m) {
        m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
    }

    /// @dev `flagged` is flagged and `trigger` asks a clawback (on a locked
    ///      account when `locked`): refused naming `flagged`, nothing moves and
    ///      nothing is marked; once the flag is cleared the same clawback pays.
    function _flaggedClawbackRefused(address flagged, address trigger, bool locked) internal {
        _withRole(R_STRANGER); // protected, recovery address in force, signerA, 100 deposited
        if (locked) P.lock(address(diamond), acct, acct);
        MockSanctionsList m = _screenOn();
        m.setFlagged(flagged, true);
        _expectProtectRevert(
            trigger,
            abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(trigger))),
            abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, flagged)
        );
        (,, bool recovered) = _recovery();
        assertFalse(recovered, "not recovered");
        (, bool lockedNow,,,) = vault.protectionCore();
        assertEq(lockedNow, locked, "the lock state is unchanged");
        assertEq(tok.balanceOf(address(vault)), 100 ether, "nothing moved");
        m.setFlagged(flagged, false);
        _clawback(trigger);
        assertEq(tok.balanceOf(rec), 100 ether, "unflagged, the same clawback pays");
    }

    /// @custom:spec VLT-623 functional vault.open.claw-back.flagged-owner
    function testVlt623_open_FlaggedOwnerRefused() public {
        _flaggedClawbackRefused(acct, acct, false);
    }

    /// @custom:spec VLT-623 functional vault.locked.claw-back.flagged-owner
    function testVlt623_locked_FlaggedOwnerRefused() public {
        _flaggedClawbackRefused(acct, acct, true);
    }

    /// A signer's clawback is refused while the owner is flagged.
    function test_aFlaggedOwnerBarsASignersClawbackToo() public {
        _flaggedClawbackRefused(acct, signerA, true);
    }

    /// @custom:spec VLT-623 functional vault.open.claw-back.flagged-signer
    function testVlt623_open_FlaggedSignerRefused() public {
        _flaggedClawbackRefused(signerA, signerA, false);
    }

    /// @custom:spec VLT-623 functional vault.locked.claw-back.flagged-signer
    function testVlt623_locked_FlaggedSignerRefused() public {
        _flaggedClawbackRefused(signerA, signerA, true);
    }

    /// @custom:spec VLT-623 functional vault.open.claw-back.flagged-recovery-address
    function testVlt623_open_FlaggedRecoveryAddressRefused() public {
        _flaggedClawbackRefused(rec, acct, false);
    }

    /// @custom:spec VLT-623 functional vault.locked.claw-back.flagged-recovery-address
    function testVlt623_locked_FlaggedRecoveryAddressRefused() public {
        _flaggedClawbackRefused(rec, signerA, true);
    }

    /// While the screen cannot be read the clawback stays open for wallets
    /// never confirmed flagged, and refuses one confirmed flagged (PLT-065).
    function test_aClawbackWithTheScreenUnreadable() public {
        _withRole(R_STRANGER);
        MockSanctionsList m = _screenOn();
        m.setFlagged(signerA, true);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(signerA); // confirmed flagged
        m.setRevertOnRead(true);
        _expectProtectRevert(
            signerA,
            abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(signerA))),
            abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, signerA)
        );
        assertEq(tok.balanceOf(address(vault)), 100 ether, "nothing moved");
        _clawback(acct); // never confirmed flagged: open
        assertEq(tok.balanceOf(rec), 100 ether);
    }

    /// A recovered account with a later balance, ready to sweep.
    function _recoveredWithLaterBalance() internal returns (MockSanctionsList m) {
        _protectWithRec();
        _clawback(acct);
        _deposit(acct, 30 ether);
        m = _screenOn();
    }

    function _sweepRefused(address caller, bytes memory err) internal {
        vm.prank(caller);
        vm.expectRevert(err);
        _claw().sweepRecovered(acct, _assets());
        assertEq(tok.balanceOf(address(vault)), 30 ether, "nothing moved");
    }

    function test_aSweepRefusesAFlaggedOwnerRecoveryAddressOrCaller() public {
        MockSanctionsList m = _recoveredWithLaterBalance();
        address[3] memory who = [acct, rec, stranger];
        for (uint256 i; i < 3; ++i) {
            m.setFlagged(who[i], true);
            _sweepRefused(stranger, abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, who[i]));
            m.setFlagged(who[i], false);
        }
        vm.prank(stranger);
        _claw().sweepRecovered(acct, _assets());
        assertEq(tok.balanceOf(rec), 30 ether, "nobody flagged: the sweep runs");
    }

    function test_aSweepIsRefusedWhileTheScreenCannotBeRead() public {
        MockSanctionsList m = _recoveredWithLaterBalance();
        m.setRevertOnRead(true);
        _sweepRefused(stranger, abi.encodeWithSelector(IVaipakamErrors.SanctionsOracleUnavailable.selector));
        m.setRevertOnRead(false);
        vm.prank(stranger);
        _claw().sweepRecovered(acct, _assets());
        assertEq(tok.balanceOf(rec), 30 ether, "readable again: the sweep runs");
    }

    // ─── VLT-605: setting, changing or clearing the recovery address ─────

    uint256 internal constant REC3_KEY = 0xD00D;

    /// @dev The call `by` makes to ask for `vm.addr(pk)` as the recovery
    ///      address, carrying that address's own valid proof.
    function _recoveryAsk(address by, uint256 pk) internal view returns (bytes memory) {
        address r = vm.addr(pk);
        VaultProtection code = VaultProtection(vault.PROTECTION());
        uint64 expiry = uint64(block.timestamp + 1 hours);
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Vaipakam Vault"),
                keccak256("1"),
                block.chainid,
                address(vault)
            )
        );
        bytes32 h = keccak256(
            abi.encode(
                code.RECOVERY_PROOF_TYPEHASH(),
                vault.vaultCreationOwner(),
                address(diamond),
                vault.protectionNonce(r, code.PURPOSE_RECOVERY_PROOF()),
                expiry
            )
        );
        (uint8 sv, bytes32 sr, bytes32 ss) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", domain, h)));
        VaultProtectionBase.Auth memory proof =
            VaultProtectionBase.Auth({key: r, expiry: expiry, sig: abi.encodePacked(sr, ss, sv)});
        return abi.encodeCall(VaultRecovery.requestRecoveryAddress, (r, P.direct(by), proof));
    }

    function _pendingRecovery() internal view returns (address pending) {
        (, pending,) = _recovery();
    }

    /// @dev With `role` set up (recovery address in force), its wallet asks
    ///      a change: refused as not the owner and nothing changes; then
    ///      the owner on record asks the same change and it waits.
    function _refusedChange(uint8 role) internal {
        (address who, address owner,) = _withRole(role);
        if (role == R_FORMER_OWNER) {
            (,,, uint64 cooldownUntil,,,) = vault.protectionState();
            if (block.timestamp < cooldownUntil) vm.warp(cooldownUntil);
        }
        address before = _pendingRecovery();
        _expectProtectRevert(who, _recoveryAsk(who, REC3_KEY), abi.encodeWithSelector(VaultProtectionBase.NotOwner.selector, who));
        assertEq(_pendingRecovery(), before, "nothing changed");
        bytes memory ask = _recoveryAsk(owner, REC3_KEY);
        vm.prank(owner);
        vault.protect(ask);
        assertEq(_pendingRecovery(), vm.addr(REC3_KEY), "the owner's change waits");
    }

    /// @custom:spec VLT-605 functional recovery-address.in-force.ask-a-change.nominee
    function testVlt605_change_NomineeRefused() public {
        _refusedChange(R_NOMINEE);
    }

    /// @custom:spec VLT-605 functional recovery-address.in-force.ask-a-change.destination
    function testVlt605_change_DestinationRefused() public {
        _refusedChange(R_DESTINATION);
    }

    /// @custom:spec VLT-605 functional recovery-address.in-force.ask-a-change.recovery-address
    function testVlt605_change_RecoveryAddressRefused() public {
        _refusedChange(R_RECOVERY);
    }

    /// @custom:spec VLT-605 functional recovery-address.in-force.ask-a-change.lock-keeper
    function testVlt605_change_LockKeeperRefused() public {
        _refusedChange(R_LOCK_KEEPER);
    }

    /// @custom:spec VLT-605 functional recovery-address.in-force.ask-a-change.waiting-owner
    function testVlt605_change_WaitingOwnerRefused() public {
        _refusedChange(R_WAITING_OWNER);
    }

    /// @custom:spec VLT-605 functional recovery-address.in-force.ask-a-change.former-owner
    function testVlt605_change_FormerOwnerRefused() public {
        _refusedChange(R_FORMER_OWNER);
    }

    /// @custom:spec VLT-605 functional recovery-address.in-force.ask-a-change.former-signer
    function testVlt605_change_FormerSignerRefused() public {
        _refusedChange(R_FORMER_SIGNER);
    }

    /// @custom:spec VLT-605 functional recovery-address.in-force.ask-a-change.waiting-destination
    function testVlt605_change_WaitingDestinationRefused() public {
        _refusedChange(R_WAITING_DESTINATION);
    }

    /// @custom:spec VLT-605 functional recovery-address.in-force.ask-a-change.former-destination
    function testVlt605_change_FormerDestinationRefused() public {
        _refusedChange(R_FORMER_DESTINATION);
    }

    /// A waiting recovery address cannot ask a change itself. Untagged: with
    /// a change waiting the state is Changing, not In force (#4387).
    function testVlt605_change_WaitingRecoveryAddressRefused() public {
        _refusedChange(R_WAITING_RECOVERY);
    }

    /// @custom:spec VLT-605 functional recovery-address.in-force.ask-a-change.former-recovery-address
    function testVlt605_change_FormerRecoveryAddressRefused() public {
        _refusedChange(R_FORMER_RECOVERY);
    }

    /// @custom:spec VLT-605 functional recovery-address.in-force.ask-a-change.stranger
    function testVlt605_change_StrangerRefused() public {
        _refusedChange(R_STRANGER);
    }

    /// @notice A signer may not change the recovery address; the owner then can.
    /// @custom:spec VLT-605 functional recovery-address.in-force.ask-a-change.signer
    function testVlt605_change_SignerRefused() public {
        _protectWithRec();
        P.addSigner(address(diamond), acct, acct, signerA, DELAY);
        _expectProtectRevert(
            signerA, _recoveryAsk(signerA, REC3_KEY), abi.encodeWithSelector(VaultProtectionBase.NotOwner.selector, signerA)
        );
        assertEq(_pendingRecovery(), address(0), "nothing changed");
        bytes memory ask = _recoveryAsk(acct, REC3_KEY);
        vm.prank(acct);
        vault.protect(ask);
        assertEq(_pendingRecovery(), vm.addr(REC3_KEY));
    }

    /// @notice The owner's change is refused while the account is locked,
    ///         and without the address's own proof; it stays open on a
    ///         recovered account (VLT-630).
    /// @custom:spec VLT-605 functional recovery-address.in-force.ask-a-change.owner
    function testVlt605_change_OwnerRefusedWhileLocked_orWithoutProof() public {
        _protectWithRec();
        // A proof signed by another key does not match the address asked.
        bytes memory bad = _recoveryAsk(acct, REC3_KEY);
        bytes memory wrong = _recoveryAsk(acct, REC2_KEY);
        (,, VaultProtectionBase.Auth memory proofWrong) =
            abi.decode(_slice4(wrong), (address, VaultProtectionBase.Auth, VaultProtectionBase.Auth));
        (address r3, VaultProtectionBase.Auth memory a3,) =
            abi.decode(_slice4(bad), (address, VaultProtectionBase.Auth, VaultProtectionBase.Auth));
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultRecovery.requestRecoveryAddress, (r3, a3, proofWrong)),
            abi.encodeWithSelector(VaultProtectionBase.BadRecovery.selector, r3)
        );
        P.lock(address(diamond), acct, acct);
        _expectProtectRevert(acct, _recoveryAsk(acct, REC3_KEY), abi.encodeWithSelector(VaultProtectionBase.Locked.selector));
        assertEq(_pendingRecovery(), address(0), "nothing changed");
    }

    function _slice4(bytes memory data) internal pure returns (bytes memory out) {
        out = new bytes(data.length - 4);
        for (uint256 k; k < out.length; ++k) out[k] = data[k + 4];
    }

    /// @notice With no recovery address, a stranger's setting is refused; the
    ///         owner's then waits.
    /// @custom:spec VLT-605 functional recovery-address.none.set.stranger
    function testVlt605_set_StrangerRefused() public {
        _expectProtectRevert(
            stranger, _recoveryAsk(stranger, REC_KEY), abi.encodeWithSelector(VaultProtectionBase.NotOwner.selector, stranger)
        );
        assertEq(_pendingRecovery(), address(0));
        bytes memory ask = _recoveryAsk(acct, REC_KEY);
        vm.prank(acct);
        vault.protect(ask);
        assertEq(_pendingRecovery(), rec);
    }

    /// @notice With no recovery address, the owner's setting is refused when
    ///         the proof does not match the address, and when the address is
    ///         the account itself.
    /// @custom:spec VLT-605 functional recovery-address.none.set.owner
    function testVlt605_set_OwnerRefusedWithoutProof_orForItself() public {
        bytes memory good = _recoveryAsk(acct, REC_KEY);
        bytes memory other = _recoveryAsk(acct, REC2_KEY);
        (address r, VaultProtectionBase.Auth memory a,) =
            abi.decode(_slice4(good), (address, VaultProtectionBase.Auth, VaultProtectionBase.Auth));
        (,, VaultProtectionBase.Auth memory p2) =
            abi.decode(_slice4(other), (address, VaultProtectionBase.Auth, VaultProtectionBase.Auth));
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultRecovery.requestRecoveryAddress, (r, a, p2)),
            abi.encodeWithSelector(VaultProtectionBase.BadRecovery.selector, r)
        );
        bytes memory forItself = _recoveryAsk(acct, OWNER_KEY);
        vm.prank(acct);
        vm.expectRevert();
        vault.protect(forItself);
        assertEq(_pendingRecovery(), address(0), "nothing set");
    }

    /// @notice A recovery address that was cleared may not set a new one.
    /// @custom:spec VLT-605 functional recovery-address.none.set.former-recovery-address
    function testVlt605_set_FormerRecoveryAddressRefused() public {
        P.requestRecovery(address(diamond), acct, acct, REC_KEY);
        vm.warp(block.timestamp + 2 * 2 days);
        _clear(P.namedRecovery(vault));
        (address inForce, address pending,) = _recovery();
        assertEq(inForce, address(0));
        assertEq(pending, address(0));
        _expectProtectRevert(rec, _recoveryAsk(rec, REC2_KEY), abi.encodeWithSelector(VaultProtectionBase.NotOwner.selector, rec));
        assertEq(_pendingRecovery(), address(0));
    }

    /// @notice With protection off and an address in force, a clear asked by
    ///         the address itself, by a waiting one, or by a stranger is
    ///         refused; the owner's clear is refused while protection is on.
    /// @custom:spec VLT-605 functional recovery-address.in-force.clear.recovery-address
    /// @custom:spec VLT-605 functional recovery-address.in-force.clear.stranger
    /// @custom:spec VLT-605 functional recovery-address.in-force.clear.owner
    function testVlt605_clear_refusedForEachCaller_andForTheOwnerWhileProtected() public {
        _protectWithRec();
        _expectProtectRevert(
            acct,
            abi.encodeCall(VaultRecovery.clearRecoveryAddress, (P.namedRecovery(vault), P.direct(acct))),
            abi.encodeWithSelector(VaultProtectionBase.RecoveryInUse.selector)
        );
        P.requestDisable(address(diamond), acct, acct);
        vm.warp(block.timestamp + DELAY);
        P.applySettings(address(diamond), acct);
        P.requestRecovery(address(diamond), acct, acct, REC2_KEY);
        address waiting = vm.addr(REC2_KEY);
        address[3] memory callers = [rec, waiting, stranger];
        for (uint256 k; k < 3; ++k) {
            _expectProtectRevert(
                callers[k],
                abi.encodeCall(VaultRecovery.clearRecoveryAddress, (P.namedRecovery(vault), P.direct(callers[k]))),
                abi.encodeWithSelector(VaultProtectionBase.NotOwner.selector, callers[k])
            );
        }
        (address inForce, address pending,) = _recovery();
        assertEq(inForce, rec, "still in force");
        assertEq(pending, waiting, "still waiting");
        _clear(P.namedRecovery(vault));
        (inForce, pending,) = _recovery();
        assertEq(inForce, address(0), "the owner's clear applies");
    }
    // ─── VLT-161: an NFT sent by each other kind of sender is refused ────

    /// @dev With `role` set up, its wallet sends an ERC-721 and an ERC-1155
    ///      lot to the vault by a send that asks: both are refused, and both
    ///      stay with the sender.
    function _refusedNftSends(address who) internal {
        MockRentableNFT721 n721 = MockRentableNFT721(mockNft721);
        uint256 id = 9_161;
        n721.mint(who, id);
        ERC1155Mock n1155 = ERC1155Mock(deployCode("ERC1155Mock.sol:ERC1155Mock"));
        n1155.mint(who, 7, 5);
        vm.prank(who);
        vm.expectRevert(VaultNftArrival.UnauthorizedNFTSender.selector);
        n721.safeTransferFrom(who, address(vault), id);
        vm.prank(who);
        vm.expectRevert(VaultNftArrival.UnauthorizedNFTSender.selector);
        n1155.safeTransferFrom(who, address(vault), 7, 5, "");
        assertEq(n721.ownerOf(id), who, "the ERC-721 stays with the sender");
        assertEq(n1155.balanceOf(who, 7), 5, "the ERC-1155 lot stays with the sender");
    }

    function _refusedNftSendsByRole(uint8 role) internal {
        (address who,,) = _withRole(role);
        _refusedNftSends(who);
    }

    /// @custom:spec VLT-161 functional untracked-asset.not-in-the-vault.arrive-outside-a-step.signer
    function testVlt161_aSignersSendRefused() public {
        _protectWithRec();
        P.addSigner(address(diamond), acct, acct, signerA, DELAY);
        _refusedNftSends(signerA);
    }

    /// @custom:spec VLT-161 functional untracked-asset.not-in-the-vault.arrive-outside-a-step.nominee
    function testVlt161_NomineeSendRefused() public {
        _refusedNftSendsByRole(R_NOMINEE);
    }

    /// @custom:spec VLT-161 functional untracked-asset.not-in-the-vault.arrive-outside-a-step.destination
    function testVlt161_DestinationSendRefused() public {
        _refusedNftSendsByRole(R_DESTINATION);
    }

    /// @custom:spec VLT-161 functional untracked-asset.not-in-the-vault.arrive-outside-a-step.recovery-address
    function testVlt161_RecoveryAddressSendRefused() public {
        _refusedNftSendsByRole(R_RECOVERY);
    }

    /// @custom:spec VLT-161 functional untracked-asset.not-in-the-vault.arrive-outside-a-step.lock-keeper
    function testVlt161_LockKeeperSendRefused() public {
        _refusedNftSendsByRole(R_LOCK_KEEPER);
    }

    /// @custom:spec VLT-161 functional untracked-asset.not-in-the-vault.arrive-outside-a-step.waiting-owner
    function testVlt161_WaitingOwnerSendRefused() public {
        _refusedNftSendsByRole(R_WAITING_OWNER);
    }

    /// @custom:spec VLT-161 functional untracked-asset.not-in-the-vault.arrive-outside-a-step.former-owner
    function testVlt161_FormerOwnerSendRefused() public {
        _refusedNftSendsByRole(R_FORMER_OWNER);
    }

    /// @custom:spec VLT-161 functional untracked-asset.not-in-the-vault.arrive-outside-a-step.former-signer
    function testVlt161_FormerSignerSendRefused() public {
        _refusedNftSendsByRole(R_FORMER_SIGNER);
    }

    /// @custom:spec VLT-161 functional untracked-asset.not-in-the-vault.arrive-outside-a-step.waiting-destination
    function testVlt161_WaitingDestinationSendRefused() public {
        _refusedNftSendsByRole(R_WAITING_DESTINATION);
    }

    /// @custom:spec VLT-161 functional untracked-asset.not-in-the-vault.arrive-outside-a-step.former-destination
    function testVlt161_FormerDestinationSendRefused() public {
        _refusedNftSendsByRole(R_FORMER_DESTINATION);
    }

    /// @custom:spec VLT-161 functional untracked-asset.not-in-the-vault.arrive-outside-a-step.waiting-recovery-address
    function testVlt161_WaitingRecoveryAddressSendRefused() public {
        _refusedNftSendsByRole(R_WAITING_RECOVERY);
    }

    /// @custom:spec VLT-161 functional untracked-asset.not-in-the-vault.arrive-outside-a-step.former-recovery-address
    function testVlt161_FormerRecoveryAddressSendRefused() public {
        _refusedNftSendsByRole(R_FORMER_RECOVERY);
    }

    /// @custom:spec VLT-161 functional untracked-asset.not-in-the-vault.arrive-outside-a-step.stranger
    function testVlt161_StrangerSendRefused() public {
        _refusedNftSendsByRole(R_STRANGER);
    }
    /// @notice The network's own coin sent to a vault, by a plain send or with
    ///         a call, is refused, stays with the sender, and the vault holds
    ///         none.
    /// @custom:spec VLT-160 functional untracked-asset.not-in-the-vault.arrive-outside-a-step
    function testVlt160_theNetworksCoinIsRefused() public {
        vm.deal(stranger, 2 ether);
        vm.prank(stranger);
        (bool ok,) = address(vault).call{value: 1 ether}("");
        assertFalse(ok, "a plain send is refused");
        vm.prank(stranger);
        (ok,) = address(vault).call{value: 1 ether}(abi.encodeWithSignature("vaultOwner()"));
        assertFalse(ok, "a send with a call is refused");
        assertEq(address(vault).balance, 0, "the vault holds none");
        assertEq(stranger.balance, 2 ether, "it stays with the sender");
    }

    // ─── VLT-623 on a recovered account: the repeat clawback (VLT-622) ────

    /// @dev `role` set up as for {_withRole}, then the owner's clawback
    ///      recovers the account and 100 more is added. A waiting recovery
    ///      address is asked after the recovery. Returns the role's wallet,
    ///      the owner on record and the recovery address in force.
    function _recoveredWithRole(uint8 role) internal returns (address who, address owner, address inForce) {
        (who, owner,) = _withRole(role == R_WAITING_RECOVERY ? R_STRANGER : role);
        _clawback(owner);
        (,, bool recovered) = _recovery();
        assertTrue(recovered, "recovered");
        // A replaced account takes no add (VLT-456): there the 100 arrives
        // outside a step (VLT-161), which the clawback moves the same way.
        if (owner == acct) _deposit(acct, 100 ether);
        else tok.mint(address(vault), 100 ether);
        if (role == R_WAITING_RECOVERY) {
            P.requestRecovery(address(diamond), acct, owner, REC2_KEY);
            who = vm.addr(REC2_KEY);
        }
        (inForce,,) = _recovery();
    }

    /// @dev `role`'s wallet asks a clawback on a recovered account: refused as
    ///      no trigger and nothing moves; then the owner's repeat clawback in
    ///      the same state pays the recovery address in force.
    function _refusedRecoveredClawback(uint8 role) internal {
        (address who, address owner, address inForce) = _recoveredWithRole(role);
        _expectProtectRevert(
            who,
            abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(who))),
            abi.encodeWithSelector(VaultProtectionBase.NotOwnerOrSigner.selector, who)
        );
        (,, bool recovered) = _recovery();
        assertTrue(recovered, "still recovered");
        assertEq(tok.balanceOf(address(vault)), 100 ether, "nothing moved");
        uint256 before = tok.balanceOf(inForce);
        _clawback(owner);
        // A clawback moves the vault's own records, not an arrival outside a
        // step: on a replaced account the owner's repeat clawback goes
        // through and moves nothing new.
        if (owner == acct) {
            assertEq(tok.balanceOf(inForce) - before, 100 ether, "the owner's repeat clawback pays");
        }
        (,, recovered) = _recovery();
        assertTrue(recovered, "recovered after the repeat");
    }

    /// @custom:spec VLT-623 functional vault.recovered.claw-back.destination
    function testVlt623_recovered_DestinationRefused() public {
        _refusedRecoveredClawback(R_DESTINATION);
    }

    /// @custom:spec VLT-623 functional vault.recovered.claw-back.recovery-address
    function testVlt623_recovered_RecoveryAddressRefused() public {
        _refusedRecoveredClawback(R_RECOVERY);
    }

    /// @custom:spec VLT-623 functional vault.recovered.claw-back.lock-keeper
    function testVlt623_recovered_LockKeeperRefused() public {
        _refusedRecoveredClawback(R_LOCK_KEEPER);
    }

    /// @custom:spec VLT-623 functional vault.recovered.claw-back.waiting-owner
    function testVlt623_recovered_WaitingOwnerRefused() public {
        _refusedRecoveredClawback(R_WAITING_OWNER);
    }

    /// @custom:spec VLT-623 functional vault.recovered.claw-back.former-owner
    function testVlt623_recovered_FormerOwnerRefused() public {
        _refusedRecoveredClawback(R_FORMER_OWNER);
    }

    /// @custom:spec VLT-623 functional vault.recovered.claw-back.former-signer
    function testVlt623_recovered_FormerSignerRefused() public {
        _refusedRecoveredClawback(R_FORMER_SIGNER);
    }

    /// @custom:spec VLT-623 functional vault.recovered.claw-back.former-destination
    function testVlt623_recovered_FormerDestinationRefused() public {
        _refusedRecoveredClawback(R_FORMER_DESTINATION);
    }

    /// @custom:spec VLT-623 functional vault.recovered.claw-back.waiting-recovery-address
    function testVlt623_recovered_WaitingRecoveryAddressRefused() public {
        _refusedRecoveredClawback(R_WAITING_RECOVERY);
    }

    /// @custom:spec VLT-623 functional vault.recovered.claw-back.former-recovery-address
    function testVlt623_recovered_FormerRecoveryAddressRefused() public {
        _refusedRecoveredClawback(R_FORMER_RECOVERY);
    }

    /// @custom:spec VLT-623 functional vault.recovered.claw-back.stranger
    function testVlt623_recovered_StrangerRefused() public {
        _refusedRecoveredClawback(R_STRANGER);
    }

    /// @dev On a recovered account with 100 added after the recovery,
    ///      `flagged` is flagged and `trigger` asks the repeat clawback:
    ///      refused naming `flagged`, nothing moves; unflagged, it pays.
    function _flaggedRecoveredClawbackRefused(address flagged, address trigger) internal {
        (,, address inForce) = _recoveredWithRole(R_STRANGER);
        MockSanctionsList m = _screenOn();
        m.setFlagged(flagged, true);
        _expectProtectRevert(
            trigger,
            abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(trigger))),
            abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, flagged)
        );
        (,, bool recovered) = _recovery();
        assertTrue(recovered, "still recovered");
        assertEq(tok.balanceOf(address(vault)), 100 ether, "nothing moved");
        m.setFlagged(flagged, false);
        uint256 before = tok.balanceOf(inForce);
        _clawback(trigger);
        assertEq(tok.balanceOf(inForce) - before, 100 ether, "unflagged, the same clawback pays");
    }

    /// @custom:spec VLT-623 functional vault.recovered.claw-back.flagged-owner
    function testVlt623_recovered_FlaggedOwnerRefused() public {
        _flaggedRecoveredClawbackRefused(acct, acct);
    }

    /// @custom:spec VLT-623 functional vault.recovered.claw-back.flagged-signer
    function testVlt623_recovered_FlaggedSignerRefused() public {
        _flaggedRecoveredClawbackRefused(signerA, signerA);
    }

    /// @custom:spec VLT-623 functional vault.recovered.claw-back.flagged-recovery-address
    function testVlt623_recovered_FlaggedRecoveryAddressRefused() public {
        _flaggedRecoveredClawbackRefused(rec, signerA);
    }

    /// On a recovered account in a pause, before the escape opens, the
    /// owner's and a signer's repeat clawback are refused and nothing moves
    /// (VLT-621); once the escape opens the same clawback pays.
    /// @custom:spec VLT-623 functional vault.recovered.claw-back.owner
    /// @custom:spec VLT-623 functional vault.recovered.claw-back.signer
    function testVlt623_recovered_OwnerAndSignerRefusedInAPauseBeforeTheEscape() public {
        (,, address inForce) = _recoveredWithRole(R_STRANGER);
        AdminFacet(address(diamond)).pause();
        uint256 opensAt = VaultPayoutFacet(address(diamond)).escapeOpensAt();
        assertGt(opensAt, block.timestamp, "the escape is not open yet");
        bytes memory waits = abi.encodeWithSelector(LibProtectedAccount.PausedUntilEscape.selector, opensAt);
        _expectProtectRevert(acct, abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(acct))), waits);
        _expectProtectRevert(signerA, abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(signerA))), waits);
        (,, bool recovered) = _recovery();
        assertTrue(recovered, "still recovered");
        assertEq(tok.balanceOf(address(vault)), 100 ether, "nothing moved");
        vm.warp(opensAt);
        uint256 before = tok.balanceOf(inForce);
        _clawback(signerA);
        assertEq(tok.balanceOf(inForce) - before, 100 ether, "the escape open: the repeat clawback pays");
    }

    /// A token sent straight to a recovered account's vault is not in the
    /// vault's record (VLT-011, VLT-162): a repeat clawback leaves it. Once
    /// the owner wallet in force adopts it (VLT-170; the lock does not refuse
    /// an adoption, VLT-422), a sweep moves it on (VLT-632).
    function test_aStrayTokenOnARecoveredAccountMovesOnlyAfterAdoption() public {
        (,, address inForce) = _recoveredWithRole(R_STRANGER);
        tok.mint(address(vault), 7 ether);
        uint256 before = tok.balanceOf(inForce);
        _clawback(acct);
        assertEq(tok.balanceOf(inForce) - before, 100 ether, "only the recorded balance moved");
        assertEq(tok.balanceOf(address(vault)), 7 ether, "the stray token stays");

        _screenOn(); // an adoption screens its declared source
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 d = _depo().adoptionDigest(
            acct, K20, address(tok), 0, stranger, 7 ether, _depo().adoptionNonce(acct), deadline
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OWNER_KEY, d);
        LibTestSettingsVersion.send(
            address(diamond),
            acct,
            abi.encodeCall(
                VaultDepositoryFacet.adoptUntracked,
                (acct, K20, address(tok), 0, 7 ether, stranger, deadline, abi.encodePacked(r, s, v))
            )
        );
        vm.prank(stranger);
        _claw().sweepRecovered(acct, _assets());
        assertEq(tok.balanceOf(inForce) - before, 107 ether, "adopted, the sweep moved it on");
        assertEq(tok.balanceOf(address(vault)), 0, "nothing left");
    }

    // ─── #4379: the steps that pay the recovery address read the owner's own listing ─

    /// @dev Bans `acct`'s vault by an adoption naming a listed source
    ///      (VLT-173): the full read now flags the owner wallet, while the
    ///      wallet itself is not listed.
    function _banByAdoption(MockSanctionsList m) internal {
        address src = makeAddr("listedSource");
        m.setFlagged(src, true);
        tok.mint(address(vault), 1 ether);
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 d = _depo().adoptionDigest(
            acct, K20, address(tok), 0, src, 1 ether, _depo().adoptionNonce(acct), deadline
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OWNER_KEY, d);
        LibTestSettingsVersion.send(
            address(diamond),
            acct,
            abi.encodeCall(
                VaultDepositoryFacet.adoptUntracked,
                (acct, K20, address(tok), 0, 1 ether, src, deadline, abi.encodePacked(r, s, v))
            )
        );
        assertEq(_depo().vaultBannedSource(acct), src, "banned by the adoption");
        assertTrue(ProfileFacet(address(diamond)).isSanctionedAddress(acct), "the full read flags the owner");
    }

    function test_aClawbackOfAVaultBannedByAnAdoptionGoesThrough() public {
        _withRole(R_STRANGER);
        _banByAdoption(_screenOn());
        _clawback(acct);
        assertEq(tok.balanceOf(rec), 100 ether, "the clawback paid the recovery address");
    }

    function test_aClawbackWithTheOwnerWalletListedIsRefused() public {
        _withRole(R_STRANGER);
        MockSanctionsList m = _screenOn();
        m.setFlagged(acct, true);
        _expectProtectRevert(
            signerA,
            abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(signerA))),
            abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, acct)
        );
        assertEq(tok.balanceOf(address(vault)), 100 ether, "nothing moved");
    }

    function test_aSweepOfAVaultBannedByAnAdoptionGoesThrough() public {
        MockSanctionsList m = _recoveredWithLaterBalance();
        _banByAdoption(m);
        vm.prank(stranger);
        _claw().sweepRecovered(acct, _assets());
        assertEq(tok.balanceOf(rec), 30 ether, "the sweep paid the later balance to the recovery address");
    }

    function test_aSweepWithTheOwnerWalletListedIsRefused() public {
        MockSanctionsList m = _recoveredWithLaterBalance();
        m.setFlagged(acct, true);
        _sweepRefused(stranger, abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, acct));
    }

    /// @dev Unprotected, `rec` in force, 50 added, then a pause past the
    ///      escape's opening.
    function _escapeReady() internal returns (MockSanctionsList m) {
        P.requestRecovery(address(diamond), acct, acct, REC_KEY);
        vm.warp(block.timestamp + 30 days);
        (address inForce,,) = _recovery();
        assertEq(inForce, rec, "in force");
        _deposit(acct, 50 ether);
        m = _screenOn();
    }

    function _escape() internal {
        vm.prank(acct);
        VaultPayoutFacet(address(diamond)).escapeWithdraw(K20, address(tok), 0, 50 ether, rec);
    }

    function _pauseToTheEscape() internal {
        AdminFacet(address(diamond)).pause();
        vm.warp(VaultPayoutFacet(address(diamond)).escapeOpensAt());
    }

    function test_anEscapeToTheRecoveryAddressOfAVaultBannedByAnAdoptionGoesThrough() public {
        MockSanctionsList m = _escapeReady();
        _banByAdoption(m);
        _pauseToTheEscape();
        uint256 before = tok.balanceOf(address(vault));
        _escape();
        assertEq(before - tok.balanceOf(address(vault)), 50 ether, "the escape paid out");
        assertEq(tok.balanceOf(acct), 950 ether, "not to the owner wallet");
    }

    function test_anEscapeToTheRecoveryAddressWithTheOwnerWalletListedIsRefused() public {
        MockSanctionsList m = _escapeReady();
        m.setFlagged(acct, true);
        _pauseToTheEscape();
        vm.prank(acct);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, acct));
        VaultPayoutFacet(address(diamond)).escapeWithdraw(K20, address(tok), 0, 50 ether, rec);
    }

    // ─── The owner's own withdrawals name who the escape pays ──────────

    /// @dev Ten units out of `acct`'s vault to `to`, by each of the owner's
    ///      own routes: the escape withdrawal, the ordinary one, and the
    ///      lending balance's.
    function _doorCall(uint256 door, address to) internal view returns (bytes memory) {
        if (door == 0) {
            return abi.encodeCall(VaultPayoutFacet.escapeWithdraw, (K20, address(tok), 0, 10 ether, to));
        }
        if (door == 1) {
            return abi.encodeCall(VaultDepositoryFacet.withdrawFromVault, (acct, K20, address(tok), 0, 10 ether, to, 10 ether));
        }
        return abi.encodeCall(LendingBalanceFacet.withdrawLendingBalance, (acct, address(tok), 10 ether, to, 10 ether));
    }

    function _doorPays(uint256 door, address to) internal {
        uint256 before = tok.balanceOf(to);
        vm.prank(acct);
        (bool ok,) = address(diamond).call(_doorCall(door, to));
        assertTrue(ok, "the step runs");
        assertEq(tok.balanceOf(to) - before, 10 ether, "the wallet named is paid");
    }

    /// @dev Refused with exactly `err`, every balance and record as before.
    function _doorRefuses(uint256 door, address to, bytes memory err) internal {
        uint256 inVault = tok.balanceOf(address(vault));
        uint256 free = _depo().withdrawableNow(acct, K20, address(tok), 0);
        uint256 lending = LendingBalanceFacet(address(diamond)).getLendingBalance(acct, address(tok));
        (uint256 used,,,) = OutflowLimitViewFacet(address(diamond)).withdrawWindow(acct);
        vm.prank(acct);
        (bool ok, bytes memory why) = address(diamond).call(_doorCall(door, to));
        assertFalse(ok, "refused");
        assertEq(why, err, "by its own name");
        assertEq(tok.balanceOf(address(vault)), inVault, "nothing left the vault");
        assertEq(_depo().withdrawableNow(acct, K20, address(tok), 0), free, "free as before");
        assertEq(LendingBalanceFacet(address(diamond)).getLendingBalance(acct, address(tok)), lending, "lending as before");
        (uint256 usedAfter,,,) = OutflowLimitViewFacet(address(diamond)).withdrawWindow(acct);
        assertEq(usedAfter, used, "the limit as before");
    }

    function _stockDoors() internal {
        _deposit(acct, 200 ether);
        vm.startPrank(acct);
        LibTestOfferPost.addLendingBalance(address(diamond), address(tok), 100 ether);
        vm.stopPrank();
    }

    /// A change of address that comes into force between the owner's reading
    /// and the send is refused; the one in force, once named, is paid.
    function test_theEscapePaysOnlyTheAddressTheOwnerNames() public {
        P.requestRecovery(address(diamond), acct, acct, REC_KEY);
        vm.warp(vm.getBlockTimestamp() + 30 days);
        _stockDoors();
        address next = vm.addr(REC2_KEY);
        P.requestRecovery(address(diamond), acct, acct, REC2_KEY);
        uint256 inForceAt = vm.getBlockTimestamp() + 30 days;
        vm.warp(vm.getBlockTimestamp() + 20 days);
        _pauseToTheEscape();
        assertLt(vm.getBlockTimestamp(), inForceAt, "fixture: the change still waits");
        bytes4 differs = LibProtectedAccount.RecoveryAddressDiffers.selector;
        for (uint256 d; d < 3; ++d) {
            _doorRefuses(d, acct, abi.encodeWithSelector(differs, acct, rec));
            _doorRefuses(d, next, abi.encodeWithSelector(differs, next, rec));
            _doorPays(d, rec);
        }
        vm.warp(inForceAt);
        for (uint256 d; d < 3; ++d) {
            _doorRefuses(d, rec, abi.encodeWithSelector(differs, rec, next));
            _doorPays(d, next);
        }
    }

    /// With no address in force the owner's own wallet is the one to name.
    function test_theEscapeWithNoRecoveryAddressPaysTheOwnersWallet() public {
        _stockDoors();
        _pauseToTheEscape();
        for (uint256 d; d < 3; ++d) {
            _doorRefuses(
                d, stranger, abi.encodeWithSelector(LibVaultWithdraw.RecipientNotOwnWallet.selector, acct, stranger)
            );
            _doorPays(d, acct);
        }
    }

    /// Once the pause is over, a withdrawal naming the recovery address is
    /// refused: it is no ordinary recipient, with protected mode off or on.
    function test_afterTheEscapeTheRecoveryAddressIsNoRecipient() public {
        P.requestRecovery(address(diamond), acct, acct, REC_KEY);
        vm.warp(vm.getBlockTimestamp() + 30 days);
        _stockDoors();
        _pauseToTheEscape();
        AdminFacet(address(diamond)).unpause();
        bytes memory notOwn = abi.encodeWithSelector(LibVaultWithdraw.RecipientNotOwnWallet.selector, acct, rec);
        _doorRefuses(0, rec, abi.encodeWithSelector(LibProtectedAccount.EscapeClosed.selector, 0));
        _doorRefuses(1, rec, notOwn);
        _doorRefuses(2, rec, notOwn);
        P.enable(address(diamond), acct, DELAY);
        bytes memory notListed =
            abi.encodeWithSelector(LibProtectedAccount.RecipientNotAllowlisted.selector, acct, rec);
        _doorRefuses(1, rec, notListed);
        _doorRefuses(2, rec, notListed);
    }

    /// @notice The recovery address is paid only under a permission: the
    ///         limit's for an escape, the clawback's and the sweep's own
    ///         otherwise. With none, nothing leaves for any reason named.
    function test_theRecoveryAddressIsNotPaidWithoutThePermission() public {
        _escapeReady();
        VaultOutflowTypes.Outflow memory o;
        o.kind = VaultOutflowTypes.AssetKind.ERC20;
        o.asset = address(tok);
        o.amount = 50 ether;
        o.to = rec;
        o.class_ = VaultOutflowTypes.OutflowClass.Recovery;
        uint8[3] memory reasons = [OutflowReason.ESCAPE, OutflowReason.CLAWBACK, OutflowReason.RECOVERY_SWEEP];
        LibTestGuard.hold(address(diamond));
        for (uint256 i; i < reasons.length; ++i) {
            o.reason = reasons[i];
            vm.expectRevert(
                abi.encodeWithSelector(
                    LibWalletPayAuth.WalletPaymentWithoutLimit.selector, acct, address(tok), uint256(0), 50 ether
                )
            );
            vm.prank(address(diamond));
            VaultOutflowFacet(address(diamond)).vaultOutflow(acct, o);
        }
        // An escape never runs on the clawback's permission.
        o.reason = OutflowReason.ESCAPE;
        vm.expectRevert(
            abi.encodeWithSelector(
                LibWalletPayAuth.WalletPaymentWithoutLimit.selector, acct, address(tok), uint256(0), 50 ether
            )
        );
        vm.prank(address(diamond));
        LibTestWalletPass.run(
            address(diamond),
            WalletPassRunner.Pass(true, acct, K20, address(tok), 0, 50 ether),
            abi.encodeCall(VaultOutflowFacet.vaultOutflow, (acct, o))
        );
    }

    /// @notice A clawback pays at once past any limit, and the limit counts
    ///         nothing for it (VLT-056).
    /// A recovery ends the owner's looser withdrawal values and trusted
    /// addresses, in force too, on both lines; a tighter value stays.
    function test_aClawbackEndsTheOwnersLooserValuesAndTrust() public {
        LibTestOutflowLimit.set(address(diamond), 1_000e18, 250_000e18, 500_000e18);
        _protectWithRec();
        vm.startPrank(acct);
        vault.protect(abi.encodeCall(VaultOwnLimits.setOwnLimit, (0, 5_000e18, P.direct(acct))));
        vault.protect(abi.encodeCall(VaultOwnLimits.setOwnLimit, (2, 100_000e18, P.direct(acct))));
        vault.protect(abi.encodeCall(VaultOwnLimits.trustAddress, (acct, P.direct(acct))));
        vm.stopPrank();
        vm.warp(vm.getBlockTimestamp() + DELAY);
        OutflowLimitViewFacet lim = OutflowLimitViewFacet(address(diamond));
        (,, uint256 threshold,) = lim.withdrawWindow(acct);
        assertEq(threshold, 5_000e18, "in force");
        (address[] memory who,) = _trusted();
        assertEq(who.length, 1);

        _clawback(acct);
        (,, threshold,) = lim.withdrawWindow(acct);
        assertEq(threshold, 1_000e18, "the platform's again");
        assertEq(_ownValue(0), 1_000e18);
        assertEq(_ownValue(2), 100_000e18, "the tighter one stays");
        (, uint64[] memory from) = _trusted();
        assertEq(from[0], 0, "ended");
    }

    function _ownValue(uint8 kind) internal returns (uint256 v) {
        (v,,) = abi.decode(vault.limit(abi.encodeCall(VaultLimit.limitOwnValue, (kind))), (uint256, uint256, uint64));
    }

    function _trusted() internal returns (address[] memory who, uint64[] memory from) {
        return abi.decode(vault.limit(abi.encodeCall(VaultLimit.limitTrusted, ())), (address[], uint64[]));
    }

    function test_aClawbackIsNotCountedByTheLimit() public {
        _protectWithRec();
        _deposit(acct, 50 ether);
        LibTestOutflowLimit.set(address(diamond), 1e18, 1e18, 1e18);
        uint256 before = tok.balanceOf(address(vault));
        _clawback(acct);
        assertEq(before - tok.balanceOf(address(vault)), 50 ether, "paid whole");
        (uint256 used, uint256 reserved,,) = OutflowLimitViewFacet(address(diamond)).withdrawWindow(acct);
        assertEq(used + reserved, 0, "not counted");
    }

    /// @dev A marker the full read recorded for an adoption-banned owner,
    ///      then a screen that cannot be read.
    function _bannedMarkedThenUnreadable(MockSanctionsList m) internal {
        _banByAdoption(m);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(acct);
        assertTrue(ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(acct), "marked from the full read");
        m.setRevertOnRead(true);
    }

    function test_aClawbackOfABannedVaultWhoseOwnerIsMarkedGoesThroughWhileUnreadable() public {
        _withRole(R_STRANGER);
        _bannedMarkedThenUnreadable(_screenOn());
        _clawback(acct);
        assertEq(tok.balanceOf(rec), 100 ether, "the clawback paid the recovery address");
    }

    function test_anEscapeOfABannedVaultWhoseOwnerIsMarkedGoesThroughWhileUnreadable() public {
        MockSanctionsList m = _escapeReady();
        _bannedMarkedThenUnreadable(m);
        _pauseToTheEscape();
        uint256 before = tok.balanceOf(address(vault));
        _escape();
        assertEq(before - tok.balanceOf(address(vault)), 50 ether, "the escape paid out");
    }

    function test_aClawbackWithTheOwnerWalletConfirmedFlaggedIsRefusedWhileUnreadable() public {
        _withRole(R_STRANGER);
        MockSanctionsList m = _screenOn();
        m.setFlagged(acct, true);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(acct);
        m.setRevertOnRead(true);
        _expectProtectRevert(
            signerA,
            abi.encodeCall(VaultRecovery.clawback, (P.namedRecovery(vault), _assets(), P.direct(signerA))),
            abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, acct)
        );
        assertEq(tok.balanceOf(address(vault)), 100 ether, "nothing moved");
    }
}
