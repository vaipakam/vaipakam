// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ProofBase} from "./ProofBase.sol";
import {LibForcedSaleSplit} from "../../src/libraries/LibForcedSaleSplit.sol";

/**
 * @title  LiquidationOrderProof — rule 3 of #4188
 * @notice The order a forced sale's proceeds are paid in (design ruling A,
 *         2026-12-02): the caller's capped incentive comes first, at most
 *         the coded share of min(proceeds, debt); then the lender's side
 *         gets what the loan owes before the treasury's handling charge and
 *         the borrower's side get anything.
 *
 *         The split proven is `LibForcedSaleSplit.split`, the one rule every
 *         forced sale (`ForcedSaleFacet.sellToNeed`: the periodic-interest
 *         sale, the health-factor liquidation on both routes and the liquid
 *         time-based default) books its proceeds by.
 *
 *         Bounds: the incentive rate is at most 2,000 bps and the handling
 *         fee rate at most 5,000 bps, the ceilings rule 4 proves the
 *         settings never exceed (`FeeCeilingProof`). Amounts are any
 *         `uint256` for which the split does not revert.
 *
 *         NOT proven here: that the facet then pays each part to the right
 *         party (the booking after the split), and the partial
 *         liquidation's proportional split (`LibEntitlement`, #2796), which
 *         sizes the repayment first by construction and is a different rule.
 */
contract LiquidationOrderProof is ProofBase {
    uint256 internal constant BPS = 10_000;
    uint256 internal constant MAX_INCENTIVE_BPS = 2_000;
    uint256 internal constant MAX_FEE_BPS = 5_000;

    function _split(uint256 debt, uint256 proceeds, uint256 b, uint256 h)
        internal
        pure
        returns (LibForcedSaleSplit.Split memory sp)
    {
        vm.assume(b <= MAX_INCENTIVE_BPS && h <= MAX_FEE_BPS);
        sp = LibForcedSaleSplit.split(debt, proceeds, b, h);
    }

    /// @notice Nothing is created or lost: the four parts add up to the
    ///         proceeds exactly.
    function check_partsSumToProceeds(uint256 debt, uint256 proceeds, uint256 b, uint256 h) public pure {
        LibForcedSaleSplit.Split memory sp = _split(debt, proceeds, b, h);
        assert(sp.bonus + sp.lender + sp.fee + sp.extra == proceeds);
    }

    /// @notice First: the incentive is taken before anything else, and is
    ///         exactly the coded share (the incentive rate, at most 20%) of
    ///         min(proceeds, debt), floored.
    /// @dev    That it is then at most min(proceeds, debt) itself follows
    ///         from the rate being at most 100%; that step multiplies two
    ///         open values, which the solver does not close, so it is
    ///         arithmetic here, not machine-checked (the same limit as the
    ///         fee amounts in `FeeCeilingProof`).
    function check_incentiveFirstAndCapped(uint256 debt, uint256 proceeds, uint256 b, uint256 h) public pure {
        LibForcedSaleSplit.Split memory sp = _split(debt, proceeds, b, h);
        uint256 base = proceeds < debt ? proceeds : debt;
        assert(b <= MAX_INCENTIVE_BPS);
        assert(sp.bonus == (base * b) / BPS);
        assert(sp.bonus <= proceeds);
    }

    /// @notice Second: the lender's side takes everything after the
    ///         incentive up to the whole debt, and never more than the debt.
    function check_lenderSecond(uint256 debt, uint256 proceeds, uint256 b, uint256 h) public pure {
        LibForcedSaleSplit.Split memory sp = _split(debt, proceeds, b, h);
        assert(sp.lender <= debt);
        uint256 afterIncentive = proceeds - sp.bonus;
        assert(sp.lender == (afterIncentive < debt ? afterIncentive : debt));
    }

    /// @notice Third: the treasury's handling charge and the borrower's side
    ///         get anything only once the lender's side is whole.
    function check_feeAndBorrowerOnlyAfterLenderWhole(uint256 debt, uint256 proceeds, uint256 b, uint256 h)
        public
        pure
    {
        LibForcedSaleSplit.Split memory sp = _split(debt, proceeds, b, h);
        if (sp.fee > 0 || sp.extra > 0) assert(sp.lender == debt);
    }

    /// @notice Last: the borrower's side gets anything only once the
    ///         handling charge is paid in full.
    function check_borrowerAfterHandlingFee(uint256 debt, uint256 proceeds, uint256 b, uint256 h) public pure {
        LibForcedSaleSplit.Split memory sp = _split(debt, proceeds, b, h);
        if (sp.extra > 0) assert(sp.fee == (debt * h) / BPS);
        assert(sp.fee <= (debt * h) / BPS);
    }
}
