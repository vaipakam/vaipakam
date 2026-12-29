// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLedgerStorage as L} from "./LibVaultLedgerStorage.sol";
import {LibVaultLienTypes as LT} from "./LibVaultLienTypes.sol";
import {LibVaultLienRows as R} from "./LibVaultLienRows.sol";

/// @dev The vault read it runs on itself, through its own entry.
interface ILoanLienVaultSelf {
    function vaultDiamond() external view returns (address);
}

/**
 * @title  VaultLoanLiens
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B3 — the steps of a loan's collateral lien as a whole,
 *         in the vault that holds it. A loan's lien is one row, with its legs
 *         for a basket, and it lives as long as the loan's collateral is
 *         pledged. Its amounts move by `VaultLedger.lienAdjust`; a full draw
 *         leaves the row standing, terms and all, so a sale that fails puts
 *         the collateral back under the same row. The row itself changes in
 *         four named ways only:
 *
 *         - MOVE ({lienMoveOut}, {lienMoveIn}): the same loan, another vault
 *           of the platform. Everything is carried: amounts, terms, tokens,
 *           the owner's commitment, the interest bound and its time.
 *         - REPLACE ({lienReplace}): a refinance. The collateral stays; the
 *           row is a new loan's, with no terms until they are stated.
 *         - PAY ({lienFollow}, {restateCollateralTerms}): the principal, the
 *           lender's position token or the terms of the same loan changed.
 *         - END ({lienEnd}): the one step that deletes a loan's row.
 *
 * @dev    Stateless and not upgradeable. A vault reaches it only through its
 *         `ledger` entry: `VaultLedger` runs it, by delegatecall, for any
 *         entry it does not have. Every write is the vault's Diamond's.
 */
contract VaultLoanLiens {
    /// @notice The revision of the rules in this code: a loan's row changes by
    ///         the four named steps only. `VaultLedger` runs no other code.
    uint256 public constant LOAN_LIENS_RULE = 1;
    /// @dev This contract's own address, to refuse a direct call.
    address internal immutable SELF;

    /// @notice A write reached this code outside a vault's delegatecall.
    error NotDelegateCall();
    /// @notice A write not made by the vault's Diamond.
    error LedgerNotDiamond(address caller);
    /// @notice The Diamond's statement of the loan behind the collateral lien
    ///         `key` disagrees with what the vault holds for it (#3379 B3 part
    ///         2c-3c). `field`: 1 principal above the most the vault records,
    ///         2 rate above the signed rate, 3 another term, 4 another
    ///         full-term choice, 5 late-fee cap above the most a loan may
    ///         carry, 6 fees the signed terms do not allow, 7 a take before
    ///         the term ends, 8 a loan-to-value limit above 100%, 9 no
    ///         position token for the owner's side, or another one, 10
    ///         interest already owed on a loan the owner has just signed, 11
    ///         another position token for the other side. `held` is the
    ///         vault's figure, `stated` the Diamond's.
    error CollateralTermsDiffer(bytes32 key, uint8 field, uint256 held, uint256 stated);
    /// @notice The collateral lien `key` already records its loan's terms:
    ///         they are stated once, at the loan's opening.
    error CollateralTermsSetAlready(bytes32 key);
    /// @notice The Diamond ended the lien `key` naming `stated` of an asset
    ///         the lien holds `held` of (`leg`: the basket leg, 0 for a single
    ///         collateral), or naming another number of assets (`leg` is then
    ///         the number the lien names, and both figures are zero).
    error LienEndMismatch(bytes32 key, uint256 leg, uint256 held, uint256 stated);

    /// @notice The collateral lien `key` records these terms.
    event CollateralLienTerms(
        bytes32 indexed key,
        uint256 principalOwed,
        uint32 highestRateBps,
        uint32 termSecs,
        bool fullTermMin,
        uint256 lateFeeCap,
        uint256 feesAllowed,
        uint64 earliestTake,
        uint256 interestBound,
        uint16 ltvBps
    );
    /// @notice The principal the collateral lien `key` records as owed moved
    ///         to `principalOwed`; `interestBound` is the bound stamped then.
    event LienPrincipalOwed(bytes32 indexed key, uint256 principalOwed, uint256 interestBound);
    /// @notice The other side of the loan behind the lien `key` is now the
    ///         position token `otherToken`.
    event LienOtherToken(bytes32 indexed key, uint256 otherToken);
    /// @notice The lien `key` ended: its row is gone from this vault, and
    ///         nothing is held under it any more.
    event LienEnded(bytes32 indexed key);
    /// @notice The lien `key` left this vault for the vault of another holder
    ///         of the same loan side, whole.
    event LienMovedOut(bytes32 indexed key);
    /// @notice The lien `key` arrived here from the vault `fromVault`, whole.
    event LienMovedIn(bytes32 indexed key, address indexed fromVault);
    /// @notice The lien `fromKey` ended and the same collateral stands under
    ///         `toKey`, a new loan's lien.
    event LienReplaced(bytes32 indexed fromKey, bytes32 indexed toKey);

    constructor() {
        SELF = address(this);
    }

    // ─── END ────────────────────────────────────────────────────────────

    /**
     * @notice End the collateral lien of `loanId`: release what is left under
     *         it and delete its row and legs. The one step that deletes a
     *         loan's row. `left` is what the Diamond's own record says is
     *         still under it, one figure for a single collateral or one per
     *         leg in the basket's order; another figure than the vault's
     *         refuses, so the two records can never part unseen. A lien this
     *         vault does not hold is left as it is when nothing is stated
     *         under it. Only the vault's Diamond.
     */
    function lienEnd(uint256 loanId, uint256[] calldata left) external {
        _write();
        L.Layout storage l = L.layout();
        bytes32 k = LT.key(LT.COLLATERAL, loanId);
        if (l.liens[k].class_ == LT.NONE) {
            for (uint256 i; i < left.length; ++i) {
                if (left[i] != 0) revert R.LienMissing(k);
            }
            return;
        }
        LT.Leg[] storage legs = l.legs[k];
        uint256 n = legs.length;
        if (left.length != (n == 0 ? 1 : n)) revert LienEndMismatch(k, n, 0, 0);
        for (uint256 i; i < left.length; ++i) {
            uint256 has = n == 0 ? l.liens[k].amount : legs[i].amount;
            if (has != left[i]) revert LienEndMismatch(k, i, has, left[i]);
        }
        _remove(l, k, loanId);
        emit LienEnded(k);
    }

    // ─── MOVE ───────────────────────────────────────────────────────────

    /**
     * @notice The first half of a lien's move to the vault of the loan side's
     *         new holder: this vault's own row and legs, exactly as they
     *         stand, which end here. Empty when this vault holds no lien for
     *         `loanId`. The Diamond's one host carries the bytes to
     *         {lienMoveIn} in the same transaction without reading them.
     *         Only the vault's Diamond.
     */
    function lienMoveOut(uint256 loanId) external returns (bytes memory row) {
        _write();
        L.Layout storage l = L.layout();
        bytes32 k = LT.key(LT.COLLATERAL, loanId);
        if (l.liens[k].class_ == LT.NONE) return row;
        (LT.Lien memory r, LT.Leg[] memory legs) = _remove(l, k, loanId);
        emit LienMovedOut(k);
        return abi.encode(r, legs);
    }

    /**
     * @notice The second half: the lien of `loanId` stands here, as the vault
     *         `fromVault` held it. Nothing in it changes, the interest bound
     *         and its time included. Refused when this vault already holds a
     *         lien for the loan, or when the row is not a collateral lien's.
     *         Only the vault's Diamond.
     */
    function lienMoveIn(uint256 loanId, address fromVault, bytes calldata row) external {
        _write();
        L.Layout storage l = L.layout();
        bytes32 k = LT.key(LT.COLLATERAL, loanId);
        (LT.Lien memory r, LT.Leg[] memory legs) = abi.decode(row, (LT.Lien, LT.Leg[]));
        if (r.class_ != LT.COLLATERAL) revert R.LienClassUnknown(r.class_);
        _insert(l, k, loanId, r, legs);
        emit LienMovedIn(k, fromVault);
    }

    // ─── REPLACE ────────────────────────────────────────────────────────

    /**
     * @notice A refinance that keeps the collateral where it is: the lien of
     *         `fromLoan` ends and the same amounts stand under a new row for
     *         `toLoan`, opened now. The new row carries no term, token,
     *         commitment or interest of the old loan; the Diamond states the
     *         new loan's in the same step ({setCollateralTerms}). Only the
     *         vault's Diamond.
     */
    function lienReplace(uint256 fromLoan, uint256 toLoan) external {
        _write();
        L.Layout storage l = L.layout();
        bytes32 from = LT.key(LT.COLLATERAL, fromLoan);
        bytes32 to = LT.key(LT.COLLATERAL, toLoan);
        if (l.liens[from].class_ == LT.NONE) revert R.LienMissing(from);
        (LT.Lien memory was, LT.Leg[] memory legs) = _remove(l, from, fromLoan);
        LT.Lien memory r;
        r.class_ = LT.COLLATERAL;
        r.asset = was.asset;
        r.tokenId = was.tokenId;
        r.amount = was.amount;
        r.openedAt = uint64(block.timestamp);
        r.stampedAt = uint64(block.timestamp);
        _insert(l, to, toLoan, r, legs);
        emit LienReplaced(from, to);
    }

    // ─── The loan's terms ───────────────────────────────────────────────

    /**
     * @notice Record the terms of the loan behind the collateral lien for
     *         `loanId` (§3.7.2 item 3), stated by the Diamond once per row:
     *         the principal owed, the interest already owed on it, the rate,
     *         the term and its full-term minimum, the late-fee cap and fees
     *         as amounts, the earliest time the collateral may be taken, the
     *         loan-to-value limit and both sides' position tokens. Only the
     *         vault's Diamond, on an open lien that records no terms yet.
     *
     *         A lien opened under the owner's accepted commitment already
     *         records the terms the owner signed (#3379 B3 part 2c-3c), and
     *         the statement must be that loan: principal at most the signed
     *         amount (a ranged fill may lend less; the lien then records the
     *         principal lent), rate at most the signed one (the lien keeps
     *         the signed rate, the highest the loan may reach), the same term
     *         and full-term choice, no interest owed yet, no fees, and no
     *         take before the term ends. Every statement keeps the late-fee
     *         cap within the most a loan may carry on its principal and the
     *         loan-to-value limit at or under 100%, and names the owner's
     *         position token.
     */
    function setCollateralTerms(uint256 loanId, LT.Lien calldata terms) external {
        _write();
        (bytes32 k, LT.Lien storage r) = _row(loanId);
        if (r.ownToken != 0) revert CollateralTermsSetAlready(k);
        if (r.termsFrom == LT.TERMS_SIGNED) {
            if (terms.principalOwed > r.principalOwed) revert CollateralTermsDiffer(k, 1, r.principalOwed, terms.principalOwed);
            if (terms.highestRateBps > r.highestRateBps) {
                revert CollateralTermsDiffer(k, 2, r.highestRateBps, terms.highestRateBps);
            }
            if (terms.termSecs != r.termSecs) revert CollateralTermsDiffer(k, 3, r.termSecs, terms.termSecs);
            if (terms.fullTermMin != r.fullTermMin) {
                revert CollateralTermsDiffer(k, 4, r.fullTermMin ? 1 : 0, terms.fullTermMin ? 1 : 0);
            }
            if (terms.feesAllowed != 0) revert CollateralTermsDiffer(k, 6, 0, terms.feesAllowed);
            if (terms.interestBound != 0) revert CollateralTermsDiffer(k, 10, 0, terms.interestBound);
            // The row opened with the loan, so its term ends `termSecs` on.
            uint256 termEnd = uint256(r.openedAt) + r.termSecs;
            if (terms.earliestTake < termEnd) revert CollateralTermsDiffer(k, 7, termEnd, terms.earliestTake);
            _record(k, r, terms, r.highestRateBps, 0);
        } else {
            r.termSecs = terms.termSecs;
            r.fullTermMin = terms.fullTermMin;
            r.termsFrom = LT.TERMS_STATED;
            _record(k, r, terms, terms.highestRateBps, terms.interestBound);
        }
    }

    /**
     * @notice The same loan runs on new terms (an extension, or a change both
     *         sides agreed): record them on its standing row. The loan, its
     *         two position tokens and the owner's commitment stay; the
     *         principal may not be above what the row records. The interest
     *         owed so far is the lower of what the vault itself bounds up to
     *         now and what the Diamond states is unpaid, so a statement can
     *         only lower it. The row's terms are the Diamond's statement from
     *         here on. Only the vault's Diamond.
     */
    function restateCollateralTerms(uint256 loanId, LT.Lien calldata terms) external {
        _write();
        (bytes32 k, LT.Lien storage r) = _row(loanId);
        if (terms.ownToken != r.ownToken) revert CollateralTermsDiffer(k, 9, r.ownToken, terms.ownToken);
        if (terms.otherToken != r.otherToken) revert CollateralTermsDiffer(k, 11, r.otherToken, terms.otherToken);
        if (terms.principalOwed > r.principalOwed) revert CollateralTermsDiffer(k, 1, r.principalOwed, terms.principalOwed);
        uint256 bound = r.interestBound + LT.segmentInterest(r, block.timestamp);
        if (terms.interestBound < bound) bound = terms.interestBound;
        r.termSecs = terms.termSecs;
        r.fullTermMin = terms.fullTermMin;
        r.termsFrom = LT.TERMS_STATED;
        _record(k, r, terms, terms.highestRateBps, bound);
    }

    // ─── PAY ────────────────────────────────────────────────────────────

    /**
     * @notice Keep the lien of `loanId` on its loan: the principal still
     *         owed, and the lender side's position token, as they stand now.
     *         A change of the principal stamps the interest bound first; a
     *         change of the token alone stamps nothing. A lien this vault
     *         does not hold, or one whose terms are not stated yet, is left
     *         as it is: it never stops a repayment. Only the vault's Diamond.
     */
    function lienFollow(uint256 loanId, uint256 principalOwed, uint256 otherToken) external {
        _write();
        bytes32 k = LT.key(LT.COLLATERAL, loanId);
        LT.Lien storage r = L.layout().liens[k];
        if (r.ownToken == 0) return;
        if (r.otherToken != otherToken) {
            r.otherToken = otherToken;
            emit LienOtherToken(k, otherToken);
        }
        if (r.principalOwed == principalOwed) return;
        LT.Lien memory m = r;
        LT.restamp(m, principalOwed, block.timestamp);
        r.interestBound = m.interestBound;
        r.principalOwed = principalOwed;
        r.stampedAt = m.stampedAt;
        emit LienPrincipalOwed(k, principalOwed, m.interestBound);
    }

    /// @notice The most the loan behind this vault's collateral lien for
    ///         `loanId` can owe now (0 if this vault holds no such lien).
    function ceilingOf(uint256 loanId) external view returns (uint256) {
        return LT.ceiling(L.layout().liens[LT.key(LT.COLLATERAL, loanId)], block.timestamp);
    }

    // ─── Shared ─────────────────────────────────────────────────────────

    /// @dev The standing row of `loanId`, or `LienMissing`.
    function _row(uint256 loanId) private view returns (bytes32 k, LT.Lien storage r) {
        k = LT.key(LT.COLLATERAL, loanId);
        r = L.layout().liens[k];
        if (r.class_ != LT.COLLATERAL) revert R.LienMissing(k);
    }

    /// @dev The part every statement of terms shares: the limits no loan may
    ///      pass, then the figures, stamped now.
    function _record(bytes32 k, LT.Lien storage r, LT.Lien calldata terms, uint32 rateBps, uint256 interestBound)
        private
    {
        uint256 lateCap = _ceilBps(terms.principalOwed, LT.LATE_FEE_CAP_BPS);
        if (terms.lateFeeCap > lateCap) revert CollateralTermsDiffer(k, 5, lateCap, terms.lateFeeCap);
        if (terms.ltvBps > LT.BPS) revert CollateralTermsDiffer(k, 8, LT.BPS, terms.ltvBps);
        if (terms.ownToken == 0) revert CollateralTermsDiffer(k, 9, 0, 0);
        r.ownToken = terms.ownToken;
        r.otherToken = terms.otherToken;
        r.principalOwed = terms.principalOwed;
        r.interestBound = interestBound;
        r.stampedAt = uint64(block.timestamp);
        r.highestRateBps = rateBps;
        r.feesAllowed = terms.feesAllowed;
        r.lateFeeCap = terms.lateFeeCap;
        r.earliestTake = terms.earliestTake;
        r.ltvBps = terms.ltvBps;
        emit CollateralLienTerms(
            k,
            terms.principalOwed,
            rateBps,
            terms.termSecs,
            terms.fullTermMin,
            terms.lateFeeCap,
            terms.feesAllowed,
            terms.earliestTake,
            interestBound,
            terms.ltvBps
        );
    }

    /// @dev Take the lien `k` out of this vault, whole: its row and legs, and
    ///      its amounts off the `liened` figures. The one place a loan's row
    ///      is deleted.
    function _remove(L.Layout storage l, bytes32 k, uint256 loanId)
        private
        returns (LT.Lien memory r, LT.Leg[] memory legs)
    {
        r = l.liens[k];
        legs = l.legs[k];
        delete l.liens[k];
        delete l.legs[k];
        if (legs.length == 0) {
            l.liened[r.asset][r.tokenId] -= r.amount;
            emit R.LienChanged(k, LT.COLLATERAL, loanId, r.asset, r.tokenId, 0);
        }
        for (uint256 i; i < legs.length; ++i) {
            l.liened[legs[i].asset][0] -= legs[i].amount;
            emit R.LienChanged(k, LT.COLLATERAL, loanId, legs[i].asset, 0, 0);
        }
    }

    /// @dev The mirror of {_remove}: the lien `k` stands here as `r` and
    ///      `legs`. Refuses a key that already holds a lien.
    function _insert(L.Layout storage l, bytes32 k, uint256 loanId, LT.Lien memory r, LT.Leg[] memory legs) private {
        if (l.liens[k].class_ != LT.NONE) revert R.LienExists(k);
        l.liens[k] = r;
        if (legs.length == 0) {
            l.liened[r.asset][r.tokenId] += r.amount;
            emit R.LienChanged(k, LT.COLLATERAL, loanId, r.asset, r.tokenId, r.amount);
        }
        for (uint256 i; i < legs.length; ++i) {
            l.legs[k].push(legs[i]);
            l.liened[legs[i].asset][0] += legs[i].amount;
            emit R.LienChanged(k, LT.COLLATERAL, loanId, legs[i].asset, 0, legs[i].amount);
        }
    }

    /// @dev `amount` x `bps` / 10,000, rounded up: a bound never rounds below.
    function _ceilBps(uint256 amount, uint256 bps) private pure returns (uint256) {
        uint256 num = amount * bps;
        return num == 0 ? 0 : (num - 1) / LT.BPS + 1;
    }

    /// @dev Only the vault's Diamond, and only inside a vault's delegatecall.
    function _write() private view {
        if (address(this) == SELF) revert NotDelegateCall();
        if (msg.sender != ILoanLienVaultSelf(address(this)).vaultDiamond()) revert LedgerNotDiamond(msg.sender);
    }
}
