// src/facets/VaultRepayFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibOwnSpend} from "../libraries/LibOwnSpend.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibRepaymentPayer} from "../libraries/LibRepaymentPayer.sol";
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
        _requireErc20(loanId);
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
        _requireErc20(loanId);
        LibRepaymentPayer.bind(loanId, msg.sender, LibRepaymentPayer.FROM_VAULT);
        LibFacet.crossFacetCall(
            abi.encodeWithSignature("repayPartial(uint256,uint256)", loanId, partialAmount), bytes4(0)
        );
        LibRepaymentPayer.clear();
    }

    // ─── Leg hosts (self-calls from RepayFacet) ──────────────────────

    /// @notice A vault-paid full repayment's legs: the treasury share
    ///         through the fee host, then the lender's due (`t.amount`) into
    ///         the stored lender's vault, each out of `payer`'s own vault
    ///         balance. A leg the token refuses waits in `payer`'s vault under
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
        bool treasuryParked = false;
        if (treasuryShare != 0) {
            (, treasuryParked) = abi.decode(
                LibFacet.crossFacetCallReturn(
                    abi.encodeCall(
                        TreasuryParkFacet.treasuryShareOrPark, (FROM_VAULT, payer, asset, treasuryShare, basis)
                    ),
                    TreasuryTransferFailed.selector
                ),
                (uint256, bool)
            );
        }
        lenderParked = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(SettlementLegFacet.deliverLenderDueFromVaultOrPark, (t, payer)),
                VaultDepositFailed.selector
            ),
            (bool)
        );
        emit RepaymentPaidFromVault(t.loanId, payer, asset, amount, treasuryShare, true, treasuryParked, lenderParked);
    }

    /// @notice A vault-paid part repayment's legs: `t.amount` (the part of
    ///         principal plus the lender's share of the interest) held for
    ///         the lender position, open seller claims first, and the
    ///         treasury share, all out of `payer`'s own vault balance.
    /// @dev    Self-only: `RepayFacet.repayPartial` sizes the legs and books
    ///         the repayment. The lender side leaves the vault once, in full,
    ///         into the Diamond, and is held from there by the one open-loan
    ///         host (`SettlementLegFacet.holdLenderResidentOrPark`), which
    ///         parks it back in `payer`'s vault under a lien for the lender
    ///         side when the token refuses the lender's vault; all of it must
    ///         be accounted for, since the loan is credited with the whole
    ///         part. The treasury share goes through the fee host from the
    ///         vault, parked there when the treasury refuses it, as after a
    ///         wallet part repayment.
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
        LibVaultOutflow.toDiamondExact(payer, asset, lenderAmount, t.loanId, OutflowReason.REPAYMENT);
        uint256 delivered = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(SettlementLegFacet.holdLenderResidentOrPark, (t, payer, interestGross, interestNet)),
                bytes4(0)
            ),
            (uint256)
        );
        if (delivered != lenderAmount) revert TokenDeliveryShort(asset, lenderAmount, delivered);
        LibFacet.treasuryShareOrPark(FROM_VAULT, payer, asset, treasuryShare, basis);
        emit RepaymentPaidFromVault(t.loanId, payer, asset, amount, treasuryShare, false, false, false);
    }

    // ─── Internals ───────────────────────────────────────────────────

    /// @dev Source code of {TreasuryParkFacet.treasuryShareOrPark} for a
    ///      share drawn from a vault.
    uint8 private constant FROM_VAULT = 1;

    function _requireErc20(uint256 loanId) private view {
        if (LibVaipakam.storageSlot().loans[loanId].assetType != LibVaipakam.AssetType.ERC20) {
            revert VaultRepayNeedsErc20Loan(loanId);
        }
    }
}
