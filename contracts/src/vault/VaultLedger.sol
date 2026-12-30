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
    function vaultOwner() external view returns (address);
}

/// @dev The one read the ledger's constructor makes of the loan lien code.
interface ILoanLienCode {
    function LOAN_LIENS_RULE() external view returns (uint256);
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
 *         The steps of a loan's collateral lien as a whole (its terms, its
 *         move to another vault, its end) are `VaultLoanLiens`, which this
 *         code runs for any entry it does not have.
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

    /// @notice Of what the loan `loanId` returned, `interest` was not set aside
    ///         again: the terms the owner of the lending balance row `key`
    ///         signed do not renew interest. It is free in this vault.
    event LienInterestLeft(bytes32 indexed key, uint256 indexed loanId, uint256 interest);

    /// @notice The code of a loan's collateral lien (`VaultLoanLiens`): the
    ///         entries this code does not have itself. Fixed at construction.
    address public immutable LOAN_LIENS;

    /// @notice The address given as the loan lien code is not that code.
    error LoanLiensUnknown(address loanLiens);

    /// @param loanLiens The `VaultLoanLiens` deployed for this code. An
    ///                  address that is not that code, or is another revision
    ///                  of it, is refused.
    constructor(address loanLiens) {
        if (loanLiens.code.length == 0 || ILoanLienCode(loanLiens).LOAN_LIENS_RULE() != 1) {
            revert LoanLiensUnknown(loanLiens);
        }
        SELF = address(this);
        LOAN_LIENS = loanLiens;
    }

    /**
     * @notice Every entry this code does not have is the loan lien code's
     *         (`VaultLoanLiens`), run in the vault's own storage. It checks
     *         its caller itself, and refuses an entry it does not have.
     * @dev    The two are one ledger, split for the 24,576-byte limit on
     *         deployed code, so the vault keeps the one `ledger` entry and
     *         the one address it names. Called directly it refuses.
     */
    fallback(bytes calldata data) external returns (bytes memory ret) {
        if (address(this) == SELF) revert NotDelegateCall();
        bool ok;
        (ok, ret) = LOAN_LIENS.delegatecall(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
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
            if (figure == TRACKED) L.markUsed(l);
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
