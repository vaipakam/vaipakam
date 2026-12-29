// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {NamedSettings} from "./lib/NamedSettings.sol";
import {Vm} from "forge-std/Vm.sol";
import {console} from "forge-std/console.sol";
import {ERC20Mock} from "../test/mocks/ERC20Mock.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "../test/helpers/LibAcceptTestSigner.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {RepriceTestnetMock} from "./RepriceTestnetMock.s.sol";
import {Deployments} from "./lib/Deployments.sol";
import {IRepriceDiamondViews} from "./lib/RepriceVenueReport.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {MockChainlinkFeed} from "./mocks/MockChainlinkRegistry.sol";
import {MockUniswapV3Pool} from "./mocks/MockUniswapV3.sol";
import {MockSwapAdapter} from "../test/mocks/MockSwapAdapter.sol";
import {OfferPostCommit} from "./lib/OfferPostCommit.sol";
import {EnvNumbers} from "./lib/EnvNumbers.sol";

/**
 * @title BaseSepoliaInternalMatch
 * @notice #2427 live verification — leaves a REAL internally matched ERC-20
 *         loan pair on a testnet Diamond, so the lender's claim card for
 *         `ClaimViewFacet.getOwedAtInternalMatch` can be seen against chain
 *         state rather than a scaffolded loan.
 *
 *         Why prices have to move. Two opposing loans (A: tLIQ lent against
 *         mUSDC, B: mUSDC lent against tLIQ) have LTVs whose PRODUCT does not
 *         depend on the tLIQ/mUSDC price, and each is born under the
 *         admission cap, so no single price makes both liquidatable. A real
 *         market gets there because the loans were opened at different
 *         prices. The script does the same with {RepriceTestnetMock}'s
 *         coherent feed + pool + venue move.
 *
 *         The run is SIX STAGES (plus `disable`, for recovery), one `forge
 *         script` invocation each, chosen by `IM_STAGE`. Each loan takes two:
 *         an offer can be filled only once its terms have stood the minimum
 *         age (#3412, a few seconds), and one broadcast cannot wait between
 *         its own transactions, so the lender posts in one stage and the
 *         borrower accepts in the next (#3574). `forge script` simulates a whole body and then sends
 *         its transactions later, so any value a body reads — a loan id a
 *         call returns, the kill-switch, the book — is a simulation result
 *         by the time the broadcast lands. A stage boundary is where the
 *         chain is read again: each stage takes the ids the previous one
 *         actually produced (from its receipts, passed as env) and verifies
 *         them against the live chain before it sends anything.
 *
 *           `post-a`  Switch matching OFF (queued unconditionally — the
 *                     setter is idempotent, and the simulated value can be
 *                     stale by broadcast time). Print the three pre-run
 *                     price surfaces as the env line every later stage
 *                     needs. tLIQ to `IM_P0_E8`; LENDER posts A's offer,
 *                     asking mUSDC collateral worth 2x the principal at p0.
 *           `open-a`  Verify `IM_OFFER_A` live (this run's lender, the
 *                     pair, nothing filled) and matching OFF; BORROWER
 *                     accepts it. Ends at p0, where A is healthy.
 *           `post-b`  Verify `IM_LOAN_A` live (Active, parties, assets).
 *                     tLIQ to `IM_P1_E8`; NEW_LENDER posts B's offer,
 *                     mirroring A's LIVE principal and collateral.
 *           `open-b`  Verify `IM_LOAN_A` and `IM_OFFER_B` live (B's offer
 *                     still mirrors A, nothing filled) and matching OFF;
 *                     NEW_BORROWER accepts it at p1; tLIQ to p2. Mirrored legs share one LTV at exactly one price,
 *                     the one where A's collateral is worth A's principal
 *                     (both legs at 100%, up to accrued interest), and p2
 *                     defaults to that price, derived from A's live terms
 *                     (#2458). `IM_P2_E8` overrides it; the legs then sit at
 *                     different LTVs, and the stage says so and prints both.
 *                     Ends at p2 with matching still OFF.
 *           `match`   Verify `IM_LOAN_A` and `IM_LOAN_B` live. Matching ON,
 *                     `triggerInternalMatchLiquidation(A, B, 0)`, matching
 *                     OFF. The price stays at p2: this stage is simulated
 *                     whole before it sends, so it cannot see what the
 *                     trigger actually closed.
 *           `restore` The one stage that ends a run, after `match` or any
 *                     failure: matching OFF, the three price surfaces back
 *                     to the `post-a` snapshot exactly, then the kill-switch
 *                     to the DECLARED original state (ON only with
 *                     `IM_ORIGINALLY_ENABLED` or `IM_KEEP_ENABLED`). It
 *                     lists every Active or FallbackPending tLIQ loan this
 *                     run's wallets are party to (from the chain, never
 *                     operator ids; position-NFT holders count) and REVERTS
 *                     - nothing sent, non-zero exit - if one is
 *                     FallbackPending, or if one is Active and its health
 *                     factor at the RESTORED price, read in the same
 *                     simulation, is below 1 or unreadable.
 *                     IM_RESTORE_WITH_ACTIVE=true overrides. It keeps every
 *                     wiring check and drops only the venue's
 *                     routed/enabled checks.
 *           `disable` Matching OFF and nothing else: it needs only
 *                     ADMIN_PRIVATE_KEY and the Diamond address, reads no
 *                     other key or mock artifact, and moves no price.
 *                     `restore` queues the same switch, but inside a body
 *                     that is simulated whole, so a revert anywhere in it
 *                     (a refusal, snapshot check, mock write, exposure
 *                     report) sends nothing at all. Run `disable` first
 *                     whenever a `match` was interrupted or `restore`
 *                     refuses.
 *
 *         Every price move is three non-atomic owner-gated transactions (see
 *         {RepriceTestnetMock}) and every tLIQ position on the Diamond sees
 *         it. Each move lists every other tLIQ loan (LTV, or "unreadable") and
 *         every open tLIQ offer (what is still fillable). Those lists are a
 *         snapshot taken at that STAGE's simulation: a position created
 *         after it is affected and not listed. Broadcast with `--slow`,
 *         and `match` with `--gas-estimate-multiplier 300`: on a local Anvil
 *         run (#3574) forge's own estimate left the trigger's price reads
 *         short of gas and it reverted `PriceReadOutOfGas`, after the
 *         enable had landed (run `disable` if that happens).
 *
 *         Races the script cannot close, stated rather than hidden:
 *           - Between stages the price stays moved: at p0 (after `post-a`
 *             and `open-a`) A is healthy; at p1 (after `post-b`) A is far
 *             past its liquidation LTV, see below; at p2 (after `open-b`)
 *             both A and B are at
 *             their liquidation LTV and a keeper may liquidate either, and
 *             every other tLIQ position sits at p2 until `match` or
 *             `restore` runs. Run the stages back to back.
 *           - The offer and loan ids a stage prints are that stage's
 *             predictions; read the real ones from the receipts'
 *             `OfferCreated` / `LoanInitiated` before the next stage.
 *           - From `post-b` until `open-b` moves the price to p2, at p1
 *             (default 4x p0), loan A sits far past its liquidation LTV -
 *             ~200% at the defaults - with matching OFF, so any keeper can
 *             liquidate it externally while B's offer waits out its age and
 *             B's accept lands. A liquidated A fails `open-b`'s and
 *             `match`'s input checks; run `restore` and start again. Run
 *             `open-b` as soon as B's offer is a few seconds old.
 *           - Each lender offer is public from its `post-*` stage until the
 *             `open-*` accept lands. Anyone may accept all or part of it,
 *             opening a loan with this run's lender funds that `restore`
 *             cannot unwind. The `open-*` stage refuses an offer with any
 *             fill, and an accept landing after its check makes this run's
 *             accept revert; cancel any remainder.
 *           - Each stage's input checks (loan state, position-NFT holders,
 *             the kill-switch) are read at that stage's simulation; a
 *             transfer or a change landing before its broadcast is not seen.
 *           - Matching is ON across TWO windows, not one: from the enable
 *             until the trigger lands, and from the trigger until the
 *             disable lands (`--slow` waits for each receipt in between).
 *             In either, anyone may match any eligible pair on the Diamond,
 *             not only A and B - in practice a few blocks each.
 *           - Open tLIQ offers may be accepted at a moved price; a loan born
 *             that way can be unsafe once the price is restored.
 *           - The exposure lists cover on-chain offers only. A signed
 *             (off-chain) tLIQ offer is written on chain only inside the
 *             transaction that fills it, so one may open a loan at a moved
 *             price without ever being listed; this script cannot see the
 *             signed-offer book and its exposure there is unknown.
 *
 *         The kill-switch is never inferred from its current value. `post-a`
 *         refuses to start with it ON unless `IM_ORIGINALLY_ENABLED=true`
 *         says that is the deployment's intended state, and every stage that
 *         ends the run restores the declared state, not an observed one.
 *
 *         Env (keys from contracts/.env): DEPLOYER_PRIVATE_KEY (mock owner,
 *         matcher), ADMIN_PRIVATE_KEY (kill-switch), LENDER_*, BORROWER_*,
 *         NEW_LENDER_*, NEW_BORROWER_*; `IM_STAGE`. Stage inputs: IM_OFFER_A
 *         (open-a), IM_LOAN_A (post-b, open-b, match), IM_OFFER_B (open-b),
 *         IM_LOAN_B (match), and the snapshot IM_RESTORE_PRICE_E8 /
 *         IM_RESTORE_SPOT_X96 / IM_RESTORE_VENUE_E8 (printed by `post-a`).
 *         Optional: IM_P0_E8 / IM_P1_E8 / IM_P2_E8, IM_PRINCIPAL_A (tLIQ wei),
 *         IM_RATE_BPS, IM_KEEP_ENABLED, IM_ORIGINALLY_ENABLED,
 *         IM_RESTORE_WITH_ACTIVE.
 */
contract BaseSepoliaInternalMatch is RepriceTestnetMock {
    struct Actors {
        uint256 deployerKey;
        uint256 adminKey;
        uint256 lenderKey;
        uint256 borrowerKey;
        uint256 newLenderKey;
        uint256 newBorrowerKey;
    }

    function run() external override {
        require(block.chainid == 84532 || block.chainid == 31337, "BaseSepoliaInternalMatch: Base Sepolia only");

        // `disable` is selected before ANY other setup and loads only what
        // its one transaction needs - the admin key and the Diamond address.
        // No user key, no mock artifact, no venue check (a venue disabled as
        // an incident step must not stop it): a recovery whose `restore`
        // simulation reverts still has a broadcastable way to switch
        // matching off.
        if (keccak256(bytes(vm.envString("IM_STAGE"))) == keccak256("disable")) {
            _setMatching(Deployments.readDiamond(), vm.envUint("ADMIN_PRIVATE_KEY"), false);
            console.log("=== internal-match scenario (#2427), stage: disable. Matching switched OFF; prices untouched - run `restore` next.");
            return;
        }

        Actors memory a = Actors({
            deployerKey: vm.envUint("DEPLOYER_PRIVATE_KEY"),
            adminKey: vm.envUint("ADMIN_PRIVATE_KEY"),
            lenderKey: vm.envUint("LENDER_PRIVATE_KEY"),
            borrowerKey: vm.envUint("BORROWER_PRIVATE_KEY"),
            newLenderKey: vm.envUint("NEW_LENDER_PRIVATE_KEY"),
            newBorrowerKey: vm.envUint("NEW_BORROWER_PRIVATE_KEY")
        });
        RepriceTarget memory t = _resolveTarget("liquidToken");
        string memory stage = vm.envString("IM_STAGE");
        bytes32 s = keccak256(bytes(stage));
        // `restore` keeps every wiring check (code, live registry/factory
        // entries, decimals, mock ownership) and drops only the settlement
        // route's routed/enabled checks: recovery must still run after the
        // venue has been disabled as an incident step.
        if (s == keccak256("restore")) _preflightWiring(t, vm.addr(a.deployerKey));
        else _preflight(t, vm.addr(a.deployerKey));
        console.log("=== Base Sepolia internal-match scenario (#2427), stage:", stage);
        console.log("Diamond / tLIQ:", t.diamond, t.asset);
        _logMatchConfig(t.diamond);

        // `restore` only puts tLIQ's surfaces back and never touches mUSDC,
        // so it does not resolve it: a deployment artifact missing the mUSDC
        // entries must not stop the stage that undoes the price move (#2458).
        if (s == keccak256("restore")) {
            _stageRestore(t, a);
            return;
        }
        address mUsdc = _resolveTarget("liquidToken2").asset;
        console.log("mUSDC:", mUsdc);
        if (s == keccak256("post-a")) _stagePostA(t, a, mUsdc);
        else if (s == keccak256("open-a")) _stageOpenA(t, a, mUsdc);
        else if (s == keccak256("post-b")) _stagePostB(t, a, mUsdc);
        else if (s == keccak256("open-b")) _stageOpenB(t, a, mUsdc);
        else if (s == keccak256("match")) _stageMatch(t, a, mUsdc);
        else revert("BaseSepoliaInternalMatch: IM_STAGE must be post-a, open-a, post-b, open-b, match, restore or disable");
    }

    function _stagePostA(RepriceTarget memory t, Actors memory a, address mUsdc) internal {
        uint256 p0 = vm.envOr("IM_P0_E8", uint256(2_000e8));
        uint256 principalA = vm.envOr("IM_PRINCIPAL_A", uint256(1e18)); // 1 tLIQ
        (bool wasEnabled,,) = ConfigFacet(t.diamond).getInternalMatchConfigBundle();
        require(
            !wasEnabled || vm.envOr("IM_ORIGINALLY_ENABLED", false),
            "BaseSepoliaInternalMatch: internal matching is already ON - if a partial run left it on, switch it off first; set IM_ORIGINALLY_ENABLED=true only if ON is the intended state"
        );
        // All three surfaces a move writes, for the stage that restores them.
        _priceE8(t.diamond, t.asset); // refuses a price that does not convert exactly to e8
        PriceReading memory before = _read(t);
        console.log("internalMatchEnabled before:", wasEnabled);
        console.log("Pass to `match` / `restore` - the pre-run price surfaces:");
        console.log(
            string.concat(
                "  IM_RESTORE_PRICE_E8=",
                vm.toString(_priceE8(t.diamond, t.asset)),
                " IM_RESTORE_SPOT_X96=",
                vm.toString(uint256(before.poolSpot)),
                " IM_RESTORE_VENUE_E8=",
                vm.toString(before.venuePrice8)
            )
        );

        // OFF before the first move, whatever the simulation read.
        _setMatching(t.diamond, a.adminKey, false);
        _reportExposure(t, 0, 0);
        _reprice(t, a.deployerKey, p0, 0, 0);
        uint256 collateralA = _collateralWorthTwice(t.diamond, t.asset, principalA, p0, mUsdc);
        uint256 offerA = _postLoanOffer(t.diamond, a.lenderKey, t.asset, principalA, mUsdc, collateralA, _rate());
        console.log("Next, a few seconds from now: IM_STAGE=open-a IM_OFFER_A=", offerA);
    }

    function _stageOpenA(RepriceTarget memory t, Actors memory a, address mUsdc) internal {
        uint256 offerA = vm.envUint("IM_OFFER_A");
        _requireMatchingOff(t.diamond);
        _requirePostedOffer(t.diamond, offerA, a.lenderKey, t.asset, mUsdc);
        uint256 loanA = _acceptLoanOffer(t.diamond, a.borrowerKey, offerA);
        _logLoan("A (predicted id - read LoanInitiated from the receipt)", t.diamond, loanA);
    }

    function _stagePostB(RepriceTarget memory t, Actors memory a, address mUsdc) internal {
        uint256 loanA = vm.envUint("IM_LOAN_A");
        LibVaipakam.Loan memory la = _requireLeg(t.diamond, loanA, a.lenderKey, a.borrowerKey, t.asset, mUsdc);
        _requireMatchingOff(t.diamond);
        _reprice(t, a.deployerKey, vm.envOr("IM_P1_E8", uint256(8_000e8)), loanA, 0);
        // B mirrors A's LIVE terms: principal = A's collateral, collateral =
        // A's principal. The two LTVs then multiply to one at every price, so
        // they are equal only where both are 100%: the price at which A's
        // collateral is worth A's principal. That is p2's default, derived
        // from A's live terms rather than from the configured p0 (#2458).
        uint256 offerB = _postLoanOffer(
            t.diamond, a.newLenderKey, mUsdc, la.collateralAmount, t.asset, la.principal, _rate()
        );
        console.log("Next, a few seconds from now: IM_STAGE=open-b IM_LOAN_A / IM_OFFER_B =", loanA, offerB);
    }

    function _stageOpenB(RepriceTarget memory t, Actors memory a, address mUsdc) internal {
        uint256 loanA = vm.envUint("IM_LOAN_A");
        uint256 offerB = vm.envUint("IM_OFFER_B");
        LibVaipakam.Loan memory la = _requireLeg(t.diamond, loanA, a.lenderKey, a.borrowerKey, t.asset, mUsdc);
        _requireMatchingOff(t.diamond);
        LibVaipakam.Offer memory ob = _requirePostedOffer(t.diamond, offerB, a.newLenderKey, mUsdc, t.asset);
        require(
            ob.amount == la.collateralAmount && ob.collateralAmount == la.principal,
            "BaseSepoliaInternalMatch: IM_OFFER_B does not mirror IM_LOAN_A"
        );
        uint256 loanB = _acceptLoanOffer(t.diamond, a.newBorrowerKey, offerB);
        _logLoan("B (predicted id - read LoanInitiated from the receipt)", t.diamond, loanB);
        uint256 equalLtvPrice8 = _equalLtvPrice8(t.diamond, t.asset, la.principal, mUsdc, la.collateralAmount);
        uint256 p2 = vm.envOr("IM_P2_E8", equalLtvPrice8);
        console.log("equal-LTV price for these legs (e8):", equalLtvPrice8);
        if (p2 != equalLtvPrice8) {
            console.log("IM_P2_E8 overrides it, so the two legs sit at DIFFERENT LTVs (both printed below).");
        }
        _reprice(t, a.deployerKey, p2, loanA, loanB);
        _logLoan("A @p2", t.diamond, loanA);
        _logLoan("B @p2", t.diamond, loanB);
        // Enforced, not only logged: a p2 that leaves either leg under its
        // floor would strand every tLIQ position at p2 for a `match` that
        // then reverts. Failing here aborts the stage in simulation, so
        // nothing of it is broadcast.
        _requireAtFloor(t.diamond, loanA);
        _requireAtFloor(t.diamond, loanB);
    }

    function _stageMatch(RepriceTarget memory t, Actors memory a, address mUsdc) internal {
        uint256 loanA = vm.envUint("IM_LOAN_A");
        uint256 loanB = vm.envUint("IM_LOAN_B");
        LibVaipakam.Loan memory la = _requireLeg(t.diamond, loanA, a.lenderKey, a.borrowerKey, t.asset, mUsdc);
        LibVaipakam.Loan memory lb =
            _requireLeg(t.diamond, loanB, a.newLenderKey, a.newBorrowerKey, mUsdc, t.asset);
        require(
            lb.principal == la.collateralAmount && lb.collateralAmount == la.principal,
            "BaseSepoliaInternalMatch: IM_LOAN_B does not mirror IM_LOAN_A"
        );
        _requireMatchingOff(t.diamond);
        _reportExposure(t, loanA, loanB);
        // Each leg is paid out of the OTHER loan's collateral, and so is the
        // matcher's fee on it: no lender gives it.
        _logLegRate("A, paid from loan B's collateral", lb);
        _logLegRate("B, paid from loan A's collateral", la);
        // On right before the trigger, off right after it - two windows, see the header.
        _setMatching(t.diamond, a.adminKey, true);
        vm.recordLogs();
        vm.startBroadcast(a.deployerKey);
        RiskMatchLiquidationFacet(t.diamond).triggerInternalMatchLiquidation(loanA, loanB, 0);
        vm.stopBroadcast();
        _logLegsSettled(t.diamond, vm.getRecordedLogs());
        // Matching goes OFF at once; the price does NOT go back here. This
        // whole stage is simulated before anything is sent, so it cannot see
        // what the trigger actually closed (a partial repay landing first
        // leaves B partly matched and still Active). `restore` is the one
        // stage that puts the price back, after re-reading both legs.
        _setMatching(t.diamond, a.adminKey, false);
        _logRecord("A", t.diamond, loanA);
        _logRecord("B", t.diamond, loanB);
        console.log("Next: confirm both legs closed from the receipts, then run `restore` with the same IM_LOAN_A / IM_LOAN_B.");
    }

    /// @dev The ONE stage that ends a run, after a completed `match` or from
    ///      any failure. It is its own broadcast, so what it reads is what the
    ///      earlier stages actually left. Moving the price back is only safe
    ///      once nothing this run's wallets hold still has value riding on
    ///      tLIQ, so it does not trust operator-supplied loan ids (a lost
    ///      receipt would make "0 = never opened" a guess): it walks the
    ///      Diamond's whole active list (Active AND FallbackPending) for
    ///      tLIQ loans that have one of this run's four wallets as lender or
    ///      borrower, by the loan's record or by the current position-NFT
    ///      holder (an unreadable holder counts too: an active loan always
    ///      has both NFTs). Each is listed.
    ///
    ///      The decision is made on the state the restore PRODUCES, not on
    ///      who holds what: the stage restores the prices inside its own
    ///      simulation and then reads every listed loan. It REVERTS -
    ///      nothing is sent, and forge exits non-zero - when
    ///        - a listed loan is FallbackPending (the restore would revalue
    ///          its unresolved in-kind claim), or
    ///        - a listed Active loan's health factor at the restored price
    ///          is below 1 or cannot be read.
    ///      So an A left Active by a failed `open-b`, which the restore
    ///      makes healthy again, does not block recovery, while a B opened
    ///      at p1 that p0 would make liquidatable does. A refusal leaves
    ///      matching as it was: run `disable` for that, which cannot be
    ///      stopped by anything this stage reads. `IM_RESTORE_WITH_ACTIVE=
    ///      true` overrides both refusals; each listed loan's state and LTV
    ///      are then printed after the restore.
    function _stageRestore(RepriceTarget memory t, Actors memory a) internal {
        uint256[] memory found = _runLoans(t, a);
        bool force = vm.envOr("IM_RESTORE_WITH_ACTIVE", false);
        for (uint256 j; j < found.length && !force; ++j) {
            require(
                LoanFacet(t.diamond).getLoanDetails(found[j]).status != LibVaipakam.LoanStatus.FallbackPending,
                "BaseSepoliaInternalMatch: REFUSED - a listed loan is FallbackPending and the restore would revalue its claim; nothing sent. Run IM_STAGE=disable to switch matching off, resolve it, or set IM_RESTORE_WITH_ACTIVE=true"
            );
        }
        _endRun(t, a, 0, 0);
        for (uint256 j; j < found.length; ++j) {
            _logLoan("held", t.diamond, found[j]);
            if (force) continue;
            // Read AFTER the restore, still inside the simulation: this is
            // the health the broadcast will leave the position at.
            (bool ok, bytes memory ret) =
                t.diamond.staticcall(abi.encodeCall(RiskFacet.calculateHealthFactor, (found[j])));
            uint256 hf = ok && ret.length == 32 ? abi.decode(ret, (uint256)) : 0;
            if (ok) console.log("  health factor at the restored price (1e18):", hf);
            require(
                ok && hf >= 1e18,
                "BaseSepoliaInternalMatch: REFUSED - a listed Active loan would be liquidatable (or unreadable) at the restored price; nothing sent. Run IM_STAGE=disable to switch matching off, close the loan, or set IM_RESTORE_WITH_ACTIVE=true"
            );
        }
    }

    /// @dev Every tLIQ loan on the Diamond's active list that one of this
    ///      run's wallets is a party to, by record or by position-NFT holder.
    function _runLoans(RepriceTarget memory t, Actors memory a) internal view returns (uint256[] memory found) {
        address[4] memory mine =
            [vm.addr(a.lenderKey), vm.addr(a.borrowerKey), vm.addr(a.newLenderKey), vm.addr(a.newBorrowerKey)];
        found = new uint256[](0);
        uint256 pageSize = 200;
        for (uint256 offset;; offset += pageSize) {
            uint256[] memory ids = MetricsFacet(t.diamond).getActiveLoansPaginated(offset, pageSize);
            for (uint256 i; i < ids.length; ++i) {
                LibVaipakam.Loan memory l = LoanFacet(t.diamond).getLoanDetails(ids[i]);
                if (l.principalAsset != t.asset && l.collateralAsset != t.asset) continue;
                // The position NFTs decide who holds the position now; the
                // loan's lender/borrower fields are only consolidated on a
                // later operation, so both are checked. A holder that
                // cannot be read is unknown state, not "nobody".
                (bool lenderRead, address lenderHolder) = _holderOf(t.diamond, l.lenderTokenId);
                (bool borrowerRead, address borrowerHolder) = _holderOf(t.diamond, l.borrowerTokenId);
                bool ours = !lenderRead || !borrowerRead;
                if (ours) console.log("  position-NFT holder unreadable on tLIQ loan (id):", ids[i]);
                for (uint256 k; k < 4; ++k) {
                    if (
                        l.lender == mine[k] || l.borrower == mine[k] || lenderHolder == mine[k]
                            || borrowerHolder == mine[k]
                    ) ours = true;
                }
                if (!ours) continue;
                console.log("  this run's wallets hold tLIQ loan (id, status):", ids[i], uint256(l.status));
                uint256[] memory grown = new uint256[](found.length + 1);
                for (uint256 j; j < found.length; ++j) grown[j] = found[j];
                grown[found.length] = ids[i];
                found = grown;
            }
            if (ids.length < pageSize) break;
        }
    }

    /// @dev The current holder of a position NFT. `read` is false when
    ///      `ownerOf` reverts; the caller decides what an unreadable holder
    ///      means (on the active list it means refuse).
    function _holderOf(address diamond, uint256 tokenId) internal view returns (bool read, address holder) {
        try IERC721(VaipakamNFTFacet(diamond).positionNFT()).ownerOf(tokenId) returns (address o) {
            return (true, o);
        } catch {
            return (false, address(0));
        }
    }

    /// @dev Matching OFF, the `post-a` snapshot restored exactly, then the
    ///      kill-switch to the DECLARED original state — never an observed
    ///      one, which after an interrupted originally-on run reads OFF.
    function _endRun(RepriceTarget memory t, Actors memory a, uint256 skipA, uint256 skipB) internal {
        PriceReading memory snap;
        snap.poolSpot = EnvNumbers.u160("IM_RESTORE_SPOT_X96");
        snap.venuePrice8 = vm.envUint("IM_RESTORE_VENUE_E8");
        uint256 price8 = vm.envUint("IM_RESTORE_PRICE_E8");
        _setMatching(t.diamond, a.adminKey, false);
        _restorePrices(t, a.deployerKey, price8, snap, skipA, skipB);
        if (vm.envOr("IM_ORIGINALLY_ENABLED", false) || vm.envOr("IM_KEEP_ENABLED", false)) {
            _setMatching(t.diamond, a.adminKey, true);
        }
        (bool endEnabled,,) = ConfigFacet(t.diamond).getInternalMatchConfigBundle();
        console.log("internalMatchEnabled after:", endEnabled);
    }

    /// @dev A stage's input loan, checked against the live chain before the
    ///      stage sends anything: Active, the expected parties, the expected
    ///      principal and collateral assets.
    function _requireLeg(
        address diamond,
        uint256 loanId,
        uint256 lenderKey,
        uint256 borrowerKey,
        address principalAsset,
        address collateralAsset
    ) internal view returns (LibVaipakam.Loan memory l) {
        l = LoanFacet(diamond).getLoanDetails(loanId);
        require(l.status == LibVaipakam.LoanStatus.Active, "BaseSepoliaInternalMatch: input loan is not Active");
        require(
            l.lender == vm.addr(lenderKey) && l.borrower == vm.addr(borrowerKey),
            "BaseSepoliaInternalMatch: input loan's parties are not this run's"
        );
        require(
            l.principalAsset == principalAsset && l.collateralAsset == collateralAsset,
            "BaseSepoliaInternalMatch: input loan's assets are not this run's"
        );
        // The position NFTs decide who the economic parties are; the loan's
        // lender/borrower fields are only consolidated on a later operation,
        // so a transferred NFT would otherwise pass the check above.
        require(
            IERC721(VaipakamNFTFacet(diamond).positionNFT()).ownerOf(l.lenderTokenId) == vm.addr(lenderKey)
                && IERC721(VaipakamNFTFacet(diamond).positionNFT()).ownerOf(l.borrowerTokenId) == vm.addr(borrowerKey),
            "BaseSepoliaInternalMatch: an input loan's position NFT is held by another wallet"
        );
    }

    /// @dev The trigger's own eligibility rule (RiskMatchLiquidationFacet:
    ///      current LTV at or above the loan's recorded liquidation floor).
    function _requireAtFloor(address diamond, uint256 loanId) internal view {
        uint256 ltv = RiskFacet(diamond).calculateLTV(loanId);
        uint256 floor = uint256(LoanFacet(diamond).getLoanDetails(loanId).liquidationLtvBpsAtInit);
        require(ltv >= floor, "BaseSepoliaInternalMatch: at p2 a leg is below its liquidation floor - pick another IM_P2_E8");
    }

    function _requireMatchingOff(address diamond) internal view {
        (bool on,,) = ConfigFacet(diamond).getInternalMatchConfigBundle();
        require(!on, "BaseSepoliaInternalMatch: internal matching is ON mid-run - run `restore`, or switch it off");
    }

    function _rate() internal view returns (uint256) {
        return vm.envOr("IM_RATE_BPS", uint256(1_000)); // 10% APR
    }

    /// @dev The deployment's own internal-match setting, before anything is
    ///      enabled: the matcher's rate a loan opened now would record. An
    ///      open loan keeps the rate it recorded ({_logLegRate}).
    function _logMatchConfig(address diamond) internal view {
        (, uint256 feeBps,) = ConfigFacet(diamond).getInternalMatchConfigBundle();
        console.log("matcher's fee a loan opened now would record (bps of the debt cleared on a leg):", feeBps);
    }

    /// @dev The matcher's fee rate on one leg: the rate the loan whose
    ///      collateral pays it recorded when it opened, on top of the debt the
    ///      leg clears and only out of what that collateral has left after it
    ///      (`LibLoanFees.matchFeeBps`). The amount depends on the debt at the
    ///      trigger's own block, so only the rate is stated here;
    ///      {_logLegsSettled} reports the amounts.
    function _logLegRate(string memory leg, LibVaipakam.Loan memory payer) internal pure {
        if (payer.matchFeeBpsPlusOne == 0) {
            console.log(string.concat("matcher's fee on leg ", leg, ": rate UNKNOWN (the paying loan recorded none)"));
            return;
        }
        console.log(
            string.concat("matcher's fee on leg ", leg, " (at most, bps of the debt cleared):"),
            uint256(payer.matchFeeBpsPlusOne) - 1
        );
    }

    /// @dev Each leg as the trigger's own event states it. This is the
    ///      stage's simulation; the broadcast's receipts carry what happened.
    function _logLegsSettled(address diamond, Vm.Log[] memory logs) internal pure {
        uint256 legs;
        for (uint256 i; i < logs.length; ++i) {
            if (
                logs[i].emitter != diamond
                    || logs[i].topics[0] != RiskMatchLiquidationFacet.InternalMatchLegSettled.selector
            ) continue;
            (uint256 debtCleared, uint256 feePaid, RiskMatchLiquidationFacet.MatchFeeReason reason) =
                abi.decode(logs[i].data, (uint256, uint256, RiskMatchLiquidationFacet.MatchFeeReason));
            console.log("simulated leg: loan / paid from the collateral of loan:", uint256(logs[i].topics[1]), uint256(logs[i].topics[2]));
            console.log("  debt cleared / matcher's fee (the leg's lending asset, raw):", debtCleared, feePaid);
            if (reason == RiskMatchLiquidationFacet.MatchFeeReason.ReducedForLender) {
                console.log("  fee below the rate: the collateral could not cover the debt and the whole fee");
            } else if (reason == RiskMatchLiquidationFacet.MatchFeeReason.PartyToLoan) {
                console.log("  no fee: the matcher is a party to a loan in the match");
            }
            ++legs;
        }
        require(legs != 0, "BaseSepoliaInternalMatch: the trigger settled no leg");
    }

    /// @dev The internal-match kill-switch, from the admin.
    function _setMatching(address diamond, uint256 adminKey, bool on) internal {
        vm.startBroadcast(adminKey);
        ConfigFacet(diamond).setInternalMatchEnabled(on);
        vm.stopBroadcast();
    }

    /// @dev The Diamond's own price for `asset`, in the 8-decimal scale the
    ///      reprice writes. Refuses a price that does not convert exactly,
    ///      rather than restoring an approximation of it.
    function _priceE8(address diamond, address asset) internal view returns (uint256) {
        (uint256 price, uint8 dec) = IRepriceDiamondViews(diamond).getAssetPrice(asset);
        require(price != 0, "BaseSepoliaInternalMatch: the oracle reads no price");
        if (dec >= 8) {
            require(price % 10 ** (dec - 8) == 0, "BaseSepoliaInternalMatch: price does not convert exactly to e8");
            return price / 10 ** (dec - 8);
        }
        return price * 10 ** (8 - dec);
    }

    /// @dev Raw `collAsset` worth twice `principal` of `lendAsset` at
    ///      `lendPrice8`, using the Diamond's live price for `collAsset` and
    ///      both tokens' own decimals.
    function _collateralWorthTwice(
        address diamond,
        address lendAsset,
        uint256 principal,
        uint256 lendPrice8,
        address collAsset
    ) internal view returns (uint256) {
        uint256 collPrice8 = _priceE8(diamond, collAsset);
        uint256 lendDec = IERC20Metadata(lendAsset).decimals();
        uint256 collDec = IERC20Metadata(collAsset).decimals();
        return (principal * lendPrice8 * 2 * 10 ** collDec) / (collPrice8 * 10 ** lendDec);
    }

    /// @dev The tLIQ price (e8) at which A's collateral is worth A's
    ///      principal, at the Diamond's current mUSDC price: where A and its
    ///      mirror B sit at one LTV (100%, up to accrued interest).
    function _equalLtvPrice8(
        address diamond,
        address lendAsset,
        uint256 principal,
        address collAsset,
        uint256 collateral
    ) internal view returns (uint256) {
        uint256 collPrice8 = _priceE8(diamond, collAsset);
        uint256 lendDec = IERC20Metadata(lendAsset).decimals();
        uint256 collDec = IERC20Metadata(collAsset).decimals();
        return (collateral * collPrice8 * 10 ** lendDec) / (principal * 10 ** collDec);
    }

    /// @dev One coherent tLIQ move, then the exposure it leaves on every
    ///      loan this run does not own. Reporting here rather than at chosen
    ///      call sites means no price state the run creates goes unreported.
    function _reprice(RepriceTarget memory t, uint256 ownerKey, uint256 price8, uint256 skipA, uint256 skipB)
        internal
    {
        uint160 spot = _targetSpot(t, price8);
        vm.startBroadcast(ownerKey);
        _applyReprice(t, price8, spot);
        vm.stopBroadcast();
        _verifyReprice(t, price8);
        console.log("tLIQ repriced to (e8):", price8);
        _reportExposure(t, skipA, skipB);
    }

    /// @dev Puts the three surfaces back to the snapshot taken at start —
    ///      feed, pool spot and venue price each to its own recorded value —
    ///      and requires the Diamond to read exactly that back.
    function _restorePrices(
        RepriceTarget memory t,
        uint256 ownerKey,
        uint256 price8,
        PriceReading memory before,
        uint256 skipA,
        uint256 skipB
    ) internal {
        vm.startBroadcast(ownerKey);
        MockChainlinkFeed(t.feed).setPrice(SafeCast.toInt256(price8));
        MockUniswapV3Pool(t.pool).setSqrtPriceX96(before.poolSpot);
        if (t.venue.code.length != 0) MockSwapAdapter(t.venue).setTokenPrice(t.asset, before.venuePrice8);
        vm.stopBroadcast();
        PriceReading memory r = _read(t);
        require(
            _priceE8(t.diamond, t.asset) == price8,
            "BaseSepoliaInternalMatch: oracle did not read the pre-run price back"
        );
        require(r.poolSpot == before.poolSpot, "BaseSepoliaInternalMatch: pool spot did not return to its pre-run value");
        require(r.venuePrice8 == before.venuePrice8, "BaseSepoliaInternalMatch: venue price did not return to its pre-run value");
        console.log("tLIQ restored to its pre-run feed, pool spot and venue price (e8):", price8);
        _reportExposure(t, skipA, skipB);
    }

    /// @dev Lender offers `principal` of `lendAsset` against `collateral` of
    ///      `collAsset`, minting the principal (faucet mock). The borrower
    ///      accepts in the NEXT stage ({_acceptLoanOffer}): an offer can be
    ///      filled only once its terms have stood the minimum age (#3412), and
    ///      one broadcast cannot wait between its own transactions.
    function _postLoanOffer(
        address diamond,
        uint256 lenderKey,
        address lendAsset,
        uint256 principal,
        address collAsset,
        uint256 collateral,
        uint256 rateBps
    ) internal returns (uint256 offerId) {
        vm.startBroadcast(lenderKey);
        ERC20Mock(lendAsset).mint(vm.addr(lenderKey), principal);
        ERC20Mock(lendAsset).approve(diamond, principal);
        offerId = OfferPostCommit.post(lenderKey, diamond, 
            _offerParams(lendAsset, principal, collAsset, collateral, rateBps),
            type(uint64).max
        );
        vm.stopBroadcast();
        console.log("Posted offer (predicted id - read OfferCreated from the receipt):", offerId);
    }

    /// @dev The borrower accepts `offerId` in full, minting the collateral.
    function _acceptLoanOffer(address diamond, uint256 borrowerKey, uint256 offerId)
        internal
        returns (uint256 loanId)
    {
        address borrower = vm.addr(borrowerKey);
        LibVaipakam.Offer memory o = OfferCancelFacet(diamond).getOffer(offerId);
        LibAcceptTerms.AcceptTerms memory terms =
            LibAcceptTestSigner.buildTerms(diamond, borrower, offerId, true, 0);
        bytes memory sig = LibAcceptTestSigner.sign(diamond, terms, borrowerKey);
        vm.startBroadcast(borrowerKey);
        ERC20Mock(o.collateralAsset).mint(borrower, o.collateralAmount);
        ERC20Mock(o.collateralAsset).approve(diamond, o.collateralAmount);
        loanId = abi.decode(
            NamedSettings.send(
                diamond, terms.acceptor, abi.encodeCall(OfferAcceptFacet.acceptOffer, (offerId, terms, sig))
            ),
            (uint256)
        );
        vm.stopBroadcast();
    }

    /// @dev `offerId` is this run's lender's offer on the expected pair, and
    ///      nobody has filled any of it: a fill by someone else between the
    ///      stages would open a loan this run cannot unwind.
    function _requirePostedOffer(
        address diamond,
        uint256 offerId,
        uint256 lenderKey,
        address lendAsset,
        address collAsset
    ) internal view returns (LibVaipakam.Offer memory o) {
        o = OfferCancelFacet(diamond).getOffer(offerId);
        require(
            o.creator == vm.addr(lenderKey) && o.lendingAsset == lendAsset && o.collateralAsset == collAsset,
            "BaseSepoliaInternalMatch: the offer id is not this run's offer on the expected pair"
        );
        require(
            !o.accepted && o.amountFilled == 0,
            "BaseSepoliaInternalMatch: the offer was filled by someone else - cancel any remainder and run `restore`"
        );
    }

    function _offerParams(address lendAsset, uint256 amount, address collAsset, uint256 collateral, uint256 rateBps)
        internal
        pure
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: LibVaipakam.OfferType.Lender,
            lendingAsset: lendAsset,
            amount: amount,
            interestRateBps: rateBps,
            collateralAsset: collAsset,
            collateralAmount: collateral,
            durationDays: 30,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: lendAsset,
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: false,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: amount,
            interestRateBpsMax: rateBps,
            collateralAmountMax: collateral,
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
        });
    }

    /// @dev Every OTHER matchable (Active or FallbackPending) loan touching
    ///      tLIQ, with its LTV at the price now in force, then every open
    ///      offer touching tLIQ — what the excursion does to positions this
    ///      run does not own. Walks every page of the active list. A loan whose LTV cannot
    ///      be read is listed as unreadable, never as a number.
    ///      Simulation-time log only; writes nothing.
    function _reportExposure(RepriceTarget memory t, uint256 skipA, uint256 skipB) internal view {
        uint256 pageSize = 200;
        console.log("[simulation-time snapshot - positions created after it are not listed]");
        console.log("Other matchable tLIQ loans - Active and FallbackPending (id, status, LTV bps, liq floor bps):");
        for (uint256 offset;; offset += pageSize) {
            uint256[] memory ids = MetricsFacet(t.diamond).getActiveLoansPaginated(offset, pageSize);
            for (uint256 i; i < ids.length; ++i) {
                if (ids[i] == skipA || ids[i] == skipB) continue;
                LibVaipakam.Loan memory l = LoanFacet(t.diamond).getLoanDetails(ids[i]);
                if (l.principalAsset != t.asset && l.collateralAsset != t.asset) continue;
                // The active list carries Active AND FallbackPending loans,
                // and internal matching can settle both (a FallbackPending
                // leg skips the LTV-floor gate), so both are exposure.
                string memory status;
                if (l.status == LibVaipakam.LoanStatus.Active) status = "Active";
                else if (l.status == LibVaipakam.LoanStatus.FallbackPending) status = "FallbackPending";
                else continue;
                (bool ok, bytes memory ret) =
                    t.diamond.staticcall(abi.encodeWithSelector(RiskFacet.calculateLTV.selector, ids[i]));
                if (ok && ret.length == 32) {
                    uint256 ltv = abi.decode(ret, (uint256));
                    uint256 floorBps = uint256(l.liquidationLtvBpsAtInit);
                    console.log(
                        string.concat(
                            "   id ",
                            vm.toString(ids[i]),
                            " ",
                            status,
                            ": LTV bps"
                        ),
                        ltv,
                        "liq floor bps",
                        floorBps
                    );
                } else {
                    console.log(
                        string.concat("   id ", vm.toString(ids[i]), " ", status, ": LTV unreadable (calculateLTV reverted); liq floor bps"),
                        uint256(l.liquidationLtvBpsAtInit)
                    );
                }
            }
            if (ids.length < pageSize) break;
        }
        // Open offers see the moved price as well: an accept now is admitted
        // at it. Listed so a loan born during the excursion can be traced.
        console.log("Open on-chain tLIQ offers (id, side, principal still fillable = amountMax - amountFilled, collateral still fillable = collateralAmountMax - collateralAmountFilled):");
        console.log("   (signed off-chain offers are NOT listed - they reach the chain only inside the fill; their exposure is unknown)");
        for (uint256 offset;; offset += pageSize) {
            uint256[] memory ids = MetricsFacet(t.diamond).getActiveOffersPaginated(offset, pageSize);
            for (uint256 i; i < ids.length; ++i) {
                LibVaipakam.Offer memory o = OfferCancelFacet(t.diamond).getOffer(ids[i]);
                if (o.lendingAsset != t.asset && o.collateralAsset != t.asset) continue;
                // The active-offer index keeps an expired, uncancelled offer,
                // but no accept can fill it — listed apart, never as fillable.
                if (o.expiresAt != 0 && block.timestamp >= o.expiresAt) {
                    console.log(string.concat("   offer ", vm.toString(ids[i]), " expired at"), uint256(o.expiresAt), "- not fillable (cancel to release it)");
                    continue;
                }
                console.log(
                    string.concat("   offer ", vm.toString(ids[i]), o.lendingAsset == t.asset ? " lends tLIQ" : " takes tLIQ as collateral"),
                    o.amountMax > o.amountFilled ? o.amountMax - o.amountFilled : 0,
                    o.collateralAmountMax > o.collateralAmountFilled ? o.collateralAmountMax - o.collateralAmountFilled : 0
                );
            }
            if (ids.length < pageSize) break;
        }
    }

    function _logLoan(string memory tag, address diamond, uint256 loanId) internal view {
        LibVaipakam.Loan memory l = LoanFacet(diamond).getLoanDetails(loanId);
        console.log(string.concat("Loan ", tag, " id:"), loanId);
        console.log("  status / principal:", uint256(l.status), l.principal);
        console.log("  collateral / liqLtvBpsAtInit:", l.collateralAmount, uint256(l.liquidationLtvBpsAtInit));
        // FallbackPending too: an overridden restore revalues its in-kind
        // claim, so its LTV is printed or declared unreadable, never skipped.
        if (l.status == LibVaipakam.LoanStatus.Active || l.status == LibVaipakam.LoanStatus.FallbackPending) {
            try RiskFacet(diamond).calculateLTV(loanId) returns (uint256 ltv) {
                console.log("  current LTV bps:", ltv);
            } catch {
                console.log("  current LTV bps: UNREADABLE (calculateLTV reverted)");
            }
        }
    }

    function _logRecord(string memory tag, address diamond, uint256 loanId) internal view {
        (uint256 principal, uint256 interest, uint256 lateFee, uint256 proceeds, uint64 at, bool incomplete,,) =
            ClaimViewFacet(diamond).getOwedAtInternalMatch(loanId);
        console.log(string.concat("getOwedAtInternalMatch(", tag, ") id:"), loanId);
        console.log("  status:", uint256(LoanFacet(diamond).getLoanDetails(loanId).status));
        console.log("  principal / interest:", principal, interest);
        console.log("  lateFee / lenderProceeds:", lateFee, proceeds);
        console.log("  recordedAt / incomplete:", uint256(at), incomplete);
        (,,,,,, uint256 fee, uint256 unpaid) = ClaimViewFacet(diamond).getOwedAtInternalMatch(loanId);
        console.log("  matcherFee / principalUnpaid:", fee, unpaid);
    }
}
