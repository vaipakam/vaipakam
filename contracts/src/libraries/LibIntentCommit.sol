// src/libraries/LibIntentCommit.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibHolderStepGuard} from "./LibHolderStepGuard.sol";
import {LibConsolidation} from "./LibConsolidation.sol";
import {VaipakamVaultImplementation} from "../VaipakamVaultImplementation.sol";
import {IOrderMixin} from "@1inch/limit-order-protocol/contracts/interfaces/IOrderMixin.sol";
import {Address} from "@1inch/solidity-utils/contracts/libraries/AddressLib.sol";
import {MakerTraits} from "@1inch/limit-order-protocol/contracts/libraries/MakerTraitsLib.sol";

/**
 * @title LibIntentCommit
 * @author Vaipakam Developer Team
 * @notice The ONE commit rule of the intent route's collateral sale orders
 *         (#3334): the order shape every such order must have, how an order
 *         is registered for a loan (the borrower vault as maker, the Diamond
 *         as receiver, the vault's signature, the loan's commit row, the
 *         order's kind) and how it is torn down. Two entries reach it: the
 *         repay-with-collateral commit (`SwapToRepayIntentFacet`) and the
 *         grace-period sale (`GraceSaleFacet`). The fill's pre-hook and
 *         post-hook and the settlement stay the intent route's own
 *         (`LibSwapToRepayIntentSettlement`): a grace-period sale is settled
 *         exactly as the repay-with-collateral order is.
 * @dev    Moved out of `SwapToRepayIntentFacet` unchanged in behaviour; the
 *         errors are re-declared byte-identical, so their selectors match the
 *         facet's.
 */
library LibIntentCommit {
    // ── 1inch LOP v4 makerTraits bits (MakerTraitsLib) ──────────────────
    uint256 private constant _NO_PARTIAL_FILLS_FLAG = 1 << 255;
    uint256 private constant _ALLOW_MULTIPLE_FILLS_FLAG = 1 << 254;
    uint256 private constant _PRE_INTERACTION_CALL_FLAG = 1 << 252;
    uint256 private constant _POST_INTERACTION_CALL_FLAG = 1 << 251;
    /// @dev Epoch-manager checking cannot combine with the bit-invalidator
    ///      path these no-partial orders use (Codex round-2 PR #420 P2).
    uint256 private constant _NEED_CHECK_EPOCH_MANAGER_FLAG = 1 << 250;
    uint256 private constant _HAS_EXTENSION_FLAG = 1 << 249;
    uint256 private constant _USE_PERMIT2_FLAG = 1 << 248;
    /// @dev Unwrapping WETH would send native ETH to the Diamond, which the
    ///      post-hook's ERC-20 measure does not see (Codex round-3 PR #420 P2).
    uint256 private constant _UNWRAP_WETH_FLAG = 1 << 247;
    uint256 private constant _EXPIRATION_OFFSET = 80;
    uint256 private constant _UINT40_MASK = (1 << 40) - 1;

    bytes32 internal constant FIELD_DEADLINE = keccak256("deadline");
    bytes32 private constant _FIELD_SALT_EXTENSION = keccak256("salt-extension-binding");
    bytes32 private constant _FIELD_EXTENSION_LAYOUT = keccak256("extension-layout");
    bytes32 private constant _FIELD_NONCE_REUSED = keccak256("makerTraits-nonce-reused");
    bytes32 private constant _REASON_HAS_EXTENSION = keccak256("hasExtension");
    bytes32 private constant _REASON_PRE_INTERACTION = keccak256("needPreInteractionCall");
    bytes32 private constant _REASON_POST_INTERACTION = keccak256("needPostInteractionCall");
    bytes32 private constant _REASON_PARTIAL_FILLS = keccak256("allowPartialFills");
    bytes32 private constant _REASON_MULTIPLE_FILLS = keccak256("allowMultipleFills");
    bytes32 private constant _REASON_USE_PERMIT2 = keccak256("usePermit2");
    bytes32 private constant _REASON_NEED_CHECK_EPOCH_MANAGER = keccak256("needCheckEpochManager");
    bytes32 private constant _REASON_UNWRAP_WETH = keccak256("unwrapWeth");
    bytes32 private constant _REASON_EXPIRATION_MISMATCH = keccak256("expiration-mismatch");

    /// @dev A field of the order does not match the rule (field hash names it).
    error IntentOrderFieldsMismatch(bytes32 fieldHash);
    /// @dev A makerTraits bit does not match the rule (reason hash names it).
    error IntentMakerTraitsMismatch(bytes32 reasonHash);
    /// @dev The vault's order protocol is not the pinned one.
    error IntentOrderProtocolMismatch(address pinned);
    /// @dev The order hash is already recorded for a loan or another kind.
    error IntentOrderHashAlreadyInUse(bytes32 orderHash);
    /// @dev The loan already has a live order.
    error IntentAlreadyCommitted(uint256 loanId);
    /// @dev A commit recorded under the old custody (fresh deploy only).
    error IntentCustodyNotVaultHeld(uint256 loanId);
    /// @dev The order's nonce bit is set: it was filled.
    error IntentAlreadyFilled();

    /// @dev What the caller hands to {register}: the order's borrower-picked
    ///      fields and the figures the caller decided.
    struct Order {
        uint256 salt;
        uint256 makerTraits;
        uint64 deadline;
        uint256 lot;
        uint256 takerAmount;
        bytes32 extensionHash;
    }

    /**
     * @notice The order shape every collateral sale order on the intent route
     *         must have: an extension, pre- and post-interaction calls, no
     *         partial or multiple fills, no Permit2, no epoch manager, no WETH
     *         unwrap, the expiration equal to `deadline`, the salt bound to
     *         the extension, and the extension equal to `canonical`.
     * @param  makerTraits The order's packed makerTraits.
     * @param  deadline    The order's end, already checked by the caller.
     * @param  salt        The order's salt.
     * @param  extension   The order's extension bytes.
     * @param  canonical   The extension the caller's route requires.
     * @return extensionHash `keccak256(extension)`.
     */
    function requireOrderShape(
        uint256 makerTraits,
        uint64 deadline,
        uint256 salt,
        bytes calldata extension,
        bytes memory canonical
    ) internal pure returns (bytes32 extensionHash) {
        uint256 mt = makerTraits;
        if ((mt & _HAS_EXTENSION_FLAG) == 0) revert IntentMakerTraitsMismatch(_REASON_HAS_EXTENSION);
        if ((mt & _PRE_INTERACTION_CALL_FLAG) == 0) revert IntentMakerTraitsMismatch(_REASON_PRE_INTERACTION);
        if ((mt & _POST_INTERACTION_CALL_FLAG) == 0) revert IntentMakerTraitsMismatch(_REASON_POST_INTERACTION);
        // `allowPartialFills()` is true when the NO_PARTIAL bit is clear.
        if ((mt & _NO_PARTIAL_FILLS_FLAG) == 0) revert IntentMakerTraitsMismatch(_REASON_PARTIAL_FILLS);
        if ((mt & _ALLOW_MULTIPLE_FILLS_FLAG) != 0) revert IntentMakerTraitsMismatch(_REASON_MULTIPLE_FILLS);
        if ((mt & _USE_PERMIT2_FLAG) != 0) revert IntentMakerTraitsMismatch(_REASON_USE_PERMIT2);
        if ((mt & _NEED_CHECK_EPOCH_MANAGER_FLAG) != 0) {
            revert IntentMakerTraitsMismatch(_REASON_NEED_CHECK_EPOCH_MANAGER);
        }
        if ((mt & _UNWRAP_WETH_FLAG) != 0) revert IntentMakerTraitsMismatch(_REASON_UNWRAP_WETH);
        // Without this the protocol could fill past the Vaipakam-side window.
        if (((mt >> _EXPIRATION_OFFSET) & _UINT40_MASK) != uint256(deadline)) {
            revert IntentMakerTraitsMismatch(_REASON_EXPIRATION_MISMATCH);
        }
        // LOP v4's extension binding: salt low 160 bits = keccak256(extension).
        extensionHash = keccak256(extension);
        if ((salt & ((1 << 160) - 1)) != uint256(uint160(uint256(extensionHash)))) {
            revert IntentOrderFieldsMismatch(_FIELD_SALT_EXTENSION);
        }
        // Byte-for-byte the route's own layout, so no fill calls a contract
        // other than the Diamond.
        if (extensionHash != keccak256(canonical)) revert IntentOrderFieldsMismatch(_FIELD_EXTENSION_LAYOUT);
    }

    /**
     * @notice Registers `o` as loan `loanId`'s one live order: refuses a loan
     *         that already has one, an order the holder chose while a holder
     *         step on the loan is not open (the wait or the lock its fill is
     *         held to, {LibHolderStepGuard}), and a nonce the maker already
     *         used, locks
     *         the borrower position for the order's life, has the borrower's
     *         vault (the maker) register the order with the pinned order
     *         protocol, and records the commit row, the order's kind and the
     *         extension bytes. Moves no tokens: the lot leaves the vault only
     *         inside its own fill.
     * @param  loanId      The loan.
     * @param  o           The order's fields (see {Order}).
     * @param  extension   The extension bytes (stored by hash, refcounted).
     * @param  committedBy Who posted it, kept on the row for the record.
     * @param  forced      Whether it is a forced close (a grace-period order by
     *                     anyone), which neither waits nor stops for a lock.
     * @return orderHash   The order's canonical hash.
     */
    function register(
        uint256 loanId,
        Order memory o,
        bytes calldata extension,
        address committedBy,
        bool forced
    ) internal returns (bytes32 orderHash) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (s.intentCommits[loanId].orderHash != bytes32(0)) revert IntentAlreadyCommitted(loanId);
        // The fill takes the lot from `loan.borrower`'s vault under the guard's
        // rule, so posting asks the same rule of the same vault.
        if (!forced) LibHolderStepGuard.enforce(loan, loan.borrower, address(0));
        // #3334 — no grace record outlives its commit: a new commit starts
        // with none (the grace facet writes its own after this returns).
        delete s.graceSaleOrders[loanId];
        address vault = s.userVaipakamVaults[loan.borrower];
        // Two live orders of one maker sharing a nonce share one bit-slot, and
        // the first fill would invalidate both: refused, per maker.
        {
            uint40 nonce = uint40((o.makerTraits >> 120) & _UINT40_MASK);
            if (s.intentNonceUsedByMaker[vault][nonce]) revert IntentMakerTraitsMismatch(_FIELD_NONCE_REUSED);
            s.intentNonceUsedByMaker[vault][nonce] = true;
        }
        // #2322 — the holder is fixed for the order's life; `_lock` refuses if
        // another flow already holds the position.
        LibPositionNFT.openRoute(loan.borrowerTokenId, LibPositionNFT.RouteReason.SwapToRepayIntent, true);
        // #3431 — the vault hashes its own order with the protocol fixed in
        // its code; the pinned protocol must be that one or no fill verifies.
        if (VaipakamVaultImplementation(vault).ORDER_PROTOCOL() != s.cfgFusionLimitOrderProtocol) {
            revert IntentOrderProtocolMismatch(s.cfgFusionLimitOrderProtocol);
        }
        orderHash = VaipakamVaultImplementation(vault).registerLimitOrder(
            IOrderMixin.Order({
                salt: o.salt,
                maker: Address.wrap(uint256(uint160(vault))),
                receiver: Address.wrap(uint256(uint160(address(this)))),
                makerAsset: Address.wrap(uint256(uint160(LibLoanCollateral.asset(loan)))),
                takerAsset: Address.wrap(uint256(uint160(loan.principalAsset))),
                makingAmount: o.lot,
                takingAmount: o.takerAmount,
                makerTraits: MakerTraits.wrap(o.makerTraits)
            })
        );
        if (s.orderHashToLoanId[orderHash] != 0) revert IntentOrderHashAlreadyInUse(orderHash);
        // A collision with a live buyback hash would mis-route its callbacks.
        if (s.orderHashKind[orderHash] != bytes32(0)) revert IntentOrderHashAlreadyInUse(orderHash);
        s.intentCommits[loanId] = LibVaipakam.SwapToRepayIntentCommit({
            orderHash: orderHash,
            deadline: o.deadline,
            makerAmount: o.lot,
            takerAmount: o.takerAmount,
            salt: o.salt,
            makerTraits: o.makerTraits,
            extensionHash: o.extensionHash,
            custodialCollateral: 0, // #1566 slice 3: vault-held
            committedByForRecord: committedBy,
            lopAtCommit: s.cfgFusionLimitOrderProtocol
        });
        s.orderHashToLoanId[orderHash] = loanId;
        s.orderHashKind[orderHash] = LibVaipakam.ORDER_KIND_SWAP_TO_REPAY;
        if (s.intentExtensionBytesRefCount[o.extensionHash] == 0) {
            s.intentExtensionBytes[o.extensionHash] = extension;
        }
        s.intentExtensionBytesRefCount[o.extensionHash] += 1;
        s.intentLiveCommitCount += 1;
    }

    /**
     * @notice Tears down loan `loanId`'s live order (no-op when none is live
     *         is the caller's check): refuses an old-custody commit and an
     *         order already filled, has the vault stop signing it, clears the
     *         commit row, the grace-sale terms, the kind and the extension
     *         reference, releases the position lock, and consolidates the
     *         borrower side to the current holder. Moves no tokens: the lot
     *         never left the vault.
     * @param  loanId    The loan.
     * @return orderHash The order torn down, for the caller's event.
     */
    function teardown(uint256 loanId) internal returns (bytes32 orderHash) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.SwapToRepayIntentCommit storage commit = s.intentCommits[loanId];
        if (commit.custodialCollateral != 0) revert IntentCustodyNotVaultHeld(loanId);
        LibVaipakam.Loan storage loan = s.loans[loanId];
        // The protocol sets the order's nonce bit before the pre-hook; a set
        // bit means the order filled (#1566 slice 3, K10).
        address vault = s.userVaipakamVaults[loan.borrower];
        uint256 nonce = (commit.makerTraits >> 120) & _UINT40_MASK;
        if (IOrderMixin(commit.lopAtCommit).bitInvalidatorForOrder(vault, nonce) & (1 << (nonce & 0xff)) != 0) {
            revert IntentAlreadyFilled();
        }
        VaipakamVaultImplementation(vault).revokeListingOrderHash(commit.orderHash);
        s.intentLiveCommitCount -= 1;
        orderHash = commit.orderHash;
        bytes32 extensionHash = commit.extensionHash;
        delete s.orderHashToLoanId[orderHash];
        delete s.orderHashKind[orderHash];
        s.intentExtensionBytesRefCount[extensionHash] -= 1;
        if (s.intentExtensionBytesRefCount[extensionHash] == 0) delete s.intentExtensionBytes[extensionHash];
        delete s.intentCommits[loanId];
        delete s.graceSaleOrders[loanId];
        LibPositionNFT.closeRouteIfHeldBy(loan.borrowerTokenId, LibPositionNFT.RouteReason.SwapToRepayIntent);
        // #594 — the whole collateral is in `loan.borrower`'s vault; follow a
        // transferred position to its holder.
        LibConsolidation.consolidateToHolder(loanId, false, LibConsolidation.Ctx.Tier2CloseOut);
    }

    /**
     * @notice The repay-with-collateral order's extension: a fixed-price order
     *         whose pre- and post-interaction target is the Diamond.
     * @dev    LOP v4 offsets: field i's end offset at bits i * 32 (Codex
     *         round-2 PR #420 P1). PreInteractionData (6) ends at 20,
     *         PostInteractionData (7) and CustomData (8) at 40.
     */
    function fixedPriceExtension() internal view returns (bytes memory) {
        uint256 offsets = (uint256(20) << (6 * 32)) | (uint256(40) << (7 * 32)) | (uint256(40) << (8 * 32));
        return abi.encodePacked(offsets, address(this), address(this));
    }

    /**
     * @notice The grace-period sale order's extension: the Diamond also
     *         answers the order's amounts (MakingAmountData, field 2, and
     *         TakingAmountData, field 3), so its price is the Diamond's
     *         falling-price answer, never below the live floor.
     * @dev    End offsets: 2 at 20, 3 at 40, 4 and 5 at 40 (empty), 6 at 60,
     *         7 and 8 at 80. Content: the Diamond's address four times.
     */
    function graceSaleExtension() internal view returns (bytes memory) {
        uint256 offsets = (uint256(20) << (2 * 32)) | (uint256(40) << (3 * 32)) | (uint256(40) << (4 * 32))
            | (uint256(40) << (5 * 32)) | (uint256(60) << (6 * 32)) | (uint256(80) << (7 * 32))
            | (uint256(80) << (8 * 32));
        return abi.encodePacked(offsets, address(this), address(this), address(this), address(this));
    }
}
