// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";
import {FeedRegistryInterface} from "@vaipakam-vendor/chainlink/FeedRegistryInterface.sol";
import {ITellor} from "../interfaces/ITellor.sol";
import {IApi3ServerV1} from "../interfaces/IApi3ServerV1.sol";
import {IDIAOracleV2} from "../interfaces/IDIAOracleV2.sol";
import {IPriceGuard} from "../interfaces/IPriceGuard.sol";
import {IPriceGuardConfig} from "../interfaces/IPriceGuardConfig.sol";
import {IVersionedFeedRegistry} from "../interfaces/IVersionedFeedRegistry.sol";
import {IRateReader} from "../interfaces/IRateReader.sol";
import {TestnetChains} from "../compliance/TestnetChains.sol";
import {LibSafeRead} from "./LibSafeRead.sol";

/**
 * @title  PriceGuardState
 * @author Vaipakam Developer Team
 * @notice The storage, types and shared reads of the {PriceGuard} and of the
 *         two {PriceGuardPart}s whose code it runs over that storage: the
 *         {PriceGuardReader}, its pricing path (#3437), and the
 *         {PriceGuardRules}, its checks of a change and of a silent source
 *         (#3640). The three must see one layout: each inherits this
 *         contract, and none declares a state variable of its own.
 * @dev    The guard places `OwnerEpoch` AFTER this contract in its bases, so
 *         the ownership slots follow every slot declared here and the two
 *         others, which have no owner, see the same layout.
 */
abstract contract PriceGuardState is IPriceGuardConfig {
    using EnumerableSet for EnumerableSet.Bytes32Set;

    // ─── Constants ───────────────────────────────────────────────────────

    /// @notice The shortest and longest delay a production chain may set.
    ///         The floor matches the vault code delay (`VaultBeacon`, 7 days
    ///         once #3421 lands), so no price setting reaches the vaults'
    ///         reads sooner than a vault code change could.
    uint64 public constant MIN_DELAY = 7 days;
    uint64 public constant MAX_DELAY = 14 days;

    /// @notice How long a proposed secondary removal waits (#3537), and a
    ///         cross-check's removal too (PRC-213, PRM-040; #4009). Fixed and
    ///         the same on every chain: removing a source's refusals is the
    ///         step that loosens the quorum, and 48 hours matches the
    ///         Timelock's unpause, so a wrong source can hold an asset's
    ///         pricing refused for at most that long.
    uint64 public constant SECONDARY_REMOVAL_DELAY = 48 hours;

    /// @notice A volatile feed's answer must be at most this old.
    uint256 public constant VOLATILE_STALENESS = 2 hours;
    /// @notice A stable feed's answer may be this old when it sits at a peg.
    uint256 public constant STABLE_STALENESS = 25 hours;
    /// @notice How far from a peg a stable answer may sit (3%).
    uint256 public constant PEG_TOLERANCE_BPS = 300;
    /// @notice The implicit USD $1 peg, at 8 decimals.
    int256 public constant USD_PEG_1E8 = 1e8;
    /// @notice How long after an L2 sequencer recovers before prices count.
    uint256 public constant SEQUENCER_GRACE_PERIOD = 1 hours;
    /// @notice How far one unreadable-sequencer episode may move a loan's
    ///         end of grace (#4003): the episode's window ends no later than
    ///         its first recorded failure plus this. Bounded; changed only by
    ///         the guard's delayed change.
    uint64 public constant SEQUENCER_UNKNOWN_CAP_DEFAULT = 7 days;
    uint64 public constant SEQUENCER_UNKNOWN_CAP_MIN = 1 days;
    uint64 public constant SEQUENCER_UNKNOWN_CAP_MAX = 30 days;
    /// @notice A Tellor value is read only once it is this old (#665).
    uint256 public constant TELLOR_DISPUTE_BUFFER = 20 minutes;

    uint16 public constant SECONDARY_MAX_DEVIATION_BPS_MIN = 100;
    uint16 public constant SECONDARY_MAX_DEVIATION_BPS_MAX = 2000;
    uint40 public constant SECONDARY_MAX_STALENESS_MIN = 60;
    /// @dev 29h: DIA and API3 publish some pairs on a 24h heartbeat.
    uint40 public constant SECONDARY_MAX_STALENESS_MAX = 29 hours;
    uint16 public constant PYTH_MAX_DEVIATION_BPS_MIN = 100;
    uint16 public constant PYTH_MAX_DEVIATION_BPS_MAX = 2000;
    uint16 public constant PYTH_CONFIDENCE_MAX_BPS_MIN = 50;
    uint16 public constant PYTH_CONFIDENCE_MAX_BPS_MAX = 500;
    uint64 public constant PYTH_MAX_STALENESS_MIN = 60;
    uint64 public constant PYTH_MAX_STALENESS_MAX = 3600;
    /// @notice How fresh a per-asset cross-check reading must be to count
    ///         (#4009, PRM-038). Never above the shortest the network coin's
    ///         cross-check may be set to.
    uint64 public constant CROSS_CHECK_READING_MAX_AGE_DEFAULT = 60;
    uint64 public constant CROSS_CHECK_READING_MAX_AGE_MIN = 10;
    uint64 public constant CROSS_CHECK_READING_MAX_AGE_MAX = PYTH_MAX_STALENESS_MIN;
    /// @notice The general limit (#4009): an answer older than this needs a
    ///         counting reading where the cross-check is set for the asset.
    uint64 public constant CROSS_CHECK_NEED_AFTER_DEFAULT = 1 hours;
    uint64 public constant CROSS_CHECK_NEED_AFTER_MIN = 10 minutes;
    uint64 public constant CROSS_CHECK_NEED_AFTER_MAX = 2 hours;
    /// @notice The announced silence after which a close-out may use the
    ///         primary alone, for one more such span (#4009, rule set B).
    uint64 public constant CROSS_CHECK_WAIT_CAP_DEFAULT = 1 hours;
    uint64 public constant CROSS_CHECK_WAIT_CAP_MIN = 30 minutes;
    uint64 public constant CROSS_CHECK_WAIT_CAP_MAX = 6 hours;

    /// @notice How long a silence of a price source must have stood before
    ///         the source counts as ended (#3640, PRM-140).
    uint32 internal constant LAST_RESORT_WAIT_DEFAULT = 30 days;
    uint32 internal constant LAST_RESORT_WAIT_MIN = 21 days;
    uint32 internal constant LAST_RESORT_WAIT_MAX = 90 days;
    /// @notice How long the last sale of such a loan's collateral runs
    ///         (#3640, PRM-141).
    uint32 internal constant LAST_SALE_LENGTH_DEFAULT = 72 hours;
    uint32 internal constant LAST_SALE_LENGTH_MIN = 24 hours;
    uint32 internal constant LAST_SALE_LENGTH_MAX = 7 days;
    /// @notice How often that sale's price halves in its first third, down
    ///         to four times the debt (#3640, PRM-142). Never more than once
    ///         an hour, whatever the setting.
    uint8 internal constant LAST_SALE_HALVINGS_DEFAULT = 10;
    uint8 internal constant LAST_SALE_HALVINGS_MIN = 6;
    uint8 internal constant LAST_SALE_HALVINGS_MAX = 12;
    /// @notice How long the guard must have vouched for no price of an asset,
    ///         whatever the reason, before the asset is treated as one whose
    ///         source has ended (#3640, PRM-154).
    uint32 internal constant LONG_WAIT_DEFAULT = 180 days;
    uint32 internal constant LONG_WAIT_MIN = 120 days;
    uint32 internal constant LONG_WAIT_MAX = 365 days;
    /// @notice The longest gap between two sightings of a silent source that
    ///         gives no time (#3640, PRM-143). Fixed.
    uint64 internal constant SILENCE_SIGHTING_GAP = 24 hours;

    /// @notice The most stable-peg references the peg check walks. Each is
    ///         two reads inside a price read's fixed budget
    ///         ({PRICE_READ_GAS}), so the walk is kept short (#4003).
    uint256 public constant MAX_STABLE_REFS = 3;
    /// @notice The longest stable-reference symbol (an ISO 4217 or metal ticker).
    uint256 public constant MAX_STABLE_SYMBOL_LEN = 10;

    /// @notice The most a rate binding may let the accepted rate grow in a
    ///         day (#3683): 1%. A staked asset's rate grows by a few
    ///         hundredths of a percent a day; the bound need only admit
    ///         honest growth.
    uint16 public constant RATE_MAX_RISE_BPS_PER_DAY = 100;
    /// @notice The bounds on a binding's distrust threshold (one fall).
    uint16 public constant RATE_MAX_FALL_BPS_MIN = 10;
    uint16 public constant RATE_MAX_FALL_BPS_MAX = 2000;
    /// @notice How long a fallen rate is observed before it may be confirmed.
    uint64 public constant RATE_OBSERVATION_DEFAULT = 6 hours;
    uint64 public constant RATE_OBSERVATION_MIN = 1 hours;
    uint64 public constant RATE_OBSERVATION_MAX = 48 hours;
    /// @notice How far past its stated window a feed may be read (PRM-025):
    ///         a tenth of the window, never less than the first figure nor
    ///         more than the second ({_oldestAnswer}).
    uint256 public constant FEED_MARGIN_MIN = 2 minutes;
    uint256 public constant FEED_MARGIN_MAX = 1 hours;
    // ─── Read bounds (#4003) ────────────────────────────────────────────
    //
    // Every outside read is made by {LibSafeRead} with one of these bounds:
    // exactly this much gas, whatever the transaction carries. A source that
    // needs more fails its read (what that means is stated per source); a
    // read that could not be handed its bound fails the whole read by name,
    // {LibSafeRead.PriceReadOutOfGas}. The bounds of every read one price
    // read can make add up to less than {PRICE_READ_GAS}, which the read
    // checks it holds before it reads any source, so no source, however much
    // it spends, can leave a later one without its bound.

    /// @notice A feed's `latestRoundData` or `getRoundData`. A Chainlink
    ///         proxy read costs about 12,000-15,000 gas cold.
    uint256 public constant FEED_ROUND_GAS = 25_000;
    /// @notice A feed's `decimals`, read after its round (warm).
    uint256 public constant FEED_DECIMALS_GAS = 15_000;
    /// @notice Gas a token's own `decimals` may use. Wide, because a token
    ///         taken for one that can't state them counts as one without a
    ///         price (#3640).
    uint256 internal constant TOKEN_DECIMALS_GAS = 200_000;
    /// @notice The most decimals a token may state: `LibNumeraireValue`'s
    ///         limit. One that states more is valued nowhere, so it has no
    ///         price that is of use.
    uint256 internal constant TOKEN_DECIMALS_MAX = 36;
    /// @notice One read of the feed registry: a feed, a pair's base symbol,
    ///         its epoch.
    uint256 public constant REGISTRY_READ_GAS = 20_000;
    /// @notice The cross-check's snapshot.
    uint256 public constant PYTH_READ_GAS = 30_000;
    /// @notice Tellor's `getDataBefore`, a search over the value's reports.
    uint256 public constant TELLOR_READ_GAS = 100_000;

    /// @notice The length of a TellorFlex reply that holds a reading: three
    ///         head words (found flag, value offset, time), the value's
    ///         length and its one word.
    uint256 internal constant TELLOR_READING_LEN = 5 * 32;

    /// @notice The length of a TellorFlex reply with nothing found: the
    ///         three head words and a zero length.
    uint256 internal constant TELLOR_EMPTY_LEN = 4 * 32;
    /// @notice API3's `readDataFeedWithDapiNameHash`.
    uint256 public constant API3_READ_GAS = 30_000;
    /// @notice DIA's `getValue`.
    uint256 public constant DIA_READ_GAS = 30_000;
    /// @notice A rate reader's `rate`; one that needs more is read as not
    ///         answering.
    uint256 public constant RATE_READ_GAS = 150_000;

    /// @notice What one price read must hold before it reads any source: the
    ///         bounds of the most reads it can make, plus its own work. The
    ///         most reads: the sequencer's state; two registry lookups; two
    ///         feeds each walking every peg reference (the industrial route's
    ///         two parts); a rate source with its market feed; two pair-name
    ///         lookups; the three secondary sources; the cross-check reading
    ///         (#4009) and, on a close-out's announced silence, the
    ///         sequencer's state and its previous round. That is 855,000; the
    ///         rest is the read's own work, measured with every source
    ///         spending its whole bound (PriceGuardReadBudgetTest).
    uint256 public constant PRICE_READ_GAS = 1_000_000;

    /// @dev One hop of a capped call: the 63/64 rule and the call's own cost.
    uint256 internal constant HOP_OVERHEAD_GAS = 20_000;

    /// @notice What a status read ({IPriceGuard.getAssetPriceStatus}) must
    ///         hold to hand its inner price read {PRICE_READ_GAS} through the
    ///         guard's three hops (its self-call, the static call and the
    ///         delegate call).
    uint256 public constant PRICE_STATUS_GAS =
        (((((PRICE_READ_GAS * 64) / 63 + HOP_OVERHEAD_GAS) * 64) / 63 + HOP_OVERHEAD_GAS) * 64) / 63
            + HOP_OVERHEAD_GAS;

    /// @notice What a caller must hand the guard for any price read, so the
    ///         read reaches the reader's code holding {PRICE_STATUS_GAS}: the
    ///         guard's own static call and delegate call. The Diamond hands
    ///         this, rounded up (`LibPriceGuard.GUARD_READ_GAS`).
    uint256 public constant GUARD_ENTRY_GAS =
        (((PRICE_STATUS_GAS * 64) / 63 + HOP_OVERHEAD_GAS) * 64) / 63 + HOP_OVERHEAD_GAS;

    uint256 internal constant BPS = 10_000;


    // ─── Types ───────────────────────────────────────────────────────────

    /// @notice The entries a change can name. `subject` is zero for a
    ///         single entry, and names the feed, asset, source or symbol for
    ///         a keyed one. `value` is an address, a number or a word,
    ///         left-padded into 32 bytes. Every kind up to {AssetDirectFeed},
    ///         and {RateBinding}, is a PRICE setting: executing a change to
    ///         one raises the {epoch} (#3437). The others are levers and
    ///         timings that no price read is made at.
    enum Kind {
        FeedRegistry, //            the chain's VaipakamFeedRegistry
        Weth, //                    the chain's WETH, priced from the ETH anchor (0: none)
        EthNumeraireFeed, //        ETH/<numeraire>
        EthPadFeed, //              ETH/<PAD> (0: the ETH/<numeraire> feed)
        PadNumeraireRateFeed, //    PAD/<numeraire> (0: derived through ETH)
        SequencerFeed, //           L2 sequencer uptime (0: an L1, no check)
        PythOracle, //              (0: the cross-check is off)
        PythFeedId, //              Pyth ETH/<numeraire> id (0: off)
        PythMaxStaleness, //        seconds
        PythMaxDeviationBps,
        PythConfidenceMaxBps,
        SecondarySource, //         subject = Source; value = the source contract (0: none)
        SecondaryMaxDeviationBps,
        SecondaryMaxStaleness, //   seconds
        FeedMaxStaleness, //        subject = feed; seconds (0: no override)
        FeedMinAnswer, //           subject = feed; int256 in the feed's decimals (<= 0: no floor)
        StableRef, //               subject = symbol; value = reference feed (0: removed)
        AssetDirectFeed, //         subject = asset; asset/<numeraire> feed (0: none). Industrial pivot only.
        SecondaryEnabled, //        subject = Source; value 1 re-enables (disabling is instant)
        Delay, //                   a lowered delay
        RateBinding, //             subject = token; value = a binding's hash ({proposeRateBinding}; 0: none)
        RateObservation, //         seconds a fallen rate is observed before it may be confirmed
        RateSourceEnabled, //       subject = token; value 1 unmutes its rate source (muting is instant)
        PriceFloor, //              value = guard epoch << 64 | registry epoch: the current version
        SequencerUnknownCap, //     seconds an unreadable-sequencer episode may move an end of grace
        CrossCheckFeed, //          subject = asset; the cross-check source's id for it (0: not set). #4009
        CrossCheckReadingMaxAge, // seconds a reading counts for (0: the default)
        CrossCheckNeedAfter, //     the general limit: seconds after which an answer needs a reading (0: the default)
        CrossCheckWaitCap, //       seconds of announced silence before a close-out may use the primary (0: the default)
        CrossCheckEnabled, //       subject = asset; value 1 unmutes its cross-check (muting is instant)
        LastResortWait, //          seconds a silence must stand before a source counts as ended (0: the default). #3640
        LastSaleLength, //          seconds the last sale runs (0: the default)
        LastSaleHalvings, //        how often its price halves in its first third (0: the default)
        LongWait //                 seconds without any price vouched for before an asset counts as ended (0: the default)
    }

    /// @notice What a record of the sequencer's state found (#4003).
    enum SequencerFinding {
        NoFeed, //       the network reports no sequencer state
        Up, //           the feed answers up
        Down, //         the feed answers down
        Unreadable //    the feed did not answer in the agreed shape at its full bound, or gave a start it cannot have
    }

    /// @notice The secondary sources the quorum consults.
    enum Source {
        Tellor,
        Api3,
        Dia
    }

    /// @notice One config entry: what it is, which one, and its new value.
    struct Change {
        Kind kind;
        bytes32 subject;
        bytes32 value;
    }

    /// @notice The numeraire identity, fixed at construction.
    struct Identity {
        /// @dev The Chainlink denominator prices are quoted in (USD on retail).
        address numeraireDenominator;
        /// @dev Lower-case ASCII, left-aligned (`"usd"`). Builds the secondary queries.
        bytes32 numeraireSymbol;
        /// @dev The predominant denominator; zero or the numeraire itself means
        ///      no pivot (retail).
        address padDenominator;
        /// @dev The Chainlink ETH denominator, for the asset/ETH fallback.
        address ethDenominator;
    }

    /// @dev A proposed value. `executableAt` 0 means nothing is pending.
    ///      `askedIn` is the owner epoch it was proposed in ({OwnerEpoch}): a
    ///      change ends when the guard's owner changes.
    struct Pending {
        bytes32 value;
        uint64 executableAt;
        uint64 askedIn;
    }

    /// @dev A proposed removal of a secondary source, as {Pending}.
    struct PendingRemoval {
        uint64 executableAt;
        uint64 askedIn;
    }

    enum SecondaryStatus {
        Unavailable,
        Agree,
        Disagree
    }

    /// @notice What one secondary source's read gave, for the per-source view
    ///         ({PriceGuard.secondaryReadings}, #4003): not set, removed (not
    ///         asked), the read failed (a revert, another shape, no reply),
    ///         no reading for the asset (none, nil, dated in the future or
    ///         too old), or a reading that agrees or disagrees. A muted
    ///         source's reading is reported as it is; its state says how the
    ///         quorum counts it.
    enum SecondaryReading {
        Unset,
        Removed,
        ReadFailed,
        NoReading,
        Agree,
        Disagree
    }

    /// @dev A secondary source's reply to one question ({_secondaryReply}).
    enum Reply {
        Refused,
        Malformed,
        Nothing,
        Reading
    }

    /// @notice How a secondary source takes part in the quorum (#3537).
    ///         `Counted`: its agreement accepts a price and its disagreement
    ///         refuses one. `Muted`: its agreement no longer counts, its
    ///         disagreement still refuses. `Removed`: it is not asked.
    enum SecondaryState {
        Counted,
        Muted,
        Removed
    }

    /// @notice How a token is priced from its exchange rate (#3683). Set as a
    ///         whole, by hash, so a binding never applies half-changed.
    struct RateBinding {
        /// @dev The token the rate converts into, itself priced by a feed.
        address underlying;
        /// @dev The rate feed, or the token-rate reader ({IRateReader}).
        address source;
        /// @dev Whether `source` is a reader rather than a feed.
        bool sourceIsReader;
        /// @dev A rate feed's heartbeat, as its registry entry states it.
        uint32 rateHeartbeat;
        /// @dev The token's own market feed in the numeraire; zero for none.
        address marketFeed;
        /// @dev The market feed's heartbeat, as its registry entry states it.
        uint32 marketHeartbeat;
        /// @dev The most the accepted rate may grow in a day.
        uint16 maxRiseBpsPerDay;
        /// @dev The single fall that marks the price distrusted.
        uint16 maxFallBps;
    }

    /// @notice What the guard has measured of a binding's rate (#3683). Not a
    ///         setting: one record per token and binding, shared by every
    ///         version that names that binding. Rates are 1e18-scaled.
    struct RateState {
        /// @dev The last accepted rate, and when it was recorded.
        uint128 accepted;
        uint64 at;
        /// @dev Non-zero exactly while the price is distrusted: set by a
        ///      recorded fall past the bound, it is when the current
        ///      observation began. A confirm clears it.
        uint64 observedSince;
        /// @dev While distrusted: the lowest rate reported since the fall.
        uint128 lowest;
        /// @dev While distrusted: the accepted rate before the fall.
        uint128 preFall;
    }

    /// @notice An earlier value of a price setting (#3437): it held from
    ///         `sinceEpoch` up to, not including, `untilEpoch`.
    struct Past {
        uint64 sinceEpoch;
        uint64 untilEpoch;
        bytes32 value;
    }

    /// @dev A record that a price source gives no answer, kept by the source,
    ///      or that the guard vouches for no price of an asset, kept by the
    ///      asset (#3640); see {IPriceSilence.SilenceRecord}. The three figures are
    ///      the settings as they were when it was made. `seenAt` is the last
    ///      look that found the source silent.
    struct Silence {
        uint64 recordedAt;
        uint64 seenAt;
        uint64 confirmedAt;
        uint32 waitFor;
        uint32 saleFor;
        uint8 halvings;
    }

    /// @dev One change of a record: where it is kept, what is kept there, and
    ///      the event that says so ({PriceGuardRules} decides, the guard
    ///      writes).
    struct SilenceNote {
        bytes32 key;
        Silence next;
        address source;
        bytes32 topic0;
        bytes data;
    }

    /// @dev A price version as a read is made at. `latest` reads the live
    ///      settings and the registry's live bindings, which is the newest
    ///      version without asking the registry for its epoch.
    struct Ver {
        uint64 g;
        uint64 r;
        bool latest;
    }

    // ─── Immutable identity ──────────────────────────────────────────────

    address public immutable NUMERAIRE_DENOMINATOR;
    bytes32 public immutable NUMERAIRE_SYMBOL;
    /// @notice The denominator asset prices are read in before any pivot.
    ///         Equal to {NUMERAIRE_DENOMINATOR} on retail.
    address public immutable PAD_DENOMINATOR;
    address public immutable ETH_DENOMINATOR;
    /// @notice True when this chain may set a delay below {MIN_DELAY}.
    bool public immutable TESTNET;

    // ─── Config ──────────────────────────────────────────────────────────

    /// @notice The guard's config epoch (#3437): 1 at construction, raised by
    ///         one for every executed change to a price setting.
    uint64 public epoch;

    /// @dev Every price setting, by `_id(kind, subject)`: its live value, the
    ///      epoch it was set in, and the values it had before.
    ///      The chain's WETH (`Kind.Weth`) must be the chain's canonical
    ///      bridged WETH9, never the wrapped native token where native gas is
    ///      not ETH (WBNB on BNB Chain, WPOL on Polygon PoS): the guard
    ///      prices it from the ETH feed without touching it, so a wrong token
    ///      is mispriced as ETH. Nothing on-chain says which token is WETH9;
    ///      the chain's official bridge registry is the source, and the
    ///      launch readiness check compares this entry with the declared one.
    mapping(bytes32 id => bytes32) internal _cfg;
    mapping(bytes32 id => uint64) internal _cfgSince;
    mapping(bytes32 id => Past[]) internal _cfgHistory;

    /// @notice How each source takes part in the quorum (#3537). A stop, so
    ///         not versioned: it reaches every version at once.
    mapping(Source => SecondaryState) public secondaryState;
    /// @dev The proposed removal of the source. Read
    ///      through {PriceGuard.secondaryRemovalAt}.
    mapping(Source => PendingRemoval) internal _secondaryRemoval;
    /// @dev Every stable-peg symbol ever registered (at most
    ///      {MAX_STABLE_REFS}); its feed at a version is the setting.
    EnumerableSet.Bytes32Set internal _stableRefSymbols;

    /// @dev Rate bindings by hash, as {proposeRateBinding} registered them.
    mapping(bytes32 hash => RateBinding) internal _rateBinding;
    /// @dev The measured rate of each token under each binding.
    mapping(address token => mapping(bytes32 hash => RateState)) internal _rate;
    /// @dev How many live bindings name a token as their underlying.
    mapping(address token => uint256) internal _underlyingRefs;
    /// @notice A token whose rate source is muted (#3683): its price is
    ///         distrusted at every version. Muting is instant; unmuting waits
    ///         the delay.
    mapping(address token => bool) public rateMuted;
    /// @notice How long a fallen rate must be observed before it may be
    ///         confirmed.
    uint64 public rateObservation;

    /// @dev The lowest version still answered; see {priceFloor}.
    uint64 internal _floorGuardEpoch;
    address internal _floorRegistry;
    uint64 internal _floorRegistryEpoch;

    address public guardian;
    uint64 public delay;
    mapping(bytes32 id => Pending) internal _pending;

    /// @notice How far one unreadable-sequencer episode may move an end of
    ///         grace (the episodes are kept by the outage record, #4455); see
    ///         {SEQUENCER_UNKNOWN_CAP_DEFAULT}.
    uint64 public sequencerUnknownCap;

    /// @notice An asset whose cross-check is muted (#4009, PRC-210). A mute
    ///         only refuses more (PRC-122): a differing reading still refuses,
    ///         an agreeing one still confirms, and an answer that needs a
    ///         reading still needs one, so it changes no answer. Muting is
    ///         instant; unmuting waits the delay.
    mapping(address asset => bool) public crossCheckMuted;
    /// @notice When the cross-check's silence for an asset was announced
    ///         ({noteCrossCheckWait}); 0 = none.
    mapping(address asset => uint64) public crossCheckWaitAt;
    /// @notice When the current divergence of an asset's cross-check was
    ///         first recorded ({noteCrossCheckDivergence}); 0 = none.
    mapping(address asset => uint64) public crossCheckDivergentSince;
    /// @notice #3987 — how many writes the guard has made. Every external
    ///         writer but the ownership steps raises it, so any write that
    ///         could change an answer does. It is part of {answerStamp}.
    uint64 public answerWrites;

    /// @dev The records of silent price sources (#3640), each kept by its
    ///      source ({PriceGuardRules}).
    mapping(bytes32 key => Silence) internal _silence;

    // ─── Events ──────────────────────────────────────────────────────────

    event ConfigSet(Kind indexed kind, bytes32 indexed subject, bytes32 value);
    /// @notice A price setting changed, so the config epoch rose (#3437).
    event EpochAdvanced(uint64 indexed epoch);
    event ChangeProposed(Kind indexed kind, bytes32 indexed subject, bytes32 value, uint256 executableAt);
    event ChangeCancelled(Kind indexed kind, bytes32 indexed subject, address indexed by);
    event SecondaryMuted(Source indexed source, address indexed by);
    event SecondaryRemovalProposed(Source indexed source, address indexed by, uint256 executableAt);
    event SecondaryRemovalCancelled(Source indexed source, address indexed by);
    event SecondaryRemoved(Source indexed source);
    event DelaySet(uint256 oldDelay, uint256 newDelay);
    event GuardianSet(address indexed previous, address indexed next);
    /// @notice The floor rose: no read below this version is answered.
    event PriceFloorRaised(uint64 guardEpoch, address indexed registry, uint64 registryEpoch);
    /// @notice A floor change came due after the current version had moved
    ///         on, so it lapsed unapplied; a new proposal is needed.
    event PriceFloorLapsed(uint64 guardEpoch, uint64 registryEpoch);
    /// @notice A rate binding was registered under `hash` (#3683).
    event RateBindingRegistered(bytes32 indexed hash, address indexed token, RateBinding binding);
    /// @notice A token's rate was recorded: `reported` by its source,
    ///         `accepted` after the rise bound.
    event RateRecorded(address indexed token, bytes32 indexed hash, uint256 reported, uint256 accepted);
    /// @notice A fall past the bound: the price is distrusted from now.
    event RateDistrusted(address indexed token, bytes32 indexed hash, uint256 preFall, uint256 reported);
    /// @notice A reading while distrusted; the observation restarts at
    ///         `observedSince` when the reading broke the rule.
    event RateObserved(address indexed token, bytes32 indexed hash, uint256 reported, uint256 lowest, uint256 observedSince);
    /// @notice A distrusted rate was confirmed at `accepted`, which no one chose.
    event RateConfirmed(address indexed token, bytes32 indexed hash, uint256 accepted, address indexed by);
    event RateSourceMuted(address indexed token, address indexed by);
    /// @notice An asset's cross-check was muted (#4009, PRC-210).
    event CrossCheckMuted(address indexed asset, address indexed by);
    /// @notice The cross-check source's silence for `asset` was announced
    ///         (#4009): no counting reading is held, and a close-out may use
    ///         the primary from `opensAt` to `closesAt` unless a reading
    ///         published at or after `notedAt` arrives first.
    event CrossCheckWaitNoted(address indexed asset, bytes32 indexed feedId, uint64 notedAt, uint64 opensAt, uint64 closesAt);
    /// @notice A counting reading differs from `asset`'s primary beyond the
    ///         tolerance (#4009); emitted when the divergence is first
    ///         recorded and on every later record while it lasts (`since` is
    ///         unchanged). `muted`: the disagreement does not refuse.
    event CrossCheckDivergenceHeld(
        address indexed asset, uint64 since, uint256 primary, uint256 reading, uint256 deviationBps, bool muted
    );
    /// @notice The divergence recorded since `since` is over (#4009).
    event CrossCheckDivergenceEnded(address indexed asset, uint64 since);

    /// @notice A source of `asset`'s price was recorded as silent (#3640),
    ///         with the settings the record keeps. The record stands for every
    ///         asset and price version that names the source; `asset` is the
    ///         one the caller named. In this event and the three below a
    ///         `source` of zero means a record of the asset itself: the guard
    ///         vouches for no price of it, whatever the reason.
    event SilenceRecorded(
        address indexed asset, address indexed source, uint32 waitFor, uint32 saleFor, uint8 halvings
    );
    /// @notice The recorded source was seen silent again.
    event SilenceSeen(address indexed asset, address indexed source);
    /// @notice The recorded source answers, so the record made at
    ///         `recordedAt` is over.
    event SilenceCleared(address indexed asset, address indexed source, uint64 recordedAt);
    /// @notice The record made at `recordedAt` has stood for its whole wait
    ///         and is confirmed.
    event SilenceConfirmed(address indexed asset, address indexed source, uint64 recordedAt);

    // ─── Errors ──────────────────────────────────────────────────────────

    error ZeroAddress();
    error NotOwnerOrGuardian(address caller);
    error RenounceDisabled();
    error DelayOutOfRange(uint256 requested, uint256 min, uint256 max);
    error ChangePending(Kind kind, bytes32 subject);
    error NothingPending(Kind kind, bytes32 subject);
    error NotReady(Kind kind, bytes32 subject, uint256 executableAt);
    error InvalidChange(Kind kind, bytes32 subject, bytes32 value);
    error NotAContract(Kind kind, address value);
    error TooManyStableRefs(uint256 max);
    error InvalidNumeraireSymbol(bytes32 symbol);
    error SecondaryAlreadyRemoved(Source source);
    /// @notice A silence may be announced only while a step on the asset's
    ///         answer needs a reading, none counts, no announced silence is
    ///         running, and the sequencer is past its latest outage (#4009).
    error CrossCheckWaitNotAllowed(address asset);
    error SecondaryRemovalPending(Source source, uint256 executableAt);
    error NoSecondaryRemovalPending(Source source);
    error SecondaryRemovalNotReady(Source source, uint256 executableAt);
    error UnknownRateBinding(address token, bytes32 hash);
    error RateNotDistrusted(address token, bytes32 hash);
    error RateStillMoving(address token, bytes32 hash, uint256 reported);
    error RateObservationNotOver(address token, bytes32 hash, uint256 confirmableAt);
    /// @notice A read of a primary part of an asset's route failed (#4003):
    ///         a lookup in the feed registry or a feed's own reply. The price
    ///         is distrusted, never "no price": the guard has a source for the
    ///         asset and could not read it.
    error PrimaryReadFailed(address source);
    /// @notice An asset's route has one part bound and another missing (a
    ///         feed quoted in ETH and no ETH price): distrusted, never "no
    ///         price".
    error PriceRouteIncomplete(address asset);
    /// @notice A source was refused when set (#4003): a read of it now did
    ///         not reply in the shape the guard reads.
    error SourceShapeRefused(Kind kind, address source);

    // ─── Construction ────────────────────────────────────────────────────

    /// @param id The numeraire identity, fixed for life.
    constructor(Identity memory id) {
        if (id.numeraireDenominator == address(0) || id.ethDenominator == address(0)) revert ZeroAddress();
        if (!_isLowerSymbol(id.numeraireSymbol)) revert InvalidNumeraireSymbol(id.numeraireSymbol);
        NUMERAIRE_DENOMINATOR = id.numeraireDenominator;
        NUMERAIRE_SYMBOL = id.numeraireSymbol;
        PAD_DENOMINATOR = id.padDenominator == address(0) ? id.numeraireDenominator : id.padDenominator;
        ETH_DENOMINATOR = id.ethDenominator;
        TESTNET = TestnetChains.isTestnet(block.chainid);
    }

    /// @inheritdoc IPriceGuardConfig
    /// @dev Reverts, like {priceVersion}, when the registry's epoch cannot be
    ///      read; a reader then keeps nothing and uses nothing kept.
    function answerStamp() external view returns (uint256 stamp) {
        (uint64 g, uint64 r) = priceVersion();
        stamp = (uint256(g) << 128) | (uint256(r) << 64) | uint256(answerWrites);
    }

    /// @inheritdoc IPriceGuardConfig
    function priceVersion() public view returns (uint64 guardEpoch, uint64 registryEpoch) {
        guardEpoch = epoch;
        address registry = feedRegistry();
        if (registry != address(0)) registryEpoch = _registryEpoch(registry);
    }

    /// @dev The registry's epoch, by the safe read; {PrimaryReadFailed} when
    ///      it cannot be read: without it no version can be named.
    function _registryEpoch(address registry) internal view returns (uint64) {
        (bool ok, uint256 e) =
            LibSafeRead.uintWord(registry, abi.encodeCall(IVersionedFeedRegistry.epoch, ()), REGISTRY_READ_GAS, 64);
        if (!ok) revert PrimaryReadFailed(registry);
        // safe: `e` fits 64 bits, checked by the read.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(e);
    }

    /// @inheritdoc IPriceGuardConfig
    function priceFloor() external view returns (uint64 guardEpoch, address registry, uint64 registryEpoch) {
        return (_floorGuardEpoch, _floorRegistry, _floorRegistryEpoch);
    }

    /// @inheritdoc IPriceGuardConfig
    function isRatePriced(address asset) external view returns (bool) {
        return _cfg[_id(Kind.RateBinding, _w(asset))] != bytes32(0);
    }

    /// @inheritdoc IPriceGuardConfig
    function feedRegistry() public view returns (address) {
        return _addr(_cfg[_id(Kind.FeedRegistry, 0)]);
    }

    /// @inheritdoc IPriceGuardConfig
    function weth() public view returns (address) {
        return _addr(_cfg[_id(Kind.Weth, 0)]);
    }

    /// @inheritdoc IPriceGuardConfig
    function assetDirectFeed(address asset) external view returns (address) {
        return _addr(_cfg[_id(Kind.AssetDirectFeed, _w(asset))]);
    }

    /// @inheritdoc IPriceGuardConfig
    function ethNumeraireFeed() external view returns (address) {
        return _addr(_cfg[_id(Kind.EthNumeraireFeed, 0)]);
    }

    /// @inheritdoc IPriceGuardConfig
    function sequencerFeed() public view returns (address) {
        return _addr(_cfg[_id(Kind.SequencerFeed, 0)]);
    }

    /// @notice Whether prices are read in the numeraire directly (retail).
    function padIsNumeraire() public view returns (bool) {
        return PAD_DENOMINATOR == NUMERAIRE_DENOMINATOR;
    }

    function _id(Kind kind, bytes32 subject) internal pure returns (bytes32) {
        return keccak256(abi.encode(kind, subject));
    }

    function _latest() internal pure returns (Ver memory v) {
        v.latest = true;
    }

    /// @dev A price version a read may be made at: it exists on this guard
    ///      and its registry, and is not below the floor. The floor's
    ///      registry epoch binds only versions on that same registry: a
    ///      version on a registry swapped in later is newer by construction.
    function _version(uint64 g, uint64 r) internal view returns (Ver memory v) {
        address registry = _knownVersion(g, r);
        if (registry != address(0) && r > _registryEpoch(registry)) revert IPriceGuard.UnknownPriceVersion(g, r);
        v.g = g;
        v.r = r;
    }

    /// @dev What the guard's own storage says of version (`g`, `r`), asked
    ///      before the version's feed registry: refused when unknown or
    ///      retired, so a registry that cannot be read never hides either.
    ///      Returns that registry, whose own epoch is still to be compared.
    function _knownVersion(uint64 g, uint64 r) internal view returns (address registry) {
        if (g == 0 || g > epoch) revert IPriceGuard.UnknownPriceVersion(g, r);
        registry = _addr(_valueAt(_id(Kind.FeedRegistry, 0), g));
        if (registry == address(0) ? r != 0 : r == 0) revert IPriceGuard.UnknownPriceVersion(g, r);
        if (g < _floorGuardEpoch || (registry == _floorRegistry && r < _floorRegistryEpoch)) {
            revert IPriceGuard.PriceVersionRetired(g, r);
        }
    }

    /// @dev The value a setting had at epoch `at`: the live value when it was
    ///      set at or before `at`, else the kept value that covered `at`,
    ///      else zero (not set then). History is short and in epoch order.
    function _valueAt(bytes32 id, uint64 at) internal view returns (bytes32) {
        if (at >= _cfgSince[id]) return _cfg[id];
        Past[] storage h = _cfgHistory[id];
        for (uint256 i = h.length; i > 0; --i) {
            Past storage p = h[i - 1];
            if (at >= p.untilEpoch) return bytes32(0);
            if (at >= p.sinceEpoch) return p.value;
        }
        return bytes32(0);
    }

    /// @dev A setting at the read's version. The newest version reads the
    ///      live slot, as fast as before versioning.
    function _c(Kind kind, bytes32 subject, Ver memory v) internal view returns (bytes32) {
        bytes32 id = _id(kind, subject);
        return v.latest ? _cfg[id] : _valueAt(id, v.g);
    }

    function _ca(Kind kind, bytes32 subject, Ver memory v) internal view returns (address) {
        return _addr(_c(kind, subject, v));
    }

    function _ethAnchorFeed(Ver memory v) internal view returns (address) {
        address a = _ca(Kind.EthPadFeed, 0, v);
        return a == address(0) ? _ca(Kind.EthNumeraireFeed, 0, v) : a;
    }

    function _addr(bytes32 word) internal pure returns (address) {
        return address(uint160(uint256(word)));
    }

    function _w(address a) internal pure returns (bytes32) {
        return bytes32(uint256(uint160(a)));
    }

    /// @dev `accepted` grown at `riseBpsPerDay` over the time since `at`,
    ///      counted as at most one day.
    function _rateCap(uint256 accepted, uint64 at, uint16 riseBpsPerDay) internal view returns (uint256) {
        uint256 dt = block.timestamp - at;
        if (dt > 1 days) dt = 1 days;
        return accepted + Math.mulDiv(accepted, uint256(riseBpsPerDay) * dt, BPS * 1 days);
    }

    function _fellPast(uint256 reported, uint256 from, uint16 maxFallBps) internal pure returns (bool) {
        return reported * BPS < from * (BPS - maxFallBps);
    }

    /// @dev The source's rate, or {StalePriceData} when it has none.
    function _requireRate(address token, RateBinding memory b) internal view returns (uint256 rate) {
        bool ok;
        (ok, rate) = _reportedRate(token, b);
        if (!ok) revert IPriceGuard.StalePriceData();
    }

    /// @dev What the rate source reports, 1e18-scaled, never reverting except
    ///      for too little gas: a reader is called with a fixed budget by the
    ///      safe read, so a caller cannot starve it into "no rate" and still
    ///      afford its own work, and a reply of any other shape is no rate. A
    ///      rate feed's answer must be no older than its window and margin
    ///      ({_oldestAnswer}).
    function _reportedRate(address token, RateBinding memory b) internal view returns (bool ok, uint256 rate) {
        if (b.sourceIsReader) {
            (ok, rate) = LibSafeRead.uintWord(
                b.source, abi.encodeCall(IRateReader.rate, (token, b.underlying)), RATE_READ_GAS, 256
            );
            if (!ok) return (false, 0);
        } else {
            uint256 answer;
            uint8 dec;
            (ok, answer, dec) = _readWithin(b.source, b.rateHeartbeat);
            if (!ok) return (false, 0);
            rate = _rescale(answer, dec, 18);
        }
        ok = rate != 0 && rate <= type(uint128).max;
    }

    /// @dev The registry's feed for (`base`, `quote`) at the read's version;
    ///      zero when it has none. A lookup that fails is never "no source"
    ///      (#4003): it reverts {PrimaryReadFailed}, a distrusted price. The
    ///      registry is the chain's own VaipakamFeedRegistry (#2880), which
    ///      answers Chainlink's `getFeed` shape on every chain; the newest
    ///      version asks exactly that.
    // slither-disable-next-line chainlink-feed-registry
    function _registryFeed(address registry, address base, address quote, Ver memory v)
        internal
        view
        returns (address feed)
    {
        if (quote == address(0)) return address(0);
        bytes memory call = v.latest
            ? abi.encodeCall(FeedRegistryInterface.getFeed, (base, quote))
            : abi.encodeCall(IVersionedFeedRegistry.getFeedAt, (base, quote, v.r));
        bool ok;
        (ok, feed) = LibSafeRead.addressWord(registry, call, REGISTRY_READ_GAS);
        if (!ok) revert PrimaryReadFailed(registry);
    }

    /// @dev A feed's newest round, by the safe read.
    function _round(address feed) internal view returns (bool ok, LibSafeRead.Round memory r) {
        return LibSafeRead.round(feed, abi.encodeCall(AggregatorV3Interface.latestRoundData, ()), FEED_ROUND_GAS);
    }

    /// @dev A feed's `decimals`, by the safe read: one word that fits uint8.
    function _feedDecimals(address feed) internal view returns (bool ok, uint8 dec) {
        uint256 d;
        (ok, d) = LibSafeRead.uintWord(feed, abi.encodeCall(AggregatorV3Interface.decimals, ()), FEED_DECIMALS_GAS, 8);
        // safe: `d` fits 8 bits, checked by the read.
        // forge-lint: disable-next-line(unsafe-typecast)
        dec = uint8(d);
    }

    /// @dev The oldest answer that still counts from a feed that publishes at
    ///      least every `window` seconds: its window plus a margin of a tenth
    ///      of it, held between {FEED_MARGIN_MIN} and {FEED_MARGIN_MAX}
    ///      (PRC-153). The window is the feed's stated schedule; a measured
    ///      delay never goes into it.
    function _oldestAnswer(uint32 window) internal pure returns (uint256) {
        uint256 margin = uint256(window) / 10;
        if (margin < FEED_MARGIN_MIN) margin = FEED_MARGIN_MIN;
        if (margin > FEED_MARGIN_MAX) margin = FEED_MARGIN_MAX;
        return uint256(window) + margin;
    }

    /// @dev A Chainlink answer no older than {_oldestAnswer} of `heartbeat`,
    ///      never reverting. The one rule for a rate feed and for a
    ///      rate-priced token's market feed.
    function _readWithin(address feed, uint32 heartbeat) internal view returns (bool ok, uint256 answer, uint8 dec) {
        (bool read, LibSafeRead.Round memory r) = _round(feed);
        if (!read || !LibSafeRead.usable(r)) return (false, 0, 0);
        if (block.timestamp - r.updatedAt > _oldestAnswer(heartbeat)) return (false, 0, 0);
        (read, dec) = _feedDecimals(feed);
        if (!read || dec > 36) return (false, 0, 0);
        // safe: `answer` > 0 was checked above.
        // forge-lint: disable-next-line(unsafe-typecast)
        return (true, uint256(r.answer), dec);
    }

    /// @dev The call that asks secondary `source` about `symbol`, the gas it
    ///      is handed and the exact length of a reply that holds a reading.
    ///      `ok` is false when the asset cannot be named to that source.
    function _secondaryCall(Source source, bytes32 symbol)
        internal
        view
        returns (bool ok, bytes memory data, uint256 cap, uint256 len)
    {
        string memory num = _toUpper(_wordToString(NUMERAIRE_SYMBOL));
        if (source == Source.Tellor) {
            if (block.timestamp <= TELLOR_DISPUTE_BUFFER) return (false, data, 0, 0);
            bytes32 queryId = keccak256(
                abi.encode("SpotPrice", abi.encode(_toLower(_wordToString(symbol)), _wordToString(NUMERAIRE_SYMBOL)))
            );
            // TellorFlex's `(bool found, bytes value, uint256 timestamp)`
            // holding one word: the flag, the offset 0x60, the time, the
            // length 32 and the value.
            return (true, abi.encodeCall(ITellor.getDataBefore, (queryId, block.timestamp - TELLOR_DISPUTE_BUFFER)), TELLOR_READ_GAS, TELLOR_READING_LEN);
        }
        bytes memory name = abi.encodePacked(_toUpper(_wordToString(symbol)), "/", num);
        if (source == Source.Api3) {
            if (name.length > 32) return (false, data, 0, 0);
            // `(int224 value, uint32 timestamp)`.
            return (true, abi.encodeCall(IApi3ServerV1.readDataFeedWithDapiNameHash, (keccak256(abi.encodePacked(bytes32(name))))), API3_READ_GAS, 64);
        }
        // DIA: `(uint128 value, uint128 timestamp)`.
        return (true, abi.encodeCall(IDIAOracleV2.getValue, (string(name))), DIA_READ_GAS, 64);
    }

    /// @dev What `src` replies to one secondary question ({_secondaryCall}),
    ///      told apart once for the check made when a source is set and for
    ///      every read: a reply that is refused or absent, one of another
    ///      shape, TellorFlex's valid reply with nothing found (`(false, "",
    ///      0)`, the three head words and a zero length), or a reading, in
    ///      `ret`.
    function _secondaryReply(Source source, address src, bytes memory data, uint256 cap, uint256 len)
        internal
        view
        returns (Reply reply, bytes memory ret)
    {
        bool success;
        uint256 size;
        (success, size, ret) = LibSafeRead.readUpTo(src, data, cap, len);
        if (!success) return (Reply.Refused, ret);
        if (size == len) return (Reply.Reading, ret);
        if (
            source == Source.Tellor && size == TELLOR_EMPTY_LEN && uint256(LibSafeRead.word(ret, 0)) == 0
                && uint256(LibSafeRead.word(ret, 1)) == 0x60 && uint256(LibSafeRead.word(ret, 3)) == 0
        ) return (Reply.Nothing, ret);
        return (Reply.Malformed, ret);
    }

    /// @dev The reading in a reply of the length {_secondaryCall} names:
    ///      `well` is false when a word is not of the shape the source's
    ///      reply has (another tuple, a value out of its type).
    function _secondaryReading(Source source, bytes memory ret)
        internal
        pure
        returns (bool well, uint256 value, uint8 valueDecimals, uint256 reportedAt)
    {
        if (source == Source.Tellor) {
            // The flag must say found, the offset must point past the three
            // head words, and the value must be exactly one word.
            well = uint256(LibSafeRead.word(ret, 0)) == 1 && uint256(LibSafeRead.word(ret, 1)) == 0x60
                && uint256(LibSafeRead.word(ret, 3)) == 32;
            return (well, uint256(LibSafeRead.word(ret, 4)), 18, uint256(LibSafeRead.word(ret, 2)));
        }
        bool a;
        bool b;
        if (source == Source.Api3) {
            int256 v;
            (a, v) = LibSafeRead.asInt(ret, 0, 224);
            (b, reportedAt) = LibSafeRead.asUint(ret, 1, 32);
            // A reading of nil or less is no reading.
            // forge-lint: disable-next-line(unsafe-typecast)
            value = v > 0 ? uint256(v) : 0;
            return (a && b, value, 18, reportedAt);
        }
        (a, value) = LibSafeRead.asUint(ret, 0, 128);
        (b, reportedAt) = LibSafeRead.asUint(ret, 1, 128);
        return (a && b, value, 8, reportedAt);
    }

    /// @dev A non-empty, left-aligned run of lower-case ASCII letters.
    function _isLowerSymbol(bytes32 word) internal pure returns (bool) {
        uint256 len;
        while (len < 32 && word[len] != 0) {
            uint8 c = uint8(word[len]);
            if (c < 0x61 || c > 0x7A) return false;
            ++len;
        }
        for (uint256 i = len; i < 32; ++i) {
            if (word[i] != 0) return false;
        }
        return len > 0;
    }

    /// @dev A left-aligned word as a string, up to its first zero byte.
    function _wordToString(bytes32 word) internal pure returns (string memory) {
        uint256 len;
        while (len < 32 && word[len] != 0) ++len;
        bytes memory out = new bytes(len);
        for (uint256 i; i < len; ++i) out[i] = word[i];
        return string(out);
    }

    function _toLower(string memory s) internal pure returns (string memory) {
        bytes memory b = bytes(s);
        for (uint256 i; i < b.length; ++i) {
            uint8 c = uint8(b[i]);
            if (c >= 0x41 && c <= 0x5A) b[i] = bytes1(c + 32);
        }
        return string(b);
    }

    function _toUpper(string memory s) internal pure returns (string memory) {
        bytes memory b = bytes(s);
        for (uint256 i; i < b.length; ++i) {
            uint8 c = uint8(b[i]);
            if (c >= 0x61 && c <= 0x7A) b[i] = bytes1(c - 32);
        }
        return string(b);
    }

    /// @dev The product of two prices at the finer of their scales, divided
    ///      once at full width. Rounds down.
    function _composePrice(uint256 a, uint8 aDec, uint256 b, uint8 bDec) internal
        pure
        returns (uint256 price, uint8 decimals)
    {
        (uint8 lo, uint8 hi) = aDec < bDec ? (aDec, bDec) : (bDec, aDec);
        price = Math.mulDiv(a, b, 10 ** uint256(lo));
        decimals = hi;
    }

    function _rescale(uint256 value, uint8 fromDec, uint8 toDec) internal pure returns (uint256) {
        if (fromDec == toDec) return value;
        if (fromDec < toDec) return value * (10 ** uint256(toDec - fromDec));
        return value / (10 ** uint256(fromDec - toDec));
    }
}
