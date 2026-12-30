// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ProofBase} from "./ProofBase.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibFeeLevels} from "../../src/libraries/LibFeeLevels.sol";
import {LibInitiationFee} from "../../src/libraries/LibInitiationFee.sol";
import {LibLoanFees} from "../../src/libraries/LibLoanFees.sol";
import {FeeLevelsFacet} from "../../src/facets/FeeLevelsFacet.sol";

/**
 * @title  FeeCeilingProof — rule 4 of #4188
 * @notice Every fee stays within its coded ceiling for every setting the
 *         setters admit, at every moment.
 *
 *         The proof is by induction over the settings. Every fee is kept as a
 *         figure, a waiting figure and the waiting one's date
 *         ({LibFeeLevels}), so the invariant {_inv} speaks of both figures:
 *         - BASE: a fresh Diamond (nothing set, so every read returns its
 *           coded default) satisfies it.
 *         - STEP: from ANY state of a fee satisfying it, that fee's real
 *           setter, run through `delegatecall` with arbitrary arguments,
 *           either reverts or leaves a state that satisfies it. The setters
 *           are the only callers of the one writer (`run-proofs.sh` checks
 *           that with a grep, so a new writer fails the job).
 *         - READ: under it, the figure in force at any time is within the
 *           ceiling, whether or not the waiting figure's date has passed.
 *         - USE: from figures within their ceilings, the rate each fee is
 *           charged at is within its ceiling: the opening fee for every term
 *           up to the coded longest term, and the caller's reward for every
 *           proceeds / expected pair and per-asset limit.
 *         - SALE: what a sale leaves on a loan is never more than the loan's
 *           own figures.
 *
 *         Bounds: none on the settings or amounts; the term is bounded by
 *         `MAX_OFFER_DURATION_DAYS_CEIL` (4,385 days), the longest term an
 *         offer can carry. At that term the opening fee's rate is at most
 *         30 + 120 · 4,385 / 365, about 1,472 bps, under the 5,000 ceiling.
 *
 *         NOT proven here: the amounts. Each fee amount is a rate times an
 *         amount, floored (`Math.mulDiv` for the opening fee). Those products
 *         are nonlinear and outside what the solver closes; the rate bound is
 *         what this file proves, and an amount floored from a rate within the
 *         ceiling is within the ceiling by arithmetic.
 */
contract FeeCeilingProof is ProofBase {
    /// @dev The ceiling every fee taken from an amount shares.
    uint256 internal constant MAX_FEE_BPS = 5_000;
    /// @dev The matcher's slice bound (`LibFeeShares.requireSliceInLimit`).
    uint256 internal constant MAX_MATCHER_FEE_BPS = LibVaipakam.FEE_SLICE_BPS_MAX;

    address internal feeLevels;

    function setUp() public {
        feeLevels = address(new FeeLevelsFacet());
    }

    // ── The invariant ──────────────────────────────────────────────────

    /// @dev The fees taken from an amount: the ones this rule is about.
    function _feeOf(uint8 which) internal pure returns (LibFeeLevels.Fee) {
        if (which == 0) return LibFeeLevels.Fee.InterestShare;
        if (which == 1) return LibFeeLevels.Fee.OpeningFee;
        if (which == 2) return LibFeeLevels.Fee.HandlingFee;
        if (which == 3) return LibFeeLevels.Fee.CallerReward;
        if (which == 4) return LibFeeLevels.Fee.FallbackSplit;
        return LibFeeLevels.Fee.MatchFee;
    }

    function _part(uint256 word, uint256 i) internal pure returns (uint256) {
        return (word >> (16 * i)) & 0xffff;
    }

    /// @dev Whether a packed figure of `fee` is within its coded ceilings.
    ///      The caller's most is also never 0: a setter's 0 restores the
    ///      default, and {LibLoanFees.rewardCapBps} reads a 0 as no limit.
    function _within(LibFeeLevels.Fee fee, uint256 word) internal pure returns (bool) {
        if (fee == LibFeeLevels.Fee.InterestShare) return word != 0 && word <= LibFeeLevels.MAX_INTEREST_SHARE_BPS;
        if (fee == LibFeeLevels.Fee.OpeningFee) {
            return _part(word, 0) <= LibFeeLevels.MAX_FIRST_PERIOD_BPS
                && _part(word, 1) >= LibFeeLevels.MIN_FIRST_PERIOD_DAYS
                && _part(word, 1) <= LibFeeLevels.MAX_FIRST_PERIOD_DAYS && _part(word, 2) <= LibFeeLevels.MAX_YEARLY_BPS
                && _part(word, 3) <= LibFeeLevels.MAX_YEARLY_LIMIT_BPS;
        }
        if (fee == LibFeeLevels.Fee.HandlingFee) return word <= LibFeeLevels.MAX_HANDLING_FEE_BPS;
        if (fee == LibFeeLevels.Fee.CallerReward) {
            return _part(word, 0) <= LibFeeLevels.MAX_REWARD_BASE_BPS
                && _part(word, 1) != 0 && _part(word, 1) <= LibFeeLevels.MAX_REWARD_MOST_BPS;
        }
        if (fee == LibFeeLevels.Fee.FallbackSplit) {
            return _part(word, 0) <= LibFeeLevels.MAX_FALLBACK_LENDER_BPS
                && _part(word, 1) <= LibFeeLevels.MAX_FALLBACK_TREASURY_BPS;
        }
        return word <= LibVaipakam.MAX_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG;
    }

    /// @dev Both figures a fee holds are within its ceilings.
    function _inv(LibFeeLevels.Fee fee) internal view returns (bool) {
        LibVaipakam.FeeLevel storage f = LibVaipakam.storageSlot().feeLevels[uint256(fee)];
        return _within(fee, f.set ? uint256(f.level) : LibFeeLevels.defaultOf(fee))
            && (f.effectiveAt == 0 || _within(fee, f.waiting));
    }

    // ── BASE ───────────────────────────────────────────────────────────

    /// @notice The coded defaults satisfy the invariant.
    function check_defaultsSatisfyInvariant() public view {
        for (uint8 i; i < 6; ++i) {
            assert(_inv(_feeOf(i)));
        }
        assert(LibVaipakam.cfgLifMatcherFeeBps() <= MAX_MATCHER_FEE_BPS);
    }

    // ── STEP ───────────────────────────────────────────────────────────

    /// @notice From any state of a fee satisfying the invariant, its setter
    ///         either reverts or keeps it.
    function check_settersKeepInvariant(
        LibVaipakam.FeeLevel memory prior,
        uint8 which,
        uint16 a,
        uint16 b,
        uint16 c,
        uint16 d
    ) public {
        vm.assume(which < 6);
        LibFeeLevels.Fee fee = _feeOf(which);
        LibVaipakam.storageSlot().feeLevels[uint256(fee)] = prior;
        vm.assume(_inv(fee));
        _asAdmin();
        bytes memory call;
        if (which == 0) call = abi.encodeCall(FeeLevelsFacet.setTreasuryFeeBps, (a));
        else if (which == 1) call = abi.encodeCall(FeeLevelsFacet.setLoanInitiationFee, (a, b, c, d));
        else if (which == 2) call = abi.encodeCall(FeeLevelsFacet.setLiquidationHandlingFeeBps, (a));
        else if (which == 3) call = abi.encodeCall(FeeLevelsFacet.setCallerReward, (a, b));
        else if (which == 4) call = abi.encodeCall(FeeLevelsFacet.setFallbackSplit, (a, b));
        else call = abi.encodeCall(FeeLevelsFacet.setInternalMatchFeeBps, (a));
        if (_delegate(feeLevels, call)) assert(_inv(fee));
    }

    /// @notice The matcher's slice, the one rate here that has no waiting
    ///         figure: from any slice within its bound, its setter keeps it.
    function check_matcherSetterKeepsCeiling(uint16 prior, bool isSet, uint16 a) public {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.feeShareCfg.matcherBps = prior;
        s.feeShareCfg.matcherSet = isSet;
        vm.assume(LibVaipakam.cfgLifMatcherFeeBps() <= MAX_MATCHER_FEE_BPS);
        _asAdmin();
        if (_delegate(feeLevels, abi.encodeCall(FeeLevelsFacet.setLifMatcherFeeBps, (a)))) {
            assert(LibVaipakam.cfgLifMatcherFeeBps() <= MAX_MATCHER_FEE_BPS);
        }
    }

    // ── READ ───────────────────────────────────────────────────────────

    /// @notice The figure in force is within its ceiling at any time.
    function check_inForceWithinCeiling(LibVaipakam.FeeLevel memory prior, uint8 which, uint64 at) public {
        vm.assume(which < 6);
        LibFeeLevels.Fee fee = _feeOf(which);
        LibVaipakam.storageSlot().feeLevels[uint256(fee)] = prior;
        vm.assume(_inv(fee));
        vm.warp(at);
        assert(_within(fee, LibFeeLevels.inForce(fee)));
    }

    // ── USE ────────────────────────────────────────────────────────────

    /// @notice The opening fee's rate for every admissible term is at most
    ///         `MAX_FEE_BPS`, never above the yearly limit by the day, and its
    ///         denominator is never zero.
    /// @dev    The figures are 16 bits wide, so no product below can overflow;
    ///         `unchecked` leaves out the compiler's overflow divisions, which
    ///         the solver has no memory for. The yearly limit is asserted
    ///         first: the ceiling then follows from it.
    function check_initiationRateWithinCeiling(uint16 r1, uint16 n, uint16 y, uint16 limit, uint16 termDays)
        public
        pure
    {
        vm.assume(_within(LibFeeLevels.Fee.OpeningFee, LibFeeLevels.pack4(r1, n, y, limit)));
        vm.assume(termDays >= 1 && termDays <= LibVaipakam.MAX_OFFER_DURATION_DAYS_CEIL);
        (uint256 num, uint256 den) = LibInitiationFee.rateFraction(termDays, r1, n, y, limit);
        unchecked {
            assert(den > 0);
            assert(num * LibVaipakam.LIF_YEAR_DAYS <= uint256(limit) * termDays * den);
            assert(num <= MAX_FEE_BPS * den);
        }
    }

    /// @notice The caller's reward rate is at most the loan's recorded base
    ///         and most, and at most the collateral's own limit when the loan
    ///         recorded one, whatever the sale raised against what was
    ///         expected. The record is what the opening writes from figures in
    ///         force; a later change of a setting does not reach the loan.
    function check_rewardWithinCeiling(
        uint16 base,
        uint16 most,
        uint16 assetCap,
        uint256 proceeds,
        uint256 expected
    ) public {
        vm.assume(_within(LibFeeLevels.Fee.CallerReward, LibFeeLevels.pack2(base, most)));
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[1];
        loan.rewardBaseBps = base;
        loan.rewardMostBps = most;
        loan.rewardAssetCapBps = assetCap;
        uint256 bps = LibLoanFees.rewardBps(loan, proceeds, expected);
        assert(bps <= base);
        assert(bps <= most);
        assert(bps <= LibFeeLevels.MAX_REWARD_MOST_BPS);
        if (assetCap != 0) assert(bps <= assetCap);
    }

    // ── SALE ───────────────────────────────────────────────────────────

    /// @notice What a sale leaves on a loan with one collateral asset is, part
    ///         by part, never more than the loan's own record, and a caller's
    ///         most that was recorded stays recorded.
    function check_saleNeverRaises(
        LibLoanFees.Figures memory own,
        LibVaipakam.FeeLevel memory share,
        LibVaipakam.FeeLevel memory handling,
        LibVaipakam.FeeLevel memory reward,
        LibVaipakam.FeeLevel memory assetCap
    ) public {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.feeLevels[uint256(LibFeeLevels.Fee.InterestShare)] = share;
        s.feeLevels[uint256(LibFeeLevels.Fee.HandlingFee)] = handling;
        s.feeLevels[uint256(LibFeeLevels.Fee.CallerReward)] = reward;
        address asset = address(0xA55E7);
        s.assetRewardCap[asset] = assetCap;
        LibVaipakam.Loan storage loan = s.loans[1];
        loan.collateralAsset = asset;
        loan.treasuryFeeBps = own.interestShareBps;
        loan.liquidationHandlingFeeBps = own.handlingFeeBps;
        loan.rewardBaseBps = own.rewardBaseBps;
        loan.rewardMostBps = own.rewardMostBps;
        loan.rewardAssetCapBps = own.rewardAssetCapBps;
        (LibLoanFees.Figures memory next, uint256 mostShare) = LibLoanFees.atSale(loan);
        assert(next.interestShareBps <= own.interestShareBps);
        assert(mostShare >= next.interestShareBps && mostShare <= own.interestShareBps);
        assert(next.handlingFeeBps <= own.handlingFeeBps);
        assert(next.rewardBaseBps <= own.rewardBaseBps);
        assert(next.rewardMostBps <= own.rewardMostBps);
        if (own.rewardMostBps != 0 && _inv(LibFeeLevels.Fee.CallerReward)) assert(next.rewardMostBps != 0);
        if (own.rewardAssetCapBps != 0) {
            assert(next.rewardAssetCapBps != 0 && next.rewardAssetCapBps <= own.rewardAssetCapBps);
        }
    }
}
