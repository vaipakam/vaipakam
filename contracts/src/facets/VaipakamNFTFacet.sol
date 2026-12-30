// src/facets/VaipakamNFTFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibSettingsVersion} from "../libraries/LibSettingsVersion.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {LibPositionNFT, IPositionNFTCore} from "../libraries/LibPositionNFT.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibPositionMoveVerdict} from "../libraries/LibPositionMoveVerdict.sol";
import {LibPositionTokenId} from "../libraries/LibPositionTokenId.sol";
import {VPFIDiscountAccumulatorFacet} from "./VPFIDiscountAccumulatorFacet.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";

/**
 * @title VaipakamNFTFacet
 * @author Vaipakam Developer Team
 * @notice The Diamond's side of the position NFTs (#3205). WHO holds a
 *         position is recorded by the standalone `PositionNFT` contract, which
 *         no facet can write; this facet mints new positions there, keeps each
 *         position's status, offer, loan and side, retires a closed position's
 *         token, and answers the core's transfer check.
 * @dev    The Diamond is no longer an ERC-721: it carries no `ownerOf`,
 *         `transferFrom` or approval entry. Marketplaces, wallets and the app
 *         read and move positions at the core. The token's metadata
 *         (`tokenURI`, `contractURI`) is drawn by {VaipakamNFTMetadataFacet}
 *         and the royalty by {royaltyInfo} here, both as the core's renderer.
 */
contract VaipakamNFTFacet is DiamondReentrancyGuard, DiamondAccessControl {

    /// @notice Emitted when a Vaipakam NFT is minted.
    /// @param tokenId The unique ID of the minted NFT.
    /// @param owner The address receiving the NFT.
    /// @param role The role associated (Lender or Borrower).
    /// @custom:event-category state-change/nft-mutation
    event NFTMinted(
        uint256 indexed tokenId,
        address indexed owner,
        string role
    );

    /// @notice Emitted when an NFT's status is updated.
    /// @param tokenId The ID of the updated NFT.
    /// @param newStatus The new status (enum value).
    /// @custom:event-category state-change/nft-mutation
    event NFTStatusUpdated(
        uint256 indexed tokenId,
        LibVaipakam.LoanPositionStatus newStatus
    );

    /// @notice Emitted when a position's token is retired: the position
    ///         closed, and the token stays with its holder as a receipt.
    /// @param tokenId The retired token.
    /// @custom:event-category state-change/nft-mutation
    event PositionRetired(uint256 indexed tokenId);

    /// @notice Emitted once, when the Diamond records its PositionNFT core.
    /// @custom:event-category informational/governance
    event PositionNFTSet(address indexed core);
    /// @notice #4365 — this network's position token ids start after `base`
    ///         (chain id * 10^10). Emitted once, at deploy.
    event PositionTokenIdBaseSet(uint256 base);

    // Custom errors for clarity and gas efficiency.
    error NotAuthorized();
    error PositionNFTNotForThisDiamond(address core, address itsDiamond);
    /// @notice #3526 — a position may not leave an account a primary
    ///         replacement retired, except to the wallet that replaced it.
    error TransferFromRetiredAccount(address from, address to);
    /// @notice #3246 part 2 — a position may not leave a recovered account.
    error TransferFromRecoveredAccount(address from, address to);

    /**
     * @notice Record the PositionNFT core and seed the default artwork. Once,
     *         at deploy.
     * @dev    The core must name THIS Diamond as its minter, so a core built
     *         for another Diamond cannot be wired by mistake. The collection's
     *         name and symbol are the core's constructor constants.
     *         Image URIs: only the two per-side defaults seed here; granular
     *         per-(status, isLender) overrides are set afterwards via
     *         `setImageURIForStatus` (or `ConfigureNFTImageURIs.s.sol`). The
     *         default is the Vaipakam logo served from the website
     *         (`apps/www/public/nft/position.jpg`; the same bytes are pinned
     *         on IPFS as QmaejkrKx9e9AHZUVPojuANYRwzsskXbRcghvEX45N1dAn).
     *         Operators may rotate it later through `setDefaultImage`.
     * @param core The PositionNFT contract.
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function initializeNFT(address core) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        address itsDiamond = IPositionNFTCore(core).diamond();
        if (itsDiamond != address(this)) revert PositionNFTNotForThisDiamond(core, itsDiamond);
        LibPositionNFT.setCore(core);
        LibPositionNFT.ERC721Storage storage es = LibPositionNFT._storage();
        string memory defaultImage =
            "https://vaipakam.com/nft/position.jpg";
        es.defaultLenderImage = defaultImage;
        es.defaultBorrowerImage = defaultImage;
        es.initialized = true;
        emit PositionNFTSet(core);
    }

    /// @notice The PositionNFT core (0 before {initializeNFT}).
    function positionNFT() external view returns (address) {
        return LibPositionNFT._storage().core;
    }

    /// @notice #4365 — fix this network's position token id base, once, at
    ///         deploy and before the first id is taken. Ids then run from
    ///         `base + 1`, so the same token contract address on every network
    ///         never shows two positions under one id.
    /// @dev    Refused once set or once any id was taken, for a base that is
    ///         not `block.chainid * 10^10`, and on a network whose range would
    ///         pass 2^53 - 1 (`LibPositionTokenId`). A Diamond that never calls
    ///         it takes ids from 1.
    /// @param base This network's base, `block.chainid * 10^10`.
    function setPositionTokenIdBase(uint256 base) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibPositionTokenId.setBase(LibVaipakam.storageSlot(), base);
        emit PositionTokenIdBaseSet(base);
    }

    /// @notice #4365 — this network's position token id base (0 where never
    ///         set). Ids taken here are above it and below `base + 10^10`.
    function positionTokenIdBase() external view returns (uint256) {
        return LibVaipakam.storageSlot().positionTokenIdBase;
    }

    /// @notice #2529 — the highest position-NFT id ever allocated (equal to
    ///         {positionTokenIdBase} before the first). Ids run from that base
    ///         + 1 and are never reused (#4365).
    /// @dev    Every allocation site (offer creation, loan acceptance, and the
    ///         lender and borrower position handovers in {LibLoan}) takes its
    ///         id through `LibPositionTokenId.next` and mints it in the same
    ///         transaction or reverts, so every id from base + 1 to this value
    ///         was minted once. An id in that range that {isPositionRetired}
    ///         reports was retired (its position closed); an id above it, or at
    ///         or below the base, was never minted here.
    function highestTokenId() external view returns (uint256) {
        return LibVaipakam.storageSlot().nextTokenId;
    }

    /// @notice Whether `tokenId`'s position closed and its token was retired.
    function isPositionRetired(uint256 tokenId) external view returns (bool) {
        return LibPositionNFT.isRetired(tokenId);
    }

    /// @notice The protocol route open on `tokenId` (an offset, a sale, a
    ///         collateral listing, a swap-to-repay intent), or None. A route
    ///         does not stop the token moving; moving it makes the route's
    ///         completion revert, and the route can then only be cancelled.
    function positionRoute(uint256 tokenId) external view returns (LibPositionNFT.RouteReason) {
        return LibPositionNFT.routeOf(tokenId);
    }

    /// @notice #3336 — whether the `reason` route bound to `tokenId` is dead:
    ///         it is no longer the open route, or the position moved since it
    ///         opened. The rule every permissionless teardown of a moved
    ///         position applies ({LibPositionNFT.routeIsDead}), served so a
    ///         keeper finds those flows without a simulation per flow; the
    ///         teardown still decides.
    function isPositionRouteDead(uint256 tokenId, LibPositionNFT.RouteReason reason) external view returns (bool) {
        return LibPositionNFT.routeIsDead(tokenId, reason);
    }

    // ==================== The core's transfer check ====================

    /**
     * @notice The PositionNFT core's transfer check: called by the core on
     *         every transfer (never on a mint), after it recorded the move. A
     *         revert refuses the transfer; nothing here can move a token.
     * @dev    The rules:
     *         - #821 / #1123 FREEZE-AT-SOURCE: no position moves into or out of
     *           a sanctions-flagged wallet (fail-closed through the
     *           confirmed-flagged registry, so not `view`).
     *         - #3526: no position leaves an account a primary replacement
     *           retired, except to the wallet that replaced it.
     *         - #2342: a terminal loan's fee-tier exclusion is re-derived for
     *           the new holder. This is the one-way transfer ping the owner
     *           allowed (2026-11-07) where a time-accrued record must follow
     *           the holder.
     *         Guarded: a position transfer made while any Diamond call is in
     *         progress (a receiver hook re-entering) reverts, as the guarded
     *         in-Diamond transfer did. The core calls this BEFORE a safe
     *         transfer's receiver hook, with the new owner already recorded;
     *         by the time the hook runs this guard is released, so the hook
     *         may call the Diamond, but the move it reacts to is final.
     */
    function checkPositionTransfer(address, address from, address to, uint256 tokenId) external nonReentrant {
        if (msg.sender != LibPositionNFT._storage().core) revert NotAuthorized();
        // THE move rule (LibPositionMoveVerdict): the worth read lists the
        // same refusals from the same function, so the two cannot drift.
        bytes[] memory refused = LibPositionMoveVerdict.refusals(tokenId, from, to);
        if (refused.length != 0) {
            bytes memory first = refused[0];
            // `first` is a memory bytes this function holds; the block reads
            // only inside it and ends the call.
            assembly ("memory-safe") {
                revert(add(first, 0x20), mload(first))
            }
        }
        // The writing half of the sanctions screen: refuses exactly when the
        // verdict's read-only predicate did (so never here), and self-heals a
        // stale registry entry on a clean read.
        LibVaipakam.assertPositionMoveNotSanctioned(from, to);
        uint256 loanId = LibPositionNFT._storage().loanIds[tokenId];
        _releaseMark(loanId, tokenId, from);
        _syncTierExclusion(loanId);
        _stampLenderEntry(tokenId, to, true);
        LibSettingsVersion.markUsed(to); // VLT-751
    }

    // ─── #3413 transfer cooldown ─────────────────────────────────────────

    /// @notice A position may not move in the block value last left it, nor
    ///         until `readyAt`.
    error PositionCoolingDown(uint256 tokenId, uint64 valueOutBlock, uint64 readyAt);
    /// @notice A position token may not be moved into a user vault: a vault
    ///         cannot claim, so the position's payouts would be stranded.
    error PositionToVault(address vault);
    /// @notice A cooldown outside {LibPositionNFT.MIN_TRANSFER_COOLDOWN_SEC}..
    ///         {LibPositionNFT.MAX_TRANSFER_COOLDOWN_SEC}.
    error InvalidPositionTransferCooldown(uint32 sec);
    /// @notice The transfer cooldown changed.
    event PositionTransferCooldownSet(uint32 sec);

    /**
     * @notice Set how long a position NFT may not move after value leaves its
     *         position (#3413). A payout to the holder, a collateral
     *         withdrawal or a terms change stamps the position; its token
     *         may then not move in that block, nor for this many seconds.
     *         Every marketplace fill of a seller who emptied the position
     *         just before it therefore reverts.
     * @dev    Admin only (the timelocked admin role). Bounded to
     *         1..600 seconds; the default, until set, is 60 (#3710).
     */
    function setPositionTransferCooldownSec(uint32 sec) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        if (sec < LibPositionNFT.MIN_TRANSFER_COOLDOWN_SEC || sec > LibPositionNFT.MAX_TRANSFER_COOLDOWN_SEC) {
            revert InvalidPositionTransferCooldown(sec);
        }
        LibPositionNFT._storage().transferCooldownSec = sec;
        emit PositionTransferCooldownSet(sec);
    }

    /// @notice #3710 — a long wait outside {LibPositionNFT.MIN_OWN_MOVE_WAIT_SEC}..
    ///         {LibPositionNFT.MAX_OWN_MOVE_WAIT_SEC}.
    error InvalidPositionOwnMoveWait(uint32 sec);
    /// @notice #3710 — the wait after the holder's own move changed.
    event PositionOwnMoveWaitSet(uint32 sec);

    /**
     * @notice Set how long a position NFT may not move after its holder's own
     *         move for itself (#3710): a payout to the position the caller
     *         holds (a collateral withdrawal, a claim) or a change to the
     *         caller's own offer. Long enough for marketplaces to act on the
     *         metadata refresh before anyone can buy at a stale figure.
     * @dev    Admin only (the timelocked admin role). Bounded to 60..3600
     *         seconds; the default, until set, is 900.
     */
    function setPositionOwnMoveWaitSec(uint32 sec) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        if (sec < LibPositionNFT.MIN_OWN_MOVE_WAIT_SEC || sec > LibPositionNFT.MAX_OWN_MOVE_WAIT_SEC) {
            revert InvalidPositionOwnMoveWait(sec);
        }
        LibPositionNFT._storage().ownMoveWaitSec = sec;
        emit PositionOwnMoveWaitSet(sec);
    }

    /// @notice #3710 — mark offers `offerA` and `offerB`'s own tokens (0 =
    ///         none): a change to an offer, a match drawing on it, or its end.
    ///         Each token's state number goes up and it takes the short wait,
    ///         or the long one when the caller of the action holds it; one
    ///         ERC-4906 refresh covers both.
    /// @dev    Diamond-internal: reached only by self-call
    ///         ({LibPositionNFT.markOffersValueOut}), so the mark is compiled
    ///         once rather than into every match host.
    function markOfferPositions(uint256 offerA, uint256 offerB) external {
        _enforceAuthorizedCaller();
        LibPositionNFT.markOffersValueOutHere(offerA, offerB);
    }

    /// @notice #3710 — the wait after the holder's own move, in seconds, and
    ///         its bounds.
    function positionOwnMoveWaitSec() external view returns (uint32 sec, uint32 minSec, uint32 maxSec) {
        return (
            LibPositionNFT.ownMoveWaitSec(), LibPositionNFT.MIN_OWN_MOVE_WAIT_SEC, LibPositionNFT.MAX_OWN_MOVE_WAIT_SEC
        );
    }

    /// @notice The transfer cooldown in force, in seconds, and its bounds.
    function positionTransferCooldownSec() external view returns (uint32 sec, uint32 minSec, uint32 maxSec) {
        return (
            LibPositionNFT.transferCooldownSec(),
            LibPositionNFT.MIN_TRANSFER_COOLDOWN_SEC,
            LibPositionNFT.MAX_TRANSFER_COOLDOWN_SEC
        );
    }

    /**
     * @notice `tokenId`'s position state (#3710): its state number (how many
     *         times value has left the position; it only goes up), the block
     *         of the latest value-out (the token may not move in it) and the
     *         earliest time the token may move after it. All 0 when nothing
     *         has left it. A loan token reads its loan; only an offer's own
     *         token reads the offer. A price for a position is a price for
     *         one state number: commit to it with the price, and check it at
     *         the fill with {requirePositionState}.
     */
    function positionState(uint256 tokenId)
        external
        view
        returns (uint256 stateNumber, uint64 valueOutBlock, uint64 readyAt)
    {
        return LibPositionNFT.stateOf(tokenId);
    }

    /**
     * @notice Revert `PositionStateChanged(tokenId, expected, current)` unless
     *         `tokenId`'s state number is `expected` (#3710). Anyone may call
     *         it; it changes nothing. An order or a contract that agreed a
     *         price for one state calls it at the fill.
     */
    function requirePositionState(uint256 tokenId, uint256 expected) external view {
        LibPositionNFT.requireState(tokenId, expected);
    }

    /// @dev The frozen-payout record of the side this token holds ends
    ///      with the wallet it names, once that wallet has read clean. A
    ///      position leaves its holder in two ways only, the token moving or
    ///      being retired (a sale, a takeover and a handover retire it and
    ///      mint the next holder's), so both ask here. A sale records the
    ///      seller's interest first, which still reads the record. An offer's
    ///      token names no loan and is skipped.
    function _releaseMark(uint256 loanId, uint256 tokenId, address from) private {
        if (loanId == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (tokenId == loan.lenderTokenId) LibSanctionedLock.releaseMarkOnMove(s, loanId, true, from);
        else if (tokenId == loan.borrowerTokenId) LibSanctionedLock.releaseMarkOnMove(s, loanId, false, from);
    }

    /**
     * @dev #2342 — a position changing hands on a TERMINAL loan changes who
     *      its owed VPFI belongs to, so re-derive the loan's fee-tier
     *      exclusion (`EncumbranceMutateFacet.syncTierExclusion`): selling the
     *      claim moves the VPFI out of the stored party's tier, selling it
     *      back to the stored party returns it. Run after the move (and after
     *      a safe transfer's receiver hook, which cannot re-enter this
     *      guarded facet). Also called from {retirePosition}, where the holder
     *      becomes nobody. An Active loan has no exclusion (#2342 scope); a
     *      FallbackPending loan's exclusion (#1566 slice 2: its VPFI fallback
     *      custody row) is charged to the stored `loan.borrower` whoever
     *      holds either position, so a transfer cannot change it; and an
     *      offer NFT has no loan. All three skip the call.
     */
    function _syncTierExclusion(uint256 loanId) private {
        if (loanId == 0) return;
        LibVaipakam.LoanStatus st = LibVaipakam.storageSlot().loans[loanId].status;
        if (
            st == LibVaipakam.LoanStatus.Active ||
            st == LibVaipakam.LoanStatus.FallbackPending
        ) return;
        (bool ok, bytes memory ret) = address(this).call(
            abi.encodeWithSelector(LibEncumbrance.TIER_EXCLUSION_SYNC_SELECTOR, loanId)
        );
        LibRevert.bubbleOnFailureTyped(ok, ret, bytes4(0));
    }

    /**
     * @dev #3562 — `holder` takes the lender position `tokenId` stands for:
     *      record their fee-discount standing at entry. The one path to the
     *      one writer ({VPFIDiscountAccumulatorFacet.stampLenderEntry}): every
     *      way a loan's lender token gets a holder (minted for a loan, an
     *      offer's token becoming a loan's, a transfer) passes here.
     *      `carryLower` is true for a plain transfer, which splits no interest
     *      and so can only keep or lower the recorded figure. Skipped for an
     *      offer's own token, a borrower token, and a RETIRED token: a sale
     *      retires the seller's old lender token but leaves it transferable,
     *      and moving that receipt must not overwrite the live holder's
     *      record. A failed stamp reverts the move, so no holder can take the
     *      position unrecorded.
     */
    function _stampLenderEntry(uint256 tokenId, address holder, bool carryLower) private {
        LibPositionNFT.ERC721Storage storage es = LibPositionNFT._storage();
        uint256 loanId = es.loanIds[tokenId];
        if (loanId == 0 || !es.isLenderRoles[tokenId] || LibPositionNFT.isRetired(tokenId)) return;
        (bool ok, bytes memory ret) = address(this).call(
            abi.encodeWithSelector(VPFIDiscountAccumulatorFacet.stampLenderEntry.selector, loanId, holder, carryLower)
        );
        LibRevert.bubbleOnFailureTyped(ok, ret, bytes4(0));
    }

    // ==================== Vaipakam NFT Logic ====================

    /**
     * @notice Mints a new position NFT at the core for an offer or loan
     *         participant, and records what the position is.
     * @dev Callable only by authorized facets (e.g., OfferFacet via Diamond).
     *      A token minted to a holder under the core's holder lock (protected
     *      account mode) is locked from the start.
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function mintNFT(
        address to,
        uint256 tokenId,
        uint256 offerId,
        uint256 loanId,
        bool isLender,
        LibVaipakam.LoanPositionStatus initialStatus
    ) external {
        _enforceAuthorizedCaller();
        LibPositionNFT.ERC721Storage storage es = LibPositionNFT._storage();
        es.nftStatuses[tokenId] = initialStatus;
        es.offerIds[tokenId] = offerId;
        es.loanIds[tokenId] = loanId;
        es.isLenderRoles[tokenId] = isLender;
        LibPositionNFT.mint(to, tokenId);
        LibSettingsVersion.markUsed(to); // VLT-751: a position, or an offer posted
        // #3710 — a loan's token waits from the loan's start like its
        // other side (the principal or the position just moved).
        if (loanId != 0) LibPositionNFT.markTokenValueOut(tokenId);
        _stampLenderEntry(tokenId, to, false);

        emit NFTMinted(tokenId, to, isLender ? "Lender" : "Borrower");
    }

    /**
     * @notice Updates the status of an existing Vaipakam NFT.
     * @dev Callable only by authorized facets.
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function updateNFTStatus(
        uint256 tokenId,
        uint256 loanId,
        LibVaipakam.LoanPositionStatus newStatus
    ) external {
        _enforceAuthorizedCaller();
        LibPositionNFT.ERC721Storage storage es = LibPositionNFT._storage();
        // #3413 — an offer's own token becoming a loan's token (a direct
        // accept): the offer's deposit became a loan and the borrower side
        // took its principal, so the new loan's tokens cool down.
        bool becomesLoanToken = loanId != 0 && es.loanIds[tokenId] == 0;
        if (becomesLoanToken) {
            LibPositionNFT.markLoanValueOut(loanId);
            // #3710 — and this token itself, which the loan may not name yet:
            // its kind changed, so its state number goes up.
            LibPositionNFT.markTokenValueOut(tokenId);
        }
        es.nftStatuses[tokenId] = newStatus;
        es.loanIds[tokenId] = loanId;
        // #3710 — the status is a rendered figure: refresh the token (the
        // mark above already did when it became a loan token).
        if (!becomesLoanToken) LibPositionNFT.refreshTokens(tokenId, 0);
        // #3562 — the offer's holder takes the loan's lender position here.
        if (becomesLoanToken) {
            _stampLenderEntry(tokenId, LibPositionNFT.core().holderOf(tokenId), false);
        }

        emit NFTStatusUpdated(tokenId, newStatus);
    }

    /**
     * @notice Retire a position's token after the position closed (its final
     *         claim, a cancelled offer, a position handed to a new token).
     * @dev    Callable only by authorized facets. The core never burns: the
     *         token stays with its holder as a receipt, and every Diamond
     *         holder read treats it as gone ({LibPositionNFT.ownerOf} reverts,
     *         {LibPositionNFT.holderOrZero} reads 0), exactly as a burned token
     *         read before #3205. Its offer, loan and side are kept so the
     *         receipt still renders; a status naming a live position becomes
     *         LoanClosed, and the position summary shows no live figures for
     *         it. Idempotent.
     *
     *         A closed loan's two positions end together: retiring one
     *         side's token retires the other's too once that side has
     *         nothing left to claim, so a loan that settles leaves no
     *         position reading as live. A side still owed something keeps
     *         its token until its own claim.
     */
    function retirePosition(uint256 tokenId) external {
        _enforceAuthorizedCaller();
        _retire(tokenId);
    }

    /**
     * @notice Retire the own position token of each of the two offers that is
     *         now terminal (accepted, fully filled or dust-closed), and drop
     *         its open-offer entry. Callable only by authorized facets: the
     *         matcher calls it once per match, after its post-match accounting.
     * @dev    #3205 — one position token per loan side, never shared. A match
     *         slice never takes an offer's own token (each slice's loan gets
     *         its own creator-side token, minted in `LoanFacet`), so an
     *         offer's own token belongs to the offer alone and closes with it.
     *         An offer still open, or with no token, is left alone. Idempotent.
     */
    function retireTerminalOfferTokens(uint256 offerIdA, uint256 offerIdB) external {
        _enforceAuthorizedCaller();
        _retireIfTerminal(offerIdA);
        _retireIfTerminal(offerIdB);
    }

    function _retireIfTerminal(uint256 offerId) private {
        // #3851 — id 0 is a side built in the call, which has no token.
        if (offerId == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage o = s.offers[offerId];
        uint256 tokenId = o.positionTokenId;
        if (!o.accepted || tokenId == 0 || LibPositionNFT.isRetired(tokenId)) return;
        delete s.offerIdByPositionTokenId[tokenId];
        _retire(tokenId);
    }

    function _retire(uint256 tokenId) private {
        LibPositionNFT.ERC721Storage storage es = LibPositionNFT._storage();
        if (es.retired[tokenId]) return;
        // Only a minted token is retired: an id retired before its mint would
        // be born closed.
        address holder = LibPositionNFT.core().holderOf(tokenId);
        if (holder == address(0)) revert LibPositionNFT.ERC721NonexistentToken(tokenId);
        _releaseMark(es.loanIds[tokenId], tokenId, holder);

        // #569 — LIEN LIFECYCLE = BORROWER-POSITION-NFT LIFECYCLE.
        // The collateral lien is created when the borrower position NFT is
        // minted (loan-init) and must not outlive it. Releasing here is the
        // single STRUCTURAL backstop guaranteeing a lien can never survive
        // its borrower NFT — the whole class of "a terminal released the
        // lien early / a return-leg forgot to release" bugs (Codex #572
        // r4–6) cannot survive it. Gated on a TERMINAL loan status so it
        // fires only on a genuine CLOSE-retire, NOT on an obligation-transfer
        // re-key (which retires the OLD borrower token while the loan stays
        // Active and the lien is being re-keyed to the NEW borrower —
        // status gate is order-independent vs the re-key's token swap).
        // Idempotent + ERC20-only: a no-op on already-released liens,
        // lender positions, offer NFTs (loanId 0), Active/FallbackPending
        // loans, and NFT-rental loans (never liened, D-1).
        uint256 retiredLoanId = es.loanIds[tokenId];
        if (retiredLoanId != 0 && !es.isLenderRoles[tokenId]) {
            LibVaipakam.LoanStatus st = LibVaipakam
                .storageSlot()
                .loans[retiredLoanId]
                .status;
            if (
                st != LibVaipakam.LoanStatus.Active &&
                st != LibVaipakam.LoanStatus.FallbackPending
            ) {
                LibEncumbrance.releaseCollateralLien(retiredLoanId);
            }
        }

        LibPositionNFT.retire(tokenId);
        // The receipt must not read as a live position on a marketplace: a
        // status that still names an open offer or loan becomes LoanClosed
        // (no claim rights). A terminal status (repaid, defaulted, liquidated)
        // is kept, so the receipt still says how the position ended.
        LibVaipakam.LoanPositionStatus st = es.nftStatuses[tokenId];
        if (
            st == LibVaipakam.LoanPositionStatus.OfferCreated
                || st == LibVaipakam.LoanPositionStatus.LoanInitiated
                || st == LibVaipakam.LoanPositionStatus.LoanFallbackPending
        ) {
            es.nftStatuses[tokenId] = LibVaipakam.LoanPositionStatus.LoanClosed;
            emit NFTStatusUpdated(tokenId, LibVaipakam.LoanPositionStatus.LoanClosed);
        }

        // #2342 — the side's holder is now nobody, so nothing on it can stay
        // excluded. Normally a no-op (the claim released the records first);
        // it clears the charge if anything was left.
        _syncTierExclusion(retiredLoanId);

        emit PositionRetired(tokenId);
        _retireFinishedCounterpart(es, retiredLoanId, tokenId);
    }

    /// @dev The other side of a closed loan, once it is finished: nothing for
    ///      it to claim, so no claim of its own would ever retire it. Skipped
    ///      while the loan is open (a handover or a sale retires one side's
    ///      token and the loan runs on), and for a token the loan no longer
    ///      names. `_retire` returns at once for a token already retired, so
    ///      the two sides cannot call each other in a loop.
    function _retireFinishedCounterpart(LibPositionNFT.ERC721Storage storage es, uint256 loanId, uint256 tokenId)
        private
    {
        if (loanId == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (!LibCloseoutFreeze.borrowerClaimableStatus(loan.status)) return;
        uint256 other;
        if (tokenId == loan.lenderTokenId) {
            if (LibCloseoutFreeze.borrowerSideOpen(s, loanId)) return;
            other = loan.borrowerTokenId;
        } else if (tokenId == loan.borrowerTokenId) {
            if (!LibCloseoutFreeze.lenderSideDone(s, loanId, loan)) return;
            other = loan.lenderTokenId;
        } else {
            return;
        }
        if (es.retired[other] || LibPositionNFT.core().holderOf(other) == address(0)) return;
        _retire(other);
    }

    // ==================== EIP-2981 Royalties ====================

    /// @notice Emitted when the collection's default royalty policy is updated.
    /// @custom:event-category informational/governance
    event RoyaltyUpdated(address indexed receiver, uint96 royaltyBps);

    error InvalidRoyalty();

    /**
     * @notice EIP-2981 royalty info for secondary sales of Vaipakam NFTs.
     * @dev NFT marketplaces call this (per the EIP-2981 standard) to honour
     *      collection royalties. A single default policy applies to every
     *      tokenId in the collection.
     * @param salePrice The sale price the marketplace is settling.
     * @return receiver Address that should receive the royalty.
     * @return royaltyAmount Absolute royalty amount (salePrice * bps / 10_000).
     */
    function royaltyInfo(uint256 /* tokenId */, uint256 salePrice)
        external
        view
        returns (address receiver, uint256 royaltyAmount)
    {
        LibPositionNFT.ERC721Storage storage es = LibPositionNFT._storage();
        receiver = es.royaltyReceiver;
        royaltyAmount = receiver == address(0)
            ? 0
            : (salePrice * uint256(es.royaltyBps)) / 10_000;
    }

    /**
     * @notice Updates the collection's default royalty policy.
     * @dev Admin-only. Capped at 10% (1000 bps) to keep secondary markets
     *      listable. Setting `receiver = address(0)` disables royalties.
     */
    function setDefaultRoyalty(address receiver, uint96 royaltyBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (royaltyBps > 1000) revert InvalidRoyalty();
        LibPositionNFT.ERC721Storage storage es = LibPositionNFT._storage();
        es.royaltyReceiver = receiver;
        es.royaltyBps = royaltyBps;
        emit RoyaltyUpdated(receiver, royaltyBps);
    }

    /// @notice Raw enum accessor (preferred programmatic API).
    function nftStatusOf(
        uint256 tokenId
    ) external view returns (LibVaipakam.LoanPositionStatus) {
        return LibPositionNFT._storage().nftStatuses[tokenId];
    }

    // Internal helpers

    /// @dev Enforces that the caller is an authorized facet (via Diamond proxy).
    function _enforceAuthorizedCaller() internal view {
        if (msg.sender != address(this)) {
            revert NotAuthorized();
        }
    }
}
