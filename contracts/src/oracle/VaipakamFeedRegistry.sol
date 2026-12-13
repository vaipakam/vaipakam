// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {TestnetChains} from "../compliance/TestnetChains.sol";
import {IFeedRegistryPairBase} from "../interfaces/IFeedRegistryPairBase.sol";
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
 *            cannot prove is which token a pair name means (native USDC or bridged USDbC both trade near
 *            one dollar). That binding is decided off-chain, from the
 *            reviewed bindings file, and every change carries the SHA-256 and
 *            date of the Chainlink directory file it was checked against.
 *
 *         2. **Every change waits a delay the guardian can veto.** A proposer
 *            (the feed service's key) or the owner proposes a batch of
 *            changes; nothing takes effect until `delay` has passed (fixed
 *            per proposal when it is made). Meanwhile the guardian (the
 *            Pauser Safe, whose powers are all stop-only) or the owner may
 *            veto it. Removals wait too:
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
 *            custom feed enters only on the owner's own proposal, under the
 *            same delay and veto, and only the owner may then replace or
 *            remove it.
 *
 *         4. **A proposal applies to the state it was made against, or not at
 *            all.** Each change names the feed it expects to replace (zero
 *            for a new pair), so a stale or conflicting proposal fails at
 *            execution instead of overwriting a newer entry. A proposal
 *            executes only under the authority it was made under: its
 *            proposer must still hold the same role (owner or proposer),
 *            and must never have lost it since. Removing a proposer, or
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

    /// @notice A proposal's lifecycle. Only {Pending} may execute.
    enum State {
        None,
        Pending,
        Executed,
        Vetoed,
        Withdrawn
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
    /// @notice The most decimals a feed or token may report.
    uint8 public constant MAX_DECIMALS = 36;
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

    /// @notice Proposals by id, from 1.
    mapping(uint256 id => Proposal) public proposals;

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

    mapping(bytes32 key => Entry) private _entries;
    mapping(bytes32 key => address[2]) private _pairOf;
    mapping(bytes32 key => EntryKind) private _kindOf;
    mapping(bytes32 key => Past[]) private _history;
    EnumerableSet.Bytes32Set private _keys;

    /// @dev The epochs at which each price pair's entry was removed, in
    ///      order (PRC-542: when a source left).
    mapping(bytes32 key => uint64[]) private _removedAt;

    /// @notice The most removals {departedSince} examines in one call; past
    ///         it the answer is "departed", the careful one.
    uint256 public constant MAX_DEPARTURE_CHECKS = 8;

    /// @custom:event-category informational/admin
    event ProposerSet(address indexed account, bool enabled);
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
    error HeartbeatInvalid(uint256 index, uint32 heartbeat);
    error DuplicatePair(uint256 index);
    error ExpectedFeedMismatch(uint256 index, address expected, address actual);
    error NothingToRemove(uint256 index);
    error ProposalNotPending(uint256 id, State state);
    error ProposalNotReady(uint256 id, uint64 executableAt);
    error ChangesMismatch(uint256 id);
    error ProposerRemoved(uint256 id, address proposer);
    error NotProposalsProposer(uint256 id, address caller);
    error RenounceDisabled();
    error RateNeedsOwner(uint256 index);
    error UnknownEpoch(uint64 requested, uint64 current);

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
    ///         examined; past that the answer is `true` with `at` zero.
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
                if (++checks > MAX_DEPARTURE_CHECKS) return (true, 0);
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

    function setProposer(address account, bool enabled) external onlyOwner {
        if (account == address(0)) revert ZeroAddress();
        if (isProposer[account] && !enabled) _lapse(account);
        isProposer[account] = enabled;
        emit ProposerSet(account, enabled);
    }

    function setGuardian(address guardian_) external onlyOwner {
        if (guardian_ == address(0)) revert ZeroAddress();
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
    ///         existing entries stay until removed by proposal.
    function setQuoteSymbol(address quote, string calldata symbol) external onlyOwner {
        if (quote == address(0)) revert ZeroAddress();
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
    /// @param directoryDate   That file's date, `YYYYMMDD`.
    /// @return id The proposal id.
    function propose(Change[] calldata changes, bytes32 directorySha256, uint32 directoryDate)
        external
        returns (uint256 id)
    {
        bool byOwner = msg.sender == owner();
        if (!byOwner && !isProposer[msg.sender]) revert NotProposer(msg.sender);
        _checkChanges(changes, byOwner);
        id = ++proposalCount;
        uint64 executableAt = uint64(block.timestamp) + delay;
        proposals[id] = Proposal({
            changesHash: keccak256(abi.encode(changes)),
            directorySha256: directorySha256,
            directoryDate: directoryDate,
            executableAt: executableAt,
            proposer: msg.sender,
            state: State.Pending,
            byOwner: byOwner,
            generation: authGeneration[msg.sender]
        });
        emit ChangesProposed(id, msg.sender, executableAt, directorySha256, directoryDate, changes);
    }

    /// @notice Veto a pending proposal. Guardian or owner.
    function veto(uint256 id) external {
        if (msg.sender != guardian && msg.sender != owner()) revert NotGuardianOrOwner(msg.sender);
        Proposal storage p = _pending(id);
        p.state = State.Vetoed;
        emit ProposalVetoed(id, msg.sender);
    }

    /// @notice Withdraw one of the caller's own pending proposals.
    function withdraw(uint256 id) external {
        Proposal storage p = _pending(id);
        if (p.proposer != msg.sender) revert NotProposalsProposer(id, msg.sender);
        p.state = State.Withdrawn;
        emit ProposalWithdrawn(id);
    }

    /// @notice Apply a pending proposal whose delay has passed. Anyone may
    ///         call: the content is fixed by the proposal and re-checked here.
    /// @param changes The proposal's change list, exactly as proposed.
    function execute(uint256 id, Change[] calldata changes) external {
        Proposal storage p = _pending(id);
        if (block.timestamp < p.executableAt) revert ProposalNotReady(id, p.executableAt);
        if (keccak256(abi.encode(changes)) != p.changesHash) revert ChangesMismatch(id);
        address proposer = p.proposer;
        bool stillHeld = p.byOwner ? proposer == owner() : isProposer[proposer];
        if (!stillHeld || p.generation != authGeneration[proposer]) revert ProposerRemoved(id, proposer);
        _checkChanges(changes, p.byOwner);
        p.state = State.Executed;
        uint64 e = ++epoch;
        for (uint256 i; i < changes.length; ++i) {
            _apply(changes[i], p.directorySha256, p.directoryDate, i, id, p.byOwner, e);
        }
        emit ProposalExecuted(id, msg.sender);
        emit EpochAdvanced(e, id);
    }

    // ─── Internals ─────────────────────────────────────────────────────

    function _lapse(address account) private {
        uint64 g = ++authGeneration[account];
        emit AuthorityLapsed(account, g);
    }

    function _pending(uint256 id) private view returns (Proposal storage p) {
        p = proposals[id];
        if (p.state != State.Pending) revert ProposalNotPending(id, p.state);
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
    ///      word; zero when there is none or it is longer than 32 bytes.
    function _baseSymbol(string memory pair) private pure returns (bytes32 symbol) {
        bytes memory p = bytes(pair);
        uint256 end = p.length;
        while (end >= 3 && !(p[end - 3] == " " && p[end - 2] == "/" && p[end - 1] == " ")) --end;
        if (end < 4 || end - 3 > 32) return bytes32(0);
        for (uint256 i; i < end - 3; ++i) symbol |= bytes32(p[i]) >> (i * 8);
    }

    /// @dev Every check that does not depend on the current entry runs at
    ///      proposal and again at execution; the expected-feed check runs at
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
            if (rate && !byOwner) revert RateNeedsOwner(i);
            if (c.feed == address(0)) continue; // removal: nothing to probe
            if (!byOwner && c.category != Category.Low && c.category != Category.Medium) {
                revert CategoryNeedsOwner(i, c.category);
            }
            if (rate) {
                // The quote is the underlying token, which must be readable;
                // a rate feed's name has no quote-denomination suffix.
                (bool underOk, uint8 underDec) = _readDecimals(c.quote);
                if (!underOk || underDec > MAX_DECIMALS) revert TokenNotReadable(i, c.quote);
            } else {
                string memory sym = quoteSymbol[c.quote];
                if (bytes(sym).length == 0) revert QuoteNotRegistered(i, c.quote);
                if (!_endsWithQuote(c.pair, sym)) revert PairQuoteMismatch(i, c.pair, sym);
            }
            if (c.heartbeat == 0) revert HeartbeatInvalid(i, c.heartbeat);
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

    /// @dev The proposer's scope binds the entry a change TOUCHES as well as
    ///      the one it writes: a proposer may not replace or remove an entry
    ///      the owner placed above its scope. Checked here, at execution,
    ///      because the current entry is only known then.
    function _apply(
        Change calldata c,
        bytes32 dirHash,
        uint32 dirDate,
        uint256 i,
        uint256 id,
        bool byOwner,
        uint64 newEpoch
    ) private {
        bytes32 k = _key(c.base, c.quote, c.kind);
        Entry storage e = _entries[k];
        address previous = e.feed;
        if (previous != c.expectedFeed) revert ExpectedFeedMismatch(i, c.expectedFeed, previous);
        if (!byOwner && previous != address(0) && e.category != Category.Low && e.category != Category.Medium) {
            revert CategoryNeedsOwner(i, e.category);
        }
        if (previous != address(0)) {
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
        (bool success, bytes memory ret) =
            LibSafeRead.read(feed, abi.encodeWithSignature("latestRoundData()"), PROBE_GAS, 160);
        if (!success) return false;
        // Decoded as five full words: a uint80 decode would REVERT on a
        // malformed round id instead of reading the feed as not live.
        (, int256 answer,, uint256 updatedAt,) = abi.decode(ret, (uint256, int256, uint256, uint256, uint256));
        if (answer <= 0 || updatedAt == 0 || updatedAt > block.timestamp) return false;
        return block.timestamp - updatedAt <= uint256(heartbeat) + LIVENESS_GRACE;
    }
}
