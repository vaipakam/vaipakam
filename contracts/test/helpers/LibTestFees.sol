// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {FeeLevelsFacet} from "../../src/facets/FeeLevelsFacet.sol";
import {LibPausable} from "../../src/libraries/LibPausable.sol";
import {Vm} from "forge-std/Vm.sol";

/**
 * @title  LibTestFees
 * @notice Sets a fee on a test Diamond so that it applies at once. A fee rise
 *         waits once a Diamond has been opened (`LibFeeLevels`), so a suite
 *         that only needs another figure sets it as a deploy does: the record
 *         of the first opening is put aside for the one call and put back.
 *         The suites that test the wait call the setters themselves.
 * @dev    Every function makes exactly one call besides cheatcodes, the
 *         setter, so a `vm.prank` before it reaches the setter.
 */
library LibTestFees {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    modifier beforeOpening(address diamond) {
        bytes32 was = VM.load(diamond, LibPausable.FIRST_UNPAUSE_SLOT);
        VM.store(diamond, LibPausable.FIRST_UNPAUSE_SLOT, bytes32(0));
        _;
        VM.store(diamond, LibPausable.FIRST_UNPAUSE_SLOT, was);
    }

    function setLoanInitiationFee(address diamond, uint16 r1, uint16 n, uint16 y, uint16 yearlyLimit)
        internal
        beforeOpening(diamond)
    {
        FeeLevelsFacet(diamond).setLoanInitiationFee(r1, n, y, yearlyLimit);
    }

    function setTreasuryFeeBps(address diamond, uint16 bps) internal beforeOpening(diamond) {
        FeeLevelsFacet(diamond).setTreasuryFeeBps(bps);
    }

    function setLiquidationHandlingFeeBps(address diamond, uint16 bps) internal beforeOpening(diamond) {
        FeeLevelsFacet(diamond).setLiquidationHandlingFeeBps(bps);
    }

    function setCallerReward(address diamond, uint16 baseBps, uint16 mostBps) internal beforeOpening(diamond) {
        FeeLevelsFacet(diamond).setCallerReward(baseBps, mostBps);
    }

    function setFallbackSplit(address diamond, uint16 lenderBps, uint16 treasuryBps) internal beforeOpening(diamond) {
        FeeLevelsFacet(diamond).setFallbackSplit(lenderBps, treasuryBps);
    }

    function setInternalMatchFeeBps(address diamond, uint16 bps) internal beforeOpening(diamond) {
        FeeLevelsFacet(diamond).setInternalMatchFeeBps(bps);
    }

    function setNotificationFee(address diamond, uint256 fee) internal beforeOpening(diamond) {
        FeeLevelsFacet(diamond).setNotificationFee(fee);
    }

    /// @dev The four discounts, with every tier at its default start.
    function setTierDiscounts(address diamond, uint16 t1, uint16 t2, uint16 t3, uint16 t4)
        internal
        beforeOpening(diamond)
    {
        uint256[4] memory starts;
        FeeLevelsFacet(diamond).setVpfiDiscountTable([t1, t2, t3, t4], starts);
    }

    function setInvitedReductionBps(address diamond, uint16 bps) internal beforeOpening(diamond) {
        FeeLevelsFacet(diamond).setInvitedReductionBps(bps);
    }

    function setFlashPlatformShareBps(address diamond, uint16 bps) internal beforeOpening(diamond) {
        FeeLevelsFacet(diamond).setFlashPlatformShareBps(bps);
    }

    /// @dev The caller needs RISK_ADMIN_ROLE; 0 takes the asset's limit away.
    function setAssetRewardCapBps(address diamond, address asset, uint16 bps) internal beforeOpening(diamond) {
        FeeLevelsFacet(diamond).setAssetRewardCapBps(asset, bps);
    }
}
