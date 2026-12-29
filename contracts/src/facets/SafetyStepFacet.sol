// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibFacet} from "../libraries/LibFacet.sol";
import {LibLiveOrder} from "../libraries/LibLiveOrder.sol";
import {LibHolderStepGuard} from "../libraries/LibHolderStepGuard.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibOwnSpend} from "../libraries/LibOwnSpend.sol";
import {LibPausable} from "../libraries/LibPausable.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibReentrancyGuard, DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibRepayWindow} from "../libraries/LibRepayWindow.sol";
import {LibRepaymentPayer} from "../libraries/LibRepaymentPayer.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {LibSafetyStep} from "../libraries/LibSafetyStep.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {AddCollateralFacet} from "./AddCollateralFacet.sol";
import {ClaimFacet} from "./ClaimFacet.sol";
import {RepayFacet} from "./RepayFacet.sol";
import {RepayPeriodicFacet} from "./RepayPeriodicFacet.sol";
import {VaultPayoutFacet} from "./VaultPayoutFacet.sol";
import {VaultRepayFacet} from "./VaultRepayFacet.sol";

/**
 * @title  SafetyStepFacet
 * @author Vaipakam Developer Team
 * @notice Signed safety steps (#4201, #4973): a position's holder signs a
 *         repayment, a collateral top-up or a claim, and anyone may send it
 *         and pay the network fee. The money always comes from, or goes to,
 *         the signer's side's own vault; the sender chooses nothing but the
 *         moment, is paid nothing, and is named in one event. An account's
 *         signer signs a co-signature or a cancel of a waiting payout the
 *         same way.
 * @dev    A signed step is the signer's own step, whoever sends it: after it
 *         every record reads as if the signer had sent the ordinary step.
 *         This facet only checks the message; the step is the ordinary one,
 *         reached through one self-only entry per step
 *         (`VaultRepayFacet.repayFromVaultFor`,
 *         `AddCollateralFacet.addCollateralFromVaultFor`,
 *         `ClaimFacet.runSignedClaim`, `VaultPayoutFacet.cosignPayoutFor` and
 *         `cancelPayoutFor`), which makes every check of the open
 *         entries on the signer.
 *
 *         Each run checks, in order: the deadline, the nonce (marked used at
 *         once), the signature, that the signer may act on the position now,
 *         and the asset. The rest is the ordinary step's.
 *
 *         {runSafetyRepay} holds no reentrancy guard, as the vault-paid
 *         repayment holds none: the repayment takes it itself. The nonce is
 *         used up before the step, and the signature check is a static call.
 *         The others hold the guard and name the signer as the party the
 *         step acts for ({LibReentrancyGuard.actFor}).
 *
 *         REFRESH TOGETHER with VaultRepayFacet, AddCollateralFacet,
 *         ClaimFacet and VaultPayoutFacet: a step here without its self-only entry there reverts
 *         `FunctionDoesNotExist`.
 */
contract SafetyStepFacet is DiamondReentrancyGuard {
    /// @notice The steps, as {SafetyStepRun} and {SafetyPayoutStepRun} name
    ///         them.
    uint8 private constant REPAY = 0;
    uint8 private constant ADD_COLLATERAL = 1;
    uint8 private constant CLAIM = 2;
    uint8 private constant COSIGN_PAYOUT = 3;
    uint8 private constant CANCEL_PAYOUT = 4;

    /// @notice What a signed step would meet if it ran now.
    /// @param refusal The error it would raise, ABI-encoded; empty when none
    ///                is known.
    /// @param opensAt When the refusal lifts by itself, or 0 when it needs a
    ///                decision or never lifts.
    /// @param total   For a repayment, what it would take from the vault in
    ///                all, once that is known; else 0.
    struct SafetyPreview {
        bytes refusal;
        uint256 opensAt;
        uint256 total;
    }

    /// @notice A signed step ran. The step's own events state what it moved.
    /// @param signer    Whose step it was.
    /// @param loanId    The loan.
    /// @param kind      0 a repayment, 1 a top-up, 2 a claim.
    /// @param nonce     The message's nonce, now used.
    /// @param submitter Who sent it and paid the network fee.
    /// @custom:event-category informational/settlement
    event SafetyStepRun(
        address indexed signer, uint256 indexed loanId, uint8 kind, uint256 nonce, address submitter
    );
    /// @notice A signed co-signature or cancel of a waiting payout ran. The
    ///         payout's own event states what it changed.
    /// @param signer    Whose step it was.
    /// @param account   Whose payout it is.
    /// @param payoutId  The payout.
    /// @param kind      3 a co-signature, 4 a cancel.
    /// @param nonce     The message's nonce, now used.
    /// @param submitter Who sent it and paid the network fee.
    /// @custom:event-category informational/settlement
    event SafetyPayoutStepRun(
        address indexed signer,
        address indexed account,
        uint256 indexed payoutId,
        uint8 kind,
        uint256 nonce,
        address submitter
    );
    /// @notice `signer` used up `nonce` without running anything.
    /// @custom:event-category informational/settlement
    event SafetyStepNonceCancelled(address indexed signer, uint256 nonce);

    /// @notice The message's last second has passed.
    error SafetyStepExpired(uint256 deadline, uint256 nowTime);
    /// @notice The message ran already, or its signer cancelled its nonce.
    error SafetyStepNonceUsed(address signer, uint256 nonce);
    /// @notice The signature is not `signer`'s for this message.
    error SafetyStepBadSignature(address signer);
    /// @notice `signer` may not act on that side of the loan: it does not hold
    ///         the position (for a claim, it does not manage its holder).
    error SafetyStepNotHolder(address signer, uint256 loanId, uint8 side);
    /// @notice The message names another asset than the loan's own.
    error SafetyStepAssetMismatch(address expected, address signed);
    /// @notice The position has moved since the message was signed.
    error SafetyStepPositionMoved(uint256 signedCount, uint256 countNow);

    /// @notice The waiting payout is not the one the message states; these are
    ///         its own figures.
    error SafetyStepPayoutDiffers(
        uint256 payoutId, address account, uint8 kind, address asset, uint256 tokenId, address recipient
    );
    /// @notice More of the payout still waits than the message approves.
    error SafetyStepPayoutAboveMost(uint256 payoutId, uint256 waiting, uint256 most);

    // ─── The steps ──────────────────────────────────────────────────

    /// @notice Repay a loan, in full or in part, from the signer's own vault
    ///         balance, as `m` asks.
    /// @dev    Open during a pause, as the ordinary repayment is.
    /// @custom:preview previewSafetyRepay
    function runSafetyRepay(LibSafetyStep.SafetyRepay calldata m, bytes calldata signature) external {
        _use(m.signer, m.nonce, m.deadline, LibSafetyStep.digest(m), signature);
        LibRevert.bubble(_repaySide(m));
        LibFacet.crossFacetCall(
            abi.encodeCall(VaultRepayFacet.repayFromVaultFor, (m.loanId, m.signer, m.principalAmount, m.maxTotal)),
            bytes4(0)
        );
        emit SafetyStepRun(m.signer, m.loanId, REPAY, m.nonce, msg.sender);
    }

    /// @notice Add collateral to a loan from the signer's own vault balance,
    ///         as `m` asks.
    /// @dev    Open during a pause, as the ordinary top-up is.
    /// @custom:preview previewSafetyAddCollateral
    function runSafetyAddCollateral(LibSafetyStep.SafetyAddCollateral calldata m, bytes calldata signature)
        external
        nonReentrant
    {
        _use(m.signer, m.nonce, m.deadline, LibSafetyStep.digest(m), signature);
        LibRevert.bubble(_topUpSide(m));
        LibReentrancyGuard.actFor(m.signer);
        LibFacet.crossFacetCall(
            abi.encodeCall(AddCollateralFacet.addCollateralFromVaultFor, (m.signer, m.loanId, m.asset, m.amount)),
            bytes4(0)
        );
        emit SafetyStepRun(m.signer, m.loanId, ADD_COLLATERAL, m.nonce, msg.sender);
    }

    /// @notice Collect a repaid loan's side into its holder's vault, as `m`
    ///         asks. Only while collections run by others are switched on
    ///         (`ClaimFacet.claimRunEnabled`).
    /// @custom:preview previewSafetyClaim
    function runSafetyClaim(LibSafetyStep.SafetyClaim calldata m, bytes calldata signature) external nonReentrant {
        _use(m.signer, m.nonce, m.deadline, LibSafetyStep.digest(m), signature);
        (bytes memory refusal, address holder) = _claimSide(m);
        LibRevert.bubble(refusal);
        LibReentrancyGuard.actFor(m.signer);
        LibFacet.crossFacetCall(
            abi.encodeCall(
                ClaimFacet.runSignedClaim, (m.loanId, m.side == LibSafetyStep.BORROWER_SIDE, holder, msg.sender)
            ),
            bytes4(0)
        );
        emit SafetyStepRun(m.signer, m.loanId, CLAIM, m.nonce, msg.sender);
    }

    /// @notice Co-sign a waiting payout as `m` states it. Refused when the
    ///         payout is another than the message's, or more of it waits.
    /// @dev    The sender is not screened: it picks nothing and gets nothing
    ///         (PLT-063). The signer is, as on its own co-signature.
    function runSafetyCosignPayout(LibSafetyStep.SafetyCosignPayout calldata m, bytes calldata signature)
        external
        nonReentrant
    {
        _use(m.signer, m.nonce, m.deadline, LibSafetyStep.digest(m), signature);
        LibVaipakam.PendingPayout storage p = LibVaipakam.storageSlot().pendingPayouts[m.payoutId];
        if (
            p.user != m.account || p.kind != m.kind || p.asset != m.asset || p.tokenId != m.tokenId
                || p.recipient != m.recipient
        ) revert SafetyStepPayoutDiffers(m.payoutId, p.user, p.kind, p.asset, p.tokenId, p.recipient);
        if (p.amount > m.maxAmount) revert SafetyStepPayoutAboveMost(m.payoutId, p.amount, m.maxAmount);
        LibReentrancyGuard.actFor(m.signer);
        LibFacet.crossFacetCall(
            abi.encodeCall(VaultPayoutFacet.cosignPayoutFor, (m.payoutId, m.signer)), bytes4(0)
        );
        emit SafetyPayoutStepRun(m.signer, m.account, m.payoutId, COSIGN_PAYOUT, m.nonce, msg.sender);
    }

    /// @notice Cancel a waiting payout, as `m` asks; the asset stays in the
    ///         vault. Works during a pause, as the signer's own cancel does.
    function runSafetyCancelPayout(LibSafetyStep.SafetyCancelPayout calldata m, bytes calldata signature)
        external
        nonReentrant
    {
        _use(m.signer, m.nonce, m.deadline, LibSafetyStep.digest(m), signature);
        LibVaipakam.PendingPayout storage p = LibVaipakam.storageSlot().pendingPayouts[m.payoutId];
        if (p.user != m.account) {
            revert SafetyStepPayoutDiffers(m.payoutId, p.user, p.kind, p.asset, p.tokenId, p.recipient);
        }
        LibReentrancyGuard.actFor(m.signer);
        LibFacet.crossFacetCall(
            abi.encodeCall(VaultPayoutFacet.cancelPayoutFor, (m.payoutId, m.signer)), bytes4(0)
        );
        emit SafetyPayoutStepRun(m.signer, m.account, m.payoutId, CANCEL_PAYOUT, m.nonce, msg.sender);
    }

    /// @notice Use up one of the caller's own nonces without running anything,
    ///         so a message signed with it can never run.
    function cancelSafetyStepNonce(uint256 nonce) external {
        _useNonce(msg.sender, nonce);
        emit SafetyStepNonceCancelled(msg.sender, nonce);
    }

    // ─── Reads ────────────────────────────────────────────────────────────

    /// @notice Whether `signer`'s `nonce` was used or cancelled.
    function isSafetyStepNonceUsed(address signer, uint256 nonce) external view returns (bool) {
        return LibVaipakam.storageSlot().safetyStepNonceUsed[signer][nonce];
    }

    /// @notice The typed-message domain of this network and Diamond.
    function safetyStepDomainSeparator() external view returns (bytes32) {
        return LibSafetyStep.domainSeparator();
    }

    /// @notice The digest a wallet signs for a repayment.
    function hashSafetyRepay(LibSafetyStep.SafetyRepay calldata m) external view returns (bytes32) {
        return LibSafetyStep.digest(m);
    }

    /// @notice The digest a wallet signs for a top-up.
    function hashSafetyAddCollateral(LibSafetyStep.SafetyAddCollateral calldata m) external view returns (bytes32) {
        return LibSafetyStep.digest(m);
    }

    /// @notice The digest a wallet signs for a claim.
    function hashSafetyClaim(LibSafetyStep.SafetyClaim calldata m) external view returns (bytes32) {
        return LibSafetyStep.digest(m);
    }

    /// @notice The digest a wallet signs for a co-signature of a payout.
    function hashSafetyCosignPayout(LibSafetyStep.SafetyCosignPayout calldata m) external view returns (bytes32) {
        return LibSafetyStep.digest(m);
    }

    /// @notice The digest a wallet signs for a cancel of a payout.
    function hashSafetyCancelPayout(LibSafetyStep.SafetyCancelPayout calldata m) external view returns (bytes32) {
        return LibSafetyStep.digest(m);
    }

    /// @notice What the repayment `m` would meet now, without a signature.
    /// @dev    Covers the message, the position, the lock and the wait of a
    ///         newly held position, the ordinary repayment's own refusals, the
    ///         ceiling and the signer's balance. Not covered: a token that
    ///         refuses the transfer. Simulate the run before sending it.
    function previewSafetyRepay(LibSafetyStep.SafetyRepay calldata m) external view returns (SafetyPreview memory p) {
        p.refusal = _messageRefusal(m.signer, m.nonce, m.deadline);
        if (p.refusal.length == 0) p.refusal = _repaySide(m);
        if (p.refusal.length != 0) return p;
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[m.loanId];
        if (loan.assetType != LibVaipakam.AssetType.ERC20) {
            p.refusal = abi.encodeWithSelector(VaultRepayFacet.VaultRepayNeedsErc20Loan.selector, m.loanId);
            return p;
        }
        if (loan.borrower != m.signer) {
            p.refusal =
                abi.encodeWithSelector(IVaipakamErrors.CollateralNotInCallersVault.selector, m.loanId, loan.borrower);
            return p;
        }
        if (m.principalAmount == 0) {
            if (LibLiveOrder.stops(m.loanId, LibLiveOrder.OrderEnd.RepaidInFull, m.signer)) {
                p.refusal = abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, m.loanId);
                return p;
            }
            p.total = RepayFacet(address(this)).calculateRepaymentAmount(m.loanId);
            if (p.total == 0) {
                p.refusal = abi.encodeWithSelector(IVaipakamErrors.InvalidLoanStatus.selector);
                return p;
            }
            if (loan.status == LibVaipakam.LoanStatus.Active && LibRepayWindow.closedInFull(loan)) {
                p.refusal = abi.encodeWithSelector(RepayFacet.RepaymentPastGracePeriod.selector);
                return p;
            }
        } else {
            RepayPeriodicFacet.PartialRepayPreview memory part =
                RepayPeriodicFacet(address(this)).previewPartialRepay(m.loanId, m.principalAmount, m.signer);
            p.refusal = part.refusal;
            p.total = part.payerTotal;
            if (p.refusal.length != 0) return p;
        }
        if (p.total > m.maxTotal) {
            p.refusal =
                abi.encodeWithSelector(LibRepaymentPayer.SafetyStepAboveCeiling.selector, p.total, m.maxTotal);
            return p;
        }
        p.refusal = _shortOf(m.signer, loan.principalAsset, p.total);
        if (p.refusal.length != 0) return p;
        p.refusal = LibHolderStepGuard.refusal(m.loanId, m.signer, m.signer);
        if (bytes4(p.refusal) == IVaipakamErrors.BorrowerSideNewlyHeld.selector) {
            p.opensAt = LibHolderStepGuard.opensAt(m.loanId, m.signer);
        }
    }

    /// @notice What the top-up `m` would meet now, without a signature.
    /// @dev    Covers the message, the position, the asset, the loan's status,
    ///         a live order, the screen, the lock and the signer's balance.
    ///         Not covered: whether collateral that still rests in an earlier
    ///         holder's vault can move to the signer's first, which only the
    ///         run answers.
    function previewSafetyAddCollateral(LibSafetyStep.SafetyAddCollateral calldata m)
        external
        view
        returns (SafetyPreview memory p)
    {
        p.refusal = _messageRefusal(m.signer, m.nonce, m.deadline);
        if (p.refusal.length == 0) p.refusal = _topUpSide(m);
        if (p.refusal.length != 0) return p;
        LibVaipakam.LoanStatus status = LibVaipakam.storageSlot().loans[m.loanId].status;
        bool basket = LibLoanCollateral.isBasket(LibVaipakam.storageSlot().loans[m.loanId]);
        if (LibLiveOrder.stops(m.loanId, LibLiveOrder.OrderEnd.CollateralAdded, m.signer)) {
            p.refusal = abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, m.loanId);
        } else if (LibVaipakam.isSanctionedAddress(m.signer)) {
            p.refusal = abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, m.signer);
        } else if (
            status != LibVaipakam.LoanStatus.Active && (basket || status != LibVaipakam.LoanStatus.FallbackPending)
        ) {
            p.refusal = abi.encodeWithSelector(IVaipakamErrors.LoanNotActive.selector);
        } else if (m.amount == 0) {
            p.refusal = abi.encodeWithSelector(IVaipakamErrors.InvalidAmount.selector);
        } else if (LibProtectedAccount.positionExit(m.signer) == LibProtectedAccount.PositionExit.Held) {
            p.refusal = abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, m.signer);
        } else {
            p.refusal = _shortOf(m.signer, m.asset, m.amount);
        }
    }

    /// @notice What the claim `m`, sent by `submitter`, would meet now,
    ///         without a signature.
    /// @dev    Covers the message, the position and whether it moved, a pause,
    ///         the switch, the loan's status and the three screens. What the
    ///         claim pays is the ordinary claim's to answer.
    function previewSafetyClaim(LibSafetyStep.SafetyClaim calldata m, address submitter)
        external
        view
        returns (SafetyPreview memory p)
    {
        address holder;
        p.refusal = _messageRefusal(m.signer, m.nonce, m.deadline);
        if (p.refusal.length == 0) (p.refusal, holder) = _claimSide(m);
        if (p.refusal.length != 0) return p;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (LibPausable.paused()) {
            p.refusal = abi.encodeWithSelector(LibPausable.EnforcedPause.selector);
        } else if (
            !s.cfgClaimRunEnabled || s.loans[m.loanId].status != LibVaipakam.LoanStatus.Repaid
                || s.fallbackSnapshot[m.loanId].active
        ) {
            p.refusal = abi.encodeWithSelector(
                ClaimFacet.ClaimRunNotAllowed.selector, m.loanId, m.side == LibSafetyStep.BORROWER_SIDE
            );
        } else {
            address[3] memory screened = [submitter, holder, m.signer];
            for (uint256 i; i < 3; ++i) {
                if (LibVaipakam.isSanctionedAddress(screened[i])) {
                    p.refusal = abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, screened[i]);
                    return p;
                }
            }
            // A signed claim is somebody else's step: it makes no vault
            // (VLT-034). `getOrCreateUserVault` before it, in one transaction,
            // answers this.
            if (s.userVaipakamVaults[holder] == address(0)) {
                p.refusal = abi.encodeWithSelector(IVaipakamErrors.PayeeHasNoVault.selector, holder);
            }
        }
    }

    // ─── Internals ────────────────────────────────────────────────────────

    /// @dev The message's own checks, in their order; uses its nonce up.
    function _use(address signer, uint256 nonce, uint256 deadline, bytes32 digest, bytes calldata signature)
        private
    {
        if (block.timestamp > deadline) revert SafetyStepExpired(deadline, block.timestamp);
        _useNonce(signer, nonce);
        if (!LibSafetyStep.signed(signer, digest, signature)) revert SafetyStepBadSignature(signer);
    }

    function _useNonce(address signer, uint256 nonce) private {
        mapping(uint256 => bool) storage used = LibVaipakam.storageSlot().safetyStepNonceUsed[signer];
        if (used[nonce]) revert SafetyStepNonceUsed(signer, nonce);
        used[nonce] = true;
    }

    /// @dev {_use}'s refusals but the signature, for the previews.
    function _messageRefusal(address signer, uint256 nonce, uint256 deadline) private view returns (bytes memory) {
        if (block.timestamp > deadline) {
            return abi.encodeWithSelector(SafetyStepExpired.selector, deadline, block.timestamp);
        }
        if (LibVaipakam.storageSlot().safetyStepNonceUsed[signer][nonce]) {
            return abi.encodeWithSelector(SafetyStepNonceUsed.selector, signer, nonce);
        }
        return "";
    }

    /// @dev The signer holds the borrower position itself, and the asset is
    ///      the loan's own. One rule for the run and the preview.
    function _repaySide(LibSafetyStep.SafetyRepay calldata m) private view returns (bytes memory) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[m.loanId];
        bytes memory refusal = _borrowerSide(loan, m.signer, m.loanId);
        if (refusal.length != 0) return refusal;
        if (loan.principalAsset != m.asset) {
            return abi.encodeWithSelector(SafetyStepAssetMismatch.selector, loan.principalAsset, m.asset);
        }
        return "";
    }

    /// @dev As {_repaySide}, for the collateral. An asset outside a basket is
    ///      refused by the basket's own name for it.
    function _topUpSide(LibSafetyStep.SafetyAddCollateral calldata m) private view returns (bytes memory) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[m.loanId];
        bytes memory refusal = _borrowerSide(loan, m.signer, m.loanId);
        if (refusal.length != 0) return refusal;
        if (LibLoanCollateral.isBasket(loan)) {
            (bool found,) = LibLoanCollateral.legIndexOf(loan, m.asset);
            if (found) return "";
            return abi.encodeWithSelector(LibLoanCollateral.BasketLegNotFound.selector, m.loanId, m.asset);
        }
        address own = LibLoanCollateral.asset(loan);
        if (own != m.asset) return abi.encodeWithSelector(SafetyStepAssetMismatch.selector, own, m.asset);
        return "";
    }

    /// @dev A repayment and a top-up are the holder's own: an account that
    ///      was replaced signs neither, and its manager neither.
    function _borrowerSide(LibVaipakam.Loan storage loan, address signer, uint256 loanId)
        private
        view
        returns (bytes memory)
    {
        if (
            signer == address(0) || LibPositionNFT.holderOrZero(loan.borrowerTokenId) != signer
                || LibProtectedAccount.manager(signer) != signer
        ) return abi.encodeWithSelector(SafetyStepNotHolder.selector, signer, loanId, LibSafetyStep.BORROWER_SIDE);
        return "";
    }

    /// @dev The signer manages the position's holder now, and the position has
    ///      not moved since it signed.
    function _claimSide(LibSafetyStep.SafetyClaim calldata m)
        private
        view
        returns (bytes memory refusal, address holder)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[m.loanId];
        uint256 token = m.side == LibSafetyStep.BORROWER_SIDE ? loan.borrowerTokenId : loan.lenderTokenId;
        holder = LibPositionNFT.holderOrZero(token);
        if (
            m.side > LibSafetyStep.BORROWER_SIDE || holder == address(0)
                || LibProtectedAccount.manager(holder) != m.signer
        ) return (abi.encodeWithSelector(SafetyStepNotHolder.selector, m.signer, m.loanId, m.side), holder);
        uint256 moved = LibPositionNFT.transferCountOf(token);
        if (moved != m.transferCount) {
            refusal = abi.encodeWithSelector(SafetyStepPositionMoved.selector, m.transferCount, moved);
        }
    }

    /// @dev Empty when `owner` can pay `needed` of `asset` from its vault now.
    function _shortOf(address owner, address asset, uint256 needed) private view returns (bytes memory) {
        uint256 own = LibOwnSpend.available(owner, asset);
        if (own >= needed) return "";
        return abi.encodeWithSelector(LibOwnSpend.VaultOwnBalanceShort.selector, owner, asset, own, needed);
    }
}
