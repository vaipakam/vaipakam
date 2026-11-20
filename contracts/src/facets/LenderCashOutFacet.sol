// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {SaleExitVerdictFacet} from "./SaleExitVerdictFacet.sol";
import {EarlyWithdrawalDirectFacet} from "./EarlyWithdrawalDirectFacet.sol";
import {InstantTakeoverFacet} from "./InstantTakeoverFacet.sol";
import {LenderAdvanceFacet} from "./LenderAdvanceFacet.sol";
import {LibAdvance} from "../libraries/LibAdvance.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibIntentFill} from "../libraries/LibIntentFill.sol";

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
 *         Until the lender side can be divided (#3674), a position is sold
 *         whole: the sources are tried in order until one takes all of it,
 *         and the rest are not tried.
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

    /// @notice The route that already stands on a position and excludes the
    ///         others (§3: one open route per position).
    enum OpenRoute {
        None,
        Listing,
        Offset,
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
    /// @param sourceKinds     The source kinds `caller` may name here: a
    ///                        standing buy offer for the holder alone, a
    ///                        buying slot (for a keeper only under the
    ///                        holder's live floor), a takeover slot where the
    ///                        instant market runs.
    /// @param maxSellPrincipal The largest part that may be sold: the whole
    ///                        outstanding principal until the part sale exists.
    /// @param advanceCeiling  The largest advance the rules allow before any
    ///                        slot is chosen: 85% of the outstanding principal.
    ///                        A slot's own share and rate lower it; read
    ///                        `previewAdvance` for a figure a slot would pay.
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
    }

    /// @notice At most this many sources per call (§4).
    uint256 public constant MAX_SELL_NOW_SOURCES = 8;

    /// @notice The floor is outside 1..10,000, or its deadline has passed.
    error SlotSaleFloorInvalid(uint16 floorBps, uint64 validUntil);
    /// @notice Only the lender position's holder sets its floor.
    error SlotSaleFloorNotHolder(address caller);
    /// @notice A slot owner gave or withdrew the consent to buy existing loans.
    event BuyingSlotSet(
        address indexed owner, address indexed lendingAsset, address indexed collateralAsset, uint8 slot, bool consent
    );
    /// @notice A holder set (or cleared, `floorBps` 0) the lowest price a
    ///         keeper may sell their position to a buying slot for.
    event SlotSaleFloorSet(uint256 indexed loanId, address indexed holder, uint16 floorBps, uint64 validUntil);

    /// @notice The token is not a live loan's lender position.
    error NotLenderPosition(uint256 tokenId);
    /// @notice Too many sources, or none.
    error SellNowSourceCount(uint256 count);
    /// @notice The fills reached less than the seller's stated least.
    error SellNowBelowLeast(uint256 received, uint256 least);
    /// @notice A part of a position cannot be sold until the part sale exists.
    error PartSaleNotAvailable(uint256 asked, uint256 principal);
    /// @notice Only the holder may sell into a standing buy offer; a keeper
    ///         acting for the holder may only use a takeover slot.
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
     * @param  tokenId The lender position token (never the loan alone: one
     *                 wallet may hold several positions of one loan, #3674).
     * @param  caller  Who would act: the holder, or a keeper for it.
     * @param  amount  Cash wanted: 0 for "all of it" (sell) or "as much as
     *                 the rules allow" (advance). A part sale is refused by
     *                 name until it exists.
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
        // A keeper acting under the holder's early-withdrawal mandate sells
        // to a slot only (a takeover slot, or a buying slot at or above the
        // holder's live floor), and the slot routes judge the sale as the
        // holder: so is "sell now" here, with each slot route's own
        // position-level rule added, read from the one copy the route itself
        // reverts with. It is open when either slot route is.
        bool keeperFor = o.holder != address(0) && caller != o.holder
            && LibAuth.keeperMayActFor(caller, LibVaipakam.KEEPER_ACTION_INIT_EARLY_WITHDRAW, loanId, o.holder);
        bool keeperBuys;
        if (keeperFor) {
            (direct,) = SaleExitVerdictFacet(address(this)).saleExitVerdict(loanId, o.holder);
            // The slot routes screen the keeper itself before acting as the
            // holder; so does the read.
            if (LibVaipakam.isSanctionedAddress(caller)) {
                direct = _append(direct, abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, caller));
            }
            InstantTakeoverFacet host = InstantTakeoverFacet(address(this));
            bytes memory takeover = host.takeoverPositionRefusal(loanId);
            bytes memory buying = host.slotSalePositionRefusal(loanId);
            if (buying.length == 0 && host.keeperSlotSaleFloor(loanId, o.holder) == type(uint256).max) {
                buying = abi.encodeWithSelector(
                    InstantTakeoverFacet.SlotSaleKeeperFloor.selector, loanId, 0, type(uint256).max
                );
            }
            keeperBuys = buying.length == 0;
            if (takeover.length != 0 && !keeperBuys) {
                direct = _append(direct, abi.encodeWithSelector(SourceNeedsHolder.selector, SourceKind.BuyOffer));
                direct = _append(direct, takeover);
                direct = _append(direct, buying);
            }
        }
        if (amount != 0 && amount != loan.principal) {
            bytes memory part = abi.encodeWithSelector(PartSaleNotAvailable.selector, amount, loan.principal);
            direct = _append(direct, part);
            listing = _append(listing, part);
        }
        o.sellNow = ChoiceVerdict(direct.length == 0, direct);
        o.sellAtMyPrice = ChoiceVerdict(listing.length == 0, listing);
        SaleExitVerdictFacet.SaleRefusal[] memory adv =
            LenderAdvanceFacet(address(this)).advanceRefusals(loanId, caller, amount);
        o.borrowAgainstIt = ChoiceVerdict(adv.length == 0, adv);

        if (LibAdvance.locked(s, loanId)) o.openRoute = OpenRoute.Advance;
        else if (s.loanToSaleOfferId[loanId] != 0) o.openRoute = OpenRoute.Listing;
        else if (s.loanToOffsetOfferId[loanId] != 0) o.openRoute = OpenRoute.Offset;

        // The kinds of source this caller may name: a standing buy offer for
        // the holder alone, a buying slot for the holder (or a keeper under
        // the holder's live floor), a takeover slot where the instant market
        // runs.
        bool buys = !keeperFor || keeperBuys;
        uint256 kinds = (keeperFor ? 0 : 1) + (buys ? 1 : 0) + (s.instantCfg.enabled ? 1 : 0);
        o.sourceKinds = new SourceKind[](kinds);
        uint256 k;
        if (!keeperFor) o.sourceKinds[k++] = SourceKind.BuyOffer;
        if (buys) o.sourceKinds[k++] = SourceKind.BuyingSlot;
        if (s.instantCfg.enabled) o.sourceKinds[k] = SourceKind.TakeoverSlot;
        o.maxSellPrincipal = loan.principal;
        o.advanceCeiling = (loan.principal * LenderAdvanceFacet(address(this)).ADVANCE_MAX_SHARE_BPS()) / 10_000;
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
     */
    function setBuyingSlot(address lendingAsset, address collateralAsset, uint8 slot, bool consent)
        external
        nonReentrant
        whenNotPaused
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (consent) {
            LibVaipakam._assertNotSanctioned(msg.sender);
            LibProtectedAccount.requireCanOpen(msg.sender);
            if (!s.lenderIntent[msg.sender][lendingAsset][collateralAsset][slot].active) {
                revert LibIntentFill.LenderIntentInactive();
            }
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
     * @notice The lowest price, in basis points of the outstanding principal
     *         at the sale, a keeper may sell the caller's lender position on
     *         `loanId` to a buying slot for, until `validUntil`. `floorBps` 0
     *         clears it. It lapses when the position has another holder and
     *         is used up by the sale. Only the position's holder sets it.
     */
    function setSlotSaleFloor(uint256 loanId, uint16 floorBps, uint64 validUntil) external nonReentrant {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address holder = LibPositionNFT.ownerOf(s.loans[loanId].lenderTokenId);
        if (msg.sender != holder) revert SlotSaleFloorNotHolder(msg.sender);
        if (floorBps == 0) {
            delete s.slotSaleFloor[loanId];
            validUntil = 0;
        } else {
            if (floorBps > LibVaipakam.BASIS_POINTS || validUntil < block.timestamp) {
                revert SlotSaleFloorInvalid(floorBps, validUntil);
            }
            s.slotSaleFloor[loanId] =
                LibVaipakam.SlotSaleFloor({holder: holder, floorBps: floorBps, validUntil: validUntil});
        }
        emit SlotSaleFloorSet(loanId, holder, floorBps, validUntil);
    }

    /// @notice The holder's floor for a keeper's sale of `loanId` to a buying
    ///         slot, as set. It applies only while `holder` still holds the
    ///         position and `validUntil` has not passed.
    function getSlotSaleFloor(uint256 loanId) external view returns (LibVaipakam.SlotSaleFloor memory) {
        return LibVaipakam.storageSlot().slotSaleFloor[loanId];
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
        if (src.kind == SourceKind.BuyOffer && caller != seller) {
            return abi.encodeWithSelector(SourceNeedsHolder.selector, src.kind);
        }
        if (src.kind != SourceKind.BuyOffer && caller != seller) {
            // A keeper sells to a slot only under the holder's early-withdrawal
            // mandate, as on the slot routes' own entries (and to a buying
            // slot only at or above the holder's floor, which the sale checks).
            if (!LibAuth.keeperMayActFor(caller, LibVaipakam.KEEPER_ACTION_INIT_EARLY_WITHDRAW, loanId, seller)) {
                return abi.encodeWithSelector(IVaipakamErrors.KeeperAccessRequired.selector);
            }
        }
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
}
