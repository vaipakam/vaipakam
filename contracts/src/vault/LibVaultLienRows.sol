// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLedgerStorage as L} from "./LibVaultLedgerStorage.sol";
import {LibVaultLienTypes as LT} from "./LibVaultLienTypes.sol";
import {LibVaultProtectionStorage as P} from "./LibVaultProtectionStorage.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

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

    /// @notice #3379 B3 part 2c-3b — the row `key` widened by `amount`
    ///         without a fresh owner proof, within the standing terms its
    ///         owner signed: a lending balance renewing what the loan `ref`
    ///         it funded returned. `rowAfter` is the row's amount now,
    ///         `roomLeft` what the ceiling still allows on top of the row and
    ///         what its loans owe.
    event LienRenewed(bytes32 indexed key, uint256 indexed ref, uint256 amount, uint256 rowAfter, uint256 roomLeft);
    /// @notice A widening within standing terms refused. `reason`: 1 no
    ///         standing terms, 2 past their end date, 3 the vault is locked,
    ///         4 the account was recovered, 5 locked or replaced since the
    ///         owner signed, 6 past the ceiling, 7 a class with no standing
    ///         widening, 8 interest the owner's terms do not renew, 9 not
    ///         free in the vault, 10 no loan this row funded.
    ///         The numbers are read outside: the keeper leaves every reason
    ///         but 9 to the owner, so never renumber one.
    error StandingWidenRefused(bytes32 key, uint8 reason);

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


    /// @notice #4537 part B — the basket lien `key` (class `class_`, `ref`)
    ///         opened naming `assets`, each with its amount and loan-to-value
    ///         limit (0 on an offer's lien). Each leg's later changes are
    ///         `LienChanged` with that leg's asset.
    event BasketLienOpened(
        bytes32 indexed key, uint8 class_, uint256 ref, address[] assets, uint256[] amounts, uint16[] ltvBps
    );
    /// @notice A basket lien refused at opening. `reason`: 1 fewer than two or
    ///         more than three assets, 2 an asset named twice, 3 a zero asset,
    ///         4 every amount zero (one leg at zero is allowed: it keeps the
    ///         asset named, as a lien whose leg was drawn to zero does), 5 a class that holds no basket (only a
    ///         borrower offer's set-aside and a loan's collateral do).
    error BasketLienLegsInvalid(bytes32 key, uint8 reason);
    /// @notice A basket lien opened while an owner's single-asset commitment
    ///         waits, in this transaction, for the next new lien of the same
    ///         class: that commitment names one asset, never a basket.
    error BasketWhileHeld(bytes32 held);
    /// @notice A basket lien opened under a held basket acceptance whose legs
    ///         differ: `asset` and `amount` are the lien's first leg the
    ///         acceptance does not name (both zero when the lien names fewer
    ///         legs than the acceptance).
    error BasketHeldMismatch(bytes32 commitment, address asset, uint256 amount);

    uint8 private constant LIENED = 1;

    /// @dev The transient slots of the one hold a vault keeps: the
    ///      commitment, then its class, asset, token id and amount, the
    ///      signed principal and the packed rate, term and full-term flag;
    ///      for a basket (asset, id and amount zero), the leg count at word 7
    ///      and each leg's asset and amount from word 8.
    ///      keccak256("vaipakam.vault.commitments.held").
    bytes32 private constant HELD_SLOT = keccak256("vaipakam.vault.commitments.held");
    /// @dev #3379 B3 part 2c-3b — the transient base of each lending
    ///      balance row's latest draw in this transaction (word =
    ///      keccak256(key, base)), which a funding record may take.
    ///      keccak256("vaipakam.vault.lending.drawn").
    bytes32 private constant DRAWN_SLOT = keccak256("vaipakam.vault.lending.drawn");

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
     * @notice #4537 part B — {hold} for a basket acceptance: hold, for the
     *         rest of this transaction, the legs `legs` (asset and amount;
     *         two or three) for the next NEW basket lien of `class_` this
     *         vault opens ({openBasket}), with the loan terms the commitment
     *         signs. One `LienHeld` per leg. Refuses a second hold while one
     *         waits.
     */
    function holdBasket(bytes32 commitment, uint8 class_, LT.Leg[] memory legs, LT.Obligation memory signed)
        internal
    {
        uint256 n = legs.length;
        if (n < LT.BASKET_MIN_LEGS || n > LT.BASKET_MAX_LEGS) revert BasketLienLegsInvalid(commitment, 1);
        bytes32 slot = HELD_SLOT;
        bytes32 waiting;
        assembly {
            waiting := tload(slot)
        }
        if (waiting != bytes32(0)) revert CommitmentHeldAlready(waiting);
        uint256 p = signed.principal;
        uint256 packed =
            uint256(signed.rateBps) | (uint256(signed.termSecs) << 32) | (signed.fullTermMin ? uint256(1) << 64 : 0);
        assembly {
            tstore(slot, commitment)
            tstore(add(slot, 1), class_)
            tstore(add(slot, 5), p)
            tstore(add(slot, 6), packed)
            tstore(add(slot, 7), n)
        }
        for (uint256 i; i < n; ++i) {
            address a = legs[i].asset;
            uint256 amt = legs[i].amount;
            assembly {
                tstore(add(slot, add(8, mul(i, 2))), a)
                tstore(add(slot, add(9, mul(i, 2))), amt)
            }
            emit LienHeld(commitment, class_, a, 0, amt);
        }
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
    ///      (`VaultLoanLiens.setCollateralTerms`) must agree with them.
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
    ///         the liened figure with it. The first raise opens the row. A
    ///         lowering to zero deletes it, except a loan's collateral row:
    ///         that one stands, with its terms, until `VaultLoanLiens` ends
    ///         it, because the loan is still open and what was drawn may come
    ///         back (a sale that failed, a partial fill). Every other row
    ///         names a balance the owner opens afresh.
    function adjust(
        L.Layout storage l,
        uint8 class_,
        uint256 ref,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bool up
    ) internal returns (bytes32 k) {
        if (class_ == LT.NONE || class_ > LT.LAST_CLASS) revert LienClassUnknown(class_);
        k = LT.key(class_, ref);
        if (amount == 0) return k;
        if (l.legs[k].length != 0) {
            _adjustLeg(l, k, class_, ref, asset, tokenId, amount, up);
            return k;
        }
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
            if (class_ == LT.LENDING_MANDATE) _noteDrawn(k, amount);
        }
        if (next == 0 && class_ != LT.COLLATERAL) delete l.liens[k];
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
        P.Layout storage p = P.layout();
        st.lockCount = p.lockCount;
        st.epoch = p.epoch;
        l.standing[k] = st;
        emit LienStanding(k, commitment, st.renewCeiling, st.renewInterest, st.renewUntil);
    }

    /**
     * @notice #3379 B3 part 2c-3b — the one rule for widening a row WITHOUT
     *         a fresh owner proof: only within the standing terms its owner
     *         signed. The row's standing must be in force (before its end,
     *         the vault neither locked nor recovered, and neither locked nor
     *         replaced since the owner signed), the amount free in this
     *         vault, and the class's own bound met: a lending balance's row
     *         plus what its loans still owe (`owedOut`, already moved by the
     *         caller) within its `renewCeiling`. No other class widens this
     *         way. Never opens a row the owner did not sign for.
     * @param ref      The loan whose return renews the row (for the event).
     * @param interest Whether the amount carries interest beyond the
     *                 principal the loan drew, which the terms must allow.
     */
    function widenStanding(
        L.Layout storage l,
        uint8 class_,
        uint256 rowRef,
        uint256 ref,
        address asset,
        uint256 amount,
        bool interest
    ) internal {
        bytes32 k = LT.key(class_, rowRef);
        LT.Standing storage st = l.standing[k];
        if (st.commitment == bytes32(0)) revert StandingWidenRefused(k, 1);
        if (block.timestamp > st.renewUntil) revert StandingWidenRefused(k, 2);
        P.Layout storage p = P.layout();
        if (p.locked) revert StandingWidenRefused(k, 3);
        if (p.recovered) revert StandingWidenRefused(k, 4);
        if (p.lockCount != st.lockCount || p.epoch != st.epoch) revert StandingWidenRefused(k, 5);
        if (class_ != LT.LENDING_MANDATE) revert StandingWidenRefused(k, 7);
        if (interest && !st.renewInterest) revert StandingWidenRefused(k, 8);
        uint256 rowAfter = l.liens[k].amount + amount;
        uint256 exposure = rowAfter + l.owedOut[k];
        if (exposure > st.renewCeiling) revert StandingWidenRefused(k, 6);
        if (amount > freeErc20(l, asset)) revert StandingWidenRefused(k, 9);
        adjust(l, class_, rowRef, asset, 0, amount, true);
        emit LienRenewed(k, ref, amount, rowAfter, st.renewCeiling - exposure);
    }

    /// @notice The owner's free balance of the ERC-20 `asset`: the lesser of
    ///         this record's free figure and the vault's own token balance
    ///         less what liens and held amounts take. Both widenings without
    ///         a fresh owner proof (a renewal, a refill) set aside only this.
    function freeErc20(L.Layout storage l, address asset) internal view returns (uint256 free) {
        free = L.freeOf(l, asset, 0);
        uint256 taken = l.liened[asset][0] + l.held[asset][0];
        uint256 bal = IERC20(asset).balanceOf(address(this));
        uint256 room = bal > taken ? bal - taken : 0;
        if (room < free) free = room;
    }

    // ─── #4534 — the owner's refill rule on a collateral reserve ─────────

    /// @notice The owner's refill rule on the reserve row `key` is recorded
    ///         under `commitment` (see `LibVaultLienTypes.Refill`).
    event RefillRuleSet(
        bytes32 indexed key,
        bytes32 indexed commitment,
        address asset,
        uint256 triggerHf,
        uint256 targetHf,
        uint256 floor,
        uint256 maxPerRefill,
        uint256 maxPerWindow,
        uint64 endsAt
    );
    /// @notice The refill rule on `key` ended: `by` 1 the owner, 2 the
    ///         platform (a fact only it sees, such as the borrowing closing).
    event RefillRuleEnded(bytes32 indexed key, bytes32 indexed commitment, uint8 by);
    /// @notice The reserve row `key` was refilled by `amount` of `asset`
    ///         from the owner's free balance, under the rule `commitment`.
    ///         No token moved. `windowLeft` is what the rule's window most
    ///         still allows for the asset, `freeLeft` the owner's free balance
    ///         after it.
    event ReserveRefilled(
        bytes32 indexed key,
        bytes32 indexed commitment,
        address indexed asset,
        uint256 amount,
        uint256 rowAfter,
        uint256 windowLeft,
        uint256 freeLeft
    );
    /// @notice A refill rule refused when the owner's commitment is used.
    ///         `reason`: 1 an asset of zero, 2 a trigger not below its target, 3 a
    ///         zero limit, 4 an end date already passed.
    error RefillRuleRefused(bytes32 key, uint8 reason);
    /// @notice A refill refused. `reason`: 1 no rule in force, 2 past its
    ///         end date, 3 the vault is locked, 4 the account was recovered,
    ///         5 the owner wallet or its signers changed, or a payment went to
    ///         the recovery address, since the owner signed, 6 within an hour
    ///         of an unlock, 7 within an hour of the row's last refill,
    ///         8 nothing, or more than the rule's most per refill, 9 past what
    ///         is left of the window most for the asset, 10 the owner's free
    ///         balance would fall below the rule's floor, 11 the reserve row
    ///         stands in another holding than the rule's asset. A reserve
    ///         with no row (never funded, or drawn to nothing) is refilled
    ///         into a new row.
    error RefillRefused(bytes32 key, uint8 reason);

    /// @notice Record the owner's refill rule on the reserve row `key` under
    ///         `commitment`, replacing any earlier rule on that row. The
    ///         row's last refill time and the asset's window are kept, so a
    ///         new rule resets neither. Stamps the owner wallet `owner`, the
    ///         applied signers and the count of payments to the recovery
    ///         address, each of which ends the rule when it changes.
    function setRefill(L.Layout storage l, bytes32 key, LT.Refill memory r, address owner) internal {
        if (r.asset == address(0)) revert RefillRuleRefused(key, 1);
        if (r.triggerHf >= r.targetHf) revert RefillRuleRefused(key, 2);
        if (r.maxPerRefill == 0 || r.maxPerWindow == 0) revert RefillRuleRefused(key, 3);
        if (r.endsAt <= block.timestamp) revert RefillRuleRefused(key, 4);
        r.ended = false;
        r.owner = owner;
        r.signers = signersHash();
        r.recoveryOuts = l.recoveryOuts;
        l.refill[key] = r;
        emit RefillRuleSet(
            key, r.commitment, r.asset, r.triggerHf, r.targetHf, r.floor, r.maxPerRefill, r.maxPerWindow, r.endsAt
        );
    }

    /// @notice End the refill rule on `key` (`by` as {RefillRuleEnded}). A
    ///         row with no rule, or an ended one, is left as it is.
    function endRefill(L.Layout storage l, bytes32 key, uint8 by) internal {
        LT.Refill storage r = l.refill[key];
        if (r.commitment == bytes32(0) || r.ended) return;
        r.ended = true;
        emit RefillRuleEnded(key, r.commitment, by);
    }

    /// @notice The first reason a refill of `key` cannot run now, whatever
    ///         its amount (0 = none), and the earliest time the time-bound
    ///         reasons lift. One rule for the refill and its read.
    function refillBlocker(L.Layout storage l, bytes32 key, address owner)
        internal
        view
        returns (uint8 reason, uint256 nextAt)
    {
        LT.Refill storage r = l.refill[key];
        if (r.commitment == bytes32(0) || r.ended) return (1, 0);
        if (block.timestamp > r.endsAt) return (2, 0);
        P.Layout storage p = P.layout();
        if (p.locked) return (3, 0);
        if (p.recovered) return (4, 0);
        if (owner != r.owner || signersHash() != r.signers || l.recoveryOuts != r.recoveryOuts) return (5, 0);
        if (p.unlockedAt != 0 && block.timestamp < uint256(p.unlockedAt) + LT.REFILL_SPACING) {
            return (6, uint256(p.unlockedAt) + LT.REFILL_SPACING);
        }
        uint64 last = l.refilledAt[key];
        if (last != 0 && block.timestamp < uint256(last) + LT.REFILL_SPACING) {
            return (7, uint256(last) + LT.REFILL_SPACING);
        }
        // A reserve drawn to nothing has no row (a row at zero is deleted);
        // the refill opens it again in the rule's asset. Only a standing row
        // in another holding refuses.
        LT.Lien storage row = l.liens[key];
        if (row.class_ != LT.NONE && (row.asset != r.asset || row.tokenId != 0)) return (11, 0);
    }

    /// @notice What the asset's window has counted over the last
    ///         `REFILL_WINDOW` (at hour granularity, never less), across every
    ///         row of this vault.
    function windowSpent(L.Layout storage l, address asset) internal view returns (uint256 spent) {
        LT.RefillHour[25] storage hours_ = l.refillHours[asset];
        uint256 nowHour = block.timestamp / 1 hours;
        uint256 span = LT.REFILL_WINDOW / 1 hours;
        for (uint256 i; i < LT.REFILL_SLOTS; ++i) {
            LT.RefillHour storage h = hours_[i];
            if (h.amount != 0 && uint256(h.hour) + span >= nowHour) spent += h.amount;
        }
    }

    /// @notice The most a refill of `key` may set aside now under the rule
    ///         and the vault's own figures (0 with a reason when none), and
    ///         the owner's free balance above the floor. Ignores the health
    ///         factors, which only the platform prices.
    function refillRoom(L.Layout storage l, bytes32 key, address owner)
        internal
        view
        returns (uint256 room, uint8 reason, uint256 nextAt, uint256 windowLeft, uint256 aboveFloor)
    {
        (reason, nextAt) = refillBlocker(l, key, owner);
        LT.Refill storage r = l.refill[key];
        if (r.commitment == bytes32(0)) return (0, reason, nextAt, 0, 0);
        uint256 spent = windowSpent(l, r.asset);
        windowLeft = r.maxPerWindow > spent ? r.maxPerWindow - spent : 0;
        uint256 free = freeErc20(l, r.asset);
        aboveFloor = free > r.floor ? free - r.floor : 0;
        if (reason != 0) return (0, reason, nextAt, windowLeft, aboveFloor);
        room = r.maxPerRefill;
        if (windowLeft < room) room = windowLeft;
        if (aboveFloor < room) room = aboveFloor;
    }

    /// @notice #4534 — refill the reserve row `key` by `amount` from the
    ///         owner's free balance, within the owner's refill rule on it
    ///         (R0's refill exception): in force and before its end date,
    ///         never while locked, within an hour of an unlock or of the
    ///         row's last refill; never past the rule's most per refill, what
    ///         is left of its window most for the asset (counted across every
    ///         row), or the free balance above its floor. The window and the
    ///         row's last refill time are written in the same step. Moves no
    ///         token; never creates, revives or extends a rule.
    function refill(L.Layout storage l, uint256 rowRef, uint256 amount, address owner) internal {
        bytes32 key = LT.key(LT.RESERVE, rowRef);
        (uint8 reason,) = refillBlocker(l, key, owner);
        if (reason != 0) revert RefillRefused(key, reason);
        LT.Refill storage r = l.refill[key];
        if (amount == 0 || amount > r.maxPerRefill) revert RefillRefused(key, 8);
        uint256 spent = windowSpent(l, r.asset) + amount;
        if (spent > r.maxPerWindow) revert RefillRefused(key, 9);
        uint256 free = freeErc20(l, r.asset);
        if (free < amount || free - amount < r.floor) revert RefillRefused(key, 10);
        _countHour(l, r.asset, amount);
        l.refilledAt[key] = uint64(block.timestamp);
        adjust(l, LT.RESERVE, rowRef, r.asset, 0, amount, true);
        emit ReserveRefilled(key, r.commitment, r.asset, amount, l.liens[key].amount, r.maxPerWindow - spent, free - amount);
    }

    /// @dev Count `amount` in the asset's slot for this hour (a slot from an
    ///      older hour is reused once out of the window).
    function _countHour(L.Layout storage l, address asset, uint256 amount) private {
        uint256 nowHour = block.timestamp / 1 hours;
        LT.RefillHour storage h = l.refillHours[asset][nowHour % LT.REFILL_SLOTS];
        if (h.hour != nowHour) {
            h.hour = uint64(nowHour);
            h.amount = amount;
        } else {
            h.amount += amount;
        }
    }

    /// @notice The applied signers of this vault's protected account, as one
    ///         hash (in their recorded order).
    function signersHash() internal view returns (bytes32) {
        return keccak256(abi.encodePacked(P.layout().signers));
    }

    /// @dev Note `amount`, the lending balance row `k`'s latest draw in this
    ///      transaction, for a funding record to take ({takeDrawn}). Each
    ///      draw replaces the last: a funding step draws once and then
    ///      records it, so what left the row before that step (the owner's
    ///      own withdrawal, another funding) is never part of its record.
    function _noteDrawn(bytes32 k, uint256 amount) private {
        bytes32 w = keccak256(abi.encode(k, DRAWN_SLOT));
        assembly {
            tstore(w, amount)
        }
    }

    /// @notice Take the lending balance row `k`'s latest draw in this
    ///         transaction, at most `amount`: what a funding record may
    ///         claim. Never more than that draw gave up, and each draw backs
    ///         one record.
    function takeDrawn(bytes32 k, uint256 amount) internal returns (uint256 taken) {
        bytes32 w = keccak256(abi.encode(k, DRAWN_SLOT));
        uint256 drawn;
        assembly {
            drawn := tload(w)
        }
        taken = amount < drawn ? amount : drawn;
        assembly {
            tstore(w, 0)
        }
    }

    /**
     * @notice #4537 part B — open the basket lien of `class_` for `ref`: one
     *         row naming two or three ERC-20 assets, each with its amount and
     *         loan-to-value limit, each amount counted in that asset's
     *         `liened` figure. Refuses a key that already holds a lien, a
     *         class other than a borrower offer's set-aside or a loan's collateral, a
     *         count outside two to three, an asset named twice or zero,
     *         every amount zero, and an opening while an owner's commitment waits
     *         for the next new lien of the same class (it names one asset).
     */
    function openBasket(L.Layout storage l, uint8 class_, uint256 ref, LT.Leg[] memory legs)
        internal
        returns (bytes32 k)
    {
        k = LT.key(class_, ref);
        if (class_ != LT.OFFER_PRINCIPAL && class_ != LT.COLLATERAL) revert BasketLienLegsInvalid(k, 5);
        if (l.liens[k].class_ != LT.NONE) revert LienExists(k);
        uint256 n = legs.length;
        if (n < LT.BASKET_MIN_LEGS || n > LT.BASKET_MAX_LEGS) revert BasketLienLegsInvalid(k, 1);
        bytes32 slot = HELD_SLOT;
        bytes32 h;
        uint256 heldClass;
        assembly {
            h := tload(slot)
            heldClass := tload(add(slot, 1))
        }
        bytes32 under;
        LT.Obligation memory signed;
        if (h != bytes32(0) && heldClass == class_) {
            (under, signed) = _takeHeldBasket(l, slot, h, legs);
        }
        address[] memory assets = new address[](n);
        uint256[] memory amounts = new uint256[](n);
        uint16[] memory ltvs = new uint16[](n);
        uint256 total;
        for (uint256 i; i < n; ++i) {
            LT.Leg memory g = legs[i];
            if (g.asset == address(0)) revert BasketLienLegsInvalid(k, 3);
            for (uint256 j; j < i; ++j) {
                if (legs[j].asset == g.asset) revert BasketLienLegsInvalid(k, 2);
            }
            l.legs[k].push(g);
            l.liened[g.asset][0] += g.amount;
            total += g.amount;
            assets[i] = g.asset;
            amounts[i] = g.amount;
            ltvs[i] = g.ltvBps;
        }
        if (total == 0) revert BasketLienLegsInvalid(k, 4);
        LT.Lien storage r = l.liens[k];
        r.class_ = class_;
        r.openedAt = uint64(block.timestamp);
        r.stampedAt = uint64(block.timestamp);
        emit BasketLienOpened(k, class_, ref, assets, amounts, ltvs);
        if (under != bytes32(0)) {
            r.commitment = under;
            emit LienCommitted(k, under);
            if (class_ == LT.COLLATERAL) _signTerms(l, k, signed);
        }
    }

    /// @dev The held basket acceptance `h` for the basket lien about to open
    ///      with `legs`: refused unless the hold is a basket's, the lien names
    ///      exactly its legs (each asset and amount, in any order) and the
    ///      free balance covers every leg. Ends the hold, and returns the
    ///      commitment and the loan terms it signed.
    function _takeHeldBasket(L.Layout storage l, bytes32 slot, bytes32 h, LT.Leg[] memory legs)
        private
        returns (bytes32, LT.Obligation memory signed)
    {
        uint256 n;
        uint256 principal;
        uint256 packed;
        assembly {
            n := tload(add(slot, 7))
            principal := tload(add(slot, 5))
            packed := tload(add(slot, 6))
        }
        // A single-asset hold names one asset, never a basket.
        if (n == 0) revert BasketWhileHeld(h);
        address[] memory hAssets = new address[](n);
        uint256[] memory hAmounts = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            address a;
            uint256 amt;
            assembly {
                a := tload(add(slot, add(8, mul(i, 2))))
                amt := tload(add(slot, add(9, mul(i, 2))))
                tstore(add(slot, add(8, mul(i, 2))), 0)
                tstore(add(slot, add(9, mul(i, 2))), 0)
            }
            hAssets[i] = a;
            hAmounts[i] = amt;
        }
        assembly {
            tstore(slot, 0)
            tstore(add(slot, 1), 0)
            tstore(add(slot, 5), 0)
            tstore(add(slot, 6), 0)
            tstore(add(slot, 7), 0)
        }
        if (legs.length != n) revert BasketHeldMismatch(h, address(0), 0);
        for (uint256 i; i < n; ++i) {
            LT.Leg memory g = legs[i];
            uint256 j;
            while (j < n && (hAssets[j] != g.asset || hAmounts[j] != g.amount)) ++j;
            if (j == n) revert BasketHeldMismatch(h, g.asset, g.amount);
            uint256 free = L.freeOf(l, g.asset, 0);
            if (free < g.amount) revert CommitmentNotFree(h, free, g.amount);
        }
        signed = LT.Obligation({
            principal: principal,
            rateBps: uint32(packed),
            termSecs: uint32(packed >> 32),
            fullTermMin: (packed >> 64) & 1 == 1
        });
        return (h, signed);
    }

    /// @dev One leg of the basket lien `k`, named by its asset: raise or lower
    ///      it and that asset's `liened` figure. An asset the lien does not
    ///      name is refused (its assets are fixed at opening). An offer's lien
    ///      ends, row and legs, when every leg is zero.
    function _adjustLeg(
        L.Layout storage l,
        bytes32 k,
        uint8 class_,
        uint256 ref,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bool up
    ) private {
        LT.Leg[] storage legs = l.legs[k];
        uint256 n = legs.length;
        uint256 i;
        while (i < n && legs[i].asset != asset) ++i;
        if (i == n || tokenId != 0) revert LienMismatch(k, asset, tokenId);
        uint256 cur = legs[i].amount;
        uint256 next;
        if (up) {
            next = cur + amount;
            l.liened[asset][0] += amount;
        } else {
            if (amount > cur) revert LienUnderflow(k, amount, cur);
            next = cur - amount;
            uint256 agg = l.liened[asset][0];
            if (amount > agg) revert LedgerUnderflow(LIENED, asset, 0, amount, agg);
            l.liened[asset][0] = agg - amount;
        }
        legs[i].amount = next;
        emit LienChanged(k, class_, ref, asset, 0, next);
        // A loan's lien stands until it is ended by name ({adjust}).
        if (next != 0 || class_ == LT.COLLATERAL) return;
        for (uint256 j; j < n; ++j) {
            if (legs[j].amount != 0) return;
        }
        delete l.legs[k];
        delete l.liens[k];
    }
}
