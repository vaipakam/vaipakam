// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {ISanctionsList} from "../interfaces/ISanctionsList.sol";
import {ComposedSanctionsList} from "./ComposedSanctionsList.sol";
import {LibOracleFreshness} from "./LibOracleFreshness.sol";

/**
 * @title  SanctionsList
 * @notice Vaipakam's own on-chain record of OFAC SDN digital-currency
 *         addresses, optionally OR-composed with RedStone's Sanctions Oracle
 *         where that oracle is deployed. A wallet is sanctioned when EITHER
 *         source flags it. This is the sanctions oracle a mainnet Diamond is
 *         meant to screen against (owner decision on #2443, 2026-10-17).
 *
 * @dev    Why it exists: Chainalysis retired its on-chain Sanctions Oracle
 *         (last updated 2026-03-18). Its contracts still answer, so a Diamond
 *         pointed at it screens against a frozen list with nothing on-chain
 *         to say so. The replacement keeps the list's freshness and
 *         provenance ON-CHAIN, where any reader can check them:
 *
 *         1. **Updates are attributable to a published OFAC file.** Every
 *            update records the SHA-256 of the exact `sdn_advanced.xml` it
 *            was built from and that file's publication date (its
 *            `DateOfIssue`, as a sortable `YYYYMMDD`), plus the block time it
 *            was applied. An update with no changes is allowed and still
 *            recorded: "checked against the 2026-10-15 publication, nothing
 *            changed" is a freshness fact worth stating. Note the difference
 *            between the two clocks: `lastUpdatedAt` says when the updater
 *            last synced, the publication date says how new the file it
 *            synced against was.
 *
 *         1a. **Publications only move forward** (Codex #2543 r1). An update
 *            built from an OLDER publication would re-list addresses OFAC
 *            has since delisted and drop newer designations, and the version
 *            guard cannot catch it: the diff is computed against the current
 *            state, so it applies cleanly. The ordering is therefore enforced
 *            here, not only in the tool:
 *            - a publication date later than the recorded one is accepted;
 *            - the SAME publication (identical date AND source hash) is
 *              accepted again only to finish what its first update declared
 *              outstanding (note 4a): a refresh with no changes, the adder's
 *              next batch of that publication's additions, or the remover
 *              completing its delistings. It may add and delist no more than
 *              is still declared outstanding, so a completed publication
 *              cannot be cited for a further change.
 *              A DIFFERENT file on the same date is not accepted, because the
 *              date alone cannot order two files issued on one day, and an
 *              update that changes the list must be orderable;
 *            - anything else (an earlier date, or a different file on the
 *              same date) needs a one-shot owner authorization naming that
 *              exact date and hash, granted against the list version the
 *              owner reviewed ({authorizePublicationRollback}). Both the
 *              authorization and its use are evented. An authorization for
 *              a NEWER date is refused, and every successful update clears
 *              a pending one (evented when unused), so no authorization
 *              outlives the state it was granted against. A legitimate same-day
 *              OFAC reissue therefore takes the owner's explicit sign-off; it
 *              is rare, and silently accepting one would also accept a
 *              same-day rollback.
 *
 *         2. **The list is reconstructible from logs and enumerable from
 *            state.** Every listing and delisting emits its own event, and
 *            the current set is enumerable on-chain (`listedPage`), so the
 *            off-chain diff tool reads the live set from state at one block
 *            instead of depending on a node that keeps old logs.
 *
 *         3. **An update applies to the state it was computed against, or not
 *            at all.** `applyUpdate` takes the `listVersion` its diff was
 *            computed from and refuses any other; adding an address already
 *            listed, removing one not listed, or adding and removing the same
 *            address in one update each revert. A stale or double-submitted
 *            diff therefore fails loudly instead of leaving a list that
 *            matches no OFAC publication.
 *
 *         4. **Roles are split, and removing is the stronger right** (owner
 *            decision 2026-10-18, #2443). The owner (the chain's admin,
 *            two-step transfer, renouncing disabled) decides WHO may update
 *            and does not update the list unless it appoints itself.
 *            - An ADDER (the automated updater) may apply updates that only
 *              list addresses, or change nothing. It cannot delist.
 *            - A REMOVER (the multisig) may apply any update, including
 *              delistings.
 *            Delisting lets a sanctioned wallet back in, so it takes the
 *            multisig's signature; listing errs toward safety and can be
 *            automated. A compromised adder can therefore list wrongly
 *            (reversible by the remover) or delay an update by spending the
 *            version, but never unlist anyone. When one OFAC publication
 *            both adds and delists, the adder applies the additions and the
 *            remover then applies the delistings against the SAME
 *            publication, which note 1a accepts because the first update
 *            declared them outstanding (note 4a).
 *
 *         4a. **A publication may land over several transactions, and how
 *            much of it is still outstanding is stated, not hidden** (Codex
 *            #2543 r7, r10). Two things split one publication: the role split
 *            (the delistings wait for the multisig after the adder's
 *            additions land) and size (a first population, or a large
 *            publication, may not fit one transaction's gas, so the adder
 *            applies its additions in batches). The first update of a
 *            publication records it and declares how many of its additions
 *            and of its delistings remain outstanding after it, held in
 *            `pendingAdditions` / `pendingDelistings`, evented, and returned
 *            by `freshness()`. Non-zero means "this publication is only
 *            partly applied". For a NEW publication the counts are the
 *            updater's declaration, computed by the diff tool from the same
 *            diff; the contract cannot verify them, and an updater that
 *            understates them can hide only a delay it could equally cause by
 *            not submitting. A REPEAT of the recorded publication cannot
 *            declare freely: it may add and delist at most what is
 *            still outstanding, each count falls only by the changes it actually
 *            applies, and the declared values must equal the result. So a
 *            no-change refresh leaves both counts as they were, and a batch
 *            cannot add beyond what the publication's first update declared.
 *
 *         4b. **What a stolen adder key can do is bounded** (#3239). A
 *            listing does more than block new positions: the Diamond's
 *            sanctions gate also refuses the listed wallet's claims, its
 *            partial and early withdrawals and its vault creation, until the
 *            remover delists it. Two limits keep an adder's reach in
 *            proportion:
 *            - an adder (a caller that is not also a remover) may list at
 *              most `adderDailyAdditionCap` addresses per UTC day, counted
 *              across its updates. A larger publication finishes the next
 *              day, through the batching of note 4a, or the remover applies
 *              it at once. The owner sets the cap within
 *              [`MIN_ADDER_DAILY_ADDITION_CAP`, `MAX_ADDER_DAILY_ADDITION_CAP`];
 *            - an adder may declare at most `adderDeclaredDelistingCap`
 *              delistings outstanding for a new publication. The number is
 *              what later delisting proposals are measured against, so an
 *              automated key may not set it to anything it likes. The remover
 *              records a publication that calls for more;
 *            - a remover may take an adder's right away at once
 *              (`stopAdder`): who undoes a key's work may stop the key. Only
 *              the owner appoints one. The remover can apply publications
 *              itself meanwhile;
 *            - no update, from anyone, may record a publication dated after
 *              the chain's own UTC date. OFAC dates a file in US Eastern
 *              time, which is never ahead of UTC, so a genuine file always
 *              passes. Without this, one update dated far in the future made
 *              every genuine later publication look older (note 1a) until the
 *              owner authorized a rollback.
 *            What stays open: an adder can still record a fake file under
 *            TODAY's date, which holds back a genuine file of the same date
 *            until the owner authorizes it (note 1a) or the next publication
 *            arrives. Every listing is evented, so an off-chain watcher can
 *            page the operators within minutes.
 *
 *         5. **Attribution.** `sanctionSource` says which source flags an
 *            address, so a surface that tells a flagged user whom to contact
 *            can name OFAC's list or RedStone's oracle truthfully.
 *            `listedByOwnList` answers for the own record alone and never
 *            touches the secondary.
 *
 *         The OR rule and the secondary-failure semantics (a secondary
 *         revert propagates for an address the own record does not flag)
 *         are `ComposedSanctionsList`'s, shared with `TestnetSanctionsOverlay`
 *         — see that base for why propagating is the right choice.
 *
 *         Scope of the own record: OFAC SDN only, and only addresses in EVM
 *         format (`0x` + 40 hex) — an address listed under any digital
 *         currency label is the same key on every EVM chain. EU, UK and UN
 *         lists are not in it; on a chain where RedStone's oracle is
 *         configured as the secondary, that oracle's own coverage applies on
 *         top. A designation reaches the record only when an adder applies
 *         it, which is why the freshness views exist.
 */
contract SanctionsList is ComposedSanctionsList, Ownable2Step {
    using EnumerableSet for EnumerableSet.AddressSet;

    /// @dev The currently listed addresses.
    EnumerableSet.AddressSet private _listed;

    /// @notice The update version at which `who` was listed, or 0 when it is
    ///         not listed. Versions start at 1.
    mapping(address who => uint64 version) public listedSinceVersion;

    /// @notice Addresses allowed to apply updates that list addresses or
    ///         change nothing, but never delist (note 4).
    mapping(address account => bool enabled) public isAdder;

    /// @notice Addresses allowed to apply any update, delistings included
    ///         (note 4). The multisig.
    mapping(address account => bool enabled) public isRemover;

    /// @notice The number of updates applied so far; 0 before the first.
    uint64 public listVersion;

    /// @notice Block timestamp of the last applied update; 0 before the first.
    uint64 public lastUpdatedAt;

    /// @notice Delistings the recorded publication calls for that have NOT
    ///         been applied yet, as declared by the last update (note 4a).
    ///         Non-zero between an adder's additions and the remover's
    ///         delistings for the same publication; a reader must not treat
    ///         the recorded publication as fully applied while it is.
    uint32 public pendingDelistings;

    /// @notice Additions the recorded publication calls for that have NOT
    ///         been applied yet, as declared by the last update (note 4a).
    ///         Non-zero while the adder is still applying a publication in
    ///         batches; a later batch of the same publication may add at most
    ///         this many.
    uint32 public pendingAdditions;

    /// @notice SHA-256 of the OFAC source file the last update was built
    ///         from; zero before the first update.
    bytes32 public sourceHash;

    /// @notice That file's publication date (its `DateOfIssue`) as
    ///         `YYYYMMDD`, e.g. `20261015`; 0 before the first update.
    uint32 public sourcePublicationDate;

    /// @notice A pending owner authorization for ONE update whose
    ///         publication is not newer than the recorded one: its date.
    ///         0 when none is pending.
    uint32 public rollbackAuthorizedDate;

    /// @notice The source hash that pending authorization names.
    bytes32 public rollbackAuthorizedHash;

    /// @notice The most addresses an adder may list per UTC day (note 4b).
    ///         The remover is not limited.
    uint32 public adderDailyAdditionCap;

    /// @notice The UTC day (days since 1970-01-01) `adderAdditionsOnDay`
    ///         counts.
    uint32 public adderAdditionsDay;

    /// @notice Addresses adders listed on `adderAdditionsDay`.
    uint32 public adderAdditionsOnDay;

    /// @notice The most delistings an adder may declare outstanding for a
    ///         new publication (note 4b). The remover is not limited.
    uint32 public adderDeclaredDelistingCap;

    /// @notice The cap a new list starts with (note 4b).
    uint32 public constant DEFAULT_ADDER_DAILY_ADDITION_CAP = 100;
    /// @notice The lowest cap the owner may set.
    uint32 public constant MIN_ADDER_DAILY_ADDITION_CAP = 10;
    /// @notice The highest cap the owner may set.
    uint32 public constant MAX_ADDER_DAILY_ADDITION_CAP = 1000;

    /// @notice The range and the start of `adderDeclaredDelistingCap`, the
    ///         same figures as for the listings of one day.
    uint32 public constant DEFAULT_ADDER_DECLARED_DELISTING_CAP = 100;
    /// @notice The lowest declared-delisting cap the owner may set.
    uint32 public constant MIN_ADDER_DECLARED_DELISTING_CAP = 10;
    /// @notice The highest declared-delisting cap the owner may set.
    uint32 public constant MAX_ADDER_DECLARED_DELISTING_CAP = 1000;

    /// @notice An adder was appointed or removed.
    /// @custom:event-category informational/admin
    event AdderSet(address indexed account, bool enabled);
    /// @notice A remover was appointed or removed.
    /// @custom:event-category informational/admin
    event RemoverSet(address indexed account, bool enabled);
    /// @notice `who` was added to the own record by update `version`.
    /// @custom:event-category informational/config
    event AddressListed(address indexed who, uint64 indexed version);
    /// @notice `who` was removed from the own record by update `version`.
    /// @custom:event-category informational/config
    event AddressDelisted(address indexed who, uint64 indexed version);
    /// @notice An update was applied. Emitted once per update, after its
    ///         per-address events.
    /// @param version              The new `listVersion`.
    /// @param sourceHash           SHA-256 of the OFAC file it was built from.
    /// @param sourcePublicationDate  That file's publication date, `YYYYMMDD`.
    /// @param added                Addresses listed by this update.
    /// @param removed              Addresses delisted by this update.
    /// @param listedCount          Addresses listed after it.
    /// @param updater              Who applied it.
    /// @custom:event-category informational/config
    event ListUpdated(
        uint64 indexed version,
        bytes32 indexed sourceHash,
        uint32 sourcePublicationDate,
        uint256 added,
        uint256 removed,
        uint256 listedCount,
        address indexed updater
    );
    /// @notice The owner authorized one update from a publication that is
    ///         not newer than the recorded one (or cleared a pending
    ///         authorization, with zero values), against list `version`.
    /// @custom:event-category informational/admin
    event PublicationRollbackAuthorized(
        uint64 indexed version, uint32 publicationDate, bytes32 sourceHash, uint32 recordedDate, bytes32 recordedHash
    );
    /// @notice An update that did not need the pending authorization
    ///         cleared it unused (the state it was granted against is gone).
    /// @custom:event-category informational/config
    event PublicationRollbackCleared(uint64 indexed version, uint32 authorizedDate, bytes32 authorizedHash);
    /// @notice Update `version` left `additions` of its publication's
    ///         additions and `delistings` of its delistings outstanding (note
    ///         4a). Emitted on every update, so a return to 0 is visible too.
    /// @custom:event-category informational/config
    event ChangesPending(uint64 indexed version, uint32 additions, uint32 delistings);
    /// @custom:event-category informational/config
    /// @notice The owner set the adders' daily listing cap (note 4b).
    event AdderDailyAdditionCapSet(uint32 cap);

    /// @notice The owner set how many delistings an adder may declare
    ///         outstanding for a new publication (note 4b).
    /// @custom:event-category informational/config
    event AdderDeclaredDelistingCapSet(uint32 cap);

    /// @notice An adder's right was taken away through `stopAdder`.
    /// @custom:event-category informational/admin
    event AdderStopped(address indexed account, address indexed by);

    /// @notice An update consumed a rollback authorization: it recorded a
    ///         publication that is not newer than the recorded one (note 1a).
    /// @custom:event-category informational/config
    event PublicationRollbackApplied(
        uint64 indexed version, uint32 fromDate, bytes32 fromHash, uint32 toDate, bytes32 toHash
    );

    /// @notice The caller is neither an adder nor a remover.
    error NotUpdater(address caller);
    /// @notice The update delists addresses and the caller is not a remover.
    error NotRemover(address caller);
    /// @notice A repeat of the recorded publication declared an outstanding
    ///         count other than the one it leaves (note 4a).
    error PendingCountMismatch(
        uint32 declaredAdditions, uint32 actualAdditions, uint32 declaredDelistings, uint32 actualDelistings
    );
    /// @notice A non-zero secondary was given with no code behind it.
    error SecondaryHasNoCode(address secondary);
    /// @notice The diff was computed against a different list version.
    error StaleListVersion(uint64 expected, uint64 actual);
    /// @notice The zero address cannot be listed, delisted or appointed.
    error ZeroAddress();
    /// @notice The address to add is already listed.
    error AlreadyListed(address who);
    /// @notice The address to remove is not listed.
    error NotListed(address who);
    /// @notice One update named the same address to add and to remove.
    error AddedAndRemovedInOneUpdate(address who);
    /// @notice An update named no source file hash.
    error MissingSourceHash();
    /// @notice The publication date is not a valid `YYYYMMDD` calendar
    ///         shape (year 2000–2999, month 1–12, day 1–31).
    error InvalidPublicationDate(uint32 publicationDate);
    /// @notice The publication is not newer than the recorded one, and no
    ///         owner authorization names it.
    error PublicationNotNewer(uint32 publicationDate, bytes32 sourceHash, uint32 recordedDate, bytes32 recordedHash);
    /// @notice A rollback authorization named a publication newer than the
    ///         recorded one, which needs no authorization.
    error RollbackNotNeeded(uint32 publicationDate, uint32 recordedDate);
    /// @notice Renouncing ownership is disabled: it would leave the adder
    ///         and remover sets impossible to rotate.
    error RenounceDisabled();
    /// @notice An adder's update would list more addresses today than the
    ///         daily cap leaves (note 4b).
    error AdderDailyCapExceeded(uint256 additions, uint256 leftToday);
    /// @notice A daily cap outside the allowed range.
    error AdderDailyCapOutOfRange(uint32 cap);
    /// @notice An adder declared more delistings outstanding for a new
    ///         publication than it may (note 4b); the remover can record it.
    error AdderDeclaredDelistingsExceeded(uint32 declared, uint32 cap);
    /// @notice A declared-delisting cap outside the allowed range.
    error AdderDeclaredDelistingCapOutOfRange(uint32 cap);
    /// @notice Only a remover or the owner may stop an adder.
    error NotStopper(address caller);
    /// @notice The account to stop is not an adder.
    error NotAdder(address account);
    /// @notice A publication dated after the chain's UTC date (note 4b).
    error PublicationDatedInFuture(uint32 publicationDate, uint32 today);

    /// @param owner_      The chain's admin. Two-step ownership applies to
    ///                    every later transfer.
    /// @param secondary_  RedStone's Sanctions Oracle on this chain, or
    ///                    `address(0)` where it is not deployed. Immutable.
    constructor(address owner_, address secondary_) Ownable(owner_) ComposedSanctionsList(secondary_) {
        adderDailyAdditionCap = DEFAULT_ADDER_DAILY_ADDITION_CAP;
        emit AdderDailyAdditionCapSet(DEFAULT_ADDER_DAILY_ADDITION_CAP);
        adderDeclaredDelistingCap = DEFAULT_ADDER_DECLARED_DELISTING_CAP;
        emit AdderDeclaredDelistingCapSet(DEFAULT_ADDER_DECLARED_DELISTING_CAP);
    }

    // ── Roles ─────────────────────────────────────────────────────────

    /// @notice Appoint or remove an adder (note 4).
    function setAdder(address account, bool enabled) external onlyOwner {
        if (account == address(0)) revert ZeroAddress();
        isAdder[account] = enabled;
        emit AdderSet(account, enabled);
    }

    /// @notice Take an adder's right away at once (note 4b). A remover or
    ///         the owner; only the owner appoints one again.
    function stopAdder(address account) external {
        if (!isRemover[msg.sender] && msg.sender != owner()) revert NotStopper(msg.sender);
        if (!isAdder[account]) revert NotAdder(account);
        isAdder[account] = false;
        emit AdderSet(account, false);
        emit AdderStopped(account, msg.sender);
    }

    /// @notice Set how many delistings an adder may declare outstanding for
    ///         a new publication (note 4b).
    function setAdderDeclaredDelistingCap(uint32 cap) external onlyOwner {
        if (cap < MIN_ADDER_DECLARED_DELISTING_CAP || cap > MAX_ADDER_DECLARED_DELISTING_CAP) {
            revert AdderDeclaredDelistingCapOutOfRange(cap);
        }
        adderDeclaredDelistingCap = cap;
        emit AdderDeclaredDelistingCapSet(cap);
    }

    /// @notice Set how many addresses an adder may list per UTC day (note 4b).
    function setAdderDailyAdditionCap(uint32 cap) external onlyOwner {
        if (cap < MIN_ADDER_DAILY_ADDITION_CAP || cap > MAX_ADDER_DAILY_ADDITION_CAP) revert AdderDailyCapOutOfRange(cap);
        adderDailyAdditionCap = cap;
        emit AdderDailyAdditionCapSet(cap);
    }

    /// @notice Appoint or remove a remover (note 4).
    function setRemover(address account, bool enabled) external onlyOwner {
        if (account == address(0)) revert ZeroAddress();
        isRemover[account] = enabled;
        emit RemoverSet(account, enabled);
    }

    /// @notice Disabled — see {RenounceDisabled}.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    /// @notice Authorize ONE update from a publication that is not newer
    ///         than the recorded one — a deliberate rollback, or a different
    ///         file issued on the recorded date. The update must name exactly
    ///         this date and hash; the authorization is consumed by it.
    ///         Pass `(0, 0)` to clear a pending authorization. A date newer
    ///         than the recorded one is refused, and ANY successful update
    ///         clears a pending authorization, used or not, so none can
    ///         outlive the state it was granted against.
    ///
    ///         The grant is bound to the list state the owner reviewed:
    ///         `expectedVersion` must equal `listVersion` when it executes
    ///         (Codex #2543 r5). Without it, an update mined between the
    ///         owner signing and this transaction landing would leave the
    ///         grant to be spent against a state nobody reviewed — the
    ///         clear-on-update rule only covers an update that lands AFTER
    ///         the grant. A clear `(0, 0)` needs no binding and ignores it.
    /// @dev    The owner authorizes the ORDERING exception only; the content
    ///         is still applied through {applyUpdate}, with its role,
    ///         usual version, duplicate and provenance checks.
    /// @param expectedVersion   The `listVersion` the owner reviewed.
    /// @param publicationDate   The publication to let through, `YYYYMMDD`.
    /// @param sourceHash_       That file's SHA-256.
    function authorizePublicationRollback(uint64 expectedVersion, uint32 publicationDate, bytes32 sourceHash_)
        external
        onlyOwner
    {
        uint64 current = listVersion;
        if (publicationDate != 0 || sourceHash_ != bytes32(0)) {
            if (expectedVersion != current) revert StaleListVersion(expectedVersion, current);
            _checkPublicationDate(publicationDate);
            if (sourceHash_ == bytes32(0)) revert MissingSourceHash();
            // A newer publication needs no authorization, and one granted for
            // it would never be consumed — it would linger as a standing
            // exception (Codex #2543 r2).
            if (publicationDate > sourcePublicationDate) {
                revert RollbackNotNeeded(publicationDate, sourcePublicationDate);
            }
        }
        rollbackAuthorizedDate = publicationDate;
        rollbackAuthorizedHash = sourceHash_;
        emit PublicationRollbackAuthorized(current, publicationDate, sourceHash_, sourcePublicationDate, sourceHash);
    }

    // ── Updates ───────────────────────────────────────────────────────

    /// @notice Apply one update built from one OFAC publication: list
    ///         `toAdd`, delist `toRemove`, and record the source.
    /// @dev    All or nothing. Additions are applied before removals, so an
    ///         address in both lists is caught by its `listedSinceVersion`
    ///         stamp rather than silently netting to no change. Publication
    ///         ordering is enforced first — see note 1a on the contract.
    ///         Callable by an adder when `toRemove` is empty, and by a
    ///         remover always (note 4).
    /// @param expectedVersion      The `listVersion` the diff was computed
    ///                             against.
    /// @param toAdd                Addresses to list; none may be listed.
    /// @param toRemove             Addresses to delist; each must be listed.
    /// @param sourceHash_          SHA-256 of the OFAC file.
    /// @param publicationDate      That file's publication date, `YYYYMMDD`.
    /// @param additionsLeft        How many of this publication's additions
    ///                             remain to be applied AFTER this update
    ///                             (note 4a); 0 once they are all applied.
    /// @param delistingsLeft       How many of this publication's delistings
    ///                             remain to be applied AFTER this update
    ///                             (note 4a); 0 once they are all applied.
    function applyUpdate(
        uint64 expectedVersion,
        address[] calldata toAdd,
        address[] calldata toRemove,
        bytes32 sourceHash_,
        uint32 publicationDate,
        uint32 additionsLeft,
        uint32 delistingsLeft
    ) external {
        bool remover = isRemover[msg.sender];
        if (toRemove.length != 0) {
            if (!remover) revert NotRemover(msg.sender);
        } else if (!remover && !isAdder[msg.sender]) {
            revert NotUpdater(msg.sender);
        }
        if (!remover) _countAdderAdditions(toAdd.length);
        uint64 current = listVersion;
        if (expectedVersion != current) revert StaleListVersion(expectedVersion, current);
        if (sourceHash_ == bytes32(0)) revert MissingSourceHash();
        _checkPublicationDate(publicationDate);

        uint64 version = current + 1;
        // Read before the update overwrites the recorded publication.
        // A REPEAT finishes the recorded publication: same file, adding and
        // delisting no more than it declared outstanding (Codex #2543 r11). Anything else is a new
        // publication, even the same file re-applied under an owner
        // authorization, and declares its counts afresh (note 4a).
        bool repeat = publicationDate == sourcePublicationDate && sourceHash_ == sourceHash
            && toAdd.length <= pendingAdditions && toRemove.length <= pendingDelistings;
        if (!repeat && !remover && delistingsLeft > adderDeclaredDelistingCap) {
            revert AdderDeclaredDelistingsExceeded(delistingsLeft, adderDeclaredDelistingCap);
        }
        _checkPublicationOrder(version, publicationDate, sourceHash_, repeat);
        uint256 nAdd = toAdd.length;
        for (uint256 i; i < nAdd; ++i) {
            address who = toAdd[i];
            if (who == address(0)) revert ZeroAddress();
            if (!_listed.add(who)) revert AlreadyListed(who);
            listedSinceVersion[who] = version;
            emit AddressListed(who, version);
        }
        uint256 nRemove = toRemove.length;
        for (uint256 i; i < nRemove; ++i) {
            address who = toRemove[i];
            if (who == address(0)) revert ZeroAddress();
            if (listedSinceVersion[who] == version) revert AddedAndRemovedInOneUpdate(who);
            if (!_listed.remove(who)) revert NotListed(who);
            delete listedSinceVersion[who];
            emit AddressDelisted(who, version);
        }

        listVersion = version;
        lastUpdatedAt = uint64(block.timestamp);
        sourceHash = sourceHash_;
        sourcePublicationDate = publicationDate;
        _setPendingCounts(repeat, nAdd, nRemove, additionsLeft, delistingsLeft);
        emit ChangesPending(version, additionsLeft, delistingsLeft);
        emit ListUpdated(version, sourceHash_, publicationDate, nAdd, nRemove, _listed.length(), msg.sender);
    }

    /// @dev Counts an adder's additions against today's cap (note 4b).
    function _countAdderAdditions(uint256 additions) private {
        if (additions == 0) return;
        uint32 today = uint32(block.timestamp / 1 days);
        uint256 used = adderAdditionsDay == today ? adderAdditionsOnDay : 0;
        uint256 left = used >= adderDailyAdditionCap ? 0 : adderDailyAdditionCap - used;
        if (additions > left) revert AdderDailyCapExceeded(additions, left);
        adderAdditionsDay = today;
        adderAdditionsOnDay = uint32(used + additions);
    }

    /// @dev The outstanding counts after an update (note 4a). A NEW
    ///      publication (newer, or an authorized rollback) takes the counts
    ///      its update declares. A REPEAT of the recorded publication can only
    ///      reduce each count, and only by the changes it actually applies,
    ///      so a no-change refresh cannot report a partly applied publication
    ///      as complete (Codex #2543 r8); the declared values must equal that
    ///      result, so a caller cannot believe it set something it did not.
    ///      A repeat applies at most the outstanding counts by definition,
    ///      so neither subtraction can underflow.
    function _setPendingCounts(
        bool repeat,
        uint256 nAdded,
        uint256 nRemoved,
        uint32 declaredAdditions,
        uint32 declaredDelistings
    ) private {
        if (repeat) {
            uint32 additions = pendingAdditions - uint32(nAdded);
            uint32 delistings = pendingDelistings - uint32(nRemoved);
            if (declaredAdditions != additions || declaredDelistings != delistings) {
                revert PendingCountMismatch(declaredAdditions, additions, declaredDelistings, delistings);
            }
        }
        pendingAdditions = declaredAdditions;
        pendingDelistings = declaredDelistings;
    }

    /// @dev Accepts a newer publication, or the same publication again
    ///      (identical date and hash) when it applies no more than its declared
    ///      outstanding additions and delistings; otherwise consumes a matching owner
    ///      authorization or reverts. Note 1a on the contract says why.
    ///      Whatever path is taken, a successful update leaves NO pending
    ///      authorization: one it did not use is cleared and evented.
    /// @param repeatWithinDeclared The update repeats the recorded
    ///                             publication and applies no more than
    ///                             `pendingAdditions` / `pendingDelistings`.
    function _checkPublicationOrder(uint64 version, uint32 date, bytes32 hash, bool repeatWithinDeclared) private {
        uint32 recordedDate = sourcePublicationDate;
        bytes32 recordedHash = sourceHash;
        uint32 pendingDate = rollbackAuthorizedDate;
        bytes32 pendingHash = rollbackAuthorizedHash;
        bool ordered = date > recordedDate || repeatWithinDeclared;
        if (!ordered) {
            if (pendingDate == 0 || date != pendingDate || hash != pendingHash) {
                revert PublicationNotNewer(date, hash, recordedDate, recordedHash);
            }
            emit PublicationRollbackApplied(version, recordedDate, recordedHash, date, hash);
        } else if (pendingDate != 0) {
            emit PublicationRollbackCleared(version, pendingDate, pendingHash);
        }
        if (pendingDate != 0) {
            delete rollbackAuthorizedDate;
            delete rollbackAuthorizedHash;
        }
    }

    /// @dev A `YYYYMMDD` calendar check, month lengths and leap years
    ///      included (Codex #2543 r10). The date orders publications, so an
    ///      impossible one (`20260231`) is refused rather than sorted, along
    ///      with an obvious encoding mistake (a Unix timestamp, `YYMMDD`, a
    ///      swapped month and day). A date after the chain's own UTC date
    ///      is refused too (note 4b, #3239).
    function _checkPublicationDate(uint32 date) private view {
        uint32 year = date / 10_000;
        uint32 month = (date / 100) % 100;
        uint32 day = date % 100;
        if (year < 2000 || year > 2999 || month == 0 || month > 12 || day == 0 || day > _daysInMonth(year, month)) {
            revert InvalidPublicationDate(date);
        }
        uint32 today = utcDate(block.timestamp);
        if (date > today) revert PublicationDatedInFuture(date, today);
    }

    /// @notice A Unix time's UTC calendar date as `YYYYMMDD`.
    /// @dev    Howard Hinnant's days-to-civil algorithm, unsigned because a
    ///         block time is never before 1970.
    function utcDate(uint256 timestamp) public pure returns (uint32) {
        uint256 z = timestamp / 1 days + 719_468;
        uint256 era = z / 146_097;
        uint256 doe = z - era * 146_097;
        uint256 yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        uint256 doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        uint256 mp = (5 * doy + 2) / 153;
        uint256 d = doy - (153 * mp + 2) / 5 + 1;
        uint256 m = mp < 10 ? mp + 3 : mp - 9;
        uint256 y = yoe + era * 400 + (m <= 2 ? 1 : 0);
        return uint32(y * 10_000 + m * 100 + d);
    }

    /// @notice How many more addresses an adder may list today (note 4b).
    function adderAdditionsLeftToday() external view returns (uint256) {
        uint256 used = adderAdditionsDay == uint32(block.timestamp / 1 days) ? adderAdditionsOnDay : 0;
        return used >= adderDailyAdditionCap ? 0 : adderDailyAdditionCap - used;
    }

    /// @dev Days in `month` of `year` (Gregorian).
    function _daysInMonth(uint32 year, uint32 month) private pure returns (uint32) {
        if (month == 2) {
            bool leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
            return leap ? 29 : 28;
        }
        return (month == 4 || month == 6 || month == 9 || month == 11) ? 30 : 31;
    }

    // ── Reads ─────────────────────────────────────────────────────────

    /// @notice RedStone's oracle (or another secondary) this list ORs with,
    ///         or `address(0)` when it has none.
    function secondary() external view returns (ISanctionsList) {
        return _secondary;
    }

    /// @notice Which source flags `addr`.
    /// @dev    Reverts when the secondary cannot be read, even for an address
    ///         the own record lists — see `ComposedSanctionsList`. Use
    ///         {listedByOwnList} for the own record alone.
    /// @return byOwnList    The own record lists it.
    /// @return bySecondary  The secondary reports it; always false when there
    ///                      is no secondary.
    function sanctionSource(address addr) external view returns (bool byOwnList, bool bySecondary) {
        return _sanctionSource(addr);
    }

    /// @notice How many addresses the own record lists.
    function listedCount() external view returns (uint256) {
        return _listed.length();
    }

    /// @notice Up to `limit` listed addresses starting at `offset`, in the
    ///         set's internal order. That order is stable between updates
    ///         but NOT across them (a removal moves the last element into the
    ///         gap), so page through the whole set at ONE block.
    function listedPage(uint256 offset, uint256 limit) external view returns (address[] memory page) {
        uint256 n = _listed.length();
        if (offset >= n) return new address[](0);
        // `n - offset` cannot underflow (offset < n), and comparing against
        // it avoids overflowing `offset + limit` for a huge `limit`.
        uint256 end = limit > n - offset ? n : offset + limit;
        page = new address[](end - offset);
        for (uint256 i; i < page.length; ++i) {
            page[i] = _listed.at(offset + i);
        }
    }

    /// @notice The secondary's own freshness, when it reports one.
    /// @dev    Read through {LibOracleFreshness}, the one rule for this
    ///         reading: a secondary that lacks `getLastUpdateBlockTimestamp()`,
    ///         reverts, or answers in an unexpected shape yields
    ///         `known = false` instead of reverting this view, and so do zero
    ///         and any time after the current block, so a reader is never
    ///         shown a 1970 or future "last updated" figure.
    /// @return known      The secondary answered with a plausible timestamp.
    /// @return timestamp  Its answer; 0 when `known` is false.
    function secondaryLastUpdate() public view returns (bool known, uint256 timestamp) {
        return LibOracleFreshness.lastUpdate(address(_secondary));
    }

    /// @notice Everything a reader needs to judge how current this list is,
    ///         in one call.
    /// @return version                 `listVersion`.
    /// @return ownLastUpdatedAt        When the own record was last updated.
    /// @return ownSourceHash           SHA-256 of the OFAC file behind it.
    /// @return ownSourcePublicationDate That file's publication date, `YYYYMMDD`.
    /// @return ownPendingAdditions     That publication's additions not yet
    ///                                 applied; non-zero means it is only
    ///                                 partly applied (note 4a).
    /// @return ownPendingDelistings    That publication's delistings not yet
    ///                                 applied; non-zero means it is only
    ///                                 partly applied (note 4a).
    /// @return hasSecondary            A secondary is configured.
    /// @return secondaryTimestampKnown The secondary reported its freshness.
    /// @return secondaryLastUpdatedAt  That report; 0 when unknown.
    function freshness()
        external
        view
        returns (
            uint64 version,
            uint64 ownLastUpdatedAt,
            bytes32 ownSourceHash,
            uint32 ownSourcePublicationDate,
            uint32 ownPendingAdditions,
            uint32 ownPendingDelistings,
            bool hasSecondary,
            bool secondaryTimestampKnown,
            uint256 secondaryLastUpdatedAt
        )
    {
        (secondaryTimestampKnown, secondaryLastUpdatedAt) = secondaryLastUpdate();
        return (
            listVersion,
            lastUpdatedAt,
            sourceHash,
            sourcePublicationDate,
            pendingAdditions,
            pendingDelistings,
            address(_secondary) != address(0),
            secondaryTimestampKnown,
            secondaryLastUpdatedAt
        );
    }

    // ── ComposedSanctionsList hooks ───────────────────────────────────

    /// @inheritdoc ComposedSanctionsList
    function _revertSecondaryHasNoCode(address secondary_) internal pure override {
        revert SecondaryHasNoCode(secondary_);
    }

    /// @inheritdoc ComposedSanctionsList
    function _flaggedByOwnRecord(address addr) internal view override returns (bool) {
        return _listed.contains(addr);
    }
}
