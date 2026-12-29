// src/facets/InstantMarketFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibSettingsVersion} from "../libraries/LibSettingsVersion.sol";
import {LibBasketSlot} from "../libraries/LibBasketSlot.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibPriceCache} from "../libraries/LibPriceCache.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibRiskAccess} from "../libraries/LibRiskAccess.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {LibOfferMatchExecute} from "../libraries/LibOfferMatchExecute.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibReadyBalance} from "../libraries/LibReadyBalance.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {InstantFillFacet} from "./InstantFillFacet.sol";
import {StandingInstructionFacet} from "./StandingInstructionFacet.sol";
import {ExitInstructionFacet} from "./ExitInstructionFacet.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {LibFacet} from "../libraries/LibFacet.sol";

/**
 * @title  InstantMarketFacet
 * @author Vaipakam Developer Team
 * @notice Instant market (#3656) — the borrower's instant borrow, the slot
 *         owner's instant-market consents, and the feature's settings.
 *
 *         A borrower names the pair, the amount wanted, the collateral
 *         offered, the term, the highest rate accepted, the repayment shape,
 *         the sources (cheapest first, chosen off-chain) and the least total
 *         that must be received. {borrowInstant} fills from the sources in
 *         order: each fill is its own loan with one lender, opened through the
 *         shared match core at that source's own price
 *         (`InstantFillFacet.fillInstant`). A source that refuses is skipped
 *         and reported with its refusal; the call reverts only when what was
 *         received is below the stated least. The loans join one borrowing
 *         (the one the call names, or one it opens), a record over the
 *         borrower's loans on the pair: each loan keeps its own collateral,
 *         health factor and liquidation, and nothing cross-defaults.
 *
 *         Fixed-rate loans only for now: floating loans arrive with the
 *         reference rate (#3337), and the request's kind is refused until then.
 * @dev    Behind a master switch, off by default, and limited to pairs whose
 *         two assets are both admitted by the first level (`LibRiskAccess._isFirstLevel`,
 *         PRC-661). Refreshed together with
 *         InstantFillFacet.
 */
contract InstantMarketFacet is DiamondReentrancyGuard, DiamondPausable, DiamondAccessControl {
    /// @notice The kind of loan a request asks for.
    uint8 internal constant KIND_FIXED = 0;
    /// @notice The least fill bound governance may set. One since #3851
    ///         stage 0: where two fills no longer fit a transaction, the
    ///         bound is one and a larger borrow is two transactions, until
    ///         same-call loan creation (stage 2) brings two fills back.
    uint8 internal constant MIN_MAX_FILLS = 1;
    /// @notice How many sources one request may name beyond the fill bound
    ///         (#3985). A source that refuses is skipped, so a request may
    ///         name more sources than it fills, but each skip costs gas the
    ///         fill bound must leave room for: a request names at most the
    ///         fill bound plus this many sources. One until same-call loan
    ///         creation (#3851) makes a late skip cheaper.
    uint256 internal constant SKIP_ALLOWANCE = 1;
    /// @notice Measured cost of one skipped source at its dearest, a late
    ///         skip refused at loan creation (about 1.09M, re-ruling
    ///         2026-11-22 on #3985). The fill limit leaves room for
    ///         {SKIP_ALLOWANCE} of them.
    uint256 internal constant SKIP_GAS = 1_100_000;

    /// @notice The fill bound is sized so that the largest instant borrow
    ///         stays within this share of the network's per-transaction gas
    ///         limit (80%), leaving room for the wallet's estimate to vary.
    uint256 internal constant TX_GAS_SHARE_BPS = 8_000;
    /// @notice The per-transaction gas limit under EIP-7825 (2^24), which
    ///         applies on Ethereum, Base and OP, and is the limit assumed on
    ///         any network not named in {networkTxGasLimit}.
    uint256 internal constant TX_GAS_LIMIT_EIP7825 = 16_777_216;
    /// @notice The per-transaction gas limit on Arbitrum and Polygon.
    uint256 internal constant TX_GAS_LIMIT_32M = 32_000_000;
    /// @notice Measured cost of one instant borrow apart from its fills, on
    ///         the borrower's first borrow (the request checks, the collateral
    ///         split, the result arrays and the borrower's vault, made in that
    ///         call). Re-measured 2026-11-29 on the batch: 11.68M for a first
    ///         borrow of 2 fills, 26.73M for 5 (about 1.65M apart from the
    ///         fills), every source a slot at the top of the closing-day
    ///         range. (Measured 2026-11-20 at 11.05M and 25.22M.) Held by
    ///         `LendingBalanceGasTest`'s borrow-at-the-bound tests, which fail
    ///         if a change makes a borrow at the bound dearer than these
    ///         constants allow.
    uint256 internal constant BORROW_BASE_GAS = 1_700_000;
    /// @notice Cost of one fill from an Auto-lend slot (two offers
    ///         materialised, the loan, four position tokens, the liens, the
    ///         ledger) with every price read at its mainnet-shaped cost:
    ///         restated 2026-12-02 (#3851 stage 0) from the design's
    ///         measurement after #3987, two sources 16.2M and one 8.72M on a
    ///         fork, about 7.48M apart. The suite's own guard measures about
    ///         5.0M; the difference is the price reads the suite's feeds make
    ///         cheap. At this figure one fill fits under EIP-7825 and three at
    ///         32M. A fill from a lender offer costs less. Restate it from the
    ///         measured figure when stage 2 of #3851 lands.
    uint256 internal constant FILL_GAS = 7_500_000;

    /// @notice A borrower's instant-borrow request.
    /// @param lendingAsset      The asset borrowed.
    /// @param collateralAsset   The collateral asset.
    /// @param amountWanted      The principal wanted in all.
    /// @param collateralOffered The collateral offered in all. Each loan takes
    ///        its share in proportion to principal; the share of what is not
    ///        filled is not taken.
    /// @param kind              The kind of loan: 0 = fixed rate. Floating is
    ///        refused until the reference rate exists.
    /// @param termDays          The base term of every loan.
    /// @param maxRateBps        The highest rate accepted; a dearer source is
    ///        skipped.
    /// @param allowsPartialRepay The repayment shape asked for; a source that
    ///        refuses it is skipped.
    /// @param minTotal          The least total principal that must be
    ///        received, or the whole call reverts.
    /// @param validUntil        The transaction deadline.
    /// @param riskAndTermsConsent The borrower's consent to the loan terms.
    /// @param rateFarFromAverageAcknowledged The borrower's own statement that
    ///        it accepts a fixed rate far from the term average
    ///        (TermAverageAndLinkGuardsDesign §6.4, #3713). Each fill's actual
    ///        rate is checked against the band around the term average for
    ///        `termDays`; a fill outside it without this flag is refused like
    ///        any other refusing source (skipped and reported). It is never
    ///        needed inside the band, and one flag covers every fill.
    struct InstantBorrowRequest {
        address lendingAsset;
        address collateralAsset;
        uint256 amountWanted;
        uint256 collateralOffered;
        uint8 kind;
        uint32 termDays;
        uint256 maxRateBps;
        bool allowsPartialRepay;
        uint256 minTotal;
        uint64 validUntil;
        bool riskAndTermsConsent;
        bool rateFarFromAverageAcknowledged;
        /// @dev #4475 — the borrower's bound on each loan's opening stamp:
        ///      the lowest liquidation line and the largest liquidation
        ///      discount accepted (none = 0 / 10000). A source whose loan
        ///      would stamp outside it is skipped and reported, like any
        ///      refusing source.
        uint16 minLiquidationLtvBps;
        uint16 maxLiqDiscountBps;
        /// @dev The borrower's borrowing on this pair the loans join; 0 opens
        ///      a new one (Borrowing A ruling 7). A named borrowing's
        ///      settings bind the new loans at once, and a loan they could
        ///      not bind fails the borrow.
        uint256 borrowingId;
    }

    /// @notice One loan an instant borrow opened.
    struct InstantFill {
        uint256 sourceIndex;
        uint256 loanId;
        uint256 amount;
        uint256 rateBps;
        uint256 collateral;
    }

    /// @notice One source an instant borrow skipped, with the refusal it
    ///         raised (the ABI-encoded custom error).
    struct InstantSkip {
        uint256 sourceIndex;
        bytes reason;
    }

    /// @notice One loan an instant borrow opened, one event per loan so
    ///         each carries its own loan id (the activity feed files it by
    ///         that id). Emitted before the {InstantBorrowed} that sums them.
    event InstantLoanOpened(
        uint256 indexed borrowingId,
        uint256 indexed loanId,
        uint256 sourceIndex,
        uint256 amount,
        uint256 rateBps,
        uint256 collateral
    );

    /// @notice One instant borrow, stated whole: what it borrowed (its loans
    ///         are the {InstantLoanOpened} events naming the borrowing), the sources it
    ///         skipped and why, and where the collateral came from
    ///         (`fromWallet` was deposited from the wallet; the rest of
    ///         `collateralLocked` was already free in the borrower's vault).
    event InstantBorrowed(
        uint256 indexed borrowingId,
        address indexed borrower,
        address lendingAsset,
        address collateralAsset,
        uint256 totalBorrowed,
        uint256 collateralLocked,
        uint256 fromWallet,
        uint256 loansOpened,
        InstantSkip[] skipped
    );

    /// @notice A slot owner set (or changed) their slot's instant-market
    ///         consents.
    event InstantSlotSet(
        address indexed owner,
        address indexed lendingAsset,
        address indexed collateralAsset,
        uint8 slot,
        bool fills,
        bool renewal,
        bool takeover
    );

    /// @notice Governance turned the instant market on or off.
    event InstantMarketEnabledSet(bool enabled);
    /// @notice Governance set the most fills one instant borrow opens.
    event InstantMaxFillsSet(uint8 maxFills);

    /// @notice The instant market is switched off.
    error InstantMarketDisabled();
    /// @notice A pair asset is not in the first level; the instant market serves only
    ///         pairs whose two assets are.
    error InstantPairNotEligible(address lendingAsset, address collateralAsset);
    /// @notice The kind of loan asked for is not available yet.
    error InstantKindUnavailable(uint8 kind);
    /// @notice The request is empty or malformed: no amount, no collateral,
    ///         no term, or no sources.
    error InstantRequestInvalid();
    /// @notice More sources than one instant borrow may name: the fill bound
    ///         in force plus the skip allowance ({getInstantSourceLimit}).
    error InstantTooManySources(uint256 count, uint256 max);
    /// @notice #3761 — a request named the same source twice (the same slot
    ///         of the same owner, or the same offer). A fill takes all the
    ///         room its source has, so a repeat could never add to the borrow,
    ///         and refusing it keeps the preview from sizing one source's
    ///         capital twice.
    error InstantSourceRepeated(uint256 index);
    /// @notice The loans opened came to less than the stated least.
    error InstantBelowLeast(uint256 received, uint256 least);
    /// @notice The slot is not active.
    error InstantSlotInactive();
    /// @notice The slot does not take interest by time, which every
    ///         instant-market loan carries.
    error InstantSlotNeedsProRata();
    /// @notice The slot lets only authorized solvers fill it, which conflicts
    ///         with fills from any borrower's direct request.
    error InstantSlotSolverOnly();

    // ─── Settings ─────────────────────────────────────────────────────────

    /// @notice Turn the instant market on or off. Existing loans keep their
    ///         rules either way.
    function setInstantMarketEnabled(bool enabled) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.storageSlot().instantCfg.enabled = enabled;
        emit InstantMarketEnabledSet(enabled);
    }

    /// @notice Set the most fills one instant borrow opens, from 1 up to this
    ///         network's fill limit ({getInstantFillLimit}). 0 restores the
    ///         default, which is the limit itself.
    function setInstantMaxFills(uint8 maxFills) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        uint256 limit = _fillLimit();
        if (maxFills != 0 && (maxFills < MIN_MAX_FILLS || maxFills > limit)) {
            revert IVaipakamErrors.ParameterOutOfRange(
                "instantMaxFills", maxFills, MIN_MAX_FILLS, limit
            );
        }
        LibVaipakam.storageSlot().instantCfg.maxFills = maxFills;
        emit InstantMaxFillsSet(maxFills);
    }

    /// @notice The instant market's settings: whether it is on and the most
    ///         fills one instant borrow opens on this network now.
    function getInstantMarketConfig() external view returns (bool enabled, uint8 maxFills) {
        LibVaipakam.InstantMarketConfig storage c = LibVaipakam.storageSlot().instantCfg;
        return (c.enabled, _maxFills(c));
    }

    /// @notice How this network's fill limit is worked out: the most fills
    ///         whose borrow stays within 80% of the network's per-transaction
    ///         gas limit, at the measured cost of a borrow and of each fill.
    ///         Governance may set a lower bound, never a higher one.
    /// @return limit           The most fills one instant borrow may open here.
    /// @return networkTxGasLimit The per-transaction gas limit assumed here.
    /// @return baseGas         The measured cost of a borrow apart from its fills.
    /// @return perFillGas      The measured cost of each fill.
    function getInstantFillLimit()
        external
        view
        returns (uint256 limit, uint256 networkTxGasLimit, uint256 baseGas, uint256 perFillGas)
    {
        return (_fillLimit(), _networkTxGasLimit(), BORROW_BASE_GAS, FILL_GAS);
    }

    /// @notice The most sources one instant borrow may name on this network
    ///         now, and why (#3985): the fill bound in force plus the skip
    ///         allowance. A request naming more is refused
    ///         ({InstantTooManySources}).
    /// @return maxSources    The most sources one request may name.
    /// @return maxFills      The fill bound in force.
    /// @return skipAllowance How many refusing sources the list may carry.
    /// @return perSkipGas    The measured cost of each skip the limit allows for.
    function getInstantSourceLimit()
        external
        view
        returns (uint256 maxSources, uint256 maxFills, uint256 skipAllowance, uint256 perSkipGas)
    {
        LibVaipakam.InstantMarketConfig storage c = LibVaipakam.storageSlot().instantCfg;
        return (_maxSources(c), _maxFills(c), SKIP_ALLOWANCE, SKIP_GAS);
    }

    // ─── The slot owner's consents ────────────────────────────────────────

    /// @notice Give or change the instant-market consents of the caller's
    ///         Auto-lend slot (design §3). `fills`: a borrower's instant borrow
    ///         may fill the slot at its minimum rate. `renewal`: its
    ///         instant-market loans may renew in place, one base term at a
    ///         time, never past its lend-until time; turning it off is the
    ///         notice to leave. `takeover`: the slot may take over another
    ///         lender's instant-market loan at face value when the loan fits
    ///         its limits as if opened now. Setting the slot's terms again
    ///         clears all three.
    /// @dev   The slot must be active and take interest by time
    ///        (`acceptsProRata`), and must not be limited to authorized
    ///        solvers. Turning a consent ON needs the market on, a pair
    ///        of the first level and an unflagged owner; turning one off is always open. A
    ///        borrower fill waits the same minimum age from this call as from
    ///        the slot's terms (#3443).
    function setInstantSlot(
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        bool fills,
        bool renewal,
        bool takeover,
        bool riskAndTermsConsent,
        uint64 validUntil
    ) external nonReentrant whenNotPaused {
        LibBasketSlot.requirePairKey(collateralAsset);
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (fills || renewal || takeover) {
            if (!riskAndTermsConsent) revert IVaipakamErrors.RiskAndTermsConsentRequired();
            if (!s.instantCfg.enabled) revert InstantMarketDisabled();
            LibTerms.requireSettingForOpening(msg.sender, true);
            LibProtectedAccount.requireCanOpen(msg.sender);
            _requireEligiblePair(lendingAsset, collateralAsset);
            LibVaipakam.LenderIntent storage intent =
                s.lenderIntent[msg.sender][lendingAsset][collateralAsset][slot];
            if (!intent.active) revert InstantSlotInactive();
            if (!intent.acceptsProRata) revert InstantSlotNeedsProRata();
            if (intent.requiresKeeperAuth) revert InstantSlotSolverOnly();
        }
        s.instantSlot[msg.sender][lendingAsset][collateralAsset][slot] = LibVaipakam.InstantSlot({
            fills: fills,
            renewal: renewal,
            takeover: takeover,
            setAt: uint64(block.timestamp)
        });
        emit InstantSlotSet(msg.sender, lendingAsset, collateralAsset, slot, fills, renewal, takeover);
    }

    /// @notice A slot's instant-market consents and when they were set.
    function getInstantSlot(address owner, address lendingAsset, address collateralAsset, uint8 slot)
        external
        view
        returns (LibVaipakam.InstantSlot memory)
    {
        return LibVaipakam.storageSlot().instantSlot[owner][lendingAsset][collateralAsset][slot];
    }

    // ─── Instant borrow ───────────────────────────────────────────────────

    /// @notice Borrow now from several lenders in one transaction (design §4).
    /// @dev    Fills from `sources` in order until the amount wanted is
    ///         received or the fill bound is reached. Each fill runs through
    ///         the Diamond as its own call, so a source that refuses (stale,
    ///         too dear, out of room, a loan that would fail any origination
    ///         check) changes nothing and is reported with its refusal. The
    ///         principal of every loan arrives in the borrower's vault as free
    ///         balance, less the fee; moving it to a wallet is a separate
    ///         withdrawal. The collateral the wallet supplies needs an approval
    ///         to the Diamond of at least `collateralOffered` less what is free
    ///         in the vault; what is not used is not taken.
    /// @param req     The request.
    /// @param sources The sources, cheapest first. At most 16.
    /// @return borrowingId The borrowing the loans joined (the one named,
    ///                     or one opened by this call).
    /// @return fills   The loans opened.
    function borrowInstant(InstantBorrowRequest calldata req, InstantFillFacet.InstantSource[] calldata sources)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 borrowingId, InstantFill[] memory fills)
    {
        // #4537 — the instant market lends against one collateral asset.
        LibBasketSlot.requirePairKey(req.collateralAsset);
        LibTiming.requireDeadline(req.validUntil);
        // VLT-752 — asked once here, by name: inside a fill it would only
        // read as a source skipped.
        LibSettingsVersion.requireNamed(msg.sender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        _requireRequest(s, req, sources, msg.sender);
        // #3987 — one price per asset for the whole borrow.
        LibPriceCache.warmPair(req.lendingAsset, req.collateralAsset);

        uint256 maxFills;
        (borrowingId, maxFills) = _borrowingFor(s, req, msg.sender);
        fills = new InstantFill[](sources.length);
        InstantSkip[] memory skipped = new InstantSkip[](sources.length);
        uint256 nFills;
        uint256 nSkips;
        InstantFillFacet.FillRequest memory fr = _fillRequest(req, msg.sender);
        uint256 fromWallet;
        for (uint256 i; i < sources.length && fr.remaining > 0 && nFills < maxFills; ++i) {
            fr.source = sources[i];
            (bool ok, bytes memory ret) = address(this).call(
                abi.encodeWithSelector(InstantFillFacet.fillInstant.selector, fr)
            );
            if (!ok) {
                skipped[nSkips++] = InstantSkip({sourceIndex: i, reason: ret});
                continue;
            }
            InstantFillFacet.FillResult memory res = abi.decode(ret, (InstantFillFacet.FillResult));
            _join(s, borrowingId, res.loanId, req.borrowingId != 0);
            fills[nFills++] = InstantFill({
                sourceIndex: i,
                loanId: res.loanId,
                amount: res.amount,
                rateBps: res.rateBps,
                collateral: res.collateral
            });
            emit InstantLoanOpened(borrowingId, res.loanId, i, res.amount, res.rateBps, res.collateral);
            fr.remaining -= res.amount;
            fr.collRemaining -= res.collateral;
            fromWallet += res.fromWallet;
        }
        uint256 received = req.amountWanted - fr.remaining;
        if (received == 0 || received < req.minTotal) revert InstantBelowLeast(received, req.minTotal);
        assembly ("memory-safe") {
            mstore(fills, nFills)
            mstore(skipped, nSkips)
        }
        emit InstantBorrowed(
            borrowingId,
            msg.sender,
            req.lendingAsset,
            req.collateralAsset,
            received,
            req.collateralOffered - fr.collRemaining,
            fromWallet,
            nFills,
            skipped
        );
    }

    /// @notice #3761 — what {borrowInstant} would take from `sources` for
    ///         `borrower` now, source by source, and how much of the
    ///         collateral would come from the vault and how much from the
    ///         wallet. Needs no token approval, so an app can show the borrow
    ///         before asking for one.
    /// @dev    Reverts with the request-level refusal {borrowInstant} raises
    ///         (the market switch, consent, the borrower's screens, the
    ///         request's shape, the pair, and a named borrowing that is not
    ///         the borrower's, is on another pair or is full). It stops at
    ///         the same number of fills the borrow may make: the market's
    ///         bound, never more than the borrowing's room. Each source is sized by the rule
    ///         the fill sizes by (`InstantFillFacet.quoteFill`), in order,
    ///         after what the sources before it would take: what is still
    ///         wanted, the collateral still offered, and what earlier slots of
    ///         the same owner would draw from that owner's lending balance. A
    ///         source it refuses is reported as skipped with the fill's own
    ///         error. What it does NOT cover, so the borrow may still differ:
    ///         the loan checks the match core runs when a fill opens its loan
    ///         (health factor, loan-to-value, what the assets are against what
    ///         the source agreed to, risk access, the counterparty's
    ///         screens, the ageing and price-move rules); a fill they refuse
    ///         is skipped by the borrow and the rest proceed. Those checks
    ///         also see what earlier fills of the same borrow did, which the
    ///         preview does not run: each loan adds to the collateral pledged
    ///         in the asset, which can lower the new-loan loan-to-value cap a
    ///         later fill is held to. Nor whether a named
    ///         borrowing's settings can run on each new loan (a fill they
    ///         cannot fails the borrow with that refusal). Nor the deadline
    ///         and the pause. The borrow refuses a total below `req.minTotal`
    ///         ({InstantBelowLeast}); `received` is the total to compare.
    /// @return fills      The sources that would fill, in order, with the
    ///                    principal, price and collateral each would take
    ///                    (`loanId` is zero: no loan exists yet).
    /// @return skipped    The sources refused, with the error each raised.
    /// @return received   The principal the fills would lend in total.
    /// @return fromVault  Collateral drawn from what the borrower may spend at
    ///                    once in the vault (all free balance, or a protected
    ///                    account's Ready balance).
    /// @return fromWallet Collateral the borrow would deposit from the wallet,
    ///                    which the borrower approves the Diamond for.
    function previewBorrowInstant(
        InstantBorrowRequest calldata req,
        InstantFillFacet.InstantSource[] calldata sources,
        address borrower
    )
        external
        view
        returns (
            InstantFill[] memory fills,
            InstantSkip[] memory skipped,
            uint256 received,
            uint256 fromVault,
            uint256 fromWallet
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        _requireRequest(s, req, sources, borrower);
        uint256 maxFills = _fillRoom(s, req, borrower);
        fills = new InstantFill[](sources.length);
        skipped = new InstantSkip[](sources.length);
        uint256 nFills;
        uint256 nSkips;
        InstantFillFacet.FillRequest memory fr = _fillRequest(req, borrower);
        BalanceDraws memory draws = _newDraws(sources.length);
        for (uint256 i; i < sources.length && fr.remaining > 0 && nFills < maxFills; ++i) {
            fr.source = sources[i];
            try InstantFillFacet(address(this)).quoteFill(fr, _drawnBy(draws, sources[i])) returns (
                uint256 amount, uint256 rateBps, uint256 collateral
            ) {
                fills[nFills++] =
                    InstantFill({sourceIndex: i, loanId: 0, amount: amount, rateBps: rateBps, collateral: collateral});
                fr.remaining -= amount;
                fr.collRemaining -= collateral;
                _recordDraw(draws, sources[i], amount);
            } catch (bytes memory reason) {
                skipped[nSkips++] = InstantSkip({sourceIndex: i, reason: reason});
            }
        }
        assembly ("memory-safe") {
            mstore(fills, nFills)
            mstore(skipped, nSkips)
        }
        received = req.amountWanted - fr.remaining;
        (fromVault, fromWallet) =
            _collateralSplit(borrower, req.collateralAsset, req.collateralOffered - fr.collRemaining);
    }

    // ─── Internals ────────────────────────────────────────────────────────

    /// @dev What the preview's earlier quotes would draw from each slot
    ///      owner's lending balance in the borrow's asset. A fill draws that
    ///      balance when it opens its loan, and the next slot of the same
    ///      owner is sized from what is left, so the preview carries the
    ///      draws from one quote to the next. It is the one figure a fill
    ///      changes that a later source's sizing reads: a slot's own live
    ///      principal and an offer's filled amount belong to one source, and
    ///      a source appears once ({_requireDistinctSources}).
    struct BalanceDraws {
        address[] owners;
        uint256[] drawn;
        uint256 n;
    }

    function _newDraws(uint256 len) private pure returns (BalanceDraws memory d) {
        d.owners = new address[](len);
        d.drawn = new uint256[](len);
    }

    /// @dev What earlier quotes would draw from `src`'s owner (zero for an
    ///      offer source, which does not draw a lending balance).
    function _drawnBy(BalanceDraws memory d, InstantFillFacet.InstantSource calldata src)
        private
        pure
        returns (uint256)
    {
        if (src.kind != 0) return 0;
        for (uint256 j; j < d.n; ++j) {
            if (d.owners[j] == src.owner) return d.drawn[j];
        }
        return 0;
    }

    /// @dev Add a quoted slot fill's `amount` to its owner's draws.
    function _recordDraw(BalanceDraws memory d, InstantFillFacet.InstantSource calldata src, uint256 amount)
        private
        pure
    {
        if (src.kind != 0) return;
        for (uint256 j; j < d.n; ++j) {
            if (d.owners[j] == src.owner) {
                d.drawn[j] += amount;
                return;
            }
        }
        d.owners[d.n] = src.owner;
        d.drawn[d.n++] = amount;
    }

    /// @dev Each source at most once: a slot source is its owner and slot, an
    ///      offer source its offer id (the fields a source of the other kind
    ///      carries are not read). Bounded by {_maxSources}.
    function _requireDistinctSources(InstantFillFacet.InstantSource[] calldata sources) private pure {
        for (uint256 i = 1; i < sources.length; ++i) {
            bytes32 key = _sourceKey(sources[i]);
            for (uint256 j; j < i; ++j) {
                if (_sourceKey(sources[j]) == key) revert InstantSourceRepeated(i);
            }
        }
    }

    function _sourceKey(InstantFillFacet.InstantSource calldata src) private pure returns (bytes32) {
        return src.kind == 0
            ? keccak256(abi.encode(uint8(0), src.owner, src.slot))
            : keccak256(abi.encode(uint8(1), src.offerId));
    }

    /// @dev The request-level admission {borrowInstant} runs before any
    ///      source, for `borrower`; {previewBorrowInstant} runs it too.
    function _requireRequest(
        LibVaipakam.Storage storage s,
        InstantBorrowRequest calldata req,
        InstantFillFacet.InstantSource[] calldata sources,
        address borrower
    ) private view {
        uint256 nSources = sources.length;
        if (!s.instantCfg.enabled) revert InstantMarketDisabled();
        if (!req.riskAndTermsConsent) revert IVaipakamErrors.RiskAndTermsConsentRequired();
        LibVaipakam.assertMayOpenScreen(borrower);
        LibProtectedAccount.requireCanOpen(borrower);
        // The fill path's own pre-requisites, named here rather than as a
        // skip of every source.
        if (!s.protocolCfg.partialFillEnabled) revert LibOfferMatchExecute.FunctionDisabled(3);
        if (req.kind != KIND_FIXED) revert InstantKindUnavailable(req.kind);
        if (
            req.amountWanted == 0 || req.collateralOffered == 0 || req.termDays == 0
                || nSources == 0
        ) revert InstantRequestInvalid();
        uint256 maxSources = _maxSources(s.instantCfg);
        if (nSources > maxSources) revert InstantTooManySources(nSources, maxSources);
        _requireDistinctSources(sources);
        _requireEligiblePair(req.lendingAsset, req.collateralAsset);
    }

    function _fillRequest(InstantBorrowRequest calldata req, address borrower)
        private
        pure
        returns (InstantFillFacet.FillRequest memory fr)
    {
        fr.borrower = borrower;
        fr.lendingAsset = req.lendingAsset;
        fr.collateralAsset = req.collateralAsset;
        fr.termDays = req.termDays;
        fr.maxRateBps = req.maxRateBps;
        fr.allowsPartialRepay = req.allowsPartialRepay;
        fr.remaining = req.amountWanted;
        fr.collRemaining = req.collateralOffered;
        fr.amountWanted = req.amountWanted;
        fr.collateralOffered = req.collateralOffered;
        fr.rateFarFromAverageAcknowledged = req.rateFarFromAverageAcknowledged;
        fr.minLiquidationLtvBps = req.minLiquidationLtvBps;
        fr.maxLiqDiscountBps = req.maxLiqDiscountBps;
    }

    /// @notice #3761 — whether the instant market is on, and whether
    ///         `lendingAsset` lent against `collateralAsset` is a pair it
    ///         serves: two different assets, both in the first level. The same rule
    ///         {setInstantSlot} and {borrowInstant} enforce, so an app can say
    ///         ahead of time whether a lend form may offer instant borrowing,
    ///         instead of reading a refused write.
    /// @return enabled  The market switch ({setInstantMarketEnabled}).
    /// @return eligible Whether the pair qualifies, read independently of
    ///                  the switch: a qualifying pair reads true while the
    ///                  market is off.
    function instantPairEligible(address lendingAsset, address collateralAsset)
        external
        view
        returns (bool enabled, bool eligible)
    {
        return (LibVaipakam.storageSlot().instantCfg.enabled, _pairEligible(lendingAsset, collateralAsset));
    }

    /// @dev The fills draw collateral from what the borrower may spend at
    ///      once in the vault first, then deposit the rest from the wallet
    ///      (`InstantFillFacet`'s funding rule), so `need` splits the same way.
    function _collateralSplit(address borrower, address asset, uint256 need)
        private
        view
        returns (uint256 fromVault, uint256 fromWallet)
    {
        uint256 usable = LibEncumbrance.freeBalance(
            borrower, asset, 0, LibVaipakam.trackedHolding(borrower, asset, 0)
        );
        uint256 ready = LibReadyBalance.spendableViaHost(borrower, asset);
        if (ready < usable) usable = ready;
        fromVault = usable >= need ? need : usable;
        fromWallet = need - fromVault;
    }

    /// @dev The borrowing an instant borrow's loans join and the most fills
    ///      it may make: the named borrowing (its room checked by
    ///      {_fillRoom}, then pruned so its stored list holds only the loans
    ///      that count), or one opened now.
    function _borrowingFor(LibVaipakam.Storage storage s, InstantBorrowRequest calldata req, address borrower)
        private
        returns (uint256 b, uint256 maxFills)
    {
        maxFills = _fillRoom(s, req, borrower);
        b = req.borrowingId;
        if (b == 0) b = LibBorrowing.open(s, borrower, req.lendingAsset, req.collateralAsset);
        else LibBorrowing.prune(s, b);
    }

    /// @dev The one room rule {borrowInstant} and {previewBorrowInstant}
    ///      share, read without writing: the market's fill bound, never more
    ///      than the borrowing's list has room for. A named borrowing must be
    ///      `borrower`'s own, on the request's pair, and not already full;
    ///      only the loans that count in it now take room (the ones a prune
    ///      would keep). A new borrowing has the whole cap.
    function _fillRoom(LibVaipakam.Storage storage s, InstantBorrowRequest calldata req, address borrower)
        private
        view
        returns (uint256 maxFills)
    {
        maxFills = _maxFills(s.instantCfg);
        uint256 room = LibBorrowing.cap(s);
        uint256 b = req.borrowingId;
        if (b != 0) {
            LibVaipakam.Borrowing storage br = LibBorrowing.requireExists(s, b);
            if (br.owner != borrower) revert LibBorrowing.BorrowingNotOwner(b, borrower);
            if (br.lendingAsset != req.lendingAsset || br.collateralAsset != req.collateralAsset) {
                revert LibBorrowing.BorrowingPairMismatch(b, 0);
            }
            // The add's own rule: the places a rate auction keeps are not room.
            (uint256 c, uint256 kept) = LibBorrowing.ordinaryCap(s, b);
            uint256 n = LibBorrowing.countedCount(s, b) + kept;
            if (n >= c) revert LibBorrowing.BorrowingFull(b, c);
            room = c - n;
        }
        if (room < maxFills) maxFills = room;
    }

    /// @dev Records a filled loan in the borrowing. A named borrowing's
    ///      settings must be able to run on it (the gather rule's own
    ///      checks), or the borrow fails with the refusal.
    function _join(LibVaipakam.Storage storage s, uint256 b, uint256 loanId, bool named) private {
        LibBorrowing.add(s, b, loanId);
        if (!named) return;
        LibFacet.crossFacetStaticCall(
            abi.encodeCall(StandingInstructionFacet.requireInstructionsCarriable, (b, loanId)), bytes4(0)
        );
        LibFacet.crossFacetStaticCall(abi.encodeCall(ExitInstructionFacet.requireExitCarriable, (b, loanId)), bytes4(0));
    }

    /// @dev The bound in force: governance's setting, never above this
    ///      network's limit (a setting made before a refresh that raised the
    ///      measured cost is read down to the new limit).
    function _maxFills(LibVaipakam.InstantMarketConfig storage c) private view returns (uint8) {
        uint256 limit = _fillLimit();
        // forge-lint: disable-next-line(unsafe-typecast)
        return c.maxFills == 0 || c.maxFills > limit ? uint8(limit) : c.maxFills;
    }

    /// @dev The most sources one request may name: the fill bound in force
    ///      plus {SKIP_ALLOWANCE}, so every list the request may name fits
    ///      the gas rule {_fillLimit} sizes.
    function _maxSources(LibVaipakam.InstantMarketConfig storage c) private view returns (uint256) {
        return uint256(_maxFills(c)) + SKIP_ALLOWANCE;
    }

    /// @dev The most fills whose borrow, with {SKIP_ALLOWANCE} skips beside
    ///      them, fits within {TX_GAS_SHARE_BPS} of the network's
    ///      per-transaction limit (#3985). At the measured costs this is 1
    ///      under EIP-7825 and 3 at 32M.
    function _fillLimit() private view returns (uint256) {
        uint256 budget = _networkTxGasLimit() * TX_GAS_SHARE_BPS / 10_000;
        return (budget - BORROW_BASE_GAS - SKIP_ALLOWANCE * SKIP_GAS) / FILL_GAS;
    }

    /// @dev The per-transaction gas limit of this network. Arbitrum (One and
    ///      Sepolia) and Polygon (PoS and Amoy) allow 32M; every other network,
    ///      named or not, is held to the EIP-7825 limit, the lowest any
    ///      supported network enforces.
    function _networkTxGasLimit() private view returns (uint256) {
        uint256 id = block.chainid;
        if (id == 42161 || id == 421614 || id == 137 || id == 80002) return TX_GAS_LIMIT_32M;
        return TX_GAS_LIMIT_EIP7825;
    }

    function _requireEligiblePair(address lendingAsset, address collateralAsset) private view {
        if (!_pairEligible(lendingAsset, collateralAsset)) {
            revert InstantPairNotEligible(lendingAsset, collateralAsset);
        }
    }

    /// @dev The one statement of the instant market's pair rule: two
    ///      different assets, both in the first level.
    function _pairEligible(address lendingAsset, address collateralAsset) private view returns (bool) {
        return lendingAsset != collateralAsset
            && LibRiskAccess._isFirstLevel(lendingAsset)
            && LibRiskAccess._isFirstLevel(collateralAsset);
    }
}
