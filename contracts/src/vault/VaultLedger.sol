// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLedgerStorage as L} from "./LibVaultLedgerStorage.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibVaultLienTypes as LT} from "./LibVaultLienTypes.sol";
import {LibVaultLienRows as R} from "./LibVaultLienRows.sol";

/// @dev The vault reads it runs on itself, through its own entries.
interface ILedgerVaultSelf {
    function vaultDiamond() external view returns (address);
    function vaultOwner() external view returns (address);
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

    /**
     * @notice #3379 B3 part 2c-3b — record that this vault's lending balance
     *         in `asset` funded the loan `loanId`: what the row gave up for
     *         it in THIS transaction, at most `amount`. The vault takes the
     *         figure from its own note of the row's draws, so a record never
     *         claims more than left the row, and each draw backs one record.
     *         A loan already recorded, or no draw, records nothing more. Only
     *         the vault's Diamond, at the step that puts a loan in a slot.
     *
     *         A loan whose record ended earlier in THIS transaction and is
     *         put back in a slot with no new draw (the same lender's loan
     *         moved between slots, as a collateral swap does) gets that
     *         record back exactly as it was: a move between slots neither
     *         ends nor changes what the loan drew.
     */
    function lienFunded(address asset, uint256 loanId, uint256 amount) external {
        _write();
        L.Layout storage l = L.layout();
        if (l.funded[loanId].key != bytes32(0)) return;
        bytes32 k = LT.key(LT.LENDING_MANDATE, uint256(uint160(asset)));
        uint256 drew = R.takeDrawn(k, amount);
        if (drew == 0) {
            LT.Funded memory was = _closedThisTx(loanId);
            if (was.key != k) return;
            l.funded[loanId] = was;
            l.owedOut[k] += was.drew - was.renewed;
            emit LienFunded(k, loanId, was.drew);
            return;
        }
        l.funded[loanId] = LT.Funded({key: k, drew: drew, renewed: 0});
        l.owedOut[k] += drew;
        emit LienFunded(k, loanId, drew);
    }

    /**
     * @notice #3379 B3 part 2c-3b — renew: set aside again, in the lending
     *         balance row for `asset`, `amount` that the loan `loanId` this
     *         row funded returned, without a fresh owner proof. Principal is
     *         at most what the loan drew less `principalLeft` (what of its
     *         principal the loan still owes) and less what was renewed
     *         before; the rest is interest, which the owner's terms must
     *         allow. The
     *         row widens only within its standing terms
     *         (`LibVaultLienRows.widenStanding`). `closes`: the loan's last
     *         return, which ends its record. Only the vault's Diamond.
     */
    function lienRenew(address asset, uint256 loanId, uint256 amount, uint256 principalLeft, bool closes)
        external
    {
        _write();
        L.Layout storage l = L.layout();
        bytes32 k = LT.key(LT.LENDING_MANDATE, uint256(uint160(asset)));
        LT.Funded storage f = l.funded[loanId];
        if (f.key != k) revert R.StandingWidenRefused(k, 10);
        uint256 left = f.drew - f.renewed;
        // Principal back so far: what the loan drew and no longer owes.
        uint256 back = closes ? f.drew : (principalLeft >= f.drew ? 0 : f.drew - principalLeft);
        uint256 room = back > f.renewed ? back - f.renewed : 0;
        uint256 principal = amount < room ? amount : room;
        f.renewed += principal;
        uint256 owed = l.owedOut[k] - principal;
        if (closes) {
            owed -= left - principal;
            delete l.funded[loanId];
            emit LienFundingClosed(k, loanId, left - principal);
        }
        l.owedOut[k] = owed;
        R.widenStanding(l, LT.LENDING_MANDATE, uint256(uint160(asset)), loanId, asset, amount, amount > principal);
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
        uint256 left = f.drew - f.renewed;
        l.owedOut[f.key] -= left;
        delete l.funded[loanId];
        _noteClosed(loanId, f);
        emit LienFundingClosed(f.key, loanId, left);
    }

    /// @notice The funding record of `loanId` in this vault (empty if none).
    function fundedOf(uint256 loanId) external view returns (LT.Funded memory) {
        return L.layout().funded[loanId];
    }

    /// @notice What the loans this vault's lending balance in `asset` funded
    ///         still owe it, and its standing terms: the row's renewal room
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
        assembly {
            tstore(slot, key)
            tstore(add(slot, 1), drew)
            tstore(add(slot, 2), renewed)
        }
    }

    function _closedThisTx(uint256 loanId) private returns (LT.Funded memory f) {
        bytes32 slot = keccak256(abi.encode(CLOSED_SLOT, loanId));
        bytes32 key;
        uint256 drew;
        uint256 renewed;
        assembly {
            key := tload(slot)
            drew := tload(add(slot, 1))
            renewed := tload(add(slot, 2))
            tstore(slot, 0)
        }
        f = LT.Funded({key: key, drew: drew, renewed: renewed});
    }

    /// @dev A write: by delegatecall from a vault, asked by its Diamond.
    // ─── #4534 — the owner's refill rule on a collateral reserve ─────────

    /// @notice A refill rule may be ended only by the vault's owner or its
    ///         Diamond.
    error RefillEndNotAllowed(address caller);


    /**
     * @notice #4534 — refill `borrowingId`'s collateral reserve row by
     *         `amount` from the owner's free balance, within the owner's
     *         refill rule on it (`LibVaultLienRows.refill`). Only the vault's
     *         Diamond, which decides from the health factors that a refill is
     *         due and how much reaches the target. Moves no token.
     */
    function refillReserve(uint256 borrowingId, uint256 amount) external {
        _write();
        R.refill(L.layout(), LT.reserveRef(borrowingId, LT.REFILL_RESERVE_KIND), amount, ILedgerVaultSelf(address(this)).vaultOwner());
    }

    /**
     * @notice #4534 — end the refill rule on `borrowingId`'s collateral
     *         reserve: the owner withdrawing it, or the Diamond on a fact
     *         only it sees (a loan of the borrowing changing holder, the
     *         borrowing closing). A row with no rule in force is left as is.
     */
    function endRefillRule(uint256 borrowingId) external {
        if (address(this) == SELF) revert NotDelegateCall();
        ILedgerVaultSelf self = ILedgerVaultSelf(address(this));
        uint8 by;
        if (msg.sender == self.vaultOwner()) by = 1;
        else if (msg.sender == self.vaultDiamond()) by = 2;
        else revert RefillEndNotAllowed(msg.sender);
        R.endRefill(L.layout(), LT.key(LT.RESERVE, LT.reserveRef(borrowingId, LT.REFILL_RESERVE_KIND)), by);
    }

    /// @notice #4534 — a payment to the recovery address left this vault
    ///         (its own `transferOut` runs this): every refill rule signed
    ///         before it ends.
    function noteRecoveryOut() external {
        _write();
        L.layout().recoveryOuts += 1;
    }

    /// @notice #4534 — the refill rule on `borrowingId`'s collateral reserve
    ///         and what a refill may set aside now by this vault's figures.
    function refillRoomOf(uint256 borrowingId) external view returns (LT.RefillRoom memory v) {
        L.Layout storage l = L.layout();
        bytes32 k = LT.key(LT.RESERVE, LT.reserveRef(borrowingId, LT.REFILL_RESERVE_KIND));
        v.rule = l.refill[k];
        (v.room, v.reason, v.nextAt, v.windowLeft, v.aboveFloor) =
            R.refillRoom(l, k, ILedgerVaultSelf(address(this)).vaultOwner());
        v.rowAmount = l.liens[k].amount;
        v.window = LT.REFILL_WINDOW;
        v.spacing = LT.REFILL_SPACING;
    }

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
