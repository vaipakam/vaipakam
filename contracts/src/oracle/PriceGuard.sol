// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {IPriceGuard} from "../interfaces/IPriceGuard.sol";
import {IPriceSilence} from "../interfaces/IPriceSilence.sol";
import {IPastFeeds} from "../interfaces/IPastFeeds.sol";
import {PriceGuardState} from "./PriceGuardState.sol";
import {PriceGuardReader} from "./PriceGuardReader.sol";
import {PriceGuardRules} from "./PriceGuardRules.sol";
import {PriceGuardPart} from "./PriceGuardPart.sol";
import {OwnerEpoch} from "../governance/OwnerEpoch.sol";
import {LibChangeLapse} from "../libraries/LibChangeLapse.sol";
import {SequencerOutageRecord} from "./SequencerOutageRecord.sol";

/**
 * @title  PriceGuard
 * @author Vaipakam Developer Team
 * @notice The one price source the Diamond and every user vault read (#3272;
 *         `docs/DesignsAndPlans/PriceGuardDesign.md`). It runs the whole
 *         pricing path the Diamond's oracle ran, unchanged:
 *         - the Chainlink primary, found through the chain's
 *           `VaipakamFeedRegistry`, with the ETH pivot;
 *         - the staleness, stable-peg and per-feed rules;
 *         - the L2 sequencer check;
 *         - the Pyth cross-check on the ETH anchor;
 *         - the soft 2-of-N secondary quorum (Tellor, API3, DIA).
 *         The Diamond finds it through the `ProtocolRegistry` pointer
 *         `RegistryKeys.PRICE_GUARD`, never from Diamond storage. A vault
 *         never reads a mutable registry (#3431): it holds the address in its
 *         own code (#3268). Either way no facet can choose the price a vault
 *         checks against.
 *
 * @dev    Rules this contract holds by itself, whatever its owner's own
 *         configuration says:
 *         - It is not upgradeable. A different rule set is a new guard,
 *           swapped in by the registry pointer under the registry's delay.
 *         - Its numeraire is fixed at construction: the Chainlink
 *           denominator its prices are quoted in, that numeraire's symbol for
 *           the secondary queries, and the predominant denominator (PAD) the
 *           industrial-fork pivot reads through. The ETH denominator is fixed
 *           too. The feeds behind them, and which token is the chain's WETH,
 *           stay replaceable under the delay.
 *         - The constructor's config is the only config that applies without
 *           waiting (owner decision 2026-11-09). A guard goes live only
 *           through the registry's delayed pointer swap, which the guardian
 *           can cancel, so that wait is its starting config's review window.
 *         - Every later change is the owner's proposal (the Timelock's),
 *           executable by anyone no sooner than the delay later, with one
 *           change pending per entry. Its waiting time is fixed when it is
 *           proposed. The owner or the guardian may cancel a pending change.
 *           It ends when the guard's owner changes: the new owner starts
 *           with nothing of the old one's waiting ({OwnerEpoch}).
 *         - The delay is 7 to 14 days on a production chain, never shorter
 *           than the vault code delay (owner decision 2026-11-10): a price
 *           change can move value out of every vault, so it is visible at
 *           least as long as a vault code change. A testnet may set 0, as
 *           the feed registry allows. Raising the delay applies at once;
 *           lowering it waits the current delay.
 *         - One fast lever: the owner or the guardian (the Pauser Safe) may
 *           MUTE a secondary source at once (#3537). A muted source no
 *           longer approves a price, but it still refuses one it contradicts,
 *           so muting can only refuse more prices, never accept one the
 *           quorum refused. Removing a source's refusals too loosens the
 *           quorum, so only the owner proposes it; it waits
 *           {SECONDARY_REMOVAL_DELAY} after that, visibly, and the owner or
 *           the guardian may cancel it.
 *           Re-enabling a muted or removed source waits the delay.
 *         - Every price setting is VERSIONED (#3437,
 *           `LoanSettingsSnapshotDesign.md`). Each executed change to one
 *           raises the guard's config {epoch} by one, and the old value is
 *           kept, so every price read can also be made "as of" a price
 *           version: the guard epoch together with the feed registry's own
 *           epoch. A loan opened at a version keeps reading that version.
 *           The stop levers (muting, removal, a rate source's mute) are not
 *           versioned: a stop reaches every version at once, and can only
 *           refuse more. A retired version is refused by the guard itself:
 *           the {priceFloor}, raised only through the delayed change path
 *           and only to the current version, answers no read below it.
 *         - A token that stands for a growing amount of another one (a
 *           staked form of a chain's native asset, a vault share) may be
 *           priced from its exchange rate (#3683,
 *           `RatePricedCollateralDesign.md`): the underlying's price, with
 *           every check it has, times the token's rate. The rate may not rise
 *           faster than its binding's daily bound, a fall past the binding's
 *           bound marks the price distrusted until the new level is
 *           confirmed under a fixed rule, and an optional market feed may
 *           only lower the result. Such a token is collateral only.
 *         - Two of its parts run in separate immutable contracts named at
 *           construction (#3437; the split keeps all three under the contract
 *           size limit): its pricing path in the {PriceGuardReader}, and its
 *           rules, what a setting may be and when a source is silent, in the
 *           {PriceGuardRules}. Both run over this guard's storage inside a
 *           static call: they answer or decide, and only this contract
 *           writes. Both must carry this guard's numeraire identity, and all
 *           share one storage layout ({PriceGuardState}).
 *         - It keeps the one record that a source of an asset's price has
 *           stopped answering (#3640, {IPriceSilence}). Anyone may make it,
 *           look again or confirm it; nobody's word ends a source.
 *         - Every write emits an event naming exactly what it changed.
 */
contract PriceGuard is PriceGuardState, IPriceGuard, IPriceSilence, IPastFeeds, OwnerEpoch {
    using EnumerableSet for EnumerableSet.Bytes32Set;

    /// @notice The contract whose code answers every price read (#3437).
    address public immutable READER;
    /// @notice The contract whose code judges every change to a setting.
    address public immutable RULES;
    /// @notice The platform's own sequencer outage record (#4455): the one the
    ///         reader's outage clock pins. It keeps every outage and every
    ///         episode in which the sequencer's state could not be read.
    SequencerOutageRecord public immutable SEQUENCER_RECORD;

    /// @notice `part` is not a {PriceGuardPart} built for this guard's
    ///         identity.
    error PartMismatch(address part);
    /// @notice {readThroughReader} is the guard's own entry.
    error NotSelf();

    // ─── Construction ────────────────────────────────────────────────────

    /// @param owner_    The chain's admin (the Timelock takes it at handover).
    /// @param guardian_ The Pauser Safe (the admin until the handover moves it).
    /// @param id        The numeraire identity, fixed for life.
    /// @param delay_    The starting delay, within the chain's bounds.
    /// @param initial   The starting price config, applied as epoch 1 through
    ///                  the same checks as an executed change. Unnamed knobs
    ///                  take their defaults; unnamed feeds and sources start
    ///                  unset. Rate bindings, levers and the floor are refused
    ///                  here: they come later, through the delay.
    /// @param reader_   The {PriceGuardReader} built for this identity.
    /// @param rules_   The {PriceGuardRules} built for this identity.
    constructor(
        address owner_,
        address guardian_,
        Identity memory id,
        uint64 delay_,
        Change[] memory initial,
        address reader_,
        address rules_
    ) PriceGuardState(id) Ownable(owner_) {
        if (guardian_ == address(0)) revert ZeroAddress();
        _requirePart(reader_);
        _requirePart(rules_);
        READER = reader_;
        RULES = rules_;
        SEQUENCER_RECORD = PriceGuardReader(reader_).CLOCK().RECORD();
        _checkDelay(delay_);
        delay = delay_;
        guardian = guardian_;
        epoch = 1;
        rateObservation = RATE_OBSERVATION_DEFAULT;
        sequencerUnknownCap = SEQUENCER_UNKNOWN_CAP_DEFAULT;
        emit GuardianSet(address(0), guardian_);
        emit DelaySet(0, delay_);
        emit EpochAdvanced(1);

        _apply(Kind.PythMaxStaleness, bytes32(0), bytes32(uint256(300)), 1);
        _apply(Kind.PythMaxDeviationBps, bytes32(0), bytes32(uint256(500)), 1);
        _apply(Kind.PythConfidenceMaxBps, bytes32(0), bytes32(uint256(100)), 1);
        _apply(Kind.SecondaryMaxDeviationBps, bytes32(0), bytes32(uint256(500)), 1);
        _apply(Kind.SecondaryMaxStaleness, bytes32(0), bytes32(uint256(3600)), 1);
        for (uint256 i; i < initial.length; ++i) {
            if (!_isPriceSetting(initial[i].kind) || initial[i].kind == Kind.RateBinding) {
                revert InvalidChange(initial[i].kind, initial[i].subject, initial[i].value);
            }
            _apply(initial[i].kind, initial[i].subject, initial[i].value, 1);
        }
    }

    /// @dev A part must carry exactly this guard's identity: a reader built
    ///      for another numeraire would price in it, and checks built for one
    ///      would judge this guard's settings by it.
    function _requirePart(address part) private view {
        if (part.code.length == 0) revert PartMismatch(part);
        (Identity memory p, bool testnet) = PriceGuardPart(part).identity();
        if (
            p.numeraireDenominator != NUMERAIRE_DENOMINATOR || p.numeraireSymbol != NUMERAIRE_SYMBOL
                || p.padDenominator != PAD_DENOMINATOR || p.ethDenominator != ETH_DENOMINATOR || testnet != TESTNET
        ) revert PartMismatch(part);
    }

    // ─── Price reads, answered by the reader ─────────────────────────────

    /// @inheritdoc IPriceGuard
    function getAssetPrice(address) external view returns (uint256 price, uint8 decimals) {
        _forward();
    }

    /// @inheritdoc IPriceGuard
    function getAssetPriceAt(address, uint64, uint64) external view returns (uint256 price, uint8 decimals) {
        _forward();
    }

    /// @inheritdoc IPriceGuard
    function getAssetPriceStatus(address)
        external
        view
        returns (PriceStatus status, uint256 price, uint8 decimals)
    {
        _forward();
    }

    /// @inheritdoc IPriceGuard
    function getAssetPriceStatusAt(address, uint64, uint64)
        external
        view
        returns (PriceStatus status, uint256 price, uint8 decimals)
    {
        _forward();
    }

    /// @inheritdoc IPriceGuard
    function tryGetAssetPrice(address) external view returns (bool ok, uint256 price, uint8 decimals) {
        _forward();
    }

    /// @inheritdoc IPriceGuard
    function tryGetAssetPriceAt(address, uint64, uint64)
        external
        view
        returns (bool ok, uint256 price, uint8 decimals)
    {
        _forward();
    }

    /// @inheritdoc IPriceGuard
    function countLiveSecondaryOracleFeeds(address) external view returns (uint8 agreeing, uint8 disagreeing) {
        _forward();
    }

    /// @inheritdoc IPriceGuard
    function sequencerHealthy() external view returns (bool healthy) {
        _forward();
    }

    /// @inheritdoc IPriceGuard
    function sequencerOutageWindow() external view returns (uint256 downAt, uint256 windowEnd) {
        _forward();
    }

    /// @inheritdoc IPriceGuard
    function sequencerOutageBetween(uint256, uint256) external view returns (uint256) {
        _forward();
    }

    /// @inheritdoc IPriceGuard
    function sequencerRecoveryPending() external view returns (bool) {
        _forward();
    }

    /// @inheritdoc IPriceGuard
    /// @dev The outage record reads the state and keeps the episode; it takes
    ///      this call from its own guard alone, so the answer stamp moves with
    ///      every write it makes.
    function recordSequencerState() external writesGuard returns (uint8 finding) {
        return SEQUENCER_RECORD.noteState(sequencerFeed(), sequencerUnknownCap);
    }

    /// @inheritdoc IPriceGuard
    function sequencerOutageWindowAt(uint64) external view returns (uint256 downAt, uint256 windowEnd) {
        _forward();
    }

    /// @inheritdoc IPriceGuard
    function readFeed(address, bool) external view returns (bool ok, uint256 price, uint8 decimals) {
        _forward();
    }

    /// @notice What each secondary source's read gives for `asset` now, in
    ///         {Source} order (#4003): not set, removed, the read failed, no
    ///         reading, or a reading that agrees or disagrees with the
    ///         asset's primary price. The daily launch check reads it to
    ///         report a source that is set but never counts.
    function secondaryReadings(address) external view returns (SecondaryReading[3] memory) {
        _forward();
    }

    /// @notice See {IPriceGuard.getAssetPriceCloseOut}.
    function getAssetPriceCloseOut(address) external view returns (uint256 price, uint8 decimals) {
        _forward();
    }

    /// @notice See {IPriceGuard.crossCheckNeeded}.
    function crossCheckNeeded(address)
        external
        view
        returns (bool needed, bytes32 feedId, uint64 maxAgeSec, uint64 newestPublishTime)
    {
        _forward();
    }

    /// @notice See {IPriceGuard.crossCheckState}.
    function crossCheckState(address) external view returns (CrossCheckState memory) {
        _forward();
    }

    /// @notice Announce that the cross-check source holds no counting reading
    ///         for `asset` while a step on its answer needs one (#4009, rule
    ///         set B). Anyone may call, and only then: {CrossCheckWaitNotAllowed}
    ///         otherwise, and while a silence already noted still stands. A
    ///         close-out may use the primary alone from one wait after this to
    ///         two waits after it, unless a valid reading published at or
    ///         after it arrives first; new borrowing and withdrawals never may.
    function noteCrossCheckWait(address asset) external writesGuard {
        _noteCrossCheck(asset, true);
    }

    /// @notice Record the state of `asset`'s cross-check divergence (#4009):
    ///         while a counting reading differs beyond the tolerance, emit
    ///         {CrossCheckDivergenceHeld} (its start is kept), and once it no
    ///         longer does, {CrossCheckDivergenceEnded}. Anyone may call; the
    ///         keeper does, for the ops alert. Changes no answer.
    function noteCrossCheckDivergence(address asset) external {
        _noteCrossCheck(asset, false);
    }

    /// @notice Mute `asset`'s cross-check at once (#4009, PRC-210). A mute
    ///         only refuses more (PRC-122), and the cross-check casts no vote:
    ///         a differing reading still refuses (PRC-114), an agreeing one
    ///         still confirms and an answer that needs a reading still needs
    ///         one (PRC-112). So today it changes no answer; it records the
    ///         guardian's standing on the source on-chain. Only a removal under
    ///         its announced wait loosens the rule (PRC-213). Cancels a pending
    ///         unmute; unmuting waits the delay.
    function muteCrossCheck(address asset) external onlyOwnerOrGuardian writesGuard {
        _cancelPending(Kind.CrossCheckEnabled, _w(asset));
        if (crossCheckMuted[asset]) return;
        crossCheckMuted[asset] = true;
        emit CrossCheckMuted(asset, msg.sender);
    }

    /// @notice The guard's own entry for its reads: runs the reader's code on
    ///         `data` over this guard's storage. Only the guard may call it,
    ///         and it does so only inside a static call ({_forward}), so the
    ///         reader's code can never write here.
    function readThroughReader(bytes calldata data) external {
        _run(READER, data);
    }

    /// @notice {readThroughReader} for the rules' code.
    function readThroughRules(bytes calldata data) external {
        _run(RULES, data);
    }

    function _run(address code, bytes calldata data) private {
        if (msg.sender != address(this)) revert NotSelf();
        (bool ok, bytes memory ret) = code.delegatecall(data);
        if (!ok) _revertWith(ret);
        assembly ("memory-safe") {
            return(add(ret, 32), mload(ret))
        }
    }

    // ─── Silent price sources (#3640) ────────────────────────────────────

    /// @inheritdoc IPriceSilence
    function silenceRecord(address, uint64, uint64) external view returns (SilenceRecord memory) {
        bytes memory ret = _readRules(msg.data);
        assembly ("memory-safe") {
            return(add(ret, 32), mload(ret))
        }
    }

    /// @inheritdoc IPriceSilence
    function noteSilence(address asset, uint64 guardEpoch, uint64 registryEpoch) external {
        _writeSilence(
            asset, abi.encodeCall(PriceGuardRules.silenceNotes, (asset, guardEpoch, registryEpoch, _sentStraight()))
        );
    }

    /// @inheritdoc IPriceSilence
    function confirmSilence(address asset, uint64 guardEpoch, uint64 registryEpoch) external {
        _writeSilence(
            asset, abi.encodeCall(PriceGuardRules.silenceConfirm, (asset, guardEpoch, registryEpoch, _sentStraight()))
        );
    }

    /// @dev Whether this call is a transaction sent straight here by a plain
    ///      account: nothing else can be open around it. An account that
    ///      carries code (EIP-7702 included) could call from inside a step.
    function _sentStraight() private view returns (bool) {
        // Not an authorization: anyone may note a silence.
        // slither-disable-next-line tx-origin
        return msg.sender == tx.origin && msg.sender.code.length == 0;
    }

    /// @dev Keep what the rules decided and emit each event they encoded, one
    ///      of the guard's own declared events, with the asset and the source
    ///      as its topics.
    function _writeSilence(address asset, bytes memory question) private {
        SilenceNote[] memory notes = abi.decode(_readRules(question), (SilenceNote[]));
        for (uint256 i; i < notes.length; ++i) {
            SilenceNote memory note = notes[i];
            _silence[note.key] = note.next;
            bytes32 topic0 = note.topic0;
            address source = note.source;
            bytes memory data = note.data;
            assembly ("memory-safe") {
                log3(add(data, 32), mload(data), topic0, asset, source)
            }
        }
    }

    /// @dev One cross-check note: the reader decides what to record, for which
    ///      asset (the one whose own sources confirm `asset`'s price) and how
    ///      to announce it ({PriceGuardReader.crossCheckNote}); this writes it
    ///      and emits the event the reader encoded, one of the guard's own
    ///      declared events, with that asset as its first topic.
    function _noteCrossCheck(address asset, bool wait) private {
        uint64 at;
        bytes32 topic0;
        bytes32 topic2;
        bytes memory data;
        (asset, at, topic0, topic2, data) = abi.decode(
            _read(abi.encodeCall(PriceGuardReader.crossCheckNote, (asset, wait))),
            (address, uint64, bytes32, bytes32, bytes)
        );
        if (wait) crossCheckWaitAt[asset] = at;
        else crossCheckDivergentSince[asset] = at;
        if (topic0 == bytes32(0)) return;
        assembly ("memory-safe") {
            switch topic2
            case 0 { log2(add(data, 32), mload(data), topic0, asset) }
            default { log3(add(data, 32), mload(data), topic0, asset, topic2) }
        }
    }

    /// @dev The reader's answer to `data`, inside a static call, so its code
    ///      can never write here; a refusal is passed on as it is.
    function _read(bytes memory data) private view returns (bytes memory) {
        return _static(abi.encodeCall(this.readThroughReader, (data)));
    }

    /// @dev {_read} for the rules' code.
    function _readRules(bytes memory data) private view returns (bytes memory) {
        return _static(abi.encodeCall(this.readThroughRules, (data)));
    }

    function _static(bytes memory call) private view returns (bytes memory ret) {
        bool ok;
        (ok, ret) = address(this).staticcall(call);
        if (!ok) _revertWith(ret);
    }

    /// @dev Revert with exactly `ret`.
    function _revertWith(bytes memory ret) private pure {
        assembly ("memory-safe") {
            revert(add(ret, 32), mload(ret))
        }
    }

    /// @dev Answer the current call from the reader, returning or reverting
    ///      with exactly what it did.
    function _forward() private view {
        _answer(_read(msg.data));
    }

    /// @dev {_forward} for the reads of the settings themselves, whose code
    ///      stands with the rules.
    function _forwardToRules() private view {
        _answer(_readRules(msg.data));
    }

    /// @dev Return exactly `ret`. Reads `ret`, a bytes array this function
    ///      holds, only within its length.
    function _answer(bytes memory ret) private pure {
        assembly ("memory-safe") {
            return(add(ret, 32), mload(ret))
        }
    }

    // ─── Version and config reads ────────────────────────────────────────

    /// @notice The live value of a setting, as its {Kind} encodes it.
    function config(Kind kind, bytes32 subject) external view returns (bytes32) {
        return _cfg[_id(kind, subject)];
    }

    /// @notice The value a price setting had at guard epoch `at` (#3437).
    function configAt(Kind, bytes32, uint64) external view returns (bytes32) {
        _forwardToRules();
    }

    // Named reads of the live settings, for consoles and scripts that read
    // one setting by name. Each is {config} for one {Kind}.

    function ethPadFeed() external view returns (address) {
        return _addr(_cfg[_id(Kind.EthPadFeed, 0)]);
    }

    function padNumeraireRateFeed() external view returns (address) {
        return _addr(_cfg[_id(Kind.PadNumeraireRateFeed, 0)]);
    }

    function pythOracle() external view returns (address) {
        return _addr(_cfg[_id(Kind.PythOracle, 0)]);
    }

    function pythFeedId() external view returns (bytes32) {
        return _cfg[_id(Kind.PythFeedId, 0)];
    }

    function pythMaxStaleness() external view returns (uint64) {
        return uint64(uint256(_cfg[_id(Kind.PythMaxStaleness, 0)]));
    }

    function pythMaxDeviationBps() external view returns (uint16) {
        return uint16(uint256(_cfg[_id(Kind.PythMaxDeviationBps, 0)]));
    }

    function pythConfidenceMaxBps() external view returns (uint16) {
        return uint16(uint256(_cfg[_id(Kind.PythConfidenceMaxBps, 0)]));
    }

    function secondaryMaxDeviationBps() external view returns (uint16) {
        return uint16(uint256(_cfg[_id(Kind.SecondaryMaxDeviationBps, 0)]));
    }

    function secondaryMaxStaleness() external view returns (uint40) {
        return uint40(uint256(_cfg[_id(Kind.SecondaryMaxStaleness, 0)]));
    }

    function secondarySource(Source source) external view returns (address) {
        return _addr(_cfg[_id(Kind.SecondarySource, bytes32(uint256(uint8(source))))]);
    }

    function feedMaxStaleness(address feed) external view returns (uint40) {
        return uint40(uint256(_cfg[_id(Kind.FeedMaxStaleness, _w(feed))]));
    }

    function feedMinAnswer(address feed) external view returns (int256) {
        return int256(uint256(_cfg[_id(Kind.FeedMinAnswer, _w(feed))]));
    }

    function stableRefFeed(bytes32 symbol) external view returns (address) {
        return _addr(_cfg[_id(Kind.StableRef, symbol)]);
    }

    /// @notice The ETH anchor the PAD price reads WETH and the ETH pivot from:
    ///         the ETH/PAD feed, or the ETH/<numeraire> feed when none is set.
    function ethAnchorFeed() external view returns (address) {
        return _ethAnchorFeed(_latest());
    }

    /// @notice Every stable-peg reference symbol with a live feed, in no
    ///         particular order.
    function stableRefSymbols() external view returns (bytes32[] memory) {
        _forwardToRules();
    }

    /// @inheritdoc IPastFeeds
    function pastFeeds(address) external view returns (PastFeed memory, PastFeed memory) {
        _forwardToRules();
    }

    /// @notice A rate binding registered by {proposeRateBinding}.
    function rateBindingOf(bytes32) external view returns (RateBinding memory) {
        _forwardToRules();
    }

    /// @notice What the guard has measured of `token`'s rate under binding
    ///         `hash` (#3683).
    function rateStateOf(address, bytes32) external view returns (RateState memory) {
        _forwardToRules();
    }

    /// @notice The pending change to (`kind`, `subject`); `executableAt` 0 = none,
    ///         or one that lapsed or that an earlier owner proposed.
    function pendingChange(Kind kind, bytes32 subject) external view returns (bytes32 value, uint256 executableAt) {
        Pending storage p = _pending[_id(kind, subject)];
        if (_isWaiting(p.executableAt, p.askedIn)) return (p.value, p.executableAt);
    }

    /// @notice The last moment the change asked for at (`kind`, `subject`) can
    ///         be applied: fixed when it is asked for, whatever becomes of the
    ///         delay, and still answered once it has passed. 0 = none, or one
    ///         an earlier owner asked for.
    function lapsesAt(Kind kind, bytes32 subject) external view returns (uint256) {
        Pending storage p = _pending[_id(kind, subject)];
        return _ofThisOwner(p.askedIn) ? LibChangeLapse.lapsesAt(p.executableAt) : 0;
    }

    /// @notice Propose a change, executable by anyone once `delay` has passed.
    ///         It is checked now and again when it is executed.
    ///         A rate binding is set through {proposeRateBinding}; here it
    ///         may only be removed (value zero).
    function proposeChange(Kind kind, bytes32 subject, bytes32 value) external onlyOwner writesGuard {
        if (kind == Kind.RateBinding && value != bytes32(0)) revert InvalidChange(kind, subject, value);
        _propose(kind, subject, value);
    }

    /// @notice Register a rate binding for `token` and propose it (#3683).
    ///         The binding is stored under its hash, which is the value the
    ///         proposed change carries, so it applies whole or not at all.
    ///         The rate the source reports now is the binding's first
    ///         accepted rate: from here to execution it is recorded under the
    ///         daily bound like any other, so a rate pushed up when the change
    ///         executes gains nothing.
    /// @return hash The binding's hash.
    function proposeRateBinding(address token, RateBinding calldata binding) external onlyOwner writesGuard returns (bytes32 hash) {
        hash = keccak256(abi.encode(binding));
        _rateBinding[hash] = binding;
        emit RateBindingRegistered(hash, token, binding);
        _propose(Kind.RateBinding, _w(token), hash);
        RateState storage st = _rate[token][hash];
        if (st.at == 0) {
            uint256 reported = _requireRate(token, binding);
            // safe: `_requireRate` refuses a rate above uint128.
            // forge-lint: disable-next-line(unsafe-typecast)
            st.accepted = uint128(reported);
            st.at = uint64(block.timestamp);
            emit RateRecorded(token, hash, reported, reported);
        }
    }

    /// @notice Apply a pending change whose delay has passed, within
    ///         {LibChangeLapse.LIFETIME} of that moment. Anyone may call.
    ///         A change to a price setting raises the {epoch}. A floor change
    ///         that comes due after the current version moved on lapses: it
    ///         is dropped unapplied, and says so.
    function executeChange(Kind kind, bytes32 subject) external writesGuard {
        Pending storage p = _pending[_id(kind, subject)];
        uint64 at = p.executableAt;
        if (at == 0) revert NothingPending(kind, subject);
        _requireThisOwner(p.askedIn);
        if (block.timestamp < at) revert NotReady(kind, subject, at);
        LibChangeLapse.requireOpen(at);
        bytes32 value = p.value;
        _endPending(_id(kind, subject));
        if (kind == Kind.Delay) {
            uint64 d = uint64(uint256(value));
            emit DelaySet(delay, d);
            delay = d;
        } else if (kind == Kind.PriceFloor) {
            _raiseFloor(value);
        } else {
            uint64 e = epoch;
            if (_isPriceSetting(kind)) {
                e = ++epoch;
                emit EpochAdvanced(e);
            }
            // The outgoing feed's rounds are taken in first, so an outage or a
            // recovery it knows of outlives the change (#4455). Refused while
            // some are left; {SequencerOutageRecord.record} takes them in.
            if (kind == Kind.SequencerFeed) SEQUENCER_RECORD.recordOutgoingFeed();
            _apply(kind, subject, value, e);
        }
    }

    /// @notice Cancel a pending change. The owner or the guardian; a cancel
    ///         only ever refuses a change.
    function cancelChange(Kind kind, bytes32 subject) external onlyOwnerOrGuardian writesGuard {
        if (!_cancelPending(kind, subject)) revert NothingPending(kind, subject);
    }

    /// @notice Mute a secondary source at once (#3537): its agreement stops
    ///         counting, its disagreement still refuses. Stop-only: a muted
    ///         source can only refuse more prices, never accept one the
    ///         quorum refused. It also cancels a pending re-enable of that
    ///         source, even one already due, so a re-enable approved before
    ///         this stop cannot undo it; the way back is a new proposal that
    ///         waits the full delay. Muting a removed source changes nothing.
    function muteSecondary(Source source) external onlyOwnerOrGuardian writesGuard {
        _muteSecondary(source);
    }

    /// @notice Propose removing a secondary source from the quorum (#3537).
    ///         The source is muted at once; its refusals stop counting only
    ///         when the removal executes, {SECONDARY_REMOVAL_DELAY} later.
    ///         This is the lever for a source that is broken rather than
    ///         wrong in the price's favour: while it waits, an asset that
    ///         source contradicts stays refused. Owner only: a removal
    ///         loosens the quorum, and the guardian's powers only stop. A
    ///         guardian that finds a source broken mutes it at once and the
    ///         owner proposes the removal.
    function proposeSecondaryRemoval(Source source) external onlyOwner writesGuard {
        if (secondaryState[source] == SecondaryState.Removed) revert SecondaryAlreadyRemoved(source);
        uint64 pendingAt = secondaryRemovalAt(source);
        if (pendingAt != 0) revert SecondaryRemovalPending(source, pendingAt);
        _endRemoval(source);
        _muteSecondary(source);
        uint64 at = uint64(block.timestamp) + SECONDARY_REMOVAL_DELAY;
        _secondaryRemoval[source] = PendingRemoval({executableAt: at, askedIn: _openWait()});
        emit SecondaryRemovalProposed(source, msg.sender, at);
    }

    /// @notice When a proposed removal of the source may execute; 0 = none, or
    ///         one that lapsed or that an earlier owner proposed.
    function secondaryRemovalAt(Source source) public view returns (uint64) {
        PendingRemoval storage p = _secondaryRemoval[source];
        return _isWaiting(p.executableAt, p.askedIn) ? p.executableAt : 0;
    }

    /// @notice The last moment a proposed removal of the source can be
    ///         executed, answered as {lapsesAt} answers for a change.
    function secondaryRemovalLapsesAt(Source source) external view returns (uint256) {
        PendingRemoval storage p = _secondaryRemoval[source];
        return _ofThisOwner(p.askedIn) ? LibChangeLapse.lapsesAt(p.executableAt) : 0;
    }

    /// @notice Cancel a proposed removal. The owner or the guardian; a cancel
    ///         keeps the source's refusals and leaves it muted.
    function cancelSecondaryRemoval(Source source) external onlyOwnerOrGuardian writesGuard {
        if (!_cancelRemoval(source)) revert NoSecondaryRemovalPending(source);
    }

    /// @notice Execute a proposed removal once it has waited. Anyone may call.
    function executeSecondaryRemoval(Source source) external writesGuard {
        uint64 at = _secondaryRemoval[source].executableAt;
        if (at == 0) revert NoSecondaryRemovalPending(source);
        _requireThisOwner(_secondaryRemoval[source].askedIn);
        if (block.timestamp < at) revert SecondaryRemovalNotReady(source, at);
        LibChangeLapse.requireOpen(at);
        _endRemoval(source);
        secondaryState[source] = SecondaryState.Removed;
        emit SecondaryRemoved(source);
    }

    /// @notice Mute a token's rate source at once (#3683): its price reads as
    ///         distrusted at every version, which refuses close-outs rather
    ///         than moving them to the missing-price route. Stop-only. It
    ///         cancels a pending unmute, even one already due; unmuting is a
    ///         new proposal that waits the delay.
    function muteRateSource(address token) external onlyOwnerOrGuardian writesGuard {
        _cancelPending(Kind.RateSourceEnabled, _w(token));
        if (rateMuted[token]) return;
        rateMuted[token] = true;
        emit RateSourceMuted(token, msg.sender);
    }

    /// @notice Record `token`'s rate under binding `hash` (#3683). Anyone may
    ///         call; the hourly checkpoint pass does, for every binding a
    ///         token has had, so a loan on an older binding keeps up too.
    ///         The accepted rate follows the source down at once, and up by at
    ///         most the binding's daily bound for the time since the last
    ///         record, counted as at most one day. A fall past the bound
    ///         marks the price distrusted and starts its observation; while
    ///         distrusted, each record keeps the lowest rate reported and
    ///         restarts the observation when a reading breaks the rule.
    function recordRate(address token, bytes32 hash) external writesGuard {
        RateState storage st = _rate[token][hash];
        if (st.at == 0) revert UnknownRateBinding(token, hash);
        RateBinding memory b = _rateBinding[hash];
        uint256 reported = _requireRate(token, b);
        if (st.observedSince == 0) {
            uint256 accepted = st.accepted;
            // While the binding waits to execute, nothing is priced from it,
            // so a fall corrects the starting rate instead of marking a
            // price distrusted that no loan reads yet.
            if (!_rateBindingPending(token, hash) && _fellPast(reported, accepted, b.maxFallBps)) {
                st.observedSince = uint64(block.timestamp);
                st.preFall = uint128(accepted);
                st.lowest = uint128(reported);
                emit RateDistrusted(token, hash, accepted, reported);
                return;
            }
            uint256 cap = _rateCap(accepted, st.at, b.maxRiseBpsPerDay);
            accepted = reported < cap ? reported : cap;
            // safe: a reported rate above uint128 is refused by `_requireRate`.
            // forge-lint: disable-next-line(unsafe-typecast)
            st.accepted = uint128(accepted);
            st.at = uint64(block.timestamp);
            emit RateRecorded(token, hash, reported, accepted);
            return;
        }
        if (_fellPast(reported, st.lowest, b.maxFallBps) || reported > st.preFall) {
            st.observedSince = uint64(block.timestamp);
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        if (reported < st.lowest) st.lowest = uint128(reported);
        emit RateObserved(token, hash, reported, st.lowest, st.observedSince);
    }

    /// @notice Confirm a distrusted rate (#3683). The owner or the guardian,
    ///         on one rule, choosing no number: allowed only once the rate
    ///         has been observed for {rateObservation} at or below the
    ///         pre-fall rate with no further fall past the bound, and the
    ///         rate it accepts is the lower of the lowest reported since the
    ///         fall and the rate reported now. From there the rate rises only
    ///         under the daily bound.
    function confirmRate(address token, bytes32 hash) external onlyOwnerOrGuardian writesGuard {
        RateState storage st = _rate[token][hash];
        uint64 since = st.observedSince;
        if (since == 0) revert RateNotDistrusted(token, hash);
        RateBinding memory b = _rateBinding[hash];
        uint256 reported = _requireRate(token, b);
        if (_fellPast(reported, st.lowest, b.maxFallBps) || reported > st.preFall) {
            revert RateStillMoving(token, hash, reported);
        }
        uint256 confirmableAt = uint256(since) + rateObservation;
        if (block.timestamp < confirmableAt) revert RateObservationNotOver(token, hash, confirmableAt);
        uint256 level = reported < st.lowest ? reported : st.lowest;
        // forge-lint: disable-next-line(unsafe-typecast)
        st.accepted = uint128(level);
        st.at = uint64(block.timestamp);
        st.observedSince = 0;
        st.lowest = 0;
        st.preFall = 0;
        emit RateConfirmed(token, hash, level, msg.sender);
    }

    /// @notice Raise the delay at once: a longer wait only tightens. It ends a
    ///         pending lower delay; other changes already pending keep their
    ///         waiting time.
    function raiseDelay(uint64 newDelay) external onlyOwner writesGuard {
        if (newDelay <= delay) revert DelayOutOfRange(newDelay, uint256(delay) + 1, MAX_DELAY);
        _checkDelay(newDelay);
        _cancelPending(Kind.Delay, bytes32(0));
        emit DelaySet(delay, newDelay);
        delay = newDelay;
    }

    /// @notice Set the guardian. Owner only: the owner is the Timelock, whose
    ///         own delay and canceller stand in front of this call.
    function setGuardian(address next) external onlyOwner writesGuard {
        if (next == address(0)) revert ZeroAddress();
        emit GuardianSet(guardian, next);
        guardian = next;
    }

    /// @notice Disabled: a guard with no owner could never replace a feed.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    /// @dev #3987 — every external writer but the ownership steps raises
    ///      {answerWrites}, so a reader's kept answer ends with any write.
    modifier writesGuard() {
        unchecked {
            ++answerWrites;
        }
        _;
    }

    modifier onlyOwnerOrGuardian() {
        if (msg.sender != owner() && msg.sender != guardian) revert NotOwnerOrGuardian(msg.sender);
        _;
    }

    function _propose(Kind kind, bytes32 subject, bytes32 value) private {
        Pending storage p = _pending[_id(kind, subject)];
        if (_isWaiting(p.executableAt, p.askedIn)) revert ChangePending(kind, subject);
        if (kind == Kind.Delay) {
            uint256 d = uint256(value);
            // One delay, so one pending lowering; a raise is instant.
            if (subject != bytes32(0) || d >= delay) revert InvalidChange(kind, subject, value);
            _checkDelay(uint64(d));
        } else {
            _validate(kind, subject, value);
        }
        // A cross-check's removal waits its own fixed time, as a secondary
        // source's does (PRC-213, PRM-040); setting or restoring one waits
        // the delay (PRM-039).
        uint64 at = uint64(block.timestamp)
            + (kind == Kind.CrossCheckFeed && value == bytes32(0) ? SECONDARY_REMOVAL_DELAY : delay);
        _endPending(_id(kind, subject));
        p.value = value;
        p.executableAt = at;
        p.askedIn = _openWait();
        emit ChangeProposed(kind, subject, value, at);
    }

    /// @dev Whether a proposal still waits: neither lapsed nor an earlier
    ///      owner's. The one question every read of a waiting change asks.
    function _isWaiting(uint64 executableAt, uint64 askedIn) private view returns (bool) {
        return LibChangeLapse.waiting(executableAt) && _ofThisOwner(askedIn);
    }

    /// @dev Drop a pending change, even one already due. Whether the owner in
    ///      force had one.
    function _cancelPending(Kind kind, bytes32 subject) private returns (bool found) {
        found = _endPending(_id(kind, subject));
        if (found) emit ChangeCancelled(kind, subject, msg.sender);
    }

    /// @dev Clear a row, whatever became of its change. Whether it was one of
    ///      the owner in force, whose count ({waitingChanges}) it leaves.
    function _endPending(bytes32 key) private returns (bool counted) {
        Pending storage p = _pending[key];
        counted = p.executableAt != 0 && _ofThisOwner(p.askedIn);
        if (counted) _closeWait();
        delete _pending[key];
    }

    /// @dev As {_endPending}, for a source's proposed removal.
    function _endRemoval(Source source) private returns (bool counted) {
        PendingRemoval storage p = _secondaryRemoval[source];
        counted = p.executableAt != 0 && _ofThisOwner(p.askedIn);
        if (counted) _closeWait();
        delete _secondaryRemoval[source];
    }

    /// @dev Whether executing a change of `kind` changes what a price read
    ///      answers, and so raises the epoch.
    function _isPriceSetting(Kind kind) private pure returns (bool) {
        return kind <= Kind.AssetDirectFeed || kind == Kind.RateBinding || kind == Kind.CrossCheckFeed;
    }

    function _checkDelay(uint64 d) private view {
        uint64 min = TESTNET ? 0 : MIN_DELAY;
        if (d < min || d > MAX_DELAY) revert DelayOutOfRange(d, min, MAX_DELAY);
    }

    /// @dev The one validation of a change ({PriceGuardRules.validate}), run
    ///      at proposal and at execution. A deployed guard runs it inside a
    ///      static call. While the guard is being built it has no code to
    ///      call, so the rules' code, which can neither write nor call out
    ///      with a write (`PriceGuardReaderOpcodeTest`), runs directly.
    function _validate(Kind kind, bytes32 subject, bytes32 value) private {
        bytes memory data = abi.encodeCall(PriceGuardRules.validate, (kind, subject, value));
        if (address(this).code.length != 0) {
            _readRules(data);
            return;
        }
        (bool ok, bytes memory ret) = RULES.delegatecall(data);
        if (!ok) _revertWith(ret);
    }

    /// @dev Validate and write one entry at epoch `at`, keeping the value it
    ///      replaces for reads at earlier epochs, and say so.
    function _apply(Kind kind, bytes32 subject, bytes32 value, uint64 at) private {
        _validate(kind, subject, value);
        if (kind == Kind.SecondaryEnabled) {
            _reEnable(Source(uint8(uint256(subject))));
        } else if (kind == Kind.RateSourceEnabled) {
            rateMuted[_addr(subject)] = false;
        } else if (kind == Kind.CrossCheckEnabled) {
            crossCheckMuted[_addr(subject)] = false;
        } else if (kind == Kind.RateObservation) {
            rateObservation = uint64(uint256(value));
        } else if (kind == Kind.SequencerUnknownCap) {
            sequencerUnknownCap = uint64(uint256(value));
        } else {
            if (kind == Kind.RateBinding) _bindRate(_addr(subject), value);
            else if (kind == Kind.StableRef && value != bytes32(0)) _noteStableRef(subject);
            bytes32 id = _id(kind, subject);
            uint64 since = _cfgSince[id];
            if (since != 0 && since != at) {
                _cfgHistory[id].push(Past({sinceEpoch: since, untilEpoch: at, value: _cfg[id]}));
            }
            _cfg[id] = value;
            _cfgSince[id] = at;
        }
        emit ConfigSet(kind, subject, value);
    }

    /// @dev Raise the floor to the version `value` names, if it is still the
    ///      current one; otherwise the change lapses.
    function _raiseFloor(bytes32 value) private {
        uint64 g = uint64(uint256(value) >> 64);
        uint64 r = uint64(uint256(value));
        (uint64 cg, uint64 cr) = priceVersion();
        if (g != cg || r != cr) {
            emit PriceFloorLapsed(g, r);
            return;
        }
        address registry = feedRegistry();
        _floorGuardEpoch = g;
        _floorRegistry = registry;
        _floorRegistryEpoch = r;
        emit PriceFloorRaised(g, registry, r);
    }

    /// @dev Move `token` onto binding `hash` (zero: none). The underlying
    ///      counts are kept so no token is both rate-priced and a live
    ///      underlying. The binding's rate has been recorded since it was
    ///      proposed ({proposeRateBinding}), and execution records it once
    ///      more under the daily bound.
    function _bindRate(address token, bytes32 hash) private {
        bytes32 old = _cfg[_id(Kind.RateBinding, _w(token))];
        if (old != bytes32(0)) --_underlyingRefs[_rateBinding[old].underlying];
        if (hash == bytes32(0)) return;
        ++_underlyingRefs[_rateBinding[hash].underlying];
        // Execution records the rate too, so a binding left unrecorded
        // through its delay still starts no higher than the daily bound
        // allows. A distrusted record keeps its observation.
        RateState storage st = _rate[token][hash];
        if (st.observedSince != 0) return;
        uint256 reported = _requireRate(token, _rateBinding[hash]);
        RateBinding storage b = _rateBinding[hash];
        uint256 accepted = reported;
        if (st.at != 0) {
            uint256 cap = _rateCap(st.accepted, st.at, b.maxRiseBpsPerDay);
            if (cap < accepted) accepted = cap;
        }
        // safe: `_requireRate` refuses a rate above uint128.
        // forge-lint: disable-next-line(unsafe-typecast)
        st.accepted = uint128(accepted);
        st.at = uint64(block.timestamp);
        emit RateRecorded(token, hash, reported, accepted);
    }

    /// @dev Whether `hash` is `token`'s pending binding and not yet its live one.
    function _rateBindingPending(address token, bytes32 hash) private view returns (bool) {
        bytes32 key = _id(Kind.RateBinding, _w(token));
        Pending storage p = _pending[key];
        return _isWaiting(p.executableAt, p.askedIn) && p.value == hash && _cfg[key] != hash;
    }

    /// @dev A re-enable counts the source again and drops any removal still
    ///      waiting, which the re-enable outranks: both were the owner's or
    ///      the guardian's call, and this one waited the longer delay.
    function _reEnable(Source source) private {
        secondaryState[source] = SecondaryState.Counted;
        _cancelRemoval(source);
    }

    /// @dev Stop a counted source from counting, and end any waiting re-enable.
    function _muteSecondary(Source source) private {
        _cancelPending(Kind.SecondaryEnabled, bytes32(uint256(uint8(source))));
        if (secondaryState[source] == SecondaryState.Counted) {
            secondaryState[source] = SecondaryState.Muted;
            emit SecondaryMuted(source, msg.sender);
        }
    }

    /// @dev Drop a proposed removal, even one already due. Whether the owner
    ///      in force had one.
    function _cancelRemoval(Source source) private returns (bool found) {
        found = _endRemoval(source);
        if (found) emit SecondaryRemovalCancelled(source, msg.sender);
    }

    /// @dev Keep `symbol` among the symbols a peg read walks. At most
    ///      {MAX_STABLE_REFS} are kept, so a read stays bounded. A removed
    ///      symbol stays while any answered version may still read its feed,
    ///      and is dropped to make room once its removal is at or below the
    ///      floor (#3437): every version still answered then reads it as
    ///      removed.
    function _noteStableRef(bytes32 symbol) private {
        if (_stableRefSymbols.contains(symbol)) return;
        if (_stableRefSymbols.length() >= MAX_STABLE_REFS) {
            bytes32[] memory all = _stableRefSymbols.values();
            for (uint256 i; i < all.length; ++i) {
                bytes32 id = _id(Kind.StableRef, all[i]);
                if (_cfg[id] == bytes32(0) && _cfgSince[id] <= _floorGuardEpoch) _stableRefSymbols.remove(all[i]);
            }
            if (_stableRefSymbols.length() >= MAX_STABLE_REFS) revert TooManyStableRefs(MAX_STABLE_REFS);
        }
        _stableRefSymbols.add(symbol);
    }
}
