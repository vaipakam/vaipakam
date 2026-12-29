// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {ITreasuryFeeHost} from "../src/interfaces/ITreasuryFeeHost.sol";
import {TreasuryFacet} from "../src/facets/TreasuryFacet.sol";
import {TreasuryFeeFacet} from "../src/facets/TreasuryFeeFacet.sol";
import {LibOutflowLimiter} from "../src/libraries/LibOutflowLimiter.sol";
import {LibBuyerPayment} from "../src/libraries/LibBuyerPayment.sol";
import {LibVaultOutflow} from "../src/libraries/LibVaultOutflow.sol";
import {OutflowReason} from "../src/vault/VaultOutflowTypes.sol";
import {LibOutflowRule} from "../src/libraries/LibOutflowRule.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {LibTestOutflowLimit} from "./helpers/LibTestOutflowLimit.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {OutflowLimitBase} from "./helpers/OutflowLimitBase.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";

/// @title  BuyerMoveFacet
/// @notice Stands in for a step that hands a loan's collateral to a buyer,
///         with or without a payment for it before.
contract BuyerMoveFacet {
    /// @notice Move `amount` of `asset` out of `user`'s vault to `buyer` in
    ///         loan `loanId`'s name. With `paid` above zero, `buyer` first
    ///         pays that much of `asset` for loan `paidLoan`.
    function moveToBuyer(address user, address asset, uint256 amount, address buyer, uint256 loanId, uint256 paidLoan, uint256 paid)
        external
    {
        if (paid != 0) LibBuyerPayment.take(paidLoan, asset, buyer, paid);
        LibVaultOutflow.toLiquidationBuyer(
            user, LibVaultOutflow.ERC20, asset, 0, amount, buyer, loanId, OutflowReason.LIQUIDATION
        );
    }
}

/// @title  PlatformOutflowTest
/// @notice What the platform itself pays out (a fee to the treasury, a
///         caller's bonus, the treasury's claim) is counted in the room all
///         vaults share for that asset, so the withdrawals after it see what
///         has left. It is only counted: no such payment waits, is cut or is
///         refused, and the account's own window and its vault's room stay as
///         they were. A liquidation and a last sale prove the same end to end
///         in `ForcedSaleTerminalTest` and `LastSaleTest`.
contract PlatformOutflowTest is OutflowLimitBase {
    uint128 private constant ROOM = 100e18;
    uint256 private constant LOAN = 77;
    address private treasury = makeAddr("treasury");
    address private keeper = makeAddr("keeper");

    function setUp() public override {
        super.setUp();
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](3);
        cuts[0] = _cut(type(TreasuryFeeFacet).name, helperTest.getTreasuryFeeFacetSelectors());
        cuts[1] = _cut(type(TreasuryFacet).name, helperTest.getTreasuryFacetSelectors());
        bytes4[] memory move = new bytes4[](1);
        move[0] = BuyerMoveFacet.moveToBuyer.selector;
        cuts[2] = IDiamondCut.FacetCut(address(new BuyerMoveFacet()), IDiamondCut.FacetCutAction.Add, move);
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        LibTestVaultBeacon.setTreasury(address(diamond), treasury);
        LibTestOutflowLimit.set(address(diamond), type(uint128).max, type(uint128).max, ROOM);
        _deposit(user, token, 1_000 ether);
        _deposit(user, bare, 1_000 ether);
        _deposit(other, token, 1_000 ether);
    }

    // ─── Fees out of a vault ─────────────────────────────────────────────

    /// @notice A fee from a vault to the treasury lowers the shared room, and
    ///         neither the account's window nor its vault's room.
    function test_vaultFee_lowersTheSharedRoomOnly() public {
        bytes32 standing = _standing(user);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LibOutflowLimiter.OutflowPlatformDrawn(address(token), 30 ether, 30e18);
        _vaultFee(token, 30 ether);
        assertEq(token.balanceOf(treasury), 30 ether, "the fee was paid");
        assertEq(_room(token), ROOM - 30e18, "the shared room counts it");
        assertEq(_standing(user), standing, "the account's own line is untouched");
    }

    /// @notice A fee above the room is paid in full and empties it; the next
    ///         withdrawal, from any vault, waits.
    function test_vaultFee_aboveTheRoom_paidInFull_nextWithdrawalWaits() public {
        _vaultFee(token, 250 ether);
        assertEq(token.balanceOf(treasury), 250 ether, "paid in full");
        assertEq(_room(token), 0, "nothing left of the room");
        uint256 id = _withdraw(other, token, 1 ether);
        assertEq(_row(id).limitReason, LibOutflowRule.REASON_PLATFORM_ROOM, "the next withdrawal waits");
    }

    /// @notice A fee whose price is not vouched for is paid, and empties the
    ///         room: what left is unknown, so nothing is said to be left.
    function test_vaultFee_priceNotVouchedFor_emptiesTheRoom() public {
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LibOutflowLimiter.OutflowPlatformDrawn(address(token), 1 ether, ROOM);
        _vaultFee(token, 1 ether);
        assertEq(token.balanceOf(treasury), 1 ether, "paid");
        assertEq(_room(token), 0, "the room is empty");
    }

    /// @notice An asset without any price has no value room to lower: its
    ///         withdrawals follow the rule for unpriced assets.
    function test_vaultFee_noPrice_leavesTheValueRoom() public {
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LibOutflowLimiter.OutflowPlatformDrawn(address(bare), 5 ether, 0);
        _vaultFee(bare, 5 ether);
        assertEq(bare.balanceOf(treasury), 5 ether, "paid");
        // Without a price there is no room to read; with one, it is whole.
        assertEq(_room(bare), 0, "no value room");
        _price(address(bare), IPriceGuard.PriceStatus.Priced);
        assertEq(_room(bare), ROOM, "untouched");
    }

    /// @notice Settings that do not answer never hold a payment up; what they
    ///         could not count is on record.
    function test_settingsThatDoNotAnswer_paidAndNamedUncounted() public {
        _point(address(token));
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LibOutflowLimiter.OutflowPlatformUncounted(address(token), 2 ether);
        _vaultFee(token, 2 ether);
        token.mint(address(diamond), 3 ether);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LibOutflowLimiter.OutflowPlatformUncounted(address(token), 3 ether);
        vm.prank(address(diamond));
        TreasuryFeeFacet(address(diamond)).pushFromDiamond(address(token), keeper, 3 ether);
        assertEq(token.balanceOf(treasury), 2 ether, "the fee was paid");
        assertEq(token.balanceOf(keeper), 3 ether, "the bonus was paid");
    }

    /// @notice A price guard that answers rubbish, or with figures too large
    ///         to multiply, stops no payment either.
    function test_oddPriceAnswers_paidAll() public {
        bytes[4] memory answers = [
            bytes(""),
            abi.encode(uint256(99), uint256(1e8), uint256(8)),
            abi.encode(uint256(0), type(uint256).max, uint256(8)),
            abi.encode(uint256(0), uint256(1e8), uint256(300))
        ];
        for (uint256 i; i < answers.length; ++i) {
            vm.mockCall(
                guard, abi.encodeWithSelector(IPriceGuard.getAssetPriceStatus.selector, address(token)), answers[i]
            );
            _vaultFee(token, 1 ether);
            assertEq(token.balanceOf(treasury), (i + 1) * 1 ether, "paid");
        }
    }

    // ─── The Diamond's own payments ──────────────────────────────────────

    /// @notice A treasury share the Diamond pays out of a settlement counts.
    function test_heldShareToAnOutsideTreasury_counts() public {
        token.mint(address(diamond), 20 ether);
        vm.prank(address(diamond));
        TreasuryFeeFacet(address(diamond)).collectFeeFromDiamond(address(token), 20 ether, 0, _basis());
        assertEq(token.balanceOf(treasury), 20 ether);
        assertEq(_room(token), ROOM - 20e18);
    }

    /// @notice A bonus to a protected keeper stays on the platform, so it
    ///         counts nothing; one to a wallet that is not protected does.
    function test_bonus_protectedKeeperCountsNothing_plainWalletCounts() public {
        LibTestProtection.enable(address(diamond), keeper, 2 days);
        _push(keeper, 40 ether);
        assertEq(token.balanceOf(keeper), 0, "nothing reached the wallet");
        assertEq(
            token.balanceOf(VaultFactoryFacet(address(diamond)).getUserVaultAddress(keeper)), 40 ether, "in the vault"
        );
        assertEq(_room(token), ROOM, "it did not leave");

        // Its later withdrawal counts, once.
        uint256 id = _withdraw(keeper, token, 40 ether);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        assertEq(_room(token), ROOM, "a waiting withdrawal draws nothing");
        _pay().releasePayout(id);
        assertEq(token.balanceOf(keeper), 40 ether, "released");
        assertEq(_room(token), ROOM - 40e18, "counted once");

        _push(makeAddr("plain"), 10 ether);
        assertEq(_room(token), ROOM - 50e18, "a plain wallet's bonus counts");
    }

    /// @notice Where the Diamond is its own treasury a fee does not leave the
    ///         platform and counts nothing; the claim of it does, once.
    function test_diamondAsTreasury_feeCountsNothing_claimCountsOnce() public {
        LibTestVaultBeacon.setTreasury(address(diamond), address(diamond));
        _vaultFee(token, 25 ether);
        assertEq(_room(token), ROOM, "still on the platform");
        TreasuryFacet(address(diamond)).claimTreasuryFees(address(token), treasury);
        assertEq(token.balanceOf(treasury), 25 ether, "claimed");
        assertEq(_room(token), ROOM - 25e18, "counted when it left");
    }

    // ─── Collateral for a buyer ──────────────────────────────────────────

    /// @notice Collateral a buyer paid for earlier in the transaction is an
    ///         exchange and counts nothing, for every movement the payment
    ///         covers.
    function test_buyer_paidFor_countsNothing() public {
        address buyer = _buyer();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LibBuyerPayment.BuyerPaymentReceived(LOAN, buyer, address(token), 5 ether);
        _moveToBuyer(buyer, LOAN, LOAN, 5 ether);
        assertEq(token.balanceOf(buyer), 95 ether + 30 ether, "paid 5, received 30");
        assertEq(_room(token), ROOM, "an exchange");
    }

    /// @notice The same movement without a payment is counted like any other
    ///         that leaves the platform, and is not refused.
    function test_buyer_withoutAPayment_isCounted() public {
        address buyer = _buyer();
        _moveToBuyer(buyer, LOAN, LOAN, 0);
        assertEq(token.balanceOf(buyer), 130 ether, "paid out");
        assertEq(_room(token), ROOM - 30e18, "counted");
    }

    /// @notice A payment for another loan does not cover this one.
    function test_buyer_paidForAnotherLoan_isCounted() public {
        address buyer = _buyer();
        _moveToBuyer(buyer, LOAN, LOAN + 1, 5 ether);
        assertEq(_room(token), ROOM - 30e18, "counted");
    }

    /// @notice The push and the count are the Diamond's own steps.
    function test_onlyTheDiamondItself() public {
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        TreasuryFeeFacet(address(diamond)).pushFromDiamond(address(token), user, 1);
        vm.expectRevert(
            abi.encodeWithSelector(LibOutflowLimiter.OutflowLimitOnlyDiamondInternal.selector, address(this))
        );
        _limHost().countPlatformOutflow(address(token), 1);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _basis() private pure returns (ITreasuryFeeHost.FeeBasis memory b) {
        b.kind = ITreasuryFeeHost.FeeKind.Other;
    }

    /// @dev Stands in for the guarded step that takes a fee.
    function _vaultFee(ERC20Mock t, uint256 amount) private {
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        TreasuryFeeFacet(address(diamond)).collectFeeFromVault(user, address(t), amount, 0, _basis());
        LibTestGuard.release(address(diamond));
    }

    function _buyer() private returns (address buyer) {
        buyer = makeAddr("buyer");
        token.mint(buyer, 100 ether);
        vm.prank(buyer);
        token.approve(address(diamond), type(uint256).max);
    }

    /// @dev One step: `paid` for loan `paidLoan`, then 30 of the token to
    ///      `buyer` in `loanId`'s name.
    function _moveToBuyer(address buyer, uint256 loanId, uint256 paidLoan, uint256 paid) private {
        LibTestGuard.hold(address(diamond));
        BuyerMoveFacet(address(diamond)).moveToBuyer(user, address(token), 30 ether, buyer, loanId, paidLoan, paid);
        LibTestGuard.release(address(diamond));
    }

    function _push(address to, uint256 amount) private {
        token.mint(address(diamond), amount);
        vm.prank(address(diamond));
        TreasuryFeeFacet(address(diamond)).pushFromDiamond(address(token), to, amount);
    }

    function _room(ERC20Mock t) private view returns (uint256 roomNow) {
        (, roomNow,,) = _lim().withdrawRoom(address(t));
    }

    /// @dev The account's window and its vault's room, as one figure to
    ///      compare.
    function _standing(address who) private view returns (bytes32) {
        (, uint256 vaultRoom,,) = _lim().vaultWithdrawRoom(who, address(token));
        (bool ok, bytes memory window) = address(diamond).staticcall(abi.encodeCall(_lim().withdrawWindow, (who)));
        require(ok, "the window reads");
        return keccak256(abi.encode(vaultRoom, window));
    }
}
