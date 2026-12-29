// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultRepayFacet} from "../src/facets/VaultRepayFacet.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibOwnSpend} from "../src/libraries/LibOwnSpend.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibHolderStepGuard} from "../src/libraries/LibHolderStepGuard.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {VaultAssetRepayFacet} from "../src/facets/VaultAssetRepayFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {ReadyBalanceFacet} from "../src/facets/ReadyBalanceFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {TreasuryFacet} from "../src/facets/TreasuryFacet.sol";
import {Vm} from "forge-std/Vm.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ITreasuryFeeHost} from "../src/interfaces/ITreasuryFeeHost.sol";
import {ISwapAttemptHost} from "../src/interfaces/ISwapAttemptHost.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @title VaultAssetRepayTest
/// @notice #4210 — repaying a loan by selling a token from the holder's own
///         vault. The sale's measured proceeds pay the ordinary repayment
///         (the holder named as payer); what is left goes back to the vault
///         as own balance, outside the Ready balance; nothing but the
///         holder's own free balance is sold.
contract VaultAssetRepayTest is SetupTest {
    uint256 internal loanId;
    address internal payTok;
    MockSwapAdapter internal adapter;
    uint256 internal adapterIdx;

    function setUp() public {
        setupHelper();
        // Every price is $1, so the swap mock trades one for one and the
        // loans sit under the #4164 exposure limit set up by SetupTest.
        mockOraclePrice(mockERC20, 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1e8, 8);
        payTok = address(new ERC20Mock("PayToken", "PAY", 18));
        mockOraclePrice(payTok, 1e8, 8);

        adapter = new MockSwapAdapter("swap");
        ERC20Mock(mockERC20).mint(address(adapter), 1_000_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(adapter));
        adapterIdx = AdminFacet(address(diamond)).getSwapAdapters().length - 1;

        _createLoan();
        loanId = 1;
        // Past the withdrawal delay from the loan's opening; the wait has its
        // own test below.
        vm.warp(vm.getBlockTimestamp() + 1 days);
    }

    // ─── Helpers ──────────────────────────────────────────────────────

    function _createLoan() internal {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: 1000 ether,
                interestRateBps: 1200,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 5000 ether,
                durationDays: 90,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: true,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 1000 ether,
                interestRateBpsMax: 1200,
                collateralAmountMax: 5000 ether,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: false,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    function _loan(uint256 id) internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(id);
    }

    function _vault(address who) internal view returns (address) {
        return VaultFactoryFacet(address(diamond)).getUserVaultAddress(who);
    }

    function _addToVault(address who, address asset, uint256 amount) internal {
        ERC20Mock(asset).mint(who, amount);
        vm.startPrank(who);
        IERC20(asset).approve(address(diamond), amount);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), asset, 0, amount);
        vm.stopPrank();
    }

    function _own(address who, address asset) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, asset, 0);
    }

    function _due(uint256 id) internal view returns (uint256) {
        return RepayFacet(address(diamond)).calculateRepaymentAmount(id);
    }

    function _calls() internal view returns (LibSwap.AdapterCall[] memory calls) {
        calls = new LibSwap.AdapterCall[](1);
        calls[0] = LibSwap.AdapterCall({adapterIdx: adapterIdx, data: ""});
    }

    function _req(uint256 id, address asset, uint256 sell, uint256 minOut, bool full, uint256 part)
        internal
        view
        returns (VaultAssetRepayFacet.SaleRepay memory)
    {
        return VaultAssetRepayFacet.SaleRepay({
            loanId: id,
            payAsset: asset,
            sellAmount: sell,
            minOut: minOut,
            full: full,
            partialAmount: part,
            acceptUnpriced: false,
            validUntil: uint64(vm.getBlockTimestamp() + 1 hours)
        });
    }

    function _repay(address who, VaultAssetRepayFacet.SaleRepay memory r) internal {
        LibSwap.AdapterCall[] memory calls = _calls();
        vm.prank(who);
        VaultAssetRepayFacet(address(diamond)).repayWithVaultAsset(r, calls);
    }

    function _repayExpecting(address who, VaultAssetRepayFacet.SaleRepay memory r, bytes memory err) internal {
        LibSwap.AdapterCall[] memory calls = _calls();
        vm.prank(who);
        vm.expectRevert(err);
        VaultAssetRepayFacet(address(diamond)).repayWithVaultAsset(r, calls);
    }

    /// @dev The Diamond's balance of the lending asset with what it keeps
    ///      as its own treasury set aside: the step must leave the rest where
    ///      it began.
    function _diamondLessTreasury() internal view returns (uint256) {
        uint256 bal = IERC20(mockERC20).balanceOf(address(diamond));
        (bool ok, bytes memory r) = address(diamond).staticcall(abi.encodeWithSignature("getTreasury()"));
        require(ok, "treasury");
        if (abi.decode(r, (address)) != address(diamond)) return bal;
        return bal - TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20);
    }

    function _unpriced(address asset) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, asset),
            abi.encode(OracleFacet.PriceStatus.Unavailable, uint256(0), uint8(8))
        );
    }

    // ─── Full and part repayment ──────────────────────────────────────

    /// @dev The sale pays the ordinary full repayment exactly as a wallet
    ///      would; the rest returns to the vault as own balance, and the
    ///      Diamond keeps nothing of the lending asset.
    function test_full_paysLikeAWallet_leftoverToTheVault() public {
        vm.warp(vm.getBlockTimestamp() + 30 days);
        uint256 due = _due(loanId);
        address lenderVault = _vault(lender);

        uint256 snap = vm.snapshotState();
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        uint256 walletLender = IERC20(mockERC20).balanceOf(lenderVault);
        vm.revertToState(snap);

        uint256 sell = due + 50 ether;
        _addToVault(borrower, payTok, sell);
        uint256 own0 = _own(borrower, mockERC20);
        uint256 wallet0 = IERC20(mockERC20).balanceOf(borrower);
        uint256 diamond0 = _diamondLessTreasury();

        vm.expectEmit(true, true, false, false, address(diamond));
        emit VaultAssetRepayFacet.RepaidWithVaultAsset(
            loanId, borrower, payTok, sell, mockERC20, sell, due, 50 ether, true, adapterIdx, 0, 1
        );
        _repay(borrower, _req(loanId, payTok, sell, 0, true, 0));

        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid");
        assertEq(IERC20(mockERC20).balanceOf(lenderVault), walletLender, "lender paid as by a wallet");
        assertEq(_own(borrower, payTok), 0, "exactly the amount asked was sold");
        assertEq(_own(borrower, mockERC20), own0 + 50 ether, "the leftover is own balance");
        assertEq(IERC20(mockERC20).balanceOf(borrower), wallet0, "no wallet outflow");
        assertEq(_diamondLessTreasury(), diamond0, "nothing stays on the Diamond");
    }

    /// @dev A part repayment retires the principal asked for; the rest of
    ///      the sale returns to the vault.
    function test_part_reducesPrincipal_leftoverToTheVault() public {
        vm.warp(vm.getBlockTimestamp() + 30 days);
        RepayPeriodicFacet.PartialRepayPreview memory pp =
            RepayPeriodicFacet(address(diamond)).previewPartialRepay(loanId, 200 ether, address(this));
        assertEq(pp.refusal.length, 0, "a part repayment is open");
        uint256 sell = pp.payerTotal + 10 ether;
        _addToVault(borrower, payTok, sell);
        uint256 own0 = _own(borrower, mockERC20);
        uint256 diamond0 = _diamondLessTreasury();
        uint256 principal0 = _loan(loanId).principal;

        _repay(borrower, _req(loanId, payTok, sell, 0, false, 200 ether));

        assertEq(_loan(loanId).principal, principal0 - 200 ether, "principal reduced");
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Active), "still open");
        assertEq(_own(borrower, mockERC20), own0 + 10 ether, "the leftover is own balance");
        assertEq(_diamondLessTreasury(), diamond0, "nothing stays on the Diamond");
    }

    // ─── Who may ──────────────────────────────────────────────────────

    /// @dev Someone who does not hold the borrower side may not sell from
    ///      their vault to repay it; the lender side may not either.
    function test_payerNotTheHolder_refused() public {
        address friend = makeAddr("friend");
        _addToVault(friend, payTok, 2000 ether);
        _repayExpecting(
            friend,
            _req(loanId, payTok, 2000 ether, 0, true, 0),
            abi.encodeWithSelector(IVaipakamErrors.NotNFTOwner.selector)
        );
        _addToVault(lender, payTok, 2000 ether);
        _repayExpecting(
            lender,
            _req(loanId, payTok, 2000 ether, 0, true, 0),
            abi.encodeWithSelector(IVaipakamErrors.NotNFTOwner.selector)
        );
    }

    /// @dev The lending asset itself is not sold: it repays from the vault
    ///      directly.
    function test_lendingAssetOffered_refused() public {
        _addToVault(borrower, mockERC20, 2000 ether);
        _repayExpecting(
            borrower,
            _req(loanId, mockERC20, 2000 ether, 0, true, 0),
            abi.encodeWithSelector(VaultAssetRepayFacet.VaultAssetNotSellable.selector, mockERC20)
        );
    }

    /// @dev The loan's own collateral and a reserve are in the vault in the
    ///      asset offered, but neither is free balance: the sale is refused
    ///      whole and nothing leaves the vault.
    function test_collateralOrReserveWouldCover_refused() public {
        address coll = mockCollateralERC20;
        vm.startPrank(borrower);
        ERC20Mock(coll).mint(borrower, 500 ether);
        IERC20(coll).approve(address(diamond), 500 ether);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), 0, loanId, 1, 500 ether);
        vm.stopPrank();
        uint256 own0 = _own(borrower, coll);
        uint256 inVault = IERC20(coll).balanceOf(_vault(borrower));
        assertGe(inVault, 5500 ether, "collateral and reserve sit in the vault");

        _repayExpecting(
            borrower,
            _req(loanId, coll, 1500 ether, 0, true, 0),
            abi.encodeWithSelector(LibOwnSpend.VaultOwnBalanceShort.selector, borrower, coll, own0, 1500 ether)
        );
        assertEq(IERC20(coll).balanceOf(_vault(borrower)), inVault, "nothing left the vault");
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Active), "still active");
    }

    // ─── The sale's least ─────────────────────────────────────────────

    /// @dev A sale that brings exactly the holder's least pays; one that
    ///      brings less is refused whole.
    function test_saleAtTheLeast_paysAndBelowIsRefused() public {
        vm.warp(vm.getBlockTimestamp() + 30 days);
        uint256 due = _due(loanId);
        uint256 sell = due + 100 ether;
        _addToVault(borrower, payTok, sell);
        // The route brings 99% of what is sold.
        adapter.setOutputMultiplierBps(9_900);
        uint256 brings = (sell * 9_900) / 10_000;

        uint256 snap = vm.snapshotState();
        _repayExpecting(
            borrower,
            _req(loanId, payTok, sell, brings + 1, true, 0),
            abi.encodeWithSelector(VaultAssetRepayFacet.VaultAssetSaleAllRoutesFailed.selector)
        );
        assertEq(_own(borrower, payTok), sell, "nothing sold below the least");
        vm.revertToState(snap);

        _repay(borrower, _req(loanId, payTok, sell, brings, true, 0));
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "paid at the least");
    }

    /// @dev Without a price the holder must both state a least and agree to
    ///      sell without one; with both, the sale goes ahead bounded by the
    ///      least alone.
    function test_unpricedToken_needsConsent() public {
        vm.warp(vm.getBlockTimestamp() + 30 days);
        uint256 due = _due(loanId);
        uint256 sell = due + 10 ether;
        _addToVault(borrower, payTok, sell);
        _unpriced(payTok);

        VaultAssetRepayFacet.SaleRepay memory r = _req(loanId, payTok, sell, due, true, 0);
        bytes memory needsConsent =
            abi.encodeWithSelector(VaultAssetRepayFacet.VaultAssetUnpricedNeedsConsent.selector, payTok, mockERC20);
        _repayExpecting(borrower, r, needsConsent);
        r.acceptUnpriced = true;
        r.minOut = 0;
        _repayExpecting(borrower, r, needsConsent);

        r.minOut = due;
        _repay(borrower, r);
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid with consent");
    }

    /// @dev PLT-090: with the sequencer down or in its recovery grace, no sale
    ///      runs, not even an unpriced one the holder consented to (its price
    ///      read never reaches the sequencer check); the preview says so, and
    ///      the plain repayment from a wallet stays open.
    function test_sequencerUnhealthy_unpricedSaleRefused_walletStaysOpen() public {
        vm.warp(vm.getBlockTimestamp() + 30 days);
        uint256 due = _due(loanId);
        uint256 sell = due + 10 ether;
        _addToVault(borrower, payTok, sell);
        _unpriced(payTok);
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(OracleFacet.sequencerHealthyRecording.selector), abi.encode(false)
        );
        vm.mockCall(address(diamond), abi.encodeWithSelector(OracleFacet.sequencerHealthy.selector), abi.encode(false));

        VaultAssetRepayFacet.SaleRepay memory r = _req(loanId, payTok, sell, due, true, 0);
        r.acceptUnpriced = true;
        bytes memory down = abi.encodeWithSelector(VaultAssetRepayFacet.SequencerUnhealthy.selector);
        _repayExpecting(borrower, r, down);
        VaultAssetRepayFacet.VaultAssetRepayPreview memory p = VaultAssetRepayFacet(address(diamond))
            .previewRepayWithVaultAsset(loanId, borrower, payTok, sell, due, true, 0);
        assertEq(p.refusal, down, "the preview names the refusal");
        assertEq(_own(borrower, payTok), sell, "nothing sold");

        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid from the wallet");
    }

    /// @dev The full branch's preview agrees with the step: past the grace end
    ///      an Active loan is still repaid whole (row 68), and on an ended
    ///      loan both name InvalidLoanStatus, never an empty refusal over a
    ///      zero amount.
    function test_fullPreview_matchesTheStep_pastGraceAndEnded() public {
        uint256 sell = 2000 ether;
        _addToVault(borrower, payTok, sell);
        uint256 t0 = vm.getBlockTimestamp();
        (,,, uint256 graceEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(loanId);
        vm.warp(graceEnd + 1);
        assertEq(_previewFull(sell), "", "past grace: open in full");
        LibSwap.AdapterCall[] memory calls = _calls();
        VaultAssetRepayFacet.SaleRepay memory r = _req(loanId, payTok, sell, 0, true, 0);
        uint256 snap = vm.snapshotState();
        vm.prank(borrower);
        VaultAssetRepayFacet(address(diamond)).repayWithVaultAsset(r, calls);
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "past grace: repaid from a sale");
        vm.revertToState(snap);

        vm.warp(t0);
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        bytes memory ended = abi.encodeWithSelector(IVaipakamErrors.InvalidLoanStatus.selector);
        assertEq(_previewFull(sell), ended, "ended: the preview names it");
        _repayExpecting(borrower, _req(loanId, payTok, sell, 0, true, 0), ended);
    }

    function _previewFull(uint256 sell) internal view returns (bytes memory) {
        return VaultAssetRepayFacet(address(diamond))
            .previewRepayWithVaultAsset(loanId, borrower, payTok, sell, 0, true, 0).refusal;
    }

    /// @dev Proceeds short of what the repayment needs: nothing moves.
    function test_proceedsShortOfTheNeed_nothingMoves() public {
        vm.warp(vm.getBlockTimestamp() + 30 days);
        uint256 due = _due(loanId);
        uint256 sell = due - 1 ether;
        _addToVault(borrower, payTok, sell);
        LibSwap.AdapterCall[] memory calls = _calls();
        VaultAssetRepayFacet.SaleRepay memory r = _req(loanId, payTok, sell, 0, true, 0);
        vm.prank(borrower);
        vm.expectPartialRevert(VaultAssetRepayFacet.SaleProceedsShort.selector);
        VaultAssetRepayFacet(address(diamond)).repayWithVaultAsset(r, calls);
        assertEq(_own(borrower, payTok), sell, "nothing sold");
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Active), "still active");
    }

    /// @dev A failing route is skipped and the next one completes the sale.
    function test_routeFailsThenNextCompletes() public {
        vm.warp(vm.getBlockTimestamp() + 30 days);
        uint256 sell = _due(loanId) + 1 ether;
        _addToVault(borrower, payTok, sell);
        MockSwapAdapter broken = new MockSwapAdapter("broken");
        broken.setShouldRevert(true);
        AdminFacet(address(diamond)).addSwapAdapter(address(broken));
        LibSwap.AdapterCall[] memory calls = new LibSwap.AdapterCall[](2);
        calls[0] = LibSwap.AdapterCall({adapterIdx: AdminFacet(address(diamond)).getSwapAdapters().length - 1, data: ""});
        calls[1] = LibSwap.AdapterCall({adapterIdx: adapterIdx, data: ""});
        VaultAssetRepayFacet.SaleRepay memory r = _req(loanId, payTok, sell, 0, true, 0);
        vm.recordLogs();
        vm.prank(borrower);
        VaultAssetRepayFacet(address(diamond)).repayWithVaultAsset(r, calls);
        // A failed attempt unwinds whole, its own count included; the event
        // names the route that sold.
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 routeUsed = type(uint256).max;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != VaultAssetRepayFacet.RepaidWithVaultAsset.selector) continue;
            (,,,,,,, routeUsed,,) = abi.decode(
                logs[i].data, (address, uint256, address, uint256, uint256, uint256, bool, uint256, uint256, uint8)
            );
        }
        assertEq(routeUsed, adapterIdx, "the second route sold");
        assertEq(adapter.callCount(), 1, "the next route sold once");
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid");
    }

    // ─── The leftover ─────────────────────────────────────────────────

    /// @dev On a protected account only Ready balance is sold, and the
    ///      leftover returns as own balance outside the Ready balance.
    function test_protected_sellsReady_leftoverNotReady() public {
        vm.warp(vm.getBlockTimestamp() + 30 days);
        uint256 due = _due(loanId);
        uint256 sell = due + 40 ether;
        _addToVault(borrower, payTok, 500 ether); // protected, not Ready
        LibTestProtection.enable(address(diamond), borrower, 3 days);
        ERC20Mock(payTok).mint(borrower, sell);
        vm.startPrank(borrower);
        IERC20(payTok).approve(address(diamond), sell);
        ReadyBalanceFacet(address(diamond)).depositToReady(payTok, sell);
        vm.stopPrank();
        uint256 own0 = _own(borrower, mockERC20);
        uint256 ready0 = ReadyBalanceFacet(address(diamond)).readySpendable(borrower, mockERC20);

        _repay(borrower, _req(loanId, payTok, sell, 0, true, 0));

        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid");
        assertEq(ReadyBalanceFacet(address(diamond)).readySpendable(borrower, payTok), 0, "Ready sold");
        assertEq(_own(borrower, payTok), 500 ether, "the Protected part stays");
        // The repayment's own accrual may move the due by a second; read the
        // leftover from the balance, and check it is not Ready.
        assertGt(_own(borrower, mockERC20), own0, "the leftover arrived");
        assertEq(
            ReadyBalanceFacet(address(diamond)).readySpendable(borrower, mockERC20), ready0, "the leftover is not Ready"
        );
    }

    // ─── Refusals that keep the plain repayment open ──────────────────

    /// @dev A holder flagged by the platform's own list may not repay by a
    ///      sale; the plain repayment from a wallet stays open.
    function test_flaggedHolder_refused_walletStaysOpen() public {
        _addToVault(borrower, payTok, 2000 ether);
        MockSanctionsList sanctions = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(sanctions));
        sanctions.setFlagged(borrower, true);
        _repayExpecting(
            borrower,
            _req(loanId, payTok, 2000 ether, 0, true, 0),
            abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, borrower)
        );
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid from the wallet");
    }

    /// @dev PLT-065: the sale route asks the opening screen, so a set screen
    ///      that cannot be read refuses it; the plain repayment from a wallet
    ///      is a close-out and stays open on the outage.
    function test_unreadableScreen_refused_walletStaysOpen() public {
        _addToVault(borrower, payTok, 2000 ether);
        MockSanctionsList sanctions = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(sanctions));
        sanctions.setRevertOnRead(true);
        _repayExpecting(
            borrower,
            _req(loanId, payTok, 2000 ether, 0, true, 0),
            abi.encodeWithSelector(IVaipakamErrors.SanctionsOracleUnavailable.selector)
        );
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid from the wallet");
    }

    /// @dev The lending asset refused on delivery to the lender's vault: the
    ///      lender's due waits in the holder's vault under a lien for the
    ///      lender side, as after a wallet repayment, and the loan closes.
    function test_tokenRefusedOnDelivery_lenderDueParked() public {
        vm.warp(vm.getBlockTimestamp() + 30 days);
        uint256 due = _due(loanId);
        uint256 sell = due + 5 ether;
        _addToVault(borrower, payTok, sell);
        address lenderVault = _vault(lender);
        uint256 lender0 = IERC20(mockERC20).balanceOf(lenderVault);
        uint256 borrowerVault0 = IERC20(mockERC20).balanceOf(_vault(borrower));
        uint256 diamond0 = _diamondLessTreasury();

        vm.mockCallRevert(mockERC20, abi.encodeWithSelector(IERC20.transfer.selector, lenderVault), bytes("refused"));
        _repay(borrower, _req(loanId, payTok, sell, 0, true, 0));
        vm.clearMockedCalls();

        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid");
        assertEq(IERC20(mockERC20).balanceOf(lenderVault), lender0, "nothing reached the lender's vault");
        assertGt(
            IERC20(mockERC20).balanceOf(_vault(borrower)), borrowerVault0 + 5 ether, "the due waits in the holder's vault"
        );
        assertEq(_diamondLessTreasury(), diamond0, "nothing stays on the Diamond");
    }

    // ─── The wait and the lock ────────────────────────────────────────

    /// @dev The sale leaves the vault as a holder sale: it waits the
    ///      withdrawal delay from the loan's opening, and opens at the time
    ///      the refusal names.
    /// @custom:spec VLT-157 extra
    function test_waitWhileNewlyHeld_thenOpens() public {
        _createLoan();
        uint256 id2 = 2;
        (, uint256 opensAt) = VaultOutflowFacet(address(diamond)).holderStepBlocker(id2, borrower);
        assertEq(opensAt, vm.getBlockTimestamp() + 24 hours, "the default delay from the opening");
        uint256 sell = 1500 ether;
        _addToVault(borrower, payTok, sell);

        vm.warp(opensAt - 1);
        mockOraclePrice(payTok, 1e8, 8);
        _repayExpecting(
            borrower,
            _req(id2, payTok, sell, 0, true, 0),
            abi.encodeWithSelector(IVaipakamErrors.BorrowerSideNewlyHeld.selector, id2, opensAt)
        );
        VaultAssetRepayFacet.VaultAssetRepayPreview memory p = VaultAssetRepayFacet(address(diamond))
            .previewRepayWithVaultAsset(id2, borrower, payTok, sell, 0, true, 0);
        assertEq(p.holderStepCode, LibHolderStepGuard.NEWLY_HELD, "the preview names the wait");
        assertEq(p.opensAt, opensAt, "and when it opens");

        vm.warp(opensAt);
        _repay(borrower, _req(id2, payTok, sell, 0, true, 0));
        assertEq(uint8(_loan(id2).status), uint8(LibVaipakam.LoanStatus.Repaid), "open at the time named");
    }

    /// @dev While the account is locked the sale is refused; the plain
    ///      repayment from a wallet stays open.
    /// @custom:spec VLT-422 extra
    function test_locked_refused_walletStaysOpen() public {
        _addToVault(borrower, payTok, 2000 ether);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        _repayExpecting(
            borrower,
            _req(loanId, payTok, 2000 ether, 0, true, 0),
            abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower)
        );
        VaultAssetRepayFacet.VaultAssetRepayPreview memory p = VaultAssetRepayFacet(address(diamond))
            .previewRepayWithVaultAsset(loanId, borrower, payTok, 2000 ether, 0, true, 0);
        assertEq(
            p.refusal,
            abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower),
            "the preview names the lock"
        );
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid from the wallet");
    }

    // ─── The leg hosts ────────────────────────────────────────────────

    /// @dev The two leg hosts take calls from the Diamond only.
    function test_legHosts_selfOnly() public {
        LibVaipakam.LegTerms memory t = LibVaipakam.LegTerms(
            loanId, _loan(loanId).lenderTokenId, LibVaipakam.LegPurpose.Repayment, mockERC20, 1, 1
        );
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        VaultAssetRepayFacet(address(diamond)).payRepaymentFromSale(t, borrower, 0, _basis());
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        VaultAssetRepayFacet(address(diamond)).payPartialFromSale(t, borrower, 0, 0, 0, _basis());
    }


    // ─── The step's own refusals ──────────────────────────────────────

    /// @dev Only a loan of an ERC-20 can be repaid by a sale: a rental is
    ///      refused before anything leaves the vault.
    function test_rental_refused() public {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockNft721,
                amount: 10,
                interestRateBps: 500,
                collateralAsset: address(0),
                collateralAmount: 0,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC721,
                tokenId: 1,
                quantity: 1,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: true,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 10,
                interestRateBpsMax: 500,
                collateralAmountMax: 0,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: false,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        _signAndAcceptOffer(borrower, borrowerPk, offerId);
        uint256 rental = 2;
        assertEq(uint8(_loan(rental).assetType), uint8(LibVaipakam.AssetType.ERC721), "a rental");
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _addToVault(borrower, payTok, 100 ether);

        _repayExpecting(
            borrower,
            _req(rental, payTok, 100 ether, 0, true, 0),
            abi.encodeWithSelector(VaultAssetRepayFacet.VaultAssetRepayNeedsErc20Loan.selector, rental)
        );
        assertEq(_own(borrower, payTok), 100 ether, "nothing left the vault");
    }

    /// @dev A route that reports success but leaves the input on the
    ///      Diamond (not an exact-input sale) is refused whole by the
    ///      Diamond's own balance check.
    function test_inputLeftOnTheDiamond_refused() public {
        vm.warp(vm.getBlockTimestamp() + 30 days);
        uint256 sell = _due(loanId) + 50 ether;
        _addToVault(borrower, payTok, sell);
        uint256 payOnDiamond = IERC20(payTok).balanceOf(address(diamond));
        vm.mockFunction(
            address(diamond),
            address(new MisreportingSwapHost(address(0))),
            abi.encodeWithSelector(ISwapAttemptHost.swapAttempt.selector)
        );

        _repayExpecting(
            borrower,
            _req(loanId, payTok, sell, 0, true, 0),
            abi.encodeWithSelector(
                VaultAssetRepayFacet.SaleBalanceMoved.selector, payTok, payOnDiamond, payOnDiamond + sell
            )
        );
        assertEq(_own(borrower, payTok), sell, "nothing left the vault");
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Active), "still active");
    }

    /// @dev A route that reports success at the least but delivers less is
    ///      refused by the measured proceeds, not the route's report.
    function test_proceedsMeasuredBelowTheLeast_refused() public {
        vm.warp(vm.getBlockTimestamp() + 30 days);
        uint256 sell = _due(loanId) + 50 ether;
        _addToVault(borrower, payTok, sell);
        vm.mockFunction(
            address(diamond),
            address(new MisreportingSwapHost(makeAddr("sink"))),
            abi.encodeWithSelector(ISwapAttemptHost.swapAttempt.selector)
        );

        LibSwap.AdapterCall[] memory calls = _calls();
        VaultAssetRepayFacet.SaleRepay memory r = _req(loanId, payTok, sell, 0, true, 0);
        vm.prank(borrower);
        vm.expectPartialRevert(VaultAssetRepayFacet.VaultAssetSaleBelowFloor.selector);
        VaultAssetRepayFacet(address(diamond)).repayWithVaultAsset(r, calls);
        assertEq(_own(borrower, payTok), sell, "nothing left the vault");
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Active), "still active");
    }

    function _basis() internal pure returns (ITreasuryFeeHost.FeeBasis memory b) {}

    /// @dev A repayment out of a replaced account's vault stays closed: its
    ///      new wallet and the old one are both refused, by the free balance
    ///      and by a sale of another token, and the account has no Ready
    ///      balance to spend. The new wallet repays the loan from its own
    ///      wallet, as anyone may.
    /// @custom:spec VLT-455 extra
    function test_replacedAccount_itsVaultPaysNoRepayment() public {
        _addToVault(borrower, payTok, 2000 ether);
        _addToVault(borrower, mockERC20, 2000 ether);
        uint256 own = _own(borrower, mockERC20);
        address nominee = makeAddr("replacementWallet");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(nominee);
        LibTestProtection.replaceOwner(address(diamond), borrower, nominee, 2 days);

        assertEq(ReadyBalanceFacet(address(diamond)).readySpendable(borrower, payTok), 0, "no Ready balance");
        assertEq(ReadyBalanceFacet(address(diamond)).readySpendable(borrower, mockERC20), 0, "in either token");
        VaultAssetRepayFacet.SaleRepay memory r = _req(loanId, payTok, 2000 ether, 0, true, 0);
        LibSwap.AdapterCall[] memory calls = _calls();
        address[2] memory who = [nominee, borrower];
        for (uint256 i; i < 2; ++i) {
            vm.prank(who[i]);
            vm.expectRevert();
            VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
            vm.prank(who[i]);
            vm.expectRevert();
            VaultAssetRepayFacet(address(diamond)).repayWithVaultAsset(r, calls);
        }
        assertEq(_own(borrower, payTok), 2000 ether, "nothing left the account's vault");
        assertEq(_own(borrower, mockERC20), own, "in either token");
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Active), "the loan is open");

        uint256 due = _due(loanId);
        ERC20Mock(mockERC20).mint(nominee, due);
        vm.prank(nominee);
        ERC20Mock(mockERC20).approve(address(diamond), due);
        vm.prank(nominee);
        RepayFacet(address(diamond)).repayLoan(loanId);
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid from the new wallet's own funds");
        assertGe(_own(borrower, mockERC20), own, "not from the account's");
    }
}

/// @dev Run as the Diamond's swap-attempt host (vm.mockFunction): reports a
///      sale at exactly its least. With no sink it moves nothing; with one it
///      takes the input away and delivers nothing.
contract MisreportingSwapHost {
    address internal immutable SINK;

    constructor(address sink) {
        SINK = sink;
    }

    function swapAttempt(LibSwap.Sale calldata sale, uint256, bytes calldata)
        external
        returns (uint256, uint256)
    {
        if (SINK != address(0)) IERC20(sale.inputToken).transfer(SINK, sale.inputAmount);
        return (sale.minOutputAmount, sale.inputAmount);
    }
}
