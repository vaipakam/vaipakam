// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanTerms} from "../libraries/LibLoanTerms.sol";
import {LibAdvance} from "../libraries/LibAdvance.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibStandingInstructions} from "../libraries/LibStandingInstructions.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {LibAutoExtend} from "../libraries/LibAutoExtend.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibIntentTerms} from "../libraries/LibIntentTerms.sol";
import {StandingInstructionPlanFacet} from "./StandingInstructionPlanFacet.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibSettingsLoosening} from "../libraries/LibSettingsLoosening.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";

/**
 * @title AutoLifecycleSettingsFacet
 * @author Vaipakam Developer Team
 * @notice T-092 Phase 1 — the consent surface for auto-lend, auto-refinance
 *         and auto-extend: each user's and each position's settings, and the
 *         reads of them. Nothing here moves funds or changes a loan.
 *
 *         The executors read these settings elsewhere: the auto-refinance
 *         caps bind every refinance-tagged offer at create and at accept or
 *         match (`LibAutoRefinanceCheck`); `AutoLifecycleFacet`'s
 *         `extendLoanInPlace` reads both sides' extend caps; auto-lend is
 *         pure dapp-side (the flag is an opt-in marker the dapp reads to
 *         decide whether to post a standing offer when a vault deposit
 *         lands).
 *
 * @dev    Split out of `AutoLifecycleFacet` in #3410, along the settings /
 *         execution seam: that facet had reached 79 bytes under EIP-170,
 *         less than the loan clock's sequencer-outage read costs, so every
 *         queued change to the extension executor was undeployable (the
 *         #1780 / #1835 / #2416 condition again). Same storage, same
 *         Diamond, same selectors, events and errors; only the runtime
 *         bytecode is separate. The two share no behaviour across a call,
 *         so a refresh of either alone runs no half-old flow.
 *
 *         Sanctions gating: every setter is a state-mutating user-initiated
 *         entry point with no fund flow, so Tier-1 hard-reverts on
 *         `msg.sender` (CLAUDE.md "Tier-1 / Tier-2 split"), as
 *         `VPFIDiscountFacet.setVPFIDiscountConsent` does.
 */
contract AutoLifecycleSettingsFacet is DiamondReentrancyGuard, DiamondPausable {
    // ─── Events ──────────────────────────────────────────────────────
    /// @notice Emitted when a borrower toggles the "auto-populate
    ///         refinance caps on every new loan" convenience flag.
    /// @custom:event-category state-change/consent
    event AutoOptInOnNewLoanChanged(address indexed user, bool enabled);

    /// @notice Emitted when a user updates their default per-loan
    ///         refinance caps. These are copied into a loan's
    ///         `autoRefinanceCaps[loanId]` at init time when the user
    ///         has `autoOptInOnNewLoan` enabled.
    /// @custom:event-category state-change/consent
    event DefaultAutoRefinanceCapsChanged(
        address indexed user,
        bool enabled,
        uint16 maxRateBps,
        uint64 maxNewExpiry
    );

    /// @notice Emitted when a borrower updates per-loan refinance caps.
    /// @custom:event-category state-change/consent
    event AutoRefinanceCapsChanged(
        uint256 indexed loanId,
        address indexed borrower,
        bool enabled,
        uint16 maxRateBps,
        uint64 maxNewExpiry
    );

    /// @notice Emitted when a borrowing's owner updates the borrowing's
    ///         extension limits (Borrowing A ruling 2), which bind every loan
    ///         that counts in it.
    /// @custom:event-category state-change/consent
    event AutoExtendBorrowerCapsChanged(
        uint256 indexed borrowingId,
        address indexed owner,
        address setBy,
        bool enabled,
        uint16 minRateBps,
        uint16 maxRateBps,
        uint64 maxNewExpiry,
        uint256 maxExtensionFee,
        uint64 settingsVersion
    );

    /// @notice #3934 (K3) — a borrowing's term after continuing changed:
    ///         the base term its loans run for after an extension. `termDays`
    ///         is the value in effect; `isDefault` says it is the default
    ///         because none is chosen.
    /// @custom:event-category state-change/consent
    event TermAfterContinuingSet(
        uint256 indexed borrowingId,
        address indexed owner,
        address setBy,
        uint16 termDays,
        bool isDefault,
        uint64 settingsVersion
    );

    /// @notice Emitted when the lender side updates per-loan extend caps.
    /// @custom:event-category state-change/consent
    event AutoExtendLenderCapsChanged(
        uint256 indexed loanId,
        address indexed lender,
        bool enabled,
        uint16 minRateBps,
        uint16 maxRateBps,
        uint64 maxNewExpiry
    );

    // ─── Errors ──────────────────────────────────────────────────────

    /// @notice Returned when caps are nonsensical (min > max, expiry in past, etc.).
    /// @notice #3681 — the loan's due date already has a plan: the
    ///         holder's "repay at the due date" standing instruction. Clear it
    ///         first (`StandingInstructionFacet.clearStandingInstructions`).
    error DueDatePlanExists(uint256 loanId);
    error InvalidCaps();
    /// @notice #3934 (K3) — a term after continuing must be one of the base
    ///         terms the instant market offers ({LibAutoExtend.isBaseTerm}),
    ///         or 0 for the default.
    error TermNotABaseTerm(uint16 termDays);
    /// @notice Returned when the loan isn't Active.
    error LoanNotActive();

    // ─── Auto-refinance (per-user convenience + per-loan caps) ───────

    /// @notice Toggle the borrower convenience flag: when true, every
    ///         loan the user originates as borrower has its per-loan
    ///         `autoRefinanceCaps` auto-populated from
    ///         `defaultAutoRefinanceCaps[user]` at init time.
    function setAutoOptInOnNewLoan(bool enabled)
        external
        nonReentrant
        whenNotPaused
    {
        LibTerms.requireSettingForOpening(msg.sender, enabled);
        LibVaipakam.storageSlot().autoOptInOnNewLoan[msg.sender] = enabled;
        emit AutoOptInOnNewLoanChanged(msg.sender, enabled);
    }

    function getAutoOptInOnNewLoan(address user) external view returns (bool) {
        return LibVaipakam.storageSlot().autoOptInOnNewLoan[user];
    }

    /// @notice Set the per-user default refinance caps copied into
    ///         every new loan when `autoOptInOnNewLoan` is set.
    function setDefaultAutoRefinanceCaps(
        bool enabled,
        uint16 maxRateBps,
        uint64 maxNewExpiry
    ) external nonReentrant whenNotPaused {
        LibTerms.requireSettingForOpening(msg.sender, enabled);
        if (enabled) {
            // Cap sanity. maxNewExpiry == 0 is allowed when disabled
            // (it's just a marker); when enabled it must be a future
            // timestamp. maxRateBps == 0 is permitted — a borrower
            // may legitimately consent only to a 0% refinance. But
            // values above the protocol's MAX_INTEREST_BPS ceiling
            // make the cap meaningless (no valid offer can exceed
            // it), so reject them — protects against Codex round-3
            // P2 the borrower-believes-cap-binds vs. it-doesn't case.
            if (maxNewExpiry <= block.timestamp) revert InvalidCaps();
            if (uint256(maxRateBps) > LibVaipakam.MAX_INTEREST_BPS) {
                revert InvalidCaps();
            }
        }
        LibVaipakam.storageSlot().defaultAutoRefinanceCaps[msg.sender] =
            LibVaipakam.AutoRefinanceCaps({
                enabled: enabled,
                maxRateBps: maxRateBps,
                maxNewExpiry: maxNewExpiry,
                // The default-template's setter field is unused by the
                // per-loan staleness fence; the per-loan slot gets its
                // own setter stamp at copy time in LoanFacet's hook.
                setter: msg.sender
            });
        emit DefaultAutoRefinanceCapsChanged(
            msg.sender, enabled, maxRateBps, maxNewExpiry
        );
    }

    function getDefaultAutoRefinanceCaps(address user)
        external
        view
        returns (LibVaipakam.AutoRefinanceCaps memory)
    {
        return LibVaipakam.storageSlot().defaultAutoRefinanceCaps[user];
    }

    /// @notice Set the per-loan refinance caps for a specific loan.
    ///         Only the current borrower-NFT owner may call this.
    /// @dev    Per-loan caps override any defaults set via
    ///         `setDefaultAutoRefinanceCaps`. Every refinance-tagged offer
    ///         against the loan is checked against them at create and at
    ///         accept or match (`LibAutoRefinanceCheck`).
    function setAutoRefinanceCaps(
        uint256 loanId,
        bool enabled,
        uint16 maxRateBps,
        uint64 maxNewExpiry
    ) external nonReentrant whenNotPaused {
        LibTerms.requireSettingForOpening(msg.sender, enabled);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active) revert LoanNotActive();
        // Borrower-NFT ownership check, mirroring the LibAuth pattern
        // used at every other borrower-side entry point.
        LibAuth.requireBorrowerNftOwner(loan);

        if (enabled) {
            // #4537 — a basket loan takes no auto-refinance: a refinance
            // request carries one collateral, so the opt-in is refused by
            // name rather than left to fail at the request.
            if (LibLoanCollateral.isBasket(loan)) revert LibLoanCollateral.BasketNotSupported(msg.sig);
            // #3681 — one plan for the due date: refused while the holder's
            // "repay at the due date" standing instruction stands.
            if (LibStandingInstructions.repayAtDueLive(s, loan)) revert DueDatePlanExists(loanId);
            // maxRateBps == 0 permitted — borrower may consent only
            // to a 0% refinance. But values above MAX_INTEREST_BPS
            // make the cap meaningless; reject them.
            if (maxNewExpiry <= block.timestamp) revert InvalidCaps();
            if (uint256(maxRateBps) > LibVaipakam.MAX_INTEREST_BPS) {
                revert InvalidCaps();
            }
        }
        s.autoRefinanceCaps[loanId] = LibVaipakam.AutoRefinanceCaps({
            enabled: enabled,
            maxRateBps: maxRateBps,
            maxNewExpiry: maxNewExpiry,
            setter: msg.sender
        });
        emit AutoRefinanceCapsChanged(
            loanId, msg.sender, enabled, maxRateBps, maxNewExpiry
        );
    }

    function getAutoRefinanceCaps(uint256 loanId)
        external
        view
        returns (LibVaipakam.AutoRefinanceCaps memory caps)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        caps = s.autoRefinanceCaps[loanId];
        // Staleness fence: if the borrower position NFT has changed
        // hands since `setter` set these caps, treat the slot as
        // disabled. Prevents an old borrower's pre-approved terms
        // being applied to the new owner's loan obligation. The new
        // owner can explicitly re-set caps to reactivate.
        if (caps.enabled && !_isCurrentBorrowerNft(s.loans[loanId], caps.setter)) {
            caps.enabled = false;
        }
    }

    // ─── Auto-extend (BOTH-side per-loan caps) ───────────────────────

    /// @notice Borrower side: set a borrowing's extension limits (Borrowing A
    ///         ruling 2: the borrower's extend caps are the borrowing's). Name
    ///         the borrowing, or a loan (its borrowing; for a loan in none,
    ///         one opened for its holder at first use). The caller manages the
    ///         borrowing's owner.
    /// @dev    Both sides must have enabled limits for `extendLoanInPlace`
    ///         to run. #3934 (K3) — it sets the rate by rule inside
    ///         `[max(both minimums), min(both maximums)]` and the term to the
    ///         borrowing's term after continuing ({setTermAfterContinuing}),
    ///         cut to `min(borrower, lender).maxNewExpiry`. #3649 —
    ///         `maxExtensionFee` is the largest added initiation fee, in the
    ///         lending asset, one extension may charge the owner's vault; 0
    ///         admits only an extension that adds no fee. One plan for the
    ///         due date: refused while the borrowing's "repay at the due
    ///         date" instruction stands.
    /// @return b The borrowing set.
    function setAutoExtendBorrowerCaps(
        uint256 borrowingId,
        uint256 loanId,
        bool enabled,
        uint16 minRateBps,
        uint16 maxRateBps,
        uint64 maxNewExpiry,
        uint256 maxExtensionFee
    ) external nonReentrant whenNotPaused returns (uint256 b) {
        LibTerms.requireSettingForOpening(msg.sender, enabled);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        b = LibBorrowing.resolveOrOpen(s, borrowingId, loanId);
        LibVaipakam.Borrowing storage br = LibBorrowing.requireOwnerManager(s, b);

        _validateExtendCaps(enabled, minRateBps, maxRateBps, maxNewExpiry);
        if (enabled && br.instructions.repayAtDue) revert DueDatePlanExists(0);
        if (enabled) {
            _requireExtendableLoan(s, b);
        }

        LibStandingInstructions.promoteExtend(s, b, br);
        LibVaipakam.BorrowerExtendLimits memory next = LibVaipakam.BorrowerExtendLimits({
            enabled: enabled,
            minRateBps: minRateBps,
            maxRateBps: maxRateBps,
            maxNewExpiry: maxNewExpiry,
            maxExtensionFee: maxExtensionFee,
            setter: msg.sender
        });
        // On a protected account a raise (switching the limits on, a higher
        // highest rate or fee limit, or a later last date) waits the delay, as a loosening of the exit
        // instruction does: one rule, `LibSettingsLoosening`. The limits in
        // force stay meanwhile. A change that only lowers them applies now.
        // A lock holds the limits where they are: no raise under it.
        bool loosens = LibSettingsLoosening.extendLoosens(
            br.extendCaps, LibSettingsLoosening.extendCapsOn(br.extendCaps, br.owner), next, enabled
        );
        if (loosens) LibProtectedAccount.requireRaiseOpen(br.owner);
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(br.owner);
        if (loosens && LibProtectedAccount.governs(c) && c.delay != 0) {
            uint64 at = uint64(block.timestamp + c.delay);
            LibStandingInstructions.queueExtendChange(s, b, br, next, at);
            emit LibStandingInstructions.AutoExtendBorrowerCapsChangeQueued(
                b, br.owner, msg.sender, next, at, LibBorrowing.bumpVersion(br)
            );
            return b;
        }
        br.extendCaps = next;
        LibStandingInstructions.dropExtendChange(s, b, br);
        uint64 v = LibBorrowing.bumpVersion(br);
        emit AutoExtendBorrowerCapsChanged(
            b, br.owner, msg.sender, enabled, minRateBps, maxRateBps, maxNewExpiry, maxExtensionFee, v
        );
    }

    /// @notice #3934 (K3) — set a borrowing's term after continuing (the
    ///         due-date plan's own field, DueDatePlanDesign §3): the base term
    ///         its loans run for after an extension, one of the base terms the
    ///         instant market offers, or 0 to follow the default (30 days).
    ///         Name the borrowing, or a loan (its borrowing; for a loan in
    ///         none, one opened for its holder at first use). The caller
    ///         manages the borrowing's owner. It neither sells collateral
    ///         sooner nor raises a rate, so it applies at once, protected
    ///         account or not.
    /// @return b The borrowing set.
    function setTermAfterContinuing(uint256 borrowingId, uint256 loanId, uint16 termDays)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 b)
    {
        if (termDays != 0 && !LibAutoExtend.isBaseTerm(termDays)) revert TermNotABaseTerm(termDays);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        b = LibBorrowing.resolveOrOpen(s, borrowingId, loanId);
        LibVaipakam.Borrowing storage br = LibBorrowing.requireOwnerManager(s, b);
        // A setting (PLT-065 O rows): a longer term than the one in effect
        // widens what the borrowing commits to after an extension and asks
        // the strict gate and the opening rule; the same or a shorter term, or the default, asks
        // only the fail-open gate, so the owner can always step back while
        // the screen cannot be read.
        (uint16 before, ) = LibAutoExtend.termAfterContinuing(br);
        uint16 next = termDays == 0 ? LibAutoExtend.DEFAULT_TERM_DAYS : termDays;
        LibTerms.requireSettingForOpening(msg.sender, next > before);
        br.termAfterContinuingDays = termDays;
        (uint16 inEffect, bool isDefault) = LibAutoExtend.termAfterContinuing(br);
        emit TermAfterContinuingSet(b, br.owner, msg.sender, inEffect, isDefault, LibBorrowing.bumpVersion(br));
    }

    /// @notice #3934 (K3) — a borrowing's term after continuing in effect,
    ///         and whether it is the default (none chosen).
    function getTermAfterContinuing(uint256 borrowingId) external view returns (uint16 termDays, bool isDefault) {
        return LibAutoExtend.termAfterContinuing(LibVaipakam.storageSlot().borrowings[borrowingId]);
    }

    /// @notice The borrower's extension limits that bind `loanId` now: its
    ///         borrowing's, with `setter` reporting the borrowing's owner.
    ///         Disabled when the loan counts in no borrowing.
    function getAutoExtendBorrowerCaps(uint256 loanId)
        external
        view
        returns (LibVaipakam.AutoExtendCaps memory caps)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 b = LibBorrowing.current(s, loanId);
        if (b == 0) return caps;
        LibVaipakam.Borrowing storage br = s.borrowings[b];
        LibVaipakam.BorrowerExtendLimits memory l = LibStandingInstructions.extendCapsInForce(br);
        caps = LibVaipakam.AutoExtendCaps({
            // Limits a former manager wrote stop counting at a replacement.
            enabled: l.enabled && l.setter == LibProtectedAccount.manager(br.owner),
            minRateBps: l.minRateBps,
            maxRateBps: l.maxRateBps,
            maxNewExpiry: l.maxNewExpiry,
            setter: l.setter,
            maxExtensionFee: l.maxExtensionFee
        });
    }

    /// @notice Lender side: set per-loan extend caps. Only the current
    ///         lender-NFT owner may call this.
    function setAutoExtendLenderCaps(
        uint256 loanId,
        bool enabled,
        uint16 minRateBps,
        uint16 maxRateBps,
        uint64 maxNewExpiry
    ) external nonReentrant whenNotPaused {
        LibTerms.requireSettingForOpening(msg.sender, enabled);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active) revert LoanNotActive();
        LibAuth.requirePositionManager(loan.lenderTokenId);

        _validateExtendCaps(enabled, minRateBps, maxRateBps, maxNewExpiry);
        // #3760 — an advance needs a firm due date: no extension consent while
        // the position carries one (LenderCashOutDesign §6.5).
        if (enabled) {
            LibAdvance.requireUnlocked(s, loanId);
            // A limit that could never run is refused where it is set.
            LibLoanTerms.requireExtendableKind(loan);
            // An extension anyone runs pays its interest into the holder's
            // vault and makes none (VLT-034), so it is made here.
            LibFacet.vaultOf(LibPositionNFT.ownerOf(loan.lenderTokenId));
        }

        s.autoExtendLenderCaps[loanId] = LibVaipakam.AutoExtendCaps({
            enabled: enabled,
            minRateBps: minRateBps,
            maxRateBps: maxRateBps,
            maxNewExpiry: maxNewExpiry,
            setter: msg.sender,
            maxExtensionFee: 0
        });
        emit AutoExtendLenderCapsChanged(
            loanId, msg.sender, enabled, minRateBps, maxRateBps, maxNewExpiry
        );
    }

    function getAutoExtendLenderCaps(uint256 loanId)
        external
        view
        returns (LibVaipakam.AutoExtendCaps memory caps)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        caps = s.autoExtendLenderCaps[loanId];
        if (caps.enabled && !_isCurrentLenderNft(s.loans[loanId], caps.setter)) {
            caps.enabled = false;
        }
    }

    /// @dev Refuse limits no loan of the borrowing could use: they are
    ///      refused where they are set rather than left never to run. One
    ///      loan that can be extended is enough, since the limits are the
    ///      borrowing's and each loan is judged by itself when it runs. A
    ///      borrowing with no loan yet keeps its limits for the next one.
    function _requireExtendableLoan(LibVaipakam.Storage storage s, uint256 b) private view {
        uint256[] memory loans = LibBorrowing.countedLoans(s, b);
        if (loans.length == 0) return;
        for (uint256 i; i < loans.length; ++i) {
            if (LibLoanTerms.isExtendableKind(s.loans[loans[i]])) return;
        }
        LibLoanTerms.requireExtendableKind(s.loans[loans[0]]);
    }

    function _validateExtendCaps(
        bool enabled,
        uint16 minRateBps,
        uint16 maxRateBps,
        uint64 maxNewExpiry
    ) internal view {
        if (!enabled) return; // disabled caps don't need to be sensible
        // Codex round-1 P3 — zero rate is a valid rate (OfferCreate
        // accepts 0%); both bounds may be zero so a borrower can
        // consent only to a free extension. The structural rule is
        // that min ≤ max + the expiry must be in the future + max
        // does not exceed the protocol's MAX_INTEREST_BPS ceiling
        // (Codex round-3 P2 — otherwise the cap is meaningless).
        if (minRateBps > maxRateBps || maxNewExpiry <= block.timestamp) {
            revert InvalidCaps();
        }
        if (uint256(maxRateBps) > LibVaipakam.MAX_INTEREST_BPS) {
            revert InvalidCaps();
        }
    }

    /// @dev Staleness fence helpers. The per-loan cap getters fall the
    ///      slot back to disabled when the position NFT has changed
    ///      hands since the original setter wrote it — prevents an
    ///      old owner's pre-approved terms applying to a new owner's
    ///      loan. The new owner must explicitly re-set caps. Reads
    ///      `ownerOf` via the embedded LibERC721 storage to avoid a
    ///      cross-facet hop in a view.
    function _isCurrentBorrowerNft(
        LibVaipakam.Loan storage loan,
        address setter
    ) internal view returns (bool) {
        if (setter == address(0)) return true; // default-template carry-over; no fence
        // Codex round-2 P3 — `ownerOf` reverts `PositionClosed` for a
        // retired token (the terminal claim path retires the position's
        // token). Read the storage slot directly so the reader returns
        // disabled-caps cleanly instead of bubbling a revert.
        address current = LibPositionNFT.holderOrZero(loan.borrowerTokenId);
        return current != address(0) && LibProtectedAccount.manager(current) == setter;
    }

    function _isCurrentLenderNft(
        LibVaipakam.Loan storage loan,
        address setter
    ) internal view returns (bool) {
        if (setter == address(0)) return true;
        address current = LibPositionNFT.holderOrZero(loan.lenderTokenId);
        return current != address(0) && LibProtectedAccount.manager(current) == setter;
    }

    // ─── Extension funding view — #2814 ──────────────────────────────
    //
    // The executor is `AutoLifecycleFacet.extendLoanInPlace`; this read
    // sizes its charge by the same rules ({LibAutoExtend}) and its reserve
    // draw by the renewal fence (`StandingInstructionPlanFacet`).

    /// @notice #2814 — what `holder` has ready for `loanId`'s next
    ///         auto-extension, and what that extension would charge.
    /// @return asset            The loan's principal asset, the charge's asset.
    /// @return reserved         What an extension of this loan may draw now
    ///                          from `holder`'s payment reserve for the
    ///                          loan's borrowing: under the renewal fence,
    ///                          only the borrowing's earliest-due loan in
    ///                          its extension window draws on the reserve,
    ///                          and never the part the payment step could
    ///                          pay now (0 for any other loan).
    /// @return otherFree        What an extension can draw after the reserve
    ///                          from `holder`'s other free vault balance of
    ///                          the asset, within what `holder` may withdraw
    ///                          ({LibAutoExtend.payableBeyondReserve}).
    /// @return chargeNow        What the extension this moment's rule plans
    ///                          would charge: the interest since the accrual
    ///                          start plus any late fee, plus the initiation
    ///                          fee for the days that extension adds. A fee
    ///                          above the borrower's limit is stated as it is;
    ///                          `previewExtension` names that refusal.
    /// @return chargeAtGraceEnd What it would charge at the end of the
    ///                          extension window, the most an extension of
    ///                          the loan's current term can charge, with the
    ///                          most added fee the caps admit (see below).
    /// @return chargeMostNow    The most an extension now could charge within
    ///                          the caps: `chargeNow`'s interest and late fee
    ///                          with that same most fee. For planning a
    ///                          reserve, never what this step needs.
    /// @dev    #3649 — an extension also charges the initiation fee for the
    ///         days it adds, which depends on the new end the extension picks.
    ///         The two planning figures include the largest such fee the two
    ///         sides' caps admit: the fee for an extension to the latest end both caps
    ///         (and an intent's lend-until time) allow, at the holder's
    ///         discount, never above the borrower's fee cap (a larger fee is
    ///         refused). So funding that covers a charge covers every
    ///         extension the caps allow. With either side's caps not set,
    ///         no extension can run and the bound is 0.
    /// @dev    Both charges read 0 for a loan that cannot be extended (not
    ///         Active, not an ERC-20 loan, or on a periodic cadence), and
    ///         `otherFree` reads 0 for a loan whose principal is not an ERC-20.
    ///         For a holder in protected mode `otherFree` is capped at its
    ///         effective Ready balance, the most an extension may draw beyond
    ///         the reserve (#3344). An
    ///         extension draws only on the CURRENT borrower-position holder's
    ///         vault, so a reserve held by anyone else pays nothing until they
    ///         withdraw it. The charge is what leaves the holder's vault; the
    ///         lender and the treasury split it.
    function getExtendFunding(uint256 loanId, address holder)
        external
        view
        returns (
            address asset,
            uint256 reserved,
            uint256 otherFree,
            uint256 chargeNow,
            uint256 chargeAtGraceEnd,
            uint256 chargeMostNow
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        asset = loan.principalAsset;
        reserved = abi.decode(
            LibFacet.crossFacetStaticCall(
                abi.encodeCall(StandingInstructionPlanFacet.extensionReserveRoom, (loanId, holder)), bytes4(0)
            ),
            (uint256)
        );
        // Only an ERC-20 principal has a fungible balance to read: a rental's
        // principal is the NFT contract, whose `balanceOf` takes a token id.
        bool erc20 = loan.assetType == LibVaipakam.AssetType.ERC20;
        if (erc20) otherFree = LibAutoExtend.payableBeyondReserve(holder, asset);
        if (
            loan.startTime != 0 &&
            loan.status == LibVaipakam.LoanStatus.Active &&
            erc20 &&
            loan.periodicInterestCadence == LibVaipakam.PeriodicInterestCadence.None
        ) {
            (uint256 plannedFee, uint256 mostFee) = _extensionFees(s, loanId, loan, holder);
            (uint256 i, uint256 f) = LibAutoExtend.chargeAt(loanId, loan, block.timestamp);
            chargeNow = i + f + plannedFee;
            chargeMostNow = i + f + mostFee;
            (, uint256 closesAt) = LibAutoExtend.bounds(loan);
            uint256 at = closesAt > block.timestamp ? closesAt : block.timestamp;
            (i, f) = LibAutoExtend.chargeAt(loanId, loan, at);
            chargeAtGraceEnd = i + f + mostFee;
        }
    }

    /// @dev The added initiation fee of the extension planned now, and the
    ///      largest one the caps admit (see {getExtendFunding}): the fee grows
    ///      with the new end, so that is the fee at the latest end, capped at
    ///      the borrower's fee limit. Both 0 while either side's cap carries
    ///      no latest end.
    function _extensionFees(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        address holder
    ) private view returns (uint256 planned, uint256 most) {
        LibVaipakam.Borrowing storage br = s.borrowings[LibBorrowing.current(s, loanId)];
        LibVaipakam.BorrowerExtendLimits memory b = LibStandingInstructions.extendCapsInForce(br);
        uint256 end = LibAutoExtend.latestEnd(loan, s.autoExtendLenderCaps[loanId].maxNewExpiry, b.maxNewExpiry);
        if (end == 0) return (0, 0);
        uint256 termDays = LibAutoExtend.plannedDays(br, end);
        if (termDays != 0) {
            (planned,,) = LibAutoExtend.addedFee(loan, holder, block.timestamp + termDays * LibVaipakam.ONE_DAY);
        }
        (most,,) = LibAutoExtend.addedFee(loan, holder, end);
        if (most > b.maxExtensionFee) most = b.maxExtensionFee;
    }

    /// @notice #3618 follow-up — the latest new end an extension may give
    ///         `loanId` because of the lend-until time of the intent that made
    ///         it, or 0 when none binds (not an intent loan, no lend-until
    ///         time, or the intent's owner no longer holds the lender
    ///         position). `extendLoanInPlace` cuts the extension's term to it
    ///         as it does to the caps' latest dates (#3934 K3); its
    ///         `previewExtension` reports the term that results.
    ///         Moved here from AutoLifecycleFacet (#3760, EIP-170 room),
    ///         beside {getExtendFunding}, the other extension-sizing read;
    ///         selector unchanged.
    /// @param  loanId The loan.
    /// @return lendUntil The bound, or 0.
    function getAutoExtendLendUntil(uint256 loanId) external view returns (uint64 lendUntil) {
        return LibIntentTerms.extensionBound(LibVaipakam.storageSlot().loans[loanId]);
    }
}
