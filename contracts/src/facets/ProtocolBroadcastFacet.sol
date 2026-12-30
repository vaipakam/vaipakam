// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibFeeLevels} from "../libraries/LibFeeLevels.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibTierRecord} from "../libraries/LibTierRecord.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {LibNativeIn} from "../libraries/LibNativeIn.sol";

/// @dev Outbound surface on `VaipakamRewardMessenger` for the per-user
///      tier push, one broadcast lane at a time (#898 / #911).
interface IVaipakamRewardMessengerOutbound {
    function getBroadcastDestinations() external view returns (uint256[] memory);

    function quoteSendTierUpdateTo(
        uint256 destChainId,
        address user,
        uint8 effectiveTier,
        uint16 effectiveBps,
        uint40 computedAt,
        uint256 nonce,
        uint40 tierExpirySec,
        uint16 tierTableVersion
    ) external view returns (uint256 nativeFee);

    function sendTierUpdateTo(
        uint256 destChainId,
        address user,
        uint8 effectiveTier,
        uint16 effectiveBps,
        uint40 computedAt,
        uint256 nonce,
        uint40 tierExpirySec,
        uint16 tierTableVersion,
        address payable refundAddress
    ) external payable returns (bytes32 messageId);

    function quoteSendVersionBumpedTo(uint256 destChainId, uint16 newVersion)
        external
        view
        returns (uint256 nativeFee);

    function sendVersionBumpedTo(
        uint256 destChainId,
        uint16 newVersion,
        address payable refundAddress
    ) external payable returns (bytes32 messageId);
}

/// @dev Internal cross-facet hook to the accumulator's effective-tier
///      resolution surface.
interface IVPFIDiscountAccumulatorInternal {
    function effectiveTierAndBps(address user)
        external
        view
        returns (uint8 effTier, uint16 effBps);
}

/**
 * @title ProtocolBroadcastFacet — the cross-chain tier push (T-087 Sub 2.D,
 *        reworked by #898 / #911)
 *
 * Base resolves a user's effective tier; mirrors cache it. This facet
 * carries the tier from one to the other, one broadcast lane at a time, and
 * NEVER makes the user's action fail (`TierPushDeliveryDesign.md`):
 *
 *   - COMMIT. Each broadcasting rollup calls `protocolBroadcastTierUpdate`.
 *     When the resolved `(tier, bps, expiry, version)` differs from the
 *     user's latest committed push, a new push is committed: the user's
 *     push nonce goes up and the tuple is recorded (`lastEffectiveTier` and
 *     siblings). Consent off forces `(0, 0)`. An unchanged non-zero tuple
 *     is committed again once the last commit is
 *     `TIER_PUSH_RENEWAL_AGE_SEC` old (#1856): a mirror retires a cached
 *     tier at its maximum age, so a holder whose tier never moves would
 *     otherwise lose the discount there with no way to renew it.
 *   - RENEWAL. A lane holding the identical tuple is owed the renewal only
 *     when its last delivery is that old too. A renewal keeps a discount
 *     alive, so it is paid like a raise: by a caller's value, never by the
 *     protocol budget.
 *   - OWED. Every broadcast lane whose delivered nonce (`tierLanePush`) is
 *     below the committed nonce is owed that push. A lane whose delivered
 *     tuple already has the same effect (both tier 0, or identical) is
 *     settled without a message.
 *   - DELIVER. Each owed lane is quoted and sent on its own; a lane that
 *     cannot be quoted or sent stays owed and emits {TierPushDeferred} with
 *     the reason, without touching any other lane. A caller's `msg.value`
 *     (only through {deliverTierPush}) pays first. The protocol budget
 *     pays only a push that LOWERS what the lane grants (#1277, see
 *     {_budgetPays}): a lowered discount is the protocol's own interest, so
 *     it goes out at once. A raise, a lane's first discount and a longer
 *     expiry alone are never budget-paid: they go out when a caller pays
 *     for them. Every budget-paid send lowers what a lane grants, and only
 *     a caller-paid send can raise it again, so tier churn cannot spend the
 *     budget faster than the churner spends their own value.
 *   - GAS. Each call to the messenger (the destination list, a lane's
 *     quote, a lane's send) is given exactly a fixed gas budget, well above
 *     what the call needs, and is made only when the facet holds enough for
 *     the callee to receive all of it; with less, the whole action reverts
 *     {TierPushOutOfGas} before the call. A caller therefore cannot tune the
 *     transaction's gas so that the call, or any call nested inside it, runs
 *     out: a failure it does return is the lane's own. And because no call
 *     can spend more than its budget, a lane that fails by burning gas
 *     leaves every later lane's budget intact. Starving the call can fail
 *     the user's action, never skip its push.
 *   - FUNDS. A budget-paid send debits exactly what left the Diamond (the
 *     fee less any refund the messenger returned); a caller-paid send never
 *     touches the budget, and the caller's unspent value is returned.
 *
 *   Producer call gated to `msg.sender == address(this)`. Mirrors and
 *   unconfigured chains skip silently, as before.
 *
 * TABLE VERSION (#912). When governance changes the tier thresholds or the
 * per-tier discounts, Base's tier-table version goes up, and every mirror
 * must stop honouring caches stamped with the old table. A per-user push
 * carries the new version, but only for users who act on Base again.
 * {broadcastTierTableVersionTo} sends the version itself to one mirror:
 * anyone may call it, the caller pays the lane's fee, and the version sent
 * is always Base's own. A keeper pass (shipped disarmed) calls it for each
 * mirror whose version is behind.
 */
contract ProtocolBroadcastFacet is DiamondReentrancyGuard, DiamondPausable {
    /// @notice Why an owed lane was left owed.
    enum TierPushDeferral {
        RaiseUnpaid, // the push does not lower what the lane grants, and no caller paid for it
        Budget, // the protocol budget cannot cover the lane's fee
        Quote, // the lane's quote reverted
        Send, // the lane's send reverted
        Destinations, // the messenger's destination list could not be read
        NoDestinations // no broadcast lane is configured
    }

    /// @notice One lane as {getTierPushStatus} reports it.
    struct TierLaneStatus {
        uint256 destChainId;
        /// @dev The last push sent on this lane; `delivered.sentAt` is its
        ///      send time, which is what a renewal ages against (#1856).
        LibVaipakam.TierLanePush delivered;
        bool owed;
        /// @dev Whether the protocol budget pays this lane's owed push (it
        ///      lowers what the lane grants), budget permitting. False when
        ///      nothing is owed, and for a raise, which only a paying caller
        ///      delivers ({deliverTierPush} with value).
        bool budgetPays;
    }

    /// @dev The committed push one delivery pass carries.
    struct Push {
        address user;
        uint64 nonce;
        uint8 tier;
        uint16 bps;
        uint40 expiry;
        uint16 version;
    }

    // ─── Call gas budgets ───────────────────────────────────────────────

    /// @notice The gas each call to the messenger is given, per call kind:
    ///         exactly this much, never more and never less (see
    ///         {_requireGas}). Each is several times what the call costs
    ///         through the reward messenger, the CCIP adapter and the router.
    ///         The cap is what keeps lanes apart: a lane whose call burns all
    ///         it is given spends only its own budget, so the lanes after it
    ///         are still served. The trade is stated: if CCIP ever grew more
    ///         expensive than a budget, every lane would be deferred (a
    ///         mirror keeps the tier it last received, bounded by its maximum
    ///         age) until a facet refresh raised the budget; the deferral
    ///         reason names the call that failed.
    uint256 internal constant LIST_CALL_GAS = 100_000;
    /// @notice See {LIST_CALL_GAS}.
    uint256 internal constant QUOTE_CALL_GAS = 300_000;
    /// @notice See {LIST_CALL_GAS}.
    uint256 internal constant SEND_CALL_GAS = 1_000_000;
    /// @dev The cost of the CALL itself that the 63/64 rule is applied
    ///      after: base, cold-account and value-transfer charges, rounded up.
    uint256 private constant CALL_OVERHEAD_GAS = 20_000;

    // ─── Events ─────────────────────────────────────────────────────────

    /// @custom:event-category state-change/broadcast-budget
    event BroadcastBudgetToppedUp(address indexed funder, uint256 amount, uint256 newBalance);
    /// @custom:event-category state-change/broadcast-budget
    event BroadcastBudgetWithdrawn(address indexed to, uint256 amount, uint256 newBalance);

    /// @custom:event-category informational/tier-transport
    /// @notice A new push was committed for `user`; every broadcast lane is
    ///         owed it until delivered.
    event TierPushCommitted(
        address indexed user,
        uint64 nonce,
        uint8 effectiveTier,
        uint16 effectiveBps,
        uint40 tierExpirySec,
        uint16 tierTableVersion
    );
    /// @custom:event-category informational/tier-transport
    /// @notice The push `nonce` went out on lane `destChainId`. `feePaid` is
    ///         what left the Diamond for it; `callerFunded` says whether the
    ///         caller's value or the protocol budget paid.
    event ProtocolTierBroadcastSent(
        address indexed user,
        uint256 indexed destChainId,
        uint8 effectiveTier,
        uint16 effectiveBps,
        uint64 nonce,
        uint256 feePaid,
        bool callerFunded
    );
    /// @custom:event-category informational/tier-transport
    /// @notice Lane `destChainId` already held a tuple with the same effect
    ///         as push `nonce`, so it was settled without a message.
    event TierPushLaneSettled(address indexed user, uint256 indexed destChainId, uint64 nonce);
    /// @custom:event-category informational/tier-transport
    /// @notice Lane `destChainId` (0 when no lane could be named) is still
    ///         owed push `nonce`. Anyone may deliver it with {deliverTierPush}.
    event TierPushDeferred(
        address indexed user, uint256 indexed destChainId, uint64 nonce, TierPushDeferral reason
    );
    /// @custom:event-category informational/tier-transport
    event ProtocolTierBroadcastSkipped(address indexed user, string reason);

    // ─── Errors ─────────────────────────────────────────────────────────

    /// @notice External invocation by a non-self caller.
    error OnlyInternal(address caller);
    /// @notice Less gas was left than a call to the messenger is given; the whole action reverts so a push can never be
    ///         skipped by withholding gas.
    error TierPushOutOfGas();
    /// @notice {deliverTierPush} on a chain that does not originate pushes
    ///         (not canonical, or no messenger configured).
    error TierPushNotConfigured();
    /// @notice The caller's unspent value could not be returned.
    error TierPushRefundFailed();
    /// @notice `withdrawBudget` would underflow the live balance.
    error WithdrawExceedsBudget(uint256 requested, uint256 available);
    /// @notice The treasury / `to` transfer reverted on withdraw.
    error WithdrawFailed();
    /// @notice `withdrawBudget` was called with `address(0)`. Other
    ///         cross-chain rescue paths reject zero recipients; this
    ///         does the same to prevent an unrecoverable operator
    ///         typo burning the budget (Codex Sub 2.D round-1 P2 #2).
    error ZeroRecipient();
    /// @notice `withdrawBudget` was called with `to == address(this)`.
    ///         The diamond's `receive()` would accept the value, the
    ///         accounting slot would decrement, but the native ETH
    ///         would stay in-contract as un-budgeted balance with no
    ///         path to re-credit. Reject upfront (Codex Sub 2.D round-4
    ///         P3 #3).
    error WithdrawToSelf();
    /// @notice {broadcastTierTableVersionTo} before governance has ever
    ///         changed the tier table: version 0 is every mirror's start, so
    ///         there is nothing to send.
    error TierTableVersionUnset();

    // ─── Producer call (rollup hook) ────────────────────────────────────

    /// @notice Called by `VPFIDiscountAccumulatorFacet.syncTierRecord`
    ///         through the diamond fallback, outside any guarded action, after
    ///         the user's tier record was refreshed. Commits a new push when
    ///         the user's resolved tuple changed, then delivers every owed
    ///         lane it can.
    /// @dev    Never reverts on a lane, the budget or the destination list;
    ///         only {TierPushOutOfGas} (too little gas for a call) escapes.
    function protocolBroadcastTierUpdate(address user) external {
        if (msg.sender != address(this)) revert OnlyInternal(msg.sender);
        _push(LibVaipakam.storageSlot(), user);
    }

    /// @notice #1820 — push the tier of every user the action queued, once
    ///         each. Called by the reentrancy guard's release
    ///         (`LibReentrancyGuard._exit`, through `LibTierRecord`), while
    ///         the guard is still held, so the cross-chain calls run after
    ///         the action's settlement and under its guard.
    /// @dev    Each push resolves the tier the user's record holds now, so a
    ///         user whose VPFI moved several times in the action gets one
    ///         push carrying the final tier, and one whose tier did not change
    ///         commits nothing. Same failure rule as
    ///         {protocolBroadcastTierUpdate}.
    function flushTierPushes() external {
        if (msg.sender != address(this)) revert OnlyInternal(msg.sender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address[] memory users = LibTierRecord.drain();
        for (uint256 i; i < users.length; ++i) {
            _push(s, users[i]);
        }
    }

    /**
     * @notice Deliver every lane still owed `user`'s latest committed tier
     *         push. Open to anyone: `msg.value` pays owed lanes first, in
     *         destination-list order; a lane it does not cover is paid by
     *         the protocol budget only when the push lowers what the lane
     *         grants ({_budgetPays}). A raise therefore goes out only on a
     *         caller's value. The unspent value is returned to the caller.
     * @dev    Sends the committed push only; it never re-resolves the tier
     *         (the user's own `pokeMyTier` does that). Each lane that stays
     *         owed emits {TierPushDeferred}.
     */
    function deliverTierPush(address user) external payable nonReentrant whenNotPaused {
        LibVaipakam._assertNotSanctioned(msg.sender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address msgr = s.rewardMessenger;
        if (!s.isCanonicalVpfiChain || msgr == address(0)) revert TierPushNotConfigured();

        uint256 unspent = msg.value;
        if (s.userTierPushNonce[user] != 0) {
            unspent = _deliver(s, msgr, _committedPush(s, user), msg.value, true);
        }
        if (unspent != 0) {
            (bool ok,) = payable(msg.sender).call{value: unspent}("");
            if (!ok) revert TierPushRefundFailed();
        }
    }

    /**
     * @notice #912 — send Base's current tier-table version to the mirror
     *         `destChainId`, so it stops honouring tier caches stamped with an
     *         older table at once. Open to anyone; `msg.value` pays the lane
     *         and the rest is returned to the caller.
     * @dev    The version is read from storage, never taken from the caller,
     *         and the mirror applies it as a monotonic max, so a repeat, a
     *         stale send or an out-of-order delivery is harmless. One lane per
     *         call: a lane that cannot be routed fails alone. The messenger
     *         refuses a chain off its broadcast list
     *         (`NotBroadcastDestination`). Backed by the keeper's
     *         tier-version pass, which compares each mirror's
     *         `getCurrentTierTableVersion` with {getTierTableVersion}.
     * @param  destChainId The mirror to send the version to.
     */
    function broadcastTierTableVersionTo(uint256 destChainId)
        external
        payable
        nonReentrant
        whenNotPaused
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address msgr = s.rewardMessenger;
        if (!s.isCanonicalVpfiChain || msgr == address(0)) revert TierPushNotConfigured();
        uint16 version = LibFeeLevels.tableVersion();
        if (version == 0) revert TierTableVersionUnset();
        IVaipakamRewardMessengerOutbound(msgr).sendVersionBumpedTo{value: msg.value}(
            destChainId, version, payable(msg.sender)
        );
    }

    /// @notice #912 — the fee {broadcastTierTableVersionTo} pays for
    ///         `destChainId`. Refuses what the send refuses.
    function quoteBroadcastTierTableVersionTo(uint256 destChainId)
        external
        view
        returns (uint256 nativeFee)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address msgr = s.rewardMessenger;
        if (!s.isCanonicalVpfiChain || msgr == address(0)) revert TierPushNotConfigured();
        uint16 version = LibFeeLevels.tableVersion();
        if (version == 0) revert TierTableVersionUnset();
        return IVaipakamRewardMessengerOutbound(msgr).quoteSendVersionBumpedTo(destChainId, version);
    }

    /// @notice #912 — Base's tier-table version: raised by every governance
    ///         change to the tier thresholds or discounts. A mirror whose
    ///         `getCurrentTierTableVersion` is lower is owed
    ///         {broadcastTierTableVersionTo}.
    function getTierTableVersion() external view returns (uint16) {
        return LibFeeLevels.tableVersion();
    }

    // ─── Internals ──────────────────────────────────────────────────────

    /// @dev Commit `user`'s push when their resolved tuple changed, then
    ///      deliver every owed lane. Base-only: on a mirror or with no
    ///      messenger it emits why it skipped.
    function _push(LibVaipakam.Storage storage s, address user) private {
        if (!s.isCanonicalVpfiChain) {
            emit ProtocolTierBroadcastSkipped(user, "not-canonical-chain");
            return;
        }
        address msgr = s.rewardMessenger;
        if (msgr == address(0)) {
            emit ProtocolTierBroadcastSkipped(user, "messenger-not-configured");
            return;
        }

        bool committed = _commit(s, user);
        if (s.userTierPushNonce[user] == 0) return; // nothing ever committed
        _deliver(s, msgr, _committedPush(s, user), 0, committed);
    }

    /// @dev Resolve `user`'s tuple and commit it when it differs from the
    ///      latest committed push, or (#1856) when it is an unchanged
    ///      non-zero tuple committed at least
    ///      `LibVaipakam.TIER_PUSH_RENEWAL_AGE_SEC` ago: a renewal, so a
    ///      steady holding can refresh a mirror cache before the mirror's
    ///      maximum age retires it. Returns whether a push was committed.
    function _commit(LibVaipakam.Storage storage s, address user) private returns (bool) {
        (uint8 effTier, uint16 effBps) =
            IVPFIDiscountAccumulatorInternal(address(this)).effectiveTierAndBps(user);
        // Consent is applied at commit time: a consent-off user's mirrors
        // must stop applying a discount (T-087 Sub 4 round-3 P2 #2).
        if (!s.vpfiDiscountConsent[user]) {
            effTier = 0;
            effBps = 0;
        }
        uint40 expiry = s.tierExpirySec[user];
        if (expiry == 0) expiry = type(uint40).max; // never-rolled-up sentinel
        uint16 version = LibFeeLevels.tableVersion();

        // Tier 0 against a committed tier 0 is no news to any mirror,
        // whatever the version (a mirror reads tier 0 as no discount).
        if (effTier == 0 && effBps == 0 && s.lastEffectiveTier[user] == 0 && s.lastEffectiveBps[user] == 0) {
            return false;
        }
        if (
            s.userTierPushNonce[user] != 0 && effTier == s.lastEffectiveTier[user]
                && effBps == s.lastEffectiveBps[user] && expiry == s.lastTierExpirySec[user]
                && version == s.lastTierTableVersion[user]
                && block.timestamp < uint256(s.lastTierCommitSec[user]) + LibVaipakam.TIER_PUSH_RENEWAL_AGE_SEC
        ) {
            return false;
        }

        uint64 nonce = ++s.userTierPushNonce[user];
        s.lastEffectiveTier[user] = effTier;
        s.lastEffectiveBps[user] = effBps;
        s.lastTierExpirySec[user] = expiry;
        s.lastTierTableVersion[user] = version;
        s.lastTierCommitSec[user] = uint40(block.timestamp);
        emit TierPushCommitted(user, nonce, effTier, effBps, expiry, version);
        return true;
    }

    /// @dev The user's latest committed push.
    function _committedPush(LibVaipakam.Storage storage s, address user) private view returns (Push memory p) {
        p.user = user;
        p.nonce = s.userTierPushNonce[user];
        p.tier = s.lastEffectiveTier[user];
        p.bps = s.lastEffectiveBps[user];
        p.expiry = s.lastTierExpirySec[user];
        p.version = s.lastTierTableVersion[user];
    }

    /// @dev Deliver `p` to every owed lane. `callerFunds` is value the
    ///      caller attached (0 on the rollup path); returns what is left of
    ///      it. `announce` emits a deferral when no lane can be named.
    function _deliver(
        LibVaipakam.Storage storage s,
        address msgr,
        Push memory p,
        uint256 callerFunds,
        bool announce
    ) private returns (uint256) {
        uint256[] memory dsts;
        _requireGas(LIST_CALL_GAS);
        try IVaipakamRewardMessengerOutbound(msgr).getBroadcastDestinations{gas: LIST_CALL_GAS}() returns (uint256[] memory d) {
            dsts = d;
        } catch {
            if (announce) emit TierPushDeferred(p.user, 0, p.nonce, TierPushDeferral.Destinations);
            return callerFunds;
        }
        if (dsts.length == 0) {
            if (announce) emit TierPushDeferred(p.user, 0, p.nonce, TierPushDeferral.NoDestinations);
            return callerFunds;
        }
        for (uint256 i; i < dsts.length; ++i) {
            callerFunds = _deliverLane(s, IVaipakamRewardMessengerOutbound(msgr), p, dsts[i], callerFunds);
        }
        return callerFunds;
    }

    /// @dev Deliver `p` to lane `dst` if it is owed; returns what is left
    ///      of `callerFunds`.
    function _deliverLane(
        LibVaipakam.Storage storage s,
        IVaipakamRewardMessengerOutbound m,
        Push memory p,
        uint256 dst,
        uint256 callerFunds
    ) private returns (uint256) {
        LibVaipakam.TierLanePush storage lane = s.tierLanePush[p.user][dst];
        if (lane.nonce >= p.nonce) return callerFunds;

        if (_sameEffect(lane, p, s.lastTierCommitSec[p.user])) {
            lane.nonce = p.nonce;
            emit TierPushLaneSettled(p.user, dst, p.nonce);
            return callerFunds;
        }

        // A raise with no caller value cannot be paid at all: leave it owed
        // without spending a quote on it.
        bool budgetPays = _budgetPays(lane, p);
        if (callerFunds == 0 && !budgetPays) {
            emit TierPushDeferred(p.user, dst, p.nonce, TierPushDeferral.RaiseUnpaid);
            return callerFunds;
        }

        uint40 computedAt = uint40(block.timestamp);
        uint256 fee;
        _requireGas(QUOTE_CALL_GAS);
        try m.quoteSendTierUpdateTo{gas: QUOTE_CALL_GAS}(dst, p.user, p.tier, p.bps, computedAt, p.nonce, p.expiry, p.version)
        returns (uint256 q) {
            fee = q;
        } catch {
            emit TierPushDeferred(p.user, dst, p.nonce, TierPushDeferral.Quote);
            return callerFunds;
        }

        bool callerPays = callerFunds >= fee;
        if (!callerPays) {
            if (!budgetPays) {
                emit TierPushDeferred(p.user, dst, p.nonce, TierPushDeferral.RaiseUnpaid);
                return callerFunds;
            }
            if (s.protocolBroadcastBudget < fee) {
                emit TierPushDeferred(p.user, dst, p.nonce, TierPushDeferral.Budget);
                return callerFunds;
            }
        }

        uint256 before = address(this).balance;
        _requireGas(SEND_CALL_GAS);
        // #3970 — the messenger returns the unspent fee by a plain transfer,
        // the one such transfer the Diamond takes: admitted from it alone,
        // for this call alone.
        LibNativeIn.open(address(m));
        try m.sendTierUpdateTo{value: fee, gas: SEND_CALL_GAS}(
            dst, p.user, p.tier, p.bps, computedAt, p.nonce, p.expiry, p.version, payable(address(this))
        ) {
            LibNativeIn.close();
            // What actually left the Diamond: the fee less any refund the
            // messenger returned in the same call. Saturates at zero (#3970):
            // coin forced in during the call (which no contract can refuse)
            // never turns a delivered push into a reverted action; that coin
            // is the sender's loss.
            uint256 afterBal = address(this).balance;
            uint256 cost = before > afterBal ? before - afterBal : 0;
            if (callerPays) callerFunds -= cost;
            else s.protocolBroadcastBudget -= cost;
            lane.nonce = p.nonce;
            lane.tier = p.tier;
            lane.bps = p.bps;
            lane.tierExpirySec = p.expiry;
            lane.tierTableVersion = p.version;
            lane.sentAt = computedAt;
            emit ProtocolTierBroadcastSent(p.user, dst, p.tier, p.bps, p.nonce, cost, callerPays);
        } catch {
            LibNativeIn.close();
            emit TierPushDeferred(p.user, dst, p.nonce, TierPushDeferral.Send);
        }
        return callerFunds;
    }

    /// @dev Whether the lane already holds a tuple with the same effect as
    ///      `p`: both tier 0 (a mirror reads tier 0 as no discount, whatever
    ///      the version, and needs no freshness), or the identical tuple
    ///      delivered less than `LibVaipakam.TIER_PUSH_RENEWAL_AGE_SEC` ago.
    ///      An identical tuple delivered longer ago than that is a renewal the
    ///      lane is owed (#1856): the mirror ages its cache from the delivery,
    ///      and only a new message restarts that clock.
    ///      An identical tuple delivered BEFORE `commitSec` (the user's latest
    ///      commit, `lastTierCommitSec`) is owed too. `_commit` ages a renewal
    ///      from the commit and this test ages it from the delivery; without
    ///      this clause a lane delivered late (after the commit) and then
    ///      offered a renewal committed inside its window would settle with
    ///      no send, and the next renewal could not be committed until about
    ///      when the mirror's cache expires. So a commit made after a lane's
    ///      last send is always delivered to it.
    function _sameEffect(LibVaipakam.TierLanePush storage lane, Push memory p, uint40 commitSec)
        private
        view
        returns (bool)
    {
        if (p.tier == 0 && p.bps == 0 && lane.tier == 0 && lane.bps == 0) return true;
        return lane.tier == p.tier && lane.bps == p.bps && lane.tierExpirySec == p.expiry
            && lane.tierTableVersion == p.version && lane.sentAt >= commitSec
            && block.timestamp < uint256(lane.sentAt) + LibVaipakam.TIER_PUSH_RENEWAL_AGE_SEC;
    }

    /// @dev #1277 — whether the protocol budget pays `p` on `lane`: only
    ///      when `p` grants the user no more than the lane already does on
    ///      the mirror, so the send can only take a discount away.
    ///      - A tier-0 push grants nothing, whatever its expiry or version,
    ///        so it is always a lower (a lane already at tier 0 was settled
    ///        without a message before this is asked).
    ///      - Otherwise the push must carry the lane's table version (a
    ///        mirror reads a cached tier from another version as no
    ///        discount, so a push under a new version reinstates one), and
    ///        lower the tier or the bps while raising neither.
    ///      The expiry is deliberately not part of the test. A later expiry
    ///      riding on a lowered tier or bps is paid with it, since only a
    ///      caller-paid raise can lift either again; an earlier expiry
    ///      alone is not budget-paid, because the expiry moves with every
    ///      balance change and paying each shortening would let a run of
    ///      small unstakes spend many budget sends per paid raise. The
    ///      mirror's cached tier then lapses at the old expiry, and never
    ///      later than the mirror's maximum age.
    ///      Every budget-paid send therefore lowers the lane's tier or bps,
    ///      and only a caller-paid send can raise either, so the budget-paid
    ///      sends on a lane are bounded by the tier and bps steps that
    ///      caller-paid sends put there.
    function _budgetPays(LibVaipakam.TierLanePush storage lane, Push memory p) private view returns (bool) {
        if (p.tier == 0 && p.bps == 0) return true;
        if (p.version != lane.tierTableVersion) return false;
        return p.tier <= lane.tier && p.bps <= lane.bps && (p.tier < lane.tier || p.bps < lane.bps);
    }

    /// @dev Revert unless the next call to the messenger, capped at
    ///      `budget`, is sure to receive all of it. A capped call receives
    ///      the smaller of its cap and all but 1/64 of what is left after the
    ///      call's own cost (up to the value-transfer and cold-access charges,
    ///      covered by `CALL_OVERHEAD_GAS`), so holding
    ///      `budget * 64 / 63 + CALL_OVERHEAD_GAS` means the callee gets
    ///      exactly `budget`. The budgets sit well above what each call needs
    ///      through the messenger, its CCIP adapter and the router, so a
    ///      failure the call returns cannot be one the caller induced by
    ///      tuning gas, at any depth of the call (Codex #2853 r1 P1); and the
    ///      cap means a failing call cannot consume the gas a later lane's
    ///      call needs (Codex #2853 r3 P1).
    function _requireGas(uint256 budget) private view {
        if (gasleft() < (budget * 64) / 63 + CALL_OVERHEAD_GAS) revert TierPushOutOfGas();
    }

    // ─── Budget admin ──────────────────────────────────────────────────

    /// @notice Anyone can top up the protocol broadcast budget. The
    ///         attached `msg.value` lands in the diamond's native
    ///         balance + the accounting slot.
    function topUpBroadcastBudget() external payable {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.protocolBroadcastBudget += msg.value;
        emit BroadcastBudgetToppedUp(
            msg.sender, msg.value, s.protocolBroadcastBudget
        );
    }

    /// @notice Admin can withdraw unused budget — useful if the
    ///         broadcast configuration changes (e.g., mirror set
    ///         shrinks) and surplus accumulates.
    function withdrawBudget(address payable to, uint256 amount)
        external
    {
        LibAccessControl.checkRole(LibAccessControl.ADMIN_ROLE, msg.sender);
        if (to == address(0)) revert ZeroRecipient();
        if (to == address(this)) revert WithdrawToSelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 budget = s.protocolBroadcastBudget;
        if (amount > budget) revert WithdrawExceedsBudget(amount, budget);
        s.protocolBroadcastBudget = budget - amount;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert WithdrawFailed();
        emit BroadcastBudgetWithdrawn(to, amount, s.protocolBroadcastBudget);
    }

    // ─── Read surface ──────────────────────────────────────────────────

    function getProtocolBroadcastBudget() external view returns (uint256) {
        return LibVaipakam.storageSlot().protocolBroadcastBudget;
    }

    function getUserTierPushNonce(address user) external view returns (uint64) {
        return LibVaipakam.storageSlot().userTierPushNonce[user];
    }

    /**
     * @notice `user`'s latest committed tier push and every broadcast
     *         lane's delivery state: what it last received, whether it is
     *         still owed, and whether the protocol budget pays it (a lower)
     *         or only a paying caller can deliver it (a raise).
     *         `lanes` is empty when this chain does not originate pushes or
     *         the messenger's destination list cannot be read.
     */
    function getTierPushStatus(address user)
        external
        view
        returns (
            uint64 nonce,
            uint8 effectiveTier,
            uint16 effectiveBps,
            uint40 tierExpirySec,
            uint16 tierTableVersion,
            TierLaneStatus[] memory lanes
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        Push memory p = _committedPush(s, user);
        nonce = p.nonce;
        effectiveTier = p.tier;
        effectiveBps = p.bps;
        tierExpirySec = p.expiry;
        tierTableVersion = p.version;
        address msgr = s.rewardMessenger;
        if (!s.isCanonicalVpfiChain || msgr == address(0)) return (nonce, effectiveTier, effectiveBps, tierExpirySec, tierTableVersion, lanes);
        uint256[] memory dsts;
        try IVaipakamRewardMessengerOutbound(msgr).getBroadcastDestinations() returns (uint256[] memory d) {
            dsts = d;
        } catch {
            return (nonce, effectiveTier, effectiveBps, tierExpirySec, tierTableVersion, lanes);
        }
        lanes = new TierLaneStatus[](dsts.length);
        for (uint256 i; i < dsts.length; ++i) {
            LibVaipakam.TierLanePush storage lane = s.tierLanePush[user][dsts[i]];
            lanes[i].destChainId = dsts[i];
            lanes[i].delivered = lane;
            lanes[i].owed = lane.nonce < p.nonce && !_sameEffect(lane, p, s.lastTierCommitSec[user]);
            if (lanes[i].owed) lanes[i].budgetPays = _budgetPays(lane, p);
        }
    }
}
