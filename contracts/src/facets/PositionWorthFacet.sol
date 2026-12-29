// src/facets/PositionWorthFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {LibCollateralFigures} from "../libraries/LibCollateralFigures.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibMetricsTypes} from "../libraries/LibMetricsTypes.sol";
import {LibJsonText} from "../libraries/LibJsonText.sol";
import {LibNumeraireValue} from "../libraries/LibNumeraireValue.sol";
import {LibOfferListing} from "../libraries/LibOfferListing.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibAdvance} from "../libraries/LibAdvance.sol";
import {LibPriceGuard} from "../libraries/LibPriceGuard.sol";
import {RepayFacet} from "./RepayFacet.sol";
import {LoanClockFacet} from "./LoanClockFacet.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {LenderSideFacet} from "./LenderSideFacet.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {LibPositionMoveVerdict} from "../libraries/LibPositionMoveVerdict.sol";

/// @dev The position record's own lock read and its refusal (#3205).
interface IPositionLockRead {
    error HolderIsLocked(address holder);
    function isLocked(address holder) external view returns (bool);
}

/**
 * @title  PositionWorthFacet
 * @author Vaipakam Developer Team
 * @notice #3667 part D — one public read of what a position token is worth
 *         now and of every reason it could not move now
 *         (SecondaryDebtMarketDesign §6, §7.1). A marketplace, an aggregator
 *         or an outside lending platform quotes the figures the platform
 *         itself acts on: each one comes from the read the settlement path
 *         already uses (the repayment amount, the loan's risk reads, its
 *         clock, the claim rows, the advance), never from a second copy of a
 *         rule. A figure the platform cannot know now (a missing price, a
 *         read that refuses) is reported as unknown, never as a guess. The
 *         token's state number and the time it may next move are repeated
 *         from `VaipakamNFTFacet.positionState`, not recomputed.
 *         It also hosts the position's summary ({getNFTPositionSummary}):
 *         the loan's terms, what is locked and what is claimable, which
 *         `VaipakamNFTMetadataFacet.tokenURI` renders. #4537 moved it here
 *         from `MetricsFacet`, which had no EIP-170 room for a basket's legs.
 * @dev    Views on their own facet. They move nothing and hold no state.
 */
contract PositionWorthFacet {
    /// @notice `tokenId` was never minted.
    error PositionWorthNoToken(uint256 tokenId);

    /// @notice The worth of one position token.
    /// @param tokenId          The token.
    /// @param loanId           Its loan (0 for an offer's own token).
    /// @param isLender         The lender side's token, else the borrower's.
    /// @param holder           Who holds it now.
    /// @param status           The loan's status.
    /// @param principalAsset   The lending asset.
    /// @param collateralAsset  The collateral asset.
    /// @param principal        Principal outstanding.
    /// @param collateralAmount Collateral pledged now.
    /// @param owedNow          What a full repayment pays now: principal,
    ///                         interest and any late fee (`RepayFacet`'s own
    ///                         figure). Valid only with `owedKnown`.
    /// @param owedKnown        The repayment figure could be read.
    /// @param collateralValue  The collateral's value now, 1e18 numeraire.
    /// @param debtValue        `owedNow`'s value now, 1e18 numeraire.
    /// @param valueKnown       Both values could be read (both prices known).
    /// @param ltvBps           Loan-to-value now, basis points.
    /// @param healthFactor     Health factor now, 1e18.
    /// @param riskKnown        Both risk reads answered.
    /// @param principalTier    The lending asset's effective liquidity tier.
    /// @param collateralTier   The collateral's effective liquidity tier.
    /// @param dueAt            The effective due date (pauses credited).
    /// @param graceEnd         The effective grace end.
    /// @param pastDue          Active and past its due date.
    /// @param claimableNow     The holder's part of a recorded, unclaimed
    ///                         terminal claim (lender: after past sellers),
    ///                         with what it is in ({ClaimNow}): the lending
    ///                         asset after a repayment or a retry that sold,
    ///                         the collateral after an in-kind end. All zero
    ///                         when nothing is recorded. Valid only with
    ///                         `claimKnown`.
    /// @param claimKnown       False while an open advance has not yet taken
    ///                         its share of a recorded lender claim, and while
    ///                         that claim still waits in its payer's vault
    ///                         with a past seller or an advance owed a part.
    /// @param heldForPosition  Lender: money held for the position (paid to
    ///                         the holder at the terminal claim). Borrower:
    ///                         a principal surplus held for the holder.
    /// @param sellerClaimsAhead Lender: what earlier platform sellers of the
    ///                         position are owed out of its interest, paid
    ///                         before the holder: their share of a recorded
    ///                         terminal claim, else the gross interest their
    ///                         open claims are owed now. In
    ///                         `claimableNow.asset` while a terminal claim
    ///                         is recorded, else in the lending asset.
    /// @param advanceOpen      Lender: an advance against the position is
    ///                         open (#3760). The token cannot move while it is.
    /// @param advanceOwed      What the advance is owed now (once the loan's end
    ///                         closed it short: the shortfall, while money on
    ///                         its way can still lower it), paid ahead of the
    ///                         holder from what next arrives.
    /// @param stateNumber      The token's state number (`positionState`).
    /// @param readyAt          The earliest time it may move after value last
    ///                         left it (`positionState`).
    /// @param openRoute        The route open on the token, if any: an offset, a
    ///                         sale, a swap order, or a collateral sale listing
    ///                         (posted on the loan or on its offer). A route
    ///                         the token has moved past can't complete and is
    ///                         not stated.
    /// @param blocks           Every reason the token cannot move now, each as
    ///                         the custom error the transfer check raises:
    ///                         the gate's own verdict for a move to any
    ///                         wallet (`LibPositionMoveVerdict`, in its
    ///                         order), then the core's holder lock and the
    ///                         flagged-payee note on an advance lock.
    /// @param collateralKind   One collateral or a basket. For a basket
    ///                         `collateralAsset`, `collateralAmount` and
    ///                         `collateralTier` are zero and
    ///                         `collateralLegs` states each asset, while
    ///                         `collateralValue`, `ltvBps` and `healthFactor`
    ///                         are the whole basket's.
    /// @param collateralLegs   A basket's legs now ({LegWorth}); else empty.
    struct PositionWorth {
        uint256 tokenId;
        uint256 loanId;
        bool isLender;
        address holder;
        LibVaipakam.LoanStatus status;
        address principalAsset;
        address collateralAsset;
        uint256 principal;
        uint256 collateralAmount;
        uint256 owedNow;
        bool owedKnown;
        uint256 collateralValue;
        uint256 debtValue;
        bool valueKnown;
        uint256 ltvBps;
        uint256 healthFactor;
        bool riskKnown;
        uint8 principalTier;
        uint8 collateralTier;
        uint64 dueAt;
        uint64 graceEnd;
        bool pastDue;
        ClaimNow claimableNow;
        bool claimKnown;
        uint256 heldForPosition;
        uint256 sellerClaimsAhead;
        bool advanceOpen;
        uint256 advanceOwed;
        uint256 stateNumber;
        uint64 readyAt;
        LibPositionNFT.RouteReason openRoute;
        bytes[] blocks;
        LibVaipakam.CollateralKind collateralKind;
        LegWorth[] collateralLegs;
    }

    /// @notice #4537 — one leg of a basket: what is pledged and its value.
    /// @param asset      The leg's asset.
    /// @param amount     Pledged now.
    /// @param value      Its value now, 1e18 numeraire. Valid only with
    ///                   `valueKnown`.
    /// @param valueKnown Its price could be read.
    /// @param tier       The asset's effective liquidity tier.
    struct LegWorth {
        address asset;
        uint256 amount;
        uint256 value;
        bool valueKnown;
        uint8 tier;
    }

    /// @notice What `tokenId` is worth now, and what stops it moving.
    /// @dev    Reverts only for a token that was never minted.
    function positionWorth(uint256 tokenId) external view returns (PositionWorth memory w) {
        LibPositionNFT.ERC721Storage storage es = LibPositionNFT._storage();
        w.tokenId = tokenId;
        w.holder = LibPositionNFT.core().holderOf(tokenId);
        if (w.holder == address(0)) revert PositionWorthNoToken(tokenId);
        w.loanId = es.loanIds[tokenId];
        w.isLender = es.isLenderRoles[tokenId];
        (w.stateNumber,, w.readyAt) = LibPositionNFT.stateOf(tokenId);
        w.openRoute = LibPositionNFT.liveRouteOf(tokenId);
        // An offer's listing also ends when its holder's account is locked.
        if (
            w.openRoute == LibPositionNFT.RouteReason.OfferSaleListing
                && !LibOfferListing.isLive(
                    uint96(w.loanId == 0 ? es.offerIds[tokenId] : LibVaipakam.storageSlot().loans[w.loanId].offerId)
                )
        ) w.openRoute = LibPositionNFT.RouteReason.None;
        w.blocks = _blocks(tokenId, w);
        if (w.loanId == 0 || es.retired[tokenId]) return w;

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[w.loanId];
        w.status = loan.status;
        w.principalAsset = loan.principalAsset;
        w.principal = loan.principal;
        if (LibLoanCollateral.isBasket(loan)) {
            w.collateralKind = LibVaipakam.CollateralKind.Basket;
            _legs(w, LibLoanCollateral.legs(loan));
        } else {
            w.collateralAsset = LibLoanCollateral.asset(loan);
            w.collateralAmount = LibLoanCollateral.amount(loan);
        }
        _figures(w, loan);
        _claims(s, w);
    }

    // ─── Internals ────────────────────────────────────────────────────────

    /// @dev The loan's figures from the reads its settlement uses; each one
    ///      that refuses is left unknown.
    function _figures(PositionWorth memory w, LibVaipakam.Loan storage loan) private view {
        address self = address(this);
        try RepayFacet(self).calculateRepaymentAmount(w.loanId) returns (uint256 owed) {
            w.owedNow = owed;
            w.owedKnown = true;
        } catch {}
        try LoanClockFacet(self).getLoanDeadlines(w.loanId) returns (uint256, uint256, uint256 due, uint256 grace) {
            w.dueAt = uint64(due);
            w.graceEnd = uint64(grace);
            w.pastDue = w.status == LibVaipakam.LoanStatus.Active && block.timestamp > due;
        } catch {}
        (bool ltvKnown, uint256 ltv) = LibCollateralFigures.ltvBps(loan);
        (bool hfKnown, uint256 hf) = LibCollateralFigures.healthFactor(loan);
        if (ltvKnown && hfKnown) (w.ltvBps, w.healthFactor, w.riskKnown) = (ltv, hf, true);
        try OracleFacet(self).getEffectiveLiquidityTier(w.principalAsset) returns (uint8 t) {
            w.principalTier = t;
        } catch {}
        bool cvKnown;
        uint256 cv;
        if (w.collateralKind == LibVaipakam.CollateralKind.Basket) {
            // The whole basket is known only when every leg is.
            cvKnown = true;
            for (uint256 i; i < w.collateralLegs.length; ++i) {
                cvKnown = cvKnown && w.collateralLegs[i].valueKnown;
                cv += w.collateralLegs[i].value;
            }
        } else {
            (cvKnown, cv, w.collateralTier) = _valueAndTier(w.collateralAsset, w.collateralAmount);
        }
        if (w.owedKnown && cvKnown) {
            try NumeraireValueFacet(self).getNumeraireValue(w.principalAsset, w.owedNow, true) returns (uint256 dv) {
                (w.collateralValue, w.debtValue, w.valueKnown) = (cv, dv, true);
            } catch {}
        }
    }

    /// @dev Each leg of a basket with its own value and tier.
    function _legs(PositionWorth memory w, LibVaipakam.BasketLeg[] memory legs) private view {
        w.collateralLegs = new LegWorth[](legs.length);
        for (uint256 i; i < legs.length; ++i) {
            LegWorth memory l = w.collateralLegs[i];
            (l.asset, l.amount) = (legs[i].asset, legs[i].amount);
            (l.valueKnown, l.value, l.tier) = _valueAndTier(l.asset, l.amount);
        }
    }

    /// @dev What `amount` of `asset` is worth as collateral now, when its
    ///      price can be read, and the asset's effective liquidity tier.
    function _valueAndTier(address asset, uint256 amount) private view returns (bool known, uint256 value, uint8 tier) {
        try NumeraireValueFacet(address(this)).getNumeraireValue(asset, amount, false) returns (uint256 v) {
            (known, value) = (true, v);
        } catch {}
        try OracleFacet(address(this)).getEffectiveLiquidityTier(asset) returns (uint8 t) {
            tier = t;
        } catch {}
    }

    /// @dev What is held for, claimable by and owed ahead of the holder.
    function _claims(LibVaipakam.Storage storage s, PositionWorth memory w) private view {
        w.claimKnown = true;
        if (!w.isLender) {
            LibVaipakam.ClaimInfo memory b = s.borrowerClaims[w.loanId];
            if (b.asset != address(0) && !b.claimed) w.claimableNow = _claimNow(b, b.amount);
            (, w.heldForPosition) = LibCloseoutFreeze.borrowerHeld(s, w.loanId);
            return;
        }
        w.heldForPosition = s.heldForLender[w.loanId];
        // Read into memory: no lender-side storage pointer leaves this read
        // (the lender-side store has one writer, LibLenderSide).
        LibVaipakam.ClaimInfo memory row = s.lenderClaims[w.loanId];
        bool recorded = row.asset != address(0) && !row.claimed;
        if (recorded) {
            uint256 holderPart = LibInterestLedger.holderClaimAmount(s, w.loanId);
            w.claimableNow = _claimNow(row, holderPart);
            w.sellerClaimsAhead = row.amount - holderPart;
        } else {
            // Before a terminal row: the open seller claims as they stand,
            // which every later interest payment pays before the holder.
            w.sellerClaimsAhead = LibInterestLedger.sellersPart(s, w.loanId, type(uint256).max);
        }
        if (s.advances[w.loanId].open) {
            (LibVaipakam.Advance memory a, uint256 interestNow) = LenderSideFacet(address(this)).getAdvance(w.loanId);
            w.advanceOpen = true;
            w.advanceOwed = a.principalOwed + interestNow;
        } else if (s.parkedHeldCount[w.loanId] != 0 || s.parkedLenderLeg[w.loanId].payer != address(0)) {
            // Closed short, and money already on its way pays the rest first.
            w.advanceOwed = s.advances[w.loanId].shortfall;
        }
        // An open advance has not taken its share of the recorded row yet, and
        // a row that still waits with its payer has not been shared with
        // whoever comes before the holder: the holder's part is not known
        // until that is done (#3760).
        if (recorded && (w.advanceOpen || LibInterestLedger.rowWaitsToBeShared(s, w.loanId))) {
            // What it is in stays stated; how much is not known yet.
            (w.claimableNow.amount, w.claimableNow.quantity) = (0, 0);
            w.claimKnown = false;
        }
    }

    /// @dev `row` as owed now, with `amount` in place of the row's own.
    function _claimNow(LibVaipakam.ClaimInfo memory row, uint256 amount) private pure returns (ClaimNow memory c) {
        c = ClaimNow({
            asset: row.asset, assetType: row.assetType, tokenId: row.tokenId, amount: amount, quantity: row.quantity
        });
    }

    /// @dev Every reason the token cannot move now, as the transfer check
    ///      raises it: the wait after value left it, its holder's lock, an
    ///      advance against the position, a flagged holder.
    function _blocks(uint256 tokenId, PositionWorth memory w) private view returns (bytes[] memory out) {
        // THE move rule, the one the transfer gate reverts with
        // (LibPositionMoveVerdict), for a move to any wallet; then the
        // PositionNFT core's own holder lock (a lock of the account is among
        // the rule's own reasons), and a note on an advance lock with no end
        // date.
        bytes[] memory gate = LibPositionMoveVerdict.refusals(tokenId, w.holder, LibPositionMoveVerdict.ANY);
        out = new bytes[](gate.length + 2);
        uint256 n;
        for (; n < gate.length; ++n) {
            out[n] = gate[n];
        }
        if (IPositionLockRead(address(LibPositionNFT.core())).isLocked(w.holder)) {
            out[n++] = abi.encodeWithSelector(IPositionLockRead.HolderIsLocked.selector, w.holder);
        }
        // Stated apart: a set-aside waiting for a flagged slot owner keeps
        // the advance's lock with no end date until the flag clears.
        if (_lists(gate, LibAdvance.AdvanceLocksPosition.selector) && LibAdvance.waitsOnFlaggedPayee(LibVaipakam.storageSlot(), w.loanId)) {
            out[n++] = abi.encodeWithSelector(
                LibAdvance.AdvancePayeeFlagged.selector, w.loanId, LibVaipakam.storageSlot().advances[w.loanId].slotOwner
            );
        }
        assembly ("memory-safe") {
            mstore(out, n)
        }
    }

    /// @dev Whether `list` holds an error with `selector`.
    function _lists(bytes[] memory list, bytes4 selector) private pure returns (bool) {
        for (uint256 i; i < list.length; ++i) {
            if (bytes4(list[i]) == selector) return true;
        }
        return false;
    }

    /// @notice A recorded claim as it is owed: what it is in and how much.
    /// @param asset     The token the claim is paid in (zero: none recorded).
    /// @param assetType ERC-20, ERC-721 or ERC-1155.
    /// @param tokenId   The token id (ERC-721 / ERC-1155; zero for ERC-20).
    /// @param amount    The ERC-20 amount owed to the holder.
    /// @param quantity  The ERC-1155 units owed (the row's own figure).
    struct ClaimNow {
        address asset;
        LibVaipakam.AssetType assetType;
        uint256 tokenId;
        uint256 amount;
        uint256 quantity;
    }

    // ─── The position summary (moved whole from MetricsFacet in #4537) ──────────

    /// @notice Live snapshot of everything an NFT-holder needs to know about
    ///         the position represented by a Vaipakam position NFT — the
    ///         loan's current state, what's locked in vault against it,
    ///         and what (if anything) is claimable right now.
    /// @dev    Pure view. Consumed by:
    ///           1. `VaipakamNFTMetadataFacet.tokenURI` for marketplace metadata
    ///              (OpenSea reads the JSON returned there).
    ///           2. The frontend's NFT verifier UI for a structured render
    ///              that doesn't need to parse JSON.
    ///         Reads from `loan` storage when `loanId != 0` so a partial-
    ///         fill NFT shows the matched principal/rate/collateral, NOT
    ///         the lender offer's range bounds. Pre-Range-Orders the NFT
    ///         derived from `offer.amount`; that's incorrect after PR3-B.
    // forge-lint: disable-next-line(pascal-case-struct)
    struct NFTPositionSummary {
        uint256 tokenId;
        uint256 offerId;
        uint256 loanId;
        bool isLender;
        LibVaipakam.LoanPositionStatus nftStatus;
        LibVaipakam.LoanStatus loanStatus;
        // The realized loan terms (or offer terms for offer-only NFTs,
        // though Phase 1 only mints NFTs at loan-init).
        address principalAsset;
        // #2957 — the lent asset's kind: ERC20 for a loan, ERC721 / ERC1155
        // for a rental. A rental has no collateral leg (#2949), so every
        // collateral field below is empty for it.
        LibVaipakam.AssetType principalAssetType;
        string principalSymbol;        // ERC-20 symbol; an NFT's contract name
        uint8 principalDecimals;       // 0 for an NFT
        // The lent amount for a loan. For a rental it is the DAILY RENTAL
        // FEE, in the prepay asset below, never an amount of the NFT.
        uint256 principalAmount;
        uint256 principalTokenId;      // the rented NFT (rental only)
        uint256 principalQuantity;     // ERC-1155 units rented (rental only)
        // The rental's prepay asset and what the borrower prepaid in it (the
        // rental fees, then the buffer). Empty for a loan.
        address prepayAsset;
        string  prepaySymbol;
        uint8   prepayDecimals;
        uint256 prepayAmount;
        uint256 bufferAmount;
        uint256 interestRateBps;
        uint256 durationDays;
        address collateralAsset;
        string collateralSymbol;
        uint8 collateralDecimals;
        uint256 collateralAmount;
        LibVaipakam.AssetType collateralAssetType;
        // Live vault + claim state.
        uint256 collateralLockedNow;     // collateral still in borrower vault against this loan; 0 once claimed/forfeit
        address claimableAsset;          // asset the holder receives at terminal (0x0 if none)
        uint256 claimableAmount;
        // #2957 — the claim's own shape, read from its claim row, so a renderer
        // scales and names the claim by the asset it is actually in (a rental's
        // claim is in the prepay token; a lender's can be the collateral after
        // an in-kind default) instead of guessing from the holder's role.
        LibVaipakam.AssetType claimableAssetType;
        string  claimableSymbol;         // ERC-20 symbol; an NFT's contract name; "" if none
        uint8   claimableDecimals;       // 0 for an NFT or no claim
        uint256 claimableTokenId;        // NFT claim only
        uint256 claimableQuantity;       // ERC-1155 claim only
        bool    isClaimable;             // !claim.claimed && something to claim
        // #954 (§2.3) — borrower-side frozen swap-to-repay principal SURPLUS lane
        // (parked in loan.borrower's vault for THIS holder when the holder was
        // sanctioned at the swap-to-repay-full close). A SECOND claimable lane
        // in the principal asset, distinct from the collateral `claimableAmount`
        // above — a claim can owe BOTH. Discoverable here because this view is
        // keyed by the position NFT (current holder), not the stored borrower.
        address surplusClaimAsset;       // principal asset of the frozen surplus (0x0 if none)
        uint256 surplusClaimAmount;      // pending surplus amount; 0 once claimed / none
        uint256 createdAt;               // Unix timestamp from offer.createdAt — display_type "date"
        uint256 chainId;
        // #3667 part D / #3760 — a lender position with an open advance: what
        // is owed on it now (its principal and its interest to this moment,
        // in the principal asset), paid ahead of the holder from what next
        // arrives for the position. 0 when none is open.
        bool    advanceOpen;
        uint256 advanceOwed;
        // A lender claim recorded but not yet shared with whoever is paid
        // before the holder: an open advance (a fallback waiting for its
        // retry), or, while the row still waits in its payer's vault, a past
        // seller or an advance. The holder's part is not known until it is,
        // so `claimableAmount` reads 0 and this says why.
        bool    claimSplitPending;
        // #4537 — the kind of collateral, and a basket's legs as they stand
        // now, in the leg record's order. For a basket every single
        // collateral field above is empty and the legs state each asset;
        // for any other collateral this list is empty. A leg is locked while
        // the loan is open, so its amount is also what is locked now, and a
        // closed or retired position's legs state their assets with no amount.
        LibVaipakam.CollateralKind collateralKind;
        CollateralLegSummary[] collateralLegs;
        // Whether each token's decimals above could be read (an NFT is counted
        // whole, so it reads true). Where one could not, its `decimals` is 0
        // and its amounts are in base units: a reader says so and never
        // scales them. False too where there is no such asset.
        bool    principalScaleKnown;
        bool    prepayScaleKnown;
        bool    collateralScaleKnown;
        bool    claimableScaleKnown;
        // The surplus token's own name and scale, as for the claim's.
        string  surplusClaimSymbol;      // "" if none
        uint8   surplusClaimDecimals;
        bool    surplusClaimScaleKnown;
        // What an offer's end could not deliver and holds for this token's
        // holder to collect (`OfferCancelFacet.collectOfferRefund`), also
        // after the offer closed and the token became a receipt. Empty when
        // nothing waits.
        RefundSummary[] refundsWaiting;
    }

    /// @notice #4537 — one leg of a basket, as {NFTPositionSummary} states it.
    // forge-lint: disable-next-line(pascal-case-struct)
    struct CollateralLegSummary {
        address asset;
        string symbol;
        uint8 decimals;
        uint256 amount;
        bool scaleKnown;               // false: `decimals` unread, `amount` in base units
    }

    /// @notice One asset of an offer's refund that waits for the holder of the
    ///         offer's position token, as {NFTPositionSummary} states it.
    // forge-lint: disable-next-line(pascal-case-struct)
    struct RefundSummary {
        address asset;
        LibVaipakam.AssetType assetType;
        string symbol;                 // ERC-20 symbol; an NFT's contract name
        uint8 decimals;                // 0 for an NFT
        uint256 tokenId;               // NFT only
        uint256 amount;                // ERC-20 amount; units of an NFT
        bool scaleKnown;               // false: `decimals` unread, `amount` in base units
    }

    /// @notice Full position summary for a Vaipakam position NFT.
    /// @param tokenId Position NFT id (works for both lender + borrower
    ///                NFTs; the `isLender` flag in the return shape
    ///                disambiguates).
    /// @return s     The structured summary; see {NFTPositionSummary}.
    // forge-lint: disable-next-line(mixed-case-function)
    function getNFTPositionSummary(uint256 tokenId)
        external
        view
        returns (NFTPositionSummary memory s)
    {
        LibPositionNFT.ERC721Storage storage es = LibPositionNFT._storage();
        // Reverts for a never-minted id. A retired token (closed position,
        // kept by its holder as a receipt) still summarises, so it renders.
        if (LibPositionNFT.core().holderOf(tokenId) == address(0)) revert("NFT does not exist");

        s.tokenId = tokenId;
        s.offerId = es.offerIds[tokenId];
        s.loanId = es.loanIds[tokenId];
        s.isLender = es.isLenderRoles[tokenId];
        s.nftStatus = es.nftStatuses[tokenId];
        s.chainId = block.chainid;

        LibVaipakam.Storage storage vs = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = vs.offers[s.offerId];
        // #3851 — a loan opened from an offer that was never stored has offer
        // id 0, whose row is empty: its position was created when the loan
        // started, never at time 0.
        s.createdAt = s.offerId == 0 && s.loanId != 0
            ? vs.loans[s.loanId].startTime
            : offer.createdAt;
        // What an offer's end holds for this token waits for its holder
        // whether or not the token is a receipt by now.
        _refundsWaiting(s, vs);
        // #3205 — a retired token is a receipt of a closed position: it names
        // its offer, loan, side, the loan's REAL lifecycle state and what was
        // lent and pledged (assets and their kinds, which the identity traits
        // render), and no live figure (no principal, collateral or claim), so
        // a marketplace cannot show it as the live position it once was, nor
        // as an active loan (#3318 Codex r4).
        if (es.retired[tokenId]) {
            _retiredIdentity(s, vs, offer);
            return s;
        }

        // Resolve realized loan terms when a loan exists (the common case
        // since Phase 1 only mints NFTs at loan-init); otherwise fall back
        // to the offer's bounds as a defensive default.
        if (s.loanId != 0) {
            LibVaipakam.Loan storage loan = vs.loans[s.loanId];
            s.loanStatus = loan.status;
            s.principalAsset = loan.principalAsset;
            s.principalAssetType = loan.assetType;
            s.principalAmount = loan.principal;
            s.principalTokenId = loan.tokenId;
            s.principalQuantity = loan.quantity;
            s.prepayAsset = loan.prepayAsset;
            s.prepayAmount = loan.prepayAmount;
            s.bufferAmount = loan.bufferAmount;
            s.interestRateBps = loan.interestRateBps;
            s.durationDays = loan.durationDays;
            (LibLoanCollateral.Single memory c, LibVaipakam.CollateralKind k) = LibMetricsTypes.collateralOf(loan);
            (s.collateralAsset, s.collateralAmount, s.collateralAssetType) = (c.asset, c.amount, c.assetType);
            s.collateralKind = k;
            if (k == LibVaipakam.CollateralKind.Basket) _summaryLegs(s, LibLoanCollateral.legs(loan), true);
        } else {
            s.principalAsset = offer.lendingAsset;
            s.principalAssetType = offer.assetType;
            s.principalAmount = offer.amount;
            s.principalTokenId = offer.tokenId;
            s.principalQuantity = offer.quantity;
            s.prepayAsset = offer.prepayAsset;
            s.interestRateBps = offer.interestRateBps;
            s.durationDays = offer.durationDays;
            (LibLoanCollateral.Single memory c, LibVaipakam.CollateralKind k) = LibMetricsTypes.collateralOf(offer);
            (s.collateralAsset, s.collateralAmount, s.collateralAssetType) = (c.asset, c.amount, c.assetType);
            s.collateralKind = k;
            if (k == LibVaipakam.CollateralKind.Basket) _summaryLegs(s, LibLoanCollateral.legs(offer), true);
        }

        // Symbol + decimals — try/catch each so any non-standard token
        // doesn't block the whole tokenURI render. A symbol that can't be
        // read shows as "?"; decimals that can't be read are stated as not
        // known, never guessed.
        (s.principalSymbol, s.principalDecimals, s.principalScaleKnown) =
            _assetMeta(s.principalAsset, s.principalAssetType);
        // #2957 — a rental has no collateral leg (#2949): its collateral
        // fields are left empty rather than read as an ERC-20 at address 0.
        if (s.collateralKind == LibVaipakam.CollateralKind.Basket) {
            // Each leg carries its own symbol and decimals.
        } else if (s.principalAssetType == LibVaipakam.AssetType.ERC20) {
            (s.collateralSymbol, s.collateralDecimals, s.collateralScaleKnown) =
                _assetMeta(s.collateralAsset, s.collateralAssetType);
        } else {
            (s.prepaySymbol, s.prepayDecimals, s.prepayScaleKnown) = _erc20Meta(s.prepayAsset);
        }

        // Claim state — read whichever side this NFT represents.
        if (s.loanId != 0) {
            LibVaipakam.ClaimInfo storage claim = s.isLender
                ? vs.lenderClaims[s.loanId]
                : vs.borrowerClaims[s.loanId];
            // A row already paid, on a token that stays live because another
            // part of its side is still open, is no longer claimable.
            if (claim.asset != address(0) && !claim.claimed) {
                s.claimableAsset = claim.asset;
                // #1209 — a lender NFT shows what its holder is paid: the row
                // less the part the terminal split moves to past sellers.
                s.claimableAmount = s.isLender
                    ? LibInterestLedger.holderClaimAmount(vs, s.loanId)
                    : claim.amount;
                s.claimableAssetType = claim.assetType;
                (s.claimableSymbol, s.claimableDecimals, s.claimableScaleKnown) =
                    _assetMeta(claim.asset, claim.assetType);
                s.claimableTokenId = claim.tokenId;
                s.claimableQuantity = claim.quantity;
            }
            // A claim is actionable when it's been recorded (claim.asset != 0)
            // and not yet collected. Mirrors the gate in claimAsLender /
            // claimAsBorrower; doesn't capture every nuance (heldForLender,
            // rental-NFT-return) but is the right top-line signal for the
            // marketplace card.
            // A claim that paid some of its parts and kept others is still
            // actionable: the claims' own rule says so.
            s.isClaimable = (claim.asset != address(0) && !claim.claimed)
                || (
                    s.isLender
                        ? LibCloseoutFreeze.lenderClaimPending(vs, s.loanId)
                        : LibCloseoutFreeze.borrowerClaimPending(vs, s.loanId)
                );

            // An open advance is paid ahead of the holder (#3760). While it
            // is open a recorded lender row has not been split yet, so the
            // holder's part is not known: state that, never the whole row.
            if (s.isLender && vs.advances[s.loanId].open) {
                s.advanceOpen = true;
                s.advanceOwed = _advanceOwedNow(s.loanId);
                if (s.isClaimable) {
                    s.claimSplitPending = true;
                    s.claimableAmount = 0;
                }
            } else if (s.isLender && s.isClaimable && LibInterestLedger.rowWaitsToBeShared(vs, s.loanId)) {
                // The row still waits with its payer, and a past seller or an
                // advance is owed a part of it when it arrives.
                s.claimSplitPending = true;
                s.claimableAmount = 0;
            }

            // Borrower-side: the frozen swap-surplus lane (#954 §2.3).
            // Surfaced here so a delisted
            // transferee holder (this NFT's owner) can discover the surplus even
            // though it sits in the STORED borrower's vault and isn't in their
            // `userLoanIds` index.
            if (!s.isLender) {
                (s.surplusClaimAsset, s.surplusClaimAmount) = LibCloseoutFreeze.borrowerHeld(vs, s.loanId);
                // A pending surplus alone makes the position actionable.
                if (s.surplusClaimAmount != 0) {
                    s.isClaimable = true;
                    (s.surplusClaimSymbol, s.surplusClaimDecimals, s.surplusClaimScaleKnown) =
                        _erc20Meta(s.surplusClaimAsset);
                }
            }

            // Locked-collateral signal: still in vault against this loan
            // until terminal + claimed/forfeit. Conservative: shows
            // `loan.collateralAmount` while loan is Active or
            // FallbackPending; zero once the loan is in any terminal
            // state (the actual vault accounting at terminal is
            // governed by the swap / claim path and not directly
            // reflected by a single mapping read).
            if (
                s.loanStatus == LibVaipakam.LoanStatus.Active ||
                s.loanStatus == LibVaipakam.LoanStatus.FallbackPending
            ) {
                s.collateralLockedNow = s.collateralAmount;
            }
        }
    }

    /// @dev #4537 — a basket's legs into the summary, each with its own
    ///      symbol and decimals; `live` false leaves the amounts at zero (a
    ///      retired receipt states no live figure).
    function _summaryLegs(NFTPositionSummary memory s, LibVaipakam.BasketLeg[] memory legs, bool live) private view {
        s.collateralLegs = new CollateralLegSummary[](legs.length);
        for (uint256 i; i < legs.length; ++i) {
            CollateralLegSummary memory out = s.collateralLegs[i];
            out.asset = legs[i].asset;
            (out.symbol, out.decimals, out.scaleKnown) = _erc20Meta(legs[i].asset);
            if (live) out.amount = legs[i].amount;
        }
    }

    /// @dev What an offer's end holds for this position token, one row per
    ///      asset, each with its own symbol and scale.
    function _refundsWaiting(NFTPositionSummary memory s, LibVaipakam.Storage storage vs) private view {
        LibVaipakam.OfferHeldAsset[] storage rows = vs.offerTokenHeldAssets[s.tokenId];
        s.refundsWaiting = new RefundSummary[](rows.length);
        for (uint256 i; i < rows.length; ++i) {
            RefundSummary memory r = s.refundsWaiting[i];
            (r.asset, r.assetType, r.tokenId) =
                (rows[i].asset, LibVaipakam.AssetType(rows[i].kind), rows[i].tokenId);
            r.amount = vs.offerTokenHeld[s.tokenId][r.asset][r.tokenId];
            (r.symbol, r.decimals, r.scaleKnown) = _assetMeta(r.asset, r.assetType);
        }
    }

    /// @dev What an open advance on `loanId` is owed now: its principal and
    ///      its interest brought to this moment, from the advance's own read.
    function _advanceOwedNow(uint256 loanId) private view returns (uint256) {
        (LibVaipakam.Advance memory a, uint256 interestNow) = LenderSideFacet(address(this)).getAdvance(loanId);
        return a.principalOwed + interestNow;
    }

    /// @dev The identity a retired receipt keeps: the loan's status and the
    ///      lent and pledged assets with their kinds and symbols (from the
    ///      loan, or the offer when no loan exists), a rental's NFT by its
    ///      token id and units. Every amount stays zero.
    ///      Its position status reads `LoanClosed` whatever was stored when it
    ///      retired (#3339): a retired token governs no claim, and some paths
    ///      retire a token without first marking it closed (a zero-residual
    ///      matched loan's borrower token), so passing the stored status
    ///      through would let a transferable receipt read as governing
    ///      claim rights. The loan's real lifecycle stays in `loanStatus`.
    function _retiredIdentity(
        NFTPositionSummary memory s,
        LibVaipakam.Storage storage vs,
        LibVaipakam.Offer storage offer
    ) private view {
        s.nftStatus = LibVaipakam.LoanPositionStatus.LoanClosed;
        if (s.loanId != 0) {
            LibVaipakam.Loan storage loan = vs.loans[s.loanId];
            s.loanStatus = loan.status;
            s.principalAsset = loan.principalAsset;
            s.principalAssetType = loan.assetType;
            (s.principalTokenId, s.principalQuantity) = (loan.tokenId, loan.quantity);
            (LibLoanCollateral.Single memory c, LibVaipakam.CollateralKind k) = LibMetricsTypes.collateralOf(loan);
            (s.collateralAsset, s.collateralAssetType) = (c.asset, c.assetType);
            s.collateralKind = k;
            if (k == LibVaipakam.CollateralKind.Basket) _summaryLegs(s, LibLoanCollateral.legs(loan), false);
            s.prepayAsset = loan.prepayAsset;
        } else {
            s.principalAsset = offer.lendingAsset;
            s.principalAssetType = offer.assetType;
            (s.principalTokenId, s.principalQuantity) = (offer.tokenId, offer.quantity);
            (LibLoanCollateral.Single memory c, LibVaipakam.CollateralKind k) = LibMetricsTypes.collateralOf(offer);
            (s.collateralAsset, s.collateralAssetType) = (c.asset, c.assetType);
            s.collateralKind = k;
            if (k == LibVaipakam.CollateralKind.Basket) _summaryLegs(s, LibLoanCollateral.legs(offer), false);
            s.prepayAsset = offer.prepayAsset;
        }
        (s.principalSymbol, s.principalDecimals, s.principalScaleKnown) = _assetMeta(s.principalAsset, s.principalAssetType);
        if (s.collateralKind == LibVaipakam.CollateralKind.Basket) {
            // Each leg carries its own symbol and decimals.
        } else if (s.principalAssetType == LibVaipakam.AssetType.ERC20) {
            (s.collateralSymbol, s.collateralDecimals, s.collateralScaleKnown) = _assetMeta(s.collateralAsset, s.collateralAssetType);
        } else {
            (s.prepaySymbol, s.prepayDecimals, s.prepayScaleKnown) = _erc20Meta(s.prepayAsset);
        }
    }

    /// @dev #2957 — symbol and decimals for an asset of a known kind. An
    ///      ERC-20 reads its own metadata; an NFT shows its contract name and
    ///      has no decimals, so it is never scaled as a fungible amount and
    ///      its scale is always known.
    function _assetMeta(address asset, LibVaipakam.AssetType kind)
        private
        view
        returns (string memory symbol, uint8 decimals, bool scaleKnown)
    {
        if (kind == LibVaipakam.AssetType.ERC20) return _erc20Meta(asset);
        return (_erc721Name(asset), 0, asset != address(0));
    }

    /// @dev An ERC-20's symbol ("?" when unreadable) and its decimals, with
    ///      whether they could be read: an amount is never scaled by a guess.
    function _erc20Meta(address asset)
        private
        view
        returns (string memory symbol, uint8 decimals, bool scaleKnown)
    {
        if (asset == address(0)) return ("", 0, false);
        symbol = _symbolOf(asset);
        // Read through the one rule (#4497): an unreadable answer, or one no
        // decimals can be, reads as not known, never reverts.
        (scaleKnown, decimals) = LibNumeraireValue.tryTokenDecimals(asset);
    }

    /// @dev Best-effort ERC-721 collection name lookup for NFT-collateral
    ///      offers. ERC-721 metadata is optional; falls back to "?".
    function _erc721Name(address asset)
        private
        view
        returns (string memory)
    {
        if (asset == address(0)) return "";
        return _symbolOf(asset);
    }

    /// @dev What `asset` answers to `symbol()`, or "?" when it has no code,
    ///      refuses, or answers something that is no text. The answer is read
    ///      by word position, never decoded: a decoder reverts on a malformed
    ///      answer, and then no position in that asset could be read at all.
    ///      Exactly 32 bytes is the older fixed-width form, its text ending at
    ///      the first zero byte. Otherwise the standard string form, of which
    ///      at most {LibJsonText.MAX_SYMBOL_BYTES} are kept.
    function _symbolOf(address asset) private view returns (string memory) {
        if (asset.code.length == 0) return "?";
        (bool ok, bytes memory ret) =
            LibPriceGuard.venueRead(asset, abi.encodeCall(IERC20Metadata.symbol, ()));
        if (!ok) return "?";
        uint256 from;
        uint256 len;
        if (ret.length == 32) {
            while (len < 32 && ret[len] != 0) ++len;
        } else {
            (, uint256 offset) = LibPriceGuard.venueWord(ret, 0);
            (bool hasLen, uint256 stated) = LibPriceGuard.venueWord(ret, 1);
            if (!hasLen || offset != 0x20 || stated > ret.length - 64) return "?";
            from = 64;
            len = stated < LibJsonText.MAX_SYMBOL_BYTES ? stated : LibJsonText.MAX_SYMBOL_BYTES;
        }
        bytes memory text = new bytes(len);
        for (uint256 i; i < len; ++i) text[i] = ret[from + i];
        return string(text);
    }
}
