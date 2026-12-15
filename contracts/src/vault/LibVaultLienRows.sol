// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLedgerStorage as L} from "./LibVaultLedgerStorage.sol";
import {LibVaultLienTypes as LT} from "./LibVaultLienTypes.sol";

/**
 * @title  LibVaultLienRows
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B3 part 2 — the one rule for changing a vault's lien
 *         rows and the liened figure with them. Both vault code contracts
 *         that write rows run it: `VaultLedger` (the Diamond's changes to a
 *         lien it holds) and `VaultCommitments` (a lien opened under the
 *         owner's commitment), so there is one rule however a row moves.
 * @dev    Runs in the vault's own storage (both callers are delegatecalled).
 */
library LibVaultLienRows {
    /// @notice The lien `key` (class `class_`, `ref`) now holds `amount` of
    ///         `asset` #`tokenId` in this vault; 0 = released.
    event LienChanged(
        bytes32 indexed key, uint8 class_, uint256 ref, address asset, uint256 tokenId, uint256 amount
    );
    /// @notice The lien `key` opened under the owner's commitment `commitment`.
    event LienCommitted(bytes32 indexed key, bytes32 indexed commitment);

    /// @notice A lien class this record does not keep.
    error LienClassUnknown(uint8 class_);
    /// @notice A change that names another asset or id than the lien holds.
    error LienMismatch(bytes32 key, address asset, uint256 tokenId);
    /// @notice A decrease larger than the lien holds.
    error LienUnderflow(bytes32 key, uint256 requested, uint256 amount);
    /// @notice A change to a lien this vault does not hold.
    error LienMissing(bytes32 key);
    /// @notice An opening or a move onto a key that already holds a lien.
    error LienExists(bytes32 key);
    /// @notice A decrease of the liened figure below zero: the bookings
    ///         upstream have drifted (the same error as the ledger's).
    error LedgerUnderflow(uint8 figure, address asset, uint256 tokenId, uint256 requested, uint256 available);

    /// @notice The balance under `key` now stands under `commitment`, whose
    ///         renewal terms are `renewCeiling` (0 = none), whether interest
    ///         may be renewed too, and the end of renewals `renewUntil`.
    event LienStanding(
        bytes32 indexed key, bytes32 indexed commitment, uint256 renewCeiling, bool renewInterest, uint64 renewUntil
    );

    /// @notice The collateral lien `key` records the loan terms its owner
    ///         signed: lent at most `principal`, at `rateBps` at most, over
    ///         `termSecs`, with interest for the whole term at least when
    ///         `fullTermMin` (#3379 B3 part 2c-3c).
    event LienSignedTerms(bytes32 indexed key, uint256 principal, uint32 rateBps, uint32 termSecs, bool fullTermMin);

    /// @notice A commitment used this transaction holds what it set aside
    ///         for the next new lien of `class_` (see {hold}).
    event LienHeld(bytes32 indexed commitment, uint8 class_, address asset, uint256 tokenId, uint256 amount);

    /// @notice A hold placed while another from this transaction is still
    ///         waiting for its lien.
    error CommitmentHeldAlready(bytes32 held);
    /// @notice A new lien of the held class that is not what the held
    ///         commitment names.
    error CommitmentHeldMismatch(bytes32 commitment, address asset, uint256 tokenId, uint256 amount);
    /// @notice The vault's free balance does not cover what the commitment
    ///         sets aside (the same error as `VaultCommitments`').
    error CommitmentNotFree(bytes32 commitment, uint256 free, uint256 amount);


    uint8 private constant LIENED = 1;

    /// @dev The transient slots of the one hold a vault keeps: the
    ///      commitment, then its class, asset, token id and amount.
    ///      keccak256("vaipakam.vault.commitments.held").
    bytes32 private constant HELD_SLOT = keccak256("vaipakam.vault.commitments.held");

    /**
     * @notice Hold, for the rest of this transaction, what the owner's
     *         commitment `commitment` sets aside, for the next NEW lien of
     *         `class_` this vault opens. An opening the commitment proves
     *         before the lien it backs has a key (an accept: the loan's id is
     *         set later in the same transaction). Refuses a second hold while
     *         one waits.
     */
    function hold(
        bytes32 commitment,
        uint8 class_,
        address asset,
        uint256 tokenId,
        uint256 amount,
        LT.Obligation memory signed
    ) internal {
        bytes32 slot = HELD_SLOT;
        bytes32 waiting;
        assembly {
            waiting := tload(slot)
        }
        if (waiting != bytes32(0)) revert CommitmentHeldAlready(waiting);
        assembly {
            tstore(slot, commitment)
            tstore(add(slot, 1), class_)
            tstore(add(slot, 2), asset)
            tstore(add(slot, 3), tokenId)
            tstore(add(slot, 4), amount)
        }
        // The loan terms the commitment signs, for the row it opens.
        uint256 p = signed.principal;
        uint256 packed =
            uint256(signed.rateBps) | (uint256(signed.termSecs) << 32) | (signed.fullTermMin ? uint256(1) << 64 : 0);
        assembly {
            tstore(add(slot, 5), p)
            tstore(add(slot, 6), packed)
        }
        emit LienHeld(commitment, class_, asset, tokenId, amount);
    }

    /**
     * @notice {adjust}, except that a NEW lien of the class a commitment
     *         holds for in this transaction opens under that commitment
     *         ({open}), and only as exactly what it names, from the free
     *         balance; the hold then ends. Every other change is {adjust}.
     */
    function adjustOrOpenHeld(
        L.Layout storage l,
        uint8 class_,
        uint256 ref,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bool up
    ) internal {
        bytes32 slot = HELD_SLOT;
        bytes32 h;
        uint256 heldClass;
        assembly {
            h := tload(slot)
            heldClass := tload(add(slot, 1))
        }
        if (
            h == bytes32(0) || !up || amount == 0 || heldClass != class_
                || l.liens[LT.key(class_, ref)].class_ != LT.NONE
        ) {
            adjust(l, class_, ref, asset, tokenId, amount, up);
            return;
        }
        address hAsset;
        uint256 hTokenId;
        uint256 hAmount;
        uint256 principal;
        uint256 packed;
        assembly {
            hAsset := tload(add(slot, 2))
            hTokenId := tload(add(slot, 3))
            hAmount := tload(add(slot, 4))
            principal := tload(add(slot, 5))
            packed := tload(add(slot, 6))
            tstore(slot, 0)
            tstore(add(slot, 1), 0)
            tstore(add(slot, 2), 0)
            tstore(add(slot, 3), 0)
            tstore(add(slot, 4), 0)
            tstore(add(slot, 5), 0)
            tstore(add(slot, 6), 0)
        }
        if (hAsset != asset || hTokenId != tokenId || hAmount != amount) {
            revert CommitmentHeldMismatch(h, hAsset, hTokenId, hAmount);
        }
        uint256 free = L.freeOf(l, asset, tokenId);
        if (free < amount) revert CommitmentNotFree(h, free, amount);
        open(l, class_, ref, asset, tokenId, amount, h);
        if (class_ == LT.COLLATERAL) {
            _signTerms(
                l,
                LT.key(class_, ref),
                LT.Obligation({
                    principal: principal,
                    rateBps: uint32(packed),
                    termSecs: uint32(packed >> 32),
                    fullTermMin: (packed >> 64) & 1 == 1
                })
            );
        }
    }

    /// @dev Record on the new collateral row `k` the loan terms its owner
    ///      signed. The Diamond's later statement of the loan
    ///      (`VaultLedger.setCollateralTerms`) must agree with them.
    function _signTerms(L.Layout storage l, bytes32 k, LT.Obligation memory o) private {
        LT.Lien storage r = l.liens[k];
        r.principalOwed = o.principal;
        r.highestRateBps = o.rateBps;
        r.termSecs = o.termSecs;
        r.fullTermMin = o.fullTermMin;
        r.termsFrom = LT.TERMS_SIGNED;
        emit LienSignedTerms(k, o.principal, o.rateBps, o.termSecs, o.fullTermMin);
    }

    /// @notice Raise or lower the lien of `class_` for `ref` by `amount`, and
    ///         the liened figure with it. The first raise opens the row; a
    ///         lowering to zero deletes it.
    function adjust(
        L.Layout storage l,
        uint8 class_,
        uint256 ref,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bool up
    ) internal returns (bytes32 k) {
        if (class_ == LT.NONE || class_ > LT.RESERVE) revert LienClassUnknown(class_);
        k = LT.key(class_, ref);
        if (amount == 0) return k;
        LT.Lien storage r = l.liens[k];
        if (r.class_ == LT.NONE) {
            if (!up) revert LienMissing(k);
            r.class_ = class_;
            r.asset = asset;
            r.tokenId = tokenId;
            r.openedAt = uint64(block.timestamp);
            r.stampedAt = uint64(block.timestamp);
        } else if (r.asset != asset || r.tokenId != tokenId) {
            revert LienMismatch(k, asset, tokenId);
        }
        uint256 cur = r.amount;
        uint256 next;
        if (up) {
            next = cur + amount;
            l.liened[asset][tokenId] += amount;
        } else {
            if (amount > cur) revert LienUnderflow(k, amount, cur);
            next = cur - amount;
            uint256 agg = l.liened[asset][tokenId];
            if (amount > agg) revert LedgerUnderflow(LIENED, asset, tokenId, amount, agg);
            l.liened[asset][tokenId] = agg - amount;
        }
        if (next == 0) delete l.liens[k];
        else r.amount = next;
        emit LienChanged(k, class_, ref, asset, tokenId, next);
    }

    /// @notice Open a new lien of `class_` for `ref` holding `amount` of
    ///         `asset` #`tokenId`, under the owner's `commitment`. Refuses a
    ///         key that already holds a lien: an opening is never a top-up.
    function open(
        L.Layout storage l,
        uint8 class_,
        uint256 ref,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bytes32 commitment
    ) internal {
        bytes32 k = LT.key(class_, ref);
        if (l.liens[k].class_ != LT.NONE) revert LienExists(k);
        adjust(l, class_, ref, asset, tokenId, amount, true);
        if (amount == 0) return;
        l.liens[k].commitment = commitment;
        emit LienCommitted(k, commitment);
    }

    /// @notice Open the row of `class_` for `ref`, or widen the one that
    ///         stands (same asset and id), by `amount` under the owner's
    ///         `commitment`, which the row then stands under with
    ///         the renewal terms `st` names (a lending balance's; zeros for a
    ///         reserve). For a balance the owner keeps and adds to.
    function widen(
        L.Layout storage l,
        uint8 class_,
        uint256 ref,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bytes32 commitment,
        LT.Standing memory st
    ) internal {
        bytes32 k = adjust(l, class_, ref, asset, tokenId, amount, true);
        if (l.liens[k].class_ != LT.NONE) {
            l.liens[k].commitment = commitment;
            emit LienCommitted(k, commitment);
        }
        st.commitment = commitment;
        l.standing[k] = st;
        emit LienStanding(k, commitment, st.renewCeiling, st.renewInterest, st.renewUntil);
    }
}
