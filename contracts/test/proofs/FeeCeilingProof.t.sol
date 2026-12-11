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
 *         offer can carry. #4226: the opening fee is the first-period rate
 *         by the day up to the first period, then that rate plus the yearly
 *         rate by the day; its setter bounds each of the three settings, and
 *         those bounds are the invariant's (at the longest term the rate is
 *         at most 50 + 200 · 4,385 / 365, about 2,453 bps, under the 5,000
 *         ceiling).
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
    /// @dev The matcher's slice bound (`LibFeeShares.requireSliceInLimit`).
    uint256 internal constant MAX_MATCHER_FEE_BPS = LibVaipakam.FEE_SLICE_BPS_MAX;
    /// @dev #4226 — the opening fee's setter bounds
    ///      (`FeeLevelsFacet.setLoanInitiationFee`).
    uint256 internal constant MAX_FIRST_PERIOD_BPS = 50;
    uint256 internal constant MIN_FIRST_PERIOD_DAYS = 7;
    uint256 internal constant MAX_FIRST_PERIOD_DAYS = 90;
    uint256 internal constant MAX_YEARLY_BPS = 200;

    address internal config;
    address internal feeLevels;

    function setUp() public {
        config = address(new ConfigFacet());
        feeLevels = address(new FeeLevelsFacet());
    }

    // ── The invariant ──────────────────────────────────────────────────

    function _inv() internal view returns (bool) {
        (uint256 r1, uint256 n, uint256 y) = LibInitiationFee.terms();
        return LibVaipakam.cfgTreasuryFeeBps() <= MAX_FEE_BPS
            && LibVaipakam.cfgLiquidationHandlingFeeBps() <= MAX_FEE_BPS
            && LibVaipakam.cfgMaxLiquidatorIncentiveBps() <= MAX_INCENTIVE_BPS
            && LibVaipakam.cfgLifMatcherFeeBps() <= MAX_MATCHER_FEE_BPS
            && _initiationInv(r1, n, y);
    }

    /// @dev The opening fee's part of {_inv}: its three setter bounds.
    function _initiationInv(uint256 r1, uint256 n, uint256 y) internal pure returns (bool) {
        return r1 <= MAX_FIRST_PERIOD_BPS && n >= MIN_FIRST_PERIOD_DAYS && n <= MAX_FIRST_PERIOD_DAYS
            && y <= MAX_YEARLY_BPS;
    }

    /// @dev Writes arbitrary settings into the fee fields. `v[8]`'s two low
    ///      bits are the "set" flags of the opening fee and the matcher's
    ///      slice, so both the default and the stored reading are covered.
    function _setAll(uint16[9] memory v) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.protocolCfg.treasuryFeeBps = v[0];
        s.protocolCfg.liquidationHandlingFeeBps = v[2];
        s.protocolCfg.maxLiquidationSlippageBps = v[3];
        s.protocolCfg.maxLiquidatorIncentiveBps = v[4];
        s.feeShareCfg.matcherBps = v[5];
        s.feeShareCfg.matcherSet = (v[8] & 2) != 0;
        s.lifTermCfg = LibVaipakam.LifTermConfig({
            firstPeriodBps: v[1],
            firstPeriodDays: v[6],
            yearlyBps: v[7],
            set: (v[8] & 1) != 0
        });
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
            call = abi.encodeCall(ConfigFacet.setTreasuryFeeBps, (a));
        } else if (which == 1) {
            call = abi.encodeCall(ConfigFacet.setLiquidationConfig, (a, b, c));
        } else if (which == 2) {
            facet = feeLevels;
            call = abi.encodeCall(FeeLevelsFacet.setLifMatcherFeeBps, (a));
        } else {
            facet = feeLevels;
            call = abi.encodeCall(FeeLevelsFacet.setLoanInitiationFee, (a, b, c));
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
    function check_initiationRateWithinCeiling(uint16 r1Set, uint16 nSet, uint16 ySet, bool set, uint16 termDays)
        public
    {
        LibVaipakam.storageSlot().lifTermCfg =
            LibVaipakam.LifTermConfig({firstPeriodBps: r1Set, firstPeriodDays: nSet, yearlyBps: ySet, set: set});
        (uint256 r1, uint256 n, uint256 y) = LibInitiationFee.terms();
        vm.assume(_initiationInv(r1, n, y));
        vm.assume(termDays >= 1 && termDays <= LibVaipakam.MAX_OFFER_DURATION_DAYS_CEIL);
        (uint256 num, uint256 den) = LibInitiationFee.rateFraction(termDays, r1, n, y);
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
