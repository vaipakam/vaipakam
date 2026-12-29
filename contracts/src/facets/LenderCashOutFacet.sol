// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LoanClockFacet} from "./LoanClockFacet.sol";
import {LibBasketSlot} from "../libraries/LibBasketSlot.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {InstantMarketFacet} from "./InstantMarketFacet.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {SaleExitVerdictFacet} from "./SaleExitVerdictFacet.sol";
import {EarlyWithdrawalDirectFacet} from "./EarlyWithdrawalDirectFacet.sol";
import {InstantTakeoverFacet} from "./InstantTakeoverFacet.sol";
import {LenderAdvanceFacet} from "./LenderAdvanceFacet.sol";
import {LenderAdvanceRuleFacet} from "./LenderAdvanceRuleFacet.sol";
import {LibAdvance} from "../libraries/LibAdvance.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibIntentFill} from "../libraries/LibIntentFill.sol";
import {LibSaleInstruction} from "../libraries/LibSaleInstruction.sol";
import {LibCompliance} from "../libraries/LibCompliance.sol";
import {LibRiskAccess} from "../libraries/LibRiskAccess.sol";

/**
 * @title  LenderCashOutFacet
 * @author Vaipakam Developer Team
 * @notice #3760 — one door for a lender who wants cash from a loan they hold
 *         (LenderCashOutDesign §2–§4). {cashOptions} answers, for one lender
 *         position token, whether each of the three choices is open: Sell now,
 *         Sell at my price (the listing) and Borrow against it (the advance,
 *         `LenderAdvanceFacet`), with every refusal as the error the entry
 *         itself raises. {sellNow} sells the position to the first source, in
 *         the caller's order, that takes it, and reverts only when the seller
 *         would receive less than their stated least.
 * @dev    The routes stay as they are. Each fill runs through its route's own
 *         entry, by a Diamond-only self-call (`sellLoanViaBuyOfferFor`,
 *         `takeoverInstantFor`) that carries every check, price rule and
 *         seller-claim rule of the public entry. A source that refuses is
 *         unwound alone and reported with the error its route raised.
 *
 *         What the seller receives is MEASURED: the rise of the holder's free
 *         vault balance in the lending asset across the fill, which is where
 *         every sale route pays a seller (the payout rule). The least is held
 *         against that figure, never against a route's own report.
 *
 *         {previewSellNow} runs the same fills and unwinds each one, so the
 *         preview and the fill are one computation: the amounts it reports
 *         are what {sellNow} would move in the same block.
 *
 *         A position sells whole (PLT-011 / PLT-012; the part sale, #3674,
 *         was withdrawn 2026-11-29): the sources are tried in order until
 *         one takes all of it, and the rest are not tried.
 */
contract LenderCashOutFacet is DiamondReentrancyGuard, DiamondPausable {
    /// @notice The kinds of buyer "Sell now" draws on.
    /// @dev    APPEND-ONLY. `BuyingSlot` is an Auto-lend slot that buys
    ///         existing loans at a price (#3667 Part B,
    ///         `InstantTakeoverFacet.sellToSlot`).
    enum SourceKind {
        TakeoverSlot,
        BuyOffer,
        BuyingSlot
    }

    /// @notice One buyer the caller found off chain.
    /// @param kind      The kind of buyer.
    /// @param slotOwner A slot's owner (TakeoverSlot, BuyingSlot).
    /// @param slot      The slot index (TakeoverSlot, BuyingSlot).
    /// @param offerId   The standing buy offer (BuyOffer).
    struct CashSource {
        SourceKind kind;
        address slotOwner;
        uint8 slot;
        uint256 offerId;
    }

    /// @notice What one source would do, or did.
    /// @param filled   The source took the position.
    /// @param received What reached the seller's vault from this source.
    /// @param reason   The source's refusal, ABI-encoded as the error its
    ///                 route raised (empty when it filled, or was not tried).
    struct SourceOutcome {
        bool filled;
        uint256 received;
        bytes reason;
    }

    /// @notice The lender's own route that already stands on a position and
    ///         excludes the others (§3: one open route per position). The
    ///         borrower's offset is not one: it excludes nothing here and is
    ///         stated in {CashOptions.offsetOfferId}.
    enum OpenRoute {
        None,
        Listing,
        Advance
    }

    /// @notice One choice's answer.
    /// @param open      The choice is open for this caller now.
    /// @param refusals  Every refusal, as the verdict reports them.
    struct ChoiceVerdict {
        bool open;
        SaleExitVerdictFacet.SaleRefusal[] refusals;
    }

    /// @notice The door's whole answer for one position.
    /// @param loanId          The loan the position belongs to.
    /// @param holder          The position's holder now.
    /// @param sellNow         The "Sell now" choice.
    /// @param sellAtMyPrice   The "Sell at my price" choice (the listing).
    /// @param borrowAgainstIt The "Borrow against it" choice (the advance).
    /// @param openRoute       The route already standing on the position.
    /// @param sourceKinds     The source kinds the holder may name here: a
    ///                        standing buy offer, a buying slot, and a
    ///                        takeover slot where the instant market runs.
    /// @param maxSellPrincipal What a sale sells: always the whole
    ///                        outstanding principal (a position sells whole).
    /// @param advanceCeiling  The largest advance the rules allow before any
    ///                        slot is chosen: 85% of the outstanding principal.
    ///                        A slot's own share and rate lower it; read
    ///                        `previewAdvance` for a figure a slot would pay.
    /// @param dueAt           The loan's due date.
    /// @param graceEndsAt     The last day of its grace period: how long the
    ///                        loan can stay open without a sale, and what a
    ///                        standing buyer's terms are held against.
    /// @param offsetOfferId   The borrower's open offset offer on the loan, or
    ///                        0. It closes the loan when it is taken and pays
    ///                        whoever holds the position then, so a buyer can
    ///                        be paid off early.
    struct CashOptions {
        uint256 loanId;
        address holder;
        ChoiceVerdict sellNow;
        ChoiceVerdict sellAtMyPrice;
        ChoiceVerdict borrowAgainstIt;
        OpenRoute openRoute;
        SourceKind[] sourceKinds;
        uint256 maxSellPrincipal;
        uint256 advanceCeiling;
        uint256 dueAt;
        uint256 graceEndsAt;
        uint256 offsetOfferId;
    }

    /// @notice At most this many sources per call (§4).
    uint256 public constant MAX_SELL_NOW_SOURCES = 8;

    /// @notice A slot owner gave or withdrew the consent to buy existing loans.
    event BuyingSlotSet(
        address indexed owner, address indexed lendingAsset, address indexed collateralAsset, uint8 slot, bool consent
    );
    /// @notice A holder set a sale instruction anyone may carry out (#3790 K2).
    /// @custom:event-category state-change/consent
    event SaleInstructionSet(
        uint256 indexed loanId,
        address indexed holder,
        LibVaipakam.SaleInstructionKind kind,
        uint16 priceBps,
        uint64 earliest,
        uint64 validUntil
    );
    /// @notice A holder cleared its sale instruction.
    /// @custom:event-category state-change/consent
    event SaleInstructionCleared(uint256 indexed loanId, address indexed holder);

    /// @notice The token is not a live loan's lender position.
    error NotLenderPosition(uint256 tokenId);
    /// @notice Too many sources, or none.
    error SellNowSourceCount(uint256 count);
    /// @notice The fills reached less than the seller's stated least.
    error SellNowBelowLeast(uint256 received, uint256 least);
    /// @notice A position sells whole: a sale of part of it is refused.
    error PositionSellsWhole(uint256 asked, uint256 principal);
    /// @notice Only the holder may sell through the door (#3790 K2).
    error SourceNeedsHolder(SourceKind kind);
    /// @dev The preview's simulated fill: carries what the fill moved.
    error SellNowSimulated(uint256 received);

    /// @notice A source was tried and refused; the next was tried.
    event SellNowSourceSkipped(
        uint256 indexed tokenId, uint256 indexed loanId, uint256 index, SourceKind kind, bytes reason
    );
    /// @notice "Sell now" sold the position.
    /// @param received What reached the seller's vault, measured.
    /// @param index    The source that took it.
    event SellNowFilled(
        uint256 indexed tokenId,
        uint256 indexed loanId,
        address indexed seller,
        SourceKind kind,
        uint256 index,
        uint256 received,
        uint256 least
    );

    // ─── The one read ───────────────────────────────────────────────────

    /**
     * @notice The three choices for lender position `tokenId` and `caller`.
     * @param  tokenId The lender position token (never the loan alone:
     *                 the token names the position).
     * @param  caller  Who would act. Only the holder may; any other caller
     *                 reads every sale route refused.
     * @param  amount  Cash wanted: 0 for "all of it" (sell) or "as much as
     *                 the rules allow" (advance). Any other figure than
     *                 the whole principal refuses both sale choices
     *                 ({PositionSellsWhole}); a position sells whole.
     */
    function cashOptions(uint256 tokenId, address caller, uint256 amount)
        external
        view
        returns (CashOptions memory o)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 loanId = _loanOf(s, tokenId);
        LibVaipakam.Loan storage loan = s.loans[loanId];
        o.loanId = loanId;
        o.holder = LibPositionNFT.holderOrZero(tokenId);

        (SaleExitVerdictFacet.SaleRefusal[] memory direct, SaleExitVerdictFacet.SaleRefusal[] memory listing) =
            SaleExitVerdictFacet(address(this)).saleExitVerdict(loanId, caller);
        // The door is the holder's own (#3790 K2): the verdict refuses any
        // other caller on both sale routes. A takeover the holder wants run
        // without it is a per-loan instruction anyone may execute
        // ({setSaleInstruction}), not a caller this door admits.
        if (amount != 0 && amount != loan.principal) {
            bytes memory part = abi.encodeWithSelector(PositionSellsWhole.selector, amount, loan.principal);
            direct = _append(direct, part);
            listing = _append(listing, part);
        }
        o.sellNow = ChoiceVerdict(direct.length == 0, direct);
        o.sellAtMyPrice = ChoiceVerdict(listing.length == 0, listing);
        SaleExitVerdictFacet.SaleRefusal[] memory adv =
            LenderAdvanceRuleFacet(address(this)).advanceRefusals(loanId, caller, amount);
        o.borrowAgainstIt = ChoiceVerdict(adv.length == 0, adv);

        if (LibAdvance.locked(s, loanId)) o.openRoute = OpenRoute.Advance;
        else if (s.loanToSaleOfferId[loanId] != 0) o.openRoute = OpenRoute.Listing;
        o.offsetOfferId = s.loanToOffsetOfferId[loanId];

        // The kinds of source the holder may name: a standing buy offer, a
        // buying slot, and a takeover slot where the instant market runs.
        // A basket loan (#4537) is sold to a buy offer only: a slot is priced
        // on one pair.
        uint256 kinds = LibLoanCollateral.isBasket(loan) ? 1 : (s.instantCfg.enabled ? 3 : 2);
        o.sourceKinds = new SourceKind[](kinds);
        o.sourceKinds[0] = SourceKind.BuyOffer;
        if (kinds > 1) o.sourceKinds[1] = SourceKind.BuyingSlot;
        if (kinds > 2) o.sourceKinds[2] = SourceKind.TakeoverSlot;
        o.maxSellPrincipal = loan.principal;
        o.advanceCeiling = (loan.principal * LenderAdvanceFacet(address(this)).ADVANCE_MAX_SHARE_BPS()) / 10_000;
        (o.dueAt, o.graceEndsAt) = _loanEnd(loanId);
    }

    /// @dev The loan's due date and the end of its grace period, by the clock.
    function _loanEnd(uint256 loanId) private view returns (uint256 dueAt, uint256 graceEndsAt) {
        (dueAt, graceEndsAt,) = LoanClockFacet(address(this)).standingBuyerEnd(loanId, block.timestamp);
    }

    // ─── Sell now ───────────────────────────────────────────────────────

    /**
     * @notice Sell lender position `tokenId` to the first of `sources` that
     *         takes it, receiving at least `least` in the lending asset.
     * @param  tokenId The lender position token.
     * @param  sources Buyers found off chain, best first (1 to 8).
     * @param  least   The least the seller will receive, in all.
     * @param  maxHeld The most held balance that may go with the position.
     * @param  validUntil The transaction deadline.
     * @return received What reached the seller's vault, measured.
     * @return outcomes One outcome per source, in order.
     */
    function sellNow(
        uint256 tokenId,
        CashSource[] calldata sources,
        uint256 least,
        uint256 maxHeld,
        uint64 validUntil
    ) external nonReentrant whenNotPaused returns (uint256 received, SourceOutcome[] memory outcomes) {
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 loanId = _loanOf(s, tokenId);
        address seller = LibPositionNFT.ownerOf(tokenId);
        outcomes = _run(s, tokenId, loanId, seller, msg.sender, sources, least, maxHeld, false);
        uint256 index = type(uint256).max;
        for (uint256 i; i < outcomes.length; ++i) {
            if (outcomes[i].filled) {
                received = outcomes[i].received;
                index = i;
            } else if (outcomes[i].reason.length != 0) {
                emit SellNowSourceSkipped(tokenId, loanId, i, sources[i].kind, outcomes[i].reason);
            }
        }
        if (received < least || index == type(uint256).max) revert SellNowBelowLeast(received, least);
        emit SellNowFilled(tokenId, loanId, seller, sources[index].kind, index, received, least);
    }

    /**
     * @notice What {sellNow} would do now for `caller`, source by source.
     * @dev    Runs each fill exactly as {sellNow} does and unwinds it, so the
     *         figures are the fill's own. Not a view (the fills write before
     *         they unwind); call it with `eth_call`. Nothing it does remains.
     */
    function previewSellNow(uint256 tokenId, address caller, CashSource[] calldata sources, uint256 maxHeld)
        external
        nonReentrant
        returns (SourceOutcome[] memory outcomes)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 loanId = _loanOf(s, tokenId);
        outcomes =
            _run(s, tokenId, loanId, LibPositionNFT.ownerOf(tokenId), caller, sources, 0, maxHeld, true);
    }

    /**
     * @notice One fill, run and unwound for {previewSellNow}.
     * @dev    `address(this)`-gated, and always reverts: with
     *         {SellNowSimulated} carrying what reached the seller, or with the
     *         route's own refusal.
     */
    function simulateSellNowFill(
        uint256 loanId,
        address seller,
        address caller,
        CashSource calldata src,
        uint256 least,
        uint256 maxHeld
    ) external {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        uint256 got = _fillOnce(loanId, seller, caller, src, least, maxHeld);
        revert SellNowSimulated(got);
    }

    /**
     * @notice One fill for {sellNow}, as its own call frame so a refusal
     *         unwinds that source alone.
     * @dev    `address(this)`-gated.
     * @return got What reached the seller's vault, measured.
     */
    function sellNowFill(
        uint256 loanId,
        address seller,
        address caller,
        CashSource calldata src,
        uint256 least,
        uint256 maxHeld
    ) external returns (uint256 got) {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        got = _fillOnce(loanId, seller, caller, src, least, maxHeld);
    }

    // ─── #3667 Part B: the buying slot's consent and the holder's floor ──
    // Their entries live on the door, beside the seller's own choices; the
    // sale itself is `InstantTakeoverFacet.sellToSlot`, which reads both.

    /**
     * @notice Give or withdraw a slot's consent to buy existing loans at a
     *         price. Separate from the instant market's takeover consent.
     *         Cleared whenever the slot's terms are set again.
     * @dev    A slot kept for authorized solvers can't give it: anyone may
     *         sell into a buying slot.
     * @param  validUntil The last time this transaction may run.
     */
    function setBuyingSlot(
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        bool consent,
        uint64 validUntil
    ) external nonReentrant whenNotPaused {
        LibBasketSlot.requirePairKey(collateralAsset);
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (consent) {
            LibTerms.requireSettingForOpening(msg.sender, true);
            LibProtectedAccount.requireCanOpen(msg.sender);
            LibVaipakam.LenderIntent storage intent =
                s.lenderIntent[msg.sender][lendingAsset][collateralAsset][slot];
            if (!intent.active) revert LibIntentFill.LenderIntentInactive();
            if (intent.requiresKeeperAuth) revert InstantMarketFacet.InstantSlotSolverOnly();
        }
        s.buyingSlot[msg.sender][lendingAsset][collateralAsset][slot] =
            LibVaipakam.BuyingSlot({consent: consent, setAt: uint64(block.timestamp)});
        emit BuyingSlotSet(msg.sender, lendingAsset, collateralAsset, slot, consent);
    }

    /// @notice A slot's consent to buy existing loans.
    function getBuyingSlot(address owner, address lendingAsset, address collateralAsset, uint8 slot)
        external
        view
        returns (LibVaipakam.BuyingSlot memory)
    {
        return LibVaipakam.storageSlot().buyingSlot[owner][lendingAsset][collateralAsset][slot];
    }

    /**
     * @notice #3790 K2 — say how the caller's lender position on `loanId` may
     *         leave without it; anyone may then carry that out, choosing
     *         nothing but the slot, which never changes what the holder
     *         receives (`LibSaleInstruction`):
     *         - FaceValue (`priceBps` 0): handed to an Auto-lend slot that
     *           consented to takeovers, which pays the principal outstanding
     *           (`InstantTakeoverFacet.takeoverInstant`);
     *         - AtPrice: sold to a slot that buys existing loans, which pays
     *           EXACTLY `priceBps` of the principal outstanding at the sale,
     *           and only when its own rule price reaches it
     *           (`InstantTakeoverFacet.sellToSlot`). A buyer whose rule would
     *           have paid more still pays this price.
     *         Replaces any earlier instruction for the loan. It lapses when
     *         the position moves by any route, at `validUntil`, and with any
     *         slot sale or takeover of the loan. Refused while the holder's
     *         positions are under a lock.
     * @param  loanId     The loan; the caller must hold its lender position.
     * @param  kind       FaceValue or AtPrice.
     * @param  priceBps   AtPrice: 1 to 10,000; FaceValue: 0.
     * @param  earliest   The first moment it may run (0 = at once).
     * @param  validUntil The last moment it may run; after now and after
     *                    `earliest`.
     */
    function setSaleInstruction(
        uint256 loanId,
        LibVaipakam.SaleInstructionKind kind,
        uint16 priceBps,
        uint64 earliest,
        uint64 validUntil
    ) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 tokenId = s.loans[loanId].lenderTokenId;
        address holder = LibPositionNFT.ownerOf(tokenId);
        if (msg.sender != holder) revert IVaipakamErrors.NotNFTOwner();
        if (
            kind == LibVaipakam.SaleInstructionKind.None
                || (kind == LibVaipakam.SaleInstructionKind.FaceValue ? priceBps != 0 : priceBps == 0)
                || priceBps > LibVaipakam.BASIS_POINTS || validUntil <= block.timestamp || earliest >= validUntil
                || validUntil > block.timestamp + LibSaleInstruction.MAX_LIFETIME
        ) revert LibSaleInstruction.SaleInstructionInvalid(uint8(kind), priceBps, earliest, validUntil);
        // #4537 — a basket loan is not sold to a buying slot, so an
        // instruction that could never run is refused where it is set.
        if (LibLoanCollateral.isBasket(s.loans[loanId])) revert LibLoanCollateral.BasketNotSupported(msg.sig);
        // The run is a sale: refused on a closing network, never asked the
        // Terms. Clearing the instruction asks nothing.
        LibTerms.requireSettingForSale(msg.sender, true);
        LibSaleInstruction.requireHolderFree(holder);
        // The sale is somebody else's step, which makes no vault for the
        // seller it pays (VLT-034), so the holder's is made here.
        LibFacet.vaultOf(holder);
        s.saleInstruction[loanId] = LibVaipakam.SaleInstruction({
            holder: holder,
            kind: kind,
            priceBps: priceBps,
            earliest: earliest,
            validUntil: validUntil,
            tokenId: tokenId,
            moves: LibPositionNFT.transferCountOf(tokenId),
            lockGeneration: LibProtectedAccount.lockGeneration(holder)
        });
        emit SaleInstructionSet(loanId, holder, kind, priceBps, earliest, validUntil);
    }

    /// @notice #3790 K2 — clear the sale instruction on `loanId`. Only the
    ///         lender position's current holder may.
    function clearSaleInstruction(uint256 loanId) external nonReentrant {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address holder = LibPositionNFT.ownerOf(s.loans[loanId].lenderTokenId);
        if (msg.sender != holder) revert IVaipakamErrors.NotNFTOwner();
        delete s.saleInstruction[loanId];
        emit SaleInstructionCleared(loanId, holder);
    }

    /// @notice The sale instruction on `loanId` as set, whether it is
    ///         runnable now, and why not when it is not.
    /// @dev    `reason` is the ABI-encoded error the run would raise for the
    ///         instruction itself, empty when runnable or when none is set:
    ///         `SaleInstructionNotLive` (lapsed: the position moved, or past
    ///         its end time), `SaleInstructionEndedByLock` (the holder's
    ///         positions were locked after it was set; it stays ended when the
    ///         lock lifts, design ruling 2026-11-21) or `SaleInstructionNotYet`
    ///         (before its earliest time). A runnable instruction can still be refused by the
    ///         run's other checks (the sale exit verdict, the slot).
    function getSaleInstruction(uint256 loanId)
        external
        view
        returns (LibVaipakam.SaleInstruction memory ins, bool runnable, bytes memory reason)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        ins = s.saleInstruction[loanId];
        if (ins.kind == LibVaipakam.SaleInstructionKind.None) return (ins, false, reason);
        try this.requireSaleInstructionLive(loanId, ins.holder, ins.kind) {
            runnable = true;
        } catch (bytes memory why) {
            reason = why;
        }
    }

    /// @notice Reverts unless the sale instruction on `loanId` is live now
    ///         for `holder` and `kind`: the run's own rule
    ///         (`LibSaleInstruction.requireLive`), as a read.
    function requireSaleInstructionLive(uint256 loanId, address holder, LibVaipakam.SaleInstructionKind kind)
        external
        view
    {
        LibSaleInstruction.requireLive(LibVaipakam.storageSlot(), loanId, holder, kind);
    }

    // ─── Internals ──────────────────────────────────────────────────────

    function _run(
        LibVaipakam.Storage storage s,
        uint256 tokenId,
        uint256 loanId,
        address seller,
        address caller,
        CashSource[] calldata sources,
        uint256 least,
        uint256 maxHeld,
        bool simulate
    ) private returns (SourceOutcome[] memory outcomes) {
        if (sources.length == 0 || sources.length > MAX_SELL_NOW_SOURCES) {
            revert SellNowSourceCount(sources.length);
        }
        tokenId; // the position is named by the token; the loan is its record
        outcomes = new SourceOutcome[](sources.length);
        for (uint256 i; i < sources.length; ++i) {
            bytes memory reason = _precheck(s, loanId, seller, caller, sources[i]);
            if (reason.length != 0) {
                outcomes[i].reason = reason;
                continue;
            }
            (bool ok, bytes memory ret) = address(this).call(
                abi.encodeWithSelector(
                    simulate ? this.simulateSellNowFill.selector : this.sellNowFill.selector,
                    loanId, seller, caller, sources[i], least, maxHeld
                )
            );
            if (simulate) {
                if (ret.length == 36 && bytes4(ret) == SellNowSimulated.selector) {
                    outcomes[i].filled = true;
                    outcomes[i].received = abi.decode(_tail(ret), (uint256));
                } else {
                    outcomes[i].reason = ret;
                }
                // The preview reports every source on its own: each fill is
                // unwound, so a later source is judged on the same position.
                continue;
            }
            if (ok) {
                outcomes[i].filled = true;
                outcomes[i].received = abi.decode(ret, (uint256));
                break; // sold whole: the rest are not tried
            }
            outcomes[i].reason = ret;
        }
    }

    /// @dev The refusals the door itself raises before a source is tried.
    function _precheck(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address seller,
        address caller,
        CashSource calldata src
    ) private view returns (bytes memory) {
        if (caller != seller) return abi.encodeWithSelector(SourceNeedsHolder.selector, src.kind);
        s;
        return "";
    }

    /// @dev Runs one source and measures what reached the seller's vault.
    function _fillOnce(
        uint256 loanId,
        address seller,
        address caller,
        CashSource calldata src,
        uint256 least,
        uint256 maxHeld
    ) private returns (uint256 got) {
        address asset = LibVaipakam.storageSlot().loans[loanId].principalAsset;
        uint256 before = LibDepositoryLedger.holding(seller, asset, 0);
        if (src.kind == SourceKind.BuyOffer) {
            EarlyWithdrawalDirectFacet(address(this)).sellLoanViaBuyOfferFor(
                seller, loanId, src.offerId, least, maxHeld
            );
        } else if (src.kind == SourceKind.BuyingSlot) {
            InstantTakeoverFacet(address(this)).sellToSlotFor(caller, loanId, src.slotOwner, src.slot, least);
        } else {
            InstantTakeoverFacet(address(this)).takeoverInstantFor(caller, loanId, src.slotOwner, src.slot);
        }
        got = LibDepositoryLedger.holding(seller, asset, 0) - before;
        if (got < least) revert SellNowBelowLeast(got, least);
    }

    function _loanOf(LibVaipakam.Storage storage s, uint256 tokenId) private view returns (uint256 loanId) {
        loanId = LibPositionNFT._storage().loanIds[tokenId];
        if (loanId == 0 || s.loans[loanId].lenderTokenId != tokenId) revert NotLenderPosition(tokenId);
    }

    function _append(SaleExitVerdictFacet.SaleRefusal[] memory a, bytes memory reason)
        private
        pure
        returns (SaleExitVerdictFacet.SaleRefusal[] memory out)
    {
        out = new SaleExitVerdictFacet.SaleRefusal[](a.length + 1);
        for (uint256 i; i < a.length; ++i) out[i] = a[i];
        out[a.length] = SaleExitVerdictFacet.SaleRefusal(reason, 0);
    }

    function _tail(bytes memory ret) private pure returns (bytes memory out) {
        out = new bytes(ret.length - 4);
        for (uint256 i; i < out.length; ++i) out[i] = ret[i + 4];
    }

    // ─── The slot routes' previews ────────────────────────────────────────
    // Each runs its route's own admission on InstantTakeoverFacet (the revert
    // form, through the Diamond) and returns its verdict, so a preview and the
    // route cannot disagree. Moved here from InstantTakeoverFacet (#3760,
    // EIP-170 room), beside the door's own preview; selectors unchanged.

    /// @notice #3761 — whether {takeoverInstant} would accept handing
    ///         `loanId` to `incoming`'s slot `slot` if `caller` sent it now,
    ///         and what the outgoing holder would receive.
    /// @dev    Runs the same admission the takeover runs
    ///         ({InstantTakeoverFacet.requireTakeoverAdmissible}),
    ///         so the two cannot disagree. A refusal is returned as the custom
    ///         error the takeover would raise. What it does not cover: the
    ///         transaction deadline and the pause.
    /// @return accepted      Whether the takeover would be accepted.
    /// @return refusal       The ABI-encoded error it would revert with, or
    ///                       empty when accepted.
    /// @return principalPaid The principal outstanding the incoming slot pays
    ///                       into the outgoing holder's vault. A token that
    ///                       charges on transfer delivers less; the takeover
    ///                       measures what arrives. The holder's earned
    ///                       interest is not in it: it stays a seller claim on
    ///                       the loan, paid as the borrower pays interest.
    /// @return dueAt         The loan's due date.
    /// @return graceEndsAt   The last day of its grace period.
    function previewTakeover(uint256 loanId, address caller, address incoming, uint8 slot)
        external
        view
        returns (bool accepted, bytes memory refusal, uint256 principalPaid, uint256 dueAt, uint256 graceEndsAt)
    {
        (dueAt, graceEndsAt) = _loanEnd(loanId);
        try InstantTakeoverFacet(address(this)).requireTakeoverAdmissible(loanId, caller, incoming, slot) returns (uint256 principal) {
            return (true, "", principal, dueAt, graceEndsAt);
        } catch (bytes memory reason) {
            return (false, reason, 0, dueAt, graceEndsAt);
        }
    }

    /// @notice Whether {sellToSlot} would accept selling `loanId` to
    ///         `incoming`'s slot `slot` if `caller` sent it now, and the
    ///         price. Runs the sale's own admission. What it does not cover:
    ///         the deadline, the pause and the seller's least. Under the
    ///         holder's instruction the price is the holder's own. A token
    ///         that charges on transfer delivers
    ///         less than the price; the sale measures what arrives. Also
    ///         states the loan's due date and the last day of its grace
    ///         period, the two dates the slot's terms are held against.
    function previewSellToSlot(uint256 loanId, address caller, address incoming, uint8 slot)
        external
        view
        returns (bool accepted, bytes memory refusal, uint256 price, uint256 dueAt, uint256 graceEndsAt)
    {
        (dueAt, graceEndsAt) = _loanEnd(loanId);
        try InstantTakeoverFacet(address(this)).requireSellToSlotAdmissible(loanId, caller, incoming, slot) returns (uint256 p) {
            return (true, "", p, dueAt, graceEndsAt);
        } catch (bytes memory reason) {
            return (false, reason, 0, dueAt, graceEndsAt);
        }
    }

    /**
     * @notice The incoming lender's screens on a slot takeover or a sale to a
     *         buying slot, as a standing participant: sanctions, the
     *         position-move screen (its read-only half: the takeover's own
     *         call to the gate refuses exactly these and may also clear a
     *         stale registry entry), country and KYC against the borrower,
     *         and risk access for the pair. Reverts with the first refusal.
     * @dev    The body of `InstantTakeoverFacet`'s admission step, moved here
     *         unchanged for EIP-170 room; the takeover, its sale and both
     *         previews reach it through the admission rule. Read-only.
     */
    function screenTakeoverIncoming(uint256 loanId, address holder, address incoming, address borrowerNow)
        external
        view
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibVaipakam.assertMayOpenScreen(incoming);
        if (LibVaipakam.positionMovePartyBlocked(holder)) revert LibVaipakam.SanctionedAddress(holder);
        if (LibVaipakam.positionMovePartyBlocked(incoming)) revert LibVaipakam.SanctionedAddress(incoming);
        LibCompliance.enforceCountryAndKyc(address(this), incoming, borrowerNow, loan);
        if (LibVaipakam.cfgRiskAccessGateEnabled()) {
            LibRiskAccess.assertActorMayTransact(
                s,
                incoming,
                LibRiskAccess.PairId({
                    lendAsset: loan.principalAsset,
                    lendType: loan.assetType,
                    lendTokenId: loan.tokenId,
                    collAsset: LibLoanCollateral.asset(loan),
                    collType: LibLoanCollateral.assetType(loan),
                    collTokenId: LibLoanCollateral.tokenId(loan),
                    prepayAsset: loan.prepayAsset
                })
            );
        }
    }
}
