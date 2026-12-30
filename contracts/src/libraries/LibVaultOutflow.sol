// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultOutflowTypes, OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibRevert} from "./LibRevert.sol";
import {LibDelivery} from "./LibDelivery.sol";
import {LibTreasury} from "./LibTreasury.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/// @dev The policy host's entries, for the self-call encoding.
interface IVaultOutflowHost {
    function vaultOutflow(address user, VaultOutflowTypes.Outflow calldata o) external returns (uint256 delivered);
    function vaultGrant(address user, VaultOutflowTypes.Grant calldata g) external;
    function vaultCloseGrant(address user) external returns (uint256 consumed);
    function vaultBookListedLot(
        address user, uint8 lienClass, uint256 ref, address asset, uint256 tokenId, uint256 amount
    ) external;
    function vaultOutflowToOwner(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address to,
        uint256 leastArrives,
        uint8 reason
    ) external returns (uint256 delivered);
    function vaultOutflowToDiamondERC20(address user, address asset, uint256 amount, uint256 ref, uint8 reason)
        external
        returns (uint256 delivered);
    function vaultOutflowArgs(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address to,
        uint8 class_,
        uint256 ref,
        uint256 positionToken,
        uint8 reason
    ) external returns (uint256 delivered);
}

/**
 * @title  LibVaultOutflow
 * @author Vaipakam Developer Team
 * @notice The typed doors every facet uses to move an asset out of a user
 *         vault (#3205 part 2, `VaultOutflowPolicyDesign.md` §3.2). Each helper
 *         takes only what its class allows: a class whose payee comes from
 *         state (the position holder, the treasury, the Diamond)
 *         takes no recipient at all, so a facet cannot name one.
 * @dev    Every helper is one self-call to `VaultOutflowFacet`, the one
 *         policy host; nothing else in the Diamond calls the vault's
 *         `transferOut` / `grantAllowance` (a deploy-sanity test holds it).
 *         Each returns what the recipient received (ERC-20, measured; NFT =
 *         the amount), or the amount when protected mode held the payout.
 */
library LibVaultOutflow {
    uint8 internal constant ERC20 = uint8(VaultOutflowTypes.AssetKind.ERC20);
    uint8 internal constant ERC721 = uint8(VaultOutflowTypes.AssetKind.ERC721);
    uint8 internal constant ERC1155 = uint8(VaultOutflowTypes.AssetKind.ERC1155);

    // ─── Owner ───────────────────────────────────────────────────────────

    /// @notice To `user`'s own wallet. Refused when less than `leastArrives`
    ///         reaches it.
    function toOwner(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        uint256 leastArrives,
        uint8 reason
    ) internal returns (uint256) {
        return _ownerSide(user, kind, asset, tokenId, amount, address(0), leastArrives, reason);
    }

    /// @dev The one entry for a payment an owner asked for: `to` zero is the
    ///      owner's wallet, anything else an address on the allowlist.
    function _ownerSide(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address to,
        uint256 leastArrives,
        uint8 reason
    ) private returns (uint256) {
        return abi.decode(
            _call(
                abi.encodeCall(
                    IVaultOutflowHost.vaultOutflowToOwner,
                    (user, kind, asset, tokenId, amount, to, leastArrives, reason)
                )
            ),
            (uint256)
        );
    }

    // ─── The account's own balance ───────────────────────────────────────

    /// @notice Release `amount` already in `user`'s own vault, which the
    ///         caller has JUST dropped from a lien or reservation by exactly
    ///         that amount, into `user`'s free balance (the depository
    ///         ledger). Nothing moves and no payee is named; the policy
    ///         refuses an amount the vault does not hold unencumbered.
    ///         `ref` is the loan, offer or zero, for the event only.
    function releaseOwn(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        uint256 ref,
        uint8 reason
    ) internal returns (uint256) {
        return _go(user, kind, asset, tokenId, amount, address(0), VaultOutflowTypes.OutflowClass.OwnRelease, ref, 0, reason);
    }

    // ─── Offer holders (the payee is resolved from the offer's token) ────

    /// @notice #3744 — offer `offerId`'s escrow, from its creator `user`'s
    ///         vault into the vault of whoever holds `positionToken` (the
    ///         offer's position token) now, as free balance. Nothing moves
    ///         when the creator still holds it.
    function toOfferHolder(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        uint256 offerId,
        uint256 positionToken
    ) internal returns (uint256) {
        return _go(
            user, kind, asset, tokenId, amount, address(0), VaultOutflowTypes.OutflowClass.OfferHolder, offerId, positionToken, OutflowReason.OFFER_REFUND
        );
    }

    /// @notice The self-call {toOfferHolder} makes, for a step someone else
    ///         triggered to attempt (`LibLegAttempt.attempt`): a holder who
    ///         cannot be paid must never block that step.
    function offerHolderCall(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        uint256 offerId,
        uint256 positionToken
    ) internal pure returns (bytes memory) {
        return abi.encodeCall(
            IVaultOutflowHost.vaultOutflowArgs,
            (user, kind, asset, tokenId, amount, address(0), uint8(VaultOutflowTypes.OutflowClass.OfferHolder), offerId, positionToken, OutflowReason.OFFER_REFUND)
        );
    }

    /// @notice To an address on `user`'s protected-mode allowlist (or its
    ///         controller), as a released payout. Refused when less than
    ///         `leastArrives` reaches it.
    function toAllowlisted(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address to,
        uint256 leastArrives,
        uint8 reason
    ) internal returns (uint256) {
        return _ownerSide(user, kind, asset, tokenId, amount, to, leastArrives, reason);
    }

    // ─── Holders (the payee is resolved from the PositionNFT) ────────────

    /// @notice To the vault of whoever holds `positionToken` of loan `loanId`
    ///         now, on `user`'s own side (a release, a claim).
    function toPositionHolder(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        uint256 loanId,
        uint256 positionToken,
        uint8 reason
    ) internal returns (uint256) {
        return _go(
            user, kind, asset, tokenId, amount, address(0), VaultOutflowTypes.OutflowClass.PositionHolder, loanId, positionToken, reason
        );
    }

    /// @notice To the vault of whoever holds `positionToken`, the OTHER side
    ///         of loan `loanId`, now.
    function toCounterparty(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        uint256 loanId,
        uint256 positionToken,
        uint8 reason
    ) internal returns (uint256) {
        return _go(
            user, kind, asset, tokenId, amount, address(0), VaultOutflowTypes.OutflowClass.Counterparty, loanId, positionToken, reason
        );
    }

    /// @notice A transferred side's custody, from its stored party's vault
    ///         into the vault of whoever holds `positionToken` of loan
    ///         `loanId` now, still under the lien. The move books it.
    function toConsolidatedHolder(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        uint256 loanId,
        uint256 positionToken
    ) internal returns (uint256) {
        return _go(
            user, kind, asset, tokenId, amount, address(0), VaultOutflowTypes.OutflowClass.Consolidation, loanId, positionToken, OutflowReason.CONSOLIDATION
        );
    }

    /// @notice An internal-match leg: the borrower of `payingLoanId` pays,
    ///         from its vault, the vault of the stored lender of
    ///         `receivingLoanId`, the loan it was matched against.
    function toMatchedCounterparty(
        address user,
        address asset,
        uint256 amount,
        uint256 payingLoanId,
        uint256 receivingLoanId,
        uint8 reason
    ) internal returns (uint256) {
        VaultOutflowTypes.Outflow memory o = _outflow(
            user, ERC20, asset, 0, amount, address(0), VaultOutflowTypes.OutflowClass.MatchedCounterparty, payingLoanId, 0, reason
        );
        o.counterRef = receivingLoanId;
        return _send(user, o);
    }

    /// @notice Into the vault of loan `loanId`'s STORED party on the side
    ///         `sideToken` names (that side's position token), where the share
    ///         waits for its claim. The payee comes from loan state; the
    ///         settlement books the custody (tracked ledger, claim row).
    function toClaimCustody(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        uint256 loanId,
        uint256 sideToken,
        uint8 reason
    ) internal returns (uint256) {
        return _go(
            user, kind, asset, tokenId, amount, address(0), VaultOutflowTypes.OutflowClass.ClaimCustody, loanId, sideToken, reason
        );
    }

    /// @notice A new loan's net principal from the lender's vault into the
    ///         vault of the borrower of this accept of `offerId`, which the
    ///         policy derives from the offer and the accept in flight.
    /// @param valueBorrower #3851 — for an offer carried as a value
    ///        (`offerId` 0), which has no record to derive the borrower from,
    ///        the borrower the accept resolved, passed as an argument; the
    ///        policy ignores it for a stored offer.
    function toBorrowerAtAccept(address lender, address asset, uint256 amount, uint256 offerId, address valueBorrower)
        internal
        returns (uint256)
    {
        return _go(
            lender,
            ERC20,
            asset,
            0,
            amount,
            offerId == 0 ? valueBorrower : address(0),
            VaultOutflowTypes.OutflowClass.PrincipalToBorrower,
            offerId,
            0,
            OutflowReason.PRINCIPAL
        );
    }

    // ─── Configured payees ───────────────────────────────────────────────

    /// @notice To the treasury `user`'s vault code names (#3569): a vault
    ///         pinned to an older version pays that version's treasury.
    /// @return received What the treasury received.
    /// @return to The treasury it went to, which the caller records the
    ///         accrual against.
    function toTreasury(address user, address asset, uint256 amount, uint256 ref, uint8 reason)
        internal
        returns (uint256 received, address to)
    {
        to = LibTreasury.ofUserVault(user);
        received = _go(user, ERC20, asset, 0, amount, address(0), VaultOutflowTypes.OutflowClass.Treasury, ref, 0, reason);
    }

    /// @notice To the Diamond, within this transaction; `reason` names the
    ///         onward leg.
    function toDiamond(address user, uint8 kind, address asset, uint256 tokenId, uint256 amount, uint256 ref, uint8 reason)
        internal
        returns (uint256)
    {
        return _go(user, kind, asset, tokenId, amount, address(0), VaultOutflowTypes.OutflowClass.DiamondTransient, ref, 0, reason);
    }

    /// @notice {toDiamond} for an ERC-20, through the policy's compact entry.
    function toDiamondERC20(address user, address asset, uint256 amount, uint256 ref, uint8 reason)
        internal
        returns (uint256)
    {
        return abi.decode(
            _call(abi.encodeCall(IVaultOutflowHost.vaultOutflowToDiamondERC20, (user, asset, amount, ref, reason))),
            (uint256)
        );
    }

    /// @notice {toDiamond} for an ERC-20, refused unless all of `amount`
    ///         arrived (a voluntary flow, #2440 outcome 1).
    function toDiamondExact(address user, address asset, uint256 amount, uint256 ref, uint8 reason) internal {
        LibDelivery.requireFull(asset, amount, toDiamondERC20(user, asset, amount, ref, reason));
    }

    /// @notice {toDiamond} for an ERC-20 that reports failure instead of
    ///         bubbling it, for a caller that refuses with its own named error.
    function tryToDiamond(address user, address asset, uint256 amount, uint256 ref, uint8 reason)
        internal
        returns (bool ok)
    {
        (ok,) = address(this).call(
            abi.encodeCall(
                IVaultOutflowHost.vaultOutflowArgs,
                (user, ERC20, asset, 0, amount, address(0), uint8(VaultOutflowTypes.OutflowClass.DiamondTransient), ref, 0, reason)
            )
        );
    }

    // ─── Actors the caller names ─────────────────────────────────────────

    /// @notice To the actor of this action (a liquidator bonus, a match fee, a
    ///         keeper reward). Bounded by the lien's incentive budget in Stage B.
    function toIncentive(address user, address asset, uint256 amount, address actor, uint256 ref, uint8 reason)
        internal
        returns (uint256)
    {
        return _go(user, ERC20, asset, 0, amount, actor, VaultOutflowTypes.OutflowClass.Incentive, ref, 0, reason);
    }

    /// @notice #3682 — a registered integrator's share of a new loan's
    ///         initiation fee, from `user`'s (the lender's) vault into the
    ///         vault of integrator `integratorId`'s payout account. The
    ///         policy derives the destination from the registry and refuses
    ///         an integrator that is not active.
    function toIntegratorShare(address user, address asset, uint256 amount, address integratorId, uint256 offerId)
        internal
        returns (uint256)
    {
        return _go(
            user,
            ERC20,
            asset,
            0,
            amount,
            integratorId,
            VaultOutflowTypes.OutflowClass.IntegratorShare,
            offerId,
            0,
            OutflowReason.INTEGRATOR_SHARE
        );
    }

    /// @notice #3722 — the inviter's share of a new loan's initiation fee,
    ///         from `user`'s (the lender's) vault to the wallet of the inviter
    ///         `newUser` bound. The policy derives the inviter from that
    ///         binding and refuses one whose period has ended.
    function toReferralShare(address user, address asset, uint256 amount, address newUser, uint256 offerId)
        internal
        returns (uint256)
    {
        return _go(
            user,
            ERC20,
            asset,
            0,
            amount,
            newUser,
            VaultOutflowTypes.OutflowClass.ReferralShare,
            offerId,
            0,
            OutflowReason.REFERRAL_SHARE
        );
    }

    /// @notice #3760 — loan `loanId`'s advance, from `user`'s (the slot
    ///         owner's) vault into the vault of the holder of the loan's
    ///         lender token. The policy reads the payee from the token and
    ///         spends the advance host's authorization.
    function toAdvanceHolder(address user, address asset, uint256 amount, uint256 loanId, uint256 lenderTokenId)
        internal
        returns (uint256)
    {
        return _go(
            user,
            ERC20,
            asset,
            0,
            amount,
            address(0),
            VaultOutflowTypes.OutflowClass.AdvanceToHolder,
            loanId,
            lenderTokenId,
            OutflowReason.ADVANCE
        );
    }

    /// @notice #3760 — money booked to loan `loanId`'s advance, from `user`'s
    ///         vault into the vault of the advance's slot owner, read by the
    ///         policy from the advance record.
    function toAdvanceLender(address user, address asset, uint256 amount, uint256 loanId)
        internal
        returns (uint256)
    {
        return _go(
            user,
            ERC20,
            asset,
            0,
            amount,
            address(0),
            VaultOutflowTypes.OutflowClass.AdvanceRepayment,
            loanId,
            0,
            OutflowReason.ADVANCE_REPAYMENT
        );
    }

    /// @notice To the liquidator that paid loan `loanId`'s debt in this same
    ///         transaction: the caller passes `msg.sender` of its entry.
    function toLiquidationBuyer(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address liquidator,
        uint256 loanId,
        uint8 reason
    ) internal returns (uint256) {
        return _go(user, kind, asset, tokenId, amount, liquidator, VaultOutflowTypes.OutflowClass.LiquidationBuyer, loanId, 0, reason);
    }

    /// @notice Into the vault of `seller`, a recorded prior seller of loan
    ///         `loanId`. The settlement books the arrival.
    function toSellerClaim(address user, address asset, uint256 amount, address seller, uint256 loanId)
        internal
        returns (uint256)
    {
        return _go(
            user, ERC20, asset, 0, amount, seller, VaultOutflowTypes.OutflowClass.SellerClaim, loanId, 0, OutflowReason.SELLER_CLAIM
        );
    }

    /// @notice An ERC-1155 listing's lot from `user`'s vault into the vault's
    ///         own escrow for listing `key` (the listing's Seaport offerer).
    ///         The escrow counts as part of the vault: no ledger moves.
    function toListingEscrow(address user, address asset, uint256 tokenId, uint256 amount, bytes32 key, uint256 ref)
        internal
        returns (uint256)
    {
        return _go(
            user, ERC1155, asset, tokenId, amount, address(0), VaultOutflowTypes.OutflowClass.ListingEscrow, ref, uint256(key), OutflowReason.LISTING_ESCROW
        );
    }

    /// @notice A sanctioned-lock or custody deposit whose class the caller
    ///         chose from loan state (`LibSanctionedLock.depositLockedFromVault`
    ///         picks claim custody or seller claim); one call
    ///         for both keeps the facets that inline it under EIP-170.
    ///         The policy still derives and checks the payee for the class.
    function toCustodyClass(
        address user,
        address asset,
        uint256 amount,
        VaultOutflowTypes.OutflowClass class_,
        address namedParty,
        uint256 loanId,
        uint256 sideToken,
        uint8 reason
    ) internal returns (uint256) {
        return _go(user, ERC20, asset, 0, amount, namedParty, class_, loanId, sideToken, reason);
    }

    // ─── Just-in-time allowances ─────────────────────────────────────────

    /// @notice Open a just-in-time allowance on `user`'s vault for this
    ///         transaction; close it with {closeGrant} before it ends. It
    ///         draws on the lien of `lienClass` numbered `ref`, which stands in
    ///         full until the close lowers it by what the spender took.
    function grant(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address spender,
        VaultOutflowTypes.GrantClass class_,
        uint8 lienClass,
        uint256 ref
    ) internal {
        VaultOutflowTypes.Grant memory g = VaultOutflowTypes.Grant({
            kind: VaultOutflowTypes.AssetKind(kind),
            asset: asset,
            tokenId: tokenId,
            amount: amount,
            spender: spender,
            class_: class_,
            lienClass: lienClass,
            ref: ref
        });
        _call(abi.encodeCall(IVaultOutflowHost.vaultGrant, (user, g)));
    }

    /// @notice Close `user`'s vault's open allowance; returns what its spender
    ///         took (0 when none was open).
    function closeGrant(address user) internal returns (uint256) {
        return abi.decode(_call(abi.encodeCall(IVaultOutflowHost.vaultCloseGrant, (user))), (uint256));
    }

    /// @notice Book that a listed ERC-1155 lot, sold out of its listing
    ///         locker, left `user`'s vault: the lien of `lienClass` numbered
    ///         `ref` and the vault's recorded holding fall by it.
    function bookListedLot(
        address user, uint8 lienClass, uint256 ref, address asset, uint256 tokenId, uint256 amount
    ) internal {
        _call(abi.encodeCall(IVaultOutflowHost.vaultBookListedLot, (user, lienClass, ref, asset, tokenId, amount)));
    }

    // ─── The one encoding ────────────────────────────────────────────────

    // ─── Recovery (#3246 part 2) ─────────────────────────────────────────

    /// @notice To `user`'s recovery address in force, which the policy host
    ///         reads from `user`'s own vault (no caller names it): a clawback
    ///         or a recovered account's sweep. Passes no payout queue.
    function toRecovery(address user, uint8 kind, address asset, uint256 tokenId, uint256 amount, uint8 reason)
        internal
        returns (uint256)
    {
        return _go(user, kind, asset, tokenId, amount, address(0), VaultOutflowTypes.OutflowClass.Recovery, 0, 0, reason);
    }

    function _go(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address to,
        VaultOutflowTypes.OutflowClass class_,
        uint256 ref,
        uint256 positionToken,
        uint8 reason
    ) private returns (uint256) {
        return abi.decode(
            _call(
                abi.encodeCall(
                    IVaultOutflowHost.vaultOutflowArgs,
                    (user, kind, asset, tokenId, amount, to, uint8(class_), ref, positionToken, reason)
                )
            ),
            (uint256)
        );
    }

    function _outflow(
        address, /* user */
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address to,
        VaultOutflowTypes.OutflowClass class_,
        uint256 ref,
        uint256 positionToken,
        uint8 reason
    ) private pure returns (VaultOutflowTypes.Outflow memory) {
        return VaultOutflowTypes.Outflow({
            kind: VaultOutflowTypes.AssetKind(kind),
            asset: asset,
            tokenId: tokenId,
            amount: amount,
            to: to,
            class_: class_,
            ref: ref,
            positionToken: positionToken,
            reason: reason,
            counterRef: 0
        });
    }

    function _send(address user, VaultOutflowTypes.Outflow memory o) private returns (uint256) {
        return abi.decode(_call(abi.encodeCall(IVaultOutflowHost.vaultOutflow, (user, o))), (uint256));
    }

    function _call(bytes memory data) private returns (bytes memory ret) {
        bool ok;
        (ok, ret) = address(this).call(data);
        LibRevert.bubbleOnFailureTyped(ok, ret, IVaipakamErrors.VaultWithdrawFailed.selector);
    }
}
