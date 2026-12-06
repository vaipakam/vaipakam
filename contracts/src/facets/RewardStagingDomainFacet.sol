// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibRewardCustody} from "../libraries/LibRewardCustody.sol";
import {LibRewardStaging} from "../libraries/LibRewardStaging.sol";
import {LibInteractionRewards} from "../libraries/LibInteractionRewards.sol";
import {LibRewardSanctions} from "../libraries/LibRewardSanctions.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title RewardStagingDomainFacet
 * @notice 3b-ii-A2-ii (#2305) — the lifecycle entries of a multi-chunk claim
 *         DOMAIN ({LibVaipakam.StagingDomain}): a claim whose pending armed
 *         days exceed one settlement chunk is PREPARED by the claim walk (one
 *         day record per day, nothing paid) and then, through these
 *         permissionless pages, RESERVED day by day from the live sources and
 *         the cap headroom, RESOLVED in day order once every day is reserved,
 *         or UNWOUND past its deadline or on the claimant's cancel. Hosted on
 *         its own facet: `RewardStagingFacet` carries the record machinery
 *         and sits within 2.4 KB of EIP-170.
 * @dev    Every value movement here is a record's own — a page of this facet
 *         only chooses which record's page runs; the records' events name the
 *         moves. The domain's own events name its phases, its cursor stops
 *         and its clearing.
 */
contract RewardStagingDomainFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    /// @notice A2-ii domain events the staging library emits through this
    ///         facet's entries, declared here for the exported ABI.
    event StagingDomainOpened(bytes32 indexed domainKey, address indexed user, uint8 side, uint64 firstDay, uint64 lastDay, uint256 chunks);
    event StagingDomainPhase(bytes32 indexed domainKey, uint8 phase);
    event StagingDomainReserveStopped(bytes32 indexed domainKey, uint64 day);
    event StagingDomainCleared(bytes32 indexed domainKey, bool paid);
    event StagingDomainDeadlineSet(bytes32 indexed domainKey, uint64 deadline);
    event LegacySliceConsumed(uint256 indexed entryId, uint256 epochFresh);
    event LegacySliceDomainOpened(uint256 indexed entryId, bytes32 indexed domainKey, uint64 firstDay, uint64 lastDay);

    /// @notice One reservation page of the domain under `domainKey`
    ///         ({LibRewardStaging.reserveDomainPage}). Permissionless.
    function reserveDomainPage(bytes32 domainKey) external nonReentrant whenNotPaused returns (bool done) {
        return LibRewardStaging.reserveDomainPage(LibVaipakam.storageSlot(), domainKey);
    }

    /// @notice One resolution page ({LibRewardStaging.resolveDomainPage}). Permissionless.
    function resolveDomainPage(bytes32 domainKey) external nonReentrant whenNotPaused returns (bool done) {
        return LibRewardStaging.resolveDomainPage(LibVaipakam.storageSlot(), domainKey);
    }

    /// @notice One unwind page ({LibRewardStaging.unwindDomainPage}): past the
    ///         deadline anyone, before it only the claimant.
    function unwindDomainPage(bytes32 domainKey) external nonReentrant returns (bool done) {
        return LibRewardStaging.unwindDomainPage(LibVaipakam.storageSlot(), domainKey, msg.sender);
    }

    /// @notice The claimant binds the venue the domain's days deliver to, while
    ///         the domain is still staging.
    function setDomainVenue(bytes32 domainKey, LibVaipakam.RewardDelivery venue) external nonReentrant {
        LibRewardStaging.setDomainVenue(LibVaipakam.storageSlot(), domainKey, msg.sender, venue);
    }

    /// @notice One step of entry `entryId`'s LEGACY-SLICE domain (A2-ii (c)):
    ///         a preparation page while the window is not prepared, a
    ///         consumption page once it is; permissionless, so anyone may
    ///         drive a slice home ahead of its settlement. Reverts when the
    ///         slice has no pending domain (not listed, or already consumed).
    function stepLegacySlice(uint256 entryId) external nonReentrant whenNotPaused returns (bool consumed) {
        return LibRewardStaging.legacySliceStep(LibVaipakam.storageSlot(), entryId);
    }

    /// @notice The legacy slice's gate, hosted here (A2-ii (c); EIP-170): every
    ///         settlement site — the claim's entry loop, the forfeit sweep, the
    ///         expiry sweep — reaches it by Diamond self-call, so the slice's
    ///         domain machinery is compiled into one facet. Gated to the
    ///         Diamond; no reentrancy guard or pause check of its own — the
    ///         settlement that calls it carries both.
    function legacySliceEpochsInternal(uint256 entryId) external returns (bool ready, uint256 epochFresh, bool stepped) {
        if (msg.sender != address(this)) revert RewardCustodyOnlyDiamondInternal(msg.sender);
        return LibRewardStaging.legacySliceEpochs(LibVaipakam.storageSlot(), entryId);
    }

    /// @notice The legacy slice's settle, hosted here (A2-ii (c); EIP-170): the
    ///         settlement site that pays the slice reaches it by Diamond
    ///         self-call right before it routes the legs. Gated to the Diamond.
    ///
    ///         #1566 sanctions rule (owner 2026-10-14) — for a slice that pays
    ///         its owner `slice`, it also returns the part over `[startDay, hi)`
    ///         the owner earned while a CONFIRMED flag stood
    ///         ({LibInteractionRewards.legacyWindowShareFull}), which the caller
    ///         forfeits: hosted with the settle the claim walk already reaches,
    ///         so the walk (at EIP-170) carries no copy of the window loop. Zero
    ///         for `slice == 0` (a forfeit, an expiry or an empty window) or an
    ///         owner with no sanctions history.
    function legacySliceSettledInternal(uint256 entryId, uint256 hi, uint256 slice) external returns (uint256) {
        if (msg.sender != address(this)) revert RewardCustodyOnlyDiamondInternal(msg.sender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibRewardStaging.legacySliceSettled(s, entryId);
        LibVaipakam.RewardEntry storage e = s.rewardEntries[entryId];
        if (slice == 0 || !LibRewardSanctions.hasSanctionsHistory(s, e.user)) return 0;
        // The window loop runs on the sanctions host (this facet sits at EIP-170).
        (bool ok, bytes memory ret) = address(this).staticcall(
            abi.encodeWithSignature(
                "rewardSanctionsLegacyWindowShare(uint256,uint256,uint256,uint256)", entryId, e.startDay, hi, slice
            )
        );
        if (!ok || ret.length < 32) revert RewardCustodyCallFailed();
        return abi.decode(ret, (uint256));
    }

    /// @notice #1566 host split — the claim's LEGACY (pre-`D*`) slices for
    ///         `user` ({LibInteractionRewards.settleLegacySlices}), run for the
    ///         claim body on `RewardClaimFacet`, which reaches it by Diamond
    ///         self-call before it walks the armed days. Hosted here, beside the
    ///         legacy slice's domain and settle it drives. Gated to the Diamond.
    /// @return res         The slices' legs.
    /// @return backingRoom The live backing room, read before the slices moved
    ///                     anything (Codex #2276), for the walk.
    function epochSettleLegacySlices(address user)
        external
        returns (LibInteractionRewards.ClaimEntriesResult memory res, uint256 backingRoom)
    {
        if (msg.sender != address(this)) revert RewardCustodyOnlyDiamondInternal(msg.sender);
        return LibInteractionRewards.settleLegacySlices(user);
    }

    // The domain, legacy-slice, batch-window and staging-record reads moved to
    // {RewardStagingViewFacet} in #3902 (EIP-170 room); they are NOT on this
    // facet any more.
}
