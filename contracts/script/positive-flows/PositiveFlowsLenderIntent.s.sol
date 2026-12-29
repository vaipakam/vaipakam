// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {NamedSettings} from "../lib/NamedSettings.sol";
import {console} from "forge-std/console.sol";
import {LenderIntentViewFacet} from "../../src/facets/LenderIntentViewFacet.sol";
import {PositiveFlowsWithdrawal} from "./PositiveFlowsWithdrawal.sol";
import {Signers} from "../lib/Signers.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibMetricsTypes} from "../../src/libraries/LibMetricsTypes.sol";
import {LibOfferMatch} from "../../src/libraries/LibOfferMatch.sol";
import {OfferCreateFacet} from "../../src/facets/OfferCreateFacet.sol";
import {OfferMatchIntentFacet} from "../../src/facets/OfferMatchIntentFacet.sol";
import {LenderIntentFacet} from "../../src/facets/LenderIntentFacet.sol";
import {IntentPreviewFacet} from "../../src/facets/IntentPreviewFacet.sol";
import {LendingBalanceFacet} from "../../src/facets/LendingBalanceFacet.sol";
import {MetricsFacet} from "../../src/facets/MetricsFacet.sol";
import {ConfigFacet} from "../../src/facets/ConfigFacet.sol";
import {PriceRecordFacet} from "../../src/facets/PriceRecordFacet.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {ClaimFacet} from "../../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../../src/facets/ClaimViewFacet.sol";
import {OfferPostCommit} from "../lib/OfferPostCommit.sol";

/**
 * @title PositiveFlowsLenderIntent
 * @notice Standing lender intents (#848 Phase 2, #3811): a lender registers
 *         an Auto-lend slot's bounds for an asset pair and adds to its one
 *         lending balance in the asset; a solver fills a borrower offer
 *         against the slot, drawing on the balance; the lender pauses the
 *         slot with the balance still set aside, withdraws, or rolls a repaid
 *         loan's proceeds back into the balance.
 *
 *         Each step is checked against both views a lender or keeper reads:
 *         the per-owner list (`getLenderIntentsByOwner`, which lists the
 *         owner's active slots) and the keeper feed of funded balances
 *         (`getFundedBalances`, which lists a balance while its owner has an
 *         active slot on the asset and the balance covers the smallest
 *         fill).
 *
 *         The fill path needs two admin switches, `partialFillEnabled` and
 *         `lenderIntentEnabled`. A scenario skips, saying so, when partial
 *         fills are off; it turns the intent switch on for its own run and
 *         puts it back as it found it. Fixture and ids: {PositiveFlowsBase}.
 *
 *         Each scenario takes two steps (#3502): the first registers and
 *         funds the intent and posts the borrower request; the second, once
 *         both have stood the minimum terms age, has the solver fill it and
 *         carries the scenario to its end. `run()` is the simulation and
 *         `stage()` the broadcastable run ({PositiveFlowsStaged},
 *         `script/positive-flows/run-staged.sh`).
 */
contract PositiveFlowsLenderIntent is PositiveFlowsWithdrawal {
    /// @dev What a scenario's first step leaves for its second.
    string private constant REQUEST = "request";
    string private constant SWITCH_WAS_ON = "intentSwitchWasOn";

    /// @dev The intent's bounds. The 50% LTV ceiling sizes a 1,000 USDC fill
    ///      at about 1 WETH (the fixture prices WETH at $2,000), above the
    ///      protocol's own HF-1.5 floor of about 0.88 WETH: a ceiling looser
    ///      than that floor makes the slice unfillable. The borrower offer
    ///      posts 2 WETH so it covers the sized amount with room to spare.
    uint256 private constant MAX_EXPOSURE = 2 * LOAN_AMOUNT;
    uint256 private constant MIN_FILL = LOAN_AMOUNT / 2;
    uint16 private constant MAX_INIT_LTV_BPS = 5_000;
    uint256 private constant REQUEST_COLLATERAL = 2 * COLLATERAL_AMOUNT;

    function moduleName() public pure override returns (string memory) {
        return "PositiveFlowsLenderIntent";
    }

    function scenarios() public pure override returns (Scenario[] memory list) {
        list = new Scenario[](2);
        list[0] = Scenario("PF-070", "Standing intent: register, add balance, solver fill, pause with balance set aside, withdraw",
            "PF-070, PF-073, PF-071, PF-072");
        list[1] = Scenario("PF-074", "A repaid intent loan rolls its proceeds back into the lending balance",
            "PF-074, PF-073");
    }

    /// @dev Register, fund and post; a second hour's price checkpoint; then
    ///      fill and carry on. A slot fill is refused unless the pair is calm
    ///      against the last two HOURLY checkpoints (LibPairCalm, on by
    ///      default for every slot), so the first two steps each write the
    ///      hour's checkpoint and the next step waits for the next hour. The last
    ///      step releases the withdrawal, when a limit queued it.
    function _stepCount(uint256) internal pure override returns (uint256) {
        return 4;
    }

    /// @dev The first step turns the intent switch on for the scenario when
    ///      it is off, and the third puts it back: every fill the scenario makes,
    ///      across stages, is under it, and no other scenario runs in between
    ///      ({PositiveFlowsStaged}).
    function _runStep(uint256 index, uint256 step) internal override {
        if (index > 1) revert("PositiveFlowsLenderIntent: no scenario at index");
        if (step == 0) {
            bool partialFill = ConfigFacet(diamond).getPartialFillEnabled();
            if (!partialFill) {
                return _skip("partial fills are off (partialFillEnabled=false), so no intent can be filled");
            }
            bool intentWasEnabled = LenderIntentFacet(diamond).isLenderIntentEnabled();
            _keep(SWITCH_WAS_ON, intentWasEnabled ? 1 : 0);
            if (!intentWasEnabled) _setIntentSwitch(true);
            if (index == 0) _openLifecycle();
            else _openRoll();
            _checkpointThisHour();
            return;
        }
        if (step == 1) return _checkpointThisHour();
        if (step == 3) return _releaseIfQueued(lenderKey, lender, usdc, index == 0 ? "PF-072" : "PF-074");
        _checkpointThisHour();
        if (index == 0) _intentLifecycle();
        else _intentRoll();
        if (_kept(SWITCH_WAS_ON) == 0) _setIntentSwitch(false);
    }

    /// @dev Writes this hour's price checkpoint for the pair (anyone may) and
    ///      holds the next step until the next hour has begun. A stage run
    ///      more than an hour late leaves an hour without a checkpoint, and
    ///      the fill's preview then names it ({_fillFromIntent}).
    function _checkpointThisHour() internal {
        address[] memory assets = new address[](2);
        assets[0] = address(usdc);
        assets[1] = address(weth);
        Signers.start(deployerSigner);
        PriceRecordFacet(diamond).checkpointHourlyPrices(assets);
        vm.stopBroadcast();
        _nextStepNotBefore((block.timestamp / 1 hours + 1) * 1 hours + 1 minutes);
    }

    // ─── PF-070 / PF-073 / PF-071 / PF-072 ────────────────────────────────

    function _openLifecycle() internal {
        // PF-070: a bare registration is listed for its owner but not offered
        // to keepers, since no balance stands behind it.
        _setIntent();
        _requireOwnerRow(true, 0, 0, "PF-070: a registered intent should be listed for its owner, active, unfunded");
        require(!_inKeeperFeed(), "PF-070: an unfunded balance should not be in the keeper feed");

        _fundIntent(MAX_EXPOSURE);
        _requireOwnerRow(true, MAX_EXPOSURE, 0, "PF-070: the slot should be able to fill from the balance");
        require(_inKeeperFeed(), "PF-070: a funded balance should be in the keeper feed");
        console.log("Intent registered and funded:", MAX_EXPOSURE);
        _keep(REQUEST, _postIntentRequest());
    }

    function _intentLifecycle() internal {
        // PF-073: a solver fills a borrower offer against the intent.
        uint256 loanId = _fillFromIntent(_kept(REQUEST), LOAN_AMOUNT);
        _requireOwnerRow(true, MAX_EXPOSURE - LOAN_AMOUNT, LOAN_AMOUNT,
            "PF-073: the fill should move its principal from the balance to live principal");

        // PF-071: pausing (cancelling) the slot leaves the balance set aside,
        // takes the slot out of the owner view and the balance out of the
        // keeper feed (no active slot stands behind it).
        vm.startBroadcast(lenderKey);
        LenderIntentFacet(diamond).cancelLenderIntent(address(usdc), address(weth), 0);
        vm.stopBroadcast();
        require(_ownerRowIndex() == type(uint256).max, "PF-071: a paused slot should leave the owner view");
        require(
            _intentCapital() == MAX_EXPOSURE - LOAN_AMOUNT,
            "PF-071: pausing the slot should leave the lending balance set aside"
        );
        require(!_inKeeperFeed(), "PF-071: a balance with no active slot should leave the keeper feed");
        console.log("Slot paused with the balance set aside:", MAX_EXPOSURE - LOAN_AMOUNT);

        // PF-072: withdrawing the balance returns it to the wallet while the
        // slot's one loan runs on.
        _withdrawBalance(MAX_EXPOSURE - LOAN_AMOUNT, "PF-072");
        require(_intentCapital() == 0, "PF-072: no balance should remain set aside");
        require(
            _livePrincipal() == LOAN_AMOUNT,
            "PF-072: the open loan's principal should still count against the intent"
        );
        console.log("Lending balance withdrawn; the open loan runs on");

        // The loan settles normally; the lender's claim releases its exposure.
        _repayInFull(borrowerKey, loanId);
        _claimBoth(lenderKey, borrowerKey, loanId);
        require(_livePrincipal() == 0, "PF-072: the lender's claim should release the loan's exposure");
    }

    // ─── PF-074 ───────────────────────────────────────────────────────────

    /// @dev The owner rolls a repaid intent loan: its proceeds (principal plus
    ///      the lender's interest, net of the treasury's share) join the
    ///      lending balance instead of a wallet payout, and the lender claim is
    ///      consumed. The owner then winds the intent down.
    function _openRoll() internal {
        _setIntent();
        // What a loan returns goes back into the balance only under the
        // renewal terms its owner signed with it, the interest included.
        _fundIntent(LOAN_AMOUNT, 2 * LOAN_AMOUNT, true, uint64(block.timestamp + 30 days));
        _keep(REQUEST, _postIntentRequest());
    }

    function _intentRoll() internal {
        uint256 loanId = _fillFromIntent(_kept(REQUEST), LOAN_AMOUNT);
        require(_intentCapital() == 0, "PF-074: the fill should draw the whole lending balance");

        _repayInFull(borrowerKey, loanId);
        (address asset, uint256 proceeds, bool claimedBefore,,,,,) = ClaimViewFacet(diamond).getClaimable(loanId, true);
        require(asset == address(usdc) && proceeds > LOAN_AMOUNT && !claimedBefore,
            "PF-074: the repaid loan should owe the lender principal plus interest");

        uint256 walletBefore = usdc.balanceOf(lender);
        vm.startBroadcast(lenderKey);
        LenderIntentFacet(diamond).rollIntentLoan(loanId);
        vm.stopBroadcast();
        require(usdc.balanceOf(lender) == walletBefore, "PF-074: a roll should pay nothing to the wallet");
        require(_intentCapital() == proceeds, "PF-074: the whole lender claim should join the lending balance");
        require(_livePrincipal() == 0, "PF-074: the rolled loan should release its exposure");
        (,, bool claimed,,,,,) = ClaimViewFacet(diamond).getClaimable(loanId, true);
        require(claimed, "PF-074: the lender claim should be consumed by the roll");
        _requireOwnerRow(true, proceeds, 0, "PF-074: the slot should be able to fill from the rolled balance");
        console.log("Repaid intent loan rolled into the lending balance:", proceeds);

        // Wind down: pause, withdraw everything, and the borrower claims.
        vm.startBroadcast(lenderKey);
        LenderIntentFacet(diamond).cancelLenderIntent(address(usdc), address(weth), 0);
        vm.stopBroadcast();
        _withdrawBalance(proceeds, "PF-074");
        require(_intentCapital() == 0, "PF-074: no balance should remain set aside");
        vm.startBroadcast(borrowerKey);
        ClaimFacet(diamond).claimAsBorrower(loanId);
        vm.stopBroadcast();
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    /// @dev The lender takes `amount` of its lending balance out to its own
    ///      wallet: paid now, or queued whole and released by the last step.
    function _withdrawBalance(uint256 amount, string memory id) internal {
        _withdrawOrQueue(
            lenderKey,
            lender,
            usdc,
            amount,
            abi.encodeCall(
                LendingBalanceFacet.withdrawLendingBalance, (lender, address(usdc), amount, lender, amount)
            ),
            id
        );
    }

    function _setIntentSwitch(bool enabled) internal {
        Signers.start(adminSigner);
        LenderIntentFacet(diamond).setLenderIntentEnabled(enabled);
        vm.stopBroadcast();
        require(LenderIntentFacet(diamond).isLenderIntentEnabled() == enabled, "the intent switch should land");
    }

    /// @dev `lender` registers (or re-registers) the module's intent on the
    ///      USDC/WETH pair, openly fillable.
    function _setIntent() internal {
        vm.startBroadcast(lenderKey);
        LenderIntentFacet(diamond).setLenderIntent(
            address(usdc), address(weth), 0, MAX_EXPOSURE, INTEREST_BPS, MAX_INIT_LTV_BPS,
            uint32(DURATION_DAYS), MIN_FILL, false, 0, false, true,
            LibVaipakam.IntentRateTerms(0, 0, false),
            type(uint64).max
        );
        vm.stopBroadcast();
        LibVaipakam.LenderIntent memory intent =
            LenderIntentViewFacet(diamond).getLenderIntent(lender, address(usdc), address(weth), 0);
        require(
            intent.active && intent.maxExposure == MAX_EXPOSURE && intent.minRateBps == INTEREST_BPS
                && intent.maxInitLtvBps == MAX_INIT_LTV_BPS && intent.minFillAmount == MIN_FILL,
            "PF-070: the intent should read back with the bounds it was set with"
        );
    }

    /// @dev Adding takes the vault's free balance first and pulls only the
    ///      rest from the wallet; the balance stays in the vault under a lien.
    ///      So the wallet pays at most `amount`, what it pays lands in the
    ///      vault, and the lending balance rises by exactly `amount`.
    function _fundIntent(uint256 amount) internal {
        _fundIntent(amount, 0, false, 0);
    }

    /// @dev As above, with the renewal terms the owner signs.
    function _fundIntent(uint256 amount, uint256 renewCeiling, bool renewInterest, uint64 renewUntil) internal {
        uint256 walletBefore = usdc.balanceOf(lender);
        uint256 vaultBefore = _vaultBalance(usdc, lender);
        uint256 capitalBefore = _intentCapital();
        vm.startBroadcast(lenderKey);
        usdc.approve(diamond, amount);
        NamedSettings.send(
            diamond,
            vm.addr(lenderKey),
            abi.encodeCall(
                LendingBalanceFacet.addLendingBalance,
                (
                    address(usdc),
                    amount,
                    renewCeiling,
                    renewInterest,
                    renewUntil,
                    OfferPostCommit.lendingBalanceProof(
                        lenderKey, diamond, address(usdc), amount, renewCeiling, renewInterest, renewUntil
                    )
                )
            )
        );
        vm.stopBroadcast();
        uint256 fromWallet = walletBefore - usdc.balanceOf(lender);
        require(fromWallet <= amount && _vaultBalance(usdc, lender) - vaultBefore == fromWallet,
            "PF-070: adding should pull from the wallet only what the vault's free balance lacked, into the vault");
        require(_intentCapital() == capitalBefore + amount, "PF-070: adding should raise the lending balance");
    }

    /// @dev `borrower` posts a full-term, full-repay-only borrower offer: the
    ///      two terms an intent fill requires.
    function _postIntentRequest() internal returns (uint256 requestId) {
        LibVaipakam.CreateOfferParams memory request = _borrowerOfferStandard();
        request.interestRateBpsMax = INTEREST_BPS + 100;
        request.useFullTermInterest = true;
        request.collateralAmount = REQUEST_COLLATERAL;
        request.collateralAmountMax = REQUEST_COLLATERAL;
        vm.startBroadcast(borrowerKey);
        weth.approve(diamond, REQUEST_COLLATERAL);
        requestId = OfferPostCommit.post(borrowerKey, diamond, request, type(uint64).max);
        vm.stopBroadcast();
        console.log("Borrower request posted:", requestId);
    }

    /// @dev `newLender`, as solver, fills `amount` of request `requestId`
    ///      against the intent. The loan must carry what `previewIntent` said
    ///      it would, inside the intent's bounds.
    function _fillFromIntent(uint256 requestId, uint256 amount) internal returns (uint256 loanId) {
        // The offer-age rule (#3412): the request and the intent were set in
        // an earlier step, and the wait between steps ({PositiveFlowsStaged})
        // has let both stand the minimum age.
        uint256 capitalBefore = _intentCapital();
        uint256 liveBefore = _livePrincipal();
        LibOfferMatch.IntentPreviewResult memory preview = IntentPreviewFacet(diamond).previewIntent(
            newLender, newLender, lender, address(usdc), address(weth), 0, requestId, amount
        );
        require(preview.intentError != LibOfferMatch.IntentError.PairNoCheckpoint,
            "PF-073: the pair lacks a price checkpoint in one of the last two hours (a stage ran more than an hour late)");
        require(preview.ok, "PF-073: the fill should preview clear");

        vm.startBroadcast(newLenderKey);
        loanId = OfferMatchIntentFacet(diamond).matchIntent(lender, address(usdc), address(weth), 0, requestId, amount);
        vm.stopBroadcast();

        LibVaipakam.Loan memory loan = LoanFacet(diamond).getLoanDetails(loanId);
        require(loan.status == LibVaipakam.LoanStatus.Active, "PF-073: the fill should open an Active loan");
        require(loan.lender == lender, "PF-073: the intent owner should be the lender of record");
        require(loan.borrower == borrower, "PF-073: the offer's creator should be the borrower");
        require(loan.matcher == newLender, "PF-073: the solver should be recorded as matcher");
        require(loan.principal == amount, "PF-073: the principal should be the fill amount");
        require(loan.collateralAmount == preview.reqCollateral, "PF-073: the collateral should be what the preview sized");
        require(loan.interestRateBps == preview.matchRateBps, "PF-073: the rate should be what the preview said");
        require(
            loan.interestRateBps >= INTEREST_BPS && loan.durationDays <= DURATION_DAYS,
            "PF-073: the loan should sit inside the intent's rate floor and term"
        );
        require(loan.useFullTermInterest && !loan.allowsPartialRepay,
            "PF-073: an intent loan should be full-term and full-repay-only");
        require(_intentCapital() == capitalBefore - amount, "PF-073: the fill should draw its principal from the balance");
        require(_livePrincipal() == liveBefore + amount, "PF-073: the fill should add to the live principal");
        console.log("Solver filled the intent; loanId / rate bps:", loanId, loan.interestRateBps);
    }

    function _intentCapital() internal view returns (uint256) {
        return LendingBalanceFacet(diamond).getLendingBalance(lender, address(usdc));
    }

    function _livePrincipal() internal view returns (uint256) {
        return LenderIntentViewFacet(diamond).getLenderIntentLivePrincipal(lender, address(usdc), address(weth), 0);
    }

    /// @dev Requires the owner view to list the module's intent with exactly
    ///      this state: `couldFill` is what the slot could lend now (its room,
    ///      capped at the balance).
    function _requireOwnerRow(bool active, uint256 couldFill, uint256 live, string memory failure) internal view {
        uint256 i = _ownerRowIndex();
        require(i != type(uint256).max, failure);
        (LibMetricsTypes.OwnerLenderIntentSummary[] memory rows,) =
            LenderIntentViewFacet(diamond).getLenderIntentsByOwner(lender, i, 1);
        require(
            rows[0].active == active && rows[0].intent.couldFill == couldFill
                && rows[0].intent.livePrincipal == live,
            failure
        );
    }

    /// @dev Index of the module's intent in `lender`'s owner view, or
    ///      `type(uint256).max` when it is not listed.
    function _ownerRowIndex() internal view returns (uint256) {
        (LibMetricsTypes.OwnerLenderIntentSummary[] memory rows, uint256 total) =
            LenderIntentViewFacet(diamond).getLenderIntentsByOwner(lender, 0, type(uint256).max);
        require(rows.length == total, "the owner view should return every row in one page");
        for (uint256 i; i < rows.length; ++i) {
            if (rows[i].intent.lendingAsset == address(usdc) && rows[i].intent.collateralAsset == address(weth)) {
                return i;
            }
        }
        return type(uint256).max;
    }

    function _inKeeperFeed() internal view returns (bool) {
        (LibMetricsTypes.FundedBalance[] memory rows, uint256 total) =
            LenderIntentViewFacet(diamond).getFundedBalances(0, type(uint256).max);
        require(rows.length == total, "the keeper feed should return every row in one page");
        for (uint256 i; i < rows.length; ++i) {
            if (rows[i].owner == lender && rows[i].lendingAsset == address(usdc)) return true;
        }
        return false;
    }
}
