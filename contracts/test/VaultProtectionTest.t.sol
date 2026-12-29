// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultLimit} from "../src/vault/VaultLimit.sol";
import {LibVaultWaiting} from "../src/vault/LibVaultWaiting.sol";
import {LibVaultProtectionStorage} from "../src/vault/LibVaultProtectionStorage.sol";
import {VaultProtectionReads} from "../src/vault/VaultProtectionReads.sol";
import {VaultReplacement} from "../src/vault/VaultReplacement.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {VaultProtection} from "../src/vault/VaultProtection.sol";
import {VaultOwnLimits} from "../src/vault/VaultOwnLimits.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {VaultProtectionBase} from "../src/vault/VaultProtectionBase.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultOutflowTypes} from "../src/vault/VaultOutflowTypes.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibVaultLedger} from "../src/libraries/LibVaultLedger.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";

/// @dev Runs the Diamond-side ledger library over its own storage.
contract LedgerLibHarness {
    function adjust(address user, uint8 figure, address asset, uint256 tokenId, uint256 amount, bool up) external {
        LibVaultLedger.adjust(user, figure, asset, tokenId, amount, up);
    }

    function figures(address user, address asset, uint256 tokenId) external view returns (uint256, uint256, uint256) {
        return LibVaultLedger.figures(user, asset, tokenId);
    }

    function setVault(address user, address vault) external {
        LibVaipakam.storageSlot().userVaipakamVaults[user] = vault;
    }
}
import {LibTestProtection as P} from "./helpers/LibTestProtection.sol";

/// @dev A contract wallet that approves exactly the digests its acct key
///      signed (ERC-1271), as a Safe does.
contract MockContractWallet {
    address public immutable signer;

    constructor(address signer_) {
        signer = signer_;
    }

    function isValidSignature(bytes32 digest, bytes calldata sig) external view returns (bytes4) {
        (bytes32 r, bytes32 s, uint8 v) = abi.decode(sig, (bytes32, bytes32, uint8));
        return ecrecover(digest, v, r, s) == signer ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

/**
 * @title  VaultProtectionTest
 * @notice #3379 Stage B2 — protected mode held by the vault.
 *         - The vault is the only writer: the key's own call or its EIP-712
 *           signature (ERC-1271 for a contract wallet), bound to the chain,
 *           the vault, a per-purpose nonce and an expiry; a used, burned or
 *           expired signature is refused; the code refuses a direct call.
 *         - The allowlist waits its delay, can be cancelled by any signer,
 *           expires one delay after maturing, and carries the #3415 flag.
 *         - A lock (also signed and relayed by anyone, #3423) holds acct-class
 *           outflows at the vault and is applied on the platform.
 *         - A replacement moves the vault's acct record after the delay.
 */
contract VaultProtectionTest is SetupTest {
    uint32 internal constant DELAY = 3 days;
    uint256 internal constant OWNER_KEY = 0xA11CE;
    uint256 internal constant SIGNER_KEY = 0x5161;
    address internal acct;
    address internal signerA;
    address internal s2 = makeAddr("s2");
    address internal s3 = makeAddr("s3");
    address internal dest = makeAddr("dest");
    address internal relayer = makeAddr("relayer");
    address internal nominee = makeAddr("nominee");
    VaipakamVaultImplementation internal vault;
    VaultProtection internal code;

    function setUp() public {
        setupHelper();
        acct = vm.addr(OWNER_KEY);
        signerA = vm.addr(SIGNER_KEY);
        vault = P.vaultOf(address(diamond), acct);
        code = VaultProtection(vault.PROTECTION());
        P.enable(address(diamond), acct, DELAY);
    }

    /// @dev The Diamond asks for `o` in the vault's own record, and the
    ///      account's delay passes: a protected account's payment always waits.
    function _waited(VaultOutflowTypes.Outflow memory o) internal returns (uint256 id) {
        id = 1;
        vm.prank(address(diamond));
        vault.limit(abi.encodeCall(VaultLimit.limitAsk, (id, true, o.asset, o.tokenId, o.amount, o.to)));
        vm.warp(vm.getBlockTimestamp() + DELAY);
    }

    // ─── Signing helpers ────────────────────────────────────────────────

    function _domain() internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Vaipakam Vault"),
                keccak256("1"),
                block.chainid,
                address(vault)
            )
        );
    }

    function _sig(uint256 pk, bytes32 structHash) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", _domain(), structHash)));
        return abi.encodePacked(r, s, v);
    }

    function _signed(address key, uint64 expiry, bytes memory sig) internal pure returns (VaultProtectionBase.Auth memory a) {
        a.key = key;
        a.expiry = expiry;
        a.sig = sig;
    }

    function _addSig(address destination, uint256 nonce, uint64 expiry) internal view returns (bytes memory) {
        return _sig(OWNER_KEY, keccak256(abi.encode(code.ALLOWLIST_ADD_TYPEHASH(), destination, nonce, expiry)));
    }

    // ─── Who may write ──────────────────────────────────────────────────

    function test_theCodeRefusesADirectCall() public {
        vm.expectRevert(VaultProtectionBase.NotDelegateCall.selector);
        code.lock(P.direct(acct));
    }

    /// @dev #3379 B3 — the balance record's two guards: its code refuses a
    ///      direct call, and a vault runs a write only for its Diamond.
    function test_theLedgerRefusesADirectCall_andEveryCallerButTheDiamond() public {
        VaultLedger ledgerCode = VaultLedger(vault.LEDGER());
        vm.expectRevert(VaultLedger.NotDelegateCall.selector);
        ledgerCode.adjust(1, mockERC20, 0, 1 ether, true);

        bytes memory write = abi.encodeCall(VaultLedger.adjust, (1, mockERC20, 0, 1 ether, true));
        address stranger = makeAddr("ledgerStranger");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(VaultLedger.LedgerNotDiamond.selector, stranger));
        vault.ledger(write);
        vm.prank(acct);
        vm.expectRevert(abi.encodeWithSelector(VaultLedger.LedgerNotDiamond.selector, acct));
        vault.ledger(write);
    }

    /// @dev #3379 B3 — a write names a known figure and never lowers one
    ///      past what it holds: the record refuses loudly rather than
    ///      saturating, so a drifted booking upstream shows.
    function test_theLedgerRefusesAnUnknownFigureAndAnUnderflow() public {
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultLedger.LedgerFigureUnknown.selector, uint8(3)));
        vault.ledger(abi.encodeCall(VaultLedger.adjust, (3, mockERC20, 0, 1 ether, true)));

        vm.prank(address(diamond));
        vault.ledger(abi.encodeCall(VaultLedger.adjust, (1, mockERC20, 0, 2 ether, true)));
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(VaultLedger.LedgerUnderflow.selector, uint8(1), mockERC20, uint256(0), 3 ether, 2 ether)
        );
        vault.ledger(abi.encodeCall(VaultLedger.adjust, (1, mockERC20, 0, 3 ether, false)));
        // Lowering by exactly what it holds is fine.
        vm.prank(address(diamond));
        vault.ledger(abi.encodeCall(VaultLedger.adjust, (1, mockERC20, 0, 2 ether, false)));
    }

    /// @dev #3379 B3 — the vault's own check on an outflow to its owner:
    ///      free is what the platform put in less liens and held amounts,
    ///      and for an ERC-20 never more than the balance less those two.
    function test_theVaultsOwnFreeCheckRefusesMoreThanTheRecordOrTheBalance() public {
        ERC20Mock t = new ERC20Mock("T", "T", 18);
        t.mint(address(vault), 10 ether);
        vm.startPrank(address(diamond));
        vault.ledger(abi.encodeCall(VaultLedger.adjust, (0, address(t), 0, 10 ether, true)));
        vault.ledger(abi.encodeCall(VaultLedger.adjust, (1, address(t), 0, 3 ether, true)));
        vault.ledger(abi.encodeCall(VaultLedger.adjust, (2, address(t), 0, 1 ether, true)));
        vm.stopPrank();
        // Record: 10 put in, 3 liened, 1 held, so 6 free.
        vault.ledger(abi.encodeCall(VaultLedger.requireOwnerFree, (true, address(t), 0, 6 ether)));
        vm.expectRevert(
            abi.encodeWithSelector(VaultLedger.OutflowExceedsFree.selector, address(t), uint256(0), 7 ether, 6 ether)
        );
        vault.ledger(abi.encodeCall(VaultLedger.requireOwnerFree, (true, address(t), 0, 7 ether)));

        // The balance falls below the record: room is 6 - 4 = 2.
        vm.prank(address(vault));
        t.transfer(address(0xdead), 4 ether);
        vm.expectRevert(
            abi.encodeWithSelector(VaultLedger.OutflowExceedsFree.selector, address(t), uint256(0), 3 ether, 2 ether)
        );
        vault.ledger(abi.encodeCall(VaultLedger.requireOwnerFree, (true, address(t), 0, 3 ether)));
    }

    /// @dev #3379 B3 — the Diamond side of the record: a booking for an
    ///      account with no vault, and a record that cannot be read, are
    ///      refused by name.
    function test_theDiamondRefusesABookingWithNoVaultAndAnUnreadableRecord() public {
        LedgerLibHarness h = new LedgerLibHarness();
        address nobody = makeAddr("noVault");
        vm.expectRevert(abi.encodeWithSelector(LibVaultLedger.LedgerVaultMissing.selector, nobody));
        h.adjust(nobody, 0, mockERC20, 0, 1 ether, true);
        // A zero amount books nothing and asks for no vault.
        h.adjust(nobody, 0, mockERC20, 0, 0, true);
        // No vault reads as zeros.
        (uint256 tr,,) = h.figures(nobody, mockERC20, 0);
        assertEq(tr, 0);
        // A "vault" that has no record entry cannot be read.
        h.setVault(nobody, address(t0()));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLedger.LedgerReadFailed.selector, nobody));
        h.figures(nobody, mockERC20, 0);
    }

    function t0() private returns (ERC20Mock) {
        return new ERC20Mock("Z", "Z", 18);
    }

    function test_onlyTheOwnerKeyAddsADestination() public {
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.NotOwner.selector, relayer));
        vault.protect(abi.encodeCall(VaultOwnLimits.addAllowlisted, (dest, P.direct(relayer))));
        // Naming the acct without being it, and without a signature, fails.
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadSignature.selector, acct));
        vault.protect(abi.encodeCall(VaultOwnLimits.addAllowlisted, (dest, P.direct(acct))));
    }

    function test_aSignedAddIsRelayedOnce_andExpiresAndBurns() public {
        uint64 expiry = uint64(block.timestamp + 1 hours);
        bytes memory sig = _addSig(dest, 0, expiry);
        vm.prank(relayer);
        vault.protect(abi.encodeCall(VaultOwnLimits.addAllowlisted, (dest, _signed(acct, expiry, sig))));
        assertEq(vault.protectionNonce(acct, code.PURPOSE_ALLOWLIST_ADD()), 1, "the nonce is spent");
        // The same signature again is refused (its nonce is used).
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadSignature.selector, acct));
        vault.protect(abi.encodeCall(VaultOwnLimits.addAllowlisted, (makeAddr("d2"), _signed(acct, expiry, sig))));

        // An expired one is refused.
        bytes memory late = _addSig(makeAddr("d3"), 1, expiry);
        vm.warp(expiry + 1);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.SignatureExpired.selector, expiry));
        vault.protect(abi.encodeCall(VaultOwnLimits.addAllowlisted, (makeAddr("d3"), _signed(acct, expiry, late))));

        // The acct burns nonce 1: a signature given with it is void.
        uint64 e2 = uint64(vm.getBlockTimestamp() + 1 hours);
        bytes memory burned = _addSig(makeAddr("d4"), 1, e2);
        uint8 addPurpose = code.PURPOSE_ALLOWLIST_ADD();
        vm.prank(acct);
        vault.protect(abi.encodeCall(VaultProtection.burnNonce, (addPurpose)));
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadSignature.selector, acct));
        vault.protect(abi.encodeCall(VaultOwnLimits.addAllowlisted, (makeAddr("d4"), _signed(acct, e2, burned))));
    }

    function test_aSignatureIsBoundToTheChainAndTheVault() public {
        uint64 expiry = uint64(block.timestamp + 1 hours);
        bytes memory sig = _addSig(dest, 0, expiry);
        vm.chainId(block.chainid + 1);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadSignature.selector, acct));
        vault.protect(abi.encodeCall(VaultOwnLimits.addAllowlisted, (dest, _signed(acct, expiry, sig))));
    }

    function test_aContractWalletOwnerSignsThroughErc1271() public {
        MockContractWallet wallet = new MockContractWallet(vm.addr(OWNER_KEY));
        VaipakamVaultImplementation wv = P.vaultOf(address(diamond), address(wallet));
        P.enable(address(diamond), address(wallet), DELAY);
        uint64 expiry = uint64(block.timestamp + 1 hours);
        bytes32 h = keccak256(abi.encode(code.ALLOWLIST_ADD_TYPEHASH(), dest, uint256(0), expiry));
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Vaipakam Vault"),
                keccak256("1"),
                block.chainid,
                address(wv)
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OWNER_KEY, keccak256(abi.encodePacked("\x19\x01", domain, h)));
        vm.prank(relayer);
        wv.protect(abi.encodeCall(VaultOwnLimits.addAllowlisted, (dest, _signed(address(wallet), expiry, abi.encode(r, s, v)))));
        assertGt(VaultProtectionReads(address(wv)).allowEntry(dest).readyAt, 0, "the contract wallet's signature was accepted");
    }

    // ─── Allowlist ──────────────────────────────────────────────────────

    function test_aDestinationWaitsItsDelay_anySignerCancels_andItExpires() public {
        P.addSigner(address(diamond), acct, acct, signerA, DELAY);
        P.call(address(diamond), acct, acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (dest, P.direct(acct))));
        vm.expectRevert();
        P.applyAllowed(address(diamond), acct, dest);
        P.call(address(diamond), acct, signerA, abi.encodeCall(VaultOwnLimits.cancelAllowlisted, (dest, P.direct(signerA))));
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(0)));
        P.applyAllowed(address(diamond), acct, dest);

        // Asked again and left past its window: it expired.
        P.call(address(diamond), acct, acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (dest, P.direct(acct))));
        vm.warp(block.timestamp + 2 * DELAY + 1);
        vm.expectRevert();
        P.applyAllowed(address(diamond), acct, dest);
    }

    function test_theVaultPaysOnlyAFinalizedDestination() public {
        ERC20Mock t = new ERC20Mock("T", "T", 18);
        t.mint(address(vault), 10 ether);
        // The vault pays its owner only what its own balance record shows
        // free (#3379 B3), so the deposit is booked there as the Diamond
        // books every arrival.
        vm.prank(address(diamond));
        vault.ledger(abi.encodeCall(VaultLedger.adjust, (0, address(t), 0, 10 ether, true)));
        VaultOutflowTypes.Outflow memory o;
        o.class_ = VaultOutflowTypes.OutflowClass.OwnerAllowlisted;
        o.kind = VaultOutflowTypes.AssetKind.ERC20;
        o.asset = address(t);
        o.amount = 1 ether;
        o.to = dest;
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(
                VaipakamVaultImplementation.OutflowDestinationRefused.selector, VaultOutflowTypes.OutflowClass.OwnerAllowlisted, dest
            )
        );
        vault.transferOut(o);
        P.allow(address(diamond), acct, acct, dest, DELAY);
        o.ref = _waited(o);
        vm.prank(address(diamond));
        vault.transferOut(o);
        assertEq(t.balanceOf(dest), 1 ether, "a finalized destination is paid");
    }

    /// @dev #3379 B3 — the vault's own check on an owner outflow
    ///      (`VaultLedger.requireOwnerFree`): it takes only what its record
    ///      shows free (tracked less liened less held), and for an ERC-20 no
    ///      more than its balance less those two. Asking one unit more is
    ///      refused by name with the figure it found.
    function test_anOwnerOutflowTakesOnlyWhatTheVaultRecordShowsFree() public {
        ERC20Mock t = new ERC20Mock("T", "T", 18);
        t.mint(address(vault), 10 ether);
        vm.startPrank(address(diamond));
        vault.ledger(abi.encodeCall(VaultLedger.adjust, (0, address(t), 0, 10 ether, true)));
        vault.ledger(abi.encodeCall(VaultLedger.adjust, (1, address(t), 0, 4 ether, true)));
        vault.ledger(abi.encodeCall(VaultLedger.adjust, (2, address(t), 0, 3 ether, true)));
        vm.stopPrank();
        P.allow(address(diamond), acct, acct, dest, DELAY);
        VaultOutflowTypes.Outflow memory o;
        o.class_ = VaultOutflowTypes.OutflowClass.OwnerAllowlisted;
        o.kind = VaultOutflowTypes.AssetKind.ERC20;
        o.asset = address(t);
        o.to = dest;

        o.amount = 3 ether + 1;
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(VaultLedger.OutflowExceedsFree.selector, address(t), 0, 3 ether + 1, 3 ether)
        );
        vault.transferOut(o);

        // The balance binds when it is below the record: 1 left after the
        // 7 the liens and holds keep, though the record still says 3.
        vm.prank(address(vault));
        t.transfer(makeAddr("elsewhere"), 2 ether);
        o.amount = 1 ether + 1;
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(VaultLedger.OutflowExceedsFree.selector, address(t), 0, 1 ether + 1, 1 ether)
        );
        vault.transferOut(o);

        o.amount = 1 ether;
        o.ref = _waited(o);
        vm.prank(address(diamond));
        vault.transferOut(o);
        assertEq(t.balanceOf(dest), 1 ether, "exactly the free amount is paid");
    }

    function test_3415_aDestinationVerifiesItself() public {
        P.call(address(diamond), acct, acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (dest, P.direct(acct))));
        assertFalse(VaultProtectionReads(address(vault)).allowEntry(dest).verified);
        // Someone else cannot verify for it.
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadSignature.selector, dest));
        vault.protect(abi.encodeCall(VaultOwnLimits.verifyDestination, (acct, address(diamond), P.direct(dest))));
        P.verify(address(diamond), acct, dest);
        assertTrue(VaultProtectionReads(address(vault)).allowEntry(dest).verified, "the destination's own call verifies it");
    }

    /// @dev Owner security review of #3489 — a verification belongs to one
    ///      request: a cancelled request cannot be verified, its mark does not
    ///      carry to a new request, and a request a lock voided cannot be
    ///      verified either.
    function test_aVerificationBelongsToItsOwnRequest() public {
        P.call(address(diamond), acct, acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (dest, P.direct(acct))));
        P.verify(address(diamond), acct, dest);
        assertTrue(VaultProtectionReads(address(vault)).allowEntry(dest).verified, "fixture: verified");
        P.call(address(diamond), acct, acct, abi.encodeCall(VaultOwnLimits.cancelAllowlisted, (dest, P.direct(acct))));
        assertFalse(VaultProtectionReads(address(vault)).allowEntry(dest).verified, "a cancel clears the mark");
        vm.prank(dest);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadDestination.selector, dest));
        vault.protect(abi.encodeCall(VaultOwnLimits.verifyDestination, (acct, address(diamond), P.direct(dest))));
        // A new request starts unverified.
        P.call(address(diamond), acct, acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (dest, P.direct(acct))));
        assertFalse(VaultProtectionReads(address(vault)).allowEntry(dest).verified, "a new request is confirmed afresh");
        // A lock voids the pending request: it can no longer be verified.
        vm.prank(acct);
        vault.protect(abi.encodeCall(VaultProtection.lock, (P.direct(acct))));
        vm.prank(dest);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadDestination.selector, dest));
        vault.protect(abi.encodeCall(VaultOwnLimits.verifyDestination, (acct, address(diamond), P.direct(dest))));
    }

    /// @dev Codex #3489 r16 — a destination's signed verification names the
    ///      addition request it was given for: one withheld from a cancelled
    ///      request cannot verify the next, and a fresh one for the new
    ///      request does.
    function test_aSignedVerificationNamesItsRequest() public {
        uint256 destKey = 0xD357;
        address d = vm.addr(destKey);
        P.call(address(diamond), acct, acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (d, P.direct(acct))));
        uint64 expiry = uint64(block.timestamp + 1 days);
        uint64 first = VaultProtectionReads(address(vault)).allowEntry(d).request;
        bytes memory oldSig = _sig(
            destKey, keccak256(abi.encode(code.VERIFY_TYPEHASH(), acct, address(diamond), first, uint256(0), expiry))
        );
        P.call(address(diamond), acct, acct, abi.encodeCall(VaultOwnLimits.cancelAllowlisted, (d, P.direct(acct))));
        P.call(address(diamond), acct, acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (d, P.direct(acct))));
        uint64 second = VaultProtectionReads(address(vault)).allowEntry(d).request;
        assertGt(second, first, "a new request number");
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadSignature.selector, d));
        vault.protect(abi.encodeCall(VaultOwnLimits.verifyDestination, (acct, address(diamond), _signed(d, expiry, oldSig))));
        bytes memory newSig = _sig(
            destKey, keccak256(abi.encode(code.VERIFY_TYPEHASH(), acct, address(diamond), second, uint256(0), expiry))
        );
        vm.prank(relayer);
        vault.protect(abi.encodeCall(VaultOwnLimits.verifyDestination, (acct, address(diamond), _signed(d, expiry, newSig))));
        assertTrue(VaultProtectionReads(address(vault)).allowEntry(d).verified, "the signature for this request verifies it");
    }

    // ─── Lock (#3423) ───────────────────────────────────────────────────

    function test_aSignedLockIsRelayedByAnyone_andHoldsOwnerOutflows() public {
        P.addSigner(address(diamond), acct, acct, signerA, DELAY);
        uint64 expiry = uint64(block.timestamp + 1 days);
        bytes memory sig = _sig(SIGNER_KEY, keccak256(abi.encode(code.LOCK_TYPEHASH(), uint256(0), expiry)));
        vm.prank(relayer);
        vault.protect(abi.encodeCall(VaultProtection.lock, (_signed(signerA, expiry, sig))));
        (, bool locked,,,,,) = vault.protectionState();
        assertTrue(locked, "locked by the relayed signature");
        // A used lock signature is refused.
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadSignature.selector, signerA));
        vault.protect(abi.encodeCall(VaultProtection.lock, (_signed(signerA, expiry, sig))));

        VaultOutflowTypes.Outflow memory o;
        o.class_ = VaultOutflowTypes.OutflowClass.Owner;
        o.kind = VaultOutflowTypes.AssetKind.ERC20;
        o.asset = address(mockERC20);
        o.amount = 1;
        o.to = acct;
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(
                VaipakamVaultImplementation.OutflowDestinationRefused.selector, VaultOutflowTypes.OutflowClass.Owner, acct
            )
        );
        vault.transferOut(o);

        // The lock applied its platform side in the same transaction (Codex
        // #3489 r9), so there is nothing left to apply; the unlock waits the delay.
        vm.expectRevert(LibProtectedAccount.ChangeNotRequested.selector);
        ProtectedAccountFacet(address(diamond)).applyProtection(acct);
        P.requestUnlock(address(diamond), acct, acct);
        vm.warp(block.timestamp + DELAY);
        P.applySettings(address(diamond), acct);
        (, locked,,,,,) = vault.protectionState();
        assertFalse(locked);
    }

    function test_onlyTheDiamondLocksForThePlatform() public {
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.NotOwnerOrSigner.selector, relayer));
        vault.protect(abi.encodeCall(VaultProtection.lockByPlatform, (relayer)));
    }

    // ─── Replacement ────────────────────────────────────────────────────

    function test_theOwnersReplacementMovesTheOwnerRecordAfterTheDelay() public {
        P.propose(address(diamond), acct, acct, nominee);
        vm.expectRevert();
        P.completeReplacement(address(diamond), acct);
        vm.warp(block.timestamp + DELAY);
        P.completeReplacement(address(diamond), acct);
        assertEq(vault.vaultOwner(), nominee, "the acct record follows the replacement");
        assertEq(vault.vaultCreationOwner(), acct, "the vault stays the one created for the account");
        assertEq(LibProtectedAccountProbe.manager(address(diamond), acct), nominee);
        address[] memory managed = ProtectedAccountFacet(address(diamond)).getRetiredAccountsOf(nominee);
        assertEq(managed.length, 1);
        assertEq(managed[0], acct);
    }

    function test_aSignerMajorityReplacementWaitsTheDelayFromTheMajority() public {
        P.addSigner(address(diamond), acct, acct, signerA, DELAY);
        P.addSigner(address(diamond), acct, acct, s2, DELAY);
        P.addSigner(address(diamond), acct, acct, s3, DELAY);
        P.propose(address(diamond), acct, signerA, nominee);
        (,, uint64 readyAt,,) = VaultProtectionReads(address(vault)).replacementProposal();
        assertEq(readyAt, 0, "one of three is no majority");
        P.approve(address(diamond), acct, s2, nominee);
        (,, readyAt,,) = VaultProtectionReads(address(vault)).replacementProposal();
        assertEq(readyAt, block.timestamp + DELAY, "the delay starts at the majority");
        vm.warp(block.timestamp + DELAY);
        P.completeReplacement(address(diamond), acct);
        assertEq(vault.vaultOwner(), nominee);
    }

    function test_theOwnerCannotRedirectARecoveryUnderASignerLock() public {
        P.addSigner(address(diamond), acct, acct, signerA, DELAY);
        P.lock(address(diamond), acct, signerA);
        vm.prank(acct);
        vm.expectRevert(VaultProtectionBase.OwnerBlockedBySignerLock.selector);
        vault.protect(abi.encodeCall(VaultReplacement.replacement, (uint8(1), makeAddr("thief2"), P.direct(acct))));
    }

    // ─── Codex #3489 round 1 ─────────────────────────────────────────────

    /// @dev Each operation has its own typehash: a signed cancel of an unlock
    ///      (protective) can never be submitted as an unlock request.
    function test_aSignedCancelIsNeverARequest() public {
        P.lock(address(diamond), acct, acct);
        uint64 expiry = uint64(vm.getBlockTimestamp() + 1 hours);
        uint8 unlock = code.SETTINGS_UNLOCK();
        bytes memory cancelSig =
            _sig(OWNER_KEY, keccak256(abi.encode(code.SETTING_CANCEL_TYPEHASH(), unlock, uint256(0), expiry)));
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadSignature.selector, acct));
        vault.protect(abi.encodeCall(VaultProtection.requestUnlock, (_signed(acct, expiry, cancelSig))));
        // The same message signed under the settings typehash (the old shape)
        // is not a cancel either.
        bytes memory requestSig = _sig(
            OWNER_KEY, keccak256(abi.encode(code.SETTINGS_TYPEHASH(), unlock, uint256(0), uint256(0), expiry))
        );
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadSignature.selector, acct));
        vault.protect(abi.encodeCall(VaultProtection.cancelSetting, (unlock, _signed(acct, expiry, requestSig))));
    }

    /// @dev A cancel of a pending addition is not a removal, nor the reverse.
    function test_anAllowlistCancelIsNeverARemoval() public {
        P.allow(address(diamond), acct, acct, dest, DELAY);
        uint64 expiry = uint64(vm.getBlockTimestamp() + 1 hours);
        bytes memory cancelSig =
            _sig(OWNER_KEY, keccak256(abi.encode(code.ALLOWLIST_CANCEL_TYPEHASH(), dest, uint256(0), expiry)));
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadSignature.selector, acct));
        vault.protect(abi.encodeCall(VaultOwnLimits.removeAllowlisted, (dest, _signed(acct, expiry, cancelSig))));
    }

    /// @dev Codex #3489 r2 — a signed replacement cancel names the proposal
    ///      (nominee and round): one held for an earlier proposal never
    ///      aborts a later one, even a re-proposal of the same nominee.
    function test_aHeldCancelNeverAbortsALaterProposal() public {
        P.addSigner(address(diamond), acct, acct, signerA, DELAY);
        P.propose(address(diamond), acct, acct, nominee);
        uint64 expiry = uint64(vm.getBlockTimestamp() + 1 hours);
        uint8 purpose = code.PURPOSE_REPLACEMENT();
        uint256 n = vault.protectionNonce(signerA, purpose);
        uint8 cancel = code.REPLACE_CANCEL();
        bytes memory held = _sig(
            SIGNER_KEY, keccak256(abi.encode(code.REPLACEMENT_TYPEHASH(), cancel, nominee, uint32(1), n, expiry))
        );
        P.propose(address(diamond), acct, acct, nominee); // round 2, same nominee
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadSignature.selector, signerA));
        vault.protect(abi.encodeCall(VaultReplacement.replacement, (cancel, nominee, _signed(signerA, expiry, held))));
        // Signed for the proposal in force, it cancels.
        bytes memory current = _sig(
            SIGNER_KEY, keccak256(abi.encode(code.REPLACEMENT_TYPEHASH(), cancel, nominee, uint32(2), n, expiry))
        );
        vm.prank(relayer);
        vault.protect(abi.encodeCall(VaultReplacement.replacement, (cancel, nominee, _signed(signerA, expiry, current))));
        (address pending,,,,) = VaultProtectionReads(address(vault)).replacementProposal();
        assertEq(pending, address(0), "cancelled");
    }

    /// @dev Codex #3489 r3 — an approval is bound to its round too: one
    ///      withheld from a cancelled proposal is refused after the same
    ///      nominee is proposed again.
    function test_aHeldApprovalNeverCountsForALaterProposal() public {
        address[3] memory more = [signerA, s2, s3];
        for (uint256 i; i < 3; ++i) P.addSigner(address(diamond), acct, acct, more[i], DELAY);
        P.propose(address(diamond), acct, s2, nominee); // round 1, by a signer
        uint8 approve = code.REPLACE_APPROVE();
        uint64 expiry = uint64(vm.getBlockTimestamp() + 1 hours);
        uint256 n = vault.protectionNonce(signerA, code.PURPOSE_REPLACEMENT());
        bytes memory held =
            _sig(SIGNER_KEY, keccak256(abi.encode(code.REPLACEMENT_TYPEHASH(), approve, nominee, uint32(1), n, expiry)));
        P.call(address(diamond), acct, s3, abi.encodeCall(VaultReplacement.replacement, (code.REPLACE_CANCEL(), nominee, P.direct(s3))));
        P.propose(address(diamond), acct, s2, nominee); // round 2, same nominee
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadSignature.selector, signerA));
        vault.protect(abi.encodeCall(VaultReplacement.replacement, (approve, nominee, _signed(signerA, expiry, held))));
    }

    /// @dev A cancel naming another nominee is refused on-chain too.
    function test_aCancelNamingAnotherNomineeIsRefused() public {
        P.propose(address(diamond), acct, acct, nominee);
        uint8 cancel = code.REPLACE_CANCEL();
        vm.prank(acct);
        vm.expectRevert(VaultProtectionBase.NoProposal.selector);
        vault.protect(abi.encodeCall(VaultReplacement.replacement, (cancel, relayer, P.direct(acct))));
    }

    /// @dev A verification must name this vault's account and Diamond.
    function test_aVerificationNamingAnotherAccountOrDiamondIsRefused() public {
        P.call(address(diamond), acct, acct, abi.encodeCall(VaultOwnLimits.addAllowlisted, (dest, P.direct(acct))));
        vm.prank(dest);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadDestination.selector, dest));
        vault.protect(abi.encodeCall(VaultOwnLimits.verifyDestination, (relayer, address(diamond), P.direct(dest))));
        vm.prank(dest);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadDestination.selector, dest));
        vault.protect(abi.encodeCall(VaultOwnLimits.verifyDestination, (acct, relayer, P.direct(dest))));
        assertFalse(VaultProtectionReads(address(vault)).allowEntry(dest).verified);
    }

    // ─── Codex #3489 round 5 ─────────────────────────────────────────────

    /// @dev A lock the platform never saw lifted (an unlock finalized at the
    ///      vault with no apply) followed by a second lock still runs the
    ///      platform's lock effects: the co-sign switch-off asked in between
    ///      is dropped, because the Diamond counts locks, not the lock bit.
    function test_r5_aLockAfterAnUnseenUnlockStillVoidsWhatWasAskedBetween() public {
        P.addSigner(address(diamond), acct, acct, signerA, DELAY);
        ProtectedAccountFacet prot = ProtectedAccountFacet(address(diamond));
        vm.prank(acct);
        prot.setRequireCosign(acct, true);
        P.lock(address(diamond), acct, acct); // locked and applied
        P.requestUnlock(address(diamond), acct, acct);
        vm.warp(block.timestamp + DELAY);
        P.applySettings(address(diamond), acct); // unlocked; the platform not told
        (, bool locked,,,,,) = vault.protectionState();
        assertFalse(locked, "fixture: unlocked at the vault");
        vm.prank(acct);
        prot.setRequireCosign(acct, false);
        (,, uint64 offAt) = prot.getProtection(acct);
        assertGt(offAt, 0, "fixture: a co-sign switch-off waits");

        P.lock(address(diamond), acct, acct); // a second lock, then applied
        (,, offAt) = prot.getProtection(acct);
        assertEq(offAt, 0, "the second lock drops the switch-off asked since the first");
        assertEq(vault.protectionLockCount(), 2, "the vault counts both locks");
    }

    /// @dev A signer's removal lapses as every other change that waited: the
    ///      signer stays, and the owner asks again.
    /// @custom:spec VLT-411 extra
    function test_aSignerRemovalLapsesOneDelayAfterItsWait() public {
        P.addSigner(address(diamond), acct, acct, signerA, DELAY);
        uint8 remove = code.SIGNER_REMOVE();
        bytes memory ask = abi.encodeCall(VaultProtection.signerChange, (remove, signerA, P.direct(acct)));
        P.call(address(diamond), acct, acct, ask);
        uint256 at = vm.getBlockTimestamp();
        vm.warp(at + 2 * uint256(DELAY) + 1);
        vm.expectRevert(abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(at + 2 * uint256(DELAY))));
        P.applySigner(address(diamond), acct, signerA);
        assertTrue(VaultProtectionReads(address(vault)).signerEntry(signerA).active, "still a signer");
        P.call(address(diamond), acct, acct, ask);
        vm.warp(vm.getBlockTimestamp() + 2 * uint256(DELAY));
        P.applySigner(address(diamond), acct, signerA);
        assertFalse(VaultProtectionReads(address(vault)).signerEntry(signerA).active, "applied on its last day");
    }

    /// @dev A replaced account's protection is permanent: the manager cannot
    ///      ask to switch it off (its payouts keep the vault routing and the
    ///      delay).
    function test_r5_aReplacedAccountCannotSwitchProtectionOff() public {
        P.propose(address(diamond), acct, acct, nominee);
        vm.warp(block.timestamp + DELAY);
        P.completeReplacement(address(diamond), acct);
        vm.warp(block.timestamp + DELAY + 1); // past the cool-down
        vm.prank(nominee);
        vm.expectRevert(VaultProtectionBase.RetiredAccount.selector);
        vault.protect(abi.encodeCall(VaultProtection.requestDisable, (P.direct(nominee))));
    }

    /// @dev One manager may hold several replaced accounts; each stays listed.
    function test_r5_aManagerOfTwoReplacedAccountsKeepsBoth() public {
        address other = makeAddr("otherAccount");
        P.enable(address(diamond), other, DELAY);
        P.propose(address(diamond), acct, acct, nominee);
        P.propose(address(diamond), other, other, nominee);
        vm.warp(block.timestamp + DELAY);
        P.completeReplacement(address(diamond), acct);
        P.completeReplacement(address(diamond), other);
        address[] memory managed = ProtectedAccountFacet(address(diamond)).getRetiredAccountsOf(nominee);
        assertEq(managed.length, 2, "both accounts are listed for the manager");
        assertTrue((managed[0] == acct && managed[1] == other) || (managed[0] == other && managed[1] == acct));
    }
}

/// @dev The Diamond's manager read, as the app makes it.
library LibProtectedAccountProbe {
    function manager(address diamond, address account) internal returns (address) {
        return P.vaultOf(diamond, account).vaultOwner();
    }
}
