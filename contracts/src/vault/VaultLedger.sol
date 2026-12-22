// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLedgerStorage as L} from "./LibVaultLedgerStorage.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibVaultLienTypes as LT} from "./LibVaultLienTypes.sol";
import {LibVaultLienRows as R} from "./LibVaultLienRows.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @dev The vault reads it runs on itself, through its own entries.
interface ILedgerVaultSelf {
    function vaultDiamond() external view returns (address);
}

/**
 * @title  VaultLedger
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B3 — the one writer of a vault's balance record
 *         (`LibVaultLedgerStorage`). Every vault delegatecalls this code
 *         through its `ledger` entry, so it writes the calling vault's own
 *         storage; called directly it refuses. Its address is fixed in the
 *         vault code, like `VaultProtection`, so changing these rules is new
 *         vault code through the beacon's delay.
 * @dev    Stateless and not upgradeable. In this first part of B3 every write
 *         comes from the vault's Diamond, which books what it moves in and
 *         out exactly as it booked its own copies before. Later parts move
 *         the bookings into the vault's own steps (its pulls, its outflows,
 *         its receipts), and the liens onto owner-authorized commitments.
 */
contract VaultLedger {
    /// @notice The four figures of the record a write may move.
    uint8 internal constant TRACKED = 0;
    uint8 internal constant LIENED = 1;
    uint8 internal constant HELD = 2;

    /// @dev This contract's own address, to refuse a direct call.
    address internal immutable SELF;

    /// @notice A write reached this code outside a vault's delegatecall.
    error NotDelegateCall();
    /// @notice A write not made by the vault's Diamond.
    error LedgerNotDiamond(address caller);
    /// @notice A figure other than tracked, liened or held.
    error LedgerFigureUnknown(uint8 figure);
    /// @notice A decrease larger than the figure: the bookings upstream have
    ///         drifted, so the write refuses loudly instead of saturating.
    /// @notice An outflow to the owner asked for more than this vault's own
    ///         balance record shows as free.
    error OutflowExceedsFree(address asset, uint256 tokenId, uint256 requested, uint256 free);
    error LedgerUnderflow(uint8 figure, address asset, uint256 tokenId, uint256 requested, uint256 available);

    /// @notice The Diamond's statement of the loan behind the collateral lien
    ///         `key` disagrees with what the vault holds for it (#3379 B3 part
    ///         2c-3c). `field`: 1 principal above the signed most, 2 rate
    ///         above the signed rate, 3 another term, 4 another full-term
    ///         choice, 5 late-fee cap above the most a loan may carry, 6 fees
    ///         the signed terms do not allow, 7 a take before the term ends,
    ///         8 a loan-to-value limit above 100%, 9 no position token for
    ///         the owner's side. `held` is the vault's figure, `stated` the
    ///         Diamond's.
    error CollateralTermsDiffer(bytes32 key, uint8 field, uint256 held, uint256 stated);
    /// @notice The collateral lien `key` already records its loan's terms:
    ///         they are stated once, at the loan's opening.
    error CollateralTermsSetAlready(bytes32 key);

    /// @notice What this vault code binds a collateral lien to (#3379 B3
    ///         part 2c-3c), read by the launch check: 1 = a lien opened under
    ///         the owner's accepted commitment records the loan terms it
    ///         signed, and the Diamond's statement of the loan must agree;
    ///         a lien opened without one still takes the Diamond's statement
    ///         alone. 2 (a later #3379 B3 step) will mean every collateral lien is bound to
    ///         the owner's signed terms. A main network needs 2.
    uint8 public constant COLLATERAL_TERMS_RULE = 1;
    /// @notice The renewal terms rule this code applies, read by the launch
    ///         check: 1 = every renewal of a lending balance is made here,
    ///         within the terms its owner signed ({lienRenew}).
    uint8 public constant RENEWAL_TERMS_RULE = 1;

    /// @notice The collateral lien `key` records these signed terms.
    event CollateralLienTerms(
        bytes32 indexed key,
        uint256 principalOwed,
        uint32 highestRateBps,
        uint32 termSecs,
        bool fullTermMin,
        uint256 lateFeeCap,
        uint256 feesAllowed,
        uint64 earliestTake
    );
    /// @notice The principal the collateral lien `key` records as owed moved
    ///         to `principalOwed`; `interestBound` is the bound stamped then.
    event LienPrincipalOwed(bytes32 indexed key, uint256 principalOwed, uint256 interestBound);

    /// @notice Of what the loan `loanId` returned, `interest` was not set aside
    ///         again: the terms the owner of the lending balance row `key`
    ///         signed do not renew interest. It is free in this vault.
    event LienInterestLeft(bytes32 indexed key, uint256 indexed loanId, uint256 interest);

    constructor() {
        SELF = address(this);
    }

    /**
     * @notice #3379 B3 part 2 — raise or lower the lien of `class_` for
     *         `ref` in this vault, and the `liened` figure with it, in one
     *         step (`LibVaultLienRows.adjust`, the one rule). The first raise
     *         opens the row; a lowering to zero deletes it. Only the vault's
     *         Diamond.
     */
    function lienAdjust(uint8 class_, uint256 ref, address asset, uint256 tokenId, uint256 amount, bool up)
        external
    {
        _write();
        // #3379 B3 part 2c-2 — a new lien of the class an owner's commitment
        // holds for in this transaction (an accept's collateral) opens under
        // that commitment, as exactly what it names.
        R.adjustOrOpenHeld(L.layout(), class_, ref, asset, tokenId, amount, up);
    }

    /**
     * @notice Move this vault's lien of `class_` from `fromRef` to `toRef`
     *         whole, terms and all: a refinance whose new loan carries the old
     *         loan's collateral unchanged. Only the vault's Diamond.
     */
    function lienRekey(uint8 class_, uint256 fromRef, uint256 toRef) external {
        _write();
        L.Layout storage l = L.layout();
        bytes32 from = LT.key(class_, fromRef);
        bytes32 to = LT.key(class_, toRef);
        LT.Lien memory r = l.liens[from];
        if (r.class_ == LT.NONE) revert R.LienMissing(from);
        if (l.liens[to].class_ != LT.NONE) revert R.LienExists(to);
        l.liens[to] = r;
        delete l.liens[from];
        LT.Leg[] storage legs = l.legs[from];
        uint256 n = legs.length;
        if (n == 0) {
            emit R.LienChanged(from, class_, fromRef, r.asset, r.tokenId, 0);
            emit R.LienChanged(to, class_, toRef, r.asset, r.tokenId, r.amount);
            return;
        }
        // #4537 part B — a basket's lien moves with all its legs.
        for (uint256 i; i < n; ++i) {
            LT.Leg memory g = legs[i];
            l.legs[to].push(g);
            emit R.LienChanged(from, class_, fromRef, g.asset, 0, 0);
            emit R.LienChanged(to, class_, toRef, g.asset, 0, g.amount);
        }
        delete l.legs[from];
    }

    /**
     * @notice #4537 part B — open the basket lien of `class_` for `ref` in
     *         this vault: one lien naming two or three ERC-20 assets, each
     *         with its amount and loan-to-value limit
     *         (`LibVaultLienRows.openBasket`, the one rule). Later changes to
     *         a leg are `lienAdjust` naming that leg's asset; an asset the
     *         lien does not name is refused. Only the vault's Diamond; the
     *         binding of a basket's lien to the owner's signed commitment is
     *         a later #3379 B3 step.
     */
    function lienOpenBasket(uint8 class_, uint256 ref, LT.Leg[] calldata legs) external {
        _write();
        R.openBasket(L.layout(), class_, ref, legs);
    }

    /// @notice The assets, amounts and limits of this vault's basket lien of
    ///         `class_` for `ref` (empty for a lien that is not a basket's).
    function basketLegsOf(uint8 class_, uint256 ref) external view returns (LT.Leg[] memory) {
        return L.layout().legs[LT.key(class_, ref)];
    }

    /**
     * @notice Record the terms of the loan behind the collateral lien for
     *         `loanId` (§3.7.2 item 3), stated by the Diamond once, when the
     *         loan opens: the principal owed, the rate, the term and its
     *         full-term minimum, the late-fee cap and fees as amounts, the
     *         earliest time the collateral may be taken, the loan-to-value
     *         limit and both sides' position tokens. The interest bound
     *         starts at zero from now. Only the vault's Diamond, on an open
     *         lien that records no terms yet.
     *
     *         A lien opened under the owner's accepted commitment already
     *         records the terms the owner signed (#3379 B3 part 2c-3c), and
     *         the statement must be that loan: principal at most the signed
     *         amount (a ranged fill may lend less; the lien then records the
     *         principal lent), rate at most the signed one (the lien keeps
     *         the signed rate, the highest the loan may reach), the same term
     *         and full-term choice, no fees, and no take before the term ends.
     *         Every statement keeps the late-fee cap within the most a loan
     *         may carry on its principal and the loan-to-value limit at or
     *         under 100%, and names the owner's position token.
     */
    function setCollateralTerms(uint256 loanId, LT.Lien calldata terms) external {
        _write();
        bytes32 k = LT.key(LT.COLLATERAL, loanId);
        LT.Lien storage r = L.layout().liens[k];
        if (r.class_ != LT.COLLATERAL) revert R.LienMissing(k);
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
            // The row opened with the loan, so its term ends `termSecs` on.
            uint256 termEnd = uint256(r.openedAt) + r.termSecs;
            if (terms.earliestTake < termEnd) revert CollateralTermsDiffer(k, 7, termEnd, terms.earliestTake);
        } else {
            r.highestRateBps = terms.highestRateBps;
            r.termSecs = terms.termSecs;
            r.fullTermMin = terms.fullTermMin;
            r.termsFrom = LT.TERMS_STATED;
        }
        uint256 lateCap = _ceilBps(terms.principalOwed, LT.LATE_FEE_CAP_BPS);
        if (terms.lateFeeCap > lateCap) revert CollateralTermsDiffer(k, 5, lateCap, terms.lateFeeCap);
        if (terms.ltvBps > LT.BPS) revert CollateralTermsDiffer(k, 8, LT.BPS, terms.ltvBps);
        if (terms.ownToken == 0) revert CollateralTermsDiffer(k, 9, 0, 0);
        r.ownToken = terms.ownToken;
        r.otherToken = terms.otherToken;
        r.principalOwed = terms.principalOwed;
        r.interestBound = 0;
        r.stampedAt = uint64(block.timestamp);
        r.feesAllowed = terms.feesAllowed;
        r.lateFeeCap = terms.lateFeeCap;
        r.earliestTake = terms.earliestTake;
        r.ltvBps = terms.ltvBps;
        emit CollateralLienTerms(
            k,
            terms.principalOwed,
            r.highestRateBps,
            r.termSecs,
            r.fullTermMin,
            terms.lateFeeCap,
            terms.feesAllowed,
            terms.earliestTake
        );
    }

    /// @dev `amount` x `bps` / 10,000, rounded up: a bound never rounds below.
    function _ceilBps(uint256 amount, uint256 bps) private pure returns (uint256) {
        uint256 num = amount * bps;
        return num == 0 ? 0 : (num - 1) / LT.BPS + 1;
    }

    /// @notice Move the principal the collateral lien for `loanId` records as
    ///         owed, stamping the interest bound. Only the vault's Diamond.
    function setPrincipalOwed(uint256 loanId, uint256 principalOwed) external {
        _write();
        bytes32 k = LT.key(LT.COLLATERAL, loanId);
        LT.Lien storage r = L.layout().liens[k];
        if (r.class_ != LT.COLLATERAL) revert R.LienMissing(k);
        LT.Lien memory m = r;
        LT.restamp(m, principalOwed, block.timestamp);
        r.interestBound = m.interestBound;
        r.principalOwed = principalOwed;
        r.stampedAt = m.stampedAt;
        emit LienPrincipalOwed(k, principalOwed, m.interestBound);
    }

    /// @notice #3379 B3 part 2c-3b — the lending balance row for `asset`
    ///         funded the loan `loanId` with `drew` (what the row gave up for
    ///         it in this transaction).
    event LienFunded(bytes32 indexed key, uint256 indexed loanId, uint256 drew);
    /// @notice The funding record of `loanId` ended with `owedLeft` of what
    ///         it drew not renewed: no longer owed to the row.
    event LienFundingClosed(bytes32 indexed key, uint256 indexed loanId, uint256 owedLeft);
    /// @notice `principal` of what the loan `loanId` returned was paid out to
    ///         its holder rather than renewed: no longer owed to the row.
    event LienReturnPaid(bytes32 indexed key, uint256 indexed loanId, uint256 principal);
    /// @notice `amount` of what the row gave up for the loan `loanId` was
    ///         received by its holder as an advance (`taken`), or the holder
    ///         repaid that much of the advance from their own money.
    event LienAdvanceBooked(bytes32 indexed key, uint256 indexed loanId, uint256 amount, bool taken);
    /// @notice `amount` of the loan's principal arrived for the lender side.
    event LienPrincipalBack(bytes32 indexed key, uint256 indexed loanId, uint256 amount);
    /// @notice The advance principal the row has out on the loan `loanId` is
    ///         now `owed`.
    event LienAdvanceOwed(bytes32 indexed key, uint256 indexed loanId, uint256 owed);

    /**
     * @notice #3379 B3 part 2c-3b — record that this vault's lending balance
     *         in `asset` funded the loan `loanId`: what the row gave up for
     *         it in THIS transaction, at most `amount`. The vault takes the
     *         figure from its own note of the row's latest draw, so a record never
     *         claims more than left the row, and each draw backs one record.
     *         A loan already recorded, or no draw, records nothing more. Only
     *         the vault's Diamond, at the step that puts a loan in a slot.
     *         `face` is the loan's outstanding principal then: what the row
     *         paid buys that much of the loan's principal.
     *
     *         `positionTokenId` is the lender position the funding bought,
     *         and names the record. When a loan's record ended earlier in
     *         THIS transaction and the same position is put back in a slot
     *         (a move between slots, as a collateral swap makes), it gets
     *         that record back exactly as it was, whatever else left the row
     *         in the transaction: a move neither ends nor changes what the
     *         loan drew. A loan sold and bought back is a new position, so it
     *         opens a new record from its own draw.
     */
    function lienFunded(address asset, uint256 loanId, uint256 positionTokenId, uint256 amount, uint256 face)
        external
    {
        _write();
        L.Layout storage l = L.layout();
        if (l.funded[loanId].key != bytes32(0)) return;
        bytes32 k = LT.key(LT.LENDING_MANDATE, uint256(uint160(asset)));
        LT.Funded memory was = _closedThisTx(loanId);
        if (was.key == k && was.position == positionTokenId) {
            l.funded[loanId] = was;
            l.owedOut[k] += was.drew - was.renewed - was.advanced;
            emit LienFunded(k, loanId, was.drew);
            return;
        }
        uint256 drew = R.takeDrawn(k, amount);
        if (drew == 0) return;
        l.funded[loanId] = LT.Funded({
            key: k, drew: drew, renewed: 0, face: face, advanced: 0, back: 0, position: positionTokenId
        });
        l.owedOut[k] += drew;
        emit LienFunded(k, loanId, drew);
    }

    /**
     * @notice #3379 B3 part 2c-3b — renew: set aside again, in the lending
     *         balance row for `asset`, `amount` that the loan `loanId` this
     *         row funded returned, without a fresh owner proof. Principal is
     *         at most the part of what the row gave up that has arrived back
     *         (the record's measured `back`, {lienPrincipalBack}, in
     *         proportion to `face`; on the last return also `finalPrincipal`,
     *         the principal the loan's final repayment paid), less
     *         the principal already accounted for (renewed, paid out by
     *         {lienReturnPaid}, or received as an advance, {lienAdvance});
     *         the rest is interest. Where the owner's terms do not renew
     *         interest, only the principal is set aside and the interest
     *         stays free in this vault ({LienInterestLeft}); a return with no
     *         principal in it is then refused. `setAside` is what the row
     *         took. The row widens only within its standing terms
     *         (`LibVaultLienRows.widenStanding`). `closes`: the loan's last
     *         return, which ends its record. Only the vault's Diamond.
     */
    function lienRenew(address asset, uint256 loanId, uint256 amount, uint256 finalPrincipal, bool closes)
        external
        returns (uint256 setAside)
    {
        _write();
        L.Layout storage l = L.layout();
        bytes32 k = LT.key(LT.LENDING_MANDATE, uint256(uint160(asset)));
        LT.Funded storage f = l.funded[loanId];
        if (f.key != k) revert R.StandingWidenRefused(k, 10);
        uint256 left = f.drew - f.renewed - f.advanced;
        uint256 principal = _principalBack(f, amount, closes ? finalPrincipal : 0);
        f.renewed += principal;
        uint256 owed = l.owedOut[k] - principal;
        if (closes) {
            owed -= left - principal;
            delete l.funded[loanId];
            emit LienFundingClosed(k, loanId, left - principal);
        }
        l.owedOut[k] = owed;
        setAside = amount;
        if (principal != 0 && amount > principal && !l.standing[k].renewInterest) {
            setAside = principal;
            emit LienInterestLeft(k, loanId, amount - principal);
        }
        R.widenStanding(l, LT.LENDING_MANDATE, uint256(uint160(asset)), loanId, asset, setAside, setAside > principal);
    }

    /**
     * @notice #3379 B3 part 2c-3b — `amount` the loan `loanId` this row
     *         funded returned was paid out to its holder, not renewed (a
     *         claim of what was held for the position while the loan is
     *         open). The principal in it, by the same rule as {lienRenew},
     *         counts as accounted for, so a later renewal can never count it
     *         as principal again, and leaves what the loan owes the row.
     *         Widens nothing. A loan with no record here is left as it is.
     *         Only the vault's Diamond.
     */
    function lienReturnPaid(address asset, uint256 loanId, uint256 amount) external {
        _write();
        L.Layout storage l = L.layout();
        bytes32 k = LT.key(LT.LENDING_MANDATE, uint256(uint160(asset)));
        LT.Funded storage f = l.funded[loanId];
        if (f.key != k) return;
        uint256 principal = _principalBack(f, amount, 0);
        if (principal == 0) return;
        f.renewed += principal;
        l.owedOut[k] -= principal;
        emit LienReturnPaid(k, loanId, principal);
    }

    /**
     * @notice #3379 B3 part 2c-3b — the holder of the loan `loanId` this row
     *         funded took an advance of `principal` of the loan's principal
     *         (`taken`), or repaid `principal` of an advance from their own
     *         money (not `taken`). What they received as an advance is
     *         principal back outside a renewal: the loan repays it to the
     *         advance, so no later renewal may count it as principal. Their
     *         own repayment of it undoes that, never below zero. Widens
     *         nothing. A loan with no record here is left as it is. Only the
     *         vault's Diamond.
     */
    function lienAdvance(address asset, uint256 loanId, uint256 principal, bool taken) external {
        _write();
        L.Layout storage l = L.layout();
        bytes32 k = LT.key(LT.LENDING_MANDATE, uint256(uint160(asset)));
        LT.Funded storage f = l.funded[loanId];
        if (f.key != k || f.face == 0 || principal == 0) return;
        uint256 part;
        if (taken) {
            // Rounded up: what counts as received never falls short.
            part = Math.mulDiv(principal, f.drew, f.face, Math.Rounding.Ceil);
            uint256 room = f.drew - f.renewed - f.advanced;
            if (part > room) part = room;
            f.advanced += part;
            l.owedOut[k] -= part;
        } else {
            part = Math.mulDiv(principal, f.drew, f.face);
            if (part > f.advanced) part = f.advanced;
            f.advanced -= part;
            l.owedOut[k] += part;
        }
        if (part != 0) emit LienAdvanceBooked(k, loanId, part, taken);
    }

    /**
     * @notice #3379 B3 part 2c-3b — the principal of an advance this vault's
     *         lending balance in `asset` funded against the loan `loanId`
     *         moved from `from` to `to`. A rise records what the row gave up
     *         for it in THIS transaction, from the vault's own note, at most
     *         the rise; a fall (paid, or closed short) takes it off, never
     *         below zero. What is out counts in the row's `owedOut`, so a
     *         renewal's ceiling covers advances as it covers loans. Never
     *         reverts on a fall. Only the vault's Diamond.
     */
    function lienAdvanceOwed(address asset, uint256 loanId, uint256 from, uint256 to) external {
        _write();
        L.Layout storage l = L.layout();
        bytes32 k = LT.key(LT.LENDING_MANDATE, uint256(uint160(asset)));
        LT.AdvanceOwed storage a = l.advanceOwed[loanId];
        if (to > from) {
            uint256 drew = R.takeDrawn(k, to - from);
            if (drew == 0) return;
            a.key = k;
            a.owed += drew;
            l.owedOut[k] += drew;
        } else {
            uint256 paid = from - to;
            if (paid > a.owed) paid = a.owed;
            if (paid == 0) return;
            a.owed -= paid;
            l.owedOut[a.key] -= paid;
        }
        emit LienAdvanceOwed(k, loanId, a.owed);
    }

    /**
     * @notice #3379 B3 part 2c-3b — `amount` of the principal of the loan
     *         `loanId` this row funded arrived for the lender side, as the
     *         step that booked the arrival measured it, for the lender
     *         position `positionTokenId` the payment was made to. A payment
     *         made to another position (one parked before the loan was sold)
     *         repays nothing this record funded and is not counted, also
     *         where the same owner bought the loan again. The one figure a
     *         renewal or a claim reads as principal back. Widens nothing and
     *         never reverts on a repayment: a loan with no record here is left
     *         as it is, and what is past `face` is not counted. Only the
     *         vault's Diamond.
     */
    function lienPrincipalBack(address asset, uint256 loanId, uint256 positionTokenId, uint256 amount) external {
        _write();
        bytes32 k = LT.key(LT.LENDING_MANDATE, uint256(uint160(asset)));
        LT.Funded storage f = L.layout().funded[loanId];
        if (f.key != k || f.position != positionTokenId) return;
        uint256 room = f.face - f.back;
        if (amount > room) amount = room;
        if (amount == 0) return;
        f.back += amount;
        emit LienPrincipalBack(k, loanId, amount);
    }

    /// @dev The principal in a return of `amount` from the loan `f` records:
    ///      what arrived (`f.back`, plus `finalPrincipal` on the last return,
    ///      at most `face`) returns `drew / face` of it each, rounded down,
    ///      less the principal already accounted for, never more than
    ///      `amount`. A loan bought below par returns the discount as
    ///      interest, spread over its repayments.
    ///
    ///      An advance's PRINCIPAL is netted here (`advanced`); its interest
    ///      is not, because it is a cost of the loan's interest, never of the
    ///      principal lent. Where a payment's own interest does not cover it,
    ///      later interest fills the gap: over the loan's life at most the
    ///      principal repaid less the advance's is renewed as principal, and
    ///      what the holder earned after the advance's interest stays free.
    function _principalBack(LT.Funded storage f, uint256 amount, uint256 finalPrincipal)
        private
        view
        returns (uint256)
    {
        uint256 face = f.face;
        if (face == 0) return 0;
        uint256 arrived = f.back;
        arrived = finalPrincipal > face - arrived ? face : arrived + finalPrincipal;
        uint256 back = Math.mulDiv(arrived, f.drew, face);
        uint256 done = f.renewed + f.advanced;
        uint256 room = back > done ? back - done : 0;
        return amount < room ? amount : room;
    }

    /**
     * @notice #3379 B3 part 2c-3b — the loan `loanId` left the slot its
     *         funding came from without a renewal (its lender claim, a sale,
     *         a takeover away): its record ends and what it still owed leaves
     *         the row's `owedOut`. Only ever shrinks. Only the vault's Diamond.
     */
    function lienFundingClosed(uint256 loanId) external {
        _write();
        L.Layout storage l = L.layout();
        LT.Funded memory f = l.funded[loanId];
        if (f.key == bytes32(0)) return;
        uint256 left = f.drew - f.renewed - f.advanced;
        l.owedOut[f.key] -= left;
        delete l.funded[loanId];
        _noteClosed(loanId, f);
        emit LienFundingClosed(f.key, loanId, left);
    }

    /// @notice The funding record of `loanId` in this vault (empty if none).
    function fundedOf(uint256 loanId) external view returns (LT.Funded memory) {
        return L.layout().funded[loanId];
    }

    /// @notice What the loans and advances this vault's lending balance in
    ///         `asset` funded still owe it, and its standing terms: the row's renewal room
    ///         is `renewCeiling` less the row and this.
    function owedOutOf(address asset) external view returns (uint256) {
        return L.layout().owedOut[LT.key(LT.LENDING_MANDATE, uint256(uint160(asset)))];
    }

    /// @notice The lien of `class_` for `ref` in this vault (an empty row if none).
    function lienOf(uint8 class_, uint256 ref) external view returns (LT.Lien memory) {
        return L.layout().liens[LT.key(class_, ref)];
    }

    /// @notice What the balance under the row of `class_` for `ref` stands
    ///         under: the owner's latest commitment for it and its renewal
    ///         terms (#3379 B3 part 2c-3a). Kept while the row is drawn to
    ///         zero.
    function standingOf(uint8 class_, uint256 ref) external view returns (LT.Standing memory) {
        return L.layout().standing[LT.key(class_, ref)];
    }

    /// @notice The most the loan behind this vault's collateral lien for
    ///         `loanId` can owe now (0 if this vault holds no such lien).
    function ceilingOf(uint256 loanId) external view returns (uint256) {
        return LT.ceiling(L.layout().liens[LT.key(LT.COLLATERAL, loanId)], block.timestamp);
    }

    /// @dev The transient record of a funding record ended in this
    ///      transaction ({lienFundingClosed}), keyed by loan.
    bytes32 private constant CLOSED_SLOT = keccak256("vaipakam.vault.ledger.fundingClosed");

    function _noteClosed(uint256 loanId, LT.Funded memory f) private {
        bytes32 slot = keccak256(abi.encode(CLOSED_SLOT, loanId));
        bytes32 key = f.key;
        uint256 drew = f.drew;
        uint256 renewed = f.renewed;
        uint256 face = f.face;
        uint256 advanced = f.advanced;
        uint256 back = f.back;
        uint256 position = f.position;
        assembly {
            tstore(slot, key)
            tstore(add(slot, 1), drew)
            tstore(add(slot, 2), renewed)
            tstore(add(slot, 3), face)
            tstore(add(slot, 4), advanced)
            tstore(add(slot, 5), back)
            tstore(add(slot, 6), position)
        }
    }

    function _closedThisTx(uint256 loanId) private returns (LT.Funded memory f) {
        bytes32 slot = keccak256(abi.encode(CLOSED_SLOT, loanId));
        bytes32 key;
        uint256 drew;
        uint256 renewed;
        uint256 face;
        uint256 advanced;
        uint256 back;
        uint256 position;
        assembly {
            key := tload(slot)
            drew := tload(add(slot, 1))
            renewed := tload(add(slot, 2))
            face := tload(add(slot, 3))
            advanced := tload(add(slot, 4))
            back := tload(add(slot, 5))
            position := tload(add(slot, 6))
            tstore(slot, 0)
        }
        f = LT.Funded({
            key: key, drew: drew, renewed: renewed, face: face, advanced: advanced, back: back, position: position
        });
    }

    /// @dev A write: by delegatecall from a vault, asked by its Diamond.
    function _write() private view {
        if (address(this) == SELF) revert NotDelegateCall();
        if (msg.sender != ILedgerVaultSelf(address(this)).vaultDiamond()) revert LedgerNotDiamond(msg.sender);
    }

    /**
     * @notice Move one figure of this vault's record for one holding.
     * @param figure  0 tracked, 1 liened, 2 held.
     * @param asset   The token.
     * @param tokenId The token id (0 for an ERC-20).
     * @param amount  How much.
     * @param up      True to raise the figure, false to lower it.
     */
    function adjust(uint8 figure, address asset, uint256 tokenId, uint256 amount, bool up) external {
        if (address(this) == SELF) revert NotDelegateCall();
        if (msg.sender != ILedgerVaultSelf(address(this)).vaultDiamond()) revert LedgerNotDiamond(msg.sender);
        if (amount == 0) return;
        L.Layout storage l = L.layout();
        if (figure > HELD) revert LedgerFigureUnknown(figure);
        mapping(address => mapping(uint256 => uint256)) storage m =
            figure == TRACKED ? l.tracked : figure == LIENED ? l.liened : l.held;
        uint256 cur = m[asset][tokenId];
        if (up) {
            m[asset][tokenId] = cur + amount;
        } else {
            if (amount > cur) revert LedgerUnderflow(figure, asset, tokenId, amount, cur);
            m[asset][tokenId] = cur - amount;
        }
    }

    /**
     * @notice This vault's balance record for one holding: what the platform
     *         put in, what liens hold, and what is held for a position. Read
     *         through the vault's `ledger` entry (a static call is enough).
     */
    function figures(address asset, uint256 tokenId)
        external
        view
        returns (uint256 tracked, uint256 liened, uint256 held)
    {
        L.Layout storage l = L.layout();
        return (l.tracked[asset][tokenId], l.liened[asset][tokenId], l.held[asset][tokenId]);
    }

    /**
     * @notice Refuse an outflow to the owner beyond what this vault's own
     *         record shows as free: what the platform put in, less what liens
     *         hold and what is held for positions, and for an ERC-20 no more
     *         than the vault's token balance less those two.
     */
    function requireOwnerFree(bool erc20, address asset, uint256 tokenId, uint256 amount) external view {
        L.Layout storage l = L.layout();
        uint256 free = L.freeOf(l, asset, tokenId);
        if (erc20) {
            uint256 taken = l.liened[asset][tokenId] + l.held[asset][tokenId];
            uint256 bal = IERC20(asset).balanceOf(address(this));
            uint256 room = bal > taken ? bal - taken : 0;
            if (room < free) free = room;
        }
        if (amount > free) revert OutflowExceedsFree(asset, tokenId, amount, free);
    }
}
