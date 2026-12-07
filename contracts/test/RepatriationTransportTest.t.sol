// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {RewardCustodyFacet} from "../src/facets/RewardCustodyFacet.sol";
import {RewardReconciliationFacet} from "../src/facets/RewardReconciliationFacet.sol";
import {RewardRemittanceFacet} from "../src/facets/RewardRemittanceFacet.sol";
import {RewardIngressFacet} from "../src/facets/RewardIngressFacet.sol";
import {RewardReporterFacet} from "../src/facets/RewardReporterFacet.sol";
import {RewardAggregatorFacet} from "../src/facets/RewardAggregatorFacet.sol";
import {RepatriationFacet} from "../src/facets/RepatriationFacet.sol";
import {RewardCompensationDispatchFacet} from "../src/facets/RewardCompensationDispatchFacet.sol";
import {RewardRemittanceLensFacet} from "../src/facets/RewardRemittanceLensFacet.sol";
import {RewardEraFacet} from "../src/facets/RewardEraFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {LibVpfiRecycle} from "../src/libraries/LibVpfiRecycle.sol";
import {ReturnWire} from "../src/crosschain/ReturnWire.sol";
import {VpfiReturnSender} from "../src/crosschain/VpfiReturnSender.sol";
import {VpfiReturnReceiver} from "../src/crosschain/VpfiReturnReceiver.sol";
import {ICrossChainMessenger} from "../src/crosschain/ICrossChainMessenger.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {MockRewardMessenger} from "./mocks/MockRewardMessenger.sol";
import {LibD8Delivery} from "./helpers/LibD8Delivery.sol";
import {RewardEpochFacet} from "../src/facets/RewardEpochFacet.sol";
import {
    MockTokenAdminRegistry,
    MockVpfiTokenPool
} from "./mocks/MockVpfiTokenPool.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {RewardClosureFacet} from "../src/facets/RewardClosureFacet.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";

/// @dev Stand-in for the CCIP adapter on the SEND side: quotes a settable
///      fee and, like the real `CcipMessenger._pullTokens`, PULLS each
///      declared token amount from the calling handler — so the sender
///      satellite's escrow + exact-approval mechanics are exercised for
///      real, not assumed.
contract MockCcipChannelMessenger {
    using SafeERC20 for IERC20;

    /// @notice chainId → CCIP selector, mirroring `CcipMessenger`'s public
    ///         registry — the surface the facet's live lane-capacity
    ///         bounds consult.
    mapping(uint256 => uint64) public chainSelectorOf;

    function setChainSelector(uint256 chainId, uint64 selector) external {
        chainSelectorOf[chainId] = selector;
    }

    uint256 public fee;
    uint256 public lastDst;
    bytes public lastPayload;
    uint256 public lastValue;
    uint256 public lastGasLimit;
    address public lastToken;
    uint256 public lastTokenAmount;
    uint256 public sendCount;

    function setFee(uint256 f) external {
        fee = f;
    }

    function quoteMessageFee(
        uint256,
        bytes calldata,
        ICrossChainMessenger.TokenAmount[] calldata,
        uint256
    ) external view returns (uint256) {
        return fee;
    }

    function sendMessage(
        uint256 destinationChainId,
        bytes calldata payload,
        ICrossChainMessenger.TokenAmount[] calldata tokens,
        uint256 gasLimit
    ) external payable returns (bytes32) {
        lastDst = destinationChainId;
        lastPayload = payload;
        lastValue = msg.value;
        lastGasLimit = gasLimit;
        if (tokens.length == 1) {
            lastToken = tokens[0].token;
            lastTokenAmount = tokens[0].amount;
            IERC20(tokens[0].token).safeTransferFrom(
                msg.sender, address(this), tokens[0].amount
            );
        } else {
            lastToken = address(0);
            lastTokenAmount = 0;
        }
        sendCount += 1;
        return keccak256(abi.encode(destinationChainId, payload, sendCount));
    }

    receive() external payable {}
}

/// @dev Stand-in for the CCIP adapter on the RECEIVE side: the receiver
///      satellite only checks `msg.sender == messenger` (and `initialize`
///      requires code), so a tiny relay is the cleanest fixture.
contract MockReturnRelay {
    function relay(
        VpfiReturnReceiver r,
        uint256 srcChainId,
        address sender,
        bytes calldata payload,
        ICrossChainMessenger.TokenAmount[] calldata tokens
    ) external {
        r.onCrossChainMessage(srcChainId, sender, payload, tokens, bytes32(0));
    }
}

/**
 * @title  RepatriationTransportTest
 * @notice #1568 C2 transport slice — behaviour pins for the Mode-A wire:
 *         Base dispatch surfaces, the mirror instruction/cancel/execute
 *         lifecycle through the REAL `VpfiReturnSender` (against a
 *         token-pulling CCIP stand-in), and the REAL kind-dispatching
 *         `VpfiReturnReceiver` driving the Diamond's settlement/release
 *         ingresses. All Diamond reads/writes go THROUGH the Diamond
 *         (a test-contract `storageSlot()` resolves against the test's own
 *         storage and asserts 0 == 0).
 *
 *         Availability on the Base side is seeded through the REAL report
 *         ingress so every assertion starts from a proven non-zero
 *         baseline; the mirror bucket is seeded raw plus a physical mint,
 *         which `debitRepatriationSurplus` / `creditCustodyRelocated`
 *         both re-verify against.
 */
contract RepatriationTransportTest is SetupTest {
    MockRewardMessenger internal messenger;
    MockCcipChannelMessenger internal ccip;
    MockReturnRelay internal relay;
    MockVpfiTokenPool internal pool;
    MockTokenAdminRegistry internal tokenRegistry;
    VpfiReturnSender internal returnSender;
    VpfiReturnReceiver internal returnReceiver;
    ERC20Mock internal vpfi;

    uint32 internal constant CHAIN_BASE = 8453;
    uint32 internal constant CHAIN_ARB = 42161;
    uint32 internal constant CHAIN_OP = 10;
    uint64 internal constant SEL_BASE = 15971525489660198786;
    uint64 internal constant SEL_ARB = 4949039107694359620;
    uint64 internal constant SEL_OP = 3734403246176062136;
    uint256 internal constant DEST_GAS = 400_000;
    address internal constant STRANGER = address(0x57A9);

    function setUp() public {
        setupHelper();
        messenger = new MockRewardMessenger(address(diamond));
        ccip = new MockCcipChannelMessenger();
        relay = new MockReturnRelay();
        vpfi = new ERC20Mock("VPFI", "VPFI", 18);
        _mut().setVpfiTokenRaw(address(vpfi));
        // The expected-source config is canonical-gated, so take the Base
        // role for the shared setup; tests re-pick their role via
        // `_armBase()` / `_armMirror()`.
        vm.chainId(CHAIN_BASE);
        _ensureRewardClockLaunched();
        _rep().setBaseChainId(CHAIN_BASE);
        _rep().setIsCanonicalRewardChain(true);
        _rep().setRewardMessenger(address(messenger));
        uint32[] memory chainIds = new uint32[](2);
        chainIds[0] = CHAIN_BASE;
        chainIds[1] = CHAIN_ARB;
        _agg().setExpectedSourceChainIds(chainIds);

        // Live lane-capacity wiring (#1618 r6/r7): the facet resolves
        // registry -> active pool -> lane membership -> limiter bucket at
        // every check, through the messenger's selector registry. Unset
        // selectors' buckets read disabled = no bound (all lanes default
        // SUPPORTED in the mock), so tests that pin the bound itself
        // enable a bucket / unsupport a lane explicitly.
        pool = new MockVpfiTokenPool();
        tokenRegistry = new MockTokenAdminRegistry();
        tokenRegistry.setPool(address(vpfi), address(pool));
        ccip.setChainSelector(CHAIN_BASE, SEL_BASE);
        ccip.setChainSelector(CHAIN_ARB, SEL_ARB);
        ccip.setChainSelector(CHAIN_OP, SEL_OP);
        _mut().setCrossChainMessengerRaw(address(ccip));
        _repat().setRepatriationTokenAdminRegistry(address(tokenRegistry));

        // Base-side receiver satellite (real, behind a proxy), driven by
        // the relay standing in for the CCIP adapter.
        VpfiReturnReceiver recvImpl = new VpfiReturnReceiver();
        returnReceiver = VpfiReturnReceiver(
            address(
                ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(recvImpl), abi.encodeCall(
                        VpfiReturnReceiver.initialize,
                        (address(this), address(relay), address(diamond))
                    )))))
            )
        );

        // Mirror-side sender satellite (real, behind a proxy), pointed at
        // the token-pulling CCIP stand-in. Deployed under the mirror chain
        // id — its initializer rejects `baseChainId_ == block.chainid`.
        vm.chainId(CHAIN_ARB);
        VpfiReturnSender sendImpl = new VpfiReturnSender();
        returnSender = VpfiReturnSender(
            address(
                ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(sendImpl), abi.encodeCall(
                        VpfiReturnSender.initialize,
                        (
                            address(this),
                            address(ccip),
                            address(diamond),
                            address(vpfi),
                            DEST_GAS
                        )
                    )))))
            )
        );
        vm.deal(STRANGER, 100 ether);
    }

    // ── Role/handle helpers ─────────────────────────────────────────────────

    function _rep() internal view returns (RewardReporterFacet) {
        return RewardReporterFacet(address(diamond));
    }

    function _agg() internal view returns (RewardAggregatorFacet) {
        return RewardAggregatorFacet(address(diamond));
    }

    function _mut() internal view returns (TestMutatorFacet) {
        return TestMutatorFacet(address(diamond));
    }

    function _repat() internal view returns (RepatriationFacet) {
        return RepatriationFacet(address(diamond));
    }

    /// Take the Base role: canonical, receiver satellite armed. The lane
    /// pool + selector registry are wired once in setUp; buckets default
    /// to disabled (no bound), so only bound-pinning tests enable them.
    function _armBase() internal {
        vm.chainId(CHAIN_BASE);
        _ensureRewardClockLaunched();
        _rep().setIsCanonicalRewardChain(true);
        _repat().setRepatriationEndpoints(address(0), address(returnReceiver));
    }

    /// Take the mirror role: non-canonical, sender satellite armed.
    function _armMirror() internal {
        vm.chainId(CHAIN_ARB);
        _rep().setIsCanonicalRewardChain(false);
        _repat().setRepatriationEndpoints(address(returnSender), address(0));
    }

    /// Real-ingress availability seed on the Base side.
    function _seedAvail(uint256 dayId, uint256 amount) internal {
        messenger.deliverChainReportRecycled(
            CHAIN_ARB, dayId, 20e18, 10e18, amount, amount
        );
    }

    function _avail(uint32 chainId) internal view returns (uint256 avail) {
        (, , avail, ) = _agg().getChainRecycledLedger(chainId);
    }

    /// Base fixture: seeded availability + one PENDING authorization.
    function _authorized(uint256 amount) internal returns (uint256 authId) {
        _armBase();
        _seedAvail(1, 100 ether);
        authId = _repat().authorizeRepatriation(CHAIN_ARB, amount);
    }

    /// Mirror fixture: armed, bucket seeded (accounting + physical), one
    /// PENDING instruction from `issuingBase`.
    function _instructed(
        address issuingBase,
        uint256 authId,
        uint256 amount
    ) internal {
        _armMirror();
        _mut().setRecycleBucketRaw(100 ether);
        vpfi.mint(address(diamond), 100 ether);
        messenger.deliverRepatriationInstruction(CHAIN_BASE, issuingBase, authId, amount);
    }

    function _oneToken(uint256 amount)
        internal
        view
        returns (ICrossChainMessenger.TokenAmount[] memory tokens)
    {
        tokens = new ICrossChainMessenger.TokenAmount[](1);
        tokens[0] = ICrossChainMessenger.TokenAmount({
            token: address(vpfi),
            amount: amount
        });
    }

    function _noTokens()
        internal
        pure
        returns (ICrossChainMessenger.TokenAmount[] memory)
    {
        return new ICrossChainMessenger.TokenAmount[](0);
    }

    // ── Base side: instruction dispatch ─────────────────────────────────────

    function test_SendInstruction_DispatchesThroughMessenger() public {
        uint256 authId = _authorized(40 ether);
        // Permissionless: a stranger pays the fee and dispatches.
        vm.prank(STRANGER);
        _repat().sendRepatriationInstruction{value: 1 ether}(
            authId, payable(STRANGER)
        );
        assertEq(messenger.repatSendCount(), 1);
        assertEq(messenger.lastRepatDst(), uint256(CHAIN_ARB));
        assertEq(messenger.lastRepatAuthId(), authId);
        assertEq(messenger.lastRepatAmount(), 40 ether);
        assertEq(messenger.lastRepatValue(), 1 ether);
        assertEq(messenger.lastRepatRefund(), STRANGER);
    }

    function test_SendInstruction_RevertsWhenNotPending() public {
        _armBase();
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.RepatriationAuthNotPending.selector, 7, 0
            )
        );
        _repat().sendRepatriationInstruction(7, payable(address(this)));
    }

    function test_SendInstruction_DarkWithoutReceiver() public {
        uint256 authId = _authorized(40 ether);
        _repat().setRepatriationEndpoints(address(0), address(0));
        vm.expectRevert(RepatriationFacet.RepatriationNotConfigured.selector);
        _repat().sendRepatriationInstruction(authId, payable(address(this)));
    }

    function test_SendInstruction_RevertsWithoutMessenger() public {
        uint256 authId = _authorized(40 ether);
        _rep().setRewardMessenger(address(0));
        vm.expectRevert(
            RepatriationFacet.RepatriationMessengerNotSet.selector
        );
        _repat().sendRepatriationInstruction(authId, payable(address(this)));
    }

    // ── Live lane-capacity bounds (#1618 r1→r6) ─────────────────────────────

    function test_Authorize_BoundedByLiveInboundCapacity() public {
        _armBase();
        _seedAvail(1, 100 ether);
        pool.setInbound(SEL_ARB, true, 30 ether);
        // Above the LIVE inbound capacity: refused at ISSUANCE — a single
        // CCIP token message above capacity is rejected permanently, so an
        // over-capacity authorization could only ever strand its draw.
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.RepatriationExceedsLaneCapacity.selector,
                30 ether + 1,
                30 ether
            )
        );
        _repat().authorizeRepatriation(CHAIN_ARB, 30 ether + 1);
        // Exactly at capacity passes; a capacity RAISE binds immediately —
        // no arming ceremony, the next read simply sees the new bucket.
        _repat().authorizeRepatriation(CHAIN_ARB, 30 ether);
        pool.setInbound(SEL_ARB, true, 100 ether);
        _repat().authorizeRepatriation(CHAIN_ARB, 60 ether);
    }

    /// @notice #2960 — the lens reads BOTH ends of a lane by the same rule
    ///         the bounds enforce: the inbound view is the bucket this chain
    ///         RECEIVES from a chain (a mirror's view of Base's sends), the
    ///         outbound one what it SENDS there. A lane the pool does not
    ///         carry is unreadable on both, never "unlimited".
    function test_2960_LensReadsBothLaneEnds() public {
        pool.setInbound(SEL_ARB, true, 30 ether);
        pool.setOutbound(SEL_ARB, true, 70 ether);
        (bool rIn, bool lIn, uint256 tIn, uint256 cIn) = _rlens().getRemitInboundLaneBucket(CHAIN_ARB);
        assertTrue(rIn && lIn, "inbound readable and limited");
        assertEq(tIn, 30 ether, "inbound tokens");
        assertEq(cIn, 30 ether, "inbound capacity");
        (bool rOut, bool lOut, uint256 tOut, uint256 cOut) = _rlens().getRemitLaneBucket(CHAIN_ARB);
        assertTrue(rOut && lOut, "outbound readable and limited");
        assertEq(tOut, 70 ether, "outbound tokens: the other bucket");
        assertEq(cOut, 70 ether);

        pool.setSupported(SEL_ARB, false);
        (rIn, lIn, tIn, cIn) = _rlens().getRemitInboundLaneBucket(CHAIN_ARB);
        assertFalse(rIn || lIn, "an unsupported lane is unreadable, not unlimited");
        assertEq(tIn + cIn, 0);
        _repat().setRepatriationTokenAdminRegistry(address(0));
        pool.setSupported(SEL_ARB, true);
        (rIn, , , ) = _rlens().getRemitInboundLaneBucket(CHAIN_ARB);
        assertFalse(rIn, "no registry: unreadable");
    }

    function test_Authorize_LaneBoundIsPerDestination() public {
        // Codex #1618 r2 — capacities may diverge per lane; the bound
        // read must be the DESTINATION lane's, not any global figure.
        _armBase();
        uint32[] memory chainIds = new uint32[](3);
        chainIds[0] = CHAIN_BASE;
        chainIds[1] = CHAIN_ARB;
        chainIds[2] = CHAIN_OP;
        _agg().setExpectedSourceChainIds(chainIds);
        _seedAvail(1, 100 ether);
        messenger.deliverChainReportRecycled(
            CHAIN_OP, 2, 20e18, 10e18, 100 ether, 100 ether
        );
        pool.setInbound(SEL_ARB, true, 30 ether);
        pool.setInbound(SEL_OP, true, 50 ether);
        // 40 exceeds ARB's lane capacity but fits OP's — only ARB refuses.
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.RepatriationExceedsLaneCapacity.selector,
                40 ether,
                30 ether
            )
        );
        _repat().authorizeRepatriation(CHAIN_ARB, 40 ether);
        _repat().authorizeRepatriation(CHAIN_OP, 40 ether);
    }

    function test_Authorize_FailsClosedOnMissingWiring() public {
        _armBase();
        _seedAvail(1, 100 ether);
        // Unknown lane selector — the messenger registry has no entry.
        ccip.setChainSelector(CHAIN_ARB, 0);
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.RepatriationLaneUnknown.selector,
                uint256(CHAIN_ARB)
            )
        );
        _repat().authorizeRepatriation(CHAIN_ARB, 1 ether);
        ccip.setChainSelector(CHAIN_ARB, SEL_ARB);
        // Unset registry — the bounded surface is dark, never unbounded.
        _repat().setRepatriationTokenAdminRegistry(address(0));
        vm.expectRevert(RepatriationFacet.RepatriationNotConfigured.selector);
        _repat().authorizeRepatriation(CHAIN_ARB, 1 ether);
        _repat().setRepatriationTokenAdminRegistry(address(tokenRegistry));
        // Unregistered token (registry answers zero pool) — dark too.
        tokenRegistry.setPool(address(vpfi), address(0));
        vm.expectRevert(RepatriationFacet.RepatriationNotConfigured.selector);
        _repat().authorizeRepatriation(CHAIN_ARB, 1 ether);
        tokenRegistry.setPool(address(vpfi), address(pool));
        _repat().authorizeRepatriation(CHAIN_ARB, 1 ether);
    }

    function test_Authorize_RemovedLaneFailsClosed() public {
        // #1618 r7 P1 — for a lane the pool does NOT carry, Chainlink's
        // limiter getter returns a ZEROED bucket with isEnabled == false,
        // indistinguishable from "governor chose unlimited". Without the
        // membership gate a REMOVED lane would read as unbounded, and an
        // authorization toward it could execute on the mirror and then
        // fail delivery forever.
        _armBase();
        _seedAvail(1, 100 ether);
        pool.setSupported(SEL_ARB, false);
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.RepatriationLaneUnknown.selector,
                uint256(CHAIN_ARB)
            )
        );
        _repat().authorizeRepatriation(CHAIN_ARB, 1 ether);
        pool.setSupported(SEL_ARB, true);
        _repat().authorizeRepatriation(CHAIN_ARB, 1 ether);
    }

    function test_Authorize_PoolRotationAutoTracks() public {
        // #1618 r7 P2 — a CCT pool upgrade switches the active pool via
        // TokenAdminRegistry.setPool; because the facet resolves the pool
        // through the registry at EVERY check, the very next authorize is
        // bounded by the NEW pool's buckets with no Diamond call at all.
        _armBase();
        _seedAvail(1, 100 ether);
        pool.setInbound(SEL_ARB, true, 100 ether);
        _repat().authorizeRepatriation(CHAIN_ARB, 40 ether);
        MockVpfiTokenPool rotated = new MockVpfiTokenPool();
        rotated.setInbound(SEL_ARB, true, 10 ether);
        tokenRegistry.setPool(address(vpfi), address(rotated));
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.RepatriationExceedsLaneCapacity.selector,
                40 ether,
                10 ether
            )
        );
        _repat().authorizeRepatriation(CHAIN_ARB, 40 ether);
    }

    function test_Execute_BoundedByLiveOutboundCapacity_Retryable() public {
        // The mirror-outbound half (#1618 r6): checked BEFORE the one-shot
        // marker, so an instruction above the lane's CURRENT capacity —
        // including one issued before a capacity was LOWERED — fails
        // retryably instead of marking executed and sending a message the
        // limiter permanently rejects.
        address base = address(0xBA5E);
        _instructed(base, 1, 40 ether);
        pool.setOutbound(SEL_BASE, true, 30 ether);
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.RepatriationExceedsLaneCapacity.selector,
                40 ether,
                30 ether
            )
        );
        _repat().executeRepatriation(CHAIN_BASE, base, 1, payable(address(this)));
        (uint8 state, ) = _repat().getRepatriationInstruction(CHAIN_BASE, base, 1);
        assertEq(state, 1, "still pending after the refused execute");
        // A raise (or drain) unblocks the same instruction.
        pool.setOutbound(SEL_BASE, true, 100 ether);
        _repat().executeRepatriation(CHAIN_BASE, base, 1, payable(address(this)));
        (state, ) = _repat().getRepatriationInstruction(CHAIN_BASE, base, 1);
        assertEq(state, 2);
    }

    function test_SetTokenAdminRegistry_AdminOnlyAndCodeChecked() public {
        _armBase();
        vm.prank(STRANGER);
        vm.expectRevert();
        _repat().setRepatriationTokenAdminRegistry(address(tokenRegistry));
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.RepatriationEndpointNotContract.selector,
                address(0xE0A1)
            )
        );
        _repat().setRepatriationTokenAdminRegistry(address(0xE0A1));
        assertEq(
            _repat().getRepatriationTokenAdminRegistry(),
            address(tokenRegistry)
        );
    }

    // ── Base side: cancel request ───────────────────────────────────────────

    function test_RequestCancel_DispatchesThroughMessenger() public {
        uint256 authId = _authorized(40 ether);
        _repat().requestRepatriationCancel{value: 0.5 ether}(
            authId, payable(address(this))
        );
        assertEq(messenger.repatCancelSendCount(), 1);
        assertEq(messenger.lastRepatCancelDst(), uint256(CHAIN_ARB));
        assertEq(messenger.lastRepatCancelAuthId(), authId);
        // The request does NOT release anything — the auth stays PENDING
        // and the draw stays charged until the mirror's ACK (5c).
        (uint8 status, , , , ) = _repat().getRepatriationAuthorization(authId);
        assertEq(status, 1, "still pending after cancel REQUEST");
        (uint256 netDraw, ) = _repat().getChainRepatriationDraw(CHAIN_ARB);
        assertEq(netDraw, 40 ether, "draw still charged");
    }

    function test_RequestCancel_AdminOnly() public {
        uint256 authId = _authorized(40 ether);
        vm.prank(STRANGER);
        vm.expectRevert();
        _repat().requestRepatriationCancel(authId, payable(STRANGER));
    }

    // ── Mirror side: cancel-instruction ingress ─────────────────────────────

    function test_CancelIngress_TombstonesPending() public {
        address base = address(0xBA5E);
        _instructed(base, 1, 40 ether);
        (uint8 state, uint256 amount) = _repat().getRepatriationInstruction(CHAIN_BASE, base, 1);
        assertEq(state, 1);
        assertEq(amount, 40 ether);
        messenger.deliverRepatriationCancel(CHAIN_BASE, base, 1);
        (state, ) = _repat().getRepatriationInstruction(CHAIN_BASE, base, 1);
        assertEq(state, 3, "tombstoned");
        // Execution is now structurally excluded (shared slot).
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.RepatriationInstructionWrongState.selector,
                CHAIN_BASE,
                base,
                1,
                3
            )
        );
        _repat().executeRepatriation(CHAIN_BASE, base, 1, payable(address(this)));
    }

    function test_CancelIngress_PreTombstonesUnknownId() public {
        address base = address(0xBA5E);
        _armMirror();
        // The cancel OVERTOOK the instruction: tombstone the never-received
        // id, so the late instruction lands on a terminal record and no-ops.
        messenger.deliverRepatriationCancel(CHAIN_BASE, base, 9);
        (uint8 state, ) = _repat().getRepatriationInstruction(CHAIN_BASE, base, 9);
        assertEq(state, 3, "pre-tombstoned");
        messenger.deliverRepatriationInstruction(CHAIN_BASE, base, 9, 40 ether);
        (state, ) = _repat().getRepatriationInstruction(CHAIN_BASE, base, 9);
        assertEq(state, 3, "instruction after tombstone is a no-op");
        (, uint256 amount) = _repat().getRepatriationInstruction(CHAIN_BASE, base, 9);
        assertEq(amount, 0, "no amount recorded for a tombstoned-first id");
    }

    function test_CancelIngress_NoopOnExecuted() public {
        address base = address(0xBA5E);
        _instructed(base, 1, 40 ether);
        _repat().executeRepatriation(CHAIN_BASE, base, 1, payable(address(this)));
        // Execution won the race; the late cancel must not revert (the CCIP
        // packet would retry forever toward an unreachable state) and must
        // not un-execute.
        messenger.deliverRepatriationCancel(CHAIN_BASE, base, 1);
        (uint8 state, ) = _repat().getRepatriationInstruction(CHAIN_BASE, base, 1);
        assertEq(state, 2, "still executed");
    }

    function test_CancelIngress_DarkWithoutSender() public {
        vm.chainId(CHAIN_ARB);
        _rep().setIsCanonicalRewardChain(false);
        vm.expectRevert(RepatriationFacet.RepatriationNotConfigured.selector);
        messenger.deliverRepatriationCancel(CHAIN_BASE, address(0xBA5E), 1);
    }

    // ── Mirror side: execute ────────────────────────────────────────────────

    function test_Execute_DebitsBucketAndSendsReturn() public {
        address base = address(0xBA5E);
        _instructed(base, 1, 40 ether);
        ccip.setFee(0.2 ether);
        vm.prank(STRANGER);
        _repat().executeRepatriation{value: 0.2 ether}(
            CHAIN_BASE, base, 1, payable(STRANGER)
        );
        // Ledger: bucket down, outflow cumulative up (§7 #8's new term).
        assertEq(_mut().getRecycleBucketRaw(), 60 ether);
        (uint256 repatriatedOut, , , ) = _repat().getRepatriationPosition();
        assertEq(repatriatedOut, 40 ether);
        // Marker: executed, one-shot.
        (uint8 state, ) = _repat().getRepatriationInstruction(CHAIN_BASE, base, 1);
        assertEq(state, 2);
        // Physical: the VPFI left the Diamond, was pulled from the sender
        // satellite by the (mock) CCIP adapter, and nothing stranded in
        // the satellite's escrow.
        assertEq(vpfi.balanceOf(address(diamond)), 60 ether);
        assertEq(vpfi.balanceOf(address(returnSender)), 0);
        assertEq(vpfi.balanceOf(address(ccip)), 40 ether);
        // Wire: Mode-A kind, era-bound payload, token-bearing, to Base.
        assertEq(ccip.lastDst(), uint256(CHAIN_BASE));
        assertEq(ccip.lastToken(), address(vpfi));
        assertEq(ccip.lastTokenAmount(), 40 ether);
        assertEq(
            ccip.lastPayload(),
            abi.encode(
                ReturnWire.RETURN_WIRE_TAG_REPAT_A1,
                base,
                uint256(1),
                uint256(40 ether)
            )
        );
        assertEq(ccip.lastValue(), 0.2 ether);
        assertEq(ccip.lastGasLimit(), DEST_GAS);
    }

    // ── #3015: an instruction is paid out only to the chain that issued it ──

    /// A mirror that detaches and binds to another Base still sends an
    /// instruction it accepted from the old Base home to the OLD Base, never
    /// to its new `baseChainId`.
    function test_Execute_AfterDetachAndRebind_PaysTheIssuer() public {
        address base = address(0xBA5E);
        _instructed(base, 1, 40 ether);
        _rep().setBaseChainId(0);
        _rep().setBaseChainId(CHAIN_OP);
        _repat().executeRepatriation(CHAIN_BASE, base, 1, payable(address(this)));
        assertEq(ccip.lastDst(), uint256(CHAIN_BASE), "to the issuer, not the new Base");
        (uint8 state, ) = _repat().getRepatriationInstruction(CHAIN_BASE, base, 1);
        assertEq(state, 2, "executed");
    }

    /// The record is keyed by its issuer: naming another chain finds nothing,
    /// so a caller cannot redirect an instruction by naming a destination.
    function test_Execute_NamingAnotherChain_FindsNoRecord() public {
        address base = address(0xBA5E);
        _instructed(base, 1, 40 ether);
        vm.expectRevert(abi.encodeWithSelector(
            RepatriationFacet.RepatriationInstructionWrongState.selector,
            CHAIN_OP, base, 1, 0));
        _repat().executeRepatriation(CHAIN_OP, base, 1, payable(address(this)));
    }

    /// A NEW instruction is taken only from the Base the mirror is bound to.
    function test_InstructionIngress_RevertWhen_IssuerIsNotTheBoundBase() public {
        _armMirror();
        vm.expectRevert(abi.encodeWithSelector(
            RepatriationFacet.RepatriationIssuerNotBound.selector, CHAIN_OP, CHAIN_BASE));
        messenger.deliverRepatriationInstruction(CHAIN_OP, address(0xBA5E), 1, 40 ether);
        // Detached: no Base, so no new instruction at all.
        _rep().setBaseChainId(0);
        vm.expectRevert(abi.encodeWithSelector(
            RepatriationFacet.RepatriationIssuerNotBound.selector, CHAIN_BASE, uint32(0)));
        messenger.deliverRepatriationInstruction(CHAIN_BASE, address(0xBA5E), 1, 40 ether);
    }

    /// A re-delivery of an instruction accepted before a rebind stays the
    /// no-op it always was, rather than reverting on the new binding.
    function test_InstructionIngress_RedeliveryAfterRebind_IsANoOp() public {
        address base = address(0xBA5E);
        _instructed(base, 1, 40 ether);
        _rep().setBaseChainId(0);
        _rep().setBaseChainId(CHAIN_OP);
        messenger.deliverRepatriationInstruction(CHAIN_BASE, base, 1, 99 ether);
        (uint8 state, uint256 amount) = _repat().getRepatriationInstruction(CHAIN_BASE, base, 1);
        assertEq(state, 1, "still pending");
        assertEq(amount, 40 ether, "the first record stands");
    }

    /// Two Bases at ONE address on different chains are different issuers:
    /// the new Base's first id is a fresh record, not a re-delivery of the
    /// old Base's executed one.
    function test_SameAddressOnAnotherChain_IsAnotherIssuer() public {
        address base = address(0xBA5E);
        _instructed(base, 1, 40 ether);
        _repat().executeRepatriation(CHAIN_BASE, base, 1, payable(address(this)));
        _rep().setBaseChainId(0);
        _rep().setBaseChainId(CHAIN_OP);
        messenger.deliverRepatriationInstruction(CHAIN_OP, base, 1, 10 ether);
        (uint8 state, uint256 amount) = _repat().getRepatriationInstruction(CHAIN_OP, base, 1);
        assertEq(state, 1, "a fresh pending record");
        assertEq(amount, 10 ether);
        (state, ) = _repat().getRepatriationInstruction(CHAIN_BASE, base, 1);
        assertEq(state, 2, "the old issuer's record is untouched");
    }

    /// A Base the mirror has left can still cancel what it issued, and the
    /// ACK goes back to it, so its authorization can be released.
    function test_CancelFromAFormerBase_TombstonesAndAcksToIt() public {
        address base = address(0xBA5E);
        _instructed(base, 1, 40 ether);
        _rep().setBaseChainId(0);
        _rep().setBaseChainId(CHAIN_OP);
        messenger.deliverRepatriationCancel(CHAIN_BASE, base, 1);
        (uint8 state, ) = _repat().getRepatriationInstruction(CHAIN_BASE, base, 1);
        assertEq(state, 3, "tombstoned");
        _repat().sendRepatriationCancelAck(CHAIN_BASE, base, 1, payable(address(this)));
        assertEq(ccip.lastDst(), uint256(CHAIN_BASE), "ACK to the issuer");
    }

    function test_Execute_OneShot() public {
        address base = address(0xBA5E);
        _instructed(base, 1, 40 ether);
        _repat().executeRepatriation(CHAIN_BASE, base, 1, payable(address(this)));
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.RepatriationInstructionWrongState.selector,
                CHAIN_BASE,
                base,
                1,
                2
            )
        );
        _repat().executeRepatriation(CHAIN_BASE, base, 1, payable(address(this)));
    }

    function test_Execute_RetryableWhenSurplusReserved() public {
        address base = address(0xBA5E);
        _instructed(base, 1, 40 ether);
        // Reserve enough of the bucket that the fundable slice is short.
        _mut().setRecycleKeeperBudgetRaw(70 ether);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibVpfiRecycle.RepatriationExceedsFundable.selector,
                40 ether,
                30 ether
            )
        );
        _repat().executeRepatriation(CHAIN_BASE, base, 1, payable(address(this)));
        // A failed execute leaves the instruction PENDING — retryable once
        // the reservation clears.
        (uint8 state, ) = _repat().getRepatriationInstruction(CHAIN_BASE, base, 1);
        assertEq(state, 1, "still pending after a failed execute");
        _mut().setRecycleKeeperBudgetRaw(0);
        _repat().executeRepatriation(CHAIN_BASE, base, 1, payable(address(this)));
        (state, ) = _repat().getRepatriationInstruction(CHAIN_BASE, base, 1);
        assertEq(state, 2);
    }

    function test_Execute_RefundsFeeSurplus() public {
        address base = address(0xBA5E);
        _instructed(base, 1, 40 ether);
        ccip.setFee(0.2 ether);
        uint256 before = STRANGER.balance;
        vm.prank(STRANGER);
        _repat().executeRepatriation{value: 0.7 ether}(
            CHAIN_BASE, base, 1, payable(STRANGER)
        );
        assertEq(before - STRANGER.balance, 0.2 ether, "surplus refunded");
    }

    function test_Execute_InsufficientFee() public {
        address base = address(0xBA5E);
        _instructed(base, 1, 40 ether);
        ccip.setFee(0.2 ether);
        vm.expectRevert(
            abi.encodeWithSelector(
                VpfiReturnSender.InsufficientFee.selector, 0.1 ether, 0.2 ether
            )
        );
        _repat().executeRepatriation{value: 0.1 ether}(
            CHAIN_BASE, base, 1, payable(address(this))
        );
    }

    function test_Execute_DarkWithoutSender() public {
        vm.chainId(CHAIN_ARB);
        _rep().setIsCanonicalRewardChain(false);
        vm.expectRevert(RepatriationFacet.RepatriationNotConfigured.selector);
        _repat().executeRepatriation(
            CHAIN_BASE, address(0xBA5E), 1, payable(address(this))
        );
    }

    function test_SenderSatellite_OnlyDiamond() public {
        _armMirror();
        vm.expectRevert(
            abi.encodeWithSelector(
                VpfiReturnSender.NotDiamond.selector, address(this)
            )
        );
        returnSender.sendRepatriationReturn(
            uint256(CHAIN_BASE), address(0xBA5E), 1, 1 ether,
            payable(address(this))
        );
    }

    // ── Mirror side: cancel ACK send ────────────────────────────────────────

    function test_CancelAckSend_RequiresTombstone() public {
        address base = address(0xBA5E);
        _instructed(base, 1, 40 ether);
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.RepatriationInstructionWrongState.selector,
                CHAIN_BASE,
                base,
                1,
                1
            )
        );
        _repat().sendRepatriationCancelAck(CHAIN_BASE, base, 1, payable(address(this)));
    }

    function test_CancelAckSend_DataOnlyAndResendable() public {
        address base = address(0xBA5E);
        _instructed(base, 1, 40 ether);
        messenger.deliverRepatriationCancel(CHAIN_BASE, base, 1);
        vm.prank(STRANGER);
        _repat().sendRepatriationCancelAck(CHAIN_BASE, base, 1, payable(STRANGER));
        assertEq(ccip.sendCount(), 1);
        assertEq(ccip.lastDst(), uint256(CHAIN_BASE));
        assertEq(ccip.lastTokenAmount(), 0, "ACK is data-only");
        assertEq(
            ccip.lastPayload(),
            abi.encode(
                ReturnWire.RETURN_WIRE_TAG_REPAT_CANCEL_ACK_A1,
                base,
                uint256(1)
            )
        );
        // Re-sendable: a lost ACK is retried by re-calling.
        _repat().sendRepatriationCancelAck(CHAIN_BASE, base, 1, payable(address(this)));
        assertEq(ccip.sendCount(), 2);
    }

    // ── Base side: return delivery through the real receiver ────────────────

    function test_ReturnDelivery_SettlesAuthorization() public {
        uint256 authId = _authorized(40 ether);
        uint256 bucketBefore = _mut().getRecycleBucketRaw();
        // CCIP forwards the bridged tokens to the receiver BEFORE the
        // callback — simulate with a mint, then relay the payload.
        vpfi.mint(address(returnReceiver), 40 ether);
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            abi.encode(
                ReturnWire.RETURN_WIRE_TAG_REPAT_A1,
                address(diamond),
                authId,
                uint256(40 ether)
            ),
            _oneToken(40 ether)
        );
        (uint8 status, , , , uint256 shortfall) =
            _repat().getRepatriationAuthorization(authId);
        assertEq(status, 2, "settled");
        assertEq(shortfall, 0);
        // The value re-entered Base's books as a CUSTODY RELOCATION into
        // the bucket (never fresh absorption), physically backed.
        assertEq(_mut().getRecycleBucketRaw(), bucketBefore + 40 ether);
        assertEq(vpfi.balanceOf(address(diamond)), 40 ether);
        assertEq(vpfi.balanceOf(address(returnReceiver)), 0);
    }

    function test_ReturnDelivery_ShortActualRecordsShortfall() public {
        uint256 authId = _authorized(40 ether);
        // Fee-on-transfer simulation: the receiver holds less than the
        // declared amount; it forwards what it has, and the Diamond closes
        // the authorization at the DECLARED amount with the gap recorded —
        // the source debit never silently resizes (§3.6a 6a/7).
        vpfi.mint(address(returnReceiver), 39 ether);
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            abi.encode(
                ReturnWire.RETURN_WIRE_TAG_REPAT_A1,
                address(diamond),
                authId,
                uint256(40 ether)
            ),
            _oneToken(40 ether)
        );
        (uint8 status, , , , uint256 shortfall) =
            _repat().getRepatriationAuthorization(authId);
        assertEq(status, 2, "settled at declared");
        assertEq(shortfall, 1 ether, "gap recorded");
        assertEq(_mut().getRecycleBucketRaw(), 39 ether);
    }

    function test_ReturnDelivery_WrongEraRejected() public {
        uint256 authId = _authorized(40 ether);
        vpfi.mint(address(returnReceiver), 40 ether);
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.RepatriationWrongEra.selector,
                address(0xDEAD)
            )
        );
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            abi.encode(
                ReturnWire.RETURN_WIRE_TAG_REPAT_A1,
                address(0xDEAD),
                authId,
                uint256(40 ether)
            ),
            _oneToken(40 ether)
        );
    }

    function test_ReturnDelivery_WrongSourceChainRejected() public {
        uint256 authId = _authorized(40 ether);
        vpfi.mint(address(returnReceiver), 40 ether);
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.RepatriationWrongSourceChain.selector,
                CHAIN_OP,
                CHAIN_ARB
            )
        );
        relay.relay(
            returnReceiver,
            uint256(CHAIN_OP),
            address(0),
            abi.encode(
                ReturnWire.RETURN_WIRE_TAG_REPAT_A1,
                address(diamond),
                authId,
                uint256(40 ether)
            ),
            _oneToken(40 ether)
        );
    }

    // ── Base side: cancel-ACK delivery through the real receiver ────────────

    function test_CancelAckDelivery_ReleasesDrawAndRestoresAvail() public {
        uint256 authId = _authorized(40 ether);
        assertEq(_avail(CHAIN_ARB), 60 ether, "draw charged");
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            abi.encode(
                ReturnWire.RETURN_WIRE_TAG_REPAT_CANCEL_ACK_A1,
                address(diamond),
                authId
            ),
            _noTokens()
        );
        (uint8 status, , , , ) = _repat().getRepatriationAuthorization(authId);
        assertEq(status, 3, "released");
        (uint256 netDraw, uint256 lifetimeReleased) =
            _repat().getChainRepatriationDraw(CHAIN_ARB);
        assertEq(netDraw, 0, "net draw decremented in place");
        assertEq(lifetimeReleased, 40 ether, "lifetime observability");
        assertEq(_avail(CHAIN_ARB), 100 ether, "availability restored");
    }

    function test_CancelAckDelivery_DuplicateRejected() public {
        uint256 authId = _authorized(40 ether);
        bytes memory ack = abi.encode(
            ReturnWire.RETURN_WIRE_TAG_REPAT_CANCEL_ACK_A1,
            address(diamond),
            authId
        );
        relay.relay(
            returnReceiver, uint256(CHAIN_ARB), address(0), ack, _noTokens()
        );
        // A re-sent ACK reverts on the Diamond (no longer PENDING) — an
        // inert failed CCIP delivery, releasing nothing twice.
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.RepatriationAuthNotPending.selector,
                authId,
                3
            )
        );
        relay.relay(
            returnReceiver, uint256(CHAIN_ARB), address(0), ack, _noTokens()
        );
    }

    // ── Receiver: kind dispatch + rollout fail-closed ───────────────────────

    function test_Receiver_UnknownKindFailsClosed() public {
        _armBase();
        uint256 futureKind =
            uint256(keccak256("vaipakam.return.wire.some-future-mode"));
        vm.expectRevert(
            abi.encodeWithSelector(
                VpfiReturnReceiver.UnknownReturnWireKind.selector, futureKind
            )
        );
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            abi.encode(futureKind, address(diamond), uint256(1)),
            _noTokens()
        );
    }

    function test_Receiver_RejectsMalformedDeliveries() public {
        uint256 authId = _authorized(40 ether);
        bytes memory ret = abi.encode(
            ReturnWire.RETURN_WIRE_TAG_REPAT_A1,
            address(diamond),
            authId,
            uint256(40 ether)
        );

        // Non-messenger caller.
        vm.expectRevert(
            abi.encodeWithSelector(
                VpfiReturnReceiver.NotMessenger.selector, address(this)
            )
        );
        returnReceiver.onCrossChainMessage(
            uint256(CHAIN_ARB), address(0), ret, _oneToken(40 ether)
        , bytes32(0));

        // Return kind with no tokens.
        vm.expectRevert(
            abi.encodeWithSelector(
                VpfiReturnReceiver.WrongTokenCount.selector, 0
            )
        );
        relay.relay(
            returnReceiver, uint256(CHAIN_ARB), address(0), ret, _noTokens()
        );

        // Declared/delivered mismatch.
        vm.expectRevert(
            abi.encodeWithSelector(
                VpfiReturnReceiver.AmountMismatch.selector,
                40 ether,
                39 ether
            )
        );
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            ret,
            _oneToken(39 ether)
        );

        // Truncated return payload (right kind, wrong size — two words).
        vm.expectRevert(
            abi.encodeWithSelector(
                VpfiReturnReceiver.PayloadSizeMismatch.selector, 64, 128
            )
        );
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            abi.encode(
                ReturnWire.RETURN_WIRE_TAG_REPAT_A1, address(diamond)
            ),
            _oneToken(40 ether)
        );

        // Token-bearing cancel ACK.
        vm.expectRevert(
            abi.encodeWithSelector(
                VpfiReturnReceiver.WrongTokenCount.selector, 1
            )
        );
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            abi.encode(
                ReturnWire.RETURN_WIRE_TAG_REPAT_CANCEL_ACK_A1,
                address(diamond),
                authId
            ),
            _oneToken(40 ether)
        );

        // Source chain id beyond the ledger's uint32 domain.
        vm.expectRevert(
            abi.encodeWithSelector(
                VpfiReturnReceiver.ChainIdTooLarge.selector,
                uint256(type(uint32).max) + 1
            )
        );
        relay.relay(
            returnReceiver,
            uint256(type(uint32).max) + 1,
            address(0),
            ret,
            _oneToken(40 ether)
        );
    }

    // ── Full round trips (one deployment playing both roles) ────────────────

    function test_RoundTrip_AuthorizeExecuteSettle() public {
        // Base: authorize against the seeded availability.
        uint256 authId = _authorized(40 ether);
        address issuingBase = address(diamond);
        assertEq(_avail(CHAIN_ARB), 60 ether);

        // Mirror: record + execute the instruction; capture the wire.
        _armMirror();
        _mut().setRecycleBucketRaw(100 ether);
        vpfi.mint(address(diamond), 100 ether);
        messenger.deliverRepatriationInstruction(CHAIN_BASE, issuingBase, authId, 40 ether);
        _repat().executeRepatriation(CHAIN_BASE, issuingBase, authId, payable(address(this)));
        bytes memory wire = ccip.lastPayload();
        uint256 bridged = ccip.lastTokenAmount();

        // Base again: the bridged VPFI + payload land on the receiver.
        _armBase();
        // Play the CCIP token pool: the adapter's pulled tokens arrive at
        // the Base-side receiver ahead of the callback.
        vm.prank(address(ccip));
        vpfi.transfer(address(returnReceiver), bridged);
        uint256 bucketBefore = _mut().getRecycleBucketRaw();
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            wire,
            _oneToken(bridged)
        );
        (uint8 status, , , , ) = _repat().getRepatriationAuthorization(authId);
        assertEq(status, 2, "settled by the executed return");
        assertEq(_mut().getRecycleBucketRaw(), bucketBefore + 40 ether);
        // The draw REMAINS charged on settlement — only a cancellation ACK
        // releases it; settled value is accounted by the relocation credit.
        (uint256 netDraw, ) = _repat().getChainRepatriationDraw(CHAIN_ARB);
        assertEq(netDraw, 40 ether, "settled draw stays charged");
    }

    function test_RoundTrip_CancelTombstoneAck() public {
        uint256 authId = _authorized(40 ether);
        address issuingBase = address(diamond);
        _repat().requestRepatriationCancel(authId, payable(address(this)));

        // Mirror: the cancel lands (before any instruction), pre-tombstones,
        // and the ACK goes out.
        _armMirror();
        messenger.deliverRepatriationCancel(CHAIN_BASE, issuingBase, authId);
        _repat().sendRepatriationCancelAck(
            CHAIN_BASE, issuingBase, authId, payable(address(this))
        );
        bytes memory ackWire = ccip.lastPayload();

        // Base: the ACK releases the draw.
        _armBase();
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            ackWire,
            _noTokens()
        );
        (uint8 status, , , , ) = _repat().getRepatriationAuthorization(authId);
        assertEq(status, 3, "released");
        assertEq(_avail(CHAIN_ARB), 100 ether, "availability restored");
    }
    // ── #1434 P2-w5: the Mode-B stranded return ─────────────────────────────

    function _rlens() internal view returns (RewardRemittanceLensFacet) {
        return RewardRemittanceLensFacet(address(diamond));
    }

    /// Mirror fixture: armed, one stranded record, tokens physically held.
    function _stranded(
        address remitter,
        uint256 remitId,
        uint256 amount
    ) internal {
        _armMirror();
        vpfi.mint(address(diamond), amount);
        _mut().setStrandedRecoveryRaw(remitter, remitId, amount, 7, 1);
    }

    /// §8-5 — the return retires the record EXACTLY ONCE, releases the
    /// earmark, advances the outflow cumulative, and puts the recorded
    /// amount (never a caller figure) on the B1 wire.
    function test_StrandedReturn_RetiresRecordAndSends() public {
        address base = address(0xBA5E);
        _stranded(base, 11, 5 ether);
        ccip.setFee(0.1 ether);
        vm.prank(STRANGER); // permissionless: evidence is the stored record
        _repat().sendStrandedReturn{value: 0.1 ether}(
            base, 11, 5 ether, payable(STRANGER)
        );
        assertEq(
            _rlens().getStrandedRecovery(base, 11).amount,
            0,
            "record retired"
        );
        assertEq(
            _rlens().getStrandedRecoveryReserved(), 0, "earmark released"
        );
        assertEq(
            _rlens().getStrandedReturnedCumulative(),
            5 ether,
            "outflow recorded"
        );
        assertEq(vpfi.balanceOf(address(diamond)), 0, "tokens left custody");
        assertEq(vpfi.balanceOf(address(returnSender)), 0, "nothing stranded");
        assertEq(vpfi.balanceOf(address(ccip)), 5 ether, "pulled by CCIP");
        assertEq(ccip.lastDst(), uint256(CHAIN_BASE));
        assertEq(
            ccip.lastPayload(),
            abi.encode(
                ReturnWire.RETURN_WIRE_TAG_STRANDED_B1,
                base,
                uint256(11),
                uint256(7),
                uint256(5 ether),
                uint256(0)
            )
        );
        // Retire-once: the record is gone.
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.StrandedReturnNothingRecorded.selector,
                base,
                uint256(11)
            )
        );
        _repat().sendStrandedReturn(base, 11, 1, payable(address(this)));
    }

    /// #1566 closure 2 cutover PR 1 — on an activated mirror a quarantined
    /// compensation lands in the holder's `Unclassified` row, and the R4
    /// return draws it FROM THE ROW: the holder releases it to the sender,
    /// the record's held figure, the row's figures and the held part of the
    /// reservation step down with it, and the Diamond's balance never moves.
    function test_StrandedReturn_DrawsAQuarantineFromTheHolderRow() public {
        _armMirror();
        activateRewardCustodyForTest(address(vpfi), 0);
        RewardRemittanceFacet(address(diamond)).setRewardRemittanceReceiver(address(this));
        vpfi.mint(address(diamond), 5 ether); // the receiver forwarded the compensation here
        address base = address(0xBA5E);
        RewardIngressFacet(address(diamond)).onCompensationBudgetReceived(
            address(vpfi), 5 ether, 7, CHAIN_BASE, 11, base, 3 ether, 2 ether, 0, 1, uint64(7 days),
            uint64(24 hours), keccak256("comp-11")
        ); // finalizedAt == 0: quarantined
        RewardCustodyFacet custody = RewardCustodyFacet(address(diamond));
        address holder = custody.rewardCustodyHolder();
        assertEq(custody.rewardCustodyRow(LibVaipakam.RewardCustodyRow.Unclassified), 5 ether, "in the row");
        assertEq(vpfi.balanceOf(holder), 5 ether, "in the holder");
        assertEq(vpfi.balanceOf(address(diamond)), 0, "not in the Diamond");
        assertEq(_rlens().getStrandedRecovery(base, 11).held, 5 ether, "the record knows");

        _repat().sendStrandedReturn(base, 11, 5 ether, payable(address(this)));
        assertEq(custody.rewardCustodyRow(LibVaipakam.RewardCustodyRow.Unclassified), 0, "released from the row");
        assertEq(vpfi.balanceOf(holder), 0, "the holder gave it back");
        assertEq(vpfi.balanceOf(address(ccip)), 5 ether, "pulled by CCIP from the sender");
        assertEq(vpfi.balanceOf(address(diamond)), 0, "the Diamond's balance never moved");
        (uint256 uncountedHeld, uint256 reservedHeld) = _rlens().getUnclassifiedPosition();
        assertEq(uncountedHeld, 0, "the row's figure stepped down");
        assertEq(reservedHeld, 0, "the reservation's held part stepped down");
        assertEq(_rlens().getStrandedRecoveryReserved(), 0, "earmark released");
        assertEq(_rlens().getStrandedRecovery(base, 11).amount, 0, "record retired");
        assertEq(
            _rlens().getIngressPacket(keccak256(abi.encode(uint256(CHAIN_BASE), keccak256("comp-11")))).unclassified,
            0,
            "the packet's record followed"
        );
        // #1566 closure 2 cutover PR 2 — the fourth door: the return counts as
        // a NON-classification exit, and the packet's identity holds.
        (, uint256 protectedIn, uint256 unclassified, uint256 cf, uint256 cr, uint256 disposed, , ) =
            RewardReconciliationFacet(address(diamond)).getPacketReconciliation(
                keccak256(abi.encode(uint256(CHAIN_BASE), keccak256("comp-11")))
            );
        assertEq(protectedIn, 5 ether, "what the packet put into the row");
        assertEq(disposed, 5 ether, "left through the return");
        assertEq(unclassified + cf + cr, 0);
    }

    /// The uncounted aggregate is an ARRIVAL tally: a stranded return does not
    /// decrement it, the returned cumulative records the return instead, so
    /// the two together explain the aggregate exactly. Quarantine 100 then
    /// return 100 before the activation: 100 uncounted, 100 returned, nothing
    /// unexplained. (Until #2910 this was read through the legacy envelope's
    /// netting; that import is retired, so the identity is asserted here on
    /// the figures themselves.)
    function test_UncountedAggregate_QuarantineThenReturn_IsExplainedByTheReturn() public {
        _armMirror();
        RewardRemittanceFacet(address(diamond)).setRewardRemittanceReceiver(address(this));
        vpfi.mint(address(diamond), 100 ether);
        address base = address(0xBA5E);
        RewardIngressFacet(address(diamond)).onCompensationBudgetReceived(
            address(vpfi), 100 ether, 7, CHAIN_BASE, 12, base, 60 ether, 40 ether, 0, 1, uint64(7 days),
            uint64(24 hours), keccak256("comp-12")
        ); // finalizedAt == 0: quarantined, Diamond-side (not activated)
        (, uint256 uncounted) = _rlens().getDeliveredFreshPosition();
        assertEq(uncounted, 100 ether, "the quarantine counts as uncounted");
        _repat().sendStrandedReturn(base, 12, 100 ether, payable(address(this)));
        (, uncounted) = _rlens().getDeliveredFreshPosition();
        assertEq(uncounted, 100 ether, "the return never decremented the aggregate");
        assertEq(_rlens().getStrandedReturnedCumulative(), 100 ether);
        activateRewardCustodyForTest(address(vpfi), 0);
        (, uncounted) = _rlens().getDeliveredFreshPosition();
        assertEq(uncounted, _rlens().getStrandedReturnedCumulative(), "quarantined then returned: nothing unexplained");
    }

    function test_StrandedReturn_UnknownRecordReverts() public {
        _armMirror();
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.StrandedReturnNothingRecorded.selector,
                address(0xBA5E),
                uint256(99)
            )
        );
        _repat().sendStrandedReturn(
            address(0xBA5E), 99, 1 ether, payable(address(this))
        );
    }

    /// Lane capacity is checked BEFORE the one-shot retire: an
    /// over-capacity return fails retryably with the record intact.
    function test_StrandedReturn_LaneCapacityRetryable() public {
        address base = address(0xBA5E);
        _stranded(base, 11, 40 ether);
        pool.setOutbound(SEL_BASE, true, 10 ether);
        vm.expectRevert();
        _repat().sendStrandedReturn(base, 11, 40 ether, payable(address(this)));
        assertEq(
            _rlens().getStrandedRecovery(base, 11).amount,
            40 ether,
            "record intact after a failed send"
        );
        pool.setOutbound(SEL_BASE, true, 100 ether);
        _repat().sendStrandedReturn(base, 11, 40 ether, payable(address(this)));
        assertEq(_rlens().getStrandedRecovery(base, 11).amount, 0);
    }

    /// Receiver leg: the B1 branch decodes, forwards the tokens to the
    /// Diamond, and the ingress credits ENTITLEMENT-BOUNDED, quarantining
    /// the excess in the overage position and clearing the R6 gate held
    /// by exactly this receipt.
    function test_StrandedReturn_BaseCreditsAndClearsGate() public {
        _armBase();
        _mut().setRemitReservationCompRaw(11, CHAIN_ARB, 2, 4 ether, 1);
        _mut().setCompensationGateRaw(CHAIN_ARB, 11);
        vpfi.mint(address(returnReceiver), 5 ether);
        relay.relay(
            returnReceiver,
            CHAIN_ARB,
            address(0),
            abi.encode(
                ReturnWire.RETURN_WIRE_TAG_STRANDED_B1,
                address(diamond),
                uint256(11),
                uint256(1),
                uint256(5 ether),
                uint256(0)
            ),
            _oneToken(5 ether)
        );
        (uint256 recovered, uint256 redispatched, uint256 overage) =
            _rlens().getRecoveryPosition();
        assertEq(recovered, 4 ether, "credited to entitlement");
        assertEq(redispatched, 0);
        assertEq(overage, 1 ether, "excess quarantined, not credited");
        assertEq(_rlens().getRecoveredForReceipt(11), 4 ether);
        assertEq(
            _rlens().getCompensationOutstanding(CHAIN_ARB),
            0,
            "return settlement cleared the gate"
        );
        assertEq(vpfi.balanceOf(address(diamond)), 5 ether, "tokens home");
    }

    /// Codex #2198 r1 — the packet is recorded ON EVERY DEPLOYMENT: a
    /// stranded return landing on a canonical chain whose custody is NOT
    /// activated is stamped like any other (the second PR's reconciliation
    /// reads the record; the replay guard is the record's), while the tokens
    /// stay Diamond-side and nothing enters the row.
    function test_StrandedReturn_RecordedWhenNotActivated() public {
        _armBase();
        _mut().setRemitReservationCompRaw(11, CHAIN_ARB, 2, 4 ether, 1);
        _repat().setRepatriationEndpoints(address(0), address(this)); // this test is the receiver
        vpfi.mint(address(diamond), 4 ether); // the receiver forwarded the return here
        bytes32 id = keccak256("ret-11");
        RewardCompensationDispatchFacet(address(diamond)).onStrandedReturnReceived(
            address(diamond), 11, 1, CHAIN_ARB, address(vpfi), 4 ether, 4 ether, 0, id
        );
        bytes32 h = keccak256(abi.encode(uint256(CHAIN_ARB), id));
        LibVaipakam.IngressPacket memory p = _rlens().getIngressPacket(h);
        assertGt(p.arrivedAt, 0, "recorded on a deployment whose custody is not activated");
        assertEq(p.kind, 3, "a stranded-return packet");
        assertEq(p.actualReceived, 4 ether);
        assertEq(p.remitId, 11);
        assertEq(p.unclassified, 0, "nothing of it is in the row");
        assertEq(vpfi.balanceOf(address(diamond)), 4 ether, "the tokens stay Diamond-side");
        assertEq(_rlens().getRecoveredForReceipt(11), 4 ether, "credited as before");
        // And the record's replay guard covers this delivery.
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.IngressPacketReplayed.selector, h));
        RewardCompensationDispatchFacet(address(diamond)).onStrandedReturnReceived(
            address(diamond), 11, 1, CHAIN_ARB, address(vpfi), 4 ether, 4 ether, 0, id
        );
    }

    /// Chain binding: a return authenticated from the WRONG chain cannot
    /// consume another chain's one-shot recovery.
    function test_StrandedReturn_WrongSourceChainRefused() public {
        _armBase();
        _mut().setRemitReservationCompRaw(11, CHAIN_ARB, 2, 4 ether, 1);
        vpfi.mint(address(returnReceiver), 4 ether);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.StrandedReturnWrongSourceChain.selector,
                CHAIN_OP,
                CHAIN_ARB
            )
        );
        relay.relay(
            returnReceiver,
            CHAIN_OP,
            address(0),
            abi.encode(
                ReturnWire.RETURN_WIRE_TAG_STRANDED_B1,
                address(diamond),
                uint256(11),
                uint256(1),
                uint256(4 ether),
                uint256(0)
            ),
            _oneToken(4 ether)
        );
    }

    /// Era binding: a stale-era receipt (another issuing deployment)
    /// fails closed and re-executable — the R6e runbook's case.
    function test_StrandedReturn_WrongEraRefused() public {
        _armBase();
        vpfi.mint(address(returnReceiver), 1 ether);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.StrandedReturnWrongEra.selector,
                address(0xDEAD)
            )
        );
        relay.relay(
            returnReceiver,
            CHAIN_ARB,
            address(0),
            abi.encode(
                ReturnWire.RETURN_WIRE_TAG_STRANDED_B1,
                address(0xDEAD),
                uint256(11),
                uint256(7),
                uint256(1 ether),
                uint256(0)
            ),
            _oneToken(1 ether)
        );
    }
    /// #1660 r2 — returns are CHUNKABLE: partial retirement keeps the
    /// remainder retryable against a destination lane ceiling the mirror
    /// cannot read; the wire carries the post-chunk remainder; zero and
    /// over-record amounts refuse.
    function test_StrandedReturn_ChunkedPartialRetirement() public {
        address base = address(0xBA5E);
        _stranded(base, 11, 5 ether);
        vm.expectRevert(
            abi.encodeWithSelector(
                RepatriationFacet.StrandedReturnBadAmount.selector,
                uint256(6 ether),
                uint256(5 ether)
            )
        );
        _repat().sendStrandedReturn(base, 11, 6 ether, payable(address(this)));

        _repat().sendStrandedReturn(base, 11, 2 ether, payable(address(this)));
        assertEq(
            _rlens().getStrandedRecovery(base, 11).amount,
            3 ether,
            "remainder retained"
        );
        assertEq(_rlens().getStrandedRecoveryReserved(), 3 ether);
        assertEq(_rlens().getStrandedReturnedCumulative(), 2 ether);
        assertEq(
            ccip.lastPayload(),
            abi.encode(
                ReturnWire.RETURN_WIRE_TAG_STRANDED_B1,
                base,
                uint256(11),
                uint256(7),
                uint256(2 ether),
                uint256(3 ether)
            )
        );
        // The terminal chunk retires the record.
        _repat().sendStrandedReturn(base, 11, 3 ether, payable(address(this)));
        assertEq(_rlens().getStrandedRecovery(base, 11).amount, 0);
        assertEq(_rlens().getStrandedReturnedCumulative(), 5 ether);
    }

    // ── #917: a retired mirror returns its pending surplus to Base ──────────

    /// The Base Diamond a retiring mirror detached from (stand-in address).
    address internal constant BASE_DEPLOYMENT = address(0xBA5E);

    function _custodyRow(LibVaipakam.RewardCustodyRow r) internal view returns (uint256) {
        return RewardCustodyFacet(address(diamond)).rewardCustodyRow(r);
    }

    /// Mirror fixture: custody activated with `surplus` live, then DETACHED
    /// (era 0 retired with the live row), era 0 proven closed and finalized
    /// into the pending-surplus row. Retired only when `retire`.
    function _detachedWithSurplus(uint256 surplus, bool retire) internal {
        _armMirror();
        _rep().setBaseRewardDeployment(BASE_DEPLOYMENT);
        _ensureRewardClockLaunched();
        vm.warp(block.timestamp + 3 days);
        RewardRemittanceFacet(address(diamond)).setRewardRemittanceReceiver(address(this));
        activateRewardCustodyForTest(address(vpfi), surplus);
        _rep().setBaseChainId(0);
        RewardEraFacet era = RewardEraFacet(address(diamond));
        _mut().setCustodyEraCountersRaw(0, era.getCustodyEra(1).boundaryDay, 0);
        era.finalizeCustodyEra(0);
        assertEq(_custodyRow(LibVaipakam.RewardCustodyRow.PendingSurplus), surplus, "fixture: pending surplus");
        if (retire) _rep().retireRewardChain();
    }

    /// Detaching a mirror records the base it left; any other role change
    /// clears the record, so it always names the chain that last funded it.
    function test_Detach_RecordsTheBaseItLeft() public {
        _armMirror();
        _rep().setBaseRewardDeployment(BASE_DEPLOYMENT);
        (bool retired, uint32 returnChainId, address returnDeployment, ) = _rep().getRewardChainRetirement();
        assertFalse(retired);
        assertEq(returnChainId, 0, "a live mirror has no return destination");
        assertEq(returnDeployment, address(0));
        _rep().setBaseChainId(0);
        (, returnChainId, returnDeployment, ) = _rep().getRewardChainRetirement();
        assertEq(returnChainId, CHAIN_BASE, "detached from Base");
        assertEq(returnDeployment, BASE_DEPLOYMENT, "and from that Base Diamond");
        // Rebinding the Base deployment while Detached does not move the record.
        _rep().setBaseRewardDeployment(address(0xBEEF));
        (, , returnDeployment, ) = _rep().getRewardChainRetirement();
        assertEq(returnDeployment, BASE_DEPLOYMENT, "the detach origin is pinned");
        _rep().setBaseChainId(CHAIN_BASE);
        (, returnChainId, returnDeployment, ) = _rep().getRewardChainRetirement();
        assertEq(returnChainId, 0, "re-attached: the record is cleared");
        assertEq(returnDeployment, address(0));
    }

    /// Retiring needs a detached former mirror; the canonical chain, a live
    /// mirror and a chain that never mirrored are refused by role.
    function test_Retire_OnlyADetachedFormerMirror() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.RewardChainNotRetirable.selector,
                uint8(LibVaipakam.RewardRole.Canonical),
                uint32(0),
                address(0)
            )
        );
        _rep().retireRewardChain();

        _armMirror();
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.RewardChainNotRetirable.selector,
                uint8(LibVaipakam.RewardRole.Mirror),
                uint32(0),
                address(0)
            )
        );
        _rep().retireRewardChain();

        // A mirror whose Base deployment was never configured has no Diamond
        // to name on the wire, so it is not retirable either.
        _rep().setBaseChainId(0);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.RewardChainNotRetirable.selector,
                uint8(LibVaipakam.RewardRole.Detached),
                CHAIN_BASE,
                address(0)
            )
        );
        _rep().retireRewardChain();

        // A former CANONICAL chain that went Detached has no base to return
        // to, so it is never retirable.
        vm.chainId(CHAIN_BASE);
        _rep().setIsCanonicalRewardChain(true);
        _rep().setBaseChainId(0);
        _rep().setIsCanonicalRewardChain(false);
        assertEq(_rep().getRewardRole(), uint8(LibVaipakam.RewardRole.Detached));
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.RewardChainNotRetirable.selector,
                uint8(LibVaipakam.RewardRole.Detached),
                uint32(0),
                address(0)
            )
        );
        _rep().retireRewardChain();

        vm.prank(STRANGER);
        vm.expectRevert();
        _rep().retireRewardChain();
    }

    /// Retired is one-way: both role setters refuse every write, even an
    /// idempotent one, and a second retirement is refused.
    function test_Retire_FreezesTheRole() public {
        _armMirror();
        _rep().setBaseRewardDeployment(BASE_DEPLOYMENT);
        _rep().setBaseChainId(0);
        _rep().retireRewardChain();
        (bool retired, uint32 returnChainId, address returnDeployment, uint256 returned) =
            _rep().getRewardChainRetirement();
        assertTrue(retired);
        assertEq(returnChainId, CHAIN_BASE);
        assertEq(returnDeployment, BASE_DEPLOYMENT);
        assertEq(returned, 0);
        assertEq(_rep().getRewardRole(), uint8(LibVaipakam.RewardRole.Detached), "still resolved as Detached");

        vm.expectRevert(IVaipakamErrors.RewardChainIsRetired.selector);
        _rep().setBaseChainId(CHAIN_BASE);
        vm.expectRevert(IVaipakamErrors.RewardChainIsRetired.selector);
        _rep().setBaseChainId(0);
        vm.expectRevert(IVaipakamErrors.RewardChainIsRetired.selector);
        _rep().setIsCanonicalRewardChain(true);
        vm.expectRevert(IVaipakamErrors.RewardChainIsRetired.selector);
        _rep().setIsCanonicalRewardChain(false);
        vm.expectRevert(IVaipakamErrors.RewardChainIsRetired.selector);
        _rep().retireRewardChain();
    }

    /// The send draws the pending-surplus row (measured, holder to sender),
    /// is chunkable, carries only the amount, and goes to the base the chain
    /// detached from. Permissionless: the caller pays the CCIP fee only.
    function test_RetiredSurplus_SendsFromThePendingRow() public {
        _detachedWithSurplus(7 ether, true);
        address holder = RewardCustodyFacet(address(diamond)).rewardCustodyHolder();
        uint256 holderBefore = vpfi.balanceOf(holder);
        ccip.setFee(0.1 ether);

        vm.expectRevert(
            abi.encodeWithSelector(RepatriationFacet.RetiredSurplusBadAmount.selector, uint256(8 ether), uint256(7 ether))
        );
        _repat().sendRetiredSurplusReturn(8 ether, payable(address(this)));
        vm.expectRevert(
            abi.encodeWithSelector(RepatriationFacet.RetiredSurplusBadAmount.selector, uint256(0), uint256(7 ether))
        );
        _repat().sendRetiredSurplusReturn(0, payable(address(this)));

        vm.prank(STRANGER);
        _repat().sendRetiredSurplusReturn{value: 0.1 ether}(3 ether, payable(STRANGER));
        assertEq(_custodyRow(LibVaipakam.RewardCustodyRow.PendingSurplus), 4 ether, "the row stepped down");
        assertEq(holderBefore - vpfi.balanceOf(holder), 3 ether, "the holder released it");
        assertEq(vpfi.balanceOf(address(returnSender)), 0, "nothing stranded in escrow");
        assertEq(vpfi.balanceOf(address(ccip)), 3 ether, "pulled by CCIP");
        assertEq(ccip.lastDst(), uint256(CHAIN_BASE), "to the base it detached from");
        assertEq(
            ccip.lastPayload(),
            abi.encode(ReturnWire.RETURN_WIRE_TAG_RETIRED_SURPLUS_R1, BASE_DEPLOYMENT, uint256(3 ether)),
            "names the Base Diamond it detached from"
        );
        assertEq(ccip.lastTokenAmount(), 3 ether);
        assertEq(
            returnSender.quoteRetiredSurplusReturn(uint256(CHAIN_BASE), BASE_DEPLOYMENT, 3 ether), 0.1 ether, "the quote prices the same message"
        );
        (, , , uint256 returned) = _rep().getRewardChainRetirement();
        assertEq(returned, 3 ether);

        _repat().sendRetiredSurplusReturn{value: 0.1 ether}(4 ether, payable(address(this)));
        assertEq(_custodyRow(LibVaipakam.RewardCustodyRow.PendingSurplus), 0, "the terminal chunk empties the row");
        (, , , returned) = _rep().getRewardChainRetirement();
        assertEq(returned, 7 ether);
    }

    /// Plain Detached opens no exit: every rebind passes through it.
    function test_RetiredSurplus_RefusedUntilRetired() public {
        _detachedWithSurplus(2 ether, false);
        vm.expectRevert(RepatriationFacet.RetiredSurplusChainNotRetired.selector);
        _repat().sendRetiredSurplusReturn(2 ether, payable(address(this)));
        assertEq(_custodyRow(LibVaipakam.RewardCustodyRow.PendingSurplus), 2 ether);
    }

    /// With the return transport unset nothing moves.
    function test_RetiredSurplus_RefusedWithoutTheSender() public {
        _detachedWithSurplus(2 ether, true);
        _repat().setRepatriationEndpoints(address(0), address(0));
        vm.expectRevert(RepatriationFacet.RepatriationNotConfigured.selector);
        _repat().sendRetiredSurplusReturn(2 ether, payable(address(this)));
        assertEq(_custodyRow(LibVaipakam.RewardCustodyRow.PendingSurplus), 2 ether);
    }

    /// Mirror-outbound lane capacity is checked before any effect: an
    /// over-capacity send fails retryably with the row intact.
    function test_RetiredSurplus_LaneCapacityRetryable() public {
        _detachedWithSurplus(5 ether, true);
        pool.setOutbound(SEL_BASE, true, 1 ether);
        vm.expectRevert();
        _repat().sendRetiredSurplusReturn(5 ether, payable(address(this)));
        assertEq(_custodyRow(LibVaipakam.RewardCustodyRow.PendingSurplus), 5 ether, "row intact after a failed send");
        _repat().sendRetiredSurplusReturn(1 ether, payable(address(this)));
        assertEq(_custodyRow(LibVaipakam.RewardCustodyRow.PendingSurplus), 4 ether, "a chunk within capacity goes");
    }

    /// Base credits exactly what arrived to the recycle bucket as relocated
    /// custody, attributed to the authenticated source chain.
    function test_RetiredSurplus_BaseCreditsWhatArrives() public {
        _armBase();
        ConfigFacet cfg = ConfigFacet(address(diamond));
        uint256 bucketBefore = cfg.getRecycleBucket();
        uint256 creditedBefore = cfg.getRecycleCreditedCumulative();
        uint256 todayBefore = cfg.getRecycledCreditedByDay(0);
        vpfi.mint(address(returnReceiver), 6 ether);
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            abi.encode(ReturnWire.RETURN_WIRE_TAG_RETIRED_SURPLUS_R1, address(diamond), uint256(6 ether)),
            _oneToken(6 ether)
        );
        assertEq(cfg.getRecycleBucket(), bucketBefore + 6 ether, "credited to the bucket");
        // Relocated custody, not absorption: the day feed that sizes the
        // trailing average and the first-time cumulative do not move.
        assertEq(cfg.getRecycleCreditedCumulative(), creditedBefore, "no new absorption");
        assertEq(cfg.getRecycledCreditedByDay(0), todayBefore, "the day feed is untouched");
        assertEq(_repat().getChainRetiredSurplusReturned(CHAIN_ARB), 6 ether, "attributed to the source");
        assertEq(vpfi.balanceOf(address(diamond)), 6 ether, "tokens home");
        assertEq(vpfi.balanceOf(address(returnReceiver)), 0);
    }

    /// The receiver refuses a malformed retired-surplus delivery, and the
    /// Diamond ingress takes VPFI from its receiver only.
    function test_RetiredSurplus_MalformedDeliveriesRefused() public {
        _armBase();
        vpfi.mint(address(returnReceiver), 6 ether);
        bytes memory ok =
            abi.encode(ReturnWire.RETURN_WIRE_TAG_RETIRED_SURPLUS_R1, address(diamond), uint256(6 ether));

        vm.expectRevert(abi.encodeWithSelector(VpfiReturnReceiver.WrongTokenCount.selector, 0));
        relay.relay(returnReceiver, uint256(CHAIN_ARB), address(0), ok, _noTokens());

        vm.expectRevert(abi.encodeWithSelector(VpfiReturnReceiver.AmountMismatch.selector, 6 ether, 5 ether));
        relay.relay(returnReceiver, uint256(CHAIN_ARB), address(0), ok, _oneToken(5 ether));

        vm.expectRevert(abi.encodeWithSelector(VpfiReturnReceiver.PayloadSizeMismatch.selector, 64, 96));
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            abi.encode(ReturnWire.RETURN_WIRE_TAG_RETIRED_SURPLUS_R1, uint256(6 ether)),
            _oneToken(6 ether)
        );

        // A return naming another Base Diamond (one this Diamond replaced)
        // fails closed and re-executable, never credited here.
        vm.expectRevert(abi.encodeWithSelector(RepatriationFacet.RepatriationWrongEra.selector, address(0xDEAD)));
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            abi.encode(ReturnWire.RETURN_WIRE_TAG_RETIRED_SURPLUS_R1, address(0xDEAD), uint256(6 ether)),
            _oneToken(6 ether)
        );

        // A token other than VPFI is refused at the Diamond.
        ERC20Mock other = new ERC20Mock("X", "X", 18);
        other.mint(address(returnReceiver), 6 ether);
        ICrossChainMessenger.TokenAmount[] memory wrong = new ICrossChainMessenger.TokenAmount[](1);
        wrong[0] = ICrossChainMessenger.TokenAmount({token: address(other), amount: 6 ether});
        vm.expectRevert(RepatriationFacet.RepatriationDeliveryInvalid.selector);
        relay.relay(returnReceiver, uint256(CHAIN_ARB), address(0), ok, wrong);

        vm.expectRevert(abi.encodeWithSelector(RepatriationFacet.OnlyRepatriationReceiver.selector, address(this)));
        _repat().onRetiredSurplusReturnReceived(CHAIN_ARB, address(diamond), address(vpfi), 1 ether, 1 ether);
    }

    // ── #2376 — the untyped return leg ──────────────────────────────────────

    /// Mirror fixture: custody activated, one whole-fresh budget delivery of
    /// `amount` from `BASE_DEPLOYMENT` for day 1, its transport batch parked
    /// and (when `ack`) acknowledged, so its remainder is released.
    function _releasedRemainder(uint256 amount, bool ack) internal returns (bytes32 h) {
        h = _deliveredForDayOne(amount);
        _mut().parkTransportBatchRaw(h);
        if (ack) _mut().acknowledgeTransportBatchRaw(h);
    }

    /// Mirror fixture: custody activated and one whole-fresh budget delivery
    /// of `amount` for day 1, its batch neither parked nor acknowledged.
    function _deliveredForDayOne(uint256 amount) internal returns (bytes32 h) {
        _armMirror();
        _ensureRewardClockLaunched();
        vm.warp(block.timestamp + 5 days);
        RewardRemittanceFacet(address(diamond)).setRewardRemittanceReceiver(address(this));
        activateRewardCustodyForTest(address(vpfi), 0);
        vpfi.mint(address(diamond), amount); // the receiver forwarded the delivery here
        h = LibD8Delivery.deliverFresh(
            address(diamond), address(vpfi), amount, 1, CHAIN_BASE, 7, BASE_DEPLOYMENT, keccak256("u-1")
        );
    }

    function _remainderOf(bytes32 h) internal view returns (uint256 amount, uint256 debited) {
        (, amount, , , debited) = RewardEpochFacet(address(diamond)).getTransportRemainder(h);
    }

    /// The released remainder leaves for Base in chunks: each chunk debits the
    /// remainder and the packet (as a disposal, not a classification), leaves
    /// the `Unclassified` row measured, and rides a message naming the packet
    /// and the Base Diamond that sent it.
    function test_UntypedReturn_SendsTheReleasedRemainderHome() public {
        bytes32 h = _releasedRemainder(10 ether, true);
        address holder = RewardCustodyFacet(address(diamond)).rewardCustodyHolder();
        uint256 holderBefore = vpfi.balanceOf(holder);
        assertEq(_custodyRow(LibVaipakam.RewardCustodyRow.Unclassified), 10 ether, "fixture: untyped in the row");

        _repat().sendUntypedRemainderReturn(h, 4 ether, payable(address(this)));
        (uint256 left, uint256 debited) = _remainderOf(h);
        assertEq(left, 6 ether, "the remainder stepped down");
        assertEq(debited, 4 ether, "and records what left");
        LibVaipakam.IngressPacket memory p = RewardRemittanceLensFacet(address(diamond)).getIngressPacket(h);
        assertEq(p.unclassified, 6 ether, "the packet's untyped remainder stepped down");
        assertEq(p.disposed, 4 ether, "as a non-classification exit");
        assertEq(p.classifiedFresh + p.classifiedRecycled, 0, "nothing was typed");
        assertEq(_custodyRow(LibVaipakam.RewardCustodyRow.Unclassified), 6 ether, "the row stepped down");
        assertEq(holderBefore - vpfi.balanceOf(holder), 4 ether, "the holder released it");
        assertEq(vpfi.balanceOf(address(returnSender)), 0, "nothing stranded in escrow");
        assertEq(vpfi.balanceOf(address(ccip)), 4 ether, "pulled by CCIP");
        assertEq(ccip.lastDst(), uint256(CHAIN_BASE), "to the bound base chain");
        assertEq(
            ccip.lastPayload(),
            abi.encode(ReturnWire.RETURN_WIRE_TAG_UNTYPED_REMAINDER_U1, BASE_DEPLOYMENT, h, uint256(4 ether)),
            "names the Base Diamond that sent the packet, and the packet"
        );
        assertEq(
            returnSender.quoteUntypedRemainderReturn(uint256(CHAIN_BASE), BASE_DEPLOYMENT, h, 4 ether),
            ccip.fee(),
            "the quote prices the same message"
        );
        assertEq(_repat().getUntypedRemainderReturnedCumulative(), 4 ether);

        _repat().sendUntypedRemainderReturn(h, 6 ether, payable(address(this)));
        (left, debited) = _remainderOf(h);
        assertEq(left, 0, "the terminal chunk empties the remainder");
        assertEq(debited, 10 ether);
        assertEq(_custodyRow(LibVaipakam.RewardCustodyRow.Unclassified), 0);
        assertEq(_repat().getUntypedRemainderReturnedCumulative(), 10 ether);
    }

    /// The return goes to the packet's issuer, not to whichever Base the
    /// mirror follows when the send runs (#3015's rule): a mirror that has
    /// since rebound to another Base still sends it to the chain that
    /// delivered it.
    function test_UntypedReturn_GoesToTheIssuer_NotTheCurrentBase() public {
        bytes32 h = _releasedRemainder(5 ether, true);
        // Detach, then bind to another Base: the rebind route.
        _rep().setBaseChainId(0);
        _rep().setBaseChainId(CHAIN_OP);
        _repat().sendUntypedRemainderReturn(h, 2 ether, payable(address(this)));
        assertEq(ccip.lastDst(), uint256(CHAIN_BASE), "to the chain that delivered the packet");
        assertEq(
            ccip.lastPayload(),
            abi.encode(ReturnWire.RETURN_WIRE_TAG_UNTYPED_REMAINDER_U1, BASE_DEPLOYMENT, h, uint256(2 ether)),
            "naming the Base Diamond that sent it"
        );
    }

    /// Only a RELEASED remainder leaves: a parked-but-unacknowledged batch is
    /// refused, as is a packet with no batch, a zero amount and an amount past
    /// what the remainder holds. Nothing moves on any refusal.
    function test_UntypedReturn_RefusedUnlessReleasedAndBounded() public {
        bytes32 h = _releasedRemainder(5 ether, false);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.TransportBatchNotReleased.selector, h, h));
        _repat().sendUntypedRemainderReturn(h, 1 ether, payable(address(this)));

        bytes32 unknown = keccak256("nobody");
        vm.expectRevert(abi.encodeWithSelector(RepatriationFacet.UntypedReturnNoRemainder.selector, unknown));
        _repat().sendUntypedRemainderReturn(unknown, 1 ether, payable(address(this)));

        _mut().acknowledgeTransportBatchRaw(h);
        vm.expectRevert(RepatriationFacet.UntypedReturnBadAmount.selector);
        _repat().sendUntypedRemainderReturn(h, 0, payable(address(this)));
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.TransportRemainderExceeded.selector, h, 6 ether, 5 ether)
        );
        _repat().sendUntypedRemainderReturn(h, 6 ether, payable(address(this)));
        (uint256 left, ) = _remainderOf(h);
        assertEq(left, 5 ether, "intact after every refusal");
        assertEq(_custodyRow(LibVaipakam.RewardCustodyRow.Unclassified), 5 ether);
    }

    /// The send is ADMIN-gated, and mirror-only.
    function test_UntypedReturn_AdminOnly_MirrorOnly() public {
        bytes32 h = _releasedRemainder(5 ether, true);
        vm.prank(STRANGER);
        vm.expectRevert();
        _repat().sendUntypedRemainderReturn(h, 1 ether, payable(STRANGER));
        _rep().setIsCanonicalRewardChain(true);
        vm.expectRevert(RepatriationFacet.RepatriationWrongChainRole.selector);
        _repat().sendUntypedRemainderReturn(h, 1 ether, payable(address(this)));
    }

    /// Mirror-outbound lane capacity is checked before any effect: an
    /// over-capacity send fails retryably with the remainder intact.
    function test_UntypedReturn_LaneCapacityRetryable() public {
        bytes32 h = _releasedRemainder(5 ether, true);
        pool.setOutbound(SEL_BASE, true, 1 ether);
        vm.expectRevert();
        _repat().sendUntypedRemainderReturn(h, 5 ether, payable(address(this)));
        (uint256 left, ) = _remainderOf(h);
        assertEq(left, 5 ether, "remainder intact after a failed send");
        _repat().sendUntypedRemainderReturn(h, 1 ether, payable(address(this)));
        (left, ) = _remainderOf(h);
        assertEq(left, 4 ether, "a chunk within capacity goes");
    }

    /// Base credits exactly what arrived to the recycle bucket as relocated
    /// custody, automatically, attributed to the source chain.
    function test_UntypedReturn_BaseCreditsWhatArrives() public {
        _armBase();
        ConfigFacet cfg = ConfigFacet(address(diamond));
        uint256 bucketBefore = cfg.getRecycleBucket();
        uint256 creditedBefore = cfg.getRecycleCreditedCumulative();
        uint256 todayBefore = cfg.getRecycledCreditedByDay(0);
        bytes32 mirrorPacket = keccak256("mirror-packet");
        vpfi.mint(address(returnReceiver), 6 ether);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit RepatriationFacet.UntypedRemainderReturnSettled(CHAIN_ARB, mirrorPacket, 6 ether, 6 ether);
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            abi.encode(ReturnWire.RETURN_WIRE_TAG_UNTYPED_REMAINDER_U1, address(diamond), mirrorPacket, uint256(6 ether)),
            _oneToken(6 ether)
        );
        assertEq(cfg.getRecycleBucket(), bucketBefore + 6 ether, "credited to the bucket");
        assertEq(cfg.getRecycleCreditedCumulative(), creditedBefore, "no new absorption");
        assertEq(cfg.getRecycledCreditedByDay(0), todayBefore, "the day feed is untouched");
        assertEq(_repat().getChainUntypedRemainderReturned(CHAIN_ARB), 6 ether, "attributed to the source");
        assertEq(vpfi.balanceOf(address(diamond)), 6 ether, "tokens home");
        assertEq(vpfi.balanceOf(address(returnReceiver)), 0);
    }

    /// A return naming a Base Diamond this one replaced fails closed (CCIP
    /// keeps it re-executable), a malformed payload is refused, and the
    /// Diamond ingress takes a delivery from its receiver only.
    function test_UntypedReturn_BaseRefusesWrongEraAndMalformed() public {
        _armBase();
        vpfi.mint(address(returnReceiver), 6 ether);
        bytes32 mirrorPacket = keccak256("mirror-packet");
        vm.expectRevert(abi.encodeWithSelector(RepatriationFacet.RepatriationWrongEra.selector, BASE_DEPLOYMENT));
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            abi.encode(ReturnWire.RETURN_WIRE_TAG_UNTYPED_REMAINDER_U1, BASE_DEPLOYMENT, mirrorPacket, uint256(6 ether)),
            _oneToken(6 ether)
        );
        vm.expectRevert(abi.encodeWithSelector(VpfiReturnReceiver.PayloadSizeMismatch.selector, 96, 128));
        relay.relay(
            returnReceiver,
            uint256(CHAIN_ARB),
            address(0),
            abi.encode(ReturnWire.RETURN_WIRE_TAG_UNTYPED_REMAINDER_U1, address(diamond), uint256(6 ether)),
            _oneToken(6 ether)
        );
        vm.expectRevert(abi.encodeWithSelector(RepatriationFacet.OnlyRepatriationReceiver.selector, address(this)));
        _repat().onUntypedRemainderReturnReceived(
            CHAIN_ARB, address(diamond), mirrorPacket, address(vpfi), 1 ether, 1 ether
        );
        assertEq(_repat().getChainUntypedRemainderReturned(CHAIN_ARB), 0, "nothing credited");
    }

    // ── #3360 part B — the keeper's return of a closed day's leftover ───────

    address internal constant KEEPER = address(0x6EE9);

    function _grantKeeper() internal {
        AccessControlFacet(address(diamond)).grantRole(LibAccessControl.KEEPER_ROLE, KEEPER);
        vm.deal(KEEPER, 10 ether);
    }

    /// Day 1 elapses, the mirror closes it, and the closure proof completes.
    function _closeDayOne() internal {
        _rep().closeDay(1);
        (, , bool closed) = RewardClosureFacet(address(diamond)).startDayClosure(1);
        assertTrue(closed, "fixture: no obligation covers day 1, so it closes at start");
    }

    /// The keeper sends a closed day's whole leftover home in one call: it
    /// parks the batch itself, needs no acknowledgment, and the value leaves
    /// for the packet's issuer exactly as the operator's route sends it.
    function test_KeeperReturn_ParksAndSendsAClosedDaysLeftover() public {
        bytes32 h = _deliveredForDayOne(10 ether);
        _grantKeeper();
        _closeDayOne();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit RepatriationFacet.ClosedDayRemainderReturnedByKeeper(h, 1, 10 ether, KEEPER);
        vm.prank(KEEPER);
        _repat().returnClosedDayRemainder(h, 10 ether, payable(KEEPER));

        (uint256 left, uint256 debited) = _remainderOf(h);
        assertEq(left, 0, "the whole remainder left");
        assertEq(debited, 10 ether);
        (, , , bool acked, ) = RewardEpochFacet(address(diamond)).getTransportRemainder(h);
        assertFalse(acked, "no acknowledgment was needed");
        (, , , , bool released) = RewardEpochFacet(address(diamond)).getTransportBatch(h);
        assertFalse(released, "and none was recorded");
        assertEq(_custodyRow(LibVaipakam.RewardCustodyRow.Unclassified), 0, "the untyped row emptied");
        assertEq(vpfi.balanceOf(address(ccip)), 10 ether, "pulled by CCIP");
        assertEq(ccip.lastDst(), uint256(CHAIN_BASE), "to the chain that sent it");
        assertEq(
            ccip.lastPayload(),
            abi.encode(ReturnWire.RETURN_WIRE_TAG_UNTYPED_REMAINDER_U1, BASE_DEPLOYMENT, h, uint256(10 ether)),
            "naming the Base Diamond that sent the packet"
        );
        assertEq(_repat().getUntypedRemainderReturnedCumulative(), 10 ether);
    }

    /// The keeper can size a part to the lane, and a later call takes the
    /// rest from the batch it already parked.
    function test_KeeperReturn_InParts() public {
        bytes32 h = _deliveredForDayOne(5 ether);
        _grantKeeper();
        _closeDayOne();
        vm.startPrank(KEEPER);
        _repat().returnClosedDayRemainder(h, 2 ether, payable(KEEPER));
        _repat().returnClosedDayRemainder(h, 3 ether, payable(KEEPER));
        vm.stopPrank();
        (uint256 left, uint256 debited) = _remainderOf(h);
        assertEq(left, 0);
        assertEq(debited, 5 ether);
    }

    /// Refusals, each leaving the batch intact: a day not yet closed, a
    /// caller without the keeper role, the keeper pause, a zero amount and an
    /// amount past the remainder.
    function test_KeeperReturn_Refusals() public {
        bytes32 h = _deliveredForDayOne(5 ether);
        _grantKeeper();

        vm.prank(KEEPER);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.TransportDayNotClosed.selector, h, 1));
        _repat().returnClosedDayRemainder(h, 1 ether, payable(KEEPER));

        _closeDayOne();
        vm.prank(STRANGER);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAccessControl.AccessControlUnauthorizedAccount.selector, STRANGER, LibAccessControl.KEEPER_ROLE
            )
        );
        _repat().returnClosedDayRemainder(h, 1 ether, payable(STRANGER));

        AdminFacet(address(diamond)).setKeepersPaused(true);
        vm.prank(KEEPER);
        vm.expectRevert(IVaipakamErrors.KeepersPaused.selector);
        _repat().returnClosedDayRemainder(h, 1 ether, payable(KEEPER));
        AdminFacet(address(diamond)).setKeepersPaused(false);

        vm.prank(KEEPER);
        vm.expectRevert(RepatriationFacet.UntypedReturnBadAmount.selector);
        _repat().returnClosedDayRemainder(h, 0, payable(KEEPER));

        vm.prank(KEEPER);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.TransportRemainderExceeded.selector, h, 6 ether, 5 ether)
        );
        _repat().returnClosedDayRemainder(h, 6 ether, payable(KEEPER));

        (, , , , bool released) = RewardEpochFacet(address(diamond)).getTransportBatch(h);
        assertFalse(released);
        assertEq(_custodyRow(LibVaipakam.RewardCustodyRow.Unclassified), 5 ether, "nothing moved");
    }

    /// A packet with no batch is refused by the shared body, and the route is
    /// mirror-only.
    function test_KeeperReturn_UnknownPacketAndMirrorOnly() public {
        bytes32 h = _deliveredForDayOne(5 ether);
        _grantKeeper();
        _closeDayOne();
        bytes32 unknown = keccak256("nobody");
        vm.prank(KEEPER);
        vm.expectRevert(abi.encodeWithSelector(RepatriationFacet.UntypedReturnNoRemainder.selector, unknown));
        _repat().returnClosedDayRemainder(unknown, 1 ether, payable(KEEPER));

        _rep().setIsCanonicalRewardChain(true);
        vm.prank(KEEPER);
        vm.expectRevert(RepatriationFacet.RepatriationWrongChainRole.selector);
        _repat().returnClosedDayRemainder(h, 1 ether, payable(KEEPER));
    }

    /// The operator's route keeps its gate: without the acknowledgment the
    /// ADMIN send is still refused on a closed, parked day, even though the
    /// keeper's route would accept it.
    function test_KeeperReturn_AdminRouteStillNeedsTheAcknowledgment() public {
        bytes32 h = _deliveredForDayOne(5 ether);
        _closeDayOne();
        RewardEpochFacet(address(diamond)).parkTransportBatchRemainder(h);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.TransportBatchNotReleased.selector, h, h));
        _repat().sendUntypedRemainderReturn(h, 1 ether, payable(address(this)));
    }
}
