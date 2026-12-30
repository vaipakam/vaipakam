// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OutflowLimitBase} from "./helpers/OutflowLimitBase.sol";
import {LibTestNftSend} from "./helpers/LibTestNftSend.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {ERC1155Mock} from "./mocks/ERC1155Mock.sol";
import {MockRentableNFT721} from "./mocks/MockRentableNFT721.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {OutflowLimitConfig} from "../src/governance/OutflowLimitConfig.sol";
import {LibOutflowLimitBounds} from "../src/governance/LibOutflowLimitBounds.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibVaultWithdraw} from "../src/libraries/LibVaultWithdraw.sol";
import {LibTestSettingsVersion} from "./helpers/LibTestSettingsVersion.sol";

/// @dev A token that tells a receiving contract of a payment, inside it.
contract TellingToken is ERC20Mock("Telling", "TEL", 18) {
    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (from != address(0) && to.code.length != 0) {
            (bool ok,) = to.call(abi.encodeCall(PassingWallet.tokensCame, (from, value)));
            ok; // most contracts don't answer
        }
    }
}

/// @dev A wallet that passes on what it receives inside the payment itself.
contract PassingWallet {
    address public immutable next;
    bool public ends;

    constructor(address next_) {
        next = next_;
    }

    /// @dev From now on it ends an NFT instead of passing it on.
    function endThem() external {
        ends = true;
    }

    function approve(address token, address who) external {
        ERC20Mock(token).approve(who, type(uint256).max);
    }

    function tokensCame(address, uint256 value) external {
        ERC20Mock(msg.sender).transfer(next, value);
    }

    function onERC721Received(address, address, uint256 id, bytes calldata) external returns (bytes4) {
        if (ends) EndableNft(msg.sender).end(id);
        else MockRentableNFT721(msg.sender).transferFrom(address(this), next, id);
        return this.onERC721Received.selector;
    }
}

contract EndableNft is MockRentableNFT721 {
    function end(uint256 id) external {
        _burn(id);
    }
}

/**
 * @title ShortWithdrawalTest
 * @notice Every withdrawal states the least that has to arrive. When less
 *         arrives it is refused and takes nothing with it; one that waits keeps
 *         its figure; the escape and the recovery pay what arrives.
 */
contract ShortWithdrawalTest is OutflowLimitBase {
    FeeOnTransferERC20Mock charging;
    ERC1155Mock multi;
    address friend = makeAddr("friend");

    function setUp() public override {
        super.setUp();
        charging = new FeeOnTransferERC20Mock("Charging", "CHG", 18);
        multi = new ERC1155Mock();
        _price(address(charging), IPriceGuard.PriceStatus.Priced);
        charging.mint(user, 1_000_000 ether);
        multi.mint(user, 3, 10);
        vm.startPrank(user);
        charging.approve(address(diamond), type(uint256).max);
        multi.setApprovalForAll(address(diamond), true);
        vm.stopPrank();
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _ask(address who, ERC20Mock t, uint256 amount, address to, uint256 least) internal returns (uint256 id) {
        vm.prank(who);
        id = _depo().withdrawFromVault(who, K20, address(t), 0, amount, to, least);
    }

    function _short(uint256 least, uint256 got) internal view returns (bytes memory) {
        return abi.encodeWithSelector(IVaipakamErrors.TokenDeliveryShort.selector, address(charging), least, got);
    }

    function _outOfRange(uint256 least, uint256 lowest, uint256 highest) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(LibVaultWithdraw.LeastArrivesOutOfRange.selector, least, lowest, highest);
    }

    /// @dev Everything a refusal has to leave as it was.
    function _state(address who, address asset) internal returns (bytes32) {
        (uint256 total, uint256 reserved, uint256 a, uint256 b) = _lim().withdrawWindow(who);
        address vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(who);
        return keccak256(
            abi.encode(
                total,
                reserved,
                a,
                b,
                ERC20Mock(asset).balanceOf(vault),
                ERC20Mock(asset).balanceOf(who),
                _depo().withdrawableNow(who, K20, asset, 0),
                VaultFactoryFacet(address(diamond)).getTrackedHolding(who, asset, 0),
                _pay().getPayoutEarmark(who, asset, 0)
            )
        );
    }

    // ─── Paid at once ────────────────────────────────────────────────────

    function testAFullFigureRefusesAShortPaymentAndNothingMoves() public {
        _deposit(user, charging, 500 ether);
        charging.setFeeBps(100);
        bytes32 before = _state(user, address(charging));
        vm.prank(user);
        vm.expectRevert(_short(100 ether, 99 ether));
        _depo().withdrawFromVault(user, K20, address(charging), 0, 100 ether, user, 100 ether);
        assertEq(_state(user, address(charging)), before, "room, free balance and vault as before");
    }

    function testTheFigureIsHeldToTheUnit() public {
        _deposit(user, charging, 500 ether);
        charging.setFeeBps(100);
        vm.prank(user);
        vm.expectRevert(_short(99 ether + 1, 99 ether));
        _depo().withdrawFromVault(user, K20, address(charging), 0, 100 ether, user, 99 ether + 1);
        uint256 w0 = charging.balanceOf(user);
        _ask(user, charging, 100 ether, user, 99 ether);
        assertEq(charging.balanceOf(user) - w0, 99 ether, "exactly the figure goes through");
        _ask(user, charging, 100 ether, user, 0);
        assertEq(charging.balanceOf(user) - w0, 198 ether, "and so does a lower one");
        assertEq(_depo().withdrawableNow(user, K20, address(charging), 0), 300 ether, "booked whole, as it left");
    }

    function testAFigureAboveTheAmountIsRefused() public {
        _deposit(user, token, 10 ether);
        vm.prank(user);
        vm.expectRevert(_outOfRange(1 ether + 1, 0, 1 ether));
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether + 1);
    }

    function testFuzzAPaymentGoesThroughExactlyWhenItsFigureArrives(uint96 amount, uint96 least, uint16 fee) public {
        amount = uint96(bound(amount, 1, 900 ether));
        least = uint96(bound(least, 0, amount));
        fee = uint16(bound(fee, 0, 10_000));
        _deposit(user, charging, amount);
        charging.setFeeBps(fee);
        uint256 arrives = amount - uint256(amount) * fee / 10_000;
        bytes32 before = _state(user, address(charging));
        vm.prank(user);
        if (arrives < least) vm.expectRevert(_short(least, arrives));
        _depo().withdrawFromVault(user, K20, address(charging), 0, amount, user, least);
        if (arrives < least) assertEq(_state(user, address(charging)), before, "nothing moved");
        else assertEq(_depo().withdrawableNow(user, K20, address(charging), 0), 0, "paid");
    }

    // ─── Waiting ─────────────────────────────────────────────────────────

    function testATokenThatStartsToChargeWhileItWaitsIsRefusedUntilTheOwnerAsksAgain() public {
        _deposit(user, charging, 5_000 ether);
        uint256 id = _ask(user, charging, 5_000 ether, user, 5_000 ether);
        assertEq(_row(id).leastArrives, 5_000 ether, "the row shows its figure");
        charging.setFeeBps(100);
        vm.warp(_row(id).releaseAt);
        bytes32 before = _state(user, address(charging));
        bytes32 row = keccak256(abi.encode(_row(id)));
        vm.expectRevert(_short(5_000 ether, 4_950 ether));
        _pay().releasePayout(id);
        assertEq(_state(user, address(charging)), before, "room, hold and vault as before");
        assertEq(keccak256(abi.encode(_row(id))), row, "the row too");

        // Its last date lifts the limit's holds, not the owner's own figure.
        vm.warp(uint256(_row(id).releaseAt) + _row(id).lastWait + 30 days);
        vm.expectRevert(_short(5_000 ether, 4_950 ether));
        _pay().releasePayout(id);

        // Cancelled in a pause too, and asked again with what does arrive.
        AdminFacet(address(diamond)).pause();
        vm.prank(user);
        _pay().cancelPayout(id);
        AdminFacet(address(diamond)).unpause();
        id = _ask(user, charging, 5_000 ether, user, 4_950 ether);
        vm.warp(_row(id).releaseAt);
        uint256 w0 = charging.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(charging.balanceOf(user) - w0, 4_950 ether, "paid at the lower figure");
        assertEq(_row(id).delivered, 4_950 ether);
    }

    /// Each part has to bring its own share, rounded down; one that is refused
    /// changes no later one, and all shares together are the whole figure.
    function testEachPartBringsItsShareAndARefusedOneHoldsNoOther() public {
        cfg.propose(LibOutflowLimitBounds.Param.VaultRoom, 100_000e18, 24 hours);
        _deposit(user, charging, 250_000 ether);
        uint256 id = _ask(user, charging, 250_000 ether, user, 7);
        uint256 at = _row(id).releaseAt;
        vm.warp(at);
        _pay().releasePayout(id);
        assertEq(_row(id).amount, 150_000 ether);
        assertEq(_row(id).leastArrives, 5, "7 x 100/250 rounded down is 2");

        vm.warp(at + 24 hours);
        charging.setFeeBps(10_000);
        bytes32 row = keccak256(abi.encode(_row(id)));
        vm.expectRevert(_short(3, 0)); // 5 x 100/150
        _pay().releasePayout(id);
        assertEq(keccak256(abi.encode(_row(id))), row, "the refused part left the row alone");

        charging.setFeeBps(0);
        _pay().releasePayout(id);
        assertEq(_row(id).leastArrives, 2);
        vm.warp(at + 48 hours);
        charging.setFeeBps(10_000);
        vm.expectRevert(_short(2, 0)); // the last part takes what is left
        _pay().releasePayout(id);
        charging.setFeeBps(0);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
    }

    function testAnAllowlistedAddressAndACosignedPayoutKeepTheFigure() public {
        _deposit(user, charging, 100 ether);
        LibTestProtection.enable(address(diamond), user, 2 days);
        LibTestProtection.addSigner(address(diamond), user, user, other, 2 days);
        LibTestProtection.allow(address(diamond), user, user, friend, 2 days);
        uint256 id = _ask(user, charging, 10 ether, friend, 10 ether);
        assertEq(_row(id).leastArrives, 10 ether, "what the signer agrees to is in the row");
        vm.prank(other);
        _pay().cosignPayout(id);
        charging.setFeeBps(100);
        vm.warp(_row(id).releaseAt);
        vm.expectRevert(_short(10 ether, 9.9 ether));
        _pay().releasePayout(id);
        assertTrue(_row(id).cosigned, "the co-signature stands");
        charging.setFeeBps(0);
        _pay().releasePayout(id);
        assertEq(charging.balanceOf(friend), 10 ether, "it paid the listed address once the token stopped charging");
    }

    // ─── Escape and recovery ─────────────────────────────────────────────

    function testTheEscapePaysWhatArrives() public {
        _deposit(user, charging, 100 ether);
        _deposit(user, token, 100 ether);
        charging.setFeeBps(100);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        uint256 c0 = charging.balanceOf(user);
        uint256 t0 = token.balanceOf(user);
        vm.startPrank(user);
        _pay().escapeWithdraw(K20, address(charging), 0, 100 ether, user);
        _pay().escapeWithdraw(K20, address(token), 0, 100 ether, user);
        vm.stopPrank();
        assertEq(charging.balanceOf(user) - c0, 99 ether, "less its charge");
        assertEq(token.balanceOf(user) - t0, 100 ether);
    }

    function testARecoveryAddressIsPaidWhatArrivesWhateverTheFigure() public {
        _deposit(user, charging, 100 ether);
        _deposit(user, token, 100 ether);
        LibTestProtection.enable(address(diamond), user, 2 days);
        address recovery = LibTestProtection.recoveryOf(user);
        charging.setFeeBps(100);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        assertEq(_ask(user, charging, 100 ether, recovery, 100 ether), 0, "paid at once");
        assertEq(_ask(user, token, 100 ether, recovery, 100 ether), 0);
        assertEq(charging.balanceOf(recovery), 99 ether, "one token that charges holds nothing back");
        assertEq(token.balanceOf(recovery), 100 ether);
    }

    // ─── A wallet that passes it on ──────────────────────────────────────

    function testAnNftMovesWholeAndTakesNoLowerFigure() public {
        nft.mint(user, 7);
        LibTestNftSend.send(address(diamond), user, LibVaipakam.AssetType.ERC721, address(nft), 7, 1);
        uint8 k1155 = uint8(LibVaipakam.AssetType.ERC1155);
        LibTestNftSend.send(address(diamond), user, LibVaipakam.AssetType.ERC1155, address(multi), 3, 10);
        vm.startPrank(user);
        vm.expectRevert(_outOfRange(0, 1, 1));
        _depo().withdrawFromVault(user, K721, address(nft), 7, 1, user, 0);
        vm.expectRevert(_outOfRange(3, 4, 4));
        _depo().withdrawFromVault(user, k1155, address(multi), 3, 4, user, 3);
        _depo().withdrawFromVault(user, K721, address(nft), 7, 1, user, 1);
        _depo().withdrawFromVault(user, k1155, address(multi), 3, 4, user, 4);
        vm.stopPrank();
        assertEq(nft.ownerOf(7), user);
        assertEq(multi.balanceOf(user, 3), 4);
    }

    function testAWalletMayPassAnNftOnInThePaymentItself() public {
        EndableNft e = new EndableNft();
        PassingWallet w = new PassingWallet(friend);
        for (uint256 id = 1; id < 3; ++id) {
            e.mint(address(w), id);
            LibTestNftSend.send(address(diamond), address(w), LibVaipakam.AssetType.ERC721, address(e), id, 1);
        }
        vm.prank(address(w));
        assertEq(_depo().withdrawFromVault(address(w), K721, address(e), 1, 1, address(w), 1), 0, "paid");
        assertEq(e.ownerOf(1), friend, "the wallet passed it on in the same call");
        w.endThem();
        vm.prank(address(w));
        assertEq(_depo().withdrawFromVault(address(w), K721, address(e), 2, 1, address(w), 1), 0, "or ended it");
    }

    /// What a wallet passes on inside the payment never shows in its balance,
    /// so its owner states a lower figure.
    function testAWalletMayPassTokensOnWithALowerFigure() public {
        TellingToken t = new TellingToken();
        _price(address(t), IPriceGuard.PriceStatus.Priced);
        PassingWallet w = new PassingWallet(friend);
        t.mint(address(w), 10 ether);
        w.approve(address(t), address(diamond));
        LibTestSettingsVersion.deposit(address(diamond), address(w), K20, address(t), 0, 10 ether);
        vm.prank(address(w));
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.TokenDeliveryShort.selector, address(t), 10 ether, 0)
        );
        _depo().withdrawFromVault(address(w), K20, address(t), 0, 10 ether, address(w), 10 ether);
        _ask(address(w), t, 10 ether, address(w), 0);
        assertEq(t.balanceOf(friend), 10 ether);
    }
}
