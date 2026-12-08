// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ProofBase} from "./ProofBase.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibInitiationFee} from "../../src/libraries/LibInitiationFee.sol";
import {LibEntitlement} from "../../src/libraries/LibEntitlement.sol";
import {ConfigFacet} from "../../src/facets/ConfigFacet.sol";
import {FeeLevelsFacet} from "../../src/facets/FeeLevelsFacet.sol";

/**
 * @title  FeeCeilingProof — rule 4 of #4188
 * @notice Every fee stays within its coded ceiling for every setting the
 *         setters admit.
 *
 *         The proof is by induction over the settings:
 *         - BASE: a fresh Diamond (every setting unset, so every getter
 *           returns its coded default) satisfies the invariant {_inv}.
 *         - STEP: from ANY settings satisfying {_inv}, each of the four
 *           real setters that write a fee setting, run through
 *           `delegatecall` with arbitrary arguments, either reverts or
 *           leaves settings that satisfy {_inv}. These four are the only
 *           writers of those fields in `src/` (`run-proofs.sh` checks that
 *           with a grep, so a new writer fails the job).
 *         - USE: under {_inv}, the rate each fee is charged at is within
 *           its ceiling: the initiation fee for every term up to the
 *           coded longest term, the treasury's interest share stamped on a
 *           loan, the liquidation handling fee, the liquidator incentive
 *           for every proceeds / expected pair and per-asset cap, and the
 *           matcher's share.
 *
 *         Bounds: none on the settings or amounts; the term is bounded by
 *         `MAX_OFFER_DURATION_DAYS_CEIL` (4,385 days), the longest term an
 *         offer can carry.
 *
 *         NOT proven here: the amounts. Each fee amount is a rate times an
 *         amount, floored (`Math.mulDiv` for the initiation fee). Those
 *         products are nonlinear and outside what the solver closes; the
 *         rate bound is what this file proves, and an amount floored from a
 *         rate within the ceiling is within the ceiling by arithmetic.
 */
contract FeeCeilingProof is ProofBase {
    /// @dev The coded ceilings (ConfigFacet / FeeLevelsFacet constants).
    uint256 internal constant MAX_FEE_BPS = 5_000;
    uint256 internal constant MAX_INCENTIVE_BPS = 2_000;
    uint256 internal constant MAX_MATCHER_FEE_BPS = 5_000;
    uint256 internal constant MIN_BASE_TERM_DAYS = 1;
    uint256 internal constant MAX_BASE_TERM_DAYS = 90;
    uint256 internal constant MIN_YEAR_DAYS = 180;
    uint256 internal constant MAX_YEAR_DAYS = 730;

    address internal config;
    address internal feeLevels;

    function setUp() public {
        config = address(new ConfigFacet());
        feeLevels = address(new FeeLevelsFacet());
    }

    // ── The invariant ──────────────────────────────────────────────────

    function _inv() internal view returns (bool) {
        (uint256 b, uint256 t0, uint256 y, uint256 d) = LibInitiationFee.terms();
        return LibVaipakam.cfgTreasuryFeeBps() <= MAX_FEE_BPS
            && b <= MAX_FEE_BPS
            && LibVaipakam.cfgLiquidationHandlingFeeBps() <= MAX_FEE_BPS
            && LibVaipakam.cfgMaxLiquidatorIncentiveBps() <= MAX_INCENTIVE_BPS
            && LibVaipakam.cfgLifMatcherFeeBps() <= MAX_MATCHER_FEE_BPS
            && t0 >= MIN_BASE_TERM_DAYS && t0 <= MAX_BASE_TERM_DAYS
            && d >= MIN_YEAR_DAYS && d <= MAX_YEAR_DAYS
            && y >= b
            && y * LibVaipakam.MAX_OFFER_DURATION_DAYS_CEIL <= MAX_FEE_BPS * d;
    }

    /// @dev Writes arbitrary settings into the fee fields.
    function _setAll(uint16[9] memory v) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.protocolCfg.treasuryFeeBps = v[0];
        s.protocolCfg.loanInitiationFeeBps = v[1];
        s.protocolCfg.liquidationHandlingFeeBps = v[2];
        s.protocolCfg.maxLiquidationSlippageBps = v[3];
        s.protocolCfg.maxLiquidatorIncentiveBps = v[4];
        s.protocolCfg.lifMatcherFeeBps = v[5];
        s.lifTermCfg.baseTermDays = v[6];
        s.lifTermCfg.yearlyBps = v[7];
        s.lifTermCfg.yearDays = v[8];
    }

    // ── BASE ───────────────────────────────────────────────────────────

    /// @notice The coded defaults satisfy the invariant.
    function check_defaultsSatisfyInvariant() public view {
        assert(_inv());
    }

    // ── STEP ───────────────────────────────────────────────────────────

    /// @notice From any settings satisfying the invariant, each fee setter
    ///         either reverts or keeps it.
    function check_settersKeepInvariant(uint16[9] memory prior, uint8 which, uint16 a, uint16 b, uint16 c)
        public
    {
        _setAll(prior);
        vm.assume(_inv());
        _asAdmin();
        bytes memory call;
        address facet = config;
        if (which == 0) {
            call = abi.encodeCall(ConfigFacet.setFeesConfig, (a, b));
        } else if (which == 1) {
            call = abi.encodeCall(ConfigFacet.setLiquidationConfig, (a, b, c));
        } else if (which == 2) {
            facet = feeLevels;
            call = abi.encodeCall(FeeLevelsFacet.setLifMatcherFeeBps, (a));
        } else {
            facet = feeLevels;
            call = abi.encodeCall(FeeLevelsFacet.setLoanInitiationFeeTerms, (a, b, c));
        }
        if (_delegate(facet, call)) assert(_inv());
    }

    // ── USE ────────────────────────────────────────────────────────────

    /// @dev Each USE check below writes only the fields its fee reads and
    ///      assumes only the part of {_inv} on them: the rest of the
    ///      settings cannot change that fee, and leaving them out keeps the
    ///      solver's paths few.

    /// @notice The initiation fee's rate for every admissible term is at
    ///         most `MAX_FEE_BPS`, and its denominator is never zero.
    function check_initiationRateWithinCeiling(uint16 base, uint16 t0Set, uint16 ySet, uint16 dSet, uint16 termDays)
        public
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.protocolCfg.loanInitiationFeeBps = base;
        s.lifTermCfg.baseTermDays = t0Set;
        s.lifTermCfg.yearlyBps = ySet;
        s.lifTermCfg.yearDays = dSet;
        (uint256 b, uint256 t0, uint256 y, uint256 d) = LibInitiationFee.terms();
        vm.assume(b <= MAX_FEE_BPS && t0 >= MIN_BASE_TERM_DAYS && t0 <= MAX_BASE_TERM_DAYS);
        vm.assume(d >= MIN_YEAR_DAYS && d <= MAX_YEAR_DAYS && y >= b);
        vm.assume(y * LibVaipakam.MAX_OFFER_DURATION_DAYS_CEIL <= MAX_FEE_BPS * d);
        vm.assume(termDays >= 1 && termDays <= LibVaipakam.MAX_OFFER_DURATION_DAYS_CEIL);
        (uint256 num, uint256 den) = LibInitiationFee.rateFraction(termDays, b, t0, y, d);
        assert(den > 0);
        assert(num <= MAX_FEE_BPS * den);
    }

    /// @notice The treasury's share of interest, as stamped on a loan at
    ///         origination (`LoanFacet` stamps `uint16(cfgTreasuryFeeBps())`;
    ///         a loan with no stamp reads the legacy rate), is at most
    ///         `MAX_FEE_BPS`, and the stamp is not truncated by the cast.
    function check_treasuryShareWithinCeiling(uint16 setting, bool stamped) public {
        LibVaipakam.storageSlot().protocolCfg.treasuryFeeBps = setting;
        uint256 live = LibVaipakam.cfgTreasuryFeeBps();
        vm.assume(live <= MAX_FEE_BPS);
        assert(uint256(uint16(live)) == live);
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[1];
        loan.treasuryFeeBpsAtInit = stamped ? uint16(live) : 0;
        assert(LibVaipakam.effectiveTreasuryFeeBps(loan) <= MAX_FEE_BPS);
    }

    /// @notice The liquidation handling fee rate is at most `MAX_FEE_BPS`.
    function check_handlingFeeWithinCeiling(uint16[9] memory prior) public {
        _setAll(prior);
        vm.assume(_inv());
        assert(LibVaipakam.cfgLiquidationHandlingFeeBps() <= MAX_FEE_BPS);
    }

    /// @notice The liquidator's incentive rate is at most the loan's own
    ///         cap (#3534: the maximum stamped at origination, or the
    ///         platform cap for a loan with no stamp), at most
    ///         `MAX_INCENTIVE_BPS`, and at most the collateral asset's own cap
    ///         when one is set, whatever the sale raised against what was
    ///         expected and whatever the slippage setting. The stamp is what
    ///         origination writes (`LoanFacet`: the configured maximum, itself
    ///         at most `MAX_INCENTIVE_BPS`); a later change of the setting
    ///         does not reach the loan.
    function check_incentiveWithinCeiling(
        uint16 maxSlippage,
        uint16 maxIncentive,
        bool stamped,
        address asset,
        uint256 assetCap,
        uint256 proceeds,
        uint256 expected
    ) public {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.protocolCfg.maxLiquidationSlippageBps = maxSlippage;
        s.protocolCfg.maxLiquidatorIncentiveBps = maxIncentive;
        uint256 live = LibVaipakam.cfgMaxLiquidatorIncentiveBps();
        vm.assume(live <= MAX_INCENTIVE_BPS);
        LibVaipakam.Loan storage loan = s.loans[1];
        loan.collateralAsset = asset;
        loan.maxLiquidatorIncentiveBpsAtInit = stamped ? uint16(live) : 0;
        s.assetRiskParams[asset].liqBonusBps = assetCap;
        uint256 bps = LibEntitlement.liquidatorIncentiveBps(loan, proceeds, expected);
        assert(bps <= LibVaipakam.effectiveMaxLiquidatorIncentiveBps(loan));
        assert(bps <= MAX_INCENTIVE_BPS);
        if (assetCap != 0) assert(bps <= assetCap);
    }

    /// @notice The matcher's share rate is at most `MAX_MATCHER_FEE_BPS`.
    function check_matcherShareWithinCeiling(uint16[9] memory prior) public {
        _setAll(prior);
        vm.assume(_inv());
        assert(LibVaipakam.cfgLifMatcherFeeBps() <= MAX_MATCHER_FEE_BPS);
    }
}
