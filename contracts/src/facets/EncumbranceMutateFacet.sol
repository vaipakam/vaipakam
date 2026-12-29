// src/facets/EncumbranceMutateFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibLifecycle} from "../libraries/LibLifecycle.sol";
import {LibTierExclusion} from "../libraries/LibTierExclusion.sol";
import {LibOwedAtDefault} from "../libraries/LibOwedAtDefault.sol";
import {LibListingEscrow} from "../libraries/LibListingEscrow.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibPrepayCleanup} from "../libraries/LibPrepayCleanup.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {IClaimPartsHost} from "../interfaces/IClaimPartsHost.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";
import {LibBasketLegSale} from "../libraries/LibBasketLegSale.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";

/**
 * @title  EncumbranceMutateFacet
 * @notice #407 PR 2 (2026-06-12) — thin cross-facet entry for the
 *         encumbrance sub-ledger's mutate surface. Created to keep
 *         each loan-lifecycle terminal's bytecode minimal: a direct
 *         `LibEncumbrance.releaseCollateralLien(...)` inlines ~150
 *         bytes into the caller; a `crossFacetCall` to this facet
 *         adds only ~50 bytes per call site.
 *
 *         This unlocks release wiring at the remaining loan-lifecycle
 *         terminals that were blocked by the EIP-170 24,576-byte
 *         ceiling in PR 1 (notably `RepayFacet.repayLoan`,
 *         `PrecloseFacet.precloseDirect`, `RefinanceFacet`'s
 *         old-loan close, and `ClaimFacet`'s Settled transitions).
 *
 *         #3685 — the four collateral-lien entries (release, decrement,
 *         increment, re-create) moved to `CollateralLienFacet` when the
 *         platform-wide pledged total joined every lien change and this
 *         facet ran out of EIP-170 room. The offer-principal lock and the
 *         close-out freeze surface stay here.
 *
 * @dev    Every MUTATING selector is gated to `msg.sender == address(this)`
 *         so an external EOA cannot reach the lien mutate surface
 *         directly — only the diamond itself (via `crossFacetCall`)
 *         can mutate. One deliberate exception: #2342's
 *         `refreshTierExclusion` is open to anyone, because it only
 *         re-derives bookkeeping from on-chain state and moves no funds
 *         (see its own NatSpec). The #2342 views are ungated reads.
 *
 *         See `docs/DesignsAndPlans/PerLoanCollateralLien.md` §3.4.
 */
contract EncumbranceMutateFacet is DiamondReentrancyGuard {
    /// @notice Mirror of the `onlyDiamondInternal` pattern in
    ///         `VaultFactoryFacet` + `RefinanceFacet.refinanceLoanFromAccept`.
    error OnlyDiamondInternal();

    function _checkDiamondInternal() private view {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
    }

    modifier onlyDiamondInternal() {
        _checkDiamondInternal();
        _;
    }

    /// @notice #4537 — a repayment that ends the loan gives its collateral
    ///         back to the borrower position. The one step the full repayment,
    ///         the preclose and the offset's completion share:
    ///         - one collateral: it stays in the stored borrower's vault under
    ///           its lien, and the borrower's claim row names it, for
    ///           `ClaimFacet.claimAsBorrower`;
    ///         - a basket: what is left of every leg returns in kind to the
    ///           borrower position holder's vault, one event per leg, and the
    ///           claim row closes; a flagged holder's stays held under the
    ///           lien (`BasketInKindFacet.returnRestInKind`).
    ///         Called while the loan is still open, before its terminal
    ///         transition.
    /// @dev Both holders' fail-closed markers are recorded by {terminalize},
    ///      which every caller runs next in the same transaction; the
    ///      borrower's is recorded here too, so the row never stands without
    ///      it. Idempotent.
    /// @param loanId The loan being closed by repayment.
    function returnBorrowerCollateral(uint256 loanId) external onlyDiamondInternal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (LibLoanCollateral.isBasket(loan)) {
            LibBasketLegSale.returnInKind(loanId);
            return;
        }
        LibLoanCollateral.Single memory c = LibLoanCollateral.single(loan);
        s.borrowerClaims[loanId] = LibVaipakam.ClaimInfo({
            asset: c.asset,
            amount: c.amount,
            assetType: c.assetType,
            tokenId: c.tokenId,
            quantity: c.quantity,
            claimed: false
        });
        LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, false);
    }

    /// @notice #569 / #2795 — an obligation handover gives the exiting
    ///         borrower back what the open loan held of theirs, before the loan
    ///         names the incoming borrower. Called by
    ///         `PrecloseFacet.transferObligationViaOffer` only:
    ///         0. every sale listing over the loan's collateral, or over what
    ///            the incoming offer pledges, is ended: a listing belongs to
    ///            the position it was posted for ({LibOfferListing}), and a
    ///            lot its token still keeps refuses the handover;
    ///         1. the loan's collateral lien, or a rental's rent lien, is
    ///            released;
    ///         2. its one collateral, of any kind, or a rental's unused
    ///            prepayment and buffer, leaves the STORED borrower's
    ///            vault for the current borrower-position holder's (one
    ///            movement, `COLLATERAL_RELEASE`);
    ///         3. a borrower extra held on the loan (a periodic forced sale's)
    ///            follows it (`ClaimPartsFacet.payHeldBorrowerShares`).
    ///         A basket is not handed over; the read of the one collateral
    ///         refuses it.
    /// @param loanId          The open loan being handed over.
    /// @param incomingOfferId The offer the handover consumes.
    function returnHandedOverCollateral(uint256 loanId, uint256 incomingOfferId) external onlyDiamondInternal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        // The loan's collateral changes hands, so every sale listing over it,
        // and over what the incoming offer pledges, ends first (an ERC-1155
        // lot comes back from its locker to the vault it is released from).
        LibPrepayCleanup.clearActiveListing(loan, loanId);
        LibPrepayCleanup.clearOfferListing(uint96(incomingOfferId));
        LibLoanCollateral.Single memory c = LibLoanCollateral.single(loan);
        // Every listed lot is home in its own vault, or the handover waits.
        LibListingEscrow.requireLoanLotsHome(loanId);
        LibListingEscrow.requireOfferLotHome(incomingOfferId);
        // The one release: a loan's collateral lien, or a rental's rent lien.
        LibFacet.crossFacetCall(abi.encodeCall(CollateralLienFacet.releaseCollateralLien, (loanId)), bytes4(0));
        if (loan.assetType == LibVaipakam.AssetType.ERC20) {
            // The asset type's ordinals are the outflow kind's.
            bool erc20 = c.assetType == LibVaipakam.AssetType.ERC20;
            LibVaultOutflow.toPositionHolder(
                loan.borrower,
                uint8(c.assetType),
                c.asset,
                erc20 ? 0 : c.tokenId,
                erc20 ? c.amount : (c.assetType == LibVaipakam.AssetType.ERC721 ? 1 : c.quantity),
                loanId,
                loan.borrowerTokenId,
                OutflowReason.COLLATERAL_RELEASE
            );
        } else {
            // A rental's collateral is its prepayment: what the rent did not
            // use, and the buffer.
            uint256 unused = loan.prepayAmount + loan.bufferAmount;
            if (unused != 0) {
                LibVaultOutflow.toPositionHolder(
                    loan.borrower, LibVaultOutflow.ERC20, loan.prepayAsset, 0, unused, loanId,
                    loan.borrowerTokenId, OutflowReason.COLLATERAL_RELEASE
                );
            }
        }
        // Whatever the open loan holds for the borrower side, wherever it
        // waits, leaves with the exiting holder, or the handover is refused.
        LibFacet.crossFacetCall(abi.encodeCall(IClaimPartsHost.payHeldBorrowerShares, (loanId, true)), bytes4(0));
    }

    /// @notice #998 S10 (#1006) — record the fail-closed frozen-claimant marker
    ///         for a `(loanId, side)` close-out park, keyed to the CURRENT
    ///         position-NFT holder (the intended economic claimant). See
    ///         {LibSanctionedLock.recordFrozenClaimantForLoan}.
    /// @dev    Hosted here (not inlined) for the EIP-170-tight liquidation /
    ///         close-out facets (`RiskFacet`, `DefaultedFacet`, `PrecloseFacet`),
    ///         which cross-call it exactly as they cross-call
    ///         {incrementCollateralLien}. Facets with bytecode room inline the
    ///         helper directly. Runs in the diamond's storage context, so
    ///         the marker lands in shared storage regardless of caller.
    function recordSanctionsFrozenClaimant(uint256 loanId, bool lenderSide)
        external
        onlyDiamondInternal
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibSanctionedLock.recordFrozenClaimantForLoan(s, s.loans[loanId], lenderSide);
    }

    /// @notice #998 S10 (#1006) — record BOTH side markers for `loanId` in one
    ///         cross-facet call. Used by close-outs that write a lender AND a
    ///         borrower claim in mutually-exclusive branches (e.g.
    ///         `PrecloseFacet.precloseDirect`), so the caller records once at the
    ///         top instead of per-branch per-side — keeps that EIP-170-tight facet
    ///         small. Each side no-ops unless its current holder is flagged.
    function recordSanctionsFrozenClaimantBoth(uint256 loanId)
        external
        onlyDiamondInternal
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, true);
        LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, false);
    }

    // ─── #1132 (S10 central enforcement) — terminal-transition register host ──
    //
    // The single host that performs a loan's TERMINAL status transition AND
    // records BOTH holders' fail-closed frozen-claimant markers in one place.
    // Before this, the S10 register was enforced by CONVENTION — every close-out
    // had to remember to call `recordFrozenClaimant*` next to its deferred-claim
    // write, and the #1122 review found the SAME missing-marker bug on a
    // different path in nearly every round. Every register-triggering terminal
    // edge now cross-calls `terminalize[FromAny]` instead of inlining
    // `LibLifecycle.transition`, so the register is structural (and the
    // deploy-sanity guardrail `check-sanctions-register-coverage.mjs` makes it
    // non-regressable). Hosted on THIS mutate host — already the cross-facet
    // home for the EIP-170-tight close-out terminals, and already cut into every
    // diamond — so the heavy register (a `sanctionsStatus` staticcall per side +
    // registry writes) is borne ONCE here, not inlined into every `transition`
    // caller; the tight close-out facets DROP their inlined `transition` body for
    // a ~50-byte cross-facet stub and get SMALLER. See
    // `docs/DesignsAndPlans/S10CentralEnforcement.md`.
    //
    // BOTH-holder register is safe at every routed edge — including the post-burn
    // `FallbackPending → Defaulted`, whose lender NFT is burned first:
    // `recordFrozenClaimantForLoan` resolves the holder via `_ownerOfRaw` (a raw
    // SLOAD that returns `address(0)` for a burned token) and `recordFrozenClaimant`
    // no-ops on `address(0)`, so a burned side records nothing. Hence no
    // single-side variant is needed (both ⊇ any single side), which also keeps
    // the guardrail's side-match trivially satisfied. Registers are idempotent +
    // registry-aware (no-op for a clean/absent/unconfirmed holder). Every
    // `→ Settled` edge, the temp-loan-sale `→ Repaid`, and the cure edge
    // `FallbackPending → Active` are EXCLUDED (they burn a side first, pay inline,
    // or write only artifact rows) — they keep the plain inlined
    // `LibLifecycle.transition`.

    /// @notice Perform the validated `expectedFrom → to` terminal transition and
    ///         record BOTH holders' fail-closed frozen-claimant markers. Mirrors
    ///         `LibLifecycle.transition`'s edge-check exactly (same caller-specific
    ///         `expectedFrom`), so it is behavior-identical to today plus the
    ///         central register.
    function terminalize(
        uint256 loanId,
        LibVaipakam.LoanStatus expectedFrom,
        LibVaipakam.LoanStatus to
    ) external onlyDiamondInternal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        // #2374 — what the loan owed at default, at the close's own timestamp.
        LibOwedAtDefault.onTerminal(s, loanId, expectedFrom, to);
        LibLifecycle.transition(loan, expectedFrom, to);
        LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, true);
        LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, false);
        // #2342 — re-derive the tier exclusion at this edge: on a terminal
        // transition what each side is owed now counts against the holder,
        // not the stored party; on the Active -> FallbackPending entry it
        // installs the fallback-custody clause (#1566 slice 2). Records
        // written later in this flow keep it exact through their notify.
        _syncTierExclusion(loanId);
    }

    /// @notice `transitionFromAny` variant of {terminalize}: validate only the
    ///         target edge (for the multi-source convergence cases, e.g. both
    ///         `Active` and `FallbackPending → Defaulted / InternalMatched`), then
    ///         record both holders.
    function terminalizeFromAny(uint256 loanId, LibVaipakam.LoanStatus to)
        external
        onlyDiamondInternal
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibOwedAtDefault.onTerminal(s, loanId, loan.status, to); // #2374
        LibLifecycle.transitionFromAny(loan, to);
        LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, true);
        LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, false);
        _syncTierExclusion(loanId); // #2342 — see {terminalize}
    }

    // ─── #2342 — ledger-anchored VPFI fee-tier exclusion host ─────────────
    //
    // `LibTierExclusion.sync` derives, per side, whether a terminal loan's
    // owed VPFI must stay out of the stored party's fee tier (position held
    // by someone else) and by how much (the VPFI in that side's encumbrance
    // records), plus one non-terminal case (#1566 slice 2): a FallbackPending
    // VPFI loan's fallback custody row stays out of the stored borrower's
    // tier. Hosted here so the recompute exists once: the
    // terminal transitions above call it inline, `VaipakamNFTFacet` calls it
    // on a position transfer or burn, and every `LibEncumbrance` per-loan
    // mutator and `LibFallbackCustody` row mutator calls it when the side
    // already carries an exclusion.

    /// @notice Re-derive `loanId`'s VPFI fee-tier exclusion and refresh the
    ///         tier record of every vault owner whose excluded amount changed.
    function syncTierExclusion(uint256 loanId) external onlyDiamondInternal {
        _syncTierExclusion(loanId);
    }

    /// @notice #2342 — re-derive the VPFI fee-tier exclusion for each loan in
    ///         `loanIds`, callable by anyone.
    /// @dev    The backfill path for loans that were ALREADY terminal when
    ///         this rule was installed: they never pass `terminalize*` again,
    ///         and a ledger write on them does not notify while their record
    ///         is unset, so without this they would keep the pre-#2342 state
    ///         for as long as their holder does not transfer or claim — for
    ///         a sanctioned holder, indefinitely. It also folds any legacy
    ///         swap-to-repay freeze record those loans still carry.
    ///
    ///         Safe to leave open: the result is derived entirely from
    ///         on-chain state (loan status, position owner, the encumbrance
    ///         ledger), so a caller can only make the record CORRECT, and a
    ///         repeat call is a no-op. `nonReentrant` keeps it from being
    ///         entered mid-close-out, where the ledger is between writes.
    ///         Ids that are not terminal loans settle to "no exclusion",
    ///         except a FallbackPending VPFI loan, which keeps its
    ///         borrower-side fallback-custody exclusion (#1566 slice 2: the
    ///         custody row in the stored borrower's vault carries no tier
    ///         credit).
    function refreshTierExclusion(uint256[] calldata loanIds) external nonReentrant {
        for (uint256 i; i < loanIds.length; ++i) {
            _syncTierExclusion(loanIds[i]);
        }
    }

    /// @dev `LibTierExclusion.sync` refreshes each owner whose excluded
    ///      amount changed at the write itself (#1820), and the push to the
    ///      mirrors waits for the end of the action, so a sync inside a
    ///      close-out or claim never sends anything mid-settlement.
    function _syncTierExclusion(uint256 loanId) private {
        LibTierExclusion.sync(loanId);
    }

    /// @notice #2342 — the VPFI this loan currently keeps out of a vault
    ///         owner's fee tier, per side. A zero vault means that side has
    ///         no exclusion (live loan, untransferred position, or claimed).
    /// @return lenderVault   Vault owner charged on the lender side.
    /// @return lenderVpfi    VPFI excluded there (owed to the lender holder).
    /// @return borrowerVault Vault owner charged on the borrower side.
    /// @return borrowerVpfi  VPFI excluded there (owed to the borrower holder).
    function getTierExclusion(uint256 loanId)
        external
        view
        returns (
            address lenderVault,
            uint256 lenderVpfi,
            address borrowerVault,
            uint256 borrowerVpfi
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return (
            s.tierExclusionLenderVault[loanId],
            s.tierExclusionLenderVpfi[loanId],
            s.tierExclusionBorrowerVault[loanId],
            s.tierExclusionBorrowerVpfi[loanId]
        );
    }

    /// @notice The VPFI in `vaultOwner`'s vault that is owed to other wallets
    ///         and therefore excluded from `vaultOwner`'s fee-discount tier.
    ///         Includes amounts still carried by pre-#2342 swap-to-repay
    ///         freeze records until their loan is next synced or claimed.
    function getVpfiOwedToOthers(address vaultOwner)
        external
        view
        returns (uint256)
    {
        return LibVaipakam.storageSlot().frozenVpfiOwedByVault[vaultOwner];
    }

    // ─── Offer-principal lock (T-407-C, #566) — second lien category ────
    //
    // The per-offer principal lock for ERC20 Lender offers. The creator's
    // offered principal sits in their own vault from offer-create; these
    // selectors keep the encumbrance aggregate aware of it so the creator
    // cannot withdraw the locked portion before cancelling/filling the
    // offer (the same `encumbered[user][asset][0]` aggregate the withdraw
    // chokepoint guard reads). All gated `onlyDiamondInternal`; the lib
    // functions live here (not inlined at the offer-flow call sites) to
    // keep those bytecode-sensitive facets under the EIP-170 ceiling.

    /// @notice Create an offer's lien at offer-create, over what its creator
    ///         set aside. See {LibEncumbrance.createOfferPrincipalLien}.
    ///         `rowOpened`: the creator's vault already opened the lien's row
    ///         under the creator's commitment (#3379 B3 part 2c).
    function createOfferPrincipalLien(
        uint256 offerId,
        address creator,
        LibVaipakam.AssetType kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bool rowOpened
    ) external onlyDiamondInternal {
        LibEncumbrance.createOfferPrincipalLien(offerId, creator, kind, asset, tokenId, amount, rowOpened);
    }

    /// @notice Decrement the offer-principal lock by `consumed` on each
    ///         partial-fill match (`OfferMatchFacet.matchOffers`). See
    ///         {LibEncumbrance.decrementOfferPrincipalLien}.
    function decrementOfferPrincipalLien(uint256 offerId, uint256 consumed)
        external
        onlyDiamondInternal
    {
        LibEncumbrance.decrementOfferPrincipalLien(offerId, consumed);
    }

    /// @notice Grow the offer-principal lock by `added` when a lender
    ///         raises an unaccepted offer's `amountMax`
    ///         (`OfferMutateFacet.setOfferAmount` / `modifyOffer`). See
    ///         {LibEncumbrance.incrementOfferPrincipalLien}.
    function incrementOfferPrincipalLien(uint256 offerId, uint256 added)
        external
        onlyDiamondInternal
    {
        LibEncumbrance.incrementOfferPrincipalLien(offerId, added);
    }

    /// @notice Release the offer-principal lock in full on cancel /
    ///         single-fill accept / dust-close / lazy-expiry. Idempotent.
    ///         See {LibEncumbrance.releaseOfferPrincipalLien}.
    function releaseOfferPrincipalLien(uint256 offerId)
        external
        onlyDiamondInternal
    {
        LibEncumbrance.releaseOfferPrincipalLien(offerId);
    }
}
