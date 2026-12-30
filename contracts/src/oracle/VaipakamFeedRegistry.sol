// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {TestnetChains} from "../compliance/TestnetChains.sol";
import {IFeedRegistryPairBase} from "../interfaces/IFeedRegistryPairBase.sol";
import {LibChangeLapse} from "../libraries/LibChangeLapse.sol";
import {LibSafeRead} from "./LibSafeRead.sol";

/**
 * @title  VaipakamFeedRegistry
 * @notice Vaipakam's own record of which official Chainlink price feed prices
 *         which token on this chain (#2880). It answers the one call the
 *         Diamond's oracle makes of a Chainlink Feed Registry,
 *         `getFeed(base, quote)`, so the oracle prices through it unchanged.
 *
 * @dev    Why it exists: Chainlink runs its Feed Registry on Ethereum mainnet
 *         only. On every other chain the oracle had no way to find an asset's
 *         feed, so every asset except WETH was unpriced, and so illiquid. This
 *         contract is set as the Diamond's registry on every chain, Ethereum
 *         included, so there is one shape everywhere.
 *
 *         1. **What it can prove, it checks.** Every entry is checked when a
 *            change is proposed and again when it takes effect: the token is
 *            a contract answering `decimals()`; the feed answers `decimals()`
 *            with the declared value and `description()` with the declared
 *            pair name, whose quote is the symbol registered for the quote
 *            denomination (so an ETH-quoted feed cannot be filed as a USD
 *            price); and the feed's latest answer is positive and no older
 *            than its declared heartbeat plus {LIVENESS_GRACE}. What it
 *            cannot prove is which token a pair name means (native USDC or
 *            bridged USDbC both trade near one dollar), that a feed is
 *            Chainlink's own, or Chainlink's risk class for it: a contract
 *            can answer every probe, and the class is the proposer's word.
 *            A feed's origin is not checked on chain.
 *            Those are decided off-chain, from the reviewed bindings file
 *            and Chainlink's directory, and every change carries the SHA-256
 *            and date of the directory file it was checked against. On chain
 *            the wait, the veto and the stop of a proposer stand behind them.
 *
 *         2. **Every change waits a delay the guardian can veto.** A proposer
 *            (the feed service's key) or the owner proposes a batch of
 *            changes; nothing takes effect until `delay` has passed (fixed
 *            per proposal when it is made), and it can be applied for 14 days
 *            from then ({LibChangeLapse}). Meanwhile the guardian (the
 *            Pauser Safe, whose powers are all stop-only) or the owner may
 *            veto it. The guardian's address is never a proposer, so no
 *            appointed key both proposes a change and holds its veto. The
 *            guardian or the owner may also switch a proposer off at once
 *            ({stopProposer}), which voids every proposal it has waiting;
 *            only the owner appoints one. A proposer has at most
 *            {MAX_WAITING} proposals waiting, so what must be read within one
 *            wait stays small.
 *            Removals wait too:
 *            unpricing a collateral asset stops the health-factor reads of
 *            its open loans, which is worse than a stale price, so there is
 *            no instant removal. A Chainlink deprecation is handled as a
 *            replace onto the successor feed, proposed before the shutdown.
 *            On a production chain the delay is 7 to 14 days, 7 by default:
 *            the price guard reads its feeds here, so a feed change waits
 *            as long as a guard setting and a vault code change;
 *            a testnet may set 0 so its mock rig registers in one batch.
 *
 *         3. **The proposer's scope is the routine feeds only.** Chainlink
 *            sorts feeds by risk: low, medium, high, new and custom. A
 *            proposer may propose low and medium feeds only. A high, new or
 *            custom feed, or a rate feed, enters only on the owner's own
 *            proposal, under the same delay and veto. A token with one such
 *            entry, in any quote, is the owner's alone from then on: a
 *            proposer may neither touch that entry nor add another for the
 *            token, since the price guard may read the other one first. A
 *            proposer's replacement also keeps the pair name, which keys the
 *            guard's second sources; a new name is the owner's.
 *
 *         4. **A proposal applies to the state it was made against, or not at
 *            all.** Each change names the feed it expects to replace (zero
 *            for a new pair), and a proposal is refused once any of its
 *            pairs was changed after it was made ({changedAtEpoch}), whatever
 *            that change was, so an older proposal never undoes a newer one.
 *            A proposal
 *            executes only under the authority it was made under: its
 *            proposer must still hold the same role (owner or proposer),
 *            and must never have lost it since. Stopping a proposer, or
 *            ownership leaving an account, voids that account's pending
 *            proposals for good; reappointing it does not revive them.
 *
 *         5. **Everything is stated.** Every proposal emits its full change
 *            list; every veto, withdrawal and execution, and every entry it
 *            writes, emits its own event. The live entries can be enumerated
 *            from state (`entriesPage`), with the directory file each was
 *            last checked against.
 */
contract VaipakamFeedRegistry is Ownable2Step, IFeedRegistryPairBase {
    using EnumerableSet for EnumerableSet.Bytes32Set;

    /// @notice Chainlink's own risk categories, as its directory publishes
    ///         them. Proposers may propose {Low} and {Medium} only.
    enum Category {
        Low,
        Medium,
        High,
        New,
        Custom
    }

    /// @notice What an entry prices (#3683). A {Price} entry is a token's
    ///         price in a quote denomination and is the only kind {getFeed}
    ///         returns. A {Rate} entry is a token's exchange rate into its
    ///         underlying token (`quote` is that token), read only through
    ///         {getRateFeed}, so a rate can never be read as a price or the
    ///         reverse. Only the owner may propose, replace or remove a rate
    ///         entry.
    enum EntryKind {
        Price,
        Rate
    }

    /// @notice A registered feed for one (token, quote denomination).
    struct Entry {
        /// @dev The Chainlink feed proxy.
        address feed;
        /// @dev The feed's `decimals()`, checked when written.
        uint8 feedDecimals;
        /// @dev Chainlink's risk category for the feed.
        Category category;
        /// @dev The feed's maximum update interval, seconds, as published.
        uint32 heartbeat;
        /// @dev Date of the directory file the entry was checked against,
        ///      `YYYYMMDD`.
        uint32 directoryDate;
        /// @dev Block time the entry was written.
        uint64 updatedAt;
        /// @dev The registry {epoch} the entry was written in (#3437).
        uint64 sinceEpoch;
        /// @dev SHA-256 of that directory file.
        bytes32 directorySha256;
        /// @dev The feed's `description()`, e.g. "LINK / USD".
        string pair;
    }

    /// @notice One change a proposal makes. `feed == address(0)` removes the
    ///         pair; `expectedFeed` is the feed the change replaces, zero for
    ///         a pair not yet registered.
    struct Change {
        address base;
        address quote;
        EntryKind kind;
        address expectedFeed;
        address feed;
        uint8 feedDecimals;
        Category category;
        uint32 heartbeat;
        string pair;
    }

    /// @notice A proposal's lifecycle. Only {Pending} may execute. {Lapsed} and
    ///         {Void} are never stored: {proposals} answers {Lapsed} for a
    ///         pending proposal nobody applied within
    ///         {LibChangeLapse.LIFETIME} of its wait, and {Void} for one whose
    ///         proposer lost, at any time since, the authority it was made
    ///         under.
    enum State {
        None,
        Pending,
        Executed,
        Vetoed,
        Withdrawn,
        Lapsed,
        Void
    }

    /// @notice A proposed batch of changes.
    struct Proposal {
        /// @dev keccak256 of the ABI-encoded change list; the executor passes
        ///      the list again and it must match.
        bytes32 changesHash;
        bytes32 directorySha256;
        uint32 directoryDate;
        uint64 executableAt;
        address proposer;
        State state;
        /// @dev Whether the proposer proposed as the owner; the change
        ///      scope it was checked under, and the role it must still hold.
        bool byOwner;
        /// @dev The proposer's {authGeneration} when it proposed.
        uint64 generation;
        /// @dev The registry's {epoch} when it was made: a pair changed in a
        ///      later epoch refuses it.
        uint64 madeAtEpoch;
    }

    /// @notice Chainlink's `Denominations` sentinels, the quote keys the
    ///         Diamond's oracle passes to {getFeed}. Fixed here so the Diamond
    ///         reads its denominators from the registry it prices through
    ///         (`ConfigureOracle`), and the two can never key differently.
    address public constant USD = 0x0000000000000000000000000000000000000348;
    address public constant ETH = 0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE;

    /// @notice Bounds on the delay of a production chain.
    uint64 public constant MIN_DELAY = 7 days;
    uint64 public constant MAX_DELAY = 14 days;
    uint64 public constant DEFAULT_DELAY = 7 days;
    /// @notice The most changes one proposal may carry, so a batch's
    ///         execution stays inside one block's gas.
    uint256 public constant MAX_CHANGES = 64;
    /// @notice The longest base symbol a price pair's name may carry, in
    ///         bytes: the second sources are asked by it, and it is kept in
    ///         one word.
    uint256 public constant MAX_BASE_SYMBOL = 31;
    /// @notice The most proposals one proposer may have waiting. The owner is
    ///         not counted.
    uint256 public constant MAX_WAITING = 4;
    /// @notice The most decimals a feed or token may report.
    uint8 public constant MAX_DECIMALS = 36;
    /// @notice The longest heartbeat an entry may state.
    uint32 public constant MAX_HEARTBEAT = 24 hours;
    /// @dev Gas each probe of a token or feed may spend.
    uint256 internal constant PROBE_GAS = 100_000;
    /// @notice How late a feed's round may be, past its heartbeat, and the
    ///         feed still count as live. The probe asks whether the feed is
    ///         alive, not whether its price is fresh enough to use (the
    ///         OracleFacet's own staleness rule decides that): a heartbeat is
    ///         when the next round is triggered, and the round lands some
    ///         time after, so a 27-second Polygon feed is routinely a few
    ///         seconds past it. Without a grace such a change would fail or
    ///         pass by chance on the block it landed in. A feed that has
    ///         stopped is late by far more than this.
    uint256 public constant LIVENESS_GRACE = 1 hours;

    /// @notice Whether this chain may set a delay below {MIN_DELAY}.
    bool public immutable testnet;

    /// @notice Delay applied to proposals made from now on.
    uint64 public delay;

    /// @notice The guardian (the Pauser Safe): may veto any pending
    ///         proposal.
    address public guardian;

    /// @notice Accounts allowed to propose low- and medium-risk changes.
    mapping(address account => bool enabled) public isProposer;

    /// @notice How many times each account has lost proposing authority
    ///         (removed as a proposer, or ownership moved away from it). A
    ///         pending proposal executes only while its proposer's count is
    ///         the one it was made under, so a lapse voids it permanently.
    mapping(address account => uint64 generation) public authGeneration;

    /// @notice The symbol a feed's pair name must end with for each quote
    ///         denomination, e.g. Chainlink's USD sentinel `0x…0348` → "USD".
    ///         A quote with no symbol registered cannot be used.
    mapping(address quote => string symbol) public quoteSymbol;

    /// @dev Proposals by id, from 1; read through {proposals}.
    mapping(uint256 id => Proposal) private _proposals;

    /// @dev What each proposer proposed and may still have waiting, at most
    ///      {MAX_WAITING}. {propose} drops the ones that no longer wait, so no
    ///      count is kept that a void or lapsed proposal could hold up; read
    ///      through {waitingProposals}.
    mapping(address proposer => uint256[] ids) private _waitingOf;

    /// @notice The number of proposals made.
    uint256 public proposalCount;

    /// @notice An earlier binding of a pair, kept so a read can be made as
    ///         of an older epoch (#3437). It held from `sinceEpoch` up to,
    ///         not including, `untilEpoch`.
    struct Past {
        uint64 sinceEpoch;
        uint64 untilEpoch;
        address feed;
        /// @dev The base symbol of its pair name, as {pairBase} reads it.
        bytes32 baseSymbol;
    }

    /// @notice The registry's config epoch (#3437): 1 at deployment, raised
    ///         by one for every executed proposal. A price read can be made
    ///         as of any epoch from 1 to this one, and answers with the
    ///         bindings that epoch had.
    uint64 public epoch;

    /// @notice How many entries of the token, prices and rates in any quote,
    ///         only the owner may set. While there is one, a proposer may
    ///         change nothing about the token.
    mapping(address base => uint256 count) public ownerOnlyEntries;

    mapping(bytes32 key => Entry) private _entries;
    mapping(bytes32 key => address[2]) private _pairOf;
    mapping(bytes32 key => EntryKind) private _kindOf;
    mapping(bytes32 key => Past[]) private _history;
    EnumerableSet.Bytes32Set private _keys;

    /// @dev The epochs at which each price pair's entry was removed, in
    ///      order (PRC-542: when a source left).
    mapping(bytes32 key => uint64[]) private _removedAt;

    /// @notice The most removals {departedSince} examines in one call. Past
    ///         it, with no departure found, the answer is `(true, 0)`: not
    ///         known.
    uint256 public constant MAX_DEPARTURE_CHECKS = 8;

    /// @custom:event-category informational/admin
    event ProposerSet(address indexed account, bool enabled);
    /// @notice `account` was switched off as a proposer by `by`, the guardian
    ///         or the owner ({stopProposer}).
    /// @custom:event-category informational/admin
    event ProposerStopped(address indexed account, address indexed by);
    /// @notice `account` lost proposing authority; its proposals made before
    ///         now can no longer execute.
    /// @custom:event-category informational/admin
    event AuthorityLapsed(address indexed account, uint64 generation);
    /// @custom:event-category informational/admin
    event GuardianSet(address indexed guardian);
    /// @custom:event-category informational/admin
    event DelaySet(uint64 delay);
    /// @custom:event-category informational/admin
    event QuoteSymbolSet(address indexed quote, string symbol);
    /// @notice A batch was proposed. `changes` is the full list it will apply.
    /// @custom:event-category informational/config
    event ChangesProposed(
        uint256 indexed id,
        address indexed proposer,
        uint64 executableAt,
        bytes32 directorySha256,
        uint32 directoryDate,
        Change[] changes
    );
    /// @custom:event-category informational/config
    event ProposalVetoed(uint256 indexed id, address indexed by);
    /// @custom:event-category informational/config
    event ProposalWithdrawn(uint256 indexed id);
    /// @custom:event-category informational/config
    event ProposalExecuted(uint256 indexed id, address indexed by);
    /// @notice Proposal `id` executed as epoch `epoch` (#3437).
    /// @custom:event-category informational/config
    event EpochAdvanced(uint64 indexed epoch, uint256 indexed id);
    /// @notice An entry was written (or, with `feed == address(0)`, removed)
    ///         by proposal `id`.
    /// @custom:event-category informational/config
    event FeedSet(
        address indexed base,
        address indexed quote,
        EntryKind kind,
        address previousFeed,
        address feed,
        string pair,
        Category category,
        uint256 indexed id
    );

    error ZeroAddress();
    error NotProposer(address caller);
    error NotGuardianOrOwner(address caller);
    error DelayOutOfRange(uint64 delay, uint64 min, uint64 max);
    error NoChanges();
    error TooManyChanges(uint256 count, uint256 max);
    error CategoryNeedsOwner(uint256 index, Category category);
    error QuoteNotRegistered(uint256 index, address quote);
    error TokenNotReadable(uint256 index, address base);
    error FeedDecimalsMismatch(uint256 index, address feed, uint8 declared);
    error FeedDescriptionMismatch(uint256 index, address feed);
    error PairQuoteMismatch(uint256 index, string pair, string quoteSymbol);
    error FeedNotLive(uint256 index, address feed);
    /// @notice The pair's base symbol is longer than {MAX_BASE_SYMBOL} bytes.
    error BaseSymbolTooLong(uint256 index, string pair);
    /// @notice An entry's heartbeat is nil or longer than {MAX_HEARTBEAT}.
    error HeartbeatInvalid(uint256 index, uint32 heartbeat);
    error DuplicatePair(uint256 index);
    error ExpectedFeedMismatch(uint256 index, address expected, address actual);
    error NothingToRemove(uint256 index);
    error ProposalNotPending(uint256 id, State state);
    error ProposalNotReady(uint256 id, uint64 executableAt);
    error ChangesMismatch(uint256 id);
    error ChangedSinceProposed(uint256 index, uint64 madeAtEpoch, uint64 changedAtEpoch);
    error ProposerRemoved(uint256 id, address proposer);
    error NotProposalsProposer(uint256 id, address caller);
    error RenounceDisabled();
    error RateNeedsOwner(uint256 index);
    /// @notice The token has an entry only the owner may set, so every change
    ///         of the token is the owner's.
    error TokenNeedsOwner(uint256 index, address base);
    /// @notice A proposer's replacement names another pair than the entry's.
    error PairNameNeedsOwner(uint256 index);
    /// @notice A production chain's proposal names the directory file it was
    ///         checked against, by its hash and its date.
    error DirectoryNotNamed();
    /// @notice The symbol of a quote every price is read in can't change.
    error QuoteSymbolFixed(address quote);
    error UnknownEpoch(uint64 requested, uint64 current);
    /// @notice The owner's right to propose can't be switched off.
    error OwnerNotStoppable(address account);
    /// @notice `proposer` already has the most proposals waiting.
    error TooManyWaiting(address proposer, uint256 max);
    /// @notice `account` would be both the guardian and a proposer.
    error GuardianCannotPropose(address account);

    /// @param owner_    The chain's admin (later the Timelock).
    /// @param guardian_ The Pauser Safe: its veto is a stop-only power, the
    ///                  same class as the pause it already holds.
    constructor(address owner_, address guardian_) Ownable(owner_) {
        if (guardian_ == address(0)) revert ZeroAddress();
        testnet = TestnetChains.isTestnet(block.chainid);
        guardian = guardian_;
        delay = DEFAULT_DELAY;
        epoch = 1;
        quoteSymbol[USD] = "USD";
        quoteSymbol[ETH] = "ETH";
        emit GuardianSet(guardian_);
        emit DelaySet(DEFAULT_DELAY);
        emit QuoteSymbolSet(USD, "USD");
        emit QuoteSymbolSet(ETH, "ETH");
    }

    // ─── The Diamond's read ────────────────────────────────────────────

    /// @notice The feed registered for (`base`, `quote`), or `address(0)`
    ///         when none is. Matches the call shape of Chainlink's Feed
    ///         Registry, whose return type is an aggregator address.
    function getFeed(address base, address quote) external view returns (address) {
        return _entries[_key(base, quote, EntryKind.Price)].feed;
    }

    /// @notice The price feed (`base`, `quote`) had at registry epoch `at`,
    ///         or `address(0)` when it had none (#3437). Reverts
    ///         {UnknownEpoch} for an epoch that does not exist yet, or 0.
    function getFeedAt(address base, address quote, uint64 at) external view returns (address feed) {
        (feed,) = _at(_key(base, quote, EntryKind.Price), at);
    }

    /// @notice The rate feed registered for `token` into `underlying`
    ///         (#3683), or `address(0)` when none is.
    function getRateFeed(address token, address underlying) external view returns (address) {
        return _entries[_key(token, underlying, EntryKind.Rate)].feed;
    }

    /// @notice The rate feed for `token` into `underlying` at registry epoch
    ///         `at`, or `address(0)` when it had none.
    function getRateFeedAt(address token, address underlying, uint64 at) external view returns (address feed) {
        (feed,) = _at(_key(token, underlying, EntryKind.Rate), at);
    }

    // ─── Reads ─────────────────────────────────────────────────────────

    /// @notice The full entry for (`base`, `quote`); `feed` is zero when none.
    function entry(address base, address quote) external view returns (Entry memory) {
        return _entries[_key(base, quote, EntryKind.Price)];
    }

    /// @notice The full rate entry for `token` into `underlying`; `feed` is
    ///         zero when none.
    function rateEntry(address token, address underlying) external view returns (Entry memory) {
        return _entries[_key(token, underlying, EntryKind.Rate)];
    }

    /// @notice How many earlier bindings of the pair are kept.
    function historyLength(address base, address quote, EntryKind kind) external view returns (uint256) {
        return _history[_key(base, quote, kind)].length;
    }

    /// @notice One earlier binding of the pair, oldest first.
    function historyAt(address base, address quote, EntryKind kind, uint256 index)
        external
        view
        returns (Past memory)
    {
        return _history[_key(base, quote, kind)][index];
    }

    /// @inheritdoc IFeedRegistryPairBase
    /// @dev The Diamond keys its secondary price sources (Tellor, API3, DIA)
    ///      on this, never on the token's own `symbol()` (#2745). The pair
    ///      name was checked against the feed's `description()` when the
    ///      entry was registered, behind the same delay and veto as the feed
    ///      itself, so a token cannot point its own cross-check at another
    ///      asset by changing its symbol. The symbol is the text before the
    ///      pair's last " / " separator.
    function pairBase(address base, address quote) external view returns (bytes32 symbol) {
        Entry storage e = _entries[_key(base, quote, EntryKind.Price)];
        if (e.feed == address(0)) return bytes32(0);
        return _baseSymbol(e.pair);
    }

    /// @notice Whether `base` was left with no price entry for any of
    ///         `quotes` at the end of some epoch after `fromEpoch` (PRC-542):
    ///         the caller names the quotes its price route reads, so an entry
    ///         it does not read keeps nothing alive, and a change of source
    ///         that leaves one of them bound is not a departure.
    /// @dev    Each removal of one of the pairs after `fromEpoch` is a
    ///         candidate; it is a departure when every pair is unbound as of
    ///         its epoch. At most {MAX_DEPARTURE_CHECKS} removals are
    ///         examined; past that the answer is the departure found so
    ///         far, else `true` with `at` zero: not known.
    /// @return departed Whether such an epoch exists.
    /// @return at       The latest such epoch found, or zero.
    function departedSince(address base, address[] calldata quotes, uint64 fromEpoch)
        external
        view
        returns (bool departed, uint64 at)
    {
        uint256 checks;
        for (uint256 i; i < quotes.length; ++i) {
            uint64[] storage r = _removedAt[_key(base, quotes[i], EntryKind.Price)];
            for (uint256 j = r.length; j > 0; --j) {
                uint64 e = r[j - 1];
                if (e <= fromEpoch) break;
                // A departure already found stands. Without one the question
                // is unanswered, never a departure: no epoch is named.
                if (++checks > MAX_DEPARTURE_CHECKS) return (true, at);
                if (e > at && _noneBound(base, quotes, e)) {
                    departed = true;
                    at = e;
                }
            }
        }
    }

    /// @notice {pairBase} as of registry epoch `at` (#3437).
    function pairBaseAt(address base, address quote, uint64 at) external view returns (bytes32 symbol) {
        (, symbol) = _at(_key(base, quote, EntryKind.Price), at);
    }

    /// @notice How many pairs are registered.
    function entryCount() external view returns (uint256) {
        return _keys.length();
    }

    /// @notice A page of the registered pairs and their entries, in no
    ///         particular order, stable between writes.
    function entriesPage(uint256 offset, uint256 limit)
        external
        view
        returns (address[] memory bases, address[] memory quotes, EntryKind[] memory kinds, Entry[] memory entries)
    {
        uint256 n = _keys.length();
        uint256 end = offset >= n ? offset : (n - offset < limit ? n : offset + limit);
        uint256 len = end - offset;
        bases = new address[](len);
        quotes = new address[](len);
        kinds = new EntryKind[](len);
        entries = new Entry[](len);
        for (uint256 i; i < len; ++i) {
            bytes32 k = _keys.at(offset + i);
            bases[i] = _pairOf[k][0];
            quotes[i] = _pairOf[k][1];
            kinds[i] = _kindOf[k];
            entries[i] = _entries[k];
        }
    }

    // ─── Owner ─────────────────────────────────────────────────────────

    /// @notice Appoint or remove a proposer. The guardian's address is refused:
    ///         the key that may veto a change is never one appointed to
    ///         propose it.
    function setProposer(address account, bool enabled) external onlyOwner {
        if (account == address(0)) revert ZeroAddress();
        if (enabled && account == guardian) revert GuardianCannotPropose(account);
        if (isProposer[account] && !enabled) _lapse(account);
        isProposer[account] = enabled;
        emit ProposerSet(account, enabled);
    }

    /// @notice Switch a proposer off at once: it may propose nothing more, and
    ///         every proposal it has waiting is void for good. Guardian or
    ///         owner: whoever may veto what a key proposes may stop the key.
    ///         Only the owner appoints it again ({setProposer}), and that
    ///         revives nothing. It never reaches the owner, whose own
    ///         proposals are vetoed one by one.
    function stopProposer(address account) external onlyGuardianOrOwner {
        if (account == owner()) revert OwnerNotStoppable(account);
        if (!isProposer[account]) revert NotProposer(account);
        _lapse(account);
        isProposer[account] = false;
        emit ProposerSet(account, false);
        emit ProposerStopped(account, msg.sender);
    }

    /// @notice Name the guardian. An enabled proposer is refused; remove it as
    ///         a proposer first, which voids its waiting proposals.
    function setGuardian(address guardian_) external onlyOwner {
        if (guardian_ == address(0)) revert ZeroAddress();
        if (isProposer[guardian_]) revert GuardianCannotPropose(guardian_);
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    /// @notice Set the delay for proposals made from now on. A pending
    ///         proposal keeps the delay it was made under.
    function setDelay(uint64 delay_) external onlyOwner {
        uint64 min = testnet ? 0 : MIN_DELAY;
        if (delay_ < min || delay_ > MAX_DELAY) revert DelayOutOfRange(delay_, min, MAX_DELAY);
        delay = delay_;
        emit DelaySet(delay_);
    }

    /// @notice Register the symbol a quote denomination's pair names end
    ///         with (e.g. a numeraire other than USD on an industrial fork).
    ///         An empty symbol unregisters the quote for new changes;
    ///         existing entries stay until removed by proposal. {USD} and
    ///         {ETH} keep the symbols they were deployed with.
    function setQuoteSymbol(address quote, string calldata symbol) external onlyOwner {
        if (quote == address(0)) revert ZeroAddress();
        if (quote == USD || quote == ETH) revert QuoteSymbolFixed(quote);
        quoteSymbol[quote] = symbol;
        emit QuoteSymbolSet(quote, symbol);
    }

    /// @dev The owner is the admin and later the Timelock; renouncing would
    ///      freeze the registry with no way to replace a deprecated feed.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    /// @dev Ownership leaving an account voids the proposals it made as the
    ///      owner, even if ownership later returns to it.
    function _transferOwnership(address newOwner) internal override {
        address previous = owner();
        if (previous != address(0) && previous != newOwner) _lapse(previous);
        super._transferOwnership(newOwner);
    }

    // ─── Proposals ─────────────────────────────────────────────────────

    /// @notice Propose a batch of changes, checked now and again when it
    ///         executes.
    /// @param changes         The changes, each naming the feed it replaces.
    /// @param directorySha256 SHA-256 of the Chainlink directory file the
    ///                        batch was checked against.
    /// @param directoryDate   That file's date, `YYYYMMDD`. Both are required
    ///                        on a production chain; a testnet's mock feeds
    ///                        are in no directory.
    /// @return id The proposal id.
    function propose(Change[] calldata changes, bytes32 directorySha256, uint32 directoryDate)
        external
        returns (uint256 id)
    {
        bool byOwner = msg.sender == owner();
        if (!byOwner && !isProposer[msg.sender]) revert NotProposer(msg.sender);
        if (!testnet && (directorySha256 == bytes32(0) || directoryDate == 0)) revert DirectoryNotNamed();
        _checkChanges(changes, byOwner);
        id = ++proposalCount;
        if (!byOwner) _takeWaitingPlace(id);
        uint64 executableAt = uint64(block.timestamp) + delay;
        _proposals[id] = Proposal({
            changesHash: keccak256(abi.encode(changes)),
            directorySha256: directorySha256,
            directoryDate: directoryDate,
            executableAt: executableAt,
            proposer: msg.sender,
            state: State.Pending,
            byOwner: byOwner,
            generation: authGeneration[msg.sender],
            madeAtEpoch: epoch
        });
        emit ChangesProposed(id, msg.sender, executableAt, directorySha256, directoryDate, changes);
    }

    /// @notice Veto a pending proposal. Guardian or owner.
    function veto(uint256 id) external onlyGuardianOrOwner {
        Proposal storage p = _pending(id);
        p.state = State.Vetoed;
        emit ProposalVetoed(id, msg.sender);
    }

    /// @notice Veto every proposal of a list that is pending. One that is not
    ///         (withdrawn or applied meanwhile, or unknown) is passed over, so
    ///         nobody can hold up the veto of the others.
    function vetoMany(uint256[] calldata ids) external onlyGuardianOrOwner {
        for (uint256 i; i < ids.length; ++i) {
            Proposal storage p = _proposals[ids[i]];
            if (p.state != State.Pending) continue;
            p.state = State.Vetoed;
            emit ProposalVetoed(ids[i], msg.sender);
        }
    }

    /// @notice Withdraw one of the caller's own pending proposals.
    function withdraw(uint256 id) external {
        Proposal storage p = _pending(id);
        if (p.proposer != msg.sender) revert NotProposalsProposer(id, msg.sender);
        p.state = State.Withdrawn;
        emit ProposalWithdrawn(id);
    }

    /// @notice A proposal by id, from 1; all zero for one that does not exist.
    ///         A pending one that can no longer be applied reads as
    ///         {State.Void} when its proposer lost its authority, and as
    ///         {State.Lapsed} when its time passed.
    function proposals(uint256 id)
        external
        view
        returns (
            bytes32 changesHash,
            bytes32 directorySha256,
            uint32 directoryDate,
            uint64 executableAt,
            address proposer,
            State state,
            bool byOwner,
            uint64 generation,
            uint64 madeAtEpoch
        )
    {
        Proposal storage p = _proposals[id];
        state = _stateOf(p);
        return (
            p.changesHash,
            p.directorySha256,
            p.directoryDate,
            p.executableAt,
            p.proposer,
            state,
            p.byOwner,
            p.generation,
            p.madeAtEpoch
        );
    }

    /// @notice The last moment proposal `id` can be applied: fixed when it is
    ///         made, whatever becomes of the delay, and still answered once it
    ///         has passed. 0 for one that never was, or is no longer open to
    ///         anyone: applied, vetoed, withdrawn or void.
    function lapsesAt(uint256 id) external view returns (uint256) {
        Proposal storage p = _proposals[id];
        State state = _stateOf(p);
        return state == State.Pending || state == State.Lapsed ? LibChangeLapse.lapsesAt(p.executableAt) : 0;
    }

    /// @notice The proposals `proposer` has waiting, made as a proposer; the
    ///         owner's are not listed. At most {MAX_WAITING}.
    function waitingProposals(address proposer) external view returns (uint256[] memory ids) {
        uint256[] storage all = _waitingOf[proposer];
        ids = new uint256[](all.length);
        uint256 n;
        for (uint256 i; i < all.length; ++i) {
            if (_stateOf(_proposals[all[i]]) == State.Pending) ids[n++] = all[i];
        }
        assembly ("memory-safe") {
            mstore(ids, n)
        }
    }

    /// @notice The {epoch} in which the pair's entry was last written or
    ///         removed; 0 when it never was. A proposal made before that epoch
    ///         no longer applies to the pair.
    function changedAtEpoch(address base, address quote, EntryKind kind) external view returns (uint64) {
        return _changedAt(_key(base, quote, kind));
    }

    /// @notice Apply a pending proposal whose delay has passed, within
    ///         {LibChangeLapse.LIFETIME} of that moment. Anyone may
    ///         call: the content is fixed by the proposal and re-checked here.
    /// @param changes The proposal's change list, exactly as proposed.
    function execute(uint256 id, Change[] calldata changes) external {
        Proposal storage p = _pending(id);
        if (block.timestamp < p.executableAt) revert ProposalNotReady(id, p.executableAt);
        LibChangeLapse.requireOpen(p.executableAt);
        if (keccak256(abi.encode(changes)) != p.changesHash) revert ChangesMismatch(id);
        if (!_authorityHeld(p)) revert ProposerRemoved(id, p.proposer);
        _checkChanges(changes, p.byOwner);
        p.state = State.Executed;
        uint64 madeAt = p.madeAtEpoch;
        for (uint256 i; i < changes.length; ++i) {
            uint64 changedAt = _changedAt(_key(changes[i].base, changes[i].quote, changes[i].kind));
            if (changedAt > madeAt) revert ChangedSinceProposed(i, madeAt, changedAt);
        }
        uint64 e = ++epoch;
        for (uint256 i; i < changes.length; ++i) {
            _apply(changes[i], p.directorySha256, p.directoryDate, i, id, e);
        }
        emit ProposalExecuted(id, msg.sender);
        emit EpochAdvanced(e, id);
    }

    // ─── Internals ─────────────────────────────────────────────────────

    modifier onlyGuardianOrOwner() {
        if (msg.sender != guardian && msg.sender != owner()) revert NotGuardianOrOwner(msg.sender);
        _;
    }

    /// @dev Whether the proposer holds the role it proposed under, and has
    ///      held it ever since.
    function _authorityHeld(Proposal storage p) private view returns (bool) {
        address proposer = p.proposer;
        bool holds = p.byOwner ? proposer == owner() : isProposer[proposer];
        return holds && p.generation == authGeneration[proposer];
    }

    /// @dev A proposal's state as it stands: the stored one, or why a pending
    ///      one can no longer be applied.
    function _stateOf(Proposal storage p) private view returns (State state) {
        state = p.state;
        if (state != State.Pending) return state;
        if (!_authorityHeld(p)) return State.Void;
        if (LibChangeLapse.lapsed(p.executableAt)) return State.Lapsed;
    }

    /// @dev Record the caller's new proposal among those it has waiting, after
    ///      dropping the ones that no longer wait.
    function _takeWaitingPlace(uint256 id) private {
        uint256[] storage ids = _waitingOf[msg.sender];
        uint256 i;
        while (i < ids.length) {
            if (_stateOf(_proposals[ids[i]]) == State.Pending) {
                ++i;
            } else {
                ids[i] = ids[ids.length - 1];
                ids.pop();
            }
        }
        if (ids.length >= MAX_WAITING) revert TooManyWaiting(msg.sender, MAX_WAITING);
        ids.push(id);
    }

    function _lapse(address account) private {
        uint64 g = ++authGeneration[account];
        emit AuthorityLapsed(account, g);
    }

    function _pending(uint256 id) private view returns (Proposal storage p) {
        p = _proposals[id];
        if (p.state != State.Pending) revert ProposalNotPending(id, p.state);
    }

    /// @dev See {changedAtEpoch}. A live entry carries its own mark; without
    ///      one the last removal is the latest change.
    function _changedAt(bytes32 k) private view returns (uint64) {
        uint64 since = _entries[k].sinceEpoch;
        if (since != 0) return since;
        uint64[] storage r = _removedAt[k];
        return r.length == 0 ? 0 : r[r.length - 1];
    }

    function _key(address base, address quote, EntryKind kind) private pure returns (bytes32) {
        return keccak256(abi.encode(base, quote, kind));
    }

    /// @dev Whether none of (`base`, `quotes[i]`) had a price feed at `at`.
    function _noneBound(address base, address[] calldata quotes, uint64 at) private view returns (bool) {
        for (uint256 i; i < quotes.length; ++i) {
            if (_feedAt(_key(base, quotes[i], EntryKind.Price), at) != address(0)) return false;
        }
        return true;
    }

    /// @dev {_at}'s feed alone, without decoding the pair's name.
    function _feedAt(bytes32 k, uint64 at) private view returns (address) {
        Entry storage e = _entries[k];
        if (e.feed != address(0) && at >= e.sinceEpoch) return e.feed;
        Past[] storage h = _history[k];
        for (uint256 i = h.length; i > 0; --i) {
            Past storage past = h[i - 1];
            if (at >= past.untilEpoch) return address(0);
            if (at >= past.sinceEpoch) return past.feed;
        }
        return address(0);
    }

    /// @dev The binding of key `k` at epoch `at`: the live entry when it was
    ///      written at or before `at`, else the kept binding that covered
    ///      `at`, else none. History is in epoch order, so the walk is from
    ///      the newest back; a pair changes rarely, so it is short.
    function _at(bytes32 k, uint64 at) private view returns (address feed, bytes32 symbol) {
        uint64 current = epoch;
        if (at == 0 || at > current) revert UnknownEpoch(at, current);
        Entry storage e = _entries[k];
        if (e.feed != address(0) && at >= e.sinceEpoch) return (e.feed, _baseSymbol(e.pair));
        Past[] storage h = _history[k];
        for (uint256 i = h.length; i > 0; --i) {
            Past storage past = h[i - 1];
            // At or after this binding ended, and before any later one began.
            if (at >= past.untilEpoch) return (address(0), bytes32(0));
            if (at >= past.sinceEpoch) return (past.feed, past.baseSymbol);
        }
        return (address(0), bytes32(0));
    }

    /// @dev The text before a pair name's last " / ", left-aligned in one
    ///      word; zero when there is none or it is longer than {MAX_BASE_SYMBOL}.
    function _baseSymbol(string memory pair) private pure returns (bytes32 symbol) {
        bytes memory p = bytes(pair);
        uint256 end = p.length;
        while (end >= 3 && !(p[end - 3] == " " && p[end - 2] == "/" && p[end - 1] == " ")) --end;
        if (end < 4 || end - 3 > MAX_BASE_SYMBOL) return bytes32(0);
        for (uint256 i; i < end - 3; ++i) symbol |= bytes32(p[i]) >> (i * 8);
    }

    /// @dev Whether only the owner may set an entry of this kind and category.
    ///      The one rule for a change's own values and for the entries a token
    ///      already has ({ownerOnlyEntries}).
    function _ownerOnly(EntryKind kind, Category category) private pure returns (bool) {
        return kind == EntryKind.Rate || (category != Category.Low && category != Category.Medium);
    }

    /// @dev What a proposer may not do: write an entry above its scope, touch a
    ///      token that has one, or replace an entry under another pair name.
    function _checkProposerScope(Change calldata c, uint256 i) private view {
        if (c.kind == EntryKind.Rate) revert RateNeedsOwner(i);
        if (ownerOnlyEntries[c.base] != 0) revert TokenNeedsOwner(i, c.base);
        if (c.feed == address(0)) return;
        if (_ownerOnly(c.kind, c.category)) revert CategoryNeedsOwner(i, c.category);
        Entry storage e = _entries[_key(c.base, c.quote, c.kind)];
        if (e.feed != address(0) && keccak256(bytes(e.pair)) != keccak256(bytes(c.pair))) {
            revert PairNameNeedsOwner(i);
        }
    }

    /// @dev These checks run at proposal and again at execution, against the
    ///      entries as they are at each; the expected-feed check runs at
    ///      execution only ({_apply}), since a pending proposal may be
    ///      followed by another that changes the pair first.
    function _checkChanges(Change[] calldata changes, bool byOwner) private view {
        uint256 n = changes.length;
        if (n == 0) revert NoChanges();
        if (n > MAX_CHANGES) revert TooManyChanges(n, MAX_CHANGES);
        for (uint256 i; i < n; ++i) {
            Change calldata c = changes[i];
            if (c.base == address(0) || c.quote == address(0)) revert ZeroAddress();
            for (uint256 j; j < i; ++j) {
                if (changes[j].base == c.base && changes[j].quote == c.quote && changes[j].kind == c.kind) {
                    revert DuplicatePair(i);
                }
            }
            // A rate entry prices collateral by itself (#3683): the owner's
            // alone to add, replace or remove, whatever its category.
            bool rate = c.kind == EntryKind.Rate;
            if (!byOwner) _checkProposerScope(c, i);
            if (c.feed == address(0)) continue; // removal: nothing to probe
            if (rate) {
                // The quote is the underlying token, which must be readable;
                // a rate feed's name has no quote-denomination suffix.
                (bool underOk, uint8 underDec) = _readDecimals(c.quote);
                if (!underOk || underDec > MAX_DECIMALS) revert TokenNotReadable(i, c.quote);
            } else {
                string memory sym = quoteSymbol[c.quote];
                if (bytes(sym).length == 0) revert QuoteNotRegistered(i, c.quote);
                if (!_endsWithQuote(c.pair, sym)) revert PairQuoteMismatch(i, c.pair, sym);
                // The quote's symbol closes the name, so what precedes the
                // " / " is the base symbol the second sources are asked by.
                uint256 baseLen = bytes(c.pair).length - bytes(sym).length;
                if (baseLen > MAX_BASE_SYMBOL + 3) revert BaseSymbolTooLong(i, c.pair);
            }
            if (c.heartbeat == 0 || c.heartbeat > MAX_HEARTBEAT) revert HeartbeatInvalid(i, c.heartbeat);
            (bool tokOk, uint8 tokDec) = _readDecimals(c.base);
            if (!tokOk || tokDec > MAX_DECIMALS) revert TokenNotReadable(i, c.base);
            (bool decOk, uint8 feedDec) = _readDecimals(c.feed);
            if (!decOk || feedDec != c.feedDecimals || feedDec > MAX_DECIMALS) {
                revert FeedDecimalsMismatch(i, c.feed, c.feedDecimals);
            }
            if (!_descriptionIs(c.feed, c.pair)) revert FeedDescriptionMismatch(i, c.feed);
            if (!_liveWithin(c.feed, c.heartbeat)) revert FeedNotLive(i, c.feed);
        }
    }

    /// @dev Write one change, keeping the binding it ends and the count of the
    ///      token's owner-only entries.
    function _apply(
        Change calldata c,
        bytes32 dirHash,
        uint32 dirDate,
        uint256 i,
        uint256 id,
        uint64 newEpoch
    ) private {
        bytes32 k = _key(c.base, c.quote, c.kind);
        Entry storage e = _entries[k];
        address previous = e.feed;
        if (previous != c.expectedFeed) revert ExpectedFeedMismatch(i, c.expectedFeed, previous);
        if (previous != address(0)) {
            if (_ownerOnly(c.kind, e.category)) --ownerOnlyEntries[c.base];
            // Keep the binding this change ends, so a read as of an earlier
            // epoch still finds it (#3437).
            _history[k].push(
                Past({
                    sinceEpoch: e.sinceEpoch,
                    untilEpoch: newEpoch,
                    feed: previous,
                    baseSymbol: _baseSymbol(e.pair)
                })
            );
        }
        if (c.feed == address(0)) {
            if (previous == address(0)) revert NothingToRemove(i);
            delete _entries[k];
            delete _pairOf[k];
            delete _kindOf[k];
            _keys.remove(k);
            _removedAt[k].push(newEpoch);
            emit FeedSet(c.base, c.quote, c.kind, previous, address(0), "", Category.Low, id);
            return;
        }
        if (_ownerOnly(c.kind, c.category)) ++ownerOnlyEntries[c.base];
        e.feed = c.feed;
        e.feedDecimals = c.feedDecimals;
        e.category = c.category;
        e.heartbeat = c.heartbeat;
        e.directoryDate = dirDate;
        e.updatedAt = uint64(block.timestamp);
        e.sinceEpoch = newEpoch;
        e.directorySha256 = dirHash;
        e.pair = c.pair;
        if (_keys.add(k)) {
            _pairOf[k] = [c.base, c.quote];
            _kindOf[k] = c.kind;
        }
        emit FeedSet(c.base, c.quote, c.kind, previous, c.feed, c.pair, c.category, id);
    }

    /// @dev `pair` ends with " / " followed by exactly `sym`.
    function _endsWithQuote(string calldata pair, string memory sym) private pure returns (bool) {
        bytes calldata p = bytes(pair);
        bytes memory s = bytes(sym);
        uint256 tail = s.length + 3;
        if (p.length <= tail) return false;
        uint256 start = p.length - tail;
        if (p[start] != " " || p[start + 1] != "/" || p[start + 2] != " ") return false;
        for (uint256 i; i < s.length; ++i) {
            if (p[start + 3 + i] != s[i]) return false;
        }
        return true;
    }

    /// @dev `decimals()` answered with exactly one word that fits a uint8.
    function _readDecimals(address target) private view returns (bool ok, uint8 dec) {
        if (target.code.length == 0) return (false, 0);
        (bool success, uint256 v) =
            LibSafeRead.uintWord(target, abi.encodeWithSignature("decimals()"), PROBE_GAS, 8);
        if (!success) return (false, 0);
        // safe: `v` fits 8 bits, checked by the safe read.
        // forge-lint: disable-next-line(unsafe-typecast)
        return (true, uint8(v));
    }

    /// @dev `description()` answered with a well-formed string equal to
    ///      `pair`. The decode is bounds-checked by hand, so a malformed
    ///      reply reads as a mismatch instead of reverting the whole check.
    function _descriptionIs(address feed, string calldata pair) private view returns (bool) {
        // A well-formed reply holding `pair` is exactly its offset, its
        // length and its words; nothing past that length is copied.
        uint256 want = 64 + ((bytes(pair).length + 31) / 32) * 32;
        (bool success, uint256 size, bytes memory ret) =
            LibSafeRead.readUpTo(feed, abi.encodeWithSignature("description()"), PROBE_GAS, want);
        if (!success || size != want) return false;
        uint256 offset;
        uint256 len;
        assembly ("memory-safe") {
            offset := mload(add(ret, 32))
        }
        if (offset != 32) return false;
        assembly ("memory-safe") {
            len := mload(add(ret, 64))
        }
        if (len > ret.length - 64) return false;
        if (len != bytes(pair).length) return false;
        bytes32 got;
        assembly ("memory-safe") {
            got := keccak256(add(ret, 96), len)
        }
        return got == keccak256(bytes(pair));
    }

    /// @dev `latestRoundData()` answered with a positive answer updated no
    ///      later than now and no more than `heartbeat` + {LIVENESS_GRACE}
    ///      seconds ago.
    function _liveWithin(address feed, uint32 heartbeat) private view returns (bool) {
        (bool read, LibSafeRead.Round memory r) =
            LibSafeRead.round(feed, abi.encodeWithSignature("latestRoundData()"), PROBE_GAS);
        if (!read || !LibSafeRead.usable(r)) return false;
        return block.timestamp - r.updatedAt <= uint256(heartbeat) + LIVENESS_GRACE;
    }
}
