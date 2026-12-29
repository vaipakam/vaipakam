// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {MulticallFacet} from "../src/facets/MulticallFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {SafetyStepFacet} from "../src/facets/SafetyStepFacet.sol";
import {VaultPayoutFacet} from "../src/facets/VaultPayoutFacet.sol";
import {OutflowLimitConfig} from "../src/governance/OutflowLimitConfig.sol";
import {LibOutflowLimitBounds} from "../src/governance/LibOutflowLimitBounds.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibSafetyStep} from "../src/libraries/LibSafetyStep.sol";
import {VaultProtection} from "../src/vault/VaultProtection.sol";
import {LibTestProtection as P} from "./helpers/LibTestProtection.sol";
import {OutflowLimitBase} from "./helpers/OutflowLimitBase.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";

/// @dev A contract wallet that accepts only the digests it approved.
contract PayoutSignerWallet {
    mapping(bytes32 => bool) public approved;

    function approve(bytes32 digest) external {
        approved[digest] = true;
    }

    function isValidSignature(bytes32 digest, bytes calldata) external view returns (bytes4) {
        return approved[digest] ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

/// @title  SafetyPayoutStepTest
/// @notice VLT-181 and VLT-512: a co-signature and a cancel of a waiting
///         payout, signed by an account's signer and sent by anyone, keep
///         every rule of the signer's own call.
contract SafetyPayoutStepTest is OutflowLimitBase {
    uint32 constant DELAY = 2 days;
    uint256 constant KEY1 = 0x51;
    uint256 constant KEY2 = 0x52;
    uint256 constant ROOM = 100_000 ether;
    address constant SENDER = address(0x5E4D);

    address s1;
    address s2;
    address friend = makeAddr("friend");
    SafetyStepFacet step;
    MockSanctionsList list;

    function setUp() public override {
        super.setUp();
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](2);
        cuts[0] = _cut(type(SafetyStepFacet).name, helperTest.getSafetyStepFacetSelectors());
        cuts[1] = _cut(type(MulticallFacet).name, helperTest.getMulticallFacetSelectors());
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        step = SafetyStepFacet(address(diamond));
        list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        s1 = vm.addr(KEY1);
        s2 = vm.addr(KEY2);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    /// @dev Protected, two signers, the co-sign setting on, `amount` waiting.
    function _fixture(uint256 amount) internal returns (uint256 id) {
        return _fixtureWith(amount, s1);
    }

    function _fixtureWith(uint256 amount, address first) internal returns (uint256 id) {
        _deposit(user, token, amount);
        P.enable(address(diamond), user, DELAY);
        P.addSigner(address(diamond), user, user, first, DELAY);
        P.addSigner(address(diamond), user, user, s2, DELAY);
        vm.prank(user);
        ProtectedAccountFacet(address(diamond)).setRequireCosign(user, true);
        id = _withdraw(user, token, amount);
        vm.warp(_row(id).releaseAt);
    }

    function _cosignMsg(address signer, uint256 id) internal view returns (LibSafetyStep.SafetyCosignPayout memory m) {
        m = LibSafetyStep.SafetyCosignPayout({
            signer: signer,
            account: user,
            payoutId: id,
            kind: K20,
            asset: address(token),
            tokenId: 0,
            maxAmount: _row(id).amount,
            recipient: user,
            nonce: 1,
            deadline: vm.getBlockTimestamp() + 10 minutes
        });
    }

    function _cancelMsg(address signer, uint256 id) internal view returns (LibSafetyStep.SafetyCancelPayout memory m) {
        m = LibSafetyStep.SafetyCancelPayout({
            signer: signer,
            account: user,
            payoutId: id,
            nonce: 2,
            deadline: vm.getBlockTimestamp() + 10 minutes
        });
    }

    function _sign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _sig(uint256 key, LibSafetyStep.SafetyCosignPayout memory m) internal view returns (bytes memory) {
        return _sign(key, step.hashSafetyCosignPayout(m));
    }

    function _sig(uint256 key, LibSafetyStep.SafetyCancelPayout memory m) internal view returns (bytes memory) {
        return _sign(key, step.hashSafetyCancelPayout(m));
    }

    function _cosignExpecting(uint256 key, LibSafetyStep.SafetyCosignPayout memory m, bytes memory err) internal {
        bytes memory sig = _sig(key, m);
        vm.expectRevert(err);
        vm.prank(SENDER);
        step.runSafetyCosignPayout(m, sig);
    }

    function _cancelExpecting(uint256 key, LibSafetyStep.SafetyCancelPayout memory m, bytes memory err) internal {
        bytes memory sig = _sig(key, m);
        vm.expectRevert(err);
        vm.prank(SENDER);
        step.runSafetyCancelPayout(m, sig);
    }

    function _differs(uint256 id) internal view returns (bytes memory) {
        return abi.encodeWithSelector(
            SafetyStepFacet.SafetyStepPayoutDiffers.selector, id, user, K20, address(token), uint256(0), user
        );
    }

    // ─── Both work, sent by anyone ───────────────────────────────────────

    function test_cosign_sentByAnyone_countsAsTheSignersOwn() public {
        uint256 id = _fixture(500 ether);
        LibSafetyStep.SafetyCosignPayout memory m = _cosignMsg(s1, id);
        bytes memory sig = _sig(KEY1, m);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.CosignRequired.selector, id));
        _pay().releasePayout(id);

        vm.expectEmit(true, true, true, true, address(diamond));
        emit SafetyStepFacet.SafetyPayoutStepRun(s1, user, id, 3, m.nonce, SENDER);
        vm.prank(SENDER);
        step.runSafetyCosignPayout(m, sig);
        assertTrue(_row(id).cosigned, "it counts");

        uint256 before = token.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - before, 500 ether);
    }

    function test_cancel_sentByAnyone_leavesTheAssetInTheVault() public {
        uint256 id = _fixture(500 ether);
        LibSafetyStep.SafetyCancelPayout memory m = _cancelMsg(s2, id);
        bytes memory sig = _sig(KEY2, m);
        uint256 before = token.balanceOf(user);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit SafetyStepFacet.SafetyPayoutStepRun(s2, user, id, 4, m.nonce, SENDER);
        vm.prank(SENDER);
        step.runSafetyCancelPayout(m, sig);
        assertEq(_pay().getOpenPayoutCount(), 0);
        assertEq(token.balanceOf(user), before, "nothing left the vault");
        assertEq(_depo().freeHolding(user, K20, address(token), 0), 500 ether, "and it is free again");
    }

    function test_contractWallet_signsBoth() public {
        PayoutSignerWallet w = new PayoutSignerWallet();
        uint256 id = _fixtureWith(500 ether, address(w));
        LibSafetyStep.SafetyCosignPayout memory m = _cosignMsg(address(w), id);
        vm.expectRevert(abi.encodeWithSelector(SafetyStepFacet.SafetyStepBadSignature.selector, address(w)));
        step.runSafetyCosignPayout(m, "");
        w.approve(step.hashSafetyCosignPayout(m));
        vm.prank(SENDER);
        step.runSafetyCosignPayout(m, "");
        assertTrue(_row(id).cosigned);

        LibSafetyStep.SafetyCancelPayout memory c = _cancelMsg(address(w), id);
        w.approve(step.hashSafetyCancelPayout(c));
        vm.prank(SENDER);
        step.runSafetyCancelPayout(c, "");
        assertEq(_pay().getOpenPayoutCount(), 0);
    }

    /// A payout released in part has less waiting than was approved, so the
    /// second signer's co-signature of it still stands.
    function test_secondSigner_cosignsAfterAPartRelease() public {
        cfg.propose(LibOutflowLimitBounds.Param.VaultRoom, uint128(ROOM), 24 hours);
        uint256 id = _fixture(250_000 ether);
        LibSafetyStep.SafetyCosignPayout memory second = _cosignMsg(s2, id);
        second.deadline = vm.getBlockTimestamp() + 30 days;
        LibSafetyStep.SafetyCosignPayout memory first = _cosignMsg(s1, id);
        step.runSafetyCosignPayout(first, _sig(KEY1, first));
        _pay().releasePayout(id);
        assertEq(_row(id).amount, 250_000 ether - ROOM, "a part was paid");

        step.runSafetyCosignPayout(second, _sig(KEY2, second));
        P.call(
            address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(3), s1, P.direct(user)))
        );
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.applySigner(address(diamond), user, s1);
        assertTrue(_row(id).cosigned, "the second one's own counts");
    }

    // ─── What is refused ─────────────────────────────────────────────────

    function test_oneTypeIsNotTheOther() public {
        uint256 id = _fixture(500 ether);
        LibSafetyStep.SafetyCosignPayout memory m = _cosignMsg(s1, id);
        LibSafetyStep.SafetyCancelPayout memory c = _cancelMsg(s1, id);
        bytes memory asCancel = _sig(KEY1, c);
        bytes memory asCosign = _sig(KEY1, m);
        bytes memory bad = abi.encodeWithSelector(SafetyStepFacet.SafetyStepBadSignature.selector, s1);
        vm.expectRevert(bad);
        step.runSafetyCosignPayout(m, asCancel);
        vm.expectRevert(bad);
        step.runSafetyCancelPayout(c, asCosign);
    }

    function test_cosign_statesTheWholePayment() public {
        uint256 id = _fixture(500 ether);
        LibSafetyStep.SafetyCosignPayout memory m = _cosignMsg(s1, id);
        m.asset = address(bare);
        _cosignExpecting(KEY1, m, _differs(id));
        m = _cosignMsg(s1, id);
        m.recipient = friend;
        _cosignExpecting(KEY1, m, _differs(id));
        m = _cosignMsg(s1, id);
        m.kind = K721;
        _cosignExpecting(KEY1, m, _differs(id));
        m = _cosignMsg(s1, id);
        m.tokenId = 1;
        _cosignExpecting(KEY1, m, _differs(id));
        m = _cosignMsg(s1, id);
        m.account = other;
        _cosignExpecting(KEY1, m, _differs(id));
        m = _cosignMsg(s1, id);
        m.maxAmount = 500 ether - 1;
        _cosignExpecting(
            KEY1,
            m,
            abi.encodeWithSelector(
                SafetyStepFacet.SafetyStepPayoutAboveMost.selector, id, 500 ether, 500 ether - 1
            )
        );
        assertFalse(_row(id).cosigned);
        assertFalse(step.isSafetyStepNonceUsed(s1, m.nonce), "a refused step uses nothing up");
    }

    /// Another account's payout: the message names its own account, and a
    /// signature is good for one payout id only.
    function test_anotherPayout_isRefused() public {
        uint256 id = _fixture(500 ether);
        _deposit(other, token, 2_000 ether);
        uint256 theirs = _withdraw(other, token, 2_000 ether);
        assertGt(theirs, 0, "the other account's own waiting payout");
        LibSafetyStep.SafetyCancelPayout memory c = _cancelMsg(s1, theirs);
        _cancelExpecting(
            KEY1,
            c,
            abi.encodeWithSelector(
                SafetyStepFacet.SafetyStepPayoutDiffers.selector, theirs, other, K20, address(token), uint256(0), other
            )
        );
        c.account = other;
        _cancelExpecting(
            KEY1, c, abi.encodeWithSelector(LibProtectedAccount.NotManagerOrSigner.selector, other, s1)
        );
        LibSafetyStep.SafetyCosignPayout memory m = _cosignMsg(s1, id);
        bytes memory sig = _sig(KEY1, m);
        m.payoutId = theirs;
        vm.expectRevert(abi.encodeWithSelector(SafetyStepFacet.SafetyStepBadSignature.selector, s1));
        step.runSafetyCosignPayout(m, sig);
    }

    function test_usedVoidedOrLate_isRefused() public {
        uint256 id = _fixture(500 ether);
        LibSafetyStep.SafetyCosignPayout memory m = _cosignMsg(s1, id);
        step.runSafetyCosignPayout(m, _sig(KEY1, m));
        bytes memory used = abi.encodeWithSelector(SafetyStepFacet.SafetyStepNonceUsed.selector, s1, m.nonce);
        _cosignExpecting(KEY1, m, used);

        // Voided by the signer itself, in a pause too.
        LibSafetyStep.SafetyCancelPayout memory c = _cancelMsg(s1, id);
        AdminFacet(address(diamond)).pause();
        vm.prank(s1);
        step.cancelSafetyStepNonce(c.nonce);
        _cancelExpecting(KEY1, c, abi.encodeWithSelector(SafetyStepFacet.SafetyStepNonceUsed.selector, s1, c.nonce));

        // A late one, and one in time that still works in the pause.
        c.nonce = 3;
        c.deadline = vm.getBlockTimestamp() - 1;
        _cancelExpecting(
            KEY1,
            c,
            abi.encodeWithSelector(SafetyStepFacet.SafetyStepExpired.selector, c.deadline, vm.getBlockTimestamp())
        );
        c.deadline = vm.getBlockTimestamp();
        step.runSafetyCancelPayout(c, _sig(KEY1, c));
        assertEq(_pay().getOpenPayoutCount(), 0, "a cancel works in a pause");
    }

    function test_aRemovedSigner_doesNothing() public {
        uint256 id = _fixture(500 ether);
        LibSafetyStep.SafetyCosignPayout memory m = _cosignMsg(s1, id);
        m.deadline = vm.getBlockTimestamp() + 30 days;
        LibSafetyStep.SafetyCancelPayout memory c = _cancelMsg(s1, id);
        c.deadline = m.deadline;
        P.call(
            address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(3), s1, P.direct(user)))
        );
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.applySigner(address(diamond), user, s1);
        _cosignExpecting(KEY1, m, abi.encodeWithSelector(LibProtectedAccount.NotSigner.selector, user, s1));
        _cancelExpecting(KEY1, c, abi.encodeWithSelector(LibProtectedAccount.NotManagerOrSigner.selector, user, s1));
    }

    function test_aFlaggedSigner_cancelsAndDoesNotCosign() public {
        uint256 id = _fixture(500 ether);
        list.setFlagged(s1, true);
        list.setFlagged(SENDER, true);
        _cosignExpecting(
            KEY1, _cosignMsg(s1, id), abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, s1)
        );
        LibSafetyStep.SafetyCancelPayout memory c = _cancelMsg(s1, id);
        bytes memory sig = _sig(KEY1, c);
        vm.prank(SENDER);
        step.runSafetyCancelPayout(c, sig);
        assertEq(_pay().getOpenPayoutCount(), 0, "it moves nothing out, whoever sends it");
    }

    /// The payee never approves its own payout, by a signed message either.
    function test_thePayee_doesNotCosignItsOwn() public {
        _fixture(500 ether);
        P.allow(address(diamond), user, user, s1, DELAY);
        _deposit(user, token, 100 ether);
        vm.prank(user);
        uint256 id = _depo().withdrawFromVault(user, K20, address(token), 0, 100 ether, s1, 100 ether);
        LibSafetyStep.SafetyCosignPayout memory m = _cosignMsg(s1, id);
        m.recipient = s1;
        _cosignExpecting(KEY1, m, abi.encodeWithSelector(LibProtectedAccount.CannotCosignOwnPayout.selector, id));
    }

    // ─── The entries the steps call ──────────────────────────────────────

    function test_hosts_answerOnlyTheDiamond() public {
        uint256 id = _fixture(500 ether);
        vm.prank(s1);
        vm.expectRevert(VaultPayoutFacet.OnlySelf.selector);
        _pay().cosignPayoutFor(id, s1);
        vm.prank(s1);
        vm.expectRevert(VaultPayoutFacet.OnlySelf.selector);
        _pay().cancelPayoutFor(id, s1);
    }

    /// The digests are the typed messages, field for field.
    function test_digests_areTheTypedMessages() public view {
        LibSafetyStep.SafetyCosignPayout memory m = LibSafetyStep.SafetyCosignPayout({
            signer: s1,
            account: user,
            payoutId: 4,
            kind: K721,
            asset: address(nft),
            tokenId: 9,
            maxAmount: 1,
            recipient: friend,
            nonce: 5,
            deadline: 6
        });
        assertEq(
            step.hashSafetyCosignPayout(m),
            _typed(
                abi.encode(
                    keccak256(
                        "SafetyCosignPayout(address signer,address account,uint256 payoutId,uint8 kind,address asset,uint256 tokenId,uint256 maxAmount,address recipient,uint256 nonce,uint256 deadline)"
                    ),
                    m
                )
            )
        );
        LibSafetyStep.SafetyCancelPayout memory c =
            LibSafetyStep.SafetyCancelPayout({signer: s1, account: user, payoutId: 4, nonce: 5, deadline: 6});
        assertEq(
            step.hashSafetyCancelPayout(c),
            _typed(
                abi.encode(
                    keccak256(
                        "SafetyCancelPayout(address signer,address account,uint256 payoutId,uint256 nonce,uint256 deadline)"
                    ),
                    c
                )
            )
        );
    }

    function _typed(bytes memory encoded) internal view returns (bytes32) {
        return keccak256(abi.encodePacked(hex"1901", step.safetyStepDomainSeparator(), keccak256(encoded)));
    }
}
