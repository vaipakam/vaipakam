// src/facets/SettlementLegFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {LibLienDraw} from "../libraries/LibLienDraw.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {ITreasuryFeeHost} from "../interfaces/ITreasuryFeeHost.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {LenderSideFacet} from "./LenderSideFacet.sol";
import {LibVaultArrival} from "../libraries/LibVaultArrival.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibLegAttempt} from "../libraries/LibLegAttempt.sol";

/**
 * @title  SettlementLegFacet
 * @author Vaipakam Developer Team
 * @notice The one host of the rule for a settlement leg a token refuses to
 *         move (#3669, `docs/DesignsAndPlans/RefusedSettlementLegDesign.md`):
 *         the leg stays in the payer's own vault under a lien for the payee,
 *         and the settlement completes. The loan reaches its terminal state;
 *         the payee's claim releases the leg once the token moves it.
 *
 * @dev    WHY. A token that can freeze an address or pause transfers would
 *         otherwise let a third party hold a loan hostage: a frozen lender
 *         vault made the borrower's repayment revert (so the loan defaulted on
 *         the borrower's collateral), and a frozen borrower vault made the
 *         in-kind default revert (so the loan never closed). Nothing here
 *         waits in the Diamond.
 *
 *         WHICH FAILURES PARK. A leg parks only when the attempt to move it
 *         failed AND the payer holds the whole leg where the park leaves it.
 *         A short holding (a rebase down below the tracked figure) still
 *         reverts with the attempt's own error, so a parked leg can always be
 *         paid in full later.
 *
 *         GAS. Each attempt is given exactly `LibLegAttempt.ATTEMPT_GAS` and
 *         is made only when that much can reach it; with less, the step
 *         reverts `SettlementAttemptOutOfGas`. A caller therefore cannot starve the
 *         attempt to make a deliverable leg park (the rule
 *         `ProtocolBroadcastFacet` applies to its lanes).
 *
 *         TRUST MODEL. Every mutator is `address(this)`-gated: a leg moves a
 *         payer's allowance or a vault's balance, so it is reachable only from
 *         the settlement facets. No reentrancy guard of its own: every caller
 *         already holds the Diamond guard.
 */
contract SettlementLegFacet is IVaipakamErrors, DiamondReentrancyGuard, DiamondPausable {
    /// @notice A leg the token refused was left in `payer`'s vault under a
    ///         lien for `loanId`'s lender side.
    /// @custom:event-category state-change/loan-mutation
    event SettlementLegParked(
        uint256 indexed loanId,
        address indexed payer,
        address asset,
        LibVaipakam.AssetType assetType,
        uint256 tokenId,
        uint256 amount
    );
    /// @notice A parked leg left `payer`'s vault for the lender side's vault;
    ///         `arrived` is what reached it.
    /// @custom:event-category state-change/loan-mutation
    event SettlementLegReleased(uint256 indexed loanId, address indexed payer, uint256 arrived);

    /// @notice #3396 — an open-loan lender payment the token refused was left
    ///         in `payer`'s vault under a lien for `loanId`'s lender side;
    ///         `amount` was added, and the record now holds `total`.
    /// @custom:event-category state-change/loan-mutation
    event HeldLegParked(
        uint256 indexed loanId, address indexed payer, address asset, uint256 amount, uint256 total
    );
    /// @notice #3396 — `payer`'s parked open-loan record left their vault for
    ///         the lender side's vault and joined the held store; `arrived`
    ///         is what reached it.
    /// @custom:event-category state-change/loan-mutation
    event HeldLegReleased(uint256 indexed loanId, address indexed payer, uint256 arrived);

    /// @notice #3396 — nothing is parked for `loanId`'s lender side by `payer`.
    error NoParkedHeldLeg(uint256 loanId, address payer);
    /// @notice Where a treasury share comes from: a payer's wallet (their
    ///         allowance to the Diamond), a user's vault, or proceeds the
    ///         Diamond holds from a settlement.
    uint8 internal constant FROM_WALLET = 0;
    uint8 internal constant FROM_VAULT = 1;

    /// @notice A leg is already parked for this loan's lender side.
    error SettlementLegAlreadyParked(uint256 loanId);

    /// @notice #3268 — a lender leg's terms do not hold: they must name the
    ///         loan's lender position token (`expectedToken`), a purpose,
    ///         and a principal part no larger than the amount.
    error LegTermsRefused(
        uint256 loanId, uint256 positionTokenId, uint256 expectedToken, uint256 amount, uint256 principalPart
    );

    /// @notice #3268 — a lender leg crossed the seam: `amount` of `asset`
    ///         for lender position `positionTokenId` of `loanId`, paid for
    ///         `purpose`, of which `principalPart` lowers the principal still
    ///         owed. `payer` is the account whose wallet or vault paid it,
    ///         and, when `parked`, whose vault now holds it under a lien for
    ///         the lender side (its release moves it; nothing is paid on the
    ///         platform's word). One event for every lender leg, so each
    ///         maps to the vault's own receipt or held record (B3 part 3).
    /// @custom:event-category state-change/loan-mutation
    event LenderLegPaid(
        uint256 indexed loanId,
        uint256 indexed positionTokenId,
        address indexed payer,
        LibVaipakam.LegPurpose purpose,
        address asset,
        uint256 amount,
        uint256 principalPart,
        bool parked
    );

    // ─── Repayment to the lender side ──────────────────────────────────

    /**
     * @notice #3396 — a close-out's lender payoff `payer` funds from their
     *         wallet (a direct preclose, the offset's completion): into the
     *         vault of `loanId`'s stored lender behind the receive-side
     *         exemption, or, when the token refuses that delivery, into
     *         `payer`'s own vault under a lien for the lender side. Records
     *         the lender side's fail-closed frozen-claimant marker either way.
     *         `held` names a payment on a loan that stays open (an obligation
     *         handover's interest and top-up): a refused one parks on
     *         `payer`'s open-loan record, carrying the holder's interest in it
     *         (`gross`, `net`), and the caller books a delivered one itself.
     * @return parked Whether the payoff was parked.
     */
    function payLenderPayoffOrPark(
        LibVaipakam.LegTerms calldata t,
        address payer,
        bool held,
        uint256 gross,
        uint256 net
    ) external returns (bool parked) {
        _onlySelf();
        if (t.amount == 0) return false;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = _checked(s, t);
        address lender = loan.lender;
        LibSanctionedLock.begin(s, lender);
        parked = _fromWalletOrPark(t, payer, t.amount, held, gross, net);
        LibSanctionedLock.end(s, lender, t.loanId, t.asset, t.amount);
        LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, true);
    }

    /**
     * @notice #3396 — an open loan's lender payment `payer` funds from their
     *         wallet (an ERC-20 partial repayment, an obligation handover's
     *         interest and top-up): open seller claims first, straight from
     *         `payer`, then the rest into the stored lender's vault, held for
     *         the position holder's claim; or, when the token refuses that
     *         delivery, into `payer`'s own vault under a lien for the lender
     *         side, until its own release ({releaseParkedHeldLeg}) moves it
     *         into the held store. Refused unless it arrived in full.
     * @param interestGross The gross interest in `amount`, before the fee;
     *        open seller claims are paid first out of it.
     * @param interestNet   The net interest in `amount`, after the fee.
     * @return parked Whether the holder's part was parked.
     */
    function holdLenderFromPayerOrPark(
        LibVaipakam.LegTerms calldata t,
        address payer,
        uint256 interestGross,
        uint256 interestNet
    ) external returns (bool parked) {
        _onlySelf();
        if (t.amount == 0) return false;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = _checked(s, t);
        (uint256 sellersGross, uint256 sellersNet) =
            _paySellersFirst(t.loanId, payer, t.asset, interestGross, interestNet);
        uint256 holderAmount = t.amount - sellersNet;
        if (holderAmount == 0) return false;
        address lender = loan.lender;
        LibSanctionedLock.begin(s, lender);
        parked = _fromWalletOrPark(
            t, payer, holderAmount, true, interestGross - sellersGross, interestNet - sellersNet
        );
        LibSanctionedLock.end(s, lender, t.loanId, t.asset, holderAmount);
        if (!parked) _bookHeld(t.loanId, t.asset, holderAmount, interestGross - sellersGross, interestNet - sellersNet);
    }

    /**
     * @notice #3396 — an open loan's lender share the Diamond holds from a
     *         sale of the borrower's collateral (the periodic forced sale, a
     *         partial liquidation, a partial swap-to-repay): open seller
     *         claims first, then the rest into the stored lender's vault, held
     *         for the position holder's claim; or, when the token refuses
     *         that deposit, into `parkIn`'s vault under a lien for the lender
     *         side. `parkIn` is where the money came from (second
     *         treasury-legs ruling, 2026-12-06): the stored borrower for a
     *         sale of the collateral, the paying wallet's owner or the
     *         reserve's holder for an interest payment.
     * @dev    A forced flow: acts on what arrived and returns it; the caller
     *         decides what a short return means (#2440).
     * @return delivered The sellers' part plus what reached the vault it was
     *         deposited into, never more than `amount`.
     */
    function holdLenderResidentOrPark(
        LibVaipakam.LegTerms calldata t,
        address parkIn,
        uint256 interestGross,
        uint256 interestNet
    ) external returns (uint256 delivered) {
        _onlySelf();
        if (t.amount == 0) return 0;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        _checked(s, t);
        (uint256 sellersGross, uint256 sellersNet) =
            _paySellersFirst(t.loanId, address(0), t.asset, interestGross, interestNet);
        uint256 holderAmount = t.amount - sellersNet;
        if (holderAmount == 0) return sellersNet;
        uint256 gross = interestGross - sellersGross;
        uint256 net = interestNet - sellersNet;
        (bool ok, bytes memory ret) =
            LibLegAttempt.attempt(abi.encodeCall(this.depositToStoredLender, (t.loanId, t.asset, holderAmount)));
        uint256 held;
        if (ok) {
            held = abi.decode(ret, (uint256));
            _bookHeld(t.loanId, t.asset, held, gross, net);
        } else {
            held = _parkFromDiamond(s, parkIn, t.loanId, t.asset, holderAmount, ret);
            _parkHeld(s, t, parkIn, held, gross, net);
        }
        _paid(t, parkIn, held, !ok);
        delivered = sellersNet + held;
    }

    /**
     * @notice #3396 — an open loan's lender share funded from a loan party's
     *         vault (an NFT rental's prepay: a rental day, a handover's
     *         catch-up rent): into the stored lender's vault, held for the
     *         position holder's claim, or, when the token refuses that
     *         delivery, left in `fromUser`'s vault under a lien for the lender
     *         side. The move-out exemption is armed for `fromUser`. Refused
     *         unless it arrived in full.
     * @param reason The caller's outflow reason (#4211): RENTAL for the daily
     *        fee the platform takes, REPAYMENT for a payment of the holder's
     *        choice, which the holder-step guard judges.
     * @return parked Whether the share was parked.
     */
    function holdLenderFromVaultOrPark(LibVaipakam.LegTerms calldata t, address fromUser, uint8 reason)
        external
        returns (bool parked)
    {
        _onlySelf();
        if (t.amount == 0) return false;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        _checked(s, t);
        (parked, ) = _fromVaultOrPark(s, t, fromUser, true, reason, true);
        if (!parked) _bookHeld(t.loanId, t.asset, t.amount, 0, 0);
    }

    /**
     * @notice #3396 — a voluntary close-out's lender proceeds the Diamond
     *         holds from a sale of the borrower's collateral (the full
     *         swap-to-repay, a filled intent, the collateral sale): into the
     *         stored lender's vault behind the receive-side exemption, or,
     *         when the token refuses that deposit, into the stored borrower's
     *         vault under a lien for the lender side. Then the lender claim
     *         row (`lenderDue`), the fail-closed frozen-claimant marker and,
     *         once the proceeds are in the lender side's vault, their
     *         reservation in every ERC-20. Refused unless all of `lenderDue`
     *         arrived.
     * @return parked Whether the proceeds were parked.
     */
    function freezeLenderProceedsOrPark(LibVaipakam.LegTerms calldata t) external returns (bool parked) {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = _checked(s, t);
        uint256 loanId = t.loanId;
        address asset = t.asset;
        uint256 lenderDue = t.amount;
        if (lenderDue != 0) {
            (bool ok, bytes memory ret) =
                LibLegAttempt.attempt(abi.encodeCall(this.depositToStoredLender, (loanId, asset, lenderDue)));
            if (ok) {
                LibDelivery.requireFull(asset, lenderDue, abi.decode(ret, (uint256)));
            } else {
                LibDelivery.requireFull(asset, lenderDue, _parkFromDiamond(s, loan.borrower, loanId, asset, lenderDue, ret));
                _parkTerminal(s, t, loan.borrower, lenderDue);
                parked = true;
            }
            _paid(t, loan.borrower, lenderDue, parked);
        }
        LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, true);
        LibLenderSide.setFinal(s, loanId, LibVaipakam.ClaimInfo({
            asset: asset,
            amount: lenderDue,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: false
        }));
    }

    /**
     * @notice #3396 — a refinance's payoff of the old loan: the new lender's
     *         net principal vault to vault and `fromDiamond` (the holder's
     *         wallet share, already pulled) from the Diamond, both into the
     *         old loan's stored lender's vault behind the receive-side
     *         exemption. When the token refuses that delivery, both go into
     *         the old loan's stored borrower's vault instead (the new loan's
     *         opening payment is the borrower's), and the payoff stays there
     *         under the old loan's lien for its lender side. Each leg is
     *         refused unless it arrived in full.
     * @return parked Whether the payoff was parked.
     */
    function refinancePayoffOrPark(LibVaipakam.LegTerms calldata t, address newLender, uint256 net)
        external
        returns (bool parked)
    {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address borrower = _checked(s, t).borrower;
        uint256 oldLoanId = t.loanId;
        address asset = t.asset;
        uint256 fromDiamond = t.amount - net;
        (bool ok, bytes memory ret) =
            LibLegAttempt.attempt(abi.encodeCall(this.refinancePayoffMove, (oldLoanId, newLender, asset, net, fromDiamond)));
        _paid(t, borrower, t.amount, !ok);
        if (ok) return false;
        // The new lender's vault and the Diamond must hold the two legs:
        // otherwise the failure is not the token's refusal of the delivery,
        // and it surfaces as it always did.
        if (
            IERC20(asset).balanceOf(s.userVaipakamVaults[newLender]) < net
                || IERC20(asset).balanceOf(address(this)) < fromDiamond
        ) LibRevert.bubbleOnFailureTyped(false, ret, VaultDepositFailed.selector);
        LibDelivery.requireFull(
            asset, net, LibVaultOutflow.toDiamondERC20(newLender, asset, net, oldLoanId, OutflowReason.REPAYMENT)
        );
        uint256 total = t.amount;
        LibDelivery.requireFull(asset, total, LibSanctionedLock.depositLocked(s, borrower, oldLoanId, asset, total));
        LibEncumbrance.encumberParkedLeg(borrower, asset, total);
        _parkTerminal(s, t, borrower, total);
        return true;
    }

    /// @notice The refinance payoff's delivery, run as the attempt above.
    ///         Self-only. The net principal vault to vault, then the wallet
    ///         share from the Diamond, both refused unless all arrived.
    function refinancePayoffMove(uint256 oldLoanId, address newLender, address asset, uint256 net, uint256 fromDiamond)
        external
    {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage oldLoan = s.loans[oldLoanId];
        address oldLender = oldLoan.lender;
        LibSanctionedLock.begin(s, oldLender);
        address oldLenderVault = LibFacet.getOrCreateVault(oldLender);
        LibDelivery.requireFull(
            asset,
            net,
            LibVaultOutflow.toClaimCustody(
                newLender, LibVaultOutflow.ERC20, asset, 0, net, oldLoanId, oldLoan.lenderTokenId, OutflowReason.REPAYMENT
            )
        );
        if (fromDiamond > 0) {
            // Refused unless all of it arrived; booked by the one arrival
            // helper (#2624).
            LibVaultArrival.heldExact(oldLender, oldLenderVault, asset, fromDiamond);
        }
        LibSanctionedLock.end(s, oldLender, oldLoanId, asset, net + fromDiamond);
    }

    /**
     * @notice A hand repayment's two legs, both from `payer`'s wallet: the
     *         treasury share (parked in `payer`'s vault when the treasury
     *         refuses it), then the lender due into the stored lender's vault
     *         behind the receive-side exemption (#821), parked in `payer`'s
     *         vault when the token refuses that delivery. Self-only:
     *         `RepayFacet` sizes the legs and this host moves them, so the
     *         rule for a refused leg lives in one facet.
     * @param basis The treasury share's fee basis (the interest it is cut
     *        from), so a parked share keeps its floor (#3649 stage 3).
     * @return parked Whether the lender due was parked.
     */
    function payRepaymentLegs(
        LibVaipakam.LegTerms calldata t,
        address payer,
        uint256 treasuryShare,
        ITreasuryFeeHost.FeeBasis calldata basis
    ) external returns (bool parked) {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address lender = _checked(s, t).lender;
        LibFacet.treasuryShareOrPark(FROM_WALLET, payer, t.asset, treasuryShare, basis);
        LibSanctionedLock.begin(s, lender);
        parked = _fromWalletOrPark(t, payer, t.amount, false, 0, 0);
        LibSanctionedLock.end(s, lender, t.loanId, t.asset, t.amount);
    }

    /**
     * @notice A rental repayment's two legs, both from `payer`'s own vault
     *         (the prepayment): the treasury share (parked in that vault when
     *         the treasury refuses it), then the lender's share, exact, into
     *         the stored lender's vault behind the receive-side exemption
     *         (#821). Self-only: `RepayFacet` sizes the legs and this host
     *         moves them. The move-out exemption is armed for the payer, so a
     *         borrower flagged after the rental began can still settle it.
     *         The lender's share is a voluntary repayment's: refused unless
     *         all of it arrived (#2440). #3396 — when the token refuses that
     *         delivery, the share stays in `payer`'s vault under a lien for
     *         the lender side, and the caller's claim row names it. It is
     *         credited as servicing (#4211): a return pays only what is owed,
     *         so it never waits. A rental's early close (`precloseDirect`)
     *         settles through this same entry, with the stored renter as
     *         `payer`: one rule for both returns.
     * @return parked Whether the lender's share was parked.
     */
    function payRentalLegs(LibVaipakam.LegTerms calldata t, address payer, uint256 treasuryShare)
        external
        returns (bool parked)
    {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        _checked(s, t);
        LibSanctionedLock.beginMoveOut(s, payer);
        LibFacet.treasuryShareOrPark(FROM_VAULT, payer, t.asset, treasuryShare);
        LibSanctionedLock.endMoveOut(s);
        if (t.amount != 0) parked = _rentalReturnOrPark(s, t, payer);
    }

    /// @dev A lender leg from `payer`'s wallet into the stored lender's vault,
    ///      or, refused, into `payer`'s own vault under a lien for the lender
    ///      side: the loan's one terminal record, or, `held`, `payer`'s
    ///      open-loan record carrying the holder's interest in it.
    function _fromWalletOrPark(
        LibVaipakam.LegTerms calldata t,
        address payer,
        uint256 amount,
        bool held,
        uint256 gross,
        uint256 net
    ) private returns (bool parked) {
        if (amount == 0) return false;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 loanId = t.loanId;
        address asset = t.asset;
        (bool ok, bytes memory ret) = LibLegAttempt.attempt(
            abi.encodeCall(VaultFactoryFacet.vaultDepositERC20From, (payer, s.loans[loanId].lender, asset, amount))
        );
        _paid(t, payer, amount, !ok);
        if (ok) return false;
        // The payer must hold, and have granted, the whole leg: otherwise the
        // failure is the payer's own, and it surfaces as it always did.
        if (
            IERC20(asset).balanceOf(payer) < amount
                || IERC20(asset).allowance(payer, address(this)) < amount
        ) LibRevert.bubbleOnFailureTyped(false, ret, VaultDepositFailed.selector);

        LibFacet.crossFacetCall(
            abi.encodeCall(VaultFactoryFacet.vaultDeliverERC20From, (payer, payer, asset, amount, loanId)),
            VaultDepositFailed.selector
        );
        LibEncumbrance.encumberParkedLeg(payer, asset, amount);
        if (held) _parkHeld(s, t, payer, amount, gross, net);
        else _parkTerminal(s, t, payer, amount);
        return true;
    }

    /**
     * @notice #3681 — a reserve-paid repayment's lender due, from `owner`'s
     *         own vault (the payment reserve, already released) into the vault
     *         of `loanId`'s stored lender, or, when the token refuses that
     *         delivery, left where it is under a lien for the lender side:
     *         the same park a hand repayment's refused leg takes, so the two
     *         end in the same state.
     * @return parked Whether the leg was parked.
     */
    function deliverLenderDueFromVaultOrPark(LibVaipakam.LegTerms calldata t, address owner)
        external
        returns (bool parked)
    {
        _onlySelf();
        uint256 amount = t.amount;
        if (amount == 0) return false;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        _checked(s, t);
        address asset = t.asset;
        (bool ok, bytes memory ret) =
            LibLegAttempt.attempt(abi.encodeCall(this.vaultLegToStoredLender, (t.loanId, owner, asset, amount)));
        _paid(t, owner, amount, !ok);
        if (ok) return false;
        // The vault's free balance must cover the whole leg: otherwise the
        // failure is not the token's refusal of the delivery, and it surfaces
        // as it always did.
        LibLegAttempt.requireTokenRefusedInVault(owner, asset, amount, ret, VaultDepositFailed.selector);
        LibEncumbrance.encumberParkedLeg(owner, asset, amount);
        _parkTerminal(s, t, owner, amount);
        return true;
    }

    /// @notice The delivery itself, run as the attempt above. Self-only.
    ///         Out of `owner`'s vault into the Diamond, then into the stored
    ///         lender's vault behind the receive-side exemption (#821), each
    ///         refused unless all of it arrives.
    function vaultLegToStoredLender(uint256 loanId, address owner, address asset, uint256 amount) external {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaultOutflow.toDiamondExact(owner, asset, amount, loanId, OutflowReason.STANDING_INSTRUCTION);
        LibSanctionedLock.depositLockedInFull(s, s.loans[loanId].lender, loanId, asset, amount);
    }

    /**
     * @notice A rental default's rent: `t.amount` from the stored renter's
     *         vault straight into the stored lender's, vault to vault, or,
     *         when the token refuses that move, left in the renter's vault
     *         under a lien for the lender side, as a rental's return leaves
     *         it. A default is a forced close-out, so it acts on what
     *         arrives: a delivery that lands short is booked as it landed
     *         and never stops it.
     * @return claim What the lender side's claim names: what arrived, or the
     *         whole leg when it waits in the renter's vault.
     */
    function payDefaultedRentOrPark(LibVaipakam.LegTerms calldata t) external returns (uint256 claim) {
        _onlySelf();
        if (t.amount == 0) return 0;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = _checked(s, t);
        (, claim) = _fromVaultOrPark(s, t, loan.borrower, false, OutflowReason.RENTAL, false);
    }

    /// @notice #3396 — a loan party's vault leg into the stored lender's vault,
    ///         run as an attempt. Self-only. Out of `owner`'s vault under its
    ///         move-out exemption (a close-out or servicing step a flag on the
    ///         payer must not stop), vault to vault. Returns what arrived;
    ///         {_fromVaultOrPark} refuses a short arrival where the leg must
    ///         land whole. `reason` is the caller's (#4211): the holder-step
    ///         guard judges the move by it.
    function vaultLegToStoredLenderOut(uint256 loanId, address owner, address asset, uint256 amount, uint8 reason)
        external
        returns (uint256 arrived)
    {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return LibSanctionedLock.depositLockedFromVault(owner, s.loans[loanId].lender, loanId, asset, amount, reason);
    }

    // ─── An internal match's lender leg ────────────────────────────────

    /**
     * @notice #3268 — an internal match's principal leg: out of the paying
     *         loan's borrower vault straight into the vault of `t.loanId`'s
     *         stored lender, vault to vault, refused unless all of it arrives.
     * @dev    No park. A match is optional: a token that refuses this
     *         delivery reverts the match, and the loans stay where they were
     *         for the ordinary close-out, which has its own park. The lender
     *         vault is resolved under the receive-side exemption (#821) and
     *         the paying vault moves out under the move-out exemption, so a
     *         flag on either party does not stop the match. Emits
     *         {LenderLegPaid} like every other lender leg.
     * @param t              The leg: `amount` is the principal the leg
     *                       clears, so `principalPart` equals it.
     * @param payingBorrower The paying loan's stored borrower.
     * @param payingLoanId   The paying loan (the outflow names it).
     */
    function payMatchedLeg(LibVaipakam.LegTerms calldata t, address payingBorrower, uint256 payingLoanId)
        external
    {
        _onlySelf();
        if (t.amount == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = _checked(s, t);
        LibSanctionedLock.getOrCreateVaultLocked(s, loan.lender, t.loanId, t.asset, t.amount);
        LibSanctionedLock.beginMoveOut(s, payingBorrower);
        LibDelivery.requireFull(
            t.asset,
            t.amount,
            LibVaultOutflow.toMatchedCounterparty(
                payingBorrower, t.asset, t.amount, payingLoanId, t.loanId, OutflowReason.LIQUIDATION
            )
        );
        LibSanctionedLock.endMoveOut(s);
        _paid(t, payingBorrower, t.amount, false);
    }

    // ─── An in-place extension's interest ──────────────────────────────

    /**
     * @notice #3268 — an in-place extension's interest for the lender side,
     *         which the Diamond holds (drawn from the borrower-position
     *         holder): open seller claims first, the way every open-loan
     *         lender payment pays them ({LenderSideFacet.paySellersFirstOpen}),
     *         then the rest straight into the lender-position holder's own
     *         vault, refused unless all of it arrives.
     * @dev    No park. An extension is consented and optional: a token that
     *         refuses the delivery, or delivers short, reverts the extension,
     *         and the loan keeps its old terms. This entry moves the leg and
     *         states it; the caller books it (the holder's vault deposit and
     *         depository credit, the interest ledger's paid figure), as this
     *         facet books nothing on the lender side itself. Paying the holder
     *         rather than the held store is sound only while the extension's
     *         entry checks the holder, as `AutoExtendChargeFacet` states.
     *         Emits {LenderLegPaid} for the whole lender share.
     * @param t             The leg: `amount` is the lender side's share of
     *                      the interest; `principalPart` is zero.
     * @param payer         The borrower-position holder it was drawn from.
     * @param lenderHolder  The lender-position holder paid.
     * @param interestGross The gross interest the share comes from.
     * @return holderShare  What reached the holder's vault.
     * @return sellersGross The gross interest the seller claims took.
     */
    function payExtensionInterest(
        LibVaipakam.LegTerms calldata t,
        address payer,
        address lenderHolder,
        uint256 interestGross
    ) external returns (uint256 holderShare, uint256 sellersGross) {
        _onlySelf();
        _checked(LibVaipakam.storageSlot(), t);
        uint256 sellersNet;
        (sellersGross, sellersNet) = _paySellersFirst(t.loanId, address(0), t.asset, interestGross, t.amount);
        holderShare = t.amount - sellersNet;
        // Paid outright to the holder (no claim row follows), so it is theirs
        // to withdraw: free balance, refused unless all of it arrived, through
        // the vault factory's one free-credit host (#2624; this facet has no
        // EIP-170 room for the arrival inline).
        if (holderShare > 0) {
            LibFacet.crossFacetCall(
                abi.encodeCall(VaultFactoryFacet.vaultCreditFromDiamondERC20, (lenderHolder, t.asset, holderShare)),
                bytes4(0)
            );
        }
        _paid(t, payer, t.amount, false);
    }

    // ─── A forced sale's lender share ──────────────────────────────────

    /**
     * @notice Deposit a forced sale's lender share, which the Diamond holds
     *         from the sale, into the vault of `loanId`'s stored lender, or,
     *         when the token refuses that deposit, into the stored borrower's
     *         vault (the sold collateral was theirs) under a lien for the
     *         lender side.
     * @return credited What reached the vault it was deposited into.
     * @return parked   Whether the share was parked.
     */
    function depositLenderShareOrPark(LibVaipakam.LegTerms calldata t, address parkIn)
        external
        returns (uint256 credited, bool parked)
    {
        _onlySelf();
        if (t.amount == 0) return (0, false);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        _checked(s, t);
        (bool ok, bytes memory ret) =
            LibLegAttempt.attempt(abi.encodeCall(this.depositToStoredLender, (t.loanId, t.asset, t.amount)));
        if (ok) {
            credited = abi.decode(ret, (uint256));
        } else {
            credited = _parkFromDiamond(s, parkIn, t.loanId, t.asset, t.amount, ret);
            _parkTerminal(s, t, parkIn, credited);
            parked = true;
        }
        _paid(t, parkIn, credited, parked);
    }

    /// @notice The deposit itself, run as the attempt above. Self-only.
    ///         Through the receive-side exemption (#821), so a flagged stored
    ///         lender never blocks it.
    function depositToStoredLender(uint256 loanId, address asset, uint256 amount) external returns (uint256) {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return LibSanctionedLock.depositLocked(s, s.loans[loanId].lender, loanId, asset, amount);
    }

    // ─── In-kind default ───────────────────────────────────────────────

    /**
     * @notice The in-kind default's collateral move: the whole collateral
     *         from the borrower's vault into the stored lender's vault, or,
     *         when the token refuses the move, left in the borrower's vault
     *         under the loan's collateral lien for the lender side.
     * @return parked  Whether the collateral was left in place.
     * @return arrived For ERC-20 collateral moved, what reached the lender's
     *                 vault; otherwise the recorded collateral figure.
     */
    function moveInKindCollateralOrPark(uint256 loanId) external returns (bool parked, uint256 arrived) {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        (bool ok, bytes memory ret) = LibLegAttempt.attempt(abi.encodeCall(this.inKindMove, (loanId)));
        if (ok) return (false, abi.decode(ret, (uint256)));

        uint256 amount = LibLoanCollateral.assetType(loan) == LibVaipakam.AssetType.ERC1155
            ? LibLoanCollateral.quantity(loan)
            : (LibLoanCollateral.assetType(loan) == LibVaipakam.AssetType.ERC721 ? 1 : LibLoanCollateral.amount(loan));
        if (!_vaultHolds(s.userVaipakamVaults[loan.borrower], loan)) {
            LibRevert.bubbleOnFailureTyped(false, ret, LiquidationFailed.selector);
        }
        // The attempt reverted whole, so the collateral lien is still in place:
        // it is the lien the lender side's release lifts.
        _park(s, loanId, loan.borrower, LibLoanCollateral.asset(loan), LibLoanCollateral.assetType(loan), LibLoanCollateral.tokenId(loan), amount, true, true);
        return (true, LibLoanCollateral.amount(loan));
    }

    /// @notice The in-kind move itself, run as the attempt above. Self-only.
    /// @return arrived What reached the lender's vault (ERC-20), else the
    ///         recorded collateral amount.
    function inKindMove(uint256 loanId) external returns (uint256 arrived) {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        // The whole collateral moves, so the lien goes first (it would
        // otherwise block the vault withdrawal). #4399 — through the lien
        // host, so this facet does not inline the pledged-total write
        // behind the release (EIP-170).
        _releaseCollateralLien(loanId);
        arrived = _moveToStoredLender(
            s, loan, loanId, loan.borrower, LibLoanCollateral.asset(loan), LibLoanCollateral.assetType(loan),
            LibLoanCollateral.tokenId(loan),
            LibLoanCollateral.assetType(loan) == LibVaipakam.AssetType.ERC1155 ? LibLoanCollateral.quantity(loan) : LibLoanCollateral.amount(loan),
            OutflowReason.DEFAULT_TRANSFER
        );
        if (LibLoanCollateral.assetType(loan) != LibVaipakam.AssetType.ERC20) arrived = LibLoanCollateral.amount(loan);
    }

    // ─── A fallback's lender slice at its dated end ─────────────────────

    /**
     * @notice #3865 — the lender slice of a loan left in the fallback state,
     *         at the dated in-kind finish (`FallbackCustodyFacet.
     *         finishFallbackInKind`): from the borrower's vault into the vault
     *         of the loan's stored lender, or, when the token refuses that
     *         move, left in the borrower's vault under a lien for the lender
     *         side, so the finish still completes and the lender's claim
     *         releases the slice once the token moves it.
     * @dev    The caller has already taken the slice off the custody row and
     *         the loan's collateral lien, so the vault's withdraw guard lets
     *         it leave and a park re-liens it under the parked-leg ledger.
     * @param loanId The FallbackPending loan being finished.
     * @param amount The lender slice.
     * @return arrived What reached the lender's vault, or `amount` when parked.
     * @return parked  Whether the slice was parked.
     */
    function moveFallbackSliceOrPark(uint256 loanId, uint256 amount)
        external
        returns (uint256 arrived, bool parked)
    {
        _onlySelf();
        if (amount == 0) return (0, false);
        (bool ok, bytes memory ret) = LibLegAttempt.attempt(abi.encodeCall(this.fallbackSliceMove, (loanId, amount)));
        if (ok) return (abi.decode(ret, (uint256)), false);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address borrower = loan.borrower;
        address c = LibLoanCollateral.asset(loan);
        // The vault's free balance must cover the whole slice (the caller
        // lowered the collateral lien by it first): otherwise the failure is
        // not the token's refusal of the move, and it surfaces as it always did.
        LibLegAttempt.requireTokenRefusedInVault(borrower, c, amount, ret, VaultDepositFailed.selector);
        LibEncumbrance.encumberParkedLeg(borrower, c, amount);
        _park(s, loanId, borrower, c, LibVaipakam.AssetType.ERC20, 0, amount, false, true);
        return (amount, true);
    }

    /// @notice The move itself, run as the attempt above. Self-only. Out of
    ///         the borrower's vault behind the move-out exemption, into the
    ///         stored lender's vault behind the receive-side exemption (#821),
    ///         measured: a flagged party never blocks it, and the claim names
    ///         what arrived. VPFI is reserved until the holder claims, as a
    ///         released leg is (#592), because VPFI has a user-facing exit
    ///         from the vault.
    function fallbackSliceMove(uint256 loanId, uint256 amount) external returns (uint256 arrived) {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address c = LibLoanCollateral.asset(loan);
        arrived = _moveToStoredLender(
            s, loan, loanId, loan.borrower, c, LibVaipakam.AssetType.ERC20, 0, amount, OutflowReason.DEFAULT_TRANSFER
        );
    }

    // ─── Release ───────────────────────────────────────────────────────

    /**
     * @notice Move `loanId`'s parked lender-side leg out of the payer's vault
     *         into the stored lender's vault, where the lender claim pays it
     *         as any other. No-op when nothing is parked. Called first by the
     *         lender side's claim paths; reverts with the token's own error
     *         while the token still refuses, leaving the row in place.
     */
    function releaseParkedLeg(uint256 loanId) external {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // #3396 — every caller is a terminal claim (the lender claim, the
        // intent roll, the seller split), and each pays the sum of what
        // reached the lender side. An open-loan record still parked is part
        // of that sum, so the claim waits until each is released.
        uint256 heldOpen = s.parkedHeldCount[loanId];
        if (heldOpen != 0) revert HeldLenderLegsParked(loanId, heldOpen);
        LibVaipakam.ParkedLeg memory p = s.parkedLenderLeg[loanId];
        if (p.payer == address(0)) return;
        delete s.parkedLenderLeg[loanId];
        LibVaipakam.Loan storage loan = s.loans[loanId];

        if (p.collateralLien) _releaseCollateralLien(loanId);
        else {
            LibEncumbrance.releaseParkedLeg(p.payer, p.asset, p.amount);
            // #4211 (S5) — the proof that the release draws the parked leg's
            // lien (a repayment made earlier), so the guard lets it through.
            LibLienDraw.credit(p.payer, p.asset, p.amount);
        }

        uint256 arrived = _moveToStoredLender(
            s, loan, loanId, p.payer, p.asset, p.assetType, p.tokenId, p.amount,
            p.collateralLien ? OutflowReason.DEFAULT_TRANSFER : OutflowReason.REPAYMENT
        );
        if (p.assetType == LibVaipakam.AssetType.ERC20) {
            // The claim pays what reached the lender's vault.
            // #3760 — the money reached the lender side's vault now, so an
            // open advance on the position takes its part here; the row and
            // the reservation carry the holder's.
            LibLenderSide.setFinalAmount(s, loanId, arrived);
        }
        emit SettlementLegReleased(loanId, p.payer, arrived);
    }

    /**
     * @notice #3396 — move `payer`'s parked open-loan record on `loanId` out
     *         of their vault into the stored lender's vault, where it joins
     *         the held store for the lender position holder's claim, as a
     *         delivered payment would have. Permissionless: the destination
     *         is fixed and the call only completes a payment already made.
     *         Each record is released by its own call; the lender side's
     *         terminal claim waits until none is open. Reverts with the
     *         token's own error while it still refuses, leaving the record.
     * @return arrived What reached the lender side's vault.
     */
    function releaseParkedHeldLeg(uint256 loanId, address payer)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 arrived)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.ParkedLeg memory p = s.parkedHeldLeg[loanId][payer];
        if (p.payer == address(0)) revert NoParkedHeldLeg(loanId, payer);
        delete s.parkedHeldLeg[loanId][payer];
        --s.parkedHeldCount[loanId];
        LibEncumbrance.releaseParkedLeg(payer, p.asset, p.amount);
        // #4211 (S5) — the release draws the parked leg's lien (a payment the
        // guard already admitted when it was made), so the guard lets it
        // through; the move below consumes the credit or the step reverts.
        LibLienDraw.credit(payer, p.asset, p.amount);
        arrived = _moveToStoredLender(
            s, s.loans[loanId], loanId, payer, p.asset, LibVaipakam.AssetType.ERC20, 0, p.amount, OutflowReason.REPAYMENT
        );
        // The one booking pays any seller claim a sale opened while this
        // record was parked before the holder's part (Codex #4405 r1).
        _bookHeld(loanId, p.asset, arrived, p.interestGross, p.interestNet);
        emit HeldLegReleased(loanId, payer, arrived);
    }

    // ─── Reads ─────────────────────────────────────────────────────────

    /// @notice #3396 — `payer`'s parked open-loan record on `loanId` (a zero
    ///         `payer` means none), and how many such records the loan has.
    function getParkedHeldLeg(uint256 loanId, address payer)
        external
        view
        returns (LibVaipakam.ParkedLeg memory leg, uint256 openRecords)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return (s.parkedHeldLeg[loanId][payer], s.parkedHeldCount[loanId]);
    }

    /// @notice The leg parked for `loanId`'s lender side; a zero `payer`
    ///         means none.
    function getParkedLenderLeg(uint256 loanId) external view returns (LibVaipakam.ParkedLeg memory) {
        return LibVaipakam.storageSlot().parkedLenderLeg[loanId];
    }

    // ─── Internals ─────────────────────────────────────────────────────

    /// @dev #3396 — open seller claims first, through
    ///      {LenderSideFacet.paySellersFirstOpen}.
    function _paySellersFirst(uint256 loanId, address payer, address asset, uint256 gross, uint256 net)
        private
        returns (uint256 sellersGross, uint256 sellersNet)
    {
        return abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(LenderSideFacet.paySellersFirstOpen, (loanId, payer, asset, gross, net)),
                bytes4(0)
            ),
            (uint256, uint256)
        );
    }

    /// @dev #3396 — books an open-loan lender payment that reached the stored
    ///      lender's vault into the held store, as a delivered payment is:
    ///      through {LenderSideFacet.bookHeldArrival}, the held store's own
    ///      host (this facet moves legs; that one books what arrived).
    function _bookHeld(uint256 loanId, address asset, uint256 amount, uint256 gross, uint256 net) private {
        LibFacet.crossFacetCall(
            abi.encodeCall(LenderSideFacet.bookHeldArrival, (loanId, asset, amount, gross, net)),
            bytes4(0)
        );
    }

    /// @dev #4399 — a collateral lien release through its one host,
    ///      `CollateralLienFacet.releaseCollateralLien`, rather than inlined:
    ///      the release carries the pledged-total record behind it, and this
    ///      facet has no EIP-170 room for that.
    function _releaseCollateralLien(uint256 loanId) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(CollateralLienFacet.releaseCollateralLien.selector, loanId), bytes4(0)
        );
    }

    function _onlySelf() private view {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
    }

    /// @dev Writes the loan's ONE parked lender-leg row. Invariant: a lender
    ///      leg is parked only by a step that ends the loan (a repayment, the
    ///      forced sale's terminal booking, the in-kind default) or by the
    ///      dated fallback finish (#3865), so a loan that stays open never
    ///      carries a row and each such step's park is the first. A later
    ///      change that parks on a loan that stays open must first make this
    ///      ledger hold a row per asset: otherwise the dated finish (which
    ///      refuses by name, `FallbackLenderLegParked`) and the lender's claim
    ///      are stopped by it.
    function _park(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address payer,
        address asset,
        LibVaipakam.AssetType assetType,
        uint256 tokenId,
        uint256 amount,
        bool collateralLien,
        bool inKind
    ) private {
        if (s.parkedLenderLeg[loanId].payer != address(0)) revert SettlementLegAlreadyParked(loanId);
        s.parkedLenderLeg[loanId] = LibVaipakam.ParkedLeg({
            payer: payer,
            asset: asset,
            assetType: assetType,
            collateralLien: collateralLien,
            tokenId: tokenId,
            amount: amount,
            interestGross: 0,
            interestNet: 0,
            purpose: LibVaipakam.LegPurpose.None,
            principalPart: 0,
            inKind: inKind
        });
        emit SettlementLegParked(loanId, payer, asset, assetType, tokenId, amount);
    }

    /// @dev #3396 — writes (or adds to) `payer`'s open-loan record on
    ///      `loanId`: a payment the token refused, already in `payer`'s vault
    ///      under the parked-leg lien. One record per payer, so a later
    ///      payment by someone else never meets this one; a second asset for
    ///      the same payer is refused (a loan's lender payments are in one
    ///      asset).
    function _parkHeld(
        LibVaipakam.Storage storage s,
        LibVaipakam.LegTerms calldata t,
        address payer,
        uint256 amount,
        uint256 gross,
        uint256 net
    ) private {
        uint256 loanId = t.loanId;
        address asset = t.asset;
        LibVaipakam.ParkedLeg storage p = s.parkedHeldLeg[loanId][payer];
        if (p.payer == address(0)) {
            p.payer = payer;
            p.asset = asset;
            p.purpose = t.purpose;
            ++s.parkedHeldCount[loanId];
        } else if (p.asset != asset || p.purpose != t.purpose) {
            // #3268 — one record carries one asset and one purpose, so it
            // maps to one held record in the payer's vault.
            revert SettlementLegAlreadyParked(loanId);
        }
        p.amount += amount;
        p.principalPart += _principalIn(t, amount);
        p.interestGross += gross;
        p.interestNet += net;
        emit HeldLegParked(loanId, payer, asset, amount, p.amount);
    }

    /// @dev #3268 — the loan's terminal record for a payment leg, with the
    ///      leg's purpose and the principal in what was parked.
    function _parkTerminal(
        LibVaipakam.Storage storage s,
        LibVaipakam.LegTerms calldata t,
        address payer,
        uint256 amount
    ) private {
        _park(s, t.loanId, payer, t.asset, LibVaipakam.AssetType.ERC20, 0, amount, false, false);
        LibVaipakam.ParkedLeg storage p = s.parkedLenderLeg[t.loanId];
        p.purpose = t.purpose;
        p.principalPart = _principalIn(t, amount);
    }

    /// @dev #3268 — the principal in `amount` of the leg: the whole stated
    ///      part, or all of `amount` when less arrived than the part (a
    ///      measured arrival below it). Principal is paid first.
    function _principalIn(LibVaipakam.LegTerms calldata t, uint256 amount) private pure returns (uint256) {
        return amount < t.principalPart ? amount : t.principalPart;
    }

    /// @dev #3268 — the leg's terms must name the loan's lender token, a
    ///      purpose, and a principal part within the amount.
    function _checked(LibVaipakam.Storage storage s, LibVaipakam.LegTerms calldata t)
        private
        view
        returns (LibVaipakam.Loan storage loan)
    {
        loan = s.loans[t.loanId];
        uint256 token = loan.lenderTokenId;
        if (t.positionTokenId != token || t.purpose == LibVaipakam.LegPurpose.None || t.principalPart > t.amount) {
            revert LegTermsRefused(t.loanId, t.positionTokenId, token, t.amount, t.principalPart);
        }
    }

    /// @dev #3268 — the one event every lender leg emits (see {LenderLegPaid}).
    function _paid(LibVaipakam.LegTerms calldata t, address payer, uint256 amount, bool parked) private {
        emit LenderLegPaid(
            t.loanId, t.positionTokenId, payer, t.purpose, t.asset, amount, _principalIn(t, amount), parked
        );
    }

    /// @dev #3396 — a lender leg the Diamond holds, refused by the token on
    ///      its way to the stored lender's vault, deposited instead into
    ///      `owner`'s vault (where the money came from: the stored borrower
    ///      for a sale of their collateral or a payoff of their loan) under
    ///      the parked-leg lien. The
    ///      Diamond must hold the whole leg; otherwise the failure is not the
    ///      token's refusal of the move, and it surfaces as it always did.
    /// @return credited What reached `owner`'s vault.
    function _parkFromDiamond(
        LibVaipakam.Storage storage s,
        address owner,
        uint256 loanId,
        address asset,
        uint256 amount,
        bytes memory ret
    ) private returns (uint256 credited) {
        if (IERC20(asset).balanceOf(address(this)) < amount) {
            LibRevert.bubbleOnFailureTyped(false, ret, VaultDepositFailed.selector);
        }
        credited = LibSanctionedLock.depositLocked(s, owner, loanId, asset, amount);
        LibEncumbrance.encumberParkedLeg(owner, asset, credited);
    }

    /// @dev #4211 — a rental's return (at term, or early) is servicing, not a
    ///      holder step: it pays only the rent owed then and leaves the rest of
    ///      the prepayment in the vault, so its lender leg never waits and a
    ///      lock never refuses it. The lien-draw credit covers exactly this
    ///      leg, and whatever of it the move did not use (a refused delivery
    ///      that parks, or a payer the guard does not judge) is taken back
    ///      before returning, so no credit outlives the leg it was for.
    function _rentalReturnOrPark(LibVaipakam.Storage storage s, LibVaipakam.LegTerms calldata t, address payer)
        private
        returns (bool parked)
    {
        uint256 before = LibLienDraw.available(payer, t.asset);
        LibLienDraw.credit(payer, t.asset, t.amount);
        (parked, ) = _fromVaultOrPark(s, t, payer, false, OutflowReason.REPAYMENT, true);
        uint256 left = LibLienDraw.available(payer, t.asset);
        if (left > before) LibLienDraw.consume(payer, t.asset, left - before);
    }

    /// @dev #3396 — a lender leg from `fromUser`'s own vault into the stored
    ///      lender's vault under `fromUser`'s move-out exemption, or, refused,
    ///      left in that vault under the parked-leg lien: `held` for the
    ///      open-loan record, else the loan's terminal record. `exact` refuses
    ///      a delivery that lands short (a servicing step or a return); a
    ///      forced close-out books what arrived instead.
    /// @return parked  Whether the leg was parked.
    /// @return arrived What reached the lender's vault, or `t.amount` when
    ///                 it waits in `fromUser`'s.
    function _fromVaultOrPark(
        LibVaipakam.Storage storage s,
        LibVaipakam.LegTerms calldata t,
        address fromUser,
        bool held,
        uint8 reason,
        bool exact
    ) private returns (bool parked, uint256 arrived) {
        address asset = t.asset;
        uint256 amount = t.amount;
        (bool ok, bytes memory ret) =
            LibLegAttempt.attempt(abi.encodeCall(this.vaultLegToStoredLenderOut, (t.loanId, fromUser, asset, amount, reason)));
        arrived = ok ? abi.decode(ret, (uint256)) : amount;
        if (exact) LibDelivery.requireFull(asset, amount, arrived);
        _paid(t, fromUser, arrived, !ok);
        if (ok) return (false, arrived);
        LibLegAttempt.requireTokenRefusedInVault(fromUser, asset, amount, ret, VaultDepositFailed.selector);
        LibEncumbrance.encumberParkedLeg(fromUser, asset, amount);
        if (held) _parkHeld(s, t, fromUser, amount, 0, 0);
        else _parkTerminal(s, t, fromUser, amount);
        return (true, amount);
    }

    /// @dev Whether `vault` holds the loan's whole collateral.
    function _vaultHolds(address vault, LibVaipakam.Loan storage loan) private view returns (bool) {
        if (vault == address(0)) return false;
        if (LibLoanCollateral.assetType(loan) == LibVaipakam.AssetType.ERC20) {
            return IERC20(LibLoanCollateral.asset(loan)).balanceOf(vault) >= LibLoanCollateral.amount(loan);
        }
        if (LibLoanCollateral.assetType(loan) == LibVaipakam.AssetType.ERC721) {
            try IERC721(LibLoanCollateral.asset(loan)).ownerOf(LibLoanCollateral.tokenId(loan)) returns (address o) {
                return o == vault;
            } catch {
                return false;
            }
        }
        return IERC1155(LibLoanCollateral.asset(loan)).balanceOf(vault, LibLoanCollateral.tokenId(loan)) >= LibLoanCollateral.quantity(loan);
    }

    /// @dev Returns what arrived (ERC-20), else `amount`.
    /// @dev Move `amount` of a leg from `from`'s vault into the vault of the
    ///      loan's stored lender (the `ClaimCustody` class, where a settlement
    ///      parks the lender side's share until its claim pays the holder).
    ///      Resolves the lender's vault behind the receive-side exemption and
    ///      the payer's behind the move-out exemption (#821), so a flagged
    ///      party never blocks the move.
    function _moveToStoredLender(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        uint256 loanId,
        address from,
        address asset,
        LibVaipakam.AssetType assetType,
        uint256 tokenId,
        uint256 amount,
        uint8 reason
    ) private returns (uint256 arrived) {
        arrived = amount;
        LibSanctionedLock.getOrCreateVaultLocked(s, loan.lender, loanId, asset, amount);
        LibSanctionedLock.beginMoveOut(s, from);
        if (assetType == LibVaipakam.AssetType.ERC20) {
            arrived = LibVaultOutflow.toClaimCustody(
                from, LibVaultOutflow.ERC20, asset, 0, amount, loanId, loan.lenderTokenId, reason
            );
        } else if (assetType == LibVaipakam.AssetType.ERC721) {
            LibVaultOutflow.toClaimCustody(
                from, LibVaultOutflow.ERC721, asset, tokenId, 1, loanId, loan.lenderTokenId, reason
            );
        } else {
            LibVaultOutflow.toClaimCustody(
                from, LibVaultOutflow.ERC1155, asset, tokenId, amount, loanId, loan.lenderTokenId, reason
            );
        }
        LibSanctionedLock.endMoveOut(s);
    }
}
