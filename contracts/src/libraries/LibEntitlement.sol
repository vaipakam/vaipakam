// src/libraries/LibEntitlement.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibLoanClock} from "./LibLoanClock.sol";

/**
 * @title LibEntitlement
 * @notice Centralizes the accrued-interest and fee-split arithmetic reused
 *         across Repay, Preclose, Refinance, PartialWithdrawal, Risk, and
 *         Defaulted facets.
 * @dev Pure / view helpers only — callers are responsible for state writes
 *      (transfers, vault routing, claim bookkeeping). Keeping the math in
 *      one place means one rounding model, one off-by-one surface, and one
 *      place to audit when the interest / fee policy changes.
 */
library LibEntitlement {
    /// @notice Full-term interest: `principal * rateBps * durationDays / (DAYS_PER_YEAR * BASIS_POINTS)`.
    /// @dev Used when the loan is repaid-early-but-owes-full-term (README: lender
    ///      is made whole on duration) or at refinance when alice owes the old
    ///      lender the full promised coupon.
    function fullTermInterest(
        uint256 principal,
        uint256 rateBps,
        uint256 durationDays
    ) internal pure returns (uint256) {
        return
            (principal * rateBps * durationDays) /
            (LibVaipakam.DAYS_PER_YEAR * LibVaipakam.BASIS_POINTS);
    }

    /// @notice Seconds-precise pro-rata interest: `principal * rateBps *
    ///         elapsedSeconds / (SECONDS_PER_YEAR * BASIS_POINTS)`.
    /// @dev    The seconds-granularity twin of {proRataInterest}. Shared by the
    ///         preclose obligation-transfer (Option 2) + offset (Option 3)
    ///         settlement math so the identical formula isn't inlined six times
    ///         in `PrecloseFacet` (which sits right at the EIP-170 ceiling).
    function proRataInterestSeconds(
        uint256 principal,
        uint256 rateBps,
        uint256 elapsedSeconds
    ) internal pure returns (uint256) {
        return
            (principal * rateBps * elapsedSeconds) /
            (LibVaipakam.SECONDS_PER_YEAR * LibVaipakam.BASIS_POINTS);
    }

    /// @notice Pro-rata interest over `elapsedDays` (integer days).
    function proRataInterest(
        uint256 principal,
        uint256 rateBps,
        uint256 elapsedDays
    ) internal pure returns (uint256) {
        return
            (principal * rateBps * elapsedDays) /
            (LibVaipakam.DAYS_PER_YEAR * LibVaipakam.BASIS_POINTS);
    }

    /// @notice #641 — a loan's interest-accrual origin: the dedicated
    ///         `interestAccrualStart` clock (re-stamped by partials WITHOUT
    ///         moving the term/maturity), falling back to `startTime` for loans
    ///         that predate the field. `interestAccrualStart` is set to a real
    ///         timestamp at origination, so `!= 0` cleanly distinguishes a
    ///         post-#641 loan from a legacy one.
    function _accrualStart(LibVaipakam.Loan storage loan) private view returns (uint256) {
        return loan.interestAccrualStart != 0
            ? uint256(loan.interestAccrualStart)
            : uint256(loan.startTime);
    }

    /// @notice Pro-rata interest accrued on an ERC-20 loan from its interest-
    ///         accrual clock to `nowTime`, to the second, rounded down.
    /// @dev    #3169 — counted in seconds, like every other accrual in the
    ///         protocol. It counted whole days, so a segment closed inside its
    ///         first day accrued nothing.
    function accruedInterestToTime(
        LibVaipakam.Loan storage loan,
        uint256 nowTime
    ) internal view returns (uint256) {
        uint256 accrualStart = _accrualStart(loan);
        if (nowTime <= accrualStart) return 0;
        return proRataInterestSeconds(loan.principal, loan.interestRateBps, nowTime - accrualStart);
    }

    /// @notice The current borrow balance of a loan in storage: principal plus
    ///         the interest accrued to now, net of the periodic credit
    ///         (`interestSettled`, saturating at 0).
    /// @dev    #3169 — the storage-side twin of {currentBorrowBalance}, the same
    ///         figure to the wei, for callers that hold the loan in storage
    ///         (partial withdrawal's health check) and must not value the debt
    ///         differently from {RiskFacet}.
    function currentBorrowBalanceOf(
        LibVaipakam.Loan storage loan
    ) internal view returns (uint256) {
        return loan.principal + creditSettledInterest(loan, accruedInterestToTime(loan, block.timestamp));
    }

    /// @notice Seconds-precise current borrow balance — `principal +
    ///         continuously-accrued interest` from `loan.startTime` to now.
    /// @dev    DISTINCT from {accruedInterestToTime}: the HF / liquidation
    ///         paths accrue interest by the *second* (`elapsed /
    ///         SECONDS_PER_YEAR`) so a loan's debt — and therefore its
    ///         liquidation proceeds split — is exact at the block of
    ///         liquidation. #3169: settlement counts seconds too, so on a
    ///         pro-rata loan this debt and {settlementInterestNet} agree to
    ///         the wei at the same second. Rounds DOWN (borrower-favourable by <=1 wei),
    ///         multiplying first to preserve numerator precision. Shared by
    ///         {RiskFacet} (HF / single-route + partial liquidation) and
    ///         {RiskMatchLiquidationFacet} (split-route liquidation) since
    ///         the #66 facet split — one accrual model, one audit surface.
    function currentBorrowBalance(
        LibVaipakam.Loan memory loan
    ) internal view returns (uint256) {
        uint256 accruedInterest = grossBorrowInterest(loan);
        // #915 (M7) — credit interest already forwarded to the lender via
        // periodic auto-liquidation (`loan.interestSettled`, saturating at 0)
        // so the HF / forced-close debt does not double-count it. The accrual
        // clock is NOT reset by periodic settlement, so the raw `accruedInterest`
        // still spans the settled periods; subtracting the settled portion here
        // gives every HF read + single/split liquidation the same net-of-settled
        // debt the proper-close paths already use via `settlementInterestNet`.
        uint256 settled = uint256(loan.interestSettled);
        uint256 netInterest = accruedInterest > settled ? accruedInterest - settled : 0;
        return loan.principal + netInterest;
    }

    /// @notice Seconds-precise interest accrued on the current accrual
    ///         segment, BEFORE the periodic credit (`interestSettled`) is
    ///         taken off: the gross figure {currentBorrowBalance} nets.
    /// @dev    A path that pays this segment's interest and restarts the
    ///         clock consumes `interestSettled` against this gross figure and
    ///         keeps any excess (#2731, as `repayPartial` does since #1191).
    function grossBorrowInterest(
        LibVaipakam.Loan memory loan
    ) internal view returns (uint256) {
        // #641 — accrue from the interest clock (see `_accrualStart`); inlined
        // here because this overload takes `Loan memory`, not storage.
        uint256 accrualStart = loan.interestAccrualStart != 0
            ? uint256(loan.interestAccrualStart)
            : uint256(loan.startTime);
        uint256 elapsed = block.timestamp > accrualStart
            ? block.timestamp - accrualStart
            : 0;
        return (loan.principal * loan.interestRateBps * elapsed)
            / (LibVaipakam.SECONDS_PER_YEAR * LibVaipakam.BASIS_POINTS);
    }

    /// @notice #408/#410/#413 (2026-06-12) — Gross interest owed on an
    ///         ERC-20 loan at settlement time, per the full-term FLOOR
    ///         model, counted in SECONDS (#3169):
    ///
    ///         ```
    ///         floorSeconds     = useFullTermInterest ? minimumInterestSeconds : 0
    ///         effectiveSeconds = max(elapsedSeconds, floorSeconds)
    ///         gross            = proRataInterestSeconds(P, rate, effectiveSeconds)
    ///         ```
    ///
    ///         `SECONDS_PER_YEAR` is exactly 365 days, so a full-term loan
    ///         settled early owes exactly the whole-day figure it always did;
    ///         what changed is the elapsed side, which counted whole days
    ///         and let a segment closed inside its first day accrue nothing.
    ///
    ///         Callers (`LibSettlement.computePreclose` /
    ///         `computeRepayment`) subtract `loan.interestSettled`
    ///         (saturating at 0) before splitting treasury/lender so
    ///         interest already paid via partial-repay or periodic
    ///         settlement is credited exactly once.
    ///
    ///         Branches:
    ///         - Early repay (elapsed < duration, flag on) → effective
    ///           = duration → full-term floor. Lender made whole at
    ///           the original commitment ceiling.
    ///         - At maturity → identical to full-term.
    ///         - In grace (elapsed > duration) → effective = elapsed →
    ///           interest keeps accruing past full-term. (Late fee +
    ///           treasury split stay additive on top, unchanged.)
    ///         - Lender opt-out (`useFullTermInterest = false`) →
    ///           floorSeconds = 0 → pure pro-rata-elapsed. Both branches
    ///           still accrue through grace.
    ///
    ///         Pre-#408 the `true` branch returned `fullTermInterest`
    ///         directly, capping interest at the duration — blocked
    ///         grace accrual + over-charged on preclose after partial
    ///         (ignored `interestSettled`). The floor + accumulator-
    ///         credit pair fixes both.
    ///
    ///         Partial-repay accounting (Option A): a partial (repay,
    ///         swap-to-repay, partial liquidation) re-stamps only the interest
    ///         clock's start (#641), never the term tuple that defines
    ///         maturity + grace, so the minimum reflects the borrower's
    ///         REMAINING commitment: the clock's start to the term's end
    ///         ({LibLoanClock.minimumInterestSeconds}). It was a whole-day
    ///         counter, `interestRemainingDays`, decremented by whole days at
    ///         each partial; #3169 retired it, so a partial no longer leaves a
    ///         part day of commitment uncounted.
    function settlementInterest(
        LibVaipakam.Loan storage loan,
        uint256 nowTime
    ) internal view returns (uint256) {
        uint256 accrualStart = _accrualStart(loan);
        uint256 elapsedSeconds = nowTime > accrualStart ? nowTime - accrualStart : 0;
        uint256 floorSeconds = loan.useFullTermInterest ? LibLoanClock.minimumInterestSeconds(loan) : 0;
        uint256 effectiveSeconds = elapsedSeconds > floorSeconds ? elapsedSeconds : floorSeconds;
        return proRataInterestSeconds(loan.principal, loan.interestRateBps, effectiveSeconds);
    }

    /// @notice `loan`'s gross interest from its interest clock's start to
    ///         `nowTime` alone, with no full-term minimum: the days that have
    ///         passed, whatever the loan's terms ask of an early close.
    function elapsedInterest(LibVaipakam.Loan storage loan, uint256 nowTime) internal view returns (uint256) {
        uint256 accrualStart = _accrualStart(loan);
        return proRataInterestSeconds(
            loan.principal, loan.interestRateBps, nowTime > accrualStart ? nowTime - accrualStart : 0
        );
    }

    /// @notice #408/#410/#413 — convenience wrapper that subtracts
    ///         `loan.interestSettled` (saturating at 0) from the gross
    ///         floor returned by `settlementInterest`. Use this from
    ///         `LibSettlement.compute*` + `RepayFacet.calculateRepaymentAmount`
    ///         so the split-treasury math operates on the NET amount.
    function settlementInterestNet(
        LibVaipakam.Loan storage loan,
        uint256 nowTime
    ) internal view returns (uint256) {
        return creditSettledInterest(loan, settlementInterest(loan, nowTime));
    }

    /// @notice #915 (M7) — credit `loan.interestSettled` against an
    ///         already-computed gross interest figure (saturating at 0).
    /// @dev    Periodic auto-liquidation forwards interest to the lender
    ///         (`loan.interestSettled += ...`) WITHOUT resetting the accrual
    ///         clock, so any raw pro-rata / full-term interest figure still
    ///         spans the settled periods. Every non-proper-close ERC-20
    ///         settlement (obligation-transfer Option 2, offset Option 3,
    ///         time-default, HF liquidation) routes its gross interest through
    ///         here so the already-paid portion is credited exactly once —
    ///         the same credit the proper-close paths get via
    ///         {settlementInterestNet}. Kept as a one-expression helper so
    ///         stack-tight callers (e.g. `PrecloseFacet.transferObligationViaOffer`
    ///         under viaIR) don't add a local for `settled`.
    function creditSettledInterest(
        LibVaipakam.Loan storage loan,
        uint256 grossInterest
    ) internal view returns (uint256) {
        uint256 settled = uint256(loan.interestSettled);
        return grossInterest > settled ? grossInterest - settled : 0;
    }

    /// @notice #2731 — split a segment's gross interest at an accrual-clock
    ///         restart: `due` is what the paying path charges (the gross less
    ///         the periodic credit `interestSettled`, as
    ///         {creditSettledInterest}), `carried` is the credit beyond the
    ///         gross, which the borrower already paid and which the path
    ///         writes back to `interestSettled` against the restarted clock.
    ///         At most one is non-zero.
    /// @dev    The ONE rule for every path that restarts the clock mid-term
    ///         (partial repay, partial swap-to-repay, partial liquidation):
    ///         consuming the whole credit would forfeit the excess, keeping it
    ///         whole would net it a second time (#1191, #915). Each path keeps
    ///         its own accrual basis for `gross` (whole days on the voluntary
    ///         paths, seconds on liquidation; see {currentBorrowBalance}).
    function splitSettledInterest(
        LibVaipakam.Loan storage loan,
        uint256 grossInterest
    ) internal view returns (uint256 due, uint256 carried) {
        uint256 settled = uint256(loan.interestSettled);
        if (grossInterest > settled) return (grossInterest - settled, 0);
        return (0, settled - grossInterest);
    }

    /// @notice Applies the treasury cut to an interest-like amount, using the
    ///         share the loan's own record carries ({LibLoanFees}).
    /// @param loan           The loan whose treasury cut is being settled; its
    ///                       `treasuryFeeBps` sets the rate.
    /// @param interestAmount The interest-like amount to split.
    /// @return treasuryShare treasury's cut.
    /// @return lenderShare   the remainder the lender keeps.
    /// @dev #957 (#921 item 6): reads the loan's record, not the setting, so a
    ///      change of the setting never touches an open loan's settlement.
    function splitTreasury(
        LibVaipakam.Loan storage loan,
        uint256 interestAmount
    ) internal view returns (uint256 treasuryShare, uint256 lenderShare) {
        treasuryShare =
            (interestAmount * loan.treasuryFeeBps) /
            LibVaipakam.BASIS_POINTS;
        lenderShare = interestAmount - treasuryShare;
    }

    /// @notice #2796 — a partial liquidation's split of its proceeds into
    ///         what it repays and the charges on that repayment.
    /// @dev    The keeper chooses the fraction sold, so the slice is not
    ///         sized to a debt; the charges are taken on what the slice
    ///         repays instead of on the proceeds alongside it:
    ///         `repaid = ⌊P·BPS / (BPS + b + f)⌋`, `bonus = ⌊b·repaid / BPS⌋`,
    ///         `fee = P − repaid − bonus`. Then `fee ≥ ⌊f·repaid / BPS⌋` (the
    ///         rounding goes to the treasury), the lender always receives
    ///         `repaid`, and the charges never exceed `(f + b)·repaid` plus
    ///         rounding.
    /// @param proceeds  `P`: what the slice raised.
    /// @param bonusBps  `b`: the keeper's execution-quality rate
    ///                  ({LibLoanFees.rewardBps}).
    /// @param feeBps    `f`: the handling-fee rate.
    function chargesOnRepaid(uint256 proceeds, uint256 bonusBps, uint256 feeBps)
        internal
        pure
        returns (uint256 repaid, uint256 bonus, uint256 fee)
    {
        repaid = (proceeds * LibVaipakam.BASIS_POINTS) / (LibVaipakam.BASIS_POINTS + bonusBps + feeBps);
        bonus = (repaid * bonusBps) / LibVaipakam.BASIS_POINTS;
        fee = proceeds - repaid - bonus;
    }
}
