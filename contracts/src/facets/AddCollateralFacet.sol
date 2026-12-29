// src/facets/AddCollateralFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLiveOrder} from "../libraries/LibLiveOrder.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
import {LibOfferShape} from "../libraries/LibOfferShape.sol";
import {LibLifecycle} from "../libraries/LibLifecycle.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibConsolidation} from "../libraries/LibConsolidation.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {IBasketLienHost} from "../interfaces/IBasketLienHost.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibFallbackCustody} from "../libraries/LibFallbackCustody.sol";
import {LibSettingsVersion} from "../libraries/LibSettingsVersion.sol";
import {LibOwnSpend} from "../libraries/LibOwnSpend.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";

/**
 * @title AddCollateralFacet
 * @author Vaipakam Developer Team
 * @notice This facet allows borrowers to add more ERC-20 collateral to active loans in
 *         Vaipakam: fixed-rate, fixed-term lending and borrowing between users' own vaults.
 * @dev Part of the Diamond Standard (EIP-2535). Uses shared LibVaipakam storage.
 *      Enables borrowers with liquid collateral loans to proactively reduce LTV and avoid liquidation
 *      when their collateral value is declining (Phase 1 Addition per README Section "Allow Borrower to Add Collateral").
 *      Only supports ERC-20 liquid collateral (same type as the existing loan collateral).
 *      Adding collateral always improves Health Factor and reduces LTV, so no minimum threshold is enforced.
 *      Transfers additional collateral directly into borrower's vault proxy and updates loan.collateralAmount.
 *      Custom errors, events, ReentrancyGuard, Pausable. Cross-facet calls for vault and risk calculations.
 *      Callable only by the borrower of the loan. Expand for Phase 2 (e.g., multi-collateral types).
 *
 *      FallbackPending cure (#1566 slice 2): the fallback custody already rests in
 *      `loan.borrower`'s vault under the collateral lien (the `fallbackVaultCustody`
 *      row), so a cure moves no tokens; see {_cureFallback}.
 *      REFRESH TOGETHER: {FallbackCustodyFacet, RiskFacet, DefaultedFacet, ClaimFacet,
 *      AddCollateralFacet, RepayFacet, RiskMatchLiquidationFacet} share that one custody
 *      rule. Pre-slice-2 code here would pay a cured row out of the Diamond's own balance
 *      although slice-2 producers left it in the vault; this code refuses a Diamond-held
 *      row by name (`FallbackCustodyNotVaultHeld`).
 */
contract AddCollateralFacet is DiamondReentrancyGuard, IVaipakamErrors {
    // ─── Events ───────────────────────────────────────────────────────────────

    /// @notice Emitted when a FallbackPending loan is cured by a collateral
    ///         top-up that restores HF above MIN_HEALTH_FACTOR. The fallback
    ///         custody, which stayed in the borrower's vault under the lien
    ///         (#1566 slice 2), has returned to the ordinary pledge (the
    ///         `FallbackCustodyMoved` `ReturnedToPledge` row move) and the
    ///         snapshot is cleared; the loan is Active.
    /// @dev    `restoredCollateralAmount` is the loan's whole collateral after
    ///         the cure (`loan.collateralAmount`, every top-up included), not
    ///         the custody row alone; the row amount is on the
    ///         `FallbackCustodyMoved` event.
    /// @custom:event-category state-change/loan-mutation
    event LoanCuredFromFallback(
        uint256 indexed loanId,
        address indexed borrower,
        uint256 restoredCollateralAmount,
        uint256 newHf
    );

    /// @notice #4211 — `amount` of the caller's own vault balance joined the
    ///         loan's collateral; emitted beside {CollateralAdded}, which is
    ///         the same as for a wallet top-up.
    /// @custom:event-category informational/settlement
    event CollateralAddedFromVault(uint256 indexed loanId, address indexed payer, uint256 amount);

    /// @notice Emitted when a borrower adds collateral to an active loan.
    /// @param loanId The active loan ID.
    /// @param borrower The borrower's address.
    /// @param amountAdded The additional collateral deposited.
    /// @param newCollateralAmount The total collateral after the addition.
    /// @param newHf The updated Health Factor (scaled to 1e18) after adding collateral.
    /// @param newLtv The updated LTV (in basis points) after adding collateral.
    /// @param figuresRead Both figures were read. When false, because a price is
    ///                    missing or not vouched for, both are 0 and not known.
    /// @custom:event-category state-change/loan-mutation
    event CollateralAdded(
        uint256 indexed loanId,
        address indexed borrower,
        uint256 amountAdded,
        uint256 newCollateralAmount,
        uint256 newHf,
        uint256 newLtv,
        bool figuresRead
    );

    /// @notice #4537 — the holder added `amount` of `asset` to leg `legIndex`
    ///         of a basket loan: from their wallet (a transfer into the vault
    ///         holding the collateral), or, `fromVault`, out of their own
    ///         balance in that vault (no token moves).
    /// @param borrower The holder: who paid.
    /// @param vaultOwner Whose vault received it (the vault holding the loan's
    ///        collateral, normally the holder's own).
    /// @param amount What arrived there: the vault measures a wallet transfer
    ///        and refuses one that arrives short.
    /// @param newLegAmount The leg's amount after the addition.
    /// @param newHf The loan's Health Factor after it (1e18; 0 while a leg's
    ///        price cannot be read).
    /// @custom:event-category state-change/loan-mutation
    event BasketCollateralAdded(
        uint256 indexed loanId,
        address indexed borrower,
        address indexed asset,
        uint256 legIndex,
        uint256 amount,
        uint256 newLegAmount,
        uint256 newHf,
        bool fromVault,
        address vaultOwner
    );

    // Shared errors inherited from IVaipakamErrors

    // ─── External Functions ───────────────────────────────────────────────────

    /**
     * @notice Adds additional ERC-20 collateral to an active loan.
     * @dev Only the current borrower-side position NFT owner can call this.
     *      With native transfer locking during strategic flows (Preclose
     *      Option 3 offset, EarlyWithdrawal sale) the NFT never leaves its
     *      owner, so a plain ownerOf check is sufficient.
     *      The collateral must be an ERC-20; no price is asked for.
     *      Transfers `amount` of the existing collateral asset from the caller into the borrower's vault.
     *      Updates loan.collateralAmount. Emits CollateralAdded with new HF and LTV (or that they could not be read).
     *      Does not enforce a minimum HF check (adding collateral always improves position).
     *      Reverts if loan is not active, caller is not the borrower-NFT owner,
     *      amount is zero, or the collateral is not an ERC-20.
     *      Open during a global pause (#668 / #935, owner decision D2): a
     *      borrower can always lower their risk, so this route carries no
     *      `whenNotPaused`; for the same reason the per-asset pause does not
     *      stop it either (#3887). The reentrancy guard and the sanctions rule
     *      still apply.
     * @param loanId The ID of the active loan to top up.
     * @param amount The additional collateral amount (in the collateral asset's native decimals).
     */
    function addCollateral(
        uint256 loanId,
        uint256 amount
    ) external nonReentrant {
        _addCollateral(msg.sender, loanId, amount, false);
    }

    /**
     * @notice Adds collateral to an active loan from the caller's own vault
     *         balance of the collateral asset, instead of their wallet
     *         (#4211). No wallet transfer and no approval.
     * @dev    The same step as {addCollateral}, with another source: the
     *         amount already sits in the vault that holds the loan's
     *         collateral, so it only joins the loan's collateral lien and no
     *         token moves. What may join is the caller's OWN balance only
     *         ({LibOwnSpend}: what they could withdraw now, so never a lien,
     *         a reserve, an offer's funds or a claim held for someone else; a
     *         protected account's Ready balance). The position is
     *         consolidated into the caller's vault first, as every top-up
     *         does; where it cannot be, the collateral sits in another
     *         party's vault and this refuses ({CollateralNotInCallersVault}),
     *         and the wallet top-up stays open.
     * @param loanId The ID of the active loan to top up.
     * @param amount The additional collateral amount.
     */
    function addCollateralFromVault(
        uint256 loanId,
        uint256 amount
    ) external nonReentrant {
        _addCollateral(msg.sender, loanId, amount, true);
    }

    /**
     * @notice #4973 — the top-up from the vault for a named `party`, who
     *         asked for it in a signed message: `amount` of `asset`, the
     *         loan's collateral or one of its basket's assets, out of
     *         `party`'s own vault balance.
     * @dev    Self-only: `SafetyStepFacet` has checked the message, the
     *         asset and that `party` holds the borrower side, and holds the
     *         guard. The same body as the open entries, with every check made
     *         on `party`.
     */
    function addCollateralFromVaultFor(address party, uint256 loanId, address asset, uint256 amount) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        if (LibLoanCollateral.isBasket(LibVaipakam.storageSlot().loans[loanId])) {
            _addToLeg(party, loanId, asset, amount, true);
        } else {
            _addCollateral(party, loanId, amount, true);
        }
    }

    function _addCollateral(address party, uint256 loanId, uint256 amount, bool fromVault) private {
        // T-090 v1.1 (#389) §5.8 — top-ups mutate
        // `loan.collateralAmount` mid-auction; the v1.1 commit's
        // `custodialCollateral` / makerAmount would drift from the
        // loan struct + `postInteraction`'s
        // `actualCollateralConsumed = loan.collateralAmount`
        // accounting would double-count the top-up.
        // A live order on the collateral gives way or refuses ({LibLiveOrder}).
        LibLiveOrder.makeWay(loanId, LibLiveOrder.OrderEnd.CollateralAdded, party);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];

        LibAuth.requirePositionManager(loan.borrowerTokenId, party);
        // #820 Tier-1 sanctions on the payer / current borrower-NFT holder.
        // `requirePositionManager` makes `party` the current holder, and
        // the top-up is pulled from `party` below; but the only vault
        // screen otherwise is on the STORED `loan.borrower` (the `Tier2CloseOut`
        // consolidation context deliberately skips screening the current
        // holder). Without this a sanctioned current holder could still
        // interact with the protocol by topping up. Intent-decision note: this
        // blocks a flagged holder from curing/strengthening their own position,
        // which can let the loan proceed to liquidation — consistent with the
        // Tier-1 "no protocol interaction by a flagged wallet" posture.
        LibVaipakam._assertNotSanctioned(party);
        // FallbackPending is accepted: README allows the borrower to cure a
        // failed liquidation by topping up collateral until the lender claims.
        if (
            loan.status != LibVaipakam.LoanStatus.Active &&
            loan.status != LibVaipakam.LoanStatus.FallbackPending
        ) revert LoanNotActive();
        if (amount == 0) revert InvalidAmount();
        // #2949 — a rental carries no collateral, so there is none to top up.
        if (loan.assetType != LibVaipakam.AssetType.ERC20) {
            revert LibOfferShape.RentalCollateralNotAllowed();
        }

        // #3887 — NOT refused under the per-asset pause: a top-up adds
        // backing to an open loan, which the pause leaves open beside every
        // close-out (it refuses only steps that let backing leave or open
        // debt, {LibFacet.requireLoanAssetsNotPaused}). Like the global
        // pause (D2, above), it never stops a borrower from curing.

        // The pledge is an ERC-20 (a basket is refused by name when its one
        // asset is read); an NFT pledge has no amount to add to. No price is
        // asked: more of the asset already pledged can only help, so a missing
        // or distrusted price never stops the borrower from adding it.
        if (LibLoanCollateral.assetType(loan) != LibVaipakam.AssetType.ERC20) revert IlliquidAsset();

        // #594 Codex #657 round-3 — consolidate the borrower side FIRST (when
        // the loan is Active and the position has transferred). This re-anchors
        // `loan.borrower` to the current holder and moves the existing
        // collateral into the holder's vault — the primitive's own from-side
        // move handles a stale anchor that was sanctions-flagged after transfer
        // (its scoped exemption), so the deposit below then targets the holder's
        // clean vault. Idempotent with the end-of-fn hook (AlreadyConsolidated /
        // NoOp for a non-transferred or just-resolved loan).
        //
        // While FallbackPending the primitive is excluded (the episode's custody
        // row and lien stay keyed to the stored `loan.borrower` until it ends;
        // #1566 slice 2 keeps that custody in this same vault), so this is a
        // no-op and the deposit below still targets the stored `loan.borrower`;
        // if that anchor is flagged the deposit correctly REVERTS rather than
        // crediting a sanctioned vault (a non-curing FallbackPending top-up
        // would otherwise strand funds there — Codex #657 round-3). The
        // end-of-fn hook then consolidates a just-cured loan. The narrow
        // FallbackPending + flagged-stale-anchor top-up is a safe revert; the
        // liveness gap is tracked in #658.
        LibConsolidation.consolidateToHolder(
            loanId, false, LibConsolidation.Ctx.Tier2CloseOut
        );

        // #569 Codex #572 round-2 P2 — the canonical collateral vault is
        // the STORED `loan.borrower`'s, NOT `party`'s. The
        // borrower-position NFT may have transferred, so the current
        // holder (`requirePositionManager` authorizes them) can call
        // this — but the collateral lien is keyed to `loan.borrower`,
        // the original collateral (and, while FallbackPending, the
        // fallback custody row) sits in `loan.borrower`'s vault, and the
        // close / claim paths expect the enlarged `collateralAmount`
        // there. The deposit and the lien increment must both target the
        // same vault as the lien. The cure moves nothing (#1566 slice 2,
        // see {_cureFallback}), so it needs no vault of its own; the
        // separate vault pre-resolution it used to need is gone.
        //
        // Pull the top-up from the PARTY (`party`, the funding
        // party / current NFT holder) into `loan.borrower`'s vault via
        // the cross-payer chokepoint, which resolves (and sanctions-
        // screens) that vault itself, so the protocolTrackedVaultBalance
        // counter ticks up under `loan.borrower` (where the lien lives).
        // For the common case (`party == loan.borrower`) this is
        // identical to the prior `vaultDepositERC20` self-deposit.
        _bringIn(party, loanId, loan, LibLoanCollateral.asset(loan), amount, fromVault);

        // Update loan collateral amount
        LibLoanCollateral.add(loan, amount);

        // #407 PR 4 round-1 Codex P2 #6 (2026-06-12) — keep the
        // collateral lien in parity with the collateral now sitting in
        // the borrower's vault. #569 Codex #572 round-4 P1 — increment
        // for BOTH Active and FallbackPending. The top-up lands in the
        // vault immediately, so it must be liened immediately, even on a
        // FallbackPending loan that this call doesn't cure (else the
        // top-up is drainable before a later cure). On a FallbackPending
        // loan the lien already covers the fallback custody row (#1566
        // slice 2: `FallbackCustodyFacet.enterFallback` installs both), so
        // the increment grows it to `row + top-ups == collateralAmount`
        // and the cure adds nothing. `incrementCollateralLien` is
        // create-if-absent, which seeds the lien when an episode entered
        // with nothing to hold. No-op on NFT rentals (D-1).
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                CollateralLienFacet.incrementCollateralLien.selector,
                loanId,
                amount
            ),
            bytes4(0)
        );

        // The new HF and LTV, for the event and the cure check below. When
        // the price rules refuse either read, neither figure stands: both are
        // logged as 0 with `figuresRead` false, and the loan is not cured. A read that ran
        // short of gas reverts by name (#3504).
        uint256 newHf;
        uint256 newLtv;
        (bool read, bytes memory result) =
            LibPriceRead.trySelfRead(abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId));
        read = read && result.length > 0;
        if (read) {
            newHf = abi.decode(result, (uint256));
            (read, result) =
                LibPriceRead.trySelfRead(abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId));
            read = read && result.length > 0;
            if (read) newLtv = abi.decode(result, (uint256));
            else newHf = 0;
        }

        if (fromVault) emit CollateralAddedFromVault(loanId, party, amount);
        emit CollateralAdded(
            loanId,
            party,
            amount,
            LibLoanCollateral.amount(loan),
            newHf,
            newLtv,
            read
        );

        // Cure path: a FallbackPending loan reactivates only when both HF and
        // LTV were read and are back within the same caps enforced at initiation
        // (MIN_HEALTH_FACTOR and assetRiskParams[collateral].loanInitMaxLtvBps).
        // Anything looser leaves the loan in FallbackPending and the lender
        // can still claim at any time.
        if (
            loan.status == LibVaipakam.LoanStatus.FallbackPending && read &&
            // #394 Lever A (Codex #647 P1 + round-3 P1) — cure to THIS loan's
            // snapshotted admission terms (HF floor + init-LTV cap incl. the
            // tier buffer), not the live knob / per-asset cap, so a cure can't
            // re-activate a depth-tiered loan looser than it was admitted.
            newHf >= LibVaipakam.effectiveLoanMinHealthFactor(loan.minHealthFactorAtInit) &&
            newLtv <= LibVaipakam.effectiveLoanInitLtvCapBps(
                loan.initLtvCapBpsAtInit,
                LibVaipakam.assetInitLtvCeilingBps(LibLoanCollateral.asset(loan))
            )
        ) {
            _cureFallback(loanId, loan);
            emit LoanCuredFromFallback(loanId, party, LibLoanCollateral.amount(loan), newHf);
        }

        // #594 — consolidate a transferred borrower position into the current
        // holder's vault AFTER the cure (zP8): while FallbackPending
        // consolidation is excluded (returns Skipped) — the episode's custody
        // row and lien stay keyed to the stored `loan.borrower` until it ends;
        // only once the loan is back to Active (just-cured, or already Active
        // above) does the lien move with the position. Placing the hook here —
        // not at the top — means a just-cured loan still consolidates.
        // Skip-not-block.
        LibConsolidation.consolidateToHolder(
            loanId, false, LibConsolidation.Ctx.Tier2CloseOut
        );
    }

    /**
     * @notice Adds `amount` of `asset`, one of basket loan `loanId`'s own
     *         collateral assets, to that leg from the caller's wallet.
     * @dev    {addCollateral} for a loan that holds several assets: the same
     *         caller (the borrower position's holder), the same sanctions
     *         rule, open under a global pause and under an asset's own pause.
     *         No leg's price is read before the amount is taken, so a leg
     *         whose price is gone never stops the borrower adding backing to
     *         any leg. Only a leg the loan opened with can grow; a new asset
     *         is refused ({BasketLegNotFound}).
     * @param loanId The active basket loan.
     * @param asset  One of its collateral assets.
     * @param amount How much to add.
     */
    function addBasketCollateral(uint256 loanId, address asset, uint256 amount) external nonReentrant {
        _addToLeg(msg.sender, loanId, asset, amount, false);
    }

    /**
     * @notice {addBasketCollateral} from the caller's own vault balance of
     *         `asset` instead of their wallet, on {addCollateralFromVault}'s
     *         rules. No token moves: the amount joins the leg's lien.
     * @param loanId The active basket loan.
     * @param asset  One of its collateral assets.
     * @param amount How much to add.
     */
    function addBasketCollateralFromVault(uint256 loanId, address asset, uint256 amount) external nonReentrant {
        _addToLeg(msg.sender, loanId, asset, amount, true);
    }

    /// @dev A basket never waits in fallback custody (its close-out settles in
    ///      kind in one step), so only an Active loan takes an addition and
    ///      there is no cure here.
    function _addToLeg(address party, uint256 loanId, address asset, uint256 amount, bool fromVault) private {
        LibLiveOrder.makeWay(loanId, LibLiveOrder.OrderEnd.CollateralAdded, party);
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        uint256 index = LibLoanCollateral.requireLeg(loan, asset);
        LibAuth.requirePositionManager(loan.borrowerTokenId, party);
        LibVaipakam._assertNotSanctioned(party);
        if (loan.status != LibVaipakam.LoanStatus.Active) revert LoanNotActive();
        if (amount == 0) revert InvalidAmount();

        // The legs move into the holder's vault first, so what is added joins
        // the lien where the lien then is, as in {_addCollateral}.
        LibConsolidation.consolidateToHolder(loanId, false, LibConsolidation.Ctx.Tier2CloseOut);
        _bringIn(party, loanId, loan, asset, amount, fromVault);
        LibLoanCollateral.addToLeg(loan, index, amount);
        LibFacet.crossFacetCall(
            abi.encodeCall(IBasketLienHost.incrementBasketLegLien, (loanId, index, amount)), bytes4(0)
        );

        // Zero when a leg's price cannot be read now; a read that ran short
        // of gas reverts by name (#3504).
        uint256 newHf;
        (bool ok, bytes memory ret) =
            LibPriceRead.trySelfRead(abi.encodeCall(IBasketHealth.basketHealthFactor, (loanId)));
        if (ok && ret.length >= 96) (newHf,,) = abi.decode(ret, (uint256, uint256, uint256));
        emit BasketCollateralAdded(
            loanId,
            party,
            asset,
            index,
            amount,
            LibLoanCollateral.basketLegs(loanId)[index].amount,
            newHf,
            fromVault,
            loan.borrower
        );
    }

    /// @dev Bring `amount` of `asset` under the vault that holds `loan`'s
    ///      collateral: from `party`'s wallet, or out of `party`'s own
    ///      balance in that same vault. One rule for a single collateral and
    ///      for a basket's leg; the caller of this liens it.
    function _bringIn(
        address party,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        address asset,
        uint256 amount,
        bool fromVault
    ) private {
        if (fromVault) {
            // #4211 — the amount is already in the vault that holds the
            // collateral: it leaves the owner's own balance and joins the
            // lien below. Nothing moves.
            if (loan.borrower != party) revert CollateralNotInCallersVault(loanId, loan.borrower);
            // A locked account adds nothing from its vault (the lock's own
            // refusal); the wallet top-up stays open.
            LibProtectedAccount.requirePositionNotHeld(party);
            LibOwnSpend.spend(party, asset, amount);
        } else {
            // VLT-752 — into the party's own vault, a top-up adds its money
            // there; into another's it does not.
            if (loan.borrower == party) LibSettingsVersion.requireNamed(party);
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    VaultFactoryFacet.vaultDepositERC20From.selector,
                    party,        // payer
                    loan.borrower,     // vault owner (= lien.user)
                    asset,
                    amount
                ),
                VaultDepositFailed.selector
            );
        }
    }

    /// @dev Restores a FallbackPending loan to Active.
    ///
    ///      #1566 slice 2 — nothing moves. `FallbackCustodyFacet.enterFallback`
    ///      deposited the fallback collateral into `loan.borrower`'s vault,
    ///      recorded it as the `fallbackVaultCustody` row and liened it, and
    ///      every top-up since was liened on arrival, so the vault already
    ///      holds `collateralAmount` under a lien of exactly that size and the
    ///      tracked balance already counts it. The former Diamond-to-vault
    ///      transfer, its `recordVaultDeposit` and the re-lien by `held` are
    ///      gone: here they would pay the custody a second time out of the
    ///      Diamond's own (other loans') balance and double the lien.
    ///
    ///      Order:
    ///        1. `requireVaultHeld` FIRST, while the snapshot still exists: a
    ///           legacy Diamond-held row (written by pre-slice-2 code) fails
    ///           closed by name (`FallbackCustodyNotVaultHeld`). Owner decision
    ///           O1 = A: every chain running this code is a fresh deploy, so
    ///           there is no migration branch.
    ///        2. Clear the snapshot and both claim records, so neither side
    ///           can pull against a stale split, plus the entry freeze
    ///           markers.
    ///        3. Take the FallbackPending -> Active edge.
    ///        4. Only THEN `returnToPledge`: the row goes to 0 with a
    ///           `ReturnedToPledge` row move, and its tier notify re-derives the
    ///           VPFI exclusion against the Active status (none) and restamps
    ///           once. Returned before the edge, it would re-derive against
    ///           FallbackPending and leave the record charged (at zero) to the
    ///           borrower on an Active loan.
    ///        5. Relabel both NFTs "Loan Initiated".
    function _cureFallback(uint256 loanId, LibVaipakam.Loan storage loan) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibFallbackCustody.requireVaultHeld(loanId);

        delete s.fallbackSnapshot[loanId];
        LibLenderSide.clearFinal(s, loanId);
        delete s.borrowerClaims[loanId];
        // #998 S10 (#1006) — this fallback episode is abandoned; clear the
        // frozen-claimant markers recorded at fallback ENTRY so a stale flagged
        // marker can't fail-close a later, unrelated terminal's claim during an
        // oracle outage (mirrors the RepayFacet cure clear). Codex r2 P1 —
        // PRESERVE a LENDER marker still backing partial-internal-match proceeds
        // (`heldForLender > 0`); that freeze is from a different, non-abandoned
        // episode. The borrower side has no such accumulator, so it always clears.
        if (s.heldForLender[loanId] == 0) {
            LibSanctionedLock.clearFrozenClaimant(s, loanId, true);
        }
        LibSanctionedLock.clearFrozenClaimant(s, loanId, false);

        // Cure path: FallbackPending -> Active.
        LibLifecycle.transition(
            loan,
            LibVaipakam.LoanStatus.FallbackPending,
            LibVaipakam.LoanStatus.Active
        );

        // #1566 slice 2 — the lien already equals `collateralAmount` (the
        // custody row plus every top-up; see the natspec), so the row only
        // returns to the ordinary pledge. AFTER the edge, so the tier
        // re-derivation sees the Active status.
        LibFallbackCustody.returnToPledge(loanId);

        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                loan.lenderTokenId,
                loanId,
                LibVaipakam.LoanPositionStatus.LoanInitiated
            ),
            NFTStatusUpdateFailed.selector
        );
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                loan.borrowerTokenId,
                loanId,
                LibVaipakam.LoanPositionStatus.LoanInitiated
            ),
            NFTStatusUpdateFailed.selector
        );
    }
}
