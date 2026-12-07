// src/facets/VaultRepayFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibOwnSpend} from "../libraries/LibOwnSpend.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibRepaymentPayer} from "../libraries/LibRepaymentPayer.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibHolderStepGuard} from "../libraries/LibHolderStepGuard.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {ITreasuryFeeHost} from "../interfaces/ITreasuryFeeHost.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";
import {TreasuryParkFacet} from "./TreasuryParkFacet.sol";

/**
 * @title VaultRepayFacet
 * @author Vaipakam Developer Team
 * @notice Repay a loan from the payer's own vault balance instead of their
 *         wallet (#4211): full repayment ({repayLoanFromVault}) and part
 *         repayment ({repayPartialFromVault}). No wallet transfer and no
 *         approval: the money is already in the payer's vault.
 * @dev    The repayment itself is the ordinary one. Each entry binds the
 *         caller and the vault source ({LibRepaymentPayer}) and self-calls
 *         `RepayFacet.repayLoan` / `repayPartial`, which run their one body
 *         (same amounts, splits, checks and events as a wallet repayment,
 *         the caller named as payer) and hand the legs back here to move:
 *         {payRepaymentFromVault} for a full repayment, {payPartialFromVault}
 *         for a part repayment.
 *
 *         What may pay is the payer's OWN balance only ({LibOwnSpend}: the
 *         part of the vault they could withdraw now), so a loan's collateral,
 *         a reserve, an offer's funds, a claim held for a position holder or a
 *         parked leg can never pay, liened or not; a protected account may
 *         spend only its Ready balance (#3344).
 *
 *         Who may pay from a vault ({_requireVaultPayer}): only the holder of
 *         the loan's borrower side, from the vault that holds the loan's
 *         collateral. Anyone else repays from a wallet.
 *
 *         When: every leg leaves the vault as a holder payment
 *         (`OutflowReason.HOLDER_PAYMENT`), so the vault outflow policy asks
 *         the one holder-step guard ({LibHolderStepGuard}) before anything
 *         moves: the repayment opens once the holder has held the borrower
 *         side for the withdrawal delay in force, and a locked account pays
 *         only from a wallet. The policy host's `holderStepBlocker` states
 *         when it opens.
 *
 *         ERC-20 loans only: a rental is settled from the renter's own
 *         prepayment, which is already in the vault.
 */
contract VaultRepayFacet is IVaipakamErrors {
    /// @notice A vault-paid repayment was asked for a loan that is not an
    ///         ERC-20 loan.
    error VaultRepayNeedsErc20Loan(uint256 loanId);

    /// @notice A repayment's legs were paid from `payer`'s own vault balance:
    ///         `amount` left it in `asset`, of which `treasuryShare` for the
    ///         treasury and the rest for the lender side. A parked leg is one
    ///         the token refused to deliver: it waits in `payer`'s vault under
    ///         a lien, as after a wallet repayment, and the settlement host's
    ///         `TreasuryShareParked` / `SettlementLegParked` name it. For a
    ///         part repayment both flags are false; the hosts' own events
    ///         name a leg parked there.
    /// @custom:event-category informational/settlement
    event RepaymentPaidFromVault(
        uint256 indexed loanId,
        address indexed payer,
        address asset,
        uint256 amount,
        uint256 treasuryShare,
        bool fullRepayment,
        bool treasuryParked,
        bool lenderParked
    );

    // ─── Entries ─────────────────────────────────────────────────────

    /// @notice Repay `loanId` in full from the caller's own vault balance of
    ///         the lending asset.
    /// @dev    The ordinary full repayment (`RepayFacet.repayLoan`) with the
    ///         caller as payer: every check and the amount it charges are
    ///         that repayment's, including the guard, the grace rule and the
    ///         fallback cure. Open during a pause as that repayment is.
    function repayLoanFromVault(uint256 loanId) external {
        _requireVaultPayer(loanId);
        LibRepaymentPayer.bind(loanId, msg.sender, LibRepaymentPayer.FROM_VAULT);
        LibFacet.crossFacetCall(abi.encodeWithSignature("repayLoan(uint256)", loanId), bytes4(0));
        LibRepaymentPayer.clear();
    }

    /// @notice Repay `partialAmount` of `loanId`'s principal, with the
    ///         interest the part repayment charges, from the caller's own
    ///         vault balance of the lending asset.
    /// @dev    The ordinary part repayment (`RepayFacet.repayPartial`) with
    ///         the caller as payer: every check and figure is that
    ///         repayment's, including the lender's consent to part
    ///         repayments and the minimum part.
    function repayPartialFromVault(uint256 loanId, uint256 partialAmount) external {
        _requireVaultPayer(loanId);
        LibRepaymentPayer.bind(loanId, msg.sender, LibRepaymentPayer.FROM_VAULT);
        LibFacet.crossFacetCall(
            abi.encodeWithSignature("repayPartial(uint256,uint256)", loanId, partialAmount), bytes4(0)
        );
        LibRepaymentPayer.clear();
    }

    // ─── Leg hosts (self-calls from RepayFacet) ──────────────────────

    /// @notice A vault-paid full repayment's legs, out of `payer`'s own vault
    ///         balance as one holder payment into the Diamond: the treasury
    ///         share through the fee host, then the lender's due (`t.amount`)
    ///         into the stored lender's vault. A leg the token refuses waits
    ///         in `payer`'s vault under
    ///         a lien, as after a wallet repayment, and the repayment still
    ///         completes.
    /// @dev    Self-only: `RepayFacet.repayLoan` sizes the legs and books the
    ///         repayment. The same two moves as the reserve-paid repayment
    ///         (`StandingInstructionFacet.payRepaymentFromReserve`); only the
    ///         source differs.
    /// @param  t The lender's due as a leg (#3268): the loan, its lender
    ///         token, the asset, the amount and the principal it repays.
    /// @return lenderParked Whether the lender's due was parked.
    function payRepaymentFromVault(
        LibVaipakam.LegTerms calldata t,
        address payer,
        uint256 treasuryShare,
        ITreasuryFeeHost.FeeBasis calldata basis
    ) external returns (bool lenderParked) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        address asset = t.asset;
        uint256 amount = treasuryShare + t.amount;
        LibOwnSpend.spend(payer, asset, amount);
        // One holder payment out of the vault (the guarded reason), whole,
        // into the Diamond; both legs then leave from there.
        LibVaultOutflow.toDiamondExact(payer, asset, amount, t.loanId, OutflowReason.HOLDER_PAYMENT);
        bool treasuryParked = false;
        if (treasuryShare != 0) {
            (, treasuryParked) = abi.decode(
                LibFacet.crossFacetCallReturn(
                    abi.encodeCall(
                        TreasuryParkFacet.treasuryShareOrPark, (FROM_DIAMOND, payer, asset, treasuryShare, basis)
                    ),
                    TreasuryTransferFailed.selector
                ),
                (uint256, bool)
            );
        }
        uint256 credited;
        (credited, lenderParked) = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(SettlementLegFacet.depositLenderShareOrPark, (t, payer)),
                VaultDepositFailed.selector
            ),
            (uint256, bool)
        );
        if (!lenderParked && credited != t.amount) revert TokenDeliveryShort(asset, t.amount, credited);
        emit RepaymentPaidFromVault(t.loanId, payer, asset, amount, treasuryShare, true, treasuryParked, lenderParked);
    }

    /// @notice A vault-paid part repayment's legs: `t.amount` (the part of
    ///         principal plus the lender's share of the interest) held for
    ///         the lender position, open seller claims first, and the
    ///         treasury share, all out of `payer`'s own vault balance.
    /// @dev    Self-only: `RepayFacet.repayPartial` sizes the legs and books
    ///         the repayment. The whole amount leaves the vault once, as one
    ///         holder payment, into the Diamond; the lender side is held from
    ///         there by the one open-loan
    ///         host (`SettlementLegFacet.holdLenderResidentOrPark`), which
    ///         parks it back in `payer`'s vault under a lien for the lender
    ///         side when the token refuses the lender's vault; all of it must
    ///         be accounted for, since the loan is credited with the whole
    ///         part. The treasury share goes through the fee host from the
    ///         Diamond, parked back in `payer`'s vault when the treasury
    ///         refuses it, as after a wallet part repayment.
    /// @param  t             The lender side's part as a leg (#3268).
    /// @param  interestGross The interest in `t.amount` before the treasury
    ///         share (seller claims are paid out of it first).
    /// @param  interestNet   The lender side's share of that interest.
    function payPartialFromVault(
        LibVaipakam.LegTerms calldata t,
        address payer,
        uint256 interestGross,
        uint256 interestNet,
        uint256 treasuryShare,
        ITreasuryFeeHost.FeeBasis calldata basis
    ) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        address asset = t.asset;
        uint256 lenderAmount = t.amount;
        uint256 amount = lenderAmount + treasuryShare;
        LibOwnSpend.spend(payer, asset, amount);
        LibVaultOutflow.toDiamondExact(payer, asset, amount, t.loanId, OutflowReason.HOLDER_PAYMENT);
        uint256 delivered = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(SettlementLegFacet.holdLenderResidentOrPark, (t, payer, interestGross, interestNet)),
                bytes4(0)
            ),
            (uint256)
        );
        if (delivered != lenderAmount) revert TokenDeliveryShort(asset, lenderAmount, delivered);
        LibFacet.treasuryShareOrPark(FROM_DIAMOND, payer, asset, treasuryShare, basis);
        emit RepaymentPaidFromVault(t.loanId, payer, asset, amount, treasuryShare, false, false, false);
    }

    // ─── Internals ───────────────────────────────────────────────────

    /// @dev Source code of {TreasuryParkFacet.treasuryShareOrPark} for a
    ///      share the Diamond holds (the holder payment moved it there).
    uint8 private constant FROM_DIAMOND = 2;

    /// @dev Who may repay `loanId` from a vault, in order: an ERC-20 loan;
    ///      the caller holds its borrower side; the loan's collateral sits in
    ///      the caller's own vault (the position was consolidated to them).
    ///      When it may (the newly-held wait and the lock) is the outflow
    ///      policy's one guard, asked as the legs leave the vault.
    function _requireVaultPayer(uint256 loanId) private view {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (loan.assetType != LibVaipakam.AssetType.ERC20) revert VaultRepayNeedsErc20Loan(loanId);
        if (LibPositionNFT.ownerOf(loan.borrowerTokenId) != msg.sender) revert NotNFTOwner();
        if (loan.borrower != msg.sender) revert CollateralNotInCallersVault(loanId, loan.borrower);
    }
}
